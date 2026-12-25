---
date: 2026-05-12
slug: realtime-notifications
title: Las notificaciones son ahora en tiempo real
kind: feature
version: v1.0.2
summary: ¿Feedback nuevo, un comentario o un cambio de estado? Ahora te avisamos al instante.
---

Antes, cuando un usuario enviaba feedback, tenías que recargar la página o esperar unos segundos para verlo.

Eso se acabó. En cuanto ocurre algo, suena tu campana de notificaciones, sin esperas.

## ¿Qué eventos generan notificaciones en tiempo real?

- **Nuevo feedback recibido**: llega al instante a los administradores.
- **Cambio de estado de un feedback**: lo ven su autor y los administradores.
- **Nuevo comentario**: la notificación muestra una vista previa del comentario.

## ¿Cómo de rápido es?

Antes había un retraso medio de 15 segundos. Ahora es de menos de 1 segundo. Tiempo real de verdad.

## ¿Y si algo falla?

Si necesitas desactivar las notificaciones en tiempo real, puedes apagarlas con una variable de entorno sin volver a desplegar la aplicación. Al desactivarlas no llegan notificaciones, pero la aplicación sigue funcionando con normalidad: simplemente verás los cambios al recargar la página.
