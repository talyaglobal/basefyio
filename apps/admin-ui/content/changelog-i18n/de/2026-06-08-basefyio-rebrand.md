---
date: 2026-06-08
slug: basefyio-rebrand
title: "Willkommen bei basefyio – wir haben einen neuen Namen"
kind: feature
version: v2.0.0
summary: Kolaybase heißt jetzt basefyio. Neuer Name, neue Domain, dieselbe leistungsstarke Backend-Plattform. Alle CLI-Befehle, SDKs und APIs wurden aktualisiert.
---

Wir freuen uns, bekannt zu geben, dass **Kolaybase jetzt basefyio heißt**. Diese Umbenennung steht für unsere Vision, Backend-Entwicklung für Entwickler überall mühelos zu machen.

---

## Was sich geändert hat

### Neue Domain

Alle Dienste liegen jetzt unter **basefyio.com**:

- Dashboard: [app.basefyio.com](https://app.basefyio.com)
- API: [api.basefyio.com](https://api.basefyio.com)
- Website: [basefyio.com](https://basefyio.com)

### Neuer CLI-Befehl

Der CLI-Befehl heißt statt `kb` jetzt `basefyio` (oder kurz `bf`):

```bash
basefyio login
basefyio init
basefyio link
basefyio status
basefyio db push
```

### Neues SDK-Paket

Das JavaScript/TypeScript-SDK wurde umbenannt:

```bash
npm install basefyio-js
```

```typescript
import { basefyioClient } from 'basefyio-js';

const client = new basefyioClient({
  projectId: 'your-project-id',
  anonKey: 'your-anon-key',
});
```

### Aktualisierte Umgebungsvariablen

Alle Präfixe der Umgebungsvariablen wurden von `KOLAYBASE_*` auf `BASEFYIO_*` geändert:

| Vorher | Nachher |
|--------|-------|
| `KOLAYBASE_API_URL` | `BASEFYIO_API_URL` |
| `KOLAYBASE_ANON_KEY` | `BASEFYIO_ANON_KEY` |
| `KOLAYBASE_SERVICE_KEY` | `BASEFYIO_SERVICE_KEY` |
| `KOLAYBASE_PROJECT_ID` | `BASEFYIO_PROJECT_ID` |
| `KOLAYBASE_DATABASE_URL` | `BASEFYIO_DATABASE_URL` |

---

## Was gleich geblieben ist

- **Ihre Daten** – alle Datenbanken, Speicher-Buckets und Auth-Realms bleiben unverändert
- **Ihre API-Schlüssel** – vorhandene Schlüssel funktionieren weiter
- **Kernfunktionen** – alles funktioniert genau wie bisher, nur unter neuem Namen

---

## Migrationsanleitung

1. **CLI aktualisieren**: Führen Sie `npm install -g basefyio-cli` aus
2. **SDK aktualisieren**: Ersetzen Sie in Ihrer `package.json` `kolaybase-js` durch `basefyio-js`
3. **Umgebungsvariablen aktualisieren**: Benennen Sie `KOLAYBASE_*`-Variablen in `BASEFYIO_*` um
4. **Imports aktualisieren**: `KolaybaseClient` heißt jetzt `basefyioClient`
5. **Lesezeichen aktualisieren**: Das Dashboard liegt jetzt unter `app.basefyio.com`
