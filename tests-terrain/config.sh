#!/bin/bash
# Configuration du banc de test — À RENSEIGNER AVANT LA SESSION.

# Numéros de série adb des deux téléphones (voir `adb devices`)
export SERIAL_CITOYEN="numero_de_serie_citoyen"      # Galaxy A23 (SM-A235F)
export SERIAL_SECOURISTE="numero_de_serie_secouriste"   # Galaxy Z Fold2 (SM-F9160)

# Coordonnées écran du centre du bouton SOS sur le téléphone citoyen
# (calibrer une fois : adb -s $SERIAL_CITOYEN exec-out screencap -p > ecran.png)
# Calibré le 2026-07-05 sur le Galaxy A54 (bounds btn_sos [270,1574][810,1959])
export SOS_X=540
export SOS_Y=1396

# Durée de l'appui maintenu sur le bouton SOS (ms) — l'app exige 3 s
export SOS_DUREE_MS=3300

# API du backend (depuis le PC)
export API="http://localhost:3005/api"

# Compte citoyen utilisé pour annuler l'alerte entre deux essais
export CITOYEN_EMAIL="citoyen@alerte.cd"
export CITOYEN_PASS="password123"

# Interface réseau WiFi du PC (pour netem) — voir `ip a`
# Vérifié le 2026-07-05 : l'interface qui porte l'IP WiFi 172.20.10.11 est wlp2s0.
export IFACE="wlp2s0"
