---
date: 2026-05-11
slug: clean-duplicates
title: Limpia las filas duplicadas con un solo clic
kind: feature
version: v1.0.1
summary: Encuentra los registros duplicados de tu tabla, mira cuántos se eliminarán y límpialos con un clic.
---

Después de importar muchos datos de golpe, puedes acabar con registros duplicados en tu tabla. La misma dirección de correo dos veces, el mismo código de producto tres veces... Limpiarlos a mano es tedioso y arriesgado.

Ahora puedes resolverlo con el botón **Limpiar duplicados** del Editor de tablas.

## ¿Cómo se usa?

1. **¿Qué columnas hay que comprobar?** Por ejemplo, selecciona la columna `email`. Las filas con el mismo correo se consideran duplicadas. También puedes seleccionar varias columnas, como `brand + product_code` a la vez.

2. **Primero mira el recuento**: verás la respuesta a «¿Cuántas filas se eliminarán?» antes de que se borre nada.

3. **Limpia**: confirma y se eliminan las filas duplicadas. Se conserva el registro más antiguo de cada grupo y el resto se borra.

## Cosas que conviene saber

- **Es irreversible.** Las filas eliminadas no se pueden recuperar. Revisa siempre antes.
- **Muy rápido.** Termina en segundos incluso con millones de filas.
- Si hay filas vinculadas a otras tablas (clave foránea), el sistema te avisará: tendrás que resolver antes esas referencias.
