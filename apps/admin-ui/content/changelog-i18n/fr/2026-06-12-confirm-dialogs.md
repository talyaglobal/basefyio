---
date: 2026-06-12
slug: in-app-confirm-dialogs
title: "Des boîtes de confirmation soignées dans tout le tableau de bord"
kind: improvement
version: v2.4.1
summary: Les fenêtres confirm() natives du navigateur ont disparu. Chaque action destructive (suppression de buckets, lignes, documents, projets, requêtes enregistrées, utilisateurs) demande désormais confirmation dans une boîte intégrée à l’application, assortie à votre thème.
---

## Des confirmations intégrées partout

Toutes les actions destructives du tableau de bord utilisent désormais une boîte de confirmation cohérente, adaptée au thème, à la place de la fenêtre native du navigateur :

- **Stockage** : suppression de buckets et de fichiers
- **Éditeur de tables** : suppression de lignes, de tables, nettoyage des doublons
- **Collections** : suppression de documents et de collections
- **Éditeur de requêtes** : suppression de requêtes enregistrées
- **Authentification** : retrait d’utilisateurs d’un projet
- **Projets** : mise à la corbeille, restauration et suppression définitive
- **Équipe** : retrait de membres, annulation d’invitations, déconnexion d’intégrations
- **Administration et retours** : actions de modération

Les confirmations destructives se distinguent visuellement (accent rouge), se ferment au clavier et s’affichent correctement en mode sombre : fini les fenêtres au style du système qui interrompent le travail.
