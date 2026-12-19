-- Migration additive : précision et âge de la position envoyée avec le SOS.
--
-- precision_m : rayon d'incertitude annoncé par le téléphone, en mètres. Une
-- position approximative (permission « position approximative » d'Android, de
-- l'ordre du kilomètre) est acceptée : mieux vaut une alerte imprécise que pas
-- d'alerte. Le secouriste en est averti et appelle la victime pour la situer.
-- position_at : heure de la mesure. La dernière position connue peut précéder
-- le SOS de plusieurs minutes.
-- NULL dans les deux colonnes : information non transmise (application plus
-- ancienne), le comportement reste celui d'avant.
--
-- Opération inverse :
--   ALTER TABLE alertes DROP COLUMN IF EXISTS position_at;
--   ALTER TABLE alertes DROP COLUMN IF EXISTS precision_m;

ALTER TABLE alertes ADD COLUMN IF NOT EXISTS precision_m REAL CHECK (precision_m >= 0);
ALTER TABLE alertes ADD COLUMN IF NOT EXISTS position_at TIMESTAMPTZ;
