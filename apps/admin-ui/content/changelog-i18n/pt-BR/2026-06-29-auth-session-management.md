---
date: 2026-06-29
slug: auth-session-management
title: "Gerenciamento completo de autenticação e sessões: um console de usuários completo"
kind: feature
version: v2.7.0
summary: A Autenticação do projeto agora é um console de identidade completo: uma lista de Usuários mais rica, com painel de detalhes por usuário, sessões ativas de todo o realm com revogação em um clique, gerenciamento de MFA, políticas configuráveis de força bruta e senha, números de telefone e IPs reais dos clientes com geolocalização.
---

## Um console de identidade de verdade para cada projeto

A **Autenticação** do projeto deixou de ser uma simples lista de usuários e virou um console de identidade completo, com o tipo de gerenciamento de sessões e usuários que você espera de um provedor de autenticação hospedado. Tudo fica na tela de **Autenticação** do projeto, com novas abas ao lado das já existentes **Usuários**, **Configurações**, **Provedores** e **E-mail**.

## Usuários: lista mais rica + gaveta de detalhes por usuário

A tabela de **Usuários** agora mostra tudo de relance:

- **UID copiável**: pegue o ID de qualquer usuário com um clique
- Número de **telefone**
- Status de **e-mail confirmado**
- Data de **criação** e status da conta

Clique em qualquer linha para abrir uma **gaveta de detalhes** com o quadro completo de um usuário:

- UID do usuário, estado do e-mail confirmado, telefone e telefone verificado, status
- Data de **criação** e do **último login**
- **Quantidade de sessões ativas** e os **provedores de login** do usuário (e-mail + identidades OAuth vinculadas, como Google ou GitHub)
- Ações em um clique: **Editar**, **Definir senha**, **Enviar recuperação de senha**, **Enviar e-mail de verificação**, **Exigir cadastro de MFA** e **Excluir usuário**
- A **lista de sessões** do próprio usuário, com **Revogar** por sessão e **Sair de todas as sessões**

## Sessões: veja e controle quem está conectado

A nova aba **Sessões** lista **todas as sessões ativas de todos os usuários** do projeto, mostrando o usuário, o endereço IP, a **localização**, os clientes em uso e os horários de início e do último acesso. Você pode **revogar qualquer sessão** na hora.

Para isso ser realmente útil:

- **IPs reais dos clientes**: o login e o cadastro pelo SDK agora repassam o IP real do usuário final ao servidor de autenticação, então as sessões registram o endereço verdadeiro do cliente, e não um endereço de serviço interno.
- **Geolocalização**: cada sessão recebe uma estimativa de **cidade e país** derivada do IP (endereços privados aparecem como `internal`). Sessões criadas a partir desta versão mostrarão IPs e localizações reais.

## MFA: gerenciamento de autenticação multifator

A nova aba **MFA** lista todos os usuários com um fator cadastrado (app autenticador / chave de segurança), com o tipo de fator e a data de cadastro. Daqui você pode:

- **Remover um fator** para redefinir o MFA de um usuário (ele fará o cadastro de novo no próximo login)
- **Exigir cadastro de MFA** para qualquer usuário pela gaveta de detalhes: no próximo login, será pedido que configure um autenticador

## Políticas: proteção contra força bruta e regras de senha

A nova aba **Políticas** grava a política de segurança direto no seu projeto:

- **Força bruta / bloqueio**: ative a proteção e ajuste o máximo de falhas de login, os incrementos de espera, a espera máxima e o bloqueio permanente
- **Política de senha**: tamanho mínimo, classes de caracteres obrigatórias (maiúscula, minúscula, dígito, especial), **histórico de senhas** (quantas senhas anteriores são lembradas) e **expiração** em dias

## Melhorias de uso

- O painel de detalhes do usuário agora abre como uma sobreposição de verdade, corretamente acima da navegação superior.

Abra **Autenticação → Sessões** em qualquer projeto, entre de outro dispositivo e veja a sessão aparecer, com a localização. Depois experimente **Revogar** ou **Sair de todas as sessões**.
