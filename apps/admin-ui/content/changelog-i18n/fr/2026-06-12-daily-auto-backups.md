---
date: 2026-06-12
slug: daily-auto-backups
title: "Sauvegardes automatiques quotidiennes conservées 7 jours"
kind: feature
version: v2.3.1
summary: Chaque projet actif est désormais sauvegardé automatiquement une fois par jour. Les sauvegardes des 7 derniers jours sont conservées ; les plus anciennes sont supprimées automatiquement pour que le stockage ne gonfle jamais.
---

## Sauvegardes quotidiennes automatiques

Chaque projet actif reçoit désormais une **sauvegarde quotidienne à 03:00 UTC**, sans aucune configuration :

- **Base de données** : dump SQL complet de la base de votre projet
- **Authentification** : configuration du realm et utilisateurs
- **Configuration du projet** : métadonnées et paramètres

Les fichiers du stockage ne sont pas dupliqués dans les sauvegardes : ils résident déjà dans le stockage objet, et la perte critique dont protège une sauvegarde est celle de la base de données.

## Conservation de 7 jours

Les sauvegardes automatiques sont conservées **7 jours**, puis supprimées automatiquement. Les exports manuels gardent leur durée de vie de 24 heures. Votre stockage reste borné : environ 7 sauvegardes par projet à tout moment.

## Restauration depuis le tableau de bord

Les sauvegardes automatiques apparaissent dans **Sauvegarde et export → Sauvegardes cloud** à côté des exports manuels, avec un badge **Auto**. La restauration fonctionne de la même façon :

- Restaurer **dans le projet existant** (écrasement), ou
- Restaurer **comme nouveau projet**

Chaque sauvegarde et chaque nettoyage est consigné dans le journal d’activité du projet.
