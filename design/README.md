# Revue des interfaces Lushisure

Ouvrir [la maquette](revue.html) dans un navigateur. Le fichier fonctionne hors ligne.
Choisir une étape du SOS, puis comparer les deux rôles. Les onglets web permettent
de changer de profil et de période sur des données fictives.

## Ce que l’on veut vérifier

| Écran observé | Difficulté | Proposition à tester |
|---|---|---|
| Citoyen | Le statut en 13 sp sous le bouton SOS peut passer inaperçu. | Après l’envoi, afficher en premier qui a reçu la demande. Séparer acceptation, départ et arrivée. |
| Secouriste | Une nouvelle proposition peut côtoyer le message « Aucune intervention en cours ». | Donner la priorité à la proposition. Réserver le message vide aux périodes sans mission ni proposition. |
| Organisation | Le suivi dans une fenêtre superposée mélange horaires et historique. | Garder le profil sélectionné visible et distinguer service, créneau et historique. |
| Administration | La répartition par incident est difficile à lire sur une capture étroite. | Montrer les nombres à côté des catégories et préciser la période. |

Les sélecteurs de période et de profil sont des propositions. Les écrans simplifiés
ne couvrent ni la déclaration de disparition, ni les formulaires, ni les erreurs.
Les actions sont des repères visuels. Le passage entre étapes ne décrit pas tous les
états internes du serveur.

## Avant intégration

Commencer par le statut du SOS. Faire expliquer à une personne qui a reçu la
demande et si un secouriste est parti. Répéter avec perte de réseau et réponse
tardive. Ne jamais déduire une acceptation du seul envoi. Conserver les confirmations,
le geste accessible, les possibilités d’annulation et les recours existants.
Vérifier ensuite sur Android avec TalkBack, grande police et utilisation à une main.
Sur le web, tester la navigation clavier et le zoom à 200 % avec des libellés longs.
