const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

jest.mock('../../src/config/mqtt', () => ({
  connect:    jest.fn(),
  publish:    jest.fn().mockReturnValue(true),
  getClient:  jest.fn(),
  disconnect: jest.fn()
}))

const { creerSecouriste, creerOrganisationVerifiee } = require('../helpers/secouristeTest')
const { expirerPropositions } = require('../../src/services/alerteService')

const PREFIX = 'attrib.test.'
let seq = 0

async function creerCitoyen() {
  seq++
  const res = await request(app).post('/api/auth/register').send({
    nom: 'Citoyen', prenom: `Test${seq}`,
    telephone: `+24397090${1000 + seq}`,
    email: `${PREFIX}cit${seq}@alerte.cd`,
    password: 'MotDePasse123', role: 'citoyen'
  })
  return { token: res.body.data.token, id: res.body.data.user.id }
}

// Les helpers creerSecouriste/creerOrganisationVerifiee créent des comptes
// 'org.helper.*'/'sec.helper.*' (non préfixés 'attrib.test.') : on les nettoie
// aussi après chaque test pour éviter qu'un secouriste/org laissé par un test
// précédent ne fausse le dispatch (plus proche/domaine) du test suivant.
// D'autres fichiers laissent des alertes attribuées à ces secouristes, créées par
// d'autres citoyens : elles empêcheraient de les supprimer.
async function cleanup() {
  // Secouristes d'abord : supprimer une organisation les supprime en cascade.
  const motifs = [`${PREFIX}%`, 'sec.helper.%', 'org.helper.%']
  for (const motif of motifs) {
    await db.none(`
      DELETE FROM historique_incidents WHERE alerte_id IN (
        SELECT a.id FROM alertes a
        JOIN citoyens c ON c.id = a.citoyen_id
        JOIN utilisateurs u ON u.id = c.utilisateur_id
        WHERE u.email LIKE $1
      ) OR alerte_id IN (
        SELECT a.id FROM alertes a
        JOIN secouristes s ON s.id = a.secouriste_id
        JOIN utilisateurs u ON u.id = s.utilisateur_id
        WHERE u.email LIKE $1
      )
    `, [motif])
    await db.none(`
      DELETE FROM alertes WHERE citoyen_id IN (
        SELECT c.id FROM citoyens c JOIN utilisateurs u ON u.id = c.utilisateur_id
        WHERE u.email LIKE $1
      ) OR secouriste_id IN (
        SELECT s.id FROM secouristes s JOIN utilisateurs u ON u.id = s.utilisateur_id
        WHERE u.email LIKE $1
      )
    `, [motif])
    await db.none(`DELETE FROM citoyens     WHERE utilisateur_id IN (SELECT id FROM utilisateurs WHERE email LIKE $1)`, [motif])
    await db.none(`DELETE FROM secouristes  WHERE utilisateur_id IN (SELECT id FROM utilisateurs WHERE email LIKE $1)`, [motif])
    await db.none(`DELETE FROM organisations WHERE utilisateur_id IN (SELECT id FROM utilisateurs WHERE email LIKE $1)`, [motif])
    await db.none(`DELETE FROM utilisateurs WHERE email LIKE $1`, [motif])
  }
}

beforeAll(cleanup)
afterEach(cleanup)
afterAll(cleanup)

// Lubumbashi — un point de référence et deux secouristes à distances différentes
const POINT = { lat: -11.6609, lng: 27.4794 }
const PROCHE = { lat: -11.6620, lng: 27.4800 } // ~150 m
const LOIN   = { lat: -11.7200, lng: 27.5400 } // ~9 km

describe('Attribution — proposition / acceptation / refus', () => {

  test('le dispatch crée une tentative « proposee » visible via mes-propositions', async () => {
    const citoyen    = await creerCitoyen()
    const secouriste = await creerSecouriste({ statut: 'en_service', position: PROCHE })

    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${citoyen.token}`)
      .send({ type_incident: 'medical', latitude: POINT.lat, longitude: POINT.lng, description: 'test attribution' })
    expect(res.statusCode).toBe(201)
    const alerteId = res.body.data.alerte.id

    const props = await request(app)
      .get('/api/secouristes/mes-propositions')
      .set('Authorization', `Bearer ${secouriste.token}`)
    expect(props.statusCode).toBe(200)
    expect(props.body.data.some(p => p.alerte_id === alerteId)).toBe(true)

    const tentative = await db.oneOrNone(
      `SELECT statut FROM tentatives_attribution WHERE alerte_id = $1`, [alerteId]
    )
    expect(tentative.statut).toBe('proposee')
  })

  test('décliner relance vers le secouriste suivant et trace le refus avec sa distance', async () => {
    const citoyen = await creerCitoyen()
    const org     = await creerOrganisationVerifiee({ domaines: ['medical'] })
    const proche  = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: PROCHE })
    const loin    = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: LOIN })

    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${citoyen.token}`)
      .send({ type_incident: 'medical', latitude: POINT.lat, longitude: POINT.lng })
    const alerteId = res.body.data.alerte.id
    expect(res.body.data.secouriste.id).toBe(proche.secouristeId)

    const decline = await request(app)
      .patch(`/api/alertes/${alerteId}/repondre`)
      .set('Authorization', `Bearer ${proche.token}`)
      .send({ decision: 'decliner' })
    expect(decline.statusCode).toBe(200)
    expect(decline.body.data.secouriste_suivant_id).toBe(loin.secouristeId)

    const tentatives = await db.manyOrNone(
      `SELECT secouriste_id, statut, distance_metres FROM tentatives_attribution WHERE alerte_id = $1 ORDER BY created_at`,
      [alerteId]
    )
    expect(tentatives).toHaveLength(2)
    expect(tentatives[0].secouriste_id).toBe(proche.secouristeId)
    expect(tentatives[0].statut).toBe('declinee')
    expect(tentatives[0].distance_metres).toBeGreaterThan(0)
    expect(tentatives[1].secouriste_id).toBe(loin.secouristeId)
    expect(tentatives[1].statut).toBe('proposee')
  })

  test('après une coupure, une seule attribution et reprise du démarrage', async () => {
    const citoyen = await creerCitoyen()
    const org = await creerOrganisationVerifiee({ domaines: ['medical'] })
    const sec = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: PROCHE })
    const res = await request(app).post('/api/alertes')
      .set('Authorization', `Bearer ${citoyen.token}`)
      .send({ type_incident: 'medical', latitude: POINT.lat, longitude: POINT.lng })
    const id = res.body.data.alerte.id
    const url = `/api/alertes/${id}`
    const auth = `Bearer ${sec.token}`
    const accepter = () => request(app).patch(url + '/repondre')
      .set('Authorization', auth).send({ decision: 'accepter' })

    const proposition = await request(app).get(url).set('Authorization', auth).expect(200)
    // Le client perd la réponse avant de démarrer, puis recharge le détail.
    await accepter().expect(200)
    const detail = await request(app).get(url).set('Authorization', auth).expect(200)
    const reprise = await accepter()
    expect({
      avant: proposition.body.data.attribuee,
      apres: detail.body.data.attribuee,
      statut: detail.body.data.statut,
      codeReprise: reprise.statusCode
    }).toEqual({ avant: false, apres: true, statut: 'en_attente', codeReprise: 200 })
    expect(reprise.body.data).toEqual({ statut: 'acceptee' })
    const autre = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: LOIN })
    await request(app).patch(url + '/repondre').set('Authorization', `Bearer ${autre.token}`)
      .send({ decision: 'accepter' }).expect(409)
    await request(app).patch(url + '/repondre').set('Authorization', auth)
      .send({ decision: 'decliner' }).expect(409)
    const audit = await db.manyOrNone(
      'SELECT statut FROM tentatives_attribution WHERE alerte_id = $1', [id])
    expect(audit).toEqual([{ statut: 'acceptee' }])
    await request(app).patch(url + '/statut').set('Authorization', auth)
      .send({ statut: 'en_cours' }).expect(200)
    await accepter().expect(409)
  })

  test('décliner sans proposition en attente — 409', async () => {
    const citoyen     = await creerCitoyen()
    const secouriste  = await creerSecouriste({ statut: 'en_service', position: PROCHE })
    const intrus       = await creerSecouriste({ statut: 'en_service', position: LOIN, organisationId: secouriste.organisationId })

    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${citoyen.token}`)
      .send({ type_incident: 'medical', latitude: POINT.lat, longitude: POINT.lng })
    const alerteId = res.body.data.alerte.id

    const reponse = await request(app)
      .patch(`/api/alertes/${alerteId}/repondre`)
      .set('Authorization', `Bearer ${intrus.token}`)
      .send({ decision: 'accepter' })
    expect(reponse.statusCode).toBe(409)
  })

})

describe('Attribution — expiration des propositions sans réponse', () => {

  const { expirerPropositions } = require('../../src/services/alerteService')

  test('une proposition trop ancienne expire et l\'alerte est relancée vers le suivant', async () => {
    const citoyen = await creerCitoyen()
    const org     = await creerOrganisationVerifiee({ domaines: ['medical'] })
    const proche  = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: PROCHE })
    const loin    = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: LOIN })

    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${citoyen.token}`)
      .send({ type_incident: 'medical', latitude: POINT.lat, longitude: POINT.lng })
    const alerteId = res.body.data.alerte.id
    expect(res.body.data.secouriste.id).toBe(proche.secouristeId)

    // Vieillir artificiellement la proposition au-delà du délai d'expiration
    await db.none(
      `UPDATE tentatives_attribution SET created_at = NOW() - INTERVAL '10 minutes' WHERE alerte_id = $1`,
      [alerteId]
    )

    const journal = jest.spyOn(console, 'log').mockImplementation(() => {})
    const nb = await expirerPropositions()
    const lignes = journal.mock.calls.flat().join('\n')
    journal.mockRestore()
    expect(nb).toBeGreaterThanOrEqual(1)
    // Le journal désigne le secouriste par son identifiant, jamais par son nom.
    expect(lignes).toContain(loin.secouristeId)
    const { nom, prenom } = await db.one(
      `SELECT u.nom, u.prenom FROM utilisateurs u JOIN secouristes s ON s.utilisateur_id = u.id WHERE s.id = $1`,
      [loin.secouristeId]
    )
    expect(lignes).not.toContain(nom)
    expect(lignes).not.toContain(prenom)

    const tentatives = await db.manyOrNone(
      `SELECT secouriste_id, statut FROM tentatives_attribution WHERE alerte_id = $1 ORDER BY created_at`,
      [alerteId]
    )
    expect(tentatives).toHaveLength(2)
    expect(tentatives[0].secouriste_id).toBe(proche.secouristeId)
    expect(tentatives[0].statut).toBe('expiree')
    expect(tentatives[1].secouriste_id).toBe(loin.secouristeId)
    expect(tentatives[1].statut).toBe('proposee')
  })

  test('une proposition récente n\'expire pas', async () => {
    const citoyen    = await creerCitoyen()
    const secouriste = await creerSecouriste({ statut: 'en_service', position: PROCHE })

    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${citoyen.token}`)
      .send({ type_incident: 'medical', latitude: POINT.lat, longitude: POINT.lng })
    const alerteId = res.body.data.alerte.id

    await expirerPropositions()

    const tentative = await db.one(
      `SELECT statut FROM tentatives_attribution WHERE alerte_id = $1`, [alerteId]
    )
    expect(tentative.statut).toBe('proposee')
  })

  test('le secouriste suivant voit le nombre de refus précédents dans mes-propositions', async () => {
    const citoyen = await creerCitoyen()
    const org     = await creerOrganisationVerifiee({ domaines: ['medical'] })
    const proche  = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: PROCHE })
    const loin    = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: LOIN })

    const res = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${citoyen.token}`)
      .send({ type_incident: 'medical', latitude: POINT.lat, longitude: POINT.lng })
    const alerteId = res.body.data.alerte.id

    await request(app)
      .patch(`/api/alertes/${alerteId}/repondre`)
      .set('Authorization', `Bearer ${proche.token}`)
      .send({ decision: 'decliner' })

    const props = await request(app)
      .get('/api/secouristes/mes-propositions')
      .set('Authorization', `Bearer ${loin.token}`)
    expect(props.statusCode).toBe(200)
    const prop = props.body.data.find(p => p.alerte_id === alerteId)
    expect(prop).toBeDefined()
    expect(prop.refus_precedents).toBe(1)
  })

})

describe('Attribution — secouriste occupé exclu, libéré à la clôture', () => {

  test('un secouriste en_intervention n\'est plus proposé, puis redevient disponible après clôture', async () => {
    const org   = await creerOrganisationVerifiee({ domaines: ['medical'] })
    const sec   = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: PROCHE })

    // 1re alerte, loin de toute autre — sec est seul candidat dispo
    const citoyen1 = await creerCitoyen()
    const r1 = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${citoyen1.token}`)
      .send({ type_incident: 'medical', latitude: POINT.lat, longitude: POINT.lng })
    const alerte1 = r1.body.data.alerte.id
    expect(r1.body.data.secouriste.id).toBe(sec.secouristeId)

    await request(app)
      .patch(`/api/alertes/${alerte1}/repondre`)
      .set('Authorization', `Bearer ${sec.token}`)
      .send({ decision: 'accepter' })

    let statutSec = await db.one('SELECT statut FROM secouristes WHERE id = $1', [sec.secouristeId])
    expect(statutSec.statut).toBe('en_intervention')

    // 2e alerte, type/zone différents (LOIN) — sec est en_intervention, donc exclu
    const citoyen2 = await creerCitoyen()
    const r2 = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${citoyen2.token}`)
      .send({ type_incident: 'medical', latitude: LOIN.lat, longitude: LOIN.lng })
    expect(r2.body.data.secouriste).toBeNull()

    // Clôture de la 1re alerte → sec redevient en_service
    await request(app)
      .patch(`/api/alertes/${alerte1}/statut`)
      .set('Authorization', `Bearer ${sec.token}`)
      .send({ statut: 'en_cours' })
    await request(app)
      .patch(`/api/alertes/${alerte1}/statut`)
      .set('Authorization', `Bearer ${sec.token}`)
      .send({ statut: 'cloture' })

    statutSec = await db.one('SELECT statut FROM secouristes WHERE id = $1', [sec.secouristeId])
    expect(statutSec.statut).toBe('en_service')
  })

})

describe('Attribution — doublon géographique (même type, même zone)', () => {

  test('rattache la 2e alerte à l\'intervention du secouriste déjà sur place, sans nouveau dispatch', async () => {
    const org  = await creerOrganisationVerifiee({ domaines: ['incendie'] })
    const sec  = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: PROCHE })

    const citoyen1 = await creerCitoyen()
    const r1 = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${citoyen1.token}`)
      .send({ type_incident: 'incendie', latitude: POINT.lat, longitude: POINT.lng })
    const alerte1 = r1.body.data.alerte.id

    await request(app)
      .patch(`/api/alertes/${alerte1}/repondre`)
      .set('Authorization', `Bearer ${sec.token}`)
      .send({ decision: 'accepter' })

    // 2e citoyen, même incendie, à ~quelques mètres du premier
    const citoyen2 = await creerCitoyen()
    const r2 = await request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${citoyen2.token}`)
      .send({ type_incident: 'incendie', latitude: POINT.lat + 0.0003, longitude: POINT.lng })
    const alerte2 = r2.body.data.alerte.id

    expect(r2.body.data.secouriste.id).toBe(sec.secouristeId)

    const alerte2Row = await db.one('SELECT secouriste_id, alerte_liee_id FROM alertes WHERE id = $1', [alerte2])
    expect(alerte2Row.secouriste_id).toBe(sec.secouristeId)
    expect(alerte2Row.alerte_liee_id).toBe(alerte1)

    // Une alerte liée n'a jamais fait l'objet d'une proposition à accepter.
    await request(app).patch(`/api/alertes/${alerte2}/repondre`)
      .set('Authorization', `Bearer ${sec.token}`).send({ decision: 'accepter' }).expect(409)

    // Aucune tentative créée pour la 2e alerte (pas de nouveau dispatch)
    const tentatives2 = await db.manyOrNone('SELECT id FROM tentatives_attribution WHERE alerte_id = $1', [alerte2])
    expect(tentatives2).toHaveLength(0)
  })


  describe('état d\'une proposition', () => {
    const etat = (alerteId, token) => request(app)
      .get(`/api/secouristes/mes-propositions/${alerteId}`)
      .set('Authorization', `Bearer ${token}`)

    async function proposer() {
      const citoyen = await creerCitoyen()
      const org     = await creerOrganisationVerifiee({ domaines: ['medical'] })
      const proche  = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: PROCHE })
      const loin    = await creerSecouriste({ organisationId: org.organisationId, statut: 'en_service', position: LOIN })
      const res = await request(app)
        .post('/api/alertes')
        .set('Authorization', `Bearer ${citoyen.token}`)
        .send({ type_incident: 'medical', latitude: POINT.lat, longitude: POINT.lng })
      return { citoyen, proche, loin, alerteId: res.body.data.alerte.id }
    }

    test('la liste donne les secondes restantes, jamais négatives', async () => {
      const { proche, alerteId } = await proposer()
      const lire = async () => (await request(app)
        .get('/api/secouristes/mes-propositions')
        .set('Authorization', `Bearer ${proche.token}`)).body.data[0].secondes_restantes

      const debut = await lire()
      expect(debut).toBeGreaterThan(40)
      expect(debut).toBeLessThanOrEqual(45)

      await db.none(`UPDATE tentatives_attribution SET created_at = NOW() - INTERVAL '30 seconds' WHERE alerte_id = $1`, [alerteId])
      expect(await lire()).toBeLessThanOrEqual(15)
      await db.none(`UPDATE tentatives_attribution SET created_at = NOW() - INTERVAL '2 minutes' WHERE alerte_id = $1`, [alerteId])
      expect(await lire()).toBe(0)
    })

    test('expirée, puis attribuée quand un autre accepte', async () => {
      const { proche, loin, alerteId } = await proposer()
      expect((await etat(alerteId, proche.token)).body.data).toEqual({ etat: 'proposee' })

      await db.none(`UPDATE tentatives_attribution SET created_at = NOW() - INTERVAL '2 minutes' WHERE alerte_id = $1`, [alerteId])
      await expirerPropositions()
      expect((await etat(alerteId, proche.token)).body.data.etat).toBe('expiree')

      await request(app).patch(`/api/alertes/${alerteId}/repondre`)
        .set('Authorization', `Bearer ${loin.token}`).send({ decision: 'accepter' })
      expect((await etat(alerteId, loin.token)).body.data.etat).toBe('acceptee')
      expect((await etat(alerteId, proche.token)).body.data.etat).toBe('attribuee')
    })

    test('annulée par le citoyen', async () => {
      const { citoyen, proche, alerteId } = await proposer()
      const annulation = await request(app).patch(`/api/alertes/${alerteId}/annuler`)
        .set('Authorization', `Bearer ${citoyen.token}`)
      expect(annulation.statusCode).toBe(200)
      expect((await etat(alerteId, proche.token)).body.data.etat).toBe('annulee')
    })

    test('refusée à un citoyen, introuvable pour un secouriste jamais sollicité', async () => {
      const { citoyen, loin, alerteId } = await proposer()
      expect((await etat(alerteId, citoyen.token)).statusCode).toBe(403)
      expect((await etat(alerteId, loin.token)).statusCode).toBe(404)
      expect((await etat('abc', loin.token)).statusCode).toBe(400)
      expect((await request(app).get(`/api/secouristes/mes-propositions/${alerteId}`)).statusCode).toBe(401)
    })
  })
})