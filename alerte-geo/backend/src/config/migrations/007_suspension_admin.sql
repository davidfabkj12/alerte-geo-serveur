-- Migration idempotente : tracer la source d'une suspension de compte.
-- L'organisation ne doit pas pouvoir réactiver un secouriste suspendu par l'admin.

ALTER TABLE utilisateurs
  ADD COLUMN IF NOT EXISTS suspendu_par_admin BOOLEAN NOT NULL DEFAULT FALSE;

-- Les comptes déjà inactifs avant cette migration sont considérés comme suspendus
-- par l'admin (seule source de suspension existante jusqu'ici).
UPDATE utilisateurs SET suspendu_par_admin = TRUE WHERE actif = FALSE;
