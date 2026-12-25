---
date: 2026-05-12
slug: realtime-notifications
title: Benachrichtigungen kommen jetzt in Echtzeit
kind: feature
version: v1.0.2
summary: Neues Feedback, ein Kommentar oder eine Statusänderung? Sie werden jetzt sofort benachrichtigt.
---

Bisher mussten Sie, wenn ein Nutzer Feedback gesendet hatte, die Seite neu laden oder ein paar Sekunden warten, um es zu sehen.

Damit ist Schluss. Sobald etwas passiert, klingelt Ihre Benachrichtigungsglocke – ohne Warten.

## Welche Ereignisse lösen Echtzeit-Benachrichtigungen aus?

- **Neues Feedback eingegangen** – Wird sofort an die Admins zugestellt.
- **Feedback-Status geändert** – Sichtbar für den Verfasser des Feedbacks und die Admins.
- **Neuer Kommentar** – Eine Vorschau des Kommentars erscheint in der Benachrichtigung.

## Wie schnell ist das?

Bisher gab es im Schnitt 15 Sekunden Verzögerung. Jetzt ist es weniger als 1 Sekunde. Wirklich in Echtzeit.

## Was, wenn etwas schiefgeht?

Wenn Sie Echtzeit-Benachrichtigungen abschalten müssen, geht das über eine Umgebungsvariable, ohne die App neu zu deployen. Sind sie deaktiviert, kommen keine Benachrichtigungen an, die App funktioniert aber normal – Änderungen sehen Sie dann nach dem Neuladen der Seite.
