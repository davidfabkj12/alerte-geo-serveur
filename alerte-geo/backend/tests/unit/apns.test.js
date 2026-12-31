const http2 = require('http2')
const jwt   = require('jsonwebtoken')
const { generateKeyPairSync } = require('crypto')
const { transport, configurer } = require('../../src/config/apns')

test('Apple est facultatif, mais un réglage partiel ou une clé invalide bloque le démarrage', () => {
  expect(configurer({})).toBeNull()
  expect(() => configurer({ APNS_CLE: 'x' })).toThrow(/incomplets.*APNS_EQUIPE/)
  const env = { APNS_CLE: __filename, APNS_CLE_ID: 'k', APNS_EQUIPE: 'e',
    APNS_SUJET_CITOYEN: 'c', APNS_SUJET_SECOURISTE: 's', APNS_MODE: 'essai' }
  expect(() => configurer(env)).toThrow(/Clé Apple/)
  expect(() => configurer({ ...env, APNS_MODE: 'autre' })).toThrow(/APNS_MODE/)
})

test('envoi signé, application selon le rôle, désinscription distincte d’un refus', async () => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const appels = []
  const codes = [200, 410, 400, 200]
  const sessions = []
  const serveur = http2.createServer()
  serveur.on('session', s => sessions.push(s))
  serveur.on('stream', (flux, entetes) => {
    let corps = ''
    flux.on('data', bloc => { corps += bloc })
    flux.on('end', () => {
      appels.push([entetes, JSON.parse(corps)])
      flux.respond({ ':status': codes[appels.length - 1] })
      flux.end('{}')
    })
  })
  await new Promise(resolve => serveur.listen(0, '127.0.0.1', resolve))
  const envoyer = transport({ cle: privateKey, cleId: 'CLE', equipe: 'EQUIPE',
    sujets: { citoyen: 'app.citoyenne', secouriste: 'app.secouriste' },
    origine: 'http://127.0.0.1:' + serveur.address().port })
  const message = { titre: 'T', texte: 'X', duree: 45, donnees: { type: 'proposition', alerte_id: 'a1' } }
  try {
    const debut = Math.floor(Date.now() / 1000)
    expect(await envoyer({ jeton: 'abc', role: 'secouriste' }, message)).toBe(true)
    const [entetes, corps] = appels[0]
    expect(entetes).toMatchObject({ ':method': 'POST', ':path': '/3/device/abc',
      'apns-topic': 'app.secouriste', 'apns-push-type': 'alert', 'apns-priority': '10' })
    expect(Number(entetes['apns-expiration']) - debut).toBeGreaterThanOrEqual(45)
    expect(corps).toEqual({ aps: { alert: { title: 'T', body: 'X' }, sound: 'default' }, body: message.donnees })
    const signe = jwt.verify(entetes.authorization.replace('bearer ', ''), publicKey, { complete: true })
    expect(signe.header).toMatchObject({ alg: 'ES256', kid: 'CLE' })
    expect(signe.payload.iss).toBe('EQUIPE')

    expect(await envoyer({ jeton: 'abc', role: 'citoyen' }, message)).toBe(false)
    expect(appels[1][0]['apns-topic']).toBe('app.citoyenne')
    await expect(envoyer({ jeton: 'abc', role: 'citoyen' }, message)).rejects.toThrow(/refusé/)
    expect(sessions).toHaveLength(1)

    // Connexion fermée par Apple : la suivante est rouverte.
    await new Promise(resolve => { sessions[0].on('close', resolve); sessions[0].close() })
    await new Promise(resolve => setTimeout(resolve, 50))
    expect(await envoyer({ jeton: 'abc', role: 'citoyen' }, { ...message, groupe: 'sos-a1', silencieux: true })).toBe(true)
    expect(sessions).toHaveLength(2)
    expect(entetes['apns-collapse-id']).toBeUndefined()
    expect(appels[3][0]['apns-collapse-id']).toBe('sos-a1')
    expect(appels[3][1].aps).toEqual({ alert: { title: 'T', body: 'X' }, 'interruption-level': 'passive' })
  } finally {
    envoyer.fermer()
    sessions.forEach(s => s.destroy())
    await new Promise(resolve => serveur.close(resolve))
  }
})
