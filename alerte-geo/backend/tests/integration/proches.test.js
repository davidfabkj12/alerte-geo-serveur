const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

// Mock MQTT — pas besoin du broker pendant les tests
jest.mock('../../src/config/mqtt', () => ({
  connect:    jest.fn(),
  publish:    jest.fn().mockReturnValue(true),
  getClient:  jest.fn(),
  disconnect: jest.fn()
}))

// Deux citoyens : A invite B
const citoyenA = {
  nom: 'Test', prenom: 'CitoyenA',
  telephone: '+243970333001',
  email: 'citoyenA.proches.test@alerte.cd',
  password: 'MotDePasse123', role: 'citoyen'
}
const citoyenB = {
  nom: 'Test', prenom: 'CitoyenB',
  telephone: '+243970333002',
  email: 'citoyenB.proches.test@alerte.cd',
  password: 'MotDePasse456', role: 'citoyen'
}

let tokenA, tokenB, idA, idB

async function cleanupTestData() {
  await db.none(`
    DELETE FROM proches
    WHERE citoyen_id IN (
      SELECT c.id FROM citoyens c
      JOIN utilisateurs u ON u.id = c.utilisateur_id
      WHERE u.email LIKE '%.proches.test@%'
    )
    OR proche_utilisateur_id IN (
      SELECT id FROM utilisateurs WHERE email LIKE '%.proches.test@%'
    )
  `)
  await db.none(`
    DELETE FROM notifications
    WHERE destinataire_id IN (
      SELECT id FROM utilisateurs WHERE email LIKE '%.proches.test@%'
    )
  `)
  await db.none(`
    DELETE FROM citoyens
    WHERE utilisateur_id IN (
      SELECT id FROM utilisateurs WHERE email LIKE '%.proches.test@%'
    )
  `)
  await db.none(`DELETE FROM utilisateurs WHERE email LIKE '%.proches.test@%'`)
}

beforeAll(async () => {
  await cleanupTestData()

  const resA = await request(app).post('/api/auth/register').send(citoyenA)
  if (!resA.body.data) throw new Error(`Échec création A: ${JSON.stringify(resA.body)}`)
  tokenA = resA.body.data.token
  idA    = resA.body.data.user.id

  const resB = await request(app).post('/api/auth/register').send(citoyenB)
  if (!resB.body.data) throw new Error(`Échec création B: ${JSON.stringify(resB.body)}`)
  tokenB = resB.body.data.token
  idB    = resB.body.data.user.id
})

// Repartir d'un réseau vide avant chaque test
afterEach(async () => {
  await db.none(`
    DELETE FROM proches
    WHERE proche_utilisateur_id IN (
      SELECT id FROM utilisateurs WHERE email LIKE '%.proches.test@%'
    )
  `)
})

afterAll(async () => {
  await cleanupTestData()
})

describe('POST /api/proches', () => {
  test('citoyen invite un proche par email — 201', async () => {
    const res = await request(app)
      .post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ email: citoyenB.email })

    expect(res.statusCode).toBe(201)
    expect(res.body.success).toBe(true)
    expect(res.body.data.statut_invitation).toBe('invite')
    expect(res.body.data.email.toLowerCase()).toBe(citoyenB.email.toLowerCase())
  })

  test('email inconnu — 404', async () => {
    const res = await request(app)
      .post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ email: 'inconnu@alerte.cd' })
    expect(res.statusCode).toBe(404)
    expect(res.body.success).toBe(false)
  })

  test("s'inviter soi-même — 400", async () => {
    const res = await request(app)
      .post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ email: citoyenA.email })
    expect(res.statusCode).toBe(400)
  })

  test('doublon — 409', async () => {
    await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ email: citoyenB.email })
    const res = await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ email: citoyenB.email })
    expect(res.statusCode).toBe(409)
  })

  test('email invalide — 400', async () => {
    const res = await request(app)
      .post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ email: 'pas-un-email' })
    expect(res.statusCode).toBe(400)
  })

  test('sans token — 401', async () => {
    const res = await request(app).post('/api/proches').send({ email: citoyenB.email })
    expect(res.statusCode).toBe(401)
  })
})

describe('GET /api/proches', () => {
  test('liste le réseau du citoyen', async () => {
    await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ email: citoyenB.email })

    const res = await request(app).get('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`)
    expect(res.statusCode).toBe(200)
    expect(Array.isArray(res.body.data)).toBe(true)
    expect(res.body.data.length).toBe(1)
    expect(res.body.data[0].prenom).toBe('CitoyenB')
  })
})

describe('GET /api/proches/invitations', () => {
  test("l'invité voit l'invitation reçue", async () => {
    await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ email: citoyenB.email })

    const res = await request(app).get('/api/proches/invitations')
      .set('Authorization', `Bearer ${tokenB}`)
    expect(res.statusCode).toBe(200)
    expect(res.body.data.length).toBe(1)
    expect(res.body.data[0].prenom).toBe('CitoyenA') // qui invite
  })
})

describe('PATCH /api/proches/:id', () => {
  test("l'invité accepte — statut accepte", async () => {
    const invit = await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ email: citoyenB.email })
    const id = invit.body.data.id

    const res = await request(app).patch(`/api/proches/${id}`)
      .set('Authorization', `Bearer ${tokenB}`).send({ reponse: 'accepte' })
    expect(res.statusCode).toBe(200)
    expect(res.body.data.statut_invitation).toBe('accepte')
  })

  test("réciprocité — après acceptation, B voit A dans son réseau", async () => {
    const invit = await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ email: citoyenB.email })
    await request(app).patch(`/api/proches/${invit.body.data.id}`)
      .set('Authorization', `Bearer ${tokenB}`).send({ reponse: 'accepte' })

    const reseauB = await request(app).get('/api/proches')
      .set('Authorization', `Bearer ${tokenB}`)
    expect(reseauB.statusCode).toBe(200)
    expect(reseauB.body.data.length).toBe(1)
    expect(reseauB.body.data[0].prenom).toBe('CitoyenA')
    expect(reseauB.body.data[0].statut_invitation).toBe('accepte')
  })

  test('un tiers ne peut pas répondre à une invitation qui ne lui est pas adressée — 404', async () => {
    const invit = await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ email: citoyenB.email })
    const id = invit.body.data.id

    // A (l'émetteur) tente d'accepter à la place de B
    const res = await request(app).patch(`/api/proches/${id}`)
      .set('Authorization', `Bearer ${tokenA}`).send({ reponse: 'accepte' })
    expect(res.statusCode).toBe(404)
  })

  test('réponse invalide — 400', async () => {
    const invit = await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ email: citoyenB.email })
    const res = await request(app).patch(`/api/proches/${invit.body.data.id}`)
      .set('Authorization', `Bearer ${tokenB}`).send({ reponse: 'peut-etre' })
    expect(res.statusCode).toBe(400)
  })
})

describe('DELETE /api/proches/:id', () => {
  test('le citoyen retire un proche — 200', async () => {
    const invit = await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ email: citoyenB.email })
    const id = invit.body.data.id

    const res = await request(app).delete(`/api/proches/${id}`)
      .set('Authorization', `Bearer ${tokenA}`)
    expect(res.statusCode).toBe(200)

    const liste = await request(app).get('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`)
    expect(liste.body.data.length).toBe(0)
  })

  test('retirer un proche inexistant — 404', async () => {
    const res = await request(app)
      .delete('/api/proches/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${tokenA}`)
    expect(res.statusCode).toBe(404)
  })
})

describe('GET /api/proches/recherche', () => {
  test.each(['CitoyenB', 'Test', 'Test CitoyenB', '+24397033300', '0970333'])('« %s » ne donne rien : ni nom, ni morceau de numéro', async (q) => {
    const res = await request(app).get('/api/proches/recherche?q=' + encodeURIComponent(q))
      .set('Authorization', `Bearer ${tokenA}`)
    expect(res.statusCode).toBe(200)
    expect(res.body.data).toEqual([])
  })

  test('trouve un citoyen par son numéro complet, sans exposer ses coordonnées', async () => {
    const res = await request(app).get('/api/proches/recherche?q=' + encodeURIComponent('0970 333 002'))
      .set('Authorization', `Bearer ${tokenA}`)
    expect(res.statusCode).toBe(200)
    const b = res.body.data.find(u => u.id === idB)
    expect(b).toBeDefined()
    expect(b).not.toHaveProperty('email')
    expect(b).not.toHaveProperty('telephone')
    expect(b.contact).toMatch(/•••/)
  })

  test("exclut le citoyen connecté de ses propres résultats", async () => {
    const res = await request(app).get('/api/proches/recherche?q=' + encodeURIComponent(citoyenA.telephone))
      .set('Authorization', `Bearer ${tokenA}`)
    expect(res.statusCode).toBe(200)
    expect(res.body.data.some(u => u.id === idA)).toBe(false)
  })

  test('les jokers SQL ne permettent pas de parcourir l\'annuaire', async () => {
    const res = await request(app).get('/api/proches/recherche?q=' + encodeURIComponent('%%'))
      .set('Authorization', `Bearer ${tokenA}`)
    expect(res.statusCode).toBe(200)
    expect(res.body.data).toHaveLength(0)
  })

  test('email partiel : aucun résultat ; email complet : trouvé', async () => {
    const partiel = await request(app).get('/api/proches/recherche?q=' + encodeURIComponent('proches.test@'))
      .set('Authorization', `Bearer ${tokenA}`)
    expect(partiel.body.data.some(u => u.id === idB)).toBe(false)

    const complet = await request(app).get('/api/proches/recherche?q=' + encodeURIComponent(citoyenB.email))
      .set('Authorization', `Bearer ${tokenA}`)
    expect(complet.body.data.some(u => u.id === idB)).toBe(true)
  })

  test('requête trop courte — 400', async () => {
    const res = await request(app).get('/api/proches/recherche?q=a')
      .set('Authorization', `Bearer ${tokenA}`)
    expect(res.statusCode).toBe(400)
  })
})

describe('invitation par identifiant (depuis la recherche)', () => {
  test('inviter par utilisateur_id — 201, sans coordonnées en clair', async () => {
    const res = await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ utilisateur_id: idB })
    expect(res.statusCode).toBe(201)
    expect(res.body.data.email).toMatch(/•••/)
    expect(res.body.data).not.toHaveProperty('telephone')
  })

  test('tant que l\'invitation est en attente, la liste masque le contact', async () => {
    await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ utilisateur_id: idB })
    const res = await request(app).get('/api/proches').set('Authorization', `Bearer ${tokenA}`)
    const b = res.body.data.find(p => p.proche_utilisateur_id === idB)
    expect(b.email).toMatch(/•••/)
    expect(b.telephone).toBeNull()
  })

  test('email ET utilisateur_id fournis ensemble — 400', async () => {
    const res = await request(app).post('/api/proches')
      .set('Authorization', `Bearer ${tokenA}`).send({ email: citoyenB.email, utilisateur_id: idB })
    expect(res.statusCode).toBe(400)
  })
})

describe('après un refus', () => {
  const inviter = () => request(app).post('/api/proches')
    .set('Authorization', `Bearer ${tokenA}`).send({ email: citoyenB.email })
  const reseau = async () => (await request(app).get('/api/proches')
    .set('Authorization', `Bearer ${tokenA}`)).body.data
  const invitations = async () => (await request(app).get('/api/proches/invitations')
    .set('Authorization', `Bearer ${tokenB}`)).body.data

  test('l\'émetteur voit une demande en attente, et la renvoyer ne sollicite plus la personne', async () => {
    const { id } = (await inviter()).body.data
    await request(app).patch(`/api/proches/${id}`)
      .set('Authorization', `Bearer ${tokenB}`).send({ reponse: 'refuse' }).expect(200)

    expect(await reseau()).toEqual([expect.objectContaining({ id, statut_invitation: 'invite', reponse_at: null })])
    expect((await inviter()).statusCode).toBe(409)

    // Même en retirant la demande avant de la refaire.
    await request(app).delete(`/api/proches/${id}`).set('Authorization', `Bearer ${tokenA}`).expect(200)
    expect(await reseau()).toEqual([])
    const refaite = await inviter()
    expect(refaite.statusCode).toBe(201)
    expect(refaite.body.data.statut_invitation).toBe('invite')
    expect(await invitations()).toEqual([])
  })
})
