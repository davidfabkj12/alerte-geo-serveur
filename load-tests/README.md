# Tests de charge — Alerte Géo

Tests de montée en charge avec [k6](https://k6.io), exécutés en conteneur Docker
(aucune installation locale requise) sur le réseau du `docker-compose`.

## Prérequis

```bash
docker compose up -d            # postgres, mosquitto, backend
node alerte-geo/backend/src/config/init-db.js   # (via conteneur) crée le compte admin de démo
```

Le compte admin `admin@alerte.cd` / `password123` doit exister (créé par `init-db.js`).

## Lancer

```bash
./load-tests/run.sh smoke       # validation rapide (5 VUs, 20 s)
./load-tests/run.sh             # test de charge complet (montée jusqu'à 100 VUs)
```

Paramètres surchargeables par variables d'environnement :

| Variable         | Défaut                   | Rôle                                   |
|------------------|--------------------------|----------------------------------------|
| `NB_CITOYENS`    | 25                       | citoyens créés au setup                |
| `NB_SECOURISTES` | 25                       | secouristes en service créés au setup  |
| `BASE_URL`       | `http://backend:3000`    | cible (réseau compose)                 |
| `ADMIN_EMAIL`    | `admin@alerte.cd`        | compte admin pour les stats            |
| `ADMIN_PASSWORD` | `password123`            |                                        |

## Scénario (`k6/load.js`)

Mix d'actions par itération : 70 % création d'alerte (chemin le plus lourd —
écriture PostGIS + recherche du secouriste le plus proche + publication MQTT +
notifications), 20 % consultation de ses alertes, 10 % statistiques admin.

## Seuils (échec du test si dépassés)

- Taux d'erreur HTTP < 1 %
- Latence p95 < 800 ms, p99 < 2 s
- Création d'alerte p95 < 1 s

## Interpréter / pistes si ça sature

- **Pool de connexions DB** : `DB_POOL_MAX` (défaut 10) dans le `.env`/compose.
- **bcrypt** (login/register, 10 rounds) est volontairement coûteux — éviter de
  le mettre sur le chemin chaud ; ici les tokens sont obtenus une fois au setup.
- **Recherche du plus proche secouriste** : faite en Haversine côté Node sur tous
  les secouristes en service (`alerteService.trouverSecouristePlusProche`) ;
  passe à l'échelle moins bien qu'une requête `ST_DWithin` indexée (GIST).
