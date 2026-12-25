---
date: 2026-05-25
slug: team-roles-permissions
title: Funções de equipe e controle granular de permissões
kind: feature
version: v1.2.0
summary: As equipes agora têm três funções — Owner, Admin e Member — com uma matriz de permissões totalmente personalizável. Cada proprietário de equipe pode configurar exatamente o que Admins e Members podem fazer.
---

Gerenciar uma equipe era tudo ou nada. Você era o Owner com controle total, ou um Member que podia fazer quase tudo menos gerenciar a própria equipe. Isso criava um problema real: não dava para delegar responsabilidades sem entregar acesso demais.

Hoje isso muda.

## Novidades

### Três funções em vez de duas

Toda equipe agora tem três funções distintas:

- **Owner** — Controle total. O único que pode excluir a equipe, transferir a propriedade ou mudar as permissões das funções.
- **Admin** — Um membro de confiança que pode gerenciar as operações do dia a dia: convidar pessoas, conectar integrações, criar e excluir projetos.
- **Member** — Pode trabalhar dentro dos projetos, mas não tem acesso administrativo por padrão.

Para mudar a função de um membro, clique na lista de funções ao lado do nome nas Configurações da equipe.

---

### Matriz de permissões por equipe

Aqui está o verdadeiro poder. Todo Owner ganha um painel **Role Permissions** nas Configurações da equipe — uma tabela onde você liga e desliga exatamente o que cada função pode fazer.

As permissões são agrupadas em três categorias:

**Configurações da equipe**
- Renomear a equipe
- Convidar e reconvidar membros
- Remover membros
- Gerenciar integrações (GitHub, Vercel)

**Projetos**
- Criar projetos
- Excluir projetos
- Restaurar projetos excluídos
- Mover projetos entre equipes

**Faturamento**
- Ver faturamento e faturas
- Gerenciar planos e pagamentos

Cada permissão pode ser ligada ou desligada separadamente para as funções Admin e Member. O Owner sempre tem acesso total — essa coluna é travada.

Depois de fazer mudanças, clique em **Save Changes** no canto inferior direito. Nada é salvo até você confirmar.

---

### Padrões sensatos

Quando você cria uma equipe nova ou atualiza para esta versão, os padrões são:

| Permissão | Admin | Member |
|---|---|---|
| Renomear a equipe | ✓ | — |
| Convidar membros | ✓ | — |
| Remover membros | ✓ | — |
| Gerenciar integrações | ✓ | — |
| Criar projetos | ✓ | ✓ |
| Excluir projetos | ✓ | — |
| Restaurar projetos | ✓ | — |
| Mover projetos | ✓ | — |
| Ver faturamento | ✓ | — |
| Gerenciar faturamento | — | — |

São apenas padrões. Cada Owner pode ajustá-los ao seu fluxo de trabalho.

---

### O que isso permite

Alguns cenários reais que isso libera:

- **Freelancer com clientes**: torne seu cliente um Member com só "Create projects" ativado. Ele pode criar projetos, mas não mexe em faturamento nem integrações.
- **Agência com desenvolvedores**: promova desenvolvedores seniores a Admin para que convidem membros e gerenciem integrações, enquanto o controle do faturamento fica com você.
- **Equipe aberta**: ative todas as permissões para Members se você confia igualmente em todos — o sistema não impõe hierarquia.

---

### Controle de acesso às integrações

Antes, qualquer membro da equipe podia conectar ou desconectar as integrações GitHub e Vercel. Isso levava a situações em que alguém desconectava sem querer uma integração compartilhada.

Agora, o gerenciamento de integrações respeita a matriz de permissões. Só usuários com a permissão "Manage integrations" podem conectar ou desconectar. Todos os outros ainda podem *usar* as integrações conectadas — só não podem mudá-las.

---

## Notas técnicas

- As permissões são armazenadas por equipe no banco, não globalmente. Cada equipe tem sua própria configuração.
- A verificação de permissão acontece no backend (a API rejeita requisições não autorizadas) e no frontend (os botões ficam ocultos para quem não tem acesso).
- Equipes existentes recebem automaticamente as linhas de permissão padrão durante a migração do banco — nenhuma configuração manual é necessária.
- A função Owner tem todas as permissões fixadas no código e não pode ser restringida.
