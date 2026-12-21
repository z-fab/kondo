import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createItem, shapeItem, planItem, moveItem, updateItemFields, updateStep, updateTest, readItem, readPlan, addOpenQuestion, initKondo, checkDrift, checkoutOverlay } from "./core.mjs";
import { runCli } from "./kondo.mjs";
import { buildUiPayload } from "./ui.mjs";
import { createRequestHandler } from "./server.mjs";
import { dodView, readDod, startCheck, recordDodRow, recordLibraryLint, recordJourney, decideFinding, setTryIt, inlineShots, personaWaiver, planTryIt, sameTree, deliveryMark, NO_PROJECT_WHY } from "./dod.mjs";
import { proposeRule } from "./project.mjs";
import { addComponent, libraryTokens } from "./library.mjs";
import { imageBudget } from "./refs.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIX = path.join(HERE, "fixtures", "dod");
const REPORT = path.join(FIX, "report.md");
const SHOT = path.join(FIX, "shot.png");
const SAID = "ok, pode seguir";

function git(dir, ...args) {
  return execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
}

function tempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-dod-"));
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  fs.writeFileSync(path.join(dir, "README.md"), "# Test\n");
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  return dir;
}

const cli = (dir, ...args) => runCli([...args, "--repo", dir]);

// approach: lines added to the Approach (the Personas line); tail: sections after Tests (## Try it).
function plan(approach = "", tail = "") {
  return `## Goal\nShip it.\n\n## Approach\nThe simple way.\n${approach}\n## Tasks\n- [ ] Build it\n\n## Tests\n- [ ] It works\n${tail}`;
}

// A ledger with a Project (kondo init) and a card in building with its task done and its test proven,
// committed: only the Definition of done stands between it and Review.
function setup({ planText = plan(), init = true } = {}) {
  const dir = tempRepo();
  if (init) runCli(["init", "--lang", "en", "--repo", dir]);
  else initKondo(dir);
  createItem(dir, { id: "lab", title: "Lab modal", summary: "Labs open full screen", status: "shaping", userSaid: SAID });
  shapeItem(dir, { id: "lab", text: "Shape." });
  planItem(dir, { id: "lab", text: planText });
  moveItem(dir, { id: "lab", to: "ready" });
  moveItem(dir, { id: "lab", to: "building" });
  fs.writeFileSync(path.join(dir, "app.js"), "export const lab = 1;\n");
  updateStep(dir, { id: "lab", done: "1" });
  updateTest(dir, { id: "lab", pass: "1", evidence: "node --test → 1 pass" });
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "lab");
  return { dir, sha: git(dir, "rev-parse", "--short", "HEAD") };
}

const deliver = (dir, sha, extra = {}) => moveItem(dir, { id: "lab", to: "review", ref: `commit:${sha}`, note: "checked", ...extra });
const row = (dir, name, state, extra = {}) => recordDodRow(dir, { id: "lab", row: name, state, evidence: `${name} checked`, ...extra });
const rowOf = (v, name) => v.rows.find((r) => r.row === name);
const openTasks = (dir) => readPlan(dir, "lab").tasks.filter((t) => !t.done).map((t) => t.text);
// Close the fix tasks the failures added (the 1.4 gate still wants every task closed).
const closeTasks = (dir) => readPlan(dir, "lab").tasks.forEach((t, i) => { if (!t.done) updateStep(dir, { id: "lab", done: String(i + 1) }); });

test("DoD Library lint uses the card's Building base even for work committed on main", (t) => {
  const { dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, "branch", "-M", "main");
  fs.writeFileSync(path.join(dir, "app.css"), ".new-widget {}\n:root { --widget-gap: 1rem; }\n");
  git(dir, "add", "app.css");
  git(dir, "commit", "-qm", "widget");
  assert.throws(() => recordLibraryLint(dir, "lab"), /Start the check first/);
  startCheck(dir, { id: "lab" });
  const failed = recordLibraryLint(dir, "lab", { evidence: ".new-widget" });
  assert.equal(failed.state, "fail");
  assert.equal(failed.taskAdded, true);
  assert.deepEqual(rowOf(failed.dod, "library").detail, [
    "app.css:1 new-class .new-widget",
    "app.css:2 new-token --widget-gap",
  ]);
  assert.match(openTasks(dir)[0], /new-class \.new-widget.*new-token --widget-gap/);
  libraryTokens(dir, { file: "app.css" });
  closeTasks(dir);
  startCheck(dir, { id: "lab" });
  const passed = recordLibraryLint(dir, "lab", { evidence: ".new-widget: matches an external widget contract" });
  assert.equal(passed.state, "pass");
  assert.deepEqual(rowOf(passed.dod, "library").detail, ["app.css:1 new-class .new-widget (similar: widget-gap) (justified)"]);
});

test("DoD Library lint requires a reason for each loose color and forbidden selector", (t) => {
  const { dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lib = path.join(dir, ".kondo", "library.md");
  fs.writeFileSync(lib, [
    "## Foundations",
    "- ink · color · active · app.css — --ink",
    "## Components",
    "- btn · component · active · app.css — Button",
    "  selector: .btn",
    "  never: .btn.hidden",
  ].join("\n"));
  fs.writeFileSync(path.join(dir, "app.css"), ".btn.hidden { color: #123; }\n");
  startCheck(dir, { id: "lab" });
  const failed = recordLibraryLint(dir, "lab", {
    evidence: "#123: required for the partner brand; .btn.hidden: hidden until the widget loads",
  });
  assert.equal(failed.state, "fail");
  assert.deepEqual(rowOf(failed.dod, "library").detail, [
    "app.css:1 never .btn.hidden",
    "app.css:1 loose-color #123",
  ]);
  assert.match(openTasks(dir)[0], /never \.btn\.hidden.*loose-color #123$/);
  closeTasks(dir);
  startCheck(dir, { id: "lab" });
  const passed = recordLibraryLint(dir, "lab", {
    evidence: "app.css:1 #123: required for the partner brand; app.css:1 .btn.hidden: hidden until the widget loads",
  });
  assert.equal(passed.state, "pass");
  fs.appendFileSync(lib, "\n  never: .btn.pending\n");
  assert.equal(rowOf(dodView(dir, "lab"), "library").state, "pending");
});

test("lint evidence requires an exact subject boundary and a reason with three non-space characters", (t) => {
  const { dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "app.css"), ".btn {}, .card {}\n.tile {}\n.badge {}\n");
  startCheck(dir, { id: "lab" });
  const failed = recordLibraryLint(dir, "lab", {
    evidence: ".btn:hover: overrides the host; .card: a b; .tile-extra: matches the host; .badgebecause it matches the host",
  });
  assert.equal(failed.state, "fail");
  assert.ok(rowOf(failed.dod, "library").detail.every((line) => !line.includes("(justified)")));
  closeTasks(dir);
  startCheck(dir, { id: "lab" });
  const passed = recordLibraryLint(dir, "lab", {
    evidence: ".btn : a b c\n.card — external component\napp.css:2 .tile because the host requires it\n.badge—external component",
  });
  assert.equal(passed.state, "pass");
});

test("lint evidence also accepts \"porque\" before the reason (2.4)", (t) => {
  const { dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "app.css"), ".btn {}\n.tile {}\n");
  startCheck(dir, { id: "lab" });
  const failed = recordLibraryLint(dir, "lab", { evidence: ".btn porqueX; .tile porque" });
  assert.equal(failed.state, "fail");
  closeTasks(dir);
  startCheck(dir, { id: "lab" });
  const passed = recordLibraryLint(dir, "lab", { evidence: ".btn porque o host exige; app.css:2 .tile porque vem do tema" });
  assert.equal(passed.state, "pass");
});

test("lint stores at most 30 detail lines and accepts 2000 characters of evidence", (t) => {
  const { dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const names = Array.from({ length: 35 }, (_, n) => `.widget-${n}`);
  fs.writeFileSync(path.join(dir, "app.css"), names.map((name) => `${name} {}\n`).join(""));
  startCheck(dir, { id: "lab" });
  const reasons = names.map((name) => `${name}: required by the host`).join("; ");
  const evidence = `${reasons}; ${"x".repeat(1998 - reasons.length)}`;
  assert.throws(() => recordLibraryLint(dir, "lab", { evidence: `${evidence}x` }), /limit 2000/);
  const passed = cli(dir, "dod", "lab", "--row", "library", "--lint", "--evidence", evidence, "--json");
  assert.equal(passed.code, 0);
  const check = readDod(dir, "lab").rows.library;
  assert.equal(check.state, "pass");
  assert.equal(check.evidence, evidence);
  assert.equal(check.detail.length, 30);
  assert.equal(check.detail.at(-1), "+6 more");
});

test("reopening a done card renews its lint base", (t) => {
  const { dir, sha } = setup({ init: false });
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const original = readDod(dir, "lab").lintBase;
  deliver(dir, sha);
  moveItem(dir, { id: "lab", to: "done", userSaid: SAID });
  moveItem(dir, { id: "lab", to: "building", note: "Reopen the card" });
  const renewed = readDod(dir, "lab").lintBase;
  assert.equal(renewed, git(dir, "rev-parse", "HEAD"));
  assert.notEqual(renewed, original);
});

test("lint falls back to the merge-base with a warning when the stored commit is gone", (t) => {
  const { dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  git(dir, "branch", "-M", "main");
  git(dir, "checkout", "-qb", "feature");
  const dodPath = path.join(dir, ".kondo/cards/lab/dod.json");
  const oldBase = "f".repeat(40);
  fs.writeFileSync(dodPath, JSON.stringify({ ...readDod(dir, "lab"), lintBase: oldBase }));
  fs.writeFileSync(path.join(dir, "app.css"), ".added {}\n");
  git(dir, "add", ".kondo/cards/lab/dod.json", "app.css");
  git(dir, "commit", "-qm", "Fixture with missing lint base");
  startCheck(dir, { id: "lab" });
  const passed = recordLibraryLint(dir, "lab", { evidence: ".added: required by the host" });
  const saved = rowOf(passed.dod, "library");
  assert.equal(saved.state, "pass");
  assert.match(saved.evidence, new RegExp(`${oldBase}.*unavailable`));
  assert.deepEqual(saved.detail, ["app.css:1 new-class .added (justified)"]);
});

test("lint evidence goes stale only for relevant Library edits and handles unreadable criteria", (t) => {
  const { dir } = setup();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lib = path.join(dir, ".kondo", "library.md");
  const content = [
    "## Foundations",
    "- ink · color · active · app.css — --ink",
    "  scope: .palette",
    "## Components",
    "- btn · component · proposed · app.css — Button",
    "  selector: .btn",
    "  variants: low=.btn.low",
    "  states: hidden=.btn.hidden",
    "  never: .btn.hidden:focus",
    "  appears: /home",
  ].join("\n");
  fs.writeFileSync(lib, content);
  startCheck(dir, { id: "lab" });
  assert.equal(recordLibraryLint(dir, "lab").state, "pass");
  const state = () => rowOf(dodView(dir, "lab"), "library").state;
  fs.writeFileSync(lib, content.replace("/home", "/account").replaceAll("app.css", "elsewhere.css").replace("Button", "Renamed component"));
  assert.equal(state(), "pass");
  for (const [before, after] of [
    [".palette", ".theme"], ["--ink", "--ink-dark"], ["selector: .btn", "selector: .button"],
    [".btn.low", ".btn.large"], ["hidden=.btn.hidden", "hidden=.btn.off"],
    [".btn.hidden:focus", ".btn.hidden:hover"], ["proposed", "rejected"],
  ]) {
    fs.writeFileSync(lib, content.replace(before, after));
    assert.equal(state(), "pending", before);
  }
  fs.unlinkSync(lib);
  fs.mkdirSync(lib);
  assert.equal(state(), "pending");
});

test("dod: a broken MUST rule keeps the card in Building; the fail adds a fix task and counts the check", () => {
  const { dir, sha } = setup();
  assert.throws(() => deliver(dir, sha), /Definition of done of "lab" is not met: rules not recorded.*kondo dod lab --start/);
  assert.throws(() => row(dir, "rules", "pass"), /Start the check first: kondo dod lab --start/);
  assert.equal(dodView(dir, "lab").state, "none");
  assert.deepEqual(dodView(dir, "lab").actions.map((a) => a.label), ["Check for review"]);
  startCheck(dir, { id: "lab" });
  assert.throws(() => startCheck(dir, { id: "lab" }), /Check 1 of round 1 is still open/);
  assert.throws(() => recordDodRow(dir, { id: "lab", row: "tasks", state: "pass", evidence: "x" }), /computed by kondo/);
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "no screen: API only" });
  const res = recordDodRow(dir, { id: "lab", row: "rules", state: "fail", evidence: "r7k2 broken", detail: ["r7k2: the lab opens inline, not full screen"] });
  assert.equal(res.taskAdded, true);
  assert.match(openTasks(dir)[0], /^Fix \(DoD · rules · check 1\): r7k2: the lab opens inline, not full screen$/);
  const v = dodView(dir, "lab");
  assert.equal(v.state, "fixing");
  assert.equal(v.check, 1);
  assert.equal(rowOf(v, "rules").state, "fail");
  assert.equal(rowOf(v, "tasks").state, "fail", "the fix task is open");
  assert.deepEqual(v.actions.map((a) => a.label), ["Check again"]);
  assert.deepEqual(v.actions[0].api, { method: "POST", path: "/api/items/lab/dod", body: { action: "start" } });
  // After a failed check nothing but another fail is recorded in it; and --incomplete is not allowed yet.
  assert.throws(() => row(dir, "rules", "pass"), /Check 1 failed: do the fix tasks in the Plan, then check again/);
  closeTasks(dir);
  assert.throws(() => deliver(dir, sha), /rules fail/);
  assert.throws(() => deliver(dir, sha, { incomplete: true, why: "ran out" }), /--incomplete is allowed only after the 3rd failed check/);
  assert.equal(readItem(dir, "lab").status, "building");
});

test("dod: on the third failed check the card leaves only with --incomplete --why, and Review shows it", () => {
  const { dir, sha } = setup();
  for (let n = 1; n <= 3; n += 1) {
    startCheck(dir, { id: "lab" });
    row(dir, "rules", "fail", { detail: [`still broken ${n}`] });
    closeTasks(dir);
  }
  assert.throws(() => startCheck(dir, { id: "lab" }), /used its 3 checks in round 1/);
  assert.throws(() => row(dir, "rules", "pass"), /Check 3 of 3 failed: stop and send "lab" with the check incomplete/);
  const v = dodView(dir, "lab");
  assert.equal(v.state, "fixing");
  assert.deepEqual(v.actions.map((a) => a.label), ["Send with incomplete check"]);
  assert.deepEqual(v.actions[0].api, { method: "POST", path: "/api/items/lab/move", body: { to: "review", incomplete: true, why: "" } });
  assert.throws(() => deliver(dir, sha), /not met/);
  assert.throws(() => deliver(dir, sha, { incomplete: true }), /--incomplete needs --why/);
  const moved = deliver(dir, sha, { incomplete: true, why: "the rule needs the user's call" });
  assert.equal(moved.to, "review");
  assert.match(readItem(dir, "lab").log.at(-1), /check incomplete: the rule needs the user's call/);
  const after = dodView(dir, "lab");
  assert.equal(after.state, "incomplete");
  assert.equal(after.incomplete, "the rule needs the user's call");
  assert.deepEqual(after.actions, []);
  // --incomplete is only for leaving Building.
  moveItem(dir, { id: "lab", to: "building", rework: true, note: "fix the rule" });
  const round2 = dodView(dir, "lab");
  assert.equal(round2.round, 2);
  assert.equal(round2.check, 0, "a rework opens a new round");
  assert.equal(round2.incomplete, "");
  assert.equal(rowOf(round2, "rules").state, "pending");
});

test("dod: without a browser the persona stays pending and blocks; pass needs a journey; pending allows --incomplete", () => {
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  assert.throws(() => row(dir, "persona", "pass", { evidence: "looked fine" }), /persona row passes only with a journey/);
  row(dir, "persona", "pending", { evidence: "no browser in this session" });
  const v = dodView(dir, "lab");
  assert.equal(v.state, "pending");
  assert.equal(rowOf(v, "persona").state, "pending");
  assert.deepEqual(v.actions.map((a) => a.label), ["Send with incomplete check"]);
  assert.throws(() => deliver(dir, sha), /persona pending/);
  deliver(dir, sha, { incomplete: true, why: "no browser here" });
  assert.equal(dodView(dir, "lab").state, "incomplete");
});

test("dod: waived needs a reason, lets the card through and appears with the delivery", () => {
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  assert.throws(() => recordDodRow(dir, { id: "lab", row: "persona", state: "waived", evidence: "x" }), /needs --why/);
  assert.throws(() => recordDodRow(dir, { id: "lab", row: "rules", state: "pass" }), /needs --evidence/);
  row(dir, "persona", "waived", { why: "API only, no screen" });
  const v = dodView(dir, "lab");
  assert.equal(v.state, "checked");
  assert.deepEqual(v.actions.map((a) => a.label), ["Move to review"]);
  assert.equal(rowOf(v, "persona").why, "API only, no screen");
  assert.throws(() => deliver(dir, sha, { incomplete: true, why: "x" }), /Every row .* passes: deliver without --incomplete/);
  deliver(dir, sha);
  assert.match(readItem(dir, "lab").log.at(-1), /DoD waived: persona \(API only, no screen\)/);
});

test("dod: a code change after a row was recorded reopens it (pending), committing the same files does not", () => {
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "no screen" });
  fs.writeFileSync(path.join(dir, "app.js"), "export const lab = 2;\n");
  const v = dodView(dir, "lab");
  for (const name of ["rules", "library", "persona"]) assert.equal(rowOf(v, name).state, "pending", name);
  assert.match(rowOf(v, "rules").detail[0], /the code changed since/);
  assert.throws(() => moveItem(dir, { id: "lab", to: "review", ref: "checkout", note: "checked" }), /rules pending \(the code changed since it was recorded\)/);
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "no screen" });
  updateTest(dir, { id: "lab", pass: "1", evidence: "node --test → 1 pass" });
  assert.match(rowOf(dodView(dir, "lab"), "rules").sha, /\+$/, "recorded on a dirty tree");
  git(dir, "commit", "-qam", "lab 2");
  assert.equal(dodView(dir, "lab").state, "checked", "the same files committed keep the rows");
  deliver(dir, git(dir, "rev-parse", "--short", "HEAD"));
  assert.equal(readItem(dir, "lab").status, "review");
  assert.ok(sha);
});

test("2.4.5: evidence on a checkout with another session's files covers a commit of the card's own files", () => {
  const { dir } = setup();
  // The card's change and another session's work share the checkout; only the card's file is committed.
  fs.writeFileSync(path.join(dir, "app.js"), "export const lab = 2;\n");
  fs.writeFileSync(path.join(dir, "other.js"), "outra sessão\n");
  fs.writeFileSync(path.join(dir, "README.md"), "# Test\nedited by another session\n");
  updateTest(dir, { id: "lab", pass: "1", evidence: "node --test → 1 pass" });
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "pending", { evidence: "no browser" });
  assert.deepEqual(dodView(dir, "lab").actions.map((a) => a.label), ["Send with incomplete check"]);
  git(dir, "add", "app.js");
  git(dir, "commit", "-q", "-m", "lab 2");
  const sha = git(dir, "rev-parse", "--short", "HEAD");
  deliver(dir, sha, { incomplete: true, why: "no browser" });
  const item = readItem(dir, "lab");
  assert.equal(item.status, "review");
  assert.match(item.log.join("\n"), /2 file\(s\) of other work outside the commit: README\.md, other\.js/);
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "dod_evidence_other_commit"), "the check agrees with the gate");
});

test("2.4.5: a card file that changed after the evidence still refuses the commit delivery", () => {
  const { dir } = setup();
  fs.writeFileSync(path.join(dir, "app.js"), "export const lab = 2;\n");
  fs.writeFileSync(path.join(dir, "other.js"), "outra sessão\n");
  updateTest(dir, { id: "lab", pass: "1", evidence: "node --test → 1 pass" });
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "no screen" });
  fs.writeFileSync(path.join(dir, "app.js"), "export const lab = 3;\n");
  git(dir, "add", "app.js");
  git(dir, "commit", "-q", "-m", "lab 3");
  const sha = git(dir, "rev-parse", "--short", "HEAD");
  assert.throws(() => deliver(dir, sha), /ran on another checkout/);
  assert.throws(() => deliver(dir, sha), /rules pending \(the code changed since it was recorded\)/);
  // Back to the content the evidence saw: only the other session's file differs, so it covers the commit.
  fs.writeFileSync(path.join(dir, "app.js"), "export const lab = 2;\n");
  git(dir, "commit", "-qam", "lab back to 2");
  deliver(dir, git(dir, "rev-parse", "--short", "HEAD"));
  assert.equal(readItem(dir, "lab").status, "review");
});

test("2.4.5 review: no fallback without card changes, for a directory in a file's place, and __proto__ is kept", () => {
  const { dir } = setup();
  const base = readDod(dir, "lab").lintBase;
  assert.ok(base);
  fs.writeFileSync(path.join(dir, "other.js"), "outra sessão\n");
  updateTest(dir, { id: "lab", pass: "1", evidence: "node --test → 1 pass" });
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "no screen" });
  // The Building base itself holds no change of the card: the evidence cannot be told apart from it.
  assert.throws(() => deliver(dir, base.slice(0, 12)), /ran on another checkout|pending/);
  fs.writeFileSync(path.join(dir, "__proto__"), "x\n");
  assert.ok(Object.hasOwn(checkoutOverlay(dir).dirty, "__proto__"));
  fs.rmSync(path.join(dir, "app.js"));
  fs.mkdirSync(path.join(dir, "app.js"));
  fs.writeFileSync(path.join(dir, "app.js", "x.js"), "1\n");
  assert.equal(checkoutOverlay(dir), null, "a directory where HEAD has a file cannot be an overlay");
});

test("dod: Personas: none — reason in the Plan waives the persona row; the Plan's Try it feeds tryIt", () => {
  const { dir, sha } = setup({ planText: plan("Personas: nenhuma — só API, sem tela\n", "\n## Try it\n- Open /lab\n- Close the modal\n") });
  assert.equal(personaWaiver("Personas: none (infra only)"), "infra only");
  assert.equal(personaWaiver("Personas: Ana — reads"), "");
  assert.equal(personaWaiver("Personas: nenhuma"), "");
  assert.deepEqual(planTryIt("## Try it\n1. a\n2. b\n3. c\n4. d"), ["a", "b", "c"]);
  assert.deepEqual(readPlan(dir, "lab").issues.filter((i) => i.code === "plan_outline"), []);
  const v = dodView(dir, "lab");
  assert.equal(rowOf(v, "persona").state, "waived");
  assert.equal(rowOf(v, "persona").why, "só API, sem tela");
  assert.deepEqual(v.tryIt, ["Open /lab", "Close the modal"]);
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  deliver(dir, sha);
  assert.match(readItem(dir, "lab").log.at(-1), /DoD waived: persona \(só API, sem tela\)/);
  setTryIt(dir, { id: "lab", steps: ["Open the board", "Click Lab"] });
  assert.deepEqual(dodView(dir, "lab").tryIt, ["Open the board", "Click Lab"]);
  assert.throws(() => setTryIt(dir, { id: "lab", steps: ["a", "b", "c", "d"] }), /At most 3 steps/);
});

test("journey: copies the report and screenshots, records findings with ids; breaks fails the persona row with a task", () => {
  const { dir } = setup({ planText: plan("Personas: Ana — reads the chapters\n") });
  startCheck(dir, { id: "lab" });
  assert.throws(() => recordJourney(dir, { id: "lab", persona: "Ana", check: 2, goal: "met", report: REPORT }), /open check of "lab" is 1/);
  assert.throws(() => recordJourney(dir, { id: "lab", persona: "Ana", check: 1, goal: "met", report: REPORT, findings: [{ kind: "breaks", text: "x" }] }), /cites the Plan test or the rule/);
  // CLI: --finding takes two values; --cites and --finding-shot belong to the finding before them.
  const out = cli(dir, "journey", "lab", "--persona", "Ana", "--check", "1", "--goal", "unmet", "--steps", "3", "--report", REPORT,
    "--shot", SHOT, "--shot", SHOT,
    "--finding", "breaks", "Closing the lab loses the reading position", "--cites", "It works", "--finding-shot", SHOT,
    "--finding", "friction", "The close button is small");
  assert.equal(out.code, 0);
  assert.match(out.out, /journey recorded in \.kondo\/refs\/lab\/check-1\.md \(2 screenshot/);
  assert.match(out.out, /f1 \[breaks\]/);
  const report = fs.readFileSync(path.join(dir, ".kondo/refs/lab/check-1.md"), "utf8");
  assert.match(report, /simulation guided by the persona "Ana".*not research with users/);
  assert.match(report, /Goal met: no/);
  assert.match(report, /Closed it and lost the reading position/);
  assert.match(report, /f1 · Breaks a criterion — Closing the lab loses the reading position \(cites: It works\) · 03\.png/);
  for (const nn of ["01", "02", "03"]) assert.ok(fs.existsSync(path.join(dir, `.kondo/refs/lab/check-1/${nn}.png`)), nn);
  const v = dodView(dir, "lab");
  assert.equal(v.journeys.length, 1);
  const j = v.journeys[0];
  assert.deepEqual({ persona: j.persona, check: j.check, goalMet: j.goalMet, steps: j.steps, report: j.report, shots: j.shots },
    { persona: "Ana", check: 1, goalMet: false, steps: 3, report: "refs/lab/check-1.md", shots: ["refs/lab/check-1/01.png", "refs/lab/check-1/02.png"] });
  assert.deepEqual(j.findings.map((f) => [f.id, f.kind, f.cites, f.shot]), [["f1", "breaks", "It works", "refs/lab/check-1/03.png"], ["f2", "friction", "", ""]]);
  assert.deepEqual(j.findings[0].actions.map((a) => a.label), ["Fix in this round", "New idea", "Ignore"]);
  assert.equal(j.findings[0].actions[0].cmd, "kondo finding lab f1 fix --user-said '...'");
  assert.deepEqual(j.findings[0].actions[1].api, { method: "POST", path: "/api/items/lab/findings/f1", body: { decision: "idea" } });
  assert.equal(rowOf(v, "persona").state, "fail");
  assert.equal(v.state, "fixing");
  assert.match(openTasks(dir).at(-1), /^Fix \(DoD · persona · check 1\): Closing the lab loses the reading position — It works$/);
  // A journey of the next check, goal met and nothing broken, lets the persona pass.
  closeTasks(dir);
  startCheck(dir, { id: "lab" });
  recordJourney(dir, { id: "lab", persona: "Ana", check: 2, goal: "met", report: REPORT });
  row(dir, "persona", "pass", { evidence: "journey check 2" });
  assert.equal(rowOf(dodView(dir, "lab"), "persona").state, "pass");
  assert.ok(fs.existsSync(path.join(dir, ".kondo/refs/lab/check-2.md")));
});

test("finding: fix, idea and ignore are the user's; fix in review enters the Plan back in Building", () => {
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  recordJourney(dir, { id: "lab", persona: "Ana", check: 1, goal: "met", report: REPORT, findings: [
    { kind: "friction", text: "Small close button" }, { kind: "suggestion", text: "Keyboard shortcut to close" }, { kind: "friction", text: "Slow open" }, { kind: "suggestion", text: "Dark mode" },
  ] });
  assert.throws(() => decideFinding(dir, { id: "lab", fid: "f1", decision: "fix" }), /the user's choice/);
  assert.throws(() => decideFinding(dir, { id: "lab", fid: "f9", decision: "fix", userSaid: SAID }), /Finding f9 not found/);
  // fix while building: the task enters now.
  decideFinding(dir, { id: "lab", fid: "f1", decision: "fix", userSaid: SAID });
  assert.match(openTasks(dir).at(-1), /^Fix \(finding f1\): Small close button$/);
  assert.throws(() => decideFinding(dir, { id: "lab", fid: "f1", decision: "ignore", userSaid: SAID }), /already decided: fix/);
  // idea: a new card, related to this one (confirmed: the user said so).
  const idea = decideFinding(dir, { id: "lab", fid: "f2", decision: "idea", userSaid: SAID });
  assert.equal(idea.idea, "lab-f2");
  const card = readItem(dir, "lab-f2");
  assert.equal(card.status, "idea");
  assert.equal(card.summary, "Keyboard shortcut to close");
  assert.deepEqual(card.related, ["lab"]);
  assert.deepEqual(readItem(dir, "lab").related, ["lab-f2"]);
  decideFinding(dir, { id: "lab", fid: "f3", decision: "ignore", userSaid: SAID });
  const fs3 = dodView(dir, "lab").journeys[0].findings;
  assert.deepEqual(fs3.map((f) => f.decision), ["fix", "idea", "ignore", ""]);
  assert.deepEqual(fs3[0].actions, []);
  // Deliver, then the user chooses fix in Review: the task waits for Building.
  closeTasks(dir);
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "journey ran, see check-1" });
  deliver(dir, sha);
  decideFinding(dir, { id: "lab", fid: "f4", decision: "fix", userSaid: SAID });
  assert.equal(readDod(dir, "lab").journeys[0].findings[3].task, false);
  moveItem(dir, { id: "lab", to: "building", rework: true, note: "the user's fixes" });
  assert.ok(openTasks(dir).some((t) => /^Fix \(finding f4\): Dark mode$/.test(t)));
  assert.equal(readDod(dir, "lab").journeys[0].findings[3].task, true);
});

test("dod: a ledger without .kondo/project/ waives the agent rows; the 1.4 gates still hold", () => {
  const { dir, sha } = setup({ init: false });
  const v = dodView(dir, "lab");
  for (const name of ["rules", "library", "persona"]) assert.equal(rowOf(v, name).why, NO_PROJECT_WHY);
  assert.equal(v.state, "checked");
  updateStep(dir, { id: "lab", add: "One more" });
  assert.throws(() => deliver(dir, sha), /1 task\(s\) still open/);
});

test("payload: item.dod from building on, in the 11.2 shape; screenshots inline as data URIs up to the limit", () => {
  const { dir } = setup();
  createItem(dir, { id: "idea1", title: "Idea", summary: "S" });
  startCheck(dir, { id: "lab" });
  addOpenQuestion(dir, { id: "lab", question: "Which close icon?" });
  recordJourney(dir, { id: "lab", persona: "Ana", check: 1, goal: "met", steps: 2, report: REPORT, shots: [SHOT], findings: [{ kind: "friction", text: "Small", shot: SHOT }] });
  const data = buildUiPayload(dir);
  assert.equal(data.items.find((i) => i.id === "idea1").dod, undefined);
  const dod = data.items.find((i) => i.id === "lab").dod;
  assert.deepEqual(Object.keys(dod).sort(), ["actions", "check", "incomplete", "journeys", "maxChecks", "round", "rows", "state", "tryIt"].sort());
  assert.deepEqual({ round: dod.round, check: dod.check, maxChecks: dod.maxChecks, state: dod.state, incomplete: dod.incomplete }, { round: 1, check: 1, maxChecks: 3, state: "needs_you", incomplete: "" });
  assert.deepEqual(dod.rows.map((r) => r.row), ["tasks", "tests", "docs", "rules", "library", "persona"]);
  for (const r of dod.rows) assert.deepEqual(Object.keys(r).sort(), ["detail", "evidence", "row", "sha", "state", "why"]);
  assert.deepEqual(dod.rows.slice(0, 3).map((r) => r.state), ["pass", "pass", "pass"]);
  const j = dod.journeys[0];
  const png = fs.readFileSync(SHOT).toString("base64");
  assert.deepEqual(j.shots, [`data:image/png;base64,${png}`]);
  assert.deepEqual(j.shotsPaths, ["refs/lab/check-1/01.png"]);
  assert.equal(j.findings[0].shot, `data:image/png;base64,${png}`);
  assert.equal(j.findings[0].shotPath, "refs/lab/check-1/02.png");
  assert.equal(j.goalMet, true);
  assert.equal(j.steps, 2);
  // Over the per-image limit (or the per-card budget) the path goes instead.
  const small = inlineShots(dir, dodView(dir, "lab"), { max: 10 });
  assert.deepEqual(small.journeys[0].shots, ["refs/lab/check-1/01.png"]);
  const budget = inlineShots(dir, dodView(dir, "lab"), { cardMax: 100 });
  assert.match(budget.journeys[0].shots[0], /^data:/);
  assert.equal(budget.journeys[0].findings[0].shot, "refs/lab/check-1/02.png");
  // Outside refs/ is never read.
  const forged = inlineShots(dir, { journeys: [{ shots: ["../../README.md", "cards/lab/x.png"], findings: [] }] });
  assert.deepEqual(forged.journeys[0].shots, ["../../README.md", "cards/lab/x.png"]);
});

test("routes: finding, dod start and move --incomplete need the token and record by=user via=board", async () => {
  const { dir, sha } = setup();
  const csrfToken = crypto.randomBytes(32).toString("hex");
  const handle = createRequestHandler(dir, { csrfToken, port: 4173 });
  const post = async (url, body, token = csrfToken) => { // null: no token header
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    req.method = "POST";
    req.url = url;
    req.headers = Object.fromEntries(Object.entries({ host: "127.0.0.1:4173", origin: "http://127.0.0.1:4173", "content-type": "application/json", "x-kondo-token": token }).filter(([, v]) => v !== null));
    const res = { statusCode: 0, headers: {}, body: "", headersSent: false, writeHead(s, h) { this.statusCode = s; this.headersSent = true; this.headers = h; }, end(c) { if (c) this.body = String(c); } };
    await handle(req, res);
    return { status: res.statusCode, json: JSON.parse(res.body) };
  };
  assert.equal((await post("/api/items/lab/dod", { action: "start" }, null)).status, 403);
  assert.equal((await post("/api/items/lab/dod", { action: "start" }, "0".repeat(64))).status, 403);
  assert.equal((await post("/api/items/lab/dod", { action: "nope" })).status, 400);
  const started = await post("/api/items/lab/dod", { action: "start" });
  assert.equal(started.status, 200);
  assert.equal(started.json.ok, true);
  assert.equal(started.json.item.id, "lab");
  assert.equal(started.json.item.dod.check, 1);
  assert.equal((await post("/api/items/lab/dod", { action: "start" })).status, 422, "check 1 is still open");
  recordJourney(dir, { id: "lab", persona: "Ana", check: 1, goal: "met", report: REPORT, findings: [{ kind: "suggestion", text: "Dark mode" }] });
  assert.equal((await post("/api/items/lab/findings/f1", { decision: "idea" }, null)).status, 403);
  assert.equal((await post("/api/items/lab/findings/f1", { decision: "maybe" })).status, 400);
  const decided = await post("/api/items/lab/findings/f1", { decision: "idea" });
  assert.equal(decided.status, 200);
  assert.equal(decided.json.ok, true);
  assert.equal(decided.json.item.dod.journeys[0].findings[0].decision, "idea");
  assert.equal(readItem(dir, "lab-f1").status, "idea");
  assert.match(readItem(dir, "lab-f1").log.join("\n"), /by=user via=board/);
  assert.equal((await post("/api/items/lab/findings/f7", { decision: "fix" })).status, 404);
  // Send with incomplete check: refused before the conditions, accepted with the persona pending.
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  const early = await post("/api/items/lab/move", { to: "review", incomplete: true, why: "x", ref: `commit:${sha}`, note: "checked" });
  assert.equal(early.status, 422);
  assert.match(early.json.error, /--incomplete needs|not met|allowed only/);
  row(dir, "persona", "pending", { evidence: "no browser" });
  const moved = await post("/api/items/lab/move", { to: "review", incomplete: true, why: "no browser on this machine", ref: `commit:${sha}`, note: "checked" });
  assert.equal(moved.status, 200);
  assert.equal(moved.json.ok, true);
  assert.equal(moved.json.item.status, "review");
  assert.match(readItem(dir, "lab").log.at(-1), /building -> review by=user via=board — checked; check incomplete: no browser on this machine/);
  assert.equal(buildUiPayload(dir).items.find((i) => i.id === "lab").dod.state, "incomplete");
});

test("CLI: dod shows the rows and records them; brief lists what is missing; usage names the commands", () => {
  const { dir } = setup();
  assert.match(cli(dir, "--help").out, /kondo dod <id> --start/);
  assert.match(cli(dir, "dod", "lab").out, /Definition of done of lab: not started · round 1[\s\S]*pending rules[\s\S]*Next: Check for review \(kondo dod lab --start\)/);
  assert.match(cli(dir, "dod", "lab", "--start").out, /check 1 of 3 started \(round 1\)/);
  const failed = cli(dir, "dod", "lab", "--row", "rules", "fail", "--evidence", "k01 broken", "--detail", "k01: a second Tabs component");
  assert.match(failed.out, /rules fail \(check 1 @[0-9a-f]{7}\); fix task added to the Plan, the check failed/);
  assert.match(cli(dir, "brief", "lab").out, /## Definition of done \(Fixing · check 1 of 3, round 1\)[\s\S]*Missing: tasks \(open: Fix \(DoD · rules · check 1\): k01: a second Tabs component\); rules/);
  const json = JSON.parse(cli(dir, "dod", "lab", "--json").out);
  assert.equal(json.dod.state, "fixing");
  assert.match(cli(dir, "dod", "lab", "--try", "Open /lab", "--try", "Close it").out, /Try it — 1\. Open \/lab 2\. Close it/);
  assert.throws(() => cli(dir, "finding", "lab", "f1", "fix"), /Finding f1 not found|the user's choice/);
  assert.throws(() => cli(dir, "journey", "lab", "--finding", "breaks"), /--finding needs a kind and the text/);
  assert.throws(() => cli(dir, "journey", "lab", "--cites", "x"), /--cites goes after the --finding/);
});

const DOD_CODES = new Set(["dod_evidence_other_commit", "review_without_check", "dod_edited_outside_cli"]);
const dodWarns = (dir) => checkDrift(dir).warnings.filter((w) => DOD_CODES.has(w.code)).map((w) => `${w.item}:${w.code}`);
const dodPath = (dir) => path.join(dir, ".kondo", "cards", "lab", "dod.json");

test("dod log: the no-project waiver gets a Log line of its own, right before the move's line (kept exact)", () => {
  const { dir, sha } = setup({ init: false });
  deliver(dir, sha);
  const log = readItem(dir, "lab").log;
  assert.match(log.at(-1), /building -> review by=agent via=cli — checked$/);
  assert.match(log.at(-2), /^\d{4}-\d{2}-\d{2}: DoD: rules, library and persona waived \(no \.kondo\/project\/\)$/);
  // With a Project and recorded rows there is no such line.
  const other = setup();
  startCheck(other.dir, { id: "lab" });
  row(other.dir, "rules", "pass");
  row(other.dir, "library", "pass");
  row(other.dir, "persona", "waived", { why: "no screen" });
  deliver(other.dir, other.sha);
  assert.doesNotMatch(readItem(other.dir, "lab").log.join("\n"), /no \.kondo\/project/);
});

test("check: no DoD warning on a new ledger, a no-project delivery, a checked delivery, or a pre-2.2 card; removing dod.json on a 2.2 delivery warns", () => {
  const fresh = tempRepo();
  runCli(["init", "--lang", "en", "--repo", fresh]);
  assert.deepEqual(dodWarns(fresh), []);
  const bare = setup({ init: false });
  deliver(bare.dir, bare.sha);
  assert.equal(readDod(bare.dir, "lab").delivered.noProject, true);
  assert.deepEqual(dodWarns(bare.dir), []);
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "no screen" });
  deliver(dir, sha);
  assert.equal(readItem(dir, "lab").extra.dod_version, "2.2");
  assert.deepEqual(dodWarns(dir), []);
  // A new 2.2 delivery whose dod.json was removed MUST trigger review_without_check.
  fs.rmSync(dodPath(dir));
  assert.deepEqual(dodWarns(dir), ["lab:review_without_check"]);
  // A historical pre-2.2 card in review (no dod_version marker, no dod.json) stays quiet.
  const cardFile = path.join(dir, ".kondo", "cards", "lab", "lab.md");
  fs.writeFileSync(cardFile, fs.readFileSync(cardFile, "utf8").replace(/^dod_version:.*\n/m, ""));
  assert.deepEqual(dodWarns(dir), []);
});

test("check: dod_evidence_other_commit when rows of the delivered round were recorded on another checkout", () => {
  const { dir } = setup();
  for (let n = 1; n <= 3; n += 1) {
    startCheck(dir, { id: "lab" });
    row(dir, "rules", "fail", { detail: [`broken ${n}`] });
    closeTasks(dir);
  }
  fs.writeFileSync(path.join(dir, "app.js"), "export const lab = 3;\n");
  updateTest(dir, { id: "lab", pass: "1", evidence: "node --test → 1 pass" });
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "lab 3");
  const sha2 = git(dir, "rev-parse", "--short", "HEAD");
  deliver(dir, sha2, { incomplete: true, why: "the rule is the user's call" });
  assert.deepEqual(dodWarns(dir), ["lab:dod_evidence_other_commit"]);
  assert.match(checkDrift(dir).warnings.find((w) => w.code === "dod_evidence_other_commit").message, /rules of "lab" were recorded on another checkout/);
});

test("check: review_without_check and dod_edited_outside_cli catch a dod.json typed by hand; a commit or a fresh clone is quiet", () => {
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "no screen" });
  deliver(dir, sha);
  const data = JSON.parse(fs.readFileSync(dodPath(dir), "utf8"));
  data.checks = [];
  data.delivered.checks = 0;
  fs.writeFileSync(dodPath(dir), `${JSON.stringify(data, null, 2)}\n`);
  assert.deepEqual(dodWarns(dir).sort(), ["lab:dod_edited_outside_cli", "lab:review_without_check"]);
  assert.match(checkDrift(dir).warnings.find((w) => w.code === "dod_edited_outside_cli").message, /changed outside kondo/);
  // Even without the write journal (a fresh clone), a hand-edited dod.json that differs from HEAD is caught.
  const journal = path.join(dir, ".kondo", ".cache", "written.jsonl");
  const saved = fs.readFileSync(journal, "utf8");
  fs.rmSync(journal);
  assert.deepEqual(dodWarns(dir).sort(), ["lab:dod_edited_outside_cli", "lab:review_without_check"]);
  fs.writeFileSync(journal, saved);
  // Committed as is, the file equals HEAD: no longer "outside kondo" (even in a fresh clone without the journal).
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "ledger");
  assert.deepEqual(dodWarns(dir), ["lab:review_without_check"]);
  fs.rmSync(journal);
  assert.deepEqual(dodWarns(dir), ["lab:review_without_check"]);
});

// --- DoD fix round tests (items 1–8) -------------------------------------------------------------------

function makePost(dir) {
  const csrfToken = crypto.randomBytes(32).toString("hex");
  const handle = createRequestHandler(dir, { csrfToken, port: 4173 });
  return async (url, body, token = csrfToken) => {
    const req = Readable.from([Buffer.from(JSON.stringify(body))]);
    req.method = "POST";
    req.url = url;
    req.headers = Object.fromEntries(Object.entries({ host: "127.0.0.1:4173", origin: "http://127.0.0.1:4173", "content-type": "application/json", "x-kondo-token": token }).filter(([, v]) => v !== null));
    const res = { statusCode: 0, headers: {}, body: "", headersSent: false, writeHead(s, h) { this.statusCode = s; this.headersSent = true; this.headers = h; }, end(c) { if (c) this.body = String(c); } };
    await handle(req, res);
    return { status: res.statusCode, json: JSON.parse(res.body) };
  };
}

test("item 1: delivery identity — tests on commit A, code moved to commit B, only agent rows renewed -> refused on CLI and HTTP; --keep or renewed test allows delivery", async () => {
  const { dir, sha: shaA } = setup();
  // Move code to commit B without re-running tests.
  fs.writeFileSync(path.join(dir, "app.js"), "export const lab = 2;\n");
  git(dir, "add", "app.js");
  git(dir, "commit", "-q", "-m", "commit B");
  const shaB = git(dir, "rev-parse", "--short", "HEAD");
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "API only" });
  // The tests row shows pending because test evidence is from commit A.
  assert.equal(rowOf(dodView(dir, "lab"), "tests").state, "pending");
  // CLI refuses delivery of commit B.
  assert.throws(() => cli(dir, "move", "lab", "review", "--ref", `commit:${shaB}`, "--note", "checked"), /ran on another checkout/);
  // HTTP refuses delivery of commit B.
  const post = makePost(dir);
  const resB = await post("/api/items/lab/move", { to: "review", ref: `commit:${shaB}`, note: "checked" });
  assert.equal(resB.status, 422);
  assert.match(resB.json.error, /ran on another checkout/);
  // Also delivering commit A while agent rows were recorded on commit B is refused.
  assert.throws(() => deliver(dir, shaA), /rules pending \(the code changed since it was recorded\)/);
  // Two empty fingerprints NEVER count as equal; empty fingerprint makes rows pending and refuses delivery.
  assert.equal(sameTree("", ""), false);
  process.env.KONDO_TEST_EMPTY_FINGERPRINT = "1";
  try {
    assert.equal(rowOf(dodView(dir, "lab"), "rules").state, "pending");
    assert.equal(rowOf(dodView(dir, "lab"), "tests").state, "pending");
    assert.throws(() => deliver(dir, shaB), /could not fingerprint/);
  } finally {
    delete process.env.KONDO_TEST_EMPTY_FINGERPRINT;
  }
  // Reusing the test via --keep --why allows delivery of commit B.
  updateTest(dir, { id: "lab", keep: "1", why: "only comment changed in commit B" });
  deliver(dir, shaB);
  assert.equal(readItem(dir, "lab").status, "review");
  assert.equal(readDod(dir, "lab").delivered.sha, shaB);
});

test("item 2a: without a browser, --incomplete is allowed ONLY when persona is the only pending row", () => {
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  row(dir, "persona", "pending", { evidence: "no browser in this session" });
  // rules and library are still not recorded: --incomplete MUST be refused and action NOT shown.
  assert.deepEqual(dodView(dir, "lab").actions, []);
  assert.throws(() => deliver(dir, sha, { incomplete: true, why: "no browser" }), /only pending row/);
  row(dir, "rules", "pass");
  assert.throws(() => deliver(dir, sha, { incomplete: true, why: "no browser" }), /only pending row/);
  // Once library also passes, persona is the ONLY pending row -> allowed!
  row(dir, "library", "pass");
  assert.deepEqual(dodView(dir, "lab").actions.map((a) => a.label), ["Send with incomplete check"]);
  deliver(dir, sha, { incomplete: true, why: "no browser" });
  assert.equal(dodView(dir, "lab").state, "incomplete");
});

test("item 2b: waiving rules/library/persona is refused when active MUST, active Library, or Plan personas apply", () => {
  const { dir } = setup({ planText: plan("Personas: Ana — reads chapters\n") });
  proposeRule(dir, { text: "Always validate inputs", strength: "must", scope: "all", userSaid: SAID });
  fs.writeFileSync(path.join(dir, "Button.jsx"), "export function Button() {}\n");
  addComponent(dir, { name: "Button", path: "Button.jsx", areas: "all", userSaid: SAID });
  startCheck(dir, { id: "lab" });
  assert.throws(() => row(dir, "rules", "waived", { why: "not relevant" }), /Cannot waive rules: active MUST/);
  assert.throws(() => row(dir, "library", "waived", { why: "not relevant" }), /Cannot waive library: active Library/);
  assert.throws(() => row(dir, "persona", "waived", { why: "not relevant" }), /Cannot waive persona: the Plan of "lab" names persona/);
});

test("item 2c: no .kondo/project/ waiver applies ONLY when there is no Project, no active Library, and no Plan personas", () => {
  // No project, but active Library -> library is NOT auto-waived.
  const libCase = setup({ init: false });
  fs.writeFileSync(path.join(libCase.dir, "Button.jsx"), "export function Button() {}\n");
  addComponent(libCase.dir, { name: "Button", path: "Button.jsx", areas: "all", userSaid: SAID });
  assert.equal(rowOf(dodView(libCase.dir, "lab"), "library").state, "pending");
  assert.throws(() => deliver(libCase.dir, libCase.sha), /Definition of done of "lab" is not met/);

  // No project, no Library, but Plan names a persona -> persona is NOT auto-waived.
  const personaCase = setup({ init: false, planText: plan("Personas: Ana — reads chapters\n") });
  assert.equal(rowOf(dodView(personaCase.dir, "lab"), "persona").state, "pending");
  assert.throws(() => deliver(personaCase.dir, personaCase.sha), /Definition of done of "lab" is not met/);
});

test("item 2d: a fail recorded on another checkout cannot become a waiver (auto or explicit)", () => {
  const { dir } = setup({ planText: plan("Personas: none — API only\n") });
  startCheck(dir, { id: "lab" });
  row(dir, "persona", "fail", { detail: ["broken flow"] });
  closeTasks(dir);
  // Change code to a new checkout: persona MUST stay pending (NOT turn into auto-waiver from Personas: none).
  fs.writeFileSync(path.join(dir, "app.js"), "export const lab = 2;\n");
  assert.equal(rowOf(dodView(dir, "lab"), "persona").state, "pending");
  assert.match(rowOf(dodView(dir, "lab"), "persona").detail[0], /recorded as fail on/);
  // Starting check 2 and trying to explicitly waive the row that failed on checkout A is refused.
  startCheck(dir, { id: "lab" });
  assert.throws(() => row(dir, "persona", "waived", { why: "changed my mind" }), /failed on another checkout/);
});

test("item 3: half-written delivery, journey, and finding idea are recoverable on retry", () => {
  // 3a: Delivery failure after prepare (card still in building) & after card write (card already in review).
  const d1 = setup();
  startCheck(d1.dir, { id: "lab" });
  row(d1.dir, "rules", "pass");
  row(d1.dir, "library", "pass");
  row(d1.dir, "persona", "waived", { why: "no screen" });
  process.env.KONDO_TEST_FAIL_AT = "move_after_prepare";
  try {
    assert.throws(() => deliver(d1.dir, d1.sha), /Simulated failure after preparing delivery/);
  } finally {
    delete process.env.KONDO_TEST_FAIL_AT;
  }
  assert.equal(readItem(d1.dir, "lab").status, "building");
  assert.equal(readDod(d1.dir, "lab").delivered.pending, true);
  // Retry succeeds cleanly.
  deliver(d1.dir, d1.sha);
  assert.equal(readItem(d1.dir, "lab").status, "review");
  assert.equal(readDod(d1.dir, "lab").delivered.pending, undefined);

  const d2 = setup();
  startCheck(d2.dir, { id: "lab" });
  row(d2.dir, "rules", "pass");
  row(d2.dir, "library", "pass");
  row(d2.dir, "persona", "waived", { why: "no screen" });
  process.env.KONDO_TEST_FAIL_AT = "move_after_card";
  try {
    assert.throws(() => deliver(d2.dir, d2.sha), /Simulated failure after writing card in review/);
  } finally {
    delete process.env.KONDO_TEST_FAIL_AT;
  }
  assert.equal(readItem(d2.dir, "lab").status, "review");
  assert.equal(readDod(d2.dir, "lab").delivered.pending, true);
  // Retrying move to review recovers cleanly instead of throwing "already review".
  const rec = deliver(d2.dir, d2.sha);
  assert.equal(rec.recovered, true);
  assert.equal(readDod(d2.dir, "lab").delivered.pending, undefined);

  // 3b: Journey failure preserves previous screenshots & report.
  const dj = setup();
  startCheck(dj.dir, { id: "lab" });
  recordJourney(dj.dir, { id: "lab", persona: "Ana", check: 1, goal: "met", report: REPORT, shots: [SHOT] });
  const shot1Path = path.join(dj.dir, ".kondo", "refs", "lab", "check-1", "01.png");
  const reportPath = path.join(dj.dir, ".kondo", "refs", "lab", "check-1.md");
  const origShot = fs.readFileSync(shot1Path);
  const origReport = fs.readFileSync(reportPath, "utf8");
  for (const hook of ["journey_after_stage", "journey_before_dod"]) {
    process.env.KONDO_TEST_FAIL_AT = hook;
    try {
      assert.throws(() => recordJourney(dj.dir, { id: "lab", persona: "Ana", check: 1, goal: "unmet", report: REPORT, shots: [SHOT, SHOT] }), /Simulated failure/);
    } finally {
      delete process.env.KONDO_TEST_FAIL_AT;
    }
    assert.deepEqual(fs.readFileSync(shot1Path), origShot, `old screenshot preserved after ${hook}`);
    assert.equal(fs.readFileSync(reportPath, "utf8"), origReport, `old report preserved after ${hook}`);
  }

  // 3c: Finding `idea` failure recovers without creating a duplicate card.
  const df = setup();
  startCheck(df.dir, { id: "lab" });
  recordJourney(df.dir, { id: "lab", persona: "Ana", check: 1, goal: "met", report: REPORT, findings: [{ kind: "suggestion", text: "Dark mode" }] });
  process.env.KONDO_TEST_FAIL_AT = "finding_after_pending";
  try {
    assert.throws(() => decideFinding(df.dir, { id: "lab", fid: "f1", decision: "idea", userSaid: SAID }), /Simulated failure after persisting pending/);
  } finally {
    delete process.env.KONDO_TEST_FAIL_AT;
  }
  assert.equal(readDod(df.dir, "lab").journeys[0].findings[0].pending, true);
  process.env.KONDO_TEST_FAIL_AT = "finding_after_create";
  try {
    assert.throws(() => decideFinding(df.dir, { id: "lab", fid: "f1", decision: "idea", userSaid: SAID }), /Simulated failure after creating idea card/);
  } finally {
    delete process.env.KONDO_TEST_FAIL_AT;
  }
  assert.equal(readItem(df.dir, "lab-f1").status, "idea");
  assert.equal(readDod(df.dir, "lab").journeys[0].findings[0].pending, true);
  // Final retry links the existing card, clears pending, and does NOT create lab-f1-2.
  const fin = decideFinding(df.dir, { id: "lab", fid: "f1", decision: "idea", userSaid: SAID });
  assert.equal(fin.idea, "lab-f1");
  assert.equal(fin.recovered, true);
  assert.equal(readDod(df.dir, "lab").journeys[0].findings[0].pending, undefined);
  assert.deepEqual(readItem(df.dir, "lab-f1").related, ["lab"]);
  assert.throws(() => readItem(df.dir, "lab-f1-2"), /not found/i);
});

test("item 4: witness at the gate — unwitnessed dod.json is refused by gate and CLI writes (never blessed by --try)", () => {
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "no screen" });
  // Commit so HEAD has the witnessed version.
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "checked");
  // Hand-edit dod.json outside the CLI.
  const data = JSON.parse(fs.readFileSync(dodPath(dir), "utf8"));
  data.rows.rules.evidence = "forged by hand";
  fs.writeFileSync(dodPath(dir), `${JSON.stringify(data, null, 2)}\n`);
  // Gate refuses delivery.
  assert.throws(() => deliver(dir, sha), /changed outside kondo/);
  // CLI writes (--try, --row) refuse and do NOT bless the tampered file.
  assert.throws(() => setTryIt(dir, { id: "lab", steps: ["Open /lab"] }), /changed outside kondo/);
  assert.throws(() => row(dir, "rules", "pass"), /changed outside kondo/);
  // Still refused at the gate (not blessed).
  assert.throws(() => deliver(dir, sha), /changed outside kondo/);
  // Restoring from git lets --try and delivery succeed again.
  git(dir, "checkout", "--", ".kondo/cards/lab/dod.json");
  setTryIt(dir, { id: "lab", steps: ["Open /lab"] });
  deliver(dir, sha);
  assert.equal(readItem(dir, "lab").status, "review");
});

test("item 5: safe screenshot reader rejects symlinks outside repo and non-PNGs; shared payload budget across cards", () => {
  const { dir } = setup();
  // Create a second building card.
  createItem(dir, { id: "lab2", title: "Lab 2", summary: "Second", status: "shaping", userSaid: SAID });
  shapeItem(dir, { id: "lab2", text: "Shape 2." });
  planItem(dir, { id: "lab2", text: plan() });
  moveItem(dir, { id: "lab2", to: "ready" });
  moveItem(dir, { id: "lab2", to: "building", force: true, why: "test" });

  startCheck(dir, { id: "lab" });
  recordJourney(dir, { id: "lab", persona: "Ana", check: 1, goal: "met", report: REPORT, shots: [SHOT] });
  startCheck(dir, { id: "lab2" });
  recordJourney(dir, { id: "lab2", persona: "Ana", check: 1, goal: "met", report: REPORT, shots: [SHOT] });

  // Symlink inside .kondo/refs/ pointing to a valid PNG outside the repo -> rejected.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-outside-"));
  const extPng = path.join(outside, "ext.png");
  fs.copyFileSync(SHOT, extPng);
  const symRel = "refs/lab/check-1/sym.png";
  fs.symlinkSync(extPng, path.join(dir, ".kondo", symRel));
  const fakeRel = "refs/lab/check-1/fake.png";
  fs.writeFileSync(path.join(dir, ".kondo", fakeRel), "not actually a png");

  const checked = inlineShots(dir, { journeys: [{ shots: [symRel, fakeRel], findings: [] }] });
  assert.equal(checked.journeys[0].shots[0], symRel, "symlink outside repo is not inlined");
  assert.equal(checked.journeys[0].shots[1], fakeRel, "non-PNG with .png extension is not inlined");

  // Shared payload budget across two cards: budget of 100 bytes fits one ~70B PNG, not two.
  const payload = buildUiPayload(dir, { imageBudgetBytes: 100 });
  const shots = [
    payload.items.find((i) => i.id === "lab").dod.journeys[0].shots[0],
    payload.items.find((i) => i.id === "lab2").dod.journeys[0].shots[0],
  ];
  assert.equal(shots.filter((s) => s.startsWith("data:image/png;base64,")).length, 1, "shared budget inlines only one card's shot");
  assert.equal(shots.filter((s) => s.startsWith("refs/")).length, 1, "second card falls back to plain path");
  // Also verify imageBudget helper directly.
  const b = imageBudget(100);
  assert.ok(b.take(dir, "refs/lab/check-1/01.png"));
  assert.equal(b.take(dir, "refs/lab2/check-1/01.png"), null);
});

test("item 6: journey --cites validates against Plan tests or active MUST rules; re-recording preserves finding ids and decisions", () => {
  const { dir } = setup();
  const rule = proposeRule(dir, { text: "Modals close with Escape", strength: "must", scope: "all", userSaid: SAID });
  startCheck(dir, { id: "lab" });
  // Unknown --cites is refused with valid options listed.
  assert.throws(
    () => recordJourney(dir, { id: "lab", persona: "Ana", check: 1, goal: "unmet", report: REPORT, findings: [{ kind: "breaks", text: "Broken", cites: "nonexistent criterion" }] }),
    new RegExp(`does not match a Plan test or an active MUST rule[\\s\\S]*It works[\\s\\S]*${rule.id}`)
  );
  // Valid --cites by test number ("1") and by active MUST rule id are accepted.
  const j1 = recordJourney(dir, {
    id: "lab", persona: "Ana", check: 1, goal: "met", report: REPORT,
    findings: [
      { kind: "friction", text: "Close button is small", cites: "1" },
      { kind: "suggestion", text: "Add shortcut", cites: rule.id },
      { kind: "friction", text: "Slow tooltip" },
    ],
  });
  assert.deepEqual(j1.findings.map((f) => f.id), ["f1", "f2", "f3"]);
  decideFinding(dir, { id: "lab", fid: "f1", decision: "ignore", userSaid: SAID });
  decideFinding(dir, { id: "lab", fid: "f2", decision: "idea", userSaid: SAID });
  decideFinding(dir, { id: "lab", fid: "f3", decision: "fix", userSaid: SAID });
  // Re-record the same persona in the same check: f1 matches by text (keeps id & ignore), f2 & f3 are omitted
  // from the new list but MUST NOT be erased because they carry user decisions!
  recordJourney(dir, {
    id: "lab", persona: "Ana", check: 1, goal: "met", report: REPORT,
    findings: [
      { kind: "friction", text: "Close button is small" },
      { kind: "suggestion", text: "Brand new suggestion" },
    ],
  });
  const after = dodView(dir, "lab").journeys[0].findings;
  const byId = Object.fromEntries(after.map((f) => [f.id, f]));
  assert.equal(byId.f1.decision, "ignore");
  assert.equal(byId.f2.decision, "idea");
  assert.equal(byId.f3.decision, "fix");
  assert.equal(byId.f4.text, "Brand new suggestion");
  assert.equal(byId.f4.decision, "");
});

test("item 7: Review snapshot stays fixed when checkout/branch changes after delivery", () => {
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "API only" });
  deliver(dir, sha);
  const before = buildUiPayload(dir).items.find((i) => i.id === "lab").dod;
  assert.equal(before.state, "checked");
  assert.equal(rowOf(before, "rules").state, "pass");
  assert.equal(rowOf(before, "tests").state, "pass");
  // Change code and commit on a new branch after moving to Review.
  git(dir, "checkout", "-q", "-b", "other-branch");
  fs.writeFileSync(path.join(dir, "app.js"), "export const lab = 999;\n");
  git(dir, "add", "app.js");
  git(dir, "commit", "-q", "-m", "other branch work");
  // Review Build report MUST still show the delivered snapshot, unchanged!
  const after = buildUiPayload(dir).items.find((i) => i.id === "lab").dod;
  assert.equal(after.state, "checked");
  assert.deepEqual(after.rows, before.rows);
});

test("item 8: kondo --help documents library accept|reject --file and 2.1–2.3 flags", () => {
  const { dir } = setup();
  const help = cli(dir, "--help").out;
  assert.match(help, /kondo library accept\|reject --file <file\.css> --user-said/);
  assert.match(help, /kondo move <id> review --incomplete --why/);
  assert.match(help, /kondo dod <id> --row rules\|library\|persona/);
  assert.match(help, /kondo journey <id> --persona/);
  assert.match(help, /kondo finding <id> <fid> fix\|idea\|ignore/);
});

test("follow-up 1: short 4-char SHA resolves to commit tree; set --delivery refuses mismatched tree in Review; empty fingerprint refused even when tests are kept", () => {
  const { dir, sha: shaA } = setup();
  const short4 = shaA.slice(0, 4);
  // Make commit B so HEAD differs from commit A.
  fs.writeFileSync(path.join(dir, "app.js"), "export const lab = 2;\n");
  git(dir, "add", "app.js");
  git(dir, "commit", "-q", "-m", "commit B");
  const shaB = git(dir, "rev-parse", "--short", "HEAD");
  // deliveryMark with 4-char SHA resolves to commit A's tree, NOT commit B's checkout!
  const mark4 = deliveryMark(dir, `commit:${short4}`);
  const markA = deliveryMark(dir, `commit:${shaA}`);
  const markB = deliveryMark(dir, `commit:${shaB}`);
  assert.equal(sameTree(mark4.tree, markA.tree), true, "4-char SHA matches full commit A tree");
  assert.equal(sameTree(mark4.tree, markB.tree), false, "4-char SHA does not fall back to HEAD (commit B)");

  // Record DoD on commit B and keep test 1 so all tests are kept.
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "API only" });
  updateTest(dir, { id: "lab", keep: "1", why: "still valid" });

  // Empty fingerprint is refused at the gate even when all tests are kept.
  process.env.KONDO_TEST_EMPTY_FINGERPRINT = "1";
  try {
    assert.throws(() => deliver(dir, shaB), /could not fingerprint/);
  } finally {
    delete process.env.KONDO_TEST_EMPTY_FINGERPRINT;
  }

  // Delivering commit A via 4-char SHA is refused because rows were recorded on commit B.
  assert.throws(() => moveItem(dir, { id: "lab", to: "review", ref: `commit:${short4}`, note: "checked" }), /code changed/);

  // Deliver commit B via 4-char SHA succeeds.
  moveItem(dir, { id: "lab", to: "review", ref: `commit:${shaB.slice(0, 4)}`, note: "checked" });
  assert.equal(readItem(dir, "lab").status, "review");

  // In Review, set --delivery to a commit with a different tree (commit A) is refused.
  assert.throws(
    () => updateItemFields(dir, { id: "lab", delivery: `commit:${shaA}` }),
    /does not match the delivered Definition of done tree/
  );
  // Setting --delivery to the same commit (full/7-char SHA) with matching tree is allowed.
  updateItemFields(dir, { id: "lab", delivery: `commit:${shaB}` });
  assert.equal(readItem(dir, "lab").delivery, `commit:${shaB}`);
});

test("follow-up 2: new active MUST rule invalidates prior rules pass; goal unmet journey invalidates prior persona pass", () => {
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  recordJourney(dir, { id: "lab", persona: "Ana", check: 1, goal: "met", report: REPORT });
  row(dir, "persona", "pass");
  assert.equal(rowOf(dodView(dir, "lab"), "rules").state, "pass");
  assert.equal(rowOf(dodView(dir, "lab"), "persona").state, "pass");

  // Activating a new MUST rule invalidates the recorded rules pass row.
  proposeRule(dir, { text: "Every modal closes with Escape", strength: "must", scope: "all", userSaid: SAID });
  const v1 = dodView(dir, "lab");
  assert.equal(rowOf(v1, "rules").state, "pending");
  assert.match(rowOf(v1, "rules").detail.join(" "), /criteria changed since this row was recorded/);
  assert.throws(() => deliver(dir, sha), /criteria changed since this row was recorded/);

  // Re-recording rules pass restores it under the new criteria hash.
  row(dir, "rules", "pass");
  assert.equal(rowOf(dodView(dir, "lab"), "rules").state, "pass");

  // Recording a journey with goal unmet (0 breaks) resets prior persona pass to pending.
  recordJourney(dir, { id: "lab", persona: "Ana", check: 1, goal: "unmet", report: REPORT });
  const v2 = dodView(dir, "lab");
  assert.equal(rowOf(v2, "persona").state, "pending");
  assert.match(rowOf(v2, "persona").evidence, /goal unmet/);
  assert.throws(() => deliver(dir, sha), /persona pending/);
});

test("follow-up 3: fresh clone (no written.jsonl) stays quiet on committed dod.json but refuses hand-edited dod.json on --try and gate", () => {
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "no screen" });
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "checked");

  // Simulate a fresh clone: remove .kondo/.cache/written.jsonl.
  fs.rmSync(path.join(dir, ".kondo", ".cache", "written.jsonl"), { force: true });

  // Unmodified committed dod.json is quiet in checkDrift.
  assert.equal(checkDrift(dir).warnings.some((w) => w.code === "dod_edited_outside_cli"), false);

  // Hand-edit dod.json in the fresh clone -> refused by --try, gate, and flagged by checkDrift.
  const data = JSON.parse(fs.readFileSync(dodPath(dir), "utf8"));
  data.rows.rules.evidence = "tampered in fresh clone";
  fs.writeFileSync(dodPath(dir), `${JSON.stringify(data, null, 2)}\n`);

  assert.equal(checkDrift(dir).warnings.some((w) => w.code === "dod_edited_outside_cli"), true);
  assert.throws(() => setTryIt(dir, { id: "lab", steps: ["Open /lab"] }), /changed outside kondo/);
  assert.throws(() => deliver(dir, sha), /changed outside kondo/);

  // Restoring from git lets --try and delivery succeed cleanly.
  git(dir, "checkout", "--", ".kondo/cards/lab/dod.json");
  setTryIt(dir, { id: "lab", steps: ["Open /lab"] });
  deliver(dir, sha);
  assert.equal(readItem(dir, "lab").status, "review");
});

test("follow-up 4: corrupt dod.json emits review_without_check; forged data: URI does not pass through inlineShots", () => {
  const { dir, sha } = setup();
  startCheck(dir, { id: "lab" });
  row(dir, "rules", "pass");
  row(dir, "library", "pass");
  row(dir, "persona", "waived", { why: "no screen" });
  deliver(dir, sha);

  // Corrupt dod.json on a delivered 2.2+ card -> emits review_without_check.
  fs.writeFileSync(dodPath(dir), "{not valid json");
  const warnings = checkDrift(dir).warnings;
  assert.ok(warnings.some((w) => w.item === "lab" && w.code === "review_without_check"), "corrupt dod.json triggers review_without_check");

  // Forged data: URI in ledger never passes through DoD inlineShots.
  const forged = "data:image/png;base64,iVBORw0KGgo=";
  const upperForged = "DATA:image/svg+xml;base64,PHN2Zz4=";
  const view = inlineShots(dir, {
    journeys: [{ shots: [forged, upperForged], findings: [{ id: "f1", shot: forged }] }],
  });
  assert.equal(view.journeys[0].shots[0], "");
  assert.equal(view.journeys[0].shots[1], "");
  assert.equal(view.journeys[0].findings[0].shot, "");
});
