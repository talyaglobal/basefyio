---
date: 2026-06-02
slug: performance-and-observability
title: CLI mais rápida, provisionamento resiliente e painel completo de observabilidade
kind: improvement
version: v1.2.1
summary: A CLI inicia quase instantaneamente com divisão de código, a criação de realms no Keycloak tenta de novo automaticamente, e o painel de Administração agora inclui Google Search Console, Google Analytics, receita do Stripe e relatórios por e-mail configuráveis.
---

## Desempenho da CLI

Todo comando `bf` agora inicia em menos de 80 ms, graças ao carregamento sob demanda de módulos e à divisão de código. Durante o `bf login`, o navegador abre em paralelo com a importação dos módulos, então você vê a saída mais cedo.

## Resiliência do Keycloak

A criação de projetos agora verifica a saúde do Keycloak antes de provisionar os bancos de dados. Se o Keycloak tiver uma falha passageira, a criação do realm é repetida até 3 vezes com espera exponencial. As mensagens de erro agora incluem a causa real em vez do genérico "Failed to provision authentication realm".

## Observabilidade na Administração

O painel de Administração ganhou quatro novas abas:

- **Search Console**: cliques, impressões, CTR, posição média, principais consultas, principais páginas, divisão por dispositivo e país
- **Analytics (GA4)**: sessões, usuários, visualizações de página, taxa de rejeição, duração média, principais páginas, fontes de tráfego, gráficos por dispositivo e país
- **Stripe**: receita (líquida/bruta/taxas), MRR, assinaturas ativas, cobranças recentes, faturas com links em PDF
- **Relatórios por e-mail**: configure resumos automáticos diários, semanais, mensais ou anuais com conteúdo selecionável (usuários, projetos, equipes, Search Console, Analytics, Stripe)

## Painel

- Visão "Todas as equipes" no cabeçalho e em todas as páginas
- Selos com a contagem de projetos por membro na página Equipe
- Cartões de estatística com efeito glassmorphism em todos os painéis
