---
date: 2026-10-26
slug: organizations-docs-status
title: Organizaciones, un sitio de documentación propio y una página de estado con historial mensual
kind: feature
version: v2.9.1
summary: Los equipos pasan a ser organizaciones con sus propias páginas y permisos por rol, la documentación se traslada a docs.basefyio.com y status.basefyio.com muestra cada componente con sus comprobaciones, un registro mes a mes y correos de incidentes a los que puedes suscribirte.
---

## Organizaciones

Tu equipo es ahora una **organización**: tiene una dirección pública bajo `/dashboard/org/…`, un tipo (empresa, startup, agencia, educación, sin ánimo de lucro, código abierto, personal), una descripción, web y logotipo, y sus propias páginas Resumen, Proyectos, Miembros, Facturación y Ajustes. Los enlaces antiguos de Equipo y Facturación siguen funcionando y redirigen allí. Los admins y los miembros tienen **permisos por rol** (crear, eliminar, restaurar y mover proyectos; invitar y quitar miembros; integraciones; facturación; restablecer la contraseña de la base de datos) que el propietario configura en la página Miembros. **Cualquier miembro puede activar de nuevo un proyecto desactivado**, no solo quien lo creó.

## Documentación

Las Docs están ahora en **https://docs.basefyio.com** con las mismas guías (Data Engine, Conexión, Tiempo real, Autenticación, Almacenamiento, API, SDK, CLI, Seguridad y RLS, Autoalojamiento). Todas las direcciones antiguas `basefyio.com/docs/…` redirigen de forma permanente y el menú Docs del panel apunta al nuevo sitio.

## Página de estado

**https://status.basefyio.com** es ahora la propia página de estado. Muestra los seis componentes comprobados (API, panel, autenticación, endpoint de base de datos, almacenamiento, tiempo real) con lo que ejercita cada comprobación, un cuadrado por día sobre el que puedes pasar el cursor, la disponibilidad del mes frente a su objetivo y un navegador de meses: cada mes se registra cuando termina y se conserva. También aparecen el aprovisionamiento de proyectos, las copias de seguridad, la facturación, el sitio web y la entrega de correos, con el estado que les asigne un incidente abierto. **Suscribirse a las actualizaciones** te envía un correo cuando un incidente se abre, cambia o se resuelve (confirma antes la dirección; todos los correos llevan un enlace para cancelar la suscripción), e **Informar de un problema** llega directamente a soporte. Tu página de facturación muestra la disponibilidad del mes de los indicadores cubiertos.

## Además

- Las respuestas de la API llevan ahora las cabeceras `RateLimit-Limit`, `RateLimit-Remaining` y `RateLimit-Reset` para que los clientes puedan regular su ritmo; de momento los límites se observan, no se aplican.
- Se han restaurado automáticamente los roles de base de datos de solo lectura que faltaban en proyectos creados después del 2026-10-20.
- La versión de la plataforma se indica en `GET /api/health` y se muestra al pie de la barra lateral del panel.
