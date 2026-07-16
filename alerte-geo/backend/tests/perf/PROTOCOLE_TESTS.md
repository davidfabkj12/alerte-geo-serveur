# Protocole de tests — Système d'alerte géolocalisée « Alerte Géo »

> Document de référence pour la phase de validation (mémoire, chapitre « Mise en
> œuvre et résultats »). Il décrit **quoi** mesurer, **comment**, avec quels
> **critères de réussite**, et comment **collecter** les résultats de façon
> reproductible. Les valeurs obtenues alimenteront directement le chapitre 6 et
> valideront (ou nuanceront) les hypothèses de l'introduction.

---

## 1. Objet et portée

On valide trois choses, dans cet ordre :

1. **La conformité fonctionnelle** : le système fait ce que le chapitre
   « Spécification des besoins » annonce (citoyen, secouriste, organisation,
   administrateur, système central).
2. **La performance et la résilience réseau** : le cœur chiffré, qui valide
   l'hypothèse H1 (taux de délivrance et latence sous coupure).
3. **L'exploitabilité de l'analyse spatiale** : valide l'hypothèse H2 (lecture
   spatiale produite hors-ligne à partir des incidents historisés).

Périmètre testé : backend (Node + PostGIS), broker MQTT (Mosquitto), app citoyen
et app secouriste (Android), portail organisation et espace admin (web).

---

## 2. Hypothèses à valider (rappel)

| Réf. | Énoncé | Test associé |
|------|--------|--------------|
| **H1** | Avec MQTT QoS 1 sur le flux de diffusion, **≥ 95 %** des alertes critiques sont délivrées en **< 4 s**, y compris lors d'une **coupure ponctuelle de ~10 s** reproduite en conditions contrôlées. | B (performance/résilience) + C (bout en bout) |
| **H2** | L'historisation géolocalisée permet une **analyse spatiale utile** (zones récurrentes, carte de chaleur), **indépendante de la qualité instantanée du réseau** car calculée sur données consolidées. | E (analyse spatiale) |
| Sous-question protocolaire | MQTT présente une **surcharge inférieure** à HTTP/AMQP pour des messages courts (étaye le tableau 2.1). | D (overhead) |

---

## 3. Banc d'essai (environnement)

### 3.1 Composants

| Composant | Détail | Démarrage |
|-----------|--------|-----------|
| PostgreSQL + PostGIS | conteneur `alerte-geo-postgres` (postgis 16-3.4) | `docker compose up` |
| Broker MQTT | conteneur `alerte-geo-mosquitto` (eclipse-mosquitto:2), **1883** exposé | idem |
| Backend REST + MQTT | conteneur `alerte-geo-backend`, **PORT 3000** (hôte `BACKEND_PORT`, défaut 3000) | idem |
| App citoyen | `~/StudioProjects/citoyenne`, émulateur AVD `Small_Phone` | Android Studio / `adb` |
| App secouriste | `~/AndroidStudioProjects/secouriste`, émulateur | Android Studio / `adb` |
| Espace admin / portail org | `~/Documents/Memoire/admin-web`, `organisation-web` (servis en HTTP statique) | `python3 -m http.server` |

> ⚠️ Rappel `BASE_URL` des apps : l'émulateur joint l'hôte via `10.0.2.2`. Pour
> tester l'app sur l'émulateur, le backend doit être joignable sur le port
> attendu (`10.0.2.2:3005` en debug, cf. `BuildConfig`/`local.properties`). Le
> broker est joignable de l'émulateur via `10.0.2.2:1883`.

### 3.2 Outils de mesure (présents sur l'hôte)

- `tc` / NetEm (dégradation réseau reproductible) — voir `netem.sh`.
- `python3` + **paho-mqtt** : `pip install --user paho-mqtt` — voir
  `mqtt_publisher.py`, `mqtt_subscriber.py`.
- `docker` (logs broker / backend), `adb logcat` (horodatage côté apps).
- (Optionnel overhead) `tcpdump` ou `tshark` pour capturer la taille des trames.

### 3.3 Principe de la dégradation réseau

Le broker étant exposé sur `127.0.0.1:1883`, le trafic des scripts de mesure
(émetteur/abonné) vers le broker transite par l'interface **loopback `lo`**.
Appliquer NetEm sur `lo` dégrade donc ce chemin de façon **contrôlée et
reproductible** (latence, gigue, perte). La **coupure franche de 10 s** (le
scénario clé de H1) est réalisée de deux manières complémentaires :

- **(a) côté client** : l'abonné se déconnecte volontairement 10 s puis se
  reconnecte (`--outage-start/--outage-duration`). C'est la simulation fidèle du
  « téléphone qui perd le signal puis le retrouve » ; déterministe.
- **(b) côté réseau** : `sudo ./netem.sh outage 10` (100 % de perte pendant
  10 s). Variante « perte brutale » sans déconnexion applicative.

---

## 4. Catégories de tests

### A. Tests fonctionnels (conformité aux besoins)

**A.1 — Suites automatisées existantes** (à rejouer et consigner le nombre de
tests verts) :

```bash
# Backend (cible : 127 tests verts)
cd ~/Documents/Memoire/alerte-geo/backend && npm test

# App citoyen — tests unitaires (cible : ~42) et instrumentés (émulateur requis)
cd ~/StudioProjects/citoyenne
JAVA_HOME=/snap/android-studio/225/jbr sh gradlew testDebugUnitTest
JAVA_HOME=/snap/android-studio/225/jbr sh gradlew connectedDebugAndroidTest
```

**A.2 — Liste de vérification manuelle** (un scénario par besoin du chapitre 3).
Cocher Réussi/Échoué et noter l'observation :

| # | Acteur | Cas de test | Attendu | Réussi ? |
|---|--------|-------------|---------|----------|
| F1 | Citoyen | Inscription + connexion | Compte créé, token reçu, accès écran alerte | ☐ |
| F2 | Citoyen | Émettre une alerte (type + description) | Alerte créée, position envoyée, statut `en_attente` | ☐ |
| F3 | Citoyen | Recevoir la prise en charge | Bannière/statut passe à `en_cours` en temps réel (MQTT) | ☐ |
| F4 | Citoyen | Suivre le secouriste sur la carte | Marqueur secouriste qui bouge, bouton Appeler | ☐ |
| F5 | Citoyen | Annuler une alerte `en_attente` | Statut `annulee`, refus si déjà prise en charge (409) | ☐ |
| F6 | Citoyen | Réseau de proches | Inviter par courriel, accepter/refuser, retirer | ☐ |
| F7 | Citoyen | Reprise après redémarrage | L'alerte active et le suivi sont restaurés | ☐ |
| F8 | Secouriste | Disponibilité en service | Bascule `en_service`, position publiée | ☐ |
| F9 | Secouriste | Réception d'une alerte assignée | Notification MQTT, détail + carte | ☐ |
| F10 | Secouriste | Cycle de statut | `en_cours`→`en_route`→`sur_place`→`cloture` propagés | ☐ |
| F11 | Organisation | Inscription + dépôt de pièces | Compte org en attente de vérification | ☐ |
| F12 | Organisation | CRUD secouristes (portail web) | Création (mot de passe généré affiché 1 fois), activer/désactiver, reset, supprimer | ☐ |
| F13 | Admin | Vérifier une organisation | Approuver/refuser avec pièces | ☐ |
| F14 | Admin | Suspendre un compte | Déconnexion immédiate (401) du compte suspendu | ☐ |
| F15 | Admin | Tableau de bord + carte | Stats, carte des incidents, heatmap, zones de risque | ☐ |
| F16 | Système | Dispatch par domaine | Une alerte `medical` ne part qu'à une org couvrant `medical` | ☐ |

---

### B. Tests de performance et de résilience MQTT (cœur chiffré — H1)

On isole la couche MQTT (variable scientifiquement pertinente) : l'émetteur tient
lieu de backend qui diffuse, l'abonné tient lieu d'app secouriste qui reçoit. On
mesure **taux de délivrance** et **latence** par scénario réseau et par QoS.

**Scénarios réseau** :

| Sc. | Condition | Commande de dégradation |
|-----|-----------|-------------------------|
| S0 | Nominal (réseau sain) — *baseline* | aucune |
| S1 | Latence 200 ms (gigue 50 ms) | `sudo ./netem.sh delay 200 50` |
| S2 | Perte 15 % | `sudo ./netem.sh loss 15` |
| S3 | **Coupure 10 s** (le cas de H1) | abonné `--outage-start 10 --outage-duration 10` *ou* `sudo ./netem.sh outage 10` |
| S4 | Conditions « terrain » combinées | `sudo ./netem.sh combo 300 80 10` |

**Matrice à parcourir** : chaque scénario × QoS ∈ {0, 1, 2}. La comparaison des
QoS sous S2/S3 **justifie le choix de QoS 1** (QoS 0 perd des messages, QoS 1
garantit la livraison).

**Mode opératoire d'un essai** (exemple S3, QoS 1, session persistante) :

```bash
cd ~/Documents/Memoire/alerte-geo/backend/tests/perf
# Terminal 1 — l'abonné (secouriste) : 100 messages attendus, coupure de 10 s à t=10 s
python3 mqtt_subscriber.py --qos 1 --persistent --expected 100 \
        --outage-start 10 --outage-duration 10 --out S3_qos1.csv
# Terminal 2 — l'émetteur (backend) : 100 messages, 1 toutes les 0,5 s (~50 s)
python3 mqtt_publisher.py --qos 1 --count 100 --interval 0.5
```

À la fin, l'abonné imprime : attendus, reçus, **taux de délivrance**, latence
moyenne/médiane/**p95**/max, **part délivrée < 4 s**, et la liste des `seq`
manquants. Le détail par message est écrit dans le CSV (`seq, latence_ms,
offset_ms`) pour tracer les courbes du mémoire.

**Variante « session propre »** : refaire S3 avec `--clean` au lieu de
`--persistent` pour **montrer la perte** des messages émis pendant la coupure
(le broker ne les met pas en file) — argument visuel fort pour justifier la
session persistante côté app.

> Répéter chaque cellule de la matrice **≥ 3 fois** et reporter la moyenne (+
> écart-type) pour lisser la variabilité.

---

### C. Test de bout en bout applicatif (réalisme)

Mesure la latence réelle **citoyen → secouriste** avec les vraies apps, en
conditions nominales, pour confirmer l'ordre de grandeur du banc MQTT.

1. Émulateurs citoyen + secouriste lancés, secouriste `en_service`.
2. Horodater les deux extrémités via logcat (même horloge hôte → deltas valides) :

```bash
adb logcat -v time | grep -iE "alerte (envoyee|creee)|notification recue"
```

3. Δt = (réception notification secouriste) − (envoi alerte citoyen). Répéter
   ~10 fois ; reporter moyenne/médiane.
4. (Optionnel) refaire sous coupure réseau de l'émulateur secouriste
   (`adb shell svc data disable` / `svc wifi disable` 10 s puis réactiver) pour
   observer la reprise applicative réelle.

> Remarque : la latence de bout en bout inclut le POST HTTP (création de
> l'alerte) + le traitement backend + la diffusion MQTT. Le test B isole la part
> MQTT ; le test C donne la valeur intégrée perçue par l'utilisateur.

---

### D. Test d'overhead protocolaire (étaye le tableau 2.1 — point 2.6 encadrant)

Objectif : des **ordres de grandeur mesurés** de la taille sur le fil pour un
même message d'alerte (~120 o de charge utile JSON).

- **MQTT** : capturer un PUBLISH QoS 1 vers le broker.
  ```bash
  sudo tcpdump -i lo -s 0 -w mqtt_pub.pcap 'tcp port 1883'
  # (lancer un publisher --count 1 en parallèle, puis Ctrl-C)
  ```
- **HTTP** : capturer le `POST /api/alertes` équivalent.
  ```bash
  sudo tcpdump -i any -s 0 -w http_post.pcap 'tcp port 3000 or tcp port 3005'
  ```
- Comparer la taille **applicative + en-têtes** des deux échanges (Wireshark /
  `tshark -r *.pcap`). Confirmer l'ordre de grandeur : en-tête fixe MQTT 2 o vs
  en-têtes HTTP de plusieurs centaines d'octets. Reporter dans le tableau 2.1.

---

### E. Validation de l'analyse spatiale (H2)

Démontre que la lecture spatiale est produite **hors-ligne**, sur données déjà
en base, donc insensible à la coupure réseau du moment.

1. **Jeu de données** : disposer de ≥ 30 incidents clôturés et géolocalisés
   (réels via le flux, ou injectés). Vérifier qu'ils peuplent
   `historique_incidents` (rempli à la clôture).
2. **Endpoints** (admin, lecture seule) :
   ```bash
   TOKEN=...  # JWT admin
   curl -s "http://localhost:3000/api/spatial/stats"        -H "Authorization: Bearer $TOKEN"
   curl -s "http://localhost:3000/api/spatial/chaleur?jours=180" -H "Authorization: Bearer $TOKEN"
   curl -s "http://localhost:3000/api/spatial/zones-risque" -H "Authorization: Bearer $TOKEN"
   ```
3. **Test « hors-ligne »** : couper l'accès réseau des **apps** (S3), constater
   que l'espace admin produit toujours carte de chaleur et zones de risque
   (l'analyse ne dépend pas du flux temps réel). ✅ si la cartographie reste
   produite.
4. **Cohérence** : vérifier que les zones de récurrence (`ST_SnapToGrid`,
   ≥ 2 incidents) correspondent visuellement aux concentrations de la heatmap
   dans l'espace admin (Leaflet/OSM).

---

## 5. Métriques et définitions

| Métrique | Définition | Unité |
|----------|------------|-------|
| Taux de délivrance | messages uniques reçus ÷ messages publiés × 100 | % |
| Latence (par message) | `t_réception − t_émission` (horloge hôte commune) | ms |
| p95 latence | 95ᵉ centile de la latence des messages reçus | ms |
| Part délivrée < 4 s | messages reçus en < 4 s ÷ messages publiés × 100 | % |
| Temps de reprise | délai entre fin de coupure et réception du 1ᵉʳ message en attente | ms |
| Overhead | taille sur le fil d'un message pour une charge utile donnée | octets |

---

## 6. Critères de réussite (pass/fail)

| Réf. | Critère | Seuil |
|------|---------|-------|
| **H1-a** | Taux de délivrance QoS 1, scénario S3 (coupure 10 s, session persistante) | **≥ 95 %** |
| **H1-b** | Part des alertes délivrées en < 4 s (hors fenêtre de coupure) | **≥ 95 %** |
| **H1-c** | Latence médiane en S0 (nominal) | **< 1 s** (indicatif) |
| Contraste QoS | QoS 0 en S2/S3 perd des messages, QoS 1 non | écart démontré |
| **H2** | Carte de chaleur + zones de risque produites même apps hors-ligne | produit |
| Fonctionnel | Suites auto vertes + checklist A.2 complète | 100 % |

> Si **H1-a/b** n'est pas atteint, le reporter **honnêtement** : analyser la
> cause (QoS, session propre vs persistante, keepalive, `reconnectPeriod`) et
> nuancer l'hypothèse en objectif de faisabilité. Un résultat négatif documenté
> vaut mieux qu'un chiffre non reproductible.

---

## 7. Gabarit de collecte des résultats

**B — performance/résilience** (remplir, ≥ 3 répétitions par cellule) :

| Scénario | QoS | Session | Délivrance % | Lat. méd. (ms) | Lat. p95 (ms) | < 4 s % | Manquants |
|----------|-----|---------|--------------|----------------|---------------|---------|-----------|
| S0 | 1 | persist. | 100 | 1,4 | 2 | 100 | 0 |
| S2 | 0 | propre | 100 | 330 | 4600 | 92 | 0 |
| S2 | 1 | persist. | 100 | 203 | 711 | 100 | 0 |
| S3 | 1 | persist. | 100 | 1,4 | ~7000 | 89 | 0 |
| S3 | 1 | propre | 81 | 1,4 | --- | 81 | 19 % |
| S4 | 1 | persist. | 100 | 899 | 1143 | 100 | 0 |

**C — bout en bout** (Δt = `POST /api/alertes` → réception MQTT par le secouriste) :

- *Pilote, même émulateur Android (citoyen + secouriste)*, 10 essais : moyenne **96,8 ms**,
  médiane 88,5 ms, écart-type 34 ms, min 66 ms, max 187 ms. Mesuré le 2026-06-19 (essais
  détaillés : 187, 107, 100, 66, 89, 97, 78, 88, 81, 75 ms). Plancher applicatif (même
  horloge, même pile réseau virtualisée) — valeur de comparaison, pas la mesure de référence.
- *Référence, deux téléphones physiques* (Samsung A23 = citoyen, Galaxy Z Fold = secouriste,
  même réseau WiFi), pilote 10 essais : moyenne **218,1 ms**, médiane 220,1 ms,
  écart-type 52,7 ms, min 121,6 ms, max 286,6 ms (décalage d'horloge mesuré entre les deux
  appareils : 259,6 ms, corrigé).
- *Référence, même configuration, étendue à 30 essais nominaux* (vue d'ensemble) : moyenne
  **230,9 ms**, médiane 210,2 ms, écart-type 109,1 ms, min 63,7 ms, max 470,7 ms. Mesuré le
  2026-06-19 (décalage d'horloge mesuré : 259,7 ms, corrigé). Essais (ms, corrigés) : 118,
  276, 288, 145, 151, 178, 209, 141, 214, 217, 439, 120, 334, 212, 471, 226, 157, 98, 350, 64,
  152, 153, 451, 306, 267, 337, 366, 141, 154, 199.
- *Sous dégradation réseau* (NetEm appliqué sur l'interface WiFi du serveur, donc sur les deux
  trajets ; deux téléphones physiques, 10 essais par condition) :
  - Latence 200 ms / gigue 50 ms : moyenne 681,7 ms, médiane 651,6 ms, écart-type 142,4 ms,
    min 498,1 ms, max 956,1 ms, délivrance 100 % (décalage corrigé : 261,1 ms).
  - Perte 15 % : moyenne 289,0 ms, médiane 211,6 ms, écart-type 334,6 ms, min 56,6 ms,
    max 1212,6 ms, délivrance 100 % (décalage corrigé : 268,6 ms ; traîne large par
    retransmission TCP, pas de message perdu — cohérent avec le test B).
- *Coupure WiFi réelle du secouriste* (`svc wifi disable` ~10 s pendant l'émission de
  l'alerte côté citoyen, puis `svc wifi enable`), 3 répétitions : 3/3 alertes délivrées
  après reconnexion, temps de reprise (réactivation WiFi → réception du message en attente)
  de 5,49 s, 5,66 s et 5,65 s (moyenne ≈ 5,6 s). Plus long que la reprise MQTT pure du test B
  car inclut la réassociation radio réelle au point d'accès.

**D — overhead** (capture tcpdump sur `lo`, charge utile JSON ~97 o) : MQTT PUBLISH QoS1
**115 o** (+ PUBACK 4 o) vs HTTP POST requête **438 o** / réponse **1348 o**. Ratio requête
HTTP/MQTT ≈ 3,8× ; ratio échange complet (requête+réponse vs publication+accusé) ≈ 15×.

**E — spatial** : nb incidents 41 (heatmap) ; zones de risque détectées 4 (≥ 2 incidents,
8 quartiers couverts) ; heatmap produite hors-ligne ☑ (déjà validé, cf. chapitre 6).

---

## 8. Procédure d'exécution (résumé pas à pas)

```bash
# 0. Pré-requis
pip install --user paho-mqtt
chmod +x ~/Documents/Memoire/alerte-geo/backend/tests/perf/netem.sh

# 1. Démarrer l'infra (backend + broker + postgres)
cd ~/Documents/Memoire && docker compose up -d
docker ps   # vérifier alerte-geo-{postgres,mosquitto,backend} UP

# 2. (A) Tests fonctionnels auto
cd alerte-geo/backend && npm test

# 3. (B) Performance/résilience : parcourir la matrice scénarios × QoS
cd tests/perf
#   ... voir §4.B (un terminal abonné, un terminal émetteur)
#   ... pour les scénarios dégradés : sudo ./netem.sh <...> AVANT, puis ./netem.sh clear APRÈS

# 4. (C) Bout en bout avec les émulateurs (logcat)
# 5. (D) Overhead (tcpdump) ; (E) Analyse spatiale (curl + espace admin)

# 6. Nettoyage
sudo ~/Documents/Memoire/alerte-geo/backend/tests/perf/netem.sh clear
docker compose down
```

---

## 9. Reproductibilité, biais et limites

- **Émulateur ≠ téléphone réel** : la latence radio réelle (3G/4G dégradée à
  Lubumbashi) n'est pas reproduite à l'identique ; NetEm en donne une
  approximation contrôlée. À assumer dans le mémoire comme « conditions
  contrôlées représentatives », pas comme mesures de terrain.
- **NetEm sur `lo`** approxime la dégradation du chemin client↔broker exposé ;
  vérifier en S1 que la latence mesurée augmente bien d'environ le `delay`
  injecté (contrôle de validité de la méthode).
- **Session MQTT** : le résultat de H1 dépend du `clean_session`. Documenter
  explicitement la configuration retenue par les apps (session persistante
  recommandée pour la résilience).
- **Volume de données spatiales** : limité en contexte académique (cf. contrainte
  de données du chapitre 3) ; l'analyse vise l'exploitabilité, pas une
  significativité statistique.
- Répétitions ≥ 3 et report moyenne ± écart-type pour limiter la variabilité.

---

## 10. Correspondance protocole ↔ mémoire

| Section protocole | Alimente |
|-------------------|----------|
| A (fonctionnel) | Ch.6 — validation fonctionnelle ; confirme la conformité du ch.3 |
| B (perf/résilience) | Ch.6 — résultats chiffrés H1 (courbes délivrance/latence par scénario et QoS) |
| C (bout en bout) | Ch.6 — latence perçue utilisateur |
| D (overhead) | Ch.2 §tableau 2.1 (valeurs mesurées) ; ch.6 |
| E (spatial) | Ch.6 — validation H2 ; ch.4/5 — module d'analyse spatiale |
| 9 (limites) | Ch.6/7 — discussion critique et perspectives |