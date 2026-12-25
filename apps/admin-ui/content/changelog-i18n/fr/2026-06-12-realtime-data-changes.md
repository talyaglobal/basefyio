---
date: 2026-06-12
slug: realtime-data-changes
title: "Temps réel : des événements INSERT/UPDATE/DELETE en direct pour votre application"
kind: feature
version: v2.4.0
summary: "Le temps réel est là. Activez-le par table ou par collection, puis abonnez-vous depuis votre application avec bf.realtime.subscribe() : chaque insertion, mise à jour et suppression est poussée instantanément aux clients connectés."
---

## Abonnez-vous aux changements de données

Votre application peut désormais écouter les changements de la base en direct :

```ts
const sub = bf.realtime.subscribe(
  { table: 'orders', event: 'INSERT' },
  (change) => console.log('new order:', change.new),
);
```

Fonctionne avec les **tables** relationnelles et les **collections** NoSQL, avec un filtrage facultatif par type de changement (`INSERT`, `UPDATE`, `DELETE` ou `*`). Le SDK se reconnecte automatiquement ; un simple `EventSource` convient aussi si vous n’utilisez pas le SDK.

## Activation entité par entité

Rien n’est diffusé par défaut. Activez le temps réel par table ou collection depuis **Paramètres → Temps réel** dans votre projet, selon le même modèle de publication explicite que celui de Supabase. Les événements de changement transportent la ligne entière : activer une entité, c’est consentir à diffuser ses lignes aux détenteurs de clés d’API.

## Ce qui déclenche des événements

- Les écritures par l’API REST (`/api/rest/v1/{table}`)
- Les écritures par le SDK (`bf.from(...)`, collections, documents)
- L’éditeur de tables du tableau de bord et les modifications de collections

Le SQL brut de l’éditeur SQL n’est pas diffusé dans cette version (les événements sont produits au niveau de l’API).

## Documentation

Guide complet : [basefyio.com/docs/realtime](https://basefyio.com/docs/realtime)
