-- Migration idempotente : escalade des alertes sans secouriste (audit, étape 2).
-- escaladee_at : date à laquelle aucun secouriste n'était disponible dans le rayon
-- de dispatch ; le citoyen a été prévenu et l'alerte est re-proposée par le
-- balayage périodique. Sert aussi à l'espace admin (alertes « sans secouriste »).

ALTER TABLE alertes ADD COLUMN IF NOT EXISTS escaladee_at TIMESTAMPTZ;
