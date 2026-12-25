---
date: 2026-06-30
slug: app-builder-flows-migrations
title: "App Builder, Flujos, migraciones de esquema y credenciales cifradas"
kind: feature
version: v2.8.0
summary: "Convierte una hoja de cálculo en tablas reales de base de datos con el nuevo App Builder, automatiza el trabajo con Flujos, haz evolucionar tu esquema con migraciones planificadas y quédate tranquilo: las credenciales de la base de datos del proyecto ahora se cifran en reposo."
---

## App Builder: de una hoja de cálculo a un backend real

El nuevo **App Builder** (barra lateral izquierda) convierte un archivo de Excel o CSV en un modelo de datos funcional:

- Sube una hoja de cálculo: las hojas se analizan y se convierten en tablas con tipos de columna inferidos.
- Se detecta un dominio (CRM, inventario, pedidos, RR. HH.…) y se propone un conjunto predeterminado de roles y de navegación.
- Revisa y **aprueba** el modelo, y luego **genera** tablas relacionales reales (con seguridad a nivel de fila y permisos) en cualquier proyecto; aparecen de inmediato en las vistas de **Datos** del proyecto.

## Flujos: automatización en una cola

Cada proyecto tiene ahora una pestaña **Flujos**: define un disparador (manual, webhook, programación) y una lista ordenada de acciones (`log`, `http.request` saliente) que se ejecutan de forma asíncrona en un worker en segundo plano, con un historial completo de ejecuciones. Las solicitudes salientes están protegidas contra SSRF.

## Migraciones de esquema

¿Ha cambiado tu modelo de datos? Usa **Sincronizar desde Excel** y luego **planifica** una migración: basefyio compara el esquema generado con el nuevo, clasifica cada cambio como seguro, para revisar o destructivo y lo **aplica** en una transacción (los cambios destructivos requieren confirmación explícita).

## Seguridad

- **Las credenciales de la base de datos del proyecto ahora se cifran en reposo** (AES-256-GCM) y se descifran de forma transparente al usarlas: no cambia nada en tu forma de conectarte.
- La ejecución de SQL reutiliza ahora una conexión agrupada por proyecto e incluye una lista reforzada de sentencias denegadas.
- Si tu sesión caduca de verdad, vas directamente a un inicio de sesión limpio en lugar de quedarte en una pantalla bloqueada.

## Derechos de cada plan

Los planes pueden ahora limitar funciones por proyecto, para que los paquetes y los límites se apliquen de forma coherente en toda la plataforma.
