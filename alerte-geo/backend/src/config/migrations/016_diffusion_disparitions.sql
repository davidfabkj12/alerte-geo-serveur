-- Dernier état à synchroniser par fiche et destinataire. Aucun contenu de fiche.
CREATE TABLE IF NOT EXISTS diffusion_disparitions (
  disparition_id UUID NOT NULL REFERENCES disparitions(id) ON DELETE CASCADE,
  ville_id UUID NOT NULL REFERENCES villes(id),
  canal TEXT NOT NULL CHECK (canal IN ('fcm','mqtt')),
  destinataire UUID NOT NULL,
  evenement TEXT NOT NULL CHECK (evenement IN ('nouvelle','retiree')),
  version UUID NOT NULL DEFAULT uuid_generate_v4(),
  prochain_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  essais INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (disparition_id, canal, destinataire)
);
CREATE INDEX IF NOT EXISTS idx_diffusion_prochain ON diffusion_disparitions(prochain_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_diffusion_version ON diffusion_disparitions(version);

CREATE OR REPLACE FUNCTION programmer_diffusion_disparition() RETURNS trigger AS $$
DECLARE
  action TEXT;
BEGIN
  IF TG_OP = 'UPDATE' AND OLD.statut = NEW.statut THEN RETURN NEW; END IF;
  IF NEW.statut IN ('non_verifiee','validee') THEN
    action := 'nouvelle';
  ELSIF NEW.cloture_at IS NOT NULL AND NEW.diffusion_at IS NOT NULL THEN
    action := 'retiree';
  ELSE
    RETURN NEW;
  END IF;

  -- Remplacer aussi les tentatives en attente, dans la transaction de la fiche.
  DELETE FROM diffusion_disparitions WHERE disparition_id=NEW.id;
  INSERT INTO diffusion_disparitions(disparition_id, ville_id, canal, destinataire, evenement)
  VALUES (NEW.id, NEW.ville_id, 'fcm', NEW.ville_id, action);

  INSERT INTO diffusion_disparitions(disparition_id, ville_id, canal, destinataire, evenement)
  SELECT NEW.id, NEW.ville_id, 'mqtt', s.utilisateur_id, action
    FROM secouristes s JOIN utilisateurs u ON u.id=s.utilisateur_id
    JOIN organisations o ON o.id=s.organisation_id
    JOIN utilisateurs parent ON parent.id=o.utilisateur_id
    JOIN villes v ON v.id=NEW.ville_id
    WHERE s.statut='en_service' AND u.actif AND parent.actif AND o.statut_verification='verifie'
      AND ST_DWithin(s.position::geography,v.centre::geography,v.rayon_metres);
  RETURN NEW;
END
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS diffusion_statut ON disparitions;
CREATE TRIGGER diffusion_statut AFTER INSERT OR UPDATE OF statut ON disparitions
FOR EACH ROW EXECUTE FUNCTION programmer_diffusion_disparition();
