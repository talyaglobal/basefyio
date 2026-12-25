---
date: 2026-06-08
slug: basefyio-rebrand
title: "Boas-vindas ao basefyio: temos um novo nome"
kind: feature
version: v2.0.0
summary: Kolaybase agora é basefyio. Novo nome, novo domínio, a mesma plataforma de backend poderosa. Todos os comandos da CLI, SDKs e APIs foram atualizados.
---

Temos o prazer de anunciar que **Kolaybase agora é basefyio**. Esta mudança de marca reflete nossa visão de tornar o desenvolvimento de backend simples para desenvolvedores em qualquer lugar.

---

## O que mudou

### Novo domínio

Todos os serviços agora ficam em **basefyio.com**:

- Painel: [app.basefyio.com](https://app.basefyio.com)
- API: [api.basefyio.com](https://api.basefyio.com)
- Site: [basefyio.com](https://basefyio.com)

### Novo comando da CLI

O comando da CLI mudou de `kb` para `basefyio` (ou `bf`, abreviado):

```bash
basefyio login
basefyio init
basefyio link
basefyio status
basefyio db push
```

### Novo pacote do SDK

O SDK JavaScript/TypeScript foi renomeado:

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

### Variáveis de ambiente atualizadas

Todos os prefixos de variáveis de ambiente mudaram de `KOLAYBASE_*` para `BASEFYIO_*`:

| Antes | Depois |
|--------|-------|
| `KOLAYBASE_API_URL` | `BASEFYIO_API_URL` |
| `KOLAYBASE_ANON_KEY` | `BASEFYIO_ANON_KEY` |
| `KOLAYBASE_SERVICE_KEY` | `BASEFYIO_SERVICE_KEY` |
| `KOLAYBASE_PROJECT_ID` | `BASEFYIO_PROJECT_ID` |
| `KOLAYBASE_DATABASE_URL` | `BASEFYIO_DATABASE_URL` |

---

## O que não mudou

- **Seus dados**: nenhum banco de dados, bucket de armazenamento ou realm de autenticação foi alterado
- **Suas chaves de API**: as chaves existentes continuam funcionando
- **Funcionalidade principal**: tudo funciona exatamente como antes, só com um novo nome

---

## Guia de migração

1. **Atualize a CLI**: execute `npm install -g basefyio-cli`
2. **Atualize o SDK**: substitua `kolaybase-js` por `basefyio-js` no seu `package.json`
3. **Atualize as variáveis de ambiente**: renomeie as variáveis `KOLAYBASE_*` para `BASEFYIO_*`
4. **Atualize os imports**: `KolaybaseClient` agora é `basefyioClient`
5. **Atualize os favoritos**: o painel agora fica em `app.basefyio.com`
