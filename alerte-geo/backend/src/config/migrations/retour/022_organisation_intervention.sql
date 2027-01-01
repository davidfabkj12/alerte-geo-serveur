-- Retour de la migration 022. Refusé si la colonne est la seule trace d'une organisation.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM alertes WHERE organisation_id IS NOT NULL) THEN
    RAISE EXCEPTION 'Des secouristes ont été supprimés : retour refusé, l''organisation intervenue serait perdue';
  END IF;
END $$;
ALTER TABLE alertes DROP COLUMN IF EXISTS organisation_id;
DO $$
BEGIN
  IF to_regclass('schema_migrations') IS NOT NULL THEN
    DELETE FROM schema_migrations WHERE nom='022_organisation_intervention.sql';
  END IF;
END $$;
COMMIT;
