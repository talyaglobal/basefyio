---
date: 2026-05-12
slug: realtime-notifications
title: As notificações agora são em tempo real
kind: feature
version: v1.0.2
summary: Novo feedback, comentário ou mudança de status? Agora você é avisado na hora.
---

Antes, quando um usuário enviava um feedback, era preciso recarregar a página ou esperar alguns segundos para vê-lo.

Isso acabou. Assim que algo acontece, o sino de notificações toca, sem espera.

## Quais eventos disparam notificações em tempo real?

- **Novo feedback recebido**: entregue na hora aos admins.
- **Status do feedback alterado**: visível para o autor do feedback e para os admins.
- **Novo comentário**: uma prévia do comentário aparece na notificação.

## Quão rápido é?

Antes havia um atraso médio de 15 segundos. Agora é menos de 1 segundo. Tempo real de verdade.

## E se algo der errado?

Se precisar desativar as notificações em tempo real, você pode desligá-las com uma variável de ambiente, sem fazer deploy do app de novo. Desativadas, as notificações não chegam, mas o app continua funcionando normalmente: você só vê as mudanças ao recarregar a página.
