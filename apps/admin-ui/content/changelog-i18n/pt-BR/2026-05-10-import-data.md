---
date: 2026-05-10
slug: import-data-wizard
title: Importe arquivos CSV e Excel direto para a tabela
kind: feature
version: v1.0.0
summary: Arraste e solte seus arquivos CSV ou Excel, mapeie as colunas e importe. Sem precisar de SQL.
---

Você não precisa mais escrever SQL para importar um arquivo CSV ou Excel para a tabela.

Clique no botão **Importar dados** no Editor de tabelas, arraste e solte o arquivo, e nós cuidamos do resto.

## Como funciona?

1. **Selecione o arquivo**: arraste e solte arquivos CSV, TSV ou Excel. Vários arquivos são aceitos.

2. **Ajuste as configurações**: os tipos de coluna são detectados automaticamente. Adicione a uma tabela existente ou crie uma nova. Você pode mapear manualmente para onde vai cada coluna.

3. **Inicie a importação**: acompanhe em tempo real quantas linhas foram gravadas, com uma barra de progresso. Você pode cancelar a qualquer momento.

4. **Pronto!** Veja a duração, a taxa de sucesso e a lista das linhas que falharam.

## E se o registro já existir?

Se o arquivo tiver linhas em conflito com registros existentes na tabela, há três opções:

- **Ignorar**: manter o registro existente e descartar o novo
- **Sobrescrever**: atualizar com os novos dados
- **Gerar erro**: interromper a operação se houver conflito

## Não se preocupe com arquivos grandes

Mesmo arquivos de centenas de megabytes são importados sem problemas. As linhas que falham são gravadas em um arquivo de relatório separado, que você pode baixar para ver por que foram rejeitadas.
