---
date: 2026-06-30
slug: app-builder-flows-migrations
title: "App Builder, Abläufe, Schemamigrationen und verschlüsselte Zugangsdaten"
kind: feature
version: v2.8.0
summary: "Machen Sie aus einer Tabellenkalkulation mit dem neuen App Builder echte Datenbanktabellen, automatisieren Sie Arbeit mit Abläufen, entwickeln Sie Ihr Schema mit geplanten Migrationen weiter und seien Sie beruhigt: Die Datenbank-Zugangsdaten der Projekte werden jetzt verschlüsselt gespeichert."
---

## App Builder – von der Tabellenkalkulation zum echten Backend

Der neue **App Builder** (linke Seitenleiste) macht aus einer Excel-/CSV-Datei ein funktionierendes Datenmodell:

- Laden Sie eine Tabellenkalkulation hoch – die Blätter werden in Tabellen mit abgeleiteten Spaltentypen überführt.
- Ein Fachgebiet (CRM, Lager, Bestellungen, HR…) wird erkannt und ein Standardsatz an Rollen und Navigation vorgeschlagen.
- Prüfen und **genehmigen** Sie das Modell und **generieren** Sie dann echte relationale Tabellen (mit Row Level Security und Grants) in ein beliebiges Projekt – sie erscheinen sofort in den **Daten**-Ansichten des Projekts.

## Abläufe – Automatisierung über eine Warteschlange

Jedes Projekt hat jetzt einen Tab **Abläufe**: Legen Sie einen Auslöser fest (manuell, Webhook, Zeitplan) und eine geordnete Liste von Aktionen (`log`, ausgehend `http.request`), die asynchron in einem Hintergrund-Worker laufen, mit vollständigem Ausführungsverlauf. Ausgehende Anfragen sind gegen SSRF geschützt.

## Schemamigrationen

Ihr Datenmodell hat sich geändert? **Aus Excel synchronisieren**, dann eine Migration **planen** – basefyio vergleicht das generierte Schema mit dem neuen, stuft jede Änderung als sicher / zu prüfen / destruktiv ein und **wendet sie an**, und zwar in einer Transaktion (destruktive Änderungen erfordern eine ausdrückliche Bestätigung).

## Sicherheit

- **Die Datenbank-Zugangsdaten der Projekte werden jetzt verschlüsselt gespeichert** (AES-256-GCM) und bei der Nutzung transparent entschlüsselt – an Ihrer Verbindung ändert sich nichts.
- Die SQL-Ausführung verwendet jetzt pro Projekt eine gepoolte Verbindung wieder und bringt eine verschärfte Sperrliste für Anweisungen mit.
- Läuft Ihre Sitzung tatsächlich ab, gelangen Sie direkt zu einer sauberen Anmeldung statt auf einen hängenden Bildschirm.

## Tarifberechtigungen

Tarife können Funktionen jetzt pro Projekt freischalten, sodass Pakete und Limits auf der gesamten Plattform einheitlich durchgesetzt werden.
