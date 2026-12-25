---
date: 2026-06-14
slug: live-everywhere-and-feedback
title: "Mises à jour en direct partout, commentaires de retour modifiables et connexion CLI plus claire"
kind: feature
version: v2.6.0
summary: Tout le tableau de bord se met désormais à jour en temps réel sans rechargement manuel, les commentaires et réponses des retours peuvent être modifiés ou supprimés, et la page de connexion de la CLI basefyio a été redessinée.
---

## Des mises à jour en direct dans tout le tableau de bord

Le temps réel ne concerne plus seulement la grille de données. Chaque écran de projet s’actualise maintenant dès qu’un changement survient, dans tout onglet ouvert et sur tout appareil :

- **Tables** : les lignes et la liste des tables se mettent à jour lors des insertions, mises à jour, suppressions et changements de schéma
- **Stockage** : les buckets et les listes de fichiers se mettent à jour lors des envois, suppressions et changements de buckets
- **Authentification** : la liste des utilisateurs se met à jour quand ils sont créés, modifiés ou retirés
- **Sauvegarde et export** : les sauvegardes cloud apparaissent dès qu’elles sont terminées
- **Retours** : les nouveaux commentaires, modifications, changements de statut et suppressions s’affichent instantanément

Ouvrez deux onglets, modifiez quelque chose dans l’un et regardez l’autre suivre, sans bouton d’actualisation.

## Modifiez et supprimez les commentaires de retour

Les commentaires et les réponses peuvent désormais être **modifiés** et **supprimés** :

- Les auteurs peuvent modifier leurs propres commentaires (une mention « modifié » s’affiche) et les supprimer
- La suppression d’un commentaire conserve ses réponses : le fil reste intact
- Chaque modification et suppression est consignée dans l’historique d’activité du retour

## Une connexion CLI plus claire

Après `basefyio login`, la page de confirmation dans le navigateur a été redessinée et affiche les détails de votre machine, de la CLI, de Node et de la plateforme. Le compte à rebours de fermeture automatique, source de confusion, a disparu : la page indique simplement que vous pouvez fermer l’onglet sans risque.

## Correctifs de fiabilité

- **L’export et la restauration** d’un projet ne cassent plus son authentification : les projets restaurés conservent des connexions fonctionnelles et les exports s’achèvent de façon fiable
- La restauration réussit du premier coup, sans avertissement « existe déjà » trompeur
