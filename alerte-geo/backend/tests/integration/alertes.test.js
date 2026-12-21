const request = require('supertest')
const app     = require('../../src/server')
const { db, pgp } = require('../../src/config/database')

// Mock MQTT pour ne pas avoir besoin du broker pendant les tests
jest.mock('../../src/config/mqtt', () => ({
  connect:    jest.fn(),
  publish:    jest.fn().mockReturnValue(true),
  getClient:  jest.fn(),
  disconnect: jest.fn()
}))

const { publish } = require('../../src/config/mqtt')
const { creerSecouriste, creerAdmin, proposerA } = require('../helpers/secouristeTest')

// Utilisateurs de test
const citoyenData = {
  nom: 'Test', prenom: 'Citoyen',
  telephone: '+243970222001',
  email: 'citoyen.alerte.test@alerte.cd',
  password: 'MotDePasse123', role: 'citoyen'
}
const secouristeData = {
  nom: 'Test', prenom: 'Secouriste',
  telephone: '+243970222002',
  email: 'secouriste.alerte.test@alerte.cd',
  password: 'MotDePasse456', role: 'secouriste'
}

const alerteValide = {
  type_incident: 'medical',
  latitude:      -11.6609,
  longitude:      27.4794,
  description:   'Urgence médicale — test'
}

let tokenCitoyen, tokenSecouriste, tokenAdmin
let citoyenId, secouristeId, secouristeProfilId

// ─────────────────────────────────────────────
// Nettoyage complet dans le bon ordre FK
// ─────────────────────────────────────────────
async function cleanupTestData() {
  await db.none(`
    DELETE FROM historique_incidents
    WHERE alerte_id IN (
      SELECT a.id FROM alertes a
      JOIN citoyens c ON c.id = a.citoyen_id
      JOIN utilisateurs u ON u.id = c.utilisateur_id
      WHERE u.email LIKE '%.alerte.test@%'
    )
  `)
  await db.none(`
    DELETE FROM notifications
    WHERE alerte_id IN (
      SELECT a.id FROM alertes a
      JOIN citoyens c ON c.id = a.citoyen_id
      JOIN utilisateurs u ON u.id = c.utilisateur_id
      WHERE u.email LIKE '%.alerte.test@%'
    )
  `)
  await db.none(`
    DELETE FROM alertes
    WHERE citoyen_id IN (
      SELECT c.id FROM citoyens c
      JOIN utilisateurs u ON u.id = c.utilisateur_id
      WHERE u.email LIKE '%.alerte.test@%'
    )
  `)
  await db.none(`
    DELETE FROM proches
    WHERE citoyen_id IN (
      SELECT c.id FROM citoyens c
      JOIN utilisateurs u ON u.id = c.utilisateur_id
      WHERE u.email LIKE '%.alerte.test@%'
    )
  `)
  await db.none(`
    DELETE FROM citoyens
    WHERE utilisateur_id IN (
      SELECT id FROM utilisateurs WHERE email LIKE '%.alerte.test@%'
    )
  `)
  await db.none(`
    DELETE FROM secouristes
    WHERE utilisateur_id IN (
      SELECT id FROM utilisateurs WHERE email LIKE '%.alerte.test@%'
    )
  `)
  await db.none(`DELETE FROM utilisateurs WHERE email LIKE '%.alerte.test@%'`)
}

// ─────────────────────────────────────────────
// Setup et teardown
// ─────────────────────────────────────────────
beforeAll(async () => {
  await cleanupTestData()

  // Créer citoyen
  const resCit = await request(app)
    .post('/api/auth/register')
    .send(citoyenData)

  if (!resCit.body.data) {
    throw new Error(`Échec création citoyen: ${JSON.stringify(resCit.body)}`)
  }
  tokenCitoyen = resCit.body.data.token
  citoyenId    = resCit.body.data.user.id

  // Créer secouriste via une organisation vérifiée (l'auto-inscription n'existe plus).
  // Position à Lubumbashi + en service → dispatchable pour les incidents médicaux.
  const sec = await creerSecouriste({
    statut: 'en_service',
    position: { lat: -11.6647, lng: 27.4794 }
  })
  tokenSecouriste    = sec.token
  secouristeId       = sec.utilisateurId
  secouristeProfilId = sec.secouristeId

  tokenAdmin = (await creerAdmin()).token
})

// Propose l'alerte au secouriste de test puis la lui fait accepter (flux réel
// /repondre) : depuis l'audit, seul le secouriste ASSIGNÉ peut changer le statut.
async function accepterParSecouriste(alerteId) {
  await proposerA(alerteId, secouristeProfilId)
  return request(app)
    .patch(`/api/alertes/${alerteId}/repondre`)
    .set('Authorization', `Bearer ${tokenSecouriste}`)
    .send({ decision: 'accepter' })
}

afterEach(async () => {
  await db.none(`
    DELETE FROM historique_incidents
    WHERE alerte_id IN (
      SELECT id FROM alertes WHERE description LIKE '%test%'
    )
  `)
  await db.none(`
    DELETE FROM notifications
    WHERE alerte_id IN (
      SELECT id FROM alertes WHERE description LIKE '%test%'
    )
  `)
  await db.none(`DELETE FROM alertes WHERE description LIKE '%test%'`)
  jest.clearAllMocks()
})

afterAll(async () => {
  await cleanupTestData()
})

// ─────────────────────────────────────────────
describe('POST /api/alertes', () => {

  test('citoyen crée une alerte valide — retourne 201', async () => {
    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide)

    expect(res.statusCode).toBe(201)
    expect(res.body.success).toBe(true)
    expect(res.body.data.alerte).toHaveProperty('id')
    expect(res.body.data.alerte.type_incident).toBe('medical')
    expect(res.body.data.alerte.latitude).toBe(-11.6609)
    expect(res.body.data.alerte.statut).toBe('en_attente')
  })

  test('MQTT publish est appelé lors de la création', async () => {
    await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide)

    expect(publish).toHaveBeenCalled()
    const [topic, , opts] = publish.mock.calls[0]
    expect(topic).toMatch(/^alertes\//)
    expect(opts.qos).toBe(2)
  })

  test('notifie le secouriste le plus proche sur son topic personnel', async () => {
    await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide)

    const topics = publish.mock.calls.map(c => c[0])
    expect(topics.some(t => /^notifications\/secouriste\//.test(t))).toBe(true)
  })

  test('refuse une 2e alerte tant qu\'une est déjà active — retourne 409', async () => {
    // 1re alerte → OK
    const r1 = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide)
    expect(r1.statusCode).toBe(201)

    // 2e alerte (même citoyen, encore active) → refusée
    const r2 = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send({ ...alerteValide, type_incident: 'incendie' })
    expect(r2.statusCode).toBe(409)
    expect(r2.body.success).toBe(false)
  })

  test('autorise une nouvelle alerte après annulation de la précédente — 201', async () => {
    const r1 = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide)
    const id = r1.body.data.alerte.id
    await request(app)
      .patch(`/api/alertes/${id}/annuler`)
      .set('Authorization', `Bearer ${tokenCitoyen}`)

    // L'ancienne est annulée → on peut en recréer une
    const r2 = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide)
    expect(r2.statusCode).toBe(201)
  })

  test('le dispatch respecte le domaine de l\'organisation', async () => {
    // Secouriste collé au lieu de l'alerte, mais dont l'org ne couvre QUE l'incendie.
    const incendie = await creerSecouriste({
      statut: 'en_service',
      position: { lat: alerteValide.latitude, lng: alerteValide.longitude },
      domaines: ['incendie']
    })

    // Alerte médicale → le secouriste « incendie » (pourtant le plus proche) est exclu.
    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide) // type_incident = medical

    expect(res.statusCode).toBe(201)
    const assigne = res.body.data.secouriste
    if (assigne) expect(assigne.id).not.toBe(incendie.secouristeId)
  })

  test('rejette une latitude invalide — retourne 400', async () => {
    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send({ ...alerteValide, latitude: 999 })

    expect(res.statusCode).toBe(400)
    expect(res.body.errors[0].field).toBe('latitude')
  })

  test('rejette un type_incident inconnu — retourne 400', async () => {
    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send({ ...alerteValide, type_incident: 'inconnu' })

    expect(res.statusCode).toBe(400)
  })

  test('refuse un secouriste de créer une alerte — retourne 403', async () => {
    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenSecouriste}`)
      .send(alerteValide)

    expect(res.statusCode).toBe(403)
  })

  test('refuse sans token — retourne 401', async () => {
    const res = await request(app)
      .post('/api/alertes')
      .send(alerteValide)

    expect(res.statusCode).toBe(401)
  })

})

// ─────────────────────────────────────────────
describe('GET /api/alertes', () => {

  test('admin liste les alertes — retourne 200', async () => {
    // Créer une alerte d'abord
    await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide)

    const res = await request(app)
      .get('/api/alertes')
      .set('Authorization', `Bearer ${tokenAdmin}`)

    expect(res.statusCode).toBe(200)
    expect(res.body.success).toBe(true)
    expect(Array.isArray(res.body.data)).toBe(true)
  })

  test('secouriste ne peut plus lister toutes les alertes — retourne 403', async () => {
    const res = await request(app)
      .get('/api/alertes')
      .set('Authorization', `Bearer ${tokenSecouriste}`)

    expect(res.statusCode).toBe(403)
  })

  test('citoyen ne peut pas lister les alertes — retourne 403', async () => {
    const res = await request(app)
      .get('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)

    expect(res.statusCode).toBe(403)
  })

})

// ─────────────────────────────────────────────
describe('GET /api/alertes/mes-alertes', () => {

  test('le citoyen retrouve sa propre alerte (régression : jointure citoyens)', async () => {
    // Le citoyen crée une alerte
    await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide)

    const res = await request(app)
      .get('/api/alertes/mes-alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)

    expect(res.statusCode).toBe(200)
    expect(res.body.success).toBe(true)
    expect(Array.isArray(res.body.data)).toBe(true)
    expect(res.body.data.length).toBeGreaterThan(0)
    expect(res.body.data[0].type_incident).toBe('medical')
  })

  test('inclut le secouriste assigné une fois l\'alerte prise en charge', async () => {
    const r1 = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide)
    const id = r1.body.data.alerte.id

    // Avant prise en charge : pas de secouriste
    let res = await request(app)
      .get('/api/alertes/mes-alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
    expect(res.body.data.find(a => a.id === id).secouriste).toBeNull()

    // Le secouriste accepte puis prend en charge
    await accepterParSecouriste(id)
    await request(app)
      .patch(`/api/alertes/${id}/statut`)
      .set('Authorization', `Bearer ${tokenSecouriste}`)
      .send({ statut: 'en_cours' })

    // Après : l'objet secouriste est présent (pour la reprise de suivi côté app)
    res = await request(app)
      .get('/api/alertes/mes-alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
    const alerte = res.body.data.find(a => a.id === id)
    expect(alerte.secouriste).not.toBeNull()
    expect(alerte.secouriste).toHaveProperty('id')
    expect(alerte.secouriste).toHaveProperty('telephone')
    expect(alerte.secouriste).toHaveProperty('organisation')
  })

})

// ─────────────────────────────────────────────
describe('PATCH /api/alertes/:id/statut', () => {

  let alerteId

  beforeEach(async () => {
    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide)

    alerteId = res.body.data?.alerte?.id
    await accepterParSecouriste(alerteId)
  })

  test('secouriste met à jour le statut en en_cours — retourne 200', async () => {
    const res = await request(app)
      .patch(`/api/alertes/${alerteId}/statut`)
      .set('Authorization', `Bearer ${tokenSecouriste}`)
      .send({ statut: 'en_cours' })

    expect(res.statusCode).toBe(200)
    expect(res.body.data.statut).toBe('en_cours')
    expect(publish).toHaveBeenCalledWith(
      expect.stringMatching(/^notifications\/citoyen\//),
      expect.any(Object),
      expect.objectContaining({ qos: 1 })
    )
  })

  test('clôture une alerte et historise dans PostGIS', async () => {
    // Passer d'abord en_cours
    await request(app)
      .patch(`/api/alertes/${alerteId}/statut`)
      .set('Authorization', `Bearer ${tokenSecouriste}`)
      .send({ statut: 'en_cours' })

    // Puis clôturer
    const res = await request(app)
      .patch(`/api/alertes/${alerteId}/statut`)
      .set('Authorization', `Bearer ${tokenSecouriste}`)
      .send({ statut: 'cloture' })

    expect(res.statusCode).toBe(200)
    expect(res.body.data.statut).toBe('cloture')

    // Vérifier l'historisation en base
    const hist = await db.oneOrNone(
      'SELECT * FROM historique_incidents WHERE alerte_id = $1',
      [alerteId]
    )
    expect(hist).not.toBeNull()
    expect(hist.type_incident).toBe('medical')
  })

  test('rejette un statut invalide — retourne 400', async () => {
    const res = await request(app)
      .patch(`/api/alertes/${alerteId}/statut`)
      .set('Authorization', `Bearer ${tokenSecouriste}`)
      .send({ statut: 'statut_inexistant' })

    expect(res.statusCode).toBe(400)
  })

  test('rejette un UUID invalide — retourne 400', async () => {
    const res = await request(app)
      .patch('/api/alertes/pas-un-uuid/statut')
      .set('Authorization', `Bearer ${tokenSecouriste}`)
      .send({ statut: 'en_cours' })

    expect(res.statusCode).toBe(400)
  })

  test('citoyen ne peut pas modifier le statut — retourne 403', async () => {
    const res = await request(app)
      .patch(`/api/alertes/${alerteId}/statut`)
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send({ statut: 'en_cours' })

    expect(res.statusCode).toBe(403)
  })

})

describe('PATCH /api/alertes/:id/annuler', () => {

  // Crée une alerte fraîche pour chaque test (afterEach supprime les alertes de test)
  async function creerAlerte() {
    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${tokenCitoyen}`)
      .send(alerteValide)
    return res.body.data.alerte.id
  }

  test('le citoyen annule sa propre alerte — 200 et statut annulee', async () => {
    const id = await creerAlerte()
    const res = await request(app)
      .patch(`/api/alertes/${id}/annuler`)
      .set('Authorization', `Bearer ${tokenCitoyen}`)

    expect(res.statusCode).toBe(200)
    expect(res.body.data.statut).toBe('annulee')
  })

  async function statutSecouriste() {
    const sec = await db.one('SELECT statut FROM secouristes WHERE id = $1', [secouristeProfilId])
    return sec.statut
  }

  test('annulation entre acceptation et démarrage : le secouriste redevient disponible', async () => {
    const id = await creerAlerte()
    expect((await accepterParSecouriste(id)).statusCode).toBe(200)
    expect(await statutSecouriste()).toBe('en_intervention')

    await request(app).patch(`/api/alertes/${id}/annuler`)
      .set('Authorization', `Bearer ${tokenCitoyen}`).expect(200)
    await request(app).patch(`/api/alertes/${id}/statut`)
      .set('Authorization', `Bearer ${tokenSecouriste}`)
      .send({ statut: 'en_cours' }).expect(409)
    expect(await statutSecouriste()).toBe('en_service')
  })

  async function creerAlertesLiees(numero) {
    const id = await creerAlerte()
    expect((await accepterParSecouriste(id)).statusCode).toBe(200)
    const autre = await request(app).post('/api/auth/register')
      .send({ ...citoyenData, email: `autre${numero}.alerte.test@example.org`, telephone: `+24397022200${numero}` })
      .expect(201)
    const liee = await request(app).post('/api/alertes')
      .set('Authorization', `Bearer ${autre.body.data.token}`)
      .send(alerteValide).expect(201)
    expect(liee.body.data.secouriste.id).toBe(secouristeProfilId)
    return { id, idLiee: liee.body.data.alerte.id, tokenAutre: autre.body.data.token }
  }

  test('annulation avec une autre alerte active : le secouriste reste en intervention', async () => {
    const { id } = await creerAlertesLiees(3)
    await request(app).patch(`/api/alertes/${id}/annuler`)
      .set('Authorization', `Bearer ${tokenCitoyen}`).expect(200)
    expect(await statutSecouriste()).toBe('en_intervention')
  })

  test('annulations simultanées des deux alertes liées : le secouriste redevient disponible', async () => {
    const { id, idLiee, tokenAutre } = await creerAlertesLiees(4)
    await Promise.all([
      request(app).patch(`/api/alertes/${id}/annuler`)
        .set('Authorization', `Bearer ${tokenCitoyen}`).expect(200),
      request(app).patch(`/api/alertes/${idLiee}/annuler`)
        .set('Authorization', `Bearer ${tokenAutre}`).expect(200)
    ])
    expect(await statutSecouriste()).toBe('en_service')
  })

  test('annuler une alerte déjà annulée — 409', async () => {
    const id = await creerAlerte()
    await request(app).patch(`/api/alertes/${id}/annuler`)
      .set('Authorization', `Bearer ${tokenCitoyen}`)
    const res = await request(app).patch(`/api/alertes/${id}/annuler`)
      .set('Authorization', `Bearer ${tokenCitoyen}`)

    expect(res.statusCode).toBe(409)
  })

  test('annuler une alerte déjà prise en charge (en_cours) — 409', async () => {
    const id = await creerAlerte()
    // Le secouriste accepte puis prend l'alerte en charge.
    await accepterParSecouriste(id)
    await request(app).patch(`/api/alertes/${id}/statut`)
      .set('Authorization', `Bearer ${tokenSecouriste}`)
      .send({ statut: 'en_cours' })
    // Le citoyen ne peut plus l'annuler depuis l'app.
    const res = await request(app).patch(`/api/alertes/${id}/annuler`)
      .set('Authorization', `Bearer ${tokenCitoyen}`)

    expect(res.statusCode).toBe(409)
  })

  test('un secouriste ne peut pas utiliser la route citoyen — 403', async () => {
    const id = await creerAlerte()
    const res = await request(app)
      .patch(`/api/alertes/${id}/annuler`)
      .set('Authorization', `Bearer ${tokenSecouriste}`)

    expect(res.statusCode).toBe(403)
  })

  test('alerte inexistante — 404', async () => {
    const res = await request(app)
      .patch('/api/alertes/00000000-0000-0000-0000-000000000000/annuler')
      .set('Authorization', `Bearer ${tokenCitoyen}`)

    expect(res.statusCode).toBe(404)
  })

})