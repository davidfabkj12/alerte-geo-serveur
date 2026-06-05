-- Migration idempotente : types de pièces justificatives des organisations.
-- Phase « vérification des organisations » : dépôt de licence / agrément avant
-- validation admin. La table documents_organisation existe déjà (migration 003).
-- NB : ADD VALUE hors transaction (psql -f convient).

ALTER TYPE type_document_enum ADD VALUE IF NOT EXISTS 'licence';
ALTER TYPE type_document_enum ADD VALUE IF NOT EXISTS 'agrement';
