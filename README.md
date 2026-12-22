# kondo

Registro leve, versionado no Git, do **estado do produto** para agentes de código (Claude Code, Codex, Cursor, Antigravity). Não tem dependências npm (Node.js 20 ou superior) e traz um quadro kanban local.

## Por que kondo

O agente resolve bem a tarefa da sessão. O que se perde entre sessões é o quadro macro: ideias, decisões, o que está sendo feito e o que espera o seu ok. O kondo guarda isso em `.kondo/`, com uma pasta por cartão. Cada cartão tem o próprio texto, a memória das conversas, o **Design** (como a solução está ficando) e o **Plan** (o que fazer e como provar). Responde a quatro perguntas:

1. **O que precisa de mim?** Perguntas em aberto e entregas esperando o seu ok.
2. **O que anda, e em que pé?** Cartões em implementação, com próximo passo, bloqueio e tasks.
3. **O que vem depois?** A fila pronta, em ordem.
4. **O que já foi decidido ou descartado sobre isto?** A memória do cartão, mesmo em outra sessão.

## Estágios

`idea → shaping → ready → building → review → done` (mais `archived`):

| Estágio | Significa | Para entrar |
| --- | --- | --- |
| `idea` | ideia solta, sem compromisso | `new` |
| `shaping` | aceita; sendo definida | você aceitou (`--user-said`) |
| `ready` | definida, na fila (`rank`) | nenhuma pergunta aberta, Design em dia, Plan com Goal e task |
| `building` | em implementação | Plan com task e test; dentro do WIP (`wip.building`, padrão 2) |
| `review` | entregue, esperando o seu ok | `--ref commit:<sha>` (ou `PR#n`), ou `--no-ref --note`; tasks fechadas; tests com evidência |
| `done` | você aprovou | aprovação com `--user-said`, vinda de `review` |

Voltar e arquivar exigem `--note` com o motivo. As travas são iguais na CLI e no quadro. O detalhe está em `DESIGN.md` e `references/format.md`.

## Design e Plan

- **Design** (`shape`): a narrativa da solução, com os pontos ligados às decisões (`^id`). Reescrito no lugar. Quando uma decisão muda o desenho, o agente o atualiza na hora. Uma decisão que não muda o desenho pode ser registrada com `--no-design-change "motivo"`.
- **Plan** (`plan`): Goal, Approach, Tasks e Tests, num `plan.md` que qualquer harness lê, mesmo sem o kondo. Tasks andam com `step` (`--doing`, `--done`, `--skip --why`). Tests passam só com evidência (`test --pass --evidence "<comando> → <resultado>"`).
- **Desatualização** pela sequência: cada decisão que pode mudar o Design ganha um número (`#sN`). O Design fica desatualizado quando há decisão nova; o Plan, quando é mais antigo que o Design. `brief` diz isso na primeira linha.
- **Mudança com o cartão em `building` ou `review`**: o cartão fica marcado. O agente propõe um cartão novo que segue este, e **você** escolhe: entregar o que está feito, ou arquivar o atual como substituído (`move <id> archived --superseded-by <novo> --user-said "..."`).

## Memória

Cada coisa durável que sai de uma conversa vira uma linha no cartão, com tipo e ID curto:

- `decision`: escolha sua, inclusive descarte. Só o que você disse entra como decisão, com a sua frase (`--user-said`); sem ela, a CLI grava `discussion`.
- `discussion`: hipótese ou alternativa ainda aberta.
- `watch`: risco com uma verificação concreta.
- `info`: fato ou ideia técnica, com a fonte.

Uma linha substituída fica riscada no lugar, apontando para a nova. Nada é apagado. Sem cartão, a linha vai para `.kondo/inbox.md`. O `recall` procura em tudo, inclusive em cartões arquivados.

## Vínculos e fusão

- `follows` (este cartão continua outro) e `related` (mesmo assunto). Vínculo proposto pelo agente fica pendente até você confirmar.
- Fusão depende do estágio do destino: em Idea, Shaping ou Ready, o conteúdo entra no destino e a origem é arquivada (a pasta vai para `cards/<destino>/merged/`). Em Building, Review ou Done, nada se move: a origem passa a seguir o destino. `merge --dry-run` mostra o efeito antes.

## Project (2.0)

O Project é o que vale para o projeto inteiro, em `.kondo/project/`: `overview.md`, `personas.md`, `glossary.md`, `rules.md`, `architecture.md` e `practices.md`. O `kondo brief <id>` junta o que importa para o cartão (objetivo, regras MUST, regras SHOULD, termos e personas do Plan). Uma regra só fica `active`, ou `must`, com a sua frase (`--user-said`); sem ela, é só proposta. O `init` adiciona as regras padrão `k01` a `k10` (desligáveis com `rule off`), grava a língua em `.kondo/config` (`lang`: o que o agente escreve segue a sua língua; a interface do quadro fica em inglês), escreve `.kondo/README.md` e um bloco `<!-- kondo -->` no `AGENTS.md`. Detalhes em `references/format.md`.

| Ação | Comando |
| --- | --- |
| Ver o Project ou uma seção | `kondo project [overview\|personas\|glossary\|rules\|arch\|practices]` |
| O que espera você | `kondo pending` |
| Regras | `kondo rule propose "…" [--must] [--from <cartão>^<mem>] [--practice]`, `rule accept <id> [--must\|--should] --user-said "…"`, `rule reject\|retire <id> --user-said "…"` |
| Desligar uma regra padrão | `kondo rule off <k-id> --user-said "…"` |
| Termos | `kondo term add\|accept\|reject\|synonym\|fix\|retire …` |
| Personas | `kondo persona propose\|confirm\|reject\|edit\|retire …` |
| Arquitetura | `kondo arch` (ler), `kondo arch update` (e decisão com `--arch`) |
| Fechar a auditoria | `kondo project audit --done` |

`rules.md`, `practices.md`, `glossary.md` e `personas.md` só se escrevem pela CLI ou pelo quadro (o hook nega a edição à mão); `overview.md` e `architecture.md` podem ser editados. A Library, a Definition of done e a jornada das personas (2.1 a 2.4) estão nas seções abaixo.

## Library (2.1, 2.4)

`.kondo/library.md` é o catálogo do que já existe: **componentes** e **fundamentos** (tokens). Cada entrada aponta para um arquivo; o código continua sendo a fonte. O agente consulta a Library antes de criar e registra o que cada cartão criou.

| Ação | Comando |
| --- | --- |
| Ver | `kondo library [foundations\|components] [--json]` |
| Buscar por intenção | `kondo library find "abas laterais"` |
| Ver tudo de uma entrada | `kondo library show <id> [--json]` (campos, regras, variações, estados, captura, tokens que o arquivo usa) |
| Registrar um componente | `kondo library add "Abas" --path src/Abas.astro --use-for "..." --not-for "..." [--card <id>]` |
| Um componente num CSS compartblocodo | `kondo library add "Botão" --path src/app.css --selector ".btn" --id btn` |
| Dizer como usar | `--variant "nome=seletor"`, `--state "nome=gatilho"`, `--must`, `--must-not`, `--should`, `--should-not`, `--never "<seletor>"`, `--appears "<rota>"` em `add` e `edit` |
| Corrigir uma entrada | `kondo library edit <id> [--name] [--use-for] [--not-for] [--path] [--selector] [--areas] [--clear <campo>] [--user-said "…"]` |
| Propor os tokens de um CSS | `kondo library tokens src/tokens.css [--scope "<seletor>"]` (só `:root`, `html` e temas; variáveis locais são só contadas) |
| Aceitar, recusar, retirar | `kondo library accept\|reject\|remove <id> --user-said "…"` (os tokens de um arquivo, de uma vez: `accept --file <css>`) |
| Existe, mas use outro | `kondo library avoid <id> --to <id> --user-said "…"` |
| O arquivo mudou de lugar | `kondo library move <id> --path <arquivo>` |
| Um cartão reaproveitou | `kondo library use <id> --card <id>` |
| Captura do componente | `kondo library shot <id> --file <png>` (abra a imagem e confira componente, tema e estado) |
| Classes e tokens novos fora da Library | `kondo library lint [--diff [<base>]] [--base <ref>] [--strict] [--json]` |
| Linha `library` do Definition of done | `kondo dod <id> --row library --lint [--evidence ".classe: motivo; app.css:12 #fff: motivo"]` (`.classe: motivo` para classe e token novos, `arquivo:linha <texto>: motivo` para cor solta e `never`; o motivo vem depois de `:`, `—`, `because` ou `porque`) |
| Auditar um projeto que já existia | `kondo project audit [--since <sha>]`, e `--done` para fechar |

Quando o arquivo ou o seletor some do código, o `check` avisa (`library_gone`, com o motivo) e, para o arquivo, sugere o caminho novo; quando o componente muda depois da captura, avisa `library_shot_stale`. Uma entrada só fica `active` com a sua frase, e numa entrada ativa o que muda o significado (nome, uso, áreas, regras) também pede a frase; caminho, seletor, variações, estados e rotas são fatos. O `library.md` só se escreve pela CLI ou pelo quadro (a página Library, com a fila Needs you); o quadro aceita e recusa, mas não edita entradas. O lint lê CSS (`.css`, `.scss`, `.sass`, `.less` e `<style>` de `.astro`, `.svelte`, `.vue`, `.html`) e ignora classes utilitárias e CSS em JS. A spec da 2.4 está no `.kondo/refs/kondo-2.4-library.md` do repositório SKILLs, fora do plugin.

## Definition of done (2.2)

A conferência é a saída de Building: não há coluna nova, o estado aparece no cartão. O kondo calcula `tasks`, `tests` e `docs`; o agente grava `rules`, `library` e `persona`, com evidência.

```bash
kondo dod open-reading --start                       # abre a conferência 1 de 3
kondo dod open-reading --row rules pass --evidence "k01 a k10 conferidas"
kondo dod open-reading --row library waived --evidence "sem componente novo" --why "nada criado"
kondo dod open-reading --try "Abra a home" --try "Clique em Abas"   # passos para você conferir
kondo dod open-reading                               # linhas, jornadas e achados
```

- Só critério escrito reprova: teste do Plan, regra MUST ativa ou componente duplicado. Cada `fail` vira tarefa de ajuste no Plan.
- No máximo 3 conferências por rodada. Depois da 3ª falha, `kondo move <id> review --incomplete --why "..." --ref ... --note "..."` entrega marcado como conferência incompleta.
- Sem navegador, a linha `persona` fica `pending`, nunca `pass`; o cartão não sai de Building assim, a não ser incompleto.
- Dispensar exige motivo (`--why`). Cartão sem tela diz `Personas: nenhuma — motivo` no Plan.
- A evidência vale para o checkout em que foi gravada: mudou o código, a linha volta a `pending`.
- Os passos para você conferir vêm de `--try` ou da seção `## Try it` do Plan.
- `dod.json` só se escreve pela CLI. O `check` avisa `review_without_check`, `dod_evidence_other_commit` e `dod_edited_outside_cli`.

## Jornada das personas (2.3)

O agente abre o site como cada persona que o Plan escolheu (`Personas: ...`), com as perguntas de jornada dela, e tira capturas. **É uma simulação guiada pela persona, não pesquisa com usuário.**

```bash
kondo journey open-reading --persona "Aluna" --check 1 --goal met --steps 4 \
  --report relatorio.md --shot passo1.png \
  --finding friction "O rótulo da aba é ambíguo" \
  --finding breaks "A aba some ao voltar" --cites "teste: capítulo abre sem conta"
kondo finding open-reading f1 ignore --user-said "pode ignorar"
```

- O relatório vai para `.kondo/refs/<id>/check-<n>.md` e as capturas para `check-<n>/NN.png`. Os caminhos de `--report` e `--shot` são relativos à raiz do repositório.
- Os achados vêm em linguagem neutra: `breaks` (fere um teste ou uma regra, que ele cita), `friction` e `suggestion`. Só `breaks` reprova a linha `persona`.
- **Você decide** cada achado: `fix` (vira tarefa), `idea` (vira uma ideia ligada ao cartão) ou `ignore`, no chat (`kondo finding <id> <fid> fix|idea|ignore --user-said "…"`) ou no quadro.

## Início rápido

Roda em qualquer repositório Git: `kondo init` cria `.kondo/` nele. Os comandos usam `kondo` como atalho; sem o atalho, troque por `node <pasta-do-plugin>/scripts/kondo.mjs`.

```bash
ln -sfn "<pasta-do-plugin>/scripts/kondo.mjs" ~/.local/bin/kondo   # opcional

kondo init
kondo new open-reading --title "Leitura aberta" --summary "Ler sem conta."
kondo move open-reading shaping --user-said "ok, pode seguir"
kondo ask open-reading --question "Manter a leitura gratuita?" --option "Sim" --option "Não, tudo pago"
kondo answer open-reading --question 1 --decision "Sim, só o certificado cobra" --user-said "sim, leitura livre"
kondo shape open-reading --text "Leitura livre; conta só para salvar progresso."

PLANO=$(mktemp)
cat > "$PLANO" <<'EOF'
## Goal
Capítulos abrem sem conta.

## Approach
Rotear por slug e manter o progresso no navegador.

## Tasks
- [ ] Rotear capítulos por slug

## Tests
- [ ] Capítulo abre sem conta
EOF
kondo plan open-reading --file "$PLANO"

kondo move open-reading ready
kondo move open-reading building
kondo step open-reading --doing "Rotear capítulos por slug"
kondo step open-reading --done "Rotear capítulos por slug"
kondo test open-reading --pass "Capítulo abre sem conta" --evidence "node --test → 3 passed"
kondo note open-reading --note "Testado no navegador do celular"
kondo move open-reading review --no-ref --note "Conferido: capítulos abrem sem login"
kondo move open-reading done --user-said "ok, aprovado"

kondo status                  # o que precisa de você, o que anda, a fila
kondo brief open-reading      # o que saber antes de trabalhar no cartão
kondo recall "leitura"          # memória e cartões sobre o assunto
kondo check --strict          # erros e avisos do ledger (também os de Design e Plan)
kondo serve --open            # quadro interativo em http://127.0.0.1:<porta>
```

Com o cartão em `review` e um commit real, troque `--no-ref --note "..."` por `--ref commit:<sha> --note "..."`. Todos os comandos aceitam `--repo <caminho>` (padrão: diretório atual). A lista completa está em `skills/kondo/SKILL.md`, e `kondo --help` mostra as opções.

## Hooks do Claude Code

`hooks/hooks.json` registra três hooks, todos com falha aberta e sem ação quando não há `.kondo/`:

- **SessionStart**: injeta o `kondo status` no contexto e guarda o HEAD inicial em `.kondo/.cache/session.json`.
- **PreToolUse** (Edit, Write, MultiEdit): nega a edição direta do arquivo do cartão (`cards/<id>/<id>.md`), do `.kondo/inbox.md`, de `rules.md`, `practices.md`, `glossary.md` e `personas.md`, do `.kondo/library.md` e do `dod.json` de cada cartão. `design.md` e `plan.md` podem ser editados, e a CLI valida.
- **Stop**: roda `kondo check`. Se houver erro, ou se a sessão fez commit e nada foi registrado, mostra um único aviso, sem bloquear.

Em outros harnesses, valem as travas da CLI e o `check`.

## Check

`kondo check` sai com código diferente de zero em erros: `invalid_status`, `mismatched_id`, `missing_delivery`, `broken_commit`, `broken_link`, `follows_cycle` e `stray_folder` (pasta em `cards/` sem o `<id>.md` correspondente).

`--strict` falha também em `edited_outside_cli`, `library_edited_outside_cli` (`library.md` diferente do que a CLI escreveu), `done_without_approval`, e em `design_outdated` ou `plan_outdated` de um cartão em `ready`, `building` ou `review`. Os demais avisos não mudam o código, entre eles `ready_with_questions`, `review_with_questions`, `ready_without_plan`, `no_next_step`, `stale_building`, `stale_review`, `stale_idea`, `steps_stale`, `wip_over`, `no_area`, `area_idle`, `link_pending`, `inbox_pending`, `unverified_lines`, `test_without_evidence`, `malformed_plan`, `design_cites_struck`, `item_custom_sections` e os de tamanho (`context_too_long`, `plan_too_long`, `plan_too_many_sections`, `plan_outline`).

### Hook de pre-commit

`kondo init --hooks` instala `.git/hooks/pre-commit` (ou o caminho de `core.hooksPath`). O hook roda `kondo check --strict` só quando o commit inclui arquivos de `.kondo/`, e bloqueia o commit se falhar. Um `pre-commit` que o kondo não escreveu não é sobrescrito: o comando recusa e mostra como encadear. Rodar de novo só reinstala o hook.

## Quadro

- **`kondo ui`** escreve um `.kondo/.cache/board.html` somente leitura, com CSP estrita e sem requisições externas.
- **`kondo serve`** roda o mesmo quadro em `127.0.0.1`. Cada ação passa pelas regras da CLI. Só aceita `Host: 127.0.0.1|localhost:<porta>`, exige o `X-Kondo-Token` da sessão em mutações, origem igual e corpo de até 256 KB.

O quadro tem a página Project, com a fila **Needs you** (aceitar, recusar ou desligar uma regra, termo ou persona com um clique), a página Library e, no cartão, a Definition of done e o Build report da Review.

## Testes

```bash
node --test scripts/
```

## Instalar

Claude Code:

```bash
claude plugin marketplace add z-fab/kondo
claude plugin install kondo@kondo --scope user
```

Codex:

```bash
codex plugin marketplace add z-fab/kondo
codex plugin add kondo@kondo
```

Cursor: `agent plugin marketplace add https://github.com/z-fab/kondo` e depois instale pela tela de plugins. Antigravity: clone o repositório e rode `agy plugin install <pasta-do-clone>`.

## Licença

[MIT](LICENSE)
