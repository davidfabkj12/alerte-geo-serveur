-- Migration idempotente : retrait du vestige de vérification individuelle des
-- secouristes. Devenu obsolète depuis la refonte « organisations » (phase 3) :
-- un secouriste est créé par son organisation, déjà vérifiée par l'admin, donc
-- déjà considéré opérationnel — la certification individuelle (pièces, statut
-- en_attente/verifie/rejete par secouriste) ne servait plus à rien.
-- À appliquer sur une base existante (le schema.sql couvre les installs neuves).

DROP TABLE IF EXISTS documents_secouriste CASCADE;

ALTER TABLE secouristes
  DROP COLUMN IF EXISTS statut_verification,
  DROP COLUMN IF EXISTS type_secouriste,
  DROP COLUMN IF EXISTS organisation,
  DROP COLUMN IF EXISTS verifie_par,
  DROP COLUMN IF EXISTS verifie_at,
  DROP COLUMN IF EXISTS motif_rejet;

-- type_secouriste_enum, statut_verif_enum et type_document_enum restent : encore
-- utilisés par organisations.type / organisations.statut_verification /
-- documents_organisation.
