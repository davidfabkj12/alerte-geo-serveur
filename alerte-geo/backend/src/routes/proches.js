const express = require('express')
const { body, param, query, validationResult } = require('express-validator')
const procheService = require('../services/procheService')
const { authenticate, authorize } = require('../middleware/auth')

const router = express.Router()

function validate(req, res, next) {
  const errors = validationResult(req)
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      message: 'Données invalides',
      errors:  errors.array().map(e => ({ field: e.path, message: e.msg }))
    })
  }
  next()
}

// Toutes les routes du réseau de proches sont réservées aux citoyens.
router.use(authenticate, authorize('citoyen'))

// GET /api/proches — mon réseau de proches
router.get('/', async (req, res, next) => {
  try {
    const proches = await procheService.listerProches(req.user.id)
    res.json({ success: true, data: proches })
  } catch (err) {
    next(err)
  }
})

// GET /api/proches/recherche?q=... — rechercher des citoyens à inviter
router.get(
  '/recherche',
  [query('q').trim().isLength({ min: 2 }).withMessage('Saisissez au moins 2 caractères')],
  validate,
  async (req, res, next) => {
    try {
      const resultats = await procheService.rechercherCitoyens(req.user.id, req.query.q)
      res.json({ success: true, data: resultats })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/proches/invitations — invitations que j'ai reçues
router.get('/invitations', async (req, res, next) => {
  try {
    const invitations = await procheService.listerInvitations(req.user.id)
    res.json({ success: true, data: invitations })
  } catch (err) {
    next(err)
  }
})

// POST /api/proches — inviter un proche, par email (saisi) OU par utilisateur_id
// (choisi dans la recherche, qui ne renvoie plus les emails).
router.post(
  '/',
  [
    body('email').optional().isEmail().withMessage('Email invalide').normalizeEmail(),
    body('utilisateur_id').optional().isUUID().withMessage('Identifiant invalide'),
    body().custom(b => !!b && (!!b.email !== !!b.utilisateur_id))
      .withMessage('Fournir soit un email, soit un utilisateur_id')
  ],
  validate,
  async (req, res, next) => {
    try {
      const proche = await procheService.inviterProche(req.user.id, {
        email:   req.body.email,
        cibleId: req.body.utilisateur_id
      })
      res.status(201).json({
        success: true,
        message: 'Invitation envoyée',
        data:    proche
      })
    } catch (err) {
      next(err)
    }
  }
)

// PATCH /api/proches/:id — répondre à une invitation reçue (accepter/refuser)
router.patch(
  '/:id',
  [
    param('id').isUUID().withMessage('ID invalide'),
    body('reponse').isIn(['accepte', 'refuse']).withMessage('Réponse invalide')
  ],
  validate,
  async (req, res, next) => {
    try {
      const result = await procheService.repondreInvitation(
        req.user.id, req.params.id, req.body.reponse
      )
      res.json({
        success: true,
        message: result.statut_invitation === 'accepte' ? 'Invitation acceptée' : 'Invitation refusée',
        data:    result
      })
    } catch (err) {
      next(err)
    }
  }
)

// DELETE /api/proches/:id — retirer un proche de mon réseau
router.delete(
  '/:id',
  [param('id').isUUID().withMessage('ID invalide')],
  validate,
  async (req, res, next) => {
    try {
      await procheService.supprimerProche(req.user.id, req.params.id)
      res.json({ success: true, message: 'Proche retiré du réseau' })
    } catch (err) {
      next(err)
    }
  }
)

module.exports = router
