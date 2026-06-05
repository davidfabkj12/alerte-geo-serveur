-- Migration idempotente : organisations (maisons mères des secouristes).
-- Phase 1 : rôle + tables + circuit de vérification admin.
-- À appliquer sur une base existante (le schema.sql couvre les installs neuves).
-- NB : exécuter hors transaction (ADD VALUE sur un enum) — `psql -f` convient.

-- 1. Nouveau rôle
ALTER TYPE role_enum ADD VALUE IF NOT EXISTS 'organisation';

-- 2. Table organisations
CREATE TABLE IF NOT EXISTS organisations (
  id                   UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  utilisateur_id       UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  nom                  VARCHAR(200) NOT NULL,
  type                 type_secouriste_enum NOT NULL DEFAULT 'prive',
  domaines             type_incident_enum[] NOT NULL DEFAULT '{}',
  adresse              TEXT,
  position             GEOMETRY(Point, 4326),
  statut_verification  statut_verif_enum NOT NULL DEFAULT 'en_attente',
  verifie_par          UUID REFERENCES utilisateurs(id) ON DELETE SET NULL,
  verifie_at           TIMESTAMPTZ,
  motif_rejet          TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(utilisateur_id)
);
CREATE INDEX IF NOT EXISTS idx_organisations_statut ON organisations (statut_verification);

-- 3. Pièces justificatives de l'organisation
CREATE TABLE IF NOT EXISTS documents_organisation (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  organisation_id UUID NOT NULL REFERENCES organisations(id) ON DELETE CASCADE,
  type_document   type_document_enum NOT NULL,
  nom_fichier     VARCHAR(255) NOT NULL,
  nom_original    VARCHAR(255),
  mime_type       VARCHAR(100),
  taille_octets   INTEGER,
  chemin          TEXT NOT NULL,
  uploaded_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_documents_organisation ON documents_organisation (organisation_id);

-- Phases suivantes (non incluses ici) :
--   secouristes.organisation_id, suppression de organisation VARCHAR + vérif individuelle,
--   documents_secouriste → documents_organisation, dispatch par domaine.