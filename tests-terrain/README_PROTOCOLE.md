# Tests de bout en bout sur deux téléphones physiques (test C, version n=30)

Objectif (remarque I3 de l'évaluation) : refaire les mesures de bout en bout avec
**30 essais par condition dégradée** (au lieu de 10) et **10 coupures WiFi réelles**
(au lieu de 3), puis mettre à jour le tableau 6.2 du mémoire.

## Matériel

- Les deux téléphones (citoyen : Samsung Galaxy A23, secouriste : Galaxy Z Fold),
  branchés en USB au PC, débogage USB activé.
- Le PC avec le backend Docker démarré (`docker compose up -d` dans `~/Documents/Memoire`).
- Tous sur le **même réseau WiFi** que le serveur (comme la dernière fois).

## Préparation (une seule fois)

1. **IP du PC** : vérifier l'IP WiFi du PC (`ip a`) et l'inscrire dans
   `local.properties` des DEUX apps (`apiHost`, `mqttHost`). Actuellement : `172.20.10.11`.
2. **Recompiler et installer les deux apps** (elles contiennent maintenant les
   repères de mesure `MesureTestC` et le correctif d'expiration) :
   ```bash
   cd ~/StudioProjects/citoyenne && ./gradlew installDebug
   cd ~/AndroidStudioProjects/secouriste && ./gradlew installDebug
   ```
3. **Comptes** : citoyen connecté sur le A23, secouriste connecté sur le Z Fold,
   secouriste **en service** avec position partagée.
4. **Important, nouveau depuis le correctif M1** : une proposition sans réponse
   expire au bout de 45 s et repart vers un autre secouriste. Pour que cela ne
   parasite pas les mesures, chaque essai doit être annulé dans les 45 s
   (le script `essai.sh` le fait), OU relancer le backend avec un délai long :
   ```bash
   DELAI_PROPOSITION_S=600 docker compose up -d backend
   ```
5. **Calibrer le bouton SOS** : prendre une capture du téléphone citoyen
   (`adb -s <serial_citoyen> exec-out screencap -p > ecran.png`), noter les
   coordonnées du centre du bouton SOS, les inscrire dans `config.sh`.
6. Renseigner `config.sh` (numéros de série adb des deux téléphones : `adb devices`).

## Déroulement d'une session

```bash
cd ~/Documents/Memoire/tests-terrain

# 1. Mesurer le décalage d'horloge des deux téléphones (avant la série)
./offset.sh                     # note les valeurs affichées

# 2. Condition nominale (30 essais) — pas de dégradation
./essai.sh 30

# 3. Condition latence 200 ms ± 50 ms (30 essais)
sudo ./netem.sh latence         # applique la dégradation sur l'interface WiFi du PC
./essai.sh 30
sudo ./netem.sh off

# 4. Condition perte 15 % (30 essais)
sudo ./netem.sh perte
./essai.sh 30
sudo ./netem.sh off

# 5. Coupures réelles (10 essais) : lancer ./essai.sh 1, couper le WiFi du
#    téléphone SECOURISTE à la main juste avant, le rallumer ~10 s après,
#    noter l'heure de rallumage. Répéter 10 fois.

# 6. Remesurer le décalage d'horloge (après la série)
./offset.sh

# 7. Collecter les mesures et calculer les statistiques
./collecte.sh
python3 analyse.py mesures/emissions.csv mesures/receptions.csv <offset_ms>
```

## Ce que mesurent les scripts

- L'app citoyenne écrit dans son journal `emission ts=<epoch_ms>` au moment où
  l'alerte part ; l'app secouriste écrit `reception id=<id> ts=<epoch_ms>` à
  l'arrivée de la proposition MQTT. Les horodatages viennent de l'horloge de
  chaque téléphone.
- `offset.sh` mesure l'écart d'horloge de chaque téléphone par rapport au PC
  (aller-retour adb compensé) ; la différence des deux donne l'écart
  téléphone-à-téléphone à soustraire, comme lors de la première série
  (écart mesuré alors : ~260 ms).
- `analyse.py` apparie chaque émission à sa réception (par ordre, une alerte à
  la fois) et sort : n, délivrance, moyenne, médiane, écart-type, min–max,
  directement dans le format du tableau 6.2.

## Après la session

- Reporter les nouvelles lignes dans `chapters/chapitre5_implementation.tex`
  (tableau 6.2) et ajuster les phrases qui citent n=10 et n=3.
- Mettre à jour la section « Limites » si la dispersion change.
