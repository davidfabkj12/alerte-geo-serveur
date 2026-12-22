/**
 * Crée le premier compte administrateur d'une installation neuve :
 *
 *   node src/config/creer-admin.js <adresse> <téléphone> [prénom] [nom]
 *
 * Le mot de passe est demandé deux fois sans s'afficher. Quand l'entrée standard n'est pas un
 * terminal (docker compose exec -T), il est lu sur sa première ligne. Il ne passe donc ni par
 * les arguments, ni par l'historique du shell, et n'est jamais affiché.
 * Refuse de tourner s'il existe déjà un administrateur.
 */
const { body, validationResult, matchedData } = require('express-validator')
const { db, pgp } = require('./database')
const { hashPassword } = require('../services/authService')

// Mêmes règles que l'inscription (routes/auth.js) : l'adresse est normalisée comme au login.
const regles = [
  body('email').isEmail().withMessage('Adresse email invalide').normalizeEmail(),
  body('telephone').trim().matches(/^\+?[0-9]{9,15}$/).withMessage('Numéro de téléphone invalide'),
  body('password').isLength({ min: 8 }).withMessage('Mot de passe : 8 caractères au moins'),
  body('prenom').trim().notEmpty().isLength({ max: 100 }).withMessage('Prénom invalide'),
  body('nom').trim().notEmpty().isLength({ max: 100 }).withMessage('Nom invalide')
]

const ADMIN_EXISTANT = 'Un administrateur existe déjà : cette commande ne crée que le premier.'
const adminExiste = base => base.oneOrNone(`SELECT 1 FROM utilisateurs WHERE role = 'admin' LIMIT 1`)

async function creerAdmin(donnees, base = db) {
  const req = { body: { ...donnees } }
  for (const regle of regles) await regle.run(req)
  const erreurs = validationResult(req)
  if (!erreurs.isEmpty()) throw new Error(erreurs.array().map(e => e.msg).join(' ; '))
  const { email, telephone, password, prenom, nom } = matchedData(req)
  const hash = await hashPassword(password)

  return base.tx(async t => {
    // Deux lancements simultanés ne créent pas deux administrateurs.
    await t.one(`SELECT pg_advisory_xact_lock(hashtext('creer-admin'))`)
    if (await adminExiste(t)) throw new Error(ADMIN_EXISTANT)
    if (await t.oneOrNone('SELECT 1 FROM utilisateurs WHERE email = $1 OR telephone = $2', [email, telephone])) {
      throw new Error('Cette adresse ou ce numéro est déjà utilisé par un autre compte.')
    }
    return t.one(
      `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
       VALUES ($1, $2, $3, $4, $5, 'admin') RETURNING id`,
      [nom, prenom, telephone, email, hash]
    )
  })
}

/** Saisie au terminal, sans écho. Ctrl+C annule. */
function demanderSansEcho(question) {
  return new Promise((resolve, reject) => {
    const entree = process.stdin
    let saisie = ''
    const terminer = () => {
      entree.removeListener('data', surTouches)
      entree.setRawMode(false)
      entree.pause()
      process.stdout.write('\n')
    }
    const surTouches = touches => {
      for (const c of touches) {
        if (c === '\r' || c === '\n') { terminer(); return resolve(saisie) }
        if (c === '\u0003') { terminer(); return reject(new Error('Annulé.')) }
        if (c === '\u007f' || c === '\b') saisie = saisie.slice(0, -1)
        else saisie += c
      }
    }
    process.stdout.write(question)
    entree.setEncoding('utf8')
    entree.setRawMode(true)
    entree.resume()
    entree.on('data', surTouches)
  })
}

async function premiereLigne() {
  let texte = ''
  for await (const morceau of process.stdin) texte += morceau
  return texte.split(/\r?\n/)[0]
}

async function principal() {
  const [email, telephone, prenom = 'Administrateur', nom = 'Principal'] = process.argv.slice(2)
  if (!email || !telephone) {
    console.error('Usage : node src/config/creer-admin.js <adresse> <téléphone> [prénom] [nom]')
    return 2
  }
  // Refus avant la saisie du mot de passe (vérifié de nouveau à la création).
  if (await adminExiste(db)) {
    console.error(ADMIN_EXISTANT)
    return 1
  }
  let password
  if (process.stdin.isTTY) {
    password = await demanderSansEcho('Mot de passe : ')
    if (await demanderSansEcho('Confirmez le mot de passe : ') !== password) {
      console.error('Les deux saisies diffèrent : rien n\'a été créé.')
      return 1
    }
  } else {
    password = await premiereLigne()
  }
  await creerAdmin({ email, telephone, password, prenom, nom })
  console.log('Administrateur créé. Connectez-vous à l\'espace admin avec cette adresse.')
  return 0
}

if (require.main === module) {
  principal()
    .catch(err => { console.error(err.message); return 1 })
    .then(code => { pgp.end(); process.exitCode = code })
}

module.exports = { creerAdmin }
