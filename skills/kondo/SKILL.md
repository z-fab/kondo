---
name: kondo
description: >
  Mantém a visão macro do produto no repositório (.kondo/) em qualquer harness (Claude Code,
  Codex, Cursor, Antigravity): ideias, o que está sendo definido, a fila pronta, o que está em
  implementação, o que espera o ok do usuário, decisões, memória das conversas (o que foi decidido,
  descartado e o que ainda vigora), o Design e o Plan de cada cartão, vínculos entre cartões e um
  quadro kanban local. Use sempre que o usuário perguntar em que pé está o produto, o que falta
  decidir, o que fazer a seguir ou o que falta ele aprovar; quiser registrar uma ideia, decisão,
  risco ou desenho; retomar um cartão em outra sessão; ou abrir o quadro. Não use para
  micro-tarefas de sessão (isso fica com o harness).
---

# kondo

O `kondo` guarda no Git (`.kondo/`) o estado macro do produto e a memória do que foi conversado.
Cada cartão é uma pasta: o cartão, o **Design** (como a solução está ficando) e o **Plan** (o que
fazer e como provar). Responde a quatro perguntas, rápido e sem reler tudo:

1. **O que precisa de mim?** Perguntas em aberto, entregas esperando o ok do usuário e vínculos propostos esperando confirmação.
2. **O que anda, e em que pé?** Cartões em implementação, com próximo passo, bloqueio e tasks.
3. **O que vem depois?** A fila pronta, em ordem.
4. **O que já foi decidido ou descartado sobre isto?** Memória por cartão, recuperável em outra sessão.

## Rotina do agente

1. **Ao começar**, leia o `status` (o hook SessionStart já injeta um resumo compacto do `resume` depois dele). **Rode `kondo resume`** para ver, desde a última sessão: decisões novas do usuário, pedidos de ajuste (rework/tasks), decisões ainda fora do Design, pontos de atenção (evidência a renovar, `next` desatualizado ou que repete pergunta já respondida, cartão em hold) e uma linha de **Suggested** com o próximo passo sugerido. Depois `resume --ack` quando absorver. **Antes de tocar num cartão, rode `brief <id>`** e siga a primeira linha: em `idea`/`shaping` ela só informa (decisões pendentes no Design, sem `OUTDATED`); em `ready`, `building` e `review` ela aponta o que precisa estar em dia (`OUTDATED: ...`).
2. **Antes de abrir uma ideia ou pergunta nova**, rode `recall "assunto"` para ver se o tema já foi discutido. Se houver cartão parecido, diga ao usuário.
3. **Quando a conversa produzir algo durável** (decisão, risco, fato, discussão), registre na hora com `capture <id>` (ou `note`). Sem cartão, `capture` sem id vai para o inbox. **Decisões:** capture assim que o usuário escolhe; não espere permissão para registrar o que ele já autorizou.
4. **Design vs decisões:** capture decisões na hora; **consolide o Design uma vez** no fim da discussão de desenho (`shape <id>`), não reescreva o Design a cada decisão — use `shape <id> --pending` para ver o que ainda não entrou. Se a decisão não muda o desenho (troca de texto, detalhe), `--no-design-change "motivo"` (em `capture` ou `answer`). Para levar um cartão a `ready`, escreva o Plan com `plan <id>`. Ao abrir uma pergunta, sugira de 2 a 4 respostas com `--option`. Para inspecionar ou ajustar o Design antes de gravar: `shape --pending`, `shape --patch`, `--dry-run`, `--diff`.
5. **Decisão, aceite e aprovação são do usuário.** Registre-as só com a frase literal dele em `--user-said`. Para uma decisão, `--source ^id` permite reutilizar uma frase já registrada. O que você registra por conta própria é `discussion`.
6. **Ao executar**, marque as tasks do Plan (`step --doing` ao começar, `step --done` ao terminar) e cada test com evidência (`test --pass --evidence`). Antes de começar algo novo, veja o WIP; se o limite estiver estourado, pergunte ao usuário se prefere revisar ou concluir.
7. **Ao terminar a sessão**, o estado reflete o trabalho (`set --next` atualizado, tasks marcadas, entrega em `review` com `--ref`) e `check --strict` não tem erro.
8. **O Project vale para o projeto inteiro.** Antes de criar ou mudar algo, leia as regras pelo `brief <id>`; antes de criar um módulo, arquivo de entrada ou integração, rode `kondo arch` (o `brief` não traz a Arquitetura). Veja "Project" e "Library" abaixo. No início da sessão, rode `kondo pending` e avise o usuário do que espera por ele.

**Princípio:** o agente não pede permissão para registrar uma ação que o usuário já autorizou (mover para `building`, `done`, capturar decisão com a frase dele).

| Acontecimento | Ação esperada |
| --- | --- |
| Usuário aprova implementar | `move <id> building --user-said "..."` **antes** da primeira escrita |
| Agente começa a trabalhar no cartão | `focus <id>` |
| Usuário aceita uma ideia | `move <id> shaping --user-said "..."` |
| Usuário decide ou responde uma pergunta | Registrar na hora (`answer` ou `capture --type decision`, com `--user-said`) |
| Usuário confirma ou recusa um vínculo proposto | `link <id> --follows\|--related <outro> --confirm\|--reject --user-said "..."` |
| Task terminada | `step --done` |
| Entrega completa verificada | `move <id> review --ref ...` (`commit:<sha>`, `PR#n`, ou `checkout` se o trabalho só está no checkout dele); depois `set --delivery commit:<sha>` se necessário |
| Usuário pede correções em review | `move <id> building --rework --note "..."` (se o Design mudou na revisão, com `--user-said "..."`) |
| Usuário aprova explicitamente | `move <id> done --user-said "..."` |
| Usuário diz que algo vale para tudo | registrar a decisão no cartão e `rule propose --user-said "..."` (entra `active`) |
| Mesma escolha em 3 cartões | `rule propose` sem `--user-said` (fica `proposed`, citando as três decisões) |
| Usuário aceita ou recusa uma proposta do Project | `rule accept\|reject <id> [--must] --user-said "..."` (idem `term`, `persona`, `library`) |
| Entregar um cartão que criou componente ou token | `library add ... --card <id>` (ou `library use`) antes de `move <id> review` |
| Antes de criar UI (componente, classe, token) | `library find "<intenção>"` e `library show <id>` |
| Depois de `library shot` | abrir a imagem e conferir componente, tema e estado antes de seguir |
| Antes de entregar um cartão com CSS | `library lint --diff`; na linha `library` do DoD, `dod <id> --row library --lint` |
| Antes de mandar um cartão para Review | `dod <id> --start`, as linhas `--row`, a jornada (`journey`) e os passos para o usuário (`--try`) |
| Usuário decide um achado da jornada | `finding <id> <fid> fix\|idea\|ignore --user-said "..."` |

Quando o usuário pedir algo com cara de produto ("o que falta", "registra essa ideia", "aceito"), resolva pelo kondo, não só pela conversa. Se ele mexeu no quadro, `changes` (padrão = não lidas) e `changes --ack --through <cursor>`.

### Design e Plan em dia

- **Design** (`design.md`): narrativa curta do que será feito e como funciona, pontos ligados às decisões (`^id`), diagramas quando ajudam e uma seção `## Out of scope` (ou `## Fora do escopo`). Escreva com `shape <id> --text "..."` ou `--file <caminho>`. Diretriz ~5.000 caracteres de narrativa (Mermaid e Out of scope contam à parte); acima disso o kondo só avisa com contagem por seção (`## …`), totais (`Counted N / 5000`) e quanto passou da diretriz — considere encurtar, mover material longo para `refs/`, ou se o cartão mistura mais de um problema/metas e deveria virar dois cartões. Use `shape --dry-run` para pré-visualizar. Não é limite rígido.
- **Plan** (`plan.md`): Goal, Approach, Tasks e Tests, em documento portável que qualquer harness lê. Escreva com `plan <id> --text "..."` ou `--file <caminho>`. Ele é o que leva o cartão a `ready`. Linhas: task `- [ ] texto` (a fazer), `- [/]` (fazendo), `- [x]` (feita), `- [x] ~~texto~~ — skipped: motivo`; test `- [ ] texto` (pendente) e `- [x] texto — evidence: <comando> → <resultado>`. Marque com `step` e `test`, não à mão.
- **Desatualização** é pela sequência do cartão (`seq`). Cada decisão que pode mudar o Design leva o próximo número (`#sN` no fim da linha). O Design fica desatualizado quando há decisão com `#sN` acima do `design_seq` dele, sem `--no-design-change`. O Plan fica desatualizado quando o `plan_seq` é menor que o `design_seq`. Em `shaping`, decisões ainda não no Design aparecem numa linha só (consolide com `shape` no fim da discussão); `capture`/`answer` não repetem o aviso a cada linha. Em `ready`/`building`/`review`, `brief` e as demais escritas da CLI exigem consistência (`OUTDATED:`). Em `building` fora de rework, reescrever o Design durante o trabalho avisa mudança de escopo e as três escolhas; em rework, peça consolidar o Design e `plan --sync` antes de reenviar.
- **Reescrever o Design em `ready`** devolve o cartão a `shaping`, e o Plan precisa ser refeito na volta.
- **Reescrever o Design em `building` ou `review`**: o cartão fica marcado (`design_outdated`). Proponha um cartão novo que segue este (`new <novo> ...` e `link <novo> --follows <id> --why "..."`) e deixe o **usuário escolher**: entregar o que está feito (`move <id> review|done --user-said "..."`), arquivar como substituído (`move <id> archived --superseded-by <novo> --user-said "..."`), ou — só em `building` — absorver as decisões na rodada atual (`plan <id> --sync --user-said "..."`).
- **Rework** (`move <id> building --rework --note "..."` a partir de `review`): mantém tarefas feitas em `## Previous rounds` (progresso da rodada atual só nas tasks novas); testes da entrega anterior ficam `stale (round N)` até `test --pass` ou `test --keep <n> --why "not affected by this round"`. Depois de atualizar o Design na rodada, `plan <id> --sync` alinha `plan_seq` antes de reenviar a `review`.
- **Entrega local** (`move <id> review --ref checkout`): o hash cobre só arquivos alterados em relação ao `HEAD` (diff rastreado + untracked, sem `.kondo/`). Depois do commit, `set <id> --delivery commit:<sha>` aceita quando o commit tem o mesmo conteúdo nesses paths, mesmo com outros arquivos sujos.
- **Pausa** (`set <id> --hold "motivo" [--resume-when "condição"] --user-said "..."`): condição, não estágio. Só com a frase do usuário. Suspende as cobranças de Design/Plan desatualizados do cartão (o `check --strict` continua acusando erros estruturais) e bloqueia `move` até `set <id> --release --user-said "..."`. Quando o assunto do `--resume-when` voltar à conversa, lembre o usuário da pausa.
- `shape <id> --mark --note "..."` carimba um Design que continua valendo, ou um que o projeto editou à mão, sem reescrever o texto. **`--mark` não descarta uma decisão do usuário:** em `building` ou `review`, com decisão mais nova que o Design, só vale com `--user-said` (o usuário diz que o Design ainda vale); sem isso, reescreva o Design e siga o fluxo acima.
- **Entregar o escopo implementado** (`delivered_scope`): `show` e `brief` passam a dizer até que seq a entrega vai e em que cartão o resto continua. As decisões que mudaram o Design depois do Plan entregue (sem `--no-design-change`) aparecem no `recall` como não entregues; registre para onde foram com `capture <id> --type info "Não entregue aqui: foi para <novo>." --replaces ^id --user-said "..."` (a saída do `move` sugere a linha).

### Project

O Project é o que vale para o projeto inteiro, em `.kondo/project/` (formato em `references/format.md`). Tudo o que você escreve nele segue a língua do usuário (`lang` em `.kondo/config`); a interface do quadro fica em inglês.

- **Começar:** `kondo init --lang <língua da conversa>` (`pt` ou `en`); a língua fica em `.kondo/config` e as regras padrão saem nela. Rodar de novo com outra `--lang` reescreve as `k01` a `k10` que ninguém editou.
- **Ler:** `kondo brief <id>` já traz o objetivo do projeto, as regras MUST do escopo do cartão (nunca cortadas), as SHOULD, os termos do glossário que o cartão usa e as personas do Plan. A Arquitetura não vem no brief: rode `kondo arch` antes de criar um módulo. `kondo project [overview|personas|glossary|rules|arch|practices]` mostra uma seção. Outro agente, sem o skill, começa por `.kondo/README.md`.
- **Arquivos:** `overview.md` (objetivo, para quem, dentro e fora do escopo, sucesso), `personas.md` (quem usa), `glossary.md` (termo, significa, evitar), `rules.md` (diretrizes de produto e experiência), `architecture.md` (stack, módulos, dados, integrações, fluxo principal) e `practices.md` (boas práticas de implementação). Não duplique `docs/` do projeto: aponte para ele.
- **Regra só com a palavra do usuário.** Uma regra só fica `active`, ou `must`, com a frase literal dele (`--user-said`). Sem a frase, fica `proposed`. Recusada, não volta a ser sugerida.
- **Não edite à mão** `rules.md`, `practices.md`, `glossary.md` e `personas.md`: as linhas com id guardam a palavra do usuário, e só a CLI (ou o quadro) as escreve. O hook nega a edição e o `check` acusa uma linha `said:` que não passou pela CLI. O mesmo vale para `library.md` e para o `dod.json` de cada cartão. `overview.md` e `architecture.md` você escreve direto.
- **Quando propor regra:** quando o usuário diz que algo vale para tudo ("isso vale pra todos os labs"), registre a decisão no cartão e `rule propose --user-said` (na dúvida sobre a força, `should`); quando a mesma escolha aparece em 3 cartões, `rule propose` sem a frase, citando as três decisões.
- **Glossário:** ao citar uma palavra evitada numa regra ou num documento, ponha-a entre aspas ("bloco"); só a prosa sem aspas é acusada. Um termo da coluna Evitar (ou o plural dele) em prosa nova é acusado pelo `check` (nunca em caminho, código, citação ou nas linhas `said:`/`from:`). O usuário escolhe corrigir o texto (`term fix <id> --word <w> --user-said "..."`; você corrige ao mexer no cartão) ou aceitar como sinônimo (`term synonym <id> --word <w> --user-said "..."`).
- **Arquitetura:** decisão marcada `--arch` a desatualiza; ao entregar o cartão, rode `kondo arch update`.
- **Practices:** as regras padrão `k01` a `k10` vêm do `init` e **valem para você**: confira o seu trabalho contra elas (principalmente a `k01`: procurar o que já existe antes de criar). O usuário desliga uma delas com `rule off <k-id>`.
- **Início da sessão:** o hook injeta o objetivo e a contagem do que espera o usuário. Rode `kondo pending` (perguntas dos cartões e propostas do Project), diga o que há e **pergunte no chat**; grave a resposta com `--user-said`, o que resolve o item no quadro.
- **Personas:** ao escrever o Design ou o Plan, escolha até duas personas de `personas.md` que o cartão atende e grave no Plan a linha `Personas: <nome> — por quê; <nome> — por quê` (cartão sem tela: `Personas: nenhuma — motivo`). A linha só é dividida por `;` (ou `,`) quando cada parte tem ` — ` ou começa com o nome de uma persona conhecida; um `;` dentro do porquê não cria persona. O `check` acusa mais de duas e nome que não está em `personas.md`. Se nenhuma serve, `kondo persona propose`: entra `proposed` até o usuário confirmar. Persona inferida é "Inferida · não é pesquisa".
- **Projeto que já existia (auditoria):** enquanto há cartões e o Overview não tem a linha Audit, **proponha a auditoria antes do próximo cartão** (o `status` e o SessionStart lembram, mesmo depois das primeiras propostas). `kondo project audit [--since <sha>]` imprime a lista de leitura (README, docs, código, CSS e cartões) e o comando para propor cada coisa; não grava nada. Com `--since <sha>`, ou quando o Overview já tem a linha Audit, lista só o que mudou desde aquele commit. Leia o que ele lista e depois:
  1. **Overview e Arquitetura:** mostre o texto ao usuário no chat e, com o ok dele, escreva direto (`.kondo/project/overview.md` e `kondo arch update --file <arquivo>`).
  2. **Personas, termos e regras** (inclusive as Practices do projeto, com `--practice`): `persona propose`, `term add` e `rule propose` com `--from "inferred from <fonte>"`. Entram `proposed`, e o usuário confirma por seção (`kondo pending`).
  3. **Library:** `library tokens <arquivo.css>` para os tokens e `library add` para os componentes que já existem (veja "Library").
  4. **Feche** com `kondo project audit --done` (grava `- <data> · <sha>` na seção Audit do Overview; `--sha <commit>` para outro commit). É isso que encerra o lembrete.

### Library

A Library é o catálogo do que já existe, em `.kondo/library.md` (formato em `references/format.md`). Entra só **componentes** e **fundamentos** (tokens de cor, espaço, tipografia): sem funções nem padrões de código. A entrada aponta para o arquivo; o código continua sendo a fonte.

- **Antes de criar** UI (componente, classe, estilo, token), consulte: `kondo library find "<intenção>"` (busca por id, nome, uso, seletor, variações, estados e rotas; sem acento nem caixa; até 10 resultados) e, no que servir, `kondo library show <id>` (campos, regras, variações, estados, captura, usos e os tokens que o arquivo usa). O `brief <id>` traz a Library do escopo do cartão, com `must`, `must not` e `never` sem corte. Uma entrada `avoid → <id>` existe, mas use a outra. `kondo library [foundations|components]` mostra tudo.
- **Registrar** ao entregar o que o cartão criou: `library add "nome" --path <arquivo> --use-for "..." --not-for "..." --card <id>`. Vários componentes no mesmo CSS: um por seletor, `--selector ".btn"` (a deduplicação é por caminho + seletor). `--id <slug>` escolhe o id (2 a 40 caracteres); sem ele, o id sai das primeiras palavras do nome. O que o cartão reaproveitou: `library use <id> --card <id>`. Sem `--user-said`, a entrada fica `proposed`; ativa e `avoid` (`library avoid <id> --to <id>`) só com a frase do usuário. `library accept|reject|remove <id> --user-said "..."`; só uma proposta sua você retira sem a frase.
- **Campos de uso** (repetíveis em `add` e `edit`): preencha ao registrar um componente, não deixe só em `use for`.
  - `--variant "nome=seletor"` (escolhas de desenho) e `--state "nome=gatilho"` (hover, foco, desabilitado; vários seletores separados por vírgula);
  - `--must`, `--must-not`, `--should`, `--should-not`: uma regra do componente por flag;
  - `--never "<seletor>"`: combinação inválida (`.btn.perigo:disabled`), que o lint confere;
  - `--appears "<rota>"`: onde o componente aparece ao vivo, ponto de partida da captura.
- **Corrigir** uma entrada: `library edit <id> ...` (não aposente e recrie). Numa entrada `proposed` você edita livremente. Numa `active`, **o que muda o significado exige a frase literal do usuário** (`--user-said`): nome, `use for`, `not for`, áreas, as regras (`must`, `must not`, `should`, `should not`) e `never`. **Fatos não exigem**: seletor, variações, estados e rotas; o caminho é fato quando o git prova a mudança (como no `library move`), e sem a prova exige a frase. Num fundamento, `--name` é recusado: o nome é a variável CSS, e uma variável renomeada entra por `library tokens`. Informar uma flag de campo substitui a lista inteira dele; `--clear <campo>` esvazia. `--new-id` só em entrada `proposed` que nenhum `avoid →` cita.
- **Tokens:** `library tokens <arquivo.css>` só propõe as declarações de `:root`, `html` e dos temas (`[data-theme…]`, `prefers-color-scheme`); o resto é variável local de componente e só é contado ("N variáveis locais ignoradas"). Token que mora noutro escopo: `--scope "<seletor>"`. A mesma variável em vários temas vira uma entrada só, com `value:` e `value dark:` / `value light:`. Com `--scope`, uma entrada que já tem outro escopo não muda: a saída aponta o conflito. Rodar de novo no mesmo arquivo recusa as suas propostas que ficaram fora do escopo; as ativas não são tocadas e aparecem no `pending` como "token ativo fora do escopo", para o usuário decidir.
- **Captura:** componente com tela ganha uma imagem tirada na conferência, `library shot <id> --file <png> [--sha <commit>]`. **Depois de `library shot`, abra SEMPRE a imagem e confira que ela mostra o componente, no tema e no estado certos, antes de seguir** (recorte errado, página carregando, tema escuro e imagem de outro componente já passaram por captura aceita). Se a captura estiver errada, tire de novo. O aviso `library_shot_stale` do `check` diz que o componente mudou depois da captura (com seletor, só se o trecho alterado o contém): tire a imagem de novo, abra e confira, e rode `library shot` outra vez.
- **Lint:** `kondo library lint [--diff [<base>]] [--base <ref>] [--strict] [--json]` aponta classes novas que a Library não conhece (com as entradas parecidas), tokens novos, cores soltas e combinações `never`. **Antes de entregar, rode `library lint --diff`** e, para cada achado, reaproveite o que existe, ou registre (`library add`, `library tokens`). O lint só enxerga CSS (`.css`, `.scss`, `.sass`, `.less` e `<style>` de `.astro`, `.svelte`, `.vue`, `.html`): ignora classes utilitárias e CSS em JS. Na Definition of done, `dod <id> --row library --lint` grava a linha a partir do lint; uma exceção justificada entra em `--evidence`, várias separadas por `;`: `.classe: motivo` (ou `--token: motivo`) para classe e token novos, `arquivo:linha <texto>: motivo` para cor solta e `never`; o motivo vem depois de `:`, `—`, `because` ou `porque`.
- **Sumiu do código:** o `check` avisa (`library_gone`, com o motivo `file` ou `selector`). Arquivo movido, achando-o: `library move <id> --path <novo>` (fato, não pede a frase); seletor mudado: `library edit <id> --selector "..."`; apagado: proponha `library remove <id>` ao usuário.
- **Needs you:** o que o agente propõe (entradas `proposed`, tokens lidos do CSS, entradas sumidas, tokens ativos fora do escopo) aparece agrupado no `kondo pending` e no Needs you do quadro; os tokens aceitam-se em bloco com `library accept --file <arquivo.css> --user-said "..."`. O quadro só aceita e recusa: a edição de entradas é pelo chat (`library edit`).
- **Não edite `library.md` à mão:** o hook nega; só a CLI escreve.

### Definition of done (saída de Building)

Antes de `move <id> review`, o cartão passa por uma conferência. O kondo calcula as linhas `tasks`, `tests` e `docs` (como a trava do `move`); **você** grava `rules`, `library` e `persona`, com evidência.

1. **Abrir:** `kondo dod <id> --start`. No máximo 3 conferências por rodada; um rework abre outra rodada. `kondo dod <id>` mostra as linhas, as jornadas e os achados.
2. **Gravar cada linha:** `kondo dod <id> --row rules|library|persona pass|fail|pending|waived --evidence "..." [--why "..."] [--detail "..." ...]`. `rules`: confira as regras MUST do escopo (`brief`). `library`: o que o cartão criou já existe na Library? (`--row library --lint` grava a linha a partir do `library lint`). `persona`: veja "Jornada das personas".
3. **`fail`** vira uma tarefa de ajuste no Plan e gasta a conferência. Corrija e abra a próxima (`--start`). Na 3ª falha pare: a saída é `move <id> review --incomplete --why "..." --ref ... --note "..."`, e o cartão chega à Review marcado como conferência incompleta. `--incomplete` também vale com a linha `persona` pendente (sem navegador). Fora desses dois casos a CLI recusa.
4. **Sem navegador, a linha `persona` fica `pending`**; nunca grave `pass` sem ter feito a jornada (a CLI também recusa um `pass` sem jornada). **`waived` exige `--why`**: o motivo aparece na entrega. Cartão sem tela dispensa a jornada com `Personas: nenhuma — motivo` no Plan; sem `.kondo/project/`, as três linhas saem dispensadas.
5. **A evidência vale para o checkout em que foi gravada.** Mudou o código (arquivos fora de `.kondo/`), a linha volta a `pending` e a conferência recomeça. Commitar os mesmos arquivos não reabre.
6. **Para o usuário conferir** (Review): `kondo dod <id> --try "passo" ...` (2 ou 3 passos) ou uma seção `## Try it` no Plan (lista com os passos). Sem isso, o usuário não sabe o que abrir.
7. `dod.json` é só da CLI (o hook nega a edição; editado fora do kondo, o `check` avisa `dod_edited_outside_cli`). Ao entregar sem conferência, o `check` avisa `review_without_check`; com evidência de outro commit, `dod_evidence_other_commit`.

### Jornada das personas

A linha `persona` se prova no navegador, como as personas que o Plan escolheu (`Personas: ...`). **É uma simulação guiada pela persona, não pesquisa com usuário**; o relatório diz isso.

1. Para cada persona do Plan, abra o site (o dev server do projeto) como ela e percorra o objetivo do cartão com as perguntas da jornada dela (`journey:` em `personas.md`; `kondo persona edit` para ajustar). Tire capturas dos passos.
2. Escreva o relatório em Markdown (objetivo, passos, caminho) e grave: `kondo journey <id> --persona <nome> --check <n> --goal met|unmet [--steps <n>] --report <arquivo.md> [--shot <png> ...] [--finding breaks|friction|suggestion "texto" [--cites "teste ou regra"] [--finding-shot <png>]] ...`. Os caminhos de `--report`, `--shot` e `--finding-shot` são relativos à raiz do repositório. A CLI copia tudo para `.kondo/refs/<id>/check-<n>.md` e `check-<n>/NN.png`.
3. **Achados em linguagem neutra** (não na voz da persona): `breaks` (fere um critério escrito: cite o teste do Plan ou a regra MUST em `--cites`, obrigatório), `friction` (estranhou, sem travar) e `suggestion`. Só `breaks` reprova: a linha `persona` vira `fail` e cada um vira tarefa no Plan. O resto vai para o relatório, sem travar.
4. Com a jornada cumprida (`--goal met`) e sem `breaks`, grave `dod --row persona pass`. Persona `nenhuma` no Plan fica dispensada sozinha.

### Achados

**Quem decide o destino de um achado é o usuário**, nunca você. Mostre os achados da jornada no chat e pergunte: corrigir (`fix`), virar ideia (`idea`) ou ignorar (`ignore`). Grave com a frase dele: `kondo finding <id> <fid> fix|idea|ignore --user-said "..."` (ou ele clica no quadro). `fix` vira tarefa no Plan (ao voltar para Building, se o cartão já saiu dele); `idea` cria um cartão `idea` ligado a este; `ignore` arquiva o achado. Sem a frase, a CLI recusa.

## Estágios e travas

`idea` → `shaping` → `ready` → `building` → `review` → `done` (mais `archived`). As travas ficam no `core.mjs` e valem igual para CLI, quadro e arraste.

| Transição | Regra |
| --- | --- |
| `idea` → `shaping` | aceite do usuário (`--user-said`). Discutir uma ideia não a move. |
| `shaping` → `ready` | nenhuma pergunta aberta; Design em dia (sem decisão posterior a ele); Plan escrito, com Goal e pelo menos uma task, não mais velho que o Design. |
| `ready` → `building` | Plan em dia, com pelo menos uma task e um test; `building` dentro do WIP (`wip.building`, padrão 2) e `review` não estourado (`wip.review`, padrão 3), ou `--force --why "..."`. |
| `building` → `review` | `--ref commit:<sha>`, `PR#n`, `checkout` (trabalho só no checkout) ou `--no-ref --note "..."`; nota do que foi conferido (`--note`, ou `note` antes na primeira entrega; ao reenviar depois de um rework ou de voltar de `review`, `--note` no próprio `move`); toda task feita ou pulada com motivo; todo test com evidência; Design e Plan em dia. |
| `review` → `done` | aprovação do usuário (`--user-said`). Só sai de `review`: de `building` não vai direto a `done` (a CLI responde "deliver first": `move <id> review`). |
| voltar ou arquivar | `--note` com o motivo. Substituição por cartão novo: `archived --superseded-by <novo> --user-said`. |

Entregar trabalho pronto (`building` → `review`) nunca é bloqueado pelo WIP de `review`: o limite só avisa. A entrega limpa o `next` (o próximo passo passa a ser a revisão do usuário).

`--user-said` em `shaping` → `ready` e `ready` → `building` é opcional: sem ele, o Log grava `by=agent`. Quando o usuário disse para seguir, passe a frase dele (o Log grava `by=user`).

**Aprovação pelo chat.** Aceite, resposta, decisão, vínculo confirmado, fusão e aprovação precisam da frase literal do usuário em `--user-said "..."`. Para resposta e decisão, `--source ^id` também vale quando a linha contém a frase literal. Sem a citação, a CLI recusa. Nunca invente a frase nem a parafraseie. Nunca decida pelo usuário.

## Memória

Cada linha durável de uma conversa vira uma linha de memória, no cartão (`## Decisions` ou `## Notes`) ou, sem cartão, em `.kondo/inbox.md`.

| Tipo | Quando | Exemplo |
| --- | --- | --- |
| `decision` | escolha do usuário, inclusive descarte | `Leitura livre sem conta.` |
| `discussion` | hipótese ou alternativa ainda aberta | `Avaliar sincronizar leitura entre aparelhos.` |
| `watch` | risco com uma verificação concreta | `Testar links numéricos antigos depois de publicar.` |
| `info` | fato ou ideia técnica, com a fonte | `A versão antiga grava progresso no navegador.` |

- **Autoridade:** só vira `decision` o que o usuário escolheu, com `--user-said` ou `--source ^id`. Sem a frase do usuário, `capture --type decision` é gravado como `discussion`, com aviso. Contexto vindo de outro cartão nunca vira decisão local sem confirmação.
- **Justificativa e fonte.** Em `answer` e `capture --type decision`, use `--why "motivo"` (até 300 caracteres). Use `--source ^id` quando outra linha de memória já contém a frase do usuário. `recall "^id" --source` mostra a citação completa e as decisões que usam aquela fonte. A citação também aparece em `show --json`.
- **Perguntas respondidas.** A resposta fica ligada ao id da pergunta original. O `brief` e o `recall` mostram pergunta → resposta, mesmo para respostas curtas. O `brief` mostra a justificativa quando houver.
- **Substituir** com `--replaces ^id`: a linha antiga fica riscada no lugar, apontando para a nova. Nada é apagado.
- **Material longo** (brainstorm, pesquisa, relatório) vai para `refs/`: do cartão (`cards/<id>/refs/`) ou do projeto (`.kondo/refs/`). A memória aponta para ele.
- Limites: pergunta 300 caracteres, opção 120, decisão 500, nota 400. Não crie uma seção por rodada, protótipo ou data: uma rodada é uma linha de memória.
- **Inbox para cartão:** para arquivar uma linha do inbox num cartão que ainda não existe, crie o cartão primeiro (`new <id> ...`) e depois `inbox file ^id --item <id>`.
- **`recall`** acha linhas com qualquer termo da busca (palavras muito comuns ficam de fora) e tolera flexões simples (`filtros`/`filtro`, `ação`/`ações`; o radical nunca fica com menos de 4 letras); as linhas com mais termos vêm primeiro.
- **Só o kondo escreve linhas de memória e de Log.** Cada escrita fica testemunhada em `.kondo/.cache/written.jsonl`; o `check` compara o cartão com o `HEAD` e acusa `edited_outside_cli` numa linha de Log, ou de memória atribuída ao usuário, que o kondo não escreveu. Sem o hook PreToolUse (harness sem hooks), uma linha forjada à mão só é detectada por esse `check`. Linhas que já estão no `HEAD`, ou que chegam de outro clone por um merge em andamento, não contam. Num clone novo, sem o arquivo, o aviso é `unverified_lines` e não falha o `--strict`.

## Vínculos, fusão e continuação

- **Vínculos:** `follows` (este cartão continua outro) e `related` (mesmo assunto). Cada um com motivo de uma linha. Um vínculo que **você** propõe fica pendente, fora do `brief`, até o usuário confirmar (`link <id> ... --confirm --user-said "..."`). Sem autorreferência, duplicata nem ciclo de `follows`.
- **Fusão** (`merge <origem> --into <destino> --user-said "..."`), pelo estágio do destino:
  - `idea`, `shaping` ou `ready`: o resumo e as perguntas em aberto da origem entram no destino; as decisões ficam na origem e são citadas por referência. Um destino em `ready` volta a `shaping`, e o Design dele fica desatualizado. A origem é arquivada e a pasta vai para `cards/<destino>/merged/<origem>/`.
  - `building`, `review` ou `done`: nada se move. A origem continua e passa a seguir o destino.
  - Use `merge ... --dry-run` antes. Ele não grava nada.

## Onde está a CLI

`PLUGIN` é a raiz deste plugin. No Claude Code é `${CLAUDE_PLUGIN_ROOT}`. Nos outros agentes, resolva uma vez com `realpath "<pasta desta SKILL.md>/../.."` e confira que `PLUGIN/scripts/kondo.mjs` existe. Use `node <PLUGIN>/scripts/kondo.mjs <comando> --repo <repo>`. O formato dos arquivos está em `PLUGIN/references/format.md`.

## Comandos

Esta lista segue a saída de `kondo --help`. Todos aceitam `--repo <caminho>` (padrão: diretório atual).

```text
init [--hooks] [--lang pt|en]                        cria .kondo/ (com project/, README.md, regras k01–k10, lang e o bloco no AGENTS.md); --lang de novo reescreve as k01–k10 intactas; --hooks também instala o pre-commit com check --strict
status [--all] [--by-area] [--milestone <m>] [--json]   o que precisa do usuário (perguntas, entregas, vínculos propostos), o que anda, a fila; [write now] / [focus now] = um agente escreveu (ou focou) o cartão nos últimos 15 min (nunca em done/archived)
show <id> [--json]
brief <id> [--for spec|build|review]                 o que saber antes de trabalhar no cartão; a primeira linha diz o que está desatualizado
recall "^id" --source                              citação completa e decisões que usam a fonte
recall "assunto" [--type t] [--cards] [--all]        memória (inclusive de arquivados) e inbox
new <id> --title "..." --summary "..." [--status idea|shaping --user-said "..."] [--milestone <m>] [--area <slug>] [--next "..."] [--body "..." | --body-file <path>]
set <id> [--title] [--summary] [--milestone] [--area <slug>] [--next "..."] [--blocked "..."] [--delivery <ref>] [--rank <n>]
set <id> --hold "motivo" [--resume-when "condição"] --user-said "..."
set <id> --release --user-said "..."
ask <id> --question "..." [--option "..." ...]        pergunta aberta, com respostas sugeridas
answer <id> --decision "..." (--user-said "..." | --source ^id) [--why "..."] [--question <n|texto|^id>] [--no-design-change "motivo"] [--arch] [--move idea|shaping|ready|archived [--note "motivo"]]
capture [<id>] --type decision|discussion|watch|info "texto" [--replaces ^id] [--user-said "..." | --source ^id] [--why "..."] [--no-design-change "motivo"] [--arch]
                                                     --arch: decisão que muda a Arquitetura (a desatualiza)
note <id> --note "..." [--type t] [--replaces ^id]    linha de memória (info, se não houver --type)
inbox [list] [--all] [--json]                        linhas sem cartão
inbox file <^id> --item <id>                         move a linha para o cartão (mantém data e ^id)
shape <id> --pending                                   mostra decisões ainda não incorporadas ao Design
shape <id> [--patch "seção"] (--text "..." | --file <path>) [--dry-run | --diff]
shape <id> --text "..." | --file <path>              escreve o Design (design.md) e carimba design_seq
shape <id> --mark --note "..." [--user-said "..."]    carimba um Design que continua valendo, sem reescrever (em building/review com decisão nova: só com --user-said)
plan <id> --text "..." | --file <path>               escreve o Plan (plan.md: Goal, Approach, Tasks, Tests) e carimba plan_seq
plan <id> --sync [--user-said "..."]                 rework: alinha plan_seq ao Design; building com Design reescrito: absorve decisões (precisa --user-said)
step <id> --add "..." | --doing <n|texto> | --done <n|texto> | --undo <n|texto> | --skip <n|texto> --why "..."   tasks do Plan
test <id> --pass <n|texto> --evidence "<comando> → <resultado>" | --keep <n|texto> --why "..." | --undo <n|texto>
approve <id> --user-said "..." [--note "..."]        aprovação do usuário para um cartão que já está em done sem ela (cartão anterior ao 1.0)
move <id> building --rework --note "feedback"        volta de review para outra rodada (tasks feitas vão para Previous rounds)
move <id> review --ref checkout|commit:<sha>|PR#n ...   entrega; checkout cobre o diff local até o commit com `set --delivery commit:<sha>`
move <id> review --ref ... --note "..." --skip <n> [--skip <n>] --why "..."   entrega pulando tasks abertas na mesma escrita (nada é gravado se a trava recusar)
move <id> review --incomplete --why "..." --ref ... --note "..."   entrega com a conferência incompleta: só depois da 3ª conferência que falhou, ou com a linha persona pendente
dod <id> [--json]                                    a Definition of done: linhas, conferências, jornadas, achados, Try it
dod <id> --start                                     abre a próxima conferência da rodada (no máximo 3)
dod <id> --row rules|library|persona pass|fail|pending|waived --evidence "..." [--why "..."] [--detail "..." ...]   waived exige --why; fail vira tarefa no Plan; persona pass exige jornada
dod <id> --row library --lint [--evidence "...; ..."]   grava a linha library a partir do lint do diff do cartão (".classe: motivo"; "arquivo:linha <texto>: motivo")
dod <id> --try "passo" [--try "passo" ...]           2 ou 3 passos para o usuário conferir (senão vale a seção "## Try it" do Plan)
journey <id> --persona <nome> --check <n> --goal met|unmet [--steps <n>] --report <arquivo.md> [--shot <png> ...] [--finding breaks|friction|suggestion "texto" [--cites "teste ou regra"] [--finding-shot <png>]] ...
finding <id> <fid> fix|idea|ignore --user-said "..." decisão do usuário sobre um achado da jornada
link <id> --follows|--related <outro> --why "..." [--user-said "..."]     propõe (ou, com a frase do usuário, confirma)
link <id> --follows|--related <outro> --confirm|--reject --user-said "..."
link <id> --follows|--related <outro> --remove --why "..." [--user-said "..."]
merge <origem> --into <destino> [--dry-run] --user-said "..."
focus <id>                                           marca o cartão como em discussão por 15 min (não é escrita)
move <id> <estágio> [--ref commit:<sha>|PR#n] [--no-ref] [--note "..."] [--rank <n>] [--force --why "..."] [--user-said "..."]
move <id> archived --superseded-by <novo> --user-said "..."        arquiva o cartão que um cartão novo substitui
project [overview|personas|glossary|rules|arch|practices] [--json]   o Project inteiro ou uma seção
project audit --done [--sha <commit>]                fecha a auditoria (linha Audit do overview.md)
pending [--json]                                     o que espera o usuário (Project e cartões), com os comandos
library [foundations|components] [--json]            a Library (.kondo/library.md): fundamentos e componentes
library add "nome" --path <arq> [--selector "<sel>"] [--id <slug>] [--name ...] [--use-for ...] [--not-for ...] [--areas <a,...|all>] [--from ...] [--card <id>] [--user-said "..."]
                                                     campos de uso (repetíveis, também em edit): --variant "nome=seletor" --state "nome=gatilho" --must --must-not --should --should-not --never "<seletor>" --appears "<rota>"
library edit <id> [--name] [--use-for] [--not-for] [--path] [--selector] [--areas] [--new-id <slug>] [campos de uso] [--clear <campo>] [--user-said "..."]
                                                     entrada ativa: nome, use for, not for, áreas e regras exigem --user-said; caminho, seletor, variações, estados e rotas não
library find "<texto>" [--json]                      busca por intenção (sem acento nem caixa), até 10
library show <id> [--json]                           tudo de uma entrada, com os tokens que o arquivo usa
library tokens <arq.css> [--scope "<sel>"] [--areas ...] [--user-said "..."]   propõe os tokens de :root, html e temas (locais só contados)
library accept|reject|remove <id> --user-said "..."  (accept|reject --file <arq.css> vale para os tokens do arquivo)
library avoid <id> --to <id> --user-said "..."       existe, mas use a outra
library move <id> --path <arq> [--user-said "..."]   o arquivo mudou de lugar
library use <id> --card <id>                         um cartão reaproveitou a entrada
library shot <id> --file <png> [--sha <commit>]      captura em .kondo/refs/library/<id>@<sha>.png
library lint [--diff [<base>]] [--base <ref>] [--strict] [--json]   classes novas, tokens novos, cores soltas e combinações never fora da Library
rule propose "texto" [--must] [--scope <área,...|all>] [--from <cartão>^<mem> | --from "inferred from …"] [--practice] [--user-said "..."]
                                                     sem a frase fica proposed; com ela, active; --practice vai para practices.md
rule accept <id> [--must|--should] --user-said "..."
rule reject|retire <id> [--replaced-by <id>] --user-said "..."
rule off <k-id> --user-said "..."                    desliga uma regra padrão (k01 a k10)
term add "termo" --means "..." [--avoid "palavra, palavra"] [--from ...] [--user-said "..."]
term accept|reject|retire <id> --user-said "..."
term synonym <id> --word <w> --user-said "..."       a palavra sai da coluna Evitar
term fix <id> --word <w> --user-said "..."           o usuário pede que o agente corrija a prosa que usa a palavra
persona propose "nome" [--wants] [--knows] [--stuck-on] [--context] [--journey "..." ...] [--from ...] [--user-said "..."]
persona confirm|reject|retire <id> --user-said "..."
persona edit <id> [--name] [--wants] [--knows] [--stuck-on] [--context] [--journey ...] [--user-said "..."]
arch [--json]                                        a Arquitetura e as decisões --arch mais novas que ela
arch update [--text "..." | --file <caminho>]        reescreve (opcional) e registra as decisões --arch como incorporadas
readme [--lang pt|en]                                reescreve .kondo/README.md e o bloco do AGENTS.md (--lang também grava a língua)
area list [--json]
area new <slug> --name "..." --purpose "..." --why "..." --user-said "..." [--color <c>] [--shape <s>]
area retire <slug> --why "..." --user-said "..."
check [--stale-days <n>] [--wip <n>] [--strict] [--json]      --strict também falha em edited_outside_cli, done_without_approval e design_outdated / plan_outdated de cartão em ready, building ou review
resume [id] [--since <2h|7d|AAAA-MM-DD>] [--ack] [--json]      retomada desde a última sessão (ou --since); --ack marca como lida
changes [--ack [--through <cursor>]] [--json]                não lidas do quadro (padrão)
changes [--source ui|cli] [--since <2h|7d|AAAA-MM-DD>] [--all] [--json]
ui [--out <path>] [--open]                           quadro estático, só leitura (file://)
serve [--port <n>] [--open]                          quadro interativo em 127.0.0.1
```

Áreas: sem `area`, o cartão é **Unsorted**. Criar uma área só quando 3 ou mais cartões ativos não couberem em nenhuma, com `--why` e a frase do usuário.

`check` sai com código diferente de zero em erros. Avisos que o agente deve resolver: `design_outdated`, `plan_outdated`, `test_without_evidence`, `malformed_plan`, `inbox_pending` (linha do inbox com mais de 7 dias: `inbox file`) e `edited_outside_cli`. Da 2.0: termo da coluna Evitar em prosa nova (`avoid_term_in_prose`, que ignora as práticas k01–k10 e código entre crases), Arquitetura mais antiga que uma decisão `--arch`, mais de 15 regras MUST numa área, regra `active` ou `must` sem citação do usuário, linha de entrada malformada, sem estado ou força, ou id repetido (`project_malformed`), linha `Personas:` do Plan com mais de duas ou com nome fora de `personas.md` (`plan_personas`) e linha `said:` do Project que não passou pela CLI (`project_edited_outside_cli`). Da 2.1 à 2.4: entrada da Library cujo arquivo ou seletor não existe mais (`library_gone`, com o motivo), linha ilegível ou `variants`/`states` fora de `nome=valor` (`library_malformed`), captura mais antiga que o componente (`library_shot_stale`, não estrito); `library.md` diferente do que a CLI escreveu (`library_edited_outside_cli`, estrito); cartão em Review sem conferência (`review_without_check`); linha da Definition of done gravada em outro checkout que não o da entrega (`dod_evidence_other_commit`); `dod.json` alterado fora do kondo (`dod_edited_outside_cli`, só aviso).

## Quadro

`serve --open` abre o quadro em `127.0.0.1` (Board, Memory e Project; a fila **Needs you** do Project tem as ações prontas para o usuário). **Quem clica é o usuário:** você não decide, aceita nem aprova pelo quadro no lugar dele. Se o usuário disser que mexeu no quadro, rode `changes` e `changes --ack --through <cursor>` depois de absorver.

## Ponte com o `regente`

São independentes. Quando uma entrega do `regente` corresponder a um cartão e o veredito for aceito e integrado, rode `move <id> review --ref commit:<sha>` e uma `note` com o que foi validado. Se um brainstorm produzir uma proposta de produto, registre com `new <id>` (fica em `idea` até o usuário aceitar).
