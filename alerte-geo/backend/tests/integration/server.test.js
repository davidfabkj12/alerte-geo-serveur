const request = require('supertest')
const app     = require('../../src/server')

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

})