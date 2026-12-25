---
date: 2026-06-29
slug: auth-session-management
title: "Vollständige Authentifizierungs- und Sitzungsverwaltung – eine komplette Nutzerkonsole"
kind: feature
version: v2.7.0
summary: Die Projektauthentifizierung ist jetzt eine vollständige Identitätskonsole – eine reichhaltigere Nutzerliste mit Detailbereich pro Nutzer, realmweite aktive Sitzungen mit Widerruf per Klick, MFA-Verwaltung, konfigurierbare Brute-Force- und Passwortrichtlinien, Telefonnummern und echte Client-IPs mit Geolokalisierung.
---

## Eine echte Identitätskonsole für jedes Projekt

Die **Anmeldung** im Projekt ist von einer einfachen Nutzerliste zu einer vollständigen Identitätskonsole gewachsen – mit der Sitzungs- und Nutzerverwaltung, die Sie von einem gehosteten Auth-Anbieter erwarten. Alles befindet sich im Bildschirm **Anmeldung** Ihres Projekts, mit neuen Tabs neben den vorhandenen **Nutzer**, **Einstellungen**, **Anbieter** und **E-Mail**.

## Nutzer – reichhaltigere Liste und Detailbereich pro Nutzer

Die Tabelle **Nutzer** zeigt jetzt alles auf einen Blick:

- **Kopierbare UID** – die ID jedes Nutzers mit einem Klick
- **Telefonnummer**
- Status **E-Mail bestätigt**
- **Erstellt**-Datum und Kontostatus

Ein Klick auf eine Zeile öffnet einen **Detailbereich** mit dem vollständigen Bild eines Nutzers:

- Nutzer-UID, E-Mail-Bestätigung, Telefon und Telefonbestätigung, Status
- Zeitstempel für **Erstellt** und **zuletzt angemeldet**
- **Anzahl aktiver Sitzungen** und die **Anmeldeanbieter** des Nutzers (E-Mail sowie verknüpfte OAuth-Identitäten wie Google oder GitHub)
- Aktionen per Klick: **Bearbeiten**, **Passwort festlegen**, **Passwort-Wiederherstellung senden**, **Bestätigungs-E-Mail senden**, **MFA-Einrichtung verlangen** und **Nutzer löschen**
- Die **Sitzungsliste** des Nutzers mit **Widerrufen** je Sitzung und **Von allen Sitzungen abmelden**

## Sitzungen – sehen und steuern, wer angemeldet ist

Ein neuer Tab **Sitzungen** listet **jede aktive Sitzung aller Nutzer** im Projekt auf, mit Nutzer, IP-Adresse, **Standort**, verwendeten Clients sowie Start- und letzter Zugriffszeit. Sie können **jede Sitzung widerrufen**, und zwar sofort.

Damit das wirklich nützlich ist:

- **Echte Client-IPs** – Anmeldung und Registrierung über das SDK leiten jetzt die echte IP des Endnutzers an den Auth-Server weiter, sodass Sitzungen die tatsächliche Client-Adresse statt einer internen Dienstadresse erfassen.
- **Geolokalisierung** – jede Sitzung wird nach bestem Bemühen mit **Stadt, Land** aus ihrer IP ergänzt (private Adressen erscheinen als `internal`). Neue Sitzungen, die nach diesem Release entstehen, zeigen echte IPs und Standorte.

## MFA – Verwaltung der Multi-Faktor-Authentifizierung

Ein neuer Tab **MFA** listet jeden Nutzer mit eingerichtetem Faktor (Authenticator-App / Sicherheitsschlüssel) samt Faktortyp und Einrichtungsdatum. Von hier aus können Sie:

- **Einen Faktor entfernen**, um die MFA eines Nutzers zurückzusetzen (er richtet sie bei der nächsten Anmeldung neu ein)
- Für jeden Nutzer im Detailbereich die **MFA-Einrichtung verlangen** – er wird bei der nächsten Anmeldung aufgefordert, einen Authenticator einzurichten

## Richtlinien – Brute-Force-Schutz und Passwortregeln

Ein neuer Tab **Richtlinien** schreibt die Sicherheitsrichtlinie direkt in Ihr Projekt:

- **Brute-Force / Sperrung** – Schutz aktivieren und maximale Fehlanmeldungen, Wartezeit-Schritte, maximale Wartezeit und dauerhafte Sperrung einstellen
- **Passwortrichtlinie** – Mindestlänge, erforderliche Zeichenklassen (Großbuchstabe, Kleinbuchstabe, Ziffer, Sonderzeichen), **Passwortverlauf** (wie viele frühere Passwörter gemerkt werden) und **Ablauf** in Tagen

## Komfort

- Der Detailbereich eines Nutzers öffnet sich jetzt als echtes Overlay, das korrekt über der oberen Navigation liegt.

Öffnen Sie in einem beliebigen Projekt **Anmeldung → Sitzungen**, melden Sie sich auf einem anderen Gerät an und sehen Sie, wie die Sitzung mit ihrem Standort erscheint. Probieren Sie dann **Widerrufen** oder **Von allen Sitzungen abmelden**.
