---
date: 2026-06-14
slug: live-everywhere-and-feedback
title: "Actualizaciones en directo en todas partes, comentarios de feedback editables y un inicio de sesión de la CLI más limpio"
kind: feature
version: v2.6.0
summary: Todo el panel se actualiza ahora en tiempo real sin recargar a mano, los comentarios y respuestas de feedback se pueden editar o eliminar y la página de inicio de sesión de la CLI de basefyio tiene un nuevo diseño limpio.
---

## Actualizaciones en directo en todo el panel

El tiempo real ya no es solo para la cuadrícula de datos. Cada pantalla de proyecto se actualiza sola en cuanto algo cambia, en cualquier pestaña abierta y en cualquier dispositivo:

- **Tablas**: las filas y la lista de tablas se actualizan al insertar, modificar, eliminar y con los cambios de esquema
- **Almacenamiento**: los buckets y las listas de archivos se actualizan al subir, eliminar y cambiar buckets
- **Autenticación**: la lista de usuarios se actualiza cuando se crean, editan o quitan usuarios
- **Copias y exportación**: las copias en la nube aparecen en cuanto terminan
- **Feedback**: los comentarios nuevos, las ediciones, los cambios de estado y las eliminaciones aparecen al instante

Abre dos pestañas, cambia algo en una y observa cómo la otra le sigue el ritmo, sin botón de recargar.

## Edita y elimina comentarios de feedback

Los comentarios y las respuestas ahora se pueden **editar** y **eliminar**:

- Los autores pueden editar sus propios comentarios (se muestra la marca «editado») y eliminarlos
- Al eliminar un comentario se conservan sus respuestas: el hilo queda intacto
- Cada edición y eliminación queda registrada en el historial de actividad del feedback

## Un inicio de sesión de la CLI más limpio

Después de `basefyio login`, la página de confirmación del navegador tiene un nuevo diseño limpio que muestra los datos de tu equipo, la CLI, Node y la plataforma. La confusa cuenta atrás de cierre automático ha desaparecido: la página simplemente te dice que ya puedes cerrar la pestaña.

## Arreglos de fiabilidad

- La **exportación y restauración** de proyectos ya no rompen la autenticación: los proyectos restaurados conservan sus inicios de sesión y las exportaciones terminan de forma fiable
- La restauración funciona a la primera, sin el engañoso aviso «ya existe»
