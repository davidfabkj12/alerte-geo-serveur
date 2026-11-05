# Configuration du broker MQTT : local (Mosquitto) ou en ligne (HiveMQ Cloud)

Le système peut tourner sur **deux modes** sans changer une ligne de code, juste
par configuration. Par défaut tout pointe sur le **Mosquitto local** (rien à
faire). Pour basculer **en ligne** (HiveMQ Cloud, TLS), on renseigne les valeurs
ci-dessous dans des fichiers **non commités** (aucun secret en dur).

> ⚠️ Les trois composants (backend + app citoyen + app secouriste) doivent
> pointer sur **le même broker** pour communiquer. En mode online, on bascule
> les trois.

---

## 1. Backend (Node, dans Docker)

Le `docker-compose.yml` lit un fichier **`.env`** placé à côté de lui
(`~/Documents/Memoire/.env`, non commité). Pour le mode **en ligne** :

```dotenv
# ~/Documents/Memoire/.env
MQTT_PROTOCOL=mqtts
MQTT_HOST=xxxxxxxxxxxx.s1.eu.hivemq.cloud
MQTT_PORT=8883
MQTT_USERNAME=mon_utilisateur_hivemq
MQTT_PASSWORD=mon_mot_de_passe_hivemq
# Port hote du backend (3000 occupe par Gitea sur ce poste -> 3005). A garder
# meme en mode local, sinon `docker compose up` tente 3000 et echoue.
BACKEND_PORT=3005
```

Puis : `cd ~/Documents/Memoire && docker compose up -d backend`
(au démarrage, le backend journalise la connexion MQTT avec l'adresse `mqtts://…hivemq.cloud:8883`).
Si le code de `mqtt.js` a change, rebuild l'image : `docker compose up -d --build backend`.
Note : la 1re poignee TLS vers HiveMQ peut prendre ~10 s ; `connectTimeout` est
regle a 30 s pour eviter un faux « connack timeout » au demarrage.

Pour **revenir au local** : supprimer/commenter ces lignes (défaut =
`mqtt://mosquitto:1883`). Penser à `echo ".env" >> .gitignore`.

---

## 2. Applications Android (citoyen + secouriste)

Chaque app lit son **`local.properties`** (non commité, à la racine du projet :
`~/StudioProjects/citoyenne/local.properties` et
`~/AndroidStudioProjects/secouriste/local.properties`). Pour le mode **en ligne**,
ajouter :

```properties
# Broker MQTT en ligne (HiveMQ Cloud)
mqttTls=true
mqttHost=xxxxxxxxxxxx.s1.eu.hivemq.cloud
mqttPort=8883
mqttUser=mon_utilisateur_hivemq
mqttPass=mon_mot_de_passe_hivemq
```

Puis **rebuild** l'app (`assembleDebug` ou Run dans Android Studio).
Sans ces clés : défaut local (`tcp://<apiHost>:1883`, sans auth).

> Le truststore système Android valide le certificat HiveMQ (Let's Encrypt) :
> pas de certificat à embarquer. (minSdk 24 : OK sur émulateur récent.)
> Note : en mode online, **seul le MQTT** passe par HiveMQ. L'API REST
> (`apiHost`/`apiPort`) reste dirigée vers le backend ; pour une démo 100 %
> distante, héberger aussi le backend sur une machine joignable par le téléphone.

---

## 3. Scripts de test / simulateurs (host)

Tous acceptent `--tls --user <u> --password <p>` pour viser le broker en ligne :

```bash
# Mesure H1 contre HiveMQ
python3 mqtt_subscriber.py --host xxxx.s1.eu.hivemq.cloud --port 8883 --tls \
        --user U --password P --qos 1 --persistent --expected 100 --out hivemq_S3.csv
python3 mqtt_publisher.py  --host xxxx.s1.eu.hivemq.cloud --port 8883 --tls \
        --user U --password P --qos 1 --count 100

# Simulateurs contre HiveMQ (le REST reste sur --api local/backend)
python3 sim_citoyen.py    --broker xxxx.s1.eu.hivemq.cloud --port 8883 --tls --user U --password P
python3 sim_secouriste.py --broker xxxx.s1.eu.hivemq.cloud --port 8883 --tls --user U --password P
```

En local (défaut) : ne rien passer (`--host 127.0.0.1 --port 1883`).

---

## 4. Comparaison local vs online (intéressant pour le mémoire, ch.6)

Rejouer la matrice de tests (S0…S4) **en local** puis **en ligne** permet de
comparer la latence/délivrance d'un broker LAN idéal et d'un broker Cloud réel
(latence Internet + TLS). C'est un résultat parlant sur le comportement en
conditions réalistes, à mettre en regard de la topologie de déploiement de
Lubumbashi (téléphones → réseau mobile → broker Cloud → secouristes).