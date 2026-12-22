const router = require('express').Router()
const { body, param } = require('express-validator')
const { authenticate, authorize } = require('../middleware/auth')
const { validate } = require('../middleware/validation')
const { db } = require('../config/database')

router.use(authenticate)
const admin = authorize('admin')
const ville = [
  body('nom').isString().bail().trim().isLength({ min: 1, max: 150 }),
  body('numero_urgence').isString().bail().trim().matches(/^\+?[0-9]{2,15}$/),
  body('latitude').custom(x => Number.isFinite(x) && Math.abs(x) <= 90),
  body('longitude').custom(x => Number.isFinite(x) && Math.abs(x) <= 180),
  body('rayon_metres').custom(x => Number.isInteger(x) && x > 0 && x <= 2147483647)
]
const colonnes = 'id, nom, numero_urgence, ST_Y(centre) AS latitude, ST_X(centre) AS longitude, rayon_metres'

router.get('/', async (req, res) => {
  const data = await db.any(`SELECT ${colonnes} FROM villes ORDER BY nom, id`)
  res.json({ success: true, data })
})

async function enregistrer(req, res) {
  const { nom, numero_urgence, longitude, latitude, rayon_metres } = req.body
  const valeurs = [nom, numero_urgence, longitude, latitude, rayon_metres]
  const data = req.params.id
    ? await db.oneOrNone(`UPDATE villes SET nom=$1, numero_urgence=$2,
        centre=ST_SetSRID(ST_Point($3,$4),4326), rayon_metres=$5 WHERE id=$6
        RETURNING ${colonnes}`, [...valeurs, req.params.id])
    : await db.one(`INSERT INTO villes(nom,numero_urgence,centre,rayon_metres)
        VALUES ($1,$2,ST_SetSRID(ST_Point($3,$4),4326),$5) RETURNING ${colonnes}`, valeurs)
  if (!data) return res.status(404).json({ success: false, message: 'Ville introuvable' })
  res.status(req.params.id ? 200 : 201).json({ success: true, data })
}

router.post('/', admin, ville, validate, enregistrer)
router.put('/:id', admin, param('id').isUUID(), ville, validate, enregistrer)
router.put('/habilitations/:id', admin, param('id').isUUID(),
  body('ville_id').isString().bail().isUUID(), body('active').custom(x => typeof x === 'boolean'),
  validate, async (req, res) => {
    const data = await db.oneOrNone(`UPDATE organisations o SET ville_id=v.id, valide_disparitions=$3
      FROM villes v WHERE o.id=$1 AND v.id=$2 AND o.statut_verification='verifie'
      RETURNING o.id, o.ville_id, o.valide_disparitions`, [req.params.id, req.body.ville_id, req.body.active])
    if (!data) return res.status(409).json({ success: false, message: 'Vérifiez la ville et la validation de l’organisation.' })
    res.json({ success: true, data })
  })

// Le compte connecté est la seule source de l’identité du profil.
router.get('/profil/me', authorize('citoyen'), async (req, res) => {
  const data = await db.oneOrNone('SELECT ville_id FROM citoyens WHERE utilisateur_id=$1', [req.user.id])
  if (!data) return res.status(404).json({ success: false, message: 'Profil introuvable' })
  res.set('Cache-Control', 'no-store').json({ success: true, data })
})

router.put('/profil/me', authorize('citoyen'),
  body('ville_id').optional({ values: 'null' }).isString().bail().isUUID(),
  body('ville_id').exists(), validate, async (req, res) => {
    const data = await db.oneOrNone(`UPDATE citoyens SET ville_id=$1 WHERE utilisateur_id=$2
      AND ($1::uuid IS NULL OR EXISTS (SELECT 1 FROM villes WHERE id=$1)) RETURNING ville_id`,
    [req.body.ville_id, req.user.id])
    if (!data) return res.status(404).json({ success: false, message: 'Profil ou ville introuvable' })
    res.set('Cache-Control', 'no-store').json({ success: true, data })
  })

module.exports = router
