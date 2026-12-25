---
date: 2026-06-09
slug: dashboard-realtime-and-ux
title: "Panel en tiempo real, rediseño del Editor de tablas y mejoras de uso"
kind: improvement
version: v2.1.0
summary: Todas las páginas del panel se actualizan ahora en tiempo real sin recargar. El Editor de tablas tiene un diseño más limpio con más espacio para los datos. Además, hay nuevos avisos de novedades, ventanas de importación más inteligentes y arreglos que hacen el día a día más cómodo.
---

## Tiempo real en todas partes

Todo el panel refleja ahora los cambios al instante, sin necesidad de recargar la página.

- Las **carpetas y etiquetas** se emiten ahora mediante eventos en tiempo real. Crear, renombrar o eliminar una carpeta o etiqueta es visible de inmediato para todos los miembros del equipo.
- El **panel principal** actualiza automáticamente el número de proyectos, las listas de miembros y las estadísticas cuando hay actividad del equipo.
- **Facturación, los ajustes del equipo y todas las demás páginas** se mantienen sincronizados mediante el sistema compartido de eventos en tiempo real.

---

## Rediseño del Editor de tablas

El Editor de tablas se ha reorganizado para aprovechar al máximo la zona de datos:

- Se ha quitado el encabezado independiente «Editor de tablas» para recuperar espacio vertical.
- Los botones de acción (Importar datos, Limpiar duplicados, Nueva tabla) están ahora integrados en la barra de pestañas, de forma compacta junto a las pestañas de las tablas abiertas.
- La cuadrícula de datos es ahora más alta y destaca más.

---

## Aviso emergente de novedades

Cuando se publica una nueva entrada del Changelog, aparece una ventana «Novedades» en la esquina inferior derecha de cualquier página del panel.

- Haz clic en la ventana para leer la entrada completa.
- Ciérrala con el botón X y no volverá a aparecer para esa entrada.
- La ventana se oculta sola mientras hay una importación en curso, para no solaparse.

---

## Estabilidad de la ventana de importación

La ventana de importación desde Supabase ya no se puede cerrar por accidente durante una importación activa:

- Hacer clic fuera de la ventana o pulsar Escape mientras se importa ya no la cierra.
- El botón de minimizar (−) sigue disponible para dejar la importación en segundo plano a propósito.

---

## Colecciones NoSQL

basefyio incluye ahora un almacén de documentos NoSQL completo construido sobre PostgreSQL JSONB, sin necesidad de una base de datos externa.

- **Editor de colecciones**: una interfaz propia en cada proyecto te permite crear colecciones, insertar documentos JSON, consultar con filtros y gestionar índices, todo desde el panel.
- **Operaciones CRUD**: inserta documentos de uno en uno o en bloque, actualiza en parte (combinando) o reemplaza por completo, y elimina por ID o por filtro.
- **Consultas**: filtra documentos con sintaxis JSON (p. ej. `{"status":"active"}`), ordena por cualquier campo, selecciona campos concretos y pagina los resultados.
- **Gestión de índices**: crea índices sobre campos de los documentos directamente desde la interfaz para acelerar las consultas.
- **API REST pública**: todas las operaciones de colecciones están disponibles a través de la API REST pública en `/rest/v1/collections/...`, con autenticación por clave de API y compatibilidad con la seguridad a nivel de fila.
- **Registro de actividad**: todas las operaciones de colecciones (crear, borrar la colección, insertar, actualizar, eliminar) se registran en el flujo de actividad del proyecto.

---

## Otras mejoras

- **Protección del equipo predeterminado**: tu equipo personal (predeterminado) ya no se puede eliminar desde la interfaz. Sigue siendo posible renombrarlo.
- **Atajo en la confirmación de borrado**: al hacer clic en el nombre del proyecto en negrita en el diálogo de confirmación, ahora se rellena el campo automáticamente en lugar de copiarse al portapapeles.
- **Contador de la papelera**: la sección Papelera de la barra lateral muestra siempre el número de elementos, incluso cuando está vacía.
- **Papelera de todos los equipos**: ahora se ven correctamente los proyectos eliminados cuando está seleccionado «All Teams».
