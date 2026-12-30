const bcrypt  = require('bcryptjs')
const jwt     = require('jsonwebtoken')
const { db }  = require('../config/database')
const { identifiantsMqtt, demanderSynchronisationMqtt } = require('./mqttIdentifiants')

const SALT_ROUNDS = 10

/**
 * Hache un mot de passe en clair
 */
async function hashPassword(password) {
  return bcrypt.hash(password, SALT_ROUNDS)
}

/**
 * Compare un mot de passe en clair avec son hash
 */
async function verifyPassword(password, hash) {
  return bcrypt.compare(password, hash)
}

/**
 * Génère un token JWT signé.
 * Un citoyen ouvre rarement l'application : une session courte l'obligerait à se
 * reconnecter en pleine urgence. Suspendre le compte ou changer le mot de passe
 * ferme la session avant son terme.
 */
function generateToken(payload) {
  return jwt.sign(payload, process.env.JWT_SECRET, {
    expiresIn: payload.role === 'citoyen'
      ? process.env.JWT_EXPIRES_IN_CITOYEN || '365d'
      : process.env.JWT_EXPIRES_IN || '7d'
  })
}

/**
 * Vérifie et décode un token JWT
 */
function verifyToken(token) {
  return jwt.verify(token, process.env.JWT_SECRET)
}

/**
 * Inscrit un nouvel utilisateur
 * Retourne { user, token } ou lève une erreur
 */
async function register({ nom, prenom, telephone, email, password, role }) {

  // Vérifier si l'email ou le téléphone existe déjà
  const existing = await db.oneOrNone(
    'SELECT id FROM utilisateurs WHERE email = $1 OR telephone = $2',
    [email, telephone]
  )
  if (existing) {
    const err = new Error('Email ou téléphone déjà utilisé')
    err.status = 409
    throw err
  }

  const mot_de_passe_hash = await hashPassword(password)

  // Transaction : créer utilisateur + profil spécialisé
  const user = await db.tx(async t => {
    const u = await t.one(
      `INSERT INTO utilisateurs
         (nom, prenom, telephone, email, mot_de_passe_hash, role)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, nom, prenom, telephone, email, role, created_at`,
      [nom, prenom, telephone, email, mot_de_passe_hash, role || 'citoyen']
    )

    // Inscription publique = citoyen uniquement. Les secouristes sont créés par
    // leur organisation (organisationService) ; pas de profil secouriste ici.
    if (u.role === 'citoyen') {
      await t.none(
        'INSERT INTO citoyens (utilisateur_id) VALUES ($1)',
        [u.id]
      )
    }

    return u
  })

  const token = generateToken({
    id:   user.id,
    role: user.role
  })

  // Le nouveau compte doit exister côté broker avant que l'app ne s'y connecte.
  demanderSynchronisationMqtt()

  return { user, token, mqtt: identifiantsMqtt(user) }
}

/**
 * Connecte un utilisateur existant
 * Retourne { user, token } ou lève une erreur
 */
async function login({ email, password }) {

  const user = await db.oneOrNone(
    `SELECT id, nom, prenom, telephone, email, mot_de_passe_hash, role, actif, version_session,
            email_verifie_at IS NOT NULL AS email_verifie
     FROM utilisateurs
     WHERE email = $1`,
    [email]
  )

  if (!user) {
    const err = new Error('Email ou mot de passe incorrect')
    err.status = 401
    throw err
  }

  const valid = await verifyPassword(password, user.mot_de_passe_hash)
  if (!valid) {
    const err = new Error('Email ou mot de passe incorrect')
    err.status = 401
    throw err
  }

  // Compte suspendu par un administrateur : connexion refusée
  if (!user.actif) {
    const err = new Error('Compte suspendu. Contactez un administrateur.')
    err.status = 403
    throw err
  }

  const token = generateToken({ id: user.id, role: user.role, version: user.version_session })

  // Retourner sans le hash. `mqtt` : identifiants personnels du broker (null si
  // le mode par utilisateur est désactivé, ou pour un admin / une organisation).
  const { mot_de_passe_hash, version_session, ...safeUser } = user
  return { user: safeUser, token, mqtt: identifiantsMqtt(safeUser) }
}

module.exports = {
  hashPassword,
  verifyPassword,
  generateToken,
  verifyToken,
  register,
  login
}