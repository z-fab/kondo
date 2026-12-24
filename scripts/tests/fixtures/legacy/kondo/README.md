# .kondo — o registro do produto

Gerado pelo kondo (`kondo readme`); não edite à mão, rode o comando de novo. Serve a qualquer agente, com ou sem o skill do kondo.

## O que há em cada pasta

- `cards/<id>/` — um cartão por pasta: `<id>.md` (o cartão: estágio no frontmatter, perguntas, decisões, notas e Log; só a CLI escreve), `design.md` (o Design), `plan.md` (o Plan: Goal, Approach, Tasks, Tests) e `refs/`. Um cartão fundido em outro fica em `cards/<alvo>/merged/<id>/`.
- `project/` — o que vale para o projeto inteiro: `overview.md` (objetivo, para quem, escopo, sucesso), `personas.md`, `glossary.md` (termo, significado, palavras a evitar), `rules.md` (diretrizes de produto e experiência), `architecture.md` (stack, módulos, dados, integrações, fluxo principal) e `practices.md` (boas práticas: o padrão do kondo k01–k10 e as do projeto).
- `inbox.md` — memória ainda sem cartão.
- `areas.md` — as áreas do produto (o `scope` das regras usa estes nomes).
- `refs/` — relatórios, capturas e pesquisa.
- `config` — limites de WIP e a língua do conteúdo (`lang`).

## Regras obrigatórias

Cada regra é uma linha com id: `- r7k2 · must · active · scope: <área|all> — texto`. As linhas `must · active` de `project/rules.md` e `project/practices.md` são obrigatórias em todo trabalho do escopo (a área do cartão, ou `all`). `should` é recomendação. `proposed` ainda espera o usuário e não vale; `retired`, `rejected` e `off` não valem.

## Antes de criar algo

Procure se já existe: busca no código, `project/architecture.md` (módulos e caminhos) e `project/glossary.md` (os nomes certos; a coluna avoid lista palavras a não usar em texto). Achou parecido: reaproveite ou diga por que não (k01).

## Trabalho em andamento

`kondo status` mostra o que está em building, review e na fila. Sem o kondo: os cartões com `status: building` no frontmatter de `cards/*/<id>.md`; o próximo passo está em `next:` e as tarefas em `plan.md`.

## Antes de trabalhar num cartão

`kondo brief <id>` junta tudo para o cartão: o objetivo do projeto, as regras MUST do escopo (inteiras), as SHOULD, os termos do glossário que aparecem no cartão, as personas do Plan, decisões, perguntas e alertas. `kondo pending` lista o que espera o usuário.
