-- Migration idempotente : index manquants relevés par l'audit (AUDIT.md, 2026-10-25).
-- À appliquer sur une base existante (le schema.sql couvre les installs neuves).
--
-- - alertes(citoyen_id) / alertes(secouriste_id) : clés étrangères filtrées à
--   chaque « mes alertes » (citoyen) et « mes interventions » (secouriste).
-- - tentatives_attribution(statut, created_at) : le balayage d'expiration des
--   propositions parcourt cette table toutes les 10 s ; index partiel sur les
--   seules propositions ouvertes, la grande majorité des lignes étant closes.

CREATE INDEX IF NOT EXISTS idx_alertes_citoyen    ON alertes (citoyen_id);
CREATE INDEX IF NOT EXISTS idx_alertes_secouriste ON alertes (secouriste_id);
CREATE INDEX IF NOT EXISTS idx_tentatives_ouvertes
  ON tentatives_attribution (created_at)
  WHERE statut = 'proposee';
