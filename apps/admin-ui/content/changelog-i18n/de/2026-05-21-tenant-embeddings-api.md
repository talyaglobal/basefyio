---
date: 2026-05-21
slug: tenant-embeddings-api
title: Embeddings-API — Semantische Suche und RAG in Ihre eigene App einbauen
kind: feature
version: v1.1.1
summary: Aktivieren Sie pgvector auf Ihrer Projektdatenbank, speichern Sie Embeddings über eine einfache REST-API und ergänzen Sie Ihre Anwendung in Minuten um semantische Suche oder RAG.
---

Bisher war die von uns ausgelieferte KI-gestützte semantische Suche auf das eigene Admin-Dashboard von basefyio beschränkt — Suche in Ihrem SQL-Verlauf, Ihren Schemas und Aktivitätslogs. Sie konnten damit keine KI-Funktionen in **Ihrer** Anwendung bauen.

Das ändert sich heute.

## Was ist neu?

Jedes basefyio-Projekt kann jetzt **pgvector** direkt auf seiner eigenen Datenbank aktivieren und mit einer neuen **Embeddings-REST-API** Vektor-Embeddings speichern, durchsuchen und verwalten. Damit haben Sie alles, was Sie zum Bauen brauchen:

- **Semantische Suche** — Inhalte nach Bedeutung finden, nicht nach exakten Stichwörtern
- **RAG (Retrieval-Augmented Generation)** — einem LLM vor der Antwort passenden Kontext geben
- **Empfehlungssysteme** — ähnliche Einträge, Artikel oder Produkte anzeigen
- **KI-gestützte FAQ / Wissensdatenbank** — Nutzerfragen der besten Antwort zuordnen

All das läuft auf der eigenen PostgreSQL-Datenbank Ihres Projekts. Keine externe Vektordatenbank, kein Drittdienst, keine zusätzliche Abrechnung.

---

## So aktivieren Sie es

1. Öffnen Sie Ihr Projekt im Dashboard
2. Klicken Sie in der linken Seitenleiste auf **AI / Embeddings**
3. Schalten Sie **pgvector** ein — das erstellt die Erweiterung `vector` und die Embedding-Tabellen in Ihrer Datenbank
4. (Optional) Geben Sie einen **OpenAI-API-Schlüssel** je Projekt ein oder lassen Sie das Feld leer, um den Schlüssel der Plattform zu nutzen

Das war's. Ihr Projekt kann jetzt Embeddings annehmen.

---

## Embeddings speichern

Senden Sie Ihren Textinhalt an die API. basefyio erzeugt den Embedding-Vektor automatisch mit dem Modell `text-embedding-3-small` von OpenAI.

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "content": "How do I reset my password?",
    "namespace": "faq",
    "metadata": { "category": "auth", "priority": "high" }
  }'
```

**Wichtige Begriffe:**

- **content** — der einzubettende Text (maximal 8.000 Zeichen). Er wird in einen Vektor umgewandelt.
- **namespace** — eine logische Gruppierung (z. B. `"faq"`, `"docs"`, `"products"`). Damit unterteilen Sie Ihre Embeddings und suchen in einem bestimmten Bereich.
- **metadata** — ein beliebiges JSON-Objekt. Es wird neben dem Embedding gespeichert und in Suchergebnissen zurückgegeben. Ideal zum Filtern, Anzeigen oder Zurückverlinken auf Ihre Quelldaten.

Doppelte Inhalte im selben Namespace werden automatisch dedupliziert — denselben Text zweimal zu senden erzeugt keinen zweiten Datensatz.

### Stapelspeicherung

Speichern Sie viele Einträge in einem einzigen Aufruf:

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings/batch \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "items": [
      { "content": "How do I reset my password?", "namespace": "faq" },
      { "content": "Where can I find my invoices?", "namespace": "faq" },
      { "content": "How to enable two-factor auth?", "namespace": "faq" }
    ]
  }'
```

---

## Embeddings durchsuchen

Hier wird es mächtig. Suchen Sie nach **Bedeutung**, nicht nach Stichwörtern:

```bash
curl -X POST https://your-api.basefyio.com/rest/v1/embeddings/search \
  -H "apikey: YOUR_ANON_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "query": "forgot my password",
    "namespace": "faq",
    "limit": 5,
    "threshold": 0.5
  }'
```

Die Abfrage `"forgot my password"` findet `"How do I reset my password?"`, obwohl beide kein einziges exaktes Wort gemeinsam haben. Das System versteht, dass sie dasselbe meinen.

**Antwort:**

```json
[
  {
    "id": "a1b2c3d4-...",
    "namespace": "faq",
    "content": "How do I reset my password?",
    "metadata": { "category": "auth", "priority": "high" },
    "distance": 0.18,
    "score": 0.82
  }
]
```

- **score** — 0 bis 1, höher bedeutet ähnlicher
- **distance** — Kosinusdistanz, niedriger bedeutet ähnlicher
- **threshold** — nur Ergebnisse zurückgeben, die näher als diese Distanz liegen (Standard 0.5)

### Aus dem Browser suchen

Die Suche steht mit dem **anon-Schlüssel** zur Verfügung, sodass Sie sie direkt aus Ihrem Frontend aufrufen können — ohne Umweg über den Server. Schreibzugriff (Speichern/Löschen) verlangt den **Service-Schlüssel** oder ein Token eines angemeldeten Nutzers.

---

## RAG mit dieser API bauen

Ein typischer RAG-Ablauf (Retrieval-Augmented Generation) sieht so aus:

1. **Ein Nutzer stellt eine Frage** im Chat oder Suchfeld Ihrer App
2. **Ihr Backend ruft den Suchendpunkt** mit der Frage des Nutzers auf
3. **Die besten Treffer kommen zurück** — das sind die relevantesten Inhaltsabschnitte
4. **Sie geben diese Ergebnisse an ein LLM** (z. B. GPT-4, Claude) als Kontext zusammen mit der Frage
5. **Das LLM erzeugt eine Antwort**, die auf Ihren tatsächlichen Daten beruht

```js
// Step 1: Search for relevant context
const searchRes = await fetch('/rest/v1/embeddings/search', {
  method: 'POST',
  headers: { 'apikey': ANON_KEY, 'Content-Type': 'application/json' },
  body: JSON.stringify({ query: userQuestion, namespace: 'docs', limit: 5 }),
});
const results = await searchRes.json();

// Step 2: Build the prompt with context
const context = results.map(r => r.content).join('\n\n');
const prompt = `Answer the question based on the following context:

${context}

Question: ${userQuestion}`;

// Step 3: Send to your LLM of choice
const answer = await callYourLLM(prompt);
```

Das ist die ganze RAG-Pipeline. Drei API-Aufrufe, keine Infrastruktur zu verwalten.

---

## Embeddings löschen

Bestimmte Embeddings per ID entfernen:

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["a1b2c3d4-...", "e5f6g7h8-..."] }'
```

Oder einen ganzen Namespace leeren (verlangt den Service-Schlüssel):

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings/namespace \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "namespace": "old-docs" }'
```

---

## Authentifizierung und Zugriffskontrolle

| Aktion | anon-Schlüssel | angemeldet (JWT) | Service-Schlüssel |
|--------|----------|-------------------|-------------|
| Suchen | Ja | Ja | Ja |
| Speichern | Nein | Ja | Ja |
| Nach IDs löschen | Nein | Ja | Ja |
| Namespace löschen | Nein | Nein | Ja |
| Status prüfen | Ja | Ja | Ja |

Nutzen Sie den **anon-Schlüssel** für reinen Lesezugriff aus dem Browser. Nutzen Sie den **Service-Schlüssel** für Backend-Vorgänge, die Daten schreiben oder löschen.

---

## Technische Details

- **Embedding-Modell:** `text-embedding-3-small` (OpenAI) — 1536 Dimensionen
- **Indextyp:** HNSW (Kosinusdistanz, m=16, ef_construction=64) — Suche unter 10 ms
- **Speicherung:** die eigene PostgreSQL-Datenbank Ihres Projekts, kein externer Dienst
- **Deduplizierung:** SHA-256-Hash des Inhalts je Namespace — derselbe Text wird nie zweimal eingebettet
- **Namespaces:** logische Partitionen innerhalb eines Projekts. Damit trennen Sie FAQ, Doku, Produkte usw.
- **Metadata:** JSONB-Spalte mit GIN-Index — in künftigen Releases abfragbar

---

## API-Schlüssel je Projekt

Jedes Projekt kann optional einen eigenen OpenAI-API-Schlüssel haben. Ist keiner gesetzt, wird der Schlüssel der Plattform verwendet. Das ist nützlich, wenn:

- verschiedene Projekte zu verschiedenen Kunden oder Abrechnungseinheiten gehören
- Sie die OpenAI-Kosten je Projekt verfolgen möchten
- ein Projekt einen höherstufigen API-Schlüssel mit besseren Rate Limits braucht

Setzen Sie ihn auf der Seite **AI / Embeddings** in Ihren Projekteinstellungen oder über die Admin-API:

```bash
curl -X POST https://your-api.basefyio.com/projects/YOUR_PROJECT_ID/embeddings/api-key \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{ "apiKey": "sk-..." }'
```

---

## Deaktivieren

Wenn Sie Embeddings für ein Projekt abschalten müssen, legen Sie den Schalter auf der Seite **AI / Embeddings** um. Die Tabellen und Daten bleiben erhalten — nichts wird gelöscht. API-Aufrufe liefern einen Fehler, bis Sie es wieder aktivieren.

Kein erneutes Deployment nötig. Kein Datenverlust.
