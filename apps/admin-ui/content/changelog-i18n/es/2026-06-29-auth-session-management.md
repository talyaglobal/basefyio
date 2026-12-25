---
date: 2026-06-29
slug: auth-session-management
title: "Gestión completa de autenticación y sesiones: una consola de usuarios completa"
kind: feature
version: v2.7.0
summary: "La autenticación del proyecto es ahora una consola de identidad completa: una lista de usuarios más rica con un panel de detalle por usuario, sesiones activas de todo el realm con revocación en un clic, gestión de MFA, políticas configurables contra la fuerza bruta y de contraseñas, números de teléfono e IP reales de los clientes con geolocalización."
---

## Una verdadera consola de identidad para cada proyecto

La **Autenticación** del proyecto ha pasado de ser una simple lista de usuarios a una consola de identidad completa: la gestión de sesiones y usuarios que esperarías de un proveedor de autenticación alojado. Todo está en la pantalla **Autenticación** de tu proyecto, con pestañas nuevas junto a las ya existentes **Usuarios**, **Ajustes**, **Proveedores** y **Correo**.

## Usuarios: lista más rica y panel de detalle por usuario

La tabla **Usuarios** muestra ahora todo de un vistazo:

- **UID copiable**: copia el ID de cualquier usuario con un clic
- Número de **teléfono**
- Estado de **correo confirmado**
- Fecha de **creación** y estado de la cuenta

Haz clic en cualquier fila para abrir un **panel de detalle** con la información completa de un usuario:

- UID del usuario, estado de confirmación del correo, teléfono y teléfono verificado, estado
- Marcas de tiempo de **creación** y del **último inicio de sesión**
- **Número de sesiones activas** y los **proveedores de inicio de sesión** del usuario (correo y cualquier identidad OAuth vinculada, como Google o GitHub)
- Acciones en un clic: **Editar**, **Establecer contraseña**, **Enviar recuperación de contraseña**, **Enviar correo de verificación**, **Exigir registro de MFA** y **Eliminar usuario**
- La **lista de sesiones** del propio usuario, con **Revocar** en cada sesión y **Cerrar todas las sesiones**

## Sesiones: mira y controla quién tiene la sesión iniciada

Una nueva pestaña **Sesiones** muestra **todas las sesiones activas de todos los usuarios** del proyecto, con el usuario, la dirección IP, la **ubicación**, los clientes en uso y las horas de inicio y de último acceso. Puedes **revocar cualquier sesión** al instante.

Para que sea realmente útil:

- **IP reales de los clientes**: el inicio de sesión y el registro del SDK reenvían ahora la IP real del usuario final al servidor de autenticación, así que las sesiones registran la dirección real del cliente y no la de un servicio interno.
- **Geolocalización**: cada sesión lleva anotada, en la medida de lo posible, la **ciudad y el país** deducidos de su IP (las direcciones privadas se muestran como `internal`). Las sesiones nuevas creadas después de esta versión mostrarán IP y ubicaciones reales.

## MFA: gestión de la autenticación multifactor

Una nueva pestaña **MFA** muestra todos los usuarios con un factor registrado (app de autenticación o llave de seguridad), con el tipo de factor y la fecha de registro. Desde aquí puedes:

- **Eliminar un factor** para restablecer la MFA de un usuario (volverá a registrarlo en el próximo inicio de sesión)
- **Exigir registro de MFA** a cualquier usuario desde su panel de detalle: se le pedirá que configure una app de autenticación en su próximo inicio de sesión

## Políticas: protección contra la fuerza bruta y reglas de contraseña

Una nueva pestaña **Políticas** escribe la política de seguridad directamente en tu proyecto:

- **Fuerza bruta y bloqueo**: activa la protección y ajusta el máximo de inicios de sesión fallidos, los incrementos de espera, la espera máxima y el bloqueo permanente
- **Política de contraseñas**: longitud mínima, clases de caracteres obligatorias (mayúsculas, minúsculas, dígitos, especiales), **historial de contraseñas** (cuántas contraseñas anteriores se recuerdan) y **caducidad** en días

## Comodidad de uso

- El panel de detalle del usuario se abre ahora como una superposición correcta, por encima de la navegación superior.

Abre **Autenticación → Sesiones** en cualquier proyecto, inicia sesión desde otro dispositivo y verás aparecer la sesión, con su ubicación. Después prueba **Revocar** o **Cerrar todas las sesiones**.
