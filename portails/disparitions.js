// Composant partagé par les deux portails, chargé avant leur initialisation.
const disparitions = (() => {
  const $ = id => document.getElementById(id)
  const file = $('view-disparitions')
  const gestion = $('view-villes')
  const compteur = $('dp-count')
  const statut = { non_verifiee: 'Mineur · non vérifié', en_attente: 'À vérifier', validee: 'Validée' }
  const date = valeur => new Date(valeur).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' })
  const texte = x => String(x ?? '').replace(/[&<>"']/g, c =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c])
  let vue, session, precedente, son, alerter = false
  let fiches = [], filtre = 'toutes', generation = 0
  const dialogue = document.createElement('dialog')
  dialogue.className = 'dp'
  dialogue.setAttribute('aria-labelledby', 'dp-titre')
  document.body.append(dialogue)
  let portrait, selection
  dialogue.addEventListener('close', () => {
    if (portrait) URL.revokeObjectURL(portrait)
    portrait = selection = null
    dialogue.replaceChildren()
  })

  async function requete(chemin, methode = 'GET', donnees) {
    const res = await fetch(API + chemin, {
      method: methode, cache: 'no-store',
      headers: { Authorization: 'Bearer ' + token, ...(donnees && { 'Content-Type': 'application/json' }) },
      body: JSON.stringify(donnees)
    })
    if (res.status === 401) logout()
    if (res.ok && chemin.endsWith('/photo')) return res.blob()
    const json = await res.json()
    if (!res.ok) {
      const message = res.status === 403 ? 'Votre organisation doit être habilitée pour une ville.' : json.message
      throw Object.assign(new Error(message || 'Opération impossible'), { status: res.status })
    }
    return json.data
  }

  file.innerHTML = `<header><div><h2>Disparitions</h2>
    <p id="dp-suivi">Vérification des accès…</p></div>
    <div class="dp-actions"><button id="dp-son" disabled aria-pressed="false">Activer les alertes</button>
    <button id="dp-actualiser">Actualiser</button></div></header>
    <div id="dp-info" role="status"></div>
    <div id="dp-filtres"></div><div id="dp-liste"></div>`

  $('dp-son').onclick = async () => {
    if (!alerter) {
      try {
        son ||= new AudioContext()
        await son.resume()
      } catch { son = null }
      if (window.Notification?.permission === 'default') {
        try { await Notification.requestPermission() } catch { /* son seul */ }
      }
    }
    alerter = !alerter && Boolean(son || window.Notification?.permission === 'granted')
    $('dp-son').setAttribute('aria-pressed', alerter)
    $('dp-son').textContent = alerter ? 'Désactiver les alertes' : 'Activer les alertes'
    $('dp-info').textContent = alerter
      ? 'Portail ouvert uniquement · ' + [son && 'Son actif', window.Notification?.permission === 'granted' && 'Notifications actives'].filter(Boolean).join(' · ')
      : 'Seul le compteur reste actif.'
  }

  function prevenir() {
    if (!alerter) return
    if (son) {
      const note = son.createOscillator()
      const volume = son.createGain()
      volume.gain.value = 0.1
      note.connect(volume).connect(son.destination)
      note.start()
      note.stop(son.currentTime + 0.4)
    }
    if (window.Notification?.permission === 'granted') {
      try {
        const notif = new Notification('Lushisure', { body: 'Nouveau signalement à vérifier', tag: 'disparitions' })
        notif.onclick = () => { window.focus(); document.querySelector('[data-view="disparitions"]').click() }
      } catch { /* le compteur reste visible */ }
    }
  }

  let verification = false, relancer = false
  async function surveiller() {
    if (!token) return
    if (verification) { relancer = true; return }
    verification = true
    try {
      const etats = await requete('/disparitions/veille')
      const attentes = etats.filter(f => f.statut !== 'validee')
      compteur.textContent = attentes.length || ''
      compteur.title = 'Signalements à vérifier'
      $('dp-suivi').textContent = 'Veille active · toutes les 20 secondes'
      $('dp-son').disabled = false
      if (precedente && attentes.some(f => !precedente.has(f.id))) {
        $('dp-info').textContent = 'Nouveau signalement à vérifier.'
        try { prevenir() } catch { /* garder la file accessible si le son échoue */ }
      }
      const changement = !precedente || precedente.size !== etats.length ||
        etats.some(f => precedente.get(f.id) !== f.statut)
      precedente = new Map(etats.map(f => [f.id, f.statut]))
      if (selection && precedente.get(selection.id) !== selection.statut) {
        dialogue.close()
        $('dp-info').textContent = 'Cette fiche a changé. Consultez sa nouvelle version.'
      }
      if (changement && vue === 'disparitions') await charger()
    } catch (err) {
      precedente = null
      compteur.textContent = err.status === 403 ? '' : '!'
      $('dp-suivi').textContent = err.status === 403 ? err.message : 'Veille interrompue · nouvelle tentative automatique'
      $('dp-son').disabled = true
      $('dp-info').textContent = ''
      if (vue === 'disparitions') vider()
    } finally {
      verification = false
      if (relancer) {
        relancer = false
        precedente = null
        surveiller()
      }
    }
  }

  function vider() {
    generation++
    fiches = []
    $('dp-liste').replaceChildren()
    $('dp-filtres').replaceChildren()
    if (dialogue.open) dialogue.close()
  }

  async function charger() {
    const tour = ++generation
    $('dp-liste').setAttribute('aria-busy', 'true')
    try {
      const liste = await requete('/disparitions')
      if (tour !== generation) return
      fiches = liste.sort((a, b) => Object.keys(statut).indexOf(a.statut) - Object.keys(statut).indexOf(b.statut))
      afficher()
    } catch (err) {
      if (tour !== generation) return
      vider()
      precedente = null
      $('dp-liste').textContent = err.status ? err.message : 'Connexion impossible. Réessayez.'
    } finally { $('dp-liste').removeAttribute('aria-busy') }
  }

  function afficher() {
    const groupes = { toutes: 'Toutes', attente: 'À vérifier', validee: 'Validées' }
    const groupe = cle => fiches.filter(f => cle === 'toutes' || (cle === 'validee') === (f.statut === 'validee'))
    $('dp-filtres').innerHTML = Object.entries(groupes).map(([cle, nom]) =>
      `<button data-filtre="${cle}" aria-pressed="${filtre === cle}">${nom} · ${groupe(cle).length}</button>`).join('')
    $('dp-liste').innerHTML = groupe(filtre).map(f => `<article>
      <div><span class="dp-etat ${f.statut}">${statut[f.statut]}</span>
      <h3>${texte(f.prenom)} · ${f.age} ${f.age > 1 ? 'ans' : 'an'}</h3></div>
      <div><strong>${texte(f.ville)}</strong><p>${texte(f.dernier_lieu)}</p></div>
      <div>Disparition<p>${date(f.disparition_at)}</p></div>
      <button data-fiche="${f.id}" aria-label="Examiner la fiche de ${texte(f.prenom)}">Examiner</button>
      </article>`).join('') || '<p class="dp-vide">Aucun signalement dans cette sélection.</p>'
  }

  $('dp-actualiser').onclick = () => { precedente = null; surveiller() }
  $('dp-filtres').onclick = e => {
    if (!e.target.dataset.filtre) return
    filtre = e.target.dataset.filtre
    afficher()
    $('dp-filtres').querySelector('[aria-pressed="true"]').focus()
  }
  $('dp-liste').onclick = e => {
    const fiche = fiches.find(f => f.id === e.target.dataset.fiche)
    if (fiche) examiner(fiche)
  }

  async function examiner(f) {
    selection = f
    const actions = { valider: 'Valider', refuser: 'Refuser', retirer: 'Retirer', prolonger: 'Prolonger de 7 jours', cloturer: 'Clôturer' }
    const choix = []
    if (f.statut !== 'validee') choix.push('valider', 'refuser')
    if (f.statut !== 'en_attente') choix.push('retirer', 'prolonger', 'cloturer')
    dialogue.innerHTML = `<header><h2 id="dp-titre">${texte(f.prenom)} · ${f.age} ${f.age > 1 ? 'ans' : 'an'}</h2>
      <button id="dp-fermer">Fermer</button></header>
      <div class="dp-detail"><div id="dp-photo">Chargement du portrait…</div>
      <div><span class="dp-etat ${f.statut}">${statut[f.statut]}</span>
      <h3>${texte(f.ville)} · ${texte(f.dernier_lieu)}</h3>
      <p>Disparition le ${date(f.disparition_at)}</p>
      <p>${f.expiration_at ? 'Fin de diffusion le ' + date(f.expiration_at) : 'Diffusion après validation'}</p>
      <p>Famille · <strong>${texte(f.telephone_famille)}</strong></p></div></div>
      <p class="dp-description">${texte(f.signalement)}</p>
      <form id="dp-decision"><label>Décision<select name="actionChoisie" required>
      <option value="">Choisir une action</option>${choix.map(c => `<option value="${c}">${actions[c]}</option>`).join('')}</select></label>
      <div id="dp-condition"></div><button class="dp-principal" disabled>Confirmer</button>
      <p role="alert"></p></form>`
    $('dp-fermer').onclick = () => dialogue.close()
    const form = $('dp-decision')
    const bouton = form.querySelector('button')
    form.elements.actionChoisie.onchange = e => {
      const action = e.target.value
      bouton.disabled = !action
      bouton.textContent = action ? 'Confirmer · ' + actions[action] : 'Confirmer'
      $('dp-condition').innerHTML = action === 'valider'
        ? '<label><input type="checkbox" required> J’ai vérifié le signalement et confirmé le numéro familial.</label>'
        : ['retirer', 'refuser'].includes(action) ? '<label>Motif obligatoire<textarea required name="motif" maxlength="1000"></textarea></label>'
        : action === 'cloturer' ? '<p>La diffusion cessera. Le portrait et le numéro seront effacés.</p>' : ''
    }
    const chemin = '/disparitions/' + f.id
    form.onsubmit = async e => {
      e.preventDefault()
      const action = form.elements.actionChoisie.value
      const motif = form.elements.motif?.value.trim()
      const erreur = form.querySelector('[role=alert]')
      if (form.elements.motif && !motif) { erreur.textContent = 'Précisez le motif.'; return }
      bouton.disabled = true
      form.elements.actionChoisie.disabled = true
      try {
        await requete(chemin + '/' + action, 'POST', { motif, telephone_confirme: action === 'valider' })
        // L'événement « close » arrive après coup : sans cela, la veille relancée juste après
        // verrait encore cette fiche sélectionnée et annoncerait à tort qu'elle a changé.
        if (selection === f) {
          selection = null
          dialogue.close()
        }
        const resultats = { valider: 'Signalement validé.', refuser: 'Signalement refusé.', retirer: 'Diffusion retirée.', prolonger: 'Diffusion prolongée de 7 jours.', cloturer: 'Fiche clôturée.' }
        $('dp-info').textContent = resultats[action]
        precedente = null
        await surveiller()
      } catch (err) {
        erreur.textContent = err.status ? err.message : 'Connexion interrompue. Vérifiez la fiche avant de réessayer.'
        bouton.disabled = false
        form.elements.actionChoisie.disabled = false
        if ([403,404,409].includes(err.status)) surveiller()
      }
    }
    dialogue.showModal()
    try {
      const blob = await requete(chemin + '/photo')
      if (selection !== f || !dialogue.open) return
      const image = new Image()
      image.alt = 'Portrait de ' + f.prenom
      image.src = portrait = URL.createObjectURL(blob)
      $('dp-photo').replaceChildren(image)
    } catch (err) {
      if (selection === f) $('dp-photo').textContent = 'Portrait indisponible'
      if ([403,404].includes(err.status)) surveiller()
    }
  }

  async function villes(message = '') {
    const tour = ++generation
    gestion.innerHTML = '<h2>Villes et accès</h2><p role="status">Chargement…</p>'
    try {
      const [liste, organismes] = await Promise.all([requete('/villes'), requete('/organisations?statut=verifie')])
      if (generation !== tour) return
      gestion.innerHTML = `<header><div><h2>Villes et accès</h2>
        <p>Définissez la zone d’intervention et les organisations autorisées à valider les signalements.</p></div></header>
        <p id="dp-resultat" role="status"></p>
        <div class="dp-grille">
        <form id="dp-ville"><h3>Ville et périmètre</h3>
        <label>Ville à configurer<select name="idVille"><option value="">Ajouter une ville</option>
        ${liste.map(v => `<option value="${v.id}">${texte(v.nom)}</option>`).join('')}</select></label>
        <label>Nom de la ville<input required maxlength="150" name="nom"></label>
        <label>Numéro d’urgence<input required type="tel" name="numero_urgence" pattern="[+]?[0-9]{2,15}"></label>
        <div class="dp-coord"><label>Latitude<input required name="latitude" type="number" step="any" min="-90" max="90"></label>
        <label>Longitude<input required name="longitude" type="number" step="any" min="-180" max="180"></label></div>
        <label>Rayon en mètres<input required type="number" min="1" max="2147483647" name="rayon_metres"></label>
        <button class="dp-principal">Enregistrer la ville</button><p role="alert"></p></form>
        <section><h3>Organisations vérifiées</h3>
        <p>Chaque organisation peut valider les disparitions d’une seule ville.</p>
        <div id="dp-droits"></div></section></div>`
      $('dp-resultat').textContent = message
      const form = $('dp-ville')
      const champs = ['nom','numero_urgence','latitude','longitude','rayon_metres']
      form.elements.idVille.onchange = e => {
        const ville = liste.find(v => v.id === e.target.value)
        for (const cle of champs) form.elements[cle].value = ville?.[cle] ?? ''
      }
      async function enregistrer(e, chemin, methode, corps, succes) {
        e.preventDefault()
        const cible = e.currentTarget
        cible.querySelector('button').disabled = true
        try {
          await requete(chemin, methode, corps)
          if (tour === generation) await villes(succes)
        } catch (err) {
          cible.querySelector('[role=alert]').textContent = err.status ? err.message : 'Impossible de joindre le serveur.'
          cible.querySelector('button').disabled = false
        }
      }
      form.onsubmit = e => {
        const { idVille, ...corps } = Object.fromEntries(new FormData(form))
        for (const cle of ['latitude','longitude','rayon_metres']) corps[cle] = Number(corps[cle])
        enregistrer(e, idVille ? '/villes/' + idVille : '/villes', idVille ? 'PUT' : 'POST', corps, 'Ville enregistrée.')
      }
      if (!liste.length || !organismes.length) {
        $('dp-droits').textContent = liste.length ? 'Aucune organisation vérifiée.' : 'Ajoutez une première ville.'
      } else for (const o of organismes) {
        const droit = document.createElement('form')
        droit.innerHTML = `<strong>${texte(o.nom)}</strong>
          <label>Ville<select required name="ville"><option value="">Choisir une ville</option>
          ${liste.map(v => `<option value="${v.id}" ${v.id === o.ville_id ? 'selected' : ''}>${texte(v.nom)}</option>`).join('')}</select></label>
          <label><input type="checkbox" name="active" ${o.valide_disparitions ? 'checked' : ''}> Peut valider les disparitions</label>
          <button>Enregistrer les droits</button><p role="alert"></p>`
        droit.onsubmit = e => enregistrer(e, '/villes/habilitations/' + o.id, 'PUT',
          { ville_id: droit.elements.ville.value, active: droit.elements.active.checked }, 'Droits mis à jour pour ' + o.nom + '.')
        $('dp-droits').append(droit)
      }
    } catch {
      if (tour !== generation) return
      gestion.innerHTML = '<p role="alert">Chargement impossible.</p><button>Réessayer</button>'
      gestion.querySelector('button').onclick = () => villes()
    }
  }

  function ouvrir(nom) {
    vue = nom
    vider()
    if (gestion) gestion.replaceChildren()
    if (nom === 'villes' && gestion) villes()
    if (nom === 'disparitions') {
      $('dp-info').textContent = ''
      $('dp-liste').textContent = 'Chargement…'
      charger()
    }
  }

  function demarrer() {
    if (session) return
    surveiller()
    session = setInterval(surveiller, 20000)
  }
  return { demarrer, ouvrir }
})()
