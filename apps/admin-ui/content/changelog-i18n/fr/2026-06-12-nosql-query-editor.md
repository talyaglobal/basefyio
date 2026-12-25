---
date: 2026-06-12
slug: nosql-query-editor
title: "Éditeur de requêtes pour les projets NoSQL : requêtes JS et pipelines d’agrégation"
kind: feature
version: v2.3.0
summary: Les projets NoSQL disposent d’un éditeur de requêtes complet. Écrivez des requêtes JS façon SDK sur des entités et des collections, et exécutez des pipelines d’agrégation de type MongoDB sur les moteurs qui les prennent en charge, le tout depuis le tableau de bord.
---

## Mode requête JS

Les projets NoSQL affichent désormais un éditeur de **requêtes** à la place de l’éditeur SQL. Écrivez les requêtes exactement comme avec le SDK :

```js
collection('orders')
  .find({ status: 'paid', total: { $gte: 100 } })
  .sort({ _createdAt: -1 })
  .limit(50)
```

- Fonctionne sur les **entités du Data Engine** comme sur les **collections NoSQL** : l’éditeur résout la cible automatiquement
- Tous les opérateurs de filtre : `$eq $ne $gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike`, ainsi que `$and / $or / $not`
- Méthodes chaînables `.sort()`, `.limit()`, `.skip()`, `.select()`, `.count()`
- Les requêtes sont **analysées, jamais évaluées** : une grammaire fermée avec des erreurs précises à la ligne et à la colonne, sans exécution de code
- Éditeur à plusieurs onglets avec renommage, requêtes enregistrées, résultats en tableau ou en JSON, copie en Markdown/JSON et export Excel

## Mode agrégation

Sur les moteurs de données qui prennent en charge les pipelines, l’éditeur gagne un sélecteur de mode **Agrégation** :

```json
[
  { "$match": { "status": "active" } },
  { "$group": { "_id": "customer.city", "orders": { "$count": null }, "revenue": { "$sum": "total" } } },
  { "$sort": { "revenue": -1 } },
  { "$limit": 10 }
]
```

- Étapes : `$match $project $unwind $group $sort $limit $skip`
- Accumulateurs : `$count $sum $avg $min $max`
- Les pipelines sont validés côté serveur ; les étapes dangereuses (`$lookup`, `$out`, `$merge`, `$function`, `$where`) sont bloquées
- Chaque pipeline est automatiquement limité à votre projet : l’isolation entre clients est imposée côté serveur

Le sélecteur de mode apparaît automatiquement quand le moteur de données du projet signale la prise en charge des pipelines, sans configuration.

## Prise en charge du moteur MongoDB

Le Data Engine gagne un **fournisseur MongoDB** (`DATA_ENGINE_PROVIDER=mongodb`) :

- Exécution native des pipelines d’agrégation : le premier moteur avec prise en charge complète du mode Agrégation
- Même enveloppe de document et même modèle d’isolation que les autres moteurs
- Le pilote `mongodb` est une dépendance facultative : les déploiements qui ne l’utilisent pas n’ont besoin de rien de nouveau

## Requêtes enregistrées

Les requêtes enregistrées retiennent désormais leur dialecte : rouvrir une agrégation rétablit le mode Agrégation avec l’entité cible présélectionnée.
