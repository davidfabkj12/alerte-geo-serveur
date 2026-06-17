const mqtt    = require('mqtt')
require('dotenv').config()

// Broker configurable : LOCAL (Mosquitto, mqtt://…:1883, en clair) ou ONLINE
// (ex. HiveMQ Cloud, mqtts://…:8883, TLS + identifiants). Tout passe par les
// variables d'environnement — aucun secret en dur. Defaut = local.
const PROTOCOL   = process.env.MQTT_PROTOCOL || 'mqtt'           // 'mqtt' | 'mqtts'
const HOST       = process.env.MQTT_HOST     || 'localhost'
const PORT       = process.env.MQTT_PORT     || (PROTOCOL === 'mqtts' ? 8883 : 1883)
const BROKER_URL = `${PROTOCOL}://${HOST}:${PORT}`

let client = null

function connect() {
  if (client && client.connected) return client

  const options = {
    clientId:        process.env.MQTT_CLIENT_ID || 'backend-server',
    clean:           true,
    reconnectPeriod: 3000,
    // 30 s : la 1re poignee de main TLS vers un broker en ligne (HiveMQ) peut
    // depasser 5 s a froid. Sans effet en local (connexion quasi instantanee).
    connectTimeout:  30000,
  }
  // Authentification requise par les brokers en ligne (HiveMQ Cloud, etc.)
  if (process.env.MQTT_USERNAME) {
    options.username = process.env.MQTT_USERNAME
    options.password = process.env.MQTT_PASSWORD
  }

  client = mqtt.connect(BROKER_URL, options)

  client.on('connect', () => {
    console.log(`MQTT connecté — ${BROKER_URL}`)
  })

  client.on('error', (err) => {
    console.error('MQTT erreur:', err.message)
  })

  client.on('offline', () => {
    console.warn('MQTT hors ligne — tentative de reconnexion...')
  })

  return client
}

function publish(topic, payload, options = {}) {
  const c = getClient()
  if (!c || !c.connected) {
    console.warn(`MQTT non connecté — message non envoyé sur ${topic}`)
    return false
  }

  const message = typeof payload === 'string'
    ? payload
    : JSON.stringify(payload)

  const defaultOpts = { qos: 1, retain: false }
  c.publish(topic, message, { ...defaultOpts, ...options })
  return true
}

function getClient() {
  return client
}

function disconnect() {
  if (client) {
    client.end()
    client = null
  }
}

module.exports = { connect, publish, getClient, disconnect }