---
date: 2026-05-10
slug: import-data-wizard
title: CSV- und Excel-Dateien direkt in Ihre Tabelle importieren
kind: feature
version: v1.0.0
summary: Ziehen Sie Ihre CSV- oder Excel-Dateien hinein, ordnen Sie die Spalten zu und importieren Sie. Ohne SQL.
---

Sie müssen kein SQL mehr schreiben, um eine CSV- oder Excel-Datei in Ihre Tabelle zu importieren.

Klicken Sie im Tabelleneditor auf **Daten importieren** und ziehen Sie Ihre Datei hinein – den Rest erledigen wir.

## Wie funktioniert das?

1. **Datei auswählen** – Ziehen Sie CSV-, TSV- oder Excel-Dateien hinein. Mehrere Dateien werden unterstützt.

2. **Einstellungen festlegen** – Spaltentypen werden automatisch erkannt. Fügen Sie in eine vorhandene Tabelle ein oder erstellen Sie eine neue. Sie können selbst zuordnen, welche Spalte wohin gehört.

3. **Import starten** – Verfolgen Sie mit einem Fortschrittsbalken in Echtzeit, wie viele Zeilen geschrieben wurden. Sie können jederzeit abbrechen.

4. **Fertig!** – Sie sehen Dauer, Erfolgsquote und eine Liste der fehlgeschlagenen Zeilen.

## Was passiert, wenn ein Datensatz schon existiert?

Enthält Ihre Datei Zeilen, die mit vorhandenen Datensätzen der Tabelle in Konflikt stehen, bieten wir drei Möglichkeiten:

- **Überspringen** – Den vorhandenen Datensatz behalten, den neuen ignorieren
- **Überschreiben** – Mit den neuen Daten aktualisieren
- **Fehler auslösen** – Den Vorgang bei einem Konflikt abbrechen

## Keine Sorge wegen großer Dateien

Auch Dateien mit Hunderten von Megabytes werden problemlos importiert. Fehlgeschlagene Zeilen werden in eine separate Berichtsdatei geschrieben – Sie können sie herunterladen und sehen, warum sie abgelehnt wurden.
