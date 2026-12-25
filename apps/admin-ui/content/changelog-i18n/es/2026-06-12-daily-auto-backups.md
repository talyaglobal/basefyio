---
date: 2026-06-12
slug: daily-auto-backups
title: "Copias de seguridad automáticas diarias con conservación de 7 días"
kind: feature
version: v2.3.1
summary: Ahora se hace una copia de seguridad automática de cada proyecto activo una vez al día. Se guardan las copias de los últimos 7 días; las más antiguas se limpian solas para que el almacenamiento no crezca sin control.
---

## Copias de seguridad diarias automáticas

Cada proyecto activo tiene ahora una **copia de seguridad diaria a las 03:00 UTC**, sin configurar nada:

- **Base de datos**: volcado SQL completo de la base de datos de tu proyecto
- **Autenticación**: configuración del realm y usuarios
- **Configuración del proyecto**: metadatos y ajustes

Los archivos de Almacenamiento no se duplican en las copias: ya están en el almacenamiento de objetos, y el riesgo de pérdida crítico del que protege una copia es la base de datos.

## Conservación de 7 días

Las copias automáticas se guardan **7 días** y después se eliminan solas. Las exportaciones manuales mantienen su duración de 24 horas. Tu almacenamiento queda acotado: unas 7 copias por proyecto en cada momento.

## Restaura desde el panel

Las copias automáticas aparecen en **Copias y exportación → Copias en la nube** junto a las exportaciones manuales, marcadas con la etiqueta **Auto**. La restauración funciona igual:

- Restaurar **en el proyecto existente** (sobrescribe), o
- Restaurar **como un proyecto nuevo**

Cada copia y cada limpieza quedan registradas en el registro de actividad del proyecto.
