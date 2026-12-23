import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { appendTo, CARD, docText, parseDoc, paths, readCard, readCards, setField, transaction, writeCard, actorOf, addLog } from "../lib/store.mjs";
import { addDecision, addNote, addQuestion, answerQuestion, decisionsOf, memoryOf, notesOf, openQuestions, parseMemory, formatMemory, readWitness, recall, tampered } from "../lib/memory.mjs";
import { parseProof, readDesign, readPlan } from "../lib/docs.mjs";
import { differences, snapshot } from "./compare.mjs";
import { bytes, FIXTURES, putCard, tempRepo } from "./helpers.mjs";

const user = (text) => actorOf({ userSaid: text });

test("an older project reads the same as in 2.4.5, and reading changes no byte", (t) => {
  const repo = tempRepo(t, { legacy: true });
  const before = bytes(path.join(repo, ".kondo"));
  const expected = JSON.parse(fs.readFileSync(path.join(FIXTURES, "legacy", "expected.json"), "utf8"));
  assert.equal(Object.keys(expected).length, 6);
  assert.deepEqual(differences(expected, snapshot(repo)), []);
  recall(repo, "tema");
  assert.deepEqual(bytes(path.join(repo, ".kondo")), before);
});

test("writing to an older card keeps every line that was not the target", (t) => {
  const repo = tempRepo(t, { legacy: true });
  for (const { id } of readCards(repo, { merged: true })) {
    const file = readCard(repo, id).files.card;
    const before = fs.readFileSync(file, "utf8").split("\n");
    transaction(repo, {}, (tx) => {
      const card = readCard(repo, id, tx.read);
      addNote(repo, tx, card, { text: "One more fact" });
      writeCard(tx, repo, card);
    });
    const after = fs.readFileSync(file, "utf8").split("\n");
    const lost = before.filter((l) => l.trim() && !l.startsWith("updated_at:") && !after.includes(l));
    assert.deepEqual(lost, [], id);
    const added = after.filter((l) => l.trim() && !before.includes(l) && !l.startsWith("updated_at:") && l !== "## Notes");
    assert.equal(added.length, 1, `${id}: ${added.join(" | ")}`);
  }
});

test("unknown sections, odd spacing, code fences and CRLF survive a write", () => {
  const text = "---\r\nid: a\r\ntitle: \"A: b\"\r\nlist:\r\n  - x\r\ncustom: keep\r\n---\r\n\r\n\r\nFree  text\r\n\r\n```md\r\n## Notes\r\n- not a note\r\n```\r\n\r\n## Mine\r\n* odd\r\n\r\n\r\n## Log\r\n- 2026-01-01: new\r\n";
  const doc = parseDoc(text);
  assert.equal(docText(doc), text);
  assert.deepEqual([doc.data.title, doc.data.list], ["A: b", ["x"]]);
  setField(doc, "list", ["y", "z"]);
  setField(doc, "custom", undefined);
  setField(doc, "note", "yes: no");
  appendTo(doc, "notes", ["- real"], CARD);
  const out = docText(doc);
  assert.match(out, /list:\r\n {2}- y\r\n {2}- z\r\nnote: "yes: no"\r\n---/);
  assert.match(out, /\r\n\r\n\r\n## Notes\r\n- real\r\n\r\n## Log/);
  assert.ok(out.includes("```md\r\n## Notes\r\n- not a note\r\n```"));
  assert.ok(!/[^\r]\n/.test(out));
});

test("a dry run writes nothing, a failure writes nothing, and nothing leaves .kondo/", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  const before = bytes(repo);
  const change = (tx) => {
    const card = readCard(repo, "a", tx.read);
    addDecision(repo, tx, card, { text: "Yes", actor: user("yes") });
    writeCard(tx, repo, card);
    return { ok: true };
  };
  const dry = transaction(repo, { dryRun: true }, change);
  assert.deepEqual(dry, { ok: true, dryRun: true, files: [".kondo/cards/a/a.md"] });
  assert.deepEqual(bytes(repo), before);
  assert.throws(() => transaction(repo, {}, (tx) => { change(tx); throw new Error("stop"); }), /stop/);
  assert.deepEqual(bytes(repo), before);
  assert.throws(() => transaction(repo, {}, (tx) => tx.write(path.join(repo, "app.js"), "x")), /outside \.kondo/);
  fs.symlinkSync(repo, path.join(repo, ".kondo", "out"));
  assert.throws(() => transaction(repo, {}, (tx) => tx.write(path.join(repo, ".kondo", "out", "app.js"), "x")), /outside \.kondo/);
  assert.ok(!fs.existsSync(paths(repo).lock));
  const target = path.join(repo, "..", `kondo-outside-${process.pid}`);
  fs.symlinkSync(target, path.join(repo, ".kondo", "dangling"));
  assert.throws(() => transaction(repo, {}, (tx) => tx.append(path.join(repo, ".kondo", "dangling"), "x")), /broken link/);
  assert.ok(!fs.existsSync(target));
});

test("the lock of a dead process is taken over; the lock of a live one is respected", (t) => {
  const repo = tempRepo(t);
  fs.mkdirSync(paths(repo).cache, { recursive: true });
  fs.writeFileSync(paths(repo).lock, "999999");
  assert.deepEqual(transaction(repo, {}, () => ({ ok: 1 })).ok, 1);
  fs.writeFileSync(paths(repo).lock, String(process.pid));
  assert.throws(() => transaction(repo, { wait: 100 }, () => ({})), /is writing/);
});

test("memory lines round-trip, with separators inside quoted text", () => {
  const line = formatMemory({ date: "2026-01-02", kind: "decision", text: "Keep (it) short", actor: user('he said "go" (now) — ok'), id: "ab12", seq: 3, why: "a — q: ^zzzz", questionId: "cd34", exception: "Voice: short" });
  const e = parseMemory(line, "decisions");
  assert.deepEqual([e.text, e.quote, e.why, e.questionId, e.exception, e.seq, e.id], ["Keep (it) short.", 'he said "go" (now) — ok', "a — q: ^zzzz", "cd34", "Voice: short", 3, "ab12"]);
  for (const was of ["info", "discussion", "watch", "note"]) assert.equal(parseMemory(`2026-01-02: [${was}] x. (agent, cli) ^ab12`).kind, "note");
});

test("only the user's words make a decision, an answer or replace one", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  transaction(repo, {}, (tx) => {
    const card = readCard(repo, "a", tx.read);
    assert.throws(() => addDecision(repo, tx, card, { text: "x", actor: actorOf() }), /user's decision/);
    const { questionId } = addQuestion(repo, tx, card, { text: "Login first?", options: ["Yes", "No"] });
    assert.throws(() => answerQuestion(repo, tx, card, { answer: "No", actor: actorOf() }), /user's decision/);
    const a = answerQuestion(repo, tx, card, { answer: "No login", actor: user("sem login") });
    assert.equal(a.questionId, questionId);
    assert.deepEqual(openQuestions(card), []);
    assert.throws(() => addNote(repo, tx, card, { text: "y", replaces: a.memoryId }), /user's decision/);
    const b = addDecision(repo, tx, card, { text: "Login at the end", replaces: a.memoryId, source: a.memoryId, actor: actorOf() });
    writeCard(tx, repo, card);
    assert.deepEqual(decisionsOf(card).map((d) => [d.id, d.question, d.seq, d.sourceId]), [[b.memoryId, "Login first?", 2, a.memoryId]]);
    assert.equal(memoryOf(card).length, 2);
    return {};
  });
  const card = readCard(repo, "a");
  assert.equal(card.seq, 2);
  assert.deepEqual(tampered(card, null, readWitness(repo).of("a")), []);
  assert.equal(notesOf(card).length, 0);
});

test("a decision or approval written by hand is reported", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a", { body: "## Decisions\n- 2026-01-02: [decision] Old. (user, chat \"x\") ^aaaa" });
  const before = fs.readFileSync(readCard(repo, "a").files.card, "utf8");
  transaction(repo, {}, (tx) => {
    const card = readCard(repo, "a", tx.read);
    addLog(card, "idea -> shaping by=agent via=cli");
    writeCard(tx, repo, card);
  });
  const file = readCard(repo, "a").files.card;
  fs.appendFileSync(file, '- 2026-01-03: review -> done by=user via=chat "ok"\n');
  const found = tampered(readCard(repo, "a"), before, readWitness(repo).of("a"));
  assert.deepEqual(found.map((f) => f.section), ["log"]);
});

test("the Design covers a decision by citing it; an older stamp still counts", (t) => {
  const repo = tempRepo(t);
  const body = "## Decisions\n- 2026-01-02: [decision] One. (user, chat \"1\") ^aaaa #s1\n- 2026-01-02: [decision] Two. (user, chat \"2\") ^bbbb #s2\n- 2026-01-02: [decision] Label. — no design change: text. (user, chat \"3\") ^cccc #s3";
  putCard(repo, "a", { body, design: "Uses ^aaaa.\n\n![x](refs/no.png) [y](https://example.org) `[z](gone.md)`\n" });
  const design = readDesign(repo, readCard(repo, "a"));
  assert.deepEqual([design.uncovered.map((d) => d.id), design.broken], [["bbbb"], ["refs/no.png"]]);
  putCard(repo, "a", { body, design: "---\ndesign_seq: 2\n---\nText\n" });
  assert.deepEqual(readDesign(repo, readCard(repo, "a")).uncovered, []);
});

test("Plan: tasks, proofs, failures, manual checks and what an older kondo wrote", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a", { plan: `---
plan_seq: 4
---
## Objetivo
Go
## Tarefas
- [ ] One
- [/] Two
- [x] Three
- [x] ~~Four~~ — skipped: not needed
1. Loose
## Tests
- [x] Passes — evidence: npm test → 3 ok
- [ ] Fails — failed: 2 broken
- [x] Hand — kept (round 1): trust me
- [x] Bare
- [ ] Again — previous: npm test → 1 ok
## How to check
No code: a text to read.
- [x] Read it — evidence: read aloud → clear
` });
  const plan = readPlan(readCard(repo, "a"));
  assert.deepEqual(plan.tasks.map((x) => x.state), ["todo", "doing", "done", "skipped"]);
  assert.deepEqual(plan.tests.map((x) => x.state), ["passed", "failed", "pending", "pending", "pending"]);
  assert.deepEqual([plan.tests[4].text, plan.tests[4].previous, plan.manualWhy, plan.manual[0].state, plan.goal, plan.seq], ["Again", "npm test → 1 ok", "No code: a text to read.", "passed", "Go", 4]);
  assert.equal(plan.issues.length, 2);
  assert.deepEqual(parseProof("a -> b → ok @1234567+"), { command: "a -> b", result: "ok" });
});

test("recall finds inflections, titles, questions and an old inbox", (t) => {
  const repo = tempRepo(t, { legacy: true });
  const at = (q, o) => recall(repo, q, o).groups.map((g) => g.id);
  assert.ok(at("temas").includes("destino"));
  assert.ok(at("exportação").includes("em-pausa"));
  assert.ok(at("atalhos").includes(""));
  assert.ok(at("progresso").includes("sem-plano"));
  assert.deepEqual(at("nadaparecido"), []);
  assert.throws(() => recall(repo, " "), /Pass a subject/);
});

test("comments inside a frontmatter list are kept and lose no item", () => {
  const doc = parseDoc("---\nid: a\nfollows:\n  - a\n  # why\n  - b\n\nrank: 1\n---\n");
  assert.deepEqual(doc.data.follows, ["a", "b"]);
  setField(doc, "follows", ["a", "b", "c"]);
  assert.equal(docText(doc), "---\nid: a\nfollows:\n  # why\n  - a\n  - b\n  - c\n\nrank: 1\n---\n");
});

test("a cache folder that is a link to another place stops the write before the lock", (t) => {
  const repo = tempRepo(t);
  const other = tempRepo(t);
  fs.symlinkSync(other, path.join(repo, ".kondo", ".cache"));
  assert.throws(() => transaction(repo, {}, () => ({})), /outside .kondo/);
  assert.deepEqual(fs.readdirSync(other), [".kondo"]);
});
