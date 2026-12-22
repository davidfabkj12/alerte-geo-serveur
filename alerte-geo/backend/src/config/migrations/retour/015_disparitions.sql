-- À exécuter manuellement après retour au code précédent, écritures arrêtées.
-- N'efface pas de données métier. Si le module a été utilisé, exporter et
-- préparer une reprise adaptée au lieu de supprimer les tables.
BEGIN;
LOCK TABLE villes, disparitions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM villes) OR EXISTS (SELECT 1 FROM disparitions) THEN
    RAISE EXCEPTION 'Retour 015 refusé : des villes ou des disparitions existent';
  END IF;
END $$;
DROP TABLE disparitions;
ALTER TABLE organisations DROP COLUMN valide_disparitions, DROP COLUMN ville_id;
ALTER TABLE citoyens DROP COLUMN ville_id;
DROP TABLE villes;
DO $$
BEGIN
  IF to_regclass('schema_migrations') IS NOT NULL THEN
    DELETE FROM schema_migrations WHERE nom = '015_disparitions.sql';
  END IF;
END $$;
COMMIT;
