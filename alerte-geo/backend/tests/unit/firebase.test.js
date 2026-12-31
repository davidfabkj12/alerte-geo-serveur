const http = require('http')
const { transport, configurer } = require('../../src/config/firebase')

test('démarrage sans compte interdit en production, facultatif en local', () => {
  expect(() => configurer({ NODE_ENV: 'production' })).toThrow(/FCM_CREDENTIALS/)
  expect(() => configurer({ NODE_ENV: 'production', FCM_CREDENTIALS: __filename })).toThrow(/FCM_CREDENTIALS/)
  expect(configurer({ NODE_ENV: 'development' })).toBeNull()
})

test('FCM HTTP v1, sujet de ville, données minimales et erreur distante', async () => {
  const appels = []
  const serveur = http.createServer(async (req, res) => {
    let corps = ''
    for await (const bloc of req) corps += bloc
    appels.push([req.method, req.url, req.headers.authorization, JSON.parse(corps)])
    res.writeHead(appels.length === 1 ? 200 : 503).end('{}')
  })
  await new Promise(resolve => serveur.listen(0, '127.0.0.1', resolve))
  try {
    const envoyer = transport('projet-test', { getAccessToken: async () => ({ token: 'test' }) },
      'http://127.0.0.1:' + serveur.address().port)
    const data = { disparition_id: 'fiche', evenement: 'nouvelle' }
    await envoyer('ville-test', { ...data, prenom: 'secret' })
    expect(appels[0]).toEqual(['POST', '/v1/projects/projet-test/messages:send', 'Bearer test',
      { message: { topic: 'ville_ville-test', data, android: { priority: 'high', ttl: '3600s' } } }])
    await expect(envoyer('ville-test', data)).rejects.toThrow(/refusé/)
  } finally {
    serveur.closeAllConnections()
    await new Promise(resolve => serveur.close(resolve))
  }
})

test('envoi à un téléphone, désinscription distincte d’une panne', async () => {
  const appels = []
  const reponses = [[200, '{}'], [404, '{"error":{"details":[{"errorCode":"UNREGISTERED"}]}}'], [404, '{}'], [503, '{}'], [200, '{}'], [200, '{}'], [200, '{}'], [200, '{}'], [200, '{}'], [200, '{}']]
  const serveur = http.createServer(async (req, res) => {
    let corps = ''
    for await (const bloc of req) corps += bloc
    appels.push(JSON.parse(corps))
    const [code, texte] = reponses[appels.length - 1]
    res.writeHead(code).end(texte)
  })
  await new Promise(resolve => serveur.listen(0, '127.0.0.1', resolve))
  try {
    const { versTelephone } = transport('projet-test', { getAccessToken: async () => ({ token: 'test' }) },
      'http://127.0.0.1:' + serveur.address().port)
    const donnees = { type: 'proposition', alerte_id: 'a1' }
    const envoyer = () => versTelephone({ jeton: 'tel' }, { titre: 'T', texte: 'X', donnees, duree: 45 })
    expect(await envoyer()).toBe(true)
    expect(appels[0]).toEqual({ message: {
      token: 'tel', notification: { title: 'T', body: 'X' }, data: donnees,
      android: { priority: 'high', ttl: '45s', notification: { channel_id: 'alertes' } }
    } })
    expect(await envoyer()).toBe(false)
    await expect(envoyer()).rejects.toThrow(/refusé/)
    await expect(envoyer()).rejects.toThrow(/refusé/)

    // Même groupe : la dernière remplace la précédente, téléphone éteint ou allumé.
    await versTelephone({ jeton: 'tel' }, { titre: 'T', texte: 'X', donnees, duree: 45, groupe: 'sos-a1' })
    expect(appels[4].message.android).toEqual({
      priority: 'high', ttl: '45s', collapse_key: 'sos-a1', notification: { channel_id: 'alertes', tag: 'sos-a1' }
    })
    await versTelephone({ jeton: 'tel' }, { titre: 'T', texte: 'X', donnees, duree: 45, silencieux: true })
    expect(appels[5].message.android.notification).toEqual({ channel_id: 'alertes-silencieuses' })
    // Urgente : l'application l'affiche elle-même, comme une alarme.
    await versTelephone({ jeton: 'tel' }, { titre: 'T', texte: 'X', donnees, duree: 45, groupe: 'sos-a1', urgent: true })
    expect(appels[6]).toEqual({ message: {
      token: 'tel',
      data: { ...donnees, urgent: 'oui', title: 'T', message: 'X', channelId: 'alertes', tag: 'sos-a1' },
      android: { priority: 'high', ttl: '45s', collapse_key: 'sos-a1' }
    } })
    // Le silence demandé pendant une agression l'emporte sur l'urgence.
    await versTelephone({ jeton: 'tel' }, { titre: 'T', texte: 'X', donnees, duree: 45, silencieux: true, urgent: true })
    expect(appels[7].message).toEqual({
      token: 'tel', notification: { title: 'T', body: 'X' }, data: donnees,
      android: { priority: 'high', ttl: '45s', notification: { channel_id: 'alertes-silencieuses' } }
    })
    // Remplacement : affiché par l'application, sans réveiller le téléphone ni créer de groupe.
    await versTelephone({ jeton: 'tel' }, {
      titre: 'T', texte: 'X', donnees, duree: 45, repere: 'proposition-1', silencieux: true, remplace: true
    })
    expect(appels[8].message).toEqual({
      token: 'tel',
      data: { ...donnees, remplace: 'oui', title: 'T', message: 'X', channelId: 'alertes-silencieuses', tag: 'proposition-1' },
      android: { priority: 'normal', ttl: '45s' }
    })
    // Sans titre : rien à afficher, l'application est seulement réveillée.
    await versTelephone({ jeton: 'tel' }, { donnees, duree: 45 })
    expect(appels[9]).toEqual({ message: { token: 'tel', data: donnees, android: { priority: 'high', ttl: '45s' } } })
  } finally {
    serveur.closeAllConnections()
    await new Promise(resolve => serveur.close(resolve))
  }
})
