---
date: 2026-10-08
slug: project-costs
title: "Projektkosten unter Abrechnung"
kind: feature
summary: Die Abrechnung schlüsselt den laufenden Zeitraum jetzt nach Projekten auf – Rechenleistung, Datenbankspeicher, Dateispeicher, Egress und API-Anfragen – mit laufender und prognostizierter Summe.
---

## Sehen, was jedes Projekt kostet

**Abrechnung → Projektkosten** ist ein neuer Abschnitt, der für den laufenden
Abrechnungszeitraum zeigt, was sich aus der Nutzung jedes Projekts ergibt:

- **Rechenleistung** – jedes Projekt wird einer Rechenstufe zugeordnet (Micro, Small,
  Medium, Large, XL) und pro aktiver Stunde berechnet. Projekte auf gemeinsam genutzter
  Infrastruktur werden nach ihrer Datenbankgröße eingestuft; pausierte Projekte
  verursachen keine Rechenkosten mehr.
- **Datenbank- und Dateispeicher** – pro GB und Monat, anteilig für die Zeit, in der das
  Projekt im Zeitraum existierte.
- **Egress und API-Anfragen** – Egress wird pro GB gemessen; API-Anfragen werden
  je Million gezählt, sind derzeit aber in der Rechenleistung enthalten (der Preis ist null).

Jedes Projekt lässt sich in seine Einzelposten aufklappen, und die Fußzeile zeigt die **aktuellen**
und **prognostizierten** Kosten des Zeitraums mit einem Fortschrittsbalken für die verbleibenden Tage.
**Nutzungspreise anzeigen** listet die genauen Preise pro Stunde, pro GB und pro Anfrage
hinter den Zahlen auf.

Die Beträge sind zu den Standard-Nutzungspreisen berechnet. Tarife werden weiterhin zu ihrem
monatlichen Festpreis abgerechnet; die Aufschlüsselung zeigt, wie sich die Nutzung hinter diesem Preis
auf Ihre Projekte verteilt.

### Hinter den Kulissen

- Die Nutzung wird jetzt **pro Projekt** und nicht nur pro Team gemessen: API-Anfragen und
  Bandbreite werden dem in der Anfrage genannten Projekt zugeordnet, die Datenbankgröße
  wird alle sechs Stunden gemessen und der Dateispeicher pro Projekt durch den
  Speicherdurchlauf.
- Die Anzeige **Datenbankgröße** auf Teamebene unter Nutzung zeigt jetzt die tatsächliche
  Größe Ihrer Datenbanken, statt bei null zu bleiben.
