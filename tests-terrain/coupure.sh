#!/bin/bash
# Test de coupure franche automatisé (remarque I3 : passer de 3 à 10 essais).
# Pour chaque essai : coupe le WiFi du téléphone SECOURISTE (svc wifi disable),
# déclenche une alerte côté citoyen (appui SOS), rallume le WiFi ~10 s après en
# notant l'heure de rallumage (horloge PC en ms), attend la réception côté
# secouriste, puis annule l'alerte. Le temps de reprise = réception (corrigée de
# l'offset d'horloge secouriste-PC) - heure de rallumage.
# Usage : ./coupure.sh [nombre_essais]   (défaut : 1)
source "$(dirname "$0")/config.sh"
N="${1:-1}"
pc_ms() { python3 -c 'import time;print(int(time.time()*1000))'; }

TOKEN=$(curl -s -X POST "$API/auth/login" -H "Content-Type: application/json" \
  -d "{\"email\":\"$CITOYEN_EMAIL\",\"password\":\"$CITOYEN_PASS\"}" \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['token'])")
[ -z "$TOKEN" ] && { echo "Login citoyen impossible"; exit 1; }

FICHIER="$(dirname "$0")/mesures/coupures.csv"
mkdir -p "$(dirname "$FICHIER")"

for i in $(seq 1 "$N"); do
  echo "--- coupure $i/$N ---"
  # 1. couper le WiFi du secouriste
  adb -s "$SERIAL_SECOURISTE" shell svc wifi disable
  sleep 1

  # 2. déclencher l'alerte côté citoyen
  # (fenêtre de coupure totale ~10 s comme dans la série d'origine : la reprise
  # dépend du calendrier de reconnexion de Paho, il faut la même durée de
  # coupure pour que les chiffres soient comparables)
  adb -s "$SERIAL_CITOYEN" shell input swipe "$SOS_X" "$SOS_Y" "$SOS_X" "$SOS_Y" "$SOS_DUREE_MS"
  sleep 6

  # 3. rallumer le WiFi et noter l'heure PC de rallumage
  T_RALLUME=$(pc_ms)
  adb -s "$SERIAL_SECOURISTE" shell svc wifi enable
  echo "WiFi rallumé à t=$T_RALLUME"

  # 4. attendre la réception côté secouriste (max 40 s)
  T_RECU=""
  for w in $(seq 1 40); do
    T_RECU=$(adb -s "$SERIAL_SECOURISTE" logcat -d -s MesureTestC \
      | grep "reception" | tail -1 | grep -o "ts=[0-9]*" | cut -d= -f2)
    # ne retenir qu'une réception postérieure au rallumage (marge offset 2 s)
    if [ -n "$T_RECU" ] && [ "$T_RECU" -gt $((T_RALLUME - 2000)) ]; then break; fi
    T_RECU=""
    sleep 1
  done
  if [ -n "$T_RECU" ]; then
    echo "$i,$T_RALLUME,$T_RECU" >> "$FICHIER"
    echo "réception ts=$T_RECU (reprise brute $((T_RECU - T_RALLUME)) ms, avant correction d'offset)"
  else
    echo "$i,$T_RALLUME,PERDU" >> "$FICHIER"
    echo "ATTENTION : aucune réception détectée en 40 s"
  fi

  # 5. annuler l'alerte active
  AID=$(curl -s "$API/alertes/mes-alertes" -H "Authorization: Bearer $TOKEN" \
    | python3 -c "
import sys,json
for a in json.load(sys.stdin)['data']:
    if a['statut'] == 'en_attente':
        print(a['id']); break")
  [ -n "$AID" ] && curl -s -X PATCH "$API/alertes/$AID/annuler" \
    -H "Authorization: Bearer $TOKEN" > /dev/null && echo "alerte $AID annulée"

  # 6. attendre que le WiFi soit vraiment réassocié, puis laisser le MQTT se
  # restabiliser (20 s : évite l'allongement en cascade des reprises observé
  # quand on enchaîne les coupures trop vite)
  for w in $(seq 1 30); do
    adb -s "$SERIAL_SECOURISTE" shell dumpsys wifi 2>/dev/null \
      | grep -q "Supplicant state: COMPLETED" && break
    sleep 1
  done
  sleep 20
done
echo "Terminé. Résultats bruts dans $FICHIER (corriger de l'offset secouriste-PC)."
