# kondo plugin changelog

## 3.2.1

**Fixed**

- **Board:** the mark of a skipped task was drawn as a blue ellipse, one line above its place. It is a dashed circle beside the task again.

## 3.2.0

The agent defines a card with you in fewer turns, and looks at what exists before creating one.

**Added**

- **Rounds of questions:** when a card enters shaping, the agent finds out the facts and asks together everything that only you can answer, with a recommended answer for each question. "Yes to all" is enough; it closes the questions, not the approval of the Design. The questions are also in the card, so you can answer on the board or in another session. In `references/shaping.md`.
- **Where a new idea goes:** a clearly new one becomes a card and the agent tells you. If it looks like an existing card, goes against a decision or has parts you would approve separately, the agent asks first.

**Changed**

- The notice of `new` about a card with similar words says to check whether it is the same subject. It used to say that it was.
- A decision recorded while a card is in building reminds the agent to add the work it asks for as a task of the Plan.
- `references/areas.md` says what the board does with a closed area: it leaves the filter when it has no open card.

## 3.1.0

Areas say what they are for, and the cards know it.

**Added**

- **An area has a goal, a scope and its own guidelines**, in `.kondo/project/<slug>.md`. `brief` brings them to every card of the area, with no need to cite them in the Design. A rule of the Project wins over one of an area, unless the user made an exception.
- **Epics:** an area with "Ends when" ends. `status` says when it can be closed; closing takes the user's ok.
- **Four questions to define an area**, with suggested answers, in `references/areas.md`. An area with no goal is a warning in `check` and a notice in `brief`; `| grouping` in `areas.md` marks one that is only a name and a color.
- **A card may be in more than one area:** repeat `--area`, or write `area: [site, app]`. The first gives the color and the icon.
- **On the board:** the goal and the progress of the area when you filter by it, and a page for each area in Project.

**Changed**

- `--area` in `set` replaces the whole list.
- A closed area leaves the filter when it has no open card.

Nothing has to be converted. An older kondo shows a card with two areas as being in an unknown area; it loses nothing.

## 3.0.0

A smaller kondo: 13 commands instead of 38, instructions under 8 KB instead of 45 KB, and a board made for reading, answering and approving. It reads the records of 1.x and 2.x as they are; a card is written in the new form only when something changes in it, and only in the lines that change.

**Changed**

- **Commands:** `init`, `status`, `brief`, `recall`, `project`, `new`, `set`, `ask`, `answer`, `note`, `move`, `check`, `board`. An old command says what to use now.
- **Design and Plan are edited as files**, and `check <id>` lists everything a card needs for its next stage, with the same rules as `move` and the board. The Design covers a decision by citing its id.
- **Ready is the queue the user approved.** The approval belongs to that Design: a new decision that changes it sends the card back to Shaping. "Go ahead and build it" takes a card from Shaping to Building.
- **A delivery has an identity.** The user approves the delivery they saw; if the code or the Plan changes, the approval does not hold. What has no proof is accepted item by item. A failed check cannot be delivered.
- **Done does not reopen.** A new request is a new card that follows it.
- **Two kinds of memory:** decisions (the user's, with their words) and notes (the agent's). The inbox is gone; older kinds are read as notes.
- **The Project has a short index** (goal, audience, guidelines, sections with "read when") and sections read by excerpt. The files of 2.x are read as sections until the first change.
- **Limits of work in progress only warn.** A card without change for 14 days in Shaping or Ready asks for a choice: resume, pause (with a date or a condition) or archive.
- **The board** has one layout for every stage, with "Your turn" above the tabs, a side panel "Where we are", search, tables, images and flowcharts, in English or Portuguese. Its address changes at each start.
- **Hooks:** the start of a session no longer calls Git and always says something; the Stop hook is gone.
- **Finished work does not stay in building.** The skill says to deliver in the same turn, and `status` and the start of a session warn about a card with every task finished that was not delivered.
- **A logo:** a sundial, in the README, in the header of the board and in the plugin lists of Codex and Cursor.
- **Grays of the board** lean to a cold blue, away from red, so a screen with a warm cast does not show them as pink.

**Removed**

- The Library, personas, journeys, the Definition of done file, CSS lint, `focus`, `merge`, the prose check of the glossary and the pre-commit hook. Their files stay where they are and are not changed.

**Going back to 2.4.5:** install it again. A card that 3.0 wrote is still read by 2.4.5, without the approvals and delivery numbers that only 3.0 knows.

## 2.4.5

- **A commit delivery no longer fails because another session shares the checkout:** tests and Definition of done rows were proven on a fingerprint of the whole checkout, so files of other work left uncommitted never matched the commit and the delivery was refused (while the board said only the persona row was pending). Each piece of evidence now also records the checkout as HEAD plus its changed files; at a commit delivery it still covers the commit when every file that differs lies outside the card's own changes since Building started. Those files are named in the delivery's Log line. A card file that changed after the evidence still refuses it, and evidence recorded before 2.4.5 keeps the strict comparison. With no change of the card between its base and the commit, a directory where HEAD has a file, or the base not under the commit, the strict comparison also applies; submodule changes count.
- **Health panel:** "resume", "error" and "warn" no longer run into the card id: the first column fits seven characters.

## 2.4.4

- **`check` leaves closed cards alone:** size and outline warnings (Plan or Design too long, too many Plan sections, sections outside the outline, long free text at the top, malformed Plan) no longer fire on done or archived cards. They guide work still to be done; a closed card is history. Delivery, commit and link checks still apply.

## 2.4.3

- **The board opens in seconds on a big ledger:** building the board read the whole Library again for every card's brief, with a `git show` per screenshot (46 s on a real ledger). One board payload now reads the Library and the cards once and gives each caller a copy (4.5 s there); the payload is byte-identical.
- **A click no longer waits behind stacked polls:** the board polled `/api/state` every 5 s without waiting for the previous answer, so on a slow ledger requests piled up and an action (such as "Fix the text") waited behind all of them. One state request runs at a time; those asked for meanwhile run once after it, and the poll skips while an action is running.

## 2.4.2

- **Security fix to 2.4.1:** the 2.3 witness vouched for an entry even after 2.4 had written its full form or it was committed, so a hand edit of its name, use for, not for, areas, rules or never went unflagged. Now the 2.3 hash counts only for entries 2.4 never wrote and git does not hold; each Library write also records the ids it wrote. Entries written by 2.4.0 or 2.4.1 rely on the 2.3 hash until their next write or the first commit of `library.md`.

## 2.4.1

- **Library approved under 2.3 and never committed:** `kondo check` no longer flags every entry as `library_edited_outside_cli`, and `library edit` works on them again. kondo now also reads the 2.3 write witness (one hash per attribution line, bound to id, state, path and avoid): an entry whose attribution lines are all there counts as written by kondo (narrowed in 2.4.2). A hand edit of what 2.3 bound is still caught.
- **Short radius tokens:** `--r`, `--r-sm`, `--r2`, `--rad` and `--round-lg` are Radius when the value is a length (up to 4 of them); `canto`, `corner` and `arredond` in the name also mean Radius.

## 2.4.0

The Library the agent consults: fixes to what the registry could not hold, entries that say how to use a component, and a lint tied to the Definition of done (`.kondo/refs/kondo-2.4-library.md`).

### 2.4a Registry fixes

- **Component by selector:** `library add --selector "<sel>"` points an entry at part of a file, so `.btn`, `.tip` and `.field` can live in one CSS file as separate entries (dedup by path + selector). `library move` carries the selector along.
- **Ids:** `--id <slug>` (2 to 40 characters, unique); without it the id comes from the first words of the name, up to 24 characters (`-2`, `-3` on a clash). Existing ids never change.
- **`library edit <id>`:** corrects an entry in place (`--name`, `--use-for`, `--not-for`, `--path`, `--selector`, `--areas`, `--new-id` only on a `proposed` entry nothing points to, `--clear <field>`). On an `active` entry the meaning (name, use for, not for, areas, rules, never) needs `--user-said`; the facts (selector, variants, states, appears) do not, and the path is a fact only when git proves the move (as in `library move`). `--name` is refused on a foundation: its name is the CSS variable, and a renamed variable comes in through `library tokens`. The hook message now names `library edit`.
- **Tokens:** `library tokens` proposes only `:root`, `html` and theme selectors; other variables are local to a component and only counted. `--scope "<sel>"` adds an explicit scope. The same variable in several themes is one entry (`value:`, `value dark:`, `value light:`). The position is `file:line:col` when another token shares the line (minified CSS). A value over 120 characters is shown clipped (first 60 plus the size) and a `url(data:…)` is never drawn as a swatch. Running `library tokens` again rejects the agent's out-of-scope proposals (`local variable`); an active token out of scope is left alone and listed in `pending` (`token-out-of-scope`). A retired token can be registered again. `--scope` writes the scope only on an entry without one; a different scope is reported as a conflict and left unchanged.
- **Glossary:** `avoid_term_in_prose` no longer reads kondo's default practices (`k01` to `k10`) or code between backticks.
- **Stale screenshot:** `library shot` records a `shot commit:` line, and `check` warns `library_shot_stale` when the component changed after that commit: without a selector, any change to the file; with one, a change to a CSS rule that starts with it (compared rule by rule, so minified CSS and neighbouring rules do not count). Not strict. No warning when the commit is not in the history (shallow clone). A 2.3 screenshot (no `shot commit:` line) is not checked. `library_gone` now carries a reason (`file` or `selector`).

### 2.4b Entries that say how to use

- **New fields:** `variants` (`name=selector`), `states` (`name=trigger`), `must`, `must not`, `should`, `should not`, `never` (an invalid combination as a selector) and `appears` (routes), by `--variant`, `--state`, `--must`, `--must-not`, `--should`, `--should-not`, `--never` and `--appears` on `add` and `edit`. A 2.3 library reads unchanged; `library_malformed` also covers `variants`/`states` not in `name=value`.
- **`library find "<text>"`:** search by intent, accents and case ignored, top 10, `avoid` entries marked "use <other>". **`library show <id>`:** everything about an entry, plus the tokens its file uses. `--json` on both and on `library`.
- **Brief:** `must`, `must not` and `never` of the scope's components always appear in full; `use for`/`not for` up to 200 characters; variants and states by name; a closing line points to `find` and `show`.
- **Board:** selector, variant and state tags, Do/Don't and Never blocks, copyable routes, a screenshot-stale badge, a per-theme token swatch and the "active token out of scope" item in Needs you.
- **Skill:** consult `library find` and `library show` before creating UI; after `library shot`, open the image and check component, theme and state.

### 2.4c Lint and the `library` row

- **`kondo library lint [--diff [<base>]] [--base <ref>] [--strict] [--json]`:** new classes (with up to 3 similar entries), new tokens, loose colors (only when an active color foundation exists) and `never` combinations, on `.css`, `.scss`, `.sass`, `.less` and the `<style>` blocks of `.astro`, `.svelte`, `.vue` and `.html`. Informational (exit 0); `--strict` exits 1 on findings. `--diff` checks only added lines since the base (default: merge-base with `main`/`master`, uncommitted changes included).
- **Definition of done:** `kondo dod <id> --row library --lint [--evidence "...; ..."]` runs the lint on the card's diff since `lintBase` (the `HEAD` when the card entered `building`, renewed by a rework), records the findings in `detail`, and passes only when every finding is justified in `--evidence` (`.class: reason` or `--token: reason` for new classes and tokens, `file:line <text>: reason` for loose colors and `never`; the reason may follow `:`, `—`, `because` or `porque`, separated by `;`); otherwise it fails and adds a fix task. The row is stored with `lint: true`.

### Known limitations

- The lint ignores utility classes (Tailwind) used only in markup, and CSS-in-JS.
- The board does not edit entries; editing is by chat (`library edit`). The board only accepts and rejects, as in 2.3.

## 2.3.0

Library, Definition of done and persona journey: the rest of the 2.0 spec (`.kondo/refs/kondo-2.0-project.md`, sections 5 to 7 and 11.2).

### 2.1 Library and audit

- **Library** (`.kondo/library.md`): foundations (tokens) and components, by reference to a file; the code stays the source. States `proposed`, `active`, `retired`, `rejected` and `avoid → <id>`; active needs the user's words (`--user-said`) or a board click. `kondo library [foundations|components]`, `add`, `tokens <file.css>` (one proposed foundation per CSS variable), `accept|reject|remove` (`accept|reject --file <css>` takes a file's tokens at once), `avoid`, `move`, `use` and `shot`.
- **Gone from code:** an entry whose path no longer exists is flagged (`library_gone`), with the moved file suggested when the same file name is found; `library_malformed` for a line kondo cannot read.
- **Screenshots:** `library shot` copies a PNG to `.kondo/refs/library/<id>@<sha>.png`.
- **Audit:** `kondo project audit [--since <sha>]` prints the reading list (README, docs, code, CSS, cards) and the command to propose each thing; with `--since` or the Audit line, only what changed. Writes nothing; `--done` closes it.
- **Pending and brief:** Library proposals, tokens and gone entries join `kondo pending` and the Needs you queue; the brief carries the Library of the card's scope.
- **Hook:** PreToolUse denies Edit/Write on `library.md`.
- **Board:** Library page and `POST /api/library/<id>`.

### 2.2 Definition of done

- **`kondo dod <id>`** (`--start`, `--row`, `--try`): the check that is the exit of Building. `tasks`, `tests` and `docs` are computed; `rules`, `library` and `persona` are recorded by the agent with evidence (`pass`, `fail`, `pending`, `waived` with `--why`). State in `cards/<id>/dod.json`, written only by the CLI.
- **Limits:** at most 3 checks per round (a rework opens a new round); each `fail` adds a fix task to the Plan; evidence is tied to the checkout and a row goes back to pending when the code changes; without a browser the persona row stays pending, never pass; `Personas: nenhuma — motivo` waives it.
- **`move <id> review --incomplete --why "..."`:** only after the 3rd failed check, or with the persona row pending.
- **Try it:** `dod --try` or the Plan's `## Try it` section (2 or 3 steps for the user).
- **Check:** `review_without_check`, `dod_evidence_other_commit`, `dod_edited_outside_cli`.
- **Hook:** PreToolUse denies Edit/Write on `dod.json`.
- **Board:** badges on the card, the main action following the check, and the Build report in Review.

### 2.3 Persona journey

- **`kondo journey <id> --persona <name> --check <n> --goal met|unmet --report <file.md>`** with `--shot` and `--finding breaks|friction|suggestion "text" [--cites ...] [--finding-shot ...]`: copies the report and screenshots to `.kondo/refs/<id>/check-<n>.md` and `check-<n>/NN.png`. The report says it is a guided simulation, not user research.
- **Findings** in neutral language; `breaks` must cite the Plan test or the rule and fails the persona row (a fix task per finding).
- **`kondo finding <id> <fid> fix|idea|ignore --user-said "..."`:** the user's decision (also `POST /api/items/<id>/findings/<fid>` on the board). `fix` becomes a task, `idea` creates an idea card linked to this one, `ignore` archives the finding.

### Known limitations

- The write witness compares only against the last commit, and only where `.kondo/.cache/written.jsonl` exists (it is gitignored): in a fresh clone, or for content already committed, a hand edit is not flagged.
- A `dod.json` edited from the shell (not through Edit/Write, so the hook does not stop it) is only a warning (`dod_edited_outside_cli`), not an error, not even with `--strict`.
- `briefs` is not tracked.
- The `--report`, `--shot` and `--finding-shot` paths of `kondo journey` are relative to the repo root, not to the current directory.
- `library accept|reject --file` works but is missing from `kondo --help`.

## 2.0.0

- **Project** (`.kondo/project/`): `overview.md`, `personas.md`, `glossary.md`, `rules.md`, `architecture.md` and `practices.md`, with lines by id and a state (proposed, active, retired, rejected; `off` for kondo's defaults). Active or must needs the user's words (`--user-said`) or a board click. `kondo project`, `pending`, `rule`, `term`, `persona`, `arch`, `readme` and `project audit --done`; `--arch` on `capture` and `answer`. Spec in `.kondo/refs/kondo-2.0-project.md`.
- **init:** `--lang pt|en` records the language in `.kondo/config`, writes the Project, kondo's defaults k01–k10, `.kondo/README.md` and the `<!-- kondo -->` block in `AGENTS.md`. Running it again with another `--lang` rewrites the k01–k10 nobody edited; `readme --lang` also records the language.
- **Brief:** the project goal, MUST rules of the card's scope (never cut), SHOULD rules, glossary terms the card uses and the Plan's personas.
- **Session:** `status` and SessionStart open with the Project line (goal and what waits for the user) and the audit reminder while the Overview has no Audit line and there are cards, in the project's language (default en).
- **Check:** `avoid_term_in_prose` (plurals count; attribution lines, quotes and retired or rejected entries of the Project docs are skipped), `arch_outdated`, `rule_without_quote`, `project_structure`, `project_malformed` (unreadable entry line, missing state or strength, duplicate id), `plan_personas` (more than two, or a name not in `personas.md`) and `project_edited_outside_cli`.
- **Activity:** Project writes (CLI and board) enter the activity log read by `changes` and `resume`, with `by` and `via`; the board payload has `via` (chat, board or empty) on each line.
- **Hook:** PreToolUse denies Edit/Write on `rules.md`, `practices.md`, `glossary.md` and `personas.md` and names the command to use; `overview.md` and `architecture.md` stay editable.
- **Board:** Project page with the Needs you queue (`POST /api/project/{rules|terms|personas}/<id>`).
- **Limitation:** the write witness covers the Project's attribution lines (`said:`, `choice:`, `via: board`) only against the last commit and only where `.kondo/.cache/written.jsonl` exists (it is gitignored). In a fresh clone, or for a line already committed, a hand-typed quote is not flagged. An agent writing through the shell (not Edit/Write) is not stopped by the hook either.

## 1.4

- **Resume:** `kondo resume` defaults to activity since the previous SessionStart window (fallback 24h); `resume --ack` records the handoff cursor. Per-card summary: new user decisions, rework adjustments, decisions not yet in the Design, attention points (stale evidence, stale next, hold), and a suggested next action.
- **Recall / brief:** held cards whose subject matches the query or linked brief surface as `held` / related holds.
- **Check:** `stale_next` and advisory `stale_test_evidence` warnings.
- **Evidence:** passed tests record git HEAD on the Plan line (`@<short-sha>`); renewal suggested when the repo moved on.
- **Board:** “Since last session” strip and Health panel; card detail shows attention points. SessionStart hook injects a compact resume block after status.

## 1.3

- Alerts, holds, rework rounds, checkout delivery, memory citations (`--source`, `--why`), and stricter check/drift warnings.

## 1.2

- Design (`design.md`) / Plan (`plan.md`) with `design_seq` / `plan_seq`, `brief`, board agent prompts, and `plan --sync` in rework.

## 1.1

- Memória tipada, `recall`, links, merge, inbox, quadro `serve`, activity log and `changes --ack` for unread board updates.