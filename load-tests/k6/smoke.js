/**
 * Smoke test — valide rapidement que le scénario fonctionne (faible charge).
 * Réutilise la logique de load.js mais avec peu de VUs et une courte durée.
 */
export { setup, default } from './load.js'

export const options = {
  vus: 5,
  duration: '20s',
  thresholds: {
    http_req_failed: ['rate<0.05'],
  },
}
