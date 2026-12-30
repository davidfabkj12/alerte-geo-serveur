-- Les adresses vérifiées seraient à vérifier de nouveau. Les sessions fermées par un
-- changement de mot de passe redeviendraient valables jusqu'à leur expiration (7 jours) :
-- changer JWT_SECRET en même temps ferme toutes les sessions.
BEGIN;
DROP TABLE IF EXISTS codes_email;
ALTER TABLE utilisateurs DROP COLUMN IF EXISTS email_verifie_at;
ALTER TABLE utilisateurs DROP COLUMN IF EXISTS version_session;
DO $$
BEGIN
  IF to_regclass('schema_migrations') IS NOT NULL THEN
    DELETE FROM schema_migrations WHERE nom='018_codes_email.sql';
  END IF;
END $$;
COMMIT;
