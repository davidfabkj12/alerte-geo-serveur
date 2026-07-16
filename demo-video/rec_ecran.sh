#!/bin/bash
# Capture l'écran du PC (pour les espaces web admin et organisation).
# Usage : ./rec_ecran.sh <nom>    puis Ctrl-C pour arrêter.
#   ex. ./rec_ecran.sh admin_web
NOM="${1:-ecran}"
OUT=~/Documents/Memoire/demo-video/${NOM}.mp4

# Résolution courante de l'écran (repli sur 1920x1080)
RES=$(xrandr 2>/dev/null | awk '/\*/{print $1; exit}')
[ -z "$RES" ] && RES=1920x1080

echo ">>> Capture de l'écran ($RES). Clique dans le navigateur."
echo ">>> Ctrl-C pour arrêter."
ffmpeg -y -video_size "$RES" -framerate 25 -f x11grab -i :0.0 \
  -c:v libx264 -preset ultrafast -pix_fmt yuv420p "$OUT"
echo ">>> Capture : $OUT"
