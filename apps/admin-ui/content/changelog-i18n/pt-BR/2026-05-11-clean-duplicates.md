---
date: 2026-05-11
slug: clean-duplicates
title: Limpe linhas duplicadas com um único clique
kind: feature
version: v1.0.1
summary: Encontre registros duplicados na tabela, veja quantos serão excluídos e limpe-os com um clique.
---

Depois de importações em massa, você pode acabar com registros duplicados na tabela. O mesmo e-mail duas vezes, o mesmo código de produto três vezes... Limpar isso à mão é tedioso e arriscado.

Agora dá para resolver com o botão **Limpar duplicadas** no Editor de tabelas.

## Como usar?

1. **Quais colunas verificar?** Por exemplo, selecione a coluna `email`. Linhas com o mesmo e-mail são consideradas duplicadas. Você também pode selecionar várias colunas, como `brand + product_code` juntas.

2. **Veja a contagem antes**: você terá a resposta para "Quantas linhas serão excluídas?" antes de qualquer remoção.

3. **Limpe**: confirme, e as linhas duplicadas são excluídas. O registro mais antigo de cada grupo é mantido e os demais são removidos.

## O que saber

- **Irreversível.** Linhas excluídas não podem ser recuperadas. Sempre pré-visualize antes.
- **Muito rápido.** Termina em segundos mesmo com milhões de linhas.
- Se houver linhas ligadas a outras tabelas (chave estrangeira), o sistema avisa: você precisará resolver essas referências primeiro.
