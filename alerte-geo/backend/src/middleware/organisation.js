const { db } = require('../config/database')

/**
 * Charge le profil organisation de l'utilisateur connecté (role='organisation')
 * dans req.organisation. À utiliser après authenticate + authorize('organisation').
 */
async function chargerOrganisation(req, res, next) {
  try {
    const org = await db.oneOrNone(
      'SELECT id, nom, type, statut_verification FROM organisations WHERE utilisateur_id = $1',
      [req.user.id]
    )
    if (!org) {
      return res.status(404).json({ success: false, message: 'Profil organisation introuvable' })
    }
    req.organisation = org
    next()
  } catch (err) {
    next(err)
  }
}

module.exports = { chargerOrganisation }