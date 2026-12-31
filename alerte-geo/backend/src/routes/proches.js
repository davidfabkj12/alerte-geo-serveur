const express = require('express')
const { body, param, query } = require('express-validator')
const { validate } = require('../middleware/validation')
const procheService = require('../services/procheService')
const sosProches = require('../services/sosProchesService')
const { authenticate, authorize } = require('../middleware/auth')
const { limiteDemandeProche } = require('../middleware/rateLimit')

const router = express.Router()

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

// GET /api/proches/recherche?q=... — retrouver un citoyen par numéro ou email complet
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

// GET /api/proches/alertes — SOS en cours ou récents des personnes qui m'ont choisi
router.get('/alertes', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'private, no-cache')
    res.json({ success: true, data: await sosProches.listerSos(req.user.id) })
  } catch (err) {
    next(err)
  }
})

// PATCH /api/proches/alertes/:id — « j'ai vu », « je viens », « j'appelle les secours »
router.patch(
  '/alertes/:id',
  [
    param('id').isUUID().withMessage('ID invalide'),
    body('reponse').isIn(['vu', 'viens', 'secours']).withMessage('Réponse invalide')
  ],
  validate,
  async (req, res, next) => {
    try {
      const data = await sosProches.repondreSos(req.user.id, req.params.id, req.body.reponse)
      res.json({ success: true, message: 'Réponse enregistrée', data })
    } catch (err) {
      next(err)
    }
  }
)

// POST /api/proches/essais/:id/recu — mon téléphone confirme qu'il a sonné
router.post(
  '/essais/:id/recu',
  [param('id').isUUID().withMessage('ID invalide')],
  validate,
  async (req, res, next) => {
    try {
      await procheService.confirmerEssai(req.user.id, req.params.id)
      res.json({ success: true, message: 'Essai confirmé' })
    } catch (err) {
      next(err)
    }
  }
)

const surnomValide = champ => champ.isString().bail().trim().isLength({ min: 1, max: 40 })
  .withMessage('Nom invalide (40 caractères au plus)')

// POST /api/proches — inviter un proche, par numéro complet, par email (saisi) OU par
// utilisateur_id (choisi dans la recherche, qui ne renvoie plus les emails).
router.post(
  '/',
  limiteDemandeProche,
  [
    body('telephone').optional().isString().bail().trim().isLength({ max: 30 }).withMessage('Numéro de téléphone invalide'),
    surnomValide(body('surnom').if(body('telephone').exists())),
    body('email').optional().isEmail().withMessage('Email invalide').normalizeEmail(),
    body('utilisateur_id').optional().isUUID().withMessage('Identifiant invalide'),
    body().custom(b => !!b && [b.telephone, b.email, b.utilisateur_id].filter(Boolean).length === 1)
      .withMessage('Fournir soit un numéro, soit un email, soit un utilisateur_id')
  ],
  validate,
  async (req, res, next) => {
    try {
      if (req.body.telephone) {
        const { proche, rejouee } = await procheService.inviterParNumero(req.user.id, req.body)
        return res.status(rejouee ? 200 : 201).json({ success: true, message: 'Invitation envoyée', data: proche })
      }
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

// PATCH /api/proches/:id/reglages — surnom, et ne pas prévenir en cas d'agression
router.patch(
  '/:id/reglages',
  [
    param('id').isUUID().withMessage('ID invalide'),
    surnomValide(body('surnom').optional()),
    body('sauf_agression').optional().isBoolean({ strict: true }).withMessage('Réglage invalide'),
    body().custom(b => !!b && (b.surnom !== undefined || b.sauf_agression !== undefined))
      .withMessage('Aucun réglage fourni')
  ],
  validate,
  async (req, res, next) => {
    try {
      const data = await procheService.reglerProche(req.user.id, req.params.id, req.body)
      res.json({ success: true, message: 'Réglages enregistrés', data })
    } catch (err) {
      next(err)
    }
  }
)

// POST /api/proches/:id/essai — faire sonner le téléphone d'un proche, pour vérifier
router.post(
  '/:id/essai',
  [param('id').isUUID().withMessage('ID invalide')],
  validate,
  async (req, res, next) => {
    try {
      const data = await procheService.essayerProche(req.user.id, req.params.id)
      res.json({ success: true, message: 'Essai lancé', data })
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
