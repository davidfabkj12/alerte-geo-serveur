const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

jest.mock('../../src/config/mqtt', () => ({
  connect: jest.fn(), publish: jest.fn().mockReturnValue(true),
  getClient: jest.fn(), disconnect: jest.fn()
}))

const { generateToken } = require('../../src/services/authService')
const { creerOrganisationVerifiee, creerSecouriste, creerAdmin, proposerA } = require('../helpers/secouristeTest')

let n = 0
const appel = (methode, route, token, corps) =>
  request(app)[methode]('/api' + route).set('Authorization', `Bearer ${token}`).send(corps)

async function creerCitoyen() {
  const k = `${Date.now()}${++n}`
  const u = await db.one(`INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
    VALUES ('Cit', 'Test', $1, $2, 'x', 'citoyen') RETURNING id`, [`+243933${k.slice(-7)}`, `ds.${k}@alerte.cd`])
  const c = await db.one('INSERT INTO citoyens (utilisateur_id) VALUES ($1) RETURNING id', [u.id])
  return { citoyenId: c.id, token: generateToken({ id: u.id, role: 'citoyen' }) }
}

async function creerAlerte(citoyenId, secouristeId, statut) {
  const { id } = await db.one(`
    INSERT INTO alertes (citoyen_id, secouriste_id, type_incident, statut, localisation, latitude, longitude, rapport_texte)
    VALUES ($1, $2, 'medical', $3, ST_SetSRID(ST_MakePoint(27.48, -11.66), 4326), -11.66, 27.48, 'Conduite à l''hôpital')
    RETURNING id`, [citoyenId, secouristeId, statut])
  return id
}

async function creerEquipe() {
  const org = await creerOrganisationVerifiee()
  const sec = await creerSecouriste({ organisationId: org.organisationId, position: { lat: -11.7, lng: 27.5 } })
  return { sec, orgToken: generateToken({ id: org.utilisateurId, role: 'organisation' }) }
}

describe('Ce que le citoyen voit de son secouriste', () => {
  const secouristeVu = async c => (await appel('get', '/alertes/mes-alertes', c.token).expect(200)).body.data[0].secouriste

  test.each(['en_cours', 'en_route', 'sur_place'])('%s : numéro et position', async statut => {
    const { sec } = await creerEquipe()
    const c = await creerCitoyen()
    await creerAlerte(c.citoyenId, sec.secouristeId, statut)
    const vu = await secouristeVu(c)
    expect(vu).toMatchObject({ id: sec.utilisateurId, nom: 'Sec Helper', latitude: -11.7, longitude: 27.5 })
    expect(vu.telephone).toMatch(/^\+243/)
  })

  test.each(['cloture', 'annulee'])('%s : le nom reste, ni numéro ni position', async statut => {
    const { sec } = await creerEquipe()
    const c = await creerCitoyen()
    await creerAlerte(c.citoyenId, sec.secouristeId, statut)
    expect(await secouristeVu(c)).toEqual({
      id: sec.utilisateurId, nom: 'Sec Helper', prenom: 'Test', organisation: 'Org Helper',
      telephone: null, latitude: null, longitude: null
    })
  })
})

describe('Supprimer un secouriste', () => {
  const supprimer = (orgToken, sec) => appel('delete', `/organisations/secouristes/${sec.secouristeId}`, orgToken)
  const accepter = (id, sec) => appel('patch', `/alertes/${id}/repondre`, sec.token, { decision: 'accepter' })
  const existe = async sec => (await db.any('SELECT 1 FROM utilisateurs WHERE id = $1', [sec.utilisateurId])).length === 1

  test('après une intervention : le compte part, l’intervention et le rapport restent', async () => {
    const { sec, orgToken } = await creerEquipe()
    const c = await creerCitoyen()
    const finies = [
      await creerAlerte(c.citoyenId, sec.secouristeId, 'cloture'),
      await creerAlerte(c.citoyenId, sec.secouristeId, 'annulee')
    ]
    await supprimer(orgToken, sec).expect(200)
    expect(await existe(sec)).toBe(false)
    expect(await db.any('SELECT secouriste_id, rapport_texte FROM alertes WHERE id IN ($1:csv)', [finies]))
      .toEqual(finies.map(() => ({ secouriste_id: null, rapport_texte: 'Conduite à l\'hôpital' })))

    const vues = (await appel('get', '/alertes/mes-alertes', c.token).expect(200)).body.data
    expect(vues.map(a => a.secouriste)).toEqual([null, null])
    const admin = await creerAdmin()
    const detail = await appel('get', `/alertes/${finies[0]}`, admin.token).expect(200)
    expect(detail.body.data).toMatchObject({ statut: 'cloture', rapport_texte: 'Conduite à l\'hôpital' })
    await supprimer(orgToken, sec).expect(404)
  })

  test('l’administrateur sait toujours quelle organisation est intervenue, pas quel secouriste', async () => {
    const { sec, orgToken } = await creerEquipe()
    const { organisationId } = await db.one('SELECT organisation_id AS "organisationId" FROM secouristes WHERE id = $1', [sec.secouristeId])
    const nom = `Clinique ${sec.secouristeId}`
    await db.none('UPDATE organisations SET nom = $1 WHERE id = $2', [nom, organisationId])
    const c = await creerCitoyen()
    const id = await creerAlerte(c.citoyenId, sec.secouristeId, 'cloture')
    const sans = await creerAlerte(c.citoyenId, null, 'annulee')
    const admin = await creerAdmin()
    const lire = async (compte, alerte = id) => (await appel('get', `/alertes/${alerte}`, compte.token).expect(200)).body.data
    const lister = async () => (await appel('get', '/alertes?limite=100', admin.token).expect(200)).body.data

    const avant = await lire(admin)
    expect(avant.organisation_nom).toBe(nom)
    expect(await lire(sec)).not.toHaveProperty('organisation_nom')
    await supprimer(orgToken, sec).expect(200)

    expect(await lire(admin)).toEqual({ ...avant, attribuee: false })
    const liste = await lister()
    expect(liste.find(a => a.id === id).organisation_nom).toBe(nom)
    expect(liste.find(a => a.id === sans).organisation_nom).toBeNull()
    expect(JSON.stringify([await lire(admin), liste.find(a => a.id === id)])).not.toMatch(/Sec Helper/)
    expect(await lire(c)).not.toHaveProperty('organisation_nom')
    // Effacer l'organisation elle-même ne peut pas faire disparaître la trace.
    await expect(db.none('DELETE FROM organisations WHERE id = $1', [organisationId])).rejects.toThrow(/alertes/)
  })

  // « en_attente » avec un secouriste : il a accepté, il n'est pas encore parti.
  test.each(['en_attente', 'en_cours', 'en_route', 'sur_place'])('refusé pendant une intervention (%s)', async statut => {
    const { sec, orgToken } = await creerEquipe()
    const c = await creerCitoyen()
    const passee = await creerAlerte(c.citoyenId, sec.secouristeId, 'cloture')
    const id = await creerAlerte(c.citoyenId, sec.secouristeId, statut)
    expect((await supprimer(orgToken, sec).expect(409)).body.message).toMatch(/en intervention/)
    expect(await existe(sec)).toBe(true)
    expect(await db.any('SELECT 1 FROM alertes WHERE id IN ($1:csv) AND secouriste_id = $2', [[passee, id], sec.secouristeId]))
      .toHaveLength(2)
    await db.none(`UPDATE alertes SET statut = 'cloture' WHERE id = $1`, [id])
    await supprimer(orgToken, sec).expect(200)
  })

  test('une alerte seulement proposée redevient libre', async () => {
    const { sec, orgToken } = await creerEquipe()
    const id = await creerAlerte((await creerCitoyen()).citoyenId, null, 'en_attente')
    await proposerA(id, sec.secouristeId)
    await supprimer(orgToken, sec).expect(200)
    expect(await db.any(`SELECT 1 FROM tentatives_attribution WHERE alerte_id = $1`, [id])).toEqual([])
    await accepter(id, sec).expect(401)
  })

  test('acceptation au même instant : jamais une victime laissée sans secouriste', async () => {
    const { sec, orgToken } = await creerEquipe()
    const c = await creerCitoyen()
    const passee = await creerAlerte(c.citoyenId, sec.secouristeId, 'cloture')
    const id = await creerAlerte(c.citoyenId, null, 'en_attente')
    await proposerA(id, sec.secouristeId)
    let suppression, acceptation
    await db.tx(async t => {
      // L'ancienne intervention retenue ici arrête la suppression en plein milieu.
      await t.one('SELECT id FROM alertes WHERE id = $1 FOR UPDATE', [passee])
      suppression = supprimer(orgToken, sec).then(r => r)
      const bloquees = () => db.one(`SELECT COUNT(*)::int AS n FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`)
      for (let i = 0; i < 100 && !(await bloquees()).n; i++) await new Promise(r => setTimeout(r, 20))
      acceptation = accepter(id, sec).then(r => r)
      await new Promise(r => setTimeout(r, 200))
    })
    const [s, a] = [(await suppression).status, (await acceptation).status]
    const { secouriste_id } = await db.one('SELECT secouriste_id FROM alertes WHERE id = $1', [id])
    if (a === 200) {
      expect([s, secouriste_id]).toEqual([409, sec.secouristeId])
    } else {
      // Refus net, jamais une erreur interne.
      expect([401, 404, 409]).toContain(a)
      expect([s, secouriste_id]).toEqual([200, null])
    }
  })

  test('une autre organisation ne peut rien supprimer', async () => {
    const { sec } = await creerEquipe()
    await creerAlerte((await creerCitoyen()).citoyenId, sec.secouristeId, 'cloture')
    await supprimer((await creerEquipe()).orgToken, sec).expect(404)
    await supprimer(sec.token, sec).expect(403)
    expect(await existe(sec)).toBe(true)
  })
})
