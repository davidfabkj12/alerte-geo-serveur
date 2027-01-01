const express   = require('express')
const { body } = require('express-validator')
const { validate } = require('../middleware/validation')
const authService = require('../services/authService')
const { authenticate, authorize } = require('../middleware/auth')
const codeEmailService = require('../services/codeEmailService')
const compteService = require('../services/compteService')
const { limiteCompte, limiteLogin, limiteInscription, limiteCode, limiteCodeReseau } = require('../middleware/rateLimit')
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

const emailRule = body('email').isEmail().normalizeEmail().withMessage('Email invalide')
const codeRule  = body('code').isString().trim().matches(/^[0-9]{6}$/).withMessage('Le code contient 6 chiffres')

// POST /api/auth/mot-de-passe/code — recevoir un code par e-mail (mot de passe oublié)
router.post('/mot-de-passe/code', limiteCodeReseau, limiteCode, [emailRule], validate, (req, res) => {
  // Réponse immédiate et identique, que le compte existe ou non.
  codeEmailService.demanderMotDePasse(req.body.email)
    .catch(err => console.error('Demande de code impossible :', err.message))
  res.json({ success: true, message: 'Si un compte existe avec cette adresse, un code vient de lui être envoyé.', data: null })
})

// POST /api/auth/mot-de-passe — choisir un nouveau mot de passe avec le code reçu
router.post('/mot-de-passe', limiteCodeReseau, limiteCode,
  [emailRule, codeRule, body('password').isLength({ min: 8 }).withMessage('Mot de passe minimum 8 caractères')],
  validate,
  async (req, res, next) => {
    try {
      const { email, code, password } = req.body
      await codeEmailService.changerMotDePasse({ email, code, password })
      res.json({ success: true, message: 'Mot de passe changé. Connectez-vous avec le nouveau.', data: null })
    } catch (err) {
      next(err)
    }
  }
)

// POST /api/auth/email/code — recevoir un code pour confirmer son adresse
router.post('/email/code', authenticate, authorize('citoyen', 'secouriste', 'organisation'), async (req, res, next) => {
  try {
    await codeEmailService.demanderVerification(req.user.id)
    res.json({ success: true, message: 'Code envoyé', data: null })
  } catch (err) {
    next(err)
  }
})

// POST /api/auth/email/verifier — confirmer son adresse avec le code reçu
router.post('/email/verifier', authenticate, authorize('citoyen', 'secouriste', 'organisation'),
  [codeRule], validate,
  async (req, res, next) => {
    try {
      await codeEmailService.verifierEmail(req.user.id, req.body.code)
      res.json({ success: true, message: 'Adresse confirmée', data: { email_verifie: true } })
    } catch (err) {
      next(err)
    }
  }
)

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
      `SELECT id, nom, prenom, telephone, email, role, created_at,
              email_verifie_at IS NOT NULL AS email_verifie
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

const passwordRule = body('password').isString().notEmpty().withMessage('Mot de passe requis')

// PATCH /api/auth/me — corriger son nom ou son numéro. Un secouriste passe par son organisation.
router.patch('/me', authenticate, authorize('citoyen'), limiteCompte,
  [
    body('nom').optional().isString().trim().isLength({ min: 1, max: 100 }).withMessage('Nom invalide'),
    body('prenom').optional().isString().trim().isLength({ min: 1, max: 100 }).withMessage('Prénom invalide'),
    body('telephone').optional().isString().trim().matches(/^\+?[0-9]{9,15}$/).withMessage('Numéro de téléphone invalide'),
    body().custom(corps => ['nom', 'prenom', 'telephone'].some(champ => corps?.[champ] !== undefined))
      .withMessage('Rien à modifier')
  ],
  validate,
  async (req, res, next) => {
    try {
      const { nom, prenom, telephone } = req.body
      const data = await compteService.modifierProfil(req.user.id, { nom, prenom, telephone })
      res.json({ success: true, message: 'Compte modifié', data })
    } catch (err) {
      next(err)
    }
  }
)

// PATCH /api/auth/email — changer d'adresse, avec son mot de passe
router.patch('/email', authenticate, authorize('citoyen'), limiteCompte, [emailRule, passwordRule], validate,
  async (req, res, next) => {
    try {
      const { email, password } = req.body
      const data = await compteService.changerEmail(req.user.id, { email, password })
      res.json({ success: true, message: 'Adresse changée', data })
    } catch (err) {
      next(err)
    }
  }
)

// POST /api/auth/suppression — supprimer son compte, avec son mot de passe. Une demande
// renvoyée après une réponse perdue reçoit 401 : le compte n'existe plus.
router.post('/suppression', authenticate, authorize('citoyen'), limiteCompte, [passwordRule], validate,
  async (req, res, next) => {
    try {
      await compteService.supprimerCompte(req.user.id, req.body.password)
      res.json({ success: true, message: 'Compte supprimé', data: null })
    } catch (err) {
      next(err)
    }
  }
)

module.exports = router