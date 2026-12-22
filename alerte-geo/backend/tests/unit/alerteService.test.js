const {
  trouverSecouristePlusProche,
  trouverSecouristePlusProcheIndexe
} = require('../../src/services/alerteService')
const { haversine } = require('../../src/utils/haversine')

// Mock de la base de données
jest.mock('../../src/config/database', () => ({
  db: {
    manyOrNone: jest.fn(),
    oneOrNone:  jest.fn(),
    one:        jest.fn(),
    none:       jest.fn(),
    tx:         jest.fn()
  },
  pgp: { end: jest.fn() }
}))

// Mock MQTT
jest.mock('../../src/config/mqtt', () => ({
  connect:    jest.fn(),
  publish:    jest.fn().mockReturnValue(true),
  getClient:  jest.fn(),
  disconnect: jest.fn()
}))

const { db } = require('../../src/config/database')

describe('AlerteService — trouverSecouristePlusProche', () => {

  beforeEach(() => jest.clearAllMocks())

  test('retourne null si aucun secouriste disponible', async () => {
    db.manyOrNone.mockResolvedValue([])
    const result = await trouverSecouristePlusProche(-11.6609, 27.4794)
    expect(result).toBeNull()
  })

  test('retourne null si la liste est null', async () => {
    db.manyOrNone.mockResolvedValue(null)
    const result = await trouverSecouristePlusProche(-11.6609, 27.4794)
    expect(result).toBeNull()
  })

  test('retourne le secouriste unique s\'il est disponible', async () => {
    db.manyOrNone.mockResolvedValue([{
      id: 'sec-uuid-1', utilisateur_id: 'usr-uuid-1',
      nom: 'Secouriste', prenom: 'Demo',
      telephone: '+243970000001',
      latitude: '-11.6700', longitude: '27.4900'
    }])

    const result = await trouverSecouristePlusProche(-11.6609, 27.4794)

    expect(result).not.toBeNull()
    expect(result.id).toBe('sec-uuid-1')
    expect(result.distance_metres).toBeGreaterThan(0)
  })

  test('retourne le plus proche parmi plusieurs secouristes', async () => {
    db.manyOrNone.mockResolvedValue([
      {
        id: 'sec-loin',  utilisateur_id: 'usr-1',
        nom: 'Loin', prenom: 'Très',
        latitude: '-11.7500', longitude: '27.6000'
      },
      {
        id: 'sec-proche', utilisateur_id: 'usr-2',
        nom: 'Proche', prenom: 'Très',
        latitude: '-11.6620', longitude: '27.4810'
      }
    ])

    const result = await trouverSecouristePlusProche(-11.6609, 27.4794)

    expect(result.id).toBe('sec-proche')
    expect(result.distance_metres).toBeLessThan(500)
  })

  test('distance calculée est cohérente avec Haversine direct', async () => {
    const lat1 = -11.6609, lon1 = 27.4794
    const lat2 = -11.6700, lon2 = 27.4900

    db.manyOrNone.mockResolvedValue([{
      id: 'sec-test', utilisateur_id: 'usr-test',
      nom: 'Test', prenom: 'Sec',
      latitude: String(lat2), longitude: String(lon2)
    }])

    const result   = await trouverSecouristePlusProche(lat1, lon1)
    const expected = Math.round(haversine(lat1, lon1, lat2, lon2))

    expect(result.distance_metres).toBe(expected)
  })

})

describe('AlerteService — trouverSecouristePlusProcheIndexe (PostGIS KNN)', () => {

  beforeEach(() => jest.clearAllMocks())

  test('délègue le calcul à PostGIS et renvoie la ligne unique', async () => {
    const ligne = {
      id: 'sec-uuid-1', utilisateur_id: 'usr-uuid-1',
      nom: 'Secouriste', prenom: 'Demo', telephone: '+243970000001',
      latitude: -11.6700, longitude: 27.4900, distance_metres: 1234
    }
    db.oneOrNone.mockResolvedValue(ligne)

    const result = await trouverSecouristePlusProcheIndexe(-11.6609, 27.4794)

    // Une seule requête (oneOrNone), pas de chargement de masse
    expect(db.oneOrNone).toHaveBeenCalledTimes(1)
    expect(db.manyOrNone).not.toHaveBeenCalled()
    expect(result.id).toBe('sec-uuid-1')
    expect(result.distance_metres).toBe(1234)
  })

  test('retourne null si aucun secouriste disponible', async () => {
    db.oneOrNone.mockResolvedValue(null)
    const result = await trouverSecouristePlusProcheIndexe(-11.6609, 27.4794)
    expect(result).toBeNull()
  })

})

describe('Reprise après coupure entre acceptation et démarrage', () => {
  const { repondreAttribution } = require('../../src/services/alerteService')

  function reprendre(secouriste_id, statut, decision = 'accepter') {
    const tx = {
      oneOrNone: jest.fn()
        .mockResolvedValueOnce({ id: 'sec' })
        .mockResolvedValueOnce({ statut, secouriste_id })
        .mockResolvedValue(null),
      none: jest.fn()
    }
    db.tx.mockImplementationOnce(fn => fn(tx))
    const resultat = repondreAttribution({ alerteId: 'a', secouristeUserId: 'u', decision })
    return { tx, resultat }
  }

  test('réessayer sur sa propre alerte en attente ne réécrit pas l’attribution', async () => {
    const { tx, resultat } = reprendre('sec', 'en_attente')
    await expect(resultat).resolves.toEqual({ statut: 'acceptee' })
    expect(tx.oneOrNone).toHaveBeenCalledTimes(2)
    expect(tx.none).not.toHaveBeenCalled()
  })

  test.each([
    ['autre', 'en_attente', 'accepter'],
    ['sec', 'annulee', 'accepter'],
    ['sec', 'en_cours', 'accepter'],
    ['sec', 'en_attente', 'decliner'],
    [null, 'en_attente', 'accepter']
  ])('sans proposition valide, refus pour %s / %s / %s', async (id, statut, decision) => {
    const { resultat } = reprendre(id, statut, decision)
    await expect(resultat).rejects.toMatchObject({ status: 409 })
  })
})
