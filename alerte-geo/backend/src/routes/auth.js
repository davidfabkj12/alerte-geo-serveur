const express   = require('express')
const { body, validationResult } = require('express-validator')
const authService = require('../services/authService')
const { authenticate } = require('../middleware/auth')
const { limiteLogin, limiteInscription } = require('../middleware/rateLimit')
const { identifiantsMqtt } = require('../services/mqttIdentifiants')

const router = express.Router()

// Règles de validation communes
const registerRules = [
  body('nom').trim().notEmpty().withMessage('Nom requis'),
  body('prenom').trim().notEmpty().withMessage('Prénom requis'),
  body('telephone')
    .trim().notEmpty()
    .matches(/^\+?[0-9]{9,15}$/)
    .withMessage('Numéro de téléphone invalide'),
  body('email')
    .isEmail().normalizeEmail()
    .withMessage('Email invalide'),
  body('password')
    .isLength({ min: 8 })
    .withMessage('Mot de passe minimum 8 caractères'),
  body('role')
    .optional()
    .isIn(['citoyen'])
    .withMessage('Seule l\'inscription citoyen est ouverte (les secouristes sont créés par leur organisation)')
]

const loginRules = [
  body('email').isEmail().normalizeEmail().withMessage('Email invalide'),
  body('password').notEmpty().withMessage('Mot de passe requis')
]

// Middleware de validation
function validate(req, res, next) {
  const errors = validationResult(req)
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      message: 'Données invalides',
      errors: errors.array().map(e => ({
        field: e.path,
        message: e.msg
      }))
    })
  }
  next()
}

// POST /api/auth/register
router.post('/register', limiteInscription, registerRules, validate, async (req, res, next) => {
  try {
    const { nom, prenom, telephone, email, password, role } = req.body
    const result = await authService.register({
      nom, prenom, telephone, email, password, role
    })
    res.status(201).json({
      success: true,
      message: 'Compte créé avec succès',
      data: result
    })
  } catch (err) {
    next(err)
  }
})

// POST /api/auth/login
router.post('/login', limiteLogin, loginRules, validate, async (req, res, next) => {
  try {
    const { email, password } = req.body
    const result = await authService.login({ email, password })
    res.json({
      success: true,
      message: 'Connexion réussie',
      data: result
    })
  } catch (err) {
    next(err)
  }
})

// GET /api/auth/mqtt — identifiants personnels du broker MQTT. Pour une session
// déjà ouverte avant leur introduction (l'app ne les a pas reçus au login).
router.get('/mqtt', authenticate, (req, res) => {
  const mqtt = identifiantsMqtt(req.user)
  if (!mqtt) {
    return res.status(404).json({ success: false, message: 'Identifiants MQTT personnels non disponibles' })
  }
  res.json({ success: true, data: mqtt })
})

// GET /api/auth/me — profil de l'utilisateur connecté
router.get('/me', authenticate, async (req, res, next) => {
  try {
    const { db } = require('../config/database')
    const user = await db.oneOrNone(
      `SELECT id, nom, prenom, telephone, email, role, created_at
       FROM utilisateurs WHERE id = $1`,
      [req.user.id]
    )
    if (!user) {
      return res.status(404).json({
        success: false,
        message: 'Utilisateur introuvable'
      })
    }
    res.json({ success: true, data: user })
  } catch (err) {
    next(err)
  }
})

module.exports = router