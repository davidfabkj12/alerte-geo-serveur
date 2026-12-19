/**
 * docs/openapi.json doit décrire exactement les routes du serveur : une route
 * ajoutée, renommée ou retirée sans mise à jour de la documentation fait échouer
 * ce test. Les routes sont lues dans le code source (montage dans server.js,
 * déclarations router.get/post/… dans src/routes), sans démarrer le serveur.
 */
const fs   = require('fs')
const path = require('path')

const RACINE = path.join(__dirname, '../..')
const spec = JSON.parse(fs.readFileSync(path.join(RACINE, 'docs/openapi.json'), 'utf8'))
const METHODES = ['get', 'post', 'put', 'patch', 'delete']

/** « /api/alertes/:id/statut » → « /api/alertes/{id}/statut », sans « / » final. */
function normaliser(chemin) {
  const p = chemin.replace(/:(\w+)/g, '{$1}').replace(/\/+$/, '')
  return p || '/'
}

function routesDuCode() {
  const server = fs.readFileSync(path.join(RACINE, 'src/server.js'), 'utf8')
  const fichiers = {}
  for (const [, nom, fichier] of server.matchAll(/const (\w+)\s*=\s*require\('\.\/routes\/(\w+)'\)/g)) {
    fichiers[nom] = fichier
  }
  const routes = new Set()
  for (const [, prefixe, nom] of server.matchAll(/app\.use\('(\/api\/[\w-]+)',\s*(\w+)\)/g)) {
    const source = fs.readFileSync(path.join(RACINE, 'src/routes', `${fichiers[nom]}.js`), 'utf8')
    for (const [, methode, chemin] of source.matchAll(/router\.(get|post|put|patch|delete)\(\s*'([^']*)'/g)) {
      routes.add(`${methode} ${normaliser(prefixe + chemin)}`)
    }
  }
  // Routes déclarées directement dans server.js (hors accueil « / » et « /api »).
  for (const [, methode, chemin] of server.matchAll(/app\.(get|post|put|patch|delete)\('([^']+)'/g)) {
    routes.add(`${methode} ${normaliser(chemin)}`)
  }
  return routes
}

function routesDocumentees() {
  const routes = new Set()
  for (const [chemin, operations] of Object.entries(spec.paths)) {
    for (const methode of Object.keys(operations)) {
      if (METHODES.includes(methode)) routes.add(`${methode} ${chemin}`)
    }
  }
  return routes
}

describe('Documentation OpenAPI', () => {
  const code = routesDuCode()
  const doc  = routesDocumentees()

  test('le code expose bien des routes (lecture des sources fonctionnelle)', () => {
    expect(code.size).toBeGreaterThan(40)
  })

  test('chaque route du serveur est documentée', () => {
    expect([...code].filter(r => !doc.has(r)).sort()).toEqual([])
  })

  test('chaque route documentée existe dans le serveur', () => {
    expect([...doc].filter(r => !code.has(r)).sort()).toEqual([])
  })

  test('chaque référence interne pointe vers un composant défini', () => {
    const refs = JSON.stringify(spec).match(/"#\/components\/[^"]+"/g) || []
    const manquantes = refs
      .map(r => r.slice(2, -1).split('/').slice(2))
      .filter(([type, nom]) => !(spec.components[type] && spec.components[type][nom]))
    expect(manquantes).toEqual([])
  })

  test('chaque opération décrit au moins une réponse de succès', () => {
    for (const [chemin, operations] of Object.entries(spec.paths)) {
      for (const [methode, op] of Object.entries(operations)) {
        const succes = Object.keys(op.responses || {}).some(code => code.startsWith('2'))
        expect({ route: `${methode} ${chemin}`, succes }).toEqual({ route: `${methode} ${chemin}`, succes: true })
      }
    }
  })

  test('les champs de qualité de position du SOS sont documentés', () => {
    const champs = spec.components.schemas.NouvelleAlerte.properties
    expect(champs.precision_m).toMatchObject({ minimum: 0, maximum: 100000 })
    expect(champs.position_at).toMatchObject({ format: 'date-time' })
  })
})
