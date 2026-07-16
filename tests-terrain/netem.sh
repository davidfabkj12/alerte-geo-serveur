#!/bin/bash
# Applique/retire la dégradation réseau sur l'interface WiFi du PC (serveur).
# Mêmes paramètres que la série précédente du mémoire :
#   latence : retard 200 ms ± 50 ms   |   perte : 15 % de paquets perdus
# Usage : sudo ./netem.sh latence|perte|off|status
source "$(dirname "$0")/config.sh"

case "$1" in
  latence)
    tc qdisc replace dev "$IFACE" root netem delay 200ms 50ms
    echo "NetEm : retard 200 ms ± 50 ms appliqué sur $IFACE" ;;
  perte)
    tc qdisc replace dev "$IFACE" root netem loss 15%
    echo "NetEm : perte 15 % appliquée sur $IFACE" ;;
  off)
    tc qdisc del dev "$IFACE" root 2>/dev/null
    echo "NetEm : dégradation retirée de $IFACE" ;;
  status|*)
    tc qdisc show dev "$IFACE" ;;
esac
