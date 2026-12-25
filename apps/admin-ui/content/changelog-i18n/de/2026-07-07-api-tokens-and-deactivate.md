---
date: 2026-07-07
slug: api-tokens-and-deactivate
title: "API-Tokens, Projekte deaktivieren, eigene Echtzeit-Seite und robustere Anmeldung"
kind: feature
version: v2.9.0
summary: Erstellen Sie API-Tokens mit begrenzten Berechtigungen, damit Agenten und Skripte Ihr Konto über die API steuern können, deaktivieren Sie Projekte, um einen Tarifplatz ohne Datenverlust freizugeben, verwalten Sie Echtzeit auf einer eigenen Seite und reparieren Sie einen defekten Auth-Realm mit einem Klick.
---

## API-Tokens – lassen Sie Agenten Ihr Konto steuern

**Konto → API-Tokens** ist eine neue Seite, auf der Sie **persönliche Zugriffstoken mit begrenzten Berechtigungen** (`bf_pat_…`) erstellen, mit denen ein Agent oder Skript
in Ihrem Namen über die REST-API handeln kann – ohne Anmeldung im Dashboard.

- **Feingranulare Berechtigungen.** Erteilen Sie nur, was das Token braucht: `projects:read`,
  `sql:run`, `storage:write`, `realtime:write`, `auth:read` und mehr, gruppiert
  nach Ressource mit *Alle auswählen* per Klick.
- **Einmal angezeigt.** Das Geheimnis wird nur ein einziges Mal bei der Erstellung angezeigt, danach wird
  ausschließlich sein Präfix gespeichert – wir bewahren einen SHA-256-Hash auf, nie das Token selbst.
- **Voller Lebenszyklus.** Rotieren Sie ein Token, um sein Geheimnis zu erneuern, oder widerrufen Sie es, um
  einen Agenten sofort auszusperren. Für kurzlebige Automatisierungen können Sie ein Ablaufdatum setzen.

Als erste Oberfläche für Tokens sind die **Echtzeit-Bindungen** angeschlossen – ein Agent mit einem
Token mit `realtime:write` kann Echtzeit für jede Tabelle in Ihren
Projekten ein- oder ausschalten. Mit der Zeit akzeptieren weitere Endpunkte Tokens.

Eine vollständige Anleitung finden Sie in der Dokumentation unter **API-Tokens**.

## Projekt deaktivieren – Platz freigeben, ohne Daten zu löschen

Sie brauchen Platz für ein neues Projekt, möchten ein altes aber noch nicht löschen? **Deaktivieren** Sie es.

- **Eingefroren, nicht weg.** Ein deaktiviertes Projekt ist für die Nutzung geschlossen, seine Daten,
  Anmeldung und Speicher bleiben jedoch unversehrt erhalten.
- **Zählt nicht zum Tarifkontingent.** Deaktivierte Projekte **zählen nicht** zum
  Projektlimit Ihres Tarifs, der freie Platz steht also sofort für ein neues
  Projekt zur Verfügung.
- **Mit einem Klick reaktivieren.** Holen Sie es jederzeit zurück – dafür ist nur ein
  freier Projektplatz nötig. Sind Sie an Ihrem Limit, weisen wir Sie auf ein Upgrade hin oder darauf,
  zuerst ein anderes Projekt zu löschen oder zu deaktivieren.
- **14 Tage Aufbewahrung.** Bleibt ein Projekt deaktiviert, wird es nach
  14 Tagen endgültig entfernt. Deaktivierte Projekte finden Sie unter **Deaktiviert** in der Projekt-Seitenleiste,
  direkt unter dem Papierkorb.

Aktive Projekte tragen jetzt ein neues **türkisfarbenes** Statusabzeichen; deaktivierte ein
neutrales **graues**, sodass Sie sie auf einen Blick unterscheiden.

## Eine eigene Seite für Echtzeit

Echtzeit ist aus den Einstellungen auf eine **eigene Projektseite** umgezogen, sodass die Verwaltung,
welche Tabellen und Collections Änderungsereignisse senden, im Vordergrund steht – und sie ist
jetzt per Skript über API-Tokens und Projekt-Service-Schlüssel steuerbar.

## Robustere Authentifizierung

- **Realm mit einem Klick reparieren.** Gerät das Auth-Backend eines Projekts in einen fehlerhaften Zustand,
  zeigt die Seite „Anmeldung“ nun einen klaren Fehler mit der Schaltfläche **Anmeldung reparieren**,
  die einen neuen Realm bereitstellt und das Projekt darauf umlenkt – ohne
  Support-Ticket.
- **Verständliche Fehler.** Auth-Aufrufe an ein nicht erreichbares Backend liefern jetzt ein sauberes
  502 statt eines verwirrenden 500, sodass das Dashboard reaktionsfähig bleibt.
