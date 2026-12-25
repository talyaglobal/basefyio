---
date: 2026-06-02
slug: performance-and-observability
title: Schnellere CLI, robuste Bereitstellung und vollständiges Observability-Dashboard
kind: improvement
version: v1.2.1
summary: Die CLI startet dank Code-Splitting fast sofort, die Erstellung von Keycloak-Realms wird automatisch wiederholt, und der Verwaltungsbereich enthält jetzt Google Search Console, Google Analytics, Stripe-Umsätze und konfigurierbare E-Mail-Berichte.
---

## CLI-Leistung

Jeder `bf`-Befehl startet jetzt dank verzögertem Laden von Modulen und Code-Splitting in unter 80ms. Bei `bf login` öffnet sich der Browser parallel zum Laden der Module, sodass Sie die Ausgabe schneller sehen.

## Robustheit gegenüber Keycloak

Vor dem Bereitstellen der Datenbanken prüft die Projekterstellung jetzt, ob Keycloak gesund ist. Hat Keycloak eine vorübergehende Störung, wird die Realm-Erstellung bis zu 3-mal mit exponentiellem Backoff wiederholt. Fehlermeldungen nennen jetzt die eigentliche Ursache statt des allgemeinen „Failed to provision authentication realm“.

## Observability in der Verwaltung

Der Verwaltungsbereich hat vier neue Tabs bekommen:

- **Search Console** – Klicks, Impressionen, CTR, durchschnittliche Position, Top-Suchanfragen, Top-Seiten, Aufschlüsselung nach Gerät und Land
- **Analytics (GA4)** – Sitzungen, Nutzer, Seitenaufrufe, Absprungrate, durchschnittliche Dauer, Top-Seiten, Zugriffsquellen, Diagramme nach Gerät und Land
- **Stripe** – Umsatz (netto/brutto/Gebühren), MRR, aktive Abonnements, letzte Belastungen, Rechnungen mit PDF-Links
- **E-Mail-Berichte** – tägliche, wöchentliche, monatliche oder jährliche automatische Zusammenfassungen mit wählbarem Inhalt konfigurieren (Nutzer, Projekte, Teams, Search Console, Analytics, Stripe)

## Dashboard

- Ansicht „Alle Teams“ in der Kopfzeile und auf allen Seiten
- Abzeichen mit der Projektanzahl je Mitglied auf der Teamseite
- Statistikkarten im Glassmorphism-Look auf allen Dashboards
