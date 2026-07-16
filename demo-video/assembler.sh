#!/bin/bash
# Assemble la vidéo de démo finale à partir des segments, dans l'ordre du storyboard.
# Normalise chaque segment en 1920x1080 (les clips téléphone côte à côte et les
# captures web n'ont pas le même format), sans son (narration en direct).
# Usage : ./assembler.sh
# Produit : demo_finale.mp4
set -e
DIR=~/Documents/Memoire/demo-video
WORK="$DIR/.work"; rm -rf "$WORK"; mkdir -p "$WORK"

# Segments dans l'ordre. Les manquants sont ignorés (les 3 derniers sont optionnels).
SEGMENTS=(
  "$DIR/clips/intro_archi.mp4"            # 1. rappel d'architecture (généré)
  "$DIR/flux_cote-a-cote.mp4"             # 2. flux complet d'une alerte (2 tél.)
  "$DIR/resilience_cote-a-cote.mp4"       # 3. coupure WiFi = H1 (2 tél.)
  "$DIR/admin_web.mp4"                    # 4. espace admin (tableau de bord + carte)
  "$DIR/organisation_web.mp4"            # 5. espace organisation (optionnel)
  "$DIR/proches.mp4"                      # 6. réseau de proches (optionnel)
  "$DIR/clips/outro_resume.mp4"           # 7. carte de résumé (généré)
)

LISTE="$WORK/liste.txt"; : > "$LISTE"
i=0; found=0
for seg in "${SEGMENTS[@]}"; do
  if [ ! -f "$seg" ]; then
    echo "  - absent, ignoré : $(basename "$seg")"; continue
  fi
  found=$((found+1)); i=$((i+1))
  out="$WORK/n$(printf '%02d' "$i").mp4"
  echo "  + normalise : $(basename "$seg")"
  # tenir dans 1920x1080, fond gris ardoise, 25 fps, sans audio, SAR 1
  ffmpeg -y -loglevel error -i "$seg" -vf \
    "scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:color=0x23373B,fps=25,setsar=1,format=yuv420p" \
    -an -c:v libx264 -preset medium -crf 20 "$out"
  echo "file '$out'" >> "$LISTE"
done

if [ "$found" -eq 0 ]; then
  echo "!! Aucun segment trouvé. Enregistre au moins flux_cote-a-cote.mp4 d'abord."
  exit 1
fi

OUT="$DIR/demo_finale.mp4"
ffmpeg -y -loglevel error -f concat -safe 0 -i "$LISTE" -c copy "$OUT"
rm -rf "$WORK"
DUR=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT" 2>/dev/null | cut -d. -f1)
echo ">>> Vidéo finale : $OUT  (${found} segments, ~${DUR}s)"
echo ">>> À projeter SANS le son, narration en direct."