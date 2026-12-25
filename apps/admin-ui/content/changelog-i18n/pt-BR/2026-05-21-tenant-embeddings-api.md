---
date: 2026-05-21
slug: tenant-embeddings-api
title: API de Embeddings — crie busca semântica e RAG no seu próprio app
kind: feature
version: v1.1.1
summary: Ative o pgvector no banco de dados do seu projeto, armazene embeddings por uma API REST simples e adicione busca semântica ou RAG à sua aplicação em minutos.
---

Até agora, a busca semântica com IA que lançamos se limitava ao próprio painel de administração do basefyio — buscando no seu histórico SQL, schemas e logs de atividade. Não dava para usá-la para criar recursos de IA na **sua** aplicação.

Isso muda hoje.

## Novidades

Todo projeto do basefyio agora pode ativar o **pgvector** diretamente no próprio banco de dados e usar uma nova **API REST de Embeddings** para armazenar, buscar e gerenciar embeddings vetoriais. Isso dá tudo o que você precisa para criar:

- **Busca semântica** — encontre conteúdo pelo significado, não por palavras exatas
- **RAG (Retrieval-Augmented Generation)** — forneça contexto relevante a um LLM antes de ele responder
- **Motores de recomendação** — sugira itens, artigos ou produtos parecidos
- **FAQ / base de conhecimento com IA** — associe perguntas de usuários à melhor resposta

Tudo isso roda no banco PostgreSQL do seu projeto. Nenhum banco vetorial externo, nenhum serviço de terceiros, nenhuma cobrança extra.

---

## Como ativar

1. Abra seu projeto no painel
2. Clique em **AI / Embeddings** na barra lateral esquerda
3. Ligue a chave **pgvector** — isso cria a extensão `vector` e as tabelas de embeddings no seu banco
4. (Opcional) Informe uma **chave de API da OpenAI** por projeto, ou deixe em branco para usar a chave da plataforma

Pronto. Seu projeto já aceita embeddings.

---

## Armazenar embeddings

Envie seu conteúdo de texto à API. O basefyio gera o vetor de embedding automaticamente usando o modelo `text-embedding-3-small` da OpenAI.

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

**Conceitos principais:**

- **content** — o texto a transformar em embedding (máx. 8.000 caracteres). É isso que vira um vetor.
- **namespace** — um agrupamento lógico (ex.: `"faq"`, `"docs"`, `"products"`). Use para particionar seus embeddings e buscar dentro de um escopo específico.
- **metadata** — qualquer objeto JSON. Armazenado junto com o embedding e devolvido nos resultados da busca. Ótimo para filtrar, exibir ou ligar de volta aos dados de origem.

Conteúdo duplicado no mesmo namespace é deduplicado automaticamente — enviar o mesmo texto duas vezes não cria um segundo registro.

### Armazenamento em lote

Armazene até muitos itens em uma única chamada:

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

## Buscar embeddings

É aqui que fica poderoso. Busque pelo **significado**, não por palavras-chave:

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

A consulta `"forgot my password"` corresponde a `"How do I reset my password?"` mesmo sem compartilhar palavras exatas. O sistema entende que significam a mesma coisa.

**Resposta:**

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

- **score** — de 0 a 1, quanto maior mais parecido
- **distance** — distância do cosseno, quanto menor mais parecido
- **threshold** — só devolve resultados mais próximos que essa distância (padrão 0.5)

### Buscar pelo navegador

A busca está disponível com a **chave anon**, então você pode chamá-la direto do frontend — sem ida e volta ao servidor. O acesso de escrita (armazenar/excluir) exige a **chave de serviço** ou um token de usuário autenticado.

---

## Criar RAG com esta API

Um fluxo típico de RAG (Retrieval-Augmented Generation) é assim:

1. **O usuário faz uma pergunta** no chat ou caixa de busca do seu app
2. **Seu backend chama o endpoint de busca** com a pergunta do usuário
3. **Os melhores resultados voltam** — são os trechos de conteúdo mais relevantes
4. **Você passa esses resultados a um LLM** (ex.: GPT-4, Claude) como contexto junto com a pergunta
5. **O LLM gera uma resposta** baseada nos seus dados reais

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

Esse é o pipeline de RAG inteiro. Três chamadas de API, nenhuma infraestrutura para gerenciar.

---

## Excluir embeddings

Remova embeddings específicos pelo ID:

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "ids": ["a1b2c3d4-...", "e5f6g7h8-..."] }'
```

Ou apague um namespace inteiro (exige a chave de serviço):

```bash
curl -X DELETE https://your-api.basefyio.com/rest/v1/embeddings/namespace \
  -H "apikey: YOUR_SERVICE_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "namespace": "old-docs" }'
```

---

## Autenticação e controle de acesso

| Ação | chave anon | autenticado (JWT) | chave de serviço |
|--------|----------|-------------------|-------------|
| Buscar | Sim | Sim | Sim |
| Armazenar | Não | Sim | Sim |
| Excluir por IDs | Não | Sim | Sim |
| Excluir namespace | Não | Não | Sim |
| Verificar status | Sim | Sim | Sim |

Use a **chave anon** para acesso somente leitura pelo navegador. Use a **chave de serviço** para operações de backend que escrevem ou excluem dados.

---

## Detalhes técnicos

- **Modelo de embedding:** `text-embedding-3-small` (OpenAI) — 1536 dimensões
- **Tipo de índice:** HNSW (distância do cosseno, m=16, ef_construction=64) — busca em menos de 10 ms
- **Armazenamento:** o banco PostgreSQL do seu projeto, sem serviço externo
- **Deduplicação:** hash SHA-256 do conteúdo por namespace — o mesmo texto nunca gera embedding duas vezes
- **Namespaces:** partições lógicas dentro de um único projeto. Use para separar FAQ, docs, produtos etc.
- **Metadata:** coluna JSONB com índice GIN — consultável em versões futuras

---

## Chave de API por projeto

Cada projeto pode, opcionalmente, ter sua própria chave de API da OpenAI. Se não for definida, usa-se a chave da plataforma. Isso é útil quando:

- Projetos diferentes pertencem a clientes ou entidades de cobrança diferentes
- Você quer acompanhar os custos da OpenAI por projeto
- Um projeto precisa de uma chave de nível superior com limites de taxa melhores

Defina-a na página **AI / Embeddings** nas configurações do projeto, ou pela API de administração:

```bash
curl -X POST https://your-api.basefyio.com/projects/YOUR_PROJECT_ID/embeddings/api-key \
  -H "Authorization: Bearer YOUR_JWT" \
  -H "Content-Type: application/json" \
  -d '{ "apiKey": "sk-..." }'
```

---

## Desativar

Se precisar desligar os embeddings de um projeto, desligue a chave na página **AI / Embeddings**. As tabelas e os dados são preservados — nada é excluído. As chamadas de API retornarão erro até você reativar.

Sem novo deploy. Sem perda de dados.
