---
date: 2026-06-09
slug: dashboard-realtime-and-ux
title: "Echtzeit-Dashboard, neuer Tabelleneditor und bessere Bedienung"
kind: improvement
version: v2.1.0
summary: Alle Dashboard-Seiten aktualisieren sich jetzt in Echtzeit ohne Neuladen. Der Tabelleneditor ist übersichtlicher und bietet mehr Platz für Daten. Dazu neue Changelog-Hinweise, klügere Import-Dialoge und Verbesserungen im Detail.
---

## Echtzeit überall

Das gesamte Dashboard spiegelt Änderungen jetzt sofort wider, ohne dass Sie die Seite neu laden müssen.

- **Ordner und Tags** werden jetzt über Echtzeit-Ereignisse übertragen. Erstellen, Umbenennen oder Löschen eines Ordners oder Tags ist sofort für alle Teammitglieder sichtbar.
- Das **Haupt-Dashboard** aktualisiert Projektzahlen, Mitgliederlisten und Statistiken automatisch bei jeder Teamaktivität.
- **Abrechnung, Team-Einstellungen und alle anderen Seiten** bleiben über das gemeinsame Echtzeit-Ereignissystem synchron.

---

## Neuer Tabelleneditor

Der Tabelleneditor hat ein überarbeitetes Layout bekommen, das den Datenbereich maximiert:

- Die eigenständige Überschrift „Tabelleneditor“ wurde entfernt, um vertikalen Platz zurückzugewinnen.
- Die Aktionsschaltflächen (Daten importieren, Duplikate bereinigen, Neue Tabelle) sind jetzt in die Tab-Leiste integriert und sitzen kompakt neben Ihren offenen Tabellen-Tabs.
- Das Datenraster ist jetzt höher und präsenter.

---

## Changelog-Hinweis

Sobald ein neuer Changelog-Eintrag veröffentlicht wird, erscheint unten rechts auf jeder Dashboard-Seite ein neues Popup „Neuigkeiten“.

- Ein Klick auf das Popup öffnet den vollständigen Changelog-Eintrag.
- Schließen Sie es mit der X-Schaltfläche, und es erscheint für diesen Eintrag nicht wieder.
- Während eines laufenden Imports blendet sich das Popup automatisch aus, um Überlappungen zu vermeiden.

---

## Stabiler Import-Dialog

Der Supabase-Importdialog lässt sich während eines laufenden Imports nicht mehr versehentlich schließen:

- Ein Klick außerhalb des Dialogs oder die Escape-Taste schließt ihn während des Imports nicht mehr.
- Die Schaltfläche zum Minimieren (−) bleibt, um den Import bewusst in den Hintergrund zu verlegen.

---

## NoSQL-Collections

basefyio enthält jetzt einen vollwertigen NoSQL-Dokumentspeicher auf Basis von PostgreSQL JSONB – ohne externe Datenbank.

- **Collections-Editor**: Eine neue eigene Oberfläche in jedem Projekt, in der Sie Collections anlegen, JSON-Dokumente einfügen, mit Filtern abfragen und Indizes verwalten – alles im Dashboard.
- **CRUD-Operationen**: Einzelne oder viele Dokumente einfügen, teilweise aktualisieren (zusammenführen) oder vollständig ersetzen, nach ID oder per Filter löschen.
- **Abfragen**: Dokumente mit JSON-Syntax filtern (z. B. `{"status":"active"}`), nach beliebigem Feld sortieren, bestimmte Felder auswählen und Ergebnisse seitenweise laden.
- **Indexverwaltung**: Legen Sie Indizes auf Dokumentfelder direkt in der Oberfläche an, für schnellere Abfragen.
- **Öffentliche REST-API**: Jede Collection-Operation ist über die öffentliche REST-API unter `/rest/v1/collections/...` mit API-Schlüssel-Authentifizierung und Row-Level-Security-Unterstützung verfügbar.
- **Aktivitätsprotokoll**: Alle Collection-Operationen (create, drop, insert, update, delete) werden im Aktivitätsverlauf des Projekts protokolliert.

---

## Weitere Verbesserungen

- **Schutz des Standardteams**: Ihr persönliches (Standard-)Team lässt sich nicht mehr in der Oberfläche löschen. Umbenennen funktioniert weiterhin.
- **Kürzel für die Löschbestätigung**: Ein Klick auf den fett gedruckten Projektnamen im Bestätigungsdialog füllt jetzt direkt das Eingabefeld aus, statt in die Zwischenablage zu kopieren.
- **Papierkorbzähler**: Der Papierkorb in der Seitenleiste zeigt immer die Anzahl an, auch wenn er leer ist.
- **Papierkorb aller Teams**: Gelöschte Projekte werden jetzt korrekt angezeigt, wenn „Alle Teams“ ausgewählt ist.
