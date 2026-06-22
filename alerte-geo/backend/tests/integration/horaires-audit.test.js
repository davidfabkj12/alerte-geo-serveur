const request = require('supertest')
const app = require('../../src/server')
const { db } = require('../../src/config/database')

const PREFIX = 'horaires.test.'
let seq = 0

let orgToken, orgAutreToken, secouristeId

function orgPayload(extra = {}) {
  seq++
  return {
    nom: 'Org Horaires', email: `${PREFIX}org${seq}@alerte.cd`,
    telephone: `+24397060${1000 + seq}`, password: 'password123',
    type: 'prive', domaines: ['medical'], ...extra
  }
}

function secPayload(extra = {}) {
  seq++
  return {
    nom: 'Secour', prenom: `Agent${seq}`,
    telephone: `+24397061${1000 + seq}`, email: `${PREFIX}sec${seq}@alerte.cd`,
    ...extra
  }
}

async function enregistrerOrg() {
  const res = await request(app).post('/api/organisations/register').send(orgPayload())
  return res.body.data.token
}

async function cleanup() {
  await db.none(`DELETE FROM utilisateurs WHERE email LIKE '${PREFIX}%'`)
}

beforeAll(async () => {
  await cleanup()
  orgToken      = await enregistrerOrg()
  orgAutreToken = await enregistrerOrg()

  const creation = await request(app)
    .post('/api/organisations/secouristes')
    .set('Authorization', `Bearer ${orgToken}`)
    .send(secPayload())
  secouristeId = creation.body.data.secouriste.id
})

afterAll(cleanup)

describe('Heures de service (gérées par l\'organisation)', () => {

  test('ajoute un créneau et le retrouve dans la liste', async () => {
    const ajout = await request(app)
      .post(`/api/organisations/secouristes/${secouristeId}/horaires`)
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ jour_semaine: 1, heure_debut: '08:00', heure_fin: '18:00' })
    expect(ajout.statusCode).toBe(201)
    expect(ajout.body.data.jour_semaine).toBe(1)

    const liste = await request(app)
      .get(`/api/organisations/secouristes/${secouristeId}/horaires`)
      .set('Authorization', `Bearer ${orgToken}`)
    expect(liste.statusCode).toBe(200)
    expect(liste.body.data).toHaveLength(1)
    expect(liste.body.data[0].heure_debut).toBe('08:00:00')
  })

  test('rejette un jour de semaine invalide — 400', async () => {
    const res = await request(app)
      .post(`/api/organisations/secouristes/${secouristeId}/horaires`)
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ jour_semaine: 9, heure_debut: '08:00', heure_fin: '18:00' })
    expect(res.statusCode).toBe(400)
  })

  test('une organisation ne peut pas gérer les horaires d\'un secouriste qui n\'est pas le sien — 404', async () => {
    const res = await request(app)
      .post(`/api/organisations/secouristes/${secouristeId}/horaires`)
      .set('Authorization', `Bearer ${orgAutreToken}`)
      .send({ jour_semaine: 2, heure_debut: '08:00', heure_fin: '18:00' })
    expect(res.statusCode).toBe(404)
  })

  test('supprime un créneau', async () => {
    const ajout = await request(app)
      .post(`/api/organisations/secouristes/${secouristeId}/horaires`)
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ jour_semaine: 3, heure_debut: '09:00', heure_fin: '17:00' })
    const id = ajout.body.data.id

    const suppr = await request(app)
      .delete(`/api/organisations/secouristes/${secouristeId}/horaires/${id}`)
      .set('Authorization', `Bearer ${orgToken}`)
    expect(suppr.statusCode).toBe(200)

    const liste = await request(app)
      .get(`/api/organisations/secouristes/${secouristeId}/horaires`)
      .set('Authorization', `Bearer ${orgToken}`)
    expect(liste.body.data.find(h => h.id === id)).toBeUndefined()
  })

})

describe('Audit d\'attribution — GET /api/organisations/secouristes/:id/tentatives', () => {

  test('renvoie la liste (vide si aucune proposition reçue)', async () => {
    const res = await request(app)
      .get(`/api/organisations/secouristes/${secouristeId}/tentatives`)
      .set('Authorization', `Bearer ${orgToken}`)
    expect(res.statusCode).toBe(200)
    expect(Array.isArray(res.body.data)).toBe(true)
  })

  test('une autre organisation ne peut pas consulter l\'audit de ce secouriste — 404', async () => {
    const res = await request(app)
      .get(`/api/organisations/secouristes/${secouristeId}/tentatives`)
      .set('Authorization', `Bearer ${orgAutreToken}`)
    expect(res.statusCode).toBe(404)
  })

})