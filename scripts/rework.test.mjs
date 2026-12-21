import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  captureMemory, cardPaths, createItem, docState, initKondo, moveItem, planItem,
  readItem, readPlan, shapeItem, undeliveredDecisions, updateStep, updateTest,
} from "./core.mjs";
import { runCli } from "./kondo.mjs";

const id = "reader";
const start = { id, to: "building", rework: true, note: "Correct focus" };
const deliver = { id, to: "review", ref: "PR#54", note: "Keyboard checked" };
function seed(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-rework-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  initKondo(repo);
  createItem(repo, { id, title: id, summary: "Keyboard access", status: "shaping", userSaid: "yes" });
  captureMemory(repo, { id, type: "decision", text: "Keep keyboard access", userSaid: "Yes" });
  shapeItem(repo, { id, text: "Tab across controls." });
  planItem(repo, { id, text: "## Goal\nRead.\n\n## Approach\nUse native controls.\n\n## Tasks\n- [ ] Build\n\n## Tests\n- [ ] Keyboard\n  Check focus.\n- [ ] Open" });
  moveItem(repo, { id, to: "ready" });
  moveItem(repo, { id, to: "building" });
  updateStep(repo, { id, done: 1 });
  for (const pass of [1, 2]) updateTest(repo, { id, pass, evidence: "test → old" });
  moveItem(repo, { ...deliver, ref: "PR#53" });
  return repo;
}

test("rework archives the reviewed files, moves done tasks to Previous rounds and marks tests stale", (t) => {
  const repo = seed(t);
  const cp = cardPaths(repo, id);
  const files = [cp.card, cp.plan, cp.design];
  const old = files.map((file) => fs.readFileSync(file));
  const item = moveItem(repo, start).item;
  assert.equal(item.rework, 1);
  assert.equal(item.inRework, true);
  assert.equal(item.delivery, "");
  assert.equal(item.next, start.note);
  assert.deepEqual(item.progress, { done: 0, total: 0 });
  assert.match(item.log.at(-1), /refs\/rework-1\//);
  files.forEach((file, i) => assert.deepEqual(fs.readFileSync(path.join(cp.refs, "rework-1", path.basename(file))), old[i]));
  const plan = readPlan(repo, id);
  assert.match(plan.body, /### Round 1/);
  assert.match(plan.body, /\[x\] Build/);
  assert.match(plan.body, /stale \(round 1\).*test → old/);
  assert.deepEqual(plan.tests.map((x) => [x.text, x.done, Boolean(x.stale)]), [["Keyboard", false, true], ["Open", false, true]]);
  assert.throws(() => moveItem(repo, deliver), /stale test/);
  updateStep(repo, { id, add: "Correct focus" });
  updateStep(repo, { id, done: 1 });
  updateTest(repo, { id, pass: 1, evidence: "test → new" });
  updateTest(repo, { id, keep: 2, why: "not affected by this round" });
  const closed = moveItem(repo, deliver).item;
  assert.equal(closed.status, "review");
  assert.equal(closed.progress.done, 1);
});

test("rework keeps task progress on sync, counts decisions since opening and closes on delivery", (t) => {
  const repo = seed(t);
  const cli = (...args) => runCli([...args, "--repo", repo]);
  assert.equal(cli("move", id, "building", "--rework", "--note", start.note).code, 0);
  captureMemory(repo, { id, type: "decision", text: "Correct keyboard trap", userSaid: "fix this" });
  assert.throws(() => planItem(repo, { id, sync: true }), /Update the Design/);
  const shape = shapeItem(repo, { id, text: "Esc returns focus." });
  assert.equal(shape.designOutdated, "");
  assert.equal(docState(repo, readItem(repo, id)).plan.outdated, true);
  updateStep(repo, { id, add: "Focus" });
  updateStep(repo, { id, done: 1 });
  for (const pass of [1, 2]) updateTest(repo, { id, pass, evidence: "test → new" });
  assert.throws(() => moveItem(repo, { ...deliver, userSaid: "yes" }), /--sync/);
  const before = readPlan(repo, id);
  assert.equal(cli("plan", id, "--sync").code, 0);
  const after = readPlan(repo, id);
  assert.equal(after.seq, shape.design_seq);
  assert.equal(after.body, before.body);
  assert.throws(() => moveItem(repo, { ...deliver, ref: "" }), /fresh --ref/);
  assert.throws(() => moveItem(repo, { ...deliver, note: "" }), /--note/);
  const reviewed = moveItem(repo, deliver).item;
  assert.equal(reviewed.rework, 1);
  assert.equal(reviewed.inRework, false);
  assert.deepEqual(undeliveredDecisions(repo, reviewed), []);
  assert.match(reviewed.log.at(-1), /rework 1 closed: 1 decision.*1 task.*2 test/);
  assert.equal(moveItem(repo, start).item.rework, 2);
  const dir = cardPaths(repo, id).refs;
  assert.match(fs.readFileSync(path.join(dir, "rework-1", "plan.md"), "utf8"), /test → old/);
  assert.match(fs.readFileSync(path.join(dir, "rework-2", "plan.md"), "utf8"), /test → new/);
});

test("refused moves leave the review intact and existing snapshots are never replaced", (t) => {
  const repo = seed(t);
  const cp = cardPaths(repo, id);
  const before = readPlan(repo, id);
  assert.throws(() => moveItem(repo, { ...start, note: "" }), /needs --note/);
  assert.throws(() => moveItem(repo, { ...start, to: "done", userSaid: "ok" }), /--rework/);
  assert.throws(() => planItem(repo, { id, sync: true }), /open rework/);
  fs.mkdirSync(path.join(cp.refs, "rework-1"), { recursive: true });
  assert.throws(() => moveItem(repo, start), /EEXIST/);
  assert.equal(readItem(repo, id).status, "review");
  assert.equal(readPlan(repo, id).text, before.text);
  const item = moveItem(repo, { ...start, rework: false }).item;
  assert.equal(item.inRework, false);
  assert.equal(item.rework, 0);
  assert.equal(shapeItem(repo, { id, text: "New scope." }).designOutdated, "building");
});

test("an existing scope decision cannot be bypassed and the round does not leak into an ordinary build", (t) => {
  const repo = seed(t);
  shapeItem(repo, { id, text: "Adjust navigation." });
  assert.throws(() => moveItem(repo, start), /--user-said/);
  moveItem(repo, { ...start, userSaid: "Same scope" });
  assert.equal(readItem(repo, id).designOutdated, "");
  updateStep(repo, { id, add: "Adjust" });
  planItem(repo, { id, sync: true });
  moveItem(repo, { id, to: "ready", note: "Pause" });
  const item = moveItem(repo, { id, to: "building" }).item;
  assert.equal(item.rework, 1);
  assert.equal(item.inRework, false);
  assert.equal(shapeItem(repo, { id, text: "Different scope." }).designOutdated, "building");
});

test("building absorbs Design changes with plan --sync --user-said", (t) => {
  const repo = seed(t);
  moveItem(repo, { id, to: "building", note: "More work" });
  shapeItem(repo, { id, text: "Adjusted scope." });
  assert.equal(readItem(repo, id).designOutdated, "building");
  assert.throws(() => planItem(repo, { id, sync: true }), /ask the user/);
  planItem(repo, { id, sync: true, userSaid: "Keep same card" });
  assert.equal(readItem(repo, id).designOutdated, "");
});

test("painel-modal-exploracao: five fixes on the same card through rework", (t) => {
  const card = "painel-modal-exploracao";
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-lab-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  initKondo(repo);
  createItem(repo, { id: card, title: card, summary: "Modal lab", status: "shaping", userSaid: "yes" });
  shapeItem(repo, { id: card, text: "Modal works." });
  planItem(repo, { id: card, text: "## Goal\nShip modal.\n\n## Tasks\n- [ ] Ship\n\n## Tests\n- [ ] Opens\n  Smoke\n- [ ] A11y" });
  moveItem(repo, { id: card, to: "ready" });
  moveItem(repo, { id: card, to: "building" });
  updateStep(repo, { id: card, done: 1 });
  updateTest(repo, { id: card, pass: 1, evidence: "npm test → pass" });
  updateTest(repo, { id: card, pass: 2, evidence: "axe → pass" });
  moveItem(repo, { id: card, to: "review", ref: "PR#99", note: "Checked modal" });
  moveItem(repo, { id: card, to: "building", rework: true, note: "Five UI fixes from review" });
  for (let i = 1; i <= 5; i += 1) {
    updateStep(repo, { id: card, add: `Fix ${i}` });
    updateStep(repo, { id: card, done: i });
  }
  updateTest(repo, { id: card, pass: 1, evidence: "npm test → pass" });
  updateTest(repo, { id: card, keep: 2, why: "not affected by this round" });
  const out = moveItem(repo, { id: card, to: "review", ref: "PR#100", note: "Rechecked" }).item;
  assert.equal(out.status, "review");
  assert.equal(out.id, card);
  assert.deepEqual(out.progress, { done: 5, total: 5 });
  assert.deepEqual(undeliveredDecisions(repo, out), []);
});


test("during a rework round the Plan cannot be rewritten (stale marks and Previous rounds stay)", (t) => {
  const repo = seed(t);
  moveItem(repo, start);
  const before = readPlan(repo, id).body;
  assert.throws(() => planItem(repo, { id, text: "## Goal\nRead.\n\n## Tasks\n- [x] Build\n\n## Tests\n- [x] Keyboard — evidence: test → old\n- [x] Open — evidence: test → old" }), /in rework 1: keep its Plan/);
  assert.equal(readPlan(repo, id).body, before);
  assert.throws(() => moveItem(repo, deliver), /stale test/);
});
