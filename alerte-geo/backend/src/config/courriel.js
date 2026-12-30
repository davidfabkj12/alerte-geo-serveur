const nodemailer = require('nodemailer')

let envoi = null

/**
 * Service d'envoi d'e-mails, par SMTP pour pouvoir en changer sans toucher au code.
 * Obligatoire en production. En développement sans réglage, rien n'est envoyé.
 */
function configurer(env = process.env) {
  if (!env.SMTP_URL && (env.NODE_ENV !== 'production' || env.EMAIL_MODE === 'local')) return null
  if (!env.SMTP_URL || !env.EMAIL_EXPEDITEUR) {
    throw new Error('Envoi d\'e-mails non configuré (SMTP_URL et EMAIL_EXPEDITEUR)')
  }
  const transport = nodemailer.createTransport({
    url: env.SMTP_URL,
    // Refuser un envoi en clair : le message contient un code.
    requireTLS: env.NODE_ENV === 'production',
    connectionTimeout: 10000, greetingTimeout: 10000, socketTimeout: 20000
  })
  return message => transport.sendMail({ from: env.EMAIL_EXPEDITEUR, ...message })
}

function activer(envoyer) { envoi = envoyer }

/** Ne rejette jamais. Le journal ne contient ni l'adresse, ni le code. */
async function envoyer(message) {
  if (!envoi) return false
  try {
    await envoi(message)
    return true
  } catch (err) {
    console.error('E-mail non envoyé :', err.code || 'erreur SMTP')
    return false
  }
}

module.exports = { configurer, activer, envoyer }
