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
      nom: 'Mwamba', prenom: 'Nathan',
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
      nom: 'Mwamba', prenom: 'Nathan', telephone: '+243970000001',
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