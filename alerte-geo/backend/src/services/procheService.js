const { db } = require('../config/database')
const { publish } = require('../config/mqtt')
const { prevenir, envoyer } = require('./telephoneService')
const { canonique, ecritures } = require('../utils/telephone')

// Bornes de la nouvelle invitation : chaque proche accepté reçoit tous les SOS.
const MAX_PROCHES = 20
const ESSAI_DUREE_S = 120

/**
 * Service « réseau de proches » d'un citoyen.
 *
 * Rappel des liens : la table `proches` relie un `citoyen_id` (→ citoyens.id)
 * à un `proche_utilisateur_id` (→ utilisateurs.id). Le citoyen connecté est
 * identifié par son utilisateur (req.user.id) ; on retrouve donc d'abord sa
 * ligne `citoyens`.
 *
 * Statuts d'invitation : 'invite' | 'accepte' | 'refuse' | 'revoque'.
 * Seuls les proches 'accepte' sont prévenus d'un SOS (voir sosProchesService).
 *
 * L'émetteur n'apprend jamais un refus : la demande lui reste présentée comme
 * « en attente », et la renvoyer ne sollicite plus la personne.
 */

class ProcheError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

/** Échappe les jokers LIKE (\\, % et _) : le terme saisi est cherché tel quel. */
function echapperLike(texte) {
  return texte.replace(/[\\%_]/g, c => '\\' + c)
}

/** Masque un email pour l'aperçu : d•••@domaine.cd */
function masquerEmail(email) {
  if (!email) return null
  const [local, domaine] = email.split('@')
  return `${local.charAt(0)}•••@${domaine || ''}`
}

/**
 * Contact masqué pour reconnaître quelqu'un sans divulguer ses coordonnées :
 * +243 ••• ••• 12 (ou d•••@domaine.cd à défaut de téléphone).
 */
function masquerContact(telephone, email) {
  if (telephone) return `${telephone.slice(0, 4)} ••• ••• ${telephone.slice(-2)}`
  return masquerEmail(email)
}

/** Retrouve l'id de la ligne citoyens à partir de l'utilisateur connecté. */
async function getCitoyenId(utilisateurId) {
  const citoyen = await db.oneOrNone(
    `SELECT id FROM citoyens WHERE utilisateur_id = $1`,
    [utilisateurId]
  )
  if (!citoyen) {
    throw new ProcheError(404, "Profil citoyen introuvable pour ce compte")
  }
  return citoyen.id
}

/**
 * Un lien vu par celui qui l'a créé. Les coordonnées et le nom du compte
 * n'apparaissent qu'une fois la demande ACCEPTÉE : inviter un numéro ne dit ni à qui
 * il est, ni s'il est inscrit. Un refus est présenté comme une demande en attente.
 * `nom` et `email` restent du texte, exigé par l'application Android d'origine.
 */
function vuParEmetteur({ numero, ...p }) {
  if (p.statut_invitation === 'accepte') return p
  const enAttente = {
    ...p, reponse_at: null,
    statut_invitation: p.statut_invitation === 'refuse' ? 'invite' : p.statut_invitation
  }
  return numero
    ? { ...enAttente, proche_utilisateur_id: null, nom: p.surnom || numero, prenom: '', email: '', telephone: numero }
    : { ...enAttente, email: masquerEmail(p.email), telephone: null }
}

const LIENS = `
  SELECT
    p.id, p.proche_utilisateur_id, p.statut_invitation, p.partage_position,
    p.created_at, p.reponse_at, p.surnom, p.sauf_agression, p.essai_at, p.essai_recu_at,
    p.telephone AS numero,
    u.nom, u.prenom, u.email, u.telephone
  FROM proches p
  LEFT JOIN utilisateurs u ON u.id = p.proche_utilisateur_id
  WHERE p.citoyen_id = $1 AND p.retire_at IS NULL`

/** Les proches du citoyen : acceptés, et demandes encore sans réponse visible. */
async function listerProches(utilisateurId) {
  const citoyenId = await getCitoyenId(utilisateurId)
  const lignes = await db.manyOrNone(`${LIENS} ORDER BY p.created_at DESC`, [citoyenId])
  return lignes.map(vuParEmetteur)
}

/** La personne [cible] a-t-elle déjà refusé ce citoyen, par quelque moyen que ce soit ? */
async function aRefuse(citoyenId, cible) {
  return !!(await db.oneOrNone(`
    SELECT 1 FROM proches
    WHERE citoyen_id = $1 AND statut_invitation = 'refuse'
      AND (proche_utilisateur_id = $2 OR telephone = $3)
    LIMIT 1
  `, [citoyenId, cible.id, canonique(cible.telephone)]))
}

/** Signale une nouvelle demande à la personne, sans dire de qui sur l'écran verrouillé. */
async function signalerInvitation(cibleId, procheId) {
  // Trace en base (la personne invitée la verra via GET /invitations)
  await db.none(`
    INSERT INTO notifications (destinataire_id, type_notif, contenu)
    VALUES ($1, 'invitation', $2)
  `, [cibleId, "Vous avez reçu une invitation à rejoindre un réseau de proches"])

  // Notification temps réel (best-effort ; topic citoyen)
  publish(`notifications/citoyen/${cibleId}`, {
    type:      'invitation',
    proche_id: procheId,
    timestamp: new Date().toISOString()
  }, { qos: 1 })
  prevenir(cibleId, 'invitation', null)
}

/**
 * Invite un proche, soit par son email (saisi en entier par l'utilisateur), soit
 * par son identifiant (choisi dans les résultats de la recherche, qui ne montre
 * plus les emails). La personne doit déjà avoir un compte.
 */
async function inviterProche(utilisateurId, { email, cibleId }) {
  const citoyenId = await getCitoyenId(utilisateurId)

  const cible = cibleId
    ? await db.oneOrNone(
        `SELECT u.id, u.nom, u.prenom, u.email, u.telephone
         FROM utilisateurs u JOIN citoyens c ON c.utilisateur_id = u.id
         WHERE u.id = $1 AND u.actif = TRUE`,
        [cibleId]
      )
    : await db.oneOrNone(
        `SELECT id, nom, prenom, email, telephone FROM utilisateurs WHERE LOWER(email) = LOWER($1)`,
        [email]
      )
  if (!cible) {
    throw new ProcheError(404, cibleId
      ? "Ce citoyen est introuvable"
      : "Aucun compte n'est associé à cet email")
  }
  if (cible.id === utilisateurId) {
    throw new ProcheError(400, "Vous ne pouvez pas vous ajouter vous-même")
  }

  const existant = await db.oneOrNone(
    `SELECT id, statut_invitation, retire_at FROM proches
     WHERE citoyen_id = $1 AND proche_utilisateur_id = $2`,
    [citoyenId, cible.id]
  )
  // Une demande refusée se présente comme une demande en attente, donc « déjà là ».
  if (existant && !existant.retire_at && existant.statut_invitation !== 'revoque') {
    throw new ProcheError(409, "Ce proche est déjà dans votre réseau")
  }

  const statut = await aRefuse(citoyenId, cible) ? 'refuse' : 'invite'
  const proche = existant
    ? await db.one(`
        UPDATE proches
        SET statut_invitation = $2, reponse_at = NULL, created_at = NOW(), retire_at = NULL
        WHERE id = $1
        RETURNING id, proche_utilisateur_id, partage_position, created_at, reponse_at
      `, [existant.id, statut])
    : await db.one(`
        INSERT INTO proches (citoyen_id, proche_utilisateur_id, statut_invitation)
        VALUES ($1, $2, $3)
        RETURNING id, proche_utilisateur_id, partage_position, created_at, reponse_at
      `, [citoyenId, cible.id, statut])

  if (statut === 'invite') await signalerInvitation(cible.id, proche.id)

  // Coordonnées : l'email n'est renvoyé en clair que si l'utilisateur l'a lui-même
  // saisi ; jamais le téléphone (visible seulement après acceptation).
  return {
    ...proche,
    statut_invitation: 'invite',
    nom:    cible.nom,
    prenom: cible.prenom,
    email:  email ? cible.email : masquerEmail(cible.email)
  }
}

/**
 * Demande à la personne qui a ce numéro de recevoir les SOS du citoyen. La réponse
 * est la même que le numéro ait un compte ou non, et qu'elle ait déjà refusé ou non.
 * Sans compte, la demande attend : elle apparaîtra quand un citoyen s'inscrira avec ce
 * numéro. Rejouable : renvoyer la même demande ne la crée ni ne la signale deux fois.
 */
async function inviterParNumero(utilisateurId, { telephone, surnom }) {
  const numero = canonique(telephone)
  if (!numero) throw new ProcheError(400, 'Numéro de téléphone invalide')
  const moi = await db.oneOrNone(`
    SELECT c.id AS citoyen_id, u.telephone
    FROM citoyens c JOIN utilisateurs u ON u.id = c.utilisateur_id
    WHERE u.id = $1
  `, [utilisateurId])
  if (!moi) throw new ProcheError(404, 'Profil citoyen introuvable pour ce compte')
  if (canonique(moi.telephone) === numero) throw new ProcheError(400, 'Vous ne pouvez pas vous ajouter vous-même')

  const cible = await db.oneOrNone(`
    SELECT u.id, u.telephone
    FROM utilisateurs u JOIN citoyens c ON c.utilisateur_id = u.id
    WHERE u.telephone = ANY($1) AND u.actif
    ORDER BY u.created_at LIMIT 1
  `, [ecritures(numero)])

  const lire = async id => vuParEmetteur(await db.one(`${LIENS} AND p.id = $2`, [moi.citoyen_id, id]))
  const deja = await db.oneOrNone(`
    SELECT id FROM proches
    WHERE citoyen_id = $1 AND retire_at IS NULL
      AND (telephone = $2 OR (proche_utilisateur_id = $3 AND statut_invitation = 'accepte'))
    ORDER BY (statut_invitation = 'accepte') DESC LIMIT 1
  `, [moi.citoyen_id, numero, cible?.id ?? null])
  if (deja) return { proche: await lire(deja.id), rejouee: true }

  const { total } = await db.one(
    'SELECT COUNT(*)::int AS total FROM proches WHERE citoyen_id = $1 AND retire_at IS NULL', [moi.citoyen_id])
  if (total >= MAX_PROCHES) throw new ProcheError(409, `Vous avez déjà ${MAX_PROCHES} proches`)

  const statut = cible && await aRefuse(moi.citoyen_id, cible) ? 'refuse' : 'invite'
  // Le numéro existe déjà si la demande avait été retirée après un refus, ou si le même
  // envoi arrive deux fois en même temps : une seule des deux est signalée.
  const { id, nouvelle } = await db.one(`
    INSERT INTO proches (citoyen_id, telephone, surnom, statut_invitation)
    VALUES ($1, $2, $3, $4)
    ON CONFLICT (citoyen_id, telephone) WHERE telephone IS NOT NULL
    DO UPDATE SET surnom = EXCLUDED.surnom, retire_at = NULL
    RETURNING id, (xmax = 0) AS nouvelle
  `, [moi.citoyen_id, numero, surnom, statut])
  if (cible && nouvelle && statut === 'invite') await signalerInvitation(cible.id, id)
  return { proche: await lire(id), rejouee: false }
}

/** Invitations reçues par l'utilisateur connecté (en attente de réponse). */
async function listerInvitations(utilisateurId) {
  const moi = await db.one('SELECT telephone FROM utilisateurs WHERE id = $1', [utilisateurId])
  return db.manyOrNone(`
    SELECT
      p.id,
      p.statut_invitation,
      p.created_at,
      u.nom, u.prenom, u.email, u.telephone
    FROM proches p
    JOIN citoyens c     ON c.id = p.citoyen_id
    JOIN utilisateurs u ON u.id = c.utilisateur_id
    WHERE (p.proche_utilisateur_id = $1 OR (p.proche_utilisateur_id IS NULL AND p.telephone = $2))
      AND p.statut_invitation = 'invite'
    ORDER BY p.created_at DESC
  `, [utilisateurId, canonique(moi.telephone)])
}

/**
 * Relie [citoyenId] à [cible] en 'accepte'. Plusieurs demandes ont pu viser la même
 * personne (numéro, email) : il n'en reste qu'une, [garder] de préférence.
 */
async function relier(t, citoyenId, cible, garder = null) {
  const lignes = await t.manyOrNone(`
    SELECT id, sauf_agression FROM proches
    WHERE citoyen_id = $1
      AND (proche_utilisateur_id = $2 OR (proche_utilisateur_id IS NULL AND telephone = $3))
    ORDER BY (id = $4) DESC NULLS LAST, (surnom IS NOT NULL) DESC, created_at
    FOR UPDATE
  `, [citoyenId, cible.id, canonique(cible.telephone), garder])
  if (!lignes.length) {
    return t.one(`
      INSERT INTO proches (citoyen_id, proche_utilisateur_id, statut_invitation, reponse_at)
      VALUES ($1, $2, 'accepte', NOW())
      RETURNING id, citoyen_id, statut_invitation, reponse_at
    `, [citoyenId, cible.id])
  }
  const [gardee, ...autres] = lignes
  await t.none('DELETE FROM proches WHERE id = ANY($1::uuid[])', [autres.map(l => l.id)])
  return t.one(`
    UPDATE proches
    SET proche_utilisateur_id = $2, statut_invitation = 'accepte', reponse_at = NOW(),
        retire_at = NULL, sauf_agression = $3
    WHERE id = $1
    RETURNING id, citoyen_id, statut_invitation, reponse_at
  `, [gardee.id, cible.id, lignes.some(l => l.sauf_agression)])
}

/** Un seul changement à la fois entre deux personnes, dans un sens comme dans l'autre. */
const verrouiller = (t, a, b) =>
  t.any('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [[a, b].sort().join()])

/**
 * L'invité accepte ou refuse une invitation qui lui est adressée. L'accord vaut dans
 * les deux sens : chacun reçoit ensuite les SOS de l'autre. Le refus vaut pour toutes
 * les demandes de cet émetteur. Répéter la même réponse (réseau coupé) est sans effet.
 */
async function repondreInvitation(utilisateurId, procheId, reponse) {
  return db.tx(async t => {
    const moi = await t.one(`
      SELECT u.id, u.telephone, c.id AS citoyen_id
      FROM utilisateurs u JOIN citoyens c ON c.utilisateur_id = u.id
      WHERE u.id = $1
    `, [utilisateurId])
    const numero = canonique(moi.telephone)
    const chercher = () => t.oneOrNone(`
      SELECT p.id, p.citoyen_id, p.statut_invitation, p.reponse_at,
             u.id AS emetteur_id, u.telephone AS emetteur_telephone
      FROM proches p
      JOIN citoyens c     ON c.id = p.citoyen_id
      JOIN utilisateurs u ON u.id = c.utilisateur_id
      WHERE p.id = $1
        AND (p.proche_utilisateur_id = $2 OR (p.proche_utilisateur_id IS NULL AND p.telephone = $3))
        AND p.statut_invitation IN ('invite', $4)
    `, [procheId, moi.id, numero, reponse])

    const trouvee = await chercher()
    if (trouvee) await verrouiller(t, trouvee.emetteur_id, moi.id)
    const demande = trouvee && await chercher()
    if (!demande) throw new ProcheError(404, "Invitation introuvable ou déjà traitée")
    const { id, citoyen_id, statut_invitation, reponse_at } = demande
    if (statut_invitation === reponse) return { id, citoyen_id, statut_invitation, reponse_at }

    if (reponse === 'refuse') {
      await t.none(`
        UPDATE proches SET statut_invitation = 'refuse', reponse_at = NOW()
        WHERE citoyen_id = $1 AND statut_invitation = 'invite'
          AND (proche_utilisateur_id = $2 OR (proche_utilisateur_id IS NULL AND telephone = $3))
      `, [citoyen_id, moi.id, numero])
      return t.one('SELECT id, citoyen_id, statut_invitation, reponse_at FROM proches WHERE id = $1', [id])
    }
    await relier(t, moi.citoyen_id, { id: demande.emetteur_id, telephone: demande.emetteur_telephone })
    return relier(t, citoyen_id, moi, id)
  })
}

/**
 * Recherche de citoyens à inviter. Le nom et le prénom se cherchent en partie ;
 * l'email et le téléphone uniquement en ENTIER (on retrouve quelqu'un dont on
 * connaît déjà le contact, sans pouvoir parcourir l'annuaire par morceaux).
 * Les jokers % et _ sont échappés. La réponse ne contient jamais l'email ni le
 * téléphone en clair, seulement un contact masqué pour reconnaître la personne.
 * Exclut le citoyen connecté lui-même.
 */
async function rechercherCitoyens(utilisateurId, q) {
  const brut  = q.trim()
  const terme = `%${echapperLike(brut)}%`
  const lignes = await db.manyOrNone(`
    SELECT u.id, u.nom, u.prenom, u.email, u.telephone
    FROM utilisateurs u
    JOIN citoyens c ON c.utilisateur_id = u.id
    WHERE u.id <> $1
      AND u.actif = TRUE
      AND (
        u.nom ILIKE $2 OR u.prenom ILIKE $2
        OR (u.prenom || ' ' || u.nom) ILIKE $2
        OR LOWER(u.email) = LOWER($3)
        OR u.telephone = $3
      )
    ORDER BY u.prenom, u.nom
    LIMIT 20
  `, [utilisateurId, terme, brut])
  return lignes.map(u => ({
    id:      u.id,
    nom:     u.nom,
    prenom:  u.prenom,
    contact: masquerContact(u.telephone, u.email)
  }))
}

/**
 * Le citoyen retire un proche : plus aucun des deux ne reçoit les SOS de l'autre.
 * Une demande refusée disparaît de sa liste mais reste en base, pour que la personne
 * ne soit pas sollicitée de nouveau.
 */
async function supprimerProche(utilisateurId, procheId) {
  const citoyenId = await getCitoyenId(utilisateurId)
  return db.tx(async t => {
    const chercher = () => t.oneOrNone(`
      SELECT id, proche_utilisateur_id, statut_invitation FROM proches
      WHERE id = $1 AND citoyen_id = $2 AND retire_at IS NULL
    `, [procheId, citoyenId])
    const trouvee = await chercher()
    if (trouvee?.proche_utilisateur_id) await verrouiller(t, utilisateurId, trouvee.proche_utilisateur_id)
    const lien = trouvee && await chercher()
    if (!lien) throw new ProcheError(404, "Proche introuvable dans votre réseau")

    if (lien.statut_invitation === 'refuse') {
      await t.none('UPDATE proches SET retire_at = NOW() WHERE id = $1', [lien.id])
    } else {
      await t.none('DELETE FROM proches WHERE id = $1', [lien.id])
    }
    if (lien.statut_invitation === 'accepte') {
      await t.none(`
        DELETE FROM proches p USING citoyens c
        WHERE c.id = p.citoyen_id AND c.utilisateur_id = $1
          AND p.proche_utilisateur_id = $2 AND p.statut_invitation = 'accepte'
      `, [lien.proche_utilisateur_id, utilisateurId])
    }
    return { id: lien.id }
  })
}

/** Surnom et exclusion en cas d'agression. Le proche n'est jamais informé de ces réglages. */
async function reglerProche(utilisateurId, procheId, { surnom, sauf_agression }) {
  const citoyenId = await getCitoyenId(utilisateurId)
  const lien = await db.oneOrNone(`
    UPDATE proches
    SET surnom = COALESCE($3, surnom), sauf_agression = COALESCE($4, sauf_agression)
    WHERE id = $1 AND citoyen_id = $2 AND statut_invitation = 'accepte'
    RETURNING id
  `, [procheId, citoyenId, surnom ?? null, sauf_agression ?? null])
  if (!lien) throw new ProcheError(404, "Proche introuvable dans votre réseau")
  return vuParEmetteur(await db.one(`${LIENS} AND p.id = $2`, [citoyenId, lien.id]))
}

/**
 * Fait sonner le téléphone d'un proche, pour vérifier avant une urgence. Un second
 * message, sans texte, demande à l'application de confirmer : `essai_recu_at` n'est
 * rempli que par le téléphone du proche. Un essai de moins d'une minute est réutilisé.
 */
async function essayerProche(utilisateurId, procheId) {
  const citoyenId = await getCitoyenId(utilisateurId)
  const essai = await db.oneOrNone(`
    UPDATE proches p
    SET essai_id = uuid_generate_v4(), essai_at = NOW(), essai_recu_at = NULL
    FROM utilisateurs moi
    WHERE p.id = $1 AND p.citoyen_id = $2 AND p.statut_invitation = 'accepte' AND moi.id = $3
      AND (p.essai_at IS NULL OR p.essai_at < NOW() - INTERVAL '1 minute')
    RETURNING p.essai_id, p.essai_at, p.essai_recu_at, p.proche_utilisateur_id, moi.prenom
  `, [procheId, citoyenId, utilisateurId])
  if (!essai) {
    const enCours = await db.oneOrNone(`
      SELECT essai_at, essai_recu_at FROM proches
      WHERE id = $1 AND citoyen_id = $2 AND statut_invitation = 'accepte'
    `, [procheId, citoyenId])
    if (!enCours) throw new ProcheError(404, "Proche introuvable dans votre réseau")
    return enCours
  }
  prevenir(essai.proche_utilisateur_id, 'essai', null, {
    prenom: essai.prenom, duree: ESSAI_DUREE_S, groupe: `essai-${essai.essai_id}`, donnees: { essai_id: essai.essai_id }
  })
  envoyer(essai.proche_utilisateur_id, {
    duree: ESSAI_DUREE_S, donnees: { type: 'essai_confirmer', essai_id: essai.essai_id }
  })
  return { essai_at: essai.essai_at, essai_recu_at: essai.essai_recu_at }
}

/** Le téléphone du proche confirme qu'il a sonné. */
async function confirmerEssai(utilisateurId, essaiId) {
  const essai = await db.oneOrNone(`
    UPDATE proches SET essai_recu_at = COALESCE(essai_recu_at, NOW())
    WHERE essai_id = $1 AND proche_utilisateur_id = $2 AND statut_invitation = 'accepte'
    RETURNING id
  `, [essaiId, utilisateurId])
  if (!essai) throw new ProcheError(404, 'Essai introuvable')
}

module.exports = {
  ProcheError,
  listerProches,
  inviterProche,
  inviterParNumero,
  listerInvitations,
  repondreInvitation,
  supprimerProche,
  reglerProche,
  essayerProche,
  confirmerEssai,
  rechercherCitoyens
}
