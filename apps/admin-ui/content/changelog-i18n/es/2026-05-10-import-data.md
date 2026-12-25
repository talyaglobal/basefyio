---
date: 2026-05-10
slug: import-data-wizard
title: Importa archivos CSV y Excel directamente a tu tabla
kind: feature
version: v1.0.0
summary: Arrastra y suelta tus archivos CSV o Excel, asigna las columnas e importa. Sin necesidad de SQL.
---

Ya no necesitas escribir SQL para importar un archivo CSV o Excel a tu tabla.

Haz clic en el botón **Importar datos** del Editor de tablas, arrastra y suelta tu archivo, y nosotros nos encargamos del resto.

## ¿Cómo funciona?

1. **Selecciona tu archivo**: arrastra y suelta archivos CSV, TSV o Excel. Se admiten varios archivos.

2. **Configura los ajustes**: los tipos de columna se detectan automáticamente. Añade los datos a una tabla existente o crea una nueva. Puedes indicar a mano qué columna va a cada sitio.

3. **Inicia la importación**: sigue en tiempo real cuántas filas se han escrito con una barra de progreso. Puedes cancelar en cualquier momento.

4. **¡Listo!** Consulta la duración, la tasa de éxito y la lista de las filas que hayan fallado.

## ¿Qué pasa si un registro ya existe?

Si tu archivo contiene filas que entran en conflicto con registros existentes de la tabla, te ofrecemos tres opciones:

- **Omitir**: conserva el registro existente e ignora el nuevo
- **Sobrescribir**: actualiza con los datos nuevos
- **Dar error**: detiene la operación si hay un conflicto

## No te preocupes por los archivos grandes

Incluso archivos de cientos de megabytes se importan sin problemas. Las filas fallidas se escriben en un archivo de informe aparte: puedes descargarlo y ver por qué se rechazaron.
