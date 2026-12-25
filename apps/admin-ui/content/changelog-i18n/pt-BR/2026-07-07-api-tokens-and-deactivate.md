---
date: 2026-07-07
slug: api-tokens-and-deactivate
title: "Tokens de API, desativação de projetos, uma página dedicada de Tempo real e autenticação mais robusta"
kind: feature
version: v2.9.0
summary: Gere tokens de API com escopo para que seus agentes e scripts operem sua conta pela API, desative projetos para liberar uma vaga no plano sem perder dados, gerencie o tempo real em uma página própria e recupere um realm de autenticação com problema em um clique.
---

## Tokens de API: deixe seus agentes operarem sua conta

**Conta → Tokens de API** é uma nova página para gerar
**tokens de acesso pessoal com escopo** (`bf_pat_…`), que permitem a um agente ou
script agir em seu nome pela API REST, sem login no painel.

- **Escopos granulares.** Conceda só o que o token precisa: `projects:read`,
  `sql:run`, `storage:write`, `realtime:write`, `auth:read` e outros, agrupados
  por recurso, com *selecionar tudo* em um clique.
- **Mostrado uma única vez.** O segredo aparece só na criação; depois, apenas
  o prefixo fica armazenado. Guardamos um hash SHA-256, nunca o token em si.
- **Ciclo de vida completo.** Renove um token para trocar o segredo ou revogue-o
  para cortar um agente na hora. Defina uma data de expiração opcional para automações de curta duração.

A primeira área preparada para tokens são os **bindings de tempo real**: um agente com um
token `realtime:write` pode ligar ou desligar o tempo real de qualquer tabela nos seus
projetos. Mais endpoints passarão a aceitar tokens com o tempo.

O guia de uso completo está na documentação, em **API Tokens**.

## Desativar um projeto: libere uma vaga sem excluir dados

Precisa de espaço para um novo projeto, mas não quer excluir um antigo? **Desative-o**.

- **Congelado, não perdido.** Um projeto desativado fica fechado para uso, mas os dados,
  a autenticação e o armazenamento são preservados intactos.
- **Fora da cota do plano.** Projetos desativados **não contam** no limite de projetos
  do plano, então a vaga liberada fica disponível na hora para um novo projeto.
- **Reativação em um clique.** Traga-o de volta quando quiser: reativar só exige uma
  vaga de projeto livre. Se você estiver no limite, avisamos para subir de plano ou
  excluir ou desativar outro projeto antes.
- **Retenção de 14 dias.** Se continuar desativado, o projeto é removido em definitivo após
  14 dias. Encontre os projetos desativados em **Desativados**, na barra lateral de projetos,
  logo abaixo da Lixeira.

Projetos ativos agora têm um selo de status **verde-azulado**; os desativados mostram um
selo **cinza** neutro, para você diferenciá-los de relance.

## Uma página dedicada de Tempo real

O Tempo real saiu de Configurações e ganhou uma **página própria no projeto**, deixando em destaque
o gerenciamento de quais tabelas e coleções transmitem eventos de alteração. E agora
é possível automatizá-lo por script com tokens de API e chaves de serviço do projeto.

## Autenticação mais robusta

- **Reparo do realm em um clique.** Se o backend de autenticação de um projeto ficar em mau estado,
  a página de Autenticação agora mostra um erro claro com o botão **Reparar autenticação**,
  que provisiona um realm novo e reaponta o projeto, sem precisar abrir
  chamado no suporte.
- **Erros tratados.** Chamadas de autenticação que atingem um backend inacessível agora retornam um
  502 limpo em vez de um 500 confuso, e o painel continua respondendo.
