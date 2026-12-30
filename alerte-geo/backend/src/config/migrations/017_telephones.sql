-- Téléphones à prévenir quand l'application est fermée. Le jeton est l'adresse
-- donnée par Firebase (Android) ou Apple (iPhone) ; il change avec le temps.
CREATE TABLE IF NOT EXISTS telephones (
  -- Clé primaire : un téléphone n'appartient qu'au dernier compte connecté.
  jeton          TEXT PRIMARY KEY CHECK (length(jeton) BETWEEN 32 AND 1024),
  utilisateur_id UUID NOT NULL REFERENCES utilisateurs(id) ON DELETE CASCADE,
  canal          TEXT NOT NULL CHECK (canal IN ('fcm', 'apns')),
  vu_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_telephones_utilisateur ON telephones (utilisateur_id);
