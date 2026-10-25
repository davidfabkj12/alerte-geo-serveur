/**
 * Non-régression des failles relevées par l'audit du 2026-10-25 (AUDIT.md, §2) :
 * - C3 : traversée de chemin à l'upload du rapport ;
 * - C4 : statut d'une alerte modifiable par n'importe quel secouriste ;
 * - C5 : détail d'une alerte lisible par n'importe quel compte ;
 * - cycle de vie : transitions interdites, acceptation d'une alerte annulée,
 *   durée d'intervention historisée.
 */
const request = require('supertest')
const fs      = require('fs')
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
const { creerSecouriste, proposerA } = require('../helpers/secouristeTest')
const { UPLOAD_DIR } = require('../../src/config/upload')

let n = 0
function uid() { n++; return `${Date.now()}${n}` }

async function creerCitoyen() {
  const k = uid()
  const u = await db.one(
    `INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
     VALUES ('Cit', 'Audit', $1, $2, 'x', 'citoyen') RETURNING id`,
    [`+243930${k.slice(-7)}`, `cit.audit.${k}@alerte.cd`]
  )
  const c = await db.one(`INSERT INTO citoyens (utilisateur_id) VALUES ($1) RETURNING id`, [u.id])
  return { utilisateurId: u.id, citoyenId: c.id, token: generateToken({ id: u.id, role: 'citoyen' }) }
}

async function creerAlerte(citoyenId, { secouristeId = null, statut = 'en_attente' } = {}) {
  const a = await db.one(
    `INSERT INTO alertes
       (citoyen_id, secouriste_id, type_incident, statut, localisation, latitude, longitude, description)
     VALUES ($1, $2, 'medical', $3, ST_SetSRID(ST_MakePoint(27.48, -11.66), 4326), -11.66, 27.48, 'audit')
     RETURNING id`,
    [citoyenId, secouristeId, statut]
  )
  return a.id
}

function patchStatut(alerteId, token, statut) {
  return request(app)
    .patch(`/api/alertes/${alerteId}/statut`)
    .set('Authorization', `Bearer ${token}`)
    .send({ statut })
}

afterAll(async () => {
  await db.none(`DELETE FROM historique_incidents WHERE alerte_id IN (SELECT id FROM alertes WHERE description = 'audit')`)
  await db.none(`DELETE FROM alertes WHERE description = 'audit'`)
  await db.none(`DELETE FROM utilisateurs WHERE email LIKE 'cit.audit.%'`)
})

describe('C4 — statut d\'une alerte : seul le secouriste assigné', () => {

  test('un autre secouriste ne peut ni changer le statut ni s\'approprier l\'alerte (403)', async () => {
    const titulaire = await creerSecouriste()
    const intrus    = await creerSecouriste()
    const cit       = await creerCitoyen()
    const alerteId  = await creerAlerte(cit.citoyenId, { secouristeId: titulaire.secouristeId, statut: 'en_cours' })

    for (const statut of ['en_cours', 'en_route', 'cloture', 'annulee']) {
      const res = await patchStatut(alerteId, intrus.token, statut)
      expect(res.status).toBe(403)
    }
    const a = await db.one('SELECT statut, secouriste_id FROM alertes WHERE id = $1', [alerteId])
    expect(a.statut).toBe('en_cours')
    expect(a.secouriste_id).toBe(titulaire.secouristeId)
  })

  test('une alerte non assignée ne peut pas être prise en charge sans /repondre (403)', async () => {
    const sec = await creerSecouriste()
    const cit = await creerCitoyen()
    const alerteId = await creerAlerte(cit.citoyenId)
    const res = await patchStatut(alerteId, sec.token, 'en_cours')
    expect(res.status).toBe(403)
  })

  test('transitions interdites : retour en arrière et réouverture d\'une alerte clôturée (409)', async () => {
    const sec = await creerSecouriste()
    const cit = await creerCitoyen()
    const alerteId = await creerAlerte(cit.citoyenId, { secouristeId: sec.secouristeId, statut: 'sur_place' })

    expect((await patchStatut(alerteId, sec.token, 'en_route')).status).toBe(409)
    expect((await patchStatut(alerteId, sec.token, 'cloture')).status).toBe(200)
    expect((await patchStatut(alerteId, sec.token, 'en_cours')).status).toBe(409)
  })

  test('la clôture historise une durée d\'intervention non nulle', async () => {
    const sec = await creerSecouriste()
    const cit = await creerCitoyen()
    const alerteId = await creerAlerte(cit.citoyenId, { secouristeId: sec.secouristeId })

    expect((await patchStatut(alerteId, sec.token, 'en_cours')).status).toBe(200)
    // Prise en charge datée d'il y a 12 min, pour une durée mesurable.
    await db.none(`UPDATE alertes SET prise_en_charge_at = NOW() - INTERVAL '12 minutes' WHERE id = $1`, [alerteId])
    expect((await patchStatut(alerteId, sec.token, 'cloture')).status).toBe(200)

    const h = await db.one(
      `SELECT EXTRACT(EPOCH FROM duree_intervention)::int AS secondes
       FROM historique_incidents WHERE alerte_id = $1`, [alerteId])
    expect(h.secondes).toBe(12 * 60)
  })
})

describe('C5 — détail d\'une alerte réservé aux personnes concernées', () => {

  test('auteur, secouriste proposé et assigné : 200 ; autre citoyen et autre secouriste : 404', async () => {
    const auteur  = await creerCitoyen()
    const autre   = await creerCitoyen()
    const propose = await creerSecouriste()
    const etranger = await creerSecouriste()
    const alerteId = await creerAlerte(auteur.citoyenId)
    await proposerA(alerteId, propose.secouristeId)

    const lire = (token) => request(app).get(`/api/alertes/${alerteId}`).set('Authorization', `Bearer ${token}`)

    expect((await lire(auteur.token)).status).toBe(200)
    expect((await lire(propose.token)).status).toBe(200)
    expect((await lire(autre.token)).status).toBe(404)
    expect((await lire(etranger.token)).status).toBe(404)
  })
})

describe('Cycle de vie — annulation et propositions', () => {

  test('après annulation par le citoyen, le secouriste proposé ne peut plus accepter et est prévenu', async () => {
    const sec = await creerSecouriste()
    const cit = await creerCitoyen()
    const alerteId = await creerAlerte(cit.citoyenId)
    await proposerA(alerteId, sec.secouristeId)
    publish.mockClear()

    const annul = await request(app)
      .patch(`/api/alertes/${alerteId}/annuler`)
      .set('Authorization', `Bearer ${cit.token}`)
    expect(annul.status).toBe(200)
    expect(publish).toHaveBeenCalledWith(
      `notifications/secouriste/${sec.utilisateurId}`,
      expect.objectContaining({ alerte_id: alerteId, statut: 'annulee' }),
      expect.anything()
    )

    const accept = await request(app)
      .patch(`/api/alertes/${alerteId}/repondre`)
      .set('Authorization', `Bearer ${sec.token}`)
      .send({ decision: 'accepter' })
    expect(accept.status).toBe(409)

    const a = await db.one('SELECT statut, secouriste_id FROM alertes WHERE id = $1', [alerteId])
    expect(a.statut).toBe('annulee')
    expect(a.secouriste_id).toBeNull()
  })

  test('une proposition expirée ne peut plus être acceptée (409)', async () => {
    const sec = await creerSecouriste()
    const cit = await creerCitoyen()
    const alerteId = await creerAlerte(cit.citoyenId)
    await proposerA(alerteId, sec.secouristeId)
    await db.none(`UPDATE tentatives_attribution SET statut = 'expiree' WHERE alerte_id = $1`, [alerteId])

    const res = await request(app)
      .patch(`/api/alertes/${alerteId}/repondre`)
      .set('Authorization', `Bearer ${sec.token}`)
      .send({ decision: 'accepter' })
    expect(res.status).toBe(409)
  })
})

describe('Course à la création : une seule alerte active par citoyen', () => {

  test('deux SOS envoyés au même instant : un seul est créé, l\'autre reçoit 409', async () => {
    const cit = await creerCitoyen()
    const envoi = () => request(app)
      .post('/api/alertes')
      .set('Authorization', `Bearer ${cit.token}`)
      .send({ type_incident: 'medical', latitude: 4.2, longitude: 24.2, description: 'audit' })

    const reponses = await Promise.all([envoi(), envoi(), envoi()])
    const codes = reponses.map(r => r.status).sort()
    expect(codes).toEqual([201, 409, 409])

    const n = await db.one(
      `SELECT COUNT(*)::int AS n FROM alertes a JOIN citoyens c ON c.id = a.citoyen_id
       WHERE c.utilisateur_id = $1 AND a.statut NOT IN ('cloture', 'annulee')`, [cit.utilisateurId])
    expect(n.n).toBe(1)
  })
})

describe('C3 — upload du rapport : pas de traversée de chemin', () => {

  test('un id encodé « ../ » est rejeté avant toute écriture sur disque', async () => {
    const sec = await creerSecouriste()
    const res = await request(app)
      .post('/api/alertes/..%2F..%2Fevil/rapport')
      .set('Authorization', `Bearer ${sec.token}`)
      .attach('fichier', Buffer.from('%PDF-1.4 piège'), { filename: 'x.js', contentType: 'application/pdf' })

    expect(res.status).toBe(400)
    const evades = [path.resolve(UPLOAD_DIR, '..'), path.resolve(UPLOAD_DIR, '../..')]
      .flatMap(d => (fs.existsSync(d) ? fs.readdirSync(d) : []))
      .filter(f => f.startsWith('evil_'))
    expect(evades).toEqual([])
  })

  test('aucun fichier n\'est écrit pour une alerte non assignée (403)', async () => {
    const sec = await creerSecouriste()
    const cit = await creerCitoyen()
    const alerteId = await creerAlerte(cit.citoyenId)
    const dossier = path.join(UPLOAD_DIR, 'rapports')
    const avant = fs.existsSync(dossier) ? fs.readdirSync(dossier).filter(f => f.startsWith(alerteId)) : []

    const res = await request(app)
      .post(`/api/alertes/${alerteId}/rapport`)
      .set('Authorization', `Bearer ${sec.token}`)
      .attach('fichier', Buffer.from('%PDF-1.4'), { filename: 'r.pdf', contentType: 'application/pdf' })

    expect(res.status).toBe(403)
    const apres = fs.existsSync(dossier) ? fs.readdirSync(dossier).filter(f => f.startsWith(alerteId)) : []
    expect(apres).toEqual(avant)
  })
})
