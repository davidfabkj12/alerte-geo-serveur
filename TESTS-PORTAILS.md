# Vérifier les portails Lushisure

Utiliser une base locale de test et des comptes fictifs. Les étapes de démarrage, la création du compte administrateur et les adresses des deux pages sont dans le [guide de lancement](README.md#lancer-le-projet-en-local). Ouvrir les deux portails dans un navigateur récent. Pour un test isolé de la carte, distinguer les données fournies par l’API des tuiles fournies par OpenStreetMap.

## Inscription et validation

1. Dans le portail organisation, ouvrir « Inscrire mon organisation » au clavier. Créer un compte de test avec un domaine couvert. Vérifier que la demande est en attente.
2. Essayer ce compte dans le portail administrateur. Le tableau de bord doit rester inaccessible.
3. Se connecter comme administrateur. Ouvrir Organisations, puis Examiner. Choisir Refuser et appuyer sur Échap. Seule la demande de motif se ferme. Valider ensuite la demande.
4. Dans le portail organisation, se connecter avec Entrée. Ouvrir Mon organisation et vérifier la validation. Déposer une petite image PNG fictive.
5. Dans le portail administrateur, filtrer les organisations validées, ouvrir la fiche et visualiser le fichier. Fermer son onglet, puis la fiche.
6. Se déconnecter. Vérifier que le champ du mot de passe est vide. Après reconnexion, le tableau de bord doit être actif.

## Mot de passe oublié

Le serveur doit pouvoir envoyer des e-mails (`SMTP_URL`), par exemple vers une boîte de test locale.

1. Dans le portail organisation, ouvrir « Mot de passe oublié ? ». L’adresse déjà saisie est reprise. Demander un code pour un compte fictif, puis pour une adresse inconnue : le message est le même.
2. Entrer un mauvais code. Le refus s’affiche et la saisie reste en place. Entrer le bon code et un nouveau mot de passe. Le portail revient à la connexion avec l’adresse remplie.
3. Se connecter avec le nouveau mot de passe. Un portail resté ouvert dans un autre navigateur doit revenir à la connexion à l’action suivante.

## Gestion des secouristes

1. Créer un secouriste fictif nommé `Aline D'Essai`. Fermer la fenêtre des identifiants sans conserver le mot de passe dans les captures.
2. Ouvrir Suivi avec Entrée. Le profil s'affiche à côté de la liste (à sa place sur un écran étroit) et son titre reçoit le focus. Vérifier le nom complet. Ajouter deux créneaux, dont un le dimanche : la semaine commence le lundi. Les retirer.
3. Désactiver puis réactiver le compte et vérifier le badge à chaque changement. Appuyer sur Échap. Le profil se ferme et le focus revient à Suivi.
4. Rouvrir le profil, choisir Supprimer, vérifier le nom affiché et annuler. Le profil doit rester ouvert.

## Affichage et alertes

Les styles et les fonctions communs aux deux portails sont dans `portails/lushisure.css` et `portails/commun.js`. Après une modification de ces fichiers, contrôler les deux portails.

- Tester les largeurs de 320, 390, 768, 1024 et 1366 pixels. Les vues principales doivent rester dans la largeur disponible. Un tableau large peut défiler dans son cadre.
- Utiliser Tab puis Entrée pour changer de vue. Vérifier l’indicateur de page active et le retour du focus après fermeture des fenêtres.
- Dans le portail organisation, les domaines (inscription, Mon organisation), le badge de validation et le type d’incident du suivi d’un secouriste s’affichent en libellés (« Médical », « En attente »), jamais en code (« medical », « en_attente »). Même contrôle sur les domaines dans le portail administrateur.
- Sur une alerte de test dont la prise en charge suit la création de 95 minutes, vérifier que la liste et la fiche affichent toutes deux « 1 h 35 min ». Sans prise en charge, la valeur attendue est « Pas encore » pour une alerte en attente, « Aucune » pour les autres. La liste n'affiche pas de coordonnées : « Voir sur la carte », dans la fiche, situe l'alerte.
- Sur le tableau de bord, le graphique couvre 30 jours, y compris les jours sans alerte. « En attente » ouvre la liste des alertes filtrée.

## Disparitions

1. Ouvrir les deux portails avec une base isolée. Dans « Villes et accès », créer une ville fictive avec un rayon, un centre et un numéro de test. La sélectionner de nouveau et modifier son rayon. Affecter une organisation vérifiée et cocher son droit de validation.
2. Dans son portail, ouvrir « Disparitions », activer les alertes et autoriser les notifications si disponibles. Garder la page ouverte. Déclarer via l’API une fiche fictive adulte et une mineure dans cette ville. Vérifier le compteur au prochain passage de la veille (20 secondes), les filtres, les statuts et l’absence de données personnelles dans la notification.
3. Examiner une fiche au clavier. Vérifier que le portrait est disponible, que la validation exige une confirmation et que le refus ou le retrait exige un motif. Valider la fiche adulte, vérifier le nouvel état côté admin, puis prolonger et clôturer. Examiner la fiche mineure et retirer sa diffusion.
4. Ouvrir une autre fiche. Révoquer l’accès depuis l’administration. Actualiser dans le portail organisation. Le détail et la liste doivent disparaître. Réessayer après réhabilitation et après une coupure réseau. Contrôler à 390 px et au clavier.

## Page de suppression d'un compte

Ouvrir `suppression-web/index.html` avec un compte citoyen fictif. En production, l'adresse est `https://DOMAINE/supprimer-mon-compte/`.

1. Se tromper de mot de passe, puis essayer un compte secouriste. Chaque refus s'explique sous les champs et rien n'est supprimé.
2. Se connecter avec le compte citoyen. Vérifier le nom affiché, puis choisir « Garder mon compte ». Le compte doit encore ouvrir l'application et le champ du mot de passe doit être vide.
3. Lancer un SOS fictif depuis l'application, puis demander la suppression : elle est refusée jusqu'à la fin de l'intervention.
4. Couper le réseau, confirmer la suppression, puis rétablir le réseau. La page dit que rien n'est confirmé, redemande seule, puis annonce la suppression.
5. Passer par « Mot de passe oublié » avec un autre compte fictif, à 320 pixels de large et au clavier.
