# How kondo is made, and why

## The problem

A coding agent does well with the task of the session. Between sessions, and between agents, what gets lost is the product: what was decided and why, what was discarded, what is half done, what waits for the user. Loose Markdown files answer that for a week, and then nobody trusts them.

## Principles

1. **The user decides; the agent keeps the record.** A decision, an approval or a guideline exists only with the user's own words.
2. **Two readers, two texts.** The Design is for a person. The Plan is for the agent. One text for both was too long for one and too vague for the other.
3. **kondo checks the form, the agent answers for the quality.** kondo knows that a decision is missing from the Design. It does not know whether the Design is clear.
4. **Say everything that is missing, at once.** A refusal lists all the points, in words that say what to do.
5. **Few instructions.** The skill is lean: it has only what the agent always needs, and the rest is in the references. There are 13 commands. Every session pays for them.
6. **Old records are read as they are.** Nothing is converted in bulk.

## The parts

```text
scripts/kondo.mjs        starts the command line
scripts/lib/store.mjs    files, Markdown documents, cards, the write transaction
         memory.mjs      questions, decisions, notes, search
         docs.mjs        reads the Design and the Plan
         delivery.mjs    references, fingerprint of a checkout, identity of a delivery
         gates.mjs       the table of passages between stages
         actions.mjs     everything that changes a card
         project.mjs     the Project and init
         check.mjs       check, for one card or for all
         views.mjs       status and brief
         cli.mjs         the table of commands: parser, help and usage
         board.mjs       the data and the page of the board
         server.mjs      the live board
scripts/ui/              the page: screens and words as pure functions, then the clicks
scripts/hooks/           start of a session; protection of card files
```

No npm dependencies. The page is one file with everything inside.

## Choices worth knowing

**One table of passages.** `gates.mjs` says which passages exist, whose decision each one is and what it needs. `move`, `check` and the board read the same table, so they never disagree.

**Edits by line.** A write changes only the lines it is about. Everything else in the file stays byte by byte, including what kondo does not understand.

**One transaction.** Writes are collected, checked and applied together under one lock. `--dry-run` stops before the last step, so no command can write by omission.

**The approval belongs to what was seen.** The approval of a Design keeps the number of the last decision and a hash of the text. The approval of a delivery names its identity, made of the card, the reference, the round, the tasks and the proofs. For uncommitted work, it includes a fingerprint of the files. When any of these changes, the user is asked again.

**A register of who wrote.** Each line with the user's words that kondo writes is also noted in `.kondo/.cache/`. `check` compares, and points to one that appeared in another way. It is a safeguard against mistakes, not against bad intent.

**The hook at the start is quick and never empty.** It reads only `.kondo/`, without Git.

## The board

- It listens on `127.0.0.1` and answers only to that name.
- Each start makes a new secret address, so a page left open by another program on the same port finds nothing. The files have another one, because a prototype sees its own address.
- A change needs the token of the page, the same origin and JSON. It carries the stage, the Design or the delivery that was on the screen; if that is no longer the current one, nothing is written and the new one is shown.
- Prototypes run in a sandbox without access to the board. Text from cards is always escaped. Documents and files that are links to somewhere outside `.kondo/` are not read.

## Left out, on purpose

Owners, estimates, sprints, free tags, custom columns, dependencies that block, running the project's tests, and accounts. The catalog of components, personas and journeys belong to another tool: they are not the state of the product.
