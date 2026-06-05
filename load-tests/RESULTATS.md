# Résultats des tests de charge — Alerte Géo

> Matière première pour le chapitre « performances / passage à l'échelle » du
> mémoire. Mesures réalisées sur la pile Docker locale (`docker-compose`).

## 1. Contexte de déploiement (RD Congo / Lubumbashi)

Le prototype vise un environnement à **connectivité réduite et coûteuse** :

- Pénétration internet ~**30,6 %** (début 2025) ; 54,3 % de connexions mobiles,
  dont 75,1 % « haut débit » (3G/4G/5G).
- **~64 %** de la population a la 3G, seulement **~18 %** la 4G.
- Résilience réseau **« moyenne »** (score 39 %, Internet Society) : coupures
  fréquentes, capacité limitée à encaisser les pannes.
- Internet relativement cher (~17,50 $/mois, +34 % sur un an).
- Lubumbashi (2ᵉ ville) couverte 2G→5G (Vodacom, Orange, Airtel, Africell),
  mais avec des interruptions.

**Conséquences de conception** (déjà présentes ou à renforcer dans le prototype) :
- **MQTT** plutôt que polling HTTP : protocole léger, push, reconnexion
  automatique (`reconnectPeriod`), adapté aux liens instables et à faible débit.
- **Niveaux QoS différenciés** : QoS 2 pour l'alerte critique (livraison fiable
  même après reconnexion), QoS 1 pour les notifications, QoS 0 pour la position
  (fréquente, perte tolérée).
- **JWT longue durée (7 j)** : authentification rare → moins d'allers-retours sur
  réseau instable.
- **Minimiser les écritures/échanges sur le chemin critique** (cf. §4).

Sources : DataReportal Digital 2025 RDC ; Internet Society Pulse (CD) ;
nPerf (couverture Lubumbashi) ; Opensignal 2025.

## 2. Méthodologie

- Outil : **k6** (exécuté en conteneur, réseau `memoire_default`).
- Backend, PostgreSQL/PostGIS et Mosquitto conteneurisés (`docker-compose`).
- Scénarios :
  - `k6/load.js` — montée en charge 0→100 VUs (≈ utilisateurs simultanés), mix
    70 % création d'alerte / 20 % lecture citoyen / 10 % stats admin.
  - `k6/bench.js` — charge constante, 100 % création d'alerte (chemin lourd).
  - `bench-recherche.js` — micro-benchmark **isolé** des deux stratégies de
    recherche du plus proche secouriste (sans le reste du chemin).

## 3. Robustesse sous charge (load.js, 0→100 VUs, 3 min)

| Métrique                  | Résultat            |
|---------------------------|---------------------|
| Taux d'erreur HTTP        | **0,00 %**          |
| Débit                     | ~57 req/s           |
| Alertes créées            | 8 100+              |
| Latence p95 (global)      | ~1,5 s              |
| Latence p99               | ~1,7 s              |

**Conclusion** : le prototype **ne plante pas** et ne perd aucune requête jusqu'à
100 utilisateurs simultanés. En revanche la **latence se dégrade** sous le pic
(p95 ~1,5 s vs objectif < 800 ms) → il y a un goulot à charge élevée.

## 4. Identification du goulot d'étranglement

Hypothèse initiale (recherche du plus proche secouriste en O(n)) **invalidée**
par la mesure :

- Bench `node` vs `sql` au niveau API (500 secouristes) : **quasi identiques**
  (~1,82 s vs ~1,89 s). La stratégie de recherche n'est donc pas le facteur
  dominant à ce niveau.
- Alerte **non concurrente** : ~**0,15–0,21 s** seulement.
- La dégradation vient de la **concurrence** (pool de 10 connexions DB pour
  40–100 VUs) **et surtout de l'écriture en éventail des notifications** :
  `creerAlerte` insère **une ligne de notification par secouriste en service**
  (`INSERT … SELECT … WHERE statut='en_service'`). Avec 500 secouristes, chaque
  alerte écrit 500 lignes — la table avait accumulé **~1,3 M de lignes**.

> Augmenter `DB_POOL_MAX` de 10 → 30 a **dégradé** les résultats (plus de
> contention côté PostgreSQL) : ce n'est pas le bon levier.

## 5. Comparatif isolé des stratégies de recherche (bench-recherche.js)

Temps moyen d'un appel `trouverSecouriste*`, hors reste du chemin :

| Secouristes en service | `node` (Haversine, O(n)) | `sql` (PostGIS KNN, index GIST) |
|------------------------|--------------------------|---------------------------------|
| 50                     | 5,84 ms                  | 3,40 ms                         |
| 200                    | 8,90 ms                  | 3,56 ms                         |
| 500                    | 16,71 ms                 | **3,27 ms**                     |

- `node` croît **linéairement** avec le nombre de secouristes (charge toutes les
  lignes + boucle Haversine côté application).
- `sql` reste **quasi constant** (~3,3 ms) : l'opérateur KNN `<->` exploite
  l'index GIST sur `position` et ne renvoie qu'une ligne.
- À 500 secouristes, le SQL indexé est **~5× plus rapide** et, surtout, **ne se
  dégrade pas** avec l'échelle.

La version SQL est donc le bon choix d'architecture, mais son gain est **masqué
au niveau API** tant que le fan-out des notifications domine le coût.

## 6. Recommandations (par priorité d'impact)

1. **Fan-out des notifications hors du chemin critique** (impact majeur) :
   - s'appuyer sur la **diffusion MQTT** (un seul `publish` sur un topic partagé
     que les secouristes abonnés reçoivent) plutôt que N lignes en base ;
   - si la persistance est requise, l'effectuer en **asynchrone** (file/worker)
     ou ne persister que pour le secouriste **assigné**.
   - Cohérent avec le contexte : un message broker = bien moins de trafic et
     d'écritures qu'une diffusion ligne par ligne.
2. **Adopter la stratégie `sql`** (`STRATEGIE_RECHERCHE=sql`) pour la recherche du
   plus proche secouriste — gratuit, robuste à l'échelle.
3. **Purge/rétention** des `notifications` et `historique_incidents` (TTL,
   archivage) pour éviter le gonflement de la table.
4. Laisser `DB_POOL_MAX` à 10 (le monter n'aide pas ici) ; revoir après (1).

## 7. Comment reproduire

```bash
docker compose up -d
# compte admin de démo + (optionnel) secouristes de bench
docker run --rm --network memoire_default -v "$PWD/alerte-geo/backend":/app -w /app \
  -e DB_HOST=postgres -e DB_PASSWORD=1234 node:20-alpine node src/config/init-db.js
docker exec -i alerte-geo-postgres psql -U postgres -d alerte_geo -v n=500 \
  < load-tests/seed-secouristes.sql

./load-tests/run.sh                 # montée en charge complète
STRATEGIE_RECHERCHE=sql BACKEND_PORT=3005 docker compose up -d backend  # bascule SQL
docker run --rm --network memoire_default \
  -v "$PWD/alerte-geo/backend":/app -v "$PWD/load-tests":/bench -w /app \
  -e DB_HOST=postgres -e DB_PASSWORD=1234 node:20-alpine \
  node /bench/bench-recherche.js 300   # comparatif isolé
```
