#!/usr/bin/env bash
# Injection / nettoyage du jeu d'incidents de demonstration (analyse spatiale).
# Passe par psql DANS le conteneur Postgres (pas besoin de client local).
#
#   ./inject_incidents.sh seed [mult]   injecte (mult = volume, defaut 1)
#   ./inject_incidents.sh count         compte les incidents historises
#   ./inject_incidents.sh clear         supprime UNIQUEMENT les incidents injectes
set -euo pipefail
CT="${PG_CONTAINER:-alerte-geo-postgres}"
DB="${PG_DB:-alerte_geo}"
USR="${PG_USER:-postgres}"
HERE="$(cd "$(dirname "$0")" && pwd)"

psql() { docker exec -i "$CT" psql -U "$USR" -d "$DB" "$@"; }

case "${1:-}" in
  seed)
    MULT="${2:-1}"
    echo "Injection (mult=$MULT) dans $CT/$DB…"
    psql -v mult="$MULT" -f - < "$HERE/inject_incidents.sql"
    psql -tc "SELECT count(*) FROM historique_incidents;" | xargs echo "Total historique_incidents :"
    ;;
  count)
    psql -tc "SELECT count(*) FROM historique_incidents;" | xargs echo "Total historique_incidents :"
    psql -c "SELECT type_incident, count(*) FROM historique_incidents GROUP BY type_incident ORDER BY 2 DESC;"
    ;;
  clear)
    echo "Suppression des incidents injectes…"
    psql -c "DELETE FROM historique_incidents WHERE alerte_id IN
               (SELECT id FROM alertes WHERE description = 'Incident de demonstration (injecte)');
             DELETE FROM alertes WHERE description = 'Incident de demonstration (injecte)';"
    psql -tc "SELECT count(*) FROM historique_incidents;" | xargs echo "Restant historique_incidents :"
    ;;
  *)
    echo "Usage : $0 {seed [mult]|count|clear}"; exit 1 ;;
esac