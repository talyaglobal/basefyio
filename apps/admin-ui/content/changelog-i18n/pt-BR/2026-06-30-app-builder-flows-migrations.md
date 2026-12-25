---
date: 2026-06-30
slug: app-builder-flows-migrations
title: "App Builder, Fluxos, migrações de schema e credenciais criptografadas"
kind: feature
version: v2.8.0
summary: Transforme uma planilha em tabelas reais de banco de dados com o novo App Builder, automatize tarefas com Fluxos, evolua seu schema com migrações planejadas e fique tranquilo: as credenciais de banco de dados dos projetos agora são criptografadas em repouso.
---

## App Builder: da planilha a um backend de verdade

O novo **App Builder** (barra lateral esquerda) transforma um arquivo Excel/CSV em um modelo de dados funcional:

- Envie uma planilha: as abas são analisadas e viram tabelas com tipos de coluna inferidos.
- Um domínio (CRM, estoque, pedidos, RH…) é detectado e um conjunto padrão de funções e navegação é proposto.
- Revise e **aprove** o modelo e depois **gere** tabelas relacionais reais (com segurança em nível de linha e permissões) em qualquer projeto. Elas aparecem na hora nas telas de **Dados** do projeto.

## Fluxos: automação em fila

Cada projeto agora tem a aba **Fluxos**: defina um gatilho (manual, webhook, agendamento) e uma lista ordenada de ações (`log`, `http.request` de saída) que rodam de forma assíncrona em um worker em segundo plano, com histórico completo de execuções. Requisições de saída são protegidas contra SSRF.

## Migrações de schema

Mudou seu modelo de dados? Use **Sincronizar do Excel** e depois **planeje** uma migração: o basefyio compara o schema gerado com o novo, classifica cada mudança como segura / revisar / destrutiva e a **aplica** em uma transação (mudanças destrutivas exigem confirmação explícita).

## Segurança

- **As credenciais de banco de dados dos projetos agora são criptografadas em repouso** (AES-256-GCM) e descriptografadas de forma transparente no uso. Nada muda na forma de conectar.
- A execução de SQL agora reutiliza uma conexão em pool por projeto e traz uma lista de bloqueio de comandos reforçada.
- Se a sua sessão realmente expirar, você é levado direto a uma tela de login limpa, em vez de ficar preso em uma tela.

## Direitos do plano

Os planos agora podem liberar recursos por projeto, para que pacotes e limites sejam aplicados de forma consistente em toda a plataforma.
