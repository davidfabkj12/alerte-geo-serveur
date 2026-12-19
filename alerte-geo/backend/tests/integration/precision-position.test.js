/**
 * Précision et heure de la position envoyées avec le SOS (migration 014). Une
 * position approximative ou ancienne est acceptée : le secouriste la reçoit avec
 * sa précision et son heure, pour savoir qu'il doit appeler la victime. Une
 * application plus ancienne, qui ne les envoie pas, fonctionne comme avant.
 */
const request = require('supertest')
const app     = require('../../src/server')

jest.mock('../../src/config/mqtt', () => ({
  connect:    jest.fn(),
  publish:    jest.fn().mockReturnValue(true),
  getClient:  jest.fn(),
  disconnect: jest.fn()
}))

const { publish } = require('../../src/config/mqtt')
const { db } = require('../../src/config/database')
const { generateToken } = require('../../src/services/authService')
const { creerSecouriste } = require('../helpers/secouristeTest')

// Zone isolée, avec son propre secouriste : la proposition est observable.
const ZONE = { lat: 2.70, lng: 23.90 }

let n = 0
function uid() { n++; return `${Date.now()}${n}` }

async function creerCitoyen() {
  const k = uid()
  const u = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Cit', 'Precision', $1, $2, 'x', 'citoyen') RETURNING id`,
    [`+243961${k.slice(-7)}`, `cit.precision.${k}@alerte.cd`]
  )
  await db.none('INSERT INTO citoyens (utilisateur_id) VALUES ($1)', [u.id])
  return generateToken({ id: u.id, role: 'citoyen' })
}

function sos(token, extra = {}) {
  return request(app)
    .post('/api/alertes')
    .set('Authorization', `Bearer ${token}`)
    .send({ type_incident: 'medical', latitude: ZONE.lat, longitude: ZONE.lng, description: 'precision', ...extra })
}

function propositionPubliee(alerteId) {
  const appel = publish.mock.calls.find(([, charge]) =>
    charge && charge.type === 'nouvelle_alerte' && charge.alerte_id === alerteId)
  return appel && appel[1]
}

let secouriste

beforeAll(async () => {
  secouriste = await creerSecouriste({ statut: 'en_service', position: { lat: ZONE.lat + 0.01, lng: ZONE.lng } })
})

afterAll(async () => {
  await db.none(`DELETE FROM tentatives_attribution WHERE alerte_id IN (SELECT id FROM alertes WHERE description = 'precision')`)
  await db.none(`DELETE FROM alertes WHERE description = 'precision'`)
  await db.none(`UPDATE secouristes SET statut = 'hors_service' WHERE ST_Y(position::geometry) BETWEEN 2.6 AND 2.8`)
  await db.none(`DELETE FROM utilisateurs WHERE email LIKE 'cit.precision.%'`)
})

afterEach(async () => {
  // Une seule alerte active par citoyen et par zone : on clôt chaque SOS du test.
  await db.none(`UPDATE alertes SET statut = 'annulee' WHERE description = 'precision' AND statut <> 'annulee'`)
})

describe('Précision et heure de la position du SOS', () => {

  test('position approximative et ancienne : enregistrée, renvoyée et transmise au secouriste', async () => {
    const ilYaHuitMinutes = new Date(Date.now() - 8 * 60 * 1000).toISOString()
    publish.mockClear()

    const res = await sos(await creerCitoyen(), { precision_m: 1200, position_at: ilYaHuitMinutes })

    expect(res.status).toBe(201)
    const alerte = res.body.data.alerte
    expect(alerte.precision_m).toBe(1200)
    expect(new Date(alerte.position_at).toISOString()).toBe(ilYaHuitMinutes)

    const proposition = propositionPubliee(alerte.id)
    expect(proposition).toBeDefined()
    expect(proposition.precision_m).toBe(1200)
    expect(new Date(proposition.position_at).toISOString()).toBe(ilYaHuitMinutes)

    const liste = await request(app)
      .get('/api/secouristes/mes-propositions')
      .set('Authorization', `Bearer ${secouriste.token}`)
    expect(liste.status).toBe(200)
    const vue = liste.body.data.find(p => p.alerte_id === alerte.id)
    expect(vue.precision_m).toBe(1200)
    expect(new Date(vue.position_at).toISOString()).toBe(ilYaHuitMinutes)
  })

  test('sans précision ni heure (application antérieure) : 201 et valeurs nulles', async () => {
    const res = await sos(await creerCitoyen())

    expect(res.status).toBe(201)
    expect(res.body.data.alerte.precision_m).toBeNull()
    expect(res.body.data.alerte.position_at).toBeNull()
  })

  test('heure de position invraisemblable (dans deux jours) : ignorée, alerte créée', async () => {
    const dansDeuxJours = new Date(Date.now() + 48 * 3600 * 1000).toISOString()
    const res = await sos(await creerCitoyen(), { precision_m: 8, position_at: dansDeuxJours })

    expect(res.status).toBe(201)
    expect(res.body.data.alerte.precision_m).toBe(8)
    expect(res.body.data.alerte.position_at).toBeNull()
  })

  test.each([
    ['précision négative',        { precision_m: -1 }],
    ['précision au-delà de 100 km', { precision_m: 100001 }],
    ['précision non numérique',   { precision_m: 'loin' }],
    ['heure de position invalide', { position_at: 'hier' }]
  ])('%s : 400, aucune alerte créée', async (_cas, champs) => {
    const token = await creerCitoyen()
    const avant = await db.one(`SELECT COUNT(*)::int AS n FROM alertes WHERE description = 'precision'`)

    const res = await sos(token, champs)

    expect(res.status).toBe(400)
    const apres = await db.one(`SELECT COUNT(*)::int AS n FROM alertes WHERE description = 'precision'`)
    expect(apres.n).toBe(avant.n)
  })
})
