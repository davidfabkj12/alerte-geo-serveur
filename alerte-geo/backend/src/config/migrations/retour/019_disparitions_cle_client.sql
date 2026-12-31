-- Aucune fiche n'est perdue. Sans les clés, une fiche en cours de renvoi par une
-- application pourrait être créée une seconde fois.
BEGIN;
DROP INDEX IF EXISTS idx_disparitions_cle_client;
ALTER TABLE disparitions DROP COLUMN IF EXISTS cle_client;
DO $$
BEGIN
  IF to_regclass('schema_migrations') IS NOT NULL THEN
    DELETE FROM schema_migrations WHERE nom='019_disparitions_cle_client.sql';
  END IF;
END $$;
COMMIT;
