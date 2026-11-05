-- Migration idempotente : SOS envoyé hors ligne puis rejoué (audit, fiabilité terrain).
--
-- cle_client : identifiant tiré par l'application au moment du SOS et renvoyé à
-- chaque nouvelle tentative. Si la réponse du serveur s'est perdue (coupure réseau),
-- la tentative suivante retrouve l'alerte déjà créée au lieu d'en créer une seconde.
-- declenchee_at : heure du SOS sur le téléphone ; l'écart avec created_at mesure le
-- temps passé hors réseau avant que l'alerte n'atteigne le serveur.

ALTER TABLE alertes ADD COLUMN IF NOT EXISTS cle_client    UUID;
ALTER TABLE alertes ADD COLUMN IF NOT EXISTS declenchee_at TIMESTAMPTZ;

CREATE UNIQUE INDEX IF NOT EXISTS idx_alertes_cle_client
  ON alertes (citoyen_id, cle_client)
  WHERE cle_client IS NOT NULL;
