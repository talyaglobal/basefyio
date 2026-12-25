---
date: 2026-06-12
slug: realtime-data-changes
title: "Tempo real: eventos de INSERT/UPDATE/DELETE ao vivo para o seu app"
kind: feature
version: v2.4.0
summary: O Tempo real chegou. Ative-o por tabela ou coleção e assine pelo seu app com bf.realtime.subscribe(): cada inserção, atualização e exclusão é enviada na hora aos clientes conectados.
---

## Assine as mudanças nos dados

Seu app agora pode ouvir mudanças no banco de dados ao vivo:

```ts
const sub = bf.realtime.subscribe(
  { table: 'orders', event: 'INSERT' },
  (change) => console.log('new order:', change.new),
);
```

Funciona com **tabelas** relacionais e **coleções** NoSQL, com filtro opcional por tipo de mudança (`INSERT`, `UPDATE`, `DELETE` ou `*`). O SDK reconecta automaticamente; o `EventSource` puro também funciona se você não usa o SDK.

## Ativação por entidade

Nada é transmitido por padrão. Ative o tempo real por tabela ou coleção em **Configurações → Tempo real** no seu projeto, o mesmo modelo de publicação explícita que o Supabase usa. Os eventos de mudança levam a linha completa, então ativar uma entidade é o seu consentimento para transmitir as linhas a quem tem a chave de API.

## O que dispara eventos

- Escritas pela API REST (`/api/rest/v1/{table}`)
- Escritas pelo SDK (`bf.from(...)`, coleções, documentos)
- Edições no editor de tabelas e nas coleções do painel

SQL puro executado no editor SQL não transmite eventos nesta versão (os eventos são produzidos na camada da API).

## Documentação

Guia completo: [basefyio.com/docs/realtime](https://basefyio.com/docs/realtime)
