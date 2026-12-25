---
date: 2026-06-11
slug: external-database-access
title: "Acceso externo a la base de datos: conéctate con pgAdmin, DBeaver y más"
kind: feature
version: v2.2.0
summary: La base de datos de tu proyecto es ahora accesible desde cualquier cliente SQL externo. Usa pgAdmin, DBeaver, DataGrip, TablePlus o psql para explorar, consultar y gestionar tus datos directamente.
---

## Conéctate desde cualquier lugar

Cada proyecto de basefyio expone ahora su base de datos a través de un endpoint externo con pool de conexiones. Así puedes usar tu herramienta de bases de datos favorita, sin pasar por el panel de basefyio para cada consulta.

**Herramientas compatibles:**

- **pgAdmin**: administración visual completa de tu base de datos
- **DBeaver**: herramienta universal de bases de datos (gratuita y de código abierto)
- **DataGrip**: el IDE de bases de datos de JetBrains
- **TablePlus**: cliente de bases de datos moderno y ligero
- **psql**: conéctate desde tu terminal
- **Cualquier cliente SQL** que hable el protocolo de PostgreSQL

---

## Cómo conectarte

1. Abre tu proyecto en el panel de basefyio
2. Ve a **Conexión** en la barra lateral
3. Copia los campos **Host**, **Port**, **Database**, **User** y **Password**
4. Pégalos en tu cliente de bases de datos

O copia la **URI de conexión** completa y pégala directamente: la mayoría de las herramientas admiten importar una URI.

---

## Mejoras en la página Conexión

La página Conexión incluye ahora:

- Una guía rápida de **herramientas externas** con instrucciones paso a paso para pgAdmin y DBeaver
- **Nombre de host externo correcto**: las cadenas de conexión muestran ahora el endpoint público en lugar de direcciones internas
- **Gestión de la contraseña**: genera o define una contraseña de base de datos propia directamente desde el panel

---

## Nueva documentación

En las Docs hay ahora una guía dedicada, **[External Database Access](/docs/connect)**, que explica:

- Cómo encontrar tus credenciales
- Cómo conectarte desde pgAdmin, DBeaver, DataGrip, TablePlus y la terminal
- Cómo usar cadenas de conexión con los ORM Prisma y Drizzle
- El comportamiento del pool de conexiones
- Buenas prácticas de seguridad
