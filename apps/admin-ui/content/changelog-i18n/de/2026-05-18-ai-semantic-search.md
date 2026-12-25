---
date: 2026-05-18
slug: ai-semantic-search
title: KI-Suche, RAG und intelligente Vorschläge
kind: feature
version: v1.1.0
summary: Sie können Ihren SQL-Verlauf, Tabellenschemata und Projektaktivitäten jetzt in natürlicher Sprache durchsuchen. Der KI-Assistent versteht Ihr Projekt wirklich.
---

Wenn Sie bisher Ihren SQL-Verlauf durchsucht haben, mussten Sie genau wissen, was Sie geschrieben hatten. Ein falsch geschriebener Tabellenname – und nichts wurde gefunden.

Damit ist Schluss.

## Was hat sich geändert?

Drei große Funktionen sind gleichzeitig gestartet. Sie greifen alle ineinander und arbeiten unbemerkt im Hintergrund.

---

### 1. Semantische Suche

Sie können Ihre SQL-Abfragen, Tabellenschemata und Projektaktivitäten jetzt **nach Bedeutung** durchsuchen.

Geben Sie „recent records in users table“ ein – gefunden wird `SELECT * FROM users ORDER BY created_at DESC`. Gesucht wird nicht nach einer exakten Wortübereinstimmung; die Suche versteht, was Sie gemeint haben.

**Was lässt sich durchsuchen?**

- Alle SQL-Abfragen, die Sie ausgeführt haben
- Die Tabellenstrukturen Ihres Projekts (jede Tabelle wird als eigener Abschnitt indexiert)
- Der Aktivitätsverlauf des Projekts
- Der Verlauf von Feedback und Problemen

Alles wird automatisch im Hintergrund indexiert. Sie suchen einfach.

---

### 2. RAG – Der KI-Assistent kennt Ihr Projekt jetzt wirklich

Wenn Sie im KI-Chat eine Frage stellen, sucht das System jetzt automatisch den passenden Kontext aus Ihrem Projekt heraus und gibt ihn an die KI weiter.

Bisher stellte der KI-Assistent allgemeine Fragen zu Ihrem Schema oder nannte allgemeine Beispiele. Jetzt kann er zum Beispiel sagen:

> „Sie haben diese Abfrage schon einmal auf der Tabelle `orders` ausgeführt: `SELECT status, COUNT(*) FROM orders GROUP BY status` – ausgehend von diesem Muster würde ich vorschlagen …“

Sie müssen nichts tun. Die KI holt sich den Kontext automatisch aus Ihrem Verlauf und Schema.

**Wie funktioniert das?**

Sie tippen Ihre Frage → das System findet die relevantesten Inhalte (Ihr Tabellenschema, aktuelle Abfragen, Fehlermuster) → übergibt sie der KI als Kontext → die KI nutzt diesen Kontext für ihre Antwort.

Der gesamte Vorgang dauert 300-500ms. Sie bemerken ihn nicht, aber die Qualität der Antworten ist deutlich besser geworden.

---

### 3. Intelligente Abfragevorschläge

Nachdem Sie eine Abfrage im SQL-Editor ausgeführt haben, sehen Sie nun „Ähnliche Abfragen“.

- **Ähnliche Abfragen aus demselben Projekt** – Wenn Sie früher etwas Ähnliches geschrieben haben, wird es angezeigt
- **Muster aus anderen Projekten in Ihrem Team** – Wenn ein anderes Projekt eine ähnliche Tabellenstruktur hat und dort eine ähnliche Abfrage geschrieben wurde, sehen Sie dieses Muster

Alles beruht auf Kosinus-Ähnlichkeit – gefunden wird, was „ähnlich aussieht“, nicht nur exakt gleiche Wörter.

---

## Für technisch Interessierte

All diese Funktionen bauen auf **pgvector** auf. Direkt in Ihrer PostgreSQL-Datenbank, ohne separaten Dienst und ohne kostenpflichtige Abhängigkeit von Dritten.

- Embedding-Modell: `text-embedding-3-small` (OpenAI)
- Indextyp: HNSW (Kosinus-Distanz, m=16)
- Suchstrategie: Hybrid aus semantischer und Stichwortsuche (pg_trgm), kombiniert mit Reciprocal Rank Fusion
- Tägliches Token-Limit: konfigurierbar (Standard 1 Mio. Token pro Tag)

Alles läuft über Ihren OpenAI-API-Schlüssel. Keine zusätzlichen Kosten.

---

## Vorerst

Die Indexierung läuft automatisch – ab heute wird jede SQL-Abfrage, die Sie ausführen, und jede Tabelle, die Sie erstellen, automatisch indexiert.

Für vorhandene Daten können Sie ein Backfill ausführen:

```bash
npm run embeddings:backfill:dry   # preview how much data exists first
npm run embeddings:backfill       # run it
```

Zum Deaktivieren genügt eine einzige Umgebungsvariable:

```
EMBEDDING_ENABLED=false
```

Alles funktioniert weiterhin normal, nur die KI-Funktionen sind abgeschaltet.
