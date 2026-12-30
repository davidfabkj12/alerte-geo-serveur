const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

jest.mock('../../src/config/mqtt', () => ({
  connect: jest.fn(), publish: jest.fn().mockReturnValue(true),
  getClient: jest.fn(), disconnect: jest.fn()
}))

const courriel = require('../../src/config/courriel')
const { creerSecouriste, creerAdmin, creerOrganisationVerifiee } = require('../helpers/secouristeTest')
const { generateToken } = require('../../src/services/authService')

let n = 0
let boite
const post = (route, corps, token) => {
  const r = request(app).post('/api/auth' + route)
  if (token) r.set('Authorization', `Bearer ${token}`)
  return r.send(corps)
}
const moi = (token) => request(app).get('/api/auth/me').set('Authorization', `Bearer ${token}`)
const codeDans = (message) => message.text.match(/\b\d{6}\b/)[0]
const autreCode = (code) => code === '000000' ? '000001' : '000000'
const laisserAttendre = (id) => db.none(
  `UPDATE codes_email SET envoye_at = envoye_at - INTERVAL '2 minutes' WHERE utilisateur_id = $1`, [id])

async function attendre(nombre) {
  for (let i = 0; i < 100 && boite.length < nombre; i++) await new Promise(r => setTimeout(r, 20))
  expect(boite).toHaveLength(nombre)
  return boite[nombre - 1]
}
async function creerCitoyen() {
  const email = `codes.${Date.now()}.${++n}@alerte.cd`
  const res = await post('/register', {
    nom: 'Citoyen', prenom: 'Codes', role: 'citoyen', password: 'ancienpass1', email,
    telephone: `+2438${String(Date.now()).slice(-6)}${String(n).padStart(2, '0')}`
  }).expect(201)
  return { email, id: res.body.data.user.id, token: res.body.data.token }
}
async function demander(compte, rang = 1) {
  await post('/mot-de-passe/code', { email: compte.email }).expect(200)
  return codeDans(await attendre(rang))
}

beforeEach(() => {
  boite = []
  courriel.activer(async message => { boite.push(message) })
})
afterAll(() => courriel.activer(null))

describe('Mot de passe oublié', () => {
  test('nouveau mot de passe, anciennes sessions et téléphones fermés, code utilisable une fois', async () => {
    const c = await creerCitoyen()
    await db.none(`INSERT INTO telephones (jeton, utilisateur_id, canal) VALUES ($1, $2, 'fcm')`,
      [`codes-${Date.now()}`.padEnd(40, 'x'), c.id])
    const code = await demander(c)
    expect(boite[0].to).toBe(c.email)
    const { empreinte } = await db.one('SELECT empreinte FROM codes_email WHERE utilisateur_id = $1', [c.id])
    expect(empreinte).not.toContain(code)

    const corps = { email: c.email, code, password: 'nouveaupass1' }
    await post('/mot-de-passe', corps).expect(200)
    await moi(c.token).expect(401)
    await post('/login', { email: c.email, password: 'ancienpass1' }).expect(401)
    const session = await post('/login', { email: c.email, password: 'nouveaupass1' }).expect(200)
    expect(session.body.data.user).toMatchObject({ email_verifie: true })
    expect(session.body.data.user).not.toHaveProperty('version_session')
    await moi(session.body.data.token).expect(200)
    expect(await db.any('SELECT 1 FROM telephones WHERE utilisateur_id = $1', [c.id])).toEqual([])

    const avis = await attendre(2)
    expect(avis.subject).toMatch(/changé/)
    await post('/mot-de-passe', { ...corps, password: 'encoreautre1' }).expect(400)
  })

  test('même réponse pour un compte absent, suspendu ou administrateur, sans envoi', async () => {
    const c = await creerCitoyen()
    const normal = await post('/mot-de-passe/code', { email: c.email }).expect(200)
    await attendre(1)
    const suspendu = await creerCitoyen()
    await db.none('UPDATE utilisateurs SET actif = FALSE WHERE id = $1', [suspendu.id])
    const admin = await creerAdmin()
    const { email } = await db.one('SELECT email FROM utilisateurs WHERE id = $1', [admin.utilisateurId])
    for (const adresse of ['personne@alerte.cd', suspendu.email, email]) {
      const res = await post('/mot-de-passe/code', { email: adresse }).expect(200)
      expect(res.body).toEqual(normal.body)
    }
    await new Promise(r => setTimeout(r, 200))
    expect(boite).toHaveLength(1)
  })

  test('secouriste et organisation peuvent aussi changer de mot de passe', async () => {
    const [sec, org] = [await creerSecouriste(), await creerOrganisationVerifiee()]
    for (const [i, id] of [sec.utilisateurId, org.utilisateurId].entries()) {
      const { email } = await db.one('SELECT email FROM utilisateurs WHERE id = $1', [id])
      const code = await demander({ email }, i * 2 + 1)
      await post('/mot-de-passe', { email, code, password: 'nouveaupass1' }).expect(200)
      await attendre(i * 2 + 2)
    }
    await moi(sec.token).expect(401)
  })

  test('cinq essais, même simultanés, puis le bon code est refusé', async () => {
    const c = await creerCitoyen()
    const code = await demander(c)
    const faux = { email: c.email, code: autreCode(code), password: 'nouveaupass1' }
    await Promise.all(Array.from({ length: 8 }, () => post('/mot-de-passe', faux).expect(400)))
    const { essais } = await db.one('SELECT essais FROM codes_email WHERE utilisateur_id = $1', [c.id])
    expect(essais).toBe(5)
    await post('/mot-de-passe', { ...faux, code }).expect(400)
    await moi(c.token).expect(200)
  })

  test('un seul changement si le même code arrive deux fois en même temps', async () => {
    const c = await creerCitoyen()
    const code = await demander(c)
    const res = await Promise.all(['premierpass1', 'secondpass12'].map(password =>
      post('/mot-de-passe', { email: c.email, code, password })))
    expect(res.map(r => r.status).sort()).toEqual([200, 400])
  })

  test('code expiré refusé, nouveau code remplace l’ancien', async () => {
    const c = await creerCitoyen()
    const ancien = await demander(c)
    await db.none(`UPDATE codes_email SET expire_at = NOW() - INTERVAL '1 second' WHERE utilisateur_id = $1`, [c.id])
    await post('/mot-de-passe', { email: c.email, code: ancien, password: 'nouveaupass1' }).expect(400)
    await laisserAttendre(c.id)
    const nouveau = await demander(c, 2)
    if (nouveau !== ancien) await post('/mot-de-passe', { email: c.email, code: ancien, password: 'nouveaupass1' }).expect(400)
    await post('/mot-de-passe', { email: c.email, code: nouveau, password: 'nouveaupass1' }).expect(200)
  })

  test('un envoi par minute et dix par 24 heures', async () => {
    const { envoyes, c } = { envoyes: () => boite.length, c: await creerCitoyen() }
    await demander(c)
    await post('/mot-de-passe/code', { email: c.email }).expect(200)
    await new Promise(r => setTimeout(r, 200))
    expect(envoyes()).toBe(1)
    await db.none('UPDATE codes_email SET envois = 10 WHERE utilisateur_id = $1', [c.id])
    await laisserAttendre(c.id)
    await post('/mot-de-passe/code', { email: c.email }).expect(200)
    await new Promise(r => setTimeout(r, 200))
    expect(envoyes()).toBe(1)
    await db.none(`UPDATE codes_email SET periode_at = NOW() - INTERVAL '25 hours' WHERE utilisateur_id = $1`, [c.id])
    await demander(c, 2)
  })

  test('saisie invalide refusée', async () => {
    await post('/mot-de-passe/code', { email: 'pas-un-email' }).expect(400)
    await post('/mot-de-passe', { email: 'a@alerte.cd', code: '12345', password: 'nouveaupass1' }).expect(400)
    await post('/mot-de-passe', { email: 'a@alerte.cd', code: '123456', password: 'court' }).expect(400)
  })
})

describe('Vérification de l’adresse', () => {
  test('confirmée avec le code, sans fermer la session', async () => {
    const c = await creerCitoyen()
    expect((await moi(c.token)).body.data.email_verifie).toBe(false)
    await post('/email/code', {}, c.token).expect(200)
    const code = codeDans(await attendre(1))
    await post('/email/verifier', { code: autreCode(code) }, c.token).expect(400)
    await post('/email/verifier', { code }, c.token).expect(200)
    expect((await moi(c.token)).body.data.email_verifie).toBe(true)
    await post('/email/code', {}, c.token).expect(200)
    expect(boite).toHaveLength(1)
  })

  test('réservée au compte connecté, et un code ne sert pas à un autre usage', async () => {
    await post('/email/code', {}).expect(401)
    await post('/email/verifier', { code: '123456' }).expect(401)
    const admin = await creerAdmin()
    await post('/email/code', {}, admin.token).expect(403)
    await post('/email/verifier', { code: '123456' }, admin.token).expect(403)

    const [c, autre] = [await creerCitoyen(), await creerCitoyen()]
    await post('/email/code', {}, c.token).expect(200)
    const code = codeDans(await attendre(1))
    await post('/email/verifier', { code }, autre.token).expect(400)
    await post('/mot-de-passe', { email: c.email, code, password: 'nouveaupass1' }).expect(400)
  })

  test('panne d’envoi signalée, SOS possible sans adresse confirmée', async () => {
    courriel.activer(async () => { throw new Error('panne') })
    const erreurs = jest.spyOn(console, 'error').mockImplementation(() => {})
    const c = await creerCitoyen()
    await post('/email/code', {}, c.token).expect(429)
    erreurs.mockRestore()
    await request(app).post('/api/alertes').set('Authorization', `Bearer ${c.token}`)
      .send({ type_incident: 'medical', latitude: -3.3, longitude: 16.6 }).expect(201)
  })
})

test('une session d’avant ce contrôle reste valable, puis ferme au changement de mot de passe', async () => {
  const c = await creerCitoyen()
  const ancienne = generateToken({ id: c.id, role: 'citoyen' })
  await moi(ancienne).expect(200)
  const code = await demander(c)
  await post('/mot-de-passe', { email: c.email, code, password: 'nouveaupass1' }).expect(200)
  await moi(ancienne).expect(401)
})
