// Le secouriste peut encore rappeler la victime un jour après la fin, pour un objet oublié
// par exemple. Ensuite, son nom, son numéro et son lieu exact ne lui servent plus.
const DELAI_MS = 24 * 3600 * 1000
const TERMINES = ['cloture', 'annulee']

/** Zone d'environ 1 km. Un nombre reste un nombre : l'application Android d'origine l'exige. */
const zone = coordonnee => coordonnee == null ? null : Math.round(coordonnee * 100) / 100

/**
 * Une alerte telle que le secouriste a le droit de la voir. `victime_jusqua_at` dit à
 * l'application quand effacer sa propre copie, même sans réseau. Une alerte annulée avant
 * que cette heure soit gardée est considérée comme ancienne.
 */
function vueParSecouriste(alerte, maintenant = Date.now()) {
  if (!TERMINES.includes(alerte.statut)) return alerte
  const fin = alerte.cloture_at || alerte.annulee_at
  const limite = fin ? new Date(fin).getTime() + DELAI_MS : 0
  if (maintenant < limite) return { ...alerte, victime_jusqua_at: new Date(limite).toISOString() }
  return {
    ...alerte,
    latitude: zone(alerte.latitude), longitude: zone(alerte.longitude),
    description: null, precision_m: null, position_at: null,
    citoyen_nom: null, citoyen_prenom: null, citoyen_telephone: null,
    victime_jusqua_at: null
  }
}

module.exports = { vueParSecouriste }
