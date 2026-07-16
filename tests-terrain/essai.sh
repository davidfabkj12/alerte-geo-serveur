#!/bin/bash
# Lance N essais de bout en bout : appui maintenu sur le bouton SOS du téléphone
# citoyen, attente de la réception côté secouriste, puis annulation de l'alerte
# (housekeeping : une seule alerte active à la fois, et l'annulation avant 45 s
# évite que la proposition n'expire et ne reparte vers un autre secouriste).
# Usage : ./essai.sh [nombre_essais]   (défaut : 1)
source "$(dirname "$0")/config.sh"
N="${1:-1}"

TOKEN=$(curl -s -X POST "$API/auth/login" -H "Content-Type: application/json" \
  -d "{\"email\":\"$CITOYEN_EMAIL\",\"password\":\"$CITOYEN_PASS\"}" \
  | python3 -c "import sys,json;print(json.load(sys.stdin)['data']['token'])")
[ -z "$TOKEN" ] && { echo "Login citoyen impossible"; exit 1; }

for i in $(seq 1 "$N"); do
  echo "--- essai $i/$N ---"
  # Appui maintenu sur SOS (swipe immobile = long press)
  adb -s "$SERIAL_CITOYEN" shell input swipe "$SOS_X" "$SOS_Y" "$SOS_X" "$SOS_Y" "$SOS_DUREE_MS"
  # Laisser le temps à l'envoi + réception (large même en réseau dégradé)
  sleep 8
  # Annuler l'alerte active pour libérer l'essai suivant
  AID=$(curl -s "$API/alertes/mes-alertes" -H "Authorization: Bearer $TOKEN" \
    | python3 -c "
import sys,json
for a in json.load(sys.stdin)['data']:
    if a['statut'] == 'en_attente':
        print(a['id']); break")
  if [ -n "$AID" ]; then
    curl -s -X PATCH "$API/alertes/$AID/annuler" -H "Authorization: Bearer $TOKEN" > /dev/null
    echo "alerte $AID annulée"
  else
    echo "ATTENTION : pas d'alerte en_attente trouvée (envoi raté ?)"
  fi
  sleep 3
done
echo "Série terminée. Lancer ./collecte.sh puis analyse.py."
