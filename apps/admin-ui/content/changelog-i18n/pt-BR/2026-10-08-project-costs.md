---
date: 2026-10-08
slug: project-costs
title: "Custos por projeto no Faturamento"
kind: feature
summary: O Faturamento agora detalha o período atual projeto a projeto (computação, armazenamento do banco de dados, armazenamento de arquivos, tráfego de saída e requisições de API), com totais acumulados e projetados.
---

## Veja quanto custa cada projeto

**Faturamento → Custos por projeto** é uma nova seção que mostra, para o período
de faturamento atual, quanto soma o uso de cada projeto:

- **Computação**: cada projeto é classificado em uma faixa de computação (Micro, Small,
  Medium, Large, XL) e cobrado por hora ativa. Projetos em infraestrutura
  compartilhada são dimensionados pelo tamanho do banco; projetos pausados
  deixam de acumular computação.
- **Armazenamento de banco e de arquivos**: por GB-mês, proporcional ao tempo em que o
  projeto existiu no período.
- **Tráfego de saída e requisições de API**: o tráfego de saída é medido por GB; as requisições de API são
  contadas por milhão, mas por enquanto estão incluídas na computação (a tarifa é zero).

Cada projeto se expande em seus itens, e o rodapé mostra os custos **atuais**
e **projetados** do período, com uma barra de progresso dos dias restantes.
**Mostrar tarifas de uso** lista as tarifas exatas por hora, por GB e por requisição
por trás dos números.

Os valores são calculados pelas tarifas padrão de uso. Os planos continuam sendo cobrados pelo
preço mensal fixo; o detalhamento mostra como o uso por trás desse preço se
distribui entre os projetos.

### Nos bastidores

- O uso agora é medido **por projeto**, além de por equipe: requisições de API e
  banda são atribuídas ao projeto indicado na requisição, o tamanho do banco
  é medido a cada seis horas e o armazenamento de arquivos é medido por projeto na
  varredura de armazenamento.
- O medidor **Tamanho do banco de dados** da equipe, em Uso, agora reflete o tamanho real
  dos seus bancos, em vez de ficar em zero.
