---
date: 2026-06-12
slug: in-app-confirm-dialogs
title: "Diálogos de confirmação refinados em todo o painel"
kind: improvement
version: v2.4.1
summary: Os popups nativos confirm() do navegador se foram. Toda ação destrutiva (excluir buckets, linhas, documentos, projetos, consultas salvas, usuários) agora pede confirmação em um diálogo estilizado dentro do app, que combina com o seu tema.
---

## Confirmações dentro do app em todo lugar

Todas as ações destrutivas do painel agora usam um diálogo de confirmação consistente e adaptado ao tema, no lugar do popup nativo do navegador:

- **Armazenamento**: exclusão de buckets e arquivos
- **Editor de tabelas**: exclusão de linhas, remoção de tabelas, limpeza de duplicadas
- **Coleções**: exclusão de documentos e coleções
- **Editor de consultas**: exclusão de consultas salvas
- **Autenticação**: remoção de usuários do projeto
- **Projetos**: envio para a lixeira, restauração e exclusão permanente
- **Equipe**: remoção de membros, cancelamento de convites, desconexão de integrações
- **Administração e Feedback**: ações de moderação

As confirmações destrutivas se destacam visualmente (detalhe em vermelho), podem ser dispensadas pelo teclado e aparecem corretamente no modo escuro, sem popups com o visual do sistema operacional interrompendo o fluxo.
