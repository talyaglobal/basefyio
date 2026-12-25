---
date: 2026-06-12
slug: nosql-query-editor
title: "Editor de consultas para proyectos NoSQL: consultas en JS y pipelines de agregación"
kind: feature
version: v2.3.0
summary: Los proyectos NoSQL tienen un editor de consultas completo. Escribe consultas en JS al estilo del SDK sobre entidades y colecciones, y ejecuta pipelines de agregación como los de MongoDB en los motores que los admiten, todo desde el panel.
---

## Modo de consulta JS

Los proyectos NoSQL muestran ahora un editor de **Consulta** en lugar del editor SQL. Escribe las consultas exactamente como lo harías con el SDK:

```js
collection('orders')
  .find({ status: 'paid', total: { $gte: 100 } })
  .sort({ _createdAt: -1 })
  .limit(50)
```

- Funciona con las **entidades de Data Engine** y con las **colecciones NoSQL**: el editor resuelve el destino automáticamente
- Operadores de filtro completos: `$eq $ne $gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike`, más `$and / $or / $not`
- Métodos encadenables `.sort()`, `.limit()`, `.skip()`, `.select()`, `.count()`
- Las consultas **se analizan, nunca se evalúan**: una gramática cerrada con errores precisos de línea y columna, sin ejecución de código
- Editor con varias pestañas con cambio de nombre, consultas guardadas, resultados en tabla o JSON, copia en Markdown o JSON y exportación a Excel

## Modo de agregación

En los motores de datos que admiten pipelines, el editor incorpora un selector de modo **Agregación**:

```json
[
  { "$match": { "status": "active" } },
  { "$group": { "_id": "customer.city", "orders": { "$count": null }, "revenue": { "$sum": "total" } } },
  { "$sort": { "revenue": -1 } },
  { "$limit": 10 }
]
```

- Etapas: `$match $project $unwind $group $sort $limit $skip`
- Acumuladores: `$count $sum $avg $min $max`
- Los pipelines se validan en el servidor; las etapas peligrosas (`$lookup`, `$out`, `$merge`, `$function`, `$where`) están bloqueadas
- Cada pipeline se limita automáticamente a tu proyecto: el aislamiento entre inquilinos se aplica en el servidor

El selector de modo aparece automáticamente cuando el motor de datos del proyecto indica que admite pipelines; no hay que configurar nada.

## Compatibilidad con el motor MongoDB

Data Engine incorpora un **proveedor MongoDB** (`DATA_ENGINE_PROVIDER=mongodb`):

- Ejecución nativa de pipelines de agregación: el primer motor con compatibilidad completa con el modo Agregación
- La misma envoltura de documentos y el mismo modelo de aislamiento entre inquilinos que los demás motores
- El controlador `mongodb` es una dependencia opcional: las instalaciones que no lo usan no necesitan nada nuevo

## Consultas guardadas

Las consultas guardadas recuerdan ahora su dialecto: al reabrir una agregación se restaura el modo Agregación con la entidad de destino ya seleccionada.
