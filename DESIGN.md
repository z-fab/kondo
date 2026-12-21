# kondo 2.0: desenho

O plano em `.kondo/refs/kondo-2.0.md` é o que saiu como 1.0; o 2.0 (Project, Library e Definition of done) está em `.kondo/refs/kondo-2.0-project.md`. Este arquivo resume o que está implementado e por quê. O formato exato dos arquivos está em `references/format.md`.

## 1. Problema e princípios

Agentes de código (Claude Code, Codex, Cursor, Antigravity) resolvem bem a micro-execução. O que se perde entre sessões e harnesses é o quadro macro: ideias, decisões em aberto, o que está sendo feito, o que espera o ok do usuário, e o que já foi discutido e descartado. Isso acaba em Markdown solto e o estado apodrece em silêncio.

1. **Simples, mas útil.** Cada recurso resolve uma dor observada. O que não tem dor comprovada fica em "Adiado", com a condição que o traz de volta.
2. **O chat é a interface principal; o quadro é a vista.** Tudo o que se faz no quadro se faz pela CLI, e vice-versa. Cada ação do quadro mostra o comando equivalente.
3. **Serve aos dois.** O usuário não perde nada; o agente não esquece o que foi conversado e decidido, entre sessões e entre cartões.
4. **Travas simples.** Só o que é barato e evita esquecimento ou desvio comum. Sem criptografia, assinaturas ou burocracia.

Fora do escopo: responsáveis, prazos, estimativas, prioridades, sprints, tags livres, colunas configuráveis, subtarefas, dependências bloqueantes, grafo global, mapa espacial, gravação automática de transcrições.

## 2. O que mudou desde a 0.2

- **Uma pasta por cartão** (`cards/<id>/`): o cartão (`<id>.md`), o Design (`design.md`), o Plan (`plan.md`), `refs/` e `merged/`. Renomear, arquivar ou fundir é mover a pasta. Não há pasta de itens nem de specs.
- **Design e Plan**: o Design (`shape`) é a narrativa da solução, ligada às decisões (`^id`), e é reescrito no lugar, em qualquer estágio. O Plan (`plan`) é um documento portável com Goal, Approach, Tasks e Tests. Tasks andam com `step`; Tests passam só com evidência (`test --pass --evidence`).
- **Desatualização por sequência**: cada decisão que pode mudar o Design leva o próximo `#sN` do cartão. O Design guarda `design_seq`, e o Plan, `plan_seq`. Decisão marcada com `--no-design-change "motivo"` não desatualiza o Design. Cartão com o Design mudado em `building` ou `review` fica marcado (`design_outdated`) até o usuário escolher entregar ou arquivar como substituído.
- **Memória**: linhas datadas e tipadas (`decision`, `discussion`, `watch`, `info`) com ID curto. Decisão só existe com a frase do usuário (`--user-said`). Substituir risca a linha antiga e aponta para a nova; nada é apagado. Sem cartão, a linha vai para `inbox.md`.
- **Vínculos** (`follows`, `related`): propostos pelo agente ficam pendentes (`links_pending`) até o usuário confirmar. Ficam fora do `brief`.
- **Fusão por etapa do destino**: em Idea, Shaping ou Ready, o conteúdo entra no destino e a origem é arquivada, com a pasta indo para `cards/<destino>/merged/`. Em Building, Review ou Done, nada se move; a origem passa a seguir o destino. `merge --dry-run` mostra o efeito antes.
- **Gates pela CLI**: transições, WIP (`wip.building`, `wip.review` em `config`), citação obrigatória para aceite, resposta, vínculo e aprovação, e idade no estágio pelo Log.
- **Ferramentas de leitura**: `recall` (memória e cartões, inclusive arquivados), `brief <id>` (o que saber antes de trabalhar; a primeira linha diz o que está desatualizado), `focus`, `changes`.
- **Hooks do Claude Code** (`hooks/hooks.json`, `scripts/hooks/kondo-hook.mjs`): SessionStart injeta o `status`; PreToolUse nega edição direta do arquivo do cartão e do `inbox.md` (`design.md` e `plan.md` podem ser editados); Stop roda `check` e avisa uma vez se houve commit sem registro. Todos falham abertos e não agem sem `.kondo/`.

## 3. Modelo de estágios

`idea → shaping → ready → building → review → done` (mais `archived`). As travas estão em `scripts/core.mjs` e valem para CLI, quadro e arraste.

| De | Para | Regra |
| --- | --- | --- |
| idea | shaping | aceite do usuário (`--user-said`) e problema em uma linha |
| shaping | ready | nenhuma pergunta aberta; Design em dia; Plan com Goal e task, não mais velho que o Design |
| ready | building | Plan com task e test; dentro do WIP, e `review` não estourado; ou `--force --why` |
| building | review | `--ref` (ou `--no-ref --note`), nota do que foi conferido, tasks feitas ou puladas com motivo, tests com evidência, Design e Plan em dia |
| review | done | aprovação do usuário (`--user-said`) |
| qualquer | archived, ou volta | `--note` com o motivo; `archived --superseded-by <novo>` com a escolha do usuário |

Reescrever o Design em `ready` devolve o cartão a `shaping`. Reescrevê-lo em `building` ou `review` marca o cartão, e quem decide é o usuário.

## 4. Arquitetura

- Node.js ESM puro, sem dependências npm, testado com `node --test`.
- `scripts/core.mjs` concentra regras, leitura e escrita. `kondo.mjs` (CLI), `server.mjs` (`kondo serve`) e `ui.mjs` (payload do quadro e HTML) são camadas finas sobre ele.
- Escritas são atômicas e passam por uma trava (`.kondo/.cache/write.lock`). Cada escrita grava uma linha em `.kondo/.cache/activity.jsonl`.

```text
kondo/
├── .claude-plugin/ .codex-plugin/ .cursor-plugin/ .antigravity-plugin/   # manifests (versão 1.0.0)
├── DESIGN.md · README.md
├── hooks/hooks.json                 # hooks do Claude Code
├── skills/kondo/SKILL.md            # rotina do agente (português)
├── references/format.md             # formato exato do .kondo/
└── scripts/
    ├── core.mjs · kondo.mjs · server.mjs · ui.mjs
    ├── hooks/kondo-hook.mjs         # subcomandos session-start, pre-tool-use, stop
    ├── ui/                          # template, CSS e JS do quadro
    └── kondo.test.mjs
```

## 5. Rotina do agente

Está no `SKILL.md` e é o que faz a memória funcionar: `brief` antes de tocar num cartão e resolver o que estiver desatualizado; `recall` antes de abrir ideia ou pergunta; `capture` na hora de algo durável; `shape` na hora em que uma decisão muda o desenho; `plan` para levar a `ready`; perguntas com 2 a 4 opções; decisão, aceite e aprovação só com a frase do usuário; tasks e tests marcados ao executar; WIP respeitado.

## 6. Check

- **Erros** (`check` sai com código diferente de zero): `invalid_status`, `mismatched_id`, `missing_delivery`, `broken_commit`, `broken_link`, `follows_cycle`, `stray_folder`.
- **Avisos** (`--strict` falha só nos marcados): `edited_outside_cli` e `done_without_approval` sempre; `design_outdated` e `plan_outdated` em cartão de `ready`, `building` ou `review`. Os demais: `ready_with_questions`, `review_with_questions`, `ready_without_plan`, `no_next_step`, `stale_building`, `stale_review`, `stale_idea`, `steps_stale`, `wip_over`, `no_area`, `area_idle`, `link_pending`, `inbox_pending`, `invalid_delivery`, `test_without_evidence`, `malformed_plan`, `design_cites_struck`, `item_custom_sections`, `context_too_long`, `plan_too_long`, `plan_too_many_sections`, `plan_outline`.

`edited_outside_cli` compara com o HEAD: um status mudado sem linha de Log indica edição por fora.

## 7. Quadro

Em construção. A CLI e o `kondo ui` (retrato estático, só leitura) já cobrem o uso. Alvo da interface interativa:

- **Board**: colunas Shaping, Ready, Building, Review, Done, com Archived recolhida. Ideias numa gaveta à esquerda, recolhível. Filtros para perguntas e revisões, faixa de quadradinhos por estágio, barra de WIP em Building e Review, painel de avisos do `check`.
- **Ficha**: o Design em destaque até Ready; em Ready em diante, recolhido, com `Design outdated` ou `Plan outdated` quando for o caso; Tasks e Tests com progresso. Botão **Copy prompt** para o que pede escrita do agente.
- **Memory**: página própria, com filtros por tipo, área e cartão, e a fila Unfiled do inbox.
- Cada ação mostra o comando equivalente da CLI. Interface em inglês; o conteúdo segue o idioma do projeto.

`kondo serve` (interativo em `127.0.0.1`) mantém as guardas de Host, token e origem.

## 8. Adiado

| Item | Volta se |
| --- | --- |
| Mapa espacial de ideias | houver mais de ~30 ideias e a gaveta agrupada não bastar |
| BM25 com pesos | a busca por termos errar parecidos com frequência |
| Cursores por agente | duas sessões simultâneas perderem novidades uma da outra |
| Aprovação com token do quadro | a citação em `--user-said` se mostrar insuficiente |
| Cadeia de hash ou ID obrigatório no commit | o kondo passar a ser usado por equipes |
