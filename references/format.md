# Formato de armazenamento do `.kondo/` (pasta por cartão; Project desde a 2.0)

Todo o estado do `kondo` vive em `.kondo/`, na raiz do repositório Git. Quem escreve é sempre a CLI (`kondo.mjs`). Edições à mão no cartão ou no `inbox.md` são negadas pelo hook PreToolUse; o `check` aponta o que foi editado por fora (`edited_outside_cli`, comparando com o HEAD). `design.md` e `plan.md` podem ser editados à mão, e a CLI lê e valida.

```text
.kondo/
├── .gitignore                    # contém ".cache/" (criado por init)
├── config                        # limites de WIP e língua (lang)
├── README.md                     # o que há em cada pasta e como consultar (gerado pelo kondo)
├── project/                      # o Project (ver abaixo)
│   ├── overview.md  personas.md  glossary.md
│   └── rules.md     architecture.md  practices.md
├── areas.md                      # áreas e o log de criação e aposentadoria
├── inbox.md                      # linhas de memória sem cartão
├── refs/<nome>.md                # material bruto que não pertence a um cartão
├── cards/<id>/
│   ├── <id>.md                   # o cartão: frontmatter, texto, Open Questions, Decisions, Notes, Log
│   ├── design.md                 # o Design (kondo shape)
│   ├── plan.md                   # o Plan: Goal, Approach, Tasks, Tests (kondo plan)
│   ├── refs/<nome>.md            # material longo do cartão
│   └── merged/<origem>/          # cartão fundido neste (a pasta inteira; fusões aninham)
└── .cache/                       # ignorado pelo Git (ver abaixo)
```

- A pasta deriva do id, e a existência do arquivo `<id>.md` é o vínculo. Não há pasta de itens nem pasta de specs, e não há campo de caminho para documento externo.
- Renomear, arquivar ou fundir é mover a pasta. Onde a pasta está diz se o cartão foi fundido e em quê: `cards/<destino>/merged/<origem>/`.
- Um id é um slug: minúsculas, dígitos e hífen, começando por letra ou dígito.

## Cartão (`cards/<id>/<id>.md`)

Frontmatter YAML, depois o texto livre e as seções que a CLI gerencia. Chaves desconhecidas são preservadas.

```yaml
---
id: open-reading
title: Leitura aberta
summary: Ler todos os capítulos sem conta.
status: building              # idea | shaping | ready | building | review | done | archived
rank: 1                       # posição na fila pronta (automático ao entrar em ready)
milestone: lancamento         # agrupamento opcional
area: reading                 # slug de .kondo/areas.md; sem campo = Unsorted
delivery: commit:46e27c1      # a partir de review: commit:<sha>, PR#n, tag:<nome>, URL ou none
next: Escrever o redirecionamento das URLs antigas
blocked:                      # o que trava, se algo trava
follows:                      # este cartão continua outro (direcional)
  - app-login
related:                      # mesmo assunto (independente)
  - app-progresso
links_pending:                # vínculos propostos pelo agente, aguardando o usuário
  - related:app-progresso
design_outdated: building     # só quando a forma mudou com o cartão em building ou review; a escolha do usuário limpa
seq: 7                        # contador do cartão; sobe a cada decisão que pode mudar o Design
delivered_scope: 6            # só depois que o usuário escolheu entregar o escopo implementado (seq daquele momento)
steps_at: 2026-12-12          # último avanço nos tasks do Plan (data)
created_at: 2026-11-27
updated_at: 2026-12-12
---
```

- `seq` é o contador da desatualização (ver abaixo). A CLI o mantém; não se edita à mão.
- `delivery: none` é gravado por `move <id> review --no-ref --note "..."`. Não se define à mão.
- `links_pending` guarda `follows:<id>` ou `related:<id>`. Vínculo pendente não entra no `brief`.
- `design_outdated` é gravado quando a forma muda com o cartão em `building` ou `review`. Continua até a escolha do usuário: `move <id> review|done --user-said "..."` (entregar o que foi feito) ou `move <id> archived --superseded-by <novo> --user-said "..."` (arquivar como substituído).
- `seq` também sobe quando `shape` reescreve o texto do Design (`--mark` não sobe), então o Plan escrito para o Design anterior fica desatualizado.
- `done -> done by=user via=chat "..." — approved after the fact` no Log é gravado por `kondo approve <id> --user-said "..."`: registra a aprovação de um cartão que chegou a `done` sem ela e resolve o `done_without_approval`.
- `delivered_scope` é gravado quando o usuário escolhe entregar o escopo implementado de um cartão com `design_outdated`. Em `review` e `done`, decisões até esse seq não desatualizam o Design nem o Plan; voltar a `building` ou arquivar apaga o campo. `show` e `brief` dizem `Delivered: scope of the Design up to seq N; the rest continues in <cartão que segue este>`; as decisões que mudaram o Design depois do Plan que a entrega seguiu (sem `--no-design-change`) aparecem no `recall` como `[not delivered ...]`, e a entrega sugere registrar para onde foram (`capture <id> --type info "..." --replaces ^id --user-said "..."`).
- Ids reservados: `plan`, `design`, `refs` e `merged` (colidem com os arquivos e pastas do cartão).
- Listas são blocos YAML (`- id`); `follows: [a, b]` também é lido.

### Seções do corpo

Só estas são gerenciadas. Texto livre antes delas, até 1.500 caracteres.

```markdown
## Open Questions
- [ ] Manter a leitura gratuita? — options: Sim, só o certificado cobra | Não, tudo pago

## Decisions
- 2026-12-12: [decision] Manter a leitura gratuita? -> Sim, só o certificado cobra. (user, chat "sim, leitura livre") ^dh41 #s1

## Notes
- 2026-12-12: [info] Testado no navegador do celular. (agent, cli) ^t4zv

## Log
- 2026-12-12: new -> idea by=agent via=cli
- 2026-12-12: idea -> shaping by=user via=chat "ok, pode seguir"
- 2026-12-12: answered "Manter a leitura gratuita?" by=user via=chat "sim, leitura livre"
- 2026-12-12: shaping -> ready by=agent via=cli
- 2026-12-12: building -> review by=agent via=cli — Conferido: capítulos abrem sem login
- 2026-12-12: review -> done by=user via=chat "ok, aprovado"
```

- **Open Questions:** `- [ ] pergunta` (pendente). Opcionalmente, `— options: a | b`, com até 6 respostas de até 120 caracteres. Pergunta: até 300 caracteres. Um cartão com pergunta aberta não passa a `ready`.
- **Decisions:** linhas de memória do tipo `decision`. Quando uma pergunta é respondida (`answer`), a linha sai com `-> resposta` e a pergunta sai de Open Questions. Decisão: até 500 caracteres.
- **Notes:** linhas de memória dos tipos `discussion`, `watch` e `info`. Nota: até 400 caracteres.
- **Log:** só transições, respostas, vínculos, marcações do Design e criação de área. Formatos abaixo.
- Os tasks do cartão não têm seção própria: são as Tasks de `plan.md`.

Linhas antigas, sem `[tipo]`, continuam válidas: em Decisions são `decision`, em Notes são `info`. Seções com outro nome são preservadas e assinaladas pelo `check` (`item_custom_sections`).

### Linhas do Log

```text
- AAAA-MM-DD: <de> -> <para> by=<user|agent> via=<chat|board|cli>["citação"] [force] [— motivo]
- AAAA-MM-DD: new -> idea by=<...> via=<...>                 primeira linha de todo cartão criado pela 0.4
- AAAA-MM-DD: answered "<pergunta>" by=user via=chat "<citação>"
- AAAA-MM-DD: link added|proposed|confirmed|rejected|removed <follows|related|followed-by> <id> by=... via=... — motivo
- AAAA-MM-DD: design changed in <building|review> by=... via=... — the user chooses: ...
- AAAA-MM-DD: design marked by=... via=... — <nota>          (shape --mark)
- AAAA-MM-DD: building -> archived by=... via=... — <motivo>  (as demais transições seguem a mesma forma)
```

- `by=user via=chat "..."`: a citação recebida em `--user-said`. `via=board`: clique no quadro. `force`: passagem por `--force --why`.
- A idade no estágio vem da última linha `-> <estágio>`. Editar não a zera.
- Cartão sem nenhuma linha com `by=` é tratado como 0.2, e as regras de citação não se aplicam.
- Vínculo: o cartão que continua registra `follows` e o cartão continuado registra `followed-by`. Os dois guardam o motivo.

## Memória (linhas de decision, discussion, watch e info)

```markdown
- AAAA-MM-DD: [tipo] Texto de uma linha. (quem, onde) ^xxxx #sN
- ~~AAAA-MM-DD: [tipo] Texto antigo. (quem, onde) ^yyyy~~ → ^xxxx #sN
- AAAA-MM-DD: [decision] Botão "Ler". — no design change: só o texto mudou. (user, chat "ok") ^xxxx #sN
```

- **tipo:** `decision`, `discussion`, `watch` ou `info`.
- **quem, onde:** `(user, chat "...")`, `(user, board)`, `(agent, cli)`. Só `user` grava `decision`. Sem `--user-said`, a CLI grava `discussion` e avisa.
- **^xxxx:** quatro caracteres `[a-z0-9]`, gerados pela CLI e únicos no repositório inteiro (cartões e inbox). É com ele que outras linhas e o Design apontam.
- **#sN:** a sequência do cartão. Toda decisão gravada no cartão leva o próximo número de `seq` e o carrega no fim da linha. Nota, `watch` e `info` não sobem a sequência.
- **— no design change: motivo:** decisão que não muda o Design. Vem de `capture --no-design-change "motivo"` ou de `answer --no-design-change "motivo"`. A linha continua com `#sN`, mas não desatualiza o Design.
- **Substituição:** `--replaces ^yyyy` risca a linha antiga no lugar (`~~...~~ → ^xxxx`). Só decisão do usuário substitui decisão. Nada é apagado.
- Limites: decisão 500 caracteres; nota e os demais tipos, 400.

### Desatualização por sequência

- O Design (`design.md`) guarda `design_seq`: a `seq` do cartão quando foi escrito ou marcado.
- **Design desatualizado:** existe linha de decisão do cartão com `#sN` maior que `design_seq`, sem a marca de "no design change"; ou o cartão teve a forma mudada em `building` ou `review` (`design_outdated`).
- **Plan desatualizado:** `plan_seq` menor que `design_seq`. O Plan guarda `plan_seq` quando `kondo plan` o escreve.
- `kondo brief <id>` mostra na primeira linha o que está desatualizado e o comando que resolve. Toda escrita da CLI num cartão imprime o mesmo alerta.

## Design (`cards/<id>/design.md`)

```markdown
---
card: open-reading
updated: 2026-12-12
design_seq: 7
---

Leitura livre; conta só para salvar progresso.

- Capítulos abrem sem login, ligados à decisão ^xxxx
```

- Frontmatter: `card`, `updated` (data da última escrita) e `design_seq`.
- Corpo: narrativa curta do que será feito e como funciona, pontos ligados às decisões (`^xxxx`), diagramas Mermaid quando ajudam e uma seção `## Out of scope`. A CLI não impõe títulos. O limite é de 3.000 caracteres; passar disso é recusado na escrita.
- `kondo shape <id> --text "..."` ou `--file <caminho>` reescreve o arquivo inteiro e carimba `design_seq`. Se o arquivo trouxer frontmatter, a CLI o descarta.
- `kondo shape <id> --mark --note "..."` só carimba, sem reescrever: para um Design que continua valendo ou que foi editado à mão. Exige `--note`. Em `building` ou `review` com decisão mais nova que o Design, exige também `--user-said`: só o usuário diz que o Design ainda vale; sem a frase, a CLI recusa e aponta as duas saídas (marcar com a frase dele, ou reescrever o Design, que leva ao fluxo de `design_outdated`).
- O `check` avisa `design_cites_struck` quando o Design cita um `^id` riscado ou inexistente.

## Plan (`cards/<id>/plan.md`)

```markdown
---
card: open-reading
updated: 2026-12-12
plan_seq: 7
---

# Plan: Leitura aberta

Card: `open-reading` · Design: [design.md](./design.md)

Tasks: `- [ ]` to do · `- [/]` doing · `- [x]` done · `- [x] ~~task~~ — skipped: reason` · Tests: `- [ ]` pending · `- [x] test — evidence: <command> → <result>`

## Goal
Capítulos abrem sem conta.

## Approach
Rotear por slug e manter o progresso no navegador.

## Tasks
- [x] Rotear capítulos por slug
- [/] Migrar o progresso salvo
- [ ] Redirecionar as URLs antigas
- [x] ~~Migrar progresso antigo~~ — skipped: ninguém usa

## Tests
- [x] Capítulo abre sem conta — evidence: node --test → 3 passed
- [ ] Link antigo redireciona
```

- Frontmatter: `card`, `updated`, `plan_seq`. O cabeçalho (título, link para o Design e a legenda) é escrito pela CLI.
- Seções, nesta ordem: **Goal**, **Approach**, **Tasks**, **Tests**. `kondo plan` escreve o documento inteiro; as seções que faltarem entram vazias. Texto livre antes da primeira seção vira o Goal, quando não há seção Goal.
- Linha opcional `Personas:` (em qualquer lugar do Plan, fora de bloco de código): `Personas: <nome> — por quê; <nome> — por quê`, no máximo duas; cartão sem tela diz `Personas: nenhuma — motivo`. A linha só é dividida por `;` (ou, se não der, por `,`) quando cada parte tem ` — ` ou começa com o nome de uma persona de `personas.md`; senão é uma persona só, e um `;` dentro do porquê não cria outra. O `brief` inclui as personas escolhidas; o `check` acusa `plan_personas` para mais de duas e para nome fora de `personas.md` (sugere `persona propose`).
- Seção opcional `## Try it` (ou `## Experimente`), depois de Tests: uma lista de 2 ou 3 passos que o usuário abre e confere na Review (`- Abra a home`, `- Clique em Abas`). Vale quando `kondo dod <id> --try` não gravou passos (lê no máximo 3 itens). Não conta como task nem como test.
- Limites: 250 linhas e 10 seções (`plan_too_long`, `plan_too_many_sections`).
- **Tasks** (`kondo step`): `- [ ]` a fazer; `- [/]` fazendo; `- [x]` feita; `- [x] ~~texto~~ — skipped: motivo` pulada. Pular exige `--why`.
- **Tests** (`kondo test`): `- [ ]` pendente; `- [x] texto — evidence: <comando> → <resultado>` passado. Passar exige evidência no formato `<comando> → <resultado>` (`->` também vale). Teste marcado sem evidência gera `test_without_evidence`.
- Linha fora do formato gera `malformed_plan` e bloqueia a ida para `review`: qualquer item de lista que não seja checkbox válido (`1.`, `-` solto), em qualquer indentação, e `## Tasks` ou `## Tests` repetidos. Continuação só com 2+ espaços logo abaixo de um checkbox. Edição manual é permitida; a CLI lê e valida.
- Para ir a `ready`, o Plan precisa de Goal e de pelo menos uma Task. Para ir a `building`, de pelo menos uma Task e um Test.

## Project (`.kondo/project/`)

Arquivos planos em Markdown, com seções fixas, validados pelo `check`. Escritos pela CLI (`rule`, `term`, `persona`, `arch`); os documentos que o código ou os skills leem continuam em `docs/` do projeto, e o Project aponta para eles em vez de copiar.

| Arquivo | Seções fixas |
| --- | --- |
| `overview.md` | Goal, For whom, In scope, Out of scope, Success e Audit (um item `- <data> · <commit>` da última auditoria, que `kondo project audit --done [--sha <commit>]` grava ou substitui; sem ele, e com cartões, o `status` lembra a auditoria) |
| `personas.md` | uma linha com id por persona (abaixo) |
| `glossary.md` | uma linha com id por termo (abaixo) |
| `rules.md` | diretrizes de produto e experiência, linhas com id |
| `architecture.md` | Stack, Modules (nome, caminho, papel), Data, Integrations, Main flow |
| `practices.md` | `## Kondo defaults` (k01 a k10, adicionadas pelo `init`) e `## Project` (regras do projeto), linhas com id |

### Linhas com id

Regras, termos e personas são linhas com id curto (quatro caracteres `[a-z0-9]`, único no repositório) e estado, no estilo da memória, com uma linha de origem recuada:

```markdown
- r7k2 · must · active · scope: conteudo — Todo Painel abre em modal de tela cheia e devolve o aluno ao mesmo ponto da leitura.
  from: painel-modal-exploracao ^w6o7 · said: "quero que todo painel abra em tela cheia e volte pro mesmo ponto"
- k04 · must · active · scope: all — Não silenciar falha para passar: nada de pular ou desligar teste, nem engolir exceção.
- r9d1 · should · retired · scope: all — Texto antigo. replaced by r7k2
```

- **Estado:** `proposed` (o agente sugeriu), `active`, `retired` (com `replaced by <id>` quando houver).
- **Força:** `must` ou `should`. Só em regras (`rules.md` e `practices.md`).
- **Escopo:** `scope:` com áreas do kondo separadas por vírgula, ou `all`.
- **Origem:** `from:` cartão e `^id` da memória, mais `said:` com a frase do usuário; ou `inferred from …` quando o agente deduziu.
- **Trava:** `active` e `must` exigem a frase do usuário (`--user-said`). Sem citação, a linha fica `proposed`; o `check` acusa regra `active` ou `must` sem ela. Uma linha `active` sem a palavra do usuário (editada à mão, vinda de um merge) não entra no brief e aparece no `pending` até `rule accept <id> --user-said` (ou `rule reject`); as k01–k10 são isentas.
- Linhas dentro de comentários HTML (`<!-- … -->`) ou de blocos de código são ignoradas na leitura e na escrita; linhas recuadas que o kondo não conhece são mantidas, na ordem, quando ele reescreve a linha.
- O kondo recusa escrever em `.kondo/project/` (ou num dos arquivos, ou no `AGENTS.md`) quando ele é link simbólico para fora do repositório.
- Regras padrão desligadas por `rule off <k-id>` ficam marcadas `off` em `practices.md`.
- Recusadas ficam no arquivo como `rejected` e bloqueiam o mesmo texto para sempre; o quadro não as mostra.
- Um clique de aprovação no quadro grava `via: board <data>` no lugar de `said:` e vale como a palavra do usuário.
- **Malformada:** nas seções de entradas (`## Personas`, `## Terms`, `## Rules`, `## Kondo defaults`, `## Project`), uma linha `- ` que não segue `- <id> · [força ·] <estado> [· scope: …] — <texto>`, uma entrada sem estado (ou regra sem força) e um id repetido no Project são acusados pelo `check` (`project_malformed`).
- **Só pela CLI:** `rules.md`, `practices.md`, `glossary.md` e `personas.md` são escritos pela CLI ou pelo quadro; o hook PreToolUse nega Edit/Write neles. `overview.md` e `architecture.md` podem ser editados à mão. O hook nega também `.kondo/library.md` e `cards/<id>/dod.json` (inclusive em `merged/`), com o comando a usar na mensagem.
- **Atividade:** cada escrita do Project entra em `.kondo/.cache/activity.jsonl` (`action: "project"`, com `by` e `via`), que `changes` e `resume` leem; a do quadro conta como mudança não lida.

**Glossário**: `- t3x1 · active — Módulo`, seguida de linhas recuadas `means: <definição>` e `avoid: bloco, blocos` (e `fix:` quando o usuário pediu que o agente corrija um texto). Cada escolha do usuário diante de uma palavra evitada fica numa linha `choice:` com a atribuição: `choice: fix bloco · said: "corrige"` ou `choice: synonym blocos · via: board 2026-12-14`. `term fix` e `term synonym` exigem `--user-said` (ou o clique no quadro). O `check` acusa um termo de `evitar` (e o plural simples dele, `s` ou `es`) só em prosa (título e resumo de cartões, Design, Plan e documentos do Project), nunca em caminhos ou identificadores. Nos documentos do Project ficam de fora as linhas de atribuição (`from:`, `said:`, `choice:`, `via:`), as entradas `retired`, `rejected` e `off` e o texto entre aspas. A partir da 2.4 também ficam de fora as práticas padrão `k01` a `k10` (vocabulário técnico que o kondo escreve) e o código entre crases, em qualquer documento; uma prática criada pelo usuário continua conferida. Duas palavras unidas por barra (`bloco/Módulo`) são prosa; com barra só fica de fora o que parece caminho. Aceitar como sinônimo tira o termo de `evitar`.

**Personas**: `- p2m8 · active — Aluna iniciante` seguida de linhas recuadas `wants:`, `knows:`, `stuck on:`, `context:` e `journey:` (perguntas da jornada separadas por ` | `), além da origem. Persona inferida sai `proposed` e marcada "Inferida · não é pesquisa" até o usuário confirmar.

### `.kondo/README.md` e o bloco no `AGENTS.md`

- `.kondo/README.md` é escrito pelo `init` (e por `kondo readme` em acervo existente): o que há em cada pasta, que linhas MUST são obrigatórias, onde procurar antes de criar algo, como achar o trabalho em andamento e que `kondo brief <id>` junta tudo para um cartão. Serve a qualquer agente, com ou sem o skill.
- O `init` escreve no `AGENTS.md` do projeto (cria se não existir; se só houver `CLAUDE.md`, escreve nele) um bloco delimitado que aponta para `.kondo/README.md`:

```markdown
<!-- kondo -->
Este projeto usa o kondo. Leia `.kondo/README.md` antes de criar ou mudar algo.
<!-- /kondo -->
```

  Rodar de novo só atualiza o bloco; nada fora dele é tocado. Só valem marcadores sozinhos na linha (uma menção a `<!-- kondo -->` no meio do texto não conta); na primeira vez o bloco é acrescentado ao fim sem reescrever o resto, e um `<!-- kondo -->` sem o `<!-- /kondo -->` é recusado.

## Library (`.kondo/library.md`)

O catálogo do que já existe: **fundamentos** (tokens de cor, espaço, tipografia) e **componentes**. Só isso: sem funções nem padrões de código. Cada entrada é uma referência a um arquivo; o código é a fonte e nada é copiado. Escrito só pela CLI (`kondo library add|edit|tokens|accept|reject|avoid|move|remove|use|shot`); o hook PreToolUse nega Edit/Write.

```markdown
# Library

## Foundations
- cor-primaria · color · proposed · site/src/styles/tokens.css:12 — --cor-primaria
  value: #1a73e8
  value dark: #8ab4f8
  areas: all
  from: inferred from site/src/styles/tokens.css
  added: 2026-12-14
- a1 · color · proposed · site/src/styles/modulo.css:3:41 — --a1
  scope: .t-palco
  value: #0b5
  areas: all

## Components
- btn · component · active · site/src/styles/app.css — Botão
  selector: .btn
  use for: ação de uma janela ou formulário · not for: navegação (use s-link) · areas: all
  variants: primário=.btn · perigo=.btn.perigo · ícone=.btn.icon
  states: hover=:hover · foco=:focus-visible · desabilitado=:disabled,[aria-disabled=true]
  must: `.btn.icon` sempre com aria-label
  must not: duas `.btn` primárias na mesma janela
  should: verbo no rótulo
  never: .btn.perigo:disabled
  appears: /modulos/intro/1/ · /mundo/
  shot: refs/library/btn@914e849.png
  from: lab-modal · said: "pode registrar o botão"
  card: lab-modal
  uses: lab-2, lab-3
  added: 2026-12-14
- abas-antigas · component · active · avoid → btn · site/src/components/Tabs.astro — Tabs antigas
```

- **Linha da entrada:** `- <id> · <tipo> · <estado> [· avoid → <id>] · <caminho> [— <nome>]`. Tipo: `component`, ou, em fundamentos, `color`, `space`, `type`, `radius`, `other`. Estado: `proposed`, `active`, `retired`, `rejected`. O id tem minúsculas, números e hífen. Um fundamento acrescenta a posição ao caminho, `:<linha>` ou, quando outro token divide a linha (CSS minificado), `:<linha>:<coluna>` (`arquivo:linha:col`); a posição só serve para exibir, a leitura acha o token pelo nome; `value:` (e `value dark:`, `value light:`…, um por tema) e a posição são lidos de novo do CSS a cada leitura (o kondo nunca executa código do projeto). O nome some quando é igual ao id.
- **Linhas recuadas** (`chave: valor`, juntas por ` · ` na mesma linha): `value`, `value <tema>` (`value dark:`, `value light:`: a mesma variável em outro tema), `scope` (seletor de um token que mora fora de `:root` e dos temas), `selector`, `use for`, `not for`, `variants`, `states`, `must`, `must not`, `should`, `should not`, `never`, `appears`, `areas` (áreas do kondo ou `all`), `shot`, `from` (cartão e `said:` com a frase do usuário, ou `inferred from …`), `via: board <data>` (clique no quadro), `card` (o cartão que registrou), `uses` (cartões que reaproveitaram) e `added`. Chave que o kondo não conhece é mantida como está.
- **Separadores e quebras (2.4):** nenhum campo aceita CR/LF (caminho, nome, `use for`, `not for`, `from`, seletores, regras, rotas): a CLI recusa, não dobra. ` · ` separa campos na mesma linha, então é recusado onde é separador (nome, caminho, `use for`, `not for`, `from`, `selector`, `scope`, nomes e valores de `variants`/`states`, `never`, `appears`). As chaves de linha inteira não têm separador e guardam ` · ` como está: `value`, `value <tema>` e as quatro regras (`must`, `must not`, `should`, `should not`). O seletor é gravado como recebido (só o espaço das pontas sai) e a mesma string serve à deduplicação e ao "sumiu do código". A atribuição (`said`) vem do campo lido, nunca do texto de `from`.
- **Campos de uso (2.4):** `selector` é um seletor de até 120 caracteres, sem quebra de linha; com ele a entrada é uma parte do arquivo, e a deduplicação é por caminho + seletor. `variants` é `nome=seletor` e `states` é `nome=gatilho` (o gatilho pode ter vários seletores separados por vírgula), juntos por ` · `, com nomes únicos na entrada. `must`, `must not`, `should` e `should not` são uma regra por linha, a chave se repete; são regras do componente e não contam no aviso de mais de 15 MUST por área. `never` é uma combinação inválida escrita como seletor (o lint a confere). `appears` são rotas, em texto. Uma entrada da 2.3, sem nenhum desses campos, continua válida.
- **Tokens (2.4):** `library tokens` só propõe as declarações de `:root`, `html` e de seletores de tema (`[data-theme…]`, `:root[data-theme…]`, `:root` dentro de `@media (prefers-color-scheme: …)`), mais o `--scope` pedido; o resto é variável local e só é contado. A mesma variável em vários temas é uma entrada só (`value:` é o padrão). Valor acima de 120 caracteres é mostrado cortado (os 60 primeiros e o tamanho, `… (2,1 KB)`) na CLI, no `brief`, no quadro e também na linha `value:` do arquivo (o valor de verdade é relido do CSS), e um `url(…)` nunca vira amostra. Numa lista de seletores, a declaração é token quando qualquer membro é seletor de token, e todos os temas reconhecidos são gravados; sem seletor, só variáveis Sass/Less no topo do arquivo são globais (`@font-face` e afins não). `library tokens --scope` grava o escopo numa entrada viva que não tinha escopo, sem mudar estado, id nem autoria; uma entrada com outro escopo não muda, e a saída aponta o conflito (`conflicts` no `--json`). Uma entrada `retired` não impede registrar a variável de novo (nova entrada, id com `-2`). Rodar `library tokens` de novo no arquivo recusa (`rejected`, `by: agent`, motivo "local variable") as propostas do agente que ficaram fora do escopo; um token `active` fora do escopo não é tocado e vira o item `token-out-of-scope` do `pending` (no quadro, "token ativo fora do escopo").
- **Trava:** `active` exige a palavra do usuário (`--user-said`, ou um clique no quadro), como as regras; sem ela a entrada fica `proposed`. `avoid → <id>` (`library avoid <id> --to <id>`) também é do usuário. `library remove` aposenta (`retired`): a entrada fica no arquivo. `library move` e `library use` são fatos e não pedem a frase.
- **Sumiu do código:** sinal calculado na leitura, com um motivo: `file` (o caminho não existe no checkout) ou `selector` (o arquivo existe, mas o seletor não aparece nele; busca textual, sem interpretar CSS: para uma classe, `.btn` seguido de um caractere que não faz parte de identificador). O kondo só sugere `movedTo` (e `library move`) com prova (rename no git ou conteúdo idêntico); um arquivo de mesmo nome sem prova aparece apenas como possível correspondência, sem ação de mover. Gera o aviso `library_gone`, que traz o motivo e o comando para corrigir (`library move` para o arquivo, `library edit --selector` para o seletor). `library move` leva o seletor junto.
- **Malformada:** uma linha `- ` das seções que não segue o formato, e uma linha `variants` ou `states` fora de `nome=valor`, são acusadas (`library_malformed`); linhas dentro de comentário HTML ou bloco de código são ignoradas.
- **Capturas:** `library shot <id> --file <png> [--sha <commit>]` copia a imagem para `.kondo/refs/library/<id>@<sha>.png` e grava `shot:` na entrada. O quadro só mostra imagens que estão em `refs/`.
- **Captura antiga:** `library shot` grava também `shot commit: <sha>`; só capturas com essa linha (2.4 em diante) são conferidas, e uma captura da 2.3 não gera aviso novo. Sem `selector`, qualquer mudança no arquivo entre esse commit e o `HEAD` dá `library_shot_stale` (não estrito); com `selector`, só a mudança na sequência de regras que contêm o seletor (cabeçalho, declarações e o contexto de `@media`/`@layer`), lida por um scanner que respeita strings e comentários, de modo que mudar outro componente da mesma linha minificada não conta. Sem aviso quando o commit não está no histórico (clone raso, acervo copiado): a ficha mostra "commit da captura não encontrado".
- **Ids:** `library add --id <slug>` (minúsculas, números e hífen, de 2 a 40 caracteres, único); sem ele, as primeiras palavras do nome, até 24 caracteres, com `-2`, `-3` se já existir. Ids existentes não mudam; `library edit --new-id` só vale numa entrada `proposed` que nenhum `avoid →` cita.
- **Aceite no quadro (2.4):** Accept e Reject (um a um ou em lote) levam `fingerprint` (ou `fingerprints`, um por id) da proposta como foi mostrada; sob o lock, uma entrada que mudou desde então é recusada ("changed on disk"), e nada é aprovado.
- **`library edit`:** numa entrada `proposed`, livre. Numa `active`, `name`, `use for`, `not for`, `areas`, as quatro regras e `never` exigem `--user-said`; `selector`, `variants`, `states` e `appears` são fatos e não exigem; `path` é fato só quando o git prova a mudança (renomeação registrada ou conteúdo idêntico, como no `library move`), e sem a prova exige `--user-said`. `--name` é recusado num fundamento: o nome é a variável CSS, e uma variável renomeada entra por `library tokens`. Informar a flag de um campo de lista substitui a lista; `--clear <campo>` a esvazia. A edição entra na atividade (`action: "library"`) e na testemunha `written.jsonl`.
- **Consulta:** `library find "<texto>"` (sem acento nem caixa; id, nome, `use for`, `not for`, seletor, variações, estados, caminho e `appears`; até 10, os `avoid` com "use <outra>") e `library show <id>` (tudo da entrada e os tokens cujo `var(--nome)` o arquivo usa; com seletor, nos blocos que começam por ele). `--json` em `library`, `find` e `show`.
- **Lint (`kondo library lint [--diff [<base>]] [--base <ref>] [--strict] [--json]`):** só informativo (saída 0; `--strict` sai com 1 se houver achados). Confere `.css`, `.scss`, `.sass`, `.less` e os blocos `<style>` de `.astro`, `.svelte`, `.vue` e `.html`. Achados: `new-class` (classe definida que não está em nenhum `selector`, `variants`, `states` ou `never`, com até 3 entradas parecidas), `new-token` (variável em escopo de token que não está nos Fundamentos), `loose-color` (cor literal fora do escopo de token, só quando há fundamento de cor `active`) e `never` (seletor que contém um `never`). Cada achado sai como `arquivo:linha`. Com `--diff`, só as linhas acrescentadas desde a base (`--diff <base>` ou `--base <ref>`; padrão: o merge-base com `main`/`master`, incluindo o que não foi commitado). Fora do escopo: classes utilitárias (Tailwind) usadas só no markup e CSS em JS.

## Definition of done (`cards/<id>/dod.json`)

A conferência antes da Review, uma por cartão, gravada só pela CLI (`kondo dod`, `kondo journey`, `kondo finding`, e o `move --incomplete`). O hook nega Edit/Write, inclusive em `merged/`. Existe a partir do `move <id> building` (que grava `lintBase`, 2.4) ou do primeiro `kondo dod <id> --start`; cartão sem o arquivo (anterior à 2.2) não é cobrado.

```json
{
  "checks": [{ "round": 1, "n": 1, "at": "2026-12-14T20:15:43.567Z", "failed": true }],
  "rows": {
    "rules": { "round": 1, "check": 1, "state": "pass", "sha": "352d6af", "tree": "f2cb…", "evidence": "k01 conferida", "why": "", "detail": [], "at": "…" },
    "library": { "round": 1, "check": 1, "state": "pass", "lint": true, "sha": "352d6af", "tree": "f2cb…", "evidence": "Library lint checked 3 file(s) since 352d6af", "why": "", "detail": ["src/a.css:8 new-class .card (justified)"], "at": "…" }
  },
  "lintBase": "352d6af0c1e4…",
  "tryIt": ["Abra a home", "Clique em Abas"],
  "incomplete": null,
  "journeys": [{ "round": 1, "check": 1, "persona": "Aluna", "goalMet": true, "steps": 4, "report": "refs/c1/check-1.md", "shots": ["refs/c1/check-1/01.png"], "sha": "352d6af", "tree": "…", "at": "…",
    "findings": [{ "id": "f1", "kind": "friction", "text": "…", "cites": "", "shot": "", "decision": "", "task": false }] }],
  "nextFinding": 2,
  "delivered": null
}
```

- **Linhas:** `tasks`, `tests` e `docs` são calculadas na leitura (as mesmas regras da trava `building → review`) e não ficam no arquivo. `rules`, `library` e `persona` são gravadas pelo agente: estado `pass`, `fail`, `pending` ou `waived` (exige `why`), com `evidence`, `detail` (linhas curtas: regra ferida, duplicata, teste) e o checkout em que foram gravadas.
- **Checkout:** `tree` é a impressão digital de todos os arquivos fora de `.kondo/` (commitar os mesmos arquivos não a muda); `sha` é o HEAD curto, com `+` quando há alteração não commitada. Se o código muda, a linha volta a `pending`.
- **Conferências:** `kondo dod <id> --start` abre a próxima; no máximo 3 por rodada (rodada = rework + 1). Um `fail` vira tarefa de ajuste no Plan e marca a conferência como falha. `incomplete` (`{round, why, at}`) é gravado por `move <id> review --incomplete --why`, só depois da 3ª falha ou, sem navegador, quando `persona` é a única linha pendente e todas as demais estão `pass` ou `waived`.
- **Dispensas automáticas:** `Personas: nenhuma — motivo` no Plan dispensa a linha `persona` com esse motivo; sem `.kondo/project/`, as três linhas só saem dispensadas quando também não há Library ativa nem personas no Plan.
- **Jornadas e achados:** ids `f1`, `f2`, … por cartão. `kind`: `breaks` (exige `cites`: o teste do Plan ou a regra), `friction` ou `suggestion`. `decision` (`fix`, `idea`, `ignore`) é só do usuário (`kondo finding`).
- **Linha `library` com lint (2.4):** `kondo dod <id> --row library --lint` roda o lint com `--diff` desde `lintBase` (o `HEAD`, o hash inteiro, de quando o cartão entrou em `building`; um rework o renova) e grava os achados em `detail`. A linha fica `pass` quando nenhum achado fica sem justificativa; uma exceção entra em `--evidence` (várias, separadas por `;`): `.classe: motivo` (ou `--token: motivo`) para `new-class` e `new-token`, `arquivo:linha <texto>: motivo` para `loose-color` e `never`; o motivo vem depois de `:`, `—`, `because` ou `porque`, e o detalhe marca `(justified)`. Achado sem justificativa deixa a linha em `fail`, com tarefa no Plan. A linha ganha `"lint": true`, e a linha volta a `pending` se o checkout ou a Library mudarem depois de gravada. Sem `--lint`, a evidência escrita vale como na 2.3.
- `delivered` é o retrato da entrega (rodada, checkout, se houve conferência); o `check` compara as linhas com ele.

### Relatório e capturas (`.kondo/refs/<id>/`)

`kondo journey <id> --persona <nome> --check <n> --goal met|unmet --report <arquivo.md> [--shot <png> ...]` copia o relatório para `.kondo/refs/<id>/check-<n>.md` e as capturas para `.kondo/refs/<id>/check-<n>/NN.png` (a do achado, `--finding-shot`, entra na mesma pasta). O caminho de `--report`, `--shot` e `--finding-shot` é relativo à raiz do repositório. O arquivo gravado traz o cabeçalho (persona, conferência, objetivo cumprido ou não, passos, checkout), o texto original, os caminhos das capturas e os achados em linguagem neutra, e diz que é uma simulação guiada pela persona, não pesquisa com usuário. Rodar a mesma persona na mesma conferência substitui a jornada anterior.

### Imagens da Library (`.kondo/refs/library/`)

`refs/library/<id>@<sha>.png`: a captura de um componente (`library shot`), com o commit no nome. O `shot:` da entrada aponta para ela.

### Avisos novos do `check` (2.1 a 2.4)

| Aviso | Quando |
| --- | --- |
| `library_gone` | a entrada da Library aponta para um caminho que não existe mais (motivo `file`; sugere o novo, quando há prova) ou para um seletor que não está mais no arquivo (motivo `selector`) |
| `library_malformed` | uma linha de `library.md` que o kondo não lê, ou `variants`/`states` fora do formato `nome=valor` |
| `library_shot_stale` | a captura da entrada é mais antiga que a última mudança no componente (no seletor, quando há). Não é estrito |
| `library_edited_outside_cli` | entrada com a palavra do usuário (`said`, `via: board`) cuja forma canônica (id, estado, caminho, avoid, nome, `use for`, `not for`, `areas`, as quatro regras, `never` e a própria atribuição) não está no Git (`HEAD`/merge heads) nem na testemunha `written.jsonl`. Toda escrita da CLI registra as entradas que gravou; uma escrita factual sobre uma entrada assim alterada à mão é recusada |
| `review_without_check` | cartão em Review, entregue depois da 2.2, sem conferência (ou `dod.json` ausente/ilegível) e sem a dispensa de "sem Project" |
| `dod_evidence_other_commit` | linha (`pass`, `waived` ou `fail`) da rodada entregue gravada em outro checkout que não o da entrega |
| `dod_edited_outside_cli` | `dod.json` difere das bases do Git (`HEAD`/merge heads) e o kondo nunca escreveu aquele conteúdo (testemunha em `.cache/written.jsonl`) |

`library_shot_stale` e os demais da tabela são avisos; `library_edited_outside_cli` falha `kondo check --strict` (como `project_edited_outside_cli`). A testemunha do `dod.json` verifica contra as bases do Git (`HEAD` e cabeçalhos ativos de merge/cherry-pick/revert/rebase) mesmo em um clone novo sem `.cache/written.jsonl`.

## Inbox (`inbox.md`)

```markdown
# Inbox

Memory lines without a card yet. Written by `kondo capture`; file one with `kondo inbox file ^id --item <id>`.
- 2026-12-12: [watch] Testar links antigos. (agent, cli) ^q4y9
```

Memória sem cartão, no mesmo formato das linhas de memória. `inbox file ^xxxx --item <id>` move a linha para o cartão, com data e ^id. `recall` procura nos cartões e aqui. Linha não riscada com mais de 7 dias gera `inbox_pending` no `check`.

## `areas.md`

```markdown
# Areas

One line per area: slug | name | purpose | color | shape (| retired). Written by `kondo area`.

- reading | Leitura | Como as pessoas leem os capítulos | teal | circle
- billing | Cobrança | Planos e pagamentos | amber | square | retired

## Log
- 2026-12-12: new reading by=user via=chat "pode criar a área de leitura" — três cartões sem área
```

- Uma linha por área: `slug | nome | propósito | cor | forma`, com `| retired` quando aposentada. Escrita por `kondo area new` e `kondo area retire`.
- Cores: `teal`, `amber`, `violet`, `rose`, `sky`, `lime`, `orange`, `slate`. Formas: `circle`, `square`, `triangle`, `diamond`, `hexagon`, `star`.
- `area new` e `area retire` exigem `--why` e `--user-said`. O Log guarda os dois.

## `config`

Pares `chave: valor`, com `#` para comentário. Faltando, valem os padrões.

```text
wip.building: 2
wip.review: 3
lang: pt
```

`lang` é a língua do conteúdo que o agente escreve (cartões, Design, Plan, memória, Project). O `init` grava a língua do usuário; a interface do quadro fica sempre em inglês.

O `--wip` de `status` e `check` muda só a exibição. O portão de `move` usa sempre o `config`.

## `.cache/` (ignorado pelo Git)

| Arquivo | Conteúdo |
| --- | --- |
| `activity.jsonl` | uma linha JSON por escrita (`ts`, `source` cli ou ui, `kind` write ou focus, `action`, `item`, `summary`). Alimenta `changes` e a atividade do agente (`[write now]` / `[focus now]` no `status`: escrita ou foco nos últimos 15 min, nunca em `done` ou `archived`). Leitura não conta. |
| `written.jsonl` | testemunha das escritas (os `dod.json` entram como `item: "dod/<id>"` com o hash do conteúdo): cada escrita de cartão pelo kondo (CLI ou quadro) grava `item` e um hash de cada linha que acrescentou em Decisions, Notes e Log. O `check` compara o cartão com a versão dele no `HEAD`, achada pelo id (no topo ou em qualquer `merged/`; cartão ausente do `HEAD`, novo ou só com `git add`, é comparado com um cartão vazio), e acusa `edited_outside_cli` numa linha de Log, ou de memória atribuída ao usuário, que nenhuma escrita testemunhou. As escritas do Project gravam `item: "project/<doc>"` e o hash de cada linha de atribuição (`said:`, `choice:`, `via: board`); uma dessas linhas fora do `HEAD` e sem testemunha é `project_edited_outside_cli`. Linha presente no `HEAD` ou num commit sendo trazido (`MERGE_HEAD`, `CHERRY_PICK_HEAD`, `REVERT_HEAD`, `REBASE_HEAD`) não é nova: o que chega de outro clone por merge não precisa de testemunha local. Sem o arquivo (clone novo), só avisa `unverified_lines`, sem falhar o `--strict`. |
| `last-ack.txt` | até quando as mudanças do quadro foram lidas (`changes --ack`) |
| `write.lock` | trava de escrita, criada com `wx` e removida ao fim da escrita |
| `session.json` | gravado pelo hook SessionStart: `startedAt` e `startHead` |
| `board.html` | retrato do `ui` |

`.kondo/.gitignore` contém `.cache/`. Tudo o mais em `.kondo/` é versionado.
