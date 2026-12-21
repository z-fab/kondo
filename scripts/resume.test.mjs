import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initKondo, kondoPaths, recordActivity, countUnreadUiChanges, readChanges, createItem,
  addOpenQuestion, answerOpenQuestion, updateItemFields, shapeItem, planItem, moveItem, rotateSessionStart,
  defaultResumeSince, parseEvidence, checkDrift, recallMemory, updateStep, updateTest, readResumeAck } from "./core.mjs";
import { runCli } from "./kondo.mjs";
import { resume } from "./resume.mjs";

function repo(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-resume-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  initKondo(root);
  return root;
}
const cli = (root, ...argv) => runCli([...argv, "--repo", root]).out;

test("changes and unread count use the same UI feed; acknowledge only the observed prefix", (t) => {
  const root = repo(t);
  const now = new Date();
  const record = (source, summary, kind = "write") => recordActivity(root, { source, action: "note", summary, kind, now });
  record("cli", "old layout");
  record("cli", "focus", "focus");
  record("ui", "first");
  const { cursor, count, cliCount } = JSON.parse(cli(root, "changes", "--json"));
  assert.equal(count, 1);
  assert.equal(count, countUnreadUiChanges(root));
  assert.equal(cliCount, 0);
  assert.ok(cli(root, "changes").includes("--ack --through " + cursor));
  record("ui", "same millisecond");
  cli(root, "changes", "--ack", "--through", cursor);
  assert.deepEqual(readChanges(root).events.map((e) => e.summary), ["same millisecond"]);
  assert.equal(countUnreadUiChanges(root), 1);
  assert.equal(readChanges(root, { source: "cli" }).count, 1);
  assert.equal(readChanges(root, { since: "1d" }).count, 3);
  assert.throws(() => readChanges(root, { ack: true, all: true }), /only applies/);
  assert.throws(() => readChanges(root, { ack: true, source: "cli" }), /only applies/);
  assert.throws(() => readChanges(root, { through: "garbage", ack: true }), /cursor/);
  assert.equal(readChanges(root, { ack: true }).count, 1);
  assert.equal(countUnreadUiChanges(root), 0);
  assert.throws(() => readChanges(root, { through: cursor, ack: true }), /cursor/);
  assert.equal(readChanges(root, { all: true }).count, 3);
  fs.writeFileSync(kondoPaths(root).activityLog, "");
  record("ui", "replacement");
  assert.equal(countUnreadUiChanges(root), 1);
});

test("a v1.0 timestamp remains effective until explicit acknowledgement", (t) => {
  const root = repo(t);
  const record = (day) => recordActivity(root, { source: "ui", action: "note", now: new Date("2026-12-" + day) });
  record(11);
  fs.writeFileSync(kondoPaths(root).lastAck, "2026-12-12T00:00:00.000Z\n");
  record(13);
  assert.equal(readChanges(root).count, 1);
  assert.equal(countUnreadUiChanges(root), 1);
  assert.equal(readChanges(root, { ack: true }).count, 1);
  assert.equal(countUnreadUiChanges(root), 0);
});

test("resume reads activity and Plan evidence, flags a possibly answered next and never acknowledges", (t) => {
  const root = repo(t);
  const id = "lab";
  const userSaid = "Aprovo";
  createItem(root, { id, title: "Lab", summary: "Painel", status: "shaping", userSaid });
  const question = "Qual será a cor?";
  addOpenQuestion(root, { id, question });
  updateItemFields(root, { id, next: "Decidir qual será a cor" });
  answerOpenQuestion(root, { id, question: "1", decision: "Azul", source: "ui" });
  const result = JSON.parse(cli(root, "resume", "--json"));
  assert.equal(result.unreadUiChanges, 1);
  assert.ok(result.cards[0].possibleAnsweredNext);
  assert.ok(result.cards[0].recent.some((e) => e.action === "answer"));
  assert.equal(countUnreadUiChanges(root), 1);
  updateItemFields(root, { id, next: "" });
  shapeItem(root, { id, text: "Azul" });
  planItem(root, { id, text: "## Goal\nCor\n\n## Tasks\n- [x] Pintar\n\n## Tests\n- [x] Verificar — evidence: npm test → 3 passed" });
  moveItem(root, { id, to: "ready" });
  moveItem(root, { id, to: "building" });
  const text = cli(root, "resume", id, "--since", "2h");
  assert.match(text, /submit for review/);
  assert.match(text, /npm test → 3 passed/);
  assert.equal(countUnreadUiChanges(root), 1);
  assert.throws(() => cli(root, "resume", "--since", "no-time"), /Invalid --since/);
});

test("default resume window follows the previous session start", (t) => {
  const root = repo(t);
  const t0 = new Date("2026-12-12T10:00:00.000Z");
  rotateSessionStart(root, { startedAt: t0.toISOString() });
  rotateSessionStart(root, { startedAt: new Date("2026-12-13T10:00:00.000Z").toISOString() });
  assert.equal(defaultResumeSince(root, new Date("2026-12-13T12:00:00.000Z")), t0.toISOString());
});

test("resume --ack writes the handoff cursor without clearing unread board changes", (t) => {
  const root = repo(t);
  recordActivity(root, { source: "ui", action: "note", summary: "board" });
  cli(root, "resume", "--ack");
  assert.ok(readResumeAck(root));
  assert.equal(countUnreadUiChanges(root), 1);
});

test("parseEvidence reads optional git head suffix on test evidence", () => {
  const ev = parseEvidence("npm test → ok @abc1234+");
  assert.equal(ev.command, "npm test");
  assert.equal(ev.result, "ok");
  assert.equal(ev.head, "abc1234");
  assert.equal(ev.dirty, true);
});

test("check flags stale_next when next predates a new task", (t) => {
  const root = repo(t);
  const id = "w";
  createItem(root, { id, title: "W", summary: "S", status: "shaping", userSaid: "ok" });
  shapeItem(root, { id, text: "D" });
  planItem(root, { id, text: "## Goal\nG\n\n## Tasks\n- [ ] One\n\n## Tests\n- [ ] T" });
  moveItem(root, { id, to: "ready" });
  moveItem(root, { id, to: "building", force: true, why: "test" });
  updateItemFields(root, { id, next: "Old next" });
  updateStep(root, { id, add: "New task for round" });
  const codes = checkDrift(root).warnings.filter((w) => w.item === id).map((w) => w.code);
  assert.ok(codes.includes("stale_next"));
});

test("recall surfaces held cards that match the query", (t) => {
  const root = repo(t);
  createItem(root, { id: "a", title: "Alpha", summary: "S", status: "shaping", userSaid: "ok" });
  shapeItem(root, { id: "a", text: "D" });
  planItem(root, { id: "a", text: "## Goal\nG\n\n## Tasks\n- [ ] T\n\n## Tests\n- [ ] X" });
  moveItem(root, { id: "a", to: "ready" });
  moveItem(root, { id: "a", to: "building", force: true, why: "t" });
  updateItemFields(root, { id: "a", hold: "Wait for legal", resumeWhen: "contract signed", userSaid: "pause" });
  const res = recallMemory(root, { query: "contract" });
  assert.equal(res.held.length, 1);
  assert.equal(res.held[0].id, "a");
});

test("resume lists pending Design decisions and attention", (t) => {
  const root = repo(t);
  const id = "lab";
  createItem(root, { id, title: "Lab", summary: "S", status: "shaping", userSaid: "ok" });
  shapeItem(root, { id, text: "v1" });
  planItem(root, { id, text: "## Goal\nG\n\n## Tasks\n- [ ] T\n\n## Tests\n- [ ] X" });
  moveItem(root, { id, to: "ready" });
  moveItem(root, { id, to: "building", force: true, why: "t" });
  const res = resume(root, { since: "7d" });
  const card = res.cards.find((c) => c.id === id);
  assert.ok(card);
  assert.match(JSON.stringify(card.since), /attention|pendingDesign|decisions/);
});

test("resume --ack moves the window; recall text lists held cards", (t) => {
  const root = repo(t);
  rotateSessionStart(root, { startedAt: "2020-01-01T00:00:00.000Z" });
  rotateSessionStart(root, { startedAt: "2020-01-02T00:00:00.000Z" });
  assert.equal(defaultResumeSince(root), "2020-01-01T00:00:00.000Z");
  const ackAt = new Date("2026-01-01T00:00:00.000Z");
  resume(root, { ack: true, now: ackAt });
  assert.equal(defaultResumeSince(root), ackAt.toISOString());
  createItem(root, { id: "login", title: "Login social", summary: "Entrar com Google" });
  cli(root, "set", "login", "--hold", "esperando o layout", "--resume-when", "layout aprovado", "--user-said", "segura o login");
  assert.match(cli(root, "recall", "login"), /On hold \(same subject\):\n  - login — esperando o layout · resume when layout aprovado/);
});


test("resume: the rework request comes in full from the card Log; the closed round is not an adjustment", (t) => {
  const root = repo(t);
  createItem(root, { id: "c", title: "C", summary: "S" });
  const file = path.join(kondoPaths(root).cards, "c", "c.md");
  const now = new Date();
  const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  const long = "o rótulo ainda corta no celular e o botão some no tema escuro quando a tarefa termina";
  fs.appendFileSync(file, `- ${day}: review -> building by=user via=chat "x" — ${long}; rework 1 started (previous delivery: refs/rework-1/)\n- ${day}: building -> review by=agent via=cli — ok; rework 1 closed: 2 decision(s), 1 task(s), 3 test(s)\n`);
  const card = resume(root, { since: "48h" }).cards.find((c) => c.id === "c");
  assert.deepEqual(card.since.adjustments.filter((a) => a.kind === "rework").map((a) => a.text), [long]);
});
