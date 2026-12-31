// Indicatif de la RDC, ajouté aux numéros saisis sans indicatif (0970…, 970…).
const INDICATIF = '243'

/** Écriture unique d'un numéro : « 0970 000 002 », « 243970000002 » → « +243970000002 ». */
function canonique(saisie) {
  const chiffres = String(saisie ?? '').replace(/\D/g, '').replace(/^00/, '')
  if (/^0\d{9}$/.test(chiffres)) return `+${INDICATIF}${chiffres.slice(1)}`
  if (/^[1-9]\d{8}$/.test(chiffres)) return `+${INDICATIF}${chiffres}`
  return /^[1-9]\d{9,14}$/.test(chiffres) ? `+${chiffres}` : null
}

/** Écritures sous lesquelles un compte a pu être créé avec ce numéro canonique. */
function ecritures(numero) {
  const chiffres = numero.slice(1)
  const local = chiffres.startsWith(INDICATIF) && chiffres.length === INDICATIF.length + 9
    ? chiffres.slice(INDICATIF.length) : null
  return [numero, chiffres, '00' + chiffres, ...(local ? ['0' + local, local] : [])]
}

module.exports = { canonique, ecritures }
