// kondo 2.0 fase 6: fixes from the phase-6 code review and the board's visual validation.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import {
  initKondo,
  createItem,
  readItem,
  addNote,
  planItem,
  readPlan,
  readDesign,
  moveItem,
  checkDrift,
  captureMemory,
  linkItems,
  shapeItem,
  docState,
  cardAlert,
  collectMemoryIds,
  strictFailures,
  evaluateTransition,
} from "./core.mjs";
import { runCli } from "./kondo.mjs";
import { buildUiPayload, renderBoardHtml } from "./ui.mjs";
import { createRequestHandler } from "./server.mjs";
import { Readable } from "node:stream";
import crypto from "node:crypto";

function seed() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo6-test-"));
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "README.md"), "# Test Repo\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  initKondo(dir);
  return { dir, sha };
}

const SAID = "ok, pode seguir";
const PLAN = "## Goal\nShip it.\n\n## Approach\nThe simple way.\n\n## Tasks\n- [ ] Build it\n\n## Tests\n- [ ] It works";
const PLAN_PROVEN = "## Goal\nShip it.\n\n## Approach\nThe simple way.\n\n## Tasks\n\n## Tests\n- [x] It works — evidence: node --test → 1 pass";
const codesOf = (list, id) => list.filter((w) => w.item === id).map((w) => w.code);

function makeReady(dir, id) {
  createItem(dir, { id, title: id, summary: "S", status: "shaping", userSaid: SAID });
  shapeItem(dir, { id, text: "Shape." });
  planItem(dir, { id, text: PLAN });
  return moveItem(dir, { id, to: "ready" });
}

function makeBuilding(dir, id) {
  makeReady(dir, id);
  moveItem(dir, { id, to: "building", force: true, why: "test setup" });
  planItem(dir, { id, text: PLAN_PROVEN });
}

// A Design rewritten in building: the card waits for the user's choice.
function makeDesignChanged(dir, id) {
  makeBuilding(dir, id);
  shapeItem(dir, { id, text: "Um desenho novo." });
  addNote(dir, { id, note: "checked" });
}

test("6 fix A1: building -> review refuses malformed Plan lines, a Plan without tests and a skip without a reason", () => {
  const { dir, sha } = seed();
  makeBuilding(dir, "a");
  addNote(dir, { id: "a", note: "checked" });
  const problems = (plan) => {
    planItem(dir, { id: "a", text: plan });
    return evaluateTransition(dir, readItem(dir, "a"), "review", { ref: `commit:${sha}` }).problems.join(" ");
  };
  const tests = "## Tests\n- [x] It works — evidence: node --test → 1 pass";
  assert.match(problems(`## Goal\nG.\n\n## Tasks\n- [x] done\n- loose line\n\n${tests}`), /Plan has 1 malformed line\(s\): Tasks: "- loose line" is not a "- \[ \] \.\.\." checkbox line/);
  assert.match(problems("## Goal\nG.\n\n## Tasks\n- [x] done"), /"a" Plan has no tests/, "no Tests section");
  assert.match(problems("## Goal\nG.\n\n## Tasks\n- [x] done\n\n## Tests\n"), /"a" Plan has no tests/, "an empty Tests section");
  const skipped = problems(`## Goal\nG.\n\n## Tasks\n- [x] ~~Migrate~~ — skipped\n\n${tests}`);
  assert.match(skipped, /skipped without a reason/, "\"— skipped\" without the colon is a skip without a reason");
  assert.match(problems(`## Goal\nG.\n\n## Tasks\n- [x] ~~Migrate~~ — skipped:\n\n${tests}`), /malformed line\(s\): Tasks: "Migrate" is skipped without a reason/);
  assert.throws(() => moveItem(dir, { id: "a", to: "review", ref: `commit:${sha}` }), /skipped without a reason/);
  assert.equal(problems(`## Goal\nG.\n\n## Tasks\n- [x] ~~Migrate~~ — skipped: nobody uses it\n\n${tests}`), "");
  assert.equal(moveItem(dir, { id: "a", to: "review", ref: `commit:${sha}` }).to, "review");
});

test("6 fix A2: with the Design rewritten under the work, any archive is the user's choice", () => {
  const { dir } = seed();
  makeDesignChanged(dir, "a");
  assert.throws(() => moveItem(dir, { id: "a", to: "archived", note: "não serve mais" }), /The Design of "a" changed during building; archiving it is the user's decision/);
  assert.equal(readItem(dir, "a").status, "building", "a refused move writes nothing");
  const moved = moveItem(dir, { id: "a", to: "archived", note: "não serve mais", userSaid: "arquiva" });
  assert.deepEqual([moved.to, moved.by, readItem(dir, "a").designOutdated], ["archived", "user", ""]);
  // Without a pending choice, archiving with a reason stays the agent's.
  makeBuilding(dir, "b");
  assert.equal(moveItem(dir, { id: "b", to: "archived", note: "duplicado" }).by, "agent");
});

test("6 fix A3: plan, design, refs and merged are reserved ids", () => {
  const { dir } = seed();
  for (const id of ["plan", "design", "refs", "merged"]) {
    assert.throws(() => createItem(dir, { id, title: "T", summary: "S" }), new RegExp(`"${id}" is reserved`));
    assert.throws(() => runCli(["new", id, "--title", "T", "--summary", "S", "--repo", dir]), /is reserved/);
  }
  assert.equal(createItem(dir, { id: "plans", title: "T", summary: "S" }).id, "plans", "only the exact names");
  assert.equal(fs.existsSync(path.join(dir, ".kondo", "cards", "plan")), false);
});

test("6 fix A4: rewriting the Design is an event (seq + 1, the Plan becomes outdated); --mark does not bump", () => {
  const { dir } = seed();
  createItem(dir, { id: "a", title: "A", summary: "S", status: "shaping", userSaid: SAID });
  assert.equal(shapeItem(dir, { id: "a", text: "Primeira." }).design_seq, 1);
  planItem(dir, { id: "a", text: PLAN });
  assert.equal(docState(dir, readItem(dir, "a")).plan.outdated, false);
  const r = shapeItem(dir, { id: "a", text: "Segunda, sem decisão nova." });
  assert.deepEqual([r.design_seq, readItem(dir, "a").seq, readDesign(dir, "a").seq], [2, 2, 2]);
  const state = docState(dir, readItem(dir, "a"));
  assert.deepEqual([state.design.outdated, state.plan.outdated], [false, true], "the Plan was written for the previous Design");
  assert.match(cardAlert(dir, readItem(dir, "a")).text, /Plan \(older than the Design\) → kondo plan a/);
  assert.throws(() => moveItem(dir, { id: "a", to: "ready" }), /plan_seq 1 < design_seq 2/);
  planItem(dir, { id: "a", text: PLAN });
  const marked = shapeItem(dir, { id: "a", mark: true, note: "still holds" });
  assert.deepEqual([marked.design_seq, readItem(dir, "a").seq], [2, 2], "--mark stamps the current seq");
  assert.equal(docState(dir, readItem(dir, "a")).plan.outdated, false);
  assert.equal(moveItem(dir, { id: "a", to: "ready" }).to, "ready");
});

test("6 fix A5: after the user delivers the implemented scope, check and check --strict stay quiet on its Design and Plan", () => {
  const { dir, sha } = seed();
  makeDesignChanged(dir, "a");
  assert.equal(docState(dir, readItem(dir, "a")).plan.outdated, true, "the rewrite outdated the Plan");
  moveItem(dir, { id: "a", to: "review", ref: `commit:${sha}`, userSaid: "entrega o que foi feito" });
  const quiet = () => {
    const res = checkDrift(dir);
    assert.deepEqual(codesOf(res.warnings, "a").filter((c) => ["plan_outdated", "design_outdated"].includes(c)), []);
    assert.deepEqual(strictFailures(dir, res).filter((w) => w.item === "a"), []);
    assert.equal(cardAlert(dir, readItem(dir, "a")).ok, true);
  };
  quiet();
  assert.equal(runCli(["check", "--strict", "--repo", dir]).code, 0);
  moveItem(dir, { id: "a", to: "done", userSaid: "aprovado" });
  quiet();
  // A card delivered the usual way is still checked.
  makeBuilding(dir, "b");
  shapeItem(dir, { id: "b", mark: true, note: "ok" });
  fs.writeFileSync(path.join(dir, ".kondo", "cards", "b", "plan.md"), fs.readFileSync(path.join(dir, ".kondo", "cards", "b", "plan.md"), "utf8").replace(/plan_seq: \d+/, "plan_seq: 0"));
  assert.ok(codesOf(checkDrift(dir).warnings, "b").includes("plan_outdated"));
});

test("6 fix A6: archiving as superseded confirms a pending follows link between the two cards", () => {
  const { dir } = seed();
  makeDesignChanged(dir, "a");
  createItem(dir, { id: "n", title: "N", summary: "O desenho novo" });
  assert.equal(linkItems(dir, { id: "n", type: "follows", other: "a", why: "continua a" }).state, "pending");
  const moved = moveItem(dir, { id: "a", to: "archived", supersededBy: "n", userSaid: "arquiva, segue no n" });
  assert.equal(moved.to, "archived");
  const n = readItem(dir, "n");
  assert.deepEqual([n.follows, n.linksPending], [["a"], []]);
  assert.match(n.log.at(-1), /link confirmed follows a by=user via=chat .*supersedes "a"/);
});

test("6 fix A7: --no-design-change cannot replace a decision that still outdates the Design", () => {
  const { dir } = seed();
  createItem(dir, { id: "a", title: "A", summary: "S", status: "shaping", userSaid: SAID });
  const before = captureMemory(dir, { id: "a", type: "decision", text: "Antes do Design", userSaid: SAID });
  shapeItem(dir, { id: "a", text: "Forma." });
  const after = captureMemory(dir, { id: "a", type: "decision", text: "Muda a forma", userSaid: SAID });
  assert.equal(docState(dir, readItem(dir, "a")).design.outdated, true);
  const bytes = fs.readFileSync(path.join(dir, ".kondo", "cards", "a", "a.md"), "utf8");
  assert.throws(
    () => captureMemory(dir, { id: "a", type: "decision", text: "Muda a forma (texto)", replaces: after.memoryId, noDesignChange: "wording", userSaid: SAID }),
    new RegExp(`\\^${after.memoryId} still outdates the Design of "a"`)
  );
  assert.equal(fs.readFileSync(path.join(dir, ".kondo", "cards", "a", "a.md"), "utf8"), bytes, "nothing written");
  assert.equal(docState(dir, readItem(dir, "a")).design.outdated, true);
  // Without --no-design-change it is a plain replacement (still outdating); a line older than the Design may be reworded.
  captureMemory(dir, { id: "a", type: "decision", text: "Muda a forma, corrigido", replaces: after.memoryId, userSaid: SAID });
  assert.equal(docState(dir, readItem(dir, "a")).design.outdated, true);
  const reworded = captureMemory(dir, { id: "a", type: "decision", text: "Antes, reescrito", replaces: before.memoryId, noDesignChange: "wording", userSaid: SAID });
  assert.equal(reworded.replaced, before.memoryId);
});

test("6 fix A8: importing a body regenerates taken ids followed by #sN, struck or not", () => {
  const { dir } = seed();
  createItem(dir, { id: "own", title: "O", summary: "S" });
  const taken = captureMemory(dir, { id: "own", type: "info", text: "Já existe" }).memoryId;
  const other = captureMemory(dir, { id: "own", type: "watch", text: "Outra" }).memoryId;
  const body = [
    "## Notes",
    `- ~~2026-12-01: [info] Velha. (agent, cli) ^${taken} #s1~~ → ^efgh`,
    "- 2026-12-01: [info] Nova. (agent, cli) ^efgh",
    `- 2026-12-01: [info] Mesclada. (agent, cli) ^${other} #s2`,
  ].join("\n");
  createItem(dir, { id: "imp", title: "I", summary: "S", body });
  const imp = readItem(dir, "imp");
  const all = [...readItem(dir, "own").memory, ...imp.memory].map((e) => e.id);
  assert.equal(new Set(all).size, all.length, `ids unique: ${all.join(",")}`);
  assert.ok(!imp.memory.some((e) => [taken, other].includes(e.id)));
  assert.deepEqual(imp.memory.map((e) => e.seq), [1, 0, 2], "the seq tokens stay");
  assert.equal(imp.memory[0].replacedBy, "efgh");
  assert.equal(collectMemoryIds(dir).size, 5);
});

test("6 fix B1: while the user chooses, the alert does not ask to rewrite the Plan", () => {
  const { dir } = seed();
  makeDesignChanged(dir, "a");
  assert.equal(docState(dir, readItem(dir, "a")).plan.outdated, true);
  const alert = cardAlert(dir, readItem(dir, "a"));
  assert.deepEqual(alert.parts.map((p) => p.code), ["design_changed"]);
  assert.doesNotMatch(alert.text, /kondo plan a(?! --sync --user-said)/, "only the absorb choice, which needs the user, mentions the Plan");
  assert.ok(!codesOf(checkDrift(dir).warnings, "a").includes("plan_outdated"));
  assert.ok(codesOf(checkDrift(dir).warnings, "a").includes("design_outdated"), "the choice itself is still reported");
});

test("6 fix B2: no_next_step does not fire while the Plan has an open task", () => {
  const { dir } = seed();
  makeReady(dir, "a");
  moveItem(dir, { id: "a", to: "building", force: true, why: "test" });
  assert.equal(readItem(dir, "a").next, "");
  assert.ok(!codesOf(checkDrift(dir).warnings, "a").includes("no_next_step"), "the open task is the next step");
  planItem(dir, { id: "a", text: PLAN_PROVEN });
  assert.ok(codesOf(checkDrift(dir).warnings, "a").includes("no_next_step"), "no open task and no --next");
});

// The board script in a VM with a minimal DOM (the same harness idea as kondo.test.mjs).
function runBoard(html) {
  const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
  const els = {};
  const makeEl = (id = "") => ({
    id, value: "", checked: false, textContent: "", innerHTML: "", hidden: false, dataset: {}, open: false,
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener() {}, setAttribute() {}, showModal() { this.open = true; }, close() { this.open = false; },
    appendChild() {}, remove() {}, querySelector() { return null; }, querySelectorAll() { return []; }, focus() {},
  });
  const storage = { getItem() { return null; }, setItem() {} };
  const ctx = vm.createContext({
    window: { localStorage: storage, matchMedia() { return { matches: false }; }, addEventListener() {} },
    location: { hash: "", pathname: "/", search: "" },
    history: { replaceState() {} },
    document: {
      documentElement: { dataset: {} }, body: { classList: { add() {}, remove() {} } }, activeElement: null,
      getElementById(id) { return (els[id] ||= makeEl(id)); }, createElement(tag) { return makeEl(tag); },
      querySelector() { return null; }, querySelectorAll() { return []; }, addEventListener() {},
    },
    navigator: {}, setTimeout() {}, console,
  });
  vm.runInContext(script, ctx);
  return { els, ctx };
}

test("6 fix B1/B2/B5 + polish: the board names the outdated document, points to the choice, and labels the Plan's next task", () => {
  const { dir } = seed();
  makeDesignChanged(dir, "dc");
  createItem(dir, { id: "nx", title: "Continuação", summary: "O desenho novo" });
  linkItems(dir, { id: "nx", type: "follows", other: "dc", why: "continua" });
  makeReady(dir, "po");
  captureMemory(dir, { id: "po", type: "decision", text: "Mais uma", userSaid: SAID });
  shapeItem(dir, { id: "po", mark: true, note: "ainda vale" }); // stays ready; the Plan is older than the Design
  makeReady(dir, "bt");
  moveItem(dir, { id: "bt", to: "building", force: true, why: "test" });

  const p = buildUiPayload(dir);
  const by = Object.fromEntries(p.items.map((i) => [i.id, i]));
  assert.deepEqual([by.dc.plan.outdated, by.dc.plan.frozen], [true, true]);
  const run = runBoard(renderBoardHtml(p));
  const view = run.els.view.innerHTML;
  const card = (id) => view.match(new RegExp(`<button type="button" class="kcard[^"]*"[^>]*data-open="${id}"[\\s\\S]*?</button>`))[0];
  assert.match(card("po"), /class="abadge"[^>]*>Plan outdated</, "B5: the badge names the document");
  assert.doesNotMatch(card("po"), /Not buildable/, "B5: the lead does not repeat the badge");
  assert.match(card("dc"), /class="abadge"[^>]*>Design changed</);
  assert.match(card("bt"), /<b>Next task<\/b> Build it/);

  vm.runInContext('openCard("dc");', run.ctx);
  let sheet = run.els.sheet.innerHTML;
  const strip = sheet.match(/<div class="alertstrip"[\s\S]*?<\/div><\/div>/)[0];
  assert.match(strip, /<b>Design changed<\/b> · your choice below/);
  assert.match(strip, /data-act="goto-doc" data-v="choice"/, "B1: the strip anchors to the choice");
  assert.doesNotMatch(strip, /cprompt/, "the Copy prompt lives in the Design/Plan block");
  assert.doesNotMatch(sheet, /Plan outdated|Atualize o Plan/, "B1: no Plan alert nor prompt while the user chooses");
  assert.match(sheet, /id="dchoice"/);
  assert.match(sheet, /kondo move dc archived --superseded-by nx --user-said/, "the follow-up is prefilled");
  assert.match(sheet, /data-open="nx"/, "the follow-up is shown");
  assert.match(sheet, /<h2 id="dtitle" tabindex="-1">/);

  vm.runInContext('openCard("po");', run.ctx);
  sheet = run.els.sheet.innerHTML;
  assert.match(sheet, /<b>Plan outdated<\/b> · written for an earlier Design/);
  assert.doesNotMatch(sheet, /design_seq/, "no design_seq jargon");
  assert.match(sheet, /Not yet: the Plan is older than the Design\nSee “Start when” below\./, "the disabled button points to the exit checklist");
  assert.match(sheet, /<h3>Start when<\/h3><span class="">1 missing<\/span>/);

  vm.runInContext('openCard("bt");', run.ctx);
  sheet = run.els.sheet.innerHTML;
  assert.match(sheet, /<h3>Now<\/h3><p class="big">Build it<\/p>/, "B2: Now is the Plan's next task");
  assert.match(sheet, /The first open task in the Plan\./, "B2: labelled as coming from the Plan");
  assert.doesNotMatch(sheet, /building without a next step/, "B2: no check strip");
  assert.match(sheet, /class="pbar"[^>]*data-tip="to do: 1/, "the tasks bar explains its colours");
});

// --- cross review (second round) ---------------------------------------------------------------------

test("6 review #1: any non-checkbox line in Tasks/Tests is malformed and blocks review; \"— skipped :\" has no reason", () => {
  const { dir, sha } = seed();
  makeBuilding(dir, "a");
  addNote(dir, { id: "a", note: "checked" });
  const problems = (plan) => {
    planItem(dir, { id: "a", text: plan });
    return evaluateTransition(dir, readItem(dir, "a"), "review", { ref: `commit:${sha}` }).problems.join(" ");
  };
  const ok = "- [x] It works — evidence: node --test → 1 pass";
  assert.match(problems(`## Goal\nG.\n\n## Tasks\n- [x] done\n\n## Tests\n${ok}\n1. Executar teste de integração`), /malformed line\(s\): Tests: "1\. Executar teste de integração" is not a "- \[ \] \.\.\." checkbox line/);
  assert.match(problems(`## Goal\nG.\n\n## Tasks\n- [x] done\nUma frase solta\n\n## Tests\n${ok}`), /Tasks: "Uma frase solta" is not/);
  assert.match(problems(`## Goal\nG.\n\n## Tasks\n- [x] ~~Migrar~~ — skipped :\n\n## Tests\n${ok}`), /skipped without a reason/);
  assert.equal(problems(`## Goal\nG.\n\n## Tasks\n- [x] done\n  detalhe indentado da task\n\n### Sub\n\n## Tests\n${ok}`), "", "indented details, headings and blank lines are allowed");
});

test("6 review #2/#3: the delivered scope is recorded in the frontmatter, not read from the note; lines up to it are exempt", () => {
  const { dir, sha } = seed();
  // A free note that says the words does not freeze anything.
  makeBuilding(dir, "n");
  shapeItem(dir, { id: "n", mark: true, note: "ok" });
  moveItem(dir, { id: "n", to: "review", ref: `commit:${sha}`, note: "delivers the implemented scope (fake)" });
  assert.equal(readItem(dir, "n").deliveredScope, 0);
  fs.writeFileSync(path.join(dir, ".kondo", "cards", "n", "plan.md"), fs.readFileSync(path.join(dir, ".kondo", "cards", "n", "plan.md"), "utf8").replace(/plan_seq: \d+/, "plan_seq: 0"));
  assert.ok(codesOf(checkDrift(dir).warnings, "n").includes("plan_outdated"), "free text never freezes the Plan");

  makeDesignChanged(dir, "a");
  const seqAtDelivery = readItem(dir, "a").seq;
  moveItem(dir, { id: "a", to: "review", ref: `commit:${sha}`, userSaid: "entrega o que foi feito" });
  const cardFile = path.join(dir, ".kondo", "cards", "a", "a.md");
  assert.match(fs.readFileSync(cardFile, "utf8"), new RegExp(`^delivered_scope: ${seqAtDelivery}$`, "m"));
  // A Design stamped before the delivery point: its older decisions are part of the delivery.
  captureMemory(dir, { id: "a", type: "decision", text: "Decidido antes", userSaid: SAID }); // seq N+1: after
  assert.ok(codesOf(checkDrift(dir).warnings, "a").includes("design_outdated"), "a decision after the delivery is the normal flow");
  const designFile = path.join(dir, ".kondo", "cards", "a", "design.md");
  // Rewind: drop the later decision's effect by checking a decision at or below the recorded seq.
  const body = fs.readFileSync(cardFile, "utf8").replace(new RegExp(`#s${seqAtDelivery + 1}$`, "m"), `#s${seqAtDelivery}`).replace(/^seq: \d+$/m, `seq: ${seqAtDelivery}`);
  fs.writeFileSync(cardFile, body);
  fs.writeFileSync(designFile, fs.readFileSync(designFile, "utf8").replace(/design_seq: \d+/, "design_seq: 0"));
  const res = checkDrift(dir);
  assert.deepEqual(codesOf(res.warnings, "a").filter((c) => ["plan_outdated", "design_outdated"].includes(c)), [], "everything up to delivered_scope is the delivery");
  // (the rewind by hand is itself caught by the write witness, f7 #2; only the doc warnings matter here)
  assert.deepEqual(strictFailures(dir, res).filter((w) => w.item === "a" && w.code !== "edited_outside_cli"), []);
  // Back to building clears it: the normal flow again.
  moveItem(dir, { id: "a", to: "building", note: "faltou algo" });
  assert.equal(readItem(dir, "a").deliveredScope, 0);
  assert.doesNotMatch(fs.readFileSync(cardFile, "utf8"), /delivered_scope/);
  assert.ok(codesOf(checkDrift(dir).warnings, "a").includes("design_outdated"));
});

test("6 review #4: import regenerates the line's own trailing id, not an ^id cited in the text", () => {
  const { dir } = seed();
  createItem(dir, { id: "own", title: "O", summary: "S" });
  const taken = captureMemory(dir, { id: "own", type: "info", text: "Já existe" }).memoryId;
  const body = ["## Notes", `- ~~2026-12-01: [info] Ver ^zzzz antes. (agent, cli) ^${taken} #s1~~ → ^efgh`, "- 2026-12-01: [info] Nova. (agent, cli) ^efgh"].join("\n");
  createItem(dir, { id: "imp", title: "I", summary: "S", body });
  const line = readItem(dir, "imp").memory[0];
  assert.match(line.raw, /Ver \^zzzz antes\./, "the cited id stays");
  assert.notEqual(line.id, taken);
  assert.equal(line.replacedBy, "efgh");
});

test("6 review #5/#6/#7: Move to review mirrors the gate; Ready asks for the Design first; no duplicate in the header", () => {
  const { dir } = seed();
  makeBuilding(dir, "nt");
  planItem(dir, { id: "nt", text: "## Goal\nG.\n\n## Tasks\n- [x] done\n\n## Tests\n1. Executar teste" });
  makeReady(dir, "po");
  captureMemory(dir, { id: "po", type: "decision", text: "Mais uma", userSaid: SAID });
  shapeItem(dir, { id: "po", mark: true, note: "ainda vale" });
  createItem(dir, { id: "sh", title: "Sh", summary: "S", status: "shaping", userSaid: SAID });
  shapeItem(dir, { id: "sh", text: "Forma." });
  captureMemory(dir, { id: "sh", type: "decision", text: "Muda", userSaid: SAID });

  const run = runBoard(renderBoardHtml(buildUiPayload(dir)));
  vm.runInContext('openCard("nt");', run.ctx);
  let sheet = run.els.sheet.innerHTML;
  assert.match(sheet, /Not yet: [^"]*no test in the Plan · 1 malformed line in the Plan/);
  // 2.2: the primary is the check (Check for review); the blockers stay in its tip.
  assert.match(sheet, /Not yet: [^"]*no test in the Plan · 1 malformed line in the Plan[^"]*"><button type="button" class="btn primary big" disabled>Check for review</, "the button carries the blockers");
  vm.runInContext('openCard("po");', run.ctx);
  sheet = run.els.sheet.innerHTML;
  assert.match(sheet, /<span class="statepill">Not buildable yet<\/span>/, "the strip names the Plan; the header does not repeat it");
  vm.runInContext('openCard("sh");', run.ctx);
  sheet = run.els.sheet.innerHTML;
  assert.match(sheet, /Plan written with a Goal and a task <span class="sm">· after the Design: <code>kondo shape sh/);
  assert.doesNotMatch(sheet, /in chat: <code>kondo plan sh/);
});

// --- cross review (third round) ----------------------------------------------------------------------

test("6 review r3 #1: repeated Tasks/Tests sections are merged and flagged; continuation lines only under an item", () => {
  const { dir, sha } = seed();
  makeBuilding(dir, "a");
  addNote(dir, { id: "a", note: "checked" });
  const planFile = path.join(dir, ".kondo", "cards", "a", "plan.md");
  const write = (body) => fs.writeFileSync(planFile, `---\ncard: a\nupdated: 2026-12-12\nplan_seq: 1\n---\n\n${body}\n`);
  const ok = "- [x] It works — evidence: node --test → 1 pass";
  write(`## Goal\nG.\n\n## Tasks\n- [x] first\n\n## Tests\n${ok}\n\n## Tasks\n- [ ] hidden second`);
  const plan = readPlan(dir, "a");
  assert.deepEqual(plan.tasks.map((t) => t.text), ["first", "hidden second"], "the second section is read");
  assert.ok(plan.issues.some((i) => /"## Tasks" appears more than once/.test(i.message)));
  const gate = () => evaluateTransition(dir, readItem(dir, "a"), "review", { ref: `commit:${sha}` }).problems.join(" ");
  assert.match(gate(), /1 task\(s\) still open \(hidden second\)/);
  assert.match(gate(), /appears more than once/);
  // A step write keeps a single section.
  runCli(["step", "a", "--done", "2", "--repo", dir]);
  assert.equal(fs.readFileSync(planFile, "utf8").match(/^## Tasks$/gm).length, 1);
  // Continuations: indented 2+ under an item, not a list marker.
  write(`## Goal\nG.\n\n## Tasks\n- [x] done\n  detalhe da task\n    mais detalhe\n\n## Tests\n${ok}`);
  assert.deepEqual(readPlan(dir, "a").issues, []);
  for (const bad of ["  - sub sem checkbox", "  1. numerado", "+ [ ] mais", "\n  solto depois de linha em branco"]) {
    write(`## Goal\nG.\n\n## Tasks\n- [x] done\n${bad}\n\n## Tests\n${ok}`);
    assert.ok(readPlan(dir, "a").issues.some((i) => i.code === "malformed_plan"), JSON.stringify(bad));
  }
});

test("6 review r3 #2: id regeneration tolerates a space before the closing ~~", () => {
  const { dir } = seed();
  createItem(dir, { id: "own", title: "O", summary: "S" });
  const taken = captureMemory(dir, { id: "own", type: "info", text: "Já existe" }).memoryId;
  const body = ["## Notes", `- ~~2026-12-01: [info] Ver ^zzzz. (agent, cli) ^${taken} #s1 ~~ → ^efgh`, "- 2026-12-01: [info] Nova. (agent, cli) ^efgh"].join("\n");
  createItem(dir, { id: "imp", title: "I", summary: "S", body });
  const [old] = readItem(dir, "imp").memory;
  assert.notEqual(old.id, taken);
  assert.deepEqual([old.struck, old.replacedBy, old.seq], [true, "efgh", 1]);
  assert.match(old.raw, /Ver \^zzzz\./);
  const all = [...readItem(dir, "own").memory, ...readItem(dir, "imp").memory].map((e) => e.id);
  assert.equal(new Set(all).size, all.length);
});

async function callApi(dir, url, body) {
  const csrfToken = crypto.randomBytes(32).toString("hex");
  const handle = createRequestHandler(dir, { csrfToken, port: 4173 });
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = "POST";
  req.url = url;
  req.headers = { host: "127.0.0.1:4173", origin: "http://127.0.0.1:4173", "content-type": "application/json", "x-kondo-token": csrfToken };
  const res = { statusCode: 0, headers: {}, body: Buffer.alloc(0), headersSent: false, writeHead(st, h = {}) { this.statusCode = st; this.headersSent = true; Object.assign(this.headers, h); }, end(c) { if (c) this.body = Buffer.from(c); } };
  await handle(req, res);
  return { status: res.statusCode, json: JSON.parse(res.body.toString("utf8") || "{}") };
}

test("6 review r3 #3/#4: a delivery with skips is atomic (core, CLI and the board's route)", async () => {
  const { dir, sha } = seed();
  makeReady(dir, "a");
  moveItem(dir, { id: "a", to: "building", force: true, why: "t" });
  planItem(dir, { id: "a", text: "## Goal\nG.\n\n## Tasks\n- [x] feito\n- [ ] sobra\n- [ ] outra\n\n## Tests\n- [x] ok — evidence: node --test → 1 pass" });
  addNote(dir, { id: "a", note: "checked" });
  const planFile = path.join(dir, ".kondo", "cards", "a", "plan.md");
  const before = fs.readFileSync(planFile, "utf8");
  // The gate refuses (bad ref): nothing is written, not even the skips.
  assert.throws(() => moveItem(dir, { id: "a", to: "review", ref: "commit:deadbeef", skips: [{ task: "2", why: "não precisa" }, { task: "3", why: "não precisa" }] }), /commit/i);
  assert.equal(fs.readFileSync(planFile, "utf8"), before);
  // One skip short: the gate sees the simulated Plan and refuses; nothing written.
  assert.throws(() => moveItem(dir, { id: "a", to: "review", ref: `commit:${sha}`, skips: [{ task: "2", why: "não precisa" }] }), /1 task\(s\) still open \(outra\)/);
  assert.equal(fs.readFileSync(planFile, "utf8"), before);
  assert.throws(() => moveItem(dir, { id: "a", to: "review", ref: `commit:${sha}`, skips: [{ task: "2", why: "" }, { task: "3", why: "x" }] }), /needs --why/);
  assert.throws(() => moveItem(dir, { id: "a", to: "ready", skips: [{ task: "2", why: "x" }] }), /goes with move <id> review/);
  // Board route: one request, the skips and the move together.
  const r = await callApi(dir, "/api/items/a/move", { to: "review", ref: `commit:${sha}`, note: "ok", skips: [{ task: "2", why: "não precisa" }, { task: "3", why: "não precisa" }] });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.equal(readItem(dir, "a").status, "review");
  assert.deepEqual(readPlan(dir, "a").tasks.map((t) => [t.text, Boolean(t.skipped), t.why || ""]), [["feito", false, ""], ["sobra", true, "não precisa"], ["outra", true, "não precisa"]]);
  // CLI: --skip <n> (repeatable) --why.
  makeReady(dir, "b");
  moveItem(dir, { id: "b", to: "building", force: true, why: "t" });
  planItem(dir, { id: "b", text: "## Goal\nG.\n\n## Tasks\n- [ ] um\n- [ ] dois\n\n## Tests\n- [x] ok — evidence: node --test → 1 pass" });
  const out = runCli(["move", "b", "review", "--ref", `commit:${sha}`, "--note", "ok", "--skip", "1", "--skip", "2", "--why", "fora do escopo", "--repo", dir]).out;
  assert.match(out, /b: building -> review/);
  assert.ok(readPlan(dir, "b").tasks.every((t) => t.skipped && t.why === "fora do escopo"));
  assert.match(runCli(["step", "b", "--undo", "1", "--repo", dir]).out, /^b: 1\/2 tasks done$/, "step still takes a single --undo");
});

// --- cross review (fourth round) ---------------------------------------------------------------------

test("6 review r4: a delivery with skips keeps the Plan's diagnostics, checks each task's text, and can be retried", async () => {
  const { dir, sha } = seed();
  makeReady(dir, "a");
  moveItem(dir, { id: "a", to: "building", force: true, why: "t" });
  addNote(dir, { id: "a", note: "checked" });
  const planFile = path.join(dir, ".kondo", "cards", "a", "plan.md");
  const ok = "- [x] ok — evidence: node --test → 1 pass";
  // #1: a duplicated section in the file is refused, even though the skipped copy would merge it.
  fs.writeFileSync(planFile, `---\ncard: a\nupdated: 2026-12-12\nplan_seq: 1\n---\n\n## Goal\nG.\n\n## Tasks\n- [ ] um\n\n## Tests\n${ok}\n\n## Tasks\n- [ ] dois\n`);
  const dup = fs.readFileSync(planFile, "utf8");
  assert.throws(() => moveItem(dir, { id: "a", to: "review", ref: `commit:${sha}`, skips: [{ task: "1", why: "x" }, { task: "2", why: "x" }] }), /malformed line\(s\): "## Tasks" appears more than once/);
  assert.equal(fs.readFileSync(planFile, "utf8"), dup, "nothing written");

  planItem(dir, { id: "a", text: `## Goal\nG.\n\n## Tasks\n- [x] feito\n- [ ] sobra\n\n## Tests\n${ok}` });
  const before = fs.readFileSync(planFile, "utf8");
  // #2: the board names the task by index and text; a changed Plan is refused, nothing written.
  const r = await callApi(dir, "/api/items/a/move", { to: "review", ref: `commit:${sha}`, note: "ok", skips: [{ task: "2", text: "outra coisa", why: "não precisa" }] });
  assert.equal(r.status, 422, JSON.stringify(r.json));
  assert.match(r.json.error, /Task 2 of "a" is now "sobra", not "outra coisa": the Plan changed/);
  assert.deepEqual([fs.readFileSync(planFile, "utf8"), readItem(dir, "a").status], [before, "building"]);
  // #3: a crash after the Plan write (simulated: the skip is there, the card is still in building) is retried.
  runCli(["step", "a", "--skip", "2", "--why", "não precisa", "--repo", dir]);
  assert.throws(() => moveItem(dir, { id: "a", to: "review", ref: `commit:${sha}`, skips: [{ task: "2", text: "sobra", why: "outro motivo" }] }), /already skipped \(— skipped: não precisa\)/);
  const retried = await callApi(dir, "/api/items/a/move", { to: "review", ref: `commit:${sha}`, note: "ok", skips: [{ task: "2", text: "sobra", why: "não precisa" }] });
  assert.equal(retried.status, 200, JSON.stringify(retried.json));
  assert.equal(readItem(dir, "a").status, "review");
  assert.equal(readPlan(dir, "a").tasks[1].why, "não precisa");
});
