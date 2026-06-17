const multer = require('multer')
const path   = require('path')
const fs     = require('fs')

// Crée un dossier s'il n'existe pas. Tolérant : en local (tests) le dossier `uploads`
// peut appartenir à root (volume Docker) et la création échouer — sans incident, car
// c'est le conteneur qui crée et écrit réellement. On ne plante donc pas au chargement.
function assurerDossier(dir) {
  try {
    fs.mkdirSync(dir, { recursive: true })
  } catch (err) {
    console.warn(`upload: dossier ${dir} non créé (${err.code}) — OK si déjà géré par le conteneur`)
  }
}

// Répertoire de stockage des pièces (monté sur un volume Docker en prod/dev).
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '../../uploads')
const DOC_DIR    = path.join(UPLOAD_DIR, 'secouristes')
assurerDossier(DOC_DIR)

const MIME_AUTORISES = ['application/pdf', 'image/jpeg', 'image/png']
const TAILLE_MAX = 5 * 1024 * 1024 // 5 Mo

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, DOC_DIR),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase()
    // Nom unique : <secouriste>_<timestamp><ext>
    cb(null, `${req.secouriste.id}_${Date.now()}${ext}`)
  }
})

function fileFilter(req, file, cb) {
  if (MIME_AUTORISES.includes(file.mimetype)) return cb(null, true)
  const err = new Error('Type de fichier non autorisé (PDF, JPEG ou PNG uniquement)')
  err.status = 400
  cb(err, false)
}

const upload = multer({ storage, fileFilter, limits: { fileSize: TAILLE_MAX } })

// Pièces justificatives des organisations (licence / agrément), mêmes contraintes.
const DOC_DIR_ORG = path.join(UPLOAD_DIR, 'organisations')
assurerDossier(DOC_DIR_ORG)

const storageOrg = multer.diskStorage({
  destination: (req, file, cb) => cb(null, DOC_DIR_ORG),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase()
    cb(null, `${req.organisation.id}_${Date.now()}${ext}`)
  }
})

const uploadOrganisation = multer({ storage: storageOrg, fileFilter, limits: { fileSize: TAILLE_MAX } })

// Rapports d'intervention (PDF joint par le secouriste à la clôture).
const DOC_DIR_RAPPORT = path.join(UPLOAD_DIR, 'rapports')
assurerDossier(DOC_DIR_RAPPORT)

const storageRapport = multer.diskStorage({
  destination: (req, file, cb) => cb(null, DOC_DIR_RAPPORT),
  // Nom unique basé sur l'alerte : <alerteId>_<timestamp>.pdf
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase()
    cb(null, `${req.params.id}_${Date.now()}${ext}`)
  }
})

function fileFilterPdf(req, file, cb) {
  if (file.mimetype === 'application/pdf') return cb(null, true)
  const err = new Error('Le rapport doit être un PDF')
  err.status = 400
  cb(err, false)
}

const uploadRapport = multer({ storage: storageRapport, fileFilter: fileFilterPdf, limits: { fileSize: TAILLE_MAX } })

module.exports = {
  upload, uploadOrganisation, uploadRapport,
  UPLOAD_DIR, DOC_DIR, DOC_DIR_ORG, DOC_DIR_RAPPORT,
  MIME_AUTORISES, TAILLE_MAX
}
