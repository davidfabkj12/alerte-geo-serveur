const router = require('express').Router()
const { body, param, query } = require('express-validator')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validation')
const multer = require('multer')
const { TAILLE_MAX } = require('../config/upload')
const service = require('../services/disparitionService')
const { TAILLES } = require('../services/photoDisparition')

router.use((req, res, next) => {
  res.set('Cache-Control', 'no-store')
  next()
}, authenticate)

const lecteur = authorize('citoyen', 'secouriste', 'organisation', 'admin')
const gestion = authorize('organisation', 'admin')
const identifiant = param('id').isUUID()
const texte = (champ, max) => body(champ).isString().bail().trim().isLength({ min: 1, max })
const motif = texte('motif', 1000)

function repondre(operation, status = 200) {
  return async (req, res, next) => {
    try {
      const data = await operation(req)
      // Demande rejouée : 200 et la fiche déjà créée.
      res.status(data?.rejouee ? 200 : status).json({ success: true, data })
    } catch (err) {
      next(err)
    }
  }
}

const recevoir = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: TAILLE_MAX, files: 1, fields: 10, fieldSize: 10000, parts: 12 }
}).single('photo')

function portrait(req, res, next) {
  recevoir(req, res, err => {
    if (!err) return next()
    const taille = err.code === 'LIMIT_FILE_SIZE'
    res.status(taille ? 413 : 400).json({
      success: false, message: taille ? 'Photo limitée à 5 Mio' : 'Formulaire photo invalide'
    })
  })
}

router.post('/', authorize('citoyen'), portrait, [
  body('ville_id').isString().bail().isUUID(),
  texte('prenom', 100),
  body('age').custom(age => typeof age === 'string' && /^\d{1,5}$/.test(age) && Number(age) <= 32767).toInt(),
  texte('signalement', 2000),
  texte('dernier_lieu', 500),
  body('disparition_at').isString().bail().isISO8601({ strict: true, strictSeparator: true })
    .matches(/T.*(Z|[+-]\d\d:\d\d)$/).custom(date => Date.parse(date) <= Date.now()),
  body('telephone_famille').isString().bail().trim().matches(/^\+?[0-9]{9,15}$/),
  body('cle_client').optional().isString().bail().isUUID()
], validate, repondre(req => service.declarer(req.user, req.body, req.file?.buffer), 201))

router.get('/', lecteur, repondre(req => service.consulter(req.user)))
router.get('/veille', gestion, repondre(req => service.veille(req.user)))
router.get('/miennes', authorize('citoyen'), repondre(req => service.declarees(req.user)))
router.get('/:id', lecteur, identifiant, validate, repondre(req => service.consulter(req.user, req.params.id)))

router.get('/:id/photo', lecteur, identifiant, query('taille').optional().custom(t => TAILLES.includes(t)), validate, async (req, res, next) => {
  try {
    const image = await service.portrait(req.user, req.params.id, req.query.taille)
    res.type('image/jpeg').send(image)
  } catch (err) {
    next(err)
  }
})

router.post('/:id/retrouver', authorize('citoyen'), identifiant, validate,
  repondre(req => service.retrouver(req.user, req.params.id)))

function decision(action) {
  return repondre(req => service.decider(req.user, req.params.id, action, ['retiree', 'refusee'].includes(action) ? req.body.motif : null))
}

router.post('/:id/valider', gestion, identifiant,
  body('telephone_confirme').custom(valeur => valeur === true), validate, decision('validee'))
router.post('/:id/refuser', gestion, identifiant, motif, validate, decision('refusee'))
router.post('/:id/retirer', gestion, identifiant, motif, validate, decision('retiree'))
router.post('/:id/prolonger', gestion, identifiant, validate, decision('prolongation'))
router.post('/:id/cloturer', gestion, identifiant, validate, decision('cloturee'))

module.exports = router
