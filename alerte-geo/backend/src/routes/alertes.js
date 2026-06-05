const express        = require('express')
const { body, param, query, validationResult } = require('express-validator')
const alerteService  = require('../services/alerteService')
const { authenticate, authorize } = require('../middleware/auth')
const { bloquerSecouristeNonVerifie } = require('../middleware/secouriste')
const { db } = require('../config/database')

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

const creerAlerteRules = [
  body('type_incident')
    .isIn(['medical', 'securite', 'incendie', 'accident', 'autre'])
    .withMessage('Type incident invalide'),
  body('latitude')
    .isFloat({ min: -90,  max: 90  })
    .withMessage('Latitude invalide'),
  body('longitude')
    .isFloat({ min: -180, max: 180 })
    .withMessage('Longitude invalide'),
  body('description')
    .optional()
    .isString()
    .isLength({ max: 500 })
    .withMessage('Description trop longue (max 500 chars)')
]

const statutRules = [
  param('id').isUUID().withMessage('ID alerte invalide'),
  body('statut')
    .isIn(['en_cours', 'en_route', 'sur_place', 'cloture', 'annulee'])
    .withMessage('Statut invalide')
]

// POST /api/alertes — créer une alerte (citoyen uniquement)
router.post(
  '/',
  authenticate,
  authorize('citoyen'),
  creerAlerteRules,
  validate,
  async (req, res, next) => {
    try {
      const { type_incident, latitude, longitude, description } = req.body
      const result = await alerteService.creerAlerte({
        citoyenId:    req.user.id,
        typeIncident: type_incident,
        latitude:     parseFloat(latitude),
        longitude:    parseFloat(longitude),
        description
      })
      res.status(201).json({
        success: true,
        message: 'Alerte créée et diffusée',
        data:    result
      })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/alertes — lister les alertes (admin ou secouriste)
router.get(
  '/',
  authenticate,
  authorize('admin', 'secouriste'),
  async (req, res, next) => {
    try {
      const { statut, limite, offset } = req.query
      const alertes = await alerteService.listerAlertes({
        statut,
        limite:  parseInt(limite)  || 50,
        offset:  parseInt(offset)  || 0
      })
      res.json({ success: true, data: alertes })
    } catch (err) {
      next(err)
    }
  }
)

router.get('/mes-alertes', authenticate, async (req, res, next) => {
  try {
    // citoyen_id référence citoyens.id, pas utilisateurs.id :
    // on relie donc via la table citoyens à partir de l'utilisateur connecté.
    // On joint le secouriste assigné (s'il y en a un) pour permettre à l'app citoyen
    // de reprendre le suivi carte/appel après un redémarrage (l'objet `secouriste`
    // suit la même forme que dans les notifications MQTT). LEFT JOIN : null sinon.
    const lignes = await db.any(`
      SELECT
        a.id, a.type_incident, a.statut, a.latitude, a.longitude,
        a.description, a.created_at, a.secouriste_id,
        su.id        AS sec_utilisateur_id,
        su.nom       AS sec_nom,
        su.prenom    AS sec_prenom,
        su.telephone AS sec_telephone,
        so.nom       AS sec_organisation,
        ST_Y(s.position::geometry) AS sec_latitude,
        ST_X(s.position::geometry) AS sec_longitude
      FROM alertes a
      JOIN citoyens c            ON c.id = a.citoyen_id
      LEFT JOIN secouristes s    ON s.id = a.secouriste_id
      LEFT JOIN utilisateurs su  ON su.id = s.utilisateur_id
      LEFT JOIN organisations so ON so.id = s.organisation_id
      WHERE c.utilisateur_id = $1
      ORDER BY a.created_at DESC
      LIMIT 20
    `, [req.user.id])

    const alertes = lignes.map(a => ({
      id:            a.id,
      type_incident: a.type_incident,
      statut:        a.statut,
      latitude:      a.latitude,
      longitude:     a.longitude,
      description:   a.description,
      created_at:    a.created_at,
      secouriste:    a.secouriste_id ? {
        id:           a.sec_utilisateur_id, // user id → topic secouristes/position/{id}
        nom:          a.sec_nom,
        prenom:       a.sec_prenom,
        telephone:    a.sec_telephone,
        organisation: a.sec_organisation,
        latitude:     a.sec_latitude  != null ? parseFloat(a.sec_latitude)  : null,
        longitude:    a.sec_longitude != null ? parseFloat(a.sec_longitude) : null
      } : null
    }))

    res.json({ success: true, data: alertes })
  } catch (err) {
    next(err)
  }
})

// GET /api/alertes/:id — détail d'une alerte
router.get(
  '/:id',
  authenticate,
  [param('id').isUUID().withMessage('ID invalide')],
  validate,
  async (req, res, next) => {
    try {
      const alerte = await alerteService.getAlerteById(req.params.id)
      res.json({ success: true, data: alerte })
    } catch (err) {
      next(err)
    }
  }
)

// PATCH /api/alertes/:id/statut — mise à jour statut (secouriste)
router.patch(
  '/:id/statut',
  authenticate,
  authorize('secouriste', 'admin'),
  bloquerSecouristeNonVerifie,
  statutRules,
  validate,
  async (req, res, next) => {
    try {
      const result = await alerteService.mettreAJourStatut({
        alerteId:         req.params.id,
        statut:           req.body.statut,
        secouristeUserId: req.user.id
      })
      res.json({
        success: true,
        message: `Statut mis à jour : ${req.body.statut}`,
        data:    result
      })
    } catch (err) {
      next(err)
    }
  }
)

// PATCH /api/alertes/:id/annuler — le citoyen annule sa propre alerte
router.patch(
  '/:id/annuler',
  authenticate,
  authorize('citoyen'),
  [param('id').isUUID().withMessage('ID alerte invalide')],
  validate,
  async (req, res, next) => {
    try {
      const result = await alerteService.annulerParCitoyen({
        alerteId:      req.params.id,
        citoyenUserId: req.user.id
      })
      res.json({ success: true, message: 'Alerte annulée', data: result })
    } catch (err) {
      next(err)
    }
  }
)

module.exports = router