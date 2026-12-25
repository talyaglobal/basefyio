---
date: 2026-06-12
slug: realtime-data-changes
title: "Echtzeit – Live-Ereignisse für INSERT/UPDATE/DELETE in Ihrer App"
kind: feature
version: v2.4.0
summary: Echtzeit ist da. Aktivieren Sie es pro Tabelle oder Collection und abonnieren Sie dann aus Ihrer App mit bf.realtime.subscribe() – jedes Einfügen, Ändern und Löschen wird sofort an verbundene Clients übertragen.
---

## Datenänderungen abonnieren

Ihre App kann jetzt live auf Datenbankänderungen reagieren:

```ts
const sub = bf.realtime.subscribe(
  { table: 'orders', event: 'INSERT' },
  (change) => console.log('new order:', change.new),
);
```

Funktioniert für relationale **Tabellen** und NoSQL-**Collections**, optional gefiltert nach Änderungstyp (`INSERT`, `UPDATE`, `DELETE` oder `*`). Das SDK verbindet sich automatisch neu; ohne SDK funktioniert auch ein einfaches `EventSource`.

## Pro Entität aktivieren

Standardmäßig wird nichts gesendet. Aktivieren Sie Echtzeit pro Tabelle oder Collection unter **Einstellungen → Echtzeit** in Ihrem Projekt – dasselbe Modell der ausdrücklichen Veröffentlichung, das Supabase verwendet. Änderungsereignisse enthalten die vollständigen Zeilendaten; mit dem Aktivieren einer Entität stimmen Sie also zu, ihre Zeilen an Inhaber von API-Schlüsseln zu senden.

## Was Ereignisse auslöst

- Schreibzugriffe über die REST-API (`/api/rest/v1/{table}`)
- Schreibzugriffe über das SDK (`bf.from(...)`, Collections, Dokumente)
- Änderungen im Tabelleneditor und an Collections im Dashboard

Reines SQL aus dem SQL-Editor wird in dieser Version nicht gesendet (Ereignisse entstehen auf der API-Ebene).

## Dokumentation

Vollständige Anleitung: [basefyio.com/docs/realtime](https://basefyio.com/docs/realtime)
