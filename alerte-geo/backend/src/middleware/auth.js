const { verifyToken } = require('../services/authService')
const { db } = require('../config/database')

/**
 * Vérifie le token JWT dans le header Authorization, PUIS l'état du compte en base.
 * Injecte req.user = { id, role, version_session } si valide. Un compte suspendu (actif=false) est
 * rejeté en 401 immédiatement, sans attendre l'expiration du JWT : les clients se
 * déconnectent sur 401, ce qui réalise la « déconnexion automatique » des comptes suspendus.
 */
async function authenticate(req, res, next) {
  const authHeader = req.headers['authorization']

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({
      success: false,
      message: 'Token manquant ou mal formé'
    })
  }

  const token = authHeader.split(' ')[1]

  let decoded
  try {
    decoded = verifyToken(token)
  } catch (err) {
    return res.status(401).json({
      success: false,
      message: 'Token invalide ou expiré'
    })
  }

  try {
    const compte = await db.oneOrNone('SELECT actif, version_session FROM utilisateurs WHERE id = $1', [decoded.id])
    if (!compte) {
      return res.status(401).json({ success: false, message: 'Compte introuvable' })
    }
    if (!compte.actif) {
      return res.status(401).json({ success: false, message: 'Compte suspendu' })
    }
    // Mot de passe changé depuis l'ouverture de cette session. Un jeton sans version date d'avant ce contrôle.
    if ((decoded.version ?? 0) !== compte.version_session) {
      return res.status(401).json({ success: false, message: 'Session fermée après un changement de mot de passe' })
    }
    req.user = { id: decoded.id, role: decoded.role, version_session: compte.version_session }
    next()
  } catch (err) {
    next(err)
  }
}

/**
 * Vérifie que l'utilisateur a le bon rôle
 * S'utilise après authenticate()
 * Exemple : authorize('admin', 'secouriste')
 */
function authorize(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        success: false,
        message: 'Non authentifié'
      })
    }
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        success: false,
        message: 'Accès refusé — rôle insuffisant'
      })
    }
    next()
  }
}

module.exports = { authenticate, authorize }