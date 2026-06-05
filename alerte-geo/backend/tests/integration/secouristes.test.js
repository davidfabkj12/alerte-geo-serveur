const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

jest.mock('../../src/config/mqtt', () => ({
  connect: jest.fn(), publish: jest.fn().mockReturnValue(true),
  getClient: jest.fn(), disconnect: jest.fn()
}))

const { publish } = require('../../src/config/mqtt')
const { creerSecouriste } = require('../helpers/secouristeTest')

let tokenSec, secUserId

async function cleanup() {
  await db.none(`
    DELETE FROM secouristes WHERE utilisateur_id IN
      (SELECT id FROM utilisateurs WHERE email LIKE '%sec.test@alerte.cd');
    DELETE FROM utilisateurs WHERE email LIKE '%sec.test@alerte.cd';
  `)
}

beforeAll(async () => {
  await cleanup()
  // Secouriste vérifié rattaché à une organisation (auto-inscription supprimée).
  const sec = await creerSecouriste({ statut: 'hors_service' })
  tokenSec  = sec.token
  secUserId = sec.utilisateurId
})

afterAll(async () => {
  await cleanup()
})

afterEach(() => jest.clearAllMocks())

describe('PATCH /api/secouristes/statut', () => {

  test('passe en service — retourne 200', async () => {
    const res = await request(app)
      .patch('/api/secouristes/statut')
      .set('Authorization', `Bearer ${tokenSec}`)
      .send({ statut: 'en_service' })

    expect(res.statusCode).toBe(200)
    expect(res.body.data.statut).toBe('en_service')
    expect(publish).toHaveBeenCalledWith(
      expect.stringMatching(/^secouristes\/disponibilite\//),
      expect.any(Object),
      expect.objectContaining({ qos: 1 })
    )
  })

  test('rejette un statut invalide — retourne 400', async () => {
    const res = await request(app)
      .patch('/api/secouristes/statut')
      .set('Authorization', `Bearer ${tokenSec}`)
      .send({ statut: 'invalide' })

    expect(res.statusCode).toBe(400)
  })

  test('refuse sans token — retourne 401', async () => {
    const res = await request(app)
      .patch('/api/secouristes/statut')
      .send({ statut: 'en_service' })
    expect(res.statusCode).toBe(401)
  })
})

describe('PATCH /api/secouristes/position', () => {

  test('met à jour la position — retourne 200', async () => {
    const res = await request(app)
      .patch('/api/secouristes/position')
      .set('Authorization', `Bearer ${tokenSec}`)
      .send({ latitude: -11.6609, longitude: 27.4794 })

    expect(res.statusCode).toBe(200)
    expect(res.body.data.latitude).toBe(-11.6609)
    expect(publish).toHaveBeenCalledWith(
      expect.stringMatching(/^secouristes\/position\//),
      expect.any(Object),
      expect.objectContaining({ qos: 0 })
    )
  })

  test('rejette une latitude invalide — retourne 400', async () => {
    const res = await request(app)
      .patch('/api/secouristes/position')
      .set('Authorization', `Bearer ${tokenSec}`)
      .send({ latitude: 999, longitude: 27.4794 })
    expect(res.statusCode).toBe(400)
  })
})

describe('GET /api/secouristes/proches', () => {

  test('retourne les secouristes en service à proximité', async () => {
    // Passer en service avec une position
    await request(app).patch('/api/secouristes/statut')
      .set('Authorization', `Bearer ${tokenSec}`)
      .send({ statut: 'en_service' })
    await request(app).patch('/api/secouristes/position')
      .set('Authorization', `Bearer ${tokenSec}`)
      .send({ latitude: -11.6609, longitude: 27.4794 })

    const res = await request(app)
      .get('/api/secouristes/proches')
      .set('Authorization', `Bearer ${tokenSec}`)
      .query({ latitude: -11.6609, longitude: 27.4794, rayon: 50000 })

    expect(res.statusCode).toBe(200)
    expect(Array.isArray(res.body.data)).toBe(true)
  })

  test('retourne 400 sans coordonnées', async () => {
    const res = await request(app)
      .get('/api/secouristes/proches')
      .set('Authorization', `Bearer ${tokenSec}`)
    expect(res.statusCode).toBe(400)
  })
})