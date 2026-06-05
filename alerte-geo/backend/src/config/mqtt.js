const mqtt    = require('mqtt')
require('dotenv').config()

const BROKER_URL = `mqtt://${process.env.MQTT_HOST || 'localhost'}:${process.env.MQTT_PORT || 1883}`

let client = null

function connect() {
  if (client && client.connected) return client

  client = mqtt.connect(BROKER_URL, {
    clientId:      process.env.MQTT_CLIENT_ID || 'backend-server',
    clean:         true,
    reconnectPeriod: 3000,
    connectTimeout: 5000,
  })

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