#!/bin/sh
# Prépare l'authentification du broker puis le lance.
#
# Deux comptes, définis dans le .env :
#  - MQTT_BACKEND_USER : le backend, seul autorisé à PUBLIER ;
#  - MQTT_APP_USER     : compte partagé des applications, en LECTURE seule sur les
#    topics qu'elles consomment. Il ne peut ni publier de fausses notifications ni
#    s'abonner à tout le broker (« # »). Étape suivante prévue (AUDIT.md) : un
#    compte par utilisateur, limité à ses propres topics.
set -e

: "${MQTT_BACKEND_USER:?MQTT_BACKEND_USER manquant}"
: "${MQTT_BACKEND_PASS:?MQTT_BACKEND_PASS manquant}"
: "${MQTT_APP_USER:?MQTT_APP_USER manquant}"
: "${MQTT_APP_PASS:?MQTT_APP_PASS manquant}"

DATA=/mosquitto/data
mkdir -p "$DATA"

# Régénérés à chaque démarrage : changer un mot de passe = modifier le .env + redémarrer.
rm -f "$DATA/passwd" "$DATA/acl"
touch "$DATA/passwd"
mosquitto_passwd -b "$DATA/passwd" "$MQTT_BACKEND_USER" "$MQTT_BACKEND_PASS"
mosquitto_passwd -b "$DATA/passwd" "$MQTT_APP_USER" "$MQTT_APP_PASS"

cat > "$DATA/acl" <<ACL
user $MQTT_BACKEND_USER
topic readwrite #

user $MQTT_APP_USER
topic read notifications/citoyen/+
topic read notifications/secouriste/+
topic read proches/alerte/+
topic read secouristes/position/+
ACL

chown -R mosquitto:mosquitto "$DATA"
chmod 0700 "$DATA/passwd" "$DATA/acl"

exec /docker-entrypoint.sh /usr/sbin/mosquitto -c /mosquitto/config/mosquitto.conf
