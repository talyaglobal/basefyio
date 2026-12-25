---
date: 2026-05-25
slug: team-roles-permissions
title: Roles de equipo y control detallado de permisos
kind: feature
version: v1.2.0
summary: Los equipos tienen ahora tres roles (Propietario, Admin y Miembro) con una matriz de permisos totalmente personalizable. Cada propietario de equipo puede configurar exactamente qué pueden hacer los Admins y los Miembros.
---

Gestionar un equipo solía ser todo o nada. O eras el Propietario con control total, o eras un Miembro que podía hacer casi todo salvo gestionar el propio equipo. Eso creaba un problema real: no podías delegar responsabilidades sin conceder demasiado acceso.

Hoy eso cambia.

## ¿Qué hay de nuevo?

### Tres roles en lugar de dos

Cada equipo tiene ahora tres roles distintos:

- **Propietario** — Control total. El único que puede eliminar el equipo, transferir la propiedad o cambiar los permisos de los roles.
- **Admin** — Un miembro de confianza que puede gestionar las operaciones del día a día: invitar a personas, conectar integraciones, crear y eliminar proyectos.
- **Miembro** — Puede trabajar en los proyectos pero no tiene acceso de administración por defecto.

Para cambiar el rol de un miembro, haz clic en el desplegable de rol junto a su nombre en Ajustes del equipo.

---

### Matriz de permisos por equipo

Aquí está la verdadera potencia. Cada Propietario de equipo tiene un panel **Permisos por rol** en Ajustes del equipo: una tabla donde puedes activar exactamente lo que se le permite hacer a cada rol.

Los permisos se agrupan en tres categorías:

**Ajustes del equipo**
- Renombrar el equipo
- Invitar y reinvitar miembros
- Quitar miembros
- Gestionar integraciones (GitHub, Vercel)

**Proyectos**
- Crear proyectos
- Eliminar proyectos
- Restaurar proyectos eliminados
- Mover proyectos entre equipos

**Facturación**
- Ver facturación y facturas
- Gestionar planes y pagos

Cada permiso se puede activar por separado para los roles Admin y Miembro. El Propietario siempre tiene acceso total: esa columna está bloqueada.

Después de hacer cambios, pulsa **Guardar cambios** abajo a la derecha. No se guarda nada hasta que lo confirmas expresamente.

---

### Valores predeterminados razonables

Cuando creas un equipo nuevo o actualizas a esta versión, los valores predeterminados son:

| Permiso | Admin | Miembro |
|---|---|---|
| Renombrar el equipo | ✓ | — |
| Invitar miembros | ✓ | — |
| Quitar miembros | ✓ | — |
| Gestionar integraciones | ✓ | — |
| Crear proyectos | ✓ | ✓ |
| Eliminar proyectos | ✓ | — |
| Restaurar proyectos | ✓ | — |
| Mover proyectos | ✓ | — |
| Ver facturación | ✓ | — |
| Gestionar facturación | — | — |

Son solo los valores predeterminados. Cada Propietario de equipo puede ajustarlos a su forma de trabajar.

---

### Lo que esto permite

Algunos casos reales que ahora son posibles:

- **Autónomo con clientes**: haz a tu cliente Miembro con solo «Crear proyectos» activado. Puede crear proyectos pero no tocar la facturación ni las integraciones.
- **Agencia con desarrolladores**: asciende a los desarrolladores sénior a Admin para que puedan invitar a miembros del equipo y gestionar integraciones, mientras tú conservas el control de la facturación.
- **Equipo abierto**: activa todos los permisos para los Miembros si confías en todos por igual; el sistema no te impone una jerarquía.

---

### Control de acceso a las integraciones

Antes, cualquier miembro del equipo podía conectar o desconectar las integraciones de GitHub y Vercel. Eso llevaba a situaciones en las que alguien desconectaba sin querer una integración compartida.

Ahora, la gestión de integraciones respeta la matriz de permisos. Solo los usuarios con el permiso «Gestionar integraciones» pueden conectar o desconectar. Los demás pueden seguir *usando* las integraciones conectadas, solo que no pueden cambiarlas.

---

## Notas técnicas

- Los permisos se guardan por equipo en la base de datos, no de forma global. Cada equipo tiene su propia configuración.
- La comprobación de permisos se hace tanto en el backend (la API rechaza las solicitudes no autorizadas) como en el frontend (los botones se ocultan a los usuarios sin acceso).
- Los equipos existentes reciben automáticamente las filas de permisos predeterminadas durante la migración de la base de datos; no hace falta configurar nada a mano.
- El rol Propietario tiene todos los permisos de forma fija y no se puede restringir.
