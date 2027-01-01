const { db } = require('../config/database')
const photo = require('./photoDisparition')

function erreur(status, message) {
  throw Object.assign(new Error(message), { status })
}

// Fiche déjà créée avec cette clé : sur un réseau lent, l'application renvoie sa demande
// quand la réponse s'est perdue.
async function dejaRecue(user, cle) {
  if (!cle) return null
  const fiche = await db.oneOrNone(`
    SELECT d.id, d.statut, d.expiration_at FROM disparitions d JOIN citoyens c ON c.id=d.declarant_id
    WHERE c.utilisateur_id=$1 AND d.cle_client=$2`, [user.id, cle])
  return fiche && { ...fiche, rejouee: true }
}

async function declarer(user, donnees, buffer) {
  const recue = await dejaRecue(user, donnees.cle_client)
  if (recue) return recue
  const fichier = await photo.enregistrer(buffer)
  try {
    return await inserer(user, donnees, fichier)
  } catch (err) {
    await photo.supprimer(fichier)
    if (err.status === 400) throw err
    // Deux envois simultanés de la même fiche : l'index unique refuse le second.
    const premiere = err.code === '23505' && await dejaRecue(user, donnees.cle_client)
    if (premiere) return premiere
    // Une erreur SQL peut contenir le signalement et le numéro familial.
    throw new Error('Impossible de créer la fiche')
  }
}

async function inserer(user, donnees, fichier) {
  const { ville_id, prenom, age, signalement, dernier_lieu, disparition_at, telephone_famille, cle_client } = donnees
  const mineur = age < 18
  const fiche = await db.oneOrNone(`
    INSERT INTO disparitions (declarant_id, ville_id, prenom, age, mineur, signalement,
      dernier_lieu, disparition_at, telephone_famille, photo_fichier, cle_client, statut, diffusion_at, expiration_at)
    SELECT c.id, v.id, $3, $4, $5, $6, $7, $8, $9, $10, $11,
      CASE WHEN $5 THEN 'non_verifiee' ELSE 'en_attente' END,
      CASE WHEN $5 THEN NOW() END, CASE WHEN $5 THEN NOW() + interval '168 hours' END
    FROM citoyens c JOIN villes v ON v.id = $2 WHERE c.utilisateur_id = $1
    RETURNING id, statut, expiration_at`,
  [user.id, ville_id, prenom, age, mineur, signalement, dernier_lieu, disparition_at, telephone_famille, fichier, cle_client || null])
  if (!fiche) erreur(400, 'Profil ou ville introuvable')
  return fiche
}

// Le verrou partagé maintient l’habilitation et la ville jusqu’à la fin de la décision.
async function perimetre(t, user) {
  if (user.role === 'admin') return null
  if (user.role === 'secouriste') {
    const villes = await t.any(`SELECT v.id FROM secouristes s
      JOIN organisations o ON o.id=s.organisation_id
      JOIN utilisateurs u ON u.id=o.utilisateur_id
      JOIN villes v ON ST_DWithin(s.position::geography, v.centre::geography, v.rayon_metres)
      WHERE s.utilisateur_id=$1 AND s.statut='en_service'
        AND o.statut_verification='verifie' AND u.actif`, [user.id])
    if (!villes.length) erreur(403, 'Aucune ville accessible en service')
    return villes.map(v => v.id)
  }
  const profil = user.role === 'organisation'
    ? await t.oneOrNone(`SELECT ville_id FROM organisations WHERE utilisateur_id=$1
        AND valide_disparitions AND statut_verification='verifie' FOR SHARE`, [user.id])
    : await t.oneOrNone('SELECT ville_id FROM citoyens WHERE utilisateur_id=$1 FOR SHARE', [user.id])
  if (!profil?.ville_id) erreur(403, 'Ville ou habilitation manquante')
  return [profil.ville_id]
}

function veille(user) {
  return db.tx(async t => {
    const villes = await perimetre(t, user)
    return t.any(`SELECT id, statut FROM disparitions
      WHERE ($1::uuid[] IS NULL OR ville_id=ANY($1::uuid[]))
        AND cloture_at IS NULL AND (expiration_at IS NULL OR expiration_at > NOW())
      ORDER BY id`, [villes])
  })
}

function consulter(user, id = null, avecPhoto = false) {
  return db.tx(async t => {
    const villes = await perimetre(t, user)
    const gestion = user.role === 'organisation' || user.role === 'admin'
    const fiches = await t.any(`
      SELECT v.nom AS ville, d.photo_fichier, d.id, d.ville_id, d.statut, d.prenom, d.age, d.signalement, d.dernier_lieu,
             d.disparition_at, d.expiration_at,
             CASE WHEN d.statut='non_verifiee' THEN v.numero_urgence END AS numero_urgence,
             CASE WHEN $3 OR (d.statut='validee' AND d.telephone_confirme)
                  THEN d.telephone_famille END AS telephone_famille,
             CASE WHEN d.statut='validee' THEN u.telephone END AS telephone_organisation
      FROM disparitions d JOIN villes v ON v.id=d.ville_id
      LEFT JOIN utilisateurs u ON u.id=d.validateur_id AND u.role='organisation' AND u.actif
      WHERE ($1::uuid[] IS NULL OR d.ville_id=ANY($1::uuid[])) AND ($2::uuid IS NULL OR d.id=$2)
        AND d.cloture_at IS NULL AND (d.expiration_at IS NULL OR d.expiration_at > NOW())
        AND ($3 OR d.statut IN ('non_verifiee','validee'))
      ORDER BY d.created_at DESC`, [villes, id, gestion])
    if (id && !fiches.length) erreur(404, 'Fiche introuvable')
    if (avecPhoto) return photo.lire(fiches[0].photo_fichier)
    for (const fiche of fiches) delete fiche.photo_fichier
    return id ? fiches[0] : fiches
  })
}

async function portrait(user, id, taille) {
  const image = await consulter(user, id, true)
  return taille ? photo.reduire(image, taille) : image
}

// Fiches encore ouvertes du déclarant, y compris en attente ou dans une autre ville que la sienne.
function declarees(user) {
  return db.any(`
    SELECT d.id, d.statut, d.prenom, d.age, v.nom AS ville, d.created_at, d.expiration_at
    FROM disparitions d JOIN citoyens c ON c.id=d.declarant_id JOIN villes v ON v.id=d.ville_id
    WHERE c.utilisateur_id=$1 AND d.cloture_at IS NULL
      AND (d.expiration_at IS NULL OR d.expiration_at > NOW())
    ORDER BY d.created_at DESC LIMIT 20`, [user.id])
}

function fermer(t, id, statut, motif) {
  return t.one(`UPDATE disparitions SET statut=$2, motif=$3, cloture_at=NOW(),
    photo_fichier=NULL, telephone_famille=NULL
    WHERE id=$1 RETURNING id, statut, cloture_at`, [id, statut, motif])
}

// Le déclarant ferme sa fiche, même avant sa vérification. Une fiche déjà fermée est rendue
// telle quelle : sur un réseau lent, l'application renvoie une demande dont la réponse s'est perdue.
async function retrouver(user, id) {
  let fichier
  const resultat = await db.tx(async t => {
    const fiche = await t.oneOrNone(`
      SELECT d.photo_fichier, d.statut, d.cloture_at FROM disparitions d
      JOIN citoyens c ON c.id=d.declarant_id
      WHERE d.id=$1 AND c.utilisateur_id=$2 FOR UPDATE OF d`, [id, user.id])
    if (!fiche) erreur(404, 'Fiche introuvable')
    if (fiche.cloture_at) return { id, statut: fiche.statut, cloture_at: fiche.cloture_at }
    fichier = fiche.photo_fichier
    return fermer(t, id, 'cloturee', 'Personne retrouvée selon le déclarant')
  })
  if (fichier) await photo.supprimer(fichier)
  return resultat
}

// Compte supprimé : ses fiches ouvertes sont retirées de la diffusion, et plus aucune ne lui
// est reliée. Renvoie les photos à effacer une fois la transaction validée.
async function detacherDeclarant(t, citoyenId) {
  const ouvertes = await t.any(`SELECT id, photo_fichier FROM disparitions
    WHERE declarant_id=$1 AND cloture_at IS NULL FOR UPDATE`, [citoyenId])
  for (const { id } of ouvertes) await fermer(t, id, 'retiree', 'Compte du déclarant supprimé')
  await t.none('UPDATE disparitions SET declarant_id=NULL, cle_client=NULL WHERE declarant_id=$1', [citoyenId])
  return ouvertes.map(fiche => fiche.photo_fichier)
}

const transitions = {
  validee: ['en_attente', 'non_verifiee'],
  refusee: ['en_attente', 'non_verifiee'],
  retiree: ['non_verifiee', 'validee'],
  prolongation: ['non_verifiee', 'validee'],
  cloturee: ['non_verifiee', 'validee']
}

async function decider(user, id, action, motif = null) {
  let fichier
  const resultat = await db.tx(async t => {
    const villes = await perimetre(t, user)
    const fiche = await t.oneOrNone(`
      SELECT photo_fichier, statut, expiration_at <= clock_timestamp() AS expiree FROM disparitions
      WHERE id=$1 AND ($2::uuid[] IS NULL OR ville_id=ANY($2::uuid[])) FOR UPDATE`, [id, villes])
    if (!fiche) erreur(404, 'Fiche introuvable')
    if (fiche.expiree || !transitions[action].includes(fiche.statut)) {
      erreur(409, 'Décision incompatible avec le statut actuel')
    }
    if (action === 'validee') {
      // Conserver le début de diffusion d’un mineur.
      return t.one(`UPDATE disparitions SET statut='validee', validateur_id=$2,
        telephone_confirme=true, validation_at=NOW(), diffusion_at=COALESCE(diffusion_at,NOW()),
        expiration_at=COALESCE(expiration_at,NOW()+interval '168 hours')
        WHERE id=$1 RETURNING id, statut, expiration_at`, [id, user.id])
    }
    if (action === 'prolongation') {
      return t.one(`UPDATE disparitions SET expiration_at=expiration_at+interval '168 hours'
        WHERE id=$1 RETURNING id, statut, expiration_at`, [id])
    }
    fichier = fiche.photo_fichier
    return fermer(t, id, action, motif)
  })
  // Attendre le commit pour ne jamais effacer le portrait en cas de rollback.
  if (fichier) await photo.supprimer(fichier)
  return resultat
}

module.exports = { declarer, consulter, portrait, declarees, retrouver, detacherDeclarant, decider, veille }
