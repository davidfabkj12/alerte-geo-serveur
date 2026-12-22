# Retour manuel de la migration 015

La migration 015 prépare les données des disparitions. Elle ne crée aucune ville et ne déclenche aucun envoi. Les profils existants gardent une ville vide. Les organisations n’ont aucune habilitation par défaut. Le retrait de leur validation retire aussi leur habilitation.

## Vérification sur une base jetable

1. Partir du schéma 014 avec au moins un profil existant. Depuis la racine du backend, exécuter `node src/config/migrer.js`.
2. Vérifier que le profil est toujours présent et que sa colonne `ville_id` est nulle. Une seconde exécution doit conserver le même état.
3. Avec le module vide, exécuter le retour ci-dessous. Vérifier que le profil existe toujours, que la colonne a disparu et que la ligne 015 a été retirée de `schema_migrations`. Relancer le migrateur pour réappliquer la migration.
4. Sur une copie de test contenant au moins une ville, le retour doit échouer sans modifier la base.

## Retrait du module vide

Ce sous-dossier est ignoré par le migrateur. Sauvegarder la base et arrêter les écritures. Utiliser le client PostgreSQL connecté à la base visée, avec les variables de connexion habituelles de `psql`. Vérifier la cible avec `SELECT current_database();` avant de lancer cette commande depuis la racine du backend.

```sh
psql -X -v ON_ERROR_STOP=1 -f src/config/migrations/retour/015_disparitions.sql
```

Redémarrer avec la version du serveur antérieure à 015. Une version contenant la migration l’appliquerait de nouveau. Si des villes ou des fiches existent, le script refuse le retrait. Prévoir alors une reprise des données avant tout changement de schéma.
