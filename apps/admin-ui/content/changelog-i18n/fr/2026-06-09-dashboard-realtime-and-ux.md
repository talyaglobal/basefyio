---
date: 2026-06-09
slug: dashboard-realtime-and-ux
title: "Tableau de bord en temps réel, refonte de l’éditeur de tables et améliorations de l’expérience"
kind: improvement
version: v2.1.0
summary: Toutes les pages du tableau de bord se mettent désormais à jour en temps réel, sans rechargement. L’éditeur de tables a une mise en page plus claire avec plus de place pour les données. S’y ajoutent des notifications de changelog, des fenêtres d’import plus intelligentes et des correctifs de confort.
---

## Le temps réel partout

Tout le tableau de bord reflète désormais les changements instantanément, sans recharger la page.

- Les **dossiers et tags** sont maintenant diffusés par des événements en temps réel. Créer, renommer ou supprimer un dossier ou un tag est immédiatement visible par tous les membres de l’équipe.
- Le **tableau de bord principal** actualise automatiquement le nombre de projets, les listes de membres et les statistiques dès qu’une activité d’équipe a lieu.
- La **facturation, les paramètres d’équipe et toutes les autres pages** restent synchronisés grâce au système d’événements en temps réel partagé.

---

## Refonte de l’éditeur de tables

L’éditeur de tables a été réorganisé pour agrandir la zone de données :

- Le titre autonome « Éditeur de tables » a été retiré pour regagner de la hauteur.
- Les boutons d’action (Importer des données, Nettoyer les lignes en double, Nouvelle table) sont désormais intégrés à la barre d’onglets, de façon compacte à côté des onglets de tables ouverts.
- La grille de données est maintenant plus haute et plus mise en valeur.

---

## Notification du changelog

Une nouvelle fenêtre « Quoi de neuf » apparaît en bas à droite de toute page du tableau de bord quand une nouvelle entrée de changelog est publiée.

- Cliquez sur la fenêtre pour lire l’entrée complète.
- Fermez-la avec le bouton X et elle ne réapparaîtra pas pour cette entrée.
- La fenêtre se masque automatiquement pendant un import pour éviter tout chevauchement.

---

## Stabilité de la fenêtre d’import

La fenêtre d’import Supabase ne peut plus être fermée par accident pendant un import actif :

- Cliquer en dehors de la fenêtre ou appuyer sur Échap pendant l’import ne la ferme plus.
- Le bouton de réduction (−) reste disponible pour mettre volontairement l’import en arrière-plan.

---

## Collections NoSQL

basefyio comprend désormais une base de documents NoSQL complète construite sur le JSONB de PostgreSQL, sans base de données externe.

- **Éditeur de collections** : une nouvelle interface dédiée dans chaque projet permet de créer des collections, d’insérer des documents JSON, de les interroger avec des filtres et de gérer les index, le tout depuis le tableau de bord.
- **Opérations CRUD** : insertion d’un ou de plusieurs documents, mise à jour partielle (fusion) ou remplacement complet, suppression par ID ou par filtre.
- **Interrogation** : filtrez les documents avec une syntaxe JSON (par exemple `{"status":"active"}`), triez sur n’importe quel champ, ne renvoyez que certains champs et paginez les résultats.
- **Gestion des index** : créez des index sur les champs des documents directement depuis l’interface pour des requêtes plus rapides.
- **API REST publique** : chaque opération sur les collections est disponible via l’API REST publique à `/rest/v1/collections/...`, avec authentification par clé d’API et prise en charge de la sécurité au niveau des lignes.
- **Journal d’activité** : toutes les opérations sur les collections (création, suppression, insertion, mise à jour, effacement) sont consignées dans le flux d’activité du projet.

---

## Autres améliorations

- **Protection de l’équipe par défaut** : votre équipe personnelle (par défaut) ne peut plus être supprimée depuis l’interface. Le renommage reste possible.
- **Raccourci de confirmation de suppression** : cliquer sur le nom du projet en gras dans la boîte de confirmation remplit désormais automatiquement le champ au lieu de copier dans le presse-papiers.
- **Compteur de la corbeille** : la section Corbeille de la barre latérale affiche toujours le nombre d’éléments, même vide.
- **Corbeille de toutes les équipes** : la consultation des projets supprimés fonctionne désormais correctement quand « Toutes les équipes » est sélectionné.
