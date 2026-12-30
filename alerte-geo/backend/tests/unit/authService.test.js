const {
  hashPassword,
  verifyPassword,
  generateToken,
  verifyToken
} = require('../../src/services/authService')

// Charger les variables d'env de test
process.env.JWT_SECRET     = 'secret_test_unitaire'
process.env.JWT_EXPIRES_IN = '1h'

describe('AuthService — fonctions unitaires', () => {

  describe('hashPassword / verifyPassword', () => {

    test('hache un mot de passe correctement', async () => {
        const hash = await hashPassword('motdepasse123')
        expect(hash).toBeDefined()
        expect(hash).not.toBe('motdepasse123')
        expect(hash.startsWith('$2')).toBe(true)
        expect(hash.length).toBeGreaterThan(50)
    })

    test('vérifie un mot de passe correct', async () => {
      const hash = await hashPassword('monMotDePasse')
      const valid = await verifyPassword('monMotDePasse', hash)
      expect(valid).toBe(true)
    })

    test('rejette un mot de passe incorrect', async () => {
      const hash = await hashPassword('monMotDePasse')
      const valid = await verifyPassword('mauvaisMotDePasse', hash)
      expect(valid).toBe(false)
    })

  })

  describe('generateToken / verifyToken', () => {

    test('génère un token JWT valide', () => {
      const token = generateToken({ id: 'uuid-123', role: 'citoyen' })
      expect(token).toBeDefined()
      expect(typeof token).toBe('string')
      expect(token.split('.')).toHaveLength(3)
    })

    test('vérifie et décode un token valide', () => {
      const payload = { id: 'uuid-456', role: 'secouriste' }
      const token   = generateToken(payload)
      const decoded = verifyToken(token)
      expect(decoded.id).toBe('uuid-456')
      expect(decoded.role).toBe('secouriste')
    })

    test('session d\'un an pour un citoyen, durée courte pour les autres rôles', () => {
      const duree = role => {
        const { iat, exp } = verifyToken(generateToken({ id: 'uuid-1', role }))
        return exp - iat
      }
      expect(duree('citoyen')).toBe(365 * 24 * 3600)
      for (const role of ['secouriste', 'organisation', 'admin']) expect(duree(role)).toBe(3600)
    })

    test('lève une erreur pour un token invalide', () => {
      expect(() => verifyToken('token.invalide.ici')).toThrow()
    })

    test('lève une erreur pour un token falsifié', () => {
      const token = generateToken({ id: 'uuid-789', role: 'admin' })
      const tampered = token.slice(0, -5) + 'XXXXX'
      expect(() => verifyToken(tampered)).toThrow()
    })

  })

})