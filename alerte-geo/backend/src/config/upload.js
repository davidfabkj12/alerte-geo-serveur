const multer = require('multer')
const path   = require('path')
const fs     = require('fs')

// Répertoire de stockage des pièces (monté sur un volume Docker en prod/dev).
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, '../../uploads')
const DOC_DIR    = path.join(UPLOAD_DIR, 'secouristes')
fs.mkdirSync(DOC_DIR, { recursive: true })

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
fs.mkdirSync(DOC_DIR_ORG, { recursive: true })

const storageOrg = multer.diskStorage({
  destination: (req, file, cb) => cb(null, DOC_DIR_ORG),
  filename: (req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase()
    cb(null, `${req.organisation.id}_${Date.now()}${ext}`)
  }
})

const uploadOrganisation = multer({ storage: storageOrg, fileFilter, limits: { fileSize: TAILLE_MAX } })

module.exports = { upload, uploadOrganisation, UPLOAD_DIR, DOC_DIR, DOC_DIR_ORG, MIME_AUTORISES, TAILLE_MAX }
