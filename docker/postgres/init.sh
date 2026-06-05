#!/bin/bash
# Exécuté une seule fois à la première création du volume Postgres.
# Crée la base de test et applique le schéma PostGIS aux deux bases.
set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" <<-EOSQL
  CREATE DATABASE alerte_geo_test;
EOSQL

for db in "$POSTGRES_DB" alerte_geo_test; do
  echo "Application du schéma sur la base : $db"
  psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$db" -f /schema.sql
done
