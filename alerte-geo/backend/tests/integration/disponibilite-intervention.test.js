const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

jest.mock('../../src/config/mqtt', () => ({
  connect: jest.fn(), publish: jest.fn().mockReturnValue(true),
  getClient: jest.fn(), disconnect: jest.fn()
}))

const { publish } = require('../../src/config/mqtt')
const { generateToken } = require('../../src/services/authService')
const { creerSecouriste, proposerA } = require('../helpers/secouristeTest')

// Loin des autres jeux de test : le secouriste créé ici est le seul à portée.
const LIEU = { lat: -5.9, lng: 22.4 }
let n = 0

async function creerCitoyen() {
  const res = await request(app).post('/api/auth/register').send({
    nom: 'Citoyen', prenom: 'Dispo', role: 'citoyen', password: 'password123',
    telephone: `+2438${String(Date.now()).slice(-6)}${String(++n).padStart(2, '0')}`,
    email: `dispo.${Date.now()}.${n}@alerte.cd`
  }).expect(201)
  return res.body.data.token
}

async function creerSos(decalage = 0) {
  const res = await request(app).post('/api/alertes')
    .set('Authorization', `Bearer ${await creerCitoyen()}`)
    .send({ type_incident: 'medical', latitude: LIEU.lat + decalage, longitude: LIEU.lng })
    .expect(201)
  return res.body.data.alerte.id
}

const auth = (sec) => ({ Authorization: `Bearer ${sec.token}` })
const changerStatut = (sec, statut) =>
  request(app).patch('/api/secouristes/statut').set(auth(sec)).send({ statut })
const accepter = (sec, id) =>
  request(app).patch(`/api/alertes/${id}/repondre`).set(auth(sec)).send({ decision: 'accepter' })
const avancer = (sec, id, statut) =>
  request(app).patch(`/api/alertes/${id}/statut`).set(auth(sec)).send({ statut })
const statutEnBase = async (sec) =>
  (await db.one('SELECT statut FROM secouristes WHERE id = $1', [sec.secouristeId])).statut

async function secouristeEnIntervention() {
  const sec = await creerSecouriste({ statut: 'en_service', position: LIEU })
  const alerteId = await creerSos()
  await accepter(sec, alerteId).expect(200)
  await avancer(sec, alerteId, 'en_cours').expect(200)
  return { sec, alerteId }
}

// Un secouriste d'un test précédent ne doit pas être choisi à la place du suivant.
afterEach(async () => {
  await db.none(`UPDATE secouristes SET statut = 'hors_service', position = NULL
                 WHERE position IS NOT NULL AND ST_Y(position::geometry) = $1`, [LIEU.lat])
  jest.clearAllMocks()
})

describe('Disponibilité demandée pendant une intervention', () => {

  test('« en service » garde en_intervention et n\'attire pas un second SOS', async () => {
    const { sec } = await secouristeEnIntervention()
    publish.mockClear()

    const res = await changerStatut(sec, 'en_service').expect(200)

    expect(res.body.data.statut).toBe('en_intervention')
    expect(await statutEnBase(sec)).toBe('en_intervention')
    expect(publish).toHaveBeenCalledWith(
      `secouristes/disponibilite/${sec.utilisateurId}`,
      expect.objectContaining({ statut: 'en_intervention' }), expect.any(Object)
    )

    const second = await creerSos(0.02)
    const proposees = await db.any(
      'SELECT id FROM tentatives_attribution WHERE alerte_id = $1 AND secouriste_id = $2', [second, sec.secouristeId]
    )
    expect(proposees).toHaveLength(0)
  })

  test('hors service reste possible, puis « en service » rend l\'intervention', async () => {
    const { sec } = await secouristeEnIntervention()

    expect((await changerStatut(sec, 'hors_service').expect(200)).body.data.statut).toBe('hors_service')
    expect((await changerStatut(sec, 'en_service').expect(200)).body.data.statut).toBe('en_intervention')
  })

  test('après la clôture, « en service » rend disponible', async () => {
    const { sec, alerteId } = await secouristeEnIntervention()
    await changerStatut(sec, 'hors_service').expect(200)
    await avancer(sec, alerteId, 'cloture').expect(200)

    expect((await changerStatut(sec, 'en_service').expect(200)).body.data.statut).toBe('en_service')
  })

  test('l\'organisation ne rend pas disponible un secouriste en intervention', async () => {
    const { sec } = await secouristeEnIntervention()
    const { utilisateur_id: orgId } = await db.one(
      'SELECT utilisateur_id FROM organisations WHERE id = $1', [sec.organisationId]
    )

    const res = await request(app)
      .patch(`/api/organisations/secouristes/${sec.secouristeId}`)
      .set('Authorization', `Bearer ${generateToken({ id: orgId, role: 'organisation' })}`)
      .send({ statut: 'en_service' })
      .expect(200)

    expect(res.body.data.statut).toBe('en_intervention')
  })

  test('une proposition obsolète ne transfère pas une alerte déjà rattachée', async () => {
    const { sec } = await secouristeEnIntervention()
    const autre = await creerSecouriste({ statut: 'hors_service', position: LIEU })
    const doublon = await creerSos()
    await proposerA(doublon, autre.secouristeId)
    await accepter(autre, doublon).expect(409)
    const alerte = await db.one('SELECT secouriste_id FROM alertes WHERE id=$1', [doublon])
    expect(alerte.secouriste_id).toBe(sec.secouristeId)
    expect(await statutEnBase(autre)).toBe('hors_service')
  })

  test('acceptation et « en service » simultanés — jamais disponible', async () => {
    for (let i = 0; i < 5; i++) {
      const sec = await creerSecouriste({ statut: 'hors_service', position: LIEU })
      // Espacer les incidents pour que le suivant ne soit pas rattaché
      // automatiquement au secouriste de l’itération précédente.
      const alerteId = await creerSos(i * 0.005)
      const alerte = await db.one('SELECT secouriste_id FROM alertes WHERE id=$1', [alerteId])
      expect(alerte.secouriste_id).toBeNull()
      await proposerA(alerteId, sec.secouristeId)

      const [reponse, statut] = await Promise.all([accepter(sec, alerteId), changerStatut(sec, 'en_service')])

      expect([reponse.statusCode, statut.statusCode]).toEqual([200, 200])
      expect(await statutEnBase(sec)).toBe('en_intervention')
    }
  })
})
