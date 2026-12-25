---
date: 2026-10-08
slug: project-costs
title: "Coûts par projet dans la facturation"
kind: feature
summary: La facturation détaille désormais la période en cours projet par projet (calcul, stockage de base de données, stockage de fichiers, trafic sortant et requêtes d’API), avec les totaux courants et prévisionnels.
---

## Voyez ce que coûte chaque projet

**Facturation → Coûts par projet** est une nouvelle section qui montre, pour la
période de facturation en cours, à quoi s’élève la consommation de chaque projet :

- **Calcul** : chaque projet est rangé dans un palier de calcul (Micro, Small,
  Medium, Large, XL) et facturé à l’heure active. Les projets sur une infrastructure
  partagée sont dimensionnés selon l’empreinte de leur base de données ; les projets en pause cessent
  d’accumuler du calcul.
- **Stockage de base de données et de fichiers** : au Go-mois, au prorata du temps pendant lequel
  le projet a existé dans la période.
- **Trafic sortant et requêtes d’API** : le trafic sortant est mesuré au Go ; les requêtes d’API sont
  comptées par million mais actuellement incluses dans le calcul (le tarif est nul).

Chaque projet se déplie en ses postes, et le pied de page montre les coûts **actuels**
et **prévisionnels** de la période, avec une barre de progression des jours restants.
**Afficher les tarifs de consommation** liste les tarifs exacts à l’heure, au Go et à la requête
derrière ces chiffres.

Les montants sont calculés aux tarifs de consommation standard. Les offres restent facturées à leur
prix mensuel fixe ; la ventilation montre comment la consommation qui sous-tend ce prix se
répartit entre vos projets.

### En coulisses

- La consommation est désormais mesurée **par projet** et plus seulement par équipe : les requêtes d’API et la
  bande passante sont attribuées au projet désigné par la requête, la taille de la base
  est mesurée toutes les six heures et le stockage de fichiers par projet lors du
  passage sur le stockage.
- Le compteur **Taille de la base de données** au niveau de l’équipe, sous Consommation, reflète désormais la taille réelle
  de vos bases au lieu de rester à zéro.
