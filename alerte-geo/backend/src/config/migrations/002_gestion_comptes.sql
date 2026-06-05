-- Migration idempotente : gestion des comptes (suspension / activation).
-- À appliquer sur une base existante (le schema.sql couvre les installs neuves).

-- Colonne d'activation des comptes : un compte suspendu (actif = FALSE)
-- ne peut plus se connecter.
ALTER TABLE utilisateurs
  ADD COLUMN IF NOT EXISTS actif BOOLEAN NOT NULL DEFAULT TRUE;
