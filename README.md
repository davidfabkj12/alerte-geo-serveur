# Alerte Géo (Lushisure)

Système d'alerte d'urgence géolocalisée, pensé pour Lubumbashi (RD Congo) et, plus
largement, pour les villes où le réseau mobile coupe souvent.

Un citoyen appuie longuement sur un bouton SOS. Sa position part vers le serveur, qui
cherche le secouriste disponible le plus proche et le prévient en temps réel. Le citoyen
voit ensuite le secouriste arriver sur une carte. Ses proches sont prévenus en même temps.

Ce dépôt contient le **serveur** et les **espaces web**. Les deux applications Android sont
dans des dépôts séparés :

- application citoyen : [alerte-geo-citoyen](https://github.com/davidfabkj12/alerte-geo-citoyen)
- application secouriste : [alerte-geo-secouriste](https://github.com/davidfabkj12/alerte-geo-secouriste)

## Le problème

Quand quelqu'un a un accident ou un malaise à Lubumbashi, il appelle, s'il connaît le bon
numéro, puis il doit expliquer où il se trouve. Ça prend du temps, et la position décrite
au téléphone est souvent imprécise. Une application peut envoyer la position exacte en un
geste.

Mais la plupart des applications d'alerte supposent un réseau stable. Ici, ce n'est pas le
cas : environ 64 % de la population a la 3G et seulement 18 % la 4G, et les coupures sont
fréquentes, aggravées par les délestages électriques (sources : DataReportal 2025, Internet
Society Pulse, Opensignal 2025).

Ce projet part donc d'une question simple : **une alerte peut-elle arriver quand même,
malgré une coupure réseau ?**

## Comment le système y répond

- **MQTT** au lieu de requêtes HTTP répétées. C'est un protocole léger, fait pour les
  liaisons lentes. Le serveur pousse les messages au lieu d'attendre qu'on les demande.
- **QoS 1 et session persistante.** Si un téléphone perd le réseau, le broker garde ses
  messages et les livre à la reconnexion.
- **SOS hors ligne.** Sans réseau, l'application citoyen garde l'alerte et la renvoie dès
  que la connexion revient, même si l'application a été fermée. Une clé unique empêche de
  créer deux fois la même alerte.
- **Escalade.** Si aucun secouriste ne répond, le citoyen est prévenu et voit les numéros
  d'urgence de la ville.
- **Repli SMS** (optionnel) quand l'envoi par Internet échoue.

## Ce qui a été mesuré

| Essai | Résultat |
|---|---|
| Coupure de 10 s, QoS 1 + session persistante | **100 %** des messages livrés (0 perdu) |
| Même coupure, session non persistante ou QoS 0 | 81 % livrés |
| Charge : 0 à 100 utilisateurs simultanés, 3 min | 0 % d'erreur, ~57 requêtes/s, 8 100 alertes créées |
| Bout en bout, deux vrais téléphones en WiFi (~30 essais par condition) | **100 %** livrés. Latence médiane : 192 ms en condition normale, 548,5 ms avec 200 ms de retard ajouté, 205 ms avec 15 % de paquets perdus |
| Coupure WiFi réelle du téléphone secouriste, 10 essais | 10 alertes reçues sur 10, environ 5,5 s après le retour du WiFi |

Détails : [`alerte-geo/backend/tests/perf/RESULTATS_MESURES.md`](alerte-geo/backend/tests/perf/RESULTATS_MESURES.md),
[`load-tests/RESULTATS.md`](load-tests/RESULTATS.md) et le protocole terrain
[`tests-terrain/README_PROTOCOLE.md`](tests-terrain/README_PROTOCOLE.md).

**Limites, honnêtement :** les mesures MQTT ont été faites sur une seule machine, et le test
sur deux téléphones sur WiFi. Le système n'a **jamais été testé sur le vrai réseau mobile
congolais**, ni dans une vraie situation d'urgence. Les données des cartes de risque sont
en partie fictives.

## Architecture

```
 App citoyen ──HTTPS──┐                    ┌──> PostgreSQL + PostGIS
 (Android)            │                    │    (alertes, positions, historique)
                      ├──> Serveur Node ───┤
 App secouriste ──────┘    (API REST)      └──> Mosquitto (MQTT)
 (Android)                                        │
      ^                                           │
      └───────── notifications temps réel ────────┘

 Espace admin / espace organisation (web) ──HTTPS──> Serveur
```

En production, Caddy est le seul point d'entrée : HTTPS pour l'API et les espaces web,
MQTT sur WebSocket chiffré.

| Dossier | Contenu |
|---|---|
| `alerte-geo/backend/` | API REST (Node.js, Express), attribution du secouriste le plus proche (PostGIS), notifications MQTT, analyse spatiale des incidents |
| `admin-web/` | espace administrateur : comptes, alertes, carte de chaleur, zones à risque |
| `organisation-web/` | espace des organisations de secours (hôpitaux, protection civile) |
| `suppression-web/` | page publique de suppression d'un compte citoyen, sans l'application (demandée par Google Play) |
| `docker/` | configuration de Mosquitto, PostgreSQL, Caddy et des sauvegardes |
| `load-tests/` | tests de charge (k6) |
| `tests-terrain/` | banc de mesure sur deux téléphones (latence, coupures, NetEm) |

## Lancer le projet en local

Prérequis : Docker et Docker Compose.

```bash
cp .env.example .env      # puis remplacer chaque valeur « a_remplacer »
docker compose up -d --build
```

L'API répond sur `http://localhost:3000/api/` (port réglable avec `BACKEND_PORT`). Les
migrations de la base s'appliquent au démarrage du serveur.

Les routes, leurs paramètres, les rôles autorisés et les réponses sont décrits au format
OpenAPI 3 dans [`alerte-geo/backend/docs/openapi.json`](alerte-geo/backend/docs/openapi.json).
Ce fichier s'ouvre dans n'importe quel lecteur OpenAPI (Swagger Editor, Redoc…). Le temps réel
(MQTT) n'y est pas décrit.

Pour avoir des comptes de démonstration, sur une installation locale uniquement :

```bash
docker compose exec -e ALLOW_DEMO_SEED=true backend node src/config/init-db.js
```

Le script crée `admin@alerte.cd`, `hopital@alerte.cd` (organisation), `citoyen@alerte.cd` et
`secouriste@alerte.cd`, tous avec le mot de passe `password123`. Sans `ALLOW_DEMO_SEED`, il
refuse de tourner, car `.env.example` met `NODE_ENV=production`. Ne le lancez jamais sur un
serveur accessible depuis Internet.

Les espaces web sont de simples pages : ouvrez `admin-web/index.html`,
`organisation-web/index.html` ou `suppression-web/index.html` dans le navigateur. Si
`BACKEND_PORT` n'est pas 3000, ajoutez le port à l'adresse, par exemple `index.html?port=3005`.

## Mettre en production

Activez l’[API Firebase Cloud Messaging HTTP v1](https://firebase.google.com/docs/cloud-messaging/send/v1-api)
dans le projet des applications. Fournissez au serveur un compte de service autorisé à
envoyer des messages dans ce projet. Indiquez dans le fichier local `.env` le chemin
absolu `FCM_SECRET_FILE` vers son JSON, hors dépôt et lisible par l’UID 1000 du backend.
Par défaut, Compose utilise `./secrets/firebase.json`. Le montage en lecture seule
est obligatoire en production. Un fichier absent ou invalide bloque le démarrage.
Le serveur lancé sans Compose en production lit le chemin dans `FCM_CREDENTIALS`.
Ne copiez jamais cette clé dans une application, une image Docker ou Git.

Le même compte Firebase prévient les téléphones Android des secouristes et des citoyens
(`PUT /api/telephones`). Pour les iPhone, renseignez les réglages `APNS_*` décrits dans
`.env.example`. Sans eux, le serveur démarre et l'indique dans son journal. Compose ne
transmet pas encore ces réglages au conteneur : ajoutez-les avec la clé `.p8` montée en secret.

Sur Android, une alerte urgente (`URGENTS` dans `telephoneService.js`) part en message de
données, que l'application affiche elle-même comme une alarme : Android baisse puis coupe
le son des autres notifications quand elles sont rapprochées. Une proposition annulée ou expirée
est remplacée sans bruit (`REMPLACEMENTS`) ; un SOS annulé après l'acceptation sonne.

En développement, Compose seul utilise `FCM_MODE=local` et laisse les envois FCM en
attente en l’absence de compte. Isolez les bases locales de la production pour éviter
de diffuser des fiches de test.

Renseignez `SMTP_URL` et `EMAIL_EXPEDITEUR` dans `.env` pour envoyer les codes de mot de
passe oublié et de vérification d'adresse. Sans eux, la mise en production s'arrête. Le
domaine de l'expéditeur doit autoriser votre service d'envoi (SPF et DKIM), sinon les
messages arrivent dans les indésirables.

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml up -d --build
```

Il faut un nom de domaine qui pointe vers le serveur (`DOMAINE` dans `.env`) et les ports
80 et 443 ouverts. La base est sauvegardée chaque jour ; copiez régulièrement ces
sauvegardes hors du serveur.

Sur une installation neuve, créez ensuite le premier compte administrateur :

```bash
docker compose -f docker-compose.yml -f docker-compose.prod.yml exec backend \
  node src/config/creer-admin.js admin@exemple.cd +243970000000
```

La commande demande le mot de passe deux fois, sans l'afficher (8 caractères au moins). Elle
refuse de tourner s'il existe déjà un administrateur.

Avant toute mise en service réelle, lisez [l'audit de sécurité](https://github.com/davidfabkj12/alerte-geo-citoyen/blob/master/AUDIT.md)
et son suivi.

## Données personnelles

- Un citoyen supprime lui-même son compte (`POST /api/auth/suppression`), sauf pendant un SOS.
  Restent, sans lien avec lui, le type, les heures et la zone (environ 1 km) de ses SOS, et les
  rapports des secouristes, qui peuvent citer un nom.
- Le secouriste ne voit plus le nom, le numéro ni le lieu exact d'une victime 24 heures après la
  fin de l'intervention (`utils/victime.js`). L'administrateur les voit encore.
- Un rapport envoyé ne se réécrit plus une fois l'intervention terminée. Il se complète par des
  ajouts datés (`rapports_ajouts`).

## Tests

```bash
./verifier.sh
```

Le script reproduit la CI : il vérifie les fichiers Compose, construit l'image, lance une
base PostGIS jetable, puis exécute `npm audit` et les 165 tests du serveur.

## État du projet

Le système est né d'un mémoire de licence en génie logiciel (Université Nouveaux Horizons,
Lubumbashi, 2026), puis a été durci pour un vrai déploiement : audit de sécurité, HTTPS,
comptes MQTT personnels, SOS hors ligne.

C'est encore un **prototype**. Il n'est déployé nulle part et n'a pas de financement. Je le
publie pour qu'il puisse servir à d'autres : services d'urgence, ONG, municipalités ou
développeurs qui voudraient le reprendre, l'adapter à leur ville ou le tester sur le
terrain.

Ce qui manque pour un premier pilote : un hébergement, des partenaires de secours, les vrais
numéros d'urgence de la ville et des essais sur réseau mobile.

## Contribuer

Les signalements de bugs et les propositions sont bienvenus dans les *issues*. Pour une
faille de sécurité, suivez [SECURITY.md](SECURITY.md) et ne la publiez pas.

Toute route ajoutée, modifiée ou retirée doit être reportée dans
`alerte-geo/backend/docs/openapi.json` : le test `tests/unit/openapi.test.js` échoue sinon.

## Note sur la méthode et les outils d'IA

J'ai conçu ce système, choisi son architecture et mené les mesures, y compris sur deux vrais
téléphones.

Par honnêteté scientifique, je précise l'aide reçue d'outils d'IA pour ce dépôt et pour les
deux applications :

- **Outils :** Claude Code (Anthropic) et Codex (OpenAI).
- **Usages :** écrire une partie du code, des tests et de la documentation, chercher des
  défauts, lancer des essais sur émulateur avec des comptes fictifs, rédiger des messages de
  commit et des descriptions de PR.
- **Responsabilité :** je décide des changements, je fusionne moi-même les PR et je réponds
  de l'ensemble, erreurs comprises.
- **Traçabilité :** les commits ne signalent pas un par un l'aide reçue. Cette note vaut donc
  pour tout le dépôt.

Un essai sur émulateur, lancé par moi ou par un outil, ne remplace pas une mesure sur de vrais
téléphones ou sur le terrain.

## Licence

[GNU AGPL v3](LICENSE). Vous pouvez utiliser, modifier et redistribuer ce code. Si vous
proposez une version modifiée comme service en ligne, vous devez publier vos modifications
sous la même licence.

Les noms « Alerte Géo » et « Lushisure » et le logo ne sont pas couverts par la licence :
une version modifiée doit porter un autre nom.

© 2026 David Fabrizi
