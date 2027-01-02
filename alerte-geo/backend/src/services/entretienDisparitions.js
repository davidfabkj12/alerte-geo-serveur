const fs = require('fs/promises')
const path = require('path')
const { db } = require('../config/database')
const photo = require('./photoDisparition')

async function traiter() {
  // Le verrou protège une prolongation concurrente. Le déclencheur 016 programme
  // le retrait dans la même transaction que l'effacement des contacts.
  // Une fiche en attente n'a pas d'échéance : sans examen, elle se ferme sept jours
  // après sa création, pour ne pas garder la photo et le numéro sans limite.
  const expirees = await db.any(`
    WITH echues AS (
      SELECT id, photo_fichier, COALESCE(expiration_at, created_at + interval '168 hours') AS echeance
      FROM disparitions
      WHERE cloture_at IS NULL AND COALESCE(expiration_at, created_at + interval '168 hours') <= NOW()
      ORDER BY echeance LIMIT 100 FOR UPDATE SKIP LOCKED
    )
    UPDATE disparitions d SET statut='expiree', cloture_at=echues.echeance,
      telephone_famille=NULL, photo_fichier=NULL
    FROM echues WHERE d.id=echues.id RETURNING echues.photo_fichier`)

  // La requête est validée avant toute suppression sur le volume.
  for (const fiche of expirees) await photo.supprimer(fiche.photo_fichier)

  await db.none(`
    WITH anciennes AS (
      SELECT id FROM disparitions
      WHERE cloture_at IS NOT NULL
        AND (cloture_at AT TIME ZONE 'UTC') + interval '6 months' <= (NOW() AT TIME ZONE 'UTC')
      ORDER BY cloture_at LIMIT 100 FOR UPDATE SKIP LOCKED
    )
    DELETE FROM disparitions d USING anciennes WHERE d.id=anciennes.id`)
}

const heure = 3600000
const portrait = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.jpg$/

async function nettoyerOrphelins() {
  // Un dépôt écrit le fichier avant d'insérer sa fiche. Laisser une heure de
  // marge, puis consulter les références après l'inventaire du volume.
  const limite = Date.now() - heure
  let dossier
  try {
    dossier = await fs.opendir(photo.dossier)
  } catch (err) {
    if (err.code === 'ENOENT') return
    throw err
  }
  const candidats = new Set()
  for await (const entree of dossier) {
    if (!entree.isFile() || !portrait.test(entree.name)) continue
    try {
      const info = await fs.lstat(path.join(photo.dossier, entree.name))
      if (info.isFile() && info.mtimeMs < limite) candidats.add(entree.name)
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
  }
  if (!candidats.size) return
  const references = await db.any('SELECT photo_fichier FROM disparitions WHERE photo_fichier IS NOT NULL')
  for (const fiche of references) candidats.delete(fiche.photo_fichier)
  for (const nom of candidats) await photo.supprimer(nom)
}

// Un balayage lent du volume ne doit retarder ni les SOS ni les expirations.
function planifier(operation, delai, message) {
  async function executer() {
    try {
      await operation()
    } catch {
      console.error(message)
    } finally {
      setTimeout(executer, delai).unref()
    }
  }
  executer()
}

function demarrer() {
  planifier(traiter, 10000, 'Échec de l’entretien des disparitions')
  planifier(nettoyerOrphelins, heure, 'Échec du nettoyage des portraits orphelins')
}

module.exports = { traiter, nettoyerOrphelins, demarrer }
