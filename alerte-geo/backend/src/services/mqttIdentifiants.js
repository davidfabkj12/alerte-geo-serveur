const crypto = require('crypto')
const fs     = require('fs')
const { db } = require('../config/database')

/**
 * Identifiants MQTT par utilisateur.
 *
 * Chaque citoyen ou secouriste actif a son propre compte sur le broker :
 * nom = son id utilisateur, mot de passe = HMAC(MQTT_IDENTIFIANTS_SECRET, id|version).
 * La version (utilisateurs.version_session) augmente quand le mot de passe du compte
 * change : les identifiants gardés par un ancien appareil sont alors refusés.
 * Rien n'est stocké : le mot de passe se recalcule à la demande et est remis à
 * l'application au login (ou via GET /api/auth/mqtt). L'ACL du broker
 * (docker/mosquitto/entrypoint.sh) n'autorise chaque compte qu'à lire SES topics
 * (`notifications/citoyen/<son id>`, `suivi/citoyen/<son id>`…) : impossible de
 * lire les alertes ou positions des autres, ni de publier.
 *
 * Le backend écrit la liste des comptes actifs (hachés au format Mosquitto) dans
 * un volume partagé (MQTT_PASSWD_FILE) ; le conteneur Mosquitto la recharge dès
 * qu'elle change et coupe les appareils qui n'y sont plus autorisés. Un compte
 * suspendu ou supprimé disparaît de la liste.
 *
 * Désactivé si MQTT_IDENTIFIANTS_SECRET ou MQTT_PASSWD_FILE manque (tests,
 * broker en ligne type HiveMQ avec identifiants partagés).
 */

const ITERATIONS = 1000 // valeur de mosquitto_passwd 2.1 (format $7$ = PBKDF2-SHA512)
const ROLES_MQTT = ['citoyen', 'secouriste']

const secret  = () => process.env.MQTT_IDENTIFIANTS_SECRET
const fichier = () => process.env.MQTT_PASSWD_FILE

function actif() {
  return !!secret() && !!fichier()
}

/** Version 0 : identifiant seul, pour garder valables les accès remis avant les versions. */
function motDePasseMqtt(utilisateurId, version = 0) {
  const base = version ? `${utilisateurId}|${version}` : String(utilisateurId)
  return crypto.createHmac('sha256', secret()).update(base).digest('base64url')
}

/** Identifiants à remettre à l'application, ou null si le mode par utilisateur est désactivé. */
function identifiantsMqtt(utilisateur) {
  if (!secret() || !ROLES_MQTT.includes(utilisateur.role)) return null
  return { username: utilisateur.id, password: motDePasseMqtt(utilisateur.id, utilisateur.version_session) }
}

/** Ligne du fichier de mots de passe Mosquitto : nom:$7$itérations$sel$hash (base64). */
async function ligneMosquitto(username, password) {
  const sel  = crypto.randomBytes(64)
  const hash = await new Promise((ok, ko) =>
    crypto.pbkdf2(password, sel, ITERATIONS, 64, 'sha512', (err, cle) => (err ? ko(err) : ok(cle))))
  return `${username}:$7$${ITERATIONS}$${sel.toString('base64')}$${hash.toString('base64')}`
}

// Le hachage est volontairement coûteux : on garde les lignes déjà calculées
// pour ne hacher que les comptes nouveaux ou modifiés à chaque synchronisation.
const cacheLignes = new Map()

let enCours   = null
let aRefaire  = false

/**
 * Réécrit la liste des comptes MQTT actifs. Appelée au démarrage puis après
 * chaque création, suspension, suppression ou changement de mot de passe. Les appels rapprochés
 * sont regroupés (une seule écriture en cours, une seule en attente).
 */
function synchroniserMqtt() {
  if (!actif()) return Promise.resolve()
  if (enCours) {
    aRefaire = true
    return enCours
  }
  enCours = (async () => {
    do {
      aRefaire = false
      const comptes = await db.manyOrNone(
        `SELECT id, version_session FROM utilisateurs WHERE actif = TRUE AND role = ANY($1::role_enum[])`,
        [ROLES_MQTT]
      )
      const lignes = []
      for (const { id, version_session: version } of comptes) {
        if (cacheLignes.get(id)?.version !== version) {
          cacheLignes.set(id, { version, ligne: await ligneMosquitto(id, motDePasseMqtt(id, version)) })
        }
        lignes.push(cacheLignes.get(id).ligne)
      }
      // Écriture atomique : Mosquitto ne lit jamais un fichier à moitié écrit.
      const tmp = `${fichier()}.tmp`
      await fs.promises.writeFile(tmp, lignes.length ? lignes.join('\n') + '\n' : '', { mode: 0o600 })
      await fs.promises.rename(tmp, fichier())
    } while (aRefaire)
  })().finally(() => { enCours = null })
  return enCours
}

/** Variante « tire et oublie » pour les routes : une erreur est journalisée, pas propagée. */
function demanderSynchronisationMqtt() {
  synchroniserMqtt().catch(err => console.error('Synchronisation des comptes MQTT :', err.message))
}

module.exports = {
  identifiantsMqtt,
  synchroniserMqtt,
  demanderSynchronisationMqtt,
  // exportés pour les tests
  motDePasseMqtt,
  ligneMosquitto
}
