---
date: 2026-06-30
slug: app-builder-flows-migrations
title: "App Builder, Flux, migrations de schéma et identifiants chiffrés"
kind: feature
version: v2.8.0
summary: "Transformez une feuille de calcul en vraies tables de base de données avec le nouvel App Builder, automatisez le travail avec les Flux, faites évoluer votre schéma par des migrations planifiées et soyez tranquille : les identifiants de base de données des projets sont désormais chiffrés au repos."
---

## App Builder : de la feuille de calcul au vrai backend

Le nouvel **App Builder** (barre latérale gauche) transforme un fichier Excel/CSV en un modèle de données fonctionnel :

- Importez une feuille de calcul : les onglets sont analysés et deviennent des tables avec des types de colonnes déduits.
- Un domaine (CRM, inventaire, commandes, RH…) est détecté, et un jeu de rôles et une navigation par défaut sont proposés.
- Vérifiez et **approuvez** le modèle, puis **générez** de vraies tables relationnelles (avec sécurité au niveau des lignes et droits) dans n’importe quel projet : elles apparaissent aussitôt dans les vues **Données** du projet.

## Flux : automatisation sur une file

Chaque projet dispose désormais d’un onglet **Flux** : définissez un déclencheur (manuel, webhook, planification) et une liste ordonnée d’actions (`log`, requête sortante `http.request`) exécutées de façon asynchrone par un worker en arrière-plan, avec un historique complet des exécutions. Les requêtes sortantes sont protégées contre le SSRF.

## Migrations de schéma

Vous avez changé votre modèle de données ? **Synchronisez depuis Excel**, puis **planifiez** une migration : basefyio compare le schéma généré au nouveau, classe chaque changement comme sûr / à vérifier / destructif, et l’**applique** dans une transaction (les changements destructifs exigent une confirmation explicite).

## Sécurité

- **Les identifiants de base de données des projets sont désormais chiffrés au repos** (AES-256-GCM) et déchiffrés de façon transparente à l’usage : rien ne change dans votre façon de vous connecter.
- L’exécution SQL réutilise maintenant une connexion mise en pool par projet et comporte une liste d’instructions interdites renforcée.
- Si votre session expire réellement, vous arrivez directement sur une page de connexion propre au lieu d’un écran bloqué.

## Droits liés à l’offre

Les offres peuvent maintenant réserver des fonctionnalités par projet, de sorte que la composition des offres et les limites sont appliquées de façon cohérente sur toute la plateforme.
