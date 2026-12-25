---
date: 2026-06-02
slug: performance-and-observability
title: CLI plus rapide, provisionnement résilient et tableau de bord d’observabilité complet
kind: improvement
version: v1.2.1
summary: La CLI démarre quasi instantanément grâce au découpage du code, la création de realm Keycloak réessaie automatiquement, et le panneau d’administration comprend désormais Google Search Console, Google Analytics, les revenus Stripe et des rapports par e-mail configurables.
---

## Performance de la CLI

Chaque commande `bf` démarre désormais en moins de 80 ms grâce au chargement différé des modules et au découpage du code. Pendant `bf login`, le navigateur s’ouvre en parallèle des imports de modules, et la sortie s’affiche plus vite.

## Résilience de Keycloak

La création d’un projet vérifie maintenant l’état de Keycloak avant de provisionner les bases de données. En cas d’incident passager, la création du realm est retentée jusqu’à 3 fois avec un délai exponentiel. Les messages d’erreur indiquent désormais la vraie cause au lieu du générique « Failed to provision authentication realm ».

## Observabilité dans l’administration

Le panneau d’administration gagne quatre nouveaux onglets :

- **Search Console** : clics, impressions, CTR, position moyenne, principales requêtes et pages, répartition par appareil et par pays
- **Analytics (GA4)** : sessions, utilisateurs, pages vues, taux de rebond, durée moyenne, principales pages, sources de trafic, graphiques par appareil et par pays
- **Stripe** : revenus (nets, bruts, frais), MRR, abonnements actifs, paiements récents, factures avec liens PDF
- **Rapports par e-mail** : configurez des synthèses automatiques quotidiennes, hebdomadaires, mensuelles ou annuelles au contenu sélectionnable (utilisateurs, projets, équipes, Search Console, Analytics, Stripe)

## Tableau de bord

- Vue « Toutes les équipes » dans l’en-tête et sur toutes les pages
- Badges du nombre de projets par membre sur la page Équipe
- Cartes de statistiques en verre dépoli sur tous les tableaux de bord
