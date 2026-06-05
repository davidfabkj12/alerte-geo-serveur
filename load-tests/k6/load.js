/**
 * Test de charge Alerte Géo — k6
 *
 * Scénario : simule une montée en charge d'utilisateurs concurrents.
 *  - setup() crée un pool de citoyens et de secouristes (en service, géolocalisés)
 *  - chaque itération de VU exécute une action pondérée :
 *      70 %  un citoyen crée une alerte (chemin le plus coûteux)
 *      20 %  un citoyen consulte ses alertes
 *      10 %  un admin consulte les statistiques
 *
 * Variables d'environnement (toutes optionnelles) :
 *   BASE_URL        défaut http://backend:3000   (sur le réseau docker compose)
 *   NB_CITOYENS     défaut 25
 *   NB_SECOURISTES  défaut 25
 *   ADMIN_EMAIL     défaut admin@alerte.cd
 *   ADMIN_PASSWORD  défaut password123
 */
import http from 'k6/http'
import { check, sleep } from 'k6'
import { Counter, Trend } from 'k6/metrics'
import { randomIntBetween } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js'

const BASE = __ENV.BASE_URL || 'http://backend:3000'
const NB_CITOYENS = parseInt(__ENV.NB_CITOYENS || '25')
const NB_SECOURISTES = parseInt(__ENV.NB_SECOURISTES || '25')
const ADMIN_EMAIL = __ENV.ADMIN_EMAIL || 'admin@alerte.cd'
const ADMIN_PASSWORD = __ENV.ADMIN_PASSWORD || 'password123'

// Centre de Lubumbashi — on disperse les positions autour
const LAT0 = -11.6647
const LON0 = 27.4794

const alertesCreees = new Counter('alertes_creees')
const dureeCreationAlerte = new Trend('duree_creation_alerte', true)

export const options = {
  scenarios: {
    montee_en_charge: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { duration: '30s', target: 25 },   // montée
        { duration: '1m',  target: 50 },   // palier
        { duration: '1m',  target: 100 },  // pic
        { duration: '30s', target: 0 },    // descente
      ],
      gracefulRampDown: '10s',
    },
  },
  thresholds: {
    http_req_failed:   ['rate<0.01'],            // < 1 % d'erreurs
    http_req_duration: ['p(95)<800', 'p(99)<2000'],
    duree_creation_alerte: ['p(95)<1000'],
  },
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }
function authHeaders(token) {
  return { headers: { ...JSON_HEADERS, Authorization: `Bearer ${token}` } }
}
function coordAleatoire() {
  return {
    latitude:  LAT0 + (Math.random() - 0.5) * 0.2,
    longitude: LON0 + (Math.random() - 0.5) * 0.2,
  }
}

export function setup() {
  const run = Date.now()
  const citoyens = []
  const types = ['medical', 'securite', 'incendie', 'accident', 'autre']

  // 1) Créer les citoyens (register renvoie directement un token)
  for (let i = 0; i < NB_CITOYENS; i++) {
    const res = http.post(`${BASE}/api/auth/register`, JSON.stringify({
      nom: 'LoadCitoyen', prenom: `C${i}`,
      telephone: `+24390${String(run).slice(-6)}${String(i).padStart(3, '0')}`.slice(0, 16),
      email: `load.citoyen.${run}.${i}@test.cd`,
      password: 'password123', role: 'citoyen',
    }), { headers: JSON_HEADERS })
    if (res.status === 201) citoyens.push(res.json('data.token'))
  }

  // 2) Créer les secouristes, les passer en service et les géolocaliser
  for (let i = 0; i < NB_SECOURISTES; i++) {
    const res = http.post(`${BASE}/api/auth/register`, JSON.stringify({
      nom: 'LoadSecouriste', prenom: `S${i}`,
      telephone: `+24391${String(run).slice(-6)}${String(i).padStart(3, '0')}`.slice(0, 16),
      email: `load.secouriste.${run}.${i}@test.cd`,
      password: 'password123', role: 'secouriste',
    }), { headers: JSON_HEADERS })
    if (res.status !== 201) continue
    const tok = res.json('data.token')
    const pos = coordAleatoire()
    http.patch(`${BASE}/api/secouristes/position`, JSON.stringify(pos), authHeaders(tok))
    http.patch(`${BASE}/api/secouristes/statut`, JSON.stringify({ statut: 'en_service' }), authHeaders(tok))
  }

  // 3) Token admin pour les lectures de stats
  const login = http.post(`${BASE}/api/auth/login`, JSON.stringify({
    email: ADMIN_EMAIL, password: ADMIN_PASSWORD,
  }), { headers: JSON_HEADERS })
  const adminToken = login.status === 200 ? login.json('data.token') : null

  console.log(`Setup terminé : ${citoyens.length} citoyens, ${NB_SECOURISTES} secouristes, admin=${!!adminToken}`)
  return { citoyens, adminToken, types }
}

export default function (data) {
  const { citoyens, adminToken, types } = data
  if (!citoyens.length) return

  const r = Math.random()

  if (r < 0.7) {
    // 70 % — création d'alerte (chemin lourd)
    const token = citoyens[randomIntBetween(0, citoyens.length - 1)]
    const pos = coordAleatoire()
    const res = http.post(`${BASE}/api/alertes`, JSON.stringify({
      type_incident: types[randomIntBetween(0, types.length - 1)],
      ...pos,
      description: 'alerte de charge',
    }), authHeaders(token))
    dureeCreationAlerte.add(res.timings.duration)
    const ok = check(res, { 'alerte créée (201)': (x) => x.status === 201 })
    if (ok) alertesCreees.add(1)
  } else if (r < 0.9) {
    // 20 % — consultation de ses alertes
    const token = citoyens[randomIntBetween(0, citoyens.length - 1)]
    const res = http.get(`${BASE}/api/alertes/mes-alertes`, authHeaders(token))
    check(res, { 'mes-alertes (200)': (x) => x.status === 200 })
  } else {
    // 10 % — statistiques admin
    if (adminToken) {
      const res = http.get(`${BASE}/api/spatial/stats`, authHeaders(adminToken))
      check(res, { 'stats (200)': (x) => x.status === 200 })
    }
  }

  sleep(randomIntBetween(1, 3) / 10) // 0,1–0,3 s entre les actions
}
