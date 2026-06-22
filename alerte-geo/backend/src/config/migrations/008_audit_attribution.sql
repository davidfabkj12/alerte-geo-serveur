-- Migration idempotente : audit d'attribution (propositions acceptées/déclinées),
-- regroupement géographique des alertes en doublon, heures de service.
-- À appliquer sur une base existante (le schema.sql couvre les installs neuves).
-- NB : exécuter hors transaction (ADD VALUE sur un enum) — `psql -f` convient.

-- 1. Statut d'une tentative d'attribution
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'statut_tentative_enum') THEN
    CREATE TYPE statut_tentative_enum AS ENUM ('proposee', 'acceptee', 'declinee', 'expiree');
  END IF;
END $$;

-- 2. Rattachement d'une alerte à l'intervention d'une autre (même type + même zone)
ALTER TABLE alertes
  ADD COLUMN IF NOT EXISTS alerte_liee_id UUID REFERENCES alertes(id);
CREATE INDEX IF NOT EXISTS idx_alertes_liee ON alertes (alerte_liee_id);

-- 3. Historique des propositions faites à chaque secouriste
CREATE TABLE IF NOT EXISTS tentatives_attribution (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  alerte_id       UUID NOT NULL REFERENCES alertes(id) ON DELETE CASCADE,
  secouriste_id   UUID NOT NULL REFERENCES secouristes(id) ON DELETE CASCADE,
  statut          statut_tentative_enum NOT NULL DEFAULT 'proposee',
  distance_metres INTEGER,
  latitude        DOUBLE PRECISION,
  longitude       DOUBLE PRECISION,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  decided_at      TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_tentatives_alerte     ON tentatives_attribution (alerte_id);
CREATE INDEX IF NOT EXISTS idx_tentatives_secouriste ON tentatives_attribution (secouriste_id);

-- 4. Heures de service déclarées par l'organisation pour chacun de ses secouristes
CREATE TABLE IF NOT EXISTS horaires_service (
  id              UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  secouriste_id   UUID NOT NULL REFERENCES secouristes(id) ON DELETE CASCADE,
  jour_semaine    SMALLINT NOT NULL CHECK (jour_semaine BETWEEN 0 AND 6),
  heure_debut     TIME NOT NULL,
  heure_fin       TIME NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_horaires_secouriste ON horaires_service (secouriste_id);