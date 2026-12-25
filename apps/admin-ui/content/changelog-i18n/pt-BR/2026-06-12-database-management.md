---
date: 2026-06-12
slug: database-management
title: "Gerenciamento de banco de dados: índices, gatilhos, funções, extensões e RPC"
kind: feature
version: v2.5.0
summary: A nova aba Banco de dados traz gerenciamento completo do Postgres. Crie índices para consultas rápidas em milhões de linhas, gerencie gatilhos, ative extensões como pg_trgm e vector e escreva funções Postgres que podem ser chamadas na hora como APIs via /rpc.
---

## Nova aba Banco de dados

Todo projeto agora tem uma seção **Banco de dados** na barra lateral, com quatro gerenciadores:

### Índices
Acelere consultas em tabelas grandes sem escrever DDL. Escolha a tabela, as colunas e o método (btree, hash, GIN, GiST, BRIN), opcionalmente único, e pronto. Os índices existentes mostram o tamanho e a definição completa; remova com um clique.

### Gatilhos
Crie gatilhos `BEFORE`/`AFTER` em `INSERT`/`UPDATE`/`DELETE`, ligados às funções do seu banco. Ative ou desative com um botão, sem precisar de SQL.

### Funções → APIs instantâneas (RPC)
Escreva uma função Postgres e ela pode ser chamada imediatamente como um endpoint HTTP:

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

As chamadas RPC rodam sob a role de segurança em nível de linha de quem chama, exatamente como o restante da API de dados: suas pequenas APIs personalizadas, sem servidor para fazer deploy.

### Extensões
Ative extensões PostgreSQL selecionadas com um botão: `pg_trgm` (busca textual aproximada rápida), `vector` (embeddings), `uuid-ossp`, `pgcrypto`, `citext`, `unaccent`, `ltree` e outras. Ideal para deixar rápidas buscas em milhões de linhas sem reestruturar os dados.

Todas as operações são registradas no log de atividades do projeto.
