const express  = require('express')
const { body } = require('express-validator')
const { validate } = require('../middleware/validation')
const { authenticate, authorize } = require('../middleware/auth')
const telephoneService = require('../services/telephoneService')

const router = express.Router()

const jeton = body('jeton').isString().isLength({ min: 32, max: 1024 }).matches(/^[\w:-]+$/)
  .withMessage('Jeton de téléphone invalide')

// PUT /api/telephones — enregistrer ce téléphone pour les notifications
router.put(
  '/',
  authenticate,
  authorize('citoyen', 'secouriste'),
  [jeton, body('canal').isIn(['fcm', 'apns']).withMessage('Canal invalide')],
  validate,
  async (req, res, next) => {
    try {
      const { jeton, canal } = req.body
      await telephoneService.enregistrer({ utilisateurId: req.user.id, jeton, canal })
      res.json({ success: true, message: 'Téléphone enregistré', data: { canal } })
    } catch (err) {
      next(err)
    }
  }
)

// DELETE /api/telephones — ne plus prévenir ce téléphone (déconnexion)
router.delete(
  '/',
  authenticate,
  authorize('citoyen', 'secouriste'),
  [jeton],
  validate,
  async (req, res, next) => {
    try {
      await telephoneService.retirer({ utilisateurId: req.user.id, jeton: req.body.jeton })
      res.json({ success: true, message: 'Téléphone retiré', data: null })
    } catch (err) {
      next(err)
    }
  }
)

module.exports = router
