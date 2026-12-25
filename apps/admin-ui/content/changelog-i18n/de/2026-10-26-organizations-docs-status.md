---
date: 2026-10-26
slug: organizations-docs-status
title: Organisationen, eine eigene Dokumentationsseite und eine Statusseite mit Monatsverlauf
kind: feature
version: v2.9.1
summary: Teams werden zu Organisationen mit eigenen Seiten und Berechtigungen je Rolle, die Dokumentation zieht zu docs.basefyio.com um, und status.basefyio.com zeigt jede Komponente mit ihren Prüfungen, einem Verlauf Monat für Monat und Störungs-E-Mails, die Sie abonnieren können.
---

## Organisationen

Ihr Team ist jetzt eine **Organisation**: Sie hat eine öffentliche Adresse unter `/dashboard/org/…`, eine Art (Unternehmen, Start-up, Agentur, Bildung, Non-Profit, Open Source, privat), Beschreibung, Website und Logo sowie eigene Seiten Übersicht, Projekte, Mitglieder, Abrechnung und Einstellungen. Die alten Links zu Team und Abrechnung funktionieren weiter und leiten dorthin. Admins und Mitglieder erhalten **Berechtigungen je Rolle** (Projekte erstellen, löschen, wiederherstellen und verschieben; Mitglieder einladen und entfernen; Integrationen; Abrechnung; Datenbankpasswort zurücksetzen), die der Eigentümer auf der Seite Mitglieder festlegt. **Jedes Mitglied kann ein deaktiviertes Projekt** wieder aktivieren, nicht nur der Ersteller.

## Dokumentation

Die Dokumentation liegt jetzt unter **https://docs.basefyio.com** mit denselben Anleitungen (Data Engine, Verbinden, Echtzeit, Authentifizierung, Speicher, API, SDK, CLI, Sicherheit & RLS, Self-Hosting). Jede alte Adresse `basefyio.com/docs/…` leitet dauerhaft weiter, und das Doku-Menü im Dashboard zeigt auf die neue Website.

## Statusseite

**https://status.basefyio.com** ist jetzt selbst die Statusseite. Sie zeigt die sechs geprüften Komponenten (API, Dashboard, Anmeldung, Datenbank-Endpunkt, Speicher, Echtzeit) mit dem, was jede Prüfung abdeckt, ein Quadrat pro Tag zum Darüberfahren, die Verfügbarkeit des Monats gegenüber ihrem Ziel und eine Monatsnavigation: Jeder Monat wird an seinem Ende festgehalten und bleibt. Auch Projektbereitstellung, Backups, Abrechnung, Website und E-Mail-Zustellung erscheinen, mit dem Zustand, den eine offene Störung ihnen gibt. Mit **Updates abonnieren** erhalten Sie eine E-Mail, wenn eine Störung beginnt, sich ändert oder behoben ist (bestätigen Sie zuerst die Adresse; jede E-Mail hat einen Abmeldelink), und **Problem melden** erreicht den Support direkt. Ihre Abrechnungsseite zeigt die Verfügbarkeit des Monats für die abgedeckten Indikatoren.

## Außerdem

- API-Antworten tragen jetzt die Header `RateLimit-Limit`, `RateLimit-Remaining` und `RateLimit-Reset`, damit Clients ihr Tempo anpassen können; die Limits werden vorerst beobachtet, nicht durchgesetzt.
- Schreibgeschützte Datenbankrollen, die bei nach dem 20.10.2026 erstellten Projekten fehlten, wurden automatisch wiederhergestellt.
- Die Plattformversion wird unter `GET /api/health` gemeldet und unten in der Dashboard-Seitenleiste angezeigt.
