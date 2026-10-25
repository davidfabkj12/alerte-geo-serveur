#!/bin/sh
# Prépare l'authentification du broker, la tient à jour, puis lance Mosquitto.
#
# - Compte du backend (MQTT_BACKEND_USER/PASS du .env) : seul autorisé à publier.
# - Un compte par citoyen et par secouriste actif : nom = id utilisateur. Le
#   backend écrit leur liste (déjà hachée) dans le volume partagé /mqtt-auth ;
#   ce script la fusionne avec le compte du backend et recharge Mosquitto
#   (SIGHUP) dès qu'elle change. Chacun ne peut LIRE que ses propres topics
#   (motif %u de l'ACL = son nom d'utilisateur), sans rien publier.
set -e

: "${MQTT_BACKEND_USER:?MQTT_BACKEND_USER manquant}"
: "${MQTT_BACKEND_PASS:?MQTT_BACKEND_PASS manquant}"

DATA=/mosquitto/data
AUTH=/mqtt-auth
SOURCE="$AUTH/passwd.utilisateurs"
mkdir -p "$DATA" "$AUTH"

# Le backend tourne sous l'utilisateur node (uid 1000) de son image : il doit
# pouvoir écrire dans le volume partagé.
chown 1000:1000 "$AUTH"

LIGNE_BACKEND=$(
  f=$(mktemp) && mosquitto_passwd -b "$f" "$MQTT_BACKEND_USER" "$MQTT_BACKEND_PASS" >/dev/null 2>&1 \
    && cat "$f" && rm -f "$f"
)

assembler() {
  { echo "$LIGNE_BACKEND"; [ -f "$SOURCE" ] && cat "$SOURCE"; } > "$DATA/passwd.tmp"
  chown mosquitto:mosquitto "$DATA/passwd.tmp"
  chmod 0700 "$DATA/passwd.tmp"
  mv "$DATA/passwd.tmp" "$DATA/passwd"
}

assembler

cat > "$DATA/acl" <<ACL
user $MQTT_BACKEND_USER
topic readwrite #

pattern read notifications/citoyen/%u
pattern read notifications/secouriste/%u
pattern read proches/alerte/%u
pattern read suivi/citoyen/%u
ACL
chown mosquitto:mosquitto "$DATA/acl"
chmod 0700 "$DATA/acl"

# Surveillance de la liste des comptes (création, suspension, suppression).
(
  precedent=$(md5sum "$SOURCE" 2>/dev/null || true)
  while sleep 2; do
    actuel=$(md5sum "$SOURCE" 2>/dev/null || true)
    if [ "$actuel" != "$precedent" ]; then
      assembler
      kill -HUP 1
      precedent=$actuel
    fi
  done
) &

exec /docker-entrypoint.sh /usr/sbin/mosquitto -c /mosquitto/config/mosquitto.conf
