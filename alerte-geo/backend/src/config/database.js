const pgp = require('pg-promise')()
require('dotenv').config()

const isTest = process.env.NODE_ENV === 'test'

// Pas de mot de passe par défaut : sans DB_PASSWORD, on s'arrête net plutôt que
// de tenter un mot de passe trivial (l'ancien repli '1234').
if (!process.env.DB_PASSWORD && !isTest) {
  console.error('DB_PASSWORD manquant — arrêt. Renseignez-le dans le .env.')
  process.exit(1)
}

const config = {
  host:     process.env.DB_HOST     || 'localhost',
  port:     parseInt(process.env.DB_PORT) || 5432,
  database: isTest
              ? process.env.DB_NAME_TEST
              : process.env.DB_NAME,
  user:     process.env.DB_USER     || 'postgres',
  password: process.env.DB_PASSWORD,
  max: parseInt(process.env.DB_POOL_MAX) || 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 2000,
}

const db = pgp(config)

// Test de connexion au démarrage (pas en test)
if (!isTest) {
  db.connect()
    .then(obj => {
      console.log(`PostgreSQL connecté — base: ${config.database}`)
      obj.done()
    })
    .catch(err => {
      console.error('Erreur connexion PostgreSQL:', err.message)
      process.exit(1)
    })
}

module.exports = { db, pgp }