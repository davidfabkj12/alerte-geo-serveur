// Seul le futur traitement serveur de la photo pourra fournir son nom de stockage.
function fichier() {
  throw Object.assign(new Error('Dépôt sécurisé des photos indisponible'), { status: 503 })
}

module.exports = { fichier }
