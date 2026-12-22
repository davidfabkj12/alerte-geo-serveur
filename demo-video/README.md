# Scripts d'enregistrement de la démo

Objectif : produire une vidéo propre de la démo (deux apps + espaces web) à narrer
en direct pendant la défense. Voir le storyboard détaillé dans
`Memoire_David_Fabrizi/storyboard_demo.md`.

## Avant de commencer

- Backend Docker lancé (`docker compose up -d` dans `~/Documents/Memoire`).
- Les deux téléphones branchés en USB, débogage activé (`adb devices` en montre deux).
- Citoyen connecté sur le A54, secouriste connecté et EN SERVICE sur le Z Fold2.
- Aucun compte de test parasite en service (voir le banc `tests-terrain/`).

## Les scripts

1. `./rec_phones.sh flux`
   Enregistre les deux téléphones en même temps. Joue le flux d'une alerte
   (connexion, SOS, réception, prise en charge, suivi, clôture), puis Entrée.

2. `./combine_split.sh flux`
   Colle les deux clips côte à côte (citoyen à gauche, secouriste à droite) avec
   étiquettes. Sort `flux_cote-a-cote.mp4`.

3. `./rec_phones.sh resilience` puis `./combine_split.sh resilience`
   Même chose pour la coupure WiFi (H1) : couper le WiFi du secouriste, envoyer une
   alerte côté citoyen, rallumer après ~10 s, montrer l'alerte qui arrive quand même.

4. `./rec_ecran.sh admin_web` (Ctrl-C pour arrêter)
   Capture l'écran du PC pendant que tu montres l'espace admin (tableau de bord, puis
   carte de chaleur et zones de récurrence). Refais-en un pour l'espace organisation.

## Montage final

Mets bout à bout, dans un éditeur simple (OpenShot, Kdenlive) ou avec le script
ci-dessous, tes 2 slides (début, fin) et les clips :
slide intro, `flux_cote-a-cote.mp4`, `resilience_cote-a-cote.mp4`, `admin_web.mp4`,
`organisation_web.mp4`, slide fin. Exporte en un seul fichier `demo_finale.mp4`.

Concat rapide de mp4 déjà en H.264 (mêmes réglages), sans ré-encoder :
```
printf "file '%s'\n" clip1.mp4 clip2.mp4 clip3.mp4 > liste.txt
ffmpeg -f concat -safe 0 -i liste.txt -c copy demo_finale.mp4
```
Si les clips ont des tailles différentes, passe plutôt par un éditeur, ou ré-encode
chaque clip à la même hauteur avant de concaténer.

## Le jour J

- Vidéo finale copiée sur la machine de projection ET sur une clé USB, testée avant.
- Deux images de secours sous la main (alerte reçue, carte de chaleur).
- Narrer en direct, vidéo sans le son.

## Démo verticale grand public

Le montage silencieux dure 40 secondes en 720 × 1280. Il faut Python 3.9 ou plus,
FFmpeg avec drawtext et libx264, et la police Lato Bold.

Depuis la racine du dépôt, avec deux dossiers de captures locales fictives de
540 × 1200 pixels et un chemin de sortie libre, lancer

```sh
python3 demo-video/verticale.py /chemin/sos /chemin/disparitions /tmp/Lushisure.mp4
```

Le dossier SOS contient c-accueil.png, c-sos.png, s-proposition.png, c-prise.png
et c-surplace.png. Le second contient c-liste.png et c-detail-validee.png.
Les recadrages dépendent de la position des éléments à l’écran. Vérifier
chaque plan avant diffusion, en particulier les coordonnées et les téléphones.
Garder les captures et le rendu hors du dépôt.
