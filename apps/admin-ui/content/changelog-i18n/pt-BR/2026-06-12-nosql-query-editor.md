---
date: 2026-06-12
slug: nosql-query-editor
title: "Editor de consultas para projetos NoSQL: consultas em JS e pipelines de agregação"
kind: feature
version: v2.3.0
summary: Os projetos NoSQL ganham um editor de consultas completo. Escreva consultas em JS no estilo do SDK sobre entidades e coleções e execute pipelines de agregação do MongoDB nos engines que os suportam, tudo pelo painel.
---

## Modo de consulta JS

Os projetos NoSQL agora mostram um editor de **Consultas** no lugar do editor SQL. Escreva consultas exatamente como faria com o SDK:

```js
collection('orders')
  .find({ status: 'paid', total: { $gte: 100 } })
  .sort({ _createdAt: -1 })
  .limit(50)
```

- Funciona tanto com **entidades do Data Engine** quanto com **coleções NoSQL**: o editor identifica o alvo automaticamente
- Operadores de filtro completos: `$eq $ne $gt $gte $lt $lte $in $nin $contains $containsAny $exists $regex $iregex $like $ilike`, além de `$and / $or / $not`
- Métodos encadeados `.sort()`, `.limit()`, `.skip()`, `.select()`, `.count()`
- As consultas são **interpretadas, nunca avaliadas**: uma gramática fechada, com erros precisos de linha e coluna, sem execução de código
- Editor com várias abas, renomeação, consultas salvas, resultados em tabela ou JSON, cópia em Markdown/JSON e exportação para Excel

## Modo de agregação

Em engines de dados com suporte a pipelines, o editor ganha a opção de modo **Agregação**:

```json
[
  { "$match": { "status": "active" } },
  { "$group": { "_id": "customer.city", "orders": { "$count": null }, "revenue": { "$sum": "total" } } },
  { "$sort": { "revenue": -1 } },
  { "$limit": 10 }
]
```

- Estágios: `$match $project $unwind $group $sort $limit $skip`
- Acumuladores: `$count $sum $avg $min $max`
- Os pipelines são validados no servidor; estágios perigosos (`$lookup`, `$out`, `$merge`, `$function`, `$where`) são bloqueados
- Todo pipeline é automaticamente restrito ao seu projeto: o isolamento entre clientes é aplicado no servidor

A opção de modo aparece automaticamente quando o engine de dados do projeto informa suporte a pipelines, sem configuração.

## Suporte ao engine MongoDB

O Data Engine ganha um **provedor MongoDB** (`DATA_ENGINE_PROVIDER=mongodb`):

- Execução nativa de pipelines de agregação: o primeiro engine com suporte total ao modo Agregação
- O mesmo envelope de documento e o mesmo modelo de isolamento dos outros engines
- O driver `mongodb` é uma dependência opcional: instalações que não o usam não precisam de nada novo

## Consultas salvas

As consultas salvas agora lembram o dialeto: reabrir uma agregação restaura o modo Agregação com a entidade de destino já selecionada.
