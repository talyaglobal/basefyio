---
date: 2026-06-11
slug: external-database-access
title: "Acesso externo ao banco de dados: conecte com pgAdmin, DBeaver e outros"
kind: feature
version: v2.2.0
summary: O banco de dados do seu projeto agora pode ser acessado por qualquer cliente SQL externo. Use pgAdmin, DBeaver, DataGrip, TablePlus ou psql para navegar, consultar e gerenciar seus dados diretamente.
---

## Conecte de qualquer lugar

Todo projeto do basefyio agora expõe seu banco de dados por um endpoint externo de pooler de conexões. Ou seja, você pode usar sua ferramenta de banco favorita, sem passar pelo painel do basefyio a cada consulta.

**Ferramentas compatíveis:**

- **pgAdmin**: administração visual completa do banco
- **DBeaver**: ferramenta universal de banco de dados (gratuita e open source)
- **DataGrip**: IDE de banco de dados da JetBrains
- **TablePlus**: cliente de banco moderno e leve
- **psql**: conecte pelo terminal
- **Qualquer cliente SQL** que fale o protocolo do PostgreSQL

---

## Como conectar

1. Abra o projeto no painel do basefyio
2. Vá em **Conexão** na barra lateral
3. Copie os campos **Host**, **Port**, **Database**, **User** e **Password**
4. Cole-os no seu cliente de banco de dados

Ou copie a **URI de conexão** completa e cole direto: a maioria das ferramentas aceita importar URI.

---

## Melhorias na página de conexão

A página de conexão agora inclui:

- Guia rápido de **ferramentas externas**, com passo a passo para pgAdmin e DBeaver
- **Hostname externo correto**: as strings de conexão agora mostram o endpoint público em vez de endereços internos
- **Gerenciamento de senha**: gere ou defina uma senha de banco personalizada direto pelo painel

---

## Nova documentação

Um guia dedicado de **[Acesso externo ao banco de dados](/docs/connect)** já está disponível na documentação, cobrindo:

- Onde encontrar suas credenciais
- Conexão via pgAdmin, DBeaver, DataGrip, TablePlus e terminal
- Uso de strings de conexão com os ORMs Prisma e Drizzle
- Comportamento do pool de conexões
- Boas práticas de segurança
