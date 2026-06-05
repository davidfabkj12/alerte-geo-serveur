const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

const adminData = {
  nom: 'Admin', prenom: 'Test', telephone: '+243970444001',
  email: 'admin.spatial.test@alerte.cd',
  password: 'MotDePasse123', role: 'citoyen'
}

let tokenAdmin

async function cleanup() {
  await db.none(`DELETE FROM utilisateurs WHERE email = 'admin.spatial.test@alerte.cd'`)
}

beforeAll(async () => {
  await cleanup()
  // Créer user puis forcer le rôle admin
  const res = await request(app).post('/api/auth/register').send(adminData)
  if (!res.body.data) throw new Error(`Échec: ${JSON.stringify(res.body)}`)
  const userId = res.body.data.user.id
  await db.none(`UPDATE utilisateurs SET role = 'admin' WHERE id = $1`, [userId])

  // Reconnecter pour obtenir un token admin
  const loginRes = await request(app).post('/api/auth/login')
    .send({ email: adminData.email, password: adminData.password })
  tokenAdmin = loginRes.body.data.token
})

afterAll(async () => { await cleanup() })

describe('GET /api/spatial/stats', () => {

  test('retourne les statistiques globales — retourne 200', async () => {
    const res = await request(app)
      .get('/api/spatial/stats')
      .set('Authorization', `Bearer ${tokenAdmin}`)

    expect(res.statusCode).toBe(200)
    expect(res.body.data).toHaveProperty('totaux')
    expect(res.body.data).toHaveProperty('par_type')
    expect(res.body.data.totaux).toHaveProperty('total_alertes')
  })

  test('refuse un citoyen — retourne 403', async () => {
    const citRes = await request(app).post('/api/auth/register').send({
      nom: 'Tmp', prenom: 'Cit', telephone: '+243970444099',
      email: 'tmp.cit.test@alerte.cd', password: 'MotDePasse123', role: 'citoyen'
    })
    const tmpToken = citRes.body.data?.token

    const res = await request(app)
      .get('/api/spatial/stats')
      .set('Authorization', `Bearer ${tmpToken}`)
    expect(res.statusCode).toBe(403)

    await db.none(`
      DELETE FROM citoyens WHERE utilisateur_id =
        (SELECT id FROM utilisateurs WHERE email = 'tmp.cit.test@alerte.cd');
      DELETE FROM utilisateurs WHERE email = 'tmp.cit.test@alerte.cd';
    `)
  })
})

describe('GET /api/spatial/incidents', () => {
  test('retourne la liste des incidents — retourne 200', async () => {
    const res = await request(app)
      .get('/api/spatial/incidents')
      .set('Authorization', `Bearer ${tokenAdmin}`)
    expect(res.statusCode).toBe(200)
    expect(Array.isArray(res.body.data)).toBe(true)
  })
})

describe('GET /api/spatial/chaleur', () => {
  test('retourne les données de chaleur — retourne 200', async () => {
    const res = await request(app)
      .get('/api/spatial/chaleur')
      .set('Authorization', `Bearer ${tokenAdmin}`)
    expect(res.statusCode).toBe(200)
    expect(Array.isArray(res.body.data)).toBe(true)
  })
})

describe('GET /api/spatial/zones-risque', () => {
  test('retourne les zones à risque — retourne 200', async () => {
    const res = await request(app)
      .get('/api/spatial/zones-risque')
      .set('Authorization', `Bearer ${tokenAdmin}`)
    expect(res.statusCode).toBe(200)
    expect(Array.isArray(res.body.data)).toBe(true)
  })
})