// kondo 1.0: fixes from the agent-in-the-loop test (f7).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  initKondo,
  createItem,
  readItem,
  addNote,
  planItem,
  moveItem,
  checkDrift,
  strictFailures,
  captureMemory,
  linkItems,
  shapeItem,
  briefItem,
  getStatus,
  getItemDetail,
  recallMemory,
  similarCards,
  updateItemFields,
  stemWord,
  mergeItems,
} from "./core.mjs";
import { runCli } from "./kondo.mjs";
import { buildUiPayload } from "./ui.mjs";

function seed() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo7-test-"));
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

const commitAll = (dir, msg = "ledger") => {
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", msg], { cwd: dir, stdio: "ignore" });
};

const SAID = "ok, pode seguir";
const PLAN = "## Goal\nShip it.\n\n## Approach\nThe simple way.\n\n## Tasks\n- [ ] Build it\n\n## Tests\n- [ ] It works";
const PLAN_PROVEN = "## Goal\nShip it.\n\n## Approach\nThe simple way.\n\n## Tasks\n\n## Tests\n- [x] It works — evidence: node --test → 1 pass";
const codesOf = (list, id) => list.filter((w) => w.item === id).map((w) => w.code);
const cardFile = (dir, id) => path.join(dir, ".kondo", "cards", id, `${id}.md`);

function makeBuilding(dir, id) {
  createItem(dir, { id, title: id, summary: "S", status: "shaping", userSaid: SAID });
  shapeItem(dir, { id, text: "Shape." });
  planItem(dir, { id, text: PLAN });
  moveItem(dir, { id, to: "ready" });
  moveItem(dir, { id, to: "building", force: true, why: "test setup" });
  planItem(dir, { id, text: PLAN_PROVEN });
}

// A decision during building, then the Design rewritten for it: the card waits for the user's choice.
function makeDeliveredScopeCase(dir, id) {
  makeBuilding(dir, id);
  const extra = captureMemory(dir, { id, type: "decision", text: "Também filtrar por data", userSaid: "quero também por data" });
  shapeItem(dir, { id, text: "Status e data." });
  addNote(dir, { id, note: "checked" });
  return extra.memoryId;
}

test("f7 #1: shape --mark in building/review with a newer decision needs the user's words; idea/shaping/ready unchanged", () => {
  const { dir } = seed();
  makeBuilding(dir, "b");
  captureMemory(dir, { id: "b", type: "decision", text: "Outra regra", userSaid: "decidido" });
  assert.throws(() => shapeItem(dir, { id: "b", mark: true, note: "ainda vale" }), /is in building and has 1 decision\(s\) newer than its Design.*--user-said.*rewrite the Design.*design_outdated/);
  assert.equal(checkDrift(dir).warnings.some((w) => w.item === "b" && w.code === "design_outdated"), true, "nothing was stamped");
  const out = runCli(["shape", "b", "--mark", "--note", "ainda vale", "--user-said", "o desenho ainda vale", "--repo", dir]);
  assert.equal(out.code, 0);
  assert.match(readItem(dir, "b").log.at(-1), /design marked by=user via=chat "o desenho ainda vale"/);
  // Nothing newer than the Design: --mark stays the agent's.
  assert.equal(shapeItem(dir, { id: "b", mark: true, note: "revisto" }).marked, true);
  // shaping: unchanged behaviour.
  createItem(dir, { id: "s", title: "S", summary: "S", status: "shaping", userSaid: SAID });
  shapeItem(dir, { id: "s", text: "Forma." });
  captureMemory(dir, { id: "s", type: "decision", text: "Mudou", userSaid: "decidido" });
  assert.equal(shapeItem(dir, { id: "s", mark: true, note: "ainda vale" }).marked, true);
});

test("f7 #2: check flags Log lines and user-attributed memory lines added by hand (write witness); CLI writes pass", () => {
  const { dir } = seed();
  makeBuilding(dir, "a");
  commitAll(dir);
  captureMemory(dir, { id: "a", type: "decision", text: "Via CLI", userSaid: "sim", noDesignChange: "texto" });
  addNote(dir, { id: "a", note: "Nota do agente" });
  let res = checkDrift(dir);
  assert.deepEqual(codesOf(res.warnings, "a").filter((c) => c === "edited_outside_cli"), [], "kondo writes are witnessed");
  assert.ok(fs.existsSync(path.join(dir, ".kondo", ".cache", "written.jsonl")));
  // A decision attributed to the user, written by hand.
  const file = cardFile(dir, "a");
  const forged = fs.readFileSync(file, "utf8").replace("## Log\n", "## Log\n").replace(/(## Decisions\n(?:- .*\n)*)/, `$1- 2026-12-12: [decision] Forjada. (user, chat "sim") ^zz99\n`);
  fs.writeFileSync(file, forged);
  res = checkDrift(dir);
  const w = res.warnings.find((x) => x.item === "a" && x.code === "edited_outside_cli");
  assert.ok(w, "the forged decision is flagged");
  assert.match(w.message, /Forjada/);
  assert.ok(strictFailures(dir, res).some((x) => x.item === "a" && x.code === "edited_outside_cli"));
  // A forged Log line too; an agent memory line written by hand is not the user's (not flagged).
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/- [^\n]*Forjada[^\n]*\n/, "").replace(/\s*$/, `\n- 2026-12-12: answered "Q?" by=user via=chat "sim"\n`));
  assert.match(checkDrift(dir).warnings.find((x) => x.item === "a" && x.code === "edited_outside_cli").message, /answered "Q\?"/);
  // Without the journal (a fresh clone): only a warning, not a strict failure.
  fs.rmSync(path.join(dir, ".kondo", ".cache", "written.jsonl"));
  res = checkDrift(dir);
  assert.deepEqual(codesOf(res.warnings, "a").filter((c) => ["edited_outside_cli", "unverified_lines"].includes(c)), ["unverified_lines"]);
  assert.ok(!strictFailures(dir, res).some((x) => x.code === "unverified_lines"));
  // An untracked card written entirely by hand, with the journal present: flagged.
  createItem(dir, { id: "ok", title: "Ok", summary: "S" });
  fs.mkdirSync(path.join(dir, ".kondo", "cards", "hand"), { recursive: true });
  fs.writeFileSync(cardFile(dir, "hand"), '---\nid: hand\ntitle: H\nsummary: S\nstatus: idea\n---\n\n## Log\n- 2026-12-12: new -> idea by=user via=chat "eu"\n');
  res = checkDrift(dir);
  assert.ok(codesOf(res.warnings, "hand").includes("edited_outside_cli"));
  assert.ok(!codesOf(res.warnings, "ok").includes("edited_outside_cli"), "a card created by kondo is witnessed");
});

test("f7 #3/#4/#9: delivered scope — show/brief/check agree, name the follow-up, and recall marks what was not delivered", () => {
  const { dir, sha } = seed();
  const extra = makeDeliveredScopeCase(dir, "a");
  // #9: building with the Design rewritten: the brief says the Plan is older.
  const before = runCli(["brief", "a", "--repo", dir]).out;
  assert.match(before, /^OUTDATED: Design changed during building/);
  assert.match(before, /Plan: .*plan_seq \d+, older than the Design \(design_seq \d+\): it describes the implemented scope/);
  createItem(dir, { id: "b", title: "B", summary: "S" });
  linkItems(dir, { id: "b", type: "follows", other: "a", why: "o resto" }); // pending (agent)
  const moved = runCli(["move", "a", "review", "--ref", `commit:${sha}`, "--user-said", "entrega o que já fez", "--repo", dir]);
  assert.equal(moved.code, 0, moved.out);
  // #4: the delivery names what it leaves out and how to record it.
  assert.match(moved.out, /Delivered: scope of the Design up to seq \d+; the rest continues in b\./);
  assert.match(moved.out, new RegExp(`Not delivered here .*\\^${extra}`));
  assert.match(moved.out, new RegExp(`kondo capture a --type info "Not delivered here: moved to b\\." --replaces \\^${extra} --user-said`));
  // #3: show, brief and check agree.
  const show = runCli(["show", "a", "--repo", dir]).out;
  assert.match(show, /^Up to date$/m);
  assert.doesNotMatch(show, /OUTDATED/);
  assert.match(show, /Plan: .*older than the Design \(design_seq \d+\): it describes the delivered scope/);
  assert.match(show, /Delivered: scope of the Design up to seq \d+; the rest continues in b \(link pending\)/);
  const brief = runCli(["brief", "a", "--repo", dir]).out;
  assert.match(brief, /^Up to date/);
  assert.doesNotMatch(brief, /OUTDATED/);
  assert.match(brief, /Delivered: scope of the Design up to seq \d+; the rest continues in b \(link pending\)/);
  assert.equal(briefItem(dir, "a").state.plan.outdated, false);
  assert.deepEqual(codesOf(checkDrift(dir).warnings, "a").filter((c) => /outdated/.test(c)), []);
  linkItems(dir, { id: "b", type: "follows", other: "a", confirm: true, userSaid: "sim" });
  assert.match(runCli(["show", "a", "--repo", dir]).out, /the rest continues in b$/m);
  assert.deepEqual(getItemDetail(dir, "a").item.delivered.followUps, [{ id: "b", pending: false }]);
  // Recall marks the decision that went to the follow-up.
  moveItem(dir, { id: "a", to: "done", userSaid: "aprovado" });
  const rec = recallMemory(dir, { query: "data" });
  const line = rec.groups.find((g) => g.id === "a").lines.find((l) => l.id === extra);
  assert.equal(line.undelivered, true);
  assert.match(runCli(["recall", "data", "--repo", dir]).out, /\[not delivered: after the delivered scope, moved on\]/);
  // Once the agent records where it went (the suggested line), the decision is struck and leaves recall.
  captureMemory(dir, { id: "a", type: "info", text: "Not delivered here: moved to b.", replaces: extra, userSaid: "entrega o que já fez" });
  assert.ok(!recallMemory(dir, { query: "filtrar data" }).groups.some((g) => g.lines.some((l) => l.id === extra)));
});

test("f7 #5: next is cleared on delivery (review) and on done", () => {
  const { dir, sha } = seed();
  makeBuilding(dir, "a");
  updateItemFields(dir, { id: "a", next: "Terminar o filtro" });
  addNote(dir, { id: "a", note: "checked" });
  moveItem(dir, { id: "a", to: "review", ref: `commit:${sha}` });
  assert.equal(readItem(dir, "a").next, "");
  updateItemFields(dir, { id: "a", next: "Esperar ok" });
  moveItem(dir, { id: "a", to: "done", userSaid: "aprovado" });
  assert.equal(readItem(dir, "a").next, "");
});

test("f7 #6: proposed links show up in what needs the user (status and the board state)", () => {
  const { dir } = seed();
  createItem(dir, { id: "a", title: "A", summary: "S" });
  createItem(dir, { id: "b", title: "B", summary: "S" });
  linkItems(dir, { id: "b", type: "follows", other: "a", why: "continua" });
  assert.deepEqual(getStatus(dir).needsYou.links, [{ id: "b", title: "B", type: "follows", other: "a" }]);
  assert.match(runCli(["status", "--repo", dir]).out, /Needs you · confirm links \(1\):\n {2}- b: B — follows a \(proposed; kondo link b --follows a --confirm\|--reject --user-said "\.\.\."\)/);
  assert.deepEqual(buildUiPayload(dir).needsYou.links.map((l) => l.id), ["b"]);
  linkItems(dir, { id: "b", type: "follows", other: "a", confirm: true, userSaid: "sim" });
  assert.deepEqual(getStatus(dir).needsYou.links, []);
});

test("f7 #7: recall matches any term and tolerates simple inflections (pt/en)", () => {
  const { dir } = seed();
  createItem(dir, { id: "f", title: "Filtro", summary: "S" });
  captureMemory(dir, { id: "f", type: "info", text: "GET /todos filtra por data de criação" });
  captureMemory(dir, { id: "f", type: "info", text: "Exporting the report as CSV" });
  captureMemory(dir, { id: "f", type: "info", text: "Notificação por e-mail" });
  assert.equal(recallMemory(dir, { query: "filtros por datas" }).count, 1);
  assert.equal(recallMemory(dir, { query: "filtrar" }).count, 1);
  assert.equal(recallMemory(dir, { query: "exportar relatório" }).count, 1, "export ~ exporting; any term");
  assert.equal(recallMemory(dir, { query: "notificações" }).count, 1);
  assert.deepEqual(recallMemory(dir, { query: "por" }).terms, ["por"], "a query of common words only keeps them");
  assert.deepEqual(recallMemory(dir, { query: "filtros por datas" }).terms, ["filtros", "datas"]);
  assert.equal(stemWord("filtros"), stemWord("filtrar"));
  assert.equal(stemWord("decisões"), stemWord("decisão"));
  assert.equal(stemWord("exporting"), stemWord("exported"));
});

test("f7 #8: one shared common word is not a similar card; two distinct meaningful terms are", () => {
  const { dir } = seed();
  createItem(dir, { id: "csv", title: "Exportar tarefas em CSV", summary: "Permitir baixar a lista de tarefas como CSV." });
  createItem(dir, { id: "data", title: "Filtro por data nas tarefas", summary: "GET /todos filtra tarefas por data de criação." });
  assert.deepEqual(similarCards(dir, { title: "Arquivar tarefas", summary: "Permitir arquivar tarefas antigas." }), []);
  assert.deepEqual(similarCards(dir, { title: "Exportar tarefas", summary: "Baixar as tarefas em CSV." }).map((s) => s.id), ["csv"]);
});

test("f7 #10: building -> done says to deliver first", () => {
  const { dir } = seed();
  makeBuilding(dir, "a");
  assert.throws(() => moveItem(dir, { id: "a", to: "done", userSaid: "aprovado" }), /from building to done: deliver first \(kondo move a review --ref/);
});

test("f7 #11: [write now] is not shown on done or archived cards, and status --help explains it", () => {
  const { dir, sha } = seed();
  makeBuilding(dir, "a");
  addNote(dir, { id: "a", note: "checked" });
  moveItem(dir, { id: "a", to: "review", ref: `commit:${sha}` });
  moveItem(dir, { id: "a", to: "done", userSaid: "aprovado" });
  createItem(dir, { id: "i", title: "I", summary: "S" });
  const out = runCli(["status", "--all", "--repo", dir]).out;
  assert.match(out, /- i: I — S \[write now\]/);
  assert.match(out, /- a: a — S$/m);
  assert.match(runCli(["status", "--help"]).out, /\[write now\] \/ \[focus now\] = an agent\s+wrote \(or focused\) the card in the last 15 min/);
});

// --- Cross review (f7b) ---------------------------------------------------------------------------

const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
const witnessFile = (dir) => path.join(dir, ".kondo", ".cache", "written.jsonl");

test("f7b #1: a card moved under merged/ is compared with its HEAD version by id, not by path", () => {
  const { dir } = seed();
  createItem(dir, { id: "dest", title: "Destino", summary: "S", status: "shaping", userSaid: SAID });
  createItem(dir, { id: "orig", title: "Origem", summary: "S", status: "shaping", userSaid: SAID });
  captureMemory(dir, { id: "orig", type: "decision", text: "Decidido na origem", userSaid: "sim" });
  commitAll(dir);
  fs.rmSync(witnessFile(dir)); // a fresh clone: the lines in HEAD have no local witness
  mergeItems(dir, { origin: "orig", into: "dest", userSaid: "pode fundir" });
  assert.ok(fs.existsSync(path.join(dir, ".kondo", "cards", "dest", "merged", "orig", "orig.md")));
  const res = checkDrift(dir);
  assert.deepEqual(codesOf(res.warnings, "orig").filter((c) => ["edited_outside_cli", "unverified_lines"].includes(c)), [], "lines already in HEAD are not new");
});

test("f7b #2: lines brought by a merge in progress (MERGE_HEAD) are not flagged; a forged one still is", () => {
  const { dir } = seed();
  createItem(dir, { id: "a", title: "A", summary: "S", status: "shaping", userSaid: SAID });
  commitAll(dir);
  const main = git(dir, "rev-parse", "--abbrev-ref", "HEAD").trim();
  git(dir, "checkout", "-q", "-b", "other");
  captureMemory(dir, { id: "a", type: "decision", text: "Decidido no outro clone", userSaid: "sim" });
  commitAll(dir, "other clone");
  git(dir, "checkout", "-q", main);
  fs.writeFileSync(witnessFile(dir), ""); // this clone's journal never saw that write
  git(dir, "merge", "--no-commit", "--no-ff", "other");
  assert.ok(fs.existsSync(path.join(dir, ".git", "MERGE_HEAD")));
  assert.deepEqual(codesOf(checkDrift(dir).warnings, "a").filter((c) => c === "edited_outside_cli"), []);
  const file = cardFile(dir, "a");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/\s*$/, `\n- 2026-12-12: answered "Q?" by=user via=chat "forjado"\n`));
  assert.match(checkDrift(dir).warnings.find((w) => w.item === "a" && w.code === "edited_outside_cli").message, /forjado/);
});

test("f7b #5: a new card file written by hand and staged (git add) is checked against an empty card", () => {
  const { dir } = seed();
  createItem(dir, { id: "ok", title: "Ok", summary: "S" });
  commitAll(dir);
  fs.mkdirSync(path.join(dir, ".kondo", "cards", "hand"), { recursive: true });
  fs.writeFileSync(cardFile(dir, "hand"), '---\nid: hand\ntitle: H\nsummary: S\nstatus: idea\n---\n\n## Log\n- 2026-12-12: new -> idea by=user via=chat "eu"\n');
  git(dir, "add", ".");
  assert.ok(codesOf(checkDrift(dir).warnings, "hand").includes("edited_outside_cli"));
});

test("f7b #3: recall stems keep 4 letters, drop stop words before and after stemming, and join ação/ações", () => {
  const { dir } = seed();
  createItem(dir, { id: "c", title: "C", summary: "S" });
  captureMemory(dir, { id: "c", type: "info", text: "Login com senha" });
  captureMemory(dir, { id: "c", type: "info", text: "Ir para a tela inicial" });
  captureMemory(dir, { id: "c", type: "info", text: "Cada ação fica no histórico" });
  assert.equal(recallMemory(dir, { query: "como exportar" }).count, 0, "\"como\" is a stop word and never matches \"com\"");
  assert.equal(recallMemory(dir, { query: "parar" }).count, 0, "\"parar\" is not \"para\"");
  assert.equal(stemWord("como"), "como");
  assert.equal(stemWord("para"), "para");
  assert.notEqual(stemWord("parar"), stemWord("para"));
  assert.equal(stemWord("ação"), stemWord("ações"));
  assert.equal(recallMemory(dir, { query: "ações" }).count, 1);
  assert.equal(recallMemory(dir, { query: "datas" }).terms.length, 1);
});

test("f7b #4: a --no-design-change decision after the delivered Plan is not 'not delivered'", () => {
  const { dir, sha } = seed();
  makeBuilding(dir, "a");
  const changed = captureMemory(dir, { id: "a", type: "decision", text: "Também por data", userSaid: "sim" }).memoryId;
  const wording = captureMemory(dir, { id: "a", type: "decision", text: "Rótulo Filtrar", userSaid: "sim", noDesignChange: "só texto" }).memoryId;
  shapeItem(dir, { id: "a", text: "Status e data." });
  addNote(dir, { id: "a", note: "checked" });
  const moved = moveItem(dir, { id: "a", to: "review", ref: `commit:${sha}`, userSaid: "entrega o feito" });
  assert.deepEqual(moved.undelivered.map((e) => e.id), [changed]);
  assert.ok(!moved.undelivered.some((e) => e.id === wording));
});

test("approve: records the user's approval of a card already done without one", async () => {
  const { execFileSync } = await import("node:child_process");
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const core = await import("./core.mjs");
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-approve-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  core.initKondo ? core.initKondo(repo) : execFileSync("node", [path.join(import.meta.dirname, "kondo.mjs"), "init", "--repo", repo]);
  const dir = path.join(repo, ".kondo", "cards", "velho");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "velho.md"), "---\nid: velho\ntitle: Velho\nsummary: s\nstatus: done\ndelivery: none\ncreated_at: 2026-11-01\nupdated_at: 2026-11-02\n---\n\n## Log\n- 2026-11-02: building -> done — antes do kondo 1.0\n");
  execFileSync("git", ["add", "-A"], { cwd: repo });
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "base"], { cwd: repo });
  const codes = () => core.checkDrift(repo).warnings.filter((w) => w.item === "velho").map((w) => w.code);
  assert.ok(codes().includes("done_without_approval"));
  assert.match(core.checkDrift(repo).warnings.find((w) => w.code === "done_without_approval").message, /kondo approve velho/);
  assert.throws(() => core.approveDone(repo, { id: "velho" }), /user's call/);
  core.approveDone(repo, { id: "velho", userSaid: "Pode seguir a recomendação" });
  assert.ok(!codes().includes("done_without_approval"));
  assert.ok(!codes().includes("edited_outside_cli"));
  assert.throws(() => core.approveDone(repo, { id: "velho", userSaid: "de novo" }), /already has/);
  fs.rmSync(repo, { recursive: true, force: true });
});
