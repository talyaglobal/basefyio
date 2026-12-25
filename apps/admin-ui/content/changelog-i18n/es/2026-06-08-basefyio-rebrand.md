---
date: 2026-06-08
slug: basefyio-rebrand
title: "Te damos la bienvenida a basefyio: tenemos un nombre nuevo"
kind: feature
version: v2.0.0
summary: Kolaybase es ahora basefyio. Nuevo nombre, nuevo dominio y la misma potente plataforma de backend. Se han actualizado todos los comandos de la CLI, los SDK y las API.
---

Nos complace anunciar que **Kolaybase es ahora basefyio**. Este cambio de marca refleja nuestra visión de hacer que el desarrollo de backend no cueste esfuerzo a los desarrolladores de todo el mundo.

---

## Qué ha cambiado

### Nuevo dominio

Todos los servicios están ahora en **basefyio.com**:

- Panel: [app.basefyio.com](https://app.basefyio.com)
- API: [api.basefyio.com](https://api.basefyio.com)
- Sitio web: [basefyio.com](https://basefyio.com)

### Nuevo comando de la CLI

El comando de la CLI ha pasado de `kb` a `basefyio` (o `bf` en su forma corta):

```bash
basefyio login
basefyio init
basefyio link
basefyio status
basefyio db push
```

### Nuevo paquete del SDK

El SDK de JavaScript/TypeScript ha cambiado de nombre:

```bash
npm install basefyio-js
```

```typescript
import { basefyioClient } from 'basefyio-js';

const client = new basefyioClient({
  projectId: 'your-project-id',
  anonKey: 'your-anon-key',
});
```

### Variables de entorno actualizadas

Todos los prefijos de las variables de entorno han pasado de `KOLAYBASE_*` a `BASEFYIO_*`:

| Antes | Después |
|--------|-------|
| `KOLAYBASE_API_URL` | `BASEFYIO_API_URL` |
| `KOLAYBASE_ANON_KEY` | `BASEFYIO_ANON_KEY` |
| `KOLAYBASE_SERVICE_KEY` | `BASEFYIO_SERVICE_KEY` |
| `KOLAYBASE_PROJECT_ID` | `BASEFYIO_PROJECT_ID` |
| `KOLAYBASE_DATABASE_URL` | `BASEFYIO_DATABASE_URL` |

---

## Qué no ha cambiado

- **Tus datos**: todas las bases de datos, los buckets de almacenamiento y los realms de autenticación siguen intactos
- **Tus claves de API**: las claves existentes siguen funcionando
- **Funciones principales**: todo funciona exactamente como antes, solo que con un nombre nuevo

---

## Guía de migración

1. **Actualiza la CLI**: ejecuta `npm install -g basefyio-cli`
2. **Actualiza el SDK**: sustituye `kolaybase-js` por `basefyio-js` en tu `package.json`
3. **Actualiza las variables de entorno**: cambia el nombre de las variables `KOLAYBASE_*` a `BASEFYIO_*`
4. **Actualiza las importaciones**: `KolaybaseClient` es ahora `basefyioClient`
5. **Actualiza tus marcadores**: el panel está ahora en `app.basefyio.com`
