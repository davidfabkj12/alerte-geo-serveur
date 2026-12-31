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
const fs = require('fs')
const { randomUUID } = require('crypto')
const { DOC_DIR_RAPPORT } = require('../../src/config/upload')
const { creerSecouriste, creerAdmin } = require('../helpers/secouristeTest')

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

  describe('Rapport déjà envoyé', () => {
    const PDF = Buffer.from('%PDF-1.4 essai')
    const deposer = (sec, id, champs, pdf, suite = '') => {
      const r = request(app).post(`/api/alertes/${id}/rapport${suite}`).set('Authorization', `Bearer ${sec.token}`)
      for (const [nom, valeur] of Object.entries(champs)) r.field(nom, valeur)
      return pdf ? r.attach('fichier', pdf, { filename: 'r.pdf', contentType: 'application/pdf' }) : r
    }
    const fichiers = id => fs.readdirSync(DOC_DIR_RAPPORT).filter(nom => nom.startsWith(id))
    async function terminee(statut = 'cloture') {
      const sec = await creerSecouriste()
      const id = await creerAlerte((await creerCitoyen()).citoyenId, sec.secouristeId, statut)
      return { sec, id }
    }

    test('corrigé pendant l’intervention, jamais réécrit ensuite', async () => {
      const { sec, id } = await terminee('sur_place')
      await deposer(sec, id, { texte: 'Brouillon' }).expect(200)
      expect((await deposer(sec, id, { texte: 'Conduite à l’hôpital' }).expect(200)).body.data)
        .toMatchObject({ rapport_texte: 'Conduite à l’hôpital', rapport_ajouts: [] })
      await db.none(`UPDATE alertes SET statut = 'cloture', cloture_at = NOW() WHERE id = $1`, [id])

      // L'application renvoie le rapport quand la réponse s'est perdue.
      const rejeu = (await deposer(sec, id, { texte: 'Conduite à l’hôpital' }).expect(200)).body.data
      expect(rejeu).toMatchObject({ rapport_texte: 'Conduite à l’hôpital', rapport_ajouts: [] })
      for (let i = 0; i < 2; i++) await deposer(sec, id, { texte: 'Autre version' }).expect(200)
      const fin = (await deposer(sec, id, { texte: 'Conduite à l’hôpital' }, PDF).expect(200)).body.data
      expect(fin).toMatchObject({
        rapport_texte: 'Conduite à l’hôpital', a_rapport_fichier: true, rapport_octets: PDF.length,
        rapport_ajouts: [{ texte: 'Autre version', a_fichier: false }]
      })
    })

    test('précision datée, gardée une seule fois, avec son PDF', async () => {
      const { sec, id } = await terminee()
      await deposer(sec, id, { texte: 'Initial' }).expect(200)
      const cle = randomUUID()
      for (let i = 0; i < 2; i++) {
        const { data } = (await deposer(sec, id, { texte: 'Famille prévenue', cle }, PDF, '/ajouts').expect(200)).body
        expect(data).toMatchObject({ rapport_texte: 'Initial', a_rapport_fichier: false })
        expect(data.rapport_ajouts).toHaveLength(1)
      }
      expect(fichiers(id)).toHaveLength(1)

      const historique = await request(app).get('/api/secouristes/mon-historique').set('Authorization', `Bearer ${sec.token}`)
      const [ajout] = historique.body.data[0].rapport_ajouts
      expect(ajout).toMatchObject({ texte: 'Famille prévenue', a_fichier: true, octets: PDF.length })
      expect(Date.now() - new Date(ajout.created_at)).toBeLessThan(60000)

      const lire = (compte, alerte = id) => request(app).get(`/api/alertes/${alerte}/rapport/ajouts/${ajout.id}/fichier`)
        .set('Authorization', `Bearer ${compte.token}`)
      const pdf = await lire(sec).expect(200)
      expect(pdf.headers['content-type']).toMatch(/pdf/)
      // Reprise après une coupure : seule la fin est demandée.
      expect((await lire(sec).set('Range', 'bytes=5-').expect(206)).headers['content-range']).toBe(`bytes 5-13/${PDF.length}`)
      await lire(await creerSecouriste()).expect(403)
      const autre = await creerAlerte((await creerCitoyen()).citoyenId, sec.secouristeId, 'cloture')
      await lire(sec, autre).expect(404)
    })

    test('deux envois simultanés du même ajout n’en font qu’un', async () => {
      const { sec, id } = await terminee()
      const cle = randomUUID()
      const envois = await Promise.all([1, 2, 3].map(() => deposer(sec, id, { texte: 'Unique', cle }, PDF, '/ajouts')))
      expect(envois.map(r => r.status)).toEqual([200, 200, 200])
      expect(await db.any('SELECT texte FROM rapports_ajouts WHERE alerte_id = $1', [id])).toEqual([{ texte: 'Unique' }])
      expect(fichiers(id)).toHaveLength(1)
    })

    test('refus : rien n’est gardé, ni en base ni sur le disque', async () => {
      const { sec, id } = await terminee()
      const cle = randomUUID()
      await deposer(sec, id, { cle }, Buffer.from('<script>'), '/ajouts').expect(400)
      await deposer(sec, id, { texte: 'Sans clé' }, PDF, '/ajouts').expect(400)
      await deposer(sec, id, { texte: 'x'.repeat(5001), cle }, PDF, '/ajouts').expect(400)
      await deposer(sec, id, { texte: ' ', cle }, null, '/ajouts').expect(400)
      await deposer(await creerSecouriste(), id, { texte: 'Autre', cle }, PDF, '/ajouts').expect(403)
      const active = await terminee('sur_place')
      await deposer(active.sec, active.id, { texte: 'Trop tôt', cle }, PDF, '/ajouts').expect(409)
      await db.none(`INSERT INTO rapports_ajouts (alerte_id, texte) SELECT $1, 'n' || i FROM generate_series(1, 20) i`, [id])
      await deposer(sec, id, { texte: 'De trop', cle }, PDF, '/ajouts').expect(409)
      expect([...fichiers(id), ...fichiers(active.id)]).toEqual([])
      expect((await db.one('SELECT COUNT(*)::int AS n FROM rapports_ajouts WHERE alerte_id = $1', [id])).n).toBe(20)
    })
  })

  describe('Victime après l’intervention', () => {
    const vue = async (compte, route) => (await request(app).get('/api' + route)
      .set('Authorization', `Bearer ${compte.token}`).expect(200)).body.data
    const CACHE = {
      citoyen_nom: null, citoyen_prenom: null, citoyen_telephone: null, description: null,
      latitude: -11.66, longitude: 27.48, victime_jusqua_at: null
    }
    async function finie(statut, fin) {
      const sec = await creerSecouriste()
      const id = await creerAlerte((await creerCitoyen()).citoyenId, sec.secouristeId, statut)
      await db.none(`UPDATE alertes SET latitude = -11.664321, cloture_at = $2, annulee_at = $3 WHERE id = $1`,
        [id, statut === 'cloture' ? fin : null, statut === 'annulee' ? fin : null])
      return { sec, id }
    }
    const ilYa = heures => new Date(Date.now() - heures * 3600 * 1000)

    test.each(['cloture', 'annulee'])('%s : visible 24 heures, puis cachée partout au secouriste', async statut => {
      const recente = await finie(statut, ilYa(23.9))
      const [vueRecente] = await vue(recente.sec, '/secouristes/mon-historique')
      expect(vueRecente).toMatchObject({ citoyen_nom: 'Cit', description: 'desc', latitude: -11.664321 })
      const reste = new Date(vueRecente.victime_jusqua_at) - Date.now()
      expect(reste).toBeGreaterThan(0)
      expect(reste).toBeLessThan(3600 * 1000)

      const ancienne = await finie(statut, ilYa(24.1))
      expect((await vue(ancienne.sec, '/secouristes/mon-historique'))[0]).toMatchObject(CACHE)
      expect(await vue(ancienne.sec, `/alertes/${ancienne.id}`)).toMatchObject(CACHE)
      expect(await vue(await creerAdmin(), `/alertes/${ancienne.id}`)).toMatchObject({ citoyen_nom: 'Cit', latitude: -11.664321 })
    })

    test('annulée sans heure connue : considérée comme ancienne ; en cours : tout est visible', async () => {
      const { sec } = await finie('annulee', null)
      expect((await vue(sec, '/secouristes/mon-historique'))[0]).toMatchObject(CACHE)
      const encours = await finie('sur_place', null)
      expect(await vue(encours.sec, `/alertes/${encours.id}`)).toMatchObject({ citoyen_nom: 'Cit', description: 'desc' })
    })

    test('historique par pages, du plus récent au plus ancien', async () => {
      const sec = await creerSecouriste()
      const { citoyenId } = await creerCitoyen()
      const ids = []
      for (let i = 0; i < 3; i++) {
        const id = await creerAlerte(citoyenId, sec.secouristeId, 'cloture')
        await db.none('UPDATE alertes SET cloture_at = $2 WHERE id = $1', [id, ilYa(i)])
        ids.push(id)
      }
      expect((await vue(sec, '/secouristes/mon-historique')).map(a => a.id)).toEqual(ids)
      expect((await vue(sec, '/secouristes/mon-historique?limite=2&offset=1')).map(a => a.id)).toEqual(ids.slice(1))
      await request(app).get('/api/secouristes/mon-historique?limite=1000').set('Authorization', `Bearer ${sec.token}`).expect(400)
    })
  })
})

describe('Mes SOS', () => {
  const { generateToken } = require('../../src/services/authService')
  const jeton = c => generateToken({ id: c.utilisateurId, role: 'citoyen' })
  const lister = async (c, suite = '') => (await request(app).get('/api/alertes/mes-alertes' + suite)
    .set('Authorization', `Bearer ${jeton(c)}`).expect(200)).body.data
  const masquer = (c, id) => request(app).patch(`/api/alertes/${id}/masquer`).set('Authorization', `Bearer ${jeton(c)}`)

  test('un SOS terminé quitte la liste et n’y revient pas, les secours le gardent', async () => {
    const c = await creerCitoyen()
    const sec = await creerSecouriste()
    const id = await creerAlerte(c.citoyenId, sec.secouristeId, 'cloture')
    const autre = await creerAlerte(c.citoyenId, sec.secouristeId, 'cloture')
    for (let i = 0; i < 2; i++) await masquer(c, id).expect(200)
    expect((await lister(c)).map(a => a.id)).toEqual([autre])
    const historique = await request(app).get('/api/secouristes/mon-historique').set('Authorization', `Bearer ${sec.token}`)
    expect(historique.body.data.map(a => a.id)).toContain(id)
  })

  test('jamais un SOS en cours, ni celui d’une autre personne', async () => {
    const c = await creerCitoyen()
    const sec = await creerSecouriste()
    const id = await creerAlerte(c.citoyenId, sec.secouristeId, 'sur_place')
    await masquer(c, id).expect(409)
    await masquer(await creerCitoyen(), id).expect(404)
    await request(app).patch(`/api/alertes/${id}/masquer`).set('Authorization', `Bearer ${sec.token}`).expect(403)
    expect(await lister(c)).toHaveLength(1)
  })

  test('les heures et les plus anciens', async () => {
    const c = await creerCitoyen()
    const id = await creerAlerte(c.citoyenId, null, 'en_attente')
    await request(app).patch(`/api/alertes/${id}/annuler`).set('Authorization', `Bearer ${jeton(c)}`).expect(200)
    const [annulee] = await lister(c)
    expect(annulee).toMatchObject({ statut: 'annulee', cloture_at: null })
    expect(Date.now() - new Date(annulee.annulee_at)).toBeLessThan(60000)
    const recente = await creerAlerte(c.citoyenId, null, 'cloture')
    expect((await lister(c, '?limite=1')).map(a => a.id)).toEqual([recente])
    expect((await lister(c, '?limite=1&offset=1')).map(a => a.id)).toEqual([id])
  })
})
