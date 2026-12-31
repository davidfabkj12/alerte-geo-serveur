const { db } = require('../config/database')
const { TYPES_DISCRETS } = require('../utils/discretion')

const CONSERVATION = '30 days'
const MAX_PAR_COMPTE = 5
const NOUVEL_ESSAI_MS = 2000
// Un SOS jamais clos ne rend pas le téléphone muet au-delà.
const SILENCE = '6 hours'

// Affichés sur l'écran verrouillé, et transmis par Google ou Apple : ni nom, ni lieu,
// ni type d'incident. Exception : le prénom de la personne en danger ou qui fait un
// essai, montré aux seuls proches qui ont accepté ses SOS.
const MESSAGES = {
  proposition:  ['Nouvelle proposition', 'Une intervention vous est proposée. Ouvrez l\'application pour répondre.'],
  // Remplacent la proposition, sans bruit. L'essentiel d'abord : Android coupe la fin du texte.
  proposition_expiree: ['Proposition expirée', 'Ne partez pas. Le délai de réponse est passé.'],
  proposition_annulee: ['SOS annulé', 'Ne partez pas. Cette proposition n\'est plus valable.'],
  mission_annulee:     ['SOS annulé, ne partez pas', 'L\'intervention qui vous était confiée est annulée.'],
  // Le secouriste garde une autre intervention : ne surtout pas lui dire de ne pas partir.
  signalement_annule:  ['Un signalement est annulé', 'Une autre intervention vous reste confiée. Ouvrez l\'application pour la voir.'],
  alerte_liee:  ['Autre signalement', 'Un autre signalement concerne votre intervention en cours.'],
  en_cours:     ['Demande prise en charge', 'Un secouriste a accepté votre demande.'],
  en_route:     ['Secouriste en route', 'Le secouriste est en route vers vous.'],
  sur_place:    ['Secouriste sur place', 'Le secouriste est arrivé.'],
  cloture:      ['Intervention terminée', 'Votre demande est clôturée.'],
  escalade:     ['Aucun secouriste disponible', 'La recherche continue. Appelez aussi les secours si vous le pouvez.'],
  invitation:   ['Une demande vous attend', 'Quelqu\'un souhaite que ce téléphone sonne pendant ses SOS. Ouvrez l\'application pour répondre.'],
  essai:        qui => [`Essai demandé par ${qui}`, 'Tout va bien. Votre téléphone sonnera comme ceci pour un vrai SOS.'],

  proche_sos:         qui => [`${qui} a lancé un SOS`, 'Touchez pour voir où et comment l\'aider.'],
  proche_sos_discret: qui => [`SOS. N'appelez pas ${qui}`, 'Son téléphone pourrait sonner près d\'un agresseur. Touchez pour l\'aider autrement.'],
  proche_secouru:         qui => [`Un secouriste va aider ${qui}`, 'Gardez votre téléphone près de vous.'],
  proche_secouru_discret: qui => [`Un secouriste va aider ${qui}`, 'N\'appelez toujours pas : son téléphone pourrait sonner.'],
  proche_annule:          qui => [`${qui} : SOS annulé`, 'Prenez de ses nouvelles.'],
  proche_annule_discret:  qui => [`${qui} : SOS annulé`, 'Prenez de ses nouvelles sans parler du SOS.'],
  proche_termine:         qui => [`${qui} : intervention terminée`, 'Vous ne voyez plus sa position.']
}
const PRENOM_MAX = 30
// Doivent sonner à plein volume, même juste après une autre notification. L'essai en
// fait partie : il doit sonner exactement comme un vrai SOS.
const URGENTS = ['proposition', 'mission_annulee', 'escalade', 'proche_sos', 'proche_sos_discret', 'essai']
const REMPLACEMENTS = ['proposition_expiree', 'proposition_annulee']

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
 * Envoie [message] aux téléphones d'un compte, en complément de MQTT qui exige une
 * application connectée. Ne rejette jamais : un envoi manqué ne doit ni retarder ni
 * annuler le traitement d'une alerte. Sans titre, le message ne fait que réveiller
 * l'application : Android seulement, Apple ne garantit pas ces réveils.
 *
 * Tant que ce compte a un SOS discret en cours, tout message s'affiche en silence :
 * un secouriste qui accepte ne doit pas faire sonner le téléphone de la victime.
 */
async function envoyer(utilisateurId, message) {
  const canaux = Object.keys(transports).filter(canal => message.titre || canal === 'fcm')
  if (!canaux.length) return
  try {
    const telephones = await db.any(`
      SELECT t.jeton, t.canal, u.role, EXISTS (
        SELECT 1 FROM alertes a JOIN citoyens c ON c.id = a.citoyen_id
        WHERE c.utilisateur_id = u.id AND a.statut NOT IN ('cloture', 'annulee')
          AND a.type_incident::text = ANY($4) AND a.created_at > NOW() - $5::interval
      ) AS silencieux
      FROM telephones t JOIN utilisateurs u ON u.id = t.utilisateur_id
      WHERE t.utilisateur_id = $1 AND u.actif AND t.canal = ANY($2::text[])
        AND t.vu_at > NOW() - $3::interval
    `, [utilisateurId, canaux, CONSERVATION, TYPES_DISCRETS, SILENCE])
    const resultats = await Promise.allSettled(telephones.map(({ silencieux, ...t }) => envoyerA(t, silencieux
      ? { ...message, silencieux, donnees: { ...message.donnees, silencieux: 'oui' } }
      : message)))
    const echecs = resultats.filter(r => r.status === 'rejected')
    // Le jeton du téléphone reste hors du journal.
    if (echecs.length) {
      const { type, alerte_id } = message.donnees
      console.warn(`Notification non remise (${type}${alerte_id ? `, alerte ${alerte_id}` : ''}) : ${echecs[0].reason.message}`)
    }
  } catch (err) {
    console.error('Lecture des téléphones impossible :', err.message)
  }
}

/**
 * Prévient un compte avec un des MESSAGES. [duree] (secondes) : passé ce délai,
 * Firebase et Apple abandonnent une notification non remise. [groupe] : la suivante
 * du même groupe la remplace, même si le téléphone était éteint entre les deux.
 * [repere] : elle la remplace à l'écran seulement. Firebase ne garde que quatre groupes
 * par téléphone éteint, trop peu pour en donner un à chaque proposition.
 */
async function prevenir(utilisateurId, type, alerteId, { duree = 3600, prenom, groupe, repere, donnees = {} } = {}) {
  if (!Object.hasOwn(MESSAGES, type)) return
  const modele = MESSAGES[type]
  const [titre, texte] = typeof modele === 'function' ? modele([...prenom].slice(0, PRENOM_MAX).join('')) : modele
  const remplace = REMPLACEMENTS.includes(type)
  return envoyer(utilisateurId, {
    titre, texte, duree, groupe, repere, urgent: URGENTS.includes(type),
    ...(remplace && { remplace, silencieux: true }),
    donnees: { type, ...(alerteId && { alerte_id: alerteId }), ...(remplace && { silencieux: 'oui' }), ...donnees }
  })
}

module.exports = { configurer, enregistrer, retirer, purger, prevenir, envoyer }
