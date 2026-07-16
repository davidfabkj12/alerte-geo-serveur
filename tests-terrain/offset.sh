#!/bin/bash
# Mesure le décalage d'horloge de chaque téléphone par rapport au PC.
# Principe : on lit l'heure du téléphone via adb en encadrant la lecture par
# deux lectures de l'heure PC ; l'aller-retour adb est compensé en prenant le
# milieu de l'intervalle. 5 échantillons par téléphone, on garde la médiane.
source "$(dirname "$0")/config.sh"

# Le date du PC (uutils coreutils) ne gère pas %3N : on lit l'heure en ms via python3.
pc_ms() { python3 -c 'import time;print(int(time.time()*1000))'; }

mesurer() {
  local serial="$1" nom="$2"
  local -a offsets=()
  for i in 1 2 3 4 5; do
    t0=$(pc_ms)
    tel=$(adb -s "$serial" shell date +%s%3N | tr -d '\r')
    t1=$(pc_ms)
    milieu=$(( (t0 + t1) / 2 ))
    offsets+=( $(( tel - milieu )) )
    sleep 0.3
  done
  # médiane des 5
  mediane=$(printf '%s\n' "${offsets[@]}" | sort -n | sed -n '3p')
  echo "$nom : offset téléphone-PC = ${mediane} ms (échantillons : ${offsets[*]})"
}

echo "== Décalage d'horloge ($(date '+%H:%M:%S')) =="
mesurer "$SERIAL_CITOYEN"    "CITOYEN   "
mesurer "$SERIAL_SECOURISTE" "SECOURISTE"
echo
echo "Offset à passer à analyse.py = (offset SECOURISTE) - (offset CITOYEN), en ms."
echo "Refaire cette mesure APRÈS la série et prendre la moyenne des deux."
