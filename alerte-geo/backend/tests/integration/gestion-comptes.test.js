const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')
const { generateToken } = require('../../src/services/authService')
const { creerSecouriste } = require('../helpers/secouristeTest')

// MQTT simulé (les routes publient des notifications)
jest.mock('../../src/config/mqtt', () => ({
  connect: jest.fn(), publish: jest.fn().mockReturnValue(true),
  getClient: jest.fn(), disconnect: jest.fn()
}))

const PREFIX = 'gestion.test.'

let adminId, adminToken
let secUserId, secId, secToken
let citoyenId, citoyenToken

async function cleanup() {
  // Secouristes d'abord (retire la réf. verifie_par vers l'admin)
  await db.none(`
    DELETE FROM secouristes WHERE utilisateur_id IN
      (SELECT id FROM utilisateurs WHERE email LIKE '%${PREFIX}%@alerte.cd');`)
  await db.none(`DELETE FROM utilisateurs WHERE email LIKE '%${PREFIX}%@alerte.cd';`)
}

beforeAll(async () => {
  await cleanup()

  // Admin (créé directement + token signé)
  const admin = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Admin', 'Gestion', '+243970555900', '${PREFIX}admin@alerte.cd', 'x', 'admin')
     RETURNING id`)
  adminId = admin.id
  adminToken = generateToken({ id: adminId, role: 'admin' })

  // Secouriste « en attente » rattaché à une org (auto-inscription supprimée).
  const sec = await creerSecouriste({ verification: 'en_attente' })
  secToken   = sec.token
  secUserId  = sec.utilisateurId
  secId      = sec.secouristeId

  // Citoyen (servira aux tests de suspension)
  const rc = await request(app).post('/api/auth/register').send({
    nom: 'Cit', prenom: 'Gestion', telephone: '+243970555002',
    email: `${PREFIX}cit@alerte.cd`, password: 'MotDePasse123', role: 'citoyen'
  })
  citoyenToken = rc.body.data.token
  citoyenId = rc.body.data.user.id
})

afterAll(async () => { await cleanup() })

describe('Roster des secouristes (admin)', () => {

  test('liste tous les secouristes — 200', async () => {
    const res = await request(app)
      .get('/api/secouristes')
      .set('Authorization', `Bearer ${adminToken}`)
    expect(res.statusCode).toBe(200)
    expect(Array.isArray(res.body.data)).toBe(true)
    expect(res.body.data.find(s => s.id === secId)).toBeDefined()
  })

  test('filtre verification=en_attente — homogène et contient le secouriste', async () => {
    const res = await request(app)
      .get('/api/secouristes?verification=en_attente')
      .set('Authorization', `Bearer ${adminToken}`)
    expect(res.statusCode).toBe(200)
    expect(res.body.data.every(s => s.statut_verification === 'en_attente')).toBe(true)
    expect(res.body.data.find(s => s.id === secId)).toBeDefined()
  })

  test('valeur de filtre invalide — 400 (pas de 500)', async () => {
    const res = await request(app)
      .get('/api/secouristes?verification=nimporte')
      .set('Authorization', `Bearer ${adminToken}`)
    expect(res.statusCode).toBe(400)
  })

  test('un non-admin ne peut pas accéder au roster — 403', async () => {
    const res = await request(app)
      .get('/api/secouristes')
      .set('Authorization', `Bearer ${secToken}`)
    expect(res.statusCode).toBe(403)
  })
})

describe('Révocation de certification', () => {

  beforeAll(async () => {
    // Certifier puis passer en service
    await request(app).patch(`/api/secouristes/${secId}/verification`)
      .set('Authorization', `Bearer ${adminToken}`).send({ decision: 'verifie' })
    await request(app).patch('/api/secouristes/statut')
      .set('Authorization', `Bearer ${secToken}`).send({ statut: 'en_service' })
  })

  test('révoquer repasse en hors_service et statut rejete — 200', async () => {
    const res = await request(app)
      .patch(`/api/secouristes/${secId}/verification`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ decision: 'rejete', motif: 'Document expiré' })
    expect(res.statusCode).toBe(200)
    expect(res.body.data.statut_verification).toBe('rejete')
    expect(res.body.data.statut).toBe('hors_service')
  })

  test('après révocation, le secouriste ne peut plus passer en service — 403', async () => {
    const res = await request(app)
      .patch('/api/secouristes/statut')
      .set('Authorization', `Bearer ${secToken}`)
      .send({ statut: 'en_service' })
    expect(res.statusCode).toBe(403)
  })
})

describe('Gestion des utilisateurs (admin)', () => {

  test('liste les comptes — 200', async () => {
    const res = await request(app)
      .get('/api/utilisateurs')
      .set('Authorization', `Bearer ${adminToken}`)
    expect(res.statusCode).toBe(200)
    expect(res.body.data.find(u => u.id === citoyenId)).toBeDefined()
  })

  test('filtre par rôle=admin — homogène', async () => {
    const res = await request(app)
      .get('/api/utilisateurs?role=admin')
      .set('Authorization', `Bearer ${adminToken}`)
    expect(res.statusCode).toBe(200)
    expect(res.body.data.every(u => u.role === 'admin')).toBe(true)
  })

  test('un non-admin ne peut pas lister — 403', async () => {
    const res = await request(app)
      .get('/api/utilisateurs')
      .set('Authorization', `Bearer ${citoyenToken}`)
    expect(res.statusCode).toBe(403)
  })

  test('un admin ne peut pas se suspendre lui-même — 400', async () => {
    const res = await request(app)
      .patch(`/api/utilisateurs/${adminId}/statut`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ actif: false })
    expect(res.statusCode).toBe(400)
  })

  test('statut sur un id inexistant — 404', async () => {
    const res = await request(app)
      .patch('/api/utilisateurs/00000000-0000-0000-0000-000000000000/statut')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ actif: false })
    expect(res.statusCode).toBe(404)
  })

  test('suspendre un compte bloque sa connexion — login 403', async () => {
    const sus = await request(app)
      .patch(`/api/utilisateurs/${citoyenId}/statut`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ actif: false })
    expect(sus.statusCode).toBe(200)
    expect(sus.body.data.actif).toBe(false)

    const login = await request(app).post('/api/auth/login')
      .send({ email: `${PREFIX}cit@alerte.cd`, password: 'MotDePasse123' })
    expect(login.statusCode).toBe(403)
  })

  test('réactiver le compte rétablit la connexion — login 200', async () => {
    await request(app)
      .patch(`/api/utilisateurs/${citoyenId}/statut`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ actif: true })

    const login = await request(app).post('/api/auth/login')
      .send({ email: `${PREFIX}cit@alerte.cd`, password: 'MotDePasse123' })
    expect(login.statusCode).toBe(200)
    expect(login.body.data.token).toBeDefined()
  })

  test('un token existant est rejeté dès la suspension — 401 (déconnexion immédiate)', async () => {
    // Le citoyen possède un token valide (citoyenToken). On le suspend...
    await request(app)
      .patch(`/api/utilisateurs/${citoyenId}/statut`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ actif: false })

    // ... son token déjà émis ne passe plus (sans attendre l'expiration du JWT).
    const res = await request(app)
      .get('/api/alertes/mes-alertes')
      .set('Authorization', `Bearer ${citoyenToken}`)
    expect(res.statusCode).toBe(401)

    // remise en état
    await request(app)
      .patch(`/api/utilisateurs/${citoyenId}/statut`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ actif: true })
  })
})
