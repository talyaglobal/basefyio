---
date: 2026-10-08
slug: project-costs
title: "Costes de cada proyecto en Facturación"
kind: feature
summary: Facturación desglosa ahora el periodo actual proyecto a proyecto (cómputo, almacenamiento de base de datos, almacenamiento de archivos, tráfico saliente y solicitudes a la API), con los totales acumulados y previstos.
---

## Mira cuánto cuesta cada proyecto

**Facturación → Costes del proyecto** es una sección nueva que muestra, para el
periodo de facturación actual, cuánto suma el uso de cada proyecto:

- **Cómputo**: cada proyecto se clasifica en un nivel de cómputo (Micro, Small,
  Medium, Large, XL) y se factura por hora activa. Los proyectos en
  infraestructura compartida se dimensionan según el tamaño de su base de datos;
  los proyectos en pausa dejan de acumular cómputo.
- **Almacenamiento de base de datos y de archivos**: por GB-mes, prorrateado según
  el tiempo que el proyecto existió dentro del periodo.
- **Tráfico saliente y solicitudes a la API**: el tráfico saliente se mide por GB;
  las solicitudes a la API se cuentan por millón, pero de momento están incluidas
  en el cómputo (la tarifa es cero).

Cada proyecto se despliega en sus partidas, y el pie muestra los costes
**actuales** y **previstos** del periodo, con una barra de progreso de los días
que quedan. **Mostrar tarifas de uso** enumera las tarifas exactas por hora, por
GB y por solicitud que hay detrás de las cifras.

Las cifras se calculan con las tarifas de uso estándar. Los planes se siguen
facturando a su precio mensual fijo; el desglose muestra cómo se reparte entre tus
proyectos el uso que hay detrás de ese precio.

### Entre bastidores

- El uso se mide ahora **por proyecto** además de por equipo: las solicitudes a la
  API y el ancho de banda se atribuyen al proyecto que indica la solicitud, el
  tamaño de la base de datos se mide cada seis horas y el almacenamiento de
  archivos se mide por proyecto en la pasada de almacenamiento.
- El medidor **Tamaño de la base de datos** del equipo, en Uso, refleja ahora el
  tamaño real de tus bases de datos en lugar de quedarse en cero.
