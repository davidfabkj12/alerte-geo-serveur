const express        = require('express')
const { body, param, query, validationResult } = require('express-validator')
const { db }         = require('../config/database')
const { publish }    = require('../config/mqtt')
const { authenticate, authorize } = require('../middleware/auth')
const { chargerSecouriste } = require('../middleware/secouriste')

const router = express.Router()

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

// PATCH /api/secouristes/statut — passer en service / hors service
router.patch(
  '/statut',
  authenticate,
  authorize('secouriste'),
  chargerSecouriste,
  [body('statut').isIn(['en_service', 'hors_service', 'en_intervention'])
    .withMessage('Statut invalide')],
  validate,
  async (req, res, next) => {
    try {
      const updated = await db.one(
        `UPDATE secouristes SET statut = $1
         WHERE id = $2
         RETURNING id, statut`,
        [req.body.statut, req.secouriste.id]
      )

      // Publier la disponibilité via MQTT (QoS 1)
      publish(
        `secouristes/disponibilite/${req.user.id}`,
        { secouriste_id: req.secouriste.id, statut: req.body.statut, timestamp: new Date().toISOString() },
        { qos: 1 }
      )

      res.json({ success: true, message: `Statut mis à jour : ${req.body.statut}`, data: updated })
    } catch (err) {
      next(err)
    }
  }
)

// PATCH /api/secouristes/position — mettre à jour la position GPS
router.patch(
  '/position',
  authenticate,
  authorize('secouriste'),
  chargerSecouriste,
  [
    body('latitude').isFloat({ min: -90, max: 90 }).withMessage('Latitude invalide'),
    body('longitude').isFloat({ min: -180, max: 180 }).withMessage('Longitude invalide')
  ],
  validate,
  async (req, res, next) => {
    try {
      const { latitude, longitude } = req.body

      await db.none(
        `UPDATE secouristes
         SET position = ST_SetSRID(ST_MakePoint($1, $2), 4326),
             derniere_maj_pos = NOW()
         WHERE id = $3`,
        [longitude, latitude, req.secouriste.id]
      )

      // La position n'est diffusée qu'aux citoyens que ce secouriste est en train
      // de secourir, sur leur topic personnel `suivi/citoyen/{id}` (QoS 0 : flux
      // fréquent, perte acceptable). Hors intervention, elle ne quitte pas le
      // serveur : avant l'audit, tout abonné au broker suivait tous les secouristes.
      const suivis = await db.manyOrNone(
        `SELECT a.id AS alerte_id, c.utilisateur_id AS citoyen_utilisateur_id
         FROM alertes a
         JOIN citoyens c ON c.id = a.citoyen_id
         WHERE a.secouriste_id = $1
           AND a.statut IN ('en_cours', 'en_route', 'sur_place')`,
        [req.secouriste.id]
      )
      const horodatage = new Date().toISOString()
      for (const s of suivis) {
        publish(
          `suivi/citoyen/${s.citoyen_utilisateur_id}`,
          {
            alerte_id:     s.alerte_id,
            secouriste_id: req.user.id, // même id que `secouriste.id` des notifications
            latitude:      parseFloat(latitude),
            longitude:     parseFloat(longitude),
            timestamp:     horodatage
          },
          { qos: 0 }
        )
      }

      res.json({ success: true, message: 'Position mise à jour', data: { latitude, longitude } })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/secouristes/proches — secouristes disponibles, triés par distance
router.get(
  '/proches',
  authenticate,
  authorize('admin', 'secouriste'),
  async (req, res, next) => {
    try {
      const { latitude, longitude, rayon = 10000 } = req.query

      if (!latitude || !longitude) {
        return res.status(400).json({
          success: false,
          message: 'latitude et longitude requis'
        })
      }

      const secouristes = await db.manyOrNone(
        `SELECT
           s.id,
           u.nom, u.prenom, u.telephone,
           s.statut,
           ST_Y(s.position::geometry) AS latitude,
           ST_X(s.position::geometry) AS longitude,
           ST_Distance(
             s.position::geography,
             ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography
           ) AS distance_metres
         FROM secouristes s
         JOIN utilisateurs u ON u.id = s.utilisateur_id
         WHERE s.statut = 'en_service'
           AND s.position IS NOT NULL
           AND ST_DWithin(
             s.position::geography,
             ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography,
             $3
           )
         ORDER BY distance_metres ASC`,
        [parseFloat(latitude), parseFloat(longitude), parseFloat(rayon)]
      )

      res.json({ success: true, data: secouristes })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/secouristes/mes-alertes — alertes assignées au secouriste connecté
router.get(
  '/mes-alertes',
  authenticate,
  authorize('secouriste'),
  async (req, res, next) => {
    try {
      const alertes = await db.manyOrNone(
        `SELECT
           a.id, a.type_incident, a.statut,
           a.latitude, a.longitude, a.description,
           a.created_at, a.prise_en_charge_at,
           u.nom AS citoyen_nom, u.prenom AS citoyen_prenom,
           u.telephone AS citoyen_telephone
         FROM alertes a
         JOIN citoyens c ON c.id = a.citoyen_id
         JOIN utilisateurs u ON u.id = c.utilisateur_id
         JOIN secouristes s ON s.id = a.secouriste_id
         WHERE s.utilisateur_id = $1
           AND a.statut NOT IN ('cloture', 'annulee')
         ORDER BY a.created_at DESC`,
        [req.user.id]
      )

      res.json({ success: true, data: alertes })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/secouristes/mes-propositions — alertes en attente de réponse (accepter/décliner)
router.get(
  '/mes-propositions',
  authenticate,
  authorize('secouriste'),
  async (req, res, next) => {
    try {
      const propositions = await db.manyOrNone(
        `SELECT
           t.id AS tentative_id, t.distance_metres, t.created_at AS proposee_at,
           a.id AS alerte_id, a.type_incident, a.latitude, a.longitude, a.description,
           (SELECT COUNT(*)::int FROM tentatives_attribution t2
             WHERE t2.alerte_id = a.id
               AND t2.statut IN ('declinee', 'expiree')) AS refus_precedents
         FROM tentatives_attribution t
         JOIN secouristes s ON s.id = t.secouriste_id
         JOIN alertes a     ON a.id = t.alerte_id
         WHERE s.utilisateur_id = $1
           AND t.statut = 'proposee'
           AND a.statut = 'en_attente'
         ORDER BY t.created_at DESC`,
        [req.user.id]
      )
      res.json({ success: true, data: propositions })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/secouristes/moi — profil du secouriste connecté (identité + organisation)
router.get(
  '/moi',
  authenticate,
  authorize('secouriste'),
  async (req, res, next) => {
    try {
      const profil = await db.oneOrNone(
        `SELECT
           u.nom, u.prenom, u.email, u.telephone,
           s.statut,
           o.nom  AS organisation,
           o.type AS organisation_type
         FROM secouristes s
         JOIN utilisateurs u  ON u.id = s.utilisateur_id
         LEFT JOIN organisations o ON o.id = s.organisation_id
         WHERE s.utilisateur_id = $1`,
        [req.user.id]
      )
      if (!profil) {
        return res.status(404).json({ success: false, message: 'Profil secouriste introuvable' })
      }
      res.json({ success: true, data: profil })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/secouristes/mon-historique — interventions passées (clôturées / annulées)
router.get(
  '/mon-historique',
  authenticate,
  authorize('secouriste'),
  async (req, res, next) => {
    try {
      const alertes = await db.manyOrNone(
        `SELECT
           a.id, a.type_incident, a.statut,
           a.latitude, a.longitude, a.description,
           a.created_at, a.prise_en_charge_at, a.cloture_at,
           a.rapport_texte, a.rapport_at,
           (a.rapport_fichier IS NOT NULL) AS a_rapport_fichier,
           u.nom AS citoyen_nom, u.prenom AS citoyen_prenom,
           u.telephone AS citoyen_telephone
         FROM alertes a
         JOIN citoyens c ON c.id = a.citoyen_id
         JOIN utilisateurs u ON u.id = c.utilisateur_id
         JOIN secouristes s ON s.id = a.secouriste_id
         WHERE s.utilisateur_id = $1
           AND a.statut IN ('cloture', 'annulee')
         ORDER BY a.cloture_at DESC NULLS LAST, a.created_at DESC`,
        [req.user.id]
      )
      res.json({ success: true, data: alertes })
    } catch (err) {
      next(err)
    }
  }
)

// ─────────────────────────────────────────────────────────────
// Roster (réservé admin)
// ─────────────────────────────────────────────────────────────

// GET /api/secouristes — liste complète des secouristes (admin), filtrable
// par statut opérationnel (?statut=)
router.get(
  '/',
  authenticate,
  authorize('admin'),
  [
    query('statut').optional()
      .isIn(['en_service', 'hors_service', 'en_intervention']).withMessage('Statut invalide')
  ],
  validate,
  async (req, res, next) => {
    try {
      const { statut } = req.query
      const secouristes = await db.manyOrNone(
        `SELECT
           s.id, s.statut,
           ST_Y(s.position::geometry) AS latitude,
           ST_X(s.position::geometry) AS longitude,
           u.nom, u.prenom, u.email, u.telephone, u.actif, u.created_at
         FROM secouristes s
         JOIN utilisateurs u ON u.id = s.utilisateur_id
         WHERE ($1::statut_sec_enum IS NULL OR s.statut = $1)
         ORDER BY u.created_at DESC`,
        [statut || null]
      )
      res.json({ success: true, data: secouristes })
    } catch (err) {
      next(err)
    }
  }
)

module.exports = router
