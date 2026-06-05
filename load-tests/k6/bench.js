/**
 * Benchmark contrôlé — compare les stratégies de recherche du plus proche
 * secouriste (node vs sql). Charge constante, 100 % création d'alerte, sur un
 * jeu de secouristes FIXE (seedé au préalable, NB_SECOURISTES=0 ici).
 *
 * À lancer deux fois (backend STRATEGIE_RECHERCHE=node puis =sql) sur la même
 * base, pour un avant/après chiffré.
 */
import http from 'k6/http'
import { check } from 'k6'
import { Trend } from 'k6/metrics'
import { randomIntBetween } from 'https://jslib.k6.io/k6-utils/1.4.0/index.js'

const BASE = __ENV.BASE_URL || 'http://backend:3000'
const NB_CITOYENS = parseInt(__ENV.NB_CITOYENS || '20')
const VUS = parseInt(__ENV.VUS || '40')
const DUREE = __ENV.DUREE || '60s'

const LAT0 = -11.6647
const LON0 = 27.4794
const dureeCreationAlerte = new Trend('duree_creation_alerte', true)

export const options = {
  scenarios: {
    bench: { executor: 'constant-vus', vus: VUS, duration: DUREE },
  },
  thresholds: { http_req_failed: ['rate<0.01'] },
}

const JSON_HEADERS = { 'Content-Type': 'application/json' }
const auth = (t) => ({ headers: { ...JSON_HEADERS, Authorization: `Bearer ${t}` } })
const coord = () => ({
  latitude:  LAT0 + (Math.random() - 0.5) * 0.2,
  longitude: LON0 + (Math.random() - 0.5) * 0.2,
})

export function setup() {
  const run = Date.now()
  const citoyens = []
  for (let i = 0; i < NB_CITOYENS; i++) {
    const res = http.post(`${BASE}/api/auth/register`, JSON.stringify({
      nom: 'BenchCitoyen', prenom: `C${i}`,
      telephone: `+24393${String(run).slice(-6)}${String(i).padStart(3, '0')}`.slice(0, 16),
      email: `bench.citoyen.${run}.${i}@test.cd`,
      password: 'password123', role: 'citoyen',
    }), { headers: JSON_HEADERS })
    if (res.status === 201) citoyens.push(res.json('data.token'))
  }
  console.log(`Bench setup : ${citoyens.length} citoyens`)
  return { citoyens }
}

export default function (data) {
  const { citoyens } = data
  if (!citoyens.length) return
  const token = citoyens[randomIntBetween(0, citoyens.length - 1)]
  const res = http.post(`${BASE}/api/alertes`, JSON.stringify({
    type_incident: 'medical', ...coord(), description: 'bench',
  }), auth(token))
  dureeCreationAlerte.add(res.timings.duration)
  check(res, { 'alerte créée (201)': (x) => x.status === 201 })
}
