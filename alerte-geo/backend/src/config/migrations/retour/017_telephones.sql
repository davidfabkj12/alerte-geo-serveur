-- Les téléphones s'enregistrent de nouveau à la connexion suivante.
BEGIN;
DROP TABLE IF EXISTS telephones;
DO $$
BEGIN
  IF to_regclass('schema_migrations') IS NOT NULL THEN
    DELETE FROM schema_migrations WHERE nom='017_telephones.sql';
  END IF;
END $$;
COMMIT;
