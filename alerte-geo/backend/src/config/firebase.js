const fs = require('fs')
const { createPrivateKey } = require('crypto')
const { JWT } = require('google-auth-library')

function transport(projet, authentification, origine = 'https://fcm.googleapis.com') {
  const url = origine + '/v1/projects/' + encodeURIComponent(projet) + '/messages:send'
  async function poster(message) {
    const { token } = await authentification.getAccessToken()
    if (!token) throw new Error('Jeton Firebase indisponible')
    const reponse = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message })
    })
    const corps = await reponse.text()
    return { ok: reponse.ok, desinscrit: reponse.status === 404 && corps.includes('UNREGISTERED') }
  }

  async function versVille(ville, { disparition_id, evenement }) {
    const { ok } = await poster({
      topic: 'ville_' + ville,
      data: { disparition_id, evenement },
      android: { priority: 'high', ttl: '3600s' }
    })
    if (!ok) throw new Error('Envoi Firebase refusé')
  }

  /**
   * Renvoie false si Firebase déclare le téléphone désinscrit.
   *
   * Une alerte urgente part sans bloc « notification » : l'application l'affiche
   * elle-même, comme une alarme, sinon Android baisse puis coupe le son des
   * notifications rapprochées. De même pour [remplace], que l'application affiche
   * seulement si la notification du même repère est encore à l'écran. title, message,
   * channelId et tag sont les noms lus par expo-notifications.
   */
  versVille.versTelephone = async ({ jeton },
    { titre, texte, donnees, duree, groupe, repere = groupe, silencieux, urgent, remplace }) => {
    // Le son dépend du canal, créé par l'application.
    const canal = silencieux ? 'alertes-silencieuses' : 'alertes'
    const alarme = urgent && !silencieux
    const parApplication = titre && (alarme || remplace)
    const { ok, desinscrit } = await poster({
      token: jeton,
      ...(titre && !parApplication && { notification: { title: titre, body: texte } }),
      data: parApplication
        ? {
            ...donnees, title: titre, message: texte, channelId: canal,
            ...(alarme && { urgent: 'oui' }), ...(remplace && { remplace: 'oui' }), ...(repere && { tag: repere })
          }
        : donnees,
      android: {
        // Un remplacement silencieux ne réveille pas le téléphone. Firebase retarde aussi les
        // applications dont les messages prioritaires n'affichent rien.
        priority: remplace ? 'normal' : 'high', ttl: duree + 's',
        // collapse_key : téléphone éteint, seule la dernière du groupe est remise.
        // tag : téléphone allumé, elle remplace la précédente à l'écran.
        ...(groupe && { collapse_key: groupe }),
        ...(titre && !parApplication && { notification: { channel_id: canal, ...(repere && { tag: repere }) } })
      }
    })
    if (desinscrit) return false
    if (!ok) throw new Error('Envoi Firebase refusé')
    return true
  }
  return versVille
}

function configurer(env = process.env) {
  if (!env.FCM_CREDENTIALS && (env.NODE_ENV !== 'production' || env.FCM_MODE === 'local')) return null
  try {
    const compte = JSON.parse(fs.readFileSync(env.FCM_CREDENTIALS, 'utf8'))
    if (compte.type !== 'service_account' || !compte.project_id || !compte.client_email ||
        createPrivateKey(compte.private_key).asymmetricKeyType !== 'rsa') throw new Error()
    const auth = new JWT({
      email: compte.client_email, key: compte.private_key,
      scopes: ['https://www.googleapis.com/auth/firebase.messaging']
    })
    return transport(compte.project_id, auth)
  } catch {
    throw new Error('Compte de service Firebase absent ou invalide (FCM_CREDENTIALS)')
  }
}

module.exports = { configurer, transport }
