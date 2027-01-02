const request = require('supertest')
const fs = require('fs')
const path = require('path')
const sharp = require('sharp')
const dossier = fs.mkdtempSync(path.join(require('os').tmpdir(), 'photos-test-'))
process.env.UPLOAD_DIR = dossier
let jpeg, png
const app = require('../../src/server')
const { db } = require('../../src/config/database')
const { generateToken } = require('../../src/services/authService')


const base = '/api/disparitions'
const comptes = {}
let ville, autre
const fiche = {
  prenom: 'Test', signalement: 'Veste bleue', dernier_lieu: 'Parc',
  disparition_at: '2026-01-01T12:00:00Z', telephone_famille: '+243970000030'
}
function api(role, action = '', method = 'get') {
  return request(app)[method](base + action).set('Authorization', 'Bearer ' + generateToken(comptes[role]))
}
function declarer(age, extra = {}, image = jpeg) {
  const requete = api('citoyen', '', 'post').field({ ...fiche, ville_id: ville, age, ...extra })
  return image ? requete.attach('photo', image, 'portrait.jpg') : requete
}

beforeAll(async () => {
  const source = sharp({ create: { width: 12, height: 20, channels: 3, background: 'red' } })
  jpeg = await source.clone().withMetadata({ orientation: 6 }).jpeg().toBuffer()
  png = await source.clone().png().toBuffer()
  const villes = await db.many(`INSERT INTO villes (nom, numero_urgence, centre, rayon_metres)
    SELECT nom, '000', ST_SetSRID(ST_Point(0,0),4326), 100 FROM unnest(ARRAY['Test A','Test B']) nom RETURNING id`)
  ;[ville, autre] = villes.map(v => v.id)
  for (const role of ['citoyen', 'organisation', 'admin', 'secouriste']) {
    comptes[role] = await db.one(`INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
      VALUES ('Test','API',$1,$2,'x',$3) RETURNING id,role`,
    ['+24397000004' + Object.keys(comptes).length, role + '@api-disparitions.test', role])
  }
  comptes.voisin = await db.one(`INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
    VALUES ('Test','Voisin','+243970000049','voisin@api-disparitions.test','x','citoyen') RETURNING id,role`)
  await db.none('INSERT INTO citoyens (utilisateur_id,ville_id) VALUES ($1,$3),($2,$3)',
    [comptes.citoyen.id, comptes.voisin.id, ville])
  await db.none(`INSERT INTO organisations (utilisateur_id,nom,ville_id,statut_verification,valide_disparitions)
    VALUES ($1,'Test',$2,'verifie',true)`, [comptes.organisation.id, ville])
})

afterEach(async () => {
  await db.none('DELETE FROM disparitions WHERE ville_id IN ($1,$2)', [ville, autre])
})
afterAll(async () => {
  fs.rmSync(dossier, { recursive: true, force: true })
  await db.none('DELETE FROM utilisateurs WHERE id IN ($1:csv)', [Object.values(comptes).map(u => u.id)])
  await db.none('DELETE FROM villes WHERE id IN ($1,$2)', [ville, autre])
})

test('sans dépôt sécurisé aucun nom de fichier fourni par le client ne suffit', async () => {
  await declarer(17, { photo_fichier: 'test.jpg' }, null).expect(400)
  await declarer(17, {}, Buffer.from('faux jpeg')).expect(400)
  await declarer(17, {}, await sharp(png).webp().toBuffer()).expect(400)
  await declarer(17, {}, jpeg.subarray(0, 40)).expect(400)
  await declarer(17, {}, Buffer.alloc(5 * 1024 * 1024 + 1)).expect(413)
})
test('18 ans, invisible avant confirmation, validation unique et clôture définitive', async () => {
  const { body: { data } } = await declarer(18, { mineur: true }).expect(201)
  expect(data.statut).toBe('en_attente')
  const path = '/' + data.id
  await api('citoyen', path).expect(404)
  await api('citoyen', path + '/valider', 'post').expect(403)
  await api('organisation', path + '/valider', 'post').send({ telephone_confirme: 'true' }).expect(400)
  const valider = () => api('organisation', path + '/valider', 'post').send({ telephone_confirme: true })
  expect((await Promise.all([valider(), valider()])).map(r => r.status).sort()).toEqual([200, 409])
  expect((await api('citoyen', path).expect(200)).body.data).toMatchObject({
    telephone_famille: fiche.telephone_famille, telephone_organisation: '+243970000041'
  })
  await api('admin', path + '/prolonger', 'post').expect(200)
  await api('organisation', path + '/cloturer', 'post').expect(200)
  await api('citoyen', path).expect(404)
  await valider().expect(409)
  expect(await db.one('SELECT telephone_famille, photo_fichier FROM disparitions WHERE id=$1', [data.id]))
    .toEqual({ telephone_famille: null, photo_fichier: null })
})
test('17 ans, urgence seule avant validation, retrait motivé', async () => {
  const { body: { data } } = await declarer(17, { mineur: false }).expect(201)
  const path = '/' + data.id
  const liste = await api('citoyen').expect(200)
  expect(liste.body.data[0]).toMatchObject({ statut: 'non_verifiee', numero_urgence: '000' })
  expect(liste.text).not.toContain(fiche.telephone_famille)
  expect(liste.body.data[0]).not.toHaveProperty('photo_fichier')
  await api('admin', path + '/retirer', 'post').send({ motif: ' ' }).expect(400)
  await api('admin', path + '/retirer', 'post').send({ motif: 'Erreur' }).expect(200)
  await api('citoyen', path).expect(404)
})
test('autre ville, refus réservé à l’admin ou au validateur local', async () => {
  const { body: { data } } = await declarer(19, { ville_id: autre }).expect(201)
  const path = '/' + data.id
  await api('organisation', path).expect(404)
  await api('organisation', path + '/refuser', 'post').send({ motif: 'Erreur' }).expect(404)
  await api('admin', path + '/refuser', 'post').send({ motif: 'Erreur' }).expect(200)
})
test('authentification, rôle, âge et date', async () => {
  await request(app).get(base).expect(401)
  await api('secouriste').expect(403)
  await declarer(-1).expect(400)
  await declarer(17.5).expect(400)
  await declarer(17, { disparition_at: '2099-01-01T00:00:00Z' }).expect(400)
})
test('révocation immédiate et expiration sans attendre le nettoyage', async () => {
  const { body: { data } } = await declarer(10).expect(201)
  const path = '/' + data.id
  await db.none('UPDATE organisations SET valide_disparitions=false WHERE utilisateur_id=$1', [comptes.organisation.id])
  try {
    await api('organisation', path).expect(403)
    await api('organisation', path + '/retirer', 'post').send({ motif: 'Erreur' }).expect(403)
  } finally {
    await db.none('UPDATE organisations SET valide_disparitions=true WHERE utilisateur_id=$1', [comptes.organisation.id])
  }
  await db.none(`UPDATE disparitions SET diffusion_at=NOW()-interval '8 days',
    expiration_at=NOW()-interval '1 day' WHERE id=$1`, [data.id])
  await api('citoyen', path).expect(404)
  await api('citoyen', path + '/photo').expect(404)
  await api('admin', path + '/prolonger', 'post').expect(409)
})
test('la validation d’un mineur préserve son échéance et le numéro privé de l’admin', async () => {
  const { body: { data } } = await declarer(0).expect(201)
  const path = '/' + data.id
  expect((await api('organisation', path)).body.data.telephone_famille).toBe(fiche.telephone_famille)
  await api('admin', path + '/valider', 'post').send({ telephone_confirme: true }).expect(200)
  expect((await api('citoyen', path)).body.data).toMatchObject({
    expiration_at: data.expiration_at, telephone_organisation: null, telephone_famille: fiche.telephone_famille
  })
})
test('secouriste en service dans le rayon, sans privilèges de validation', async () => {
  const { body: { data } } = await declarer(12).expect(201)
  const path = '/' + data.id
  const sec = comptes.secouriste.id
  await db.none(`INSERT INTO secouristes (utilisateur_id, organisation_id, statut, position)
    SELECT $1, id, 'en_service', ST_SetSRID(ST_Point(0,0),4326) FROM organisations
    WHERE utilisateur_id=$2`, [sec, comptes.organisation.id])
  try {
    const lecture = await api('secouriste', path).expect(200)
    expect(lecture.body.data.telephone_famille).toBeNull()
    await api('secouriste', path + '/cloturer', 'post').expect(403)
    await db.none("UPDATE secouristes SET position='SRID=4326;POINT(1 1)' WHERE utilisateur_id=$1", [sec])
    await api('secouriste', path).expect(403)
    await db.none(`UPDATE secouristes SET statut='hors_service', position='SRID=4326;POINT(0 0)'
      WHERE utilisateur_id=$1`, [sec])
    await api('secouriste', path).expect(403)
  } finally {
    await db.none('DELETE FROM secouristes WHERE utilisateur_id=$1', [sec])
  }
})

test('portrait réorienté, sans EXIF, privé puis supprimé après retrait', async () => {
  const { body: { data } } = await declarer(17).expect(201)
  const url = '/' + data.id + '/photo'
  await request(app).get(base + url).expect(401)
  const reponse = await api('citoyen', url).expect(200).expect('Cache-Control', 'no-store')
  const meta = await sharp(reponse.body).metadata()
  expect(meta).toMatchObject({ width: 20, height: 12, format: 'jpeg' })
  expect(meta.exif).toBeUndefined()
  const { photo_fichier } = await db.one('SELECT photo_fichier FROM disparitions WHERE id=$1', [data.id])
  const fichier = path.join(dossier, 'disparitions', photo_fichier)
  expect(fs.existsSync(fichier)).toBe(true)
  await api('admin', '/' + data.id + '/retirer', 'post').send({ motif: 'Erreur' }).expect(200)
  await api('citoyen', url).expect(404)
  expect(fs.existsSync(fichier)).toBe(false)
})

test('PNG reconnu par son contenu, seuls les gestionnaires locaux voient une fiche en attente', async () => {
  const { body: { data } } = await declarer(18, { ville_id: autre }, png).expect(201)
  const url = '/' + data.id + '/photo'
  await api('citoyen', url).expect(404)
  await api('organisation', url).expect(404)
  await api('admin', url).expect(200).expect('Content-Type', /image\/jpeg/)
})

test('aucun fichier résiduel si la ville est inconnue', async () => {
  const fichiers = () => fs.readdirSync(path.join(dossier, 'disparitions'))
  fs.mkdirSync(path.join(dossier, 'disparitions'), { recursive: true })
  const avant = fichiers()
  await declarer(17, { ville_id: require('crypto').randomUUID() }).expect(400)
  expect(fichiers()).toEqual(avant)
})

test('portrait allégé dans ses proportions, avec les mêmes droits que le portrait complet', async () => {
  const pixels = require('crypto').randomBytes(900 * 1200 * 3)
  const grand = await sharp(pixels, { raw: { width: 900, height: 1200, channels: 3 } }).blur(3).jpeg().toBuffer()
  const { body: { data } } = await declarer(17, {}, grand).expect(201)
  const url = '/' + data.id + '/photo'
  const poids = [(await api('citoyen', url).expect(200)).body.length]
  for (const [taille, width, height] of [['fiche', 360, 480], ['vignette', 180, 240]]) {
    const { body } = await api('citoyen', url + '?taille=' + taille).expect(200)
      .expect('Content-Type', /image\/jpeg/).expect('Cache-Control', 'no-store')
    expect(await sharp(body).metadata()).toMatchObject({ width, height, format: 'jpeg' })
    poids.push(body.length)
  }
  expect(poids).toEqual([...poids].sort((a, b) => b - a))
  for (const taille of ['taille=geante', 'taille=', 'taille=fiche&taille=vignette']) await api('citoyen', url + '?' + taille).expect(400)
  await request(app).get(base + url + '?taille=vignette').expect(401)
  const { body: { data: attente } } = await declarer(18).expect(201)
  await api('citoyen', '/' + attente.id + '/photo?taille=vignette').expect(404)
  // Une petite photo n'est pas agrandie.
  const vue = await api('admin', '/' + attente.id + '/photo?taille=vignette').expect(200)
  expect(await sharp(vue.body).metadata()).toMatchObject({ width: 20, height: 12 })
})

const file = () => db.any('SELECT * FROM diffusion_disparitions WHERE ville_id=$1', [ville])
const portraits = () => fs.readdirSync(path.join(dossier, 'disparitions'))

test('fiche renvoyée après une réponse perdue : une seule fiche, un seul envoi à la ville', async () => {
  const cle_client = require('crypto').randomUUID()
  const avant = portraits().length
  const { body: { data } } = await declarer(8, { cle_client }).expect(201)
  expect(data.rejouee).toBeUndefined()
  const [envoi] = await file()
  const rejeu = await declarer(8, { cle_client: cle_client.toUpperCase() }).expect(200)
  expect(rejeu.body.data).toEqual({ ...data, rejouee: true })
  // La file n'est pas reprogrammée : la ville n'est pas prévenue une seconde fois.
  expect(await file()).toEqual([envoi])
  expect(portraits()).toHaveLength(avant + 1)
  // Fermée entre-temps, elle n'est pas rouverte.
  await api('citoyen', '/' + data.id + '/retrouver', 'post').expect(200)
  expect((await declarer(8, { cle_client }).expect(200)).body.data).toMatchObject({ id: data.id, statut: 'cloturee', rejouee: true })
  expect(portraits()).toHaveLength(avant)
})

test('envois simultanés de la même fiche : une création, aucun portrait en trop', async () => {
  const cle_client = require('crypto').randomUUID()
  const avant = portraits().length
  const reponses = await Promise.all([1, 2, 3, 4].map(() => declarer(30, { cle_client })))
  expect(reponses.map(r => r.status).sort()).toEqual([200, 200, 200, 201])
  expect(new Set(reponses.map(r => r.body.data.id)).size).toBe(1)
  expect(portraits()).toHaveLength(avant + 1)
})

test('la clé est propre au déclarant, facultative et contrôlée', async () => {
  const cle_client = require('crypto').randomUUID()
  const { body: { data } } = await declarer(30, { cle_client }).expect(201)
  const voisin = await api('voisin', '', 'post').field({ ...fiche, ville_id: ville, age: 30, cle_client })
    .attach('photo', jpeg, 'portrait.jpg').expect(201)
  expect(voisin.body.data.id).not.toBe(data.id)
  const sansCle = [await declarer(30).expect(201), await declarer(30).expect(201)]
  expect(sansCle[0].body.data.id).not.toBe(sansCle[1].body.data.id)
  await declarer(30, { cle_client: 'pas-un-uuid' }).expect(400)
})

test('retrouvé avant vérification : fiche fermée, contacts effacés, ville jamais prévenue', async () => {
  const avant = portraits().length
  const { body: { data } } = await declarer(18).expect(201)
  const url = '/' + data.id + '/retrouver'
  const { body } = await api('citoyen', url, 'post').expect(200)
  expect(body.data).toMatchObject({ id: data.id, statut: 'cloturee', cloture_at: expect.any(String) })
  expect(await db.one('SELECT photo_fichier, telephone_famille, motif FROM disparitions WHERE id=$1', [data.id]))
    .toEqual({ photo_fichier: null, telephone_famille: null, motif: 'Personne retrouvée selon le déclarant' })
  expect(portraits()).toHaveLength(avant)
  expect(await file()).toHaveLength(0)
  // Réponse perdue sur un réseau lent : la demande rejouée donne le même résultat.
  expect((await api('citoyen', url, 'post').expect(200)).body).toEqual(body)
  await api('organisation', '/' + data.id + '/valider', 'post').send({ telephone_confirme: true }).expect(409)
})

test('retrouvé après diffusion : retrait envoyé à la ville, mineur ou adulte validé', async () => {
  for (const age of [8, 30]) {
    const { body: { data } } = await declarer(age).expect(201)
    if (age > 17) await api('organisation', '/' + data.id + '/valider', 'post').send({ telephone_confirme: true }).expect(200)
    await api('voisin', '/' + data.id).expect(200)
    await api('citoyen', '/' + data.id + '/retrouver', 'post').expect(200)
    await api('voisin', '/' + data.id).expect(404)
    expect((await file()).filter(l => l.disparition_id === data.id)).toMatchObject([{ canal: 'fcm', evenement: 'retiree' }])
  }
})

test('seul le déclarant ferme sa fiche, une décision antérieure est conservée', async () => {
  const { body: { data } } = await declarer(17).expect(201)
  const url = '/' + data.id + '/retrouver'
  await request(app).post(base + url).expect(401)
  await api('voisin', url, 'post').expect(404)
  for (const role of ['organisation', 'admin', 'secouriste']) await api(role, url, 'post').expect(403)
  await api('citoyen', '/pas-un-uuid/retrouver', 'post').expect(400)
  await api('citoyen', '/' + require('crypto').randomUUID() + '/retrouver', 'post').expect(404)
  await api('citoyen', '/' + data.id).expect(200)
  await api('admin', '/' + data.id + '/retirer', 'post').send({ motif: 'Erreur' }).expect(200)
  expect((await api('citoyen', url, 'post').expect(200)).body.data.statut).toBe('retiree')
  expect((await db.one('SELECT motif FROM disparitions WHERE id=$1', [data.id])).motif).toBe('Erreur')
})

test('validation et fermeture simultanées : la fiche finit fermée et sans contact', async () => {
  const { body: { data } } = await declarer(30).expect(201)
  const [fermeture] = await Promise.all([
    api('citoyen', '/' + data.id + '/retrouver', 'post'),
    api('organisation', '/' + data.id + '/valider', 'post').send({ telephone_confirme: true })
  ])
  expect(fermeture.status).toBe(200)
  expect(await db.one('SELECT statut, telephone_famille, photo_fichier FROM disparitions WHERE id=$1', [data.id]))
    .toEqual({ statut: 'cloturee', telephone_famille: null, photo_fichier: null })
})

test('mes fiches : les siennes seulement, en attente comprises, même après un changement de ville', async () => {
  const { body: { data: adulte } } = await declarer(18, { ville_id: autre }).expect(201)
  const { body: { data: mineur } } = await declarer(17).expect(201)
  await db.none('UPDATE citoyens SET ville_id=NULL WHERE utilisateur_id=$1', [comptes.citoyen.id])
  try {
    const { body: { data } } = await api('citoyen', '/miennes').expect(200).expect('Cache-Control', 'no-store')
    expect(data).toMatchObject([
      { id: mineur.id, statut: 'non_verifiee', prenom: 'Test', age: 17, ville: 'Test A' },
      { id: adulte.id, statut: 'en_attente', age: 18, ville: 'Test B', expiration_at: null }
    ])
    expect(JSON.stringify(data)).not.toMatch(/telephone|photo|signalement/)
    expect((await api('voisin', '/miennes').expect(200)).body.data).toEqual([])
    await api('citoyen', '/' + adulte.id + '/retrouver', 'post').expect(200)
    await db.none("UPDATE disparitions SET diffusion_at=now()-interval '8 days', expiration_at=now()-interval '1 day' WHERE id=$1", [mineur.id])
    expect((await api('citoyen', '/miennes').expect(200)).body.data).toEqual([])
  } finally {
    await db.none('UPDATE citoyens SET ville_id=$2 WHERE utilisateur_id=$1', [comptes.citoyen.id, ville])
  }
  await request(app).get(base + '/miennes').expect(401)
  for (const role of ['organisation', 'admin', 'secouriste']) await api(role, '/miennes').expect(403)
})

test('diffusion réservée aux adultes validés, retrait prioritaire même pendant une tentative', async () => {
  const { body: { data } } = await declarer(18).expect(201)
  expect(await file()).toHaveLength(0)
  const path = '/' + data.id
  await api('admin', path + '/valider', 'post').send({ telephone_confirme: true }).expect(200)
  expect(await file()).toMatchObject([{ evenement: 'nouvelle', canal: 'fcm' }])
  const { traiter } = require('../../src/services/diffusionDisparitions')
  const fcm = jest.fn(async () => {
    await api('admin', path + '/cloturer', 'post').expect(200)
  })
  await traiter({ fcm })
  expect(fcm).toHaveBeenCalledWith(ville, { disparition_id: data.id, evenement: 'nouvelle' })
  expect(await file()).toMatchObject([{ evenement: 'retiree' }])
  await traiter({ fcm: async () => {} })
  expect(await file()).toHaveLength(0)
})

test('mineur immédiat, MQTT local et reprise FCM indépendante sans contenu personnel', async () => {
  const sec = comptes.secouriste.id
  await db.none(`INSERT INTO secouristes (utilisateur_id, organisation_id, statut, position)
    SELECT $1, id, 'en_service', ST_SetSRID(ST_Point(0,0),4326) FROM organisations
    WHERE utilisateur_id=$2`, [sec, comptes.organisation.id])
  try {
    const { body: { data } } = await declarer(12).expect(201)
    const { traiter } = require('../../src/services/diffusionDisparitions')
    const mqtt = jest.fn()
    const fcm = jest.fn().mockRejectedValueOnce(new Error('indisponible'))
    await traiter({ fcm, mqtt })
    expect(mqtt).toHaveBeenCalledWith(sec, { disparition_id: data.id, evenement: 'nouvelle' })
    expect(await file()).toMatchObject([{ canal: 'fcm', essais: 1 }])
    await traiter({ fcm, mqtt })
    expect(fcm).toHaveBeenCalledTimes(1)
    await db.none('UPDATE diffusion_disparitions SET prochain_at=now() WHERE ville_id=$1', [ville])
    await traiter({ fcm, mqtt })
    expect(fcm).toHaveBeenCalledTimes(2)
    expect(await file()).toHaveLength(0)
    await api('admin', '/' + data.id + '/valider', 'post').send({ telephone_confirme: true }).expect(200)
    await db.none("UPDATE secouristes SET statut='hors_service' WHERE utilisateur_id=$1", [sec])
    await traiter({ fcm, mqtt })
    expect(mqtt).toHaveBeenCalledTimes(1)
    expect(fcm).toHaveBeenCalledTimes(3)
  } finally {
    await db.none('DELETE FROM secouristes WHERE utilisateur_id=$1', [sec])
  }
})

test('deux traitements simultanés réservent une seule fois, une fiche expirée reste silencieuse', async () => {
  const { traiter } = require('../../src/services/diffusionDisparitions')
  const fcm = jest.fn()
  await declarer(16).expect(201)
  await Promise.all([traiter({ fcm }), traiter({ fcm })])
  expect(fcm).toHaveBeenCalledTimes(1)
  const { body: { data } } = await declarer(15).expect(201)
  await db.none(`UPDATE disparitions SET diffusion_at=NOW()-interval '8 days',
    expiration_at=NOW()-interval '1 day' WHERE id=$1`, [data.id])
  await traiter({ fcm })
  expect(fcm).toHaveBeenCalledTimes(1)
  expect(await file()).toHaveLength(0)
})

const entretien = () => require('../../src/services/entretienDisparitions')
const portrait = nom => path.join(dossier, 'disparitions', nom)

test('expiration concurrente, retrait unique et effacement du portrait après commit', async () => {
  const { body: { data } } = await declarer(13).expect(201)
  const { photo_fichier } = await db.one(`UPDATE disparitions SET diffusion_at=NOW()-interval '8 days',
    expiration_at=NOW()-interval '1 day' WHERE id=$1 RETURNING photo_fichier`, [data.id])
  expect(fs.existsSync(portrait(photo_fichier))).toBe(true)
  const { traiter } = entretien()
  await Promise.all([traiter(), traiter()])
  const fiche = await db.one('SELECT * FROM disparitions WHERE id=$1', [data.id])
  expect(fiche).toMatchObject({ statut: 'expiree', telephone_famille: null, photo_fichier: null })
  expect(fiche.cloture_at).toEqual(fiche.expiration_at)
  expect(fs.existsSync(portrait(photo_fichier))).toBe(false)
  const retraits = await file()
  expect(retraits).toMatchObject([{ evenement: 'retiree' }])
  await traiter()
  expect(await file()).toEqual(retraits)
})

test('six mois après clôture, la purge efface aussi la file, sans toucher aux autres fiches', async () => {
  const ids = []
  for (const mois of [5, 6]) {
    const { body: { data } } = await declarer(13).expect(201)
    await api('admin', '/' + data.id + '/cloturer', 'post').expect(200)
    await db.none("UPDATE disparitions SET cloture_at=NOW()-make_interval(months=>$2)-interval '1 day' WHERE id=$1", [data.id, mois])
    ids.push(data.id)
  }
  await declarer(18).expect(201)
  const { body: { data } } = await declarer(12).expect(201)
  await db.none(`UPDATE disparitions SET diffusion_at=NOW()-interval '8 days',
    expiration_at=NOW()+interval '6 days' WHERE id=$1`, [data.id])
  await entretien().traiter()
  const restantes = await db.any('SELECT id, statut FROM disparitions WHERE ville_id=$1 ORDER BY statut', [ville])
  expect(restantes).toMatchObject([{ id: ids[0], statut: 'cloturee' }, { statut: 'en_attente' },
    { id: data.id, statut: 'non_verifiee' }])
  expect((await file()).some(ligne => ligne.disparition_id === ids[1])).toBe(false)
})

test('le rattrapage conserve les portraits liés, les dépôts récents et les fichiers étrangers', async () => {
  const { body: { data } } = await declarer(18).expect(201)
  const { photo_fichier } = await db.one('SELECT photo_fichier FROM disparitions WHERE id=$1', [data.id])
  const ancien = portrait(require('crypto').randomUUID() + '.jpg')
  const recent = portrait(require('crypto').randomUUID() + '.jpg')
  const autreFichier = portrait('conserver.jpg')
  for (const fichier of [ancien, recent, autreFichier]) fs.writeFileSync(fichier, jpeg)
  for (const fichier of [ancien, portrait(photo_fichier), autreFichier]) fs.utimesSync(fichier, 1, 1)
  await entretien().nettoyerOrphelins()
  expect(fs.existsSync(ancien)).toBe(false)
  for (const fichier of [recent, portrait(photo_fichier), autreFichier]) expect(fs.existsSync(fichier)).toBe(true)
})

test('un renouvellement sous verrou empêche le balayage de clôturer la fiche', async () => {
  const { body: { data } } = await declarer(14).expect(201)
  await db.none(`UPDATE disparitions SET diffusion_at=NOW()-interval '8 days',
    expiration_at=NOW()-interval '1 second' WHERE id=$1`, [data.id])
  await db.tx(async t => {
    await t.none("UPDATE disparitions SET expiration_at=NOW()+interval '7 days' WHERE id=$1", [data.id])
    await entretien().traiter()
  })
  await entretien().traiter()
  await api('citoyen', '/' + data.id + '/photo').expect(200)
  expect(await file()).toMatchObject([{ evenement: 'nouvelle' }])
})

test('une fiche jamais examinée se ferme après sept jours, sans rien envoyer à la ville', async () => {
  const agee = async (age, duree) => {
    const { body: { data } } = await declarer(age).expect(201)
    return db.one(`UPDATE disparitions SET created_at=NOW()-$2::interval WHERE id=$1
      RETURNING id, photo_fichier, created_at`, [data.id, duree])
  }
  const oubliee = await agee(30, '168 hours')
  const recente = await agee(30, '167 hours')
  const mineur  = await agee(13, '168 hours')
  const avant = await file()
  await Promise.all([entretien().traiter(), entretien().traiter()])

  const lire = id => db.one('SELECT * FROM disparitions WHERE id=$1', [id])
  const fermee = await lire(oubliee.id)
  expect(fermee).toMatchObject({ statut: 'expiree', telephone_famille: null, photo_fichier: null, diffusion_at: null })
  expect(fermee.cloture_at - oubliee.created_at).toBe(168 * 3600000)
  expect(fs.existsSync(portrait(oubliee.photo_fichier))).toBe(false)
  await api('admin', '/' + oubliee.id + '/valider', 'post').send({ telephone_confirme: true }).expect(409)

  // La veille de l'échéance, la fiche attend encore. Celle d'un mineur suit sa propre échéance.
  expect(await lire(recente.id)).toMatchObject({ statut: 'en_attente', telephone_famille: fiche.telephone_famille })
  expect(fs.existsSync(portrait(recente.photo_fichier))).toBe(true)
  expect(await lire(mineur.id)).toMatchObject({ statut: 'non_verifiee', cloture_at: null })
  expect(await file()).toEqual(avant)
})

test('une validation en cours empêche la fermeture d’une fiche restée sans examen', async () => {
  const { body: { data } } = await declarer(30).expect(201)
  await db.none("UPDATE disparitions SET created_at=NOW()-interval '8 days' WHERE id=$1", [data.id])
  await db.tx(async t => {
    await t.one('SELECT id FROM disparitions WHERE id=$1 FOR UPDATE', [data.id])
    await entretien().traiter()
  })
  expect((await db.one('SELECT statut FROM disparitions WHERE id=$1', [data.id])).statut).toBe('en_attente')
  await api('admin', '/' + data.id + '/valider', 'post').send({ telephone_confirme: true }).expect(200)
  await entretien().traiter()
  expect((await db.one('SELECT statut FROM disparitions WHERE id=$1', [data.id])).statut).toBe('validee')
})

test('un adulte validé expire avec suppression du numéro confirmé', async () => {
  const { body: { data } } = await declarer(18).expect(201)
  await api('admin', '/' + data.id + '/valider', 'post').send({ telephone_confirme: true }).expect(200)
  await db.none(`UPDATE disparitions SET diffusion_at=NOW()-interval '7 days',
    expiration_at=NOW() WHERE id=$1`, [data.id])
  await entretien().traiter()
  expect(await db.one('SELECT statut, telephone_famille FROM disparitions WHERE id=$1', [data.id]))
    .toEqual({ statut: 'expiree', telephone_famille: null })
  expect(await file()).toMatchObject([{ evenement: 'retiree' }])
})

test('gestion des villes réservée à l’admin, coordonnées et numéro contrôlés', async () => {
  const villes = (role, methode, suffixe = '') => request(app)[methode]('/api/villes' + suffixe)
    .set('Authorization', 'Bearer ' + generateToken(comptes[role]))
  const corps = { nom: 'Test C', numero_urgence: '000', latitude: -11, longitude: 27, rayon_metres: 15000 }
  await villes('organisation', 'post').send(corps).expect(403)
  await villes('admin', 'post').send({ ...corps, latitude: 95 }).expect(400)
  await villes('admin', 'post').send({ ...corps, numero_urgence: 'abc' }).expect(400)
  const { body: { data } } = await villes('admin', 'post').send(corps).expect(201)
  try {
    await villes('admin', 'put', '/' + data.id).send({ ...corps, numero_urgence: '001' }).expect(200)
    const liste = await villes('citoyen', 'get').expect(200)
    expect(liste.body.data.find(v => v.id === data.id)).toMatchObject({ ...corps, numero_urgence: '001' })
  } finally {
    await db.none('DELETE FROM villes WHERE id=$1', [data.id])
  }
})

test('habilitation, changement de ville et révocation modifient immédiatement la veille', async () => {
  const { id } = await db.one('SELECT id FROM organisations WHERE utilisateur_id=$1', [comptes.organisation.id])
  const droit = (role, ville_id, active) => request(app).put('/api/villes/habilitations/' + id)
    .set('Authorization', 'Bearer ' + generateToken(comptes[role])).send({ ville_id, active })
  const { body: { data } } = await declarer(14).expect(201)
  await droit('organisation', autre, true).expect(403)
  await api('citoyen', '/veille').expect(403)
  expect((await api('organisation', '/veille').expect(200)).body.data)
    .toEqual([{ id: data.id, statut: 'non_verifiee' }])
  try {
    await droit('admin', autre, true).expect(200)
    expect((await api('organisation', '/veille')).body.data).toEqual([])
    await droit('admin', autre, false).expect(200)
    await api('organisation', '/veille').expect(403)
    await db.none("UPDATE organisations SET statut_verification='en_attente' WHERE id=$1", [id])
    await droit('admin', ville, true).expect(409)
  } finally {
    await db.none("UPDATE organisations SET statut_verification='verifie', ville_id=$2, valide_disparitions=true WHERE id=$1", [id, ville])
  }
})

test('le citoyen choisit sa ville, seuls ses signalements locaux deviennent visibles', async () => {
  const profil = (role, method) => request(app)[method]('/api/villes/profil/me')
    .set('Authorization', 'Bearer ' + generateToken(comptes[role]))
  const choisir = ville_id => profil('citoyen', 'put').send({ ville_id })
  const { body: { data } } = await declarer(15).expect(201)
  await profil('admin', 'put').send({ ville_id: autre }).expect(403)
  await profil('citoyen', 'put').send({}).expect(400)
  await choisir('invalide').expect(400)
  await choisir(require('crypto').randomUUID()).expect(404)
  expect((await profil('citoyen', 'get').expect(200)).body.data.ville_id).toBe(ville)
  try {
    await choisir(autre).expect(200)
    await api('citoyen', '/' + data.id).expect(404)
    await api('citoyen', '/' + data.id + '/photo').expect(404)
    await choisir(null).expect(200)
    expect((await profil('citoyen', 'get')).body.data.ville_id).toBeNull()
    await api('citoyen').expect(403)
  } finally {
    await choisir(ville).expect(200)
  }
})
