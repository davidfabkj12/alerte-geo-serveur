-- Migration idempotente : rattachement des secouristes à une organisation.
-- Phase 2 : colonne organisation_id (nullable) + lien du secouriste de démo.

ALTER TABLE secouristes
  ADD COLUMN IF NOT EXISTS organisation_id UUID REFERENCES organisations(id) ON DELETE CASCADE;
CREATE INDEX IF NOT EXISTS idx_secouristes_organisation ON secouristes (organisation_id);

-- Rattacher le secouriste de démo à l'hôpital de démo s'ils existent tous deux.
UPDATE secouristes
   SET organisation_id = (
     SELECT o.id FROM organisations o
     JOIN utilisateurs uo ON uo.id = o.utilisateur_id
     WHERE uo.email = 'hopital@alerte.cd'
   )
 WHERE organisation_id IS NULL
   AND utilisateur_id = (SELECT id FROM utilisateurs WHERE email = 'secouriste@alerte.cd')
   AND EXISTS (
     SELECT 1 FROM organisations o
     JOIN utilisateurs uo ON uo.id = o.utilisateur_id
     WHERE uo.email = 'hopital@alerte.cd'
   );