const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

jest.mock('../../src/config/mqtt', () => ({
  connect: jest.fn(), publish: jest.fn().mockReturnValue(true),
  getClient: jest.fn(), disconnect: jest.fn()
}))

const telephones = require('../../src/services/telephoneService')
const { expirerPropositions, relancerAlertesSansSecouriste } = require('../../src/services/alerteService')
const { creerSecouriste, creerAdmin } = require('../helpers/secouristeTest')

// Loin des autres jeux de test : seuls les secouristes créés ici sont à portée.
const LIEU = { lat: -4.4, lng: 18.3 }
let n = 0
const nouveauJeton = () => `jeton-de-test-${Date.now()}-${++n}`.padEnd(40, 'x')
const auth = (compte) => ({ Authorization: `Bearer ${compte.token}` })
const enregistrer = (compte, jeton, canal = 'fcm') =>
  request(app).put('/api/telephones').set(auth(compte)).send({ jeton, canal })
const jetonsDe = async (id) => (await db.any(
  'SELECT jeton FROM telephones WHERE utilisateur_id = $1 ORDER BY vu_at DESC', [id])).map(t => t.jeton)
const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms))

async function attendre(condition) {
  for (let i = 0; i < 100 && !condition(); i++) await pause(20)
  expect(condition()).toBeTruthy()
}

async function creerCitoyen() {
  const res = await request(app).post('/api/auth/register').send({
    nom: 'Nomsecret', prenom: 'Tel', role: 'citoyen', password: 'password123',
    telephone: `+2438${String(Date.now()).slice(-6)}${String(++n).padStart(2, '0')}`,
    email: `telephones.${Date.now()}.${n}@alerte.cd`
  }).expect(201)
  return { token: res.body.data.token, utilisateurId: res.body.data.user.id }
}
const creerSos = async (citoyen) => (await request(app).post('/api/alertes').set(auth(citoyen))
  .send({ type_incident: 'medical', latitude: LIEU.lat, longitude: LIEU.lng }).expect(201)).body.data.alerte.id

afterEach(async () => {
  telephones.configurer({})
  await db.none(`UPDATE secouristes SET statut = 'hors_service', position = NULL
    WHERE position IS NOT NULL AND ST_X(position::geometry) = $1`, [LIEU.lng])
})

describe('Enregistrement', () => {
  test('réservé aux citoyens et secouristes connectés', async () => {
    const jeton = nouveauJeton()
    await request(app).put('/api/telephones').send({ jeton, canal: 'fcm' }).expect(401)
    await request(app).delete('/api/telephones').send({ jeton }).expect(401)
    await enregistrer(await creerAdmin(), jeton).expect(403)
    await request(app).delete('/api/telephones').set(auth(await creerAdmin())).send({ jeton }).expect(403)
    await enregistrer(await creerCitoyen(), jeton).expect(200)
    await enregistrer(await creerSecouriste(), nouveauJeton(), 'apns').expect(200)
  })

  test('jeton ou canal invalide refusé', async () => {
    const citoyen = await creerCitoyen()
    await enregistrer(citoyen, 'court').expect(400)
    await enregistrer(citoyen, 'x'.repeat(1025)).expect(400)
    await enregistrer(citoyen, 'a/../'.repeat(10)).expect(400)
    await enregistrer(citoyen, nouveauJeton(), 'autre').expect(400)
    expect(await jetonsDe(citoyen.utilisateurId)).toEqual([])
  })

  test('le téléphone suit le dernier compte, que l’ancien ne peut plus retirer', async () => {
    const [ancien, nouveau, jeton] = [await creerCitoyen(), await creerCitoyen(), nouveauJeton()]
    await enregistrer(ancien, jeton).expect(200)
    await enregistrer(nouveau, jeton).expect(200)
    expect(await jetonsDe(ancien.utilisateurId)).toEqual([])
    await request(app).delete('/api/telephones').set(auth(ancien)).send({ jeton }).expect(200)
    expect(await jetonsDe(nouveau.utilisateurId)).toEqual([jeton])
    await request(app).delete('/api/telephones').set(auth(nouveau)).send({ jeton }).expect(200)
    expect(await jetonsDe(nouveau.utilisateurId)).toEqual([])
  })

  test('cinq téléphones par compte, effacés après trente jours', async () => {
    const citoyen = await creerCitoyen()
    const jetons = Array.from({ length: 6 }, nouveauJeton)
    for (const jeton of jetons) await enregistrer(citoyen, jeton).expect(200)
    expect(await jetonsDe(citoyen.utilisateurId)).toEqual(jetons.slice(1).reverse())

    await db.none(`UPDATE telephones SET vu_at = NOW() - INTERVAL '31 days' WHERE jeton = $1`, [jetons[1]])
    await telephones.purger()
    expect(await jetonsDe(citoyen.utilisateurId)).toEqual(jetons.slice(2).reverse())
  })
})

describe('Envoi', () => {
  test('proposition au secouriste puis suivi du citoyen, sans donnée personnelle', async () => {
    const fcm = jest.fn().mockResolvedValue(true)
    const apns = jest.fn().mockResolvedValue(true)
    telephones.configurer({ fcm, apns })
    const sec = await creerSecouriste({ statut: 'en_service', position: LIEU })
    const citoyen = await creerCitoyen()
    const [telSec, telCit] = [nouveauJeton(), nouveauJeton()]
    await enregistrer(sec, telSec).expect(200)
    await enregistrer(citoyen, telCit, 'apns').expect(200)

    const alerteId = await creerSos(citoyen)
    await attendre(() => fcm.mock.calls.length === 1)
    const [telephone, message] = fcm.mock.calls[0]
    expect(telephone).toMatchObject({ jeton: telSec, role: 'secouriste' })
    expect(message).toMatchObject({ duree: 45, urgent: true, donnees: { type: 'proposition', alerte_id: alerteId } })
    expect(JSON.stringify(message)).not.toMatch(/Nomsecret|medical|-4\.4|18\.3/)

    await request(app).patch(`/api/alertes/${alerteId}/repondre`).set(auth(sec)).send({ decision: 'accepter' }).expect(200)
    for (const statut of ['en_cours', 'en_route', 'sur_place']) {
      await request(app).patch(`/api/alertes/${alerteId}/statut`).set(auth(sec)).send({ statut }).expect(200)
    }
    await attendre(() => apns.mock.calls.length === 3)
    expect(apns.mock.calls.map(([, m]) => m.donnees.type).sort()).toEqual(['en_cours', 'en_route', 'sur_place'])
    expect(apns.mock.calls[0][0]).toMatchObject({ jeton: telCit, role: 'citoyen' })
    expect(apns.mock.calls.some(([, m]) => m.urgent)).toBe(false)
    expect(fcm).toHaveBeenCalledTimes(1)
  })

  test('aucun secouriste : le citoyen est prévenu une seule fois', async () => {
    const fcm = jest.fn().mockResolvedValue(true)
    telephones.configurer({ fcm })
    const citoyen = await creerCitoyen()
    await enregistrer(citoyen, nouveauJeton()).expect(200)
    await creerSos(citoyen)
    await attendre(() => fcm.mock.calls.length === 1)
    expect(fcm.mock.calls[0][1].donnees.type).toBe('escalade')
  })

  test('compte suspendu ou téléphone oublié : aucun envoi', async () => {
    const fcm = jest.fn().mockResolvedValue(true)
    telephones.configurer({ fcm })
    const [suspendu, absent] = [await creerCitoyen(), await creerCitoyen()]
    await enregistrer(suspendu, nouveauJeton()).expect(200)
    await enregistrer(absent, nouveauJeton()).expect(200)
    await db.none('UPDATE utilisateurs SET actif = FALSE WHERE id = $1', [suspendu.utilisateurId])
    await db.none(`UPDATE telephones SET vu_at = NOW() - INTERVAL '31 days' WHERE utilisateur_id = $1`, [absent.utilisateurId])
    await telephones.prevenir(suspendu.utilisateurId, 'en_route', 'a1')
    await telephones.prevenir(absent.utilisateurId, 'en_route', 'a1')
    expect(fcm).not.toHaveBeenCalled()
  })

  test('téléphone désinscrit effacé ; une panne est réessayée une fois et n’efface rien', async () => {
    const citoyen = await creerCitoyen()
    const [mort, vivant] = [nouveauJeton(), nouveauJeton()]
    await enregistrer(citoyen, mort).expect(200)
    await enregistrer(citoyen, vivant).expect(200)
    const essais = []
    telephones.configurer({ fcm: async ({ jeton }) => {
      essais.push(jeton)
      if (jeton === mort) return false
      throw new Error('panne')
    } })
    const avis = jest.spyOn(console, 'warn').mockImplementation(() => {})
    await telephones.prevenir(citoyen.utilisateurId, 'en_route', 'a1')
    expect(essais.filter(j => j === mort)).toHaveLength(1)
    expect(essais.filter(j => j === vivant)).toHaveLength(2)
    expect(await jetonsDe(citoyen.utilisateurId)).toEqual([vivant])
    expect(JSON.stringify(avis.mock.calls)).not.toContain(vivant)
    avis.mockRestore()
  })

  test('un envoi bloqué ne retarde pas le SOS', async () => {
    telephones.configurer({ fcm: () => new Promise(() => {}) })
    const sec = await creerSecouriste({ statut: 'en_service', position: LIEU })
    await enregistrer(sec, nouveauJeton()).expect(200)
    const alerteId = await creerSos(await creerCitoyen())
    await db.none(`UPDATE tentatives_attribution SET created_at = NOW() - INTERVAL '1 minute' WHERE alerte_id = $1`, [alerteId])
    expect(await expirerPropositions()).toBeGreaterThanOrEqual(1)
  })
})

describe('Proposition qui n’est plus valable', () => {
  const annuler = (compte, id) => request(app).patch(`/api/alertes/${id}/annuler`).set(auth(compte)).expect(200)
  const accepter = (sec, id) => request(app).patch(`/api/alertes/${id}/repondre`).set(auth(sec))
    .send({ decision: 'accepter' }).expect(200)

  let recus, sec
  const types = () => recus.map(m => m.donnees.type)
  const dernier = () => recus[recus.length - 1]

  beforeEach(async () => {
    recus = []
    telephones.configurer({ fcm: async (_, message) => { recus.push(message); return true } })
    sec = await creerSecouriste({ statut: 'en_service', position: LIEU })
    await enregistrer(sec, nouveauJeton()).expect(200)
  })

  // Un SOS proposé à ce secouriste, et le repère de sa notification.
  async function proposer() {
    const citoyen = await creerCitoyen()
    const id = await creerSos(citoyen)
    await attendre(() => dernier()?.donnees.alerte_id === id)
    expect(dernier()).toMatchObject({ urgent: true, donnees: { type: 'proposition' } })
    // Un groupe par proposition dépasserait la limite de Firebase, téléphone éteint.
    expect(dernier().groupe).toBeUndefined()
    return { citoyen, id, repere: dernier().repere }
  }

  test('SOS annulé avant la réponse : remplacée sans bruit', async () => {
    const { citoyen, id, repere } = await proposer()
    await annuler(citoyen, id)
    await attendre(() => recus.length === 2)
    expect(dernier()).toMatchObject({
      titre: 'SOS annulé', texte: expect.stringMatching(/^Ne partez pas\./), repere, silencieux: true, remplace: true, urgent: false,
      donnees: { type: 'proposition_annulee', alerte_id: id, silencieux: 'oui' }
    })
    expect(JSON.stringify(dernier())).not.toMatch(/Nomsecret|medical/)
  })

  test('délai dépassé : remplacée sans bruit, et reproposée sous un autre repère', async () => {
    const { id, repere } = await proposer()
    await db.none(`UPDATE tentatives_attribution SET created_at = NOW() - INTERVAL '1 minute' WHERE alerte_id = $1`, [id])
    await expirerPropositions()
    await attendre(() => recus.length === 2)
    expect(dernier()).toMatchObject({
      titre: 'Proposition expirée', texte: expect.stringMatching(/^Ne partez pas\./), repere,
      silencieux: true, remplace: true, donnees: { type: 'proposition_expiree' }
    })

    await db.none(`UPDATE tentatives_attribution SET decided_at = NOW() - INTERVAL '1 hour' WHERE alerte_id = $1`, [id])
    await db.none(`UPDATE alertes SET created_at = NOW() - INTERVAL '10 minutes' WHERE id = $1`, [id])
    await relancerAlertesSansSecouriste()
    await attendre(() => recus.length === 3)
    expect(dernier().donnees).toEqual({ type: 'proposition', alerte_id: id })
    expect(dernier().repere).not.toBe(repere)
  })

  test('SOS annulé après l’acceptation : le téléphone sonne', async () => {
    const { citoyen, id, repere } = await proposer()
    await accepter(sec, id)
    await annuler(citoyen, id)
    await attendre(() => recus.length === 2)
    expect(dernier()).toMatchObject({
      titre: 'SOS annulé, ne partez pas', repere, urgent: true, donnees: { type: 'mission_annulee', alerte_id: id }
    })
    expect(dernier().silencieux).toBeUndefined()
    expect(dernier().remplace).toBeUndefined()
  })

  test('un autre signalement du même incident reste actif : jamais « ne partez pas »', async () => {
    const premier = await proposer()
    await accepter(sec, premier.id)
    const second = await creerCitoyen()
    const lie = await creerSos(second)
    await attendre(() => types().includes('alerte_liee'))

    await annuler(second, lie)
    await attendre(() => types().includes('signalement_annule'))
    expect(JSON.stringify(dernier())).not.toMatch(/ne partez pas/i)
    expect(dernier().urgent).toBe(false)

    // Le dernier signalement est annulé à son tour : là seulement, l'intervention s'arrête.
    await annuler(premier.citoyen, premier.id)
    await attendre(() => types().includes('mission_annulee'))
    expect(dernier().donnees.alerte_id).toBe(premier.id)
  })

  test('annulée par un administrateur : prévenu ; par le secouriste lui-même : non', async () => {
    const statut = (compte, id) => request(app).patch(`/api/alertes/${id}/statut`).set(auth(compte)).send({ statut: 'annulee' }).expect(200)
    const premier = await proposer()
    await accepter(sec, premier.id)
    await statut(await creerAdmin(), premier.id)
    await attendre(() => types().includes('mission_annulee'))

    const second = await proposer()
    await accepter(sec, second.id)
    const avant = recus.length
    await statut(sec, second.id)
    await pause(200)
    expect(recus).toHaveLength(avant)
  })
})
