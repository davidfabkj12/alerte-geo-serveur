const fs = require('fs')
const path = require('path')
const { db } = require('../../src/config/database')
const { verifierOrganisation } = require('../../src/services/organisationService')

let ville, citoyen, organisation, admin

beforeAll(async () => {
  const comptes = await db.many(`
    INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
    VALUES ('Test', 'Ville', '+243970000015', 'org015@example.org', 'x', 'organisation'),
           ('Test', 'Ville', '+243970000016', 'cit015@example.org', 'x', 'citoyen'),
           ('Test', 'Ville', '+243970000017', 'adm015@example.org', 'x', 'admin')
    RETURNING id, role`)
  const id = role => comptes.find(u => u.role === role).id
  admin = id('admin')
  organisation = await db.one(`INSERT INTO organisations (nom, utilisateur_id)
    VALUES ('Test', $1) RETURNING id, ville_id, valide_disparitions`, [id('organisation')])
  citoyen = await db.one('INSERT INTO citoyens (utilisateur_id) VALUES ($1) RETURNING id, ville_id', [id('citoyen')])
  ville = await db.one(`INSERT INTO villes (nom, numero_urgence, centre, rayon_metres)
    VALUES ('Ville fictive', '000', ST_SetSRID(ST_MakePoint(0,0),4326), 1000) RETURNING id`)
})

afterAll(async () => {
  await db.none('DELETE FROM disparitions WHERE declarant_id = $1', [citoyen.id])
  await db.none("DELETE FROM utilisateurs WHERE email IN ('org015@example.org', 'cit015@example.org', 'adm015@example.org')")
  await db.none('DELETE FROM villes WHERE id = $1', [ville.id])
})

const contrainte = { code: '23514' }

test('la migration peut être rejouée sur une base neuve avec des profils sans ville', async () => {
  const sql = fs.readFileSync(path.join(__dirname, '../../src/config/migrations/015_disparitions.sql'), 'utf8')
  await db.none(sql)
  expect(citoyen.ville_id).toBeNull()
  expect(organisation).toMatchObject({ ville_id: null, valide_disparitions: false })
})

test('le centre doit être valide et le rayon strictement positif', async () => {
  await expect(db.none('UPDATE villes SET rayon_metres = 0 WHERE id = $1', [ville.id]))
    .rejects.toMatchObject(contrainte)
  await expect(db.none("UPDATE villes SET centre = 'SRID=4326;POINT(0 91)' WHERE id = $1", [ville.id]))
    .rejects.toMatchObject(contrainte)
})

test('habilitation limitée aux organisations vérifiées avec ville, retirée après suspension', async () => {
  const habiliter = () => db.none('UPDATE organisations SET valide_disparitions = TRUE WHERE id = $1', [organisation.id])
  const verifier = decision => verifierOrganisation({ id: organisation.id, adminId: admin, decision })
  await db.none('UPDATE organisations SET ville_id = $1 WHERE id = $2', [ville.id, organisation.id])
  await expect(habiliter()).rejects.toMatchObject(contrainte)
  await verifier('verifie')
  await habiliter()
  await expect(db.none('UPDATE organisations SET ville_id = NULL WHERE id = $1', [organisation.id]))
    .rejects.toMatchObject(contrainte)
  await verifier('rejete')
  await verifier('verifie')
  const org = await db.one('SELECT valide_disparitions FROM organisations WHERE id = $1', [organisation.id])
  expect(org.valide_disparitions).toBe(false)
})

function declarer(age, mineur) {
  return db.one(`INSERT INTO disparitions
    (declarant_id, ville_id, prenom, age, mineur, signalement, dernier_lieu,
     disparition_at, telephone_famille, photo_fichier)
    VALUES ($1, $2, 'Test', $3, $4, 'Simulation', 'Lieu fictif', NOW(), '000', 'test.jpg')
    RETURNING id, statut`, [citoyen.id, ville.id, age, mineur])
}

const diffuser = id => db.none(`UPDATE disparitions SET statut = 'non_verifiee',
  diffusion_at = NOW(), expiration_at = NOW() + INTERVAL '7 days' WHERE id = $1`, [id])

test('un adulte attend la validation et la confirmation du numéro', async () => {
  const fiche = await declarer(30, false)
  expect(fiche.statut).toBe('en_attente')
  await expect(diffuser(fiche.id)).rejects.toMatchObject(contrainte)
  const valider = confirme => db.none(`UPDATE disparitions SET statut = 'validee', validateur_id = $2,
    validation_at = NOW(), telephone_confirme = $3, diffusion_at = NOW(),
    expiration_at = NOW() + INTERVAL '7 days' WHERE id = $1`, [fiche.id, admin, confirme])
  await expect(valider(false)).rejects.toMatchObject(contrainte)
  await valider(true)
})

test('une fiche non vérifiée de mineur a une échéance et aucun numéro confirmé', async () => {
  const fiche = await declarer(8, true)
  await diffuser(fiche.id)
  await expect(db.none('UPDATE disparitions SET telephone_confirme = TRUE WHERE id = $1', [fiche.id]))
    .rejects.toMatchObject(contrainte)
  await expect(db.none('UPDATE disparitions SET expiration_at = diffusion_at WHERE id = $1', [fiche.id]))
    .rejects.toMatchObject(contrainte)
})

test.each(['retiree', 'refusee', 'expiree', 'cloturee'])('fiche %s sans photo ni contact familial', async statut => {
  const fiche = await declarer(24, false)
  const fermer = (photo, tel) => db.none(`UPDATE disparitions SET statut = $2, cloture_at = NOW(),
    photo_fichier = $3, telephone_famille = $4 WHERE id = $1`, [fiche.id, statut, photo, tel])
  await expect(fermer('test.jpg', null)).rejects.toMatchObject(contrainte)
  await expect(fermer(null, '000')).rejects.toMatchObject(contrainte)
  await fermer(null, null)
})
