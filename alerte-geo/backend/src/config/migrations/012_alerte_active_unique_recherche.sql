-- Migration idempotente (audit, étape 2).
--
-- 1. Une seule alerte active par citoyen, garantie par la base : la vérification
--    applicative (lecture puis insertion) laissait passer deux alertes créées au
--    même instant. L'index unique partiel ferme cette course ; creerAlerte
--    traduit la violation en 409.
-- 2. Recherche de proches par nom/prénom (ILIKE '%…%') : index trigrammes, au lieu
--    d'un parcours complet de la table utilisateurs.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM alertes
    WHERE statut NOT IN ('cloture', 'annulee')
    GROUP BY citoyen_id HAVING COUNT(*) > 1
  ) THEN
    RAISE EXCEPTION 'Migration 012 : des citoyens ont plusieurs alertes actives. Clôturer ou annuler les doublons, puis relancer.';
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_alertes_une_active_par_citoyen
  ON alertes (citoyen_id)
  WHERE statut NOT IN ('cloture', 'annulee');

CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX IF NOT EXISTS idx_utilisateurs_nom_trgm
  ON utilisateurs USING GIN (nom gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_utilisateurs_prenom_trgm
  ON utilisateurs USING GIN (prenom gin_trgm_ops);
