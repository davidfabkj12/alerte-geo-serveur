#!/bin/bash
# Enregistre les DEUX téléphones en même temps (écran), puis récupère les clips.
# Réutilise les numéros de série du banc de test (config.sh).
# Usage : ./rec_phones.sh <nom_du_segment> [duree_max_s]
#   ex. ./rec_phones.sh flux        (le flux principal d'une alerte)
#       ./rec_phones.sh resilience  (la coupure WiFi)
# Joue la scène, puis appuie sur Entrée pour arrêter (ou attends la durée max).
source ~/Documents/Memoire/tests-terrain/config.sh
NOM="${1:-segment}"
DUREE="${2:-175}"          # screenrecord plafonne de toute façon à 180 s
OUT=~/Documents/Memoire/demo-video/clips
mkdir -p "$OUT"

# Garder les écrans allumés pendant l'enregistrement
adb -s "$SERIAL_CITOYEN"    shell svc power stayon true
adb -s "$SERIAL_SECOURISTE" shell svc power stayon true

echo ">>> Enregistrement de « $NOM » sur les deux téléphones."
echo ">>> Joue la scène tranquillement, puis appuie sur Entrée pour arrêter."
adb -s "$SERIAL_CITOYEN"    shell screenrecord --time-limit "$DUREE" --bit-rate 6000000 /sdcard/demo.mp4 &
adb -s "$SERIAL_SECOURISTE" shell screenrecord --time-limit "$DUREE" --bit-rate 6000000 /sdcard/demo.mp4 &
read -r    # attendre Entrée

# Arrêt propre : SIGINT laisse screenrecord finaliser le fichier mp4
adb -s "$SERIAL_CITOYEN"    shell pkill -SIGINT screenrecord 2>/dev/null
adb -s "$SERIAL_SECOURISTE" shell pkill -SIGINT screenrecord 2>/dev/null
sleep 3

adb -s "$SERIAL_CITOYEN"    pull /sdcard/demo.mp4 "$OUT/${NOM}_citoyen.mp4"
adb -s "$SERIAL_SECOURISTE" pull /sdcard/demo.mp4 "$OUT/${NOM}_secouriste.mp4"
echo ">>> Clips récupérés dans $OUT/"
echo ">>> Assemble-les côte à côte avec : ./combine_split.sh $NOM"
