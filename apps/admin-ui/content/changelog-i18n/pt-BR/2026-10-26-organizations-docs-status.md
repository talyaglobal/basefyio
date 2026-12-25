---
date: 2026-10-26
slug: organizations-docs-status
title: Organizações, um site de documentação próprio e uma página de status com histórico mensal
kind: feature
version: v2.9.1
summary: As equipes viram organizações, com páginas próprias e permissões por função; a documentação passa para docs.basefyio.com; e status.basefyio.com mostra cada componente com suas verificações, um registro mês a mês e e-mails de incidente para assinar.
---

## Organizações

Sua equipe agora é uma **organização**: ela tem um endereço público em `/dashboard/org/…`, um tipo (empresa, startup, agência, educação, sem fins lucrativos, open source, pessoal), descrição, site e logotipo, além de páginas próprias de Visão geral, Projetos, Membros, Faturamento e Configurações. Os links antigos de Equipe e Faturamento continuam funcionando e redirecionam para lá. Admins e membros têm **permissões por função** (criar, excluir, restaurar e mover projetos; convidar e remover membros; integrações; faturamento; redefinir a senha do banco de dados), que o proprietário define na página Membros. **Qualquer membro pode voltar a ativar um projeto desativado**, não só quem o criou.

## Documentação

A documentação agora fica em **https://docs.basefyio.com**, com os mesmos guias (Data Engine, Conexão, Tempo real, Autenticação, Armazenamento, API, SDK, CLI, Segurança e RLS, Self-hosting). Todo endereço antigo `basefyio.com/docs/…` redireciona permanentemente, e o menu Docs do painel aponta para o novo site.

## Página de status

**https://status.basefyio.com** agora é a própria página de status. Ela mostra os seis componentes monitorados (API, painel, autenticação, endpoint do banco de dados, armazenamento, tempo real) com o que cada verificação testa, um quadrado por dia que você pode inspecionar, a disponibilidade do mês em relação à meta e um navegador de meses: cada mês é registrado ao terminar e permanece lá. Criação de projetos, backups, faturamento, o site e a entrega de e-mails também aparecem, com o estado que um incidente aberto lhes atribui. **Assinar atualizações** envia um e-mail quando um incidente é aberto, muda ou é resolvido (confirme o endereço antes; todo e-mail tem um link para cancelar a inscrição), e **Reportar um problema** chega direto ao suporte. Sua página de faturamento mostra a disponibilidade do mês dos indicadores cobertos.

## Também

- As respostas da API agora trazem os cabeçalhos `RateLimit-Limit`, `RateLimit-Remaining` e `RateLimit-Reset`, para os clientes regularem o próprio ritmo; por enquanto os limites são observados, não aplicados.
- As roles de banco de dados somente leitura que faltavam em projetos criados depois de 20/10/2026 foram recolocadas automaticamente.
- A versão da plataforma é informada em `GET /api/health` e exibida no rodapé da barra lateral do painel.
