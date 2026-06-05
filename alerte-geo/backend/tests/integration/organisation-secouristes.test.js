const request = require('supertest')
const app = require('../../src/server')
const { db } = require('../../src/config/database')
const { generateToken } = require('../../src/services/authService')

const PREFIX = 'orgsec.test.'
let seq = 0

let orgToken, orgAutreToken, citoyenToken, adminToken

function orgPayload(extra = {}) {
  seq++
  return {
    nom: 'Org Test', email: `${PREFIX}org${seq}@alerte.cd`,
    telephone: `+24397070${1000 + seq}`, password: 'password123',
    type: 'prive', domaines: ['medical'], ...extra
  }
}

function secPayload(extra = {}) {
  seq++
  return {
    nom: 'Secour', prenom: `Agent${seq}`,
    telephone: `+24397071${1000 + seq}`, email: `${PREFIX}sec${seq}@alerte.cd`,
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

  const resCit = await request(app).post('/api/auth/register').send({
    nom: 'Cit', prenom: 'T', telephone: `+24397072${1000}`,
    email: `${PREFIX}cit@alerte.cd`, password: 'password123', role: 'citoyen'
  })
  citoyenToken = resCit.body.data.token

  const admin = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Admin', 'Org', '+243970709999', '${PREFIX}admin@alerte.cd', 'x', 'admin')
     RETURNING id`
  )
  adminToken = generateToken({ id: admin.id, role: 'admin' })
})

afterAll(async () => {
  await cleanup()
})

function creerSecouriste(token = orgToken, payload = secPayload()) {
  return request(app)
    .post('/api/organisations/secouristes')
    .set('Authorization', `Bearer ${token}`)
    .send(payload)
}

describe('GET /api/organisations/moi', () => {
  test('renvoie le profil de l\'organisation connectée', async () => {
    const res = await request(app)
      .get('/api/organisations/moi')
      .set('Authorization', `Bearer ${orgToken}`)
    expect(res.statusCode).toBe(200)
    expect(res.body.data).toHaveProperty('statut_verification')
    expect(Array.isArray(res.body.data.domaines)).toBe(true)
  })
})

describe('POST /api/organisations/secouristes', () => {

  test('crée un secouriste et renvoie un mot de passe utilisable — 201', async () => {
    const p = secPayload()
    const res = await creerSecouriste(orgToken, p)

    expect(res.statusCode).toBe(201)
    expect(res.body.data.motDePasse).toBeTruthy()
    expect(res.body.data.secouriste.statut_verification).toBe('verifie')

    // Le secouriste peut se connecter avec le mot de passe généré
    const login = await request(app).post('/api/auth/login')
      .send({ email: p.email, password: res.body.data.motDePasse })
    expect(login.statusCode).toBe(200)
    expect(login.body.data.user.role).toBe('secouriste')
  })

  test('email déjà utilisé — 409', async () => {
    const p = secPayload()
    await creerSecouriste(orgToken, p)
    const res = await creerSecouriste(orgToken, { ...p, telephone: '+243970790000' })
    expect(res.statusCode).toBe(409)
  })

  test('un citoyen ne peut pas créer de secouriste — 403', async () => {
    const res = await request(app)
      .post('/api/organisations/secouristes')
      .set('Authorization', `Bearer ${citoyenToken}`)
      .send(secPayload())
    expect(res.statusCode).toBe(403)
  })
})

describe('GET /api/organisations/mes-secouristes', () => {

  test('liste uniquement les secouristes de l\'organisation', async () => {
    await creerSecouriste(orgToken)
    const res = await request(app)
      .get('/api/organisations/mes-secouristes')
      .set('Authorization', `Bearer ${orgToken}`)

    expect(res.statusCode).toBe(200)
    expect(res.body.data.length).toBeGreaterThan(0)
    expect(res.body.data.every(s => s.email.startsWith(PREFIX))).toBe(true)
  })
})

describe('PATCH /api/organisations/secouristes/:id', () => {

  test('désactiver (actif=false) empêche la connexion du secouriste', async () => {
    const p = secPayload()
    const created = await creerSecouriste(orgToken, p)
    const id = created.body.data.secouriste.id

    const res = await request(app)
      .patch(`/api/organisations/secouristes/${id}`)
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ actif: false })
    expect(res.statusCode).toBe(200)
    expect(res.body.data.actif).toBe(false)

    const login = await request(app).post('/api/auth/login')
      .send({ email: p.email, password: created.body.data.motDePasse })
    expect(login.statusCode).toBe(403) // compte suspendu
  })

  test('une autre organisation ne peut pas modifier ce secouriste — 404', async () => {
    const created = await creerSecouriste(orgToken)
    const id = created.body.data.secouriste.id

    const res = await request(app)
      .patch(`/api/organisations/secouristes/${id}`)
      .set('Authorization', `Bearer ${orgAutreToken}`)
      .send({ statut: 'en_service' })
    expect(res.statusCode).toBe(404)
  })
})

describe('DELETE + reset-mdp', () => {

  test('supprime le secouriste (retiré de la liste)', async () => {
    const created = await creerSecouriste(orgToken)
    const id = created.body.data.secouriste.id

    const del = await request(app)
      .delete(`/api/organisations/secouristes/${id}`)
      .set('Authorization', `Bearer ${orgToken}`)
    expect(del.statusCode).toBe(200)

    const liste = await request(app)
      .get('/api/organisations/mes-secouristes')
      .set('Authorization', `Bearer ${orgToken}`)
    expect(liste.body.data.find(s => s.id === id)).toBeUndefined()
  })

  test('reset-mdp : nouveau mot de passe valable, ancien invalide', async () => {
    const p = secPayload()
    const created = await creerSecouriste(orgToken, p)
    const id = created.body.data.secouriste.id
    const ancien = created.body.data.motDePasse

    const reset = await request(app)
      .post(`/api/organisations/secouristes/${id}/reset-mdp`)
      .set('Authorization', `Bearer ${orgToken}`)
    expect(reset.statusCode).toBe(200)
    const nouveau = reset.body.data.motDePasse
    expect(nouveau).toBeTruthy()
    expect(nouveau).not.toBe(ancien)

    const okNouveau = await request(app).post('/api/auth/login')
      .send({ email: p.email, password: nouveau })
    expect(okNouveau.statusCode).toBe(200)

    const koAncien = await request(app).post('/api/auth/login')
      .send({ email: p.email, password: ancien })
    expect(koAncien.statusCode).toBe(401)
  })
})

describe('Hiérarchie de suspension (admin > organisation)', () => {

  test('l\'org ne peut pas réactiver un secouriste suspendu par l\'admin — 403', async () => {
    const created = await creerSecouriste()
    const id     = created.body.data.secouriste.id
    const userId = created.body.data.secouriste.utilisateur.id

    // L'admin suspend le compte du secouriste.
    await request(app)
      .patch(`/api/utilisateurs/${userId}/statut`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ actif: false })

    // L'organisation tente de le réactiver : refusé.
    const res = await request(app)
      .patch(`/api/organisations/secouristes/${id}`)
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ actif: true })
    expect(res.statusCode).toBe(403)
  })

  test('l\'org peut réactiver son propre secouriste désactivé — 200', async () => {
    const created = await creerSecouriste()
    const id = created.body.data.secouriste.id

    await request(app)
      .patch(`/api/organisations/secouristes/${id}`)
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ actif: false })

    const res = await request(app)
      .patch(`/api/organisations/secouristes/${id}`)
      .set('Authorization', `Bearer ${orgToken}`)
      .send({ actif: true })
    expect(res.statusCode).toBe(200)
    expect(res.body.data.actif).toBe(true)
  })
})
