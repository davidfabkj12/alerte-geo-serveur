/**
 * Applique les migrations SQL pas encore passées (src/config/migrations/NNN_*.sql),
 * dans l'ordre, et les note dans la table schema_migrations. Lancé au démarrage
 * du conteneur (voir Dockerfile), avant le serveur : `node src/config/migrer.js`.
 *
 * Point de départ (BASELINE) : les migrations 001 à 010 datent d'avant ce suivi
 * et ne sont pas rejouables telles quelles (009 retire des colonnes que 001
 * ajoute). Au premier passage, elles sont marquées « appliquées » sans être
 * rejouées : toute base existante les a déjà reçues à la main, et une base neuve
 * les contient via schema.sql.
 *
 * Règle pour les migrations suivantes (011+) : elles doivent être IDEMPOTENTES
 * (IF NOT EXISTS…), car une base neuve créée par schema.sql les contient déjà et
 * les rejouera au premier démarrage. Chacune s'exécute dans une transaction, sauf
 * si sa première ligne est `-- migrer: hors-transaction` (ex. ALTER TYPE … ADD VALUE).
 */
const fs   = require('fs')
const path = require('path')
const { db, pgp } = require('./database')

const DOSSIER  = path.join(__dirname, 'migrations')
const BASELINE = 10

function numero(fichier) {
  return parseInt(fichier.split('_')[0], 10)
}

async function migrer() {
  await db.none(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      nom        VARCHAR(255) PRIMARY KEY,
      appliquee  TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `)

  const fichiers = fs.readdirSync(DOSSIER)
    .filter(f => /^\d{3}_.+\.sql$/.test(f))
    .sort()

  const dejaFaites = new Set((await db.manyOrNone('SELECT nom FROM schema_migrations')).map(m => m.nom))

  // Premier passage : marquer les anciennes migrations sans les rejouer.
  if (dejaFaites.size === 0) {
    for (const f of fichiers.filter(f => numero(f) <= BASELINE)) {
      await db.none('INSERT INTO schema_migrations (nom) VALUES ($1) ON CONFLICT DO NOTHING', [f])
      dejaFaites.add(f)
    }
  }

  for (const f of fichiers) {
    if (dejaFaites.has(f)) continue
    const sql = fs.readFileSync(path.join(DOSSIER, f), 'utf8')
    const horsTransaction = sql.startsWith('-- migrer: hors-transaction')
    console.log(`Migration ${f}…`)
    if (horsTransaction) {
      await db.none(sql)
      await db.none('INSERT INTO schema_migrations (nom) VALUES ($1)', [f])
    } else {
      await db.tx(async t => {
        await t.none(sql)
        await t.none('INSERT INTO schema_migrations (nom) VALUES ($1)', [f])
      })
    }
  }
  console.log('Migrations à jour.')
}

if (require.main === module) {
  migrer()
    .then(() => pgp.end())
    .catch(err => {
      console.error('Échec des migrations :', err.message)
      pgp.end()
      process.exit(1)
    })
}

module.exports = { migrer }
