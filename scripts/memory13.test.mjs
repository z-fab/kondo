import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { designSize, parseMemoryLine, readItem } from "./core.mjs";
import { runCli } from "./kondo.mjs";
import { buildUiPayload } from "./ui.mjs";

function setup(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-memory13-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const cli = (...args) => runCli([...args, "--repo", repo]).out;
  const json = (...args) => JSON.parse(cli(...args, "--json"));
  cli("init");
  cli("new", "reader", "--title", "Reader", "--summary", "Reading plans");
  return { repo, cli, json };
}

test("capture stores justification separately from literal evidence; brief omits the evidence", (t) => {
  const { cli, json } = setup(t);
  const why = 'Works offline — source: ^fake, including "saved" items';
  const quote = 'Quero manter a leitura [...] com acesso “offline” e "salvos".';
  const { memoryId } = json("capture", "reader", "--type", "decision", "Keep offline reading", "--why", why, "--user-said", quote, "--no-design-change", "already planned");
  const entry = json("show", "reader").item.memory[0];
  assert.deepEqual([entry.text, entry.why, entry.quote, entry.noDesignChange], ["Keep offline reading.", why, quote, "already planned"]);
  const brief = cli("brief", "reader");
  assert.ok(brief.includes(`Keep offline reading. — why: ${why}`));
  assert.ok(!brief.includes(quote));
  assert.ok(!JSON.stringify(json("brief", "reader")).includes("Quero manter"));
  assert.ok(cli("recall", `^${memoryId}`, "--source").includes(quote));
  assert.throws(() => cli("capture", "reader", "--type", "decision", "Other", "--user-said", "sim", "--why", "a".repeat(301)), /limit 300/);
});

test("capture and answer share an inbox source across cards and through filing or replacement", (t) => {
  const { repo, cli, json } = setup(t);
  cli("new", "access", "--title", "Access", "--summary", "Authentication");
  const quote = `Sim, deixe a leitura livre [...] e mantenha os salvos. ${"Palavras finais. ".repeat(14).trim()}`;
  const source = json("capture", "--type", "decision", "Keep reading open", "--user-said", quote).memoryId;
  const ref = `^${source}`;
  const first = json("capture", "reader", "--type", "decision", "Keep saved items", "--source", ref).memoryId;
  const question = json("ask", "access", "--question", "Reading without an account?", "--option", "yes").questions[0];
  cli("ask", "access", "--question", "Allow signing in later?");
  assert.throws(() => cli("answer", "access", "--question", `^${question.id}`, "--decision", "sim", "--source", ref, "--why", "a".repeat(301)), /limit 300/);
  assert.equal(json("show", "access").item.questions[0].id, question.id);
  const second = json("answer", "access", "--question", `^${question.id}`, "--decision", "sim", "--why", "Fewer steps", "--source", ref).memoryId;

  const access = readItem(repo, "access");
  assert.deepEqual(access.openQuestions, ["Allow signing in later?"]);
  assert.ok(access.body.includes(`- [x] Reading without an account? — options: yes <!-- ^${question.id} -->`));
  assert.equal(access.memory[0].sourceRef, source);
  assert.equal(access.memory[0].questionId, question.id);
  assert.equal(access.memory[0].quote, "");
  assert.ok(!access.body.includes(quote));
  assert.ok(!readItem(repo, "reader").body.includes(quote));
  assert.equal(json("show", "access").item.memory[0].quote, quote);
  assert.match(cli("brief", "access"), /Reading without an account\? → sim\. — why: Fewer steps/);
  assert.match(cli("recall", "account"), /Reading without an account\? → sim\./);

  const recall = () => cli("recall", ref, "--source");
  assert.equal(recall().split(quote).length - 1, 1);
  for (const id of [first, second]) assert.ok(recall().includes(`^${id}`));
  assert.ok(cli("recall", `^${first}`, "--source").includes(`^${second}`));

  cli("inbox", "file", ref, "--item", "reader");
  cli("capture", "reader", "--type", "decision", "Keep reading open for everyone", "--source", ref, "--replaces", ref);
  assert.ok(recall().includes(quote));
  assert.equal(buildUiPayload(repo).items.find((it) => it.id === "access").memory[0].quote, quote);
});

test("only a line with its own user quote can authorize a source reference", (t) => {
  const { cli, json } = setup(t);
  const agent = json("capture", "reader", "--type", "discussion", "An agent suggestion").memoryId;
  const original = json("capture", "reader", "--type", "info", "User context", "--user-said", "sim").memoryId;
  const derived = json("capture", "reader", "--type", "decision", "Decided", "--source", `^${original}`).memoryId;
  for (const ref of [`^${agent}`, `^${derived}`, "^zzzz"]) {
    assert.throws(() => cli("capture", "reader", "--type", "decision", "New decision", "--source", ref), /carrying the user's own words/);
  }
  assert.throws(() => cli("capture", "reader", "--type", "decision", "New decision", "--source", `^${original}`, "--user-said", "sim"), /either --source or --user-said/);
  assert.throws(() => cli("capture", "reader", "--type", "info", "New note", "--source", `^${original}`), /for --type decision/);
  cli("ask", "reader", "--question", "Continue?");
  assert.throws(() => cli("answer", "reader", "--decision", "sim", "--source", `^${derived}`), /carrying the user's own words/);
  assert.deepEqual(json("show", "reader").item.openQuestions, ["Continue?"]);
});

test("legacy inline answers and quotes stay readable alongside newly linked answers", (t) => {
  const { repo, cli, json } = setup(t);
  const line = '2026-12-01: [decision] Use a password? -> No. (user, chat "não") ^old1 #s1';
  cli("new", "legacy", "--title", "Legacy", "--summary", "Old ledger", "--body", "## Open Questions\n- [ ] Use passkeys?");
  fs.appendFileSync(path.join(repo, readItem(repo, "legacy").file), `\n## Decisions\n- ${line}\n`);
  const legacy = parseMemoryLine(line, "decision");
  assert.equal(legacy.text, "Use a password? -> No.");
  assert.equal(legacy.quote, "não");
  assert.ok(!Object.hasOwn(legacy, "questionId"));
  json("answer", "legacy", "--decision", "sim", "--user-said", "sim, use");
  assert.match(readItem(repo, "legacy").memory[1].questionId, /^[a-z0-9]{4}$/);
  assert.match(cli("brief", "legacy"), /Use a password\? → No\./);
  assert.match(cli("brief", "legacy"), /Use passkeys\? → sim\./);
  assert.match(cli("recall", "^old1", "--source"), /User said: não/);
});

test("--source never borrows words from another card or a struck line, and never moves a card", (t) => {
  const { repo, cli, json } = setup(t);
  cli("new", "other", "--title", "Other", "--summary", "Elsewhere");
  const there = json("capture", "other", "--type", "decision", "Keep it", "--user-said", "Sim, mantém").memoryId;
  assert.throws(() => cli("capture", "reader", "--type", "decision", "Borrowed", "--source", `^${there}`), /live line of "reader" or of the inbox/);
  const here = json("capture", "reader", "--type", "decision", "First", "--user-said", "Pode ser a primeira").memoryId;
  cli("capture", "reader", "--type", "decision", "Second", "--user-said", "Melhor a segunda", "--replaces", `^${here}`);
  assert.throws(() => cli("capture", "reader", "--type", "decision", "From struck", "--source", `^${here}`), /live line/);
  cli("ask", "reader", "--question", "Archive it?");
  const live = json("capture", "reader", "--type", "decision", "Archive", "--user-said", "Pode arquivar").memoryId;
  assert.throws(() => cli("answer", "reader", "--decision", "yes", "--source", `^${live}`, "--move", "archived", "--note", "x"), /--user-said instead of --source/);
  const ok = json("answer", "reader", "--decision", "yes", "--source", `^${live}`);
  assert.ok(readItem(repo, "reader").log.some((l) => l.includes(`source=^${live}`)));
  assert.ok(ok.memoryId);
});

test("design size: sections add up to the counted narrative; Out of scope variants are recognized", () => {
  const text = ["Intro line.", "## Objetivo", "a".repeat(100), "## Fora do escopo (v1)", "b".repeat(300), "## Riscos", "c".repeat(200), "```ts", "d".repeat(50), "```", "```mermaid", "graph TD", "```"].join("\n");
  const size = designSize(text);
  assert.deepEqual(size.sections.map((s) => s.heading), ["(intro)", "Objetivo", "Riscos"]);
  assert.equal(size.sections.find((s) => s.heading === "Riscos").chars, Array.from(["## Riscos", "c".repeat(200), "```ts", "d".repeat(50), "```"].join("\n")).length);
  assert.ok(size.outOfScope > 300);
  assert.ok(size.mermaid > 0);
  assert.ok(Math.abs(size.sections.reduce((n, s) => n + s.chars, 0) - size.narrative) <= size.sections.length, "only the joining newlines differ");
});

test("rewording an answered decision with --replaces keeps its question", (t) => {
  const { repo, cli, json } = setup(t);
  const q = json("ask", "reader", "--question", "Login first?").questions[0];
  const first = json("answer", "reader", "--question", `^${q.id}`, "--decision", "Sim", "--user-said", "sim").memoryId;
  const second = json("capture", "reader", "--type", "decision", "Não", "--user-said", "melhor não", "--replaces", `^${first}`).memoryId;
  const entry = readItem(repo, "reader").memory.find((e) => e.id === second);
  assert.equal(entry.questionId, q.id);
  assert.equal(entry.question, "Login first?");
});
