-- Disparitions, étape 1. Aucun envoi ni ville préconfigurée.
-- Retour manuel sur une installation vide dans retour/015_disparitions.sql.
CREATE TABLE IF NOT EXISTS villes (
  id             UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  nom            VARCHAR(150) NOT NULL CHECK (btrim(nom) <> ''),
  numero_urgence VARCHAR(20) NOT NULL CHECK (btrim(numero_urgence) <> ''),
  centre         GEOMETRY(Point, 4326) NOT NULL,
  rayon_metres   INTEGER NOT NULL CHECK (rayon_metres > 0),
  CHECK (NOT ST_IsEmpty(centre) AND ST_X(centre) BETWEEN -180 AND 180
         AND ST_Y(centre) BETWEEN -90 AND 90)
);

-- Les installations existantes restent sans ville jusqu'au choix explicite du profil.
ALTER TABLE citoyens ADD COLUMN IF NOT EXISTS ville_id UUID REFERENCES villes(id);
ALTER TABLE organisations ADD COLUMN IF NOT EXISTS ville_id UUID REFERENCES villes(id);
ALTER TABLE organisations ADD COLUMN IF NOT EXISTS valide_disparitions BOOLEAN NOT NULL DEFAULT FALSE
  CHECK (NOT valide_disparitions OR (statut_verification = 'verifie' AND ville_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS idx_citoyens_ville ON citoyens (ville_id);
CREATE INDEX IF NOT EXISTS idx_organisations_ville ON organisations (ville_id);

CREATE TABLE IF NOT EXISTS disparitions (
  id                      UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  declarant_id            UUID NOT NULL REFERENCES citoyens(id),
  ville_id                UUID NOT NULL REFERENCES villes(id),
  validateur_id           UUID REFERENCES utilisateurs(id),
  statut                  TEXT NOT NULL DEFAULT 'en_attente'
                          CHECK (statut IN ('en_attente', 'non_verifiee', 'validee',
                                           'refusee', 'retiree', 'cloturee', 'expiree')),
  prenom                  VARCHAR(100) NOT NULL CHECK (btrim(prenom) <> ''),
  age                     SMALLINT NOT NULL CHECK (age >= 0),
  mineur                  BOOLEAN NOT NULL,
  signalement             TEXT NOT NULL CHECK (btrim(signalement) <> ''),
  dernier_lieu            TEXT NOT NULL CHECK (btrim(dernier_lieu) <> ''),
  disparition_at          TIMESTAMPTZ NOT NULL,
  telephone_famille       VARCHAR(20),
  telephone_confirme      BOOLEAN NOT NULL DEFAULT FALSE,
  photo_fichier           VARCHAR(255),
  motif                   TEXT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  validation_at           TIMESTAMPTZ,
  diffusion_at            TIMESTAMPTZ,
  expiration_at           TIMESTAMPTZ,
  cloture_at              TIMESTAMPTZ,

  -- Une diffusion avant validation est réservée aux fiches de mineurs.
  CHECK (statut <> 'non_verifiee' OR mineur),
  CHECK (statut NOT IN ('en_attente', 'non_verifiee') OR validation_at IS NULL),
  CHECK (statut <> 'validee' OR (validateur_id IS NOT NULL AND validation_at IS NOT NULL
                                AND telephone_confirme)),
  CHECK (NOT telephone_confirme OR validation_at IS NOT NULL),
  CHECK (statut <> 'en_attente' OR diffusion_at IS NULL),
  CHECK (statut NOT IN ('non_verifiee', 'validee') OR diffusion_at IS NOT NULL),
  CHECK ((diffusion_at IS NULL) = (expiration_at IS NULL)),
  CHECK (expiration_at > diffusion_at),
  CHECK ((statut IN ('refusee', 'retiree', 'cloturee', 'expiree')) = (cloture_at IS NOT NULL)),
  -- Effacer les références sensibles dans la même opération que la clôture.
  CHECK (CASE WHEN cloture_at IS NULL THEN
            NULLIF(btrim(photo_fichier), '') IS NOT NULL AND NULLIF(btrim(telephone_famille), '') IS NOT NULL
         ELSE photo_fichier IS NULL AND telephone_famille IS NULL END)
);
CREATE INDEX IF NOT EXISTS idx_disparitions_ville_statut ON disparitions (ville_id, statut, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_disparitions_declarant ON disparitions (declarant_id);
CREATE INDEX IF NOT EXISTS idx_disparitions_validateur ON disparitions (validateur_id);
CREATE INDEX IF NOT EXISTS idx_disparitions_expiration ON disparitions (expiration_at) WHERE cloture_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_disparitions_cloture ON disparitions (cloture_at) WHERE cloture_at IS NOT NULL;
