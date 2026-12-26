---
name: kondo
description: >
  Keeps the state of a product inside its repository (.kondo/): ideas, what is being defined, the approved queue, what is being built, what waits for the user's approval, their decisions in their own words, and a Design and a Plan for each card, with a local board. Use when the user asks where the product stands, what is left to decide, what comes next or what they have to approve; wants to note an idea, a decision or a design; resumes work from another session; starts or delivers work in a repository that has .kondo/; or asks for the board. Not for the small steps of one session, which stay in the agent's own task list.
---

# kondo

The user decides in the chat and reads on the board. You keep the record, by commands and by editing two files. Speak the user's language; write cards in the language of the project (`lang` in `.kondo/config`).

Run `kondo <command>`. Without that shortcut, use `node <plugin>/scripts/kondo.mjs`, where `<plugin>` is two folders above this file. Add `--repo <folder>` when outside the repository. `kondo <command> --help` shows the options.

## The rules that matter

1. **Decisions and approvals belong to the user.** `--user-said "..."` carries their literal words. Never invent, translate, shorten or paraphrase them; never decide in their place, and never click the board for them. What you observe or suggest is a note.
2. **Before working on a card**, run `kondo brief <id>`. Before a new idea or question, run `kondo recall "<subject>"`: it may be decided already.
3. **Record when it happens**, without asking permission to record: a decision when the user makes it, a task when it is finished.
4. **Never edit `cards/<id>/<id>.md` by hand.** You do edit `design.md` and `plan.md` next to it, and then run `kondo check <id>`.
5. **A refusal is information.** Fix what it lists. Do not look for a way around it.

## Starting a session

- The user came with a task: read `kondo status` and the card in silence. Speak only of what touches the task.
- The user came without one: say in a few lines what waits for them, what is going on and what is next. At most three questions.
- `kondo status --seen` lists what the user did on the board and marks it as read.
- No `.kondo/` and the work is about a product: offer `kondo init --lang <pt|en>`.

## What becomes a card

A card is for what needs a choice of the user, changes what people see in the product, or is left for later. An adjustment to something with an open card is a task of that card. A loose fix is only a commit. A new request about a finished card is a new card: `kondo new <id> ... --follows <old>`.

Before `new`, even when the user says "note this idea", look at the cards and decisions, by meaning, and choose:

- Clearly new, and one delivery: create it and tell the user.
- It looks like an existing card, or goes against a decision: create nothing, ask, and recommend.
- It has parts that could be delivered and approved one at a time: create nothing, propose an area that ends with a card for each part, and ask.

More in `../../references/shaping.md`.

## The way of a card

| Stage | Meaning | To enter it |
|---|---|---|
| idea | noted, nobody is defining it | `new` |
| shaping | being defined, with the user | the definition really started: `move <id> shaping`, and tell the user |
| ready | the user's queue | Design and Plan complete, no open question, and their approval |
| building | being made | the same check again, and their order. "Go ahead and build it" takes a card straight from shaping |
| review | delivered, waiting for the user | tasks finished, proofs written, steps to try |
| done | approved. It does not reopen | they approve that delivery |
| archived | left the board | they confirm, with `--note "why"` |

**Shaping.** Always starts with a round of questions: read `../../references/shaping.md`. Find out the facts yourself, then ask together everything that only the user can answer now, each with the answer you recommend, in the chat and in the card (`ask`). Repeat until no answer would change the Design. In any other stage, do the same when a choice of theirs is open. Record each answer (`answer`) and other choices (`note --decision`), with `--why` when they gave a reason. If the choice does not change the Design, add `--no-design-change "why"`. Then write the Design and the Plan, run `check`, and **summarize both in the chat**: what will be made, what stays out, how it will be proven. Ask for the approval.

**Building.** Mark tasks in the Plan as you go (`[/]` doing, `[x]` done). The user asks for something more: add it under Tasks before you do it, even when it is small. Keep `set <id> --next "..."` true, and `--blocked "..."` when stuck. If the Design does not work in practice, stop, `move <id> shaping --note "why"`, and explain. A decision that changes the Design of a ready card sends it back to shaping by itself.

**Delivering.** Finished the last task? Deliver in the same turn, without asking. Waiting for the user (to try it, allow the push, merge, release or install) is what review is for: never a task of the Plan, nor a reason to stay in building. Run the tests, write each proof in the Plan, compare each screen with the prototype. Then `move <id> review --ref commit:<sha> --note "what was delivered"`. Use `--ref checkout` for uncommitted work, and `set <id> --commit <sha>` after the commit. What you could not prove stays unchecked, and you say so. A failed check cannot be delivered. If the code or the Plan changes after the delivery, deliver again.

**The answer of the user.** Show the delivery, its number and what has no proof.
- Approved: `move <id> done --delivery <number> --user-said "..."`, with one `--accept "<text of the item>"` for each item without proof that they accepted by name.
- Changes: `move <id> building --adjust "..." --adjust "..." --user-said "..."`. Each one becomes a task, and the proofs have to be made again. If it changes something decided, also record the decision (`note --decision --replaces ^id`) and update the Design.

**Stopped cards.** After 14 days without change in shaping or ready, ask: resume, pause or archive? A pause needs a date or a condition: `set <id> --pause "why" --until <2027-03-01|"condition"> --user-said "..."`.

## The Design is for the user

Short, plain words, with no code unless the subject is code. In this order: a summary of a few lines; an overview with a diagram (Mermaid flowchart); how it works, including when it goes wrong; the prototype, when there is a screen; the decisions with the reason and what was discarded; `## Out of scope`. Large cards get one diagram for each part. Cite each decision by its id (`^ab12`): that is how kondo knows the Design covers it. Rewrite it in place; no section for each round or date. Long material goes to `refs/`.

## The Plan is for the agent

```markdown
---
plan_seq: 4
---
## Goal
## Approach
## Tasks
- [ ] Something to do
- [x] ~~Something dropped~~ — skipped: why
## Tests
- [x] What must hold — evidence: npm test → 12 passed
- [ ] What broke — failed: timeout on the second page
## Screens
- [ ] Home, compared with refs/home.png
## Try it
1. A step for the user
```

`plan_seq` is the number of the last decision the Plan takes into account (`brief` shows it). `Screens` is needed when the Design has a prototype. For work without code, `## How to check` replaces Tests, with a line saying why there is no automated test. More in `../../references/format.md`, from the folder of this file.

## The Project

What holds for every card is in `.kondo/project/`. `brief` brings its goal and guidelines, and those of the areas of the card. Read only the sections whose "read when" matches your work: `kondo project <section> "<heading>"`. Link in the Design the sections you used.

- The user says something holds for everything: `project --guideline "..." --user-said "..."`.
- You see the need for a new section: propose it. If they agree, `project --new-section <slug> --title "..." --when "..." --user-said "..."`, then write the file.
- An area (a theme, or an epic that ends) has its own goal, scope and rules; the rules of the Project win. To create, define or close one, read `../../references/areas.md`.
- A card goes against a guideline: say it before going on. The user chooses: an exception (`note --decision --exception ^id`), another guideline (`--guideline ... --replaces ^id`) or another Design.

## Commands

| For | Commands |
|---|---|
| Finding your way | `init` `status` `brief` `recall` `project` |
| Caring for a card | `new` `set` `ask` `answer` `note` `move` |
| Checking and seeing | `check` `board` |

`kondo board --open` opens the board for the user. Start it in the background. `board --out <file.html>` writes a copy for reading.

## Ending a session

Tasks are marked, `next` is true, nothing finished is left in building, and `kondo check` has no error. `.kondo/` goes in the commits of the project. Tell the user what waits for them.
