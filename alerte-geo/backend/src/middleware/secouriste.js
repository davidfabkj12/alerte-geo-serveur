const { db } = require('../config/database')

/**
 * Charge le profil secouriste de l'utilisateur connecté dans req.secouriste.
 * À utiliser après authenticate + authorize('secouriste').
 */
async function chargerSecouriste(req, res, next) {
  try {
    const sec = await db.oneOrNone(
      `SELECT id, statut FROM secouristes WHERE utilisateur_id = $1`,
      [req.user.id]
    )
    if (!sec) {
      return res.status(404).json({ success: false, message: 'Profil secouriste introuvable' })
    }
    req.secouriste = sec
    next()
  } catch (err) {
    next(err)
  }
}

module.exports = { chargerSecouriste }