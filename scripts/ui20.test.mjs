// kondo 2.0 board: the card in one skeleton for every state, the Actions menu, and the Project page
// (.kondo/refs/kondo-2.0-project.md, sections 8.1, 8.2 and the contract in 11.1).
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { initKondo, createItem, shapeItem, planItem, moveItem, addOpenQuestion, captureMemory, addNote, updateItemFields } from "./core.mjs";
import { buildUiPayload, renderBoardHtml } from "./ui.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const PROJECT = () => JSON.parse(fs.readFileSync(path.join(here, "fixtures", "ui20", "project.json"), "utf8"));
const SAID = "ok, pode seguir";
const PLAN = "## Goal\nShip it.\n\n## Approach\nThe simple way.\n\n## Tasks\n- [ ] Build it\n\n## Tests\n- [ ] It works";
const PLAN_BUILDING = "## Goal\nShip it.\n\n## Tasks\n- [x] Route\n- [/] Redirect\n- [ ] Docs\n\n## Tests\n- [ ] Opens without login\n- [x] Redirects — evidence: curl -I /c/12 → 301";
const PLAN_PROVEN = "## Goal\nShip it.\n\n## Approach\nThe simple way.\n\n## Tasks\n- [x] Build it\n- [x] ~~Migrate~~ — skipped: nobody\n\n## Tests\n- [x] It works — evidence: node --test → 1 pass";

function seed() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-ui20-"));
  for (const args of [["init"], ["config", "user.email", "test@example.com"], ["config", "user.name", "Test User"]]) execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "README.md"), "# Test\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  initKondo(dir);
  return { dir, sha };
}
function makeReady(dir, id) {
  createItem(dir, { id, title: id, summary: `Summary of ${id}`, status: "shaping", userSaid: SAID });
  shapeItem(dir, { id, text: "Shape." });
  planItem(dir, { id, text: PLAN });
  moveItem(dir, { id, to: "ready" });
}
function makeBuilding(dir, id, plan = PLAN_BUILDING) {
  makeReady(dir, id);
  moveItem(dir, { id, to: "building", force: true, why: "test setup" });
  planItem(dir, { id, text: plan });
}

// One ledger with a card in every state.
function ledger() {
  const { dir, sha } = seed();
  createItem(dir, { id: "idea1", title: "An idea", summary: "The idea's problem" });
  addOpenQuestion(dir, { id: "idea1", question: "Who is it for?", options: ["Students"] });
  captureMemory(dir, { id: "idea1", type: "discussion", text: "Talked about it." });
  createItem(dir, { id: "shp", title: "Shaping card", summary: "The shaping problem", status: "shaping", userSaid: SAID });
  addOpenQuestion(dir, { id: "shp", question: "Free or paid?" });
  shapeItem(dir, { id: "shp", text: "A shape." });
  makeReady(dir, "r1");
  makeReady(dir, "r2");
  makeBuilding(dir, "bld");
  addOpenQuestion(dir, { id: "bld", question: "Which redirect code?" });
  makeBuilding(dir, "rev", PLAN_PROVEN);
  addNote(dir, { id: "rev", note: "Opened the page in a browser." });
  moveItem(dir, { id: "rev", to: "review", ref: `commit:${sha}`, note: "tests pass" });
  makeBuilding(dir, "dn", PLAN_PROVEN);
  moveItem(dir, { id: "dn", to: "review", ref: `commit:${sha}`, note: "checked" });
  moveItem(dir, { id: "dn", to: "done", userSaid: "aprovado" });
  createItem(dir, { id: "arc", title: "Archived", summary: "Set aside" });
  moveItem(dir, { id: "arc", to: "archived", note: "not now" });
  return { dir, sha };
}

// The board script in a VM with a minimal DOM (the same harness as kondo.test.mjs).
function runBoard(html, extra = {}) {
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
    location: { hash: extra.hash || "", pathname: "/", search: "" },
    history: { replaceState() {} },
    document: {
      documentElement: { dataset: {} }, body: { classList: { add() {}, remove() {} } }, activeElement: null,
      getElementById(id) { return (els[id] ||= makeEl(id)); }, createElement(tag) { return makeEl(tag); },
      querySelector() { return null; }, querySelectorAll() { return []; }, addEventListener() {},
    },
    navigator: {}, setTimeout() { return 0; }, clearTimeout() {}, console,
    ...(extra.fetch ? { fetch: extra.fetch } : {}),
  });
  vm.runInContext(script, ctx);
  return { els, ctx };
}
const sheetOf = (run, id) => {
  vm.runInContext(`openCard(${JSON.stringify(id)});`, run.ctx);
  return run.els.sheet.innerHTML;
};
const bodyOf = (sheet) => sheet.slice(sheet.indexOf('<div class="sb '));
const menuOf = (sheet) => {
  const m = sheet.match(/<div class="menu" role="menu"[^>]*>([\s\S]*?)<\/div><\/details>/);
  return m ? [...m[1].matchAll(/data-act="([^"]+)"(?: data-v="([^"]+)")?>([^<]+)</g)].map((x) => `${x[1]}${x[2] ? `:${x[2]}` : ""}`) : null;
};
// The body markers, in the order the skeleton sets: what waits for you, the stage, the checklist, Memory, folded.
function assertOrder(sheet, markers, label) {
  const body = bodyOf(sheet);
  let last = -1;
  for (const m of markers) {
    const i = body.indexOf(m);
    assert.ok(i >= 0, `${label}: ${m} is in the body`);
    assert.ok(i > last, `${label}: ${m} comes after the previous block`);
    last = i;
  }
}

test("2.0 card: one skeleton for every state, in order, with one primary action", () => {
  const { dir, sha } = ledger();
  const run = runBoard(renderBoardHtml(buildUiPayload(dir)));
  const order = {
    idea1: ['id="qsec"', "<h3>Similar cards", 'class="shape', 'id="memsec"', 'class="more"'],
    shp: ['id="qsec"', 'class="shape', '<section class="exit" aria-label="Ready when"', 'id="memsec"', 'class="more"'],
    r2: ['class="planblk"', 'class="pl-tasks"', 'class="pl-tests"', '<section class="exit" aria-label="Start when"', 'id="memsec"', 'data-sec="shape"', 'data-sec="graph"', 'data-sec="history"'],
    bld: ['id="qsec"', "<h3>Now</h3>", 'class="planblk"', 'class="pl-tasks"', '<section class="exit" aria-label="Review when"', 'id="memsec"', 'data-sec="shape"'],
    rev: ['class="report"', 'id="memsec"', 'data-sec="shape"', 'data-sec="history"'],
    dn: ["<h3>Outcome</h3>", "<h3>Approval</h3>", 'id="memsec"', 'data-sec="history"'],
    arc: ["<h3>Outcome</h3>", "<h3>Where it went</h3>", 'id="memsec"', 'data-sec="history"'],
  };
  for (const [id, markers] of Object.entries(order)) {
    const sheet = sheetOf(run, id);
    assertOrder(sheet, markers, id);
    // Header: area and id, the Actions menu, close; title; summary; state with the primary; the stages.
    const head = sheet.slice(0, sheet.indexOf('<div class="sb '));
    for (const m of ['class="crumb"', 'class="actmenu"', 'data-act="close-detail"', 'id="dtitle"', 'class="sum"', 'class="statepill"', 'class="rail2']) assert.ok(head.includes(m), `${id}: header has ${m}`);
    assert.equal((head.match(/class="btn primary big"/g) || []).length, ["dn", "arc"].includes(id) ? 0 : 1, `${id}: one primary action`);
  }
  // The primary of each state.
  assert.match(sheetOf(run, "idea1"), /data-act="accept"[^>]*>Accept to shaping</);
  assert.match(sheetOf(run, "shp"), /data-act="ready"[^>]*>Move to Ready</);
  assert.match(sheetOf(run, "r1"), /data-act="start"[^>]*>Start building</);
  // 2.2: Building's primary follows the Definition of done (not checked yet: Check for review), and still
  // names what blocks Review, as the 2.0 "Move to review" did.
  assert.match(sheetOf(run, "bld"), /data-tip="Not yet: [^"]*In chat: kondo dod bld --start"><button type="button" class="btn primary big" disabled>Check for review</);
  const rev = sheetOf(run, "rev");
  assert.match(rev, /<span class="pacts"><button type="button" class="btn big" data-act="sendback-open">Send back…<\/button><button type="button" class="btn primary big" data-act="approve">Approve<\/button><\/span>/, "Approve and Send back side by side at the top");

  // Building: Now is the task in progress; Review when is the Definition of done (2.2): the six rows, with
  // the tests inside the second and the evidence prompt in the row.
  const bld = sheetOf(run, "bld");
  assert.match(bld, /<h3>Now<\/h3><p class="big">Redirect<\/p>/, "the task in progress");
  assert.match(bld, /The task in progress, from the Plan\./);
  const exit = bld.match(/<section class="exit" aria-label="Review when"[^>]*>[\s\S]*?<\/section>/)[0];
  const rows = [...exit.matchAll(/<div class="dtop"><span>([A-Z][a-zA-Z ]+?) <span class="exm">/g)].map((m) => m[1]);
  assert.deepEqual(rows, ["Tasks closed", "Plan tests with evidence", "Design and Plan up to date", "Project rules", "Library reuse", "Persona journey"]);
  assert.match(exit, /Plan tests with evidence[\s\S]*<ul class="tests">[\s\S]*<code>curl -I \/c\/12 → 301<\/code>/, "the tests and their evidence live inside the row");
  assert.match(exit, /kondo test bld --pass 1/, "missing evidence has its prompt inside the row");
  assert.match(bld, /data-tip="Not yet: 1 test without evidence\nSee “Review when” below\.\nIn chat: kondo dod bld --start"/, "the same gates as before; the tip points to the checklist");
  assert.match(bld, /class="tpill doing">doing</, "Building keeps the task states");

  // Review: the Build report.
  const report = rev.match(/<section class="report"[\s\S]*?<\/section>/)[0];
  assert.match(report, new RegExp(`Delivered as <code>commit:${sha}</code>`));
  const rrows = [...report.matchAll(/<details class="rrow"[^>]*><summary><span class="rst (ok|wait|note)"[^>]*>[^<]*<\/span><b>([^<]+)<\/b>/g)].map((m) => m[2]);
  // 2.2/2.3 (section 7.2): the check adds Project rules, Library and Persona journeys before the notes.
  assert.deepEqual(rrows, ["What was done", "Automated checks from the Plan", "Project rules", "Library", "Persona journeys", "Agent notes"]);
  assert.match(report, /1 done · 1 skipped/);
  assert.match(report, /<s>Migrate<\/s> <span class="sm">skipped: nobody<\/span>/);
  assert.match(report, /<code>node --test → 1 pass<\/code>/);
  assert.match(report, /<li>tests pass<\/li>/, "the delivery note is an agent note");
  assert.match(report, /<li>Opened the page in a browser\.<\/li>/);
});

test("2.0 card: what left the card is gone, and every action left is in the Actions menu", () => {
  const { dir } = ledger();
  const run = runBoard(renderBoardHtml(buildUiPayload(dir)));
  const gone = [/The problem/, /<h3>Discussion/, /data-form="discuss"/, /Accepted into Shaping/, /<h3>Queue/, /data-form="progress"/, /What’s missing/, /What the agent verified/, /data-act="goq"/, /Go to the first question/, /Agent brief/, /data-act="brief"/, /class="sact"/, /bignum/, /waitrow/];
  for (const id of ["idea1", "shp", "r1", "r2", "bld", "rev", "dn", "arc"]) {
    const sheet = sheetOf(run, id);
    for (const re of gone) assert.doesNotMatch(sheet, re, `${id}: ${re} left the card`);
    // Hold and Area live only in the menu.
    const outside = sheet.replace(/<details class="actmenu">[\s\S]*?<\/details>/, "");
    assert.doesNotMatch(outside, /data-act="(hold|area-open|link-open|merge-open|discard|back|rank-up|reopen)"/, `${id}: secondary actions only in the menu`);
  }
  assert.doesNotMatch(sheetOf(run, "bld"), /<h3>Delivery<\/h3>/, "no Delivery section in Building");
  assert.doesNotMatch(sheetOf(run, "r1"), /class="tpill/, "no 'to do' pill on Ready tasks");
  assert.doesNotMatch(sheetOf(run, "rev"), /class="pl-tasks"|class="pl-tests"|class="cols2 plcols"/, "no Tasks/Tests columns in Review");
  const idea = sheetOf(run, "idea1");
  assert.equal((idea.match(/The idea&#39;s problem/g) || []).length, 2, "the summary only in the header (text and title attribute)");
  assert.match(idea, /Talked about it\./, "the discussion is in Memory");
  // History keeps the acceptance into Shaping.
  vm.runInContext('E.sec.add("history"); openCard("shp");', run.ctx);
  assert.match(run.els.sheet.innerHTML, /<details data-sec="history" open>[\s\S]*Stage · (Idea → )?Shaping/, "the acceptance stays in History");
});

test("2.0 card: the Actions menu holds what applies in each state", () => {
  const { dir } = ledger();
  const run = runBoard(renderBoardHtml(buildUiPayload(dir)));
  const expect = {
    idea1: ["hold", "ask-open", "link-open", "merge-open", "area-open", "discard"],
    shp: ["hold", "ask-open", "link-open", "merge-open", "area-open", "back:idea", "discard"],
    r1: ["hold", "link-open", "area-open", "back:shaping", "discard"],
    r2: ["rank-up", "hold", "link-open", "area-open", "back:shaping", "discard"],
    bld: ["hold", "ask-open", "link-open", "area-open", "back:ready", "discard"],
    rev: ["hold", "ask-open", "link-open", "area-open"],
    dn: ["link-open", "area-open", "back:building"],
    arc: ["area-open", "reopen"],
  };
  for (const [id, acts] of Object.entries(expect)) assert.deepEqual(menuOf(sheetOf(run, id)), acts, id);
  assert.match(sheetOf(run, "idea1"), /data-act="discard">Discard…</);
  assert.match(sheetOf(run, "bld"), /data-act="discard">Archive…</);
  assert.match(sheetOf(run, "dn"), /data-act="back" data-v="building">Reopen to building…</);
  assert.match(sheetOf(run, "arc"), /data-act="reopen">Reopen as idea</);
  assert.doesNotMatch(sheetOf(run, "idea1"), /move to ready/i, "an idea never offers Ready");
  // A card on hold: the menu offers no second hold; Resume is the primary.
  updateItemFields(dir, { id: "bld", hold: "waiting for the API", resumeWhen: "the key arrives", userSaid: SAID });
  const held = runBoard(renderBoardHtml(buildUiPayload(dir)));
  const sheet = sheetOf(held, "bld");
  assert.ok(!menuOf(sheet).includes("hold"));
  assert.match(sheet, /data-act="release"[^>]*>Resume</);
  // Static snapshot: the menu's question dialog shows the command.
  vm.runInContext('openAsk(BY["bld"]);', run.ctx);
  assert.match(run.els.mbody.innerHTML, /kondo ask bld --question/);
});

test("2.0 card: the queue position goes into the state line", () => {
  const { dir } = ledger();
  const run = runBoard(renderBoardHtml(buildUiPayload(dir)));
  assert.match(sheetOf(run, "r1"), /<span class="statepill">Ready to build · #1 in the queue · 0 days<\/span>/);
  assert.match(sheetOf(run, "r2"), /<span class="statepill">Ready to build · #2 in the queue · 0 days<\/span>/);
});

test("2.0 Project page: Needs you, sidebar, rows with strength, state, scope, origin and briefs", () => {
  const { dir } = seed();
  const p = buildUiPayload(dir);
  p.project = PROJECT();
  const run = runBoard(renderBoardHtml(p), { hash: "#project" });
  assert.match(run.els.nav.innerHTML, /data-v="project" aria-current="page"[^>]*>Project <span class="pill y"[^>]*>3<\/span>/, "#project opens the page; the yellow count is the pending items");
  const page = run.els.view.innerHTML;
  assert.match(page, /<h1>Project<\/h1>/);
  // Needs you on top, with the note that the agent also asks in chat.
  assert.ok(page.indexOf("Needs you") < page.indexOf('class="pcols"'));
  assert.match(page, /also raises these at the start of a session and asks in chat/);
  // Sidebar.
  const side = page.match(/<nav class="pside"[\s\S]*?<\/nav>/)[0];
  assert.deepEqual([...side.matchAll(/data-v="([a-z]+)"/g)].map((m) => m[1]), ["all", "overview", "personas", "glossary", "rules", "arch", "practices", "files"]);
  assert.deepEqual([...side.matchAll(/data-act="psec" data-v="[a-z]+"(?: aria-current="true")?>([A-Za-z]+)/g)].map((m) => m[1]), ["All", "Overview", "Personas", "Glossary", "Guidelines", "Architecture", "Practices", "Files"]);
  assert.match(side, /Last audit Dec 14 · <code>914e849<\/code>/);
  // A rule row: MUST, scope, origin with the user's words, id, state and briefs.
  const r7 = page.match(/<li class="pent [^"]*" data-rule="r7k2">[\s\S]*?<\/li>/)[0];
  assert.match(r7, /<span class="pmust">MUST<\/span>/);
  assert.match(r7, /<span class="pchip ">conteudo<\/span>/);
  assert.match(r7, /from <b>painel-modal-exploracao \^w6o7<\/b> · <q>quero que todo painel abra em tela cheia<\/q>/);
  assert.match(r7, /<span class="pid">r7k2<\/span><span class="pchip ok">Active<\/span><span class="sm">in 6 briefs<\/span>/);
  const r4 = page.match(/data-rule="r4qa">[\s\S]*?<\/li>/)[0];
  assert.match(r4, /SHOULD[\s\S]*Proposed/);
  assert.match(r4, /inferred from \^m2c1/);
  assert.match(page, /data-rule="r1zz">[\s\S]*?whole project[\s\S]*?replaced by r5tt[\s\S]*?Retired/);
  assert.match(page, /<h2 id="ph-rules">Guidelines<\/h2>[\s\S]*?1 must · 0 should/);
  // Practices: the project's group, then kondo defaults; an off default says so.
  const practices = page.match(/<section class="psec" id="p-practices"[\s\S]*?<\/section>/)[0];
  assert.ok(practices.indexOf("This project") < practices.indexOf("kondo defaults"));
  assert.match(practices, /Cores só pelas variáveis <code>--ui-\*<\/code>/, "backticks become code");
  assert.match(practices, /<details class="pkds"><summary>2 kondo defaults · 1 must<span/, "the defaults fold, closed, with their count");
  const k01 = practices.match(/data-rule="k01">[\s\S]*?<\/li>/)[0];
  assert.doesNotMatch(k01, /whole project|kondo default|pchip ok/, "no scope or seal repeated on a default line");
  assert.match(practices, /data-rule="k04">[\s\S]*?turned off[\s\S]*?Off/);
  // Personas, glossary, architecture, files.
  assert.match(page, /Iniciante em ML<\/h3><span class="pchip attn">Inferred · not research<\/span>/);
  assert.match(page, /Praticante de ML<\/h3><span class="pchip ok">Confirmed by you<\/span>/);
  assert.match(page, /<s>Bloco<\/s>, <s>Bloco de Conteúdo<\/s>/);
  assert.match(page, /Decision <b>\^x8a1<\/b> in <b>infra-producao-e-login<\/b>/);
  assert.match(page, /<code>\.kondo\/project\/practices\.md<\/code>/);
  // One section at a time from the sidebar.
  vm.runInContext('ACT.psec({ dataset: { v: "glossary" } });', run.ctx);
  const one = run.els.view.innerHTML;
  assert.match(one, /id="p-glossary"/);
  assert.doesNotMatch(one, /id="p-rules"|id="p-personas"/);
});

test("2.0 Project page: pending buttons POST the contract's path and body; the snapshot only shows the command", async () => {
  const { dir } = seed();
  const p = buildUiPayload(dir);
  p.project = PROJECT();
  // Snapshot: disabled buttons with the command as the tip; no action wired.
  const snap = runBoard(renderBoardHtml(p), { hash: "#project" });
  const sp = snap.els.view.innerHTML;
  assert.doesNotMatch(sp, /data-act="pending"/);
  assert.match(sp, /<span class="pcmd" tabindex="0" data-tip="In chat: kondo rule accept r4qa --must --user-said &quot;&lt;what the user said&gt;&quot;"><button type="button" class="btn sml" disabled>Accept as MUST<\/button><\/span>/);

  // Live: each button posts api.path with api.body and re-renders with the project that comes back.
  const calls = [];
  const after = PROJECT();
  after.pending = after.pending.slice(1);
  after.rules.find((r) => r.id === "r4qa").state = "active";
  const fetch = async (url, init) => {
    calls.push({ url, method: init.method, body: JSON.parse(init.body), token: init.headers["X-Kondo-Token"] });
    return { ok: true, status: 200, json: async () => ({ ok: true, project: after }) };
  };
  const live = runBoard(renderBoardHtml(p, { interactive: true, csrfToken: "b".repeat(64) }), { hash: "#project", fetch });
  const lp = live.els.view.innerHTML;
  assert.match(lp, /data-act="pending" data-i="0" data-j="1" data-tip="In chat: kondo rule accept r4qa --must/);
  await vm.runInContext('ACT.pending({ dataset: { i: "0", j: "1" } })', live.ctx);
  assert.deepEqual(calls, [{ url: "/api/project/rules/r4qa", method: "POST", body: { action: "accept", strength: "must" }, token: "b".repeat(64) }]);
  assert.match(live.els.nav.innerHTML, /Project <span class="pill y"[^>]*>2<\/span>/, "re-rendered with the returned project");
  assert.doesNotMatch(live.els.view.innerHTML, /data-pending="r4qa"/);
  assert.match(live.els.view.innerHTML, /data-rule="r4qa">[\s\S]*?Active/);
  // Terms and personas use their own routes.
  await vm.runInContext('ACT.pending({ dataset: { i: "0", j: "1" } })', live.ctx);
  assert.deepEqual(calls[1], { url: "/api/project/terms/t1", method: "POST", body: { action: "synonym" }, token: "b".repeat(64) });
  // A path outside /api/project/ is never posted: the board shows the command instead.
  vm.runInContext('model.project = ' + JSON.stringify(PROJECT()) + '; render();', live.ctx);
  assert.match(live.els.view.innerHTML, /<span class="pcmd" tabindex="0" data-tip="In chat: kondo persona reject p1"><button type="button" class="btn sml" disabled>Elsewhere/);
  await vm.runInContext('ACT.pending({ dataset: { i: "2", j: "1" } })', live.ctx);
  assert.equal(calls.length, 2);
  assert.match(live.els.mbody.innerHTML, /kondo persona reject p1/);
});

test("2.0 Project page: an empty project explains the audit; no DATA.project reads as empty", () => {
  const { dir } = seed();
  const p = buildUiPayload(dir);
  p.project = { ...PROJECT(), empty: true, pending: [], practices: PROJECT().practices.filter((r) => r.kondo) };
  const run = runBoard(renderBoardHtml(p), { hash: "#project" });
  const page = run.els.view.innerHTML;
  assert.match(page, /Nothing recorded for this project yet/);
  assert.match(page, /It reads the README, the docs, the code and the cards\./);
  assert.match(page, /data-copy="Audite este projeto para o kondo: leia o README/, "Copy prompt in the project's language");
  assert.match(page, /id="p-practices"[\s\S]*kondo defaults/, "the kondo defaults already apply");
  assert.doesNotMatch(page, /Needs you/);
  assert.doesNotMatch(run.els.nav.innerHTML, /data-v="project"[^>]*>Project <span class="pill/);

  // A ledger whose payload has no project key: the page renders the empty state, in English here.
  const bare = buildUiPayload(dir);
  delete bare.project;
  bare.lang = "en";
  const run2 = runBoard(renderBoardHtml(bare));
  assert.match(run2.els.nav.innerHTML, /data-v="project"[^>]*>Project<\/button>/);
  vm.runInContext('ACT.tab({ dataset: { v: "project" } });', run2.ctx);
  assert.match(run2.els.view.innerHTML, /Nothing recorded for this project yet/);
  assert.match(run2.els.view.innerHTML, /data-copy="Audit this project for kondo/);
  assert.doesNotMatch(run2.els.view.innerHTML, /id="p-practices"/);
  // And back to the board.
  vm.runInContext('ACT.tab({ dataset: { v: "board" } });', run2.ctx);
  assert.match(run2.els.view.innerHTML, /class="boardwrap"/);
});

test("2.0 review round: Needs you orders and labels accepts by the suggested strength; a proposed tag is a suggestion", () => {
  const { dir } = seed();
  const p = buildUiPayload(dir);
  p.project = PROJECT();
  const acts = (html, id) => [...html.match(new RegExp(`data-pending="${id}"[\\s\\S]*?</div></div>`))[0].matchAll(/<button type="button" class="btn sml( primary)?"[^>]*>([^<]+)</g)].map((m) => `${m[1] ? "*" : ""}${m[2]}`);
  let page = runBoard(renderBoardHtml(p), { hash: "#project" }).els.view.innerHTML;
  assert.deepEqual(acts(page, "r4qa"), ["*Accept as SHOULD", "Accept as MUST", "No"], "suggested should: SHOULD first");
  assert.match(page, /data-rule="r4qa"><span><span class="pshould tent"[^>]*>SHOULD\?<\/span>/);
  assert.match(page, /data-rule="r7k2"><span><span class="pmust">MUST<\/span>/, "an active line keeps the firm tag");
  p.project.rules.find((r) => r.id === "r4qa").strength = "must";
  const live = runBoard(renderBoardHtml(p, { interactive: true, csrfToken: "c".repeat(64) }), { hash: "#project" });
  page = live.els.view.innerHTML;
  assert.deepEqual(acts(page, "r4qa"), ["*Accept as MUST", "Accept as SHOULD", "No"], "suggested must: MUST first");
  assert.match(page, /class="btn sml primary" data-act="pending" data-i="0" data-j="1"[^>]*>Accept as MUST/, "the button still posts its own action");
  assert.match(page, /<span class="pmust tent"[^>]*>MUST\?<\/span>/);
});

test("2.0 review round: the audit notice, folded defaults, glossary, personas and via board", () => {
  const { dir } = seed();
  createItem(dir, { id: "c1", title: "A card", summary: "S" });
  const p = buildUiPayload(dir);
  p.project = PROJECT();
  p.project.overview.audit = null;
  p.project.rules[0].said = "";
  p.project.rules[0].via = "board";
  p.project.personas = p.project.personas.slice(0, 1);
  let page = runBoard(renderBoardHtml(p), { hash: "#project" }).els.view.innerHTML;
  assert.match(page, /<div class="paudit" role="status"><span><b>Not audited yet\.<\/b>[\s\S]*?data-copy="(Audite|Audit) this project|data-copy="Audite este projeto/, "audit null with cards: a compact notice");
  assert.ok(page.indexOf('class="paudit"') < page.indexOf("Needs you"));
  assert.doesNotMatch(page, /Nothing recorded for this project yet/, "not the big empty state");
  assert.match(page, /<details class="pkds"><summary>/, "kondo defaults closed by default");
  assert.match(page, /<div class="term">Coletânea<\/div>[\s\S]*?<td>Extra<\/td>/, "a proposed term: Avoid not struck");
  assert.match(page, /<s>Bloco<\/s>/, "an active term: Avoid struck");
  assert.match(page, /<div class="pgrid2 one">/, "one persona takes the width");
  assert.match(page, /data-rule="r7k2">[\s\S]*?from <b>painel-modal-exploracao \^w6o7<\/b> · via board/);
  // No via, no said: nothing invented.
  delete p.project.rules[0].via;
  page = runBoard(renderBoardHtml(p), { hash: "#project" }).els.view.innerHTML;
  assert.doesNotMatch(page, /via board/);
  // Audited: no notice. Empty: the big state only.
  p.project.overview.audit = { date: "2026-12-14", sha: "abc1234" };
  assert.doesNotMatch(runBoard(renderBoardHtml(p), { hash: "#project" }).els.view.innerHTML, /class="paudit"/);
  p.project.empty = true;
  p.project.overview.audit = null;
  page = runBoard(renderBoardHtml(p), { hash: "#project" }).els.view.innerHTML;
  assert.match(page, /Nothing recorded for this project yet/);
  assert.doesNotMatch(page, /class="paudit"/);
  // No cards: no notice.
  const { dir: bare } = seed();
  const q = buildUiPayload(bare);
  q.project = PROJECT();
  q.project.overview.audit = null;
  assert.doesNotMatch(runBoard(renderBoardHtml(q), { hash: "#project" }).els.view.innerHTML, /class="paudit"/, "no cards: no notice");
});

test("2.0 review round: agent activity in one place; Building pills only doing and skipped; Agent notes neutral; Design links", () => {
  const { dir } = ledger();
  shapeItem(dir, { id: "shp", text: "Leia [`docs/arquitetura.md`](docs/arquitetura.md) e [o site](https://example.org/x). Nada de [x](javascript:alert(1))." });
  planItem(dir, { id: "bld", text: "## Goal\nShip it.\n\n## Tasks\n- [x] Route\n- [/] Redirect\n- [ ] Docs\n- [x] ~~Migrate~~ — skipped: nobody\n\n## Tests\n- [ ] Opens" });
  const run = runBoard(renderBoardHtml(buildUiPayload(dir)));
  const bld = sheetOf(run, "bld");
  assert.match(bld, /class="livestrip"[^>]*><i class="dot live"><\/i><b>An agent is working on this card/, "the header strip stays");
  assert.doesNotMatch(bld, /class="agentline"/, "no activity repeated inside Now");
  const tasks = bld.match(/<ul class="tasks[\s\S]*?<\/ul>/)[0];
  assert.deepEqual([...tasks.matchAll(/class="tpill (\w+)"/g)].map((m) => m[1]), ["doing", "skipped"]);
  // Review right after the agent moved it there: no "working on this card" strip.
  const rev = sheetOf(run, "rev");
  assert.doesNotMatch(rev, /An agent is working on this card/);
  assert.match(rev, /<span class="rst note" aria-hidden="true">i<\/span><b>Agent notes<\/b>/);
  const shp = sheetOf(run, "shp");
  assert.match(shp, /<a href="docs\/arquitetura\.md" target="_blank" rel="noopener noreferrer"><code>docs\/arquitetura\.md<\/code><\/a>/);
  assert.match(shp, /<a href="https:\/\/example\.org\/x"[^>]*>o site<\/a>/);
  assert.doesNotMatch(shp, /href="javascript:/);
  assert.doesNotMatch(shp, /\[<code>docs/);
});
