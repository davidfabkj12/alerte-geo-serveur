const fs    = require('fs')
const http2 = require('http2')
const { createPrivateKey } = require('crypto')
const jwt   = require('jsonwebtoken')

const DELAI_MS = 10000
// Apple refuse un jeton de plus d'une heure, et un renouvellement trop fréquent.
const RENOUVELLEMENT_MS = 40 * 60 * 1000

/**
 * Envoi direct à Apple (HTTP/2). [sujets] donne l'identifiant de l'application
 * selon le rôle du compte. Renvoie false si Apple déclare le téléphone désinscrit.
 */
function transport({ cle, cleId, equipe, sujets, origine }) {
  let session = null
  let jeton = null

  function connexion() {
    if (session && !session.closed && !session.destroyed) return session
    const nouvelle = http2.connect(origine)
    const oublier = () => { if (session === nouvelle) session = null }
    nouvelle.on('error', oublier)
    nouvelle.on('close', oublier)
    nouvelle.on('goaway', oublier)
    nouvelle.unref()
    session = nouvelle
    return nouvelle
  }

  function autorisation() {
    if (!jeton || Date.now() - jeton.date > RENOUVELLEMENT_MS) {
      jeton = {
        date: Date.now(),
        valeur: jwt.sign({}, cle, { algorithm: 'ES256', keyid: cleId, issuer: equipe })
      }
    }
    return 'bearer ' + jeton.valeur
  }

  async function envoyer({ jeton: telephone, role }, { titre, texte, donnees, duree, groupe, repere = groupe, silencieux }) {
    const { statut } = await new Promise((resoudre, rejeter) => {
      const requete = connexion().request({
        ':method': 'POST',
        ':path': '/3/device/' + encodeURIComponent(telephone),
        authorization: autorisation(),
        'apns-topic': sujets[role],
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'apns-expiration': String(Math.floor(Date.now() / 1000) + duree),
        ...(repere && { 'apns-collapse-id': repere })
      })
      let code = 0
      requete.setTimeout(DELAI_MS, () => {
        requete.close(http2.constants.NGHTTP2_CANCEL)
        rejeter(new Error('Apple ne répond pas'))
      })
      requete.on('response', entetes => { code = entetes[':status'] })
      requete.on('error', rejeter)
      requete.on('close', () => code ? resoudre({ statut: code }) : rejeter(new Error('Envoi Apple interrompu')))
      requete.resume()
      // « body » : clé où expo-notifications lit les données sur iPhone.
      requete.end(JSON.stringify({
        aps: {
          alert: { title: titre, body: texte },
          ...(silencieux ? { 'interruption-level': 'passive' } : { sound: 'default' })
        },
        body: donnees
      }))
    })
    if (statut === 410) return false
    if (statut !== 200) throw new Error('Envoi Apple refusé (' + statut + ')')
    return true
  }
  envoyer.fermer = () => session?.close()
  return envoyer
}

/** Sans aucun réglage Apple, les iPhone ne sont pas prévenus. Un réglage partiel bloque le démarrage. */
function configurer(env = process.env) {
  const noms = ['APNS_CLE', 'APNS_CLE_ID', 'APNS_EQUIPE', 'APNS_SUJET_CITOYEN', 'APNS_SUJET_SECOURISTE', 'APNS_MODE']
  const absents = noms.filter(nom => !env[nom])
  if (absents.length === noms.length) return null
  if (absents.length) throw new Error('Réglages Apple incomplets : ' + absents.join(', '))
  if (!['essai', 'production'].includes(env.APNS_MODE)) throw new Error('APNS_MODE doit valoir essai ou production')
  let cle
  try {
    cle = createPrivateKey(fs.readFileSync(env.APNS_CLE, 'utf8'))
    if (cle.asymmetricKeyType !== 'ec') throw new Error()
  } catch {
    throw new Error('Clé Apple absente ou invalide (APNS_CLE)')
  }
  return transport({
    cle, cleId: env.APNS_CLE_ID, equipe: env.APNS_EQUIPE,
    sujets: { citoyen: env.APNS_SUJET_CITOYEN, secouriste: env.APNS_SUJET_SECOURISTE },
    origine: env.APNS_MODE === 'production' ? 'https://api.push.apple.com' : 'https://api.sandbox.push.apple.com'
  })
}

module.exports = { configurer, transport }
