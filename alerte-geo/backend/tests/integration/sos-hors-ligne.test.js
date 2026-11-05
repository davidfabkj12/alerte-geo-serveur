/**
 * SOS envoyé hors ligne puis rejoué par l'app citoyen (fiabilité terrain) : une
 * même alerte, identifiée par sa clé client, n'est jamais créée ni dispatchée deux
 * fois, même si la réponse à la première tentative s'est perdue.
 */
const request = require('supertest')
const crypto  = require('crypto')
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

// Zone isolée, avec son propre secouriste : le dispatch est observable.
const ZONE = { lat: 2.40, lng: 23.60 }

let n = 0
function uid() { n++; return `${Date.now()}${n}` }

async function creerCitoyen() {
  const k = uid()
  const u = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Cit', 'HorsLigne', $1, $2, 'x', 'citoyen') RETURNING id`,
    [`+243960${k.slice(-7)}`, `cit.horsligne.${k}@alerte.cd`]
  )
  await db.none('INSERT INTO citoyens (utilisateur_id) VALUES ($1)', [u.id])
  return { utilisateurId: u.id, token: generateToken({ id: u.id, role: 'citoyen' }) }
}

function sos(token, extra = {}) {
  return request(app)
    .post('/api/alertes')
    .set('Authorization', `Bearer ${token}`)
    .send({ type_incident: 'medical', latitude: ZONE.lat, longitude: ZONE.lng, description: 'hors-ligne', ...extra })
}

function nbPropositions() {
  return publish.mock.calls.filter(([, charge]) => charge && charge.type === 'nouvelle_alerte').length
}

beforeAll(async () => {
  await creerSecouriste({ statut: 'en_service', position: { lat: ZONE.lat + 0.01, lng: ZONE.lng } })
})

afterAll(async () => {
  await db.none(`DELETE FROM alertes WHERE description = 'hors-ligne'`)
  await db.none(`UPDATE secouristes SET statut = 'hors_service' WHERE ST_Y(position::geometry) BETWEEN 2 AND 3`)
  await db.none(`DELETE FROM utilisateurs WHERE email LIKE 'cit.horsligne.%'`)
})

describe('SOS rejouable (clé client)', () => {

  test('la même clé envoyée deux fois : une seule alerte, un seul dispatch, 201 puis 200', async () => {
    const cit = await creerCitoyen()
    const cle = crypto.randomUUID()
    publish.mockClear()

    const premiere = await sos(cit.token, { cle_client: cle })
    const rejeu    = await sos(cit.token, { cle_client: cle })

    expect(premiere.status).toBe(201)
    expect(rejeu.status).toBe(200)
    expect(rejeu.body.data.rejouee).toBe(true)
    expect(rejeu.body.data.alerte.id).toBe(premiere.body.data.alerte.id)
    expect(nbPropositions()).toBe(1)
  })

  test('trois tentatives simultanées du même SOS : une seule alerte créée, aucune erreur', async () => {
    const cit = await creerCitoyen()
    const cle = crypto.randomUUID()

    const reponses = await Promise.all([sos(cit.token, { cle_client: cle }), sos(cit.token, { cle_client: cle }), sos(cit.token, { cle_client: cle })])
    expect(reponses.map(r => r.status).sort()).toEqual([200, 200, 201])
    expect(new Set(reponses.map(r => r.body.data.alerte.id)).size).toBe(1)
  })

  test('une autre clé pendant qu\'une alerte est active : toujours 409', async () => {
    const cit = await creerCitoyen()
    expect((await sos(cit.token, { cle_client: crypto.randomUUID() })).status).toBe(201)
    expect((await sos(cit.token, { cle_client: crypto.randomUUID() })).status).toBe(409)
  })

  test('heure du SOS sur le téléphone : conservée si plausible, ignorée sinon', async () => {
    const citA = await creerCitoyen()
    const ilYaDixMinutes = new Date(Date.now() - 10 * 60 * 1000).toISOString()
    const a = await sos(citA.token, { cle_client: crypto.randomUUID(), declenchee_at: ilYaDixMinutes })
    const ligneA = await db.one('SELECT declenchee_at FROM alertes WHERE id = $1', [a.body.data.alerte.id])
    expect(new Date(ligneA.declenchee_at).toISOString()).toBe(ilYaDixMinutes)

    const citB = await creerCitoyen()
    const demain = new Date(Date.now() + 24 * 3600 * 1000).toISOString()
    const b = await sos(citB.token, { cle_client: crypto.randomUUID(), declenchee_at: demain })
    const ligneB = await db.one('SELECT declenchee_at FROM alertes WHERE id = $1', [b.body.data.alerte.id])
    expect(ligneB.declenchee_at).toBeNull()
  })

  test('clé invalide : 400', async () => {
    const cit = await creerCitoyen()
    expect((await sos(cit.token, { cle_client: 'pas-un-uuid' })).status).toBe(400)
  })
})
