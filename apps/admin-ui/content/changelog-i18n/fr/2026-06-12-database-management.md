---
date: 2026-06-12
slug: database-management
title: "Gestion de la base de données : index, déclencheurs, fonctions, extensions et RPC"
kind: feature
version: v2.5.0
summary: Un nouvel onglet Base de données apporte la gestion complète de Postgres. Créez des index pour des requêtes rapides sur des millions de lignes, gérez les déclencheurs, activez des extensions comme pg_trgm et vector, et écrivez des fonctions Postgres appelables immédiatement comme API via /rpc.
---

## Nouvel onglet Base de données

Chaque projet dispose désormais d’une section **Base de données** dans la barre latérale, avec quatre gestionnaires :

### Index
Accélérez les requêtes sur les grandes tables sans écrire de DDL. Choisissez une table, des colonnes et la méthode (btree, hash, GIN, GiST, BRIN), avec unicité facultative, et c’est fait. Les index existants affichent leur taille et leur définition complète ; supprimez-les en un clic.

### Déclencheurs
Créez des déclencheurs `BEFORE`/`AFTER` sur `INSERT`/`UPDATE`/`DELETE`, reliés à vos fonctions de base de données. Activez-les ou désactivez-les d’un interrupteur, sans SQL.

### Fonctions → API instantanées (RPC)
Écrivez une fonction Postgres et elle est immédiatement appelable comme point de terminaison HTTP :

```sql
CREATE FUNCTION top_customers(min_total numeric)
RETURNS SETOF customers LANGUAGE sql AS $$
  SELECT * FROM customers WHERE total >= min_total ORDER BY total DESC LIMIT 10;
$$;
```

```ts
const rows = await bf.rpc('top_customers', { min_total: 1000 });
// or: POST /api/rest/v1/rpc/top_customers  { "min_total": 1000 }
```

Les appels RPC s’exécutent avec le rôle de sécurité au niveau des lignes de l’appelant, exactement comme le reste de l’API de données : vos petites API sur mesure, sans serveur à déployer.

### Extensions
Activez d’un interrupteur des extensions PostgreSQL sélectionnées : `pg_trgm` (recherche textuelle approximative rapide), `vector` (embeddings), `uuid-ossp`, `pgcrypto`, `citext`, `unaccent`, `ltree` et d’autres. Idéal pour des recherches rapides sur des millions de lignes sans restructurer vos données.

Toutes les opérations sont consignées dans le journal d’activité du projet.
