const path = require('path')
const os   = require('os')
// Stocker les pièces dans un dossier temporaire pendant les tests (avant require app)
process.env.UPLOAD_DIR = path.join(os.tmpdir(), 'alerte-uploads-test')

const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')
const { generateToken } = require('../../src/services/authService')

jest.mock('../../src/config/mqtt', () => ({
  connect: jest.fn(), publish: jest.fn().mockReturnValue(true),
  getClient: jest.fn(), disconnect: jest.fn()
}))

const { creerSecouriste } = require('../helpers/secouristeTest')

let tokenSec, secUserId, secId, adminToken

async function cleanup() {
  // Supprimer d'abord les secouristes (retire la réf. verifie_par vers l'admin)
  await db.none(`
    DELETE FROM secouristes WHERE utilisateur_id IN
      (SELECT id FROM utilisateurs WHERE email LIKE '%verif.flow.%@alerte.cd');
  `)
  await db.none(`DELETE FROM utilisateurs WHERE email LIKE '%verif.flow.%@alerte.cd';`)
}

beforeAll(async () => {
  await cleanup()

  // Secouriste « en attente » rattaché à une org (auto-inscription supprimée).
  // On teste ici le flux de certification individuelle (encore présent, vestige).
  const sec = await creerSecouriste({ verification: 'en_attente' })
  tokenSec  = sec.token
  secUserId = sec.utilisateurId
  secId     = sec.secouristeId

  // Admin créé directement en base + token signé
  const admin = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Admin', 'Verif', '+243970444900', 'verif.flow.admin@alerte.cd', 'x', 'admin')
     RETURNING id`
  )
  adminToken = generateToken({ id: admin.id, role: 'admin' })
})

afterAll(async () => { await cleanup() })

describe('Certification des secouristes privés', () => {

  test('un secouriste non vérifié ne peut pas passer en service — 403', async () => {
    const res = await request(app)
      .patch('/api/secouristes/statut')
      .set('Authorization', `Bearer ${tokenSec}`)
      .send({ statut: 'en_service' })

    expect(res.statusCode).toBe(403)
    expect(res.body.message).toMatch(/non vérifié/i)
  })

  test('un secouriste non vérifié ne peut pas publier sa position — 403', async () => {
    const res = await request(app)
      .patch('/api/secouristes/position')
      .set('Authorization', `Bearer ${tokenSec}`)
      .send({ latitude: -11.66, longitude: 27.48 })

    expect(res.statusCode).toBe(403)
  })

  test('le secouriste téléverse une pièce justificative (PDF) — 201', async () => {
    const res = await request(app)
      .post('/api/secouristes/documents')
      .set('Authorization', `Bearer ${tokenSec}`)
      .field('type_document', 'piece_identite')
      .attach('fichier', Buffer.from('%PDF-1.4 contenu de test'),
        { filename: 'piece.pdf', contentType: 'application/pdf' })

    expect(res.statusCode).toBe(201)
    expect(res.body.data.type_document).toBe('piece_identite')
  })

  test('refuse un type de fichier non autorisé — 400', async () => {
    const res = await request(app)
      .post('/api/secouristes/documents')
      .set('Authorization', `Bearer ${tokenSec}`)
      .field('type_document', 'autre')
      .attach('fichier', Buffer.from('echo hack'),
        { filename: 'script.sh', contentType: 'application/x-sh' })

    expect(res.statusCode).toBe(400)
  })

  test('le secouriste consulte son statut de vérification', async () => {
    const res = await request(app)
      .get('/api/secouristes/me/verification')
      .set('Authorization', `Bearer ${tokenSec}`)

    expect(res.statusCode).toBe(200)
    expect(res.body.data.statut_verification).toBe('en_attente')
    expect(res.body.data.type_secouriste).toBe('prive')
    expect(res.body.data.documents.length).toBeGreaterThan(0)
  })

  test('l\'admin voit la demande en attente', async () => {
    const res = await request(app)
      .get('/api/secouristes/verifications')
      .set('Authorization', `Bearer ${adminToken}`)

    expect(res.statusCode).toBe(200)
    const demande = res.body.data.find(d => d.id === secId)
    expect(demande).toBeDefined()
    expect(demande.nb_documents).toBeGreaterThan(0)
  })

  test('un non-admin ne peut pas certifier — 403', async () => {
    const res = await request(app)
      .patch(`/api/secouristes/${secId}/verification`)
      .set('Authorization', `Bearer ${tokenSec}`)
      .send({ decision: 'verifie' })

    expect(res.statusCode).toBe(403)
  })

  test('l\'admin certifie le secouriste — 200', async () => {
    const res = await request(app)
      .patch(`/api/secouristes/${secId}/verification`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'verifie' })

    expect(res.statusCode).toBe(200)
    expect(res.body.data.statut_verification).toBe('verifie')
  })

  test('après certification, le secouriste peut passer en service — 200', async () => {
    const res = await request(app)
      .patch('/api/secouristes/statut')
      .set('Authorization', `Bearer ${tokenSec}`)
      .send({ statut: 'en_service' })

    expect(res.statusCode).toBe(200)
    expect(res.body.data.statut).toBe('en_service')
  })

  test('l\'admin peut lister les pièces du secouriste', async () => {
    const res = await request(app)
      .get(`/api/secouristes/${secId}/documents`)
      .set('Authorization', `Bearer ${adminToken}`)

    expect(res.statusCode).toBe(200)
    expect(Array.isArray(res.body.data)).toBe(true)
    expect(res.body.data.length).toBeGreaterThan(0)
  })

})
