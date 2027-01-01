const express        = require('express')
const { body, param, query, validationResult } = require('express-validator')
const { validate } = require('../middleware/validation')
const alerteService  = require('../services/alerteService')
const sosProches     = require('../services/sosProchesService')
const rapportService = require('../services/rapportService')
const { vueParSecouriste } = require('../utils/victime')
const path           = require('path')
const { authenticate, authorize } = require('../middleware/auth')
const { db } = require('../config/database')
const { uploadRapport, DOC_DIR_RAPPORT } = require('../config/upload')
const { limiteAlerte } = require('../middleware/rateLimit')

const router = express.Router()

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
    .withMessage('Description trop longue (max 500 chars)'),
  // SOS rejouable (envoi hors ligne) : clé tirée par l'app, heure du SOS sur le téléphone.
  body('cle_client').optional().isUUID().withMessage('Clé d\'alerte invalide'),
  body('declenchee_at').optional().isISO8601().withMessage('Heure de déclenchement invalide'),
  // Qualité de la position : rayon d'incertitude en mètres et heure de la mesure.
  body('precision_m').optional().isFloat({ min: 0, max: 100000 }).withMessage('Précision de position invalide'),
  body('position_at').optional().isISO8601().withMessage('Heure de position invalide')
]

// Le numéro et la position servent pendant l'intervention. Ensuite, la position serait
// celle du secouriste au moment de la lecture : le citoyen pourrait le suivre sans fin.
function secouristePourCitoyen(a) {
  const enCours = !sosProches.TERMINES.includes(a.statut)
  const nombre = valeur => (enCours && valeur != null ? parseFloat(valeur) : null)
  return {
    id:           a.sec_utilisateur_id, // user id (expéditeur des positions sur suivi/citoyen/{id})
    nom:          a.sec_nom,
    prenom:       a.sec_prenom,
    telephone:    enCours ? a.sec_telephone : null,
    organisation: a.sec_organisation,
    latitude:     nombre(a.sec_latitude),
    longitude:    nombre(a.sec_longitude)
  }
}

const statutRules = [
  param('id').isUUID().withMessage('ID alerte invalide'),
  body('statut')
    .isIn(['en_cours', 'en_route', 'sur_place', 'cloture', 'annulee'])
    .withMessage('Statut invalide')
]

const paginationRules = [
  query('limite').optional().isInt({ min: 1, max: 100 }).withMessage('limite : entre 1 et 100'),
  query('offset').optional().isInt({ min: 0, max: 100000 }).withMessage('offset invalide')
]

// POST /api/alertes — créer une alerte (citoyen uniquement)
router.post(
  '/',
  authenticate,
  authorize('citoyen'),
  limiteAlerte,
  creerAlerteRules,
  validate,
  async (req, res, next) => {
    try {
      const {
        type_incident, latitude, longitude, description, cle_client, declenchee_at, precision_m, position_at
      } = req.body
      const result = await alerteService.creerAlerte({
        citoyenId:    req.user.id,
        typeIncident: type_incident,
        latitude:     parseFloat(latitude),
        longitude:    parseFloat(longitude),
        description,
        cleClient:    cle_client,
        declencheeAt: declenchee_at,
        precisionM:   precision_m === undefined ? null : parseFloat(precision_m),
        positionAt:   position_at
      })
      // Rejeu d'une alerte déjà reçue (réponse perdue lors d'une coupure) : 200 et
      // l'alerte existante, sans nouveau dispatch.
      res.status(result.rejouee ? 200 : 201).json({
        success: true,
        message: result.rejouee ? 'Alerte déjà reçue' : 'Alerte créée et diffusée',
        data:    result
      })
    } catch (err) {
      next(err)
    }
  }
)

// GET /api/alertes — lister toutes les alertes (admin uniquement : la liste
// contient l'identité et le téléphone de tous les citoyens). Le secouriste
// passe par /secouristes/mes-alertes et /secouristes/mes-propositions.
router.get(
  '/',
  authenticate,
  authorize('admin'),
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

// Les SOS retirés de la liste par le citoyen n'y reviennent pas. `offset` : les plus anciens.
router.get('/mes-alertes', authenticate, paginationRules, validate, async (req, res, next) => {
  try {
    const { limite = 20, offset = 0 } = req.query
    // citoyen_id référence citoyens.id, pas utilisateurs.id :
    // on relie donc via la table citoyens à partir de l'utilisateur connecté.
    // On joint le secouriste assigné (s'il y en a un) pour permettre à l'app citoyen
    // de reprendre le suivi carte/appel après un redémarrage (l'objet `secouriste`
    // suit la même forme que dans les notifications MQTT). LEFT JOIN : null sinon.
    const lignes = await db.any(`
      SELECT
        a.id, a.type_incident, a.statut, a.latitude, a.longitude,
        a.description, a.created_at, a.secouriste_id, a.escaladee_at,
        a.prise_en_charge_at, a.cloture_at, a.annulee_at,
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
      WHERE c.utilisateur_id = $1 AND a.masquee_at IS NULL
      ORDER BY a.created_at DESC, a.id
      LIMIT $2 OFFSET $3
    `, [req.user.id, Number(limite), Number(offset)])

    // Au plus une alerte est en cours : ses proches prévenus voyagent avec elle, pour
    // que le suivi du SOS ne demande qu'une seule requête sur un réseau lent.
    const enCours = lignes.find(a => !sosProches.TERMINES.includes(a.statut))
    const prevenus = enCours ? await sosProches.listerPrevenus(enCours.id) : []

    const alertes = lignes.map(a => ({
      proches:       a === enCours ? prevenus : [],
      id:            a.id,
      type_incident: a.type_incident,
      statut:        a.statut,
      latitude:      a.latitude,
      longitude:     a.longitude,
      description:   a.description,
      created_at:    a.created_at,
      prise_en_charge_at: a.prise_en_charge_at,
      cloture_at:    a.cloture_at,
      annulee_at:    a.annulee_at,
      // Aucun secouriste disponible pour l'instant : l'app réaffiche le message
      // et les numéros d'urgence après un redémarrage.
      escaladee:     !!a.escaladee_at && a.statut === 'en_attente' && !a.secouriste_id,
      // Le secouriste est assigné dès le dispatch (pour qu'il voie l'alerte dans sa
      // liste), mais on ne l'expose au citoyen qu'à partir de la prise en charge.
      secouriste:    (a.secouriste_id && a.statut !== 'en_attente') ? secouristePourCitoyen(a) : null
    }))

    res.json({ success: true, data: alertes })
  } catch (err) {
    next(err)
  }
})

// GET /api/alertes/:id — détail d'une alerte, réservé à ceux qui y ont part :
// le citoyen auteur, le secouriste assigné ou à qui elle est proposée, l'admin.
// Un tiers reçoit 404 (même réponse qu'une alerte inexistante : on ne confirme
// pas l'existence d'une alerte qui ne le concerne pas).
router.get(
  '/:id',
  authenticate,
  [param('id').isUUID().withMessage('ID invalide')],
  validate,
  async (req, res, next) => {
    try {
      if (!(await alerteService.peutVoirAlerte(req.params.id, req.user))) {
        return res.status(404).json({ success: false, message: 'Alerte introuvable' })
      }
      const alerte = await alerteService.getAlerteById(req.params.id)
      if (req.user.role === 'admin') return res.json({ success: true, data: alerte })
      // Le citoyen apprend qui vient par `mes-alertes`, à partir de la prise en charge.
      const { organisation_nom, ...vue } = alerte
      res.json({ success: true, data: req.user.role === 'secouriste' ? vueParSecouriste(vue) : vue })
    } catch (err) {
      next(err)
    }
  }
)

// PATCH /api/alertes/:id/statut — mise à jour statut (secouriste assigné, ou admin).
// L'assignation et les transitions permises sont vérifiées par le service.
router.patch(
  '/:id/statut',
  authenticate,
  authorize('secouriste', 'admin'),
  statutRules,
  validate,
  async (req, res, next) => {
    try {
      const result = await alerteService.mettreAJourStatut({
        alerteId:         req.params.id,
        statut:      req.body.statut,
        utilisateur: req.user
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

// PATCH /api/alertes/:id/repondre — le secouriste proposé accepte ou décline
router.patch(
  '/:id/repondre',
  authenticate,
  authorize('secouriste'),
  [
    param('id').isUUID().withMessage('ID alerte invalide'),
    body('decision').isIn(['accepter', 'decliner']).withMessage('Décision invalide')
  ],
  validate,
  async (req, res, next) => {
    try {
      const result = await alerteService.repondreAttribution({
        alerteId:         req.params.id,
        secouristeUserId: req.user.id,
        decision:         req.body.decision
      })
      res.json({ success: true, message: `Proposition ${result.statut}`, data: result })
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

// PATCH /api/alertes/:id/masquer — le citoyen retire un SOS terminé de sa liste
router.patch(
  '/:id/masquer',
  authenticate,
  authorize('citoyen'),
  [param('id').isUUID().withMessage('ID alerte invalide')],
  validate,
  async (req, res, next) => {
    try {
      await alerteService.masquerPourCitoyen({ alerteId: req.params.id, citoyenUserId: req.user.id })
      res.json({ success: true, message: 'SOS retiré de votre liste', data: null })
    } catch (err) {
      next(err)
    }
  }
)

// Vérifie que l'alerte existe et est bien assignée au secouriste connecté
// (l'admin passe sans contrôle d'assignation). Renvoie l'id de l'alerte ou null.
async function alerteDuSecouriste(alerteId, req) {
  if (req.user.role === 'admin') {
    const a = await db.oneOrNone('SELECT id FROM alertes WHERE id = $1', [alerteId])
    return a ? a.id : null
  }
  const a = await db.oneOrNone(
    `SELECT a.id
       FROM alertes a
       JOIN secouristes s ON s.id = a.secouriste_id
      WHERE a.id = $1 AND s.utilisateur_id = $2`,
    [alerteId, req.user.id]
  )
  return a ? a.id : null
}

// Garde commune aux routes de rapport : l'alerte doit être assignée au secouriste
// connecté (ou l'appelant est admin). Place l'id VALIDÉ dans req.alerteId.
// Doit passer AVANT multer : sinon le fichier est écrit sur disque avant tout
// contrôle, et l'id brut de l'URL (décodé, donc « ../ » possible) sert au nom.
async function exigerAlerteAssignee(req, res, next) {
  try {
    const alerteId = await alerteDuSecouriste(req.params.id, req)
    if (!alerteId) {
      return res.status(403).json({ success: false, message: 'Alerte introuvable ou non assignée' })
    }
    req.alerteId = alerteId
    next()
  } catch (err) {
    next(err)
  }
}

// Reçoit le PDF joint. La route n'écrit rien d'autre : le service garde ou efface le fichier.
function recevoirRapport(req, res, next) {
  uploadRapport.single('fichier')(req, res, (err) => {
    if (err) return res.status(err.status || 400).json({ success: false, message: err.message })
    next()
  })
}

const texteRapportRule = body('texte').optional().isString().isLength({ max: 5000 })
  .withMessage('Rapport trop long (max 5000 caractères)')

// Après multer, un refus de validation laisserait le PDF sur le disque : le service l'efface.
const depotRapport = (enregistrer, message, regles) => async (req, res, next) => {
  try {
    await Promise.all(regles.map(r => r.run(req)))
    if (!validationResult(req).isEmpty()) {
      await rapportService.effacer(req.file)
      return validate(req, res, next)
    }
    const texte = (req.body.texte || '').trim()
    if (!texte && !req.file) {
      return res.status(400).json({ success: false, message: 'Rapport vide : texte ou PDF requis' })
    }
    const data = await enregistrer({
      alerteId: req.alerteId, auteurId: req.user.id, texte, fichier: req.file, cle: req.body.cle
    })
    res.json({ success: true, message, data })
  } catch (err) {
    next(err)
  }
}

// POST /api/alertes/:id/rapport — déposer le rapport d'intervention (texte et/ou PDF).
// Intervention terminée : ce qui a été envoyé ne change plus, le reste devient un ajout daté.
router.post(
  '/:id/rapport',
  authenticate,
  authorize('secouriste', 'admin'),
  [param('id').isUUID().withMessage('ID alerte invalide')],
  validate,
  exigerAlerteAssignee,
  recevoirRapport,
  depotRapport(rapportService.enregistrer, 'Rapport enregistré', [texteRapportRule])
)

// POST /api/alertes/:id/rapport/ajouts — compléter le rapport d'une intervention terminée
router.post(
  '/:id/rapport/ajouts',
  authenticate,
  authorize('secouriste', 'admin'),
  [param('id').isUUID().withMessage('ID alerte invalide')],
  validate,
  exigerAlerteAssignee,
  recevoirRapport,
  depotRapport(rapportService.completer, 'Rapport complété',
    [texteRapportRule, body('cle').isUUID().withMessage('Clé d\'ajout invalide')])
)

async function envoyerRapport(req, res, next) {
  try {
    const nom = await rapportService.nomFichier(req.alerteId, req.params.ajoutId)
    res.type('application/pdf')
    // basename : défense en profondeur, le nom stocké ne peut pas sortir du dossier.
    res.sendFile(path.join(DOC_DIR_RAPPORT, path.basename(nom)), (err) => {
      if (err && !res.headersSent) {
        res.status(404).json({ success: false, message: 'Ce fichier n\'est plus disponible.' })
      }
    })
  } catch (err) {
    next(err)
  }
}

// GET /api/alertes/:id/rapport/fichier — télécharger le PDF du rapport
router.get(
  '/:id/rapport/fichier',
  authenticate,
  authorize('secouriste', 'admin'),
  [param('id').isUUID().withMessage('ID alerte invalide')],
  validate,
  exigerAlerteAssignee,
  envoyerRapport
)

// GET /api/alertes/:id/rapport/ajouts/:ajoutId/fichier — télécharger le PDF d'un ajout
router.get(
  '/:id/rapport/ajouts/:ajoutId/fichier',
  authenticate,
  authorize('secouriste', 'admin'),
  [param('id').isUUID().withMessage('ID alerte invalide'), param('ajoutId').isUUID().withMessage('ID ajout invalide')],
  validate,
  exigerAlerteAssignee,
  envoyerRapport
)

module.exports = router