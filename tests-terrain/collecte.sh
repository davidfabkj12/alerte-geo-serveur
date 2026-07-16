#!/bin/bash
# Récupère les repères de mesure MesureTestC des deux téléphones vers mesures/.
source "$(dirname "$0")/config.sh"
mkdir -p "$(dirname "$0")/mesures"
cd "$(dirname "$0")/mesures"

adb -s "$SERIAL_CITOYEN"    logcat -d -s MesureTestC | grep "emission"  > emissions.csv
adb -s "$SERIAL_SECOURISTE" logcat -d -s MesureTestC | grep "reception" > receptions.csv

echo "émissions  : $(wc -l < emissions.csv)"
echo "réceptions : $(wc -l < receptions.csv)"
echo "Fichiers écrits dans tests-terrain/mesures/."
echo "NB : pour repartir de zéro avant une série : adb -s <serial> logcat -c"
