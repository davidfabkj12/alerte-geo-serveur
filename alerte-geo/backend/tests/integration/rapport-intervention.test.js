const request = require('supertest')
const app     = require('../../src/server')

// Mock MQTT : pas besoin du broker pendant les tests.
jest.mock('../../src/config/mqtt', () => ({
  connect:    jest.fn(),
  publish:    jest.fn().mockReturnValue(true),
  getClient:  jest.fn(),
  disconnect: jest.fn()
}))

const { db } = require('../../src/config/database')
const { creerSecouriste } = require('../helpers/secouristeTest')

let n = 0
function uid() { n++; return `${Date.now()}${n}` }

async function creerCitoyen() {
  const k = uid()
  const u = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Cit', 'Test', $1, $2, 'x', 'citoyen') RETURNING id`,
    [`+243920${k.slice(-7)}`, `cit.rapport.${k}@alerte.cd`]
  )
  const c = await db.one(`INSERT INTO citoyens (utilisateur_id) VALUES ($1) RETURNING id`, [u.id])
  return { utilisateurId: u.id, citoyenId: c.id }
}

async function creerAlerte(citoyenId, secouristeId, statut = 'sur_place') {
  const a = await db.one(
    `INSERT INTO alertes
       (citoyen_id, secouriste_id, type_incident, statut, localisation,
        latitude, longitude, description, cloture_at)
     VALUES ($1, $2, 'medical', $3,
        ST_SetSRID(ST_MakePoint(27.48, -11.66), 4326), -11.66, 27.48, 'desc',
        CASE WHEN $3 IN ('cloture','annulee') THEN NOW() ELSE NULL END)
     RETURNING id`,
    [citoyenId, secouristeId, statut]
  )
  return a.id
}

describe('Profil, historique et rapport secouriste', () => {

  test('GET /api/secouristes/moi renvoie identité + organisation', async () => {
    const sec = await creerSecouriste()
    const res = await request(app)
      .get('/api/secouristes/moi')
      .set('Authorization', `Bearer ${sec.token}`)
    expect(res.status).toBe(200)
    expect(res.body.data).toHaveProperty('email')
    expect(res.body.data).toHaveProperty('organisation')
  })

  test('POST /api/alertes/:id/rapport enregistre le texte', async () => {
    const sec = await creerSecouriste()
    const cit = await creerCitoyen()
    const alerteId = await creerAlerte(cit.citoyenId, sec.secouristeId)
    const res = await request(app)
      .post(`/api/alertes/${alerteId}/rapport`)
      .set('Authorization', `Bearer ${sec.token}`)
      .field('texte', 'Patient stabilisé puis transporté.')
    expect(res.status).toBe(200)
    expect(res.body.data.rapport_texte).toContain('stabilisé')
    expect(res.body.data.a_rapport_fichier).toBe(false)
  })

  test('rapport vide rejeté (400)', async () => {
    const sec = await creerSecouriste()
    const cit = await creerCitoyen()
    const alerteId = await creerAlerte(cit.citoyenId, sec.secouristeId)
    const res = await request(app)
      .post(`/api/alertes/${alerteId}/rapport`)
      .set('Authorization', `Bearer ${sec.token}`)
      .field('texte', '   ')
    expect(res.status).toBe(400)
  })

  test('rapport sur une alerte non assignée rejeté (403)', async () => {
    const sec   = await creerSecouriste()
    const autre = await creerSecouriste()
    const cit   = await creerCitoyen()
    const alerteId = await creerAlerte(cit.citoyenId, sec.secouristeId)
    const res = await request(app)
      .post(`/api/alertes/${alerteId}/rapport`)
      .set('Authorization', `Bearer ${autre.token}`)
      .field('texte', 'tentative')
    expect(res.status).toBe(403)
  })

  test('GET /api/secouristes/mon-historique liste les clôturées avec rapport', async () => {
    const sec = await creerSecouriste()
    const cit = await creerCitoyen()
    const alerteId = await creerAlerte(cit.citoyenId, sec.secouristeId, 'cloture')
    await db.none(`UPDATE alertes SET rapport_texte = 'RAS', rapport_at = NOW() WHERE id = $1`, [alerteId])

    const res = await request(app)
      .get('/api/secouristes/mon-historique')
      .set('Authorization', `Bearer ${sec.token}`)
    expect(res.status).toBe(200)
    const item = res.body.data.find(a => a.id === alerteId)
    expect(item).toBeTruthy()
    expect(item.statut).toBe('cloture')
    expect(item.rapport_texte).toBe('RAS')
  })
})
