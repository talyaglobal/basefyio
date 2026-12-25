---
date: 2026-06-14
slug: live-everywhere-and-feedback
title: "Live-Aktualisierung überall, bearbeitbare Feedback-Kommentare und eine aufgeräumte CLI-Anmeldung"
kind: feature
version: v2.6.0
summary: Das gesamte Dashboard aktualisiert sich jetzt in Echtzeit ohne manuelles Neuladen, Feedback-Kommentare und Antworten lassen sich bearbeiten oder löschen, und die Anmeldeseite der basefyio-CLI wurde neu gestaltet.
---

## Live-Updates im gesamten Dashboard

Echtzeit gilt nicht mehr nur für das Datenraster. Jeder Projektbildschirm aktualisiert sich jetzt selbst, sobald sich etwas ändert – in jedem offenen Tab, auf jedem Gerät:

- **Tabellen** – Zeilen und Tabellenliste aktualisieren sich bei Einfügen, Ändern, Löschen und Schemaänderungen
- **Speicher** – Bucket- und Dateilisten aktualisieren sich bei Upload, Löschen und Bucket-Änderungen
- **Anmeldung** – die Nutzerliste aktualisiert sich, wenn Nutzer angelegt, bearbeitet oder entfernt werden
- **Backup & Export** – Cloud-Backups erscheinen, sobald sie fertig sind
- **Feedback** – neue Kommentare, Bearbeitungen, Statusänderungen und Löschungen erscheinen sofort

Öffnen Sie zwei Tabs, ändern Sie etwas in einem und beobachten Sie, wie der andere mithält – ohne Aktualisieren-Schaltfläche.

## Feedback-Kommentare bearbeiten und löschen

Kommentare und Antworten lassen sich jetzt **bearbeiten** und **löschen**:

- Autoren können ihre eigenen Kommentare bearbeiten (angezeigt mit dem Vermerk „bearbeitet“) und löschen
- Beim Löschen eines Kommentars bleiben die Antworten erhalten – der Thread bleibt intakt
- Jede Bearbeitung und Löschung wird im Aktivitätsverlauf des Feedbacks festgehalten

## Eine aufgeräumtere CLI-Anmeldung

Nach `basefyio login` zeigt die neu gestaltete Bestätigungsseite im Browser Angaben zu Rechner, CLI, Node und Plattform. Der verwirrende Countdown zum automatischen Schließen ist weg – die Seite sagt einfach, dass Sie den Tab schließen können.

## Verbesserte Zuverlässigkeit

- **Export und Wiederherstellung** eines Projekts beschädigen dessen Anmeldung nicht mehr – wiederhergestellte Projekte behalten funktionierende Logins, und Exporte werden zuverlässig abgeschlossen
- Die Wiederherstellung klappt beim ersten Versuch, ohne irreführende Warnung „already exists“
