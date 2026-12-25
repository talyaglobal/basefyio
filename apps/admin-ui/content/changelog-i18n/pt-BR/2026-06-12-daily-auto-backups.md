---
date: 2026-06-12
slug: daily-auto-backups
title: "Backups automáticos diários com retenção de 7 dias"
kind: feature
version: v2.3.1
summary: Todo projeto ativo agora recebe um backup automático uma vez por dia. Os backups dos últimos 7 dias são mantidos; os mais antigos são removidos automaticamente, para o armazenamento nunca inchar.
---

## Backups diários automáticos

Todo projeto ativo agora ganha um **backup diário às 03:00 UTC**, sem nenhuma configuração:

- **Banco de dados**: dump SQL completo do banco de dados do projeto
- **Autenticação**: configuração do realm e usuários
- **Configuração do projeto**: metadados e configurações

Os arquivos do Armazenamento não são duplicados nos backups: eles já ficam em armazenamento de objetos, e o principal risco de perda que um backup cobre é o banco de dados.

## Retenção de 7 dias

Os backups automáticos são mantidos por **7 dias** e depois removidos automaticamente. Exportações manuais mantêm a validade atual de 24 horas. Seu armazenamento fica limitado: cerca de 7 backups por projeto a qualquer momento.

## Restauração pelo painel

Os backups automáticos aparecem em **Backup e exportação → Backups na nuvem**, junto das exportações manuais, com o selo **Automático**. A restauração funciona do mesmo jeito:

- Restaurar **no projeto existente** (sobrescrever) ou
- Restaurar **como um novo projeto**

Cada execução de backup e limpeza é registrada no log de atividades do projeto.
