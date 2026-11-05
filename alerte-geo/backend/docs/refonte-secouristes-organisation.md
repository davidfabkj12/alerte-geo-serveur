# Refonte secouristes : modèle « maison mère » (organisations)

> Statut : conception validée le 2026-06-04. Implémentation par phases.

## Problème

Le champ `secouristes.organisation` est un simple `VARCHAR(200)` (texte libre) :
il n'existe aucune entité « organisation », aucune responsabilité, aucune gestion.
Le secouriste s'auto-inscrit puis l'admin le certifie individuellement sur pièces,
ce qui est peu réaliste et peu scalable.

## Cible

Une **organisation / maison mère** (hôpital, caserne…) s'inscrit → l'admin l'approuve
→ elle dispose d'un **portail web** où elle gère (CRUD) ses secouristes ; le système
**génère automatiquement** leurs identifiants. La confiance vient de l'organisation
vérifiée, qui répond de ses agents.

## Décisions actées

1. Secouristes créés **uniquement via une organisation** (fin de l'auto-inscription).
2. Organisations **multi-domaine** (`medical/securite/incendie/…`) + **dispatch par
   domaine** (le type d'incident matche le domaine de l'organisation).
3. **Portail organisation séparé** (nouveau front, distinct de `admin-web`).
4. Méthode : **conception d'abord**, puis implémentation par phases.

## Modèle de données

- `role_enum` += `organisation`.
- Table **`organisations`** (profil lié à un `utilisateur` role=organisation, comme
  `citoyens`/`secouristes`) : `utilisateur_id`, `nom` (raison sociale),
  `type` (`etatique|prive`), `domaines type_incident_enum[]`, `adresse`, `position`,
  `statut_verification` (`en_attente|verifie|rejete`), `verifie_par/at`, `motif_rejet`.
- Table **`secouristes`** : `+organisation_id` FK **NOT NULL** ; suppression du texte
  libre `organisation` et de la vérification individuelle (confiance via l'org) ;
  conserve `statut` (dispo) + un `actif` géré par l'org.
- **`documents_secouriste` → `documents_organisation`** : pièces de la structure
  (licence/agrément) pour la vérif admin.

## Chaîne de confiance

`admin` vérifie l'**organisation** → l'organisation gère/répond de ses secouristes.
Suspendre une org (`utilisateurs.actif=false`) rend tous ses secouristes
non-dispatchables (cascade logique).

## Endpoints

- **Public** : `POST /api/organisations/register` (+ licence en option) → org `en_attente`.
- **Admin** : `GET /api/organisations?statut=…`, `PATCH /api/organisations/:id/verifier
  {decision: verifie|rejete, motif?}`, suspension via le compte.
- **Organisation** (role=organisation, scoppé à *ses* secouristes) :
  `GET/POST/PATCH/DELETE /api/organisation/secouristes`. La création génère un mot de
  passe renvoyé **une seule fois**.
- **Secouriste** : login avec identifiants fournis par l'org, MAJ position/statut.
  Plus d'auto-inscription.

## Dispatch multi-domaine

`trouverSecouristePlusProche` ajoute `JOIN organisations o` :
`o.statut_verification='verifie' AND <org active> AND s.actif AND s.statut='en_service'
AND s.position IS NOT NULL AND $type_incident = ANY(o.domaines)`.
À trancher : mapping `accident`/`autre`.

## Provisioning des identifiants

Mot de passe aléatoire généré, hashé bcrypt, renvoyé **en clair une fois** dans la
réponse de création (l'org le communique, pas d'email/SMS). `reset-mdp` pour régénérer.

## Migration `003_organisations.sql` (idempotente)

1. `ALTER TYPE role_enum ADD VALUE IF NOT EXISTS 'organisation'`.
2. `CREATE TABLE organisations`, `documents_organisation`.
3. `ALTER secouristes ADD organisation_id` (nullable) → backfill (org démo) → `NOT NULL`
   → `DROP COLUMN organisation`, vérif individuelle.
4. Seed : hôpital démo vérifié (`domaines={medical}`) + son compte, rattacher
   `secouriste@alerte.cd`.

## Impacts

- **Tests backend** : adapter les seeds (org démo vérifiée medical) ; ajouter tests org.
- **App citoyen** : quasi nul (option : afficher le nom de l'org dans la notif).
- **App secouriste** (à construire) : login seulement.
- **Portail org** (nouveau front) : login, CRUD secouristes, statut de vérif.

## Découpage en phases

1. **Schéma + migration + rôle + register org + approbation admin.**  ← *en cours*
2. CRUD secouristes par l'org + provisioning + suppression de l'auto-inscription secouriste.
3. Dispatch par domaine + MAJ seeds/tests.
4. Portail organisation (front séparé).
5. (option) App citoyen : nom de l'org dans la notif.

## Questions ouvertes (mineures)

- Mapping `accident`/`autre` au dispatch.
- Email secouriste fourni par l'org vs auto-généré.
- `type etatique/prive` au niveau organisation uniquement (proposé : oui).