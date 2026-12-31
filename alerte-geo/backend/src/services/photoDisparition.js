const { randomUUID } = require('crypto')
const fs = require('fs/promises')
const path = require('path')
const sharp = require('sharp')
const { UPLOAD_DIR } = require('../config/upload')

const dossier = path.join(UPLOAD_DIR, 'disparitions')
const signatureJPEG = Buffer.from([0xff, 0xd8, 0xff])
const signaturePNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10])
const options = { limitInputPixels: 50_000_000, failOn: 'warning' }
// Plus grand côté en pixels et qualité JPEG, pour une liste ou une fiche lisibles en 2G.
const tailles = { vignette: [240, 60], fiche: [480, 60] }

function chemin(nom) {
  if (!/^[0-9a-f-]{36}\.jpg$/.test(nom)) {
    throw Object.assign(new Error('Photo introuvable'), { status: 404 })
  }
  return path.join(dossier, nom)
}

async function enregistrer(buffer) {
  let jpeg
  try {
    const reconnue = buffer && [signatureJPEG, signaturePNG].some(
      signature => buffer.subarray(0, signature.length).equals(signature)
    )
    if (!reconnue) throw new Error()
    const image = sharp(buffer, options)
    const { format, pages } = await image.metadata()
    if (!['jpeg', 'png'].includes(format) || pages > 1) throw new Error()
    // Appliquer l’orientation avant de retirer toutes les métadonnées à l’encodage.
    jpeg = await image.autoOrient().resize(1600, 1600, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: 'white' }).jpeg({ quality: 85 }).toBuffer()
  } catch {
    throw Object.assign(new Error('Photo JPEG ou PNG valide requise (50 mégapixels maximum)'), { status: 400 })
  }
  await fs.mkdir(dossier, { recursive: true, mode: 0o700 })
  const nom = randomUUID() + '.jpg'
  try {
    await fs.writeFile(chemin(nom), jpeg, { flag: 'wx', mode: 0o600 })
  } catch (err) {
    if (err.code !== 'EEXIST') await supprimer(nom)
    throw new Error('Écriture de la photo impossible')
  }
  return nom
}

async function lire(nom) {
  try {
    return await fs.readFile(chemin(nom))
  } catch {
    throw Object.assign(new Error('Photo introuvable'), { status: 404 })
  }
}

// Calculée à la demande : aucune copie à effacer quand la fiche est retirée.
function reduire(image, taille) {
  const [cote, quality] = tailles[taille]
  return sharp(image, options).resize(cote, cote, { fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality, mozjpeg: true }).toBuffer()
}

async function supprimer(nom) {
  try {
    await fs.rm(chemin(nom), { force: true })
  } catch {
    // La fiche est déjà fermée. Ne pas exposer son nom de fichier dans les logs.
    console.error('Suppression de photo impossible, nettoyage du stockage requis')
  }
}

module.exports = { enregistrer, lire, reduire, supprimer, dossier, TAILLES: Object.keys(tailles) }
