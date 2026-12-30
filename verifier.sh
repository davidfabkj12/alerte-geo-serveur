#!/usr/bin/env bash
# Vérifications locales, identiques à la CI GitHub Actions (.github/workflows/backend.yml),
# à lancer avant un push tant que GitHub Actions n'est pas disponible sur le compte.
#   ./verifier.sh
# Prérequis : Docker. Utilise une base PostGIS JETABLE (jamais celle de dev).
set -euo pipefail
cd "$(dirname "$0")"

RESEAU=verif-alerte-geo-$$
BASE=verif-postgis-$$
IMAGE=alerte-geo-backend:verif-$$
nettoyer() {
  docker rm -f "$BASE" >/dev/null 2>&1 || true
  docker network rm "$RESEAU" >/dev/null 2>&1 || true
  docker rmi "$IMAGE" >/dev/null 2>&1 || true   # l'image ne sert qu'à vérifier le build
}
trap nettoyer EXIT

etape() { printf '\n\033[1m== %s\033[0m\n' "$1"; }

etape "Fichiers compose (dev et production)"
VARS=(DB_PASSWORD=x JWT_SECRET=x MQTT_USERNAME=x MQTT_PASSWORD=x MQTT_IDENTIFIANTS_SECRET=x DOMAINE=exemple.cd ACME_EMAIL=ci@exemple.cd SMTP_URL=x EMAIL_EXPEDITEUR=x)
env "${VARS[@]}" docker compose --env-file /dev/null -f docker-compose.yml config -q
env "${VARS[@]}" docker compose --env-file /dev/null -f docker-compose.yml -f docker-compose.prod.yml config -q
echo "OK"

etape "Image du backend"
docker build -q -t "$IMAGE" alerte-geo/backend >/dev/null
echo "OK"

etape "Base de test jetable (PostGIS)"
docker network create "$RESEAU" >/dev/null
docker run -d --name "$BASE" --network "$RESEAU" \
  -e POSTGRES_PASSWORD=verif -e POSTGRES_DB=alerte_geo_test postgis/postgis:16-3.4 >/dev/null
for _ in $(seq 1 60); do
  docker exec "$BASE" pg_isready -U postgres -d alerte_geo_test >/dev/null 2>&1 && break
  sleep 1
done
# PostGIS redémarre une fois après son initialisation : on attend qu'il soit stable.
sleep 3
until docker exec "$BASE" pg_isready -U postgres -d alerte_geo_test >/dev/null 2>&1; do sleep 1; done
echo "OK"

etape "Dépendances vulnérables (production) et tests"
docker run --rm --user "$(id -u):$(id -g)" -e HOME=/tmp --network "$RESEAU" \
  -v "$PWD/alerte-geo/backend":/app -w /app \
  -e NODE_ENV=test -e DB_HOST="$BASE" -e DB_USER=postgres -e DB_PASSWORD=verif \
  -e DB_NAME_TEST=alerte_geo_test -e JWT_SECRET=secret_verification_locale_32_caracteres \
  node:20-alpine sh -c "npm audit --omit=dev --audit-level=high && npx jest --runInBand --forceExit"

etape "Tout est vert"
