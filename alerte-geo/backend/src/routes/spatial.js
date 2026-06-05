const express   = require('express')
const { db }    = require('../config/database')
const { authenticate, authorize } = require('../middleware/auth')

const router = express.Router()

// GET /api/spatial/incidents — tous les incidents pour la carte
router.get('/incidents', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const { debut, fin, type } = req.query
    let conditions = []
    let params = []
    let idx = 1

    if (debut) { conditions.push(`horodatage_cloture >= $${idx++}`); params.push(debut) }
    if (fin)   { conditions.push(`horodatage_cloture <= $${idx++}`); params.push(fin) }
    if (type)  { conditions.push(`type_incident = $${idx++}`);       params.push(type) }

    const where = conditions.length ? 'WHERE ' + conditions.join(' AND ') : ''

    const incidents = await db.manyOrNone(
      `SELECT
         id,
         ST_Y(localisation::geometry) AS latitude,
         ST_X(localisation::geometry) AS longitude,
         type_incident,
         duree_intervention,
         horodatage_cloture
       FROM historique_incidents
       ${where}
       ORDER BY horodatage_cloture DESC
       LIMIT 500`,
      params
    )

    res.json({ success: true, data: incidents })
  } catch (err) { next(err) }
})

// GET /api/spatial/chaleur — données pondérées pour carte de chaleur
router.get('/chaleur', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const { jours = 30 } = req.query

    const data = await db.manyOrNone(
      `SELECT
         ROUND(ST_Y(localisation::geometry)::numeric, 4) AS latitude,
         ROUND(ST_X(localisation::geometry)::numeric, 4) AS longitude,
         COUNT(*) AS poids,
         type_incident
       FROM historique_incidents
       WHERE horodatage_cloture > NOW() - ($1 || ' days')::INTERVAL
       GROUP BY
         ROUND(ST_Y(localisation::geometry)::numeric, 4),
         ROUND(ST_X(localisation::geometry)::numeric, 4),
         type_incident
       ORDER BY poids DESC`,
      [parseInt(jours)]
    )

    res.json({ success: true, data })
  } catch (err) { next(err) }
})

// GET /api/spatial/zones-risque — zones à forte récurrence
router.get('/zones-risque', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const zones = await db.manyOrNone(
      `SELECT
         COUNT(*) AS nb_incidents,
         ST_AsGeoJSON(ST_Centroid(ST_Collect(localisation::geometry))) AS centre_geojson,
         ROUND(AVG(ST_Y(localisation::geometry))::numeric, 5) AS latitude,
         ROUND(AVG(ST_X(localisation::geometry))::numeric, 5) AS longitude,
         mode() WITHIN GROUP (ORDER BY type_incident) AS type_dominant
       FROM historique_incidents
       WHERE horodatage_cloture > NOW() - INTERVAL '6 months'
       GROUP BY ST_SnapToGrid(localisation::geometry, 0.005)
       HAVING COUNT(*) >= 2
       ORDER BY nb_incidents DESC
       LIMIT 20`
    )

    res.json({ success: true, data: zones })
  } catch (err) { next(err) }
})

// GET /api/spatial/stats — statistiques générales pour le dashboard
router.get('/stats', authenticate, authorize('admin'), async (req, res, next) => {
  try {
    const [totaux, parType, parStatut, evolution] = await Promise.all([
      db.one(`
        SELECT
          COUNT(*)                                          AS total_alertes,
          COUNT(*) FILTER (WHERE statut = 'en_attente')   AS en_attente,
          COUNT(*) FILTER (WHERE statut IN ('en_cours','en_route','sur_place')) AS en_cours,
          COUNT(*) FILTER (WHERE statut = 'cloture')      AS cloturees,
          COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours') AS derniere_24h
        FROM alertes
      `),
      db.manyOrNone(`
        SELECT type_incident, COUNT(*) AS total
        FROM alertes
        GROUP BY type_incident
        ORDER BY total DESC
      `),
      db.manyOrNone(`
        SELECT statut, COUNT(*) AS total
        FROM alertes
        GROUP BY statut
      `),
      db.manyOrNone(`
        SELECT
          DATE_TRUNC('day', created_at) AS jour,
          COUNT(*) AS nb_alertes
        FROM alertes
        WHERE created_at > NOW() - INTERVAL '30 days'
        GROUP BY jour
        ORDER BY jour ASC
      `)
    ])

    res.json({
      success: true,
      data: { totaux, par_type: parType, par_statut: parStatut, evolution_30j: evolution }
    })
  } catch (err) { next(err) }
})

module.exports = router