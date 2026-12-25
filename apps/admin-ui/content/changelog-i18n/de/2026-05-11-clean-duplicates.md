---
date: 2026-05-11
slug: clean-duplicates
title: Doppelte Zeilen mit einem Klick bereinigen
kind: feature
version: v1.0.1
summary: Finden Sie doppelte Datensätze in Ihrer Tabelle, sehen Sie, wie viele gelöscht werden, und bereinigen Sie sie mit einem Klick.
---

Nach Massenimporten können doppelte Datensätze in Ihrer Tabelle landen. Dieselbe E-Mail-Adresse zweimal, derselbe Produktcode dreimal … Sie von Hand zu bereinigen ist mühsam und riskant.

Jetzt erledigt das die Schaltfläche **Duplikate bereinigen** im Tabelleneditor.

## So funktioniert es

1. **Welche Spalten sollen geprüft werden?** – Wählen Sie zum Beispiel die Spalte `email`. Zeilen mit derselben E-Mail gelten als Duplikate. Sie können auch mehrere Spalten wählen, etwa `brand + product_code` zusammen.

2. **Zuerst die Anzahl prüfen** – Vor dem Löschen sehen Sie die Antwort auf „Wie viele Zeilen werden gelöscht?“.

3. **Bereinigen** – Bestätigen Sie, und die doppelten Zeilen werden gelöscht. Der älteste Datensatz jeder Gruppe bleibt erhalten, die übrigen werden entfernt.

## Gut zu wissen

- **Unwiderruflich.** Gelöschte Zeilen lassen sich nicht wiederherstellen. Prüfen Sie immer zuerst die Vorschau.
- **Sehr schnell.** Selbst bei Millionen Zeilen in Sekunden erledigt.
- Gibt es Zeilen, die mit anderen Tabellen verknüpft sind (Fremdschlüssel), warnt das System Sie – diese Verweise müssen Sie zuerst auflösen.
