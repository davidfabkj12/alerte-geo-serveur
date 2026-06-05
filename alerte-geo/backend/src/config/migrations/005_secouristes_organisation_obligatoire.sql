-- Migration idempotente : organisation_id devient obligatoire sur secouristes.
-- Phase 3. Rattache les secouristes orphelins (auto-inscrits avant la refonte) à
-- une organisation, puis pose la contrainte NOT NULL.

DO $$
DECLARE
  v_org  UUID;
  v_user UUID;
BEGIN
  IF EXISTS (SELECT 1 FROM secouristes WHERE organisation_id IS NULL) THEN
    -- Organisation cible : l'hôpital de démo s'il existe, sinon une org de transition.
    SELECT o.id INTO v_org
      FROM organisations o
      JOIN utilisateurs u ON u.id = o.utilisateur_id
     WHERE u.email = 'hopital@alerte.cd';

    IF v_org IS NULL THEN
      INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
        VALUES ('Organisation de transition', 'Organisation', '+243970000099',
                'transition@alerte.cd', 'x', 'organisation')
        ON CONFLICT (email) DO NOTHING
        RETURNING id INTO v_user;
      IF v_user IS NULL THEN
        SELECT id INTO v_user FROM utilisateurs WHERE email = 'transition@alerte.cd';
      END IF;

      INSERT INTO organisations (utilisateur_id, nom, type, domaines, statut_verification, verifie_at)
        VALUES (v_user, 'Organisation de transition', 'etatique',
                ARRAY['medical','securite','incendie','accident','autre']::type_incident_enum[],
                'verifie', NOW())
        RETURNING id INTO v_org;
    END IF;

    UPDATE secouristes SET organisation_id = v_org WHERE organisation_id IS NULL;
  END IF;
END $$;

ALTER TABLE secouristes ALTER COLUMN organisation_id SET NOT NULL;

-- verifie_par : la suppression d'un admin ne doit pas être bloquée par d'anciennes
-- vérifications de secouristes → ON DELETE SET NULL (cohérent avec organisations).
ALTER TABLE secouristes DROP CONSTRAINT IF EXISTS secouristes_verifie_par_fkey;
ALTER TABLE secouristes
  ADD CONSTRAINT secouristes_verifie_par_fkey
  FOREIGN KEY (verifie_par) REFERENCES utilisateurs(id) ON DELETE SET NULL;