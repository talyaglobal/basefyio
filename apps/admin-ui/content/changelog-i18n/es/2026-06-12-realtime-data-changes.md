---
date: 2026-06-12
slug: realtime-data-changes
title: "Tiempo real: eventos INSERT/UPDATE/DELETE en directo para tu aplicación"
kind: feature
version: v2.4.0
summary: "El tiempo real ya está aquí. Actívalo por tabla o colección y suscríbete desde tu aplicación con bf.realtime.subscribe(): cada inserción, actualización y eliminación llega al instante a los clientes conectados."
---

## Suscríbete a los cambios de datos

Tu aplicación puede escuchar ahora los cambios de la base de datos en directo:

```ts
const sub = bf.realtime.subscribe(
  { table: 'orders', event: 'INSERT' },
  (change) => console.log('new order:', change.new),
);
```

Funciona con **tablas** relacionales y **colecciones** NoSQL, con filtrado opcional por tipo de cambio (`INSERT`, `UPDATE`, `DELETE` o `*`). El SDK se reconecta automáticamente; `EventSource` a secas también funciona si no usas el SDK.

## Activación por entidad

Por defecto no se emite nada. Activa el tiempo real por tabla o colección en **Ajustes → Tiempo real** dentro de tu proyecto: el mismo modelo de publicación explícita que usa Supabase. Los eventos de cambio incluyen los datos completos de la fila, así que activar una entidad equivale a consentir que sus filas se emitan a quienes tengan una clave de API.

## Qué dispara los eventos

- Escrituras de la API REST (`/api/rest/v1/{table}`)
- Escrituras del SDK (`bf.from(...)`, colecciones, documentos)
- Ediciones en el editor de tablas y en las colecciones del panel

El SQL directo desde el editor SQL no emite eventos en esta versión (los eventos se generan en la capa de la API).

## Docs

Guía completa: [basefyio.com/docs/realtime](https://basefyio.com/docs/realtime)
