-- Migration idempotente : secouristes privés + certification + documents.
-- À appliquer sur une base existante (le schema.sql couvre les installs neuves).

-- Nouveaux types ENUM (gardes anti-doublon)
DO $$ BEGIN
  CREATE TYPE type_secouriste_enum AS ENUM ('etatique', 'prive');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE statut_verif_enum AS ENUM ('en_attente', 'verifie', 'rejete');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  CREATE TYPE type_document_enum AS ENUM ('piece_identite', 'certificat_secourisme', 'autre');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Nouvelle valeur de notification
ALTER TYPE type_notif_enum ADD VALUE IF NOT EXISTS 'verification';

-- Colonnes de typologie / certification sur secouristes
ALTER TABLE secouristes
  ADD COLUMN IF NOT EXISTS type_secouriste     type_secouriste_enum NOT NULL DEFAULT 'prive',
  ADD COLUMN IF NOT EXISTS statut_verification statut_verif_enum    NOT NULL DEFAULT 'en_attente',
  ADD COLUMN IF NOT EXISTS verifie_par         UUID REFERENCES utilisateurs(id),
  ADD COLUMN IF NOT EXISTS verifie_at          TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS motif_rejet         TEXT;

-- Les secouristes déjà présents précèdent la certification → on les considère vérifiés
UPDATE secouristes SET statut_verification = 'verifie' WHERE statut_verification = 'en_attente';

-- Table des pièces justificatives
CREATE TABLE IF NOT EXISTS documents_secouriste (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  secouriste_id   UUID NOT NULL REFERENCES secouristes(id) ON DELETE CASCADE,
  type_document   type_document_enum NOT NULL,
  nom_fichier     VARCHAR(255) NOT NULL,
  nom_original    VARCHAR(255),
  mime_type       VARCHAR(100),
  taille_octets   INTEGER,
  chemin          TEXT NOT NULL,
  uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_documents_secouriste ON documents_secouriste (secouriste_id);
