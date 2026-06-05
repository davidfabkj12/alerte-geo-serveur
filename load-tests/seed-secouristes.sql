-- Seed d'un nombre fixe de secouristes en service, géolocalisés autour de
-- Lubumbashi. Sert au benchmark comparatif des stratégies de recherche.
-- Usage : psql ... -v n=500 -f seed-secouristes.sql
\set n :n

INSERT INTO utilisateurs (nom, prenom, telephone, email, mot_de_passe_hash, role)
SELECT 'Bench', 'S' || g,
       '+24392' || lpad(g::text, 8, '0'),
       'bench.sec.' || g || '@test.cd',
       '$2a$10$abcdefghijklmnopqrstuv', 'secouriste'
FROM generate_series(1, :n) g
ON CONFLICT (email) DO NOTHING;

INSERT INTO secouristes (utilisateur_id, statut, position, derniere_maj_pos,
                         type_secouriste, statut_verification, verifie_at)
SELECT u.id, 'en_service',
       ST_SetSRID(ST_MakePoint(
         27.4794 + (random() - 0.5) * 0.2,
         -11.6647 + (random() - 0.5) * 0.2), 4326),
       NOW(), 'prive', 'verifie', NOW()
FROM utilisateurs u
WHERE u.email LIKE 'bench.sec.%'
  AND NOT EXISTS (SELECT 1 FROM secouristes s WHERE s.utilisateur_id = u.id);

SELECT count(*) AS secouristes_en_service FROM secouristes WHERE statut = 'en_service';
