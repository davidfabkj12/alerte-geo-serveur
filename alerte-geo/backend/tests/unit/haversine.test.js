const { haversine } = require('../../src/utils/haversine')

describe('Haversine — calcul de distance GPS', () => {

  test('distance nulle entre deux points identiques', () => {
    const dist = haversine(-11.6609, 27.4794, -11.6609, 27.4794)
    expect(dist).toBe(0)
  })

 test('distance Lubumbashi centre → université ≈ 3 km', () => {
  // Centre-ville Lubumbashi → Université de Lubumbashi
  const dist = haversine(-11.6609, 27.4794, -11.6880, 27.5100)
  expect(dist).toBeGreaterThan(2000)
  expect(dist).toBeLessThan(5000)
    })

  test('distance symétrique — A→B égale B→A', () => {
    const d1 = haversine(-11.66, 27.47, -11.70, 27.50)
    const d2 = haversine(-11.70, 27.50, -11.66, 27.47)
    expect(Math.abs(d1 - d2)).toBeLessThan(0.001)
  })

  test('distance positive pour deux points différents', () => {
    const dist = haversine(-11.66, 27.47, -11.67, 27.48)
    expect(dist).toBeGreaterThan(0)
  })

})