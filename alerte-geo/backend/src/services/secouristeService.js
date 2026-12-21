const { db } = require('../config/database')

/**
 * Enregistre la disponibilité demandée et renvoie celle retenue.
 *
 * Un secouriste chargé d'une alerte active n'est pas disponible : « en service »
 * devient alors `en_intervention`, sinon le dispatch lui proposerait un second SOS.
 * L'application envoie « en service » à chaque connexion, y compris en pleine
 * intervention. « Hors service » reste toujours accepté.
 */
async function changerDisponibilite({ secouristeId, statut }) {
  return db.tx(async t => {
    // Attendre une acceptation ou une clôture en cours avant de lire les alertes,
    // dans une requête séparée qui verra leur résultat.
    await t.one('SELECT id FROM secouristes WHERE id = $1 FOR UPDATE', [secouristeId])
    return t.one(`
      UPDATE secouristes
      SET statut = CASE
        WHEN $2 = 'en_service' AND EXISTS (
          SELECT 1 FROM alertes
          WHERE secouriste_id = $1 AND statut NOT IN ('cloture', 'annulee')
        ) THEN 'en_intervention'
        ELSE $2
      END::statut_sec_enum
      WHERE id = $1
      RETURNING id, statut
    `, [secouristeId, statut])
  })
}

module.exports = { changerDisponibilite }
