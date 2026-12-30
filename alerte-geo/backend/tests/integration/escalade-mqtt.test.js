/**
 * Étape 2 de l'audit (AUDIT.md §4) :
 * - escalade d'une alerte sans secouriste disponible, relance automatique, rayon
 *   maximal de dispatch ;
 * - position du secouriste diffusée seulement au citoyen secouru ;
 * - identifiants MQTT personnels (login, /auth/mqtt, fichier pour Mosquitto).
 *
 * Les incidents sont placés dans des zones isolées (loin de Lubumbashi, où les
 * autres suites laissent des secouristes en service) pour que le dispatch ne
 * dépende que des secouristes créés ici.
 */
const request = require('supertest')
const crypto  = require('crypto')
const fs      = require('fs')
const os      = require('os')
const path    = require('path')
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
const { relancerAlertesSansSecouriste } = require('../../src/services/alerteService')
const { synchroniserMqtt, motDePasseMqtt } = require('../../src/services/mqttIdentifiants')
const courriel = require('../../src/config/courriel')
const { creerSecouriste, creerOrganisationVerifiee } = require('../helpers/secouristeTest')

// Zones isolées (est de la RDC), une par scénario.
const ZONE_ESCALADE = { lat: 3.10, lng: 25.10 }
const ZONE_RAYON    = { lat: 3.50, lng: 26.50 }
const ZONE_JOURNAL_ENVOI   = { lat: 3.90, lng: 27.50 }
const ZONE_JOURNAL_RELANCE = { lat: 4.30, lng: 28.50 }

let n = 0
function uid() { n++; return `${Date.now()}${n}` }

async function creerCitoyen() {
  const k = uid()
  const u = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Cit', 'Etape2', $1, $2, 'x', 'citoyen') RETURNING id`,
    [`+243940${k.slice(-7)}`, `cit.etape2.${k}@alerte.cd`]
  )
  await db.none('INSERT INTO citoyens (utilisateur_id) VALUES ($1)', [u.id])
  return { utilisateurId: u.id, token: generateToken({ id: u.id, role: 'citoyen' }) }
}

function envoyerAlerte(token, { lat, lng }) {
  return request(app)
    .post('/api/alertes')
    .set('Authorization', `Bearer ${token}`)
    .send({ type_incident: 'medical', latitude: lat, longitude: lng, description: 'etape2' })
}

afterAll(async () => {
  await db.none(`DELETE FROM historique_incidents WHERE alerte_id IN (SELECT id FROM alertes WHERE description = 'etape2')`)
  await db.none(`DELETE FROM alertes WHERE description = 'etape2'`)
  // Les secouristes de cette suite sont dans des zones isolées : on les sort du
  // service pour ne pas fausser d'autres suites.
  await db.none(`UPDATE secouristes SET statut = 'hors_service'
                 WHERE ST_Y(position::geometry) > 0`)
  await db.none(`DELETE FROM utilisateurs WHERE email LIKE 'cit.etape2.%' OR email LIKE 'etape2.%'`)
})

describe('Escalade : aucun secouriste disponible', () => {

  test('le citoyen est prévenu une seule fois, puis l\'alerte est proposée dès qu\'un secouriste arrive', async () => {
    const cit = await creerCitoyen()
    publish.mockClear()

    const res = await envoyerAlerte(cit.token, ZONE_ESCALADE)
    expect(res.status).toBe(201)
    expect(res.body.data.secouriste).toBeNull()
    const alerteId = res.body.data.alerte.id

    const a = await db.one('SELECT escaladee_at FROM alertes WHERE id = $1', [alerteId])
    expect(a.escaladee_at).not.toBeNull()
    expect(publish).toHaveBeenCalledWith(
      `notifications/citoyen/${cit.utilisateurId}`,
      expect.objectContaining({ alerte_id: alerteId, escalade: 'aucun_secouriste' }),
      expect.anything()
    )

    // L'app retrouve l'état après un redémarrage.
    const mes = await request(app).get('/api/alertes/mes-alertes').set('Authorization', `Bearer ${cit.token}`)
    expect(mes.body.data.find(x => x.id === alerteId).escaladee).toBe(true)

    // Le balayage réessaie : toujours personne, et pas de second message au citoyen.
    await db.none(`UPDATE alertes SET created_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [alerteId])
    publish.mockClear()
    await relancerAlertesSansSecouriste()
    expect(publish).not.toHaveBeenCalledWith(
      `notifications/citoyen/${cit.utilisateurId}`, expect.anything(), expect.anything())

    // Un secouriste passe en service à proximité : il reçoit la proposition.
    const sec = await creerSecouriste({
      statut: 'en_service',
      position: { lat: ZONE_ESCALADE.lat + 0.01, lng: ZONE_ESCALADE.lng }
    })
    await relancerAlertesSansSecouriste()
    expect(publish).toHaveBeenCalledWith(
      `notifications/secouriste/${sec.utilisateurId}`,
      expect.objectContaining({ type: 'nouvelle_alerte', alerte_id: alerteId }),
      expect.anything()
    )

    // Pas de seconde proposition tant que la première est ouverte.
    await relancerAlertesSansSecouriste()
    const ouvertes = await db.one(
      `SELECT COUNT(*)::int AS n FROM tentatives_attribution WHERE alerte_id = $1 AND statut = 'proposee'`,
      [alerteId])
    expect(ouvertes.n).toBe(1)
  })

  test('un secouriste au-delà du rayon maximal (25 km) n\'est pas sollicité', async () => {
    // ~30 km au nord de l'incident.
    await creerSecouriste({ statut: 'en_service', position: { lat: ZONE_RAYON.lat + 0.27, lng: ZONE_RAYON.lng } })
    const cit = await creerCitoyen()

    const res = await envoyerAlerte(cit.token, ZONE_RAYON)
    expect(res.status).toBe(201)
    expect(res.body.data.secouriste).toBeNull()
  })
})

describe('Journal des propositions : identifiants, sans nom', () => {
  let journal
  beforeEach(() => { journal = jest.spyOn(console, 'log').mockImplementation(() => {}) })
  afterEach(() => journal.mockRestore())
  const lignes = () => journal.mock.calls.map(args => args.join(' '))

  test('le premier envoi écrit une ligne par identifiants, sans le nom du secouriste', async () => {
    const sec = await creerSecouriste({
      statut: 'en_service',
      position: { lat: ZONE_JOURNAL_ENVOI.lat + 0.01, lng: ZONE_JOURNAL_ENVOI.lng }
    })
    const cit = await creerCitoyen()
    const res = await envoyerAlerte(cit.token, ZONE_JOURNAL_ENVOI)
    expect(res.status).toBe(201)
    const alerteId = res.body.data.alerte.id

    expect(lignes()).toContainEqual(
      expect.stringMatching(new RegExp(`^Alerte ${alerteId} proposée → secouriste ${sec.secouristeId} \\(\\d+ m\\)$`)))
    expect(lignes().join('\n')).not.toContain('Sec Helper')
  })

  test('la relance par le balayage écrit aussi sa ligne', async () => {
    const cit = await creerCitoyen()
    const res = await envoyerAlerte(cit.token, ZONE_JOURNAL_RELANCE)
    expect(res.body.data.secouriste).toBeNull()
    const alerteId = res.body.data.alerte.id
    await db.none(`UPDATE alertes SET created_at = NOW() - INTERVAL '1 minute' WHERE id = $1`, [alerteId])

    const sec = await creerSecouriste({
      statut: 'en_service',
      position: { lat: ZONE_JOURNAL_RELANCE.lat + 0.01, lng: ZONE_JOURNAL_RELANCE.lng }
    })
    await relancerAlertesSansSecouriste()

    expect(lignes()).toContainEqual(
      expect.stringMatching(new RegExp(`^Alerte ${alerteId} re-proposée → secouriste ${sec.secouristeId} \\(\\d+ m, 0 refus\\)$`)))
    expect(lignes().join('\n')).not.toContain('Sec Helper')
  })
})

describe('Position du secouriste : seulement au citoyen secouru', () => {

  test('pendant une intervention, la position part sur suivi/citoyen/{id} du citoyen', async () => {
    const sec = await creerSecouriste({ statut: 'en_intervention' })
    const cit = await creerCitoyen()
    const c = await db.one('SELECT id FROM citoyens WHERE utilisateur_id = $1', [cit.utilisateurId])
    const alerte = await db.one(
      `INSERT INTO alertes (citoyen_id, secouriste_id, type_incident, statut, localisation, latitude, longitude, description)
       VALUES ($1, $2, 'medical', 'en_route', ST_SetSRID(ST_MakePoint(25.1, 3.1), 4326), 3.1, 25.1, 'etape2')
       RETURNING id`, [c.id, sec.secouristeId])
    publish.mockClear()

    const res = await request(app)
      .patch('/api/secouristes/position')
      .set('Authorization', `Bearer ${sec.token}`)
      .send({ latitude: 3.11, longitude: 25.12 })

    expect(res.status).toBe(200)
    expect(publish).toHaveBeenCalledTimes(1)
    expect(publish).toHaveBeenCalledWith(
      `suivi/citoyen/${cit.utilisateurId}`,
      expect.objectContaining({ alerte_id: alerte.id, secouriste_id: sec.utilisateurId, latitude: 3.11 }),
      expect.objectContaining({ qos: 0 })
    )
  })
})

describe('Identifiants MQTT personnels', () => {
  const fichier = path.join(os.tmpdir(), `passwd-test-${process.pid}`)

  beforeAll(() => {
    process.env.MQTT_IDENTIFIANTS_SECRET = 'secret-de-test-mqtt'
    process.env.MQTT_PASSWD_FILE = fichier
  })
  afterAll(() => {
    delete process.env.MQTT_IDENTIFIANTS_SECRET
    delete process.env.MQTT_PASSWD_FILE
    fs.rmSync(fichier, { force: true })
  })

  test('inscription et /auth/mqtt renvoient nom = id et mot de passe dérivé', async () => {
    const k = uid()
    const reg = await request(app).post('/api/auth/register').send({
      nom: 'Mqtt', prenom: 'Etape2', telephone: `+243950${k.slice(-7)}`,
      email: `etape2.${k}@alerte.cd`, password: 'motdepasse123'
    })
    expect(reg.status).toBe(201)
    const { user, token, mqtt } = reg.body.data
    expect(mqtt).toEqual({ username: user.id, password: motDePasseMqtt(user.id) })

    const res = await request(app).get('/api/auth/mqtt').set('Authorization', `Bearer ${token}`)
    expect(res.status).toBe(200)
    expect(res.body.data).toEqual(mqtt)
  })

  test('le fichier pour Mosquitto contient les comptes actifs, hachés, et pas les suspendus', async () => {
    const actif    = await creerCitoyen()
    const suspendu = await creerCitoyen()
    await db.none('UPDATE utilisateurs SET actif = FALSE WHERE id = $1', [suspendu.utilisateurId])

    await synchroniserMqtt()
    const lignes = fs.readFileSync(fichier, 'utf8').trim().split('\n')
    const ligneActif = lignes.find(l => l.startsWith(`${actif.utilisateurId}:`))
    expect(ligneActif).toBeDefined()
    expect(lignes.some(l => l.startsWith(`${suspendu.utilisateurId}:`))).toBe(false)

    // Format Mosquitto $7$ (PBKDF2-SHA512) vérifiable avec le mot de passe dérivé.
    const [, , iterations, sel, hash] = ligneActif.split(':')[1].split('$')
    const calcule = crypto.pbkdf2Sync(
      motDePasseMqtt(actif.utilisateurId), Buffer.from(sel, 'base64'), +iterations, 64, 'sha512')
    expect(calcule.toString('base64')).toBe(hash)
  })

  // Vrai si le broker accepterait ce mot de passe d'après la liste écrite.
  function accepte({ username, password }) {
    const ligne = fs.readFileSync(process.env.MQTT_PASSWD_FILE, 'utf8').split('\n').find(l => l.startsWith(username))
    if (!ligne) return false
    const [, , iterations, sel, hash] = ligne.split(':')[1].split('$')
    return crypto.pbkdf2Sync(password, Buffer.from(sel, 'base64'), +iterations, 64, 'sha512').toString('base64') === hash
  }
  // La route n'attend pas la synchronisation : l'ancien accès doit disparaître sans autre appel.
  async function attendreRefus(mqtt) {
    for (let i = 0; i < 100 && accepte(mqtt); i++) await new Promise(r => setTimeout(r, 20))
    expect(accepte(mqtt)).toBe(false)
  }
  const connexion = async (email, password) =>
    (await request(app).post('/api/auth/login').send({ email, password }).expect(200)).body.data

  test('mot de passe oublié : ancien accès MQTT refusé, nouveau accepté, autres comptes inchangés', async () => {
    const k = uid()
    const email = `mqtt.revoque.${k}@alerte.cd`
    const inscrit = (await request(app).post('/api/auth/register').send({
      nom: 'Mqtt', prenom: 'Revoque', telephone: `+243940${k.slice(-7)}`, email, password: 'ancienpass1'
    }).expect(201)).body.data
    const autre = await creerCitoyen()
    const autreAcces = { username: autre.utilisateurId, password: motDePasseMqtt(autre.utilisateurId) }
    await synchroniserMqtt()
    expect(accepte(inscrit.mqtt)).toBe(true)
    // Une session ouverte ne change pas d'accès à chaque connexion.
    expect((await connexion(email, 'ancienpass1')).mqtt).toEqual(inscrit.mqtt)

    let code
    courriel.activer(async m => { code = code || m.text.match(/\b\d{6}\b/)?.[0] })
    try {
      await request(app).post('/api/auth/mot-de-passe/code').send({ email }).expect(200)
      for (let i = 0; i < 100 && !code; i++) await new Promise(r => setTimeout(r, 20))
      await request(app).post('/api/auth/mot-de-passe').send({ email, code, password: 'nouveaupass1' }).expect(200)
    } finally {
      courriel.activer(null)
    }
    await attendreRefus(inscrit.mqtt)

    const { token, mqtt, user } = await connexion(email, 'nouveaupass1')
    expect(accepte(mqtt)).toBe(true)
    expect(user).not.toHaveProperty('version_session')
    const relu = await request(app).get('/api/auth/mqtt').set('Authorization', `Bearer ${token}`).expect(200)
    expect(relu.body.data).toEqual(mqtt)
    await request(app).get('/api/auth/mqtt').set('Authorization', `Bearer ${inscrit.token}`).expect(401)
    expect(accepte(autreAcces)).toBe(true)
  })

  test('mot de passe réinitialisé par l’organisation : ancien accès MQTT du secouriste refusé', async () => {
    const org = await creerOrganisationVerifiee()
    const sec = await creerSecouriste({ organisationId: org.organisationId })
    const ancien = { username: sec.utilisateurId, password: motDePasseMqtt(sec.utilisateurId) }
    await synchroniserMqtt()
    expect(accepte(ancien)).toBe(true)

    const reset = await request(app).post(`/api/organisations/secouristes/${sec.secouristeId}/reset-mdp`)
      .set('Authorization', `Bearer ${generateToken({ id: org.utilisateurId, role: 'organisation' })}`).expect(200)
    await attendreRefus(ancien)
    const { email } = await db.one('SELECT email FROM utilisateurs WHERE id = $1', [sec.utilisateurId])
    expect(accepte((await connexion(email, reset.body.data.motDePasse)).mqtt)).toBe(true)
  })
})
