const { db }       = require('../config/database')
const { publish }  = require('../config/mqtt')
const { haversine } = require('../utils/haversine')
const { prevenir } = require('./telephoneService')
const { prevenirProches, prevenirSuite } = require('./sosProchesService')
const { AJOUTS } = require('./rapportService')
const { vueParSecouriste } = require('../utils/victime')

// Stratégie de recherche du plus proche secouriste : 'sql' (PostGIS KNN indexé,
// ~3 ms quel que soit le nombre de secouristes, par défaut) ou 'node' (Haversine
// côté application, O(n), conservée pour la comparaison du mémoire). Voir
// load-tests/RESULTATS.md.
const STRATEGIE = process.env.STRATEGIE_RECHERCHE || 'sql'

// Rayon (mètres) à l'intérieur duquel deux alertes du même type sont considérées
// comme le même événement (plusieurs citoyens signalant le même incident) : la
// seconde est rattachée au secouriste déjà en intervention sur la première plutôt
// que de déclencher un second dispatch.
const RAYON_DOUBLON_M = parseInt(process.env.RAYON_DOUBLON_M || '150', 10)

// Délai (secondes) au-delà duquel une proposition restée sans réponse expire
// automatiquement et est relancée vers le secouriste suivant. Sans ce délai,
// un secouriste qui ne répond jamais (téléphone en veille, oubli, batterie à
// plat) bloquerait l'alerte indéfiniment.
const DELAI_PROPOSITION_S = parseInt(process.env.DELAI_PROPOSITION_S || '45', 10)

// Distance maximale (mètres) entre l'incident et un secouriste sollicité. Sans
// limite, à l'échelle du pays, le « plus proche » pouvait être dans une autre
// ville. 25 km couvrent largement une ville comme Lubumbashi.
const RAYON_MAX_DISPATCH_M = parseInt(process.env.RAYON_MAX_DISPATCH_M || '25000', 10)

// Une alerte toujours sans secouriste est re-proposée par le balayage périodique
// pendant cette durée (heures) ; au-delà, elle reste visible côté admin seulement.
const DUREE_RELANCE_H = parseInt(process.env.DUREE_RELANCE_H || '6', 10)

// Un secouriste qui n'a pas répondu (proposition expirée) peut être resollicité
// pour la même alerte après ce délai : téléphone en veille, réseau coupé…
const RESOLLICITATION_APRES_S = parseInt(process.env.RESOLLICITATION_APRES_S || '300', 10)

// Sans position reçue pendant ce délai (secondes), un secouriste « en service » n'est
// plus sollicité : application fermée, téléphone éteint, réseau coupé… Son statut ne
// change pas, il est de nouveau sollicité dès la position suivante. L'application
// envoie sa position environ chaque minute.
const DELAI_SANS_NOUVELLES_S = parseInt(process.env.DELAI_SANS_NOUVELLES_S || '600', 10)

/**
 * [Stratégie « node »] Trouve le secouriste disponible le plus proche.
 * Charge TOUS les secouristes en service puis calcule la distance Haversine
 * côté application. Simple, mais en O(n) : ne passe pas à l'échelle.
 */
async function trouverSecouristePlusProche(latitude, longitude, typeIncident, excludeIds = []) {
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
      AND s.position IS NOT NULL
      AND u.actif = TRUE
      AND o.statut_verification = 'verifie'
      AND uo.actif = TRUE
      AND $1::type_incident_enum = ANY(o.domaines)
      AND s.id <> ALL($2::uuid[])
      AND s.derniere_maj_pos > NOW() - make_interval(secs => $3)
  `, [typeIncident, excludeIds, DELAI_SANS_NOUVELLES_S])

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
    if (dist <= RAYON_MAX_DISPATCH_M && dist < distanceMin) {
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
async function trouverSecouristePlusProcheIndexe(latitude, longitude, typeIncident, excludeIds = []) {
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
      AND s.position IS NOT NULL
      AND u.actif = TRUE
      AND o.statut_verification = 'verifie'
      AND uo.actif = TRUE
      AND $3::type_incident_enum = ANY(o.domaines)
      AND s.id <> ALL($4::uuid[])
      AND s.derniere_maj_pos > NOW() - make_interval(secs => $6)
      AND ST_DWithin(s.position::geography, ${point}::geography, $5)
    ORDER BY s.position <-> ${point}
    LIMIT 1
  `, [latitude, longitude, typeIncident, excludeIds, RAYON_MAX_DISPATCH_M, DELAI_SANS_NOUVELLES_S])
}

/**
 * Sélectionne la stratégie de recherche selon STRATEGIE_RECHERCHE.
 */
function trouverSecouriste(latitude, longitude, typeIncident, excludeIds = []) {
  return STRATEGIE === 'sql'
    ? trouverSecouristePlusProcheIndexe(latitude, longitude, typeIncident, excludeIds)
    : trouverSecouristePlusProche(latitude, longitude, typeIncident, excludeIds)
}

/**
 * Cherche une alerte active du même type, dans un rayon de [RAYON_DOUBLON_M],
 * déjà prise en charge par un secouriste actuellement en intervention. Sert à
 * détecter le cas où plusieurs citoyens signalent le même événement : on
 * rattache la nouvelle alerte à l'intervention existante plutôt que de
 * dispatcher un second secouriste.
 */
async function trouverAlerteDoublon(latitude, longitude, typeIncident) {
  return db.oneOrNone(`
    SELECT a.id, a.secouriste_id, s.utilisateur_id, u.nom, u.prenom
    FROM alertes a
    JOIN secouristes s  ON s.id = a.secouriste_id
    JOIN utilisateurs u ON u.id = s.utilisateur_id
    WHERE a.statut NOT IN ('cloture', 'annulee')
      AND a.type_incident = $3::type_incident_enum
      AND s.statut = 'en_intervention'
      AND ST_DWithin(
        a.localisation::geography,
        ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography,
        $4
      )
    ORDER BY a.created_at ASC
    LIMIT 1
  `, [latitude, longitude, typeIncident, RAYON_DOUBLON_M])
}

/** Insère la tentative d'attribution (dans la transaction `t` si fournie) et renvoie son id. */
async function insererProposition(t, alerte, candidat) {
  const { id } = await t.one(`
    INSERT INTO tentatives_attribution
      (alerte_id, secouriste_id, distance_metres, latitude, longitude)
    VALUES ($1, $2, $3, $4, $5)
    RETURNING id
  `, [alerte.id, candidat.id, candidat.distance_metres, candidat.latitude, candidat.longitude])
  return id
}

/**
 * Repère de la notification d'une proposition. Une même alerte peut être reproposée au
 * même secouriste : la fin de la première ne doit pas effacer la seconde.
 */
const repereProposition = (tentativeId) => `proposition-${tentativeId}`

/**
 * Publie la proposition au secouriste sur son topic personnel. [refusPrecedents]
 * est le nombre de secouristes déjà sollicités avant lui pour cette alerte
 * (déclinés ou expirés) : son application indique que la proposition n'est pas neuve.
 */
function publierProposition(alerte, candidat, tentativeId, refusPrecedents = 0) {
  publish(`notifications/secouriste/${candidat.utilisateur_id}`, {
    type:             'nouvelle_alerte',
    alerte_id:        alerte.id,
    type_incident:    alerte.type_incident,
    latitude:         alerte.latitude,
    longitude:        alerte.longitude,
    description:      alerte.description ?? null,
    precision_m:      alerte.precision_m ?? null,
    position_at:      alerte.position_at ?? null,
    distance_m:       candidat.distance_metres,
    refus_precedents: refusPrecedents,
    timestamp:        new Date().toISOString()
  }, { qos: 1 })
  prevenir(candidat.utilisateur_id, 'proposition', alerte.id, {
    duree: DELAI_PROPOSITION_S, repere: repereProposition(tentativeId)
  })
}

/** Enregistre une tentative d'attribution pour [candidat] et la lui publie. */
async function proposerA(alerte, candidat, refusPrecedents = 0) {
  const tentativeId = await insererProposition(db, alerte, candidat)
  publierProposition(alerte, candidat, tentativeId, refusPrecedents)
}

/**
 * Aucun secouriste disponible dans le rayon. La première fois seulement, on date
 * l'escalade (visible dans l'espace admin) et on prévient le citoyen, dont l'app
 * affiche alors les numéros d'urgence. Les tentatives suivantes du balayage ne
 * renvoient pas le message.
 */
async function escalader(alerte) {
  const maj = await db.oneOrNone(`
    UPDATE alertes a
    SET escaladee_at = NOW()
    FROM citoyens c
    WHERE a.id = $1
      AND c.id = a.citoyen_id
      AND a.escaladee_at IS NULL
    RETURNING c.utilisateur_id AS citoyen_utilisateur_id
  `, [alerte.id])
  if (!maj) return
  publish(`notifications/citoyen/${maj.citoyen_utilisateur_id}`, {
    alerte_id: alerte.id,
    statut:    'en_attente',
    escalade:  'aucun_secouriste',
    timestamp: new Date().toISOString()
  }, { qos: 1 })
  prevenir(maj.citoyen_utilisateur_id, 'escalade', alerte.id)
  console.warn(`Alerte ${alerte.id} : aucun secouriste disponible dans ${RAYON_MAX_DISPATCH_M} m — escaladée`)
}

/**
 * Relance le dispatch d'une alerte vers le prochain candidat. Sont exclus les
 * secouristes qui ont décliné, ceux qui ont une proposition ouverte, et ceux dont
 * la proposition a expiré depuis moins de RESOLLICITATION_APRES_S.
 *
 * Transaction avec l'alerte verrouillée : on ne propose que si elle attend
 * toujours un secouriste ET qu'aucune proposition n'est ouverte. Ainsi le
 * balayage périodique, un refus et une expiration simultanés ne peuvent pas
 * solliciter deux secouristes pour la même alerte. Sans candidat : escalade.
 * Renvoie le secouriste sollicité (ou null).
 */
async function relancerDispatch(alerte) {
  const resultat = await db.tx(async t => {
    const a = await t.oneOrNone(
      'SELECT statut, secouriste_id FROM alertes WHERE id = $1 FOR UPDATE',
      [alerte.id]
    )
    if (!a || a.statut !== 'en_attente' || a.secouriste_id) return { etat: 'inutile' }

    const ouverte = await t.oneOrNone(
      `SELECT 1 FROM tentatives_attribution WHERE alerte_id = $1 AND statut = 'proposee' LIMIT 1`,
      [alerte.id]
    )
    if (ouverte) return { etat: 'inutile' }

    const exclus = await t.manyOrNone(`
      SELECT DISTINCT secouriste_id FROM tentatives_attribution
      WHERE alerte_id = $1
        AND NOT (statut = 'expiree' AND decided_at < NOW() - make_interval(secs => $2))
    `, [alerte.id, RESOLLICITATION_APRES_S])
    const excludeIds = exclus.map(e => e.secouriste_id)

    const candidat = await trouverSecouriste(alerte.latitude, alerte.longitude, alerte.type_incident, excludeIds)
    if (!candidat) return { etat: 'aucun' }

    const tentativeId = await insererProposition(t, alerte, candidat)
    return { etat: 'propose', candidat, tentativeId, refus: excludeIds.length }
  })

  if (resultat.etat === 'aucun') await escalader(alerte)
  if (resultat.etat !== 'propose') return null

  const { candidat, tentativeId, refus } = resultat
  publierProposition(alerte, candidat, tentativeId, refus)
  // Identifiants seulement : le journal ne contient pas le nom du secouriste.
  console.log(`Alerte ${alerte.id} re-proposée → secouriste ${candidat.id} (${Math.round(candidat.distance_metres)} m, ${refus} refus)`)
  publish(`alertes/nouvelle/${alerte.id}`, {
    id: alerte.id, type_incident: alerte.type_incident,
    latitude: alerte.latitude, longitude: alerte.longitude,
    secouriste_id: candidat.id, distance_m: candidat.distance_metres
  }, { qos: 2 })
  return candidat
}

/**
 * Balayage périodique : re-propose les alertes qui attendent toujours un
 * secouriste sans proposition ouverte (personne dans le rayon au moment de
 * l'alerte, tous ont décliné…). Dès qu'un secouriste passe en service à
 * proximité, il reçoit la proposition. Les alertes de moins de 30 s sont
 * laissées au dispatch initial, encore en cours.
 */
async function relancerAlertesSansSecouriste() {
  const alertes = await db.manyOrNone(`
    SELECT a.id, a.type_incident, a.latitude, a.longitude, a.description,
           a.precision_m, a.position_at
    FROM alertes a
    WHERE a.statut = 'en_attente'
      AND a.secouriste_id IS NULL
      AND a.created_at < NOW() - INTERVAL '30 seconds'
      AND a.created_at > NOW() - make_interval(hours => $1)
      AND NOT EXISTS (
        SELECT 1 FROM tentatives_attribution t
        WHERE t.alerte_id = a.id AND t.statut = 'proposee'
      )
    ORDER BY a.created_at
  `, [DUREE_RELANCE_H])

  let relancees = 0
  for (const a of alertes) {
    if (await relancerDispatch(a)) relancees++
  }
  return relancees
}

/**
 * Expire les propositions restées sans réponse au-delà de
 * [DELAI_PROPOSITION_S] et relance chaque alerte concernée vers le
 * secouriste suivant. Le secouriste qui n'a pas répondu est prévenu
 * (message `proposition_expiree`) pour que son application retire la
 * proposition devenue caduque. Appelée périodiquement par le serveur ;
 * renvoie le nombre de propositions expirées (journaux et tests).
 */
async function expirerPropositions() {
  const expirees = await db.manyOrNone(`
    UPDATE tentatives_attribution t
    SET statut = 'expiree', decided_at = NOW()
    FROM alertes a, secouristes s
    WHERE t.alerte_id = a.id
      AND s.id = t.secouriste_id
      AND t.statut = 'proposee'
      AND t.created_at < NOW() - make_interval(secs => $1)
      AND a.statut = 'en_attente'
    RETURNING t.id AS tentative_id, t.alerte_id, s.utilisateur_id AS secouriste_utilisateur_id,
              a.type_incident, a.latitude, a.longitude, a.description,
              a.precision_m, a.position_at
  `, [DELAI_PROPOSITION_S])

  for (const exp of expirees) {
    publish(`notifications/secouriste/${exp.secouriste_utilisateur_id}`, {
      type:      'proposition_expiree',
      alerte_id: exp.alerte_id,
      timestamp: new Date().toISOString()
    }, { qos: 1 })
    prevenir(exp.secouriste_utilisateur_id, 'proposition_expiree', exp.alerte_id, {
      repere: repereProposition(exp.tentative_id)
    })

    const suivant = await relancerDispatch({
      id:            exp.alerte_id,
      type_incident: exp.type_incident,
      latitude:      exp.latitude,
      longitude:     exp.longitude,
      description:   exp.description,
      precision_m:   exp.precision_m,
      position_at:   exp.position_at
    })
    console.log(
      suivant
        ? `Proposition expirée (alerte ${exp.alerte_id}) — relancée vers ${suivant.prenom} ${suivant.nom}`
        : `Proposition expirée (alerte ${exp.alerte_id}) — plus aucun candidat, topic général`
    )
  }

  return expirees.length
}

/**
 * Crée une nouvelle alerte
 * Enregistre en BDD, publie via MQTT, notifie les proches
 */
/**
 * Heure donnée par le téléphone (SOS ou mesure de la position), retenue seulement si elle est plausible : horloge
 * d'un téléphone parfois fausse, et un SOS mis en attente plus de 24 h n'a plus de
 * sens. Hors de [maintenant - 24 h, maintenant + 5 min] : ignorée (null).
 */
function heureDeclenchementPlausible(declencheeAt) {
  if (!declencheeAt) return null
  const t = new Date(declencheeAt).getTime()
  if (Number.isNaN(t)) return null
  const maintenant = Date.now()
  if (t > maintenant + 5 * 60 * 1000 || t < maintenant - 24 * 3600 * 1000) return null
  return new Date(t)
}

/** Alerte déjà créée avec cette clé client (rejeu après une réponse perdue). */
async function alerteDejaRecue(citoyenProfilId, cleClient) {
  if (!cleClient) return null
  return db.oneOrNone(`
    SELECT id, citoyen_id, type_incident, statut, latitude, longitude, description, created_at,
           precision_m, position_at
    FROM alertes
    WHERE citoyen_id = $1 AND cle_client = $2
  `, [citoyenProfilId, cleClient])
}

async function creerAlerte({
  citoyenId, typeIncident, latitude, longitude, description, cleClient, declencheeAt,
  precisionM = null, positionAt = null
}) {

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

  // SOS rejoué par l'app (la réponse à la première tentative s'est perdue) : on
  // renvoie l'alerte déjà créée, sans nouveau dispatch. Vérifié AVANT la règle
  // « une seule alerte active », que cette même alerte ferait échouer.
  const dejaRecue = await alerteDejaRecue(citoyen.id, cleClient)
  if (dejaRecue) return { alerte: dejaRecue, secouriste: null, rejouee: true }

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
  const MESSAGE_DEJA_ACTIVE = 'Vous avez déjà une alerte en cours. Annulez-la ou attendez sa clôture avant d\'en créer une nouvelle.'
  if (alerteActive) {
    const err = new Error(MESSAGE_DEJA_ACTIVE)
    err.status = 409
    throw err
  }

  // Enregistrer l'alerte en base. Deux envois simultanés passent tous deux la
  // vérification ci-dessus : l'index unique partiel (migration 012) refuse alors
  // le second, traduit lui aussi en 409.
  const alerte = await db.one(`
    INSERT INTO alertes
      (citoyen_id, type_incident, statut, localisation, latitude, longitude, description,
       cle_client, declenchee_at, precision_m, position_at)
    VALUES
      ($1, $2, 'en_attente',
       ST_SetSRID(ST_MakePoint($4, $3), 4326),
       $3, $4, $5, $6, $7, $8, $9)
    RETURNING
      id, citoyen_id, type_incident, statut,
      latitude, longitude, description, created_at, precision_m, position_at
  `, [citoyen.id, typeIncident, latitude, longitude, description || null,
      cleClient || null, heureDeclenchementPlausible(declencheeAt),
      precisionM, heureDeclenchementPlausible(positionAt)]).catch(async err => {
    if (err.code !== '23505') throw err
    // Deux tentatives du même SOS arrivées en même temps : la seconde viole l'un
    // des deux index uniques (selon l'ordre de vérification de PostgreSQL) et
    // retrouve la première.
    const premiere = await alerteDejaRecue(citoyen.id, cleClient)
    if (premiere) return { rejouee: premiere }
    if (err.constraint === 'idx_alertes_une_active_par_citoyen') {
      const doublon = new Error(MESSAGE_DEJA_ACTIVE)
      doublon.status = 409
      throw doublon
    }
    throw err
  })
  if (alerte.rejouee) return { alerte: alerte.rejouee, secouriste: null, rejouee: true }

  // Doublon géographique : un secouriste est-il déjà en intervention sur une
  // alerte active du même type, à proximité (RAYON_DOUBLON_M) ? Cas typique :
  // plusieurs citoyens signalent le même événement. On rattache alors la
  // nouvelle alerte à cette intervention au lieu de dispatcher un 2e secouriste.
  const doublon = await trouverAlerteDoublon(latitude, longitude, typeIncident)

  let secouriste = null
  if (doublon) {
    await db.none(
      'UPDATE alertes SET secouriste_id = $1, alerte_liee_id = $2 WHERE id = $3',
      [doublon.secouriste_id, doublon.id, alerte.id]
    )
    secouriste = { id: doublon.secouriste_id, nom: doublon.nom, prenom: doublon.prenom, distance_metres: null }

    publish(`alertes/nouvelle/${alerte.id}`, {
      id: alerte.id, type_incident: alerte.type_incident,
      latitude: alerte.latitude, longitude: alerte.longitude,
      description: alerte.description, created_at: alerte.created_at,
      precision_m: alerte.precision_m, position_at: alerte.position_at,
      secouriste_id: doublon.secouriste_id, alerte_liee_id: doublon.id
    }, { qos: 2 })

    publish(`notifications/secouriste/${doublon.utilisateur_id}`, {
      type:          'alerte_liee',
      alerte_id:     alerte.id,
      alerte_principale_id: doublon.id,
      type_incident: alerte.type_incident,
      latitude:      alerte.latitude,
      longitude:     alerte.longitude,
      description:   alerte.description,
      precision_m:   alerte.precision_m,
      position_at:   alerte.position_at,
      timestamp:     new Date().toISOString()
    }, { qos: 1 })
    prevenir(doublon.utilisateur_id, 'alerte_liee', alerte.id)

    console.log(`Alerte ${alerte.id} rattachée à l'intervention ${doublon.id} (doublon géo)`)
  } else {
    // Chercher le secouriste le plus proche (stratégie configurable) et lui
    // PROPOSER l'alerte (il doit accepter/décliner via /repondre) — on ne lui
    // assigne plus directement, pour garder un audit des refus.
    const candidat = await trouverSecouriste(latitude, longitude, typeIncident)

    const payloadAlerte = {
      id:            alerte.id,
      type_incident: alerte.type_incident,
      latitude:      alerte.latitude,
      longitude:     alerte.longitude,
      description:   alerte.description,
      created_at:    alerte.created_at,
      precision_m:   alerte.precision_m,
      position_at:   alerte.position_at,
      secouriste_id: candidat?.id || null,
      distance_m:    candidat?.distance_metres || null
    }

    if (candidat) {
      secouriste = candidat
      publish(`alertes/nouvelle/${alerte.id}`, payloadAlerte, { qos: 2 })
      // Notification ciblée au secouriste le plus proche : son app reçoit en temps réel
      // « proposition d'intervention » sur son topic personnel (QoS 1). Il doit
      // répondre via PATCH /api/alertes/:id/repondre, sinon la proposition expire
      // (voir expirerPropositions) et l'alerte est relancée vers le suivant.
      await proposerA(alerte, candidat, 0)
      console.log(`Alerte ${alerte.id} proposée → secouriste ${candidat.id} (${Math.round(candidat.distance_metres)} m)`)
    } else {
      // Personne dans le rayon : citoyen prévenu, alerte re-proposée par le
      // balayage périodique dès qu'un secouriste se libère.
      await escalader(alerte)
    }
  }

  await prevenirProches(alerte, citoyen)

  // NB : on n'insère plus une ligne `notifications` par secouriste en service à
  // chaque alerte (contenu générique jamais relu, 1,3 M lignes en dev après les
  // tests de charge). La trace utile est dans tentatives_attribution.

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

// Rang des statuts « en cours » : une intervention ne fait qu'avancer.
const RANG_STATUT = { en_attente: 0, en_cours: 1, en_route: 2, sur_place: 3 }
const STATUTS_TERMINES = ['cloture', 'annulee']

/**
 * Transition de statut permise ? Jamais depuis un état terminé ; l'annulation
 * est possible tant que l'alerte n'est pas terminée ; la clôture seulement une
 * fois l'intervention démarrée ; sinon, uniquement vers l'avant
 * (en_attente → en_cours → en_route → sur_place).
 */
function transitionAutorisee(actuel, cible) {
  if (STATUTS_TERMINES.includes(actuel)) return false
  if (cible === 'annulee') return true
  if (cible === 'cloture') return RANG_STATUT[actuel] >= 1
  return RANG_STATUT[cible] > RANG_STATUT[actuel]
}

/**
 * Clôt les propositions encore ouvertes d'une alerte (annulation) et les renvoie
 * avec l'utilisateur_id des secouristes concernés, pour qu'on les prévienne. Le type
 * statut_tentative_enum n'a pas de valeur « annulee » : « expiree » + decided_at
 * suffit à l'audit (la proposition n'a jamais reçu de réponse).
 */
async function cloreTentativesOuvertes(t, alerteId) {
  return t.manyOrNone(`
    UPDATE tentatives_attribution ta
    SET statut = 'expiree', decided_at = NOW()
    FROM secouristes s
    WHERE ta.alerte_id = $1
      AND ta.statut = 'proposee'
      AND s.id = ta.secouriste_id
    RETURNING ta.id AS tentative_id, s.utilisateur_id
  `, [alerteId])
}

/**
 * Ce que doit apprendre le secouriste à qui une alerte annulée était confiée. À lire
 * après libererSecouristeSiDisponible, dans la même transaction : plusieurs signalements
 * d'un même incident lui sont confiés ensemble, et les autres restent peut-être actifs.
 */
function lireMissionRetiree(t, alerteId, secouristeId) {
  return t.one(`
    SELECT
      EXISTS (
        SELECT 1 FROM alertes WHERE secouriste_id = $2 AND statut NOT IN ('cloture', 'annulee')
      ) AS autre_mission,
      (SELECT id FROM tentatives_attribution
        WHERE alerte_id = $1 AND secouriste_id = $2 AND statut = 'acceptee'
        ORDER BY created_at DESC LIMIT 1) AS tentative_id
  `, [alerteId, secouristeId])
}

/** Prévient, par Firebase ou Apple, les secouristes concernés par l'annulation d'une alerte. */
function prevenirAnnulation(alerteId, { proposes, secouristeUserId, missionRetiree }) {
  for (const { utilisateur_id, tentative_id } of proposes) {
    prevenir(utilisateur_id, 'proposition_annulee', alerteId, { repere: repereProposition(tentative_id) })
  }
  if (!missionRetiree) return
  const { autre_mission, tentative_id } = missionRetiree
  prevenir(secouristeUserId, autre_mission ? 'signalement_annule' : 'mission_annulee', alerteId,
    tentative_id ? { repere: repereProposition(tentative_id) } : {})
}

// À appeler après avoir terminé l'alerte, dans la même transaction.
async function libererSecouristeSiDisponible(t, secouristeId) {
  if (!secouristeId) return

  // Deux alertes liées peuvent se terminer simultanément. Attendre le verrou
  // avant de relire les alertes restantes dans une nouvelle requête.
  await t.one('SELECT id FROM secouristes WHERE id = $1 FOR UPDATE', [secouristeId])
  await t.none(`
    UPDATE secouristes
    SET statut = 'en_service'
    WHERE id = $1
      AND statut = 'en_intervention'
      AND NOT EXISTS (
        SELECT 1 FROM alertes
        WHERE secouriste_id = $1 AND statut NOT IN ('cloture', 'annulee')
      )
  `, [secouristeId])
}

/**
 * Met à jour le statut d'une alerte et notifie le citoyen via MQTT.
 *
 * Seul le secouriste ASSIGNÉ à l'alerte peut la faire avancer (l'admin passe
 * outre l'assignation, pas les règles de transition). Il n'y a plus de
 * réassignation implicite sur `en_cours` : l'assignation passe uniquement par
 * /repondre (acceptation) ou par le rattachement d'un doublon géographique.
 * Tout se fait dans une transaction, l'alerte verrouillée (FOR UPDATE), pour
 * que deux mises à jour simultanées ne se croisent pas ; les publications MQTT
 * partent après validation.
 */
async function mettreAJourStatut({ alerteId, statut, utilisateur }) {

  const statutsValides = ['en_cours', 'en_route', 'sur_place', 'cloture', 'annulee']
  if (!statutsValides.includes(statut)) {
    const err = new Error(`Statut invalide : ${statut}`)
    err.status = 400
    throw err
  }

  const { alerte, alerteMaj, proposesANotifier, missionRetiree } = await db.tx(async t => {
    const alerte = await t.oneOrNone(`
      SELECT
        a.id, a.citoyen_id, a.secouriste_id,
        a.type_incident, a.latitude, a.longitude,
        a.statut, a.created_at, a.prise_en_charge_at,
        c.utilisateur_id AS citoyen_utilisateur_id,
        s.utilisateur_id AS secouriste_utilisateur_id
      FROM alertes a
      JOIN citoyens c         ON c.id = a.citoyen_id
      LEFT JOIN secouristes s ON s.id = a.secouriste_id
      WHERE a.id = $1
      FOR UPDATE OF a
    `, [alerteId])

    if (!alerte) {
      const err = new Error('Alerte introuvable')
      err.status = 404
      throw err
    }
    if (utilisateur.role !== 'admin' && alerte.secouriste_utilisateur_id !== utilisateur.id) {
      const err = new Error('Cette alerte ne vous est pas assignée')
      err.status = 403
      throw err
    }
    if (!transitionAutorisee(alerte.statut, statut)) {
      const err = new Error(`Changement de statut impossible : ${alerte.statut} vers ${statut}`)
      err.status = 409
      throw err
    }

    // Première entrée dans un statut « pris en charge » : on date la prise en charge.
    const priseEnCharge = (RANG_STATUT[statut] >= 1 && !alerte.prise_en_charge_at) ? new Date() : null
    const cloture       = statut === 'cloture' ? new Date() : null
    const annulation    = statut === 'annulee' ? new Date() : null

    const alerteMaj = await t.one(`
      UPDATE alertes
      SET statut             = $1,
          prise_en_charge_at = COALESCE(prise_en_charge_at, $2),
          cloture_at         = COALESCE($3, cloture_at),
          annulee_at         = COALESCE($5, annulee_at)
      WHERE id = $4
      RETURNING id, statut, prise_en_charge_at, cloture_at
    `, [statut, priseEnCharge, cloture, alerteId, annulation])

    const secouristeId = alerte.secouriste_id

    // Le secouriste devient indisponible pour un nouveau dispatch tant qu'il
    // n'a pas clôturé/annulé son intervention courante.
    if (statut === 'en_cours' && secouristeId) {
      await t.none(`UPDATE secouristes SET statut = 'en_intervention' WHERE id = $1`, [secouristeId])
    }

    if (STATUTS_TERMINES.includes(statut)) {
      await libererSecouristeSiDisponible(t, secouristeId)
    }

    // Annulation d'une alerte encore proposée : les propositions ouvertes tombent.
    const proposesANotifier = statut === 'annulee'
      ? await cloreTentativesOuvertes(t, alerteId)
      : []
    // Le secouriste qui annule lui-même n'a rien à apprendre.
    const missionRetiree = statut === 'annulee' && secouristeId &&
      alerte.secouriste_utilisateur_id !== utilisateur.id
      ? await lireMissionRetiree(t, alerteId, secouristeId)
      : null

    // Clôture : historiser dans PostGIS, avec la durée réelle d'intervention.
    if (statut === 'cloture') {
      const debut = alerteMaj.prise_en_charge_at
      const duree = debut
        ? `${Math.round((Date.now() - new Date(debut).getTime()) / 60000)} minutes`
        : null

      await t.none(`
        INSERT INTO historique_incidents
          (alerte_id, localisation, type_incident, duree_intervention, horodatage_cloture)
        VALUES
          ($1,
           ST_SetSRID(ST_MakePoint($3, $2), 4326),
           $4,
           $5::INTERVAL,
           NOW())
      `, [alerteId, alerte.latitude, alerte.longitude, alerte.type_incident, duree])
    }

    return { alerte, alerteMaj, proposesANotifier, missionRetiree }
  })

  if (statut === 'cloture') console.log(`Incident historisé dans PostGIS — alerte ${alerteId}`)

  // Pour les statuts « pris en charge », joindre le secouriste assigné + sa position
  // afin que l'app citoyen puisse l'afficher/suivre sur la carte (et s'abonner à son
  // flux de position sur `suivi/citoyen/{id}`). Position nulle si non encore connue.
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
        id:           sec.utilisateur_id, // user id (expéditeur des positions sur suivi/citoyen/{id})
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
  prevenir(alerte.citoyen_utilisateur_id, statut, alerteId)
  if (statut === 'annulee') prevenirSuite(alerteId, 'annule')
  else if (statut === 'cloture') prevenirSuite(alerteId, 'termine')
  else if (!alerte.prise_en_charge_at) prevenirSuite(alerteId, 'secouru')

  // Secouristes à qui l'alerte était encore proposée : retirer la proposition.
  for (const { utilisateur_id } of proposesANotifier) {
    publish(`notifications/secouriste/${utilisateur_id}`,
      { alerte_id: alerteId, statut: 'annulee', timestamp: new Date().toISOString() },
      { qos: 1 })
  }
  prevenirAnnulation(alerteId, {
    proposes: proposesANotifier, secouristeUserId: alerte.secouriste_utilisateur_id, missionRetiree
  })

  return alerteMaj
}

/**
 * Le secouriste proposé répond à une alerte : 'accepter' le prend en charge
 * (passe en_intervention, lui assigne l'alerte) ; 'decliner' trace le refus
 * dans l'audit (avec sa distance/position au moment de la proposition) et
 * relance le dispatch vers le prochain candidat, en excluant tous les
 * secouristes déjà sollicités pour cette alerte.
 *
 * Transaction + alerte verrouillée, et la tentative n'est modifiée que si elle
 * est ENCORE « proposee » : si le balayage d'expiration ou une annulation est
 * passé juste avant, la réponse arrive trop tard (409) au lieu de produire
 * deux secouristes assignés à la même alerte.
 */
async function repondreAttribution({ alerteId, secouristeUserId, decision }) {
  if (!['accepter', 'decliner'].includes(decision)) {
    const err = new Error(`Décision invalide : ${decision}`)
    err.status = 400
    throw err
  }

  const resultat = await db.tx(async t => {
    const sec = await t.oneOrNone(
      'SELECT id, utilisateur_id FROM secouristes WHERE utilisateur_id = $1',
      [secouristeUserId]
    )
    if (!sec) {
      const err = new Error('Profil secouriste introuvable')
      err.status = 404
      throw err
    }

    const alerte = await t.oneOrNone(
      `SELECT id, statut, secouriste_id, alerte_liee_id, type_incident, latitude, longitude, description
       FROM alertes WHERE id = $1 FOR UPDATE`,
      [alerteId]
    )
    if (!alerte) {
      const err = new Error('Alerte introuvable')
      err.status = 404
      throw err
    }

    // Une réponse perdue peut amener le titulaire à répéter son acceptation
    // avant le démarrage. Le verrou garantit une seule écriture dans l’audit.
    if (alerte.secouriste_id) {
      const reprise = decision === 'accepter' && alerte.statut === 'en_attente' &&
        alerte.secouriste_id === sec.id && !alerte.alerte_liee_id
      if (reprise) return { statut: 'acceptee' }

      const err = new Error('Cette alerte est déjà attribuée')
      err.status = 409
      throw err
    }

    const tentative = await t.oneOrNone(`
      UPDATE tentatives_attribution
      SET statut = $3, decided_at = NOW()
      WHERE id = (
          SELECT id FROM tentatives_attribution
          WHERE alerte_id = $1 AND secouriste_id = $2 AND statut = 'proposee'
          ORDER BY created_at DESC LIMIT 1
        )
        AND statut = 'proposee'
      RETURNING id
    `, [alerteId, sec.id, decision === 'accepter' ? 'acceptee' : 'declinee'])
    if (!tentative) {
      const err = new Error('Aucune proposition en attente pour ce secouriste sur cette alerte')
      err.status = 409
      throw err
    }

    if (decision === 'accepter') {
      if (alerte.statut !== 'en_attente') {
        // La transaction est annulée : la tentative reste telle quelle.
        const err = new Error('Cette alerte n\'est plus disponible')
        err.status = 409
        throw err
      }
      await t.none('UPDATE alertes SET secouriste_id = $1 WHERE id = $2', [sec.id, alerteId])
      await t.none(`UPDATE secouristes SET statut = 'en_intervention' WHERE id = $1`, [sec.id])
      return { statut: 'acceptee' }
    }

    return { statut: 'declinee', alerte }
  })

  if (resultat.statut === 'acceptee') return resultat

  // decliner — relancer vers le prochain candidat, seulement si l'alerte attend
  // toujours un secouriste (pas déjà prise en charge, annulée ou clôturée).
  const { alerte } = resultat
  const suivant = (alerte.statut === 'en_attente' && !alerte.secouriste_id)
    ? await relancerDispatch(alerte)
    : null

  return { statut: 'declinee', secouriste_suivant_id: suivant?.id || null }
}

/**
 * Propositions auxquelles ce secouriste peut encore répondre. Les secondes restantes
 * sont calculées ici : l'horloge d'un téléphone peut être fausse.
 */
async function listerPropositions(secouristeUserId) {
  return db.manyOrNone(`
    SELECT
      t.id AS tentative_id, t.distance_metres, t.created_at AS proposee_at,
      GREATEST(0, CEIL($2 - EXTRACT(EPOCH FROM NOW() - t.created_at)))::int AS secondes_restantes,
      a.id AS alerte_id, a.type_incident, a.latitude, a.longitude, a.description,
      a.precision_m, a.position_at,
      (SELECT COUNT(*)::int FROM tentatives_attribution t2
        WHERE t2.alerte_id = a.id
          AND t2.statut IN ('declinee', 'expiree')) AS refus_precedents
    FROM tentatives_attribution t
    JOIN secouristes s ON s.id = t.secouriste_id
    JOIN alertes a     ON a.id = t.alerte_id
    WHERE s.utilisateur_id = $1
      AND t.statut = 'proposee'
      AND a.statut = 'en_attente'
    ORDER BY t.created_at DESC
  `, [secouristeUserId, DELAI_PROPOSITION_S])
}

/**
 * Où en est la dernière proposition faite à ce secouriste pour cette alerte, pour
 * que son application explique pourquoi elle a disparu. Renvoie null si l'alerte ne
 * lui a jamais été proposée. Rien n'est dit de l'alerte elle-même ni du citoyen.
 */
async function etatProposition(alerteId, secouristeUserId) {
  return db.oneOrNone(`
    SELECT CASE
      WHEN t.statut IN ('acceptee', 'declinee')                     THEN t.statut::text
      WHEN a.statut = 'annulee'                                     THEN 'annulee'
      WHEN a.secouriste_id IS NOT NULL AND a.secouriste_id <> s.id  THEN 'attribuee'
      ELSE t.statut::text
    END AS etat
    FROM tentatives_attribution t
    JOIN secouristes s ON s.id = t.secouriste_id
    JOIN alertes a     ON a.id = t.alerte_id
    WHERE t.alerte_id = $1 AND s.utilisateur_id = $2
    ORDER BY t.created_at DESC
    LIMIT 1
  `, [alerteId, secouristeUserId])
}

// Celle du secouriste, ou celle notée sur l'alerte quand son compte a été supprimé.
const ORGANISATION_INTERVENUE = `LEFT JOIN secouristes s ON s.id = a.secouriste_id
    LEFT JOIN organisations o ON o.id = COALESCE(s.organisation_id, a.organisation_id)`

/**
 * Récupère les alertes avec filtres optionnels. Le citoyen est vide si son compte a été supprimé.
 */
async function listerAlertes({ statut, limite = 50, offset = 0 } = {}) {
  const whereClause = statut ? 'WHERE a.statut = $3' : ''
  const params      = statut
    ? [limite, offset, statut]
    : [limite, offset]

  return db.manyOrNone(`
    SELECT
      a.id, a.type_incident, a.statut,
      a.latitude, a.longitude, a.description, a.precision_m, a.position_at,
      a.created_at, a.declenchee_at, a.prise_en_charge_at, a.cloture_at, a.escaladee_at,
      u.nom      AS citoyen_nom,
      u.prenom   AS citoyen_prenom,
      u.telephone AS citoyen_telephone,
      o.nom      AS organisation_nom
    FROM alertes a
    LEFT JOIN citoyens  c ON c.id = a.citoyen_id
    LEFT JOIN utilisateurs u ON u.id = c.utilisateur_id
    ${ORGANISATION_INTERVENUE}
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
      (a.secouriste_id IS NOT NULL) AS attribuee,
      a.latitude, a.longitude, a.description, a.precision_m, a.position_at,
      a.created_at, a.declenchee_at, a.prise_en_charge_at, a.cloture_at, a.annulee_at,
      a.rapport_texte, a.rapport_at,
      (a.rapport_fichier IS NOT NULL) AS a_rapport_fichier, a.rapport_octets, ${AJOUTS},
      u.nom      AS citoyen_nom,
      u.prenom   AS citoyen_prenom,
      u.telephone AS citoyen_telephone,
      o.nom      AS organisation_nom
    FROM alertes a
    LEFT JOIN citoyens  c ON c.id = a.citoyen_id
    LEFT JOIN utilisateurs u ON u.id = c.utilisateur_id
    ${ORGANISATION_INTERVENUE}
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
 * Les propositions encore ouvertes sont closes (sinon le secouriste proposé
 * pourrait encore « accepter » une alerte annulée), et les secouristes concernés
 * sont prévenus pour retirer la bannière de leur application.
 */
async function annulerParCitoyen({ alerteId, citoyenUserId }) {
  const { alerte, alerteMaj, proposes, missionRetiree } = await db.tx(async t => {
    const alerte = await t.oneOrNone(`
      SELECT
        a.id, a.statut, a.secouriste_id,
        c.utilisateur_id AS citoyen_utilisateur_id,
        s.utilisateur_id AS secouriste_utilisateur_id
      FROM alertes a
      JOIN citoyens c     ON c.id = a.citoyen_id
      LEFT JOIN secouristes s ON s.id = a.secouriste_id
      WHERE a.id = $1
      FOR UPDATE OF a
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

    const alerteMaj = await t.one(
      `UPDATE alertes SET statut = 'annulee', annulee_at = NOW() WHERE id = $1 RETURNING id, statut`,
      [alerteId]
    )
    // L'acceptation affecte déjà le secouriste avant le passage à en_cours.
    await libererSecouristeSiDisponible(t, alerte.secouriste_id)
    const proposes = await cloreTentativesOuvertes(t, alerteId)
    const missionRetiree = alerte.secouriste_id
      ? await lireMissionRetiree(t, alerteId, alerte.secouriste_id)
      : null
    return { alerte, alerteMaj, proposes, missionRetiree }
  })

  const payload = { alerte_id: alerteId, statut: 'annulee', timestamp: new Date().toISOString() }
  publish(`notifications/citoyen/${alerte.citoyen_utilisateur_id}`, payload, { qos: 1 })
  prevenirSuite(alerteId, 'annule')

  // Secouriste rattaché (doublon géo) + secouristes à qui l'alerte était proposée.
  const aPrevenir = new Set(proposes.map(p => p.utilisateur_id))
  if (alerte.secouriste_utilisateur_id) aPrevenir.add(alerte.secouriste_utilisateur_id)
  for (const uid of aPrevenir) {
    publish(`notifications/secouriste/${uid}`, payload, { qos: 1 })
  }
  prevenirAnnulation(alerteId, {
    proposes, secouristeUserId: alerte.secouriste_utilisateur_id, missionRetiree
  })

  return alerteMaj
}

/**
 * Retire un SOS terminé de la liste du citoyen : une personne qui ouvre son téléphone ne
 * l'y verra plus. Les secours en gardent la trace. Répéter la demande est sans effet.
 */
async function masquerPourCitoyen({ alerteId, citoyenUserId }) {
  const alerte = await db.oneOrNone(`
    SELECT a.statut FROM alertes a JOIN citoyens c ON c.id = a.citoyen_id
    WHERE a.id = $1 AND c.utilisateur_id = $2
  `, [alerteId, citoyenUserId])
  if (!alerte) throw Object.assign(new Error('Alerte introuvable'), { status: 404 })
  if (!STATUTS_TERMINES.includes(alerte.statut)) {
    throw Object.assign(new Error('Ce SOS est encore en cours'), { status: 409 })
  }
  await db.none('UPDATE alertes SET masquee_at = COALESCE(masquee_at, NOW()) WHERE id = $1', [alerteId])
}

/** Interventions terminées d'un secouriste, de la plus récente à la plus ancienne. */
async function listerInterventions(secouristeUserId, { limite = 100, offset = 0 } = {}) {
  const alertes = await db.manyOrNone(`
    SELECT
      a.id, a.type_incident, a.statut,
      a.latitude, a.longitude, a.description, a.precision_m, a.position_at,
      a.created_at, a.prise_en_charge_at, a.cloture_at, a.annulee_at,
      a.rapport_texte, a.rapport_at,
      (a.rapport_fichier IS NOT NULL) AS a_rapport_fichier, a.rapport_octets, ${AJOUTS},
      u.nom AS citoyen_nom, u.prenom AS citoyen_prenom, u.telephone AS citoyen_telephone
    FROM alertes a
    JOIN secouristes s       ON s.id = a.secouriste_id
    LEFT JOIN citoyens c     ON c.id = a.citoyen_id
    LEFT JOIN utilisateurs u ON u.id = c.utilisateur_id
    WHERE s.utilisateur_id = $1 AND a.statut IN ('cloture', 'annulee')
    ORDER BY COALESCE(a.cloture_at, a.annulee_at) DESC NULLS LAST, a.created_at DESC, a.id
    LIMIT $2 OFFSET $3
  `, [secouristeUserId, limite, offset])
  return alertes.map(a => vueParSecouriste(a))
}

/**
 * Le compte connecté a-t-il le droit de lire cette alerte ? Le citoyen qui l'a
 * créée, le secouriste qui y est assigné ou à qui elle est proposée (il doit
 * pouvoir la voir sur la carte avant d'accepter), et l'admin.
 */
async function peutVoirAlerte(alerteId, utilisateur) {
  if (utilisateur.role === 'admin') return true
  const ligne = await db.oneOrNone(`
    SELECT 1
    FROM alertes a
    LEFT JOIN citoyens c    ON c.id = a.citoyen_id
    LEFT JOIN secouristes s ON s.id = a.secouriste_id
    WHERE a.id = $1
      AND (
        ($3 = 'citoyen' AND c.utilisateur_id = $2)
        OR ($3 = 'secouriste' AND (
              s.utilisateur_id = $2
              OR EXISTS (
                SELECT 1 FROM tentatives_attribution t
                JOIN secouristes s2 ON s2.id = t.secouriste_id
                WHERE t.alerte_id = a.id
                  AND t.statut = 'proposee'
                  AND s2.utilisateur_id = $2
              )
        ))
      )
  `, [alerteId, utilisateur.id, utilisateur.role])
  return !!ligne
}

module.exports = {
  creerAlerte,
  mettreAJourStatut,
  repondreAttribution,
  listerPropositions,
  etatProposition,
  annulerParCitoyen,
  listerAlertes,
  getAlerteById,
  masquerPourCitoyen,
  listerInterventions,
  peutVoirAlerte,
  trouverSecouristePlusProche,
  trouverSecouristePlusProcheIndexe,
  trouverSecouriste,
  trouverAlerteDoublon,
  expirerPropositions,
  relancerAlertesSansSecouriste
}