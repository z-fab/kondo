// kondo 2.4 board: the Library page and its entries (.kondo/refs/kondo-2.4-library.md, section 6, against the payload
// contract of section 7). The core is written in parallel: the fixture plays DATA.library on top of a real payload.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { initKondo } from "./core.mjs";
import { buildUiPayload, renderBoardHtml } from "./ui.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIX24 = () => JSON.parse(fs.readFileSync(path.join(here, "fixtures", "ui24", "library.json"), "utf8"));
const FIX23 = () => JSON.parse(fs.readFileSync(path.join(here, "fixtures", "ui21", "library.json"), "utf8"));
const GOLDEN23 = () => fs.readFileSync(path.join(here, "fixtures", "ui24", "library23.golden.html"), "utf8");
const TOKEN = "e".repeat(64);
const NOW = new Date("2026-12-14T12:00:00Z");

// An empty ledger: the Library page does not depend on cards, and the 2.3 golden was rendered on the same base.
let base = null;
function payload(library) {
  if (!base) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-ui24-"));
    initKondo(dir);
    base = buildUiPayload(dir, { now: NOW });
  }
  const p = structuredClone(base);
  if (library !== undefined) p.library = library;
  return p;
}

// The board script in a VM with a minimal DOM (the same harness as ui20/ui21).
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
  const listeners = {};
  const ctx = vm.createContext({
    window: { localStorage: storage, matchMedia() { return { matches: false }; }, addEventListener() {}, ...(extra.fetch ? { fetch: extra.fetch } : {}) },
    location: { hash: extra.hash || "", pathname: "/", search: "" },
    history: { replaceState() {} },
    document: {
      documentElement: { dataset: {} }, body: { classList: { add() {}, remove() {} } }, activeElement: null,
      getElementById(id) { return (els[id] ||= makeEl(id)); }, createElement(tag) { return makeEl(tag); },
      querySelector() { return null; }, querySelectorAll() { return []; }, addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    },
    innerWidth: 1280, innerHeight: 900,
    navigator: {}, setTimeout() { return 0; }, clearTimeout() {}, console,
    ...(extra.fetch ? { fetch: extra.fetch } : {}),
  });
  vm.runInContext(script, ctx);
  return { els, ctx, listeners };
}
const page = (lib, opts = {}) => runBoard(renderBoardHtml(payload(lib), opts.live ? { interactive: true, csrfToken: TOKEN } : {}), { hash: "#library", ...opts });
const entry = (html, id) => {
  const m = html.match(new RegExp(`<article class="ppanel lcard[^"]*" data-lib="${id}">[\\s\\S]*?</article>`));
  assert.ok(m, `entry ${id} is drawn`);
  return m[0];
};
const fetchLog = (calls, reply) => async (url, init) => {
  calls.push({ url, method: init.method, body: JSON.parse(init.body), token: init.headers["X-Kondo-Token"] });
  return { ok: true, status: 200, json: async () => reply(url) };
};

test("2.4 component: selector beside the path, variants and states as chips with the selector in the tooltip", () => {
  const v = page(FIX24()).els.view.innerHTML;
  const btn = entry(v, "btn");
  assert.match(btn, /<div class="lpath"><code>site\/src\/styles\/app.css<\/code><code class="lsel" title="Selector">\.btn<\/code><\/div>/);
  const chip = (name, sel) => `<span class="pchip lvar" tabindex="0" data-tip="${sel}" aria-label="${name}: ${sel}">${name}</span>`;
  assert.ok(btn.includes(`<div class="lchips" data-lfield="variants"><span class="lk">Variants</span><span class="litems">${chip("primary", ".btn")}${chip("secondary", ".btn.sec")}${chip("danger", ".btn.perigo")}${chip("icon", ".btn.icon")}</span></div>`));
  assert.ok(btn.includes(`<div class="lchips" data-lfield="states"><span class="lk">States</span><span class="litems">${chip("hover", ":hover")}`));
  assert.ok(btn.includes(`${chip("disabled", ":disabled,[aria-disabled=true]")}</span></div>`));
  // An entry without selector, variants or states keeps the 2.3 path line and draws no empty block.
  const placa = entry(v, "placa");
  assert.match(placa, /<div class="lpath"><code>site\/src\/components\/Placa.astro<\/code><\/div>/);
  assert.doesNotMatch(placa, /lchips|lrules|lnever|lappears/);
});

test("2.4 component: Do / Don't by force, Never with the combinations, appears as copyable text", () => {
  const btn = entry(page(FIX24()).els.view.innerHTML, "btn");
  const rules = btn.match(/<div class="lrules">[\s\S]*?<\/ul><\/div><\/div>/)[0];
  assert.match(rules, /<div class="ldo"><span class="lk">Do<\/span><ul><li><span class="lforce f-must">MUST<\/span><span><code>\.btn\.icon<\/code> always with aria-label<\/span><\/li><li><span class="lforce f-should">SHOULD<\/span><span>a verb in the label<\/span><\/li><\/ul><\/div>/);
  assert.match(rules, /<div class="ldont"><span class="lk">Don't<\/span><ul><li><span class="lforce f-mustnot">MUST NOT<\/span><span>two primary <code>\.btn<\/code> in the same window<\/span><\/li><li><span class="lforce f-shouldnot">SHOULD NOT<\/span><span>more than three words in the label<\/span><\/li><\/ul><\/div>/);
  // Four forces, four distinct classes (styled apart in board.css).
  const css = fs.readFileSync(path.join(here, "ui", "board.css"), "utf8");
  for (const c of ["f-must", "f-mustnot", "f-should", "f-shouldnot"]) assert.match(css, new RegExp(`\\.lforce\\.${c}\\{`), c);
  assert.match(btn, /<div class="lnever"><span class="lk">Never<\/span><span class="litems"><code>\.btn\.perigo:disabled<\/code><code>\.btn\.icon\.sec<\/code><\/span><\/div>/);
  // Routes are copied, never opened: a button with data-copy, no link, no action.
  const ap = btn.match(/<div class="lappears">[\s\S]*?<\/div>/)[0];
  assert.match(ap, /<button type="button" class="lroute" data-copy="\/modulos\/intro\/1\/" data-copy-msg="Route copied"[^>]*><code>\/modulos\/intro\/1\/<\/code><\/button>/);
  assert.match(ap, /data-copy="\/mundo\/"/);
  assert.doesNotMatch(ap, /<a |href=|data-act=|data-open=/);
});

test("2.4 badges: Old screenshot, Screenshot commit not found, Gone from code with its reason", () => {
  const v = page(FIX24()).els.view.innerHTML;
  const btn = entry(v, "btn");
  assert.match(btn, /<span class="pchip attn lstale"[^>]*>Old screenshot<\/span>/);
  assert.doesNotMatch(btn, /Screenshot commit not found|Gone from code/);
  const tab = entry(v, "s-tab");
  assert.match(tab, /class="ppanel lcard gone/);
  assert.match(tab, /<span class="pchip over" title="The file exists, but the selector no longer appears in it">Gone from code · selector<\/span>/);
  assert.match(tab, /<span class="pchip" title="[^"]*">Screenshot commit not found<\/span>/);
  assert.doesNotMatch(tab, /Old screenshot/);
  assert.match(tab, /<p class="sm lnote over">The file exists, but the selector <code>\.s-tab<\/code> no longer appears in it\./);
  const placa = entry(v, "placa");
  assert.match(placa, /<span class="pchip over" title="The file no longer exists">Gone from code · file<\/span>/);
  assert.match(placa, /<p class="sm lnote over">The path no longer exists\./);
});

test("2.4 tokens: one sample per theme, clipped long value with its size, scope and column", () => {
  const v = page(FIX24()).els.view.innerHTML;
  const acao = entry(v, "acao");
  assert.match(acao, /<span class="lthemes"><span class="lth" tabindex="0" data-theme-name="default" data-tip="default: #3B2F8F" aria-label="default: #3B2F8F"><span class="lsw"><span style="background:#3B2F8F"[^>]*><\/span><\/span><span class="lthn">default<\/span><\/span><span class="lth" tabindex="0" data-theme-name="dark" data-tip="dark: #8C7AF0" aria-label="dark: #8C7AF0"><span class="lsw"><span style="background:#8C7AF0"/);
  // Default first, then the other themes in the payload's order.
  const fundo = entry(v, "fundo");
  assert.deepEqual([...fundo.matchAll(/data-theme-name="([^"]+)"/g)].map((m) => m[1]), ["default", "dark", "light"]);
  assert.match(fundo, /<code>site\/src\/styles\/app\.min\.css:1:214<\/code>/, "col when the core gives one");
  // One theme only: the 2.3 single sample, no theme labels.
  const a1 = entry(v, "a1");
  assert.doesNotMatch(a1, /lthemes/);
  assert.match(a1, /<span class="lsw"><span style="background:oklch\(0\.72 0\.12 40\)"/);
  assert.match(a1, /<span class="lscope"[^>]*>scope <code>\.t-palco<\/code><\/span>/);
  assert.match(a1, /<code>site\/src\/styles\/modulo\.css:8<\/code>/, "col null: file:line as before");
  // The data-URI: never drawn, clipped to 60 characters, with its size.
  const grao = entry(v, "grao");
  assert.doesNotMatch(grao, /style=/);
  // The core sends it already cut ("<60 characters>… (2.1 KB)"): the board shows the 60 and the size once.
  const sent = FIX24().foundations.find((f) => f.id === "grao").value;
  assert.ok(grao.includes(`${sent.slice(0, 60)}…</code><span class="lsize">2.1 KB</span>`), "60 characters and the size");
  assert.ok(!grao.includes("… (2.1 KB)</code>"), "the core's mark is not shown twice");
  assert.match(grao, /title="Clipped: the full value has 2\.1 KB"/);
  // Radius per theme.
  const raio = entry(v, "raio");
  assert.match(raio, /data-theme-name="default"[^>]*><span class="lradius" style="border-radius:0\.5rem">[\s\S]*data-theme-name="dark"[^>]*><span class="lradius" style="border-radius:0\.75rem">/);
  // A long value without clipped/bytes from the core is clipped by the board, sized from its length.
  const lib = FIX24();
  lib.foundations = [{ id: "long", kind: "color", name: "Long", value: `#${"a".repeat(130)}`, file: "x.css", line: 1, state: "active" }];
  const long = entry(page(lib).els.view.innerHTML, "long");
  assert.match(long, /<span class="lsize">131 B<\/span>/);
});

test("2.4 Needs you: token-out-of-scope joins the Library queue; POST only on its prepared action", async () => {
  const snap = page(FIX24()).els;
  assert.match(snap.nav.innerHTML, /Library <span class="pill y"[^>]*>1<\/span>/);
  assert.match(snap.view.innerHTML, /data-pending="btn-h"><div class="tx"><span class="pkind">Active token out of scope<\/span>/);
  // The action as libraryPending (library.mjs) emits it: Remove, { action: "remove" }.
  assert.match(snap.view.innerHTML, /data-tip="In chat: kondo library remove btn-h --user-said &#39;\.\.\.&#39;"><button type="button" class="btn sml primary" disabled>Remove<\/button>/);
  assert.doesNotMatch(snap.view.innerHTML, /data-act="pending"/, "the snapshot posts nothing");
  const calls = [];
  const run = page(FIX24(), { live: true, fetch: fetchLog(calls, () => ({ ok: true, library: { ...FIX24(), pending: [] }, project: { personas: [] } })) });
  assert.equal(calls.length, 0, "rendering the new fields posts nothing");
  assert.match(run.els.view.innerHTML, /data-act="pending" data-i="0" data-j="0"[^>]*>Remove/);
  // The new fields carry no action at all.
  const btn = entry(run.els.view.innerHTML, "btn").replace(/<div class="lshot">[\s\S]*?<\/div>/, "");
  assert.doesNotMatch(btn, /data-act=/, "only the screenshot (2.1) opens anything");
  await vm.runInContext('ACT.pending({ dataset: { i: "0", j: "0" } })', run.ctx);
  assert.deepEqual(calls, [{ url: "/api/library/btn-h", method: "POST", body: { action: "remove" }, token: TOKEN }]);
  // An action that points outside the Library and Project routes is never posted.
  const bad = FIX24();
  bad.pending[0].actions[0].api.path = "/api/items/x/move";
  const r2 = page(bad, { live: true, fetch: fetchLog([], () => ({})) });
  assert.match(r2.els.view.innerHTML, /<span class="pcmd"[^>]*><button type="button" class="btn sml primary" disabled>Remove<\/button>/);
});

test("2.4 search reads selector, variants, states, appears and scope", () => {
  const run = page(FIX24());
  const grid = (q) => vm.runInContext(`E.lkind = "all"; E.lq = ${JSON.stringify(q)}; libGrid()`, run.ctx);
  assert.match(grid(".btn.perigo"), /data-lib="btn"/);
  assert.match(grid("focus-visible"), /data-lib="btn"/);
  assert.doesNotMatch(grid("focus-visible"), /data-lib="s-tab"/);
  assert.match(grid("aria-selected"), /data-lib="s-tab"/);
  assert.match(grid("/mundo/"), /data-lib="btn"/);
  assert.match(grid(".t-palco"), /data-lib="a1"/);
  assert.doesNotMatch(grid(".t-palco"), /data-lib="acao"/);
});

const XSS = '"><img src=x onerror=alert(1)><script>alert(2)</script>\'`';
test("2.4 XSS: every new string field is escaped", () => {
  const lib = FIX24();
  const c = lib.components[0];
  c.selector = XSS;
  c.variants = [{ name: XSS, selector: XSS }];
  c.states = [{ name: XSS, trigger: XSS }];
  c.rules = ["must", "must not", "should", "should not"].map((force) => ({ force, text: XSS }));
  c.never = [XSS];
  c.appears = [XSS];
  c.goneReason = XSS; // not a known reason: ignored
  const s = lib.components[1];
  s.selector = XSS;
  const f = lib.foundations[0];
  f.scope = XSS;
  f.values = { default: XSS, dark: XSS, [XSS]: XSS };
  f.col = XSS;
  f.bytes = XSS;
  const g = lib.foundations[3];
  g.values = { default: XSS.repeat(10), dark: XSS };
  g.value = XSS.repeat(10);
  lib.pending[0].kind = "token-out-of-scope";
  lib.pending[0].text = XSS;
  lib.pending[0].src = XSS;
  // The fixture's own png screenshot is the only image allowed on the page.
  const v = page(lib).els.view.innerHTML.replace(/<img src="data:image\/png;base64,[A-Za-z0-9+/=]+" alt="">/g, "");
  assert.doesNotMatch(v, /<img|<script/i);
  assert.ok(!v.includes(XSS), "the raw string never appears");
  // The escaped text is still shown.
  assert.ok(v.includes("&quot;&gt;&lt;img src=x onerror=alert(1)&gt;"));
  assert.match(entry(v, "btn"), /<span class="lforce f-mustnot">MUST NOT<\/span><span>&quot;&gt;&lt;img/);
  assert.match(entry(v, "btn"), /data-copy="&quot;&gt;&lt;img/);
  assert.doesNotMatch(entry(v, "acao"), /:&quot;/, "col that is not a number is not drawn");
  // Every attribute value stays inside its quotes: no attribute name made of the payload.
  for (const m of v.matchAll(/<[a-z]+\s([^>]*)>/g)) assert.doesNotMatch(m[1].replace(/="[^"]*"/g, '=""'), /onerror|src=x|alert/, m[0]);
});

test("2.4 CSS: an unsafe value never reaches style, in any theme", () => {
  const BAD = ["red;background:url(https://example.com/x)", "url(javascript:alert(1))", "expression(alert(1))", "#fff}body{display:none", "1px;position:fixed", "0.5rem\"onmouseover=\"x", "rgb(1,2,3);x:y", `url(data:image/svg+xml;base64,${"A".repeat(40)})`];
  const lib = FIX24();
  lib.foundations = BAD.flatMap((bad, i) => ["color", "space", "radius", "type", "other"].map((kind) => ({
    id: `t${i}${kind}`, kind, name: "Bad", value: bad, values: { default: bad, dark: bad, light: "#000" }, file: "x.css", line: 1, state: "active",
  })));
  const v = page(lib).els.view.innerHTML;
  const styles = [...v.matchAll(/style="([^"]*)"/g)].map((m) => m[1]);
  assert.ok(styles.length > 0);
  const OK = /^(background:(#[0-9a-f]{3,8}|[a-z]{3,20})|width:\d+(\.\d+)?px|border-radius:-?\d*\.?\d+(px|rem|em|%)|font(-family)?:[\w\s,&#;./%-]+)$/i;
  for (const st of styles) assert.match(st, OK, `style kept safe: ${st}`);
  assert.doesNotMatch(v, /style="[^"]*(url\(|expression|;[a-z-]+:|\}|javascript)/i);
  // The values themselves still show, escaped, as text.
  assert.ok(v.includes("red;background:url(https://example.com/x)"));
});

test("2.4 defensive: wrong types read as empty, nothing breaks", () => {
  const lib = FIX24();
  Object.assign(lib.components[0], { selector: 42, variants: "x", states: [null, 3, { trigger: ":hover" }], rules: [null, { force: "may", text: "x" }, { force: "must" }], never: [null, 7, ""], appears: {}, shotStale: "yes", shotCommitMissing: 1, goneReason: "other" });
  Object.assign(lib.foundations[0], { values: ["#fff", "#000"], scope: {}, col: "3", clipped: "true", bytes: -1 });
  const btn = entry(page(lib).els.view.innerHTML, "btn");
  assert.doesNotMatch(btn, /lchips|lrules|lappears|Old screenshot|Screenshot commit|Gone from code/);
  assert.match(btn, /<code class="lsel" title="Selector">42<\/code>/, "a number selector shows as text");
  assert.match(btn, /<div class="lnever"><span class="lk">Never<\/span><span class="litems"><code>7<\/code><\/span><\/div>/);
  const acao = entry(page(lib).els.view.innerHTML, "acao");
  assert.doesNotMatch(acao, /lthemes|lscope|:12:3/);
  assert.match(acao, /<span class="lsw"><span style="background:#3B2F8F"/, "values not an object: the 2.3 value is used");
});

test("2.4 compatibility: a 2.3 payload renders the Library exactly as before", () => {
  const run = page(FIX23());
  assert.equal(run.els.view.innerHTML, GOLDEN23());
  assert.match(run.els.nav.innerHTML, /Library <span class="pill y"[^>]*>2<\/span>/);
  // No DATA.library at all: the empty Library, as before.
  assert.match(page(undefined).els.view.innerHTML, /<h2>The Library is empty<\/h2>/);
});

// --- fix round (cross-review) -------------------------------------------------------------------------

test("fix 1: clipped/bytes describe only their own value; each theme is judged by itself (old and per-theme shapes)", () => {
  const v = page(FIX24()).els.view.innerHTML;
  // The core today: clipped true because the dark value is long, bytes of the default. The default stays whole.
  const tex = entry(v, "textura");
  assert.match(tex, /data-theme-name="default" data-tip="default: none"[^>]*><code class="lval">none<\/code>/);
  assert.match(tex, /data-theme-name="dark" data-tip="dark: url\(data:image\/svg\+xml;base64,PHN2Z[^"]*… \(3\.4 KB\)"[^>]*><span class="lvalbox"><code class="lval lclip" title="Clipped: the full value has 3\.4 KB">/);
  assert.match(tex, /<div class="lmeta"><span class="pkind">Token<\/span><code>none<\/code><\/div>/, "the default value line is not clipped");
  assert.doesNotMatch(tex, /4 B/, "the default's bytes never size another theme");
  // The per-theme shape: { text | value, clipped, bytes } for each theme.
  const lib = FIX24();
  const long = `url(data:image/png;base64,${"A".repeat(200)})`;
  lib.foundations = [{ id: "pt", kind: "color", name: "Per theme", value: "#111111", clipped: false, bytes: 7, file: "x.css", line: 3, state: "active",
    values: { default: { text: "#111111", clipped: false, bytes: 7 }, dark: { value: `${long.slice(0, 60)}… (5.0 KB)`, clipped: true, bytes: 5120 }, light: { text: "#ffffff" } } }];
  const pt = entry(page(lib).els.view.innerHTML, "pt");
  assert.match(pt, /data-theme-name="default"[^>]*><span class="lsw"><span style="background:#111111"/);
  assert.match(pt, /data-theme-name="dark"[^>]*><span class="lvalbox"><code class="lval lclip" title="Clipped: the full value has 5\.0 KB">url\(data:image\/png;base64,A+…<\/code><span class="lsize">5\.0 KB<\/span>/);
  assert.match(pt, /data-theme-name="light"[^>]*><span class="lsw"><span style="background:#ffffff"/);
  // A short text is never shown as cut, whatever flag comes with it.
  lib.foundations = [{ id: "sh", kind: "color", name: "Short", value: "#222222", clipped: true, bytes: 9000, file: "x.css", line: 1, state: "active" }];
  const sh = entry(page(lib).els.view.innerHTML, "sh");
  assert.match(sh, /<span class="lsw"><span style="background:#222222"/);
  assert.doesNotMatch(sh, /lclip|lsize/);
});

test("fix 2: the fixture follows libraryPending; the board posts the api body as given (fingerprint included)", async () => {
  const p = FIX24().pending[0];
  assert.equal(p.kind, "token-out-of-scope");
  assert.deepEqual(p.actions.map((a) => [a.label, a.api.body]), [["Remove", { action: "remove" }]]);
  // Any extra field the core adds to a body (a fingerprint on accept/reject) goes out unchanged.
  const lib = FIX24();
  const body = { action: "accept", fingerprint: "sha256:0f3a9c", nested: { ids: ["a", "b"] } };
  lib.pending = [{ kind: "component", id: "tip", text: "Tip", src: "proposed", actions: [{ label: "Accept", cmd: "kondo library accept tip", api: { method: "POST", path: "/api/library/tip", body } }] }];
  const calls = [];
  const run = page(lib, { live: true, fetch: fetchLog(calls, () => ({ ok: true, library: lib })) });
  await vm.runInContext('ACT.pending({ dataset: { i: "0", j: "0" } })', run.ctx);
  assert.deepEqual(calls, [{ url: "/api/library/tip", method: "POST", body, token: TOKEN }]);
});

test("fix 2: end to end, a real payload from buildUiPayload() on a temp ledger renders every 2.4 field", async () => {
  const KONDO = path.join(here, "kondo.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-ui24-e2e-"));
  const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "ignore" });
  const kondo = (...a) => execFileSync(process.execPath, [KONDO, ...a, "--repo", dir], { encoding: "utf8" });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  fs.mkdirSync(path.join(dir, "site/src/styles"), { recursive: true });
  const LONG = `url("data:image/svg+xml;utf8,${"%3Cpath d='M0 0h10v10H0z'/%3E".repeat(12)}")`;
  fs.writeFileSync(path.join(dir, "site/src/styles/app.css"), [
    ":root{--cor:#111111;--tex:none;--icone:" + LONG + "}",
    '[data-theme="dark"]{--cor:#eeeeee;--tex:' + LONG + "}",
    ".btn{color:var(--cor)}",
    ".btn.sec{border:1px solid}",
    ".tip{color:var(--cor)}",
    "",
  ].join("\n"));
  git("add", ".");
  git("commit", "-q", "-m", "init");
  kondo("init");
  kondo("library", "tokens", "site/src/styles/app.css", "--user-said", "ok");
  kondo("library", "add", "Button", "--path", "site/src/styles/app.css", "--selector", ".btn",
    "--variant", "primary=.btn", "--variant", "secondary=.btn.sec", "--state", "hover=:hover", "--state", "disabled=:disabled",
    "--must", "`.btn.icon` with aria-label", "--must-not", "two primary buttons", "--should", "a verb", "--should-not", "long labels",
    "--never", ".btn.sec:disabled", "--appears", "/mundo/", "--user-said", "ok");
  kondo("library", "add", "Tip", "--path", "site/src/styles/app.css", "--selector", ".tip");
  const p = buildUiPayload(dir, { now: NOW });
  const L = p.library;
  assert.ok(L && L.components.length >= 2 && L.foundations.length >= 3, "the core fills DATA.library");
  const calls = [];
  const run = runBoard(renderBoardHtml(p, { interactive: true, csrfToken: TOKEN }), { hash: "#library", fetch: fetchLog(calls, () => ({ ok: true, library: L })) });
  const v = run.els.view.innerHTML;
  const btnId = L.components.find((c) => c.selector === ".btn").id;
  const btn = entry(v, btnId);
  assert.match(btn, /<code class="lsel" title="Selector">\.btn<\/code>/);
  assert.match(btn, /data-lfield="variants"[\s\S]*data-tip="\.btn\.sec"[^>]*>secondary</);
  assert.match(btn, /data-lfield="states"[\s\S]*data-tip=":disabled"[^>]*>disabled</);
  for (const f of ["f-must", "f-mustnot", "f-should", "f-shouldnot"]) assert.match(btn, new RegExp(`class="lforce ${f}"`), f);
  assert.match(btn, /<div class="lnever"><span class="lk">Never<\/span><span class="litems"><code>\.btn\.sec:disabled<\/code><\/span><\/div>/);
  assert.match(btn, /class="lroute" data-copy="\/mundo\/"/);
  // Multi-theme token: two samples; the long dark one clipped, the default whole.
  const cor = entry(v, L.foundations.find((f) => /--cor$/.test(f.name) || f.id === "cor").id);
  assert.match(cor, /data-theme-name="default"[\s\S]*background:#111111[\s\S]*data-theme-name="dark"[\s\S]*background:#eeeeee/);
  const texF = L.foundations.find((f) => /tex/.test(f.id));
  const tex = entry(v, texF.id);
  assert.match(tex, /data-theme-name="default" data-tip="default: none"[^>]*><code class="lval">none<\/code>/);
  assert.match(tex, /data-theme-name="dark"[^>]*><span class="lvalbox"><code class="lval lclip"/);
  // Clipped single-theme token: 60 characters and the size, never the whole value, never as a style.
  const ico = entry(v, L.foundations.find((f) => /icone/.test(f.id)).id);
  assert.match(ico, /<span class="lvalbox"><code class="lval lclip" title="Clipped: the full value has \d+(\.\d)? (B|KB)">url\(&quot;data:image\/svg\+xml;utf8,[^<]{1,60}…<\/code><span class="lsize">/);
  assert.equal(ico.match(/class="lval lclip"|class="lclip"/g).length, 1, "the cut value shows once");
  assert.ok(!ico.includes(LONG));
  assert.doesNotMatch(ico, /style=/);
  // The proposed Tip waits in Needs you; its Accept posts exactly the body the core prepared.
  const tipId = L.components.find((c) => c.selector === ".tip").id;
  const i = vm.runInContext("pendingAll()", run.ctx).findIndex((x) => x.id === tipId);
  assert.ok(i >= 0, "the proposed component is pending");
  const prepared = vm.runInContext(`pendingAll()[${i}].actions[0].api`, run.ctx);
  await vm.runInContext(`ACT.pending({ dataset: { i: "${i}", j: "0" } })`, run.ctx);
  assert.deepEqual(calls, [{ url: prepared.path, method: "POST", body: JSON.parse(JSON.stringify(prepared.body)), token: TOKEN }]);
});

test("fix 3: contrast of labels and swatch borders", () => {
  const css = fs.readFileSync(path.join(here, "ui", "board.css"), "utf8");
  const rule = (sel) => css.match(new RegExp(`(^|\\n)${sel.replace(/\./g, "\\.")}\\{([^}]*)\\}`))[2];
  for (const sel of [".lk", ".lscope", ".lthn"]) {
    assert.match(rule(sel), /color:var\(--ink2\)/, sel);
    assert.doesNotMatch(rule(sel), /--ink3/, sel);
  }
  assert.match(rule(".lsw span"), /box-shadow:inset 0 0 0 1px color-mix\(in srgb,var\(--ink\) 18%,transparent\)/);
});

test("fix 4: routes have an aria-label; chips and theme samples are focusable and use the board tooltip", () => {
  const run = page(FIX24());
  const v = run.els.view.innerHTML;
  assert.match(entry(v, "btn"), /class="lroute" data-copy="\/mundo\/" data-copy-msg="Route copied" aria-label="Copy route \/mundo\/"/);
  const css = fs.readFileSync(path.join(here, "ui", "board.css"), "utf8");
  assert.match(css, /\.lroute code\{padding:0;background:none;/);
  assert.match(css, /\.lvar:focus-visible,\.lth:focus-visible\{outline/);
  // Every chip and theme sample: tabindex 0 and data-tip, no native title.
  const tags = [...v.matchAll(/<span class="(pchip lvar|lth)"[^>]*>/g)].map((m) => m[0]);
  assert.ok(tags.length >= 10);
  for (const t of tags) {
    assert.match(t, /tabindex="0"/, t);
    assert.match(t, /data-tip="[^"]+"/, t);
    assert.doesNotMatch(t, /title=/, t);
  }
  // The tooltip text the board shows on focus (focusin) and hover is the selector itself.
  assert.equal(vm.runInContext('tipText({ closest() { return null; }, dataset: { tip: ":focus-visible" } })', run.ctx), ":focus-visible");
});

test("fix 5: wrong types for value, areas and uses; gone foundation; col only when > 0; shot modal notes; / focuses the Library search", () => {
  const lib = FIX24();
  Object.assign(lib.foundations[0], { value: 12, values: undefined, areas: "all", gone: true });
  Object.assign(lib.components[0], { uses: "rv", areas: { x: 1 } });
  const run = page(lib);
  const v = run.els.view.innerHTML;
  const acao = entry(v, "acao");
  assert.match(acao, /<article class="ppanel lcard gone " data-lib="acao">/);
  assert.match(acao, /<div class="lmeta"><span class="pkind">Color<\/span><code>12<\/code><\/div>/);
  assert.doesNotMatch(acao, /whole project/, "areas that are not a list read as empty");
  assert.match(entry(v, "btn"), /No reuse recorded yet/);
  assert.match(entry(v, "textura"), /<code>site\/src\/styles\/app\.css:70<\/code>/, "col 0 is not shown");
  assert.match(entry(v, "fundo"), /app\.min\.css:1:214/);
  // The enlarged screenshot repeats the state of the picture.
  assert.match(entry(v, "btn"), /class="lshotbtn" data-act="shot"[^>]*data-stale="1"/);
  vm.runInContext('ACT.shot({ dataset: { src: "data:image/png;base64,iVBORw0KGgo=", cap: "Button", stale: "1", nocommit: "1" } })', run.ctx);
  assert.match(run.els.mbody.innerHTML, /<p class="shotnote" role="note"><span class="pchip attn">Old screenshot<\/span>/);
  assert.match(run.els.mbody.innerHTML, /<span class="pchip">Screenshot commit not found<\/span>/);
  vm.runInContext('ACT.shot({ dataset: { src: "data:image/png;base64,iVBORw0KGgo=", cap: "Journey" } })', run.ctx);
  assert.doesNotMatch(run.els.mbody.innerHTML, /shotnote/, "other screenshots carry no note");
  // "/" on the Library tab focuses #lq.
  run.els.modal.open = false;
  let focused = "";
  for (const id of ["q", "mq", "lq"]) run.els[id] = Object.assign(run.els[id] || {}, { id, focus() { focused = id; } });
  assert.equal(vm.runInContext("E.tab", run.ctx), "library");
  vm.runInContext('onKey({ key: "/", target: { tagName: "BODY", closest() { return null; } }, preventDefault() {} })', run.ctx);
  assert.equal(focused, "lq");
});

// --- final round (final review) -----------------------------------------------------------------------

// A focusable chip and the #tip element with a working classList and a rect the test moves.
function tipRig(run) {
  const on = new Set();
  const tip = Object.assign(run.els.tip || {}, { offsetWidth: 80, offsetHeight: 24, style: {}, innerHTML: "", parentNode: null, classList: { add: (c) => on.add(c), remove: (c) => on.delete(c), contains: (c) => on.has(c), toggle() {} } });
  run.els.tip = tip;
  const body = run.ctx.document.body;
  body.appendChild = (x) => { x.parentNode = body; };
  const chip = { rect: { top: 1000, bottom: 1022, left: 100, right: 160, width: 60, height: 22 }, dataset: { tip: ".btn.sec" }, getAttribute() { return null; }, getBoundingClientRect() { return this.rect; } };
  chip.closest = (sel) => (sel === "[data-tip]" ? chip : null);
  chip.contains = (x) => x === chip;
  return { tip, chip, on };
}
const fire = (run, type, e = {}) => (run.listeners[type] || []).forEach((fn) => fn({ target: { tagName: "BODY", classList: { contains: () => false }, closest: () => null }, preventDefault() {}, ...e }));

test("final 1: the keyboard tooltip follows its focused element through the scroll it causes", () => {
  const run = page(FIX24());
  const { tip, chip, on } = tipRig(run);
  // Focus opens the tip; the browser then scrolls the chip into view.
  run.ctx.document.activeElement = chip;
  fire(run, "focusin", { target: chip });
  assert.ok(on.has("on"), "focus opens the tip");
  assert.equal(tip.innerHTML, ".btn.sec");
  chip.rect = { ...chip.rect, top: 400, bottom: 422 };
  fire(run, "scroll");
  assert.ok(on.has("on"), "still shown after the scroll that focus caused");
  assert.equal(tip.style.top, "430px", "repositioned under the chip");
  // It goes when the focused element leaves the viewport…
  chip.rect = { ...chip.rect, top: -200, bottom: -178 };
  fire(run, "scroll");
  assert.ok(!on.has("on"), "hidden once out of view");
  // …or when the focus is elsewhere, on Escape, on focusout and on pointerdown.
  chip.rect = { ...chip.rect, top: 400, bottom: 422 };
  fire(run, "focusin", { target: chip });
  run.ctx.document.activeElement = run.ctx.document.body;
  fire(run, "scroll");
  assert.ok(!on.has("on"), "a scroll with the focus elsewhere hides it");
  run.ctx.document.activeElement = chip;
  fire(run, "focusin", { target: chip });
  fire(run, "keydown", { key: "Escape", target: chip });
  assert.ok(!on.has("on"), "Escape hides it");
  fire(run, "focusin", { target: chip });
  fire(run, "focusout", { target: chip });
  assert.ok(!on.has("on"), "focusout hides it");
  fire(run, "focusin", { target: chip });
  fire(run, "pointerdown", { target: chip });
  assert.ok(!on.has("on"), "pointerdown hides it");
});

test("final 2: token cards: room for the caption; a token without a visual sample shows its value once", () => {
  const css = fs.readFileSync(path.join(here, "ui", "board.css"), "utf8");
  assert.match(css, /\n\.lshot\{[^}]*padding:var\(--s3\) var\(--s3\) 24px/);
  const v = page(FIX24()).els.view.innerHTML;
  const grao = entry(v, "grao");
  assert.equal(grao.match(/lclip/g).length, 1, "clipped single theme: once, in the top area");
  assert.match(grao, /<div class="lmeta"><span class="pkind">Token<\/span><\/div>/);
  const lib = FIX24();
  lib.foundations = [{ id: "ease", kind: "other", name: "Ease", value: "cubic-bezier(.2,.7,.2,1)", file: "x.css", line: 2, state: "active" }];
  const ease = entry(page(lib).els.view.innerHTML, "ease");
  assert.equal(ease.match(/cubic-bezier/g).length, 1, "kind other: once");
  // A sample that draws (a color) keeps the value in the meta line, as in 2.3.
  assert.match(entry(v, "a1"), /<div class="lmeta"><span class="pkind">Color<\/span><code>oklch\(0\.72 0\.12 40\)<\/code><\/div>/);
  // Multi-theme: samples on top, the default in the meta line.
  assert.match(entry(v, "textura"), /<div class="lmeta"><span class="pkind">Token<\/span><code>none<\/code><\/div>/);
});

test("final 3: contrast of the Needs you provenance and the Use for / not for labels", () => {
  const css = fs.readFileSync(path.join(here, "ui", "board.css"), "utf8");
  assert.match(css, /\n\.pneeds \.prov\{color:var\(--ink2\)\}/);
  assert.match(css, /\n\.luse span\{color:var\(--ink2\)\}/);
});

test("final 4: a refused pending answer resyncs the state; bytesByTheme and clippedThemes size each theme", async () => {
  const calls = [];
  const lib = FIX24();
  const fresh = { ...FIX24(), pending: [] };
  const run = page(lib, { live: true, fetch: async (url, init = {}) => {
    calls.push(`${init.method || "GET"} ${url}`);
    if (url === "/api/state") return { ok: true, status: 200, json: async () => ({ ok: true, state: { ...payload(fresh), generatedAt: "x" } }) };
    return { ok: false, status: 409, json: async () => ({ ok: false, error: "btn-h changed on disk: reload and answer again." }) };
  } });
  await vm.runInContext('ACT.pending({ dataset: { i: "0", j: "0" } })', run.ctx);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ["POST /api/library/btn-h", "GET /api/state"], "the 409 is followed by a resync");
  assert.doesNotMatch(run.els.view.innerHTML, /data-pending="btn-h"/, "the stale proposal is gone after the resync");
  // A success does not resync.
  const ok = [];
  const r2 = page(FIX24(), { live: true, fetch: async (url, init = {}) => { ok.push(`${init.method || "GET"} ${url}`); return { ok: true, status: 200, json: async () => ({ ok: true, library: fresh }) }; } });
  await vm.runInContext('ACT.pending({ dataset: { i: "0", j: "0" } })', r2.ctx);
  assert.deepEqual(ok, ["POST /api/library/btn-h"]);

  // Section 7 per-theme fields, with texts that carry no size mark.
  const long = `url(data:image/png;base64,${"B".repeat(60)}`;
  const t = FIX24();
  t.foundations = [{ id: "m", kind: "other", name: "Mixed", value: "none", clipped: false, bytes: 4, file: "x.css", line: 1, state: "active",
    values: { default: "none", dark: long, light: long.slice(0, 50) }, bytesByTheme: { default: 4, dark: 3277, light: 50 }, clippedThemes: ["dark"] }];
  const m = entry(page(t).els.view.innerHTML, "m");
  assert.match(m, /data-theme-name="dark"[^>]*><span class="lvalbox"><code class="lval lclip" title="Clipped: the full value has 3\.2 KB">/);
  assert.match(m, /data-theme-name="default"[^>]*><code class="lval">none<\/code>/);
  assert.match(m, /data-theme-name="light"[^>]*><code class="lval">url\(data:image\/png;base64,B+<\/code>/, "not in clippedThemes: whole");
  // Without them, the mark in the string still works.
  t.foundations[0].values.dark = `${long.slice(0, 60)}… (7.5 KB)`;
  delete t.foundations[0].bytesByTheme;
  delete t.foundations[0].clippedThemes;
  assert.match(entry(page(t).els.view.innerHTML, "m"), /title="Clipped: the full value has 7\.5 KB"/);
});

test("final 5: badge order, gone without a screenshot, label column, toast commands, snapshot banner", async () => {
  const lib = FIX24();
  Object.assign(lib.components[1], { state: "proposed", isNew: true, avoid: "btn" });
  const v = page(lib).els.view.innerHTML;
  const tab = entry(v, "s-tab");
  const order = ["Gone from code", "Proposed", "Avoid →", "New", "Screenshot commit not found"].map((t) => tab.indexOf(t));
  assert.ok(order.every((x, i) => x > 0 && (i === 0 || x > order[i - 1])), `order ${order}`);
  assert.match(entry(v, "placa"), /<span class="lnoshot"><span class="sm">Gone from code · no screenshot<\/span><\/span>/);
  // A live component without an image keeps the Definition of done placeholder.
  lib.components[0].shot = "";
  assert.match(entry(page(lib).els.view.innerHTML, "btn"), /No screenshot yet\. The agent takes one during the Definition of done\./);
  // Label left, items right.
  assert.match(entry(v, "btn"), /<div class="lappears"><span class="lk">Appears on<\/span><span class="litems"><button/);
  const css = fs.readFileSync(path.join(here, "ui", "board.css"), "utf8");
  assert.match(css, /\.lchips,\.lnever,\.lappears\{display:grid;grid-template-columns:auto minmax\(0,1fr\)/);
  // The toast drops the 2.0+ commands too.
  const { humanizeToastError } = await import("./ui/toastHumanize.mjs");
  for (const c of ["library", "project", "rule", "term", "persona", "dod", "journey", "finding", "arch", "pending", "readme"]) {
    assert.equal(humanizeToastError(`Entry x changed on disk. Run kondo ${c} x --user-said "..."`), "Entry x changed on disk.", c);
  }
  // The snapshot banner says how to reach the command.
  assert.match(v, /This snapshot is read-only: click an answer, or press Enter on it, to open its command to copy\./);
});

test("2.4.3: one /api/state at a time; a sync asked for meanwhile runs once after it", async () => {
  const calls = [];
  let release;
  const gate = new Promise((r) => { release = r; });
  const fresh = FIX24();
  const run = page(FIX24(), { live: true, fetch: async (url, init = {}) => {
    calls.push(`${init.method || "GET"} ${url}`);
    if (calls.length === 1) await gate;
    return { ok: true, status: 200, json: async () => ({ ok: true, state: { ...payload(fresh), generatedAt: "x" } }) };
  } });
  const first = vm.runInContext("sync(true)", run.ctx);
  for (let i = 0; i < 5; i += 1) vm.runInContext("sync(true)", run.ctx);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ["GET /api/state"], "no request stacks while one is running");
  release();
  await first;
  for (let i = 0; i < 5; i += 1) await new Promise((r) => setImmediate(r));
  assert.deepEqual(calls, ["GET /api/state", "GET /api/state"], "the calls asked for meanwhile become one");
});
