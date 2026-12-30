const net = require('net')
const courriel = require('../../src/config/courriel')

test('réglages obligatoires en production, facultatifs en local', () => {
  expect(() => courriel.configurer({ NODE_ENV: 'production' })).toThrow(/SMTP_URL/)
  expect(() => courriel.configurer({ NODE_ENV: 'production', SMTP_URL: 'smtp://x' })).toThrow(/EMAIL_EXPEDITEUR/)
  expect(courriel.configurer({ NODE_ENV: 'production', EMAIL_MODE: 'local' })).toBeNull()
  expect(courriel.configurer({ NODE_ENV: 'development' })).toBeNull()
})

test('envoi SMTP réel en local, refusé sans chiffrement en production', async () => {
  const recus = []
  const serveur = net.createServer(prise => {
    let donnees = false
    let message = ''
    prise.on('error', () => {})
    prise.write('220 essai\r\n')
    prise.on('data', bloc => {
      for (const ligne of bloc.toString().split('\r\n')) {
        if (donnees) {
          if (ligne === '.') { donnees = false; recus.push(message); prise.write('250 ok\r\n') } else message += ligne + '\n'
        } else if (/^DATA/i.test(ligne)) { donnees = true; prise.write('354 allez-y\r\n') }
        else if (/^QUIT/i.test(ligne)) prise.end('221 fin\r\n')
        else if (ligne) prise.write('250 ok\r\n')
      }
    })
  })
  await new Promise(resolve => serveur.listen(0, '127.0.0.1', resolve))
  const env = { SMTP_URL: 'smtp://127.0.0.1:' + serveur.address().port, EMAIL_EXPEDITEUR: 'essai@exemple.cd' }
  const message = { to: 'personne@exemple.cd', subject: 'Essai', text: 'Bonjour 123456' }
  const erreurs = jest.spyOn(console, 'error').mockImplementation(() => {})
  try {
    courriel.activer(courriel.configurer({ ...env, NODE_ENV: 'development' }))
    expect(await courriel.envoyer(message)).toBe(true)
    expect(recus[0]).toMatch(/From: essai@exemple\.cd[\s\S]*To: personne@exemple\.cd[\s\S]*Bonjour 123456/)

    courriel.activer(courriel.configurer({ ...env, NODE_ENV: 'production' }))
    expect(await courriel.envoyer(message)).toBe(false)
    expect(recus).toHaveLength(1)
    expect(JSON.stringify(erreurs.mock.calls)).not.toMatch(/personne|123456/)
  } finally {
    courriel.activer(null)
    erreurs.mockRestore()
    await new Promise(resolve => serveur.close(resolve))
  }
})
