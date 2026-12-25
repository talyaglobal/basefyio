---
date: 2026-06-14
slug: live-everywhere-and-feedback
title: "Atualizações ao vivo em todo lugar, comentários de feedback editáveis e um login da CLI mais limpo"
kind: feature
version: v2.6.0
summary: O painel inteiro agora se atualiza em tempo real sem recarregar, comentários e respostas de feedback podem ser editados ou excluídos, e a página de login da CLI do basefyio ganhou um redesign limpo.
---

## Atualizações ao vivo em todo o painel

O tempo real não é mais só da grade de dados. Cada tela do projeto agora se atualiza no momento em que algo muda, em qualquer aba aberta e em qualquer dispositivo:

- **Tabelas**: linhas e lista de tabelas atualizam em inserções, atualizações, exclusões e mudanças de schema
- **Armazenamento**: buckets e listas de arquivos atualizam em uploads, exclusões e mudanças de bucket
- **Autenticação**: a lista de usuários atualiza quando usuários são criados, editados ou removidos
- **Backup e exportação**: backups na nuvem aparecem assim que terminam
- **Feedback**: novos comentários, edições, mudanças de status e exclusões aparecem na hora

Abra duas abas, mude algo em uma e veja a outra acompanhar, sem botão de recarregar.

## Editar e excluir comentários de feedback

Comentários e respostas agora podem ser **editados** e **excluídos**:

- Os autores podem editar os próprios comentários (aparece a marca "editado") e excluí-los
- Excluir um comentário mantém as respostas: a conversa continua intacta
- Cada edição e exclusão é registrada no histórico de atividades do feedback

## Um login da CLI mais limpo

Após `basefyio login`, a página de confirmação no navegador ganhou um redesign limpo, mostrando os detalhes da sua máquina, CLI, Node e plataforma. A contagem regressiva confusa para fechar sozinha acabou: a página simplesmente avisa que é seguro fechar a aba.

## Correções de confiabilidade

- A **exportação e restauração** de projetos não quebram mais a autenticação: projetos restaurados mantêm os logins funcionando, e as exportações são concluídas de forma confiável
- A restauração funciona na primeira tentativa, sem o aviso enganoso de "já existe"
