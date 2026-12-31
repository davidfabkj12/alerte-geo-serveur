-- Migration idempotente : fiche de disparition renvoyée après une réponse perdue.
--
-- cle_client : identifiant tiré par l'application pour une fiche et renvoyé à chaque
-- tentative, comme pour les SOS (migration 013). La tentative suivante retrouve la
-- fiche déjà créée au lieu d'en diffuser une seconde à toute la ville.
-- Les fiches existantes gardent une clé vide.

ALTER TABLE disparitions ADD COLUMN IF NOT EXISTS cle_client UUID;

CREATE UNIQUE INDEX IF NOT EXISTS idx_disparitions_cle_client
  ON disparitions (declarant_id, cle_client)
  WHERE cle_client IS NOT NULL;
