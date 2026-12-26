# Areas

An area is a part of the product, a theme or an epic: something several cards share. It sits between the Project and the card. There are no areas inside areas; a card may be in more than one.

`brief` brings the goal, the scope and the guidelines of every area of the card. You do not have to look for them.

## What an area has

One line in `.kondo/areas.md` (name, color and shape; see [format.md](format.md)) and one text, `.kondo/project/<slug>.md`:

```markdown
# Move the base

## Goal
The customers of the old system use the new one without losing their data.

## Scope
- Import the old base

## Out of scope
- The history of sales

## Ends when
The old system is turned off.

## Guidelines
- 2027-01-04: [guideline] Nothing is deleted from the old base. (user, chat "do not delete anything") ^g3h4
```

- An area is **defined** when its Goal is written.
- **Ends when** makes it an epic. Left empty, the epic ends when all its cards are done. A permanent area does not have this heading.
- No progress, dates or lists of cards: kondo counts the cards, and the board shows them.
- Keep it to one page. `brief` cuts long texts.

## Defining an area

When: the user wants a new area, you see that several cards share a goal, an idea has parts the user would approve separately, or `brief` says that an area of the card is not defined. Propose it once in a session. It never stops a card.

Look first at what exists: the areas, the cards and `kondo recall`. Then ask these four at once, each with the answer you recommend, so that "yes" is enough:

1. What changes if this works?
2. What is in, and what is not?
3. Does it end? When?
4. Which rules hold for all its cards?

Ask again only what is still open. Then show the whole text and the first cards you suggest, and wait for the user's ok. With it:

1. Add the line to `areas.md`, if the area is new.
2. `kondo project --new-section <slug> --user-said "..."` creates the file with its headings. Write the text in it.
3. `kondo project --guideline "..." --section <slug> --user-said "..."` for each rule, with the user's words.
4. `kondo new <id> ... --area <slug>` for each card they accepted.

If they do not want to define it, add `| grouping` to its line. It stays as a name and a color, and you do not ask again. A Goal written later defines it, with or without the mark.

## Decisions

A decision about one card stays in the card. When the user says that it holds for the whole theme, record it as a guideline of the area. When it holds for everything, it is a guideline of the Project.

## When rules disagree

kondo does not notice this. You do, before going on.

- **Area against Project:** the Project wins, unless the user made an explicit exception. For one card: `kondo note <id> "..." --decision --exception ^rule --user-said "..."`. For the whole area: a guideline of the area that names the rule of the Project (`Exception to ^g1h2: ...`).
- **Area against area:** the first area of the card gives only the color and the icon, it does not win. Show both rules and let the user choose. The choice is a decision of the card, with `--exception` naming the rule left out.

## Closing an epic

`status` says when an epic may have ended. With an end written in the text, check whether it was reached: only you and the user can know. Then show the user:

1. The cards still open, and ask what to do with each: finish, move to another area or archive.
2. The rules worth keeping for the Project.

Only with their ok: add `| retired` to its line in `areas.md`, and write `Closed on <date>: "<their words>"` below the title of its text. Take the rules they chose to the Project with `kondo project --guideline`. The area leaves the filter of the board when it has no open card, and can still be read in Project.
