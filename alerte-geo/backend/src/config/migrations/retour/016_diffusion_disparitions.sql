-- Arrêter les écritures avant le retour à la version précédente.
BEGIN;
LOCK TABLE disparitions, diffusion_disparitions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM diffusion_disparitions) THEN
    RAISE EXCEPTION 'Retour refusé : notifications en attente';
  END IF;
  IF to_regclass('schema_migrations') IS NOT NULL THEN
    DELETE FROM schema_migrations WHERE nom='016_diffusion_disparitions.sql';
  END IF;
END $$;
DROP TRIGGER diffusion_statut ON disparitions;
DROP FUNCTION programmer_diffusion_disparition();
DROP TABLE diffusion_disparitions;
COMMIT;
