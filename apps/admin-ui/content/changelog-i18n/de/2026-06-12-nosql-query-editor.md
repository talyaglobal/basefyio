---
date: 2026-06-12
slug: nosql-query-editor
title: "Abfrageeditor für NoSQL-Projekte – JS-Abfragen und Aggregationspipelines"
kind: feature
version: v2.3.0
summary: NoSQL-Projekte bekommen einen vollwertigen Abfrageeditor. Schreiben Sie JS-Abfragen im SDK-Stil gegen Entitäten und Collections und führen Sie Aggregationspipelines im MongoDB-Stil auf Engines aus, die sie unterstützen – alles im Dashboard.
---

## JS-Abfragemodus

NoSQL-Projekte zeigen jetzt anstelle des SQL-Editors einen **Abfrage**-Editor. Schreiben Sie Abfragen genau so wie mit dem SDK:

```js
collection('orders')
  .find({ status: 'paid', total: { $gte: 100 } })
  .sort({ _createdAt: -1 })
  .limit(50)
```

- Funktioniert mit **Entitäten der Data Engine** und **NoSQL-Collections** – der Editor bestimmt das Ziel automatisch
- Vollständige Filteroperatoren: `$eq $ne $gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike` sowie `$and / $or / $not`
- Verkettbare Methoden `.sort()`, `.limit()`, `.skip()`, `.select()`, `.count()`
- Abfragen werden **geparst, nie ausgewertet** – eine geschlossene Grammatik mit genauen Zeilen- und Spaltenfehlern, ohne Codeausführung
- Editor mit mehreren Tabs, Umbenennen, gespeicherten Abfragen, Tabellen- und JSON-Ergebnisansicht, Kopieren als Markdown/JSON und Excel-Export

## Aggregationsmodus

Auf Data Engines mit Pipeline-Unterstützung erhält der Editor einen Umschalter für den Modus **Aggregation**:

```json
[
  { "$match": { "status": "active" } },
  { "$group": { "_id": "customer.city", "orders": { "$count": null }, "revenue": { "$sum": "total" } } },
  { "$sort": { "revenue": -1 } },
  { "$limit": 10 }
]
```

- Stufen: `$match $project $unwind $group $sort $limit $skip`
- Akkumulatoren: `$count $sum $avg $min $max`
- Pipelines werden serverseitig geprüft; gefährliche Stufen (`$lookup`, `$out`, `$merge`, `$function`, `$where`) sind gesperrt
- Jede Pipeline ist automatisch auf Ihr Projekt beschränkt – die Mandantentrennung wird serverseitig erzwungen

Der Umschalter erscheint automatisch, wenn die Data Engine des Projekts Pipeline-Unterstützung meldet – ohne Konfiguration.

## Unterstützung für die MongoDB-Engine

Die Data Engine erhält einen **MongoDB-Provider** (`DATA_ENGINE_PROVIDER=mongodb`):

- Native Ausführung von Aggregationspipelines – die erste Engine mit voller Unterstützung des Aggregationsmodus
- Gleiches Dokumentformat und gleiches Modell der Mandantentrennung wie bei den anderen Engines
- Der `mongodb`-Treiber ist eine optionale Abhängigkeit – Deployments ohne ihn brauchen nichts Neues

## Gespeicherte Abfragen

Gespeicherte Abfragen merken sich jetzt ihren Dialekt – beim erneuten Öffnen einer Aggregation wird der Aggregationsmodus mit vorausgewählter Zielentität wiederhergestellt.
