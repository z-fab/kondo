# New ideas and rounds of questions

Two moments when you need the user: a new idea arrives and you decide where it goes, and a card is being defined and you ask what only they can answer.

## Where a new idea goes

Look before creating: `kondo recall "<subject>"` and `kondo status --all`, finished cards included. Compare the meaning, not the words. `new` warns about cards with similar words: that is a clue, not an answer.

| What came | What you do |
|---|---|
| A clearly new subject, that fits in one delivery | `new`, and tell the user |
| A clear adjustment to an open card | A task in its Plan, even if you do it right away, or a note if it has no Plan yet, and tell the user |
| It looks like an open card, but you are not sure | Ask, with your recommendation: join or keep apart? |
| It continues a finished card | `new ... --follows <old>`, and tell the user |
| It goes against a decision | Show the decision and ask whether it changes |
| It is too big for one card: parts that could be delivered and approved one at a time, with one goal in common | Propose an area that ends, name the cards you see in it, and wait: [areas.md](areas.md) |

When you ask, create nothing yet, even if the user said "note this idea": one card that hides several is hard to approve, and a repeated one splits the subject. If the session is ending without an answer, note the idea as one card and leave the question open in it (`ask`), so that nothing is lost.

A new idea stays in idea. Start to define it only when the user wants to.

## A round of questions

When a card enters shaping, always. In any other stage, whenever a choice of the user is open.

1. **Find out the facts first.** What is in the code, the record or the documentation is not a question. Say what you found when it explains a question.
2. **Ask together everything that can be answered now.** Number the questions. A question that depends on another answer waits for the next round.
3. **Recommend an answer for each one, with the reason in a few words.** The user can then reply "yes to all" or "2 no, the rest ok".
4. **Record each question before you send the round:** one `ask` per question, with your recommendation as the first `--option`, ending in "(recommended)" in the language of the project. They can be answered on the board or in another session.
5. **Record each answer:** one `answer --question ^id` per question, without the "(recommended)" mark, and with the literal words of the user.
6. **Look again.** If an answer opened new questions that would change the Design, do another round.

**Nothing to ask?** A card that enters shaping still gets one short round, recorded like the others: what you understood, what stays out and how the user will know it worked. An "ok" is enough.

**It ends** when no answer would change the Design any more, or when the user tells you to go on with your recommendations. Then record each recommendation as the answer, with those words in `--user-said`. This closes the questions. It does not approve the Design, nor allow you to build.

**If the user answers only some,** the others stay open. Do not answer for them. Mention them again when you go on.

## Example

> **User:** I want to export the reports.
>
> **Agent:** There is already a card "Print reports", in idea. I recommend keeping them apart: printing and exporting serve different people. Apart or together?
>
> **User:** apart, and let us define it.
>
> **Agent:** I created "Export reports" and took it to shaping. The reports are already tables, so a spreadsheet needs no change in the data.
> 1. Which format? I recommend a spreadsheet: people who export usually do sums.
> 2. Who can export? I recommend whoever can see the report.
>
> **User:** 1 ok, 2 only admins.
