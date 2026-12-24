# kondo

[![License: MIT](https://img.shields.io/badge/license-MIT-7E66BE)](LICENSE) ![Node.js 20+](https://img.shields.io/badge/node-20%2B-3c873a)

**Your coding agent remembers the code. kondo remembers the product: what you decided, what is being made and what waits for you.**

kondo is a plugin for Claude Code, Codex, Cursor and Antigravity. It keeps the state of your product in Markdown, inside the repository, in a folder called `.kondo/`. You talk to your agent; the agent keeps the record; you read, answer and approve in the chat or on a local board.

> *"Where are we?"*
>
> *"Note an idea: reading without an account."*
>
> *"Let us define it."* … *"Go ahead and build it."*
>
> *"What did we decide about free reading, and why?"*

[Install](#install) · [How it works](#how-it-works) · [First card](#your-first-card) · [The board](#the-board) · [Limits](#what-it-does-not-do) · [Documentation](#documentation)

## Install

You need Git and Node.js 20 or later. There are no other dependencies.

**Claude Code**

```bash
claude plugin marketplace add z-fab/kondo
claude plugin install kondo@kondo --scope user
```

**Codex**

```bash
codex plugin marketplace add z-fab/kondo
codex plugin add kondo@kondo
```

**Cursor:** `agent plugin marketplace add https://github.com/z-fab/kondo`, then install it on the plugins page. **Antigravity:** clone this repository and run `agy plugin install <folder>`.

Then, in your repository, tell your agent: *"Start kondo here."*

## How it works

An initiative is a **card**. It goes through these stages:

```mermaid
flowchart LR
  A[Idea] -->|define it| B[Shaping]
  B -->|you approve| C[Ready]
  C -->|you say go| D[Building]
  D -->|it delivers| E[Review]
  E -->|you approve| F(Done)
```

- **Your decisions are yours.** They enter the record only with your own words, and stay there with the reason. One that is replaced stays visible.
- **You read a Design, not a specification.** Each card has a short Design for you (what, how, what stays out) and a Plan for the agent (tasks and how to prove them).
- **You approve what you saw.** An approval belongs to one Design or one delivery. If it changes, kondo asks again.
- **Nothing is hidden.** What the agent could not prove reaches you marked as such, and you accept it item by item or ask for changes.
- **The next session knows.** It starts with what waits for you, what is going on and what comes next.

Not everything is a card. A loose fix is only a commit.

## Your first card

The agent runs these commands for you. To see the whole way by hand, in an empty folder:

```bash
alias kondo='node <folder of the plugin>/scripts/kondo.mjs'
git init -q && kondo init --lang en

kondo new open-reading --title "Open reading" --summary "Read any chapter without an account"
kondo move open-reading shaping
kondo ask open-reading "Is reading free?" --option "Yes" --option "Only the first chapter"
kondo answer open-reading "Yes" --user-said "yes, free" --json | tee answer.json
ID=$(sed -n 's/.*"memoryId": *"\([a-z0-9]*\)".*/\1/p' answer.json)

cat > .kondo/cards/open-reading/design.md <<END
Anyone opens a chapter and reads. An account only saves the progress (^$ID).

## Out of scope
- Payments
END
cat > .kondo/cards/open-reading/plan.md <<END
---
plan_seq: 1
---
## Goal
Any chapter opens without an account.
## Tasks
- [ ] Remove the login from the chapters
## Tests
- [ ] A chapter opens without an account
## Try it
1. Open a chapter in a private window
END

kondo check open-reading
kondo move open-reading building --user-said "go ahead and build it"

echo "open to all" > chapter.txt && git add -A && git commit -qm "Open reading"
sed -i.bak -e 's/- \[ \] Remove/- [x] Remove/' -e 's/- \[ \] A chapter.*/- [x] A chapter opens without an account — evidence: cat chapter.txt → open to all/' .kondo/cards/open-reading/plan.md && rm .kondo/cards/open-reading/plan.md.bak

kondo move open-reading review --ref commit:$(git rev-parse HEAD) --note "Chapters open without an account" --json | tee delivery.json
DELIVERY=$(sed -n 's/.*"delivery": *"\([0-9a-f]*\)".*/\1/p' delivery.json)
kondo move open-reading done --delivery $DELIVERY --user-said "approved"
kondo status
```

## The board

`kondo board --open` shows everything in the browser: what depends on you, the queue, each card with its Design, and the search over everything decided. You answer, approve, ask for changes and note ideas there. The agent sees it the next time it looks.

It runs only on your computer, at an address that changes each time, and stops when you stop it. `kondo board --out board.html` writes a copy for reading, with the images inside.

The board and the messages follow the language of the project, English or Portuguese. The names of the stages stay in English.

## Commands

| For | Commands |
|---|---|
| Finding your way | `init`, `status`, `brief`, `recall`, `project` |
| Caring for a card | `new`, `set`, `ask`, `answer`, `note`, `move` |
| Checking and seeing | `check`, `board` |

`kondo --help` shows them all. Those that write take `--dry-run`, and `--json` gives the result as data.

## What it does not do

- **It is a record, not a lock.** An agent that wants to could write a false line in a file. In Claude Code a hook refuses edits to card files, and `check` points to decisions no command wrote. That catches mistakes, not bad intent.
- It does not run your tests. The agent runs them, and kondo keeps the proof.
- It is made for one person who decides. There are no accounts, no roles and no cloud.

## From kondo 2.x

3.0 reads the same folder. No card is converted; each one takes the new form when it changes. The Library, personas and journeys left kondo, and their files stay where they are. See the [changelog](CHANGELOG.md).

## Documentation

- [The format of `.kondo/`](references/format.md)
- [How kondo is made, and why](DESIGN.md)
- [What the agent reads](skills/kondo/SKILL.md)
- [Changelog](CHANGELOG.md)

To run the tests: `node --test "scripts/**/*.test.mjs"`.

[MIT](LICENSE)
