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
