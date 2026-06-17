-- =====================================================================
-- inject_incidents.sql — jeu d'incidents de demonstration pour valider
-- l'analyse spatiale (test E du protocole). Repartit des incidents clotures
-- sur les principaux quartiers de Lubumbashi, avec des poids differents pour
-- faire emerger des zones de recurrence (zones-risque) et une carte de chaleur
-- realiste.
--
-- Les incidents sont rattaches au citoyen de demo et marques
-- 'Incident de demonstration (injecte)' pour pouvoir etre supprimes ensuite.
--
-- Variable psql obligatoire :mult (multiplicateur de volume).
--   docker exec -i alerte-geo-postgres psql -U postgres -d alerte_geo \
--     -v mult=1 -f - < inject_incidents.sql
-- (mult=1 -> ~40 incidents ; mult=2 -> ~80, etc.)
-- =====================================================================

WITH params AS (SELECT :mult::int AS mult),
c AS (SELECT id AS citoyen_id FROM citoyens ORDER BY date_inscription LIMIT 1),
quartiers(nom, lat, lng, poids) AS (
  VALUES
    ('Centre-ville', -11.6647, 27.4825, 8),
    ('Kenya',        -11.6420, 27.5060, 7),
    ('Katuba',       -11.6950, 27.4520, 6),
    ('Kampemba',     -11.6820, 27.5180, 5),
    ('Ruashi',       -11.6190, 27.5400, 4),
    ('Annexe',       -11.6050, 27.4600, 3),
    ('Kamalondo',    -11.6720, 27.4790, 4),
    ('Bel-Air',      -11.6520, 27.4650, 3)
),
gen AS MATERIALIZED (
  SELECT
    c.citoyen_id,
    round((q.lat + (random()-0.5)*0.02)::numeric, 6)        AS lat,
    round((q.lng + (random()-0.5)*0.02)::numeric, 6)        AS lng,
    (ARRAY['medical','securite','incendie','accident','autre'])[(1+floor(random()*5))::int] AS type,
    NOW() - random() * interval '120 days'                  AS ts
  FROM quartiers q
  CROSS JOIN params p
  CROSS JOIN c
  CROSS JOIN LATERAL generate_series(1, q.poids * p.mult) g
),
ins AS (
  INSERT INTO alertes
    (citoyen_id, type_incident, statut, localisation, latitude, longitude,
     description, created_at, prise_en_charge_at, cloture_at)
  SELECT
    citoyen_id, type::type_incident_enum, 'cloture',
    ST_SetSRID(ST_MakePoint(lng, lat), 4326), lat, lng,
    'Incident de demonstration (injecte)',
    ts, ts + interval '8 min', ts + interval '35 min'
  FROM gen
  RETURNING id, type_incident, localisation, cloture_at
)
INSERT INTO historique_incidents
  (alerte_id, localisation, type_incident, duree_intervention, horodatage_cloture)
SELECT
  id, localisation, type_incident,
  (10 + random()*50) * interval '1 minute', cloture_at
FROM ins;