#!/bin/bash
# Lance un test de charge k6 dans un conteneur, sur le réseau docker compose
# (k6 atteint le backend via http://backend:3000).
#
# Usage :
#   ./load-tests/run.sh                 # test de charge complet (load.js)
#   ./load-tests/run.sh smoke           # test rapide (smoke.js)
#   NB_CITOYENS=50 ./load-tests/run.sh  # surcharge des paramètres
#
# Prérequis : `docker compose up -d` (postgres, mosquitto, backend)
set -e

SCRIPT="${1:-load}"
NETWORK="${NETWORK:-memoire_default}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

docker run --rm -i \
  --network "$NETWORK" \
  -v "$DIR/k6":/scripts \
  -e BASE_URL="${BASE_URL:-http://backend:3000}" \
  -e NB_CITOYENS="${NB_CITOYENS:-25}" \
  -e NB_SECOURISTES="${NB_SECOURISTES:-25}" \
  -e ADMIN_EMAIL="${ADMIN_EMAIL:-admin@alerte.cd}" \
  -e ADMIN_PASSWORD="${ADMIN_PASSWORD:-password123}" \
  grafana/k6 run "/scripts/${SCRIPT}.js"
