const path = require('path')
const fs   = require('fs')

// Charger le .env avec le chemin absolu explicite
const envPath = path.resolve(__dirname, '../.env')
require('dotenv').config({ path: envPath })

const pgp = require('pg-promise')()

module.exports = async function() {

  // Lire les variables avec valeurs par défaut explicites
  const dbConfig = {
    host:     process.env.DB_HOST     || 'localhost',
    port:     parseInt(process.env.DB_PORT || '5432'),
    database: process.env.DB_NAME_TEST || 'alerte_geo_test',
    user:     process.env.DB_USER     || 'postgres',
    password: String(process.env.DB_PASSWORD || ''),
  }

  console.log(`\n🔧 Connexion à: ${dbConfig.host}:${dbConfig.port}/${dbConfig.database} (user: ${dbConfig.user})`)

  const db = pgp(dbConfig)

  try {
    // Test de connexion
    await db.connect()
    console.log('✅ Connexion PostgreSQL OK')

    // Supprimer les tables et types dans le bon ordre
    await db.none(`
      DROP TABLE IF EXISTS codes_email CASCADE;
      DROP TABLE IF EXISTS telephones CASCADE;
      DROP TABLE IF EXISTS diffusion_disparitions CASCADE;
      DROP TABLE IF EXISTS disparitions          CASCADE;
      DROP TABLE IF EXISTS notifications          CASCADE;
      DROP TABLE IF EXISTS historique_incidents   CASCADE;
      DROP TABLE IF EXISTS alertes_proches        CASCADE;
      DROP TABLE IF EXISTS proches                CASCADE;
      DROP TABLE IF EXISTS tentatives_attribution CASCADE;
      DROP TABLE IF EXISTS horaires_service       CASCADE;
      DROP TABLE IF EXISTS alertes                CASCADE;
      DROP TABLE IF EXISTS documents_organisation CASCADE;
      DROP TABLE IF EXISTS organisations          CASCADE;
      DROP TABLE IF EXISTS secouristes            CASCADE;
      DROP TABLE IF EXISTS citoyens               CASCADE;
      DROP TABLE IF EXISTS villes                CASCADE;
      DROP TABLE IF EXISTS utilisateurs           CASCADE;
      DROP TYPE  IF EXISTS role_enum              CASCADE;
      DROP TYPE  IF EXISTS type_incident_enum     CASCADE;
      DROP TYPE  IF EXISTS statut_alerte_enum     CASCADE;
      DROP TYPE  IF EXISTS statut_sec_enum        CASCADE;
      DROP TYPE  IF EXISTS statut_invite_enum     CASCADE;
      DROP TYPE  IF EXISTS type_notif_enum        CASCADE;
      DROP TYPE  IF EXISTS type_secouriste_enum   CASCADE;
      DROP TYPE  IF EXISTS statut_verif_enum      CASCADE;
      DROP TYPE  IF EXISTS type_document_enum     CASCADE;
      DROP TYPE  IF EXISTS statut_tentative_enum  CASCADE;
    `)

    // Appliquer le schéma
    const schema = fs.readFileSync(
      path.join(__dirname, '../src/config/schema.sql'),
      'utf8'
    )
    await db.none(schema)

    console.log('Schéma test initialisé\n')

  } catch (err) {
    console.error('Erreur:', err.message)
    throw err
  } finally {
    pgp.end()
  }
}