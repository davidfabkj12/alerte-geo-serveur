const express = require('express')
const { body, param, query, validationResult } = require('express-validator')
const organisationService = require('../services/organisationService')
const { authenticate, authorize } = require('../middleware/auth')
const { chargerOrganisation } = require('../middleware/organisation')
const { uploadOrganisation } = require('../config/upload')
const { db } = require('../config/database')
const { limiteInscription } = require('../middleware/rateLimit')

const router = express.Router()

// Middlewares appliqués à tous les endpoints « organisation gère ses secouristes ».
const orgGuard = [authenticate, authorize('organisation'), chargerOrganisation]

const DOMAINES = ['medical', 'securite', 'incendie', 'accident', 'autre']

function validate(req, res, next) {
  const errors = validationResult(req)
  if (!errors.isEmpty()) {
    return res.status(400).json({
      success: false,
      message: 'Données invalides',
      errors: errors.array().map(e => ({ field: e.path, message: e.msg }))
    })
  }
  next()
}

// ── Inscription publique d'une organisation ───────────────────────────────────
const registerRules = [
  body('nom').trim().notEmpty().withMessage('Raison sociale requise'),
  body('telephone').trim().matches(/^\+?[0-9]{9,15}$/).withMessage('Téléphone invalide'),
  body('email').isEmail().normalizeEmail().withMessage('Email invalide'),
  body('password').isLength({ min: 8 }).withMessage('Mot de passe minimum 8 caractères'),
  body('type').optional().isIn(['etatique', 'prive']).withMessage('Type invalide'),
  body('domaines').isArray({ min: 1 }).withMessage('Au moins un domaine'),
  body('domaines.*').isIn(DOMAINES).withMessage('Domaine invalide'),
  body('adresse').optional().trim()
]

// POST /api/organisations/register
router.post('/register', limiteInscription, registerRules, validate, async (req, res, next) => {
  try {
    const { nom, email, telephone, password, type, domaines, adresse } = req.body
    const result = await organisationService.registerOrganisation({
      nom, email, telephone, password, type, domaines, adresse
    })
    res.status(201).json({
      success: true,
      message: 'Organisation enregistrée — en attente de validation',
      data: result
    })
  } catch (err) {
    next(err)
  }
})

// ── Espace admin : liste + vérification ───────────────────────────────────────

// GET /api/organisations?statut=en_attente
router.get(
  '/',
  authenticate,
  authorize('admin'),
  [query('statut').optional().isIn(['en_attente', 'verifie', 'rejete'])],
  validate,
  async (req, res, next) => {
    try {
      const data = await organisationService.listerOrganisations({ statut: req.query.statut })
      res.json({ success: true, data })
    } catch (err) {
      next(err)
    }
  }
)

// PATCH /api/organisations/:id/verifier  { decision: verifie|rejete, motif? }
router.patch(
  '/:id/verifier',
  authenticate,
  authorize('admin'),
  [
    param('id').isUUID().withMessage('ID invalide'),
    body('decision').isIn(['verifie', 'rejete']).withMessage('Décision invalide'),
    body('motif').optional().trim()
  ],
  validate,
  async (req, res, next) => {
    try {
      const result = await organisationService.verifierOrganisation({
        id:      req.params.id,
        decision: req.body.decision,
        motif:    req.body.motif,
        adminId:  req.user.id
      })
      res.json({ success: true, message: 'Organisation mise à jour', data: result })
    } catch (err) {
      next(err)
    }
  }
)

// ── L'organisation gère ses secouristes (role=organisation, scoppé à elle-même) ──

// GET /api/organisations/moi — profil de l'organisation connectée
router.get('/moi', orgGuard, async (req, res, next) => {
  try {
    const data = await organisationService.getProfil(req.organisation.id)
    res.json({ success: true, data })
  } catch (err) {
    next(err)
  }
})

// POST /api/organisations/documents — l'organisation dépose une pièce (licence/agrément)
// avant validation par l'admin (autorisé même en attente).
router.post(
  '/documents',
  authenticate, authorize('organisation'), chargerOrganisation,
  (req, res, next) => {
    uploadOrganisation.single('fichier')(req, res, (err) => {
      if (err) return res.status(err.status || 400).json({ success: false, message: err.message })
      next()
    })
  },
  [body('type_document').isIn(['licence', 'agrement', 'autre']).withMessage('Type de document invalide')],
  validate,
  async (req, res, next) => {
    try {
      if (!req.file) {
        return res.status(400).json({ success: false, message: 'Fichier requis (champ « fichier »)' })
      }
      const doc = await db.one(
        `INSERT INTO documents_organisation
           (organisation_id, type_document, nom_fichier, nom_original, mime_type, taille_octets, chemin)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, type_document, nom_original, mime_type, taille_octets, uploaded_at`,
        [req.organisation.id, req.body.type_document, req.file.filename,
         req.file.originalname, req.file.mimetype, req.file.size, req.file.path]
      )
      res.status(201).json({ success: true, message: 'Document téléversé', data: doc })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/organisations/mes-documents — pièces de l'organisation connectée
router.get('/mes-documents', orgGuard, async (req, res, next) => {
  try {
    const data = await db.manyOrNone(
      `SELECT id, type_document, nom_original, mime_type, taille_octets, uploaded_at
       FROM documents_organisation WHERE organisation_id = $1 ORDER BY uploaded_at DESC`,
      [req.organisation.id]
    )
    res.json({ success: true, data })
  } catch (err) {
    next(err)
  }
})

// GET /api/organisations/mes-secouristes
router.get('/mes-secouristes', orgGuard, async (req, res, next) => {
  try {
    const data = await organisationService.listerSecouristes(req.organisation.id)
    res.json({ success: true, data })
  } catch (err) {
    next(err)
  }
})

// POST /api/organisations/secouristes — crée un secouriste + génère son mot de passe
router.post(
  '/secouristes',
  orgGuard,
  [
    body('nom').trim().notEmpty().withMessage('Nom requis'),
    body('prenom').trim().notEmpty().withMessage('Prénom requis'),
    body('telephone').trim().matches(/^\+?[0-9]{9,15}$/).withMessage('Téléphone invalide'),
    body('email').isEmail().normalizeEmail().withMessage('Email invalide')
  ],
  validate,
  async (req, res, next) => {
    try {
      const { nom, prenom, telephone, email } = req.body
      const result = await organisationService.creerSecouriste({
        organisationId: req.organisation.id,
        nom, prenom, telephone, email
      })
      res.status(201).json({
        success: true,
        message: 'Secouriste créé — mot de passe initial à communiquer',
        data: result // { secouriste, motDePasse }
      })
    } catch (err) {
      next(err)
    }
  }
)

// PATCH /api/organisations/secouristes/:id — { actif?, statut? }
router.patch(
  '/secouristes/:id',
  orgGuard,
  [
    param('id').isUUID().withMessage('ID invalide'),
    body('actif').optional().isBoolean().withMessage('actif invalide'),
    body('statut').optional().isIn(['en_service', 'hors_service', 'en_intervention'])
  ],
  validate,
  async (req, res, next) => {
    try {
      const data = await organisationService.majSecouriste({
        organisationId: req.organisation.id,
        secouristeId:   req.params.id,
        actif:          req.body.actif,
        statut:         req.body.statut
      })
      res.json({ success: true, message: 'Secouriste mis à jour', data })
    } catch (err) {
      next(err)
    }
  }
)

// DELETE /api/organisations/secouristes/:id
router.delete(
  '/secouristes/:id',
  orgGuard,
  [param('id').isUUID().withMessage('ID invalide')],
  validate,
  async (req, res, next) => {
    try {
      const data = await organisationService.supprimerSecouriste({
        organisationId: req.organisation.id,
        secouristeId:   req.params.id
      })
      res.json({ success: true, message: 'Secouriste supprimé', data })
    } catch (err) {
      next(err)
    }
  }
)

// POST /api/organisations/secouristes/:id/reset-mdp
router.post(
  '/secouristes/:id/reset-mdp',
  orgGuard,
  [param('id').isUUID().withMessage('ID invalide')],
  validate,
  async (req, res, next) => {
    try {
      const data = await organisationService.reinitialiserMotDePasse({
        organisationId: req.organisation.id,
        secouristeId:   req.params.id
      })
      res.json({ success: true, message: 'Mot de passe réinitialisé', data })
    } catch (err) {
      next(err)
    }
  }
)

// ── Heures de service + audit d'attribution d'un secouriste ──────────────────

// GET /api/organisations/secouristes/:id/horaires
router.get(
  '/secouristes/:id/horaires',
  orgGuard,
  [param('id').isUUID().withMessage('ID invalide')],
  validate,
  async (req, res, next) => {
    try {
      const data = await organisationService.listerHoraires({
        organisationId: req.organisation.id,
        secouristeId:   req.params.id
      })
      res.json({ success: true, data })
    } catch (err) {
      next(err)
    }
  }
)

// POST /api/organisations/secouristes/:id/horaires — { jour_semaine, heure_debut, heure_fin }
router.post(
  '/secouristes/:id/horaires',
  orgGuard,
  [
    param('id').isUUID().withMessage('ID invalide'),
    body('jour_semaine').isInt({ min: 0, max: 6 }).withMessage('Jour de la semaine invalide (0-6)'),
    body('heure_debut').matches(/^([01]\d|2[0-3]):[0-5]\d$/).withMessage('Heure de début invalide (HH:MM)'),
    body('heure_fin').matches(/^([01]\d|2[0-3]):[0-5]\d$/).withMessage('Heure de fin invalide (HH:MM)')
  ],
  validate,
  async (req, res, next) => {
    try {
      const data = await organisationService.ajouterHoraire({
        organisationId: req.organisation.id,
        secouristeId:   req.params.id,
        jourSemaine:    req.body.jour_semaine,
        heureDebut:     req.body.heure_debut,
        heureFin:       req.body.heure_fin
      })
      res.status(201).json({ success: true, message: 'Créneau ajouté', data })
    } catch (err) {
      next(err)
    }
  }
)

// DELETE /api/organisations/secouristes/:id/horaires/:horaireId
router.delete(
  '/secouristes/:id/horaires/:horaireId',
  orgGuard,
  [
    param('id').isUUID().withMessage('ID invalide'),
    param('horaireId').isUUID().withMessage('ID créneau invalide')
  ],
  validate,
  async (req, res, next) => {
    try {
      const data = await organisationService.supprimerHoraire({
        organisationId: req.organisation.id,
        secouristeId:   req.params.id,
        horaireId:      req.params.horaireId
      })
      res.json({ success: true, message: 'Créneau supprimé', data })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/organisations/secouristes/:id/tentatives — audit des propositions reçues
router.get(
  '/secouristes/:id/tentatives',
  orgGuard,
  [param('id').isUUID().withMessage('ID invalide')],
  validate,
  async (req, res, next) => {
    try {
      const data = await organisationService.listerTentatives({
        organisationId: req.organisation.id,
        secouristeId:   req.params.id
      })
      res.json({ success: true, data })
    } catch (err) {
      next(err)
    }
  }
)

// ── Revue des pièces par l'admin ──────────────────────────────────────────────

// GET /api/organisations/documents/:docId/fichier — télécharger une pièce (admin)
router.get(
  '/documents/:docId/fichier',
  authenticate, authorize('admin'),
  [param('docId').isUUID().withMessage('ID document invalide')],
  validate,
  async (req, res, next) => {
    try {
      const doc = await db.oneOrNone(
        'SELECT chemin, mime_type FROM documents_organisation WHERE id = $1',
        [req.params.docId]
      )
      if (!doc) return res.status(404).json({ success: false, message: 'Document introuvable' })
      res.type(doc.mime_type || 'application/octet-stream')
      res.sendFile(doc.chemin, (err) => {
        if (err && !res.headersSent) {
          res.status(404).json({ success: false, message: 'Fichier indisponible sur le serveur' })
        }
      })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/organisations/:id/documents — pièces d'une organisation (admin).
// Défini en dernier : le segment :id ne doit pas capturer les routes littérales ci-dessus.
router.get(
  '/:id/documents',
  authenticate, authorize('admin'),
  [param('id').isUUID().withMessage('ID invalide')],
  validate,
  async (req, res, next) => {
    try {
      const data = await db.manyOrNone(
        `SELECT id, type_document, nom_original, mime_type, taille_octets, uploaded_at
         FROM documents_organisation WHERE organisation_id = $1 ORDER BY uploaded_at DESC`,
        [req.params.id]
      )
      res.json({ success: true, data })
    } catch (err) {
      next(err)
    }
  }
)

module.exports = router