const express        = require('express')
const { body, param, query, validationResult } = require('express-validator')
const { db }         = require('../config/database')
const { publish }    = require('../config/mqtt')
const { authenticate, authorize } = require('../middleware/auth')
const { chargerSecouriste, exigerVerifie } = require('../middleware/secouriste')
const { upload }     = require('../config/upload')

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

// PATCH /api/secouristes/statut — passer en service / hors service (vérifié requis)
router.patch(
  '/statut',
  authenticate,
  authorize('secouriste'),
  chargerSecouriste,
  exigerVerifie,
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

// PATCH /api/secouristes/position — mettre à jour la position GPS (vérifié requis)
router.patch(
  '/position',
  authenticate,
  authorize('secouriste'),
  chargerSecouriste,
  exigerVerifie,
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

      // Publier la position via MQTT (QoS 0 — fréquent, perte acceptable)
      publish(
        `secouristes/position/${req.user.id}`,
        { secouriste_id: req.secouriste.id, latitude, longitude, timestamp: new Date().toISOString() },
        { qos: 0 }
      )

      res.json({ success: true, message: 'Position mise à jour', data: { latitude, longitude } })
    } catch (err) {
      next(err)
    }
  }
)

// POST /api/secouristes/documents — téléverser une pièce justificative
// (accessible même non vérifié : c'est l'étape pour DEMANDER la certification)
router.post(
  '/documents',
  authenticate,
  authorize('secouriste'),
  chargerSecouriste,
  (req, res, next) => {
    upload.single('fichier')(req, res, (err) => {
      if (err) return res.status(err.status || 400).json({ success: false, message: err.message })
      next()
    })
  },
  [body('type_document').isIn(['piece_identite', 'certificat_secourisme', 'autre'])
    .withMessage('Type de document invalide')],
  validate,
  async (req, res, next) => {
    try {
      if (!req.file) {
        return res.status(400).json({ success: false, message: 'Fichier requis (champ « fichier »)' })
      }
      const doc = await db.one(
        `INSERT INTO documents_secouriste
           (secouriste_id, type_document, nom_fichier, nom_original, mime_type, taille_octets, chemin)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, type_document, nom_original, mime_type, taille_octets, uploaded_at`,
        [req.secouriste.id, req.body.type_document, req.file.filename,
         req.file.originalname, req.file.mimetype, req.file.size, req.file.path]
      )
      res.status(201).json({ success: true, message: 'Document téléversé', data: doc })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/secouristes/me/verification — statut de certification du secouriste connecté
router.get(
  '/me/verification',
  authenticate,
  authorize('secouriste'),
  chargerSecouriste,
  async (req, res, next) => {
    try {
      const documents = await db.manyOrNone(
        `SELECT id, type_document, nom_original, mime_type, taille_octets, uploaded_at
         FROM documents_secouriste WHERE secouriste_id = $1 ORDER BY uploaded_at DESC`,
        [req.secouriste.id]
      )
      res.json({
        success: true,
        data: {
          type_secouriste:     req.secouriste.type_secouriste,
          statut_verification: req.secouriste.statut_verification,
          statut:              req.secouriste.statut,
          documents
        }
      })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/secouristes/proches — secouristes disponibles ET vérifiés, triés par distance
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
           s.statut, s.type_secouriste,
           ST_Y(s.position::geometry) AS latitude,
           ST_X(s.position::geometry) AS longitude,
           ST_Distance(
             s.position::geography,
             ST_SetSRID(ST_MakePoint($2, $1), 4326)::geography
           ) AS distance_metres
         FROM secouristes s
         JOIN utilisateurs u ON u.id = s.utilisateur_id
         WHERE s.statut = 'en_service'
           AND s.statut_verification = 'verifie'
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
           a.id AS alerte_id, a.type_incident, a.latitude, a.longitude, a.description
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
           s.statut, s.type_secouriste,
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
// Administration de la certification (réservé admin)
// ─────────────────────────────────────────────────────────────

// GET /api/secouristes — liste complète des secouristes (admin), filtrable
// par statut de vérification (?verification=) et statut opérationnel (?statut=)
router.get(
  '/',
  authenticate,
  authorize('admin'),
  [
    query('verification').optional()
      .isIn(['en_attente', 'verifie', 'rejete']).withMessage('Filtre de vérification invalide'),
    query('statut').optional()
      .isIn(['en_service', 'hors_service', 'en_intervention']).withMessage('Statut invalide')
  ],
  validate,
  async (req, res, next) => {
    try {
      const { verification, statut } = req.query
      const secouristes = await db.manyOrNone(
        `SELECT
           s.id, s.type_secouriste, s.statut, s.statut_verification,
           s.organisation, s.motif_rejet, s.verifie_at,
           ST_Y(s.position::geometry) AS latitude,
           ST_X(s.position::geometry) AS longitude,
           u.nom, u.prenom, u.email, u.telephone, u.actif, u.created_at,
           COUNT(d.id)::int AS nb_documents
         FROM secouristes s
         JOIN utilisateurs u ON u.id = s.utilisateur_id
         LEFT JOIN documents_secouriste d ON d.secouriste_id = s.id
         WHERE ($1::statut_verif_enum IS NULL OR s.statut_verification = $1)
           AND ($2::statut_sec_enum   IS NULL OR s.statut = $2)
         GROUP BY s.id, u.id
         ORDER BY u.created_at DESC`,
        [verification || null, statut || null]
      )
      res.json({ success: true, data: secouristes })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/secouristes/verifications — demandes de certification en attente
router.get(
  '/verifications',
  authenticate,
  authorize('admin'),
  async (req, res, next) => {
    try {
      const demandes = await db.manyOrNone(
        `SELECT
           s.id, s.type_secouriste, s.statut_verification, s.organisation,
           u.nom, u.prenom, u.email, u.telephone, u.created_at,
           COUNT(d.id)::int AS nb_documents
         FROM secouristes s
         JOIN utilisateurs u ON u.id = s.utilisateur_id
         LEFT JOIN documents_secouriste d ON d.secouriste_id = s.id
         WHERE s.statut_verification = 'en_attente'
         GROUP BY s.id, u.id
         ORDER BY u.created_at ASC`
      )
      res.json({ success: true, data: demandes })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/secouristes/documents/:docId/fichier — télécharger une pièce (admin)
router.get(
  '/documents/:docId/fichier',
  authenticate,
  authorize('admin'),
  [param('docId').isUUID().withMessage('ID document invalide')],
  validate,
  async (req, res, next) => {
    try {
      const doc = await db.oneOrNone(
        'SELECT chemin, mime_type, nom_original FROM documents_secouriste WHERE id = $1',
        [req.params.docId]
      )
      if (!doc) {
        return res.status(404).json({ success: false, message: 'Document introuvable' })
      }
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

// GET /api/secouristes/:secouristeId/documents — pièces d'un secouriste (admin)
router.get(
  '/:secouristeId/documents',
  authenticate,
  authorize('admin'),
  [param('secouristeId').isUUID().withMessage('ID secouriste invalide')],
  validate,
  async (req, res, next) => {
    try {
      const documents = await db.manyOrNone(
        `SELECT id, type_document, nom_original, mime_type, taille_octets, uploaded_at
         FROM documents_secouriste WHERE secouriste_id = $1 ORDER BY uploaded_at DESC`,
        [req.params.secouristeId]
      )
      res.json({ success: true, data: documents })
    } catch (err) {
      next(err)
    }
  }
)

// PATCH /api/secouristes/:secouristeId/verification — certifier ou refuser (admin)
router.patch(
  '/:secouristeId/verification',
  authenticate,
  authorize('admin'),
  [
    param('secouristeId').isUUID().withMessage('ID secouriste invalide'),
    body('decision').isIn(['verifie', 'rejete']).withMessage('Décision invalide (verifie | rejete)'),
    body('motif').optional().isString().isLength({ max: 500 })
  ],
  validate,
  async (req, res, next) => {
    try {
      const { decision, motif } = req.body
      const sec = await db.oneOrNone(
        'SELECT id, utilisateur_id FROM secouristes WHERE id = $1',
        [req.params.secouristeId]
      )
      if (!sec) {
        return res.status(404).json({ success: false, message: 'Secouriste introuvable' })
      }

      const maj = await db.one(
        `UPDATE secouristes
         SET statut_verification = $1,
             verifie_par = $2,
             verifie_at  = NOW(),
             motif_rejet = $3,
             statut = CASE WHEN $1 = 'rejete' THEN 'hors_service'::statut_sec_enum ELSE statut END
         WHERE id = $4
         RETURNING id, statut_verification, statut, verifie_at`,
        [decision, req.user.id, decision === 'rejete' ? (motif || null) : null, sec.id]
      )

      const contenu = decision === 'verifie'
        ? 'Votre compte secouriste a été certifié — vous pouvez désormais intervenir.'
        : 'Votre demande de certification a été refusée' + (motif ? ` : ${motif}` : '.')

      await db.none(
        `INSERT INTO notifications (destinataire_id, type_notif, contenu)
         VALUES ($1, 'verification', $2)`,
        [sec.utilisateur_id, contenu]
      )

      publish(
        `notifications/secouriste/${sec.utilisateur_id}`,
        { type: 'verification', decision, motif: motif || null, timestamp: new Date().toISOString() },
        { qos: 1 }
      )

      res.json({ success: true, message: `Secouriste ${decision}`, data: maj })
    } catch (err) {
      next(err)
    }
  }
)

module.exports = router
