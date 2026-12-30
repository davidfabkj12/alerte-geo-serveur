-- Codes à six chiffres envoyés par e-mail : mot de passe oublié et vérification
-- de l'adresse. Un seul code valable par compte et par usage.
CREATE TABLE IF NOT EXISTS codes_email (
  utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  usage          TEXT NOT NULL CHECK (usage IN ('mot_de_passe', 'verification')),
  -- Empreinte du code, jamais le code. NULL : déjà utilisé.
  empreinte      TEXT,
  expire_at      TIMESTAMPTZ NOT NULL,
  essais         SMALLINT NOT NULL DEFAULT 0,
  envoye_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  -- Envois comptés par période de 24 heures.
  envois         SMALLINT NOT NULL DEFAULT 1,
  periode_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (utilisateur_id, usage)
);

ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS email_verifie_at TIMESTAMPTZ;
-- Augmente à chaque changement de mot de passe : les sessions ouvertes avant sont refusées.
ALTER TABLE utilisateurs ADD COLUMN IF NOT EXISTS version_session INTEGER NOT NULL DEFAULT 0;
