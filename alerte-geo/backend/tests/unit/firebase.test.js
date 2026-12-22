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
