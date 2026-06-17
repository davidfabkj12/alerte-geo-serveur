#!/usr/bin/env bash
# Degradation reseau reproductible pour les tests MQTT, via tc/NetEm sur
# l'interface loopback (lo). Le broker Mosquitto etant expose sur
# 127.0.0.1:1883, le trafic emetteur/abonne <-> broker transite par lo ;
# appliquer NetEm sur lo degrade donc ce chemin de maniere controlee.
#
# A executer avec les droits root :  sudo ./netem.sh <commande> [args]
#
# IMPORTANT : toujours terminer par  ./netem.sh clear  pour retirer la
# degradation et ne pas laisser lo perturbe.
set -euo pipefail
IF="${IF:-lo}"

usage() {
  cat <<EOF
Usage : sudo ./netem.sh <commande>
  delay <ms> [jitter_ms]    ajoute une latence (ex: delay 200 50)
  loss <pct>                ajoute une perte de paquets (ex: loss 15)
  combo <ms> <jitter> <pct> latence + jitter + perte (ex: combo 300 80 10)
  outage <sec>              coupure franche (100% perte) pendant N s puis nettoie
  show                      affiche la qdisc courante sur \$IF (defaut lo)
  clear                     retire toute degradation sur \$IF
EOF
}

reset_if() { tc qdisc del dev "$IF" root 2>/dev/null || true; }

case "${1:-}" in
  delay)   reset_if; tc qdisc add dev "$IF" root netem delay "${2}ms" "${3:-0}ms"; echo "delay ${2}ms jitter ${3:-0}ms sur $IF" ;;
  loss)    reset_if; tc qdisc add dev "$IF" root netem loss "${2}%"; echo "loss ${2}% sur $IF" ;;
  combo)   reset_if; tc qdisc add dev "$IF" root netem delay "${2}ms" "${3}ms" loss "${4}%"; echo "delay ${2}ms jitter ${3}ms loss ${4}% sur $IF" ;;
  outage)  reset_if; tc qdisc add dev "$IF" root netem loss 100%; echo ">>> COUPURE ${2:-10}s sur $IF"; sleep "${2:-10}"; reset_if; echo "<<< coupure terminee, $IF nettoye" ;;
  show)    tc qdisc show dev "$IF" ;;
  clear)   reset_if; echo "$IF nettoye" ;;
  *)       usage; exit 1 ;;
esac