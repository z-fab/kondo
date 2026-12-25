# The format of `.kondo/`

Plain Markdown, versioned in Git. `kondo` writes the card files; you and the user edit the rest.

```text
.kondo/
├── README.md            what is here, for any agent (written by init)
├── config               language and limits
├── areas.md             the areas, one per line
├── project/
│   ├── index.md         goal, audience, guidelines, list of sections
│   ├── <section>.md
│   └── <area>.md        goal, scope and guidelines of an area
├── cards/<id>/
│   ├── <id>.md          the card: facts, questions, decisions, notes, history
│   ├── design.md        the Design, for the user
│   ├── plan.md          the Plan, for the agent
│   └── refs/            prototypes, images, long material
├── refs/                long material that belongs to no card
└── .cache/              not in Git: lock, marks, what was read
```

An id has lowercase letters, numbers and hyphens. The folder and the card file have the same name.

## The card (`<id>.md`)

Only the commands write it. This is what they write:

```markdown
---
id: open-reading
title: Open reading
summary: Read any chapter without an account
status: shaping
area: site
next: write the Plan
follows: [first-version]
created_at: 2027-01-04
updated_at: 2027-01-05
seq: 1
---

## Open Questions
- [x] Is reading free? — options: Yes | Only the first chapter <!-- ^q1a2 -->
- [ ] Keep the progress without an account? <!-- ^q3b4 -->

## Decisions
- 2027-01-04: [decision] Yes. — why: "People have to like it first" — q: ^q1a2 (user, chat "yes, free") ^d5c6 #s1

## Notes
- 2027-01-05: [note] Two old links use the number of the chapter. (agent, cli) ^n7d8

## Log
- 2027-01-04: new -> idea by=agent via=cli
- 2027-01-04: idea -> shaping by=agent via=cli
```

- **`^d5c6`** names a line anywhere. **`#s1`** is the number of the decision in this card.
- `(user, chat "...")` holds the literal words of the user; `(user, board)` was a click of theirs.
- A replaced line stays, struck, and points to the new one: `- ~~2027-01-04: ... ^d5c6~~ → ^e9f0`.
- Limits: question 300 characters, answer option 120, decision 500, note 400, reason 300.
- `area` takes one area or a list, `area: [site, app]`. The first is the main one: it gives the color and the icon.
- Fields kondo adds: `hold` and `resume_when` (paused), `rank` (place in the queue), `design_ok` (the Design that was approved), `delivery`, `delivery_id`, `checkout_hash` and `checkout_paths` (what was delivered), `approved`.

## The Design (`design.md`)

Free text, in the language of the project. kondo looks at three things: the decisions it cites (`^d5c6`), links and images that exist, and these headings, in English or Portuguese:

| Heading | Also accepted |
|---|---|
| `## Overview` | Summary, Visão geral, Resumo |
| `## How it works` | Como funciona |
| `## Prototype` | Protótipo |
| `## Decisions` | Decisões |
| `## Out of scope` | Fora do escopo |

A decision recorded with `--no-design-change "why"` does not have to be cited. A link to a section of the Project (`../../project/architecture.md#data`) shows on the board as something the card uses.

Diagrams are Mermaid flowcharts: `flowchart LR` or `TD`, nodes `A[Text]`, `A(Text)`, `A{Question?}`, arrows `-->`, `-->|label|`. The board draws them; other kinds show as text.

## The Plan (`plan.md`)

```markdown
---
plan_seq: 1
---

## Goal
Any chapter opens without an account.

## Approach
One address for each chapter; progress stays in the browser.

## Tasks
- [x] Address by name
- [/] Keep the progress
- [ ] Redirect the old links
- [x] ~~Import from the old site~~ — skipped: nobody used it

## Tests
- [x] A chapter opens without an account — evidence: npm test → 14 passed
- [ ] An old link reaches the chapter

## Screens
- [x] Chapter, compared with refs/chapter.png — evidence: looked at 390 and 1280 px → same layout

## Try it
1. Open any chapter in a private window
```

- **`plan_seq`** is the number of the last decision the Plan takes into account. `check` says when it is behind.
- **Tasks:** `[ ]` to do, `[/]` doing, `[x]` done; dropped ones carry the reason.
- **Checks** are the lines of `Tests`, `Screens` and `How to check`. A proof is `— evidence: <command or what was done> → <result>`. A failure is `— failed: <what happened>`. Unchecked means not verified. Each line needs its own words.
- **`## How to check`** is for work without code; it needs a line saying why there is no automated test.
- When the user asks for changes, each one becomes a task and each proof turns into `— previous: ...`, which is only a memory.
- Accepted headings in Portuguese: Objetivo, Abordagem, Tarefas, Testes, Telas, Como conferir, Como testar.

## The Project (`project/index.md`)

```markdown
# Project

## Goal
People learn a subject by reading and doing.

## Audience
Curious adults, on a phone.

## Guidelines
- 2027-01-04: [guideline] Everything works on a phone first. (user, chat "phone first, always") ^g1h2

## Sections
- [Architecture](architecture.md) — read when: creating a module, a file or an integration
```

Goal, audience and guidelines change with `kondo project ...` and the words of the user. A section is a file you write; it may have its own `## Guidelines`. Sections say what is and what the rules are; progress stays in the cards. Keep the index to one page.

A project of kondo 2.x has `overview.md`, `rules.md`, `practices.md`, `glossary.md`, `architecture.md` and `personas.md` instead. They are read as they are, and `index.md` is written at the first change.

## Areas and configuration

`areas.md`, one per line: `- site | Site | What readers see | teal | square`. Colors: amber, teal, sky, violet, orange, slate, lime, rose. Shapes: circle, square, triangle, diamond, hexagon, star. Add `| retired` at the end to close one, or `| grouping` for one that is only a name and a color.

The text of an area is the section of the Project with the same name, `project/<slug>.md`. It counts when it has a Goal:

| Heading | Also accepted |
|---|---|
| `## Goal` | Objetivo |
| `## Scope` | Escopo |
| `## Out of scope` | Fora do escopo |
| `## Ends when` | Termina quando. Only in an epic; empty means "when all its cards are done" |
| `## Guidelines` | Diretrizes |

How to define, use and close an area: [areas.md](areas.md).

`config`:

```text
lang: en
wip.building: 2
wip.review: 3
stale.days: 14
```

## What `check` finds

`kondo check <id>` gives what the card needs for its next stage. `kondo check` looks at the whole project and ends with an error code when something is wrong: a card that does not match its folder, a delivery that does not exist, a link between cards that leads nowhere or goes in a circle, a decision or an approval that no command wrote, a delivery changed after the approval, an id used twice, a document that is a link to somewhere outside `.kondo/`.

A record written on another computer has no local proof of who wrote it; `check` does not treat that as an error once it is in Git.
