---
date: 2026-06-12
slug: in-app-confirm-dialogs
title: "Diálogos de confirmación cuidados en todo el panel"
kind: improvement
version: v2.4.1
summary: Adiós a las ventanas confirm() nativas del navegador. Cada acción destructiva (eliminar buckets, filas, documentos, proyectos, consultas guardadas o usuarios) pide ahora confirmación con un diálogo propio de la aplicación que respeta tu tema.
---

## Confirmaciones dentro de la aplicación en todas partes

Todas las acciones destructivas del panel usan ahora un diálogo de confirmación coherente y adaptado al tema, en lugar de la ventana nativa del navegador:

- **Almacenamiento**: eliminar buckets y archivos
- **Editor de tablas**: eliminar filas, borrar tablas, limpiar duplicados
- **Colecciones**: eliminar documentos y colecciones
- **Editor de consultas**: eliminar consultas guardadas
- **Autenticación**: quitar usuarios del proyecto
- **Proyectos**: enviar a la papelera, restaurar y eliminar definitivamente
- **Equipo**: quitar miembros, cancelar invitaciones, desconectar integraciones
- **Management y Feedback**: acciones de moderación

Las confirmaciones destructivas se distinguen visualmente (acento rojo), se pueden cerrar con el teclado y se ven bien en modo oscuro: se acabaron las ventanas del sistema operativo que interrumpían el trabajo.
