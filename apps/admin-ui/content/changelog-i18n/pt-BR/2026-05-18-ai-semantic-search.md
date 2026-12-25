---
date: 2026-05-18
slug: ai-semantic-search
title: Busca com IA, RAG e sugestões inteligentes
kind: feature
version: v1.1.0
summary: Agora você pode pesquisar seu histórico de SQL, os schemas das tabelas e as atividades do projeto em linguagem natural. O assistente de IA entende de verdade o seu projeto.
---

Até agora, ao pesquisar seu histórico de SQL, você precisava lembrar exatamente o que tinha escrito. Se errasse o nome de uma tabela, não aparecia nada.

Isso acabou.

## O que mudou?

Três grandes recursos foram lançados ao mesmo tempo. Todos se conectam entre si e funcionam silenciosamente em segundo plano.

---

### 1. Busca semântica

Agora você pode pesquisar suas consultas SQL, os schemas das tabelas e as atividades do projeto **pelo significado**.

Digite "registros recentes na tabela de usuários" e ele encontra `SELECT * FROM users ORDER BY created_at DESC`. Ele não procura a palavra exata; entende o que você quis dizer.

**O que pode ser pesquisado?**

- Todas as consultas SQL que você executou
- As estruturas de tabelas do seu projeto (cada tabela é indexada como um bloco)
- O histórico de atividades do projeto
- O histórico de feedback e de problemas

Tudo é indexado automaticamente em segundo plano. É só pesquisar.

---

### 2. RAG: o assistente de IA agora conhece de verdade o seu projeto

Quando você faz uma pergunta no AI Chat, o sistema agora encontra automaticamente o contexto relevante do seu projeto e o entrega à IA.

Antes, o assistente de IA fazia perguntas genéricas sobre o seu schema ou dava exemplos genéricos. Agora ele pode dizer coisas como:

> "Você já executou esta consulta na tabela `orders`: `SELECT status, COUNT(*) FROM orders GROUP BY status`. Com base nesse padrão, eu sugeriria..."

Você não precisa fazer nada. A IA busca automaticamente o contexto no seu histórico e no seu schema.

**Como funciona?**

Você digita a pergunta → o sistema encontra o conteúdo mais relevante (o schema das tabelas, consultas recentes, padrões de erro) → entrega isso à IA como contexto → a IA usa esse contexto para responder.

O processo inteiro leva de 300 a 500 ms. Você não vai perceber, mas a qualidade das respostas melhorou muito.

---

### 3. Sugestões inteligentes de consulta

Depois de executar uma consulta no editor SQL, você passará a ver "Consultas semelhantes".

- **Consultas semelhantes do mesmo projeto**: se você já escreveu algo parecido, aparece
- **Padrões de outros projetos da sua equipe**: se outro projeto tem uma estrutura de tabelas parecida e uma consulta semelhante foi escrita, você pode ver esse padrão

Tudo se baseia em similaridade de cosseno: a correspondência é por "isto se parece", não por palavras exatas.

---

## Para os curiosos por detalhes técnicos

Todos esses recursos são construídos sobre o **pgvector**. Dentro do seu banco de dados PostgreSQL, sem serviço separado nem dependência paga de terceiros.

- Modelo de embedding: `text-embedding-3-small` (OpenAI)
- Tipo de índice: HNSW (distância de cosseno, m=16)
- Estratégia de busca: híbrido semântico + palavra-chave (pg_trgm), combinados com Reciprocal Rank Fusion
- Limite diário de tokens: configurável (padrão de 1M de tokens/dia)

Tudo usa a sua chave de API da OpenAI. Sem custo adicional.

---

## Por enquanto

A indexação roda automaticamente: a partir de hoje, toda consulta SQL executada e toda tabela criada são indexadas sozinhas.

Para os dados existentes, você pode fazer um backfill:

```bash
npm run embeddings:backfill:dry   # preview how much data exists first
npm run embeddings:backfill       # run it
```

Para desativar, basta uma variável de ambiente:

```
EMBEDDING_ENABLED=false
```

Tudo continua funcionando normalmente; apenas os recursos de IA ficam desativados.
