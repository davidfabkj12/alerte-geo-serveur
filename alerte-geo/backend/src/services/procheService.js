const { db } = require('../config/database')
const { publish } = require('../config/mqtt')

/**
 * Service « réseau de proches » d'un citoyen.
 *
 * Rappel des liens : la table `proches` relie un `citoyen_id` (→ citoyens.id)
 * à un `proche_utilisateur_id` (→ utilisateurs.id). Le citoyen connecté est
 * identifié par son utilisateur (req.user.id) ; on retrouve donc d'abord sa
 * ligne `citoyens`.
 *
 * Statuts d'invitation : 'invite' | 'accepte' | 'refuse' | 'revoque'.
 * Seuls les proches 'accepte' sont notifiés lors d'une alerte (voir alerteService).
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
 * Liste les proches déclarés par le citoyen (les personnes qu'il a ajoutées).
 * Les coordonnées complètes (email, téléphone) ne sont visibles qu'une fois
 * l'invitation ACCEPTÉE : tant qu'elle est en attente ou refusée, on ne montre
 * qu'un email masqué. Sinon, inviter quelqu'un trouvé par son nom suffirait à
 * obtenir son téléphone sans son accord.
 */
async function listerProches(utilisateurId) {
  const citoyenId = await getCitoyenId(utilisateurId)
  const lignes = await db.manyOrNone(`
    SELECT
      p.id,
      p.proche_utilisateur_id,
      p.statut_invitation,
      p.partage_position,
      p.created_at,
      p.reponse_at,
      u.nom, u.prenom, u.email, u.telephone
    FROM proches p
    JOIN utilisateurs u ON u.id = p.proche_utilisateur_id
    WHERE p.citoyen_id = $1
    ORDER BY p.created_at DESC
  `, [citoyenId])
  return lignes.map(p => p.statut_invitation === 'accepte'
    ? p
    : { ...p, email: masquerEmail(p.email), telephone: null })
}

/**
 * Invite un proche, soit par son email (saisi en entier par l'utilisateur), soit
 * par son identifiant (choisi dans les résultats de la recherche, qui ne montre
 * plus les emails). La personne doit déjà avoir un compte.
 * Si une invitation refusée/révoquée existait, on la réactive en 'invite'.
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
    `SELECT id, statut_invitation FROM proches
     WHERE citoyen_id = $1 AND proche_utilisateur_id = $2`,
    [citoyenId, cible.id]
  )
  if (existant && ['invite', 'accepte'].includes(existant.statut_invitation)) {
    throw new ProcheError(409, "Ce proche est déjà dans votre réseau")
  }

  let proche
  if (existant) {
    // Réactiver une invitation précédemment refusée/révoquée
    proche = await db.one(`
      UPDATE proches
      SET statut_invitation = 'invite', reponse_at = NULL, created_at = NOW()
      WHERE id = $1
      RETURNING id, proche_utilisateur_id, statut_invitation, partage_position, created_at, reponse_at
    `, [existant.id])
  } else {
    proche = await db.one(`
      INSERT INTO proches (citoyen_id, proche_utilisateur_id, statut_invitation)
      VALUES ($1, $2, 'invite')
      RETURNING id, proche_utilisateur_id, statut_invitation, partage_position, created_at, reponse_at
    `, [citoyenId, cible.id])
  }

  // Trace en base (la personne invitée la verra via GET /invitations)
  await db.none(`
    INSERT INTO notifications (destinataire_id, type_notif, contenu)
    VALUES ($1, 'invitation', $2)
  `, [cible.id, "Vous avez reçu une invitation à rejoindre un réseau de proches"])

  // Notification temps réel (best-effort ; topic citoyen)
  publish(`notifications/citoyen/${cible.id}`, {
    type:      'invitation',
    proche_id: proche.id,
    timestamp: new Date().toISOString()
  }, { qos: 1 })

  // Coordonnées : l'email n'est renvoyé en clair que si l'utilisateur l'a lui-même
  // saisi ; jamais le téléphone (visible seulement après acceptation).
  return {
    ...proche,
    nom:    cible.nom,
    prenom: cible.prenom,
    email:  email ? cible.email : masquerEmail(cible.email)
  }
}

/** Invitations reçues par l'utilisateur connecté (en attente de réponse). */
async function listerInvitations(utilisateurId) {
  return db.manyOrNone(`
    SELECT
      p.id,
      p.statut_invitation,
      p.created_at,
      u.nom, u.prenom, u.email, u.telephone
    FROM proches p
    JOIN citoyens c     ON c.id = p.citoyen_id
    JOIN utilisateurs u ON u.id = c.utilisateur_id
    WHERE p.proche_utilisateur_id = $1
      AND p.statut_invitation = 'invite'
    ORDER BY p.created_at DESC
  `, [utilisateurId])
}

/** L'invité accepte ou refuse une invitation qui lui est adressée. */
async function repondreInvitation(utilisateurId, procheId, reponse) {
  const statut = reponse === 'accepte' ? 'accepte' : 'refuse'

  const maj = await db.oneOrNone(`
    UPDATE proches
    SET statut_invitation = $1, reponse_at = NOW()
    WHERE id = $2
      AND proche_utilisateur_id = $3
      AND statut_invitation = 'invite'
    RETURNING id, citoyen_id, statut_invitation, reponse_at
  `, [statut, procheId, utilisateurId])

  if (!maj) {
    throw new ProcheError(404, "Invitation introuvable ou déjà traitée")
  }

  // Réciprocité : à l'acceptation, on crée le lien inverse pour que le réseau de
  // proches soit mutuel. Sans ça, celui qui accepte (B) ne voit pas dans SA liste
  // la personne qui l'a invité (A). On insère donc proches(citoyen=B, proche=A) en
  // 'accepte'. ON CONFLICT : si le lien inverse existait déjà (ex. invitation
  // croisée en attente), on le bascule en 'accepte'.
  if (statut === 'accepte') {
    // A = l'émetteur de l'invitation (déduit du citoyen_id de la ligne) ;
    // B = celui qui accepte (utilisateurId connecté).
    const emetteur = await db.oneOrNone(
      `SELECT utilisateur_id FROM citoyens WHERE id = $1`,
      [maj.citoyen_id]
    )
    const citoyenB = await db.oneOrNone(
      `SELECT id FROM citoyens WHERE utilisateur_id = $1`,
      [utilisateurId]
    )
    // Le lien inverse n'a de sens que si l'émetteur a un compte et que B est citoyen.
    if (emetteur && citoyenB) {
      await db.none(`
        INSERT INTO proches (citoyen_id, proche_utilisateur_id, statut_invitation, reponse_at)
        VALUES ($1, $2, 'accepte', NOW())
        ON CONFLICT (citoyen_id, proche_utilisateur_id)
        DO UPDATE SET statut_invitation = 'accepte', reponse_at = NOW()
      `, [citoyenB.id, emetteur.utilisateur_id])
    }
  }

  return maj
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

/** Le citoyen retire un proche de son réseau (suppression de la ligne). */
async function supprimerProche(utilisateurId, procheId) {
  const citoyenId = await getCitoyenId(utilisateurId)

  const supprime = await db.oneOrNone(
    `DELETE FROM proches WHERE id = $1 AND citoyen_id = $2 RETURNING id`,
    [procheId, citoyenId]
  )
  if (!supprime) {
    throw new ProcheError(404, "Proche introuvable dans votre réseau")
  }
  return supprime
}

module.exports = {
  ProcheError,
  listerProches,
  inviterProche,
  listerInvitations,
  repondreInvitation,
  supprimerProche,
  rechercherCitoyens
}
