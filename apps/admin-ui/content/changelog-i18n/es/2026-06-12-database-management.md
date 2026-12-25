---
date: 2026-06-12
slug: database-management
title: "Gestión de la base de datos: índices, disparadores, funciones, extensiones y RPC"
kind: feature
version: v2.5.0
summary: Una nueva pestaña Base de datos ofrece una gestión completa de Postgres. Crea índices para consultar rápido millones de filas, gestiona disparadores, activa extensiones como pg_trgm y vector, y escribe funciones de Postgres que se pueden llamar al instante como API mediante /rpc.
---

## Nueva pestaña Base de datos

Cada proyecto tiene ahora una sección **Base de datos** en la barra lateral con cuatro gestores:

### Índices
Acelera las consultas en tablas grandes sin escribir DDL. Elige una tabla, escoge las columnas, selecciona el método (btree, hash, GIN, GiST, BRIN) y, si quieres, márcalo como único; listo. Los índices existentes muestran su tamaño y su definición completa; elimínalos con un clic.

### Disparadores
Crea disparadores `BEFORE`/`AFTER` en `INSERT`/`UPDATE`/`DELETE` conectados a las funciones de tu base de datos. Actívalos o desactívalos con un interruptor, sin SQL.

### Funciones → API al instante (RPC)
Escribe una función de Postgres y se puede llamar de inmediato como endpoint HTTP:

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

Las llamadas RPC se ejecutan con el rol de seguridad a nivel de fila de quien llama, igual que el resto de la API de datos: tus pequeñas API a medida, sin servidor que desplegar.

### Extensiones
Activa con un interruptor extensiones de PostgreSQL seleccionadas: `pg_trgm` (búsqueda de texto aproximada y rápida), `vector` (embeddings), `uuid-ossp`, `pgcrypto`, `citext`, `unaccent`, `ltree` y más. Ideales para que las búsquedas sobre millones de filas sean rápidas sin reestructurar tus datos.

Todas las operaciones quedan registradas en el registro de actividad del proyecto.
