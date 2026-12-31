const { canonique, ecritures } = require('../../src/utils/telephone')

describe('Numéro de téléphone', () => {
  test.each([
    ['0970 000 002', '+243970000002'], ['970000002', '+243970000002'],
    ['243970000002', '+243970000002'], ['+243 970-000-002', '+243970000002'],
    ['00243970000002', '+243970000002'], ['+33612345678', '+33612345678'],
    ['+260970000002', '+260970000002']
  ])('%s → %s', (saisie, attendu) => expect(canonique(saisie)).toBe(attendu))

  test.each(['', null, undefined, '000', '0970', '1234567890123456'])('refuse %s', (saisie) =>
    expect(canonique(saisie)).toBeNull())

  test('toutes les écritures d\'un compte se retrouvent, sans confondre deux pays', () => {
    for (const ecriture of ecritures('+243970000002')) expect(canonique(ecriture)).toBe('+243970000002')
    expect(ecritures('+243970000002')).toContain('0970000002')
    expect(ecritures('+260970000002')).not.toContain('0970000002')
  })
})
