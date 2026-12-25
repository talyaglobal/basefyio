---
date: 2026-06-12
slug: daily-auto-backups
title: "Tägliche automatische Backups mit 7 Tagen Aufbewahrung"
kind: feature
version: v2.3.1
summary: Jedes aktive Projekt wird jetzt einmal täglich automatisch gesichert. Die Backups der letzten 7 Tage werden aufbewahrt; ältere werden automatisch entfernt, damit der Speicher nicht anwächst.
---

## Automatische tägliche Backups

Jedes aktive Projekt erhält jetzt ein **tägliches Backup um 03:00 UTC** – ohne Einrichtung:

- **Datenbank** – vollständiger SQL-Dump Ihrer Projektdatenbank
- **Anmeldung** – Realm-Konfiguration und Nutzer
- **Projektkonfiguration** – Metadaten und Einstellungen

Speicherdateien werden nicht in die Backups dupliziert: Sie liegen bereits im Objektspeicher, und das entscheidende Verlustrisiko, gegen das ein Backup schützt, betrifft die Datenbank.

## 7 Tage Aufbewahrung

Automatische Backups werden **7 Tage** aufbewahrt und dann automatisch entfernt. Manuelle Exporte behalten ihre bisherige Lebensdauer von 24 Stunden. Ihr Speicher bleibt begrenzt – jederzeit etwa 7 Backups pro Projekt.

## Wiederherstellen im Dashboard

Automatische Backups erscheinen unter **Backup & Export → Cloud-Backups** neben den manuellen Exporten, mit dem Abzeichen **Auto** markiert. Die Wiederherstellung funktioniert genauso:

- **In das bestehende Projekt** wiederherstellen (überschreiben) oder
- **als neues Projekt** wiederherstellen

Jedes Backup und jede Bereinigung wird im Aktivitätsprotokoll des Projekts festgehalten.
