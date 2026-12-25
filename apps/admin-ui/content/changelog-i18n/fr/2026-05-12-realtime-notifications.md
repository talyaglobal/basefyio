---
date: 2026-05-12
slug: realtime-notifications
title: Les notifications arrivent désormais en temps réel
kind: feature
version: v1.0.2
summary: Nouveau retour, commentaire ou changement de statut ? Vous êtes prévenu instantanément.
---

Auparavant, quand un utilisateur envoyait un retour, il fallait actualiser la page ou attendre quelques secondes pour le voir.

C’est fini. Dès qu’il se passe quelque chose, la cloche de notification sonne, sans attente.

## Quels événements déclenchent des notifications en temps réel ?

- **Nouveau retour reçu** : transmis instantanément aux administrateurs.
- **Changement de statut d’un retour** : visible par l’auteur du retour et les administrateurs.
- **Nouveau commentaire** : un aperçu du commentaire apparaît dans la notification.

## À quelle vitesse ?

Auparavant, le délai moyen était de 15 secondes. Il est maintenant inférieur à 1 seconde. Du vrai temps réel.

## Et en cas de problème ?

Si vous devez désactiver les notifications en temps réel, une variable d’environnement suffit, sans redéployer l’application. Une fois désactivées, les notifications n’arrivent plus, mais l’application continue de fonctionner normalement : vous verrez simplement les changements en actualisant la page.
