// Fonctions partagées par les deux portails, chargées avant leur script.

// Toute donnée saisie par un utilisateur (nom, email, nom de fichier…) passe par esc()
// avant d'entrer dans innerHTML ou bindPopup : sans cela, un nom piégé à l'inscription
// exécuterait du JavaScript dans la session du portail (vol du jeton).
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
}

const TYPE_LABELS = { medical: 'Médical', securite: 'Sécurité', incendie: 'Incendie', accident: 'Accident', autre: 'Autre' }
const VERIF_LABELS = { en_attente: 'En attente', verifie: 'Validée', rejete: 'Refusée' }
const SERVICE_LABELS = { en_service: 'En service', hors_service: 'Hors service', en_intervention: 'En intervention' }
const DOC_LABELS = {
  piece_identite: 'Pièce d’identité', certificat_secourisme: 'Certificat de secourisme',
  licence: 'Licence', agrement: 'Agrément', autre: 'Autre document'
}
const libelleDomaines = codes => (codes || []).map(c => TYPE_LABELS[c] || c).join(', ') || 'Non renseigné'
const dateCourte = v => v ? new Date(v).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Non renseigné'
const dateHeure = v => v ? new Date(v).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : 'Non renseigné'

/** fetch dont l'échec réseau donne un message compréhensible, sans détail technique. */
async function joindre(url, options) {
  try { return await fetch(url, options) }
  catch { throw new Error('Connexion impossible. Vérifiez votre réseau, puis réessayez.') }
}

document.body.insertAdjacentHTML('beforeend', `
  <div id="toast" role="status"></div>
  <dialog class="modal-overlay" id="dialog-modal" aria-labelledby="dialog-title">
    <form class="modal etroit" method="dialog">
      <div class="modal-header"><h3 id="dialog-title"></h3></div>
      <div class="modal-body"><p id="dialog-message"></p>
        <div class="form-group hidden" id="dialog-saisie" style="margin:14px 0 0"><label for="dialog-input">Motif (facultatif)</label>
        <textarea id="dialog-input" rows="3"></textarea></div></div>
      <div class="modal-footer"><button class="btn" id="dialog-cancel" value="">Annuler</button>
        <button class="btn" id="dialog-confirm" value="ok"></button></div>
    </form>
  </dialog>`)

/** Confirmation, avec motif si demandé. Rend null si la personne annule, sinon true ou le motif. */
function uiDialog({ title, message, withInput = false, confirmLabel, danger = false }) {
  const boite = document.getElementById('dialog-modal')
  const champ = document.getElementById('dialog-input')
  const valider = document.getElementById('dialog-confirm')
  document.getElementById('dialog-title').textContent = title
  document.getElementById('dialog-message').textContent = message
  document.getElementById('dialog-saisie').classList.toggle('hidden', !withInput)
  champ.value = ''
  valider.textContent = confirmLabel
  valider.className = 'btn ' + (danger ? 'danger' : 'principal')
  boite.returnValue = '' // Échap laisse la valeur précédente
  boite.showModal()
  // Une action dangereuse ne doit pas partir sur un simple appui sur Entrée.
  ;(withInput ? champ : danger ? document.getElementById('dialog-cancel') : valider).focus()
  return new Promise(resolve => boite.addEventListener('close', () =>
    resolve(boite.returnValue !== 'ok' ? null : withInput ? champ.value : true), { once: true }))
}

let _tTimeout
function toast(msg, type = 'info') {
  const el = document.getElementById('toast')
  // Une fenêtre ouverte masque le reste de la page : le message doit s'y trouver.
  ;(document.querySelector('dialog[open]') || document.body).appendChild(el)
  el.textContent = msg
  el.className = `show ${type}`
  clearTimeout(_tTimeout)
  _tTimeout = setTimeout(() => { el.className = '' }, 5000)
}

// Un clic sur le fond ferme la fenêtre, comme Échap.
document.addEventListener('click', e => {
  if (e.target.matches?.('dialog.modal-overlay')) e.target.close()
})
