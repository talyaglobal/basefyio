---
date: 2026-06-02
slug: performance-and-observability
title: CLI más rápida, aprovisionamiento resistente y panel completo de observabilidad
kind: improvement
version: v1.2.1
summary: El arranque de la CLI es casi instantáneo gracias a la división del código, la creación de realms de Keycloak se reintenta sola y el panel Management incluye ahora Google Search Console, Google Analytics, los ingresos de Stripe e informes por correo configurables.
---

## Rendimiento de la CLI

Cada comando `bf` arranca ahora en menos de 80ms gracias a la carga diferida de módulos y a la división del código. Durante `bf login` el navegador se abre en paralelo a la importación de los módulos, así que ves la salida antes.

## Resistencia ante Keycloak

La creación de proyectos comprueba ahora el estado de Keycloak antes de aprovisionar las bases de datos. Si Keycloak tiene un fallo pasajero, la creación del realm se reintenta hasta 3 veces con espera exponencial. Los mensajes de error incluyen ahora la causa real en lugar del genérico «Failed to provision authentication realm».

## Observabilidad en Management

El panel Management gana cuatro pestañas nuevas:

- **Search Console**: clics, impresiones, CTR, posición media, principales consultas, principales páginas y desglose por dispositivo y país
- **Analytics (GA4)**: sesiones, usuarios, páginas vistas, tasa de rebote, duración media, principales páginas, fuentes de tráfico y gráficos por dispositivo y país
- **Stripe**: ingresos (netos, brutos y comisiones), MRR, suscripciones activas, cargos recientes y facturas con enlaces en PDF
- **Informes por correo**: configura resúmenes automáticos diarios, semanales, mensuales o anuales y elige el contenido (usuarios, proyectos, equipos, Search Console, Analytics, Stripe)

## Panel

- Vista «All Teams» en la cabecera y en todas las páginas
- Etiquetas con el número de proyectos por miembro en la página Equipo
- Tarjetas de estadísticas con efecto de cristal en todos los paneles
