const { db } = require('../config/database')
const { getClient } = require('../config/mqtt')

async function publier(id, message) {
  const client = getClient()
  if (!client?.connected) throw new Error('MQTT indisponible')
  await client.publishAsync('notifications/secouriste/' + id, JSON.stringify(message),
    { qos: 1, retain: false })
}

// Réserver brièvement, sans conserver de transaction pendant les appels réseau.
// Chaque réservation change la version pour isoler les accusés tardifs.
async function traiter({ fcm, mqtt = publier }) {
  const lot = await db.any(`
    WITH candidats AS (
      SELECT disparition_id, canal, destinataire FROM diffusion_disparitions
      WHERE prochain_at <= NOW() AND ($1 OR canal='mqtt')
      ORDER BY prochain_at LIMIT 32 FOR UPDATE SKIP LOCKED
    )
    UPDATE diffusion_disparitions q
    SET prochain_at=NOW()+interval '60 seconds', version=uuid_generate_v4()
    FROM candidats c
    WHERE (q.disparition_id,q.canal,q.destinataire)=(c.disparition_id,c.canal,c.destinataire)
    RETURNING q.*`, [Boolean(fcm)])
  await Promise.all(lot.map(async ligne => {
    const { disparition_id, evenement, destinataire, canal, version } = ligne
    const eligible = await db.oneOrNone(`
      SELECT 1 FROM diffusion_disparitions q JOIN disparitions d ON d.id=q.disparition_id
      WHERE q.version=$1 AND (q.evenement='retiree' OR d.expiration_at > NOW())
        AND (q.canal='fcm' OR EXISTS (
          SELECT 1 FROM secouristes s JOIN utilisateurs u ON u.id=s.utilisateur_id
          JOIN organisations o ON o.id=s.organisation_id
          JOIN utilisateurs parent ON parent.id=o.utilisateur_id
          JOIN villes v ON v.id=q.ville_id
          WHERE s.utilisateur_id=q.destinataire AND s.statut='en_service'
            AND u.actif AND parent.actif AND o.statut_verification='verifie'
            AND ST_DWithin(s.position::geography,v.centre::geography,v.rayon_metres)
        ))`, [version])
    if (eligible) {
      const envoyer = canal === 'fcm' ? fcm : mqtt
      let minuterie
      try {
        await Promise.race([
          envoyer(destinataire, { disparition_id, evenement }),
          new Promise((_, rejet) => { minuterie = setTimeout(rejet, 15000) })
        ])
      } catch {
        console.warn('Diffusion différée sur ' + canal)
        await db.none(`UPDATE diffusion_disparitions SET essais=essais+1,
          prochain_at=NOW()+interval '30 seconds' * (1 << LEAST(essais, 7))
          WHERE version=$1`, [version])
        return
      } finally {
        clearTimeout(minuterie)
      }
    }
    await db.none('DELETE FROM diffusion_disparitions WHERE version=$1', [version])
  }))
}

function demarrer(fcm) {
  let occupe = false
  setInterval(async () => {
    if (occupe) return
    occupe = true
    try {
      await traiter({ fcm })
    } catch {
      console.error('Lecture de la file de diffusion impossible')
    } finally {
      occupe = false
    }
  }, 2000).unref()
}

module.exports = { traiter, demarrer }
