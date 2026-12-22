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
une clôture ou une expiration après diffusion déclenche `retiree`.
Un adulte refusé avant diffusion reste silencieux.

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
