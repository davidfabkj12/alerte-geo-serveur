require('dotenv').config()
const express = require('express')
const cors    = require('cors')
const helmet  = require('helmet')

const authRoutes        = require('./routes/auth')
const alerteRoutes      = require('./routes/alertes')
const secouristeRoutes  = require('./routes/secouristes')
const utilisateurRoutes = require('./routes/utilisateurs')
const spatialRoutes     = require('./routes/spatial')
const procheRoutes      = require('./routes/proches')
const organisationRoutes = require('./routes/organisations')
const villeRoutes = require('./routes/villes')
const disparitionRoutes = require('./routes/disparitions')
const telephoneRoutes = require('./routes/telephones')
const mqttConfig        = require('./config/mqtt')
const { db }            = require('./config/database')
const { authenticate }  = require('./middleware/auth')

const app  = express()
const PORT = process.env.PORT || 3000

// Derrière le reverse proxy (Caddy, docker-compose.prod.yml) : req.ip doit être
// l'IP réelle du client (limitation de débit), pas celle du proxy.
if (process.env.TRUST_PROXY) app.set('trust proxy', parseInt(process.env.TRUST_PROXY, 10) || 1)

app.use(helmet())
// CORS : en production, seules les origines listées (espaces web servis par le
// proxy) ; les apps mobiles ne sont pas concernées par CORS. Sans liste : ouvert (dev).
const originesCors = (process.env.CORS_ORIGINS || '').split(',').map(o => o.trim()).filter(Boolean)
app.use(cors(originesCors.length ? { origin: originesCors } : {}))
app.use(express.json())
app.use(express.urlencoded({ extended: true }))

// État de santé : vérifie réellement les dépendances (DB, MQTT).
// L'état global dépend de la DB ; MQTT est informatif (le serveur reste utile
// pour les opérations REST même si le broker est momentanément indisponible).
app.get('/health', async (req, res) => {
  const checks = { database: 'down', mqtt: 'down' }
  try {
    await db.one('SELECT 1 AS ok')
    checks.database = 'up'
  } catch (err) {
    checks.database = 'down'
  }
  const client = mqttConfig.getClient()
  checks.mqtt = client && client.connected ? 'up' : 'down'

  const healthy = checks.database === 'up'
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    service: 'alerte-geo-backend',
    version: '1.0.0',
    checks,
    timestamp: new Date().toISOString()
  })
})

app.use('/api/auth',         authRoutes)
app.use('/api/alertes',      alerteRoutes)
app.use('/api/secouristes',  secouristeRoutes)
app.use('/api/utilisateurs', utilisateurRoutes)
app.use('/api/spatial',      spatialRoutes)
app.use('/api/proches',      procheRoutes)
app.use('/api/organisations', organisationRoutes)
app.use('/api/villes', villeRoutes)
app.use('/api/disparitions', disparitionRoutes)
app.use('/api/telephones', telephoneRoutes)

// GET /api/config/urgence — numéros d'urgence affichés par l'app citoyen quand
// aucun secouriste n'est disponible. Configurés par le déploiement
// (NUMEROS_URGENCE = JSON [{"libelle":"…","numero":"…"}]) : aucun numéro n'est
// codé en dur, ils dépendent de la ville et des partenaires.
app.get('/api/config/urgence', authenticate, (req, res) => {
  let numeros = []
  try {
    numeros = JSON.parse(process.env.NUMEROS_URGENCE || '[]')
  } catch (err) {
    console.error('NUMEROS_URGENCE illisible (JSON attendu) :', err.message)
  }
  res.json({ success: true, data: { numeros } })
})

// Accueil de l'API (la base /api et la racine n'ont pas d'endpoint métier).
app.get(['/', '/api'], (req, res) => {
  res.json({
    success: true,
    service: 'alerte-geo-backend',
    message: 'API Lushisure — voir /health pour l\'état des dépendances.',
    endpoints: ['/api/auth', '/api/alertes', '/api/secouristes',
                '/api/organisations', '/api/proches', '/api/spatial', '/api/utilisateurs']
  })
})

// 404 JSON pour toute route non reconnue (avant le handler d'erreurs)
app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Route introuvable' })
})

// Erreurs métier (err.status 4xx) : leur message est destiné à l'utilisateur.
// Erreurs internes (5xx, erreurs SQL…) : détail dans les journaux uniquement,
// le client reçoit un message générique (pas de fuite de requêtes ou de schéma).
app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500
  if (status >= 500) {
    console.error('Erreur interne :', err)
    return res.status(status).json({ success: false, message: 'Le service est momentanément indisponible. Réessayez dans quelques instants.' })
  }
  res.status(status).json({ success: false, message: err.message })
})

if (process.env.NODE_ENV !== 'test') {
  // Fail-fast : sans JWT_SECRET, l'authentification est inutilisable/insecure
  if (!process.env.JWT_SECRET) {
    console.error('JWT_SECRET manquant — arrêt. Renseignez-le dans le .env.')
    process.exit(1)
  }

  const courriel = require('./config/courriel')
  const envoyerCourriel = courriel.configurer()
  if (!envoyerCourriel) console.warn('E-mails désactivés en local : aucun code ne sera envoyé')
  courriel.activer(envoyerCourriel)

  const fcm = require('./config/firebase').configurer()
  if (!fcm) console.warn('Firebase désactivé en local, notifications en attente')
  require('./services/diffusionDisparitions').demarrer(fcm)
  require('./services/entretienDisparitions').demarrer()

  const apns = require('./config/apns').configurer()
  if (!apns) console.warn('Notifications Apple désactivées : les iPhone ne sont pas prévenus')
  const telephones = require('./services/telephoneService')
  telephones.configurer({ fcm: fcm?.versTelephone, apns })
  const purgerTelephones = () => telephones.purger()
    .catch(err => console.error('Purge des téléphones :', err.message))
  purgerTelephones()
  setInterval(purgerTelephones, 24 * 3600 * 1000).unref()

  mqttConfig.connect()
  const server = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Serveur démarré sur le port ${PORT}`)
    console.log(`Environnement: ${process.env.NODE_ENV}`)
  })

  // Expiration périodique des propositions sans réponse : toutes les 10 s, les
  // propositions plus vieilles que DELAI_PROPOSITION_S sont marquées « expiree »
  // et l'alerte est relancée vers le secouriste suivant. Sans ce balayage, une
  // proposition envoyée à un secouriste qui ne répond jamais resterait bloquée.
  //
  // Puis, dans le même passage (jamais deux balayages en parallèle), les alertes
  // toujours sans secouriste sont re-proposées : un secouriste qui vient de
  // passer en service à proximité les reçoit.
  const { expirerPropositions, relancerAlertesSansSecouriste } = require('./services/alerteService')
  let balayageEnCours = false
  setInterval(async () => {
    if (balayageEnCours) return
    balayageEnCours = true
    try {
      await expirerPropositions()
      await relancerAlertesSansSecouriste()
    } catch (err) {
      console.error('Balayage des alertes :', err.message)
    } finally {
      balayageEnCours = false
    }
  }, 10000).unref()

  // Comptes MQTT personnels : liste initiale pour le broker (voir mqttIdentifiants).
  require('./services/mqttIdentifiants').synchroniserMqtt()
    .catch(err => console.error('Synchronisation des comptes MQTT :', err.message))

  // Arrêt propre : ferme le serveur HTTP, le client MQTT et le pool PostgreSQL
  const arretPropre = (signal) => {
    console.log(`\n${signal} reçu — arrêt en cours...`)
    server.close(() => {
      mqttConfig.disconnect()
      const { pgp } = require('./config/database')
      pgp.end()
      console.log('Arrêt propre terminé')
      process.exit(0)
    })
    // Filet de sécurité si la fermeture traîne
    setTimeout(() => process.exit(1), 10000).unref()
  }
  process.on('SIGTERM', () => arretPropre('SIGTERM'))
  process.on('SIGINT',  () => arretPropre('SIGINT'))
}

module.exports = app