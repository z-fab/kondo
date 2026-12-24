# Practices

<!-- Kondo defaults: o padrão do kondo, desligável por id (kondo rule off k04). Project: boas práticas do projeto, como as regras (kondo rule propose --practice). -->

## Kondo defaults

- k01 · must · active · scope: all — Antes de criar função, componente ou estilo, procurar se já existe (busca no código e Library). Achou parecido: reaproveitar ou dizer por que não.
  from: kondo default
- k02 · must · active · scope: all — Mudança de comportamento vem com teste que falharia antes dela.
  from: kondo default
- k03 · must · active · scope: all — Sem segredo, chave ou dado pessoal em código, cartão, log ou captura; use variável de ambiente ou o cofre do projeto.
  from: kondo default
- k04 · must · active · scope: all — Não silenciar falha para passar: nada de pular ou desligar teste, nem engolir exceção. Corrija ou registre como bloqueio.
  from: kondo default
- k05 · must · active · scope: all — Dependência nova só com o motivo dito ao usuário; antes, ver se a biblioteca padrão ou o que o projeto já usa resolve.
  from: kondo default
- k06 · should · active · scope: all — A menor mudança que resolve o cartão. Generalidade ou recurso fora do Plan vira ideia (`kondo new`), não código.
  from: kondo default
- k07 · should · active · scope: all — Seguir as convenções do arquivo e do módulo (nomes, estrutura, estilo) em vez de preferência própria.
  from: kondo default
- k08 · should · active · scope: all — Apagar o código e a documentação que a mudança deixa sem uso, e atualizar os documentos que ela afeta (README, Arquitetura) na mesma entrega.
  from: kondo default
- k09 · should · active · scope: all — Mensagem de erro diz o que aconteceu e o que fazer.
  from: kondo default
- k10 · should · active · scope: all — Duas implementações da mesma coisa: a preferida vira regra e a outra vai para "Evitar" na Library.
  from: kondo default

## Project
