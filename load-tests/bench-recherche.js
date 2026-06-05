/**
 * Micro-benchmark ISOLÉ des deux stratégies de recherche du plus proche
 * secouriste, sans le reste du chemin de création d'alerte (ni notifications).
 * Met en évidence la différence algorithmique O(n) (node) vs ~O(log n) (sql/KNN).
 *
 * Lancer (backend monté en /app) :
 *   docker run --rm --network memoire_default \
 *     -v "$PWD/alerte-geo/backend":/app -v "$PWD/load-tests":/bench -w /app \
 *     -e DB_HOST=postgres -e DB_PASSWORD=1234 node:20-alpine \
 *     node /bench/bench-recherche.js [iterations]
 */
const svc = require('/app/src/services/alerteService')
const { pgp, db } = require('/app/src/config/database')

const N = parseInt(process.argv[2] || '300')
const LAT0 = -11.6647, LON0 = 27.4794
const coord = () => [LAT0 + (Math.random() - 0.5) * 0.2, LON0 + (Math.random() - 0.5) * 0.2]

function pctl(arr, p) {
  const s = [...arr].sort((a, b) => a - b)
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))]
}

async function mesure(nom, fn) {
  // warm-up
  for (let i = 0; i < 10; i++) { const [la, lo] = coord(); await fn(la, lo) }
  const temps = []
  for (let i = 0; i < N; i++) {
    const [la, lo] = coord()
    const t0 = process.hrtime.bigint()
    await fn(la, lo)
    temps.push(Number(process.hrtime.bigint() - t0) / 1e6) // ms
  }
  const avg = temps.reduce((a, b) => a + b, 0) / temps.length
  console.log(
    `${nom.padEnd(8)} | n=${N} | avg=${avg.toFixed(2)}ms ` +
    `med=${pctl(temps, 50).toFixed(2)}ms p95=${pctl(temps, 95).toFixed(2)}ms ` +
    `max=${Math.max(...temps).toFixed(2)}ms`
  )
}

;(async () => {
  const { count } = await db.one("SELECT count(*)::int FROM secouristes WHERE statut='en_service'")
  console.log(`Secouristes en service : ${count}\n`)
  await mesure('node', svc.trouverSecouristePlusProche)
  await mesure('sql',  svc.trouverSecouristePlusProcheIndexe)
  pgp.end()
})().catch(e => { console.error(e); process.exit(1) })
