const { db }       = require('../config/database')
const { publish }  = require('../config/mqtt')
const { haversine } = require('../utils/haversine')

// Stratégie de recherche du plus proche secouriste : 'node' (Haversine côté
// application, O(n)) ou 'sql' (PostGIS KNN indexé). Conservées toutes deux pour
// comparaison dans le mémoire. Voir docs/ et load-tests/.
const STRATEGIE = process.env.STRATEGIE_RECHERCHE || 'node'

/**
 * [Stratégie « node »] Trouve le secouriste disponible le plus proche.
 * Charge TOUS les secouristes en service puis calcule la distance Haversine
 * côté application. Simple, mais en O(n) : ne passe pas à l'échelle.
 */
async function trouverSecouristePlusProche(latitude, longitude, typeIncident) {
  const secouristes = await db.manyOrNone(`
    SELECT
      s.id,
      s.utilisateur_id,
      u.nom,
      u.prenom,
      u.telephone,
      ST_Y(s.position::geometry) AS latitude,
      ST_X(s.position::geometry) AS longitude
    FROM secouristes s
    JOIN utilisateurs  u  ON u.id  = s.utilisateur_id
    JOIN organisations o  ON o.id  = s.organisation_id
    JOIN utilisateurs  uo ON uo.id = o.utilisateur_id
    WHERE s.statut = 'en_service'
      AND s.statut_verification = 'verifie'
      AND s.position IS NOT NULL
      AND u.actif = TRUE
      AND o.statut_verification = 'verifie'
      AND uo.actif = TRUE
      AND $1::type_incident_enum = ANY(o.domaines)
  `, [typeIncident])

  if (!secouristes || secouristes.length === 0) return null

  // Calcul Haversine côté application pour chaque secouriste
  let plusProche   = null
  let distanceMin  = Infinity

  for (const sec of secouristes) {
    const dist = haversine(
      latitude,  longitude,
      parseFloat(sec.latitude),
      parseFloat(sec.longitude)
    )
    if (dist < distanceMin) {
      distanceMin = dist
      plusProche  = { ...sec, distance_metres: Math.round(dist) }
    }
  }

  return plusProche
}

/**
 * [Stratégie « sql »] Variante indexée : laisse PostGIS trouver le plus proche
 * via l'opérateur KNN `<->` (qui exploite l'index GIST sur la colonne position).
 * Ne renvoie qu'une seule ligne — coût quasi constant quel que soit le nombre
 * de secouristes. Distance réelle calculée en géographie (mètres).
 */
async function trouverSecouristePlusProcheIndexe(latitude, longitude, typeIncident) {
  const point = `ST_SetSRID(ST_MakePoint($2, $1), 4326)`
  return db.oneOrNone(`
    SELECT
      s.id,
      s.utilisateur_id,
      u.nom,
      u.prenom,
      u.telephone,
      ST_Y(s.position::geometry) AS latitude,
      ST_X(s.position::geometry) AS longitude,
      ROUND(ST_Distance(
        s.position::geography,
        ${point}::geography
      ))::int AS distance_metres
    FROM secouristes s
    JOIN utilisateurs  u  ON u.id  = s.utilisateur_id
    JOIN organisations o  ON o.id  = s.organisation_id
    JOIN utilisateurs  uo ON uo.id = o.utilisateur_id
    WHERE s.statut = 'en_service'
      AND s.statut_verification = 'verifie'
      AND s.position IS NOT NULL
      AND u.actif = TRUE
      AND o.statut_verification = 'verifie'
      AND uo.actif = TRUE
      AND $3::type_incident_enum = ANY(o.domaines)
    ORDER BY s.position <-> ${point}
    LIMIT 1
  `, [latitude, longitude, typeIncident])
}

/**
 * Sélectionne la stratégie de recherche selon STRATEGIE_RECHERCHE.
 */
function trouverSecouriste(latitude, longitude, typeIncident) {
  return STRATEGIE === 'sql'
    ? trouverSecouristePlusProcheIndexe(latitude, longitude, typeIncident)
    : trouverSecouristePlusProche(latitude, longitude, typeIncident)
}

/**
 * Crée une nouvelle alerte
 * Enregistre en BDD, publie via MQTT, notifie les proches
 */
async function creerAlerte({ citoyenId, typeIncident, latitude, longitude, description }) {

  // Récupérer l'id citoyen + son identité (pour la notification aux proches)
  const citoyen = await db.oneOrNone(
    `SELECT c.id, u.nom, u.prenom
     FROM citoyens c
     JOIN utilisateurs u ON u.id = c.utilisateur_id
     WHERE c.utilisateur_id = $1`,
    [citoyenId]
  )
  if (!citoyen) {
    const err = new Error('Profil citoyen introuvable')
    err.status = 404
    throw err
  }

  // Une seule alerte active à la fois : on refuse d'en créer une nouvelle tant
  // que le citoyen en a déjà une non terminée (ni clôturée ni annulée), quel que
  // soit le type d'incident. Évite les doublons (double-clic, ré-émission rapide).
  const alerteActive = await db.oneOrNone(`
    SELECT id, type_incident, statut
    FROM alertes
    WHERE citoyen_id = $1
      AND statut NOT IN ('cloture', 'annulee')
    ORDER BY created_at DESC
    LIMIT 1
  `, [citoyen.id])
  if (alerteActive) {
    const err = new Error('Vous avez déjà une alerte en cours. Annulez-la ou attendez sa clôture avant d\'en créer une nouvelle.')
    err.status = 409
    throw err
  }

  // Enregistrer l'alerte en base
  const alerte = await db.one(`
    INSERT INTO alertes
      (citoyen_id, type_incident, statut, localisation, latitude, longitude, description)
    VALUES
      ($1, $2, 'en_attente',
       ST_SetSRID(ST_MakePoint($4, $3), 4326),
       $3, $4, $5)
    RETURNING
      id, citoyen_id, type_incident, statut,
      latitude, longitude, description, created_at
  `, [citoyen.id, typeIncident, latitude, longitude, description || null])

  // Chercher le secouriste le plus proche (stratégie configurable)
  const secouriste = await trouverSecouriste(latitude, longitude, typeIncident)

  // Publication MQTT vers le secouriste (QoS 2 — critique)
  const payloadAlerte = {
    id:            alerte.id,
    type_incident: alerte.type_incident,
    latitude:      alerte.latitude,
    longitude:     alerte.longitude,
    description:   alerte.description,
    created_at:    alerte.created_at,
    secouriste_id: secouriste?.id || null,
    distance_m:    secouriste?.distance_metres || null
  }

  if (secouriste) {
    // Assigner le secouriste DÈS le dispatch (et non seulement à la prise en charge) :
    // l'alerte apparaît ainsi immédiatement dans « mes-alertes » du secouriste, donc
    // accessible depuis sa liste sans dépendre de la notification temps réel.
    await db.none('UPDATE alertes SET secouriste_id = $1 WHERE id = $2', [secouriste.id, alerte.id])

    publish(
      `alertes/nouvelle/${alerte.id}`,
      payloadAlerte,
      { qos: 2 }
    )
    // Notification ciblée au secouriste le plus proche : son app reçoit en temps réel
    // « nouvelle intervention » sur son topic personnel (QoS 1).
    publish(
      `notifications/secouriste/${secouriste.utilisateur_id}`,
      {
        type:          'nouvelle_alerte',
        alerte_id:     alerte.id,
        type_incident: alerte.type_incident,
        latitude:      alerte.latitude,
        longitude:     alerte.longitude,
        description:   alerte.description,
        distance_m:    secouriste.distance_metres,
        timestamp:     new Date().toISOString()
      },
      { qos: 1 }
    )
    console.log(`Alerte publiée → secouriste ${secouriste.prenom} ${secouriste.nom} (${secouriste.distance_metres}m)`)
  } else {
    // Publier sur topic général si aucun secouriste dispo
    publish('alertes/generale', payloadAlerte, { qos: 2 })
    console.warn('Aucun secouriste disponible — alerte sur topic général')
  }

  // Notifier les proches du citoyen (QoS 2)
  const proches = await db.manyOrNone(`
    SELECT p.proche_utilisateur_id
    FROM proches p
    WHERE p.citoyen_id = $1
      AND p.statut_invitation = 'accepte'
  `, [citoyen.id])

  for (const proche of proches) {
    publish(
      `proches/alerte/${proche.proche_utilisateur_id}`,
      {
        alerte_id:  alerte.id,
        citoyen_id: citoyen.id,
        nom:        citoyen.nom,
        prenom:     citoyen.prenom,
        latitude:   alerte.latitude,
        longitude:  alerte.longitude,
        type:       alerte.type_incident
      },
      { qos: 2 }
    )
  }

  // Enregistrer la notification en base
  await db.none(`
    INSERT INTO notifications
      (destinataire_id, alerte_id, type_notif, contenu)
    SELECT
      u.id, $1, 'alerte_nouvelle',
      'Nouvelle alerte ' || $2 || ' émise'
    FROM secouristes s
    JOIN utilisateurs u ON u.id = s.utilisateur_id
    WHERE s.statut = 'en_service'
      AND s.statut_verification = 'verifie'
  `, [alerte.id, typeIncident])

  return {
    alerte,
    secouriste: secouriste
      ? {
          id:             secouriste.id,
          nom:            secouriste.nom,
          prenom:         secouriste.prenom,
          distance_metres: secouriste.distance_metres
        }
      : null
  }
}

/**
 * Met à jour le statut d'une alerte
 * Notifie le citoyen via MQTT
 */
async function mettreAJourStatut({ alerteId, statut, secouristeUserId }) {

  const statutsValides = ['en_cours', 'en_route', 'sur_place', 'cloture', 'annulee']
  if (!statutsValides.includes(statut)) {
    const err = new Error(`Statut invalide : ${statut}`)
    err.status = 400
    throw err
  }

  const updates = { statut }
  if (statut === 'en_cours') updates.prise_en_charge_at = new Date()
  if (statut === 'cloture')  updates.cloture_at         = new Date()

  // Récupérer l'alerte avec le citoyen
  const alerte = await db.oneOrNone(`
    SELECT
      a.id, a.citoyen_id, a.secouriste_id,
      a.type_incident, a.latitude, a.longitude,
      a.statut, a.created_at,
      c.utilisateur_id AS citoyen_utilisateur_id
    FROM alertes a
    JOIN citoyens c ON c.id = a.citoyen_id
    WHERE a.id = $1
  `, [alerteId])

  if (!alerte) {
    const err = new Error('Alerte introuvable')
    err.status = 404
    throw err
  }

  // Lier le secouriste si premier statut en_cours
  if (statut === 'en_cours' && secouristeUserId) {
    const sec = await db.oneOrNone(
      'SELECT id FROM secouristes WHERE utilisateur_id = $1',
      [secouristeUserId]
    )
    if (sec) {
      await db.none(
        'UPDATE alertes SET secouriste_id = $1 WHERE id = $2',
        [sec.id, alerteId]
      )
    }
  }

  // Mettre à jour le statut
  const alerteMaj = await db.one(`
    UPDATE alertes
    SET statut             = $1,
        prise_en_charge_at = COALESCE($2, prise_en_charge_at),
        cloture_at         = COALESCE($3, cloture_at)
    WHERE id = $4
    RETURNING id, statut, prise_en_charge_at, cloture_at
  `, [
    statut,
    updates.prise_en_charge_at || null,
    updates.cloture_at         || null,
    alerteId
  ])

  // Pour les statuts « pris en charge », joindre le secouriste assigné + sa position
  // afin que l'app citoyen puisse l'afficher/suivre sur la carte (et s'abonner à son
  // topic de position `secouristes/position/{id}`). Position nulle si non encore connue.
  let secouriste = null
  if (['en_cours', 'en_route', 'sur_place'].includes(statut)) {
    const sec = await db.oneOrNone(`
      SELECT
        u.id AS utilisateur_id, u.nom, u.prenom, u.telephone,
        o.nom AS organisation,
        ST_Y(s.position::geometry) AS latitude,
        ST_X(s.position::geometry) AS longitude
      FROM alertes a
      JOIN secouristes s    ON s.id = a.secouriste_id
      JOIN utilisateurs u   ON u.id = s.utilisateur_id
      JOIN organisations o  ON o.id = s.organisation_id
      WHERE a.id = $1 AND a.secouriste_id IS NOT NULL
    `, [alerteId])
    if (sec) {
      secouriste = {
        id:           sec.utilisateur_id, // user id → topic secouristes/position/{id}
        nom:          sec.nom,
        prenom:       sec.prenom,
        telephone:    sec.telephone,
        organisation: sec.organisation,
        latitude:     sec.latitude  != null ? parseFloat(sec.latitude)  : null,
        longitude:    sec.longitude != null ? parseFloat(sec.longitude) : null
      }
    }
  }

  // Notifier le citoyen via MQTT (QoS 1)
  publish(
    `notifications/citoyen/${alerte.citoyen_utilisateur_id}`,
    {
      alerte_id: alerteId,
      statut,
      timestamp: new Date().toISOString(),
      secouriste
    },
    { qos: 1 }
  )

  // Si clôture — historiser dans PostGIS
  if (statut === 'cloture') {
    const duree = alerte.prise_en_charge_at
      ? `${Math.round((Date.now() - new Date(alerte.prise_en_charge_at).getTime()) / 60000)} minutes`
      : null

    await db.none(`
      INSERT INTO historique_incidents
        (alerte_id, localisation, type_incident, duree_intervention, horodatage_cloture)
      VALUES
        ($1,
         ST_SetSRID(ST_MakePoint($3, $2), 4326),
         $4,
         $5::INTERVAL,
         NOW())
    `, [
      alerteId,
      alerte.latitude,
      alerte.longitude,
      alerte.type_incident,
      duree
    ])

    console.log(`Incident historisé dans PostGIS — alerte ${alerteId}`)
  }

  return alerteMaj
}

/**
 * Récupère les alertes avec filtres optionnels
 */
async function listerAlertes({ statut, limite = 50, offset = 0 } = {}) {
  const whereClause = statut ? 'WHERE a.statut = $3' : ''
  const params      = statut
    ? [limite, offset, statut]
    : [limite, offset]

  return db.manyOrNone(`
    SELECT
      a.id, a.type_incident, a.statut,
      a.latitude, a.longitude, a.description,
      a.created_at, a.prise_en_charge_at, a.cloture_at,
      u.nom      AS citoyen_nom,
      u.prenom   AS citoyen_prenom,
      u.telephone AS citoyen_telephone
    FROM alertes a
    JOIN citoyens  c ON c.id = a.citoyen_id
    JOIN utilisateurs u ON u.id = c.utilisateur_id
    ${whereClause}
    ORDER BY a.created_at DESC
    LIMIT $1 OFFSET $2
  `, params)
}

/**
 * Récupère le détail d'une alerte par son id
 */
async function getAlerteById(id) {
  const alerte = await db.oneOrNone(`
    SELECT
      a.id, a.type_incident, a.statut,
      a.latitude, a.longitude, a.description,
      a.created_at, a.prise_en_charge_at, a.cloture_at,
      a.rapport_texte, a.rapport_at,
      (a.rapport_fichier IS NOT NULL) AS a_rapport_fichier,
      u.nom      AS citoyen_nom,
      u.prenom   AS citoyen_prenom,
      u.telephone AS citoyen_telephone
    FROM alertes a
    JOIN citoyens  c ON c.id = a.citoyen_id
    JOIN utilisateurs u ON u.id = c.utilisateur_id
    WHERE a.id = $1
  `, [id])

  if (!alerte) {
    const err = new Error('Alerte introuvable')
    err.status = 404
    throw err
  }
  return alerte
}

/**
 * Annulation d'une alerte par le citoyen qui l'a créée.
 * Autorisée uniquement tant que l'alerte n'a PAS encore été prise en charge,
 * c.-à-d. seulement au statut `en_attente`. Dès qu'un secouriste l'a prise en
 * charge (`en_cours`, `en_route`, `sur_place`), le citoyen ne peut plus annuler
 * depuis l'app : l'annulation relève alors du secouriste, après accord avec le
 * citoyen hors-système (ex. appel téléphonique).
 * Notifie le citoyen via MQTT (pas de secouriste assigné à ce stade).
 */
async function annulerParCitoyen({ alerteId, citoyenUserId }) {
  const alerte = await db.oneOrNone(`
    SELECT
      a.id, a.statut, a.secouriste_id,
      c.utilisateur_id AS citoyen_utilisateur_id,
      s.utilisateur_id AS secouriste_utilisateur_id
    FROM alertes a
    JOIN citoyens c     ON c.id = a.citoyen_id
    LEFT JOIN secouristes s ON s.id = a.secouriste_id
    WHERE a.id = $1
  `, [alerteId])

  if (!alerte) {
    const err = new Error('Alerte introuvable')
    err.status = 404
    throw err
  }
  if (alerte.citoyen_utilisateur_id !== citoyenUserId) {
    const err = new Error("Cette alerte ne vous appartient pas")
    err.status = 403
    throw err
  }
  if (alerte.statut !== 'en_attente') {
    // Déjà prise en charge (en_cours/en_route/sur_place) ou terminée (cloture/annulee).
    const message = ['cloture', 'annulee'].includes(alerte.statut)
      ? "Cette alerte ne peut plus être annulée"
      : "Cette alerte a été prise en charge : son annulation doit passer par le secouriste"
    const err = new Error(message)
    err.status = 409
    throw err
  }

  const alerteMaj = await db.one(
    `UPDATE alertes SET statut = 'annulee' WHERE id = $1 RETURNING id, statut`,
    [alerteId]
  )

  const payload = { alerte_id: alerteId, statut: 'annulee', timestamp: new Date().toISOString() }
  publish(`notifications/citoyen/${alerte.citoyen_utilisateur_id}`, payload, { qos: 1 })
  if (alerte.secouriste_utilisateur_id) {
    publish(`notifications/secouriste/${alerte.secouriste_utilisateur_id}`, payload, { qos: 1 })
  }

  return alerteMaj
}

module.exports = {
  creerAlerte,
  mettreAJourStatut,
  annulerParCitoyen,
  listerAlertes,
  getAlerteById,
  trouverSecouristePlusProche,
  trouverSecouristePlusProcheIndexe,
  trouverSecouriste
}