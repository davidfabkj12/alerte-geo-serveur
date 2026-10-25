const express = require('express')
const { body, param, query, validationResult } = require('express-validator')
const { db } = require('../config/database')
const { authenticate, authorize } = require('../middleware/auth')
const { demanderSynchronisationMqtt } = require('../services/mqttIdentifiants')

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

// GET /api/utilisateurs — liste des comptes (admin), filtrable par rôle,
// statut d'activation (?actif=true|false) et recherche texte (?recherche=)
router.get(
  '/',
  authenticate,
  authorize('admin'),
  [
    query('role').optional().isIn(['citoyen', 'secouriste', 'organisation', 'admin']).withMessage('Rôle invalide'),
    query('actif').optional().isBoolean().withMessage('actif doit être un booléen')
  ],
  validate,
  async (req, res, next) => {
    try {
      const { role, actif, recherche } = req.query
      const utilisateurs = await db.manyOrNone(
        `SELECT id, nom, prenom, email, telephone, role, actif, created_at
         FROM utilisateurs
         WHERE ($1::role_enum IS NULL OR role = $1)
           AND ($2::boolean   IS NULL OR actif = $2)
           AND ($3 IS NULL OR (
                 LOWER(nom)    LIKE $3 OR
                 LOWER(prenom) LIKE $3 OR
                 LOWER(email)  LIKE $3))
         ORDER BY created_at DESC`,
        [
          role || null,
          actif === undefined ? null : (actif === 'true'),
          recherche ? `%${recherche.toLowerCase()}%` : null
        ]
      )
      res.json({ success: true, data: utilisateurs })
    } catch (err) {
      next(err)
    }
  }
)

// PATCH /api/utilisateurs/:id/statut — suspendre / réactiver un compte (admin)
router.patch(
  '/:id/statut',
  authenticate,
  authorize('admin'),
  [
    param('id').isUUID().withMessage('ID utilisateur invalide'),
    body('actif').isBoolean().withMessage('actif doit être un booléen')
  ],
  validate,
  async (req, res, next) => {
    try {
      // Un admin ne peut pas se suspendre lui-même
      if (req.params.id === req.user.id) {
        return res.status(400).json({
          success: false,
          message: 'Vous ne pouvez pas modifier le statut de votre propre compte.'
        })
      }

      // Suspension par l'admin : on trace la source (suspendu_par_admin) pour que
      // l'organisation ne puisse pas réactiver un secouriste sanctionné par l'admin.
      const maj = await db.oneOrNone(
        `UPDATE utilisateurs
         SET actif = $1, suspendu_par_admin = NOT $1, updated_at = NOW()
         WHERE id = $2
         RETURNING id, nom, prenom, email, role, actif`,
        [req.body.actif, req.params.id]
      )
      if (!maj) {
        return res.status(404).json({ success: false, message: 'Utilisateur introuvable' })
      }
      // Compte suspendu : retiré du broker MQTT (plus de connexion temps réel).
      demanderSynchronisationMqtt()

      res.json({
        success: true,
        message: maj.actif ? 'Compte réactivé' : 'Compte suspendu',
        data: maj
      })
    } catch (err) {
      next(err)
    }
  }
)

module.exports = router
