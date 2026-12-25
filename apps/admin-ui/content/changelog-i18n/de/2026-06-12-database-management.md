---
date: 2026-06-12
slug: database-management
title: "Datenbankverwaltung – Indizes, Trigger, Funktionen, Erweiterungen und RPC"
kind: feature
version: v2.5.0
summary: Ein neuer Datenbank-Tab bringt die vollständige Verwaltung von Postgres. Legen Sie Indizes für schnelle Abfragen auf Millionen Zeilen an, verwalten Sie Trigger, aktivieren Sie Erweiterungen wie pg_trgm und vector und schreiben Sie Postgres-Funktionen, die sofort als APIs über /rpc aufrufbar sind.
---

## Neuer Datenbank-Tab

Jedes Projekt hat jetzt in der Seitenleiste einen Bereich **Datenbank** mit vier Verwaltungen:

### Indizes
Beschleunigen Sie Abfragen auf großen Tabellen, ohne DDL zu schreiben. Tabelle wählen, Spalten wählen, Methode wählen (btree, hash, GIN, GiST, BRIN), optional eindeutig – fertig. Vorhandene Indizes zeigen Größe und vollständige Definition; Löschen mit einem Klick.

### Trigger
Legen Sie `BEFORE`/`AFTER`-Trigger auf `INSERT`/`UPDATE`/`DELETE` an, verbunden mit Ihren Datenbankfunktionen. Per Schalter aktivieren oder deaktivieren – ohne SQL.

### Funktionen → sofortige APIs (RPC)
Schreiben Sie eine Postgres-Funktion, und sie ist sofort als HTTP-Endpunkt aufrufbar:

```sql
CREATE FUNCTION top_customers(min_total numeric)
RETURNS SETOF customers LANGUAGE sql AS $$
  SELECT * FROM customers WHERE total >= min_total ORDER BY total DESC LIMIT 10;
$$;
```

```ts
const rows = await bf.rpc('top_customers', { min_total: 1000 });
// or: POST /api/rest/v1/rpc/top_customers  { "min_total": 1000 }
```

RPC-Aufrufe laufen unter der Row-Level-Security-Rolle des Aufrufers, genau wie der Rest der Daten-API – Ihre kleinen eigenen APIs, ohne einen Server zu deployen.

### Erweiterungen
Aktivieren Sie ausgewählte PostgreSQL-Erweiterungen per Schalter: `pg_trgm` (schnelle unscharfe Textsuche), `vector` (Embeddings), `uuid-ossp`, `pgcrypto`, `citext`, `unaccent`, `ltree` und weitere. Ideal, um Suchen über Millionen Zeilen schnell zu machen, ohne Ihre Daten umzubauen.

Alle Vorgänge werden im Aktivitätsprotokoll des Projekts festgehalten.
