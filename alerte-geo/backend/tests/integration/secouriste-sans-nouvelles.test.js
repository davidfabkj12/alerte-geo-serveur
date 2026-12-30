const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

jest.mock('../../src/config/mqtt', () => ({
  connect: jest.fn(), publish: jest.fn().mockReturnValue(true),
  getClient: jest.fn(), disconnect: jest.fn()
}))

const {
  trouverSecouristePlusProche, trouverSecouristePlusProcheIndexe, relancerAlertesSansSecouriste
} = require('../../src/services/alerteService')
const { creerSecouriste } = require('../helpers/secouristeTest')

// Loin des autres jeux de test : seuls les secouristes créés ici sont à portée.
const LIEU    = { lat: -7.3, lng: 20.1 }
const ELOIGNE = { lat: -7.35, lng: 20.1 }
let n = 0

const vieillir = (sec, delai) => db.none(
  'UPDATE secouristes SET derniere_maj_pos = NOW() - $2::interval WHERE id = $1', [sec.secouristeId, delai])
const statutEnBase = async (sec) =>
  (await db.one('SELECT statut FROM secouristes WHERE id = $1', [sec.secouristeId])).statut
const envoyerPosition = (sec) => request(app).patch('/api/secouristes/position')
  .set('Authorization', `Bearer ${sec.token}`)
  .send({ latitude: LIEU.lat, longitude: LIEU.lng }).expect(200)

async function creerSos() {
  const compte = await request(app).post('/api/auth/register').send({
    nom: 'Citoyen', prenom: 'Nouvelles', role: 'citoyen', password: 'password123',
    telephone: `+2438${String(Date.now()).slice(-6)}${String(++n).padStart(2, '0')}`,
    email: `nouvelles.${Date.now()}.${n}@alerte.cd`
  }).expect(201)
  const res = await request(app).post('/api/alertes')
    .set('Authorization', `Bearer ${compte.body.data.token}`)
    .send({ type_incident: 'medical', latitude: LIEU.lat, longitude: LIEU.lng }).expect(201)
  return res.body.data.alerte.id
}

const sollicites = async (alerteId) => (await db.any(
  'SELECT secouriste_id FROM tentatives_attribution WHERE alerte_id = $1', [alerteId])).map(t => t.secouriste_id)

afterEach(() => db.none(`UPDATE secouristes SET statut = 'hors_service', position = NULL
  WHERE position IS NOT NULL AND ST_X(position::geometry) = $1`, [LIEU.lng]))

describe.each([
  ['sql', trouverSecouristePlusProcheIndexe],
  ['node', trouverSecouristePlusProche]
])('Secouriste sans nouvelles, stratégie %s', (_nom, trouver) => {
  const chercher = () => trouver(LIEU.lat, LIEU.lng, 'medical')

  test('le plus proche est ignoré après dix minutes, au profit du suivant', async () => {
    const proche = await creerSecouriste({ statut: 'en_service', position: LIEU })
    const suivant = await creerSecouriste({ statut: 'en_service', position: ELOIGNE })

    await vieillir(proche, '9 minutes')
    expect((await chercher()).id).toBe(proche.secouristeId)

    await vieillir(proche, '11 minutes')
    expect((await chercher()).id).toBe(suivant.secouristeId)
  })

  test('une position jamais datée ne rend pas disponible', async () => {
    const sec = await creerSecouriste({ statut: 'en_service', position: LIEU })
    await db.none('UPDATE secouristes SET derniere_maj_pos = NULL WHERE id = $1', [sec.secouristeId])
    expect(await chercher()).toBeNull()
  })
})

test('le statut ne change pas et une nouvelle position suffit à recevoir le SOS en attente', async () => {
  const sec = await creerSecouriste({ statut: 'en_service', position: LIEU })
  await vieillir(sec, '11 minutes')

  const alerteId = await creerSos()
  expect(await sollicites(alerteId)).toEqual([])
  expect(await statutEnBase(sec)).toBe('en_service')

  await envoyerPosition(sec)
  await db.none(`UPDATE alertes SET created_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [alerteId])
  await relancerAlertesSansSecouriste()
  expect(await sollicites(alerteId)).toEqual([sec.secouristeId])
})
