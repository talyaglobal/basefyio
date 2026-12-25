---
date: 2026-06-09
slug: dashboard-realtime-and-ux
title: "Painel em tempo real, novo Editor de tabelas e melhorias de uso"
kind: improvement
version: v2.1.0
summary: Todas as páginas do painel agora se atualizam em tempo real, sem recarregar. O Editor de tabelas tem um layout mais limpo, com mais espaço para os dados. Há também novas notificações do Changelog, modais de importação mais inteligentes e várias correções práticas.
---

## Tempo real em todo lugar

O painel inteiro agora reflete as mudanças na hora, sem precisar recarregar a página.

- **Pastas e tags** agora são transmitidas por eventos em tempo real. Criar, renomear ou excluir uma pasta ou tag aparece imediatamente para todos os membros da equipe.
- O **painel principal** atualiza sozinho a contagem de projetos, as listas de membros e as estatísticas quando há qualquer atividade da equipe.
- **Faturamento, configurações da equipe e todas as outras páginas** ficam sincronizados pelo sistema compartilhado de eventos em tempo real.

---

## Novo Editor de tabelas

O Editor de tabelas ganhou um layout reformulado para maximizar a área de dados:

- Removemos o título avulso "Table Editor" para recuperar espaço vertical.
- Os botões de ação (Importar dados, Limpar duplicadas, Nova tabela) agora ficam integrados à barra de abas, compactos ao lado das tabelas abertas.
- A grade de dados ficou mais alta e em destaque.

---

## Popup de notificação do Changelog

Um novo popup "Novidades" aparece no canto inferior direito de qualquer página do painel quando uma nova entrada do Changelog é publicada.

- Clique no popup para ler a entrada completa.
- Feche-o no botão X e ele não reaparece para essa entrada.
- O popup se esconde automaticamente durante uma importação, para não sobrepor.

---

## Estabilidade do modal de importação

O modal de importação do Supabase não pode mais ser fechado sem querer durante uma importação:

- Clicar fora do modal ou pressionar Escape durante a importação não o fecha mais.
- O botão de minimizar (−) continua disponível para deixar a importação em segundo plano de propósito.

---

## Coleções NoSQL

O basefyio agora inclui um repositório de documentos NoSQL completo, construído sobre o JSONB do PostgreSQL, sem precisar de banco externo.

- **Editor de coleções**: uma nova interface dedicada em cada projeto permite criar coleções, inserir documentos JSON, consultar com filtros e gerenciar índices, tudo pelo painel.
- **Operações CRUD**: inserção de um ou vários documentos, atualização parcial (merge) ou substituição total, exclusão por ID ou por filtro.
- **Consultas**: filtre documentos com sintaxe JSON (por exemplo, `{"status":"active"}`), ordene por qualquer campo, projete campos específicos e pagine os resultados.
- **Gerenciamento de índices**: crie índices em campos dos documentos direto pela interface, para consultas mais rápidas.
- **API REST pública**: toda operação de coleção está disponível pela API REST pública em `/rest/v1/collections/...`, com autenticação por chave de API e suporte a Row-Level Security.
- **Registro de atividades**: todas as operações de coleção (criar, remover, inserir, atualizar, excluir) são registradas no fluxo de atividades do projeto.

---

## Outras melhorias

- **Proteção da equipe padrão**: sua equipe pessoal (padrão) não pode mais ser excluída pela interface. Renomear continua funcionando.
- **Atalho na confirmação de exclusão**: clicar no nome do projeto em negrito no diálogo de confirmação agora preenche o campo automaticamente, em vez de copiar para a área de transferência.
- **Contador da lixeira**: a seção Lixeira na barra lateral sempre mostra a quantidade de itens, mesmo vazia.
- **Lixeira de todas as equipes**: a visualização de projetos excluídos agora funciona corretamente com "Todas as equipes" selecionado.
