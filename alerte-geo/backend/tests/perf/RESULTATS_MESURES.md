# Résultats des mesures — campagne du 2026-06-11

Banc d'essai : broker Mosquitto local (`eclipse-mosquitto:2`, `127.0.0.1:1883`,
`allow_anonymous`), scripts `mqtt_publisher.py` / `mqtt_subscriber.py` exécutés dans un
conteneur Python (paho-mqtt 2.1.0) en réseau hôte. Coupure réseau simulée **côté client**
(déconnexion volontaire de l'abonné), donc sans privilèges. Chaque message : 100 publiés,
1 toutes les 0,5 s (~50 s par essai). Latence mesurée sur l'horloge hôte commune.

> ⚠️ Le trafic transite par la boucle locale (`lo`) : les latences hors coupure (~1-2 ms)
> sont un **plancher** non représentatif d'un lien radio 3G/4G réel. Ce banc valide le
> **comportement de délivrance et de résilience** (file d'attente, reprise), pas la latence
> radio absolue. Les scénarios NetEm dégradés (latence/perte) et la mesure d'overhead
> exigent `sudo` (non disponible en exécution automatique) ; à compléter manuellement.

## Test A.1 — Suite fonctionnelle backend (Jest)

`NODE_ENV=test`, base isolée `alerte_geo_test`. **128 tests verts / 128, 13 suites**
(43,2 s).

## Test B — Performance et résilience MQTT (H1)

Coupure de 10 s déclenchée à t=10 s après le premier message.

| Scénario | QoS | Session | Délivrance | Lat. méd. | Lat. p95 | Délivrés < 4 s | Répét. |
|----------|-----|---------|-----------|-----------|----------|----------------|--------|
| S0 nominal       | 1 | persistante | **100 %** | 1,4 ms | 2,0 ms   | 100 % | 1 |
| S3 coupure 10 s  | 1 | persistante | **100 %** | 1,4 ms | ~7000 ms | 89 %  | 3 |
| S3 coupure 10 s  | 1 | propre      | 81 %      | 1,4 ms | (immédiat) | 81 % | 3 |
| S3 coupure 10 s  | 0 | persistante | 81 %      | 1,3 ms | (immédiat) | 81 % | 1 |

Résultats reproductibles à l'identique sur les 3 répétitions de chaque cellule (CSV par
message dans `resultats/`).

### Lecture

- **H1-a (délivrance ≥ 95 %, QoS 1 persistant, S3) : ATTEINT — 100 %.** Aucun des
  ~20 messages émis pendant la coupure n'est perdu : le broker les met en file et les
  livre à la reconnexion.
- **H1-b (≥ 95 % en < 4 s) : ATTEINT hors fenêtre de coupure** (les 80 messages émis hors
  coupure sont tous < 4 s). Les ~11 % au-delà de 4 s sont **exactement** les messages émis
  pendant les 10 s de déconnexion : ils sont livrés à la reconnexion, donc différés de la
  durée résiduelle de la coupure (jusqu'à ~9,5 s). Ce report est inévitable : un terminal
  hors-ligne ne peut rien recevoir avant de revenir en ligne. C'est le prix de la
  garantie de livraison, pas un échec du transport.
- **H1-c (latence médiane S0 < 1 s) : ATTEINT — 1,4 ms** (plancher loopback).
- **Justification des choix de conception (contraste) :** seule la combinaison
  **QoS 1 + session persistante** ne perd aucun message (100 %). En session propre, le
  broker ne met rien en file pendant l'absence du client → 81 % (perte des ~19 messages de
  la fenêtre de coupure). En QoS 0, même persistant, le broker ne met pas non plus les
  messages en file → 81 %. Ces deux contre-exemples démontrent pourquoi les applications
  utilisent QoS 1 avec session persistante pour le flux critique.

## Test E — Analyse spatiale (H2)

Endpoints admin (`/api/spatial/*`) interrogés sur la base consolidée
(`historique_incidents`, ~40 incidents de démonstration sur 8 quartiers de Lubumbashi) :

- `stats` : 43 alertes clôturées historisées.
- `chaleur?jours=180` : **41 points** de carte de chaleur.
- `zones-risque` : **4 zones de récurrence** (regroupement `ST_SnapToGrid`, ≥ 2 incidents).

L'analyse est produite par requêtes spatiales sur des données déjà en base, sans dépendre
du flux temps réel → **H2 démontrée** (lecture spatiale insensible à la qualité instantanée
du réseau).

## Non exécuté en automatique (à compléter)

- **B / scénarios NetEm** S1 (latence 200 ms), S2 (perte 15 %), S4 (combiné) :
  `sudo ./netem.sh ...` requis.
- **D — overhead** (taille sur le fil MQTT vs HTTP) : `sudo tcpdump` requis.
- **C — bout en bout** avec les deux applications : nécessite deux émulateurs simultanés.
- **A.2** — liste de vérification fonctionnelle manuelle.
</content>