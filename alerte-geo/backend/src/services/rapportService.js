const fs = require('fs/promises')
const { db } = require('../config/database')

const TERMINES = ['cloture', 'annulee']
const AJOUTS_MAX = 20

// Précisions d'un rapport, de la plus ancienne à la plus récente. À lire avec « alertes a ».
const AJOUTS = `
  COALESCE((
    SELECT json_agg(json_build_object(
      'id', r.id, 'texte', r.texte, 'a_fichier', r.fichier IS NOT NULL,
      'octets', r.octets, 'created_at', r.created_at) ORDER BY r.created_at, r.id)
    FROM rapports_ajouts r WHERE r.alerte_id = a.id
  ), '[]'::json) AS rapport_ajouts`

function erreur(status, message) {
  return Object.assign(new Error(message), { status })
}

/** Retire un PDF reçu mais pas retenu. */
async function effacer(fichier) {
  if (!fichier) return
  await fs.rm(fichier.path, { force: true })
    .catch(() => console.error('Rapport refusé non effacé, nettoyage du stockage requis'))
}

/** Le type annoncé par le téléphone ne prouve rien : on lit le début du fichier. */
async function verifierPdf(chemin) {
  const fichier = await fs.open(chemin)
  try {
    const debut = Buffer.alloc(1024)
    const { bytesRead } = await fichier.read(debut, 0, debut.length, 0)
    if (!debut.subarray(0, bytesRead).includes('%PDF-')) throw erreur(400, 'Le rapport doit être un PDF')
  } finally {
    await fichier.close()
  }
}

/**
 * Le fichier est déjà sur le disque quand le dépôt commence : il est effacé s'il est refusé,
 * ou si ce même envoi avait déjà été reçu. `depot` renvoie true quand il l'a retenu.
 */
async function deposer(alerteId, fichier, depot) {
  let retenu = false
  try {
    if (fichier) await verifierPdf(fichier.path)
    await db.tx(async t => {
      // Deux envois simultanés passent l'un après l'autre.
      const alerte = await t.one(
        'SELECT statut, rapport_texte, rapport_fichier FROM alertes WHERE id = $1 FOR UPDATE', [alerteId])
      retenu = await depot(t, alerte)
    })
  } catch (err) {
    retenu = false
    throw err
  } finally {
    if (!retenu) await effacer(fichier)
  }
  return db.one(`
    SELECT a.rapport_texte, a.rapport_at, (a.rapport_fichier IS NOT NULL) AS a_rapport_fichier,
           a.rapport_octets, ${AJOUTS}
    FROM alertes a WHERE a.id = $1
  `, [alerteId])
}

async function ajouter(t, { alerteId, auteurId, texte = null, fichier = null, cle = null }) {
  const { total } = await t.one(
    'SELECT COUNT(*)::int AS total FROM rapports_ajouts WHERE alerte_id = $1', [alerteId])
  if (total >= AJOUTS_MAX) throw erreur(409, `Un rapport peut être complété ${AJOUTS_MAX} fois au plus`)
  await t.none(`
    INSERT INTO rapports_ajouts (alerte_id, auteur_id, texte, fichier, octets, cle_client)
    VALUES ($1, $2, $3, $4, $5, $6)
  `, [alerteId, auteurId, texte, fichier?.filename ?? null, fichier?.size ?? null, cle])
}

/**
 * Rapport d'intervention. Pendant l'intervention, il peut être corrigé. Une fois celle-ci
 * terminée, ce qui a été envoyé ne change plus : un autre texte ou un autre PDF devient un
 * ajout daté. Renvoyer le même texte est sans effet.
 */
function enregistrer({ alerteId, auteurId, texte, fichier }) {
  return deposer(alerteId, fichier, async (t, alerte) => {
    const fige = TERMINES.includes(alerte.statut)
    const texteAjoute = fige && texte && alerte.rapport_texte ? texte : null
    const fichierAjoute = fige && fichier && alerte.rapport_fichier ? fichier : null
    const texteInitial = texteAjoute ? null : texte || null
    const fichierInitial = fichierAjoute ? null : fichier || null

    if (texteInitial || fichierInitial) {
      await t.none(`
        UPDATE alertes SET rapport_texte = COALESCE($2, rapport_texte),
          rapport_fichier = COALESCE($3, rapport_fichier),
          rapport_octets = CASE WHEN $3 IS NULL THEN rapport_octets ELSE $4 END,
          rapport_at = NOW()
        WHERE id = $1
      `, [alerteId, texteInitial, fichierInitial?.filename ?? null, fichierInitial?.size ?? null])
    }
    const dejaRecu = texteAjoute && (texteAjoute === alerte.rapport_texte || await t.oneOrNone(
      'SELECT 1 FROM rapports_ajouts WHERE alerte_id = $1 AND texte = $2 LIMIT 1', [alerteId, texteAjoute]))
    const nouveau = dejaRecu ? null : texteAjoute
    if (nouveau || fichierAjoute) {
      await ajouter(t, { alerteId, auteurId, texte: nouveau, fichier: fichierAjoute })
    }
    return !!fichier
  })
}

/** Précision datée. `cle` : un ajout renvoyé après une réponse perdue n'est gardé qu'une fois. */
function completer({ alerteId, auteurId, texte, fichier, cle }) {
  return deposer(alerteId, fichier, async (t, alerte) => {
    if (!TERMINES.includes(alerte.statut)) {
      throw erreur(409, 'L\'intervention n\'est pas terminée : le rapport peut encore être modifié')
    }
    if (await t.oneOrNone(
      'SELECT 1 FROM rapports_ajouts WHERE alerte_id = $1 AND cle_client = $2', [alerteId, cle])) return false
    await ajouter(t, { alerteId, auteurId, texte: texte || null, fichier, cle })
    return !!fichier
  })
}

/** Nom du PDF sur le disque : celui du rapport, ou celui d'un de ses ajouts. */
async function nomFichier(alerteId, ajoutId = null) {
  const ligne = ajoutId
    ? await db.oneOrNone('SELECT fichier FROM rapports_ajouts WHERE id = $2 AND alerte_id = $1', [alerteId, ajoutId])
    : await db.oneOrNone('SELECT rapport_fichier AS fichier FROM alertes WHERE id = $1', [alerteId])
  if (!ligne?.fichier) throw erreur(404, 'Aucun PDF pour ce rapport')
  return ligne.fichier
}

module.exports = { AJOUTS, enregistrer, completer, nomFichier, effacer }
