-- Les demandes par numéro sans réponse sont perdues, ainsi que les surnoms, les essais
-- et les réponses des proches. Refuse de s'exécuter si un proche est écarté en cas
-- d'agression : la version précédente du serveur le préviendrait de nouveau.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM proches WHERE sauf_agression) THEN
    RAISE EXCEPTION 'Des proches sont écartés en cas d''agression : retour refusé';
  END IF;
END $$;
DROP TABLE IF EXISTS alertes_proches;
DELETE FROM proches WHERE proche_utilisateur_id IS NULL;
DROP INDEX IF EXISTS idx_proches_telephone, idx_proches_invites, idx_proches_utilisateur;
ALTER TABLE proches DROP CONSTRAINT IF EXISTS proches_destinataire_connu;
ALTER TABLE proches ALTER COLUMN proche_utilisateur_id SET NOT NULL;
ALTER TABLE proches
  DROP COLUMN IF EXISTS telephone, DROP COLUMN IF EXISTS surnom,
  DROP COLUMN IF EXISTS sauf_agression, DROP COLUMN IF EXISTS retire_at,
  DROP COLUMN IF EXISTS essai_id, DROP COLUMN IF EXISTS essai_at, DROP COLUMN IF EXISTS essai_recu_at;
DO $$
BEGIN
  IF to_regclass('schema_migrations') IS NOT NULL THEN
    DELETE FROM schema_migrations WHERE nom='020_proches_prevenus.sql';
  END IF;
END $$;
COMMIT;
