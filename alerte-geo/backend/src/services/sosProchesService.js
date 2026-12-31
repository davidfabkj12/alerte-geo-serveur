const { db } = require('../config/database')
const { publish } = require('../config/mqtt')
const { prevenir } = require('./telephoneService')

/**
 * SOS d'un citoyen vu par ses proches : qui est prévenu, ce qu'ils voient, ce qu'ils
 * répondent. La position n'est donnée que pendant le SOS, jamais avant ni après.
 */

// Appeler la victime peut la mettre en danger. « autre » en fait partie : c'est aussi
// ce qu'envoie l'application quand la personne n'a pas eu le temps de choisir.
const TYPES_DISCRETS = ['securite', 'autre']
const TERMINES = ['cloture', 'annulee']
// Au-delà, un SOS jamais clos ne montre plus rien aux proches.
const VISIBLE = '24 hours'
// Un proche dont le téléphone était éteint apprend le SOS, ou sa fin, en le rallumant.
const DUREE_NOTIFICATION_S = 6 * 3600

const estDiscret = type => TYPES_DISCRETS.includes(type)

/**
 * Lien encore valable entre l'auteur du SOS `a` et le proche prévenu `ap`. Retirer un
 * proche, ou l'écarter en cas d'agression, lui coupe aussi l'accès au SOS en cours.
 */
const LIEN = `
  JOIN proches p ON p.citoyen_id = a.citoyen_id
    AND p.proche_utilisateur_id = ap.utilisateur_id
    AND p.statut_invitation = 'accepte'
    AND NOT (p.sauf_agression AND a.type_incident::text = ANY($/discrets/))`

/** À la création du SOS. Ne rejette jamais : le SOS est déjà enregistré et proposé. */
async function prevenirProches(alerte, citoyen) {
  try {
    const discret = estDiscret(alerte.type_incident)
    const prevenus = await db.manyOrNone(`
      INSERT INTO alertes_proches (alerte_id, utilisateur_id)
      SELECT $1, p.proche_utilisateur_id
      FROM proches p JOIN utilisateurs u ON u.id = p.proche_utilisateur_id
      WHERE p.citoyen_id = $2 AND p.statut_invitation = 'accepte' AND u.actif
        AND NOT (p.sauf_agression AND $3)
      ON CONFLICT DO NOTHING
      RETURNING utilisateur_id
    `, [alerte.id, citoyen.id, discret])

    for (const { utilisateur_id } of prevenus) {
      publish(`proches/alerte/${utilisateur_id}`, {
        alerte_id:  alerte.id,
        citoyen_id: citoyen.id,
        nom:        citoyen.nom,
        prenom:     citoyen.prenom,
        latitude:   alerte.latitude,
        longitude:  alerte.longitude,
        type:       alerte.type_incident
      }, { qos: 2 })
      notifier(utilisateur_id, discret ? 'proche_sos_discret' : 'proche_sos', alerte.id, citoyen.prenom)
    }
  } catch (err) {
    console.error(`Proches non prévenus (alerte ${alerte.id}) :`, err.message)
  }
}

function notifier(utilisateurId, type, alerteId, prenom) {
  return prevenir(utilisateurId, type, alerteId, {
    prenom, duree: DUREE_NOTIFICATION_S, groupe: `sos-${alerteId}`
  })
}

/** Suite du SOS : 'secouru', 'annule' ou 'termine'. Ne rejette jamais. */
async function prevenirSuite(alerteId, suite) {
  try {
    const prevenus = await db.manyOrNone(`
      SELECT ap.utilisateur_id, a.type_incident, u.prenom
      FROM alertes_proches ap
      JOIN alertes a      ON a.id = ap.alerte_id
      JOIN citoyens c     ON c.id = a.citoyen_id
      JOIN utilisateurs u ON u.id = c.utilisateur_id
      ${LIEN}
      WHERE ap.alerte_id = $/alerteId/
    `, { alerteId, discrets: TYPES_DISCRETS })
    for (const { utilisateur_id, type_incident, prenom } of prevenus) {
      const discret = suite !== 'termine' && estDiscret(type_incident)
      notifier(utilisateur_id, `proche_${suite}${discret ? '_discret' : ''}`, alerteId, prenom)
    }
  } catch (err) {
    console.error(`Suite du SOS non transmise aux proches (alerte ${alerteId}) :`, err.message)
  }
}

/** SOS des proches de ce citoyen depuis 24 h, ceux en cours d'abord. */
async function listerSos(utilisateurId) {
  const lignes = await db.manyOrNone(`
    SELECT
      a.id AS alerte_id, a.type_incident, a.statut,
      COALESCE(a.declenchee_at, a.created_at) AS declenchee_at,
      a.latitude, a.longitude, a.precision_m, a.position_at,
      a.statut <> ALL($/termines/::statut_alerte_enum[]) AS en_cours,
      u.nom, u.prenom, u.telephone, retour.surnom,
      ap.vu_at, ap.reponse
    FROM alertes_proches ap
    JOIN alertes a      ON a.id = ap.alerte_id
    JOIN citoyens c     ON c.id = a.citoyen_id
    JOIN utilisateurs u ON u.id = c.utilisateur_id
    ${LIEN}
    JOIN citoyens moi        ON moi.utilisateur_id = ap.utilisateur_id
    LEFT JOIN proches retour ON retour.citoyen_id = moi.id AND retour.proche_utilisateur_id = u.id
    WHERE ap.utilisateur_id = $/utilisateurId/
      AND a.created_at > NOW() - $/visible/::interval
    ORDER BY en_cours DESC, a.created_at DESC
    LIMIT 20
  `, { utilisateurId, discrets: TYPES_DISCRETS, termines: TERMINES, visible: VISIBLE })

  return lignes.map(({ latitude, longitude, precision_m, position_at, ...sos }) => ({
    ...sos,
    ne_pas_appeler: estDiscret(sos.type_incident),
    position: sos.en_cours ? { latitude, longitude, precision_m, position_at } : null
  }))
}

/**
 * Le proche a ouvert le SOS (`vu`), vient (`viens`) ou appelle les secours (`secours`).
 * Rien n'est envoyé au téléphone de la victime : une sonnerie peut la mettre en danger.
 * Son application lit la réponse en suivant son SOS.
 */
async function repondreSos(utilisateurId, alerteId, reponse) {
  const donnees = {
    utilisateurId, alerteId, reponse: reponse === 'vu' ? null : reponse,
    discrets: TYPES_DISCRETS, termines: TERMINES, visible: VISIBLE
  }
  const sos = await db.oneOrNone(`
    SELECT a.statut <> ALL($/termines/::statut_alerte_enum[]) AS en_cours
    FROM alertes_proches ap JOIN alertes a ON a.id = ap.alerte_id ${LIEN}
    WHERE ap.alerte_id = $/alerteId/ AND ap.utilisateur_id = $/utilisateurId/
      AND a.created_at > NOW() - $/visible/::interval
  `, donnees)
  const erreur = !sos ? [404, 'SOS introuvable'] : !sos.en_cours ? [409, 'Ce SOS est terminé'] : null
  if (erreur) throw Object.assign(new Error(erreur[1]), { status: erreur[0] })

  return db.one(`
    UPDATE alertes_proches
    SET vu_at = COALESCE(vu_at, NOW()), reponse = COALESCE($/reponse/, reponse)
    WHERE alerte_id = $/alerteId/ AND utilisateur_id = $/utilisateurId/
    RETURNING vu_at, reponse
  `, donnees)
}

/** Pour la victime : qui a été prévenu de ce SOS, et ce que chacun a répondu. */
function listerPrevenus(alerteId) {
  return db.manyOrNone(`
    SELECT COALESCE(p.surnom, u.prenom) AS nom, ap.vu_at, ap.reponse
    FROM alertes_proches ap
    JOIN alertes a      ON a.id = ap.alerte_id
    JOIN utilisateurs u ON u.id = ap.utilisateur_id
    ${LIEN}
    WHERE ap.alerte_id = $/alerteId/
    ORDER BY ap.vu_at NULLS LAST, nom
  `, { alerteId, discrets: TYPES_DISCRETS })
}

module.exports = { TERMINES, prevenirProches, prevenirSuite, listerSos, repondreSos, listerPrevenus }
