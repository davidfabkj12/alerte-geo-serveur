const crypto = require('crypto')
const { db } = require('../config/database')
const courriel = require('../config/courriel')
const { hashPassword } = require('./authService')
const { demanderSynchronisationMqtt } = require('./mqttIdentifiants')

const DUREE_MIN = 15
const ESSAIS_MAX = 5
const ATTENTE_S = 60
const ENVOIS_PAR_JOUR = 10

const SUJETS = {
  mot_de_passe: 'Votre code pour changer de mot de passe',
  verification: 'Votre code pour confirmer votre adresse'
}

/** Liée au compte et à l'usage : une copie de la base ne suffit pas à retrouver un code. */
function empreinte(utilisateurId, usage, code) {
  return crypto.createHmac('sha256', process.env.JWT_SECRET)
    .update(['code_email', usage, utilisateurId, code].join('|')).digest('hex')
}

/**
 * Crée puis envoie un code, qui remplace le précédent. Renvoie false si la limite
 * d'envois du compte est atteinte : un nouveau code redonne cinq essais, donc sans
 * limite un attaquant pourrait en essayer autant qu'il veut.
 */
async function envoyerCode({ id, email }, usage) {
  const code = String(crypto.randomInt(1000000)).padStart(6, '0')
  const cree = await db.oneOrNone(`
    INSERT INTO codes_email AS c (utilisateur_id, usage, empreinte, expire_at)
    VALUES ($/id/, $/usage/, $/empreinte/, NOW() + make_interval(mins => $/duree/))
    ON CONFLICT (utilisateur_id, usage) DO UPDATE SET
      empreinte = EXCLUDED.empreinte, expire_at = EXCLUDED.expire_at, essais = 0, envoye_at = NOW(),
      envois = CASE WHEN c.periode_at < NOW() - INTERVAL '24 hours' THEN 1 ELSE c.envois + 1 END,
      periode_at = CASE WHEN c.periode_at < NOW() - INTERVAL '24 hours' THEN NOW() ELSE c.periode_at END
    WHERE c.envoye_at <= NOW() - make_interval(secs => $/attente/)
      AND (c.envois < $/max/ OR c.periode_at < NOW() - INTERVAL '24 hours')
    RETURNING 1
  `, { id, usage, empreinte: empreinte(id, usage, code), duree: DUREE_MIN, attente: ATTENTE_S, max: ENVOIS_PAR_JOUR })
  if (!cree) return false
  return courriel.envoyer({
    to: email,
    subject: SUJETS[usage],
    text: `Votre code Lushisûre : ${code}\n\nIl est valable ${DUREE_MIN} minutes et ne sert qu'une fois. ` +
      'Ne le donnez à personne, même à une personne qui dit travailler pour Lushisûre.\n\n' +
      'Si vous n\'avez rien demandé, ignorez ce message.'
  })
}

/** Compte l'essai avant de comparer : deux essais simultanés ne dépassent pas la limite. */
async function verifierCode(utilisateurId, usage, code) {
  const ligne = await db.oneOrNone(`
    UPDATE codes_email SET essais = essais + 1
    WHERE utilisateur_id = $1 AND usage = $2 AND empreinte IS NOT NULL
      AND expire_at > NOW() AND essais < $3
    RETURNING empreinte
  `, [utilisateurId, usage, ESSAIS_MAX])
  if (!ligne) return null
  const attendue = Buffer.from(ligne.empreinte)
  const recue = Buffer.from(empreinte(utilisateurId, usage, code))
  return crypto.timingSafeEqual(attendue, recue) ? ligne.empreinte : null
}

/** Un code ne sert qu'une fois, même envoyé deux fois en même temps. */
function consommer(t, utilisateurId, usage, valeur) {
  return t.oneOrNone(`
    UPDATE codes_email SET empreinte = NULL
    WHERE utilisateur_id = $1 AND usage = $2 AND empreinte = $3 RETURNING 1
  `, [utilisateurId, usage, valeur])
}

function codeRefuse() {
  const err = new Error('Code incorrect ou expiré. Vérifiez-le ou demandez-en un nouveau.')
  err.status = 400
  return err
}

// Un administrateur ne se réinitialise pas par e-mail : sa boîte ouvrirait tout le système.
const compteConcerne = email => db.oneOrNone(
  `SELECT id, email FROM utilisateurs WHERE email = $1 AND actif AND role <> 'admin'`, [email])

/** Mot de passe oublié : l'appelant ne sait jamais si le compte existe. */
async function demanderMotDePasse(email) {
  const compte = await compteConcerne(email)
  if (compte) await envoyerCode(compte, 'mot_de_passe')
}

async function changerMotDePasse({ email, code, password }) {
  const compte = await compteConcerne(email)
  const valeur = compte && await verifierCode(compte.id, 'mot_de_passe', code)
  if (!valeur) throw codeRefuse()

  const hash = await hashPassword(password)
  await db.tx(async t => {
    if (!await consommer(t, compte.id, 'mot_de_passe', valeur)) throw codeRefuse()
    // Le code reçu prouve aussi que l'adresse est la bonne.
    await t.none(`
      UPDATE utilisateurs SET mot_de_passe_hash = $2, version_session = version_session + 1,
        email_verifie_at = COALESCE(email_verifie_at, NOW()), updated_at = NOW()
      WHERE id = $1
    `, [compte.id, hash])
    await t.none('DELETE FROM telephones WHERE utilisateur_id = $1', [compte.id])
  })
  demanderSynchronisationMqtt() // les anciens appareils sont coupés du broker
  courriel.envoyer({
    to: compte.email,
    subject: 'Votre mot de passe a été changé',
    text: 'Le mot de passe de votre compte Lushisûre vient d\'être changé et vos appareils ont été déconnectés.\n\n' +
      'Si ce n\'est pas vous, touchez « Mot de passe oublié ? » dans l\'application pour en choisir un autre.'
  })
}

async function demanderVerification(utilisateurId) {
  const compte = await db.one('SELECT id, email, email_verifie_at FROM utilisateurs WHERE id = $1', [utilisateurId])
  if (compte.email_verifie_at) return
  if (!await envoyerCode(compte, 'verification')) {
    const err = new Error('Code non envoyé. Attendez une minute, puis réessayez.')
    err.status = 429
    throw err
  }
}

async function verifierEmail(utilisateurId, code) {
  const valeur = await verifierCode(utilisateurId, 'verification', code)
  if (!valeur) throw codeRefuse()
  await db.tx(async t => {
    if (!await consommer(t, utilisateurId, 'verification', valeur)) throw codeRefuse()
    await t.none('UPDATE utilisateurs SET email_verifie_at = NOW() WHERE id = $1', [utilisateurId])
  })
}

module.exports = { demanderMotDePasse, changerMotDePasse, demanderVerification, verifierEmail }
