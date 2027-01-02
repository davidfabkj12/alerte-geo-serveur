# Notifications de disparition

Le citoyen s’abonne au sujet FCM `ville_<uuid>` de sa ville de profil.
Le secouriste en service dans le rayon de la ville utilise le sujet MQTT personnel
`notifications/secouriste/<uuid_utilisateur>` (QoS 1, sans rétention).
Le compte et son organisation vérifiée doivent être actifs. La dernière position
enregistrée sert au ciblage. Les deux transports portent les mêmes données.

```json
{"disparition_id":"00000000-0000-4000-8000-000000000001","evenement":"nouvelle"}
```

Une fiche de mineur déclenche immédiatement une synchronisation. La validation
d’un adulte ou d’un mineur déclenche aussi `nouvelle`. Un refus, un retrait,
une clôture ou une expiration après diffusion déclenche `retiree`. La clôture
peut venir d’un gestionnaire ou du déclarant, quand la personne est retrouvée.
Un adulte refusé, ou retrouvé, avant diffusion reste silencieux.

Les clients doivent synchroniser par identifiant et tolérer les doublons et le
désordre. Pour `nouvelle`, relire la fiche via l’API authentifiée avant affichage.
Pour `retiree` ou un accès perdu, effacer la fiche, sa photo et la notification.
Réconcilier avec la liste du serveur au retour en ligne, notamment si la ville,
la position ou le statut de service a changé. Le sujet ne donne aucun droit de lecture.

La migration 016 crée la file et son déclencheur. Seules les transitions après
installation alimentent la file. Chaque lot réserve jusqu’à 32 envois pendant
60 secondes. Le serveur réessaie après 30 secondes puis double le délai jusqu’à
64 minutes. Un accusé du transport ne prouve pas la réception sur un appareil.
Les messages FCM expirent après une heure chez le fournisseur. La file se surveille
sans consulter les fiches avec la requête suivante.

```sql
SELECT canal, count(*), max(essais), min(prochain_at)
FROM diffusion_disparitions GROUP BY canal;
```

Pour revenir en arrière, arrêter les écritures, vider la file par livraison,
arrêter le serveur puis appliquer `src/config/migrations/retour/016_diffusion_disparitions.sql`
avant de restaurer le code précédent. Le script refuse de perdre des envois.

## Expiration et conservation

Au démarrage puis dix secondes après chaque passage, le serveur traite au plus
100 échéances et 100 suppressions. Les verrous occupés sont ignorés jusqu’au
prochain passage. Les SOS et les envois suivent leurs propres minuteries.

À l’échéance de diffusion, prolongations comprises, le serveur clôt la fiche à
la date prévue, efface le numéro et la référence du portrait et programme le
retrait. Il supprime ensuite le fichier. Une fiche que personne n’examine est
close de la même façon sept jours après sa création. La ville ne l’a jamais vue,
aucun retrait n’est donc envoyé. Six mois calendaires après la clôture
(calcul en UTC), la fiche et les envois encore associés sont supprimés de la
base active. Les sauvegardes existantes suivent leur propre durée de rétention.

Au démarrage puis toutes les heures, le serveur recherche les portraits JPEG
nommés par le serveur dans le répertoire privé des disparitions. Il supprime
les fichiers sans référence datant de plus d’une heure afin de rattraper les
interruptions entre les écritures SQL et disque. Réserver ce répertoire à une
seule base. Lors d’une restauration, arrêter le backend jusqu’à ce que la base
et le volume correspondant soient tous deux restaurés.
