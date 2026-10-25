const { db } = require('../../src/config/database')
const { generateToken } = require('../../src/services/authService')

// Compteur pour garantir des emails/téléphones uniques entre appels.
let n = 0
function uid() { n++; return `${Date.now()}${n}` }

/**
 * Crée une organisation vérifiée (pour les tests). `domaines` par défaut = tous,
 * pour que le secouriste rattaché soit dispatchable quel que soit le type d'incident.
 */
async function creerOrganisationVerifiee({ domaines = ['medical', 'securite', 'incendie', 'accident', 'autre'] } = {}) {
  const k = uid()
  const u = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Org Helper', 'Organisation', $1, $2, 'x', 'organisation') RETURNING id`,
    [`+243900${k.slice(-7)}`, `org.helper.${k}@alerte.cd`]
  )
  const o = await db.one(
    `INSERT INTO organisations (utilisateur_id, nom, type, domaines, statut_verification, verifie_at)
     VALUES ($1, 'Org Helper', 'etatique', $2::type_incident_enum[], 'verifie', NOW())
     RETURNING id`,
    [u.id, domaines]
  )
  return { organisationId: o.id, utilisateurId: u.id }
}

/**
 * Crée un secouriste de test rattaché à une organisation (créée à la volée si non
 * fournie). Renvoie un token JWT prêt à l'emploi. Remplace l'ancienne auto-inscription
 * via /api/auth/register (supprimée en phase 3).
 *
 * @param {object} opts
 * @param {string} [opts.organisationId] org de rattachement (sinon créée + vérifiée)
 * @param {string} [opts.statut] 'en_service' | 'hors_service' | 'en_intervention'
 * @param {{lat:number,lng:number}} [opts.position] position GPS (sinon NULL)
 * @param {string[]} [opts.domaines] domaines de l'org créée à la volée
 */
async function creerSecouriste(opts = {}) {
  const { statut = 'hors_service', position = null, domaines } = opts
  const orgId = opts.organisationId || (await creerOrganisationVerifiee({ domaines })).organisationId
  const k = uid()

  const u = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Sec Helper', 'Test', $1, $2, 'x', 'secouriste') RETURNING id`,
    [`+243911${k.slice(-7)}`, `sec.helper.${k}@alerte.cd`]
  )

  const posSql = position
    ? `ST_SetSRID(ST_MakePoint(${position.lng}, ${position.lat}), 4326)`
    : 'NULL'

  const s = await db.one(
    `INSERT INTO secouristes
       (utilisateur_id, organisation_id, statut, position, derniere_maj_pos)
     VALUES ($1, $2, $3, ${posSql}, NOW())
     RETURNING id`,
    [u.id, orgId, statut]
  )

  return {
    token:          generateToken({ id: u.id, role: 'secouriste' }),
    utilisateurId:  u.id,
    secouristeId:   s.id,
    organisationId: orgId
  }
}

/** Crée un compte admin de test et son token. */
async function creerAdmin() {
  const k = uid()
  const u = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Admin Helper', 'Test', $1, $2, 'x', 'admin') RETURNING id`,
    [`+243922${k.slice(-7)}`, `admin.helper.${k}@alerte.cd`]
  )
  return { utilisateurId: u.id, token: generateToken({ id: u.id, role: 'admin' }) }
}

/**
 * Propose explicitement une alerte à un secouriste (ligne « proposee »), comme le
 * ferait le dispatch. Les tests ne dépendent ainsi pas du secouriste que le
 * dispatch automatique aurait choisi parmi ceux restant en base de test.
 */
async function proposerA(alerteId, secouristeId) {
  await db.none(
    `INSERT INTO tentatives_attribution (alerte_id, secouriste_id, distance_metres)
     VALUES ($1, $2, 0)`,
    [alerteId, secouristeId]
  )
}

module.exports = { creerOrganisationVerifiee, creerSecouriste, creerAdmin, proposerA }