const request = require('supertest')
const app     = require('../../src/server')
const { db, pgp } = require('../../src/config/database')

// Données de test réutilisables
const validCitoyen = {
  nom:       'Mukendi',
  prenom:    'Jean',
  telephone: '+243970111001',
  email:     'jean.mukendi.test@alerte.cd',
  password:  'MotDePasse123',
  role:      'citoyen'
}

const validSecouriste = {
  nom:       'Ilunga',
  prenom:    'Marc',
  telephone: '+243970111002',
  email:     'marc.ilunga.test@alerte.cd',
  password:  'MotDePasse456',
  role:      'secouriste'
}

// Nettoyer la BDD avant chaque test
beforeEach(async () => {
  await db.none(`
    DELETE FROM citoyens    WHERE utilisateur_id IN
      (SELECT id FROM utilisateurs WHERE email LIKE '%.test@alerte.cd');
    DELETE FROM secouristes WHERE utilisateur_id IN
      (SELECT id FROM utilisateurs WHERE email LIKE '%.test@alerte.cd');
    DELETE FROM utilisateurs WHERE email LIKE '%.test@alerte.cd';
  `)
})

// Fermer la connexion après tous les tests
afterAll(async () => {
  await db.none(`
    DELETE FROM citoyens    WHERE utilisateur_id IN
      (SELECT id FROM utilisateurs WHERE email LIKE '%.test@alerte.cd');
    DELETE FROM secouristes WHERE utilisateur_id IN
      (SELECT id FROM utilisateurs WHERE email LIKE '%.test@alerte.cd');
    DELETE FROM utilisateurs WHERE email LIKE '%.test@alerte.cd';
  `)
})

// ─────────────────────────────────────────────
describe('POST /api/auth/register', () => {

  test('inscrit un citoyen valide — retourne 201 + token', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send(validCitoyen)

    expect(res.statusCode).toBe(201)
    expect(res.body.success).toBe(true)
    expect(res.body.data).toHaveProperty('token')
    expect(res.body.data.user.email).toBe(validCitoyen.email)
    expect(res.body.data.user.role).toBe('citoyen')
    expect(res.body.data.user).not.toHaveProperty('mot_de_passe_hash')
  })

  test('refuse l\'auto-inscription en secouriste — retourne 400', async () => {
    // Depuis la refonte « organisations », les secouristes sont créés par leur
    // organisation, plus par auto-inscription. Le rôle secouriste est rejeté ici.
    const res = await request(app)
      .post('/api/auth/register')
      .send(validSecouriste)

    expect(res.statusCode).toBe(400)
    expect(res.body.success).toBe(false)
  })

  test('rejette un email déjà utilisé — retourne 409', async () => {
    await request(app).post('/api/auth/register').send(validCitoyen)

    const res = await request(app)
      .post('/api/auth/register')
      .send({ ...validCitoyen, telephone: '+243970111099' })

    expect(res.statusCode).toBe(409)
    expect(res.body.success).toBe(false)
  })

  test('rejette un mot de passe trop court — retourne 400', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ ...validCitoyen, password: '123' })

    expect(res.statusCode).toBe(400)
    expect(res.body.errors).toBeDefined()
    expect(res.body.errors[0].field).toBe('password')
  })

  test('rejette un email invalide — retourne 400', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({ ...validCitoyen, email: 'pas-un-email' })

    expect(res.statusCode).toBe(400)
  })

  test('rejette un body vide — retourne 400', async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send({})

    expect(res.statusCode).toBe(400)
    expect(res.body.errors.length).toBeGreaterThan(0)
  })

})

// ─────────────────────────────────────────────
describe('POST /api/auth/login', () => {

  beforeEach(async () => {
    await request(app).post('/api/auth/register').send(validCitoyen)
  })

  test('connecte un utilisateur avec identifiants corrects — retourne token', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: validCitoyen.email, password: validCitoyen.password })

    expect(res.statusCode).toBe(200)
    expect(res.body.success).toBe(true)
    expect(res.body.data).toHaveProperty('token')
    expect(res.body.data.user).not.toHaveProperty('mot_de_passe_hash')
  })

  test('rejette un mot de passe incorrect — retourne 401', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: validCitoyen.email, password: 'mauvaisMotDePasse' })

    expect(res.statusCode).toBe(401)
    expect(res.body.success).toBe(false)
  })

  test('rejette un email inexistant — retourne 401', async () => {
    const res = await request(app)
      .post('/api/auth/login')
      .send({ email: 'inexistant@alerte.cd', password: 'MotDePasse123' })

    expect(res.statusCode).toBe(401)
  })

})

// ─────────────────────────────────────────────
describe('GET /api/auth/me', () => {

  let token

  beforeEach(async () => {
    const res = await request(app)
      .post('/api/auth/register')
      .send(validCitoyen)
    token = res.body.data.token
  })

  test('retourne le profil avec un token valide — retourne 200', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', `Bearer ${token}`)

    expect(res.statusCode).toBe(200)
    expect(res.body.data.email).toBe(validCitoyen.email)
    expect(res.body.data).not.toHaveProperty('mot_de_passe_hash')
  })

  test('refuse sans token — retourne 401', async () => {
    const res = await request(app).get('/api/auth/me')
    expect(res.statusCode).toBe(401)
  })

  test('refuse avec token invalide — retourne 401', async () => {
    const res = await request(app)
      .get('/api/auth/me')
      .set('Authorization', 'Bearer token.invalide.ici')
    expect(res.statusCode).toBe(401)
  })

})