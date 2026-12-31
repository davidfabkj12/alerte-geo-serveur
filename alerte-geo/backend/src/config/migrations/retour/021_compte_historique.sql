-- Retour de la migration 021. Refusé si des données ne tiendraient plus dans l'ancien schéma.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM alertes WHERE citoyen_id IS NULL)
     OR EXISTS (SELECT 1 FROM disparitions WHERE declarant_id IS NULL) THEN
    RAISE EXCEPTION 'Des comptes ont été supprimés : retour refusé';
  END IF;
  IF EXISTS (SELECT 1 FROM alertes WHERE masquee_at IS NOT NULL) THEN
    RAISE EXCEPTION 'Des SOS ont été retirés de leur liste : retour refusé';
  END IF;
  IF to_regclass('rapports_ajouts') IS NOT NULL AND EXISTS (SELECT 1 FROM rapports_ajouts) THEN
    RAISE EXCEPTION 'Des rapports ont été complétés : retour refusé';
  END IF;
END $$;
DROP TABLE IF EXISTS rapports_ajouts;
ALTER TABLE alertes
  DROP COLUMN IF EXISTS annulee_at, DROP COLUMN IF EXISTS masquee_at, DROP COLUMN IF EXISTS rapport_octets;
ALTER TABLE alertes      ALTER COLUMN citoyen_id   SET NOT NULL;
ALTER TABLE disparitions ALTER COLUMN declarant_id SET NOT NULL;
DO $$
BEGIN
  IF to_regclass('schema_migrations') IS NOT NULL THEN
    DELETE FROM schema_migrations WHERE nom='021_compte_historique.sql';
  END IF;
END $$;
COMMIT;
