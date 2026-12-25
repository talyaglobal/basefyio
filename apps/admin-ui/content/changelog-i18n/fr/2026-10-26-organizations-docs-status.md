---
date: 2026-10-26
slug: organizations-docs-status
title: Organisations, un site de documentation dédié et une page d’état avec historique mensuel
kind: feature
version: v2.9.1
summary: Les équipes deviennent des organisations avec leurs propres pages et des autorisations par rôle, la documentation passe sur docs.basefyio.com, et status.basefyio.com montre chaque composant avec ses contrôles, un relevé mois par mois et des e-mails d’incident auxquels vous pouvez vous abonner.
---

## Organisations

Votre équipe est désormais une **organisation** : elle a une adresse publique sous `/dashboard/org/…`, un type (entreprise, startup, agence, enseignement, association, open source, personnel), une description, un site web et un logo, ainsi que ses propres pages Vue d’ensemble, Projets, Membres, Facturation et Paramètres. Les anciens liens Équipe et Facturation fonctionnent toujours et redirigent vers ces pages. Les administrateurs et les membres reçoivent des **autorisations par rôle** (créer, supprimer, restaurer et déplacer des projets ; inviter et retirer des membres ; intégrations ; facturation ; réinitialiser le mot de passe de la base de données) que le propriétaire définit sur la page Membres. **Tout membre peut réactiver un projet désactivé**, et plus seulement son créateur.

## Documentation

La documentation se trouve désormais sur **https://docs.basefyio.com** avec les mêmes guides (Data Engine, Connexion, Temps réel, Authentification, Stockage, API, SDK, CLI, Sécurité et RLS, auto-hébergement). Chaque ancienne adresse `basefyio.com/docs/…` redirige de façon permanente, et le menu Docs du tableau de bord pointe vers le nouveau site.

## Page d’état

**https://status.basefyio.com** est maintenant la page d’état elle-même. Elle montre les six composants sondés (API, tableau de bord, authentification, point d’accès de la base de données, stockage, temps réel) avec ce que chaque contrôle vérifie, un carré par jour à survoler, la disponibilité du mois face à son objectif et un navigateur de mois : chaque mois est enregistré à sa fin et reste consultable. Le provisionnement des projets, les sauvegardes, la facturation, le site web et la distribution des e-mails apparaissent aussi, avec l’état qu’un incident ouvert leur attribue. **S’abonner aux mises à jour** vous envoie un e-mail quand un incident s’ouvre, évolue ou se résout (confirmez d’abord l’adresse ; chaque e-mail contient un lien de désabonnement), et **Signaler un problème** contacte directement l’assistance. Votre page de facturation affiche la disponibilité du mois des indicateurs couverts.

## Aussi

- Les réponses de l’API portent désormais les en-têtes `RateLimit-Limit`, `RateLimit-Remaining` et `RateLimit-Reset` pour que les clients puissent réguler leur rythme ; les limites sont observées, pas encore appliquées.
- Les rôles de base de données en lecture seule qui manquaient sur les projets créés après le 2026-10-20 ont été rétablis automatiquement.
- La version de la plateforme est indiquée par `GET /api/health` et affichée en bas de la barre latérale du tableau de bord.
