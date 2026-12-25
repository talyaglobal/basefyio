---
date: 2026-05-21
slug: tenant-embeddings-api
title: API de embeddings — Añade búsqueda semántica y RAG a tu propia aplicación
kind: feature
version: v1.1.1
summary: Activa pgvector en la base de datos de tu proyecto, guarda embeddings mediante una API REST sencilla y añade búsqueda semántica o RAG a tu aplicación en minutos.
---

Hasta ahora, la búsqueda semántica con IA que publicamos se limitaba al panel de administración de basefyio: buscar en tu historial de SQL, esquemas y registros de actividad. No podías usarla para crear funciones de IA en **tu** aplicación.

Eso cambia hoy.

## ¿Qué hay de nuevo?

Cualquier proyecto de basefyio puede activar ahora **pgvector** directamente en su propia base de datos y usar una nueva **API REST de embeddings** para guardar, buscar y gestionar embeddings vectoriales. Así tienes todo lo necesario para crear:

- **Búsqueda semántica** — Encuentra contenido por su significado, no por palabras clave exactas
- **RAG (generación aumentada por recuperación)** — Da a un LLM el contexto relevante antes de que responda
- **Motores de recomendación** — Muestra elementos, artículos o productos similares
- **Preguntas frecuentes o base de conocimiento con IA** — Relaciona las preguntas de los usuarios con la mejor respuesta

Todo esto se ejecuta en la propia base de datos PostgreSQL de tu proyecto. Sin base de datos vectorial externa, sin servicios de terceros y sin facturación adicional.

---

## Cómo activarlo

1. Abre tu proyecto en el panel
2. Haz clic en **IA / Embeddings** en la barra lateral izquierda
3. Activa el interruptor de **pgvector**: esto crea la extensión `vector` y las tablas de embeddings en tu base de datos
4. (Opcional) Introduce una **clave de API de OpenAI** por proyecto, o déjala en blanco para usar la clave de la plataforma

Eso es todo. Tu proyecto ya está listo para aceptar embeddings.

---

## Guardar embeddings

Envía tu texto a la API. basefyio genera el vector de embedding automáticamente con el modelo `text-embedding-3-small` de OpenAI.

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "content": "How do I reset my password?",
    "namespace": "faq",
    "metadata": { "category": "auth", "priority": "high" }
  }'
```

**Conceptos clave:**

- **content** — El texto que se convierte en embedding (máximo 8000 caracteres). Es lo que se transforma en vector.
- **namespace** — Una agrupación lógica (por ejemplo `"faq"`, `"docs"`, `"products"`). Úsalo para dividir tus embeddings y buscar dentro de un ámbito concreto.
- **metadata** — Cualquier objeto JSON. Se guarda junto al embedding y se devuelve en los resultados de búsqueda. Muy útil para filtrar, mostrar o enlazar con tus datos de origen.

El contenido duplicado dentro del mismo namespace se deduplica automáticamente: enviar el mismo texto dos veces no crea un segundo registro.

### Guardado en bloque

Guarda muchos elementos en una sola llamada:

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings/batch \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "items": [
      { "content": "How do I reset my password?", "namespace": "faq" },
      { "content": "Where can I find my invoices?", "namespace": "faq" },
      { "content": "How to enable two-factor auth?", "namespace": "faq" }
    ]
  }'
```

---

## Buscar embeddings

Aquí es donde se vuelve potente. Busca por **significado**, no por palabras clave:

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings/search \
  -H "apikey: YOUR_ANON_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "forgot my password",
    "namespace": "faq",
    "limit": 5,
    "threshold": 0.5
  }'
```

La consulta `"forgot my password"` coincide con `"How do I reset my password?"` aunque no comparten las mismas palabras. El sistema entiende que significan lo mismo.

**Respuesta:**

```json
[
  {
    "id": "a1b2c3d4-...",
    "namespace": "faq",
    "content": "How do I reset my password?",
    "metadata": { "category": "auth", "priority": "high" },
    "distance": 0.18,
    "score": 0.82
  }
]
```

- **score** — De 0 a 1; cuanto más alto, más parecido
- **distance** — Distancia coseno; cuanto más baja, más parecido
- **threshold** — Devolver solo resultados más cercanos que esta distancia (por defecto 0,5)

### Buscar desde el navegador

La búsqueda está disponible con la **clave anon**, así que puedes llamarla directamente desde tu frontend, sin pasar por el servidor. El acceso de escritura (guardar o eliminar) requiere la **clave de servicio** o un token de usuario autenticado.

---

## Crear RAG con esta API

Un flujo típico de RAG (generación aumentada por recuperación) es así:

1. **El usuario hace una pregunta** en el chat o el cuadro de búsqueda de tu aplicación
2. **Tu backend llama al endpoint de búsqueda** con la pregunta del usuario
3. **Vuelven los mejores resultados**: son los fragmentos de contenido más relevantes
4. **Pasas esos resultados a un LLM** (por ejemplo GPT-4 o Claude) como contexto junto a la pregunta
5. **El LLM genera una respuesta** basada en tus datos reales

```js
// Step 1: Search for relevant context
const searchRes = await fetch('/rest/v1/embeddings/search', {
  method: 'POST',
  headers: { 'apikey': ANON_KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: userQuestion, namespace: 'docs', limit: 5 }),
});
const results = await searchRes.json();

// Step 2: Build the prompt with context
const context = results.map(r => r.content).join('\n\n');
const prompt = `Answer the question based on the following context:

${context}

Question: ${userQuestion}`;

// Step 3: Send to your LLM of choice
const answer = await callYourLLM(prompt);
```

Ese es todo el proceso RAG. Tres llamadas a la API y ninguna infraestructura que gestionar.

---

## Eliminar embeddings

Elimina embeddings concretos por ID:

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["a1b2c3d4-...", "e5f6g7h8-..."] }'
```

O vacía un namespace completo (requiere la clave de servicio):

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings/namespace \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "namespace": "old-docs" }'
```

---

## Autenticación y control de acceso

| Acción | clave anon | autenticado (JWT) | clave de servicio |
|--------|----------|-------------------|-------------|
| Buscar | Sí | Sí | Sí |
| Guardar | No | Sí | Sí |
| Eliminar por ID | No | Sí | Sí |
| Eliminar un namespace | No | No | Sí |
| Consultar el estado | Sí | Sí | Sí |

Usa la **clave anon** para el acceso de solo lectura desde el navegador. Usa la **clave de servicio** para las operaciones de backend que escriben o eliminan datos.

---

## Detalles técnicos

- **Modelo de embeddings:** `text-embedding-3-small` (OpenAI) — 1536 dimensiones
- **Tipo de índice:** HNSW (distancia coseno, m=16, ef_construction=64) — búsqueda en menos de 10 ms
- **Almacenamiento:** la propia base de datos PostgreSQL de tu proyecto, sin servicios externos
- **Deduplicación:** hash SHA-256 del contenido por namespace; el mismo texto nunca se convierte en embedding dos veces
- **Namespaces:** particiones lógicas dentro de un mismo proyecto. Úsalos para separar preguntas frecuentes, documentación, productos, etc.
- **Metadatos:** columna JSONB con índice GIN, consultable en versiones futuras

---

## Clave de API por proyecto

Cada proyecto puede tener opcionalmente su propia clave de API de OpenAI. Si no se define, se usa la clave de la plataforma. Esto es útil cuando:

- Distintos proyectos pertenecen a distintos clientes o entidades de facturación
- Quieres controlar los costes de OpenAI por proyecto
- Un proyecto necesita una clave de API de nivel superior con mejores límites de frecuencia

Defínela desde la página **IA / Embeddings** en los ajustes de tu proyecto, o mediante la API de administración:

```bash
curl -X POST https://your-api.basefyio.com/projects/YOUR_PROJECT_ID/embeddings/api-key \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{ "apiKey": "sk-..." }'
```

---

## Desactivar

Si necesitas desactivar los embeddings de un proyecto, apaga el interruptor en la página **IA / Embeddings**. Las tablas y los datos se conservan: no se elimina nada. Las llamadas a la API devolverán un error hasta que vuelvas a activarlo.

No hace falta volver a desplegar. No se pierden datos.
