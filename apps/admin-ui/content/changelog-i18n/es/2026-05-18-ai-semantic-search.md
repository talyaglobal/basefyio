---
date: 2026-05-18
slug: ai-semantic-search
title: Búsqueda con IA, RAG y sugerencias inteligentes
kind: feature
version: v1.1.0
summary: Ahora puedes buscar en tu historial de SQL, en los esquemas de tus tablas y en las actividades del proyecto con lenguaje natural. El asistente de IA entiende de verdad tu proyecto.
---

Hasta ahora, al buscar en tu historial de SQL, tenías que recordar exactamente lo que habías escrito. Si escribías mal el nombre de una tabla, no aparecía nada.

Eso se acabó.

## ¿Qué ha cambiado?

Se lanzaron a la vez tres funciones importantes. Todas están conectadas entre sí y trabajan en silencio en segundo plano.

---

### 1. Búsqueda semántica

Ahora puedes buscar en tus consultas SQL, en los esquemas de tus tablas y en las actividades del proyecto **por su significado**.

Escribe "recent records in users table" y encuentra `SELECT * FROM users ORDER BY created_at DESC`. No busca una coincidencia exacta de palabras; entiende lo que querías decir.

**¿Qué se puede buscar?**

- Todas las consultas SQL que has ejecutado
- La estructura de las tablas de tu proyecto (cada tabla se indexa como un fragmento)
- El historial de actividad del proyecto
- El historial de feedback y de problemas

Todo se indexa automáticamente en segundo plano. Tú solo buscas.

---

### 2. RAG: el asistente de IA ahora conoce de verdad tu proyecto

Cuando haces una pregunta en AI Chat, el sistema busca automáticamente el contexto relevante de tu proyecto y se lo pasa a la IA.

Antes, el asistente de IA te hacía preguntas genéricas sobre tu esquema o daba ejemplos genéricos. Ahora puede decir cosas como:

> «Antes ejecutaste esta consulta en la tabla `orders`: `SELECT status, COUNT(*) FROM orders GROUP BY status`. A partir de este patrón, te sugeriría...»

No tienes que hacer nada. La IA obtiene automáticamente el contexto de tu historial y de tu esquema.

**¿Cómo funciona?**

Escribes tu pregunta → el sistema encuentra el contenido más relevante (el esquema de tus tablas, consultas recientes, patrones de error) → se lo pasa a la IA como contexto → la IA usa ese contexto para responder.

Todo el proceso se completa en 300-500ms. No lo notarás, pero la calidad de las respuestas ha mejorado mucho.

---

### 3. Sugerencias inteligentes de consultas

Después de ejecutar una consulta en el editor SQL, empezarás a ver «Consultas similares».

- **Consultas similares del mismo proyecto**: si antes escribiste algo parecido, aparece
- **Patrones de otros proyectos de tu equipo**: si otro proyecto tiene una estructura de tablas similar y se escribió una consulta similar, puedes ver ese patrón

Todo funciona con similitud del coseno: relaciona por «esto se parece», no por coincidencia exacta de palabras.

---

## Para los curiosos de la técnica

Todas estas funciones están construidas sobre **pgvector**. Dentro de tu base de datos PostgreSQL, sin un servicio aparte ni dependencias de terceros de pago.

- Modelo de embeddings: `text-embedding-3-small` (OpenAI)
- Tipo de índice: HNSW (distancia del coseno, m=16)
- Estrategia de búsqueda: híbrida semántica y por palabras clave (pg_trgm), combinadas con Reciprocal Rank Fusion
- Límite diario de tokens: configurable (por defecto, 1M de tokens al día)

Todo usa tu clave de API de OpenAI. Sin coste adicional.

---

## Por ahora

La indexación se ejecuta automáticamente: a partir de hoy, cada consulta SQL que ejecutes y cada tabla que crees se indexa automáticamente.

Para los datos existentes, puedes ejecutar un backfill:

```bash
npm run embeddings:backfill:dry   # preview how much data exists first
npm run embeddings:backfill       # run it
```

Para desactivarlo, basta con una sola variable de entorno:

```
EMBEDDING_ENABLED=false
```

Todo lo demás sigue funcionando con normalidad; solo se desactivan las funciones de IA.
