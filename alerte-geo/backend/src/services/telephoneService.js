const { db } = require('../config/database')

const CONSERVATION = '30 days'
const MAX_PAR_COMPTE = 5
const NOUVEL_ESSAI_MS = 2000

// Affichés sur l'écran verrouillé : ni nom, ni lieu, ni type d'incident.
const MESSAGES = {
  proposition:  ['Nouvelle proposition', 'Une intervention vous est proposée. Ouvrez l\'application pour répondre.'],
  alerte_liee:  ['Autre signalement', 'Un autre signalement concerne votre intervention en cours.'],
  en_cours:     ['Demande prise en charge', 'Un secouriste a accepté votre demande.'],
  en_route:     ['Secouriste en route', 'Le secouriste est en route vers vous.'],
  sur_place:    ['Secouriste sur place', 'Le secouriste est arrivé.'],
  cloture:      ['Intervention terminée', 'Votre demande est clôturée.'],
  escalade:     ['Aucun secouriste disponible', 'La recherche continue. Appelez aussi les secours si vous le pouvez.']
}

let transports = {}

/** [actifs] = { fcm, apns } ; un canal absent n'envoie rien. */
function configurer(actifs) {
  transports = Object.fromEntries(Object.entries(actifs).filter(([, envoyer]) => envoyer))
}

/** Un téléphone suit le dernier compte connecté, et un compte garde ses téléphones les plus récents. */
async function enregistrer({ utilisateurId, jeton, canal }) {
  await db.tx(async t => {
    await t.none(`
      INSERT INTO telephones (jeton, utilisateur_id, canal) VALUES ($1, $2, $3)
      ON CONFLICT (jeton) DO UPDATE
      SET utilisateur_id = EXCLUDED.utilisateur_id, canal = EXCLUDED.canal, vu_at = NOW()
    `, [jeton, utilisateurId, canal])
    await t.none(`
      DELETE FROM telephones WHERE jeton IN (
        SELECT jeton FROM telephones WHERE utilisateur_id = $1
        ORDER BY vu_at DESC OFFSET $2
      )
    `, [utilisateurId, MAX_PAR_COMPTE])
  })
}

function retirer({ utilisateurId, jeton }) {
  return db.none('DELETE FROM telephones WHERE jeton = $1 AND utilisateur_id = $2', [jeton, utilisateurId])
}

function purger() {
  return db.none('DELETE FROM telephones WHERE vu_at < NOW() - $1::interval', [CONSERVATION])
}

async function envoyerA(telephone, message) {
  const envoyer = transports[telephone.canal]
  let valide
  try {
    valide = await envoyer(telephone, message)
  } catch {
    await new Promise(suite => setTimeout(suite, NOUVEL_ESSAI_MS).unref())
    valide = await envoyer(telephone, message)
  }
  if (valide === false) await db.none('DELETE FROM telephones WHERE jeton = $1', [telephone.jeton])
}

/**
 * Prévient les téléphones d'un compte, en complément de MQTT qui exige une
 * application connectée. Ne rejette jamais : un envoi manqué ne doit ni retarder
 * ni annuler le traitement d'une alerte. [duree] (secondes) : passé ce délai,
 * Firebase et Apple abandonnent une notification non remise.
 */
async function prevenir(utilisateurId, type, alerteId, duree = 3600) {
  const canaux = Object.keys(transports)
  if (!canaux.length || !Object.hasOwn(MESSAGES, type)) return
  try {
    const telephones = await db.any(`
      SELECT t.jeton, t.canal, u.role
      FROM telephones t JOIN utilisateurs u ON u.id = t.utilisateur_id
      WHERE t.utilisateur_id = $1 AND u.actif AND t.canal = ANY($2::text[])
        AND t.vu_at > NOW() - $3::interval
    `, [utilisateurId, canaux, CONSERVATION])
    const [titre, texte] = MESSAGES[type]
    const message = { titre, texte, duree, donnees: { type, alerte_id: alerteId } }
    const resultats = await Promise.allSettled(telephones.map(t => envoyerA(t, message)))
    const echecs = resultats.filter(r => r.status === 'rejected')
    // Le jeton du téléphone reste hors du journal.
    if (echecs.length) console.warn(`Notification non remise (${type}, alerte ${alerteId}) : ${echecs[0].reason.message}`)
  } catch (err) {
    console.error('Lecture des téléphones impossible :', err.message)
  }
}

module.exports = { configurer, enregistrer, retirer, purger, prevenir }
