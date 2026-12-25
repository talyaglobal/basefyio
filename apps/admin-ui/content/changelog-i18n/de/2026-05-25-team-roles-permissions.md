---
date: 2026-05-25
slug: team-roles-permissions
title: Teamrollen und feingranulare Berechtigungssteuerung
kind: feature
version: v1.2.0
summary: Teams haben jetzt drei Rollen (Eigentümer, Admin und Mitglied) mit einer vollständig anpassbaren Berechtigungsmatrix. Jeder Teameigentümer kann genau festlegen, was Admins und Mitglieder dürfen.
---

Die Verwaltung eines Teams war früher alles oder nichts. Man war entweder Eigentümer mit voller Kontrolle oder ein Mitglied, das fast alles tun konnte außer das Team selbst zu verwalten. Das schuf ein echtes Problem: Man konnte Verantwortung nicht delegieren, ohne zu viel Zugriff zu geben.

Das ändert sich heute.

## Was ist neu?

### Drei Rollen statt zwei

Jedes Team hat jetzt drei unterschiedliche Rollen:

- **Owner** — Volle Kontrolle. Nur diese Rolle kann das Team löschen, die Inhaberschaft übertragen oder Rollenberechtigungen ändern.
- **Admin** — Ein vertrauenswürdiges Mitglied, das das Tagesgeschäft führt: Personen einladen, Integrationen verbinden, Projekte erstellen und löschen.
- **Member** — Kann in Projekten arbeiten, hat aber standardmäßig keinen administrativen Zugriff.

Um die Rolle eines Mitglieds zu ändern, klicken Sie in den Team-Einstellungen auf das Rollen-Dropdown neben seinem Namen.

---

### Berechtigungsmatrix je Team

Das ist die eigentliche Stärke. Jeder Teameigentümer erhält in den Team-Einstellungen ein Panel **Rollenberechtigungen** — eine Tabelle, in der Sie genau umschalten, was jede Rolle darf.

Berechtigungen sind in drei Kategorien gruppiert:

**Team-Einstellungen**
- Team umbenennen
- Mitglieder (erneut) einladen
- Mitglieder entfernen
- Integrationen verwalten (GitHub, Vercel)

**Projekte**
- Projekte erstellen
- Projekte löschen
- Gelöschte Projekte wiederherstellen
- Projekte zwischen Teams verschieben

**Abrechnung**
- Abrechnung & Rechnungen ansehen
- Tarife & Zahlungen verwalten

Jede Berechtigung lässt sich für die Rollen Admin und Member unabhängig umschalten. Owner hat immer vollen Zugriff — diese Spalte ist gesperrt.

Klicken Sie nach Änderungen unten rechts auf **Änderungen speichern**. Nichts wird gespeichert, bevor Sie ausdrücklich bestätigen.

---

### Sinnvolle Standardwerte

Wenn Sie ein neues Team erstellen oder auf diese Version aktualisieren, gelten diese Standardwerte:

| Berechtigung | Admin | Member |
|---|---|---|
| Team umbenennen | ✓ | — |
| Mitglieder einladen | ✓ | — |
| Mitglieder entfernen | ✓ | — |
| Integrationen verwalten | ✓ | — |
| Projekte erstellen | ✓ | ✓ |
| Projekte löschen | ✓ | — |
| Projekte wiederherstellen | ✓ | — |
| Projekte verschieben | ✓ | — |
| Abrechnung ansehen | ✓ | — |
| Abrechnung verwalten | — | — |

Das sind nur Standardwerte. Jeder Teameigentümer kann sie an seinen Arbeitsablauf anpassen.

---

### Was das ermöglicht

Ein paar reale Szenarien, die dadurch möglich werden:

- **Freelancer mit Kunden**: Machen Sie Ihren Kunden zum Member, bei dem nur „Projekte erstellen“ aktiviert ist. Er kann Projekte erstellen, aber weder Abrechnung noch Integrationen anfassen.
- **Agentur mit Entwicklern**: Befördern Sie erfahrene Entwickler zu Admins, damit sie Teammitglieder einladen und Integrationen verwalten können, während die Abrechnung bei Ihnen bleibt.
- **Offenes Team**: Aktivieren Sie alle Berechtigungen für Mitglieder, wenn Sie allen gleichermaßen vertrauen — das System zwingt Ihnen keine Hierarchie auf.

---

### Zugriffskontrolle für Integrationen

Bisher konnte jedes Teammitglied GitHub- und Vercel-Integrationen verbinden oder trennen. Das führte dazu, dass jemand versehentlich eine gemeinsame Integration trennte.

Jetzt folgt die Integrationsverwaltung der Berechtigungsmatrix. Nur Nutzer mit der Berechtigung „Integrationen verwalten“ können verbinden oder trennen. Alle anderen können die verbundenen Integrationen weiterhin *nutzen* — sie können sie nur nicht ändern.

---

## Technische Hinweise

- Berechtigungen werden je Team in der Datenbank gespeichert, nicht global. Jedes Team hat seine eigene Konfiguration.
- Die Berechtigungsprüfung geschieht sowohl im Backend (die API lehnt unbefugte Anfragen ab) als auch im Frontend (Schaltflächen sind für Nutzer ohne Zugriff ausgeblendet).
- Bestehende Teams erhalten bei der Datenbankmigration automatisch Standardzeilen für Berechtigungen — keine manuelle Einrichtung nötig.
- Die Rolle Owner ist fest mit allen Berechtigungen versehen und kann nicht eingeschränkt werden.
