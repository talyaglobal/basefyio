---
date: 2026-06-11
slug: external-database-access
title: "Externer Datenbankzugriff – mit pgAdmin, DBeaver und mehr verbinden"
kind: feature
version: v2.2.0
summary: Ihre Projektdatenbank ist jetzt von jedem externen SQL-Client erreichbar. Durchsuchen, abfragen und verwalten Sie Ihre Daten direkt mit pgAdmin, DBeaver, DataGrip, TablePlus oder psql.
---

## Von überall verbinden

Jedes basefyio-Projekt stellt seine Datenbank jetzt über einen externen Connection-Pooler-Endpunkt bereit. Sie können also Ihr bevorzugtes Datenbankwerkzeug verwenden – nicht jede Abfrage muss über das basefyio-Dashboard laufen.

**Unterstützte Werkzeuge:**

- **pgAdmin** – vollständige grafische Verwaltung Ihrer Datenbank
- **DBeaver** – universelles Datenbankwerkzeug (kostenlos und Open Source)
- **DataGrip** – Datenbank-IDE von JetBrains
- **TablePlus** – moderner, schlanker Datenbank-Client
- **psql** – Verbindung aus Ihrem Terminal
- **Jeder SQL-Client**, der das PostgreSQL-Wire-Protokoll spricht

---

## So verbinden Sie sich

1. Öffnen Sie Ihr Projekt im basefyio-Dashboard
2. Gehen Sie in der Seitenleiste zu **Verbindung**
3. Kopieren Sie die Felder **Host**, **Port**, **Datenbank**, **Nutzer** und **Passwort**
4. Fügen Sie sie in Ihren Datenbank-Client ein

Oder kopieren Sie die vollständige **Verbindungs-URI** und fügen Sie sie direkt ein – die meisten Werkzeuge unterstützen den Import per URI.

---

## Verbesserungen an der Verbindungsseite

Die Verbindungsseite enthält jetzt:

- Eine Schnellverbindungsanleitung **Externe Werkzeuge** mit Schritt-für-Schritt-Anweisungen für pgAdmin und DBeaver
- **Korrekten externen Hostnamen** – Verbindungszeichenfolgen zeigen jetzt den öffentlichen Endpunkt statt interner Adressen
- **Passwortverwaltung** – ein eigenes Datenbankpasswort direkt im Dashboard erzeugen oder festlegen

---

## Neue Dokumentation

In der Dokumentation gibt es jetzt eine eigene Anleitung **[Externer Datenbankzugriff](/docs/connect)** zu:

- Zugangsdaten finden
- Verbinden mit pgAdmin, DBeaver, DataGrip, TablePlus und dem Terminal
- Verbindungszeichenfolgen mit den ORMs Prisma und Drizzle
- Verhalten des Connection Poolings
- Bewährte Sicherheitspraktiken
