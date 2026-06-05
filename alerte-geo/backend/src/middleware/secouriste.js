const { db } = require('../config/database')

/**
 * Charge le profil secouriste de l'utilisateur connecté dans req.secouriste.
 * À utiliser après authenticate + authorize('secouriste').
 */
async function chargerSecouriste(req, res, next) {
  try {
    const sec = await db.oneOrNone(
      `SELECT id, statut, statut_verification, type_secouriste
       FROM secouristes WHERE utilisateur_id = $1`,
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

/**
 * Exige que le secouriste chargé soit certifié. À utiliser après chargerSecouriste.
 */
function exigerVerifie(req, res, next) {
  if (!req.secouriste || req.secouriste.statut_verification !== 'verifie') {
    return res.status(403).json({
      success: false,
      message: 'Compte secouriste non vérifié — en attente de certification par un administrateur'
    })
  }
  next()
}

/**
 * Pour les routes partagées admin/secouriste : laisse passer l'admin, mais
 * bloque un secouriste non certifié.
 */
async function bloquerSecouristeNonVerifie(req, res, next) {
  if (req.user.role !== 'secouriste') return next()
  try {
    const sec = await db.oneOrNone(
      'SELECT statut_verification FROM secouristes WHERE utilisateur_id = $1',
      [req.user.id]
    )
    if (!sec) {
      return res.status(404).json({ success: false, message: 'Profil secouriste introuvable' })
    }
    if (sec.statut_verification !== 'verifie') {
      return res.status(403).json({
        success: false,
        message: 'Compte secouriste non vérifié — en attente de certification par un administrateur'
      })
    }
    next()
  } catch (err) {
    next(err)
  }
}

module.exports = { chargerSecouriste, exigerVerifie, bloquerSecouristeNonVerifie }
