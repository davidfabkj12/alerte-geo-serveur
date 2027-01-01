const crypto = require('crypto')
const { db } = require('../config/database')
const { hashPassword, generateToken } = require('./authService')
const { demanderSynchronisationMqtt } = require('./mqttIdentifiants')
const { changerDisponibilite } = require('./secouristeService')

/** Mot de passe initial aléatoire (alphanumérique, ~10 caractères). */
function genererMotDePasse(longueur = 10) {
  const mdp = crypto.randomBytes(12).toString('base64').replace(/[^a-zA-Z0-9]/g, '')
  return (mdp + '0000000000').slice(0, longueur)
}

/**
 * Inscription d'une organisation (maison mère des secouristes : hôpital, caserne…).
 * Crée le compte de connexion (utilisateurs role='organisation') + le profil
 * organisations en statut 'en_attente' (l'admin devra l'approuver).
 * Le compte personne (nom/prenom) n'a pas de sens ici : on met la raison sociale
 * dans utilisateurs.nom et un libellé fixe dans prenom ; la vraie identité métier
 * vit dans organisations.
 */
async function registerOrganisation({ nom, email, telephone, password, type, domaines, adresse }) {
  const existing = await db.oneOrNone(
    'SELECT id FROM utilisateurs WHERE email = $1 OR telephone = $2',
    [email, telephone]
  )
  if (existing) {
    const err = new Error('Email ou téléphone déjà utilisé')
    err.status = 409
    throw err
  }

  const mot_de_passe_hash = await hashPassword(password)

  const { user, organisation } = await db.tx(async t => {
    const user = await t.one(
      `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
       VALUES ($/nom/, 'Organisation', $/telephone/, $/email/, $/hash/, 'organisation')
       RETURNING id, nom, email, telephone, role, created_at`,
      { nom: nom.substring(0, 100), telephone, email, hash: mot_de_passe_hash }
    )
    const organisation = await t.one(
      `INSERT INTO organisations (utilisateur_id, nom, type, domaines, adresse)
       VALUES ($/uid/, $/nom/, $/type/, $/domaines/::type_incident_enum[], $/adresse/)
       RETURNING id, nom, type, domaines::text[] AS domaines, adresse, statut_verification, created_at`,
      { uid: user.id, nom, type: type || 'prive', domaines, adresse: adresse || null }
    )
    return { user, organisation }
  })

  const token = generateToken({ id: user.id, role: user.role })
  return { user, organisation, token }
}

/** Liste les organisations (admin), filtre optionnel sur le statut de vérification. */
async function listerOrganisations({ statut } = {}) {
  return db.manyOrNone(`
    SELECT
      o.id, o.nom, o.type, o.domaines::text[] AS domaines, o.adresse, o.ville_id, o.valide_disparitions,
      o.statut_verification, o.verifie_at, o.motif_rejet, o.created_at,
      u.email, u.telephone, u.actif,
      COUNT(d.id)::int AS nb_documents
    FROM organisations o
    JOIN utilisateurs u ON u.id = o.utilisateur_id
    LEFT JOIN documents_organisation d ON d.organisation_id = o.id
    ${statut ? 'WHERE o.statut_verification = $1' : ''}
    GROUP BY o.id, u.email, u.telephone, u.actif
    ORDER BY o.created_at DESC
  `, statut ? [statut] : [])
}

/**
 * Vérification d'une organisation par l'admin : 'verifie' (approuvée) ou 'rejete'
 * (avec motif). C'est ce qui rendra ses secouristes dispatchables (phases suivantes).
 */
async function verifierOrganisation({ id, decision, motif, adminId }) {
  if (!['verifie', 'rejete'].includes(decision)) {
    const err = new Error("Décision invalide (verifie | rejete)")
    err.status = 400
    throw err
  }

  const org = await db.oneOrNone('SELECT id FROM organisations WHERE id = $1', [id])
  if (!org) {
    const err = new Error('Organisation introuvable')
    err.status = 404
    throw err
  }

  return db.one(
    `UPDATE organisations
     SET statut_verification = $/decision/,
         valide_disparitions = valide_disparitions AND $/decision/ = 'verifie',
         verifie_par         = $/adminId/,
         verifie_at          = NOW(),
         motif_rejet         = CASE WHEN $/decision/ = 'rejete' THEN $/motif/ ELSE NULL END
     WHERE id = $/id/
     RETURNING id, nom, statut_verification, verifie_at, motif_rejet`,
    { id, decision, adminId, motif: motif || null }
  )
}

/** Profil complet de l'organisation connectée (pour son portail). */
async function getProfil(organisationId) {
  return db.one(`
    SELECT
      o.id, o.nom, o.type, o.domaines::text[] AS domaines, o.adresse, o.ville_id, o.valide_disparitions,
      o.statut_verification, o.motif_rejet, o.created_at,
      u.email, u.telephone, u.actif
    FROM organisations o
    JOIN utilisateurs u ON u.id = o.utilisateur_id
    WHERE o.id = $1
  `, [organisationId])
}

// ── Gestion des secouristes par l'organisation (CRUD scoppé) ──────────────────

/** Liste les secouristes rattachés à l'organisation. */
async function listerSecouristes(organisationId) {
  return db.manyOrNone(`
    SELECT
      s.id, s.statut,
      u.id AS utilisateur_id, u.nom, u.prenom, u.email, u.telephone, u.actif
    FROM secouristes s
    JOIN utilisateurs u ON u.id = s.utilisateur_id
    WHERE s.organisation_id = $1
    ORDER BY u.nom, u.prenom
  `, [organisationId])
}

/**
 * Crée un secouriste rattaché à l'organisation et génère son mot de passe initial,
 * renvoyé EN CLAIR une seule fois (l'org le communique à l'agent). Opérationnel
 * dès la création : c'est l'organisation (déjà vérifiée par l'admin) qui en répond,
 * il n'y a pas de certification individuelle.
 */
async function creerSecouriste({ organisationId, nom, prenom, telephone, email }) {
  const existing = await db.oneOrNone(
    'SELECT id FROM utilisateurs WHERE email = $1 OR telephone = $2',
    [email, telephone]
  )
  if (existing) {
    const err = new Error('Email ou téléphone déjà utilisé')
    err.status = 409
    throw err
  }

  const motDePasse = genererMotDePasse()
  const hash = await hashPassword(motDePasse)

  const secouriste = await db.tx(async t => {
    const u = await t.one(
      `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
       VALUES ($1, $2, $3, $4, $5, 'secouriste')
       RETURNING id, nom, prenom, email, telephone, actif`,
      [nom, prenom, telephone, email, hash]
    )
    const s = await t.one(
      `INSERT INTO secouristes (utilisateur_id, organisation_id)
       VALUES ($1, $2)
       RETURNING id, statut`,
      [u.id, organisationId]
    )
    return { ...s, utilisateur: u }
  })

  demanderSynchronisationMqtt()
  return { secouriste, motDePasse }
}

/** Récupère un secouriste en vérifiant qu'il appartient bien à l'organisation. */
async function getSecouristeScoppe(organisationId, secouristeId) {
  const sec = await db.oneOrNone(
    'SELECT id, utilisateur_id FROM secouristes WHERE id = $1 AND organisation_id = $2',
    [secouristeId, organisationId]
  )
  if (!sec) {
    const err = new Error('Secouriste introuvable dans votre organisation')
    err.status = 404
    throw err
  }
  return sec
}

/** Active/désactive (via utilisateurs.actif) et/ou change le statut opérationnel. */
async function majSecouriste({ organisationId, secouristeId, actif, statut }) {
  const sec = await getSecouristeScoppe(organisationId, secouristeId)
  if (typeof actif === 'boolean') {
    // Une suspension décidée par l'admin prime : l'organisation ne peut pas la lever.
    if (actif === true) {
      const u = await db.one('SELECT suspendu_par_admin FROM utilisateurs WHERE id = $1', [sec.utilisateur_id])
      if (u.suspendu_par_admin) {
        const err = new Error("Ce secouriste a été suspendu par un administrateur ; il ne peut pas être réactivé par l'organisation.")
        err.status = 403
        throw err
      }
    }
    await db.none('UPDATE utilisateurs SET actif = $1 WHERE id = $2', [actif, sec.utilisateur_id])
    demanderSynchronisationMqtt() // compte retiré (ou rétabli) côté broker
  }
  if (statut) {
    await changerDisponibilite({ secouristeId, statut })
  }
  return db.one(`
    SELECT s.id, s.statut, u.actif, u.nom, u.prenom
    FROM secouristes s JOIN utilisateurs u ON u.id = s.utilisateur_id
    WHERE s.id = $1
  `, [secouristeId])
}

/**
 * Supprime un secouriste et son compte. Ses interventions terminées et ses rapports
 * restent, sans lien avec lui : seule son organisation y est notée, pour qu'elle en
 * réponde encore. Refusé pendant une intervention : la victime perdrait son secouriste.
 */
async function supprimerSecouriste({ organisationId, secouristeId }) {
  const sec = await getSecouristeScoppe(organisationId, secouristeId)
  await db.tx(async t => {
    // L'alerte avant le secouriste, comme partout ailleurs : l'ordre inverse
    // provoquerait un interblocage avec une acceptation au même instant.
    await t.any(`
      SELECT id FROM alertes
      WHERE secouriste_id = $1 OR id IN (
        SELECT alerte_id FROM tentatives_attribution WHERE secouriste_id = $1 AND statut = 'proposee'
      )
      ORDER BY id FOR UPDATE
    `, [secouristeId])
    await t.any('SELECT id FROM secouristes WHERE id = $1 FOR UPDATE', [secouristeId])
    // Requête séparée : elle voit une acceptation validée pendant l'attente.
    const active = await t.oneOrNone(`
      SELECT 1 FROM alertes
      WHERE secouriste_id = $1 AND statut NOT IN ('cloture', 'annulee') LIMIT 1
    `, [secouristeId])
    if (active) {
      const err = new Error('Ce secouriste est en intervention. Attendez la fin pour supprimer son compte.')
      err.status = 409
      throw err
    }
    await t.none(
      'UPDATE alertes SET organisation_id = $2, secouriste_id = NULL WHERE secouriste_id = $1',
      [secouristeId, organisationId]
    )
    await t.none('DELETE FROM utilisateurs WHERE id = $1', [sec.utilisateur_id])
  })
  demanderSynchronisationMqtt()
  return { id: secouristeId }
}

/** Régénère le mot de passe d'un secouriste, renvoyé en clair une fois. */
async function reinitialiserMotDePasse({ organisationId, secouristeId }) {
  const sec = await getSecouristeScoppe(organisationId, secouristeId)
  const motDePasse = genererMotDePasse()
  const hash = await hashPassword(motDePasse)
  await db.none(
    'UPDATE utilisateurs SET mot_de_passe_hash = $1, version_session = version_session + 1 WHERE id = $2',
    [hash, sec.utilisateur_id]
  )
  demanderSynchronisationMqtt() // les anciens appareils sont coupés du broker
  return { motDePasse }
}

/** Liste les créneaux de service déclarés pour un secouriste de l'organisation. */
async function listerHoraires({ organisationId, secouristeId }) {
  await getSecouristeScoppe(organisationId, secouristeId)
  return db.manyOrNone(
    `SELECT id, jour_semaine, heure_debut, heure_fin
     FROM horaires_service
     WHERE secouriste_id = $1
     ORDER BY jour_semaine, heure_debut`,
    [secouristeId]
  )
}

/** Ajoute un créneau de service récurrent pour un secouriste de l'organisation. */
async function ajouterHoraire({ organisationId, secouristeId, jourSemaine, heureDebut, heureFin }) {
  await getSecouristeScoppe(organisationId, secouristeId)
  return db.one(
    `INSERT INTO horaires_service (secouriste_id, jour_semaine, heure_debut, heure_fin)
     VALUES ($1, $2, $3, $4)
     RETURNING id, jour_semaine, heure_debut, heure_fin`,
    [secouristeId, jourSemaine, heureDebut, heureFin]
  )
}

/** Supprime un créneau de service d'un secouriste de l'organisation. */
async function supprimerHoraire({ organisationId, secouristeId, horaireId }) {
  await getSecouristeScoppe(organisationId, secouristeId)
  const supprime = await db.oneOrNone(
    `DELETE FROM horaires_service WHERE id = $1 AND secouriste_id = $2 RETURNING id`,
    [horaireId, secouristeId]
  )
  if (!supprime) {
    const err = new Error('Créneau introuvable')
    err.status = 404
    throw err
  }
  return supprime
}

/**
 * Audit d'attribution d'un secouriste de l'organisation : chaque proposition
 * reçue (acceptée, déclinée ou expirée), avec la distance/position au moment
 * de la proposition, pour que l'organisation voie pourquoi il a ou non pris
 * en charge une alerte.
 */
async function listerTentatives({ organisationId, secouristeId }) {
  await getSecouristeScoppe(organisationId, secouristeId)
  return db.manyOrNone(
    `SELECT
       t.id, t.statut, t.distance_metres, t.latitude, t.longitude,
       t.created_at, t.decided_at,
       a.id AS alerte_id, a.type_incident, a.statut AS alerte_statut
     FROM tentatives_attribution t
     JOIN alertes a ON a.id = t.alerte_id
     WHERE t.secouriste_id = $1
     ORDER BY t.created_at DESC`,
    [secouristeId]
  )
}

module.exports = {
  registerOrganisation,
  listerOrganisations,
  verifierOrganisation,
  getProfil,
  listerSecouristes,
  creerSecouriste,
  majSecouriste,
  supprimerSecouriste,
  reinitialiserMotDePasse,
  listerHoraires,
  ajouterHoraire,
  supprimerHoraire,
  listerTentatives
}