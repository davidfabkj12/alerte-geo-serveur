const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

jest.mock('../../src/config/mqtt', () => ({
  connect: jest.fn(), publish: jest.fn().mockReturnValue(true),
  getClient: jest.fn(), disconnect: jest.fn()
}))

const courriel = require('../../src/config/courriel')
const photo = require('../../src/services/photoDisparition')
const { creerSecouriste, creerAdmin } = require('../helpers/secouristeTest')

const PASSE = 'motdepasse1'
const LIEU = { latitude: -11.664321, longitude: 27.479876 }
let n = 0
let boite
const appel = (methode, route, token, corps) =>
  request(app)[methode]('/api' + route).set('Authorization', `Bearer ${token}`).send(corps)
const numeroLibre = () => `+24397${String(Date.now()).slice(-5)}${String(++n).padStart(2, '0')}`

async function creerCitoyen(extra = {}) {
  const telephone = extra.telephone || numeroLibre()
  const email = `compte.${Date.now()}.${++n}@alerte.cd`
  const res = await request(app).post('/api/auth/register')
    .send({ nom: 'Mukendi', prenom: 'Awa', role: 'citoyen', password: PASSE, email, telephone }).expect(201)
  const { user, token } = res.body.data
  const { id: citoyenId } = await db.one('SELECT id FROM citoyens WHERE utilisateur_id = $1', [user.id])
  return { id: user.id, citoyenId, token, email, telephone }
}

async function creerAlerte(citoyenId, secouristeId, statut = 'cloture') {
  const { id } = await db.one(`
    INSERT INTO alertes (citoyen_id, secouriste_id, type_incident, statut, localisation, latitude, longitude,
      description, precision_m, position_at, prise_en_charge_at, cloture_at, rapport_texte, rapport_at)
    VALUES ($1, $2, 'medical', $3, ST_SetSRID(ST_MakePoint($5, $4), 4326), $4, $5, 'Porte bleue, chez Awa',
      12, NOW(), NOW(), CASE WHEN $3 = 'cloture' THEN NOW() END, 'Conduite à l''hôpital', NOW())
    RETURNING id
  `, [citoyenId, secouristeId, statut, LIEU.latitude, LIEU.longitude])
  return id
}

const PORTRAIT = '11111111-1111-4111-8111-111111111111.jpg'
async function creerFiche(citoyenId) {
  const ville = await db.one(`INSERT INTO villes (nom, numero_urgence, centre, rayon_metres)
    VALUES ('Ville fictive', '000', ST_SetSRID(ST_MakePoint(27.48, -11.66), 4326), 20000) RETURNING id`)
  const { id } = await db.one(`INSERT INTO disparitions (declarant_id, ville_id, statut, prenom, age, mineur, signalement,
      dernier_lieu, disparition_at, telephone_famille, photo_fichier, diffusion_at, expiration_at)
    VALUES ($1, $2, 'non_verifiee', 'Patrick', 9, true, 'Chemise bleue', 'Gare', NOW(), '0990000000', $3,
      NOW(), NOW() + INTERVAL '1 day') RETURNING id`, [citoyenId, ville.id, PORTRAIT])
  return id
}

beforeEach(() => {
  boite = []
  courriel.activer(async message => { boite.push(message) })
})
afterAll(() => courriel.activer(null))

describe('Corriger son compte', () => {
  test('nom et numéro changent, le reste ne bouge pas', async () => {
    const c = await creerCitoyen()
    const telephone = numeroLibre()
    const res = await appel('patch', '/auth/me', c.token, { telephone }).expect(200)
    expect(res.body.data).toMatchObject({ telephone, nom: 'Mukendi', prenom: 'Awa', email: c.email })
    expect(res.body.data).not.toHaveProperty('mot_de_passe_hash')
    await appel('patch', '/auth/me', c.token, { nom: '  Kabeya ' }).expect(200)
    const moi = await appel('get', '/auth/me', c.token).expect(200)
    expect(moi.body.data).toMatchObject({ telephone, nom: 'Kabeya' })
  })

  test('un numéro déjà pris est refusé, même écrit autrement', async () => {
    const c = await creerCitoyen()
    const autre = await creerCitoyen()
    await appel('patch', '/auth/me', c.token, { telephone: autre.telephone }).expect(409)
    await appel('patch', '/auth/me', c.token, { telephone: '0' + autre.telephone.slice(4) }).expect(409)
    await appel('patch', '/auth/me', c.token, { telephone: '0' + c.telephone.slice(4) }).expect(200)
  })

  test('demandes invalides et rôles sans droit', async () => {
    const c = await creerCitoyen()
    for (const corps of [{}, { nom: ' ' }, { telephone: '12' }, { nom: 'x'.repeat(101) }, { role: 'admin' }]) {
      await appel('patch', '/auth/me', c.token, corps).expect(400)
    }
    const sec = await creerSecouriste()
    await appel('patch', '/auth/me', sec.token, { nom: 'Autre' }).expect(403)
    await appel('patch', '/auth/email', sec.token, { email: 'a@b.cd', password: 'x' }).expect(403)
    await request(app).patch('/api/auth/me').send({ nom: 'Autre' }).expect(401)
  })

  test('nouvelle adresse : mot de passe exigé, ancien code sans effet, ancienne adresse prévenue', async () => {
    const c = await creerCitoyen()
    await appel('post', '/auth/email/code', c.token).expect(200)
    const code = boite[0].text.match(/\b\d{6}\b/)[0]
    const email = `nouvelle.${Date.now()}@alerte.cd`
    // 403 et non 401 : l'application resterait déconnectée pour une faute de frappe.
    await appel('patch', '/auth/email', c.token, { email, password: 'faux' }).expect(403)

    const res = await appel('patch', '/auth/email', c.token, { email, password: PASSE }).expect(200)
    // Moins d'une minute après le premier code : aucun second envoi.
    expect(res.body.data).toMatchObject({ email, email_verifie: false, code_envoye: false })
    await appel('post', '/auth/email/verifier', c.token, { code }).expect(400)
    expect(boite).toHaveLength(1)

    await db.none(`UPDATE utilisateurs SET email_verifie_at = NOW() WHERE id = $1`, [c.id])
    await db.none(`UPDATE codes_email SET envoye_at = NOW() - INTERVAL '2 minutes' WHERE utilisateur_id = $1`, [c.id])
    const suite = await appel('patch', '/auth/email', c.token, { email: `x.${email}`, password: PASSE }).expect(200)
    expect(suite.body.data).toMatchObject({ email_verifie: false, code_envoye: true })
    expect(boite.slice(1).map(m => m.to).sort()).toEqual([email, `x.${email}`].sort())
    await request(app).post('/api/auth/login').send({ email: `x.${email}`, password: PASSE }).expect(200)
  })

  test('adresse déjà prise : refusée, l’ancienne reste', async () => {
    const c = await creerCitoyen()
    const autre = await creerCitoyen()
    await appel('patch', '/auth/email', c.token, { email: autre.email, password: PASSE }).expect(409)
    expect((await appel('get', '/auth/me', c.token)).body.data.email).toBe(c.email)
  })
})

describe('Supprimer son compte', () => {
  const supprimer = (token, password = PASSE) => appel('post', '/auth/suppression', token, { password })

  test('plus rien ne désigne la personne, les secours gardent le type, l’heure, la zone et le rapport', async () => {
    const c = await creerCitoyen()
    const proche = await creerCitoyen()
    const sec = await creerSecouriste()
    const alerteId = await creerAlerte(c.citoyenId, sec.secouristeId)
    const { created_at } = await db.one('SELECT created_at FROM alertes WHERE id = $1', [alerteId])
    await db.none(`INSERT INTO historique_incidents (alerte_id, localisation, type_incident)
      SELECT id, localisation, type_incident FROM alertes WHERE id = $1`, [alerteId])
    await db.none(`INSERT INTO tentatives_attribution (alerte_id, secouriste_id, statut, distance_metres)
      VALUES ($1, $2, 'acceptee', 1437)`, [alerteId, sec.secouristeId])
    await db.none('INSERT INTO alertes_proches (alerte_id, utilisateur_id) VALUES ($1, $2)', [alerteId, proche.id])
    await db.none(`INSERT INTO proches (citoyen_id, proche_utilisateur_id, statut_invitation)
      VALUES ($1, $2, 'accepte'), ($3, $4, 'accepte')`, [c.citoyenId, proche.id, proche.citoyenId, c.id])
    await db.none(`INSERT INTO telephones (jeton, utilisateur_id, canal) VALUES ($1, $2, 'fcm')`,
      [`compte-${Date.now()}`.padEnd(40, 'x'), c.id])
    await db.none('UPDATE utilisateurs SET email_verifie_at = NOW() WHERE id = $1', [c.id])

    await supprimer(c.token).expect(200)

    const alerte = await db.one(`SELECT *, ST_X(localisation) AS x, ST_Y(localisation) AS y FROM alertes WHERE id = $1`, [alerteId])
    expect(alerte).toMatchObject({
      citoyen_id: null, description: null, precision_m: null, position_at: null,
      type_incident: 'medical', created_at, rapport_texte: 'Conduite à l\'hôpital',
      latitude: -11.66, longitude: 27.48, x: 27.48, y: -11.66
    })
    expect(await db.one('SELECT ST_X(localisation) AS x FROM historique_incidents WHERE alerte_id = $1', [alerteId]))
      .toEqual({ x: 27.48 })
    expect(await db.one('SELECT distance_metres FROM tentatives_attribution WHERE alerte_id = $1', [alerteId]))
      .toEqual({ distance_metres: 1000 })
    for (const requete of [
      'SELECT 1 FROM utilisateurs WHERE id = $1', 'SELECT 1 FROM citoyens WHERE utilisateur_id = $1',
      'SELECT 1 FROM telephones WHERE utilisateur_id = $1', 'SELECT 1 FROM proches WHERE proche_utilisateur_id = $1'
    ]) expect(await db.any(requete, [c.id])).toEqual([])
    expect(await db.any('SELECT 1 FROM alertes_proches WHERE alerte_id = $1', [alerteId])).toEqual([])
    expect(boite.map(m => m.to)).toEqual([c.email])
    // Demande faite dans l'application ou sur la page web : le message ne dit pas où.
    expect(boite[0].text).toMatch(/comme demandé\.$/)

    // Le secouriste et l'administrateur lisent encore l'intervention, sans nom.
    const historique = await appel('get', '/secouristes/mon-historique', sec.token).expect(200)
    expect(historique.body.data).toHaveLength(1)
    expect(historique.body.data[0]).toMatchObject({ id: alerteId, citoyen_nom: null, citoyen_telephone: null, latitude: -11.66 })
    const admin = await creerAdmin()
    const detail = await appel('get', `/alertes/${alerteId}`, admin.token).expect(200)
    expect(detail.body.data).toMatchObject({ citoyen_nom: null, description: null })
    const liste = await appel('get', '/alertes?limite=100', admin.token).expect(200)
    expect(liste.body.data.some(a => a.id === alerteId)).toBe(true)

    // Demande renvoyée après une réponse perdue, puis nouveau compte avec le même numéro.
    await supprimer(c.token).expect(401)
    await creerCitoyen({ telephone: c.telephone })
  })

  test('mauvais mot de passe ou rôle sans droit : rien ne change', async () => {
    const c = await creerCitoyen()
    await supprimer(c.token, 'faux').expect(403)
    await appel('post', '/auth/suppression', c.token, {}).expect(400)
    await appel('get', '/auth/me', c.token).expect(200)
    await supprimer((await creerSecouriste()).token).expect(403)
    await supprimer((await creerAdmin()).token).expect(403)
    await request(app).post('/api/auth/suppression').send({ password: PASSE }).expect(401)
  })

  test('refusé pendant un SOS', async () => {
    const c = await creerCitoyen()
    const alerteId = await creerAlerte(c.citoyenId, null, 'en_attente')
    const res = await supprimer(c.token).expect(409)
    expect(res.body.message).toMatch(/en cours/)
    const { description } = await db.one('SELECT description FROM alertes WHERE id = $1', [alerteId])
    expect(description).toMatch(/Awa/)
    await appel('patch', `/alertes/${alerteId}/annuler`, c.token).expect(200)
    await supprimer(c.token).expect(200)
  })

  test('un SOS lancé pendant la suppression n’est jamais accepté puis perdu', async () => {
    const c = await creerCitoyen()
    const fiche = await creerFiche(c.citoyenId)
    let sos, fin
    await db.tx(async t => {
      // La fiche retenue ici arrête la suppression juste après son contrôle des SOS en cours.
      await t.one('SELECT id FROM disparitions WHERE id = $1 FOR UPDATE', [fiche])
      fin = supprimer(c.token).then(r => r)
      const bloquees = () => db.one(`SELECT COUNT(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`)
      for (let i = 0; i < 100 && !(await bloquees()).n; i++) await new Promise(r => setTimeout(r, 20))
      sos = appel('post', '/alertes', c.token, { type_incident: 'medical', ...LIEU }).then(r => r)
      await new Promise(r => setTimeout(r, 200))
    })
    expect((await fin).status).toBe(200)
    expect((await sos).status).not.toBe(201)
    expect(await db.any(`SELECT 1 FROM alertes WHERE citoyen_id IS NULL AND statut = 'en_attente'`)).toEqual([])
  })

  test('un signalement diffusé est retiré, sa photo effacée', async () => {
    const c = await creerCitoyen()
    const effacer = jest.spyOn(photo, 'supprimer').mockResolvedValue()
    const fiche = await creerFiche(c.citoyenId)
    await supprimer(c.token).expect(200)
    expect(await db.one('SELECT statut, declarant_id, telephone_famille, photo_fichier FROM disparitions WHERE id = $1', [fiche]))
      .toEqual({ statut: 'retiree', declarant_id: null, telephone_famille: null, photo_fichier: null })
    expect(await db.one(`SELECT evenement FROM diffusion_disparitions WHERE disparition_id = $1 AND canal = 'fcm'`, [fiche]))
      .toEqual({ evenement: 'retiree' })
    expect(effacer).toHaveBeenCalledWith(PORTRAIT)
    effacer.mockRestore()
  })
})
