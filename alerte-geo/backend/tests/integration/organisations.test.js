const request = require('supertest')
const app = require('../../src/server')
const { db } = require('../../src/config/database')
const { generateToken } = require('../../src/services/authService')

const PREFIX = 'org.phase1.'

let adminToken, citoyenToken
let seq = 0

/** Construit un payload d'organisation valide, avec email/téléphone uniques. */
function payload(extra = {}) {
  seq++
  return {
    nom:       'Hôpital Test',
    email:     `${PREFIX}h${seq}@alerte.cd`,
    telephone: `+24397080${1000 + seq}`,
    password:  'password123',
    type:      'etatique',
    domaines:  ['medical'],
    adresse:   'Lubumbashi',
    ...extra
  }
}

async function cleanup() {
  // ON DELETE CASCADE depuis utilisateurs → organisations + documents
  await db.none(`DELETE FROM utilisateurs WHERE email LIKE '${PREFIX}%'`)
}

beforeAll(async () => {
  await cleanup()

  const admin = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Admin', 'Org', '+243970809900', '${PREFIX}admin@alerte.cd', 'x', 'admin')
     RETURNING id`
  )
  adminToken = generateToken({ id: admin.id, role: 'admin' })

  const resCit = await request(app).post('/api/auth/register').send({
    nom: 'Cit', prenom: 'Test', telephone: '+243970809800',
    email: `${PREFIX}cit@alerte.cd`, password: 'password123', role: 'citoyen'
  })
  citoyenToken = resCit.body.data.token
})

afterAll(async () => {
  await cleanup()
})

describe('POST /api/organisations/register', () => {

  test('inscription valide — 201, statut en_attente, token renvoyé', async () => {
    const res = await request(app).post('/api/organisations/register').send(payload())

    expect(res.statusCode).toBe(201)
    expect(res.body.data.organisation.statut_verification).toBe('en_attente')
    expect(res.body.data.organisation.domaines).toEqual(['medical'])
    expect(res.body.data.token).toBeTruthy()
  })

  test('sans domaine — 400', async () => {
    const res = await request(app)
      .post('/api/organisations/register')
      .send(payload({ domaines: [] }))
    expect(res.statusCode).toBe(400)
  })

  test('email déjà utilisé — 409', async () => {
    const p = payload()
    await request(app).post('/api/organisations/register').send(p)
    const res = await request(app)
      .post('/api/organisations/register')
      .send({ ...p, telephone: '+243970809999' })
    expect(res.statusCode).toBe(409)
  })
})

describe('GET /api/organisations (admin)', () => {

  test('admin liste les organisations en attente — 200', async () => {
    await request(app).post('/api/organisations/register').send(payload())
    const res = await request(app)
      .get('/api/organisations?statut=en_attente')
      .set('Authorization', `Bearer ${adminToken}`)

    expect(res.statusCode).toBe(200)
    expect(Array.isArray(res.body.data)).toBe(true)
    expect(res.body.data.length).toBeGreaterThan(0)
  })

  test('un citoyen ne peut pas lister — 403', async () => {
    const res = await request(app)
      .get('/api/organisations')
      .set('Authorization', `Bearer ${citoyenToken}`)
    expect(res.statusCode).toBe(403)
  })
})

describe('PATCH /api/organisations/:id/verifier (admin)', () => {

  async function creerOrg() {
    const res = await request(app).post('/api/organisations/register').send(payload())
    return res.body.data.organisation.id
  }

  test('admin approuve une organisation — 200, statut verifie', async () => {
    const id = await creerOrg()
    const res = await request(app)
      .patch(`/api/organisations/${id}/verifier`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'verifie' })

    expect(res.statusCode).toBe(200)
    expect(res.body.data.statut_verification).toBe('verifie')
  })

  test('admin rejette avec motif — 200, statut rejete + motif', async () => {
    const id = await creerOrg()
    const res = await request(app)
      .patch(`/api/organisations/${id}/verifier`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'rejete', motif: 'Dossier incomplet' })

    expect(res.statusCode).toBe(200)
    expect(res.body.data.statut_verification).toBe('rejete')
    expect(res.body.data.motif_rejet).toBe('Dossier incomplet')
  })

  test('un citoyen ne peut pas vérifier — 403', async () => {
    const id = await creerOrg()
    const res = await request(app)
      .patch(`/api/organisations/${id}/verifier`)
      .set('Authorization', `Bearer ${citoyenToken}`)
      .send({ decision: 'verifie' })
    expect(res.statusCode).toBe(403)
  })
})

describe('Documents de vérification d\'une organisation', () => {

  test('dépôt d\'une pièce par l\'org, listée par l\'org et revue par l\'admin', async () => {
    const reg = await request(app).post('/api/organisations/register').send(payload())
    const orgToken = reg.body.data.token
    const orgId    = reg.body.data.organisation.id

    const up = await request(app)
      .post('/api/organisations/documents')
      .set('Authorization', `Bearer ${orgToken}`)
      .field('type_document', 'licence')
      .attach('fichier', Buffer.from('%PDF-1.4 licence test'), { filename: 'licence.pdf', contentType: 'application/pdf' })
    expect(up.statusCode).toBe(201)
    expect(up.body.data.type_document).toBe('licence')

    const mine = await request(app)
      .get('/api/organisations/mes-documents')
      .set('Authorization', `Bearer ${orgToken}`)
    expect(mine.body.data.length).toBe(1)

    const vueAdmin = await request(app)
      .get(`/api/organisations/${orgId}/documents`)
      .set('Authorization', `Bearer ${adminToken}`)
    expect(vueAdmin.statusCode).toBe(200)
    expect(vueAdmin.body.data.length).toBe(1)
    expect(vueAdmin.body.data[0].nom_original).toBe('licence.pdf')
  })

  test('refuse un type de fichier non autorisé — 400', async () => {
    const reg = await request(app).post('/api/organisations/register').send(payload())
    const res = await request(app)
      .post('/api/organisations/documents')
      .set('Authorization', `Bearer ${reg.body.data.token}`)
      .field('type_document', 'licence')
      .attach('fichier', Buffer.from('texte'), { filename: 'note.txt', contentType: 'text/plain' })
    expect(res.statusCode).toBe(400)
  })
})