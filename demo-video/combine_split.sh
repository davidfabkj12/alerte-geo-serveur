#!/bin/bash
# Colle les deux clips (citoyen à gauche, secouriste à droite) dans une seule
# vidéo, avec une étiquette au-dessus de chacun.
# Usage : ./combine_split.sh <nom_du_segment>
#   ex. ./combine_split.sh flux
NOM="${1:-segment}"
DIR=~/Documents/Memoire/demo-video/clips
CIT="$DIR/${NOM}_citoyen.mp4"
SEC="$DIR/${NOM}_secouriste.mp4"
OUT=~/Documents/Memoire/demo-video/${NOM}_cote-a-cote.mp4

[ -f "$CIT" ] || { echo "Introuvable : $CIT"; exit 1; }
[ -f "$SEC" ] || { echo "Introuvable : $SEC"; exit 1; }

# Trouver une police pour les étiquettes
FONT=/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf
[ -f "$FONT" ] || FONT=$(fc-match -f '%{file}' "sans:bold" 2>/dev/null)

# Chaque écran est mis à 1200 px de haut, on ajoute une bande blanche de 70 px
# en haut pour l'étiquette, puis on empile horizontalement (hstack).
ffmpeg -y -i "$CIT" -i "$SEC" -filter_complex "\
[0:v]scale=-2:1200,pad=iw:ih+70:0:70:white,drawtext=fontfile='$FONT':text='Citoyen':x=(w-tw)/2:y=12:fontsize=46:fontcolor=black[l];\
[1:v]scale=-2:1200,pad=iw:ih+70:0:70:white,drawtext=fontfile='$FONT':text='Secouriste':x=(w-tw)/2:y=12:fontsize=46:fontcolor=black[r];\
[l][r]hstack=inputs=2[v]" \
-map "[v]" -c:v libx264 -preset medium -pix_fmt yuv420p "$OUT"

echo ">>> Vidéo côte à côte : $OUT"
