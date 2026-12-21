// kondo 2.1 to 2.3 board: the Library page, the Definition of done in Building, the card badges and the
// Build report in Review (.kondo/refs/kondo-2.0-project.md, sections 5, 6.3, 7, 8.1, 8.3 and the contract in 11.2).
// The core is written in parallel: the fixture plays DATA.library and item.dod on top of a real payload.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { initKondo, createItem, shapeItem, planItem, moveItem } from "./core.mjs";
import { buildUiPayload, renderBoardHtml } from "./ui.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIX = (f) => JSON.parse(fs.readFileSync(path.join(here, "fixtures", "ui21", f), "utf8"));
const LIBRARY = () => FIX("library.json");
const DOD = () => FIX("dod.json");
const SAID = "ok, pode seguir";
const PLAN = "## Goal\nShip it.\n\n## Approach\nThe simple way.\n\n## Tasks\n- [ ] Build it\n\n## Tests\n- [ ] It works";
const PLAN_BUILDING = "## Goal\nShip it.\n\n## Tasks\n- [x] Route\n- [/] Redirect\n\n## Tests\n- [x] Redirects — evidence: curl -I /c/12 → 301";
const PLAN_PROVEN = "## Goal\nShip it.\n\n## Approach\nThe simple way.\n\n## Tasks\n- [x] Build it\n\n## Tests\n- [x] It works — evidence: node --test → 1 pass";
const TOKEN = "d".repeat(64);

function seed() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-ui21-"));
  for (const args of [["init"], ["config", "user.email", "test@example.com"], ["config", "user.name", "Test User"]]) execFileSync("git", args, { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "README.md"), "# Test\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  initKondo(dir);
  return { dir, sha };
}
function makeBuilding(dir, id, plan = PLAN_BUILDING) {
  createItem(dir, { id, title: `Card ${id}`, summary: `Summary of ${id}`, status: "shaping", userSaid: SAID });
  shapeItem(dir, { id, text: "Shape." });
  planItem(dir, { id, text: PLAN });
  moveItem(dir, { id, to: "ready" });
  moveItem(dir, { id, to: "building", force: true, why: "test setup" });
  planItem(dir, { id, text: plan });
}
// Building cards in every check state, two in Review, and one Building card without a check (2.0 data).
let cached = null;
function ledger() {
  if (cached) return cached;
  const { dir, sha } = seed();
  for (const id of ["none1", "chk", "fix", "pend", "stuck", "okd", "plain"]) makeBuilding(dir, id);
  for (const id of ["rv", "rvi"]) {
    makeBuilding(dir, id, PLAN_PROVEN);
    moveItem(dir, { id, to: "review", ref: `commit:${sha}`, note: "tests pass" });
  }
  makeBuilding(dir, "lab");
  cached = { dir, sha };
  return cached;
}
function payload({ library = true, dod = true } = {}) {
  const p = buildUiPayload(ledger().dir);
  p.project = { personas: [{ id: "p1", name: "Iniciante em ML", state: "active" }] };
  if (library) p.library = LIBRARY();
  // The real core already puts item.dod on cards from Building on: the fixture replaces it where it has a
  // card, and dod: false takes it away to play a payload from before 2.2.
  const d = DOD();
  for (const it of p.items) {
    if (!dod) delete it.dod;
    else if (d[it.id]) it.dod = d[it.id];
  }
  return p;
}

// The board script in a VM with a minimal DOM (the same harness as ui20.test.mjs).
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
    window: { localStorage: storage, matchMedia() { return { matches: false }; }, addEventListener() {}, ...(extra.fetch ? { fetch: extra.fetch } : {}) },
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
const live = (p, extra = {}) => runBoard(renderBoardHtml(p, { interactive: true, csrfToken: TOKEN }), extra);
const sheetOf = (run, id) => {
  vm.runInContext(`openCard(${JSON.stringify(id)});`, run.ctx);
  return run.els.sheet.innerHTML;
};
const headOf = (sheet) => sheet.slice(0, sheet.indexOf('<div class="sb '));
const cardOf = (run, id) => {
  const m = run.els.view.innerHTML.match(new RegExp(`<button type="button" class="kcard [^"]*"[^>]*data-card="${id}">[\\s\\S]*?</button>(?=<button type="button" class="kcard|</div>|<section|$)`));
  return m ? m[0] : "";
};
const fetchLog = (calls, reply) => async (url, init) => {
  calls.push({ url, method: init.method, body: JSON.parse(init.body), token: init.headers["X-Kondo-Token"] });
  return { ok: true, status: 200, json: async () => reply(url) };
};

test("2.1 navigation: Board · Memory · Project · Library, #library, and one yellow count per page", () => {
  const run = runBoard(renderBoardHtml(payload()), { hash: "#library" });
  const nav = run.els.nav.innerHTML;
  const order = ["Board", "Memory", "Project", "Library"].map((t) => nav.indexOf(`data-v="${t.toLowerCase()}"`));
  assert.ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), "the four pages in order");
  assert.match(nav, /data-v="library" aria-current="page"/, "#library opens the page");
  assert.equal(run.els.view.setAttribute ? "ok" : "", "ok");
  // Project sums the Project and the Library; Library counts its own.
  assert.match(nav, /Project <span class="pill y"[^>]*>2<\/span>/);
  assert.match(nav, /Library <span class="pill y"[^>]*>2<\/span>/);
  // project.pending already carrying a Library item is not counted twice.
  const p = payload();
  p.project.pending = [LIBRARY().pending[0], { kind: "rule", id: "r1", text: "A rule?", src: "", actions: [] }];
  const nav2 = runBoard(renderBoardHtml(p)).els.nav.innerHTML;
  assert.match(nav2, /Project <span class="pill y"[^>]*>3<\/span>/);
  assert.match(nav2, /Library <span class="pill y"[^>]*>2<\/span>/);
});

test("2.1 Library page: filters, search, foundations drawn from value, components with shot, Use for / not for, uses and badges", () => {
  const run = runBoard(renderBoardHtml(payload()), { hash: "#library" });
  const page = run.els.view.innerHTML;
  assert.match(page, /<h1>Library<\/h1>/);
  for (const [k, l, n] of [["all", "All", 10], ["foundations", "Foundations", 5], ["components", "Components", 5]]) {
    assert.match(page, new RegExp(`data-act="lkind" data-v="${k}" aria-pressed="${k === "all"}">${l} <span class="c">${n}</span>`));
  }
  assert.match(page, /<input id="lq" type="search"[^>]*aria-label="Search the Library"/);
  // Foundations: swatches, a spacing bar, a type sample and a radius, all from value.
  assert.match(page, /<span class="lsw"><span style="background:#3B2F8F"[^>]*><\/span><span style="background:#5A47C9"[^>]*><\/span><span style="background:rgb\(140, 122, 240\)"/);
  assert.match(page, /<span class="lspace"><span style="width:16px"><\/span><\/span>/);
  assert.match(page, /<span class="ltype" style="font:600 24px\/28px Georgia, serif">/);
  assert.match(page, /<span class="lradius" style="border-radius:0.5rem">/);
  // A value that is not a plain CSS value is shown, never put into a style.
  assert.doesNotMatch(page, /style="[^"]*url\(/);
  assert.match(page, /<code class="lval">red;background:url\(https:\/\/example.com\/x\)<\/code>/);
  // Components: a data: screenshot is drawn and opens larger; a file path shows as its path with the commit.
  const tabs = page.match(/<article class="ppanel lcard[^"]*" data-lib="abas">[\s\S]*?<\/article>/)[0];
  assert.match(tabs, /data-act="shot" data-src="data:image\/png;base64,[^"]+"[^>]*><img src="data:image\/png/);
  assert.match(tabs, /<span class="cap">@914e849<\/span>/);
  assert.match(tabs, /<span>Use for<\/span> views of the same object · <span>not for<\/span> steps of a flow/);
  assert.match(tabs, /<code>site\/src\/components\/Abas.astro<\/code>/);
  assert.match(tabs, /2 uses:<\/span><button type="button" class="lcref" data-open="lab">/);
  const btn = page.match(/data-lib="botao">[\s\S]*?<\/article>/)[0];
  assert.match(btn, /<span class="lnoshot"><span class="sm">screenshot<\/span><code>refs\/library\/botao@914e849.png<\/code>/);
  assert.doesNotMatch(btn, /<img /, "the board never loads a file");
  // Badges: New, Avoid → the preferred one, Gone from code with Move to.
  assert.match(page, /data-lib="param">[\s\S]*?<span class="pchip act">New<\/span>[\s\S]*?registered by <button type="button" class="lcref" data-open="rv">/);
  assert.match(page, /data-lib="abas-cap">[\s\S]*?<span class="pchip attn">Avoid → Tabs<\/span>[\s\S]*?Use <b>Tabs<\/b> instead/);
  assert.match(page, /class="ppanel lcard gone [^"]*" data-lib="mini">[\s\S]*?<span class="pchip over">Gone from code<\/span>[\s\S]*?Move to <code>site\/src\/lib\/modulo-canvas.ts<\/code>/);

  // Filters and search.
  vm.runInContext('ACT.lkind({ dataset: { v: "components" } })', run.ctx);
  let v = run.els.view.innerHTML;
  assert.match(v, /data-v="components" aria-pressed="true"/);
  assert.doesNotMatch(v, /data-lib="cores"/);
  assert.match(v, /data-lib="abas"/);
  vm.runInContext('ACT.lkind({ dataset: { v: "foundations" } })', run.ctx);
  v = run.els.view.innerHTML;
  assert.match(v, /data-lib="cores"/);
  assert.doesNotMatch(v, /data-lib="abas"/);
  vm.runInContext('E.lkind = "all"; E.lq = "flow";', run.ctx);
  const g = vm.runInContext("libGrid()", run.ctx);
  assert.match(g, /data-lib="abas"/, "search reads Use for / not for");
  assert.doesNotMatch(g, /data-lib="botao"/);
  vm.runInContext('E.lq = "nothing-like-this";', run.ctx);
  assert.match(vm.runInContext("libGrid()", run.ctx), /Nothing matches “nothing-like-this”/);
});

test("2.1 Library Needs you: the queue with library.pending; live POSTs the contract path; the snapshot shows the command", async () => {
  const p = payload();
  const snap = runBoard(renderBoardHtml(p), { hash: "#library" }).els.view.innerHTML;
  assert.match(snap, /<section class="pneeds"[\s\S]*Needs you <span class="pill y">2<\/span>/);
  assert.match(snap, /data-pending="mini"[\s\S]*Gone from code[\s\S]*no longer exists/);
  assert.match(snap, /data-pending="param"[\s\S]*Library component/);
  assert.doesNotMatch(snap, /data-act="pending"/);
  assert.match(snap, /<span class="pcmd" tabindex="0" data-tip="In chat: kondo library move mini site\/src\/lib\/modulo-canvas.ts --user-said &quot;&lt;what the user said&gt;&quot;"><button type="button" class="btn sml primary" disabled>Update the path<\/button><\/span>/);

  const calls = [];
  const after = LIBRARY();
  after.pending = after.pending.slice(1);
  after.components.find((c) => c.id === "mini").gone = false;
  const run = live(p, { hash: "#library", fetch: fetchLog(calls, () => ({ ok: true, library: after, project: { personas: [] } })) });
  assert.match(run.els.view.innerHTML, /data-act="pending" data-i="0" data-j="0"[^>]*>Update the path/);
  await vm.runInContext('ACT.pending({ dataset: { i: "0", j: "0" } })', run.ctx);
  assert.deepEqual(calls, [{ url: "/api/library/mini", method: "POST", body: { action: "move", path: "site/src/lib/modulo-canvas.ts" }, token: TOKEN }]);
  assert.match(run.els.nav.innerHTML, /Library <span class="pill y"[^>]*>1<\/span>/, "re-rendered with the returned library");
  assert.doesNotMatch(run.els.view.innerHTML, /data-pending="mini"/);
  assert.doesNotMatch(run.els.view.innerHTML, /Gone from code<\/span>/);
});

test("2.2 Building: the six Definition of done rows, check N of 3, state, detail and sha", () => {
  const run = runBoard(renderBoardHtml(payload()));
  const fix = sheetOf(run, "fix");
  const ex = fix.match(/<section class="exit" aria-label="Review when" data-dod="fixing">[\s\S]*?<\/section>/)[0];
  // The same header as every exit checklist (what is missing), then the state of the check.
  assert.match(ex, /<h3>Review when<\/h3><span class="">2 missing<\/span><span class="dstate ">Definition of done · check 1 of 3 · fixing<\/span>/);
  const rows = [...ex.matchAll(/data-row="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(rows, ["tasks", "tests", "docs", "rules", "library", "persona"]);
  for (const l of ["Tasks closed", "Plan tests with evidence", "Design and Plan up to date", "Project rules", "Library reuse", "Persona journey"]) assert.ok(ex.includes(l), l);
  assert.match(ex, /class="drow d-fail " data-row="rules"><i class="fail" aria-hidden="true">!<\/i>[\s\S]*?<span class="dword fail">fail<\/span><code class="dsha"[^>]*>@a1f3c0d<\/code>/);
  assert.match(ex, /data-row="rules">[\s\S]*?<details class="dmore" open><summary>2 details<\/summary><ul class="plain"><li>r2pd · use the Design System components<\/li>/);
  assert.match(ex, /data-row="persona"><i class="waived" aria-hidden="true">–<\/i>[\s\S]*?Waived: API only: no screen to walk through/);
  assert.match(ex, /data-row="tests">[\s\S]*?<details class="dmore" ><summary>Show the tests<\/summary>[\s\S]*?curl -I \/c\/12 → 301/);
  assert.match(ex, /<span class="dpips" aria-hidden="true"><i class="f"><\/i><i class=""><\/i><i class=""><\/i><\/span>/);
  // Rows the payload does not bring yet read as pending.
  const pend = sheetOf(run, "pend").match(/<section class="exit" aria-label="Review when" data-dod[\s\S]*?<\/section>/)[0];
  assert.match(pend, /check 2 of 3 · pending/);
  assert.equal((pend.match(/<span class="dword ">pending<\/span>/g) || []).length, 6);
  assert.match(pend, /No browser in this session/);
  assert.match(sheetOf(run, "stuck"), /<span class="dstate over">Definition of done · check 3 of 3 · needs you<\/span>/);
  assert.match(sheetOf(run, "okd"), /<span class="okc">all set<\/span><span class="dstate okc">Definition of done · check 2 of 3 · passed<\/span>/);
  assert.match(sheetOf(run, "none1"), /Definition of done · not checked yet/);
});

test("2.2 Building: the primary follows dod.actions; live POSTs the card's route, the snapshot shows the command", async () => {
  const snap = runBoard(renderBoardHtml(payload()));
  const prim = (run, id) => headOf(sheetOf(run, id));
  assert.match(prim(snap, "none1"), /<span class="pcmd" tabindex="0" data-tip="In chat: kondo dod none1"><button type="button" class="btn primary big" disabled>Check for review<\/button>/);
  assert.match(prim(snap, "fix"), /disabled>Check again</);
  assert.match(prim(snap, "pend"), /disabled>Check again</);
  assert.match(prim(snap, "stuck"), /data-tip="In chat: kondo move stuck review --incomplete --why &quot;&lt;why&gt;&quot;"><button type="button" class="btn primary big" disabled>Send with incomplete check/);
  assert.match(prim(snap, "okd"), /disabled>Move to review</);
  assert.match(prim(snap, "chk"), /<button type="button" class="btn primary big" disabled>Checking…<\/button>/);
  for (const id of ["none1", "fix", "stuck", "okd", "chk"]) assert.equal((prim(snap, id).match(/ primary/g) || []).length, 1, `${id}: one primary`);

  const calls = [];
  const run = live(payload(), { fetch: fetchLog(calls, () => ({ ok: true, item: { ...payload().items.find((i) => i.id === "fix"), dod: { ...DOD().fix, state: "checking", actions: [] } } })) });
  const h = prim(run, "fix");
  assert.match(h, /<button type="button" class="btn primary big" data-act="dod-act" data-i="0" data-tip="In chat: kondo dod fix">Check again<\/button>/);
  await vm.runInContext('ACT["dod-act"]({ dataset: { i: "0" } })', run.ctx);
  assert.deepEqual(calls, [{ url: "/api/items/fix/dod", method: "POST", body: { action: "check" }, token: TOKEN }]);
  assert.match(headOf(run.els.sheet.innerHTML), /disabled>Checking…/, "re-rendered with the item that came back");
  // Move to review without a route opens the delivery dialog, as in 2.0.
  assert.match(prim(run, "okd"), /<button type="button" class="btn primary big" data-act="deliver" >Move to review<\/button>/);
  // An action pointing at another card is never posted.
  const p = payload();
  p.items.find((i) => i.id === "pend").dod.actions[0].api.path = "/api/items/fix/dod";
  const other = live(p, { fetch: fetchLog(calls, () => ({ ok: true })) });
  assert.match(prim(other, "pend"), /<span class="pcmd"[^>]*><button type="button" class="btn primary big" disabled>Check again/);
});

test("2.2 board cards: the check badge of section 6.3", () => {
  const run = runBoard(renderBoardHtml(payload()));
  const want = { chk: "Checking", fix: "Fixing · check 1 of 3", pend: "Check pending", stuck: "Needs you", okd: "Checked · ready for Review", rvi: "Check incomplete" };
  for (const [id, label] of Object.entries(want)) assert.match(cardOf(run, id), new RegExp(`<i class="worktag[^"]*"[^>]*>${label}</i>`), `${id}: ${label}`);
  for (const id of ["none1", "plain", "rv"]) assert.doesNotMatch(cardOf(run, id), /Check|Fixing|Needs you|Checked/, `${id}: no badge`);
});

test("2.3 Review: the Build report with round, Try it yourself, rows, persona journeys and findings with three actions", async () => {
  const { sha } = ledger();
  const snap = runBoard(renderBoardHtml(payload()));
  const rep = sheetOf(snap, "rv").match(/<section class="report"[\s\S]*?<\/section>/)[0];
  assert.match(rep, new RegExp(`Delivered as <code>commit:${sha}</code> · round 2</div></div><span class="sp"></span><span class="pchip ok">Check passed</span>`));
  assert.doesNotMatch(rep, /class="rinc"/);
  assert.match(rep, /<div class="rtry"><div class="peb">Try it yourself<\/div><ol><li>Open <code>http:\/\/localhost:4321\/blocos\/intro\/1<\/code> and click Abrir Painel<\/li><li>Change/);
  const order = ["What was done", "Automated checks from the Plan", "Project rules", "Library", "Persona journeys", "Agent notes"].map((t) => rep.indexOf(`<b>${t}</b>`));
  assert.ok(order.every((x, i) => x >= 0 && (i === 0 || x > order[i - 1])), `rows in order: ${order}`);
  assert.match(rep, /<details class="rrow" open><summary><span class="rst ok"[^>]*>✓<\/span><b>Persona journeys<\/b><span class="sm">2 personas · 3 findings<\/span>/, "journeys open by default");
  assert.match(rep, /<details class="rrow" ><summary><span class="rst note"[^>]*>i<\/span><b>Agent notes<\/b>/);
  assert.match(rep, /<b>Library<\/b>[\s\S]*?Reused Tabs and Action button[\s\S]*?<li>added: param<\/li>/);
  // Journeys: by persona, goal, steps, screenshots that open larger, the report path.
  assert.match(rep, /<b>Iniciante em ML<\/b><div class="sm">5 steps · check 2<\/div><\/div><span class="sp"><\/span><span class="pchip ok">Goal reached<\/span>/);
  assert.match(rep, /<b>Praticante<\/b>[\s\S]*?<span class="pchip over">Goal not reached<\/span>/);
  assert.match(rep, /<div class="jpath"><button type="button" class="jshot" data-act="shot" data-src="data:image\/png[^"]*" data-cap="Iniciante em ML · step 1"[^>]*><img/);
  assert.match(rep, /<button type="button" class="jshot ph" data-act="shot" data-src="refs\/rv\/check-2\/02.png"/);
  assert.match(rep, /Report: <code>refs\/rv\/check-2.md<\/code>/);
  assert.match(rep, /<p class="sm jsim">A persona-guided simulation, not user research/);
  assert.match(rep, /<p class="rfoot sm">Full report: <code>.kondo\/refs\/rv\/check-2.md<\/code> · Plan: <code>/);
  // Findings: the kind, the text, what it cites, and the three actions; a decided one shows the decision.
  assert.match(rep, /data-finding="f1"><span class="fk friction">Friction<\/span>/);
  assert.match(rep, /data-finding="f2"><span class="fk breaks">Breaks a criterion<\/span><div class="fx"><p>A troca de exemplo não atualiza o fluxo.<\/p><span class="prov">cites <q>Plan test 3<\/q><\/span>/);
  assert.match(rep, /data-finding="f3"><span class="fk suggestion">Suggestion<\/span>[\s\S]*?<span class="fdec">✓ New idea, linked to this card<\/span>/);
  const f1 = rep.match(/data-finding="f1">[\s\S]*?<\/div><\/div>/)[0];
  assert.deepEqual([...f1.matchAll(/disabled>([^<]+)</g)].map((m) => m[1]), ["Fix in this round", "New idea", "Ignore"], "snapshot: disabled, command as the tip");
  assert.match(f1, /data-tip="In chat: kondo finding rv f1 fix"/);
  assert.doesNotMatch(rep.match(/data-finding="f3">[\s\S]*?class="jrep/)[0], /Fix in this round|Ignore</, "a decided finding has no buttons");
  // The screenshot dialog: a data: image is drawn; a path is only named.
  vm.runInContext('ACT.shot({ dataset: { src: "refs/rv/check-2/02.png", cap: "step 2" } })', snap.ctx);
  assert.match(snap.els.mbody.innerHTML, /<code>.kondo\/refs\/rv\/check-2\/02.png<\/code>/);
  assert.doesNotMatch(snap.els.mbody.innerHTML, /<img/);

  // Live: each action posts the contract route with its decision, and the card that comes back is drawn.
  const calls = [];
  const back = payload().items.find((i) => i.id === "rv");
  back.dod.journeys[0].findings[1].decision = "fix";
  const run = live(payload(), { fetch: fetchLog(calls, () => ({ ok: true, item: back })) });
  const lr = sheetOf(run, "rv");
  assert.match(lr, /data-act="finding" data-j="0" data-f="1" data-k="2" data-tip="In chat: kondo finding rv f2 ignore">Ignore</);
  await vm.runInContext('ACT.finding({ dataset: { j: "0", f: "1", k: "0" } })', run.ctx);
  assert.deepEqual(calls, [{ url: "/api/items/rv/findings/f2", method: "POST", body: { decision: "fix" }, token: TOKEN }]);
  assert.match(run.els.sheet.innerHTML, /data-finding="f2">[\s\S]*?<span class="fdec">✓ Fix in this round/);
});

test("2.2 Review: an incomplete check shows the banner with the reason", () => {
  const run = runBoard(renderBoardHtml(payload()));
  const rep = sheetOf(run, "rvi").match(/<section class="report"[\s\S]*?<\/section>/)[0];
  assert.match(rep, /<span class="pchip over">Check incomplete<\/span>/);
  assert.match(rep, /<div class="rinc" role="status"><b>Sent with an incomplete check.<\/b> Persona journey: Praticante stopped at step 5 \(Plan test 3\) in all 3 checks. Your call/);
  assert.match(rep, /Try it yourself<\/div><ol><li>Open the chapter<\/li><\/ol>/);
  assert.match(rep, /<b>Persona journeys<\/b><span class="sm">0 personas · 0 findings<\/span>[\s\S]*?No journey recorded on this delivery/);
  // Approve and Send back stay the Review actions.
  assert.match(headOf(sheetOf(run, "rvi")), /data-act="approve">Approve</);
});

test("2.1–2.3 missing data: no DATA.library, no item.dod, empty rows: no error, 2.0 behaviour kept", () => {
  const p = payload({ library: false, dod: false });
  delete p.project;
  const run = runBoard(renderBoardHtml(p), { hash: "#library" });
  assert.doesNotMatch(run.els.nav.innerHTML, /pill y/);
  const page = run.els.view.innerHTML;
  assert.match(page, /<h2>The Library is empty<\/h2>[\s\S]*kondo library tokens &lt;file.css&gt;[\s\S]*Copy prompt/);
  assert.doesNotMatch(page, /class="pneeds"/);
  assert.doesNotMatch(page, /class="lfilters"/);
  // Building and Review without a check: the 2.0 checklist and report.
  const bld = sheetOf(run, "fix");
  assert.match(bld, /<section class="exit" aria-label="Review when">/);
  assert.match(headOf(bld), /data-act="deliver"[^>]*>Move to review</);
  const rv = sheetOf(run, "rv");
  assert.doesNotMatch(rv, /Try it yourself|Persona journeys|Check passed/);
  assert.doesNotMatch(run.els.view.innerHTML, /worktag[^>]*>(Checking|Check pending)/);
  // A library with odd shapes and a dod with nothing in it.
  const q = payload({ dod: false });
  q.library = { foundations: null, components: [{ id: "x" }] };
  for (const it of q.items) if (it.id === "fix") it.dod = {};
  for (const it of q.items) if (it.id === "rv") it.dod = { journeys: [{ findings: [{}] }] };
  const r2 = runBoard(renderBoardHtml(q), { hash: "#library" });
  assert.match(r2.els.view.innerHTML, /data-lib="x"/);
  const f = sheetOf(r2, "fix");
  assert.equal((f.match(/data-row="/g) || []).length, 6);
  assert.match(f, /Definition of done · not checked yet/);
  assert.match(headOf(f), /data-act="deliver"[^>]*>Move to review</, "no actions: the 2.0 delivery stays");
  assert.match(sheetOf(r2, "rv"), /<b>Persona journeys<\/b>/);
});

test("2.2 Send with incomplete check: the delivery dialog asks for ref, note and why, then posts incomplete: true", async () => {
  // As the real core writes it: the api carries only { to, incomplete, why: "" }.
  const p = payload();
  const st = p.items.find((i) => i.id === "stuck");
  st.dod.actions = [{ label: "Send with incomplete check", cmd: "kondo move stuck review --incomplete --why \"...\" --ref commit:<sha> --note \"...\"", api: { method: "POST", path: "/api/items/stuck/move", body: { to: "review", incomplete: true, why: "" } } }];
  // Snapshot: disabled, with the command.
  const snap = runBoard(renderBoardHtml(p));
  assert.match(headOf(sheetOf(snap, "stuck")), /<span class="pcmd" tabindex="0" data-tip="In chat: kondo move stuck review --incomplete[^"]*"><button type="button" class="btn primary big" disabled>Send with incomplete check/);
  // Live: the button opens the dialog instead of posting the bare body.
  const calls = [];
  const run = live(p, { fetch: fetchLog(calls, () => ({ ok: true, result: { id: "stuck", to: "review" }, item: null })) });
  assert.match(headOf(sheetOf(run, "stuck")), /<button type="button" class="btn primary big" data-act="deliver-incomplete" >Send with incomplete check<\/button>/);
  vm.runInContext('ACT["deliver-incomplete"]()', run.ctx);
  const dlg = run.els.mbody.innerHTML;
  assert.match(dlg, /<form data-form="deliver" data-id="stuck"  data-incomplete="1">/);
  assert.match(dlg, /Send with an incomplete check/);
  assert.match(dlg, /<textarea name="why" required/);
  assert.match(dlg, /<input name="ref" type="text"/);
  assert.match(dlg, /<input name="note" type="text" required/);
  assert.match(dlg, /kondo move stuck review --incomplete --why &quot;&lt;why&gt;&quot; --ref commit:&lt;sha&gt;/);
  // Submitting without a reason posts nothing; with it, one move with incomplete: true and the why.
  const el = () => ({ classList: { add() {}, remove() {} }, offsetWidth: 0 });
  const form = { dataset: { id: "stuck", incomplete: "1" }, elements: { why: el(), note: el(), ref: el(), skipWhy: el() } };
  vm.runInContext("(f, d) => FORMS.deliver(f, d)", run.ctx)(form, { ref: "commit:abc1234", note: "checked by hand", why: "", skipWhy: "not needed" });
  assert.equal(calls.length, 0, "the reason is required");
  await vm.runInContext("(f, d) => FORMS.deliver(f, d)", run.ctx)(form, { ref: "commit:abc1234", note: "checked by hand", why: "the journey needs a browser", skipWhy: "not needed" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/items/stuck/move");
  assert.deepEqual({ ...calls[0].body, skips: undefined }, { to: "review", ref: "commit:abc1234", noRef: false, note: "checked by hand", incomplete: true, why: "the journey needs a browser", skips: undefined });
});

test("2.2 the check keeps the 2.0 gate: hints in the rows, the evidence prompt and Not yet on the primary", () => {
  const p = payload();
  const it = p.items.find((i) => i.id === "none1");
  it.plan.tests = [{ text: "Opens without login", done: false, state: "pending", evidence: null }];
  const run = runBoard(renderBoardHtml(p));
  const sh = sheetOf(run, "none1");
  assert.match(sh, /Plan tests with evidence <span class="exm">0 of 1<\/span> <span class="sm">· 1 test without evidence<\/span>/);
  assert.match(sh, /data-row="tests">[\s\S]*?class="btn quiet sml cprompt"/, "the evidence prompt is outside the fold");
  assert.match(headOf(sh), /data-tip="Not yet: 1 test without evidence\nSee “Review when” below.\nIn chat: kondo dod none1"/);
});

test("review fix 1: itemRoute escapes regex metacharacters (a.b, x+y) and refuses POSTs to other cards", async () => {
  const p = payload();
  const ab = { ...p.items.find((i) => i.id === "fix"), id: "a.b", title: "Card a.b" };
  ab.dod = {
    ...DOD().fix,
    actions: [
      { label: "Bad route", cmd: "kondo dod axb", api: { method: "POST", path: "/api/items/axb/dod", body: { action: "check" } } },
      { label: "Own route", cmd: "kondo dod a.b", api: { method: "POST", path: "/api/items/a.b/dod", body: { action: "check" } } },
    ],
  };
  const abRev = { ...p.items.find((i) => i.id === "rv"), id: "a.b-rev", title: "Card a.b-rev" };
  abRev.id = "a.b"; // test findings route on a separate run below
  p.items.push(ab);

  const calls = [];
  const run = live(p, { fetch: fetchLog(calls, () => ({ ok: true, item: ab })) });
  // Direct itemRoute checks for regex metacharacters.
  assert.equal(vm.runInContext('itemRoute({ id: "a.b" }).test("/api/items/a.b/dod")', run.ctx), true);
  assert.equal(vm.runInContext('itemRoute({ id: "a.b" }).test("/api/items/axb/dod")', run.ctx), false);
  assert.equal(vm.runInContext('itemRoute({ id: "a.b" }, "findings/").test("/api/items/a.b/findings/f1")', run.ctx), true);
  assert.equal(vm.runInContext('itemRoute({ id: "a.b" }, "findings/").test("/api/items/aXb/findings/f1")', run.ctx), false);
  assert.equal(vm.runInContext('itemRoute({ id: "x+y" }).test("/api/items/x%2By/dod")', run.ctx), true);
  assert.equal(vm.runInContext('itemRoute({ id: "x+y" }).test("/api/items/xxxy/dod")', run.ctx), false);
  assert.equal(vm.runInContext('itemRoute({ id: "x+y" }).test("/api/items/x+y/dod")', run.ctx), false);

  // Live card "a.b": action[0] targeting /api/items/axb/dod is refused (disabled .pcmd, zero fetch, opens showCmd).
  const head = headOf(sheetOf(run, "a.b"));
  assert.match(head, /<span class="pcmd" tabindex="0" data-tip="In chat: kondo dod axb"><button type="button" class="btn primary big" disabled>Bad route<\/button><\/span>/);
  await vm.runInContext('ACT["dod-act"]({ dataset: { i: "0" } })', run.ctx);
  assert.equal(calls.length, 0, "POST to /api/items/axb/dod refused for card a.b");
  assert.match(run.els.mbody.innerHTML, /kondo dod axb/);

  // Action[1] targeting /api/items/a.b/dod IS accepted and posted.
  await vm.runInContext('ACT["dod-act"]({ dataset: { i: "1" } })', run.ctx);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/items/a.b/dod");

  // Finding route: card "a.b" refuses /api/items/aXb/findings/f1 and accepts /api/items/a.b/findings/f1.
  const p2 = payload();
  const revCard = { ...p2.items.find((i) => i.id === "rv"), id: "a.b", title: "Review a.b" };
  revCard.dod = JSON.parse(JSON.stringify(DOD().rv));
  revCard.dod.journeys[0].findings[0].actions[0].api.path = "/api/items/aXb/findings/f1";
  revCard.dod.journeys[0].findings[0].actions[1].api.path = "/api/items/a.b/findings/f1";
  p2.items.push(revCard);
  const fCalls = [];
  const fRun = live(p2, { fetch: fetchLog(fCalls, () => ({ ok: true, item: revCard })) });
  const sh = sheetOf(fRun, "a.b");
  assert.match(sh, /data-finding="f1"[\s\S]*?<span class="pcmd"[^>]*><button type="button" class="btn sml primary" disabled>Fix in this round<\/button><\/span>/);
  await vm.runInContext('ACT.finding({ dataset: { j: "0", f: "0", k: "0" } })', fRun.ctx);
  assert.equal(fCalls.length, 0, "POST to /api/items/aXb/findings/f1 refused for card a.b");
  await vm.runInContext('ACT.finding({ dataset: { j: "0", f: "0", k: "1" } })', fRun.ctx);
  assert.equal(fCalls.length, 1);
  assert.equal(fCalls[0].url, "/api/items/a.b/findings/f1");
});

test("review fix 2: data:image/gif is never embedded as <img> in Library, journeys, findings, or shot modal", () => {
  const gif = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";
  const p = payload();
  p.library.components.find((c) => c.id === "abas").shot = gif;
  const rv = p.items.find((i) => i.id === "rv");
  rv.dod.journeys[0].shots = [gif];
  rv.dod.journeys[0].findings[0].shot = gif;

  const run = runBoard(renderBoardHtml(p), { hash: "#library" });
  const tabs = run.els.view.innerHTML.match(/<article class="ppanel lcard[^"]*" data-lib="abas">[\s\S]*?<\/article>/)[0];
  assert.doesNotMatch(tabs, /<img /, "Library component gif is not embedded as <img>");
  assert.match(tabs, /class="lnoshot"/);

  const rep = sheetOf(run, "rv").match(/<section class="report"[\s\S]*?<\/section>/)[0];
  assert.doesNotMatch(rep, /<img /, "journey and finding gif shots are not embedded as <img>");
  assert.match(rep, /class="jshot ph"/);

  vm.runInContext(`ACT.shot({ dataset: { src: ${JSON.stringify(gif)}, cap: "gif test" } })`, run.ctx);
  assert.doesNotMatch(run.els.mbody.innerHTML, /<img /, "shot modal does not embed gif");
});

test("review fix 3: only dod.actions[0] renders as .big.primary; extra actions go to Actions menu", async () => {
  const p = payload();
  const fix = p.items.find((i) => i.id === "fix");
  fix.dod.actions = [
    { label: "Check again", cmd: "kondo dod fix", api: { method: "POST", path: "/api/items/fix/dod", body: { action: "check" } } },
    { label: "Send with incomplete check", cmd: 'kondo move fix review --incomplete --why "<why>"', api: { method: "POST", path: "/api/items/fix/move", body: { to: "review", incomplete: true, why: "" } } },
    { label: "Re-run persona only", cmd: "kondo dod fix --persona", api: { method: "POST", path: "/api/items/fix/dod", body: { action: "persona" } } },
  ];

  // Snapshot: exactly one .primary and one .big in the header; extras in Actions menu.
  const snap = runBoard(renderBoardHtml(p));
  const sh = sheetOf(snap, "fix");
  const head = headOf(sh);
  const pacts = head.match(/<span class="pacts">[\s\S]*?<\/span><\/span>/)[0];
  assert.equal((pacts.match(/btn primary big/g) || []).length, 1, "only one primary big button");
  assert.equal((head.match(/class="btn[^"]*big"/g) || []).length, 1, "no second .big button in header");
  assert.match(pacts, /Check again/);
  assert.doesNotMatch(pacts, /Send with incomplete check|Re-run persona only/);
  const menu = head.match(/<div class="menu" role="menu"[^>]*>([\s\S]*?)<\/div><\/details>/)[1];
  assert.match(menu, /role="menuitem" data-act="deliver-incomplete"[^>]*>Send with incomplete check<\/button>/);
  assert.match(menu, /role="menuitem" data-act="dod-act" data-i="2"[^>]*>Re-run persona only<\/button>/);

  // Live: still one primary big button, and triggering the menu's extra dod-act posts index 2.
  const calls = [];
  const run = live(p, { fetch: fetchLog(calls, () => ({ ok: true, item: fix })) });
  const lhead = headOf(sheetOf(run, "fix"));
  assert.equal((lhead.match(/class="btn[^"]*big"/g) || []).length, 1, "live: only one .big button");
  await vm.runInContext('ACT["dod-act"]({ dataset: { i: "2" } })', run.ctx);
  assert.deepEqual(calls, [{ url: "/api/items/fix/dod", method: "POST", body: { action: "persona" }, token: TOKEN }]);
});

test("review fix 4: in snapshot mode, .pcmd is focusable and opens showCmd on click, Enter and Space", () => {
  const run = runBoard(renderBoardHtml(payload()), { hash: "#library" });
  const pcmdEl = (tip, text) => ({
    dataset: { tip },
    textContent: text,
    closest(sel) { return sel === ".pcmd" ? this : null; },
  });

  // Click on Library pending .pcmd opens showCmd.
  const el1 = pcmdEl("In chat: kondo library move mini site/src/lib/modulo-canvas.ts", "Update the path");
  let prevented = false;
  vm.runInContext("(ev) => onClick(ev)", run.ctx)({ target: el1, preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.equal(run.els.modal.open, true);
  assert.match(run.els.mbody.innerHTML, /<h2 id="mtitle">Update the path<\/h2>/);
  assert.match(run.els.mbody.innerHTML, /<code>kondo library move mini site\/src\/lib\/modulo-canvas\.ts<\/code>/);

  // Enter on Building dodPrimary .pcmd (even while detail dialog is open!) opens showCmd with note + command.
  sheetOf(run, "none1");
  run.els.modal.open = false;
  run.els.mbody.innerHTML = "";
  const el2 = pcmdEl("Not yet: 1 test without evidence\nSee “Review when” below.\nIn chat: kondo dod none1", "Check for review");
  let keyPrevented = false;
  vm.runInContext("(ev) => onKey(ev)", run.ctx)({ target: el2, key: "Enter", preventDefault() { keyPrevented = true; } });
  assert.equal(keyPrevented, true);
  assert.equal(run.els.modal.open, true);
  assert.match(run.els.mbody.innerHTML, /<h2 id="mtitle">Check for review<\/h2>/);
  assert.match(run.els.mbody.innerHTML, /Not yet: 1 test without evidence/);
  assert.match(run.els.mbody.innerHTML, /<code>kondo dod none1<\/code>/);

  // Space on .pcmd also opens showCmd.
  run.els.modal.open = false;
  run.els.mbody.innerHTML = "";
  let spacePrevented = false;
  vm.runInContext("(ev) => onKey(ev)", run.ctx)({ target: el1, key: " ", preventDefault() { spacePrevented = true; } });
  assert.equal(spacePrevented, true);
  assert.equal(run.els.modal.open, true);
  assert.match(run.els.mbody.innerHTML, /<code>kondo library move mini site\/src\/lib\/modulo-canvas\.ts<\/code>/);
});

test("review fix 5: snapshot mode never calls fetch when triggering new actions", async () => {
  const fetchCalls = [];
  const stubFetch = async (...args) => {
    fetchCalls.push(args);
    throw new Error("fetch must never be called in snapshot mode");
  };
  const p = payload();
  p.project.pending = [
    { kind: "rule", id: "r1", text: "A rule?", src: "", actions: [{ label: "Accept", cmd: "kondo rule accept r1", api: { method: "POST", path: "/api/project/rules/r1", body: { action: "accept" } } }] },
  ];
  const run = runBoard(renderBoardHtml(p), { hash: "#library", fetch: stubFetch });

  // Project pending (index 0) and Library pending (index 1).
  await vm.runInContext('ACT.pending({ dataset: { i: "0", j: "0" } })', run.ctx);
  assert.match(run.els.mbody.innerHTML, /kondo rule accept r1/);
  await vm.runInContext('ACT.pending({ dataset: { i: "1", j: "0" } })', run.ctx);
  assert.match(run.els.mbody.innerHTML, /kondo library move mini/);

  // dod-act in Building.
  sheetOf(run, "fix");
  await vm.runInContext('ACT["dod-act"]({ dataset: { i: "0" } })', run.ctx);
  assert.match(run.els.mbody.innerHTML, /kondo dod fix/);

  // finding in Review.
  sheetOf(run, "rv");
  await vm.runInContext('ACT.finding({ dataset: { j: "0", f: "0", k: "0" } })', run.ctx);
  assert.match(run.els.mbody.innerHTML, /kondo finding rv f1 fix/);

  // Incomplete delivery in Building.
  sheetOf(run, "stuck");
  await vm.runInContext('ACT["deliver-incomplete"]()', run.ctx);
  assert.match(run.els.mbody.innerHTML, /kondo move stuck review --incomplete/);

  assert.equal(fetchCalls.length, 0, "zero fetch calls in snapshot mode");
});

test("review fix 6: contract resilience — batch token accept posts ids verbatim; Library possibleMatch without movedTo shows plain text", async () => {
  const p = payload();
  p.library.components.push({
    id: "ghost", name: "Ghost panel", path: "site/src/Ghost.astro",
    useFor: "", notFor: "", areas: [], state: "active", avoid: "",
    gone: true, movedTo: null, possibleMatch: "site/src/NewGhost.astro",
    shot: "", shotSha: "", card: "", uses: [], isNew: false,
  });
  p.library.pending.unshift({
    kind: "foundation", id: "batch-tokens", text: "Accept 2 tokens from app.css?", src: "kondo library tokens",
    actions: [
      { label: "Accept all", cmd: "kondo library accept cores espaco-m", api: { method: "POST", path: "/api/library/foundations", body: { action: "accept", ids: ["cores", "espaco-m"] } } },
    ],
  });

  const calls = [];
  const run = live(p, { hash: "#library", fetch: fetchLog(calls, () => ({ ok: true, library: p.library })) });
  const page = run.els.view.innerHTML;
  const ghost = page.match(/<article class="ppanel lcard gone [^"]*" data-lib="ghost">[\s\S]*?<\/article>/)[0];
  assert.match(ghost, /The path no longer exists\. Possible match: <code>site\/src\/NewGhost\.astro<\/code>/);
  assert.doesNotMatch(ghost, /<button/, "possibleMatch without movedTo renders plain text with no action button");

  // Batch token accept posts api.body (including ids) verbatim.
  await vm.runInContext('ACT.pending({ dataset: { i: "0", j: "0" } })', run.ctx);
  assert.deepEqual(calls, [{ url: "/api/library/foundations", method: "POST", body: { action: "accept", ids: ["cores", "espaco-m"] }, token: TOKEN }]);
});
