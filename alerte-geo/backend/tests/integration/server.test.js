const request = require('supertest')
const app     = require('../../src/server')
const { db }  = require('../../src/config/database')

describe('Serveur — route de santé', () => {

  test('GET /health retourne 200 et le statut ok', async () => {
    const res = await request(app).get('/health')

    expect(res.statusCode).toBe(200)
    expect(res.body.status).toBe('ok')
    expect(res.body.service).toBe('alerte-geo-backend')
    expect(res.body).toHaveProperty('timestamp')
  })

  test('GET /health expose l\'état des dépendances (DB up)', async () => {
    const res = await request(app).get('/health')

    expect(res.body).toHaveProperty('checks')
    expect(res.body.checks.database).toBe('up')
    expect(res.body.checks).toHaveProperty('mqtt')
  })

  test('GET /route-inexistante retourne 404 JSON', async () => {
    const res = await request(app).get('/route-inexistante')
    expect(res.statusCode).toBe(404)
    expect(res.body.success).toBe(false)
    expect(res.body).toHaveProperty('message')
  })

  test('les numéros d\'urgence se lisent sans compte, une configuration illisible donne une liste vide', async () => {
    const avant = process.env.NUMEROS_URGENCE
    const journal = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const numeros = [{ libelle: 'Secours fictif', numero: '000' }]
      for (const [valeur, attendu] of [[JSON.stringify(numeros), numeros], ['{', []], ['', []]]) {
        process.env.NUMEROS_URGENCE = valeur
        const res = await request(app).get('/api/config/urgence').expect(200)
        expect(res.body).toEqual({ success: true, data: { numeros: attendu } })
      }
    } finally {
      journal.mockRestore()
      if (avant === undefined) delete process.env.NUMEROS_URGENCE
      else process.env.NUMEROS_URGENCE = avant
    }
  })

  test('une panne interne donne un message compréhensible, sans détail technique', async () => {
    const panne = new Error('relation "utilisateurs" does not exist')
    const requetes = ['oneOrNone', 'one', 'manyOrNone', 'any', 'none']
      .map(methode => jest.spyOn(db, methode).mockRejectedValue(panne))
    const journal = jest.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const res = await request(app)
        .post('/api/auth/login')
        .send({ email: 'panne@example.org', password: 'Simulation22!' })

      expect(res.statusCode).toBe(500)
      expect(res.body).toEqual({
        success: false,
        message: 'Le service est momentanément indisponible. Réessayez dans quelques instants.'
      })
      // Le détail reste dans les journaux.
      expect(journal).toHaveBeenCalledWith('Erreur interne :', panne)
    } finally {
      for (const espion of [...requetes, journal]) espion.mockRestore()
    }
  })

})
