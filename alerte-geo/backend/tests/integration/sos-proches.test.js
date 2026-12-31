const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

jest.mock('../../src/config/mqtt', () => ({
  connect: jest.fn(), publish: jest.fn().mockReturnValue(true),
  getClient: jest.fn(), disconnect: jest.fn()
}))

const { publish } = require('../../src/config/mqtt')
const telephones = require('../../src/services/telephoneService')
const { creerSecouriste, creerAdmin, creerOrganisationVerifiee } = require('../helpers/secouristeTest')

// Loin des autres jeux de test : seuls les secouristes créés ici sont à portée.
const LIEU = { latitude: -6.7, longitude: 21.4 }
const INCONNU = '00000000-0000-4000-8000-000000000000'
let n = 0
let recus = []

const appel = (compte, methode, route, corps) => {
  const r = request(app)[methode](`/api${route}`).set({ Authorization: `Bearer ${compte.token}` })
  return corps ? r.send(corps) : r
}
const numeroNeuf = () => `+2438${String(Date.now()).slice(-6)}${String(++n).padStart(2, '0')}`

async function creerCitoyen(prenom, telephone = numeroNeuf()) {
  const res = await request(app).post('/api/auth/register').send({
    nom: 'Nomsecret', prenom, telephone, role: 'citoyen', password: 'password123',
    email: `sosproches.${Date.now()}.${++n}@alerte.cd`
  }).expect(201)
  const compte = { token: res.body.data.token, id: res.body.data.user.id, telephone, prenom }
  compte.jeton = `jeton-${prenom}-${Date.now()}-${n}`.padEnd(40, 'x')
  await appel(compte, 'put', '/telephones', { jeton: compte.jeton, canal: 'fcm' }).expect(200)
  return compte
}
const demander = (de, telephone, surnom = 'Surnom') => appel(de, 'post', '/proches', { telephone, surnom })
const invitations = async (compte) => (await appel(compte, 'get', '/proches/invitations').expect(200)).body.data
const reseau = async (compte) => (await appel(compte, 'get', '/proches').expect(200)).body.data
const sosDe = async (compte) => (await appel(compte, 'get', '/proches/alertes').expect(200)).body.data
const mesAlertes = async (compte) => (await appel(compte, 'get', '/alertes/mes-alertes').expect(200)).body.data
const repondre = (compte, id, reponse) => appel(compte, 'patch', `/proches/${id}`, { reponse })

async function relier(a, b, surnom) {
  const { id } = (await demander(a, b.telephone, surnom).expect(201)).body.data
  await repondre(b, id, 'accepte').expect(200)
  return id
}
const lancerSos = async (compte, type_incident = 'medical') =>
  (await appel(compte, 'post', '/alertes', { type_incident, ...LIEU }).expect(201)).body.data.alerte.id

const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms))
async function attendre(condition) {
  for (let i = 0; i < 100 && !condition(); i++) await pause(20)
  expect(condition()).toBeTruthy()
}
const recusPar = (compte) => recus.filter(r => r.jeton === compte.jeton)
const typesDe = (compte) => recusPar(compte).map(r => r.donnees.type)
const mqttVers = (compte) => publish.mock.calls.filter(([sujet]) => sujet === `proches/alerte/${compte.id}`)

let awa, didier
beforeEach(async () => {
  recus = []
  publish.mockClear()
  telephones.configurer({ fcm: async ({ jeton }, message) => { recus.push({ jeton, ...message }); return true } })
  awa = await creerCitoyen('Awa')
  didier = await creerCitoyen('Didier')
})
afterAll(async () => {
  telephones.configurer({})
  await db.none(`UPDATE alertes SET statut = 'annulee' WHERE longitude = $1 AND statut <> 'cloture'`, [LIEU.longitude])
})

describe('Droits', () => {
  const routes = [
    ['get', '/proches/alertes'], ['patch', `/proches/alertes/${INCONNU}`, { reponse: 'vu' }],
    ['patch', `/proches/${INCONNU}/reglages`, { sauf_agression: true }],
    ['post', `/proches/${INCONNU}/essai`], ['post', `/proches/essais/${INCONNU}/recu`],
    ['post', '/proches', { telephone: '+243970000009', surnom: 'X' }]
  ]
  test('routes réservées aux citoyens connectés', async () => {
    const autres = [await creerAdmin(), await creerSecouriste()]
    for (const [methode, route, corps] of routes) {
      await request(app)[methode](`/api${route}`).send(corps).expect(401)
      for (const compte of autres) await appel(compte, methode, route, corps).expect(403)
    }
  })
  test('ce qui n\'est pas à soi est introuvable', async () => {
    const lien = await relier(awa, didier)
    const tiers = await creerCitoyen('Tiers')
    const sos = await lancerSos(awa)
    for (const compte of [didier, tiers]) {
      await appel(compte, 'patch', `/proches/${lien}/reglages`, { sauf_agression: true }).expect(404)
      await appel(compte, 'post', `/proches/${lien}/essai`).expect(404)
      await appel(compte, 'delete', `/proches/${lien}`).expect(404)
    }
    expect(await sosDe(tiers)).toEqual([])
    for (const compte of [tiers, awa]) await appel(compte, 'patch', `/proches/alertes/${sos}`, { reponse: 'vu' }).expect(404)
    await appel(didier, 'patch', `/proches/alertes/${INCONNU}`, { reponse: 'vu' }).expect(404)
  })
  test('données invalides refusées', async () => {
    await demander(awa, '12').expect(400)
    await demander(awa, didier.telephone, ' ').expect(400)
    await demander(awa, didier.telephone, 'x'.repeat(41)).expect(400)
    await appel(awa, 'post', '/proches', { telephone: didier.telephone }).expect(400)
    await appel(awa, 'post', '/proches', { telephone: didier.telephone, surnom: 'D', email: 'a@alerte.cd' }).expect(400)
    await demander(awa, awa.telephone).expect(400)
    const lien = await relier(awa, didier)
    await appel(awa, 'patch', `/proches/${lien}/reglages`, {}).expect(400)
    await appel(awa, 'patch', `/proches/${lien}/reglages`, { sauf_agression: 'non' }).expect(400)
    await appel(didier, 'patch', `/proches/alertes/${INCONNU}`, { reponse: 'autre' }).expect(400)
  })
})

describe('Demande par numéro', () => {
  test('même réponse que le numéro soit inscrit, inconnu, ou à quelqu\'un qui a refusé', async () => {
    const forme = async (telephone) => {
      const { status, body } = await demander(awa, telephone, 'Didi')
      const { id, created_at, telephone: numero, ...reste } = body.data
      return { status, message: body.message, ...reste }
    }
    const inscrit = await forme(didier.telephone)
    expect(inscrit).toMatchObject({ status: 201, nom: 'Didi', prenom: '', email: '', proche_utilisateur_id: null, statut_invitation: 'invite' })
    expect(await forme(numeroNeuf())).toEqual(inscrit)

    const [demande] = await invitations(didier)
    await repondre(didier, demande.id, 'refuse').expect(200)
    const liste = await reseau(awa)
    expect(liste.map(p => [p.statut_invitation, p.reponse_at])).toEqual([['invite', null], ['invite', null]])
    expect(JSON.stringify(liste)).not.toMatch(/Nomsecret|Didier/)

    await appel(awa, 'delete', `/proches/${demande.id}`).expect(200)
    recus = []
    expect(await forme(didier.telephone)).toEqual(inscrit)
    expect(await invitations(didier)).toEqual([])
    // Par un autre moyen non plus.
    await appel(awa, 'post', '/proches', { utilisateur_id: didier.id }).expect(201)
    expect(await invitations(didier)).toEqual([])
    await pause(100)
    expect(recusPar(didier)).toEqual([])
  })

  test('renvoyée après une coupure : une seule demande, signalée une fois, sans nom à l\'écran', async () => {
    const local = '0' + didier.telephone.slice(4)
    const [a, b] = await Promise.all([demander(awa, local), demander(awa, didier.telephone)])
    expect(a.body.data.id).toBe(b.body.data.id)
    await demander(awa, didier.telephone).expect(200)
    expect(await invitations(didier)).toHaveLength(1)
    await attendre(() => recusPar(didier).length)
    await pause(100)
    expect(typesDe(didier)).toEqual(['invitation'])
    expect(JSON.stringify(recus)).not.toMatch(/Awa|Nomsecret/)
  })

  test('un compte créé après la demande la retrouve, même avec un numéro écrit autrement', async () => {
    const numero = numeroNeuf()
    await demander(awa, numero, 'Tantine').expect(201)
    const tantine = await creerCitoyen('Marie', numero.slice(1))
    const [demande] = await invitations(tantine)
    expect(demande).toMatchObject({ prenom: 'Awa', telephone: awa.telephone })
    await repondre(tantine, demande.id, 'accepte').expect(200)
    expect(await reseau(awa)).toEqual([expect.objectContaining({ prenom: 'Marie', surnom: 'Tantine', statut_invitation: 'accepte' })])
  })

  test('vingt proches au plus', async () => {
    const { id } = await db.one('SELECT id FROM citoyens WHERE utilisateur_id = $1', [awa.id])
    await db.none(`INSERT INTO proches (citoyen_id, telephone) SELECT $1, '+24380000' || LPAD(i::text, 4, '0') FROM generate_series(1, 20) i`, [id])
    await demander(awa, didier.telephone).expect(409)
  })
})

describe('Accord et retrait', () => {
  test('l\'accord vaut dans les deux sens, et répéter la réponse est sans effet', async () => {
    const id = await relier(awa, didier, 'Didi')
    await repondre(didier, id, 'accepte').expect(200)
    await repondre(didier, id, 'refuse').expect(404)
    expect((await reseau(awa)).map(p => p.proche_utilisateur_id)).toEqual([didier.id])
    expect((await reseau(didier)).map(p => p.proche_utilisateur_id)).toEqual([awa.id])
  })

  test('demandes croisées ou en double : un seul lien par sens, chacun garde son surnom', async () => {
    const deAwa = (await demander(awa, didier.telephone, 'Didi').expect(201)).body.data.id
    await appel(awa, 'post', '/proches', { utilisateur_id: didier.id }).expect(201)
    const deDidier = (await demander(didier, awa.telephone, 'Ma sœur').expect(201)).body.data.id
    const reponses = await Promise.all([repondre(didier, deAwa, 'accepte'), repondre(awa, deDidier, 'accepte')])
    expect(reponses.map(r => r.status)).toEqual([200, 200])
    expect((await reseau(awa)).map(p => [p.surnom, p.statut_invitation])).toEqual([['Didi', 'accepte']])
    expect((await reseau(didier)).map(p => [p.surnom, p.statut_invitation])).toEqual([['Ma sœur', 'accepte']])
  })

  test('retirer coupe les deux sens, y compris pendant un SOS', async () => {
    await relier(awa, didier)
    const sos = await lancerSos(awa)
    expect(await sosDe(didier)).toHaveLength(1)
    const [lien] = await reseau(didier)
    await appel(didier, 'delete', `/proches/${lien.id}`).expect(200)
    expect([await reseau(awa), await reseau(didier), await sosDe(didier)]).toEqual([[], [], []])
    await appel(didier, 'patch', `/proches/alertes/${sos}`, { reponse: 'viens' }).expect(404)
    await lancerSos(didier)
    expect(await sosDe(awa)).toEqual([])
  })

  test('qui a refusé peut encore demander lui-même', async () => {
    const { id } = (await demander(awa, didier.telephone).expect(201)).body.data
    await repondre(didier, id, 'refuse').expect(200)
    await relier(didier, awa)
    expect((await reseau(awa)).map(p => p.statut_invitation)).toEqual(['accepte'])
  })
})

describe('Pendant un SOS', () => {
  test('le proche est prévenu, voit le lieu, répond ; la victime le lit sans que son téléphone sonne', async () => {
    await relier(awa, didier, 'Didi')
    recus = []
    const sos = await lancerSos(awa)
    await attendre(() => recusPar(didier).length)
    expect(recusPar(didier)).toEqual([expect.objectContaining({
      titre: 'Awa a lancé un SOS', groupe: `sos-${sos}`, donnees: { type: 'proche_sos', alerte_id: sos }
    })])
    expect(JSON.stringify(recusPar(didier))).not.toMatch(/Nomsecret|medical|-6\.7/)
    // L'application Android d'origine garde le même message.
    expect(mqttVers(didier)).toEqual([[`proches/alerte/${didier.id}`, expect.objectContaining({
      alerte_id: sos, nom: 'Nomsecret', prenom: 'Awa', ...LIEU, type: 'medical' }), { qos: 2 }]])

    expect(await sosDe(didier)).toEqual([expect.objectContaining({
      alerte_id: sos, prenom: 'Awa', telephone: awa.telephone, statut: 'en_attente', en_cours: true,
      ne_pas_appeler: false, vu_at: null, reponse: null, position: expect.objectContaining(LIEU)
    })])
    const proches = async () => (await mesAlertes(awa))[0].proches
    expect(await proches()).toEqual([{ nom: 'Didi', vu_at: null, reponse: null }])

    recus = []
    await appel(didier, 'patch', `/proches/alertes/${sos}`, { reponse: 'vu' }).expect(200)
    const [{ vu_at }] = await proches()
    expect(vu_at).toBeTruthy()
    await appel(didier, 'patch', `/proches/alertes/${sos}`, { reponse: 'viens' }).expect(200)
    await appel(didier, 'patch', `/proches/alertes/${sos}`, { reponse: 'vu' }).expect(200)
    expect(await proches()).toEqual([{ nom: 'Didi', vu_at, reponse: 'viens' }])
    await pause(100)
    expect(recusPar(awa)).toEqual([])
  })

  test.each(['securite', 'autre'])('%s : ne pas appeler, et un proche écarté ne sait rien', async (type) => {
    const ecarte = await creerCitoyen('Paul')
    await relier(awa, didier)
    const lien = await relier(awa, ecarte)
    const regle = await appel(awa, 'patch', `/proches/${lien}/reglages`, { sauf_agression: true }).expect(200)
    expect(regle.body.data.sauf_agression).toBe(true)
    expect(JSON.stringify(await reseau(ecarte))).not.toMatch(/"sauf_agression":true/)
    recus = []
    await lancerSos(awa, type)
    await attendre(() => recusPar(didier).length)
    expect(recusPar(didier)[0].titre).toBe("SOS. N'appelez pas Awa")
    expect((await sosDe(didier))[0].ne_pas_appeler).toBe(true)
    await pause(100)
    expect([recusPar(ecarte), mqttVers(ecarte), await sosDe(ecarte)]).toEqual([[], [], []])
    expect((await mesAlertes(awa))[0].proches).toHaveLength(1)
  })

  test('écarté en cas d\'agression, il reste prévenu d\'une urgence médicale', async () => {
    const lien = await relier(awa, didier)
    await appel(awa, 'patch', `/proches/${lien}/reglages`, { sauf_agression: true }).expect(200)
    await lancerSos(awa, 'medical')
    expect(await sosDe(didier)).toHaveLength(1)
  })

  test('l\'écarter pendant le SOS lui cache aussitôt la position et la suite', async () => {
    const lien = await relier(awa, didier)
    const sos = await lancerSos(awa, 'securite')
    await attendre(() => typesDe(didier).includes('proche_sos_discret'))
    await appel(awa, 'patch', `/proches/${lien}/reglages`, { sauf_agression: true }).expect(200)
    recus = []
    expect(await sosDe(didier)).toEqual([])
    await appel(awa, 'patch', `/alertes/${sos}/annuler`).expect(200)
    await pause(150)
    expect(recusPar(didier)).toEqual([])
  })

  test('un compte suspendu ou une demande sans réponse ne reçoit rien', async () => {
    const attente = await creerCitoyen('Attente')
    await relier(awa, didier)
    await demander(awa, attente.telephone).expect(201)
    await db.none('UPDATE utilisateurs SET actif = FALSE WHERE id = $1', [didier.id])
    await lancerSos(awa)
    expect([mqttVers(didier), mqttVers(attente), await sosDe(attente)]).toEqual([[], [], []])
    expect((await mesAlertes(awa))[0].proches).toEqual([])
  })

  test('annulé : le proche l\'apprend et ne voit plus la position', async () => {
    await relier(awa, didier)
    const sos = await lancerSos(awa, 'securite')
    await appel(awa, 'patch', `/alertes/${sos}/annuler`).expect(200)
    await attendre(() => typesDe(didier).includes('proche_annule_discret'))
    expect(recusPar(didier).at(-1)).toMatchObject({ groupe: `sos-${sos}`, texte: 'Prenez de ses nouvelles sans parler du SOS.' })
    expect(await sosDe(didier)).toEqual([expect.objectContaining({ statut: 'annulee', en_cours: false, position: null })])
    expect(JSON.stringify(await sosDe(didier))).not.toMatch(/-6\.7/)
    await appel(didier, 'patch', `/proches/alertes/${sos}`, { reponse: 'viens' }).expect(409)
    expect((await mesAlertes(awa))[0].proches).toEqual([])
  })

  test('secouriste : une seule nouvelle à la prise en charge, puis la fin', async () => {
    await relier(awa, didier)
    const { organisationId } = await creerOrganisationVerifiee()
    const secouriste = await creerSecouriste({ organisationId, statut: 'en_service', position: { lat: LIEU.latitude, lng: LIEU.longitude } })
    const sos = await lancerSos(awa)
    await appel(secouriste, 'patch', `/alertes/${sos}/repondre`, { decision: 'accepter' }).expect(200)
    for (const statut of ['en_cours', 'en_route', 'sur_place']) {
      await appel(secouriste, 'patch', `/alertes/${sos}/statut`, { statut }).expect(200)
    }
    expect(await sosDe(didier)).toEqual([expect.objectContaining({ statut: 'sur_place', en_cours: true })])
    await appel(secouriste, 'patch', `/alertes/${sos}/statut`, { statut: 'cloture' }).expect(200)
    await attendre(() => typesDe(didier).includes('proche_termine'))
    expect(typesDe(didier).filter(t => t.startsWith('proche_'))).toEqual(['proche_sos', 'proche_secouru', 'proche_termine'])
    expect((await sosDe(didier))[0].position).toBeNull()
  })

  test('jamais clos, il ne montre plus rien après 24 heures', async () => {
    await relier(awa, didier)
    const sos = await lancerSos(awa)
    await db.none(`UPDATE alertes SET created_at = NOW() - INTERVAL '25 hours' WHERE id = $1`, [sos])
    expect(await sosDe(didier)).toEqual([])
    await appel(didier, 'patch', `/proches/alertes/${sos}`, { reponse: 'vu' }).expect(404)
  })

  test('SOS renvoyé après une coupure : le proche n\'est prévenu qu\'une fois', async () => {
    await relier(awa, didier)
    const corps = { type_incident: 'medical', ...LIEU, cle_client: '5b2f4c0e-8a53-4c63-9b0c-3f7f1a2e9d10' }
    await appel(awa, 'post', '/alertes', corps).expect(201)
    await appel(awa, 'post', '/alertes', corps).expect(200)
    await attendre(() => typesDe(didier).includes('proche_sos'))
    await pause(100)
    expect(typesDe(didier).filter(t => t === 'proche_sos')).toHaveLength(1)
  })
})

describe('Téléphone de la victime', () => {
  async function suivre(type) {
    // Un secouriste d'un test précédent, resté au même endroit, recevrait la proposition.
    await db.none(`UPDATE alertes SET statut = 'annulee' WHERE longitude = $1 AND statut NOT IN ('cloture', 'annulee')`, [LIEU.longitude])
    await db.none(`UPDATE secouristes SET statut = 'hors_service' WHERE ST_X(position::geometry) = $1`, [LIEU.longitude])
    const { organisationId } = await creerOrganisationVerifiee()
    const secouriste = await creerSecouriste({ organisationId, statut: 'en_service', position: { lat: LIEU.latitude, lng: LIEU.longitude } })
    const sos = await lancerSos(awa, type)
    await appel(secouriste, 'patch', `/alertes/${sos}/repondre`, { decision: 'accepter' }).expect(200)
    await appel(secouriste, 'patch', `/alertes/${sos}/statut`, { statut: 'en_cours' }).expect(200)
    await attendre(() => typesDe(awa).includes('en_cours'))
    return { sos, prise: recusPar(awa).find(r => r.donnees.type === 'en_cours') }
  }

  test.each(['securite', 'autre'])('%s : aucun message ne le fait sonner tant que le SOS dure', async (type) => {
    const { sos, prise } = await suivre(type)
    expect(prise).toMatchObject({ silencieux: true, donnees: { type: 'en_cours', alerte_id: sos, silencieux: 'oui' } })
    await demander(didier, awa.telephone).expect(201)
    await attendre(() => typesDe(awa).includes('invitation'))
    expect(recusPar(awa).every(r => r.silencieux)).toBe(true)

    // Un SOS oublié ne rend pas le téléphone muet pour toujours.
    await db.none(`UPDATE alertes SET created_at = NOW() - INTERVAL '7 hours' WHERE id = $1`, [sos])
    recus = []
    await demander(await creerCitoyen('Autre'), awa.telephone).expect(201)
    await attendre(() => recusPar(awa).length)
    expect(recusPar(awa)[0].silencieux).toBeUndefined()
  })

  test('urgence médicale : il sonne, et le proche d\'une victime d\'agression aussi', async () => {
    const { prise } = await suivre('medical')
    expect(prise.silencieux).toBeUndefined()
    const paul = await creerCitoyen('Paul')
    await relier(paul, didier)
    recus = []
    await lancerSos(paul, 'securite')
    await attendre(() => recusPar(didier).length)
    expect(recusPar(didier)[0]).toMatchObject({ urgent: true })
    expect(recusPar(didier)[0].silencieux).toBeUndefined()
  })
})

describe('Essai de sonnerie', () => {
  test('confirmé seulement par le téléphone du proche, et réutilisé pendant une minute', async () => {
    const lien = await relier(awa, didier)
    recus = []
    const essayer = async () => (await appel(awa, 'post', `/proches/${lien}/essai`).expect(200)).body.data
    expect(await essayer()).toMatchObject({ essai_recu_at: null })
    await attendre(() => recusPar(didier).length === 2)
    const sonnerie = recusPar(didier).find(r => r.titre)
    const reveil = recusPar(didier).find(r => !r.titre)
    expect(sonnerie.titre).toBe('Essai demandé par Awa')
    expect(reveil.donnees).toEqual({ type: 'essai_confirmer', essai_id: sonnerie.donnees.essai_id })

    const recu = `/proches/essais/${reveil.donnees.essai_id}/recu`
    await appel(awa, 'post', recu).expect(404)
    expect((await reseau(awa))[0].essai_recu_at).toBeNull()
    await appel(didier, 'post', recu).expect(200)
    const { essai_recu_at } = (await reseau(awa))[0]
    expect(essai_recu_at).toBeTruthy()
    await appel(didier, 'post', recu).expect(200)
    expect(await essayer()).toMatchObject({ essai_recu_at })
    await pause(100)
    expect(recusPar(didier)).toHaveLength(2)

    // Un nouvel essai n'accepte plus la confirmation de l'ancien.
    await db.none(`UPDATE proches SET essai_at = NOW() - INTERVAL '2 minutes' WHERE id = $1`, [lien])
    expect(await essayer()).toMatchObject({ essai_recu_at: null })
    await appel(didier, 'post', recu).expect(404)
  })
})
