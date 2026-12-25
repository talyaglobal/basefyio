---
date: 2026-07-07
slug: api-tokens-and-deactivate
title: "Tokens de API, desactivación de proyectos, una página propia de Tiempo real y una autenticación más robusta"
kind: feature
version: v2.9.0
summary: Crea tokens de API con permisos limitados para que tus agentes y scripts manejen tu cuenta a través de la API, desactiva proyectos para liberar un hueco del plan sin perder datos, gestiona el tiempo real desde su propia página y recupera un realm de autenticación dañado con un clic.
---

## Tokens de API: deja que tus agentes manejen tu cuenta

**Cuenta → Tokens de API** es una página nueva para crear
**tokens de acceso personal con permisos limitados** (`bf_pat_…`) que permiten que un agente o un
script actúe en tu nombre a través de la API REST, sin iniciar sesión en el panel.

- **Permisos detallados.** Concede solo lo que necesite el token: `projects:read`,
  `sql:run`, `storage:write`, `realtime:write`, `auth:read` y más, agrupados por
  recurso y con *seleccionar todo* en un clic.
- **Se muestra una sola vez.** El secreto aparece una única vez al crearlo;
  después solo se guarda su prefijo: conservamos un hash SHA-256, nunca el token.
- **Ciclo de vida completo.** Renueva un token para rotar su secreto o revócalo
  para cortar el acceso de un agente al instante. Puedes fijar una fecha de
  caducidad opcional para automatizaciones de corta duración.

La primera parte preparada para tokens son las **vinculaciones de tiempo real**:
un agente con un token con `realtime:write` puede activar o desactivar el tiempo
real en cualquier tabla de tus proyectos. Con el tiempo, más endpoints aceptarán
tokens.

Hay una guía de uso completa en las Docs, en **API Tokens**.

## Desactiva un proyecto: libera un hueco sin eliminar datos

¿Necesitas sitio para un proyecto nuevo pero no quieres eliminar uno antiguo? **Desactívalo**.

- **Congelado, no perdido.** Un proyecto desactivado no se puede usar, pero sus
  datos, su autenticación y su almacenamiento se conservan intactos.
- **Fuera de la cuota de tu plan.** Los proyectos desactivados **no cuentan** para
  el límite de proyectos de tu plan, así que el hueco liberado queda disponible
  enseguida para un proyecto nuevo.
- **Reactivación en un clic.** Recupéralo cuando quieras: para reactivarlo solo
  hace falta un hueco de proyecto libre. Si has llegado al límite, te indicamos
  que mejores el plan o que elimines o desactives antes otro proyecto.
- **Conservación de 14 días.** Si sigue desactivado, un proyecto se elimina de
  forma permanente pasados 14 días. Encontrarás los proyectos desactivados en
  **Desactivados**, en la barra lateral de proyectos, justo debajo de Papelera.

Los proyectos activos llevan ahora una etiqueta de estado **verde azulado**; los
desactivados muestran una etiqueta **gris** neutra para que los distingas de un
vistazo.

## Una página propia de Tiempo real

El tiempo real ha pasado de Ajustes a **su propia página de proyecto**, así que
gestionar qué tablas y colecciones emiten eventos de cambio queda en primer
plano, y ahora se puede automatizar con tokens de API y claves de servicio del
proyecto.

## Una autenticación más robusta

- **Reparación del realm en un clic.** Si el backend de autenticación de un
  proyecto queda en mal estado, la página Autenticación muestra ahora un error
  claro con un botón **Reparar autenticación** que crea un realm nuevo y vuelve a
  apuntar el proyecto a él, sin necesidad de un ticket de soporte.
- **Errores controlados.** Las llamadas de autenticación a un backend inaccesible
  devuelven ahora un 502 limpio en lugar de un 500 confuso, así que el panel
  sigue respondiendo.
