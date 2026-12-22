# Vérifier les portails Lushisure

Utiliser une base locale de test et des comptes fictifs. Les étapes de démarrage, la création du compte administrateur et les adresses des deux pages sont dans le [guide de lancement](README.md#lancer-le-projet-en-local). Ouvrir les deux portails dans un navigateur récent. Pour un test isolé de la carte, distinguer les données fournies par l’API des tuiles fournies par OpenStreetMap.

## Inscription et validation

1. Dans le portail organisation, ouvrir « Inscrire mon organisation » au clavier. Créer un compte de test avec un domaine couvert. Vérifier que la demande est en attente.
2. Essayer ce compte dans le portail administrateur. Le tableau de bord doit rester inaccessible.
3. Se connecter comme administrateur. Ouvrir Organisations, puis Examiner. Choisir Refuser et appuyer sur Échap. Seule la demande de motif se ferme. Approuver ensuite la demande.
4. Dans le portail organisation, se connecter avec Entrée. Ouvrir Mon organisation et vérifier la validation. Déposer une petite image PNG fictive.
5. Dans le portail administrateur, filtrer les organisations validées, ouvrir la fiche et visualiser le fichier. Fermer son onglet, puis la fiche.
6. Se déconnecter. Vérifier que le champ du mot de passe est vide. Après reconnexion, le tableau de bord doit être actif.

## Gestion des secouristes

1. Créer un secouriste fictif nommé `Aline D'Essai`. Fermer la fenêtre des identifiants sans conserver le mot de passe dans les captures.
2. Ouvrir Suivi avec Entrée. Vérifier le nom complet. Ajouter un horaire, vérifier le jour et les heures, puis le retirer.
3. Appuyer sur Échap. Le focus doit revenir à Suivi. Désactiver puis réactiver le compte et vérifier le badge à chaque changement.
4. Choisir Supprimer, vérifier le nom affiché et annuler. Le suivi doit rester accessible.

## Affichage et alertes

- Tester les largeurs de 320, 390, 768, 1024 et 1366 pixels. Les vues principales doivent rester dans la largeur disponible. Un tableau large peut défiler dans son cadre.
- Utiliser Tab puis Entrée pour changer de vue. Vérifier l’indicateur de page active et le retour du focus après fermeture des fenêtres.
- Dans le portail organisation, les domaines (inscription, Mon organisation), le badge de validation et le type d’incident du suivi d’un secouriste s’affichent en libellés (« Médical », « En attente »), jamais en code (« medical », « en_attente »).
- Sur une alerte de test dont la prise en charge suit la création de 95 minutes, vérifier que la liste et la fiche affichent toutes deux « 1 h 35 min ». Sans prise en charge, la valeur attendue est « N/D ».

## Disparitions

1. Ouvrir les deux portails avec une base isolée. Dans « Villes et accès », créer une ville fictive avec un rayon, un centre et un numéro de test. La sélectionner de nouveau et modifier son rayon. Affecter une organisation vérifiée et cocher son droit de validation.
2. Dans son portail, ouvrir « Disparitions », activer les alertes et autoriser les notifications si disponibles. Garder la page ouverte. Déclarer via l’API une fiche fictive adulte et une mineure dans cette ville. Vérifier le compteur au prochain passage de la veille (20 secondes), les filtres, les statuts et l’absence de données personnelles dans la notification.
3. Examiner une fiche au clavier. Vérifier que le portrait est disponible, que la validation exige une confirmation et que le refus ou le retrait exige un motif. Valider la fiche adulte, vérifier le nouvel état côté admin, puis prolonger et clôturer. Examiner la fiche mineure et retirer sa diffusion.
4. Ouvrir une autre fiche. Révoquer l’accès depuis l’administration. Actualiser dans le portail organisation. Le détail et la liste doivent disparaître. Réessayer après réhabilitation et après une coupure réseau. Contrôler à 390 px et au clavier.
