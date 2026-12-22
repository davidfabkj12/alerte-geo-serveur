const fs = require('fs')
const { createPrivateKey } = require('crypto')
const { JWT } = require('google-auth-library')

function transport(projet, authentification, origine = 'https://fcm.googleapis.com') {
  const url = origine + '/v1/projects/' + encodeURIComponent(projet) + '/messages:send'
  return async (ville, { disparition_id, evenement }) => {
    const { token } = await authentification.getAccessToken()
    if (!token) throw new Error('Jeton Firebase indisponible')
    const reponse = await fetch(url, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: {
          topic: 'ville_' + ville,
          data: { disparition_id, evenement },
          android: { priority: 'high', ttl: '3600s' }
        }
      })
    })
    await reponse.body?.cancel()
    if (!reponse.ok) throw new Error('Envoi Firebase refusé')
  }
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
