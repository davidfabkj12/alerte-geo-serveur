const { db } = require('../config/database')
const courriel = require('../config/courriel')
const { verifyPassword } = require('./authService')
const { demanderVerification } = require('./codeEmailService')
const { demanderSynchronisationMqtt } = require('./mqttIdentifiants')
const disparitions = require('./disparitionService')
const photo = require('./photoDisparition')
const { canonique, ecritures } = require('../utils/telephone')

const PROFIL = `id, nom, prenom, telephone, email, role, created_at,
  email_verifie_at IS NOT NULL AS email_verifie`

function erreur(status, message) {
  return Object.assign(new Error(message), { status })
}

/** Deux demandes simultanées passent toutes deux la vérification : la base tranche. */
const dejaPris = message => err => { throw err.code === '23505' ? erreur(409, message) : err }

/** Jamais 401 : les applications ferment la session sur ce statut. */
async function exigerMotDePasse(utilisateurId, password) {
  const compte = await db.one(
    'SELECT email, email_verifie_at, mot_de_passe_hash FROM utilisateurs WHERE id = $1', [utilisateurId])
  if (!await verifyPassword(password, compte.mot_de_passe_hash)) {
    throw erreur(403, 'Mot de passe incorrect. Rien n\'a été changé.')
  }
  return compte
}

/** Nom et numéro que verra le secouriste. Un champ absent ne change pas. */
async function modifierProfil(utilisateurId, { nom, prenom, telephone }) {
  const message = 'Ce numéro est déjà utilisé par un autre compte'
  if (telephone) {
    // « 0970… » et « +243970… » désignent le même téléphone.
    const numero = canonique(telephone)
    const pris = await db.oneOrNone(
      'SELECT 1 FROM utilisateurs WHERE telephone = ANY($1) AND id <> $2 LIMIT 1',
      [numero ? ecritures(numero) : [telephone], utilisateurId])
    if (pris) throw erreur(409, message)
  }
  return db.one(`
    UPDATE utilisateurs SET nom = COALESCE($2, nom), prenom = COALESCE($3, prenom),
      telephone = COALESCE($4, telephone), updated_at = NOW()
    WHERE id = $1 RETURNING ${PROFIL}
  `, [utilisateurId, nom ?? null, prenom ?? null, telephone ?? null]).catch(dejaPris(message))
}

/**
 * Nouvelle adresse, à confirmer ensuite. Les codes déjà envoyés à l'ancienne ne servent
 * plus, mais leur nombre reste compté : sinon, changer d'adresse en boucle permettrait
 * d'écrire à n'importe qui.
 */
async function changerEmail(utilisateurId, { email, password }) {
  const ancien = await exigerMotDePasse(utilisateurId, password)
  if (email !== ancien.email) {
    await db.tx(async t => {
      await t.none(`
        UPDATE utilisateurs SET email = $2, email_verifie_at = NULL, updated_at = NOW() WHERE id = $1
      `, [utilisateurId, email]).catch(dejaPris('Cette adresse est déjà utilisée par un autre compte'))
      await t.none('UPDATE codes_email SET empreinte = NULL WHERE utilisateur_id = $1', [utilisateurId])
    })
    if (ancien.email_verifie_at) {
      courriel.envoyer({
        to: ancien.email,
        subject: 'Votre adresse e-mail a été changée',
        text: 'Votre compte Lushisûre utilise maintenant une autre adresse e-mail.\n\n' +
          'Si ce n\'est pas vous, changez votre mot de passe dans l\'application.'
      })
    }
  }
  const codeEnvoye = await demanderVerification(utilisateurId).then(() => true, err => {
    if (err.status !== 429) throw err
    return false
  })
  const profil = await db.one(`SELECT ${PROFIL} FROM utilisateurs WHERE id = $1`, [utilisateurId])
  return { ...profil, code_envoye: codeEnvoye && !profil.email_verifie }
}

/**
 * Supprime le compte d'un citoyen. Ses anciens SOS restent utiles aux secours, mais plus
 * rien n'y désigne la personne : ni compte, ni description, ni proches, et une zone
 * d'environ 1 km. Les distances des secouristes sont arrondies aussi, car trois distances
 * exactes suffisent à retrouver un lieu. Les rapports restent à leur organisation.
 */
async function supprimerCompte(utilisateurId, password) {
  const compte = await exigerMotDePasse(utilisateurId, password)

  const photos = await db.tx(async t => {
    // Bloque un SOS créé au même instant : il passe avant et se voit ci-dessous, ou échoue.
    const citoyen = await t.oneOrNone('SELECT id FROM citoyens WHERE utilisateur_id = $1 FOR UPDATE', [utilisateurId])
    if (!citoyen) return []
    const enCours = await t.oneOrNone(`
      SELECT 1 FROM alertes WHERE citoyen_id = $1 AND statut NOT IN ('cloture', 'annulee') LIMIT 1
    `, [citoyen.id])
    if (enCours) throw erreur(409, 'Votre SOS est en cours. Vous pourrez supprimer votre compte après l\'intervention.')

    const fichiers = await disparitions.detacherDeclarant(t, citoyen.id)
    const alertes = (await t.any(`
      UPDATE alertes SET citoyen_id = NULL, description = NULL, cle_client = NULL,
        precision_m = NULL, position_at = NULL,
        latitude = ROUND(latitude::numeric, 2), longitude = ROUND(longitude::numeric, 2),
        localisation = ST_SetSRID(ST_MakePoint(ROUND(longitude::numeric, 2), ROUND(latitude::numeric, 2)), 4326)
      WHERE citoyen_id = $1 RETURNING id
    `, [citoyen.id])).map(a => a.id)
    if (alertes.length) {
      await t.none(`
        UPDATE historique_incidents h SET localisation = a.localisation
        FROM alertes a WHERE a.id = h.alerte_id AND a.id = ANY($1::uuid[])
      `, [alertes])
      await t.none(`
        UPDATE tentatives_attribution SET distance_metres = ROUND(distance_metres / 1000.0) * 1000
        WHERE alerte_id = ANY($1::uuid[])
      `, [alertes])
      await t.none('DELETE FROM alertes_proches WHERE alerte_id = ANY($1::uuid[])', [alertes])
    }
    // Emporte le profil, les proches, les téléphones, les codes et les notifications.
    await t.none('DELETE FROM utilisateurs WHERE id = $1', [utilisateurId])
    return fichiers
  })

  // Après la validation, pour ne jamais effacer un portrait si la suppression échoue.
  for (const fichier of photos) await photo.supprimer(fichier)
  demanderSynchronisationMqtt()
  if (compte.email_verifie_at) {
    courriel.envoyer({
      to: compte.email,
      subject: 'Votre compte a été supprimé',
      text: 'Votre compte Lushisûre vient d\'être supprimé, comme demandé dans l\'application.'
    })
  }
}

module.exports = { modifierProfil, changerEmail, supprimerCompte }
