-- Migration idempotente : suppression d'un compte citoyen, historique et rapports complétés.
--
-- citoyen_id, declarant_id : vides quand le compte a été supprimé. La ligne reste, sans
-- rien qui désigne la personne (voir compteService).
-- annulee_at : heure de l'annulation, inconnue pour les alertes annulées avant cette date.
-- masquee_at : SOS retiré de sa liste par le citoyen ; les secours en gardent la trace.
-- rapport_octets : poids du PDF, annoncé avant de le télécharger sur un réseau lent.

ALTER TABLE alertes      ALTER COLUMN citoyen_id   DROP NOT NULL;
ALTER TABLE disparitions ALTER COLUMN declarant_id DROP NOT NULL;
ALTER TABLE alertes ADD COLUMN IF NOT EXISTS annulee_at     TIMESTAMPTZ;
ALTER TABLE alertes ADD COLUMN IF NOT EXISTS masquee_at     TIMESTAMPTZ;
ALTER TABLE alertes ADD COLUMN IF NOT EXISTS rapport_octets INTEGER;

-- Un rapport envoyé ne se réécrit pas : chaque précision s'ajoute, avec sa date.
CREATE TABLE IF NOT EXISTS rapports_ajouts (
  id         UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  alerte_id  UUID NOT NULL REFERENCES alertes(id) ON DELETE CASCADE,
  auteur_id  UUID REFERENCES utilisateurs(id) ON DELETE SET NULL,
  texte      TEXT,
  fichier    VARCHAR(255),
  octets     INTEGER,
  -- Tirée par l'application : un ajout renvoyé n'est jamais enregistré deux fois.
  cle_client UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (alerte_id, cle_client),
  CHECK (NULLIF(btrim(texte), '') IS NOT NULL OR fichier IS NOT NULL)
);
