import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createItem, createArea, briefItem, checkDrift, strictFailures, initKondo } from "./core.mjs";
import { runCli } from "./kondo.mjs";
import { buildUiPayload } from "./ui.mjs";
import { createRequestHandler } from "./server.mjs";
import { markAudit, sessionLines, projectPending } from "./project.mjs";
import { imageBudget } from "./refs.mjs";
import {
  readLibrary,
  libraryPayload,
  libraryEntries,
  libraryAudit,
  parseTokens,
  tokenKind,
  addComponent,
  acceptLibrary,
  libraryTokens,
  moveLibrary,
  useLibrary,
  libraryFile,
  acceptLibraryFile,
  rejectLibraryFile,
  inlineShots,
  SHOT_MAX,
  boardLibraryAction,
  scopedTokens,
  tokenScopeOf,
  clipValue,
  selectorInText,
  shortId,
  libraryFind,
  libraryShow,
  libraryWarnings,
  editLibraryEntry,
} from "./library.mjs";
import { kondoPaths } from "./core.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(HERE, "fixtures", "library", "tokens.css");
const SAID = "pode registrar";
const PORT = 4175;

const git = (dir, ...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();

function initRepo(lang = "pt") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-library-"));
  git(dir, "init", "-q");
  git(dir, "config", "user.email", "test@example.com");
  git(dir, "config", "user.name", "Test");
  fs.mkdirSync(path.join(dir, "site/src/components"), { recursive: true });
  fs.mkdirSync(path.join(dir, "site/src/styles"), { recursive: true });
  fs.writeFileSync(path.join(dir, "README.md"), "# Test\n");
  fs.writeFileSync(path.join(dir, "site/src/components/Abas.astro"), "<nav>abas</nav>\n");
  fs.writeFileSync(path.join(dir, "site/src/components/Tabs.astro"), "<nav>tabs</nav>\n");
  fs.copyFileSync(FIXTURE, path.join(dir, "site/src/styles/tokens.css"));
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "init");
  runCli(["init", "--lang", lang, "--repo", dir]);
  return dir;
}

const cli = (dir, ...args) => runCli([...args, "--repo", dir]);
const cliJson = (dir, ...args) => JSON.parse(cli(dir, ...args, "--json").out);
const libText = (dir) => fs.readFileSync(libraryFile(dir), "utf8");

function handler(dir) {
  const token = crypto.randomBytes(32).toString("hex");
  return { token, handle: createRequestHandler(dir, { csrfToken: token, port: PORT }) };
}

async function post(handle, url, body, headers = {}) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]);
  req.method = "POST";
  req.url = url;
  req.headers = Object.fromEntries(Object.entries({ host: `127.0.0.1:${PORT}`, "content-type": "application/json", origin: `http://127.0.0.1:${PORT}`, ...headers }).filter(([, v]) => v !== undefined));
  const res = {
    statusCode: 0, headers: {}, body: "", headersSent: false,
    writeHead(s, h = {}) { this.statusCode = s; this.headersSent = true; this.headers = h; },
    end(chunk) { if (chunk) this.body = String(chunk); },
  };
  await handle(req, res);
  return { status: res.statusCode, json: res.body ? JSON.parse(res.body) : null };
}

test("library.md format: id, kind, state and path on the line; use for / not for / areas, from, card and added below; idempotent", () => {
  const dir = initRepo();
  createItem(dir, { id: "lab", title: "Lab", summary: "S" });
  const res = cliJson(dir, "library", "add", "Abas", "--path", "site/src/components/Abas.astro", "--use-for", "visões do mesmo objeto", "--not-for", "passos de um fluxo", "--card", "lab");
  assert.equal(res.id, "abas");
  assert.equal(res.state, "proposed");
  const text = libText(dir);
  assert.match(text, /^# Library\n/);
  assert.match(text, /## Foundations\n\n## Components\n\n- abas · component · proposed · site\/src\/components\/Abas\.astro — Abas\n  use for: visões do mesmo objeto · not for: passos de um fluxo · areas: all\n  from: lab\n  card: lab\n  added: \d{4}-\d{2}-\d{2}\n$/);
  // Reading changes nothing; adding the same path (or name) again is refused.
  cli(dir, "library");
  libraryPayload(dir);
  assert.equal(libText(dir), text);
  assert.throws(() => addComponent(dir, { name: "Outra", path: "site/src/components/Abas.astro" }), /Already in the Library: abas/);
  // 2.4: equal names on different (path, selector) pairs do not collide (tested in "2.4 6").
  assert.throws(() => addComponent(dir, { name: "X", path: "site/nao-existe.astro" }), /does not exist/);
  assert.throws(() => addComponent(dir, { name: "X", path: "../fora.astro" }), /outside the repository/);
  // A rewrite keeps the rest of the file byte for byte; recording the same use twice changes nothing.
  acceptLibrary(dir, { id: "abas", userSaid: SAID });
  useLibrary(dir, { id: "abas", card: "lab" });
  const once = libText(dir);
  assert.equal(useLibrary(dir, { id: "abas", card: "lab" }).changed, false);
  assert.equal(libText(dir), once);
  assert.match(once, /- abas · component · active · site\/src\/components\/Abas\.astro — Abas\n  use for: .*\n  from: lab · said: "pode registrar"\n  card: lab\n  uses: lab\n  added: /);
  // The spec's example line (no state, no name) reads: the id is the name, and without the user's words
  // it waits in pending.
  fs.appendFileSync(libraryFile(dir), "- tabs · component · site/src/components/Tabs.astro\n  use for: abas antigas · areas: all\n");
  const tabs = readLibrary(dir).entries.find((e) => e.id === "tabs");
  assert.equal(tabs.name, "tabs");
  assert.equal(tabs.state, "active");
  assert.ok(libraryPayload(dir).pending.some((p) => p.id === "tabs" && p.kind === "component"));
  assert.deepEqual(readLibrary(dir).malformed, []);
});

test("the lock: an active entry needs the user's words (or a click); the agent may withdraw only its own proposal", () => {
  const dir = initRepo();
  const p = addComponent(dir, { name: "Abas", path: "site/src/components/Abas.astro" });
  assert.equal(p.state, "proposed");
  assert.throws(() => cli(dir, "library", "accept", "abas"), /user's decision/);
  assert.throws(() => cli(dir, "library", "reject", "abas"), /user's decision/);
  const a = cliJson(dir, "library", "add", "Tabs", "--path", "site/src/components/Tabs.astro", "--user-said", SAID);
  assert.equal(a.state, "active");
  assert.equal(libraryPayload(dir).components.find((c) => c.id === "tabs").state, "active");
  assert.throws(() => cli(dir, "library", "remove", "tabs"), /user's decision/);
  assert.throws(() => cli(dir, "library", "avoid", "abas", "--to", "tabs"), /user's decision/);
  assert.equal(cliJson(dir, "library", "remove", "abas").state, "retired", "the agent withdraws its proposal");
  cli(dir, "library", "remove", "tabs", "--user-said", "pode tirar");
  assert.deepEqual(libraryPayload(dir).components.map((c) => c.state), ["retired", "retired"]);
  // A rejected entry is kept and never proposed again.
  fs.writeFileSync(path.join(dir, "site/src/components/Card.astro"), "<div/>\n");
  addComponent(dir, { name: "Card", path: "site/src/components/Card.astro" });
  cli(dir, "library", "reject", "card", "--user-said", "não");
  assert.throws(() => addComponent(dir, { name: "Card", path: "site/src/components/Card.astro" }), /rejected card/);
  assert.ok(!libraryPayload(dir).components.some((c) => c.id === "card"), "rejected lines are left out of the payload");
});

test("tokens: one foundation per custom property of the CSS, with kind, value and line read from the file; nothing runs; a second run adds nothing", () => {
  const css = fs.readFileSync(FIXTURE, "utf8");
  const tokens = parseTokens(css, "tokens.css");
  assert.deepEqual(tokens.map((t) => [t.name, t.kind]), [
    ["--cor-primaria", "color"], ["--cor-texto", "color"], ["--brand", "color"], ["--space-1", "space"], ["--space-2", "space"],
    ["--font-body", "type"], ["--text-lg", "type"], ["--radius-md", "radius"], ["--shadow-1", "other"],
  ]);
  assert.deepEqual(tokens[0], { name: "--cor-primaria", value: "#1a73e8", line: 4, kind: "color" }, "the first definition wins; comments are skipped");
  assert.equal(tokens.find((t) => t.name === "--font-body").value, '"Inter", system-ui, sans-serif');
  assert.deepEqual(parseTokens("$gap: 12px !default;\n// $nao: 1px;\n", "a.scss").map((t) => [t.name, t.value, t.kind]), [["$gap", "12px", "space"]]);
  assert.equal(tokenKind("--x", "hsl(10 20% 30%)"), "color");
  // kondo 2.4: short radius names, only with a length value.
  assert.equal(tokenKind("--r", "0.5rem"), "radius");
  assert.equal(tokenKind("--r-sm", "4px"), "radius");
  assert.equal(tokenKind("--r2", "8px 8px 0 0"), "radius");
  assert.equal(tokenKind("--rad", "50%"), "radius");
  assert.equal(tokenKind("--canto", "6px"), "radius");
  assert.equal(tokenKind("--r", "#123"), "color");
  assert.equal(tokenKind("--row-gap", "1rem"), "space");
  assert.equal(tokenKind("--ruido", "0.2"), "other");

  const dir = initRepo();
  const res = cliJson(dir, "library", "tokens", "site/src/styles/tokens.css");
  assert.equal(res.found, 9);
  assert.equal(res.added.length, 9);
  assert.ok(res.added.every((t) => t.state === "proposed"));
  const text = libText(dir);
  // kondo 2.4: the dark value of the same variable (in @media prefers-color-scheme) rides on the same entry.
  assert.match(text, /- cor-primaria · color · proposed · site\/src\/styles\/tokens\.css:4 — --cor-primaria\n  value: #1a73e8\n  value dark: #8ab4f8\n  areas: all\n  from: inferred from site\/src\/styles\/tokens\.css\n  added: /);
  const again = cliJson(dir, "library", "tokens", "site/src/styles/tokens.css");
  assert.equal(again.added.length, 0);
  assert.equal(again.skipped.length, 9);
  assert.equal(libText(dir), text, "idempotent");
  const view = libraryPayload(dir);
  assert.equal(view.foundations.length, 9);
  const group = view.pending.filter((p) => p.kind === "foundation");
  assert.equal(group.length, 1, "one Needs you item per CSS file");
  assert.equal(group[0].text, "9 tokens from site/src/styles/tokens.css");
  assert.equal(group[0].id, "cor-primaria");
  assert.deepEqual(group[0].actions.map((a) => [a.label, a.cmd, a.api.body.action]), [
    ["Accept all", "kondo library accept --file 'site/src/styles/tokens.css' --user-said '...'", "accept-all"],
    ["Reject all", "kondo library reject --file 'site/src/styles/tokens.css' --user-said '...'", "reject-all"],
  ]);
  // The value is the code's: a change in the CSS shows on the next read, without touching library.md.
  const cssFile = path.join(dir, "site/src/styles/tokens.css");
  fs.writeFileSync(cssFile, `/* moved down */\n${fs.readFileSync(cssFile, "utf8").replace("#1a73e8", "#0b57d0")}`);
  const live = libraryPayload(dir).foundations.find((f) => f.id === "cor-primaria");
  assert.equal(live.value, "#0b57d0");
  assert.equal(live.line, 5);
  assert.equal(libText(dir), text);
  assert.throws(() => cli(dir, "library", "tokens", "README.md"), /not a CSS file/);
});

test("gone from code: moving a component lights the warning and suggests the new path; Move settles it", () => {
  const dir = initRepo();
  addComponent(dir, { name: "Abas", path: "site/src/components/Abas.astro", userSaid: SAID });
  assert.equal(libraryPayload(dir).components[0].gone, false);
  // A rename git knows (committed).
  fs.mkdirSync(path.join(dir, "site/src/ui"), { recursive: true });
  git(dir, "mv", "site/src/components/Abas.astro", "site/src/ui/AbasNovas.astro");
  git(dir, "commit", "-q", "-m", "move");
  const c = libraryPayload(dir).components[0];
  assert.equal(c.gone, true);
  assert.equal(c.movedTo, "site/src/ui/AbasNovas.astro");
  const pending = libraryPayload(dir).pending.find((p) => p.id === "abas");
  assert.equal(pending.kind, "gone");
  assert.deepEqual(pending.actions.map((a) => a.label), ["Move to site/src/ui/AbasNovas.astro", "Remove"]);
  assert.deepEqual(pending.actions[0].api, { method: "POST", path: "/api/library/abas", body: { action: "move", path: "site/src/ui/AbasNovas.astro" } });
  assert.equal(pending.actions[0].cmd, "kondo library move abas --path 'site/src/ui/AbasNovas.astro'");
  const w = checkDrift(dir).warnings.find((x) => x.code === "library_gone");
  assert.ok(w);
  assert.match(w.message, /moved to site\/src\/ui\/AbasNovas\.astro/);
  cli(dir, "library", "move", "abas", "--path", "site/src/ui/AbasNovas.astro");
  assert.equal(libraryPayload(dir).components[0].gone, false);
  assert.ok(!checkDrift(dir).warnings.some((x) => x.code === "library_gone"));
  // A plain mv (not staged): the only file with the same name is the suggestion.
  fs.mkdirSync(path.join(dir, "web"), { recursive: true });
  fs.renameSync(path.join(dir, "site/src/ui/AbasNovas.astro"), path.join(dir, "web/AbasNovas.astro"));
  assert.equal(libraryPayload(dir).components[0].movedTo, "web/AbasNovas.astro");
  // Nothing with that name: gone, no suggestion, only Remove.
  fs.rmSync(path.join(dir, "web/AbasNovas.astro"));
  const lost = libraryPayload(dir);
  assert.equal(lost.components[0].movedTo, "");
  assert.deepEqual(lost.pending.find((p) => p.id === "abas").actions.map((a) => a.label), ["Remove"]);
});

test("brief: the confirmed components of the card's area and what to avoid; proposals stay out", () => {
  const dir = initRepo();
  createArea(dir, { slug: "conteudo", name: "Conteúdo", purpose: "O texto.", why: "teste", userSaid: SAID });
  createArea(dir, { slug: "site", name: "Site", purpose: "A casca.", why: "teste", userSaid: SAID });
  createItem(dir, { id: "lab", title: "Lab", summary: "S", area: "conteudo" });
  addComponent(dir, { name: "Abas", path: "site/src/components/Abas.astro", useFor: "visões do mesmo objeto", notFor: "passos", areas: "conteudo", userSaid: SAID });
  addComponent(dir, { name: "Tabs", path: "site/src/components/Tabs.astro", userSaid: SAID });
  fs.writeFileSync(path.join(dir, "site/src/components/Menu.astro"), "<ul/>\n");
  addComponent(dir, { name: "Menu", path: "site/src/components/Menu.astro", areas: "site", userSaid: SAID });
  fs.writeFileSync(path.join(dir, "site/src/components/Card.astro"), "<div/>\n");
  addComponent(dir, { name: "Card", path: "site/src/components/Card.astro" });
  cli(dir, "library", "avoid", "tabs", "--to", "abas", "--user-said", "use as Abas do site");
  libraryTokens(dir, { file: "site/src/styles/tokens.css", userSaid: SAID });
  const lib = briefItem(dir, "lab").project.library;
  assert.deepEqual(lib.components.map((c) => c.id), ["abas"], "area conteudo: Menu (site) and the proposal Card stay out");
  assert.deepEqual(lib.components[0], { id: "abas", name: "Abas", path: "site/src/components/Abas.astro", useFor: "visões do mesmo objeto", notFor: "passos", gone: false });
  assert.deepEqual(lib.avoid.map((a) => [a.id, a.to, a.toPath]), [["tabs", "abas", "site/src/components/Abas.astro"]]);
  assert.equal(lib.foundations.count, 9);
  const text = cli(dir, "brief", "lab").out;
  assert.match(text, /Library:\n    - Abas · site\/src\/components\/Abas\.astro — use for: visões do mesmo objeto · not for: passos/);
  assert.match(text, /AVOID Tabs · site\/src\/components\/Tabs\.astro → use Abas/);
  assert.equal(libraryPayload(dir).components.find((c) => c.id === "tabs").avoid, "abas");
  assert.throws(() => cli(dir, "library", "avoid", "abas", "--to", "abas", "--user-said", SAID), /itself/);
  assert.throws(() => cli(dir, "library", "avoid", "abas", "--user-said", SAID), /--to/);
});

test("server: POST /api/library/<id> accepts with the board's click and refuses what is not allowed", async () => {
  const dir = initRepo();
  const { token, handle } = handler(dir);
  addComponent(dir, { name: "Abas", path: "site/src/components/Abas.astro" });
  addComponent(dir, { name: "Tabs", path: "site/src/components/Tabs.astro" });
  const url = "/api/library/abas";
  const fp = (id) => libraryPayload(dir).components.find((c) => c.id === id).fingerprint;
  const shown = fp("abas");
  assert.equal((await post(handle, url, { action: "accept" })).status, 403, "no token");
  assert.equal((await post(handle, url, { action: "accept" }, { "x-kondo-token": token, origin: "http://evil.example" })).status, 403, "cross origin");
  assert.equal((await post(handle, url, { action: "explode" }, { "x-kondo-token": token })).status, 400);
  assert.equal((await post(handle, url, { action: "accept" }, { "x-kondo-token": token })).status, 422, "2.4: accept needs the fingerprint");
  const ok = await post(handle, url, { action: "accept", fingerprint: shown }, { "x-kondo-token": token });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.ok, true);
  assert.equal(ok.json.library.components.find((c) => c.id === "abas").state, "active");
  assert.ok(ok.json.project, "the reply carries project too");
  assert.match(libText(dir), /- abas · component · active · [^\n]+\n(?:  [^\n]+\n)*  via: board \d{4}-\d{2}-\d{2}\n/);
  const again = await post(handle, url, { action: "accept", fingerprint: shown }, { "x-kondo-token": token });
  assert.equal(again.status, 409, "the card the board showed is stale");
  assert.equal(again.json.ok, false);
  assert.equal((await post(handle, "/api/library/nada", { action: "accept", fingerprint: shown }, { "x-kondo-token": token })).status, 404);
  const avoid = await post(handle, "/api/library/tabs", { action: "avoid", to: "abas" }, { "x-kondo-token": token });
  assert.equal(avoid.status, 200);
  assert.equal(avoid.json.library.components.find((c) => c.id === "tabs").avoid, "abas");
  const bad = await post(handle, "/api/library/tabs", { action: "move", path: "../fora.astro" }, { "x-kondo-token": token });
  assert.equal(bad.status, 422);
  const removed = await post(handle, "/api/library/tabs", { action: "remove" }, { "x-kondo-token": token });
  assert.equal(removed.json.library.components.find((c) => c.id === "tabs").state, "retired");
});

test("project audit: the reading plan writes nothing; --since (or the Audit line) lists only the files changed since that commit", () => {
  const dir = initRepo("en");
  createItem(dir, { id: "first", title: "First", summary: "S" });
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "ledger");
  const before = fs.readdirSync(path.join(dir, ".kondo")).sort();
  const full = cliJson(dir, "project", "audit");
  assert.equal(full.mode, "full");
  assert.equal(full.writes, false);
  assert.deepEqual(full.files.readme, ["README.md"]);
  assert.deepEqual(full.files.code, ["site/src/components/Abas.astro", "site/src/components/Tabs.astro"]);
  assert.deepEqual(full.files.css, ["site/src/styles/tokens.css"]);
  assert.ok(!full.files.docs.some((f) => f.startsWith(".kondo/")));
  assert.deepEqual(full.cards.map((c) => c.id), ["first"]);
  assert.ok(full.commands.some((c) => c.cmd === "kondo library tokens 'site/src/styles/tokens.css'"));
  assert.match(cli(dir, "project", "audit").out, /writes nothing[\s\S]*kondo project audit --done/);
  assert.deepEqual(fs.readdirSync(path.join(dir, ".kondo")).sort(), before, "nothing written");
  const sha = git(dir, "rev-parse", "--short", "HEAD");
  fs.writeFileSync(path.join(dir, "site/src/components/Tabs.astro"), "<nav>tabs 2</nav>\n");
  fs.writeFileSync(path.join(dir, "site/src/components/Novo.astro"), "<p/>\n");
  fs.mkdirSync(path.join(dir, "docs"));
  fs.writeFileSync(path.join(dir, "docs/guia.md"), "# Guia\n");
  const since = cliJson(dir, "project", "audit", "--since", sha);
  assert.equal(since.mode, "since");
  assert.equal(since.sinceFrom, "flag");
  assert.deepEqual(since.files, { readme: [], docs: ["docs/guia.md"], code: ["site/src/components/Novo.astro", "site/src/components/Tabs.astro"], css: [] });
  assert.deepEqual(since.cards, [], "no card changed since");
  // Without --since, the Audit line's commit.
  const f = path.join(dir, ".kondo/project/overview.md");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/^## Goal\n/m, "## Goal\n\nTeach.\n"));
  markAudit(dir, { sha });
  const fromAudit = cliJson(dir, "project", "audit");
  assert.equal(fromAudit.sinceFrom, "audit");
  assert.deepEqual(fromAudit.files.code, since.files.code);
  assert.throws(() => cli(dir, "project", "audit", "--since", "deadbeef"), /not in this repository/);
});

test("payload: DATA.library in the 11.2 format, and project.pending includes library.pending", () => {
  const dir = initRepo();
  createItem(dir, { id: "lab", title: "Lab", summary: "S" });
  addComponent(dir, { name: "Abas", path: "site/src/components/Abas.astro", useFor: "visões", card: "lab", userSaid: SAID });
  addComponent(dir, { name: "Tabs", path: "site/src/components/Tabs.astro" });
  libraryTokens(dir, { file: "site/src/styles/tokens.css" });
  // A screenshot named after the commit.
  const png = path.join(os.tmpdir(), `kondo-shot-${process.pid}.png`);
  fs.writeFileSync(png, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("fake")]));
  const shot = cliJson(dir, "library", "shot", "abas", "--file", png, "--sha", "914e849");
  assert.equal(shot.file, ".kondo/refs/library/abas@914e849.png");
  assert.ok(fs.existsSync(path.join(dir, shot.file)));
  fs.writeFileSync(path.join(os.tmpdir(), `kondo-notpng-${process.pid}.txt`), "x");
  assert.throws(() => cli(dir, "library", "shot", "abas", "--file", path.join(os.tmpdir(), `kondo-notpng-${process.pid}.txt`)), /not a PNG/);
  cli(dir, "library", "use", "abas", "--card", "lab");
  const data = buildUiPayload(dir);
  assert.deepEqual(Object.keys(data.library).sort(), ["components", "foundations", "pending"]);
  const abas = data.library.components.find((c) => c.id === "abas");
  assert.deepEqual(Object.keys(abas).sort(), ["areas", "avoid", "card", "gone", "id", "isNew", "movedTo", "name", "notFor", "path", "shot", "shotPath", "shotSha", "state", "useFor", "uses",
    "selector", "variants", "states", "rules", "never", "appears", "shotStale", "shotCommitMissing", "goneReason", "fingerprint"].sort());
  const pngB64 = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("fake")]).toString("base64");
  assert.deepEqual(abas, {
    id: "abas", name: "Abas", path: "site/src/components/Abas.astro", useFor: "visões", notFor: "", areas: ["all"], state: "active", avoid: "",
    gone: false, movedTo: "", shot: `data:image/png;base64,${pngB64}`, shotPath: "refs/library/abas@914e849.png", shotSha: "914e849", card: "lab", uses: ["lab"], isNew: true,
    selector: "", variants: [], states: [], rules: [], never: [], appears: [], shotStale: false, shotCommitMissing: true, goneReason: "", fingerprint: abas.fingerprint,
  });
  assert.match(abas.fingerprint, /^[0-9a-f]{16}$/);
  assert.equal(libraryPayload(dir).components.find((c) => c.id === "abas").shot, "refs/library/abas@914e849.png", "the CLI view keeps the path");
  const f = data.library.foundations.find((x) => x.id === "radius-md");
  assert.deepEqual(f, { id: "radius-md", kind: "radius", name: "--radius-md", value: "8px", file: "site/src/styles/tokens.css", line: 11, state: "proposed", avoid: "", areas: ["all"], from: "inferred from site/src/styles/tokens.css", via: "",
    values: { default: "8px" }, scope: "", col: null, clipped: false, bytes: 3, bytesByTheme: { default: 3 }, clippedThemes: [], fingerprint: f.fingerprint });
  for (const p of data.library.pending) {
    assert.ok(["component", "foundation", "gone"].includes(p.kind));
    assert.deepEqual(Object.keys(p).sort(), ["actions", "id", "kind", "src", "text"]);
    for (const a of p.actions) assert.deepEqual(Object.keys(a).sort(), ["api", "cmd", "label"]);
  }
  assert.equal(data.library.pending.length, 2, "Tabs, and the nine tokens as one item");
  const ids = new Set(data.project.pending.map((p) => `${p.kind}:${p.id}`));
  for (const p of data.library.pending) assert.ok(ids.has(`${p.kind}:${p.id}`), `${p.kind}:${p.id} in project.pending`);
  assert.ok(projectPending(dir).some((p) => p.kind === "component" && p.id === "tabs"), "kondo pending lists it too");
  // isNew: registered in the last 14 days.
  const later = new Date(Date.now() + 20 * 86400000);
  assert.equal(libraryPayload(dir, { now: later }).components.find((c) => c.id === "abas").isNew, false);
  assert.equal(libraryEntries(dir).entries.length, 11);
});

test("board payload: shots go as data: URIs up to 400 KB each and 4 MB in all; above that, the path", () => {
  const dir = initRepo();
  addComponent(dir, { name: "Abas", path: "site/src/components/Abas.astro", userSaid: SAID });
  addComponent(dir, { name: "Tabs", path: "site/src/components/Tabs.astro", userSaid: SAID });
  const head = Buffer.from("89504e470d0a1a0a", "hex");
  const small = path.join(os.tmpdir(), `kondo-small-${process.pid}.png`);
  const big = path.join(os.tmpdir(), `kondo-big-${process.pid}.png`);
  fs.writeFileSync(small, Buffer.concat([head, Buffer.alloc(1000)]));
  fs.writeFileSync(big, Buffer.concat([head, Buffer.alloc(SHOT_MAX + 1)]));
  cli(dir, "library", "shot", "abas", "--file", small, "--sha", "aaaaaaa");
  cli(dir, "library", "shot", "tabs", "--file", big, "--sha", "bbbbbbb");
  const comps = buildUiPayload(dir).library.components;
  const abas = comps.find((c) => c.id === "abas");
  const tabs = comps.find((c) => c.id === "tabs");
  assert.match(abas.shot, /^data:image\/png;base64,/);
  assert.equal(Buffer.from(abas.shot.split(",")[1], "base64").length, 1008);
  assert.equal(abas.shotPath, "refs/library/abas@aaaaaaa.png");
  assert.equal(tabs.shot, "refs/library/tabs@bbbbbbb.png", "over 400 KB: the path, without data:");
  assert.equal(tabs.shotPath, "refs/library/tabs@bbbbbbb.png");
  // The total limit: the second image no longer fits.
  const view = inlineShots(dir, libraryPayload(dir), { max: SHOT_MAX * 2, total: 2000 });
  assert.match(view.components.find((c) => c.id === "abas").shot, /^data:/);
  assert.equal(view.components.find((c) => c.id === "tabs").shot, "refs/library/tabs@bbbbbbb.png");
  // A shot path that leaves refs/library/ is never read.
  const odd = inlineShots(dir, { ...libraryPayload(dir), components: [{ id: "x", shot: "../config", shotPath: "../config" }] });
  assert.equal(odd.components[0].shot, "../config");
});

test("tokens of a file: Accept all / Reject all under the user's-word lock, on the board and in the library module", async () => {
  const dir = initRepo();
  libraryTokens(dir, { file: "site/src/styles/tokens.css" });
  assert.throws(() => acceptLibraryFile(dir, { file: "site/src/styles/tokens.css" }), /user's decision/);
  // One token decided alone first: the single-id command keeps working and leaves the group.
  cli(dir, "library", "reject", "shadow-1", "--user-said", "sombra não");
  assert.equal(libraryPayload(dir).pending.find((p) => p.kind === "foundation").text, "8 tokens from site/src/styles/tokens.css");
  const res = acceptLibraryFile(dir, { file: "site/src/styles/tokens.css", userSaid: "pode aceitar todos" });
  assert.equal(res.count, 8);
  assert.ok(!res.ids.includes("shadow-1"));
  const view = libraryPayload(dir);
  assert.deepEqual(view.foundations.map((f) => f.state), Array(8).fill("active"));
  assert.equal(view.pending.length, 0);
  assert.match(libText(dir), /- space-1 · space · active · [^\n]+\n  value: 4px\n  areas: all\n  from: inferred from site\/src\/styles\/tokens\.css · said: "pode aceitar todos"/);
  assert.throws(() => acceptLibraryFile(dir, { file: "site/src/styles/tokens.css", userSaid: SAID }), /No token of/);
  // The board: Reject all on a second file, through the group's first id.
  fs.writeFileSync(path.join(dir, "site/src/styles/extra.css"), ":root {\n  --gap: 12px;\n  --cor-fundo: #fff;\n}\n");
  libraryTokens(dir, { file: "site/src/styles/extra.css" });
  const item = libraryPayload(dir).pending.find((p) => p.kind === "foundation");
  const { token, handle } = handler(dir);
  const reject = item.actions.find((a) => a.label === "Reject all");
  assert.equal((await post(handle, reject.api.path, { action: "reject-all", file: "site/src/styles/tokens.css" }, { "x-kondo-token": token })).status, 400, "batch action requires ids");
  assert.equal((await post(handle, "/api/library/cor-primaria", { action: "accept-all" }, { "x-kondo-token": token })).status, 400, "batch action requires ids");
  assert.equal((await post(handle, reject.api.path, { action: "reject-all", file: "site/src/styles/tokens.css", ids: reject.api.body.ids, fingerprints: reject.api.body.fingerprints }, { "x-kondo-token": token })).status, 422, "the file must be the token's");
  const corFp = libraryPayload(dir).foundations.find((f) => f.id === "cor-primaria").fingerprint;
  assert.equal((await post(handle, "/api/library/cor-primaria", { action: "accept-all", ids: ["cor-primaria"], fingerprints: [corFp] }, { "x-kondo-token": token })).status, 409, "token already decided");
  const ok = await post(handle, reject.api.path, reject.api.body, { "x-kondo-token": token });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json.library.pending, []);
  assert.ok(!ok.json.library.foundations.some((f) => f.file === "site/src/styles/extra.css"), "rejected tokens leave the payload");
  assert.match(libText(dir), /- gap · space · rejected · site\/src\/styles\/extra\.css:2 — --gap\n(?:  [^\n]+\n)*  via: board /);
  assert.throws(() => rejectLibraryFile(dir, { file: "site/src/styles/extra.css" }), /user's decision/);
});

test("brief: a ledger with library.md and no .kondo/project/ still gets the Library, alone", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-library-noproj-"));
  git(dir, "init", "-q");
  fs.mkdirSync(path.join(dir, "ui"));
  fs.writeFileSync(path.join(dir, "ui/Abas.astro"), "<nav/>\n");
  initKondo(dir);
  createItem(dir, { id: "lab", title: "Lab", summary: "S" });
  assert.equal(briefItem(dir, "lab").project, null, "no Project and no Library: nothing, as in 1.x");
  addComponent(dir, { name: "Abas", path: "ui/Abas.astro", useFor: "visões", userSaid: SAID });
  assert.ok(!fs.existsSync(path.join(dir, ".kondo/project")));
  const p = briefItem(dir, "lab").project;
  assert.equal(p.libraryOnly, true);
  assert.deepEqual(p.library.components.map((c) => c.id), ["abas"]);
  const text = cli(dir, "brief", "lab").out;
  assert.match(text, /\n  Library:\n    - Abas · ui\/Abas\.astro — use for: visões/);
  assert.doesNotMatch(text, /Project:/);
});

test("SessionStart: the audit reminder also holds with cards and an empty Library (a ledger audited before 2.1)", () => {
  const dir = initRepo("en");
  createItem(dir, { id: "a", title: "A", summary: "S" });
  const f = path.join(dir, ".kondo/project/overview.md");
  // Audited by 2.0: the Audit line exists, .kondo/library.md does not.
  fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/^## Goal\n/m, "## Goal\n\nTeach.\n").replace(/## Audit\n/, "## Audit\n\n- 2026-12-01 · abc1234\n"));
  assert.ok(!fs.existsSync(libraryFile(dir)));
  const lines = sessionLines(dir);
  assert.equal(lines.length, 2);
  assert.match(lines[1], /^Empty Library with 1 card\(s\): propose the Library audit \(kondo project audit/);
  assert.match(cli(dir, "status").out, /Empty Library with 1 card/);
  // The audit of 2.1 closes it, even with nothing registered.
  markAudit(dir, { sha: "abc1234" });
  assert.ok(fs.existsSync(libraryFile(dir)));
  assert.equal(sessionLines(dir).length, 1);
});

test("fix 1: safe screenshot reader refuses external symlink, non-PNG, and FIFO; shared payload budget is respected", () => {
  const dir = initRepo();
  addComponent(dir, { name: "Abas", path: "site/src/components/Abas.astro", userSaid: SAID });
  addComponent(dir, { name: "Tabs", path: "site/src/components/Tabs.astro", userSaid: SAID });
  const pngBytes = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(60, 1)]);

  // 1a) .kondo/refs/library symlink pointing outside the repo is refused.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-lib-out-"));
  fs.writeFileSync(path.join(outside, "abas@1111111.png"), pngBytes);
  fs.mkdirSync(path.join(dir, ".kondo", "refs"), { recursive: true });
  fs.symlinkSync(outside, path.join(dir, ".kondo", "refs", "library"));
  const symView = inlineShots(dir, {
    foundations: [],
    pending: [],
    components: [{ id: "abas", shot: "refs/library/abas@1111111.png", shotPath: "refs/library/abas@1111111.png" }],
  });
  assert.equal(symView.components[0].shot, "refs/library/abas@1111111.png", "symlinked refs/library outside repo is refused");

  // Replace with a real refs/library directory for the remaining checks.
  fs.unlinkSync(path.join(dir, ".kondo", "refs", "library"));
  const libRefs = path.join(dir, ".kondo", "refs", "library");
  fs.mkdirSync(libRefs, { recursive: true });

  // 1b) A non-PNG file with a .png extension is refused.
  fs.writeFileSync(path.join(libRefs, "fake@2222222.png"), "not a png at all");
  const fakeView = inlineShots(dir, {
    foundations: [],
    pending: [],
    components: [{ id: "fake", shot: "refs/library/fake@2222222.png", shotPath: "refs/library/fake@2222222.png" }],
  });
  assert.equal(fakeView.components[0].shot, "refs/library/fake@2222222.png", "non-PNG with .png extension is refused");

  // 1c) A FIFO inside .kondo/refs/library/ is refused without hanging.
  const fifoPath = path.join(libRefs, "pipe@3333333.png");
  execFileSync("mkfifo", [fifoPath]);
  const fifoView = inlineShots(dir, {
    foundations: [],
    pending: [],
    components: [{ id: "pipe", shot: "refs/library/pipe@3333333.png", shotPath: "refs/library/pipe@3333333.png" }],
  });
  assert.equal(fifoView.components[0].shot, "refs/library/pipe@3333333.png", "FIFO is refused without hanging");

  // 1d) Shared budget via inlineShots and buildUiPayload.
  const pngA = path.join(outside, "a.png");
  const pngB = path.join(outside, "b.png");
  fs.writeFileSync(pngA, pngBytes);
  fs.writeFileSync(pngB, pngBytes);
  cli(dir, "library", "shot", "abas", "--file", pngA, "--sha", "aaaaaaa");
  cli(dir, "library", "shot", "tabs", "--file", pngB, "--sha", "bbbbbbb");
  const shared = imageBudget(100); // fits one 68-byte PNG, not two
  const budgeted = inlineShots(dir, libraryPayload(dir), { budget: shared });
  assert.match(budgeted.components.find((c) => c.id === "abas").shot, /^data:image\/png;base64,/);
  assert.equal(budgeted.components.find((c) => c.id === "tabs").shot, "refs/library/tabs@bbbbbbb.png");
  const uiPayload = buildUiPayload(dir, { imageBudgetBytes: 100 });
  assert.match(uiPayload.library.components.find((c) => c.id === "abas").shot, /^data:image\/png;base64,/);
  assert.equal(uiPayload.library.components.find((c) => c.id === "tabs").shot, "refs/library/tabs@bbbbbbb.png");
});

test("fix 2: Library write witness catches hand-edited said/via: board in check --strict; CLI writes and committed baseline are quiet", async () => {
  const dir = initRepo();
  createItem(dir, { id: "lab", title: "Lab", summary: "S" });
  // CLI writes with attribution are witnessed -> quiet in check.
  addComponent(dir, { name: "Abas", path: "site/src/components/Abas.astro", userSaid: SAID });
  addComponent(dir, { name: "Tabs", path: "site/src/components/Tabs.astro" });
  boardLibraryAction(dir, "tabs", { action: "accept", fingerprint: libraryPayload(dir).components.find((c) => c.id === "tabs").fingerprint });
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "library_edited_outside_cli"), "CLI and board writes are witnessed");

  // Hand-editing a said: line triggers library_edited_outside_cli and strictFailures.
  fs.writeFileSync(path.join(dir, "site/src/components/Card.astro"), "<div/>\n");
  fs.appendFileSync(libraryFile(dir), `- card · component · active · site/src/components/Card.astro — Card\n  areas: all\n  from: chat · said: "forged by hand"\n`);
  let chk = checkDrift(dir);
  let w = chk.warnings.find((x) => x.code === "library_edited_outside_cli");
  assert.ok(w, "hand-edited said: triggers library_edited_outside_cli");
  assert.match(w.message, /forged by hand/);
  assert.ok(strictFailures(dir, chk).some((x) => x.code === "library_edited_outside_cli"), "library_edited_outside_cli is a strict failure");

  // Running another CLI write (useLibrary) on a forged entry must NOT bless the forged said: line (2.4: it is refused).
  assert.throws(() => useLibrary(dir, { id: "card", card: "lab" }), /changed in \.kondo\/library\.md outside kondo/);
  assert.ok(checkDrift(dir).warnings.some((x) => x.code === "library_edited_outside_cli"), "subsequent CLI write does not witness forged attribution");

  // Committing establishes the baseline -> quiet in check.
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "baseline library");
  assert.ok(!checkDrift(dir).warnings.some((x) => x.code === "library_edited_outside_cli"), "committed baseline is quiet");

  // Hand-editing a via: board line after commit also triggers library_edited_outside_cli.
  fs.writeFileSync(path.join(dir, "site/src/components/Modal.astro"), "<dialog/>\n");
  fs.appendFileSync(libraryFile(dir), `- modal · component · active · site/src/components/Modal.astro — Modal\n  areas: all\n  via: board 2026-12-14\n`);
  chk = checkDrift(dir);
  assert.ok(chk.warnings.some((x) => x.code === "library_edited_outside_cli"), "hand-edited via: board triggers library_edited_outside_cli");
  assert.ok(strictFailures(dir, chk).some((x) => x.code === "library_edited_outside_cli"));
});

test("fix 3: movedTo requires proof (git rename or content hash), homonym becomes possibleMatch, missing token is gone, and safe file reads reject symlinks/FIFOs/dirs", () => {
  const dir = initRepo();
  addComponent(dir, { name: "Tabs", path: "site/src/components/Tabs.astro", userSaid: SAID });

  // Delete Tabs.astro and create an unrelated file with the SAME filename but DIFFERENT content.
  fs.rmSync(path.join(dir, "site/src/components/Tabs.astro"));
  fs.mkdirSync(path.join(dir, "other"), { recursive: true });
  fs.writeFileSync(path.join(dir, "other/Tabs.astro"), "<section>completely different component</section>\n");
  const view = libraryPayload(dir);
  const tabs = view.components.find((c) => c.id === "tabs");
  assert.equal(tabs.gone, true);
  assert.equal(tabs.movedTo, "", "homonym with different content must NOT become movedTo");
  assert.equal(tabs.possibleMatch, "other/Tabs.astro", "homonym appears as possibleMatch");
  const gonePending = view.pending.find((p) => p.id === "tabs" && p.kind === "gone");
  assert.deepEqual(gonePending.actions.map((a) => a.label), ["Remove"], "no Move action button without proof");

  // Moving an active entry without proof requires --user-said.
  assert.throws(() => moveLibrary(dir, { id: "tabs", path: "other/Tabs.astro" }), /user's decision/);
  const moved = moveLibrary(dir, { id: "tabs", path: "other/Tabs.astro", userSaid: "pode apontar para o novo" });
  assert.equal(moved.path, "other/Tabs.astro");

  // Foundation token removed from an existing CSS file -> gone: true, stale value hidden.
  libraryTokens(dir, { file: "site/src/styles/tokens.css", userSaid: SAID });
  const cssPath = path.join(dir, "site/src/styles/tokens.css");
  fs.writeFileSync(cssPath, fs.readFileSync(cssPath, "utf8").replace(/--radius-md:[^\n]+\n/, ""));
  const fView = libraryPayload(dir);
  const rad = fView.foundations.find((f) => f.id === "radius-md");
  assert.equal(rad.gone, true, "removed token in existing CSS file is gone");
  assert.equal(rad.value, "", "stale cached value is not shown as active");
  assert.ok(fView.pending.some((p) => p.id === "radius-md" && p.kind === "gone"));
  assert.ok(checkDrift(dir).warnings.some((w) => w.code === "library_gone" && w.message.includes("radius-md")));

  // Safe file reads: symlink escaping repo, directory, and FIFO are refused without hanging.
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-css-out-"));
  fs.writeFileSync(path.join(outside, "ext.css"), ":root { --ext: red; }\n");
  fs.symlinkSync(path.join(outside, "ext.css"), path.join(dir, "site/src/styles/link.css"));
  assert.throws(() => libraryTokens(dir, { file: "site/src/styles/link.css" }), /outside the repository|regular file/);
  assert.throws(() => addComponent(dir, { name: "DirComp", path: "site/src/components" }), /regular file/);
  const fifoCss = path.join(dir, "site/src/styles/fifo.css");
  execFileSync("mkfifo", [fifoCss]);
  assert.throws(() => libraryTokens(dir, { file: "site/src/styles/fifo.css" }), /regular file/);
  // Reading libraryEntries with a FIFO or symlinked CSS file on an existing entry does not hang or read outside.
  fs.writeFileSync(path.join(dir, "site/src/styles/real.css"), ":root { --ok: 1px; }\n");
  libraryTokens(dir, { file: "site/src/styles/real.css", userSaid: SAID });
  fs.rmSync(path.join(dir, "site/src/styles/real.css"));
  execFileSync("mkfifo", [path.join(dir, "site/src/styles/real.css")]);
  const fifoRead = libraryPayload(dir).foundations.find((f) => f.id === "ok");
  assert.equal(fifoRead.gone, true, "FIFO replacing CSS file is treated as gone without hanging");
});

test("fix 4: batch token accept sends displayed ids, rejects malformed/invalid types with 400, and prevents race with newly added tokens", async () => {
  const dir = initRepo();
  fs.writeFileSync(path.join(dir, "site/src/styles/batch.css"), ":root {\n  --tok-a: #111;\n  --tok-b: #222;\n}\n");
  libraryTokens(dir, { file: "site/src/styles/batch.css" });

  // Payload includes exact displayed ids in api.body.
  const pending = libraryPayload(dir).pending.find((p) => p.kind === "foundation");
  const acceptAction = pending.actions.find((a) => a.label === "Accept all");
  const fps = libraryPayload(dir).foundations.filter((f) => f.file === "site/src/styles/batch.css").map((f) => f.fingerprint);
  assert.deepEqual(acceptAction.api.body, { action: "accept-all", file: "site/src/styles/batch.css", ids: ["tok-a", "tok-b"], fingerprints: fps });

  const { token, handle } = handler(dir);
  // Validation: invalid types and malformed ids return 400.
  assert.equal((await post(handle, "/api/library/BAD_ID", { action: "accept" }, { "x-kondo-token": token })).status, 400);
  assert.equal((await post(handle, acceptAction.api.path, { action: "accept-all", file: "site/src/styles/batch.css", ids: "tok-a" }, { "x-kondo-token": token })).status, 400);
  assert.equal((await post(handle, acceptAction.api.path, { action: "accept-all", file: "site/src/styles/batch.css", ids: [] }, { "x-kondo-token": token })).status, 400);
  assert.equal((await post(handle, acceptAction.api.path, { action: "accept-all", file: "site/src/styles/batch.css", ids: [123] }, { "x-kondo-token": token })).status, 400);
  assert.equal((await post(handle, acceptAction.api.path, { action: "accept-all", file: "site/src/styles/batch.css", ids: ["BAD_ID"] }, { "x-kondo-token": token })).status, 400);
  assert.equal((await post(handle, acceptAction.api.path, { action: "avoid", to: "BAD_ID" }, { "x-kondo-token": token })).status, 400);
  assert.equal((await post(handle, acceptAction.api.path, { action: "avoid", to: 42 }, { "x-kondo-token": token })).status, 400);

  // Race condition: a new token is added AFTER the board payload was rendered.
  fs.appendFileSync(path.join(dir, "site/src/styles/batch.css"), ":root { --tok-c: #333; }\n");
  libraryTokens(dir, { file: "site/src/styles/batch.css" });

  // Posting the originally rendered batch accepts ONLY tok-a and tok-b; tok-c remains proposed!
  const res = await post(handle, acceptAction.api.path, acceptAction.api.body, { "x-kondo-token": token });
  assert.equal(res.status, 200);
  const byId = new Map(res.json.library.foundations.map((f) => [f.id, f.state]));
  assert.equal(byId.get("tok-a"), "active");
  assert.equal(byId.get("tok-b"), "active");
  assert.equal(byId.get("tok-c"), "proposed", "token added after render must NOT be accepted by stale batch");

  // CLI accept --file still accepts remaining proposed tokens and returns ids & names.
  const cliRes = cliJson(dir, "library", "accept", "--file", "site/src/styles/batch.css", "--user-said", "aceita o resto");
  assert.deepEqual(cliRes.ids, ["tok-c"]);
  assert.deepEqual(cliRes.names, ["--tok-c"]);
});

test("fix 5: first Library audit runs in full even when a 2.0 Project Audit line exists; incremental after markAudit", () => {
  const dir = initRepo("en");
  createItem(dir, { id: "first", title: "First", summary: "S" });
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "ledger");
  const headSha = git(dir, "rev-parse", "--short", "HEAD");

  // Simulate a 2.0 audit: overview.md has ## Audit with HEAD sha, but .kondo/library.md does not exist.
  const ov = path.join(dir, ".kondo/project/overview.md");
  fs.writeFileSync(ov, fs.readFileSync(ov, "utf8").replace(/^## Goal\n/m, "## Goal\n\nTeach.\n").replace(/## Audit\n/, `## Audit\n\n- 2026-12-01 · ${headSha}\n`));
  assert.ok(!fs.existsSync(libraryFile(dir)));
  assert.equal(libraryAudit(dir), null);

  // Even though checkout is clean at headSha, project audit runs Library in FULL mode.
  const firstAudit = cliJson(dir, "project", "audit");
  assert.equal(firstAudit.libraryMode, "full");
  assert.deepEqual(firstAudit.files.code, ["site/src/components/Abas.astro", "site/src/components/Tabs.astro"]);
  assert.deepEqual(firstAudit.files.css, ["site/src/styles/tokens.css"]);
  assert.ok(firstAudit.commands.some((c) => c.cmd === "kondo library tokens 'site/src/styles/tokens.css'"));

  // After project audit --done, library.md records its Audit and the next audit is incremental.
  markAudit(dir, { sha: headSha });
  assert.ok(libraryAudit(dir));
  assert.equal(libraryAudit(dir).sha, headSha);
  const nextAudit = cliJson(dir, "project", "audit");
  assert.equal(nextAudit.libraryMode, "since");
  assert.deepEqual(nextAudit.files.code, []);
  assert.deepEqual(nextAudit.files.css, []);
});

test("fix 6: CSS token parser preserves strings with delimiters, comments inside values, and nested functions", () => {
  const css = `
:root {
  --label: "A; B";
  --brace: "x } y";
  --comment-in-str: "/* keep */";
  --escaped: "a \\" ; b";
  --single: 'foo; bar } baz';
  --with-comments: /* primary */ #1a73e8 /* hex */;
  --nested: calc(100% - var(--gap, calc(1rem + 2px)));
  --rgb: rgb(255, 0, /* green */ 128);
  --svg: url("data:image/svg+xml;utf8,<svg></svg>");
}
.rule {
  content: "; --not-a-token: 1px";
  background: url(data:image/png;base64,abc);
  --after-rule: 16px;
}
`;
  const tokens = parseTokens(css, "test.css");
  const byName = new Map(tokens.map((t) => [t.name, t.value]));
  assert.equal(byName.get("--label"), '"A; B"');
  assert.equal(byName.get("--brace"), '"x } y"');
  assert.equal(byName.get("--comment-in-str"), '"/* keep */"');
  assert.equal(byName.get("--escaped"), '"a \\" ; b"');
  assert.equal(byName.get("--single"), "'foo; bar } baz'");
  assert.equal(byName.get("--with-comments"), "#1a73e8");
  assert.equal(byName.get("--nested"), "calc(100% - var(--gap, calc(1rem + 2px)))");
  assert.equal(byName.get("--rgb"), "rgb(255, 0, 128)");
  assert.equal(byName.get("--svg"), 'url("data:image/svg+xml;utf8,<svg></svg>")');
  assert.equal(byName.get("--after-rule"), "16px");
  assert.equal(byName.has("--not-a-token"), false, "token-like text inside a string value is not parsed as a token");

  // SCSS line comments and unquoted url(https://...)
  const scss = `
$url: url(https://example.com/a.png); // trailing comment
$label: "http://not-a-comment; ok";
// $ignored: 1px;
`;
  const sTokens = new Map(parseTokens(scss, "test.scss").map((t) => [t.name, t.value]));
  assert.equal(sTokens.get("$url"), "url(https://example.com/a.png)");
  assert.equal(sTokens.get("$label"), '"http://not-a-comment; ok"');
  assert.equal(sTokens.has("$ignored"), false);
});

test("follow-up: forged data: URI does not pass through Library inlineShots; hand-editing state/path/avoid on witnessed entry triggers library_edited_outside_cli", () => {
  const dir = initRepo();
  const forged = "data:image/png;base64,iVBORw0KGgo=";
  const stripped = inlineShots(dir, {
    foundations: [],
    components: [{ id: "x", shot: forged, shotPath: forged }],
    pending: [],
  });
  assert.equal(stripped.components[0].shot, "", "forged data: URI must not pass through Library inlineShots");

  // Add a witnessed component and commit it.
  addComponent(dir, { name: "Abas", path: "site/src/components/Abas.astro", useFor: "tabs", userSaid: SAID });
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "library approved");
  assert.equal(checkDrift(dir).warnings.some((w) => w.code === "library_edited_outside_cli"), false);

  // Hand-edit state/avoid on the witnessed entry -> triggers library_edited_outside_cli and fails --strict.
  const orig = fs.readFileSync(libraryFile(dir), "utf8");
  const editedAvoid = orig.replace(
    "- abas · component · active · site/src/components/Abas.astro",
    "- abas · component · active · avoid → tabs · site/src/components/Abas.astro"
  );
  assert.notEqual(editedAvoid, orig);
  fs.writeFileSync(libraryFile(dir), editedAvoid);
  const d1 = checkDrift(dir);
  assert.ok(d1.warnings.some((w) => w.code === "library_edited_outside_cli"), "hand-editing avoid triggers library_edited_outside_cli");
  assert.ok(strictFailures(dir, d1).some((w) => w.code === "library_edited_outside_cli"), "library_edited_outside_cli fails --strict");

  // Hand-edit path on the witnessed entry -> also triggers library_edited_outside_cli.
  const editedPath = orig.replace("site/src/components/Abas.astro", "site/src/components/Tabs.astro");
  fs.writeFileSync(libraryFile(dir), editedPath);
  assert.ok(checkDrift(dir).warnings.some((w) => w.code === "library_edited_outside_cli"), "hand-editing path triggers library_edited_outside_cli");

  // Hand-edit state on the witnessed entry -> also triggers library_edited_outside_cli.
  const editedState = orig.replace(" · active · ", " · retired · ");
  fs.writeFileSync(libraryFile(dir), editedState);
  assert.ok(checkDrift(dir).warnings.some((w) => w.code === "library_edited_outside_cli"), "hand-editing state triggers library_edited_outside_cli");

  // Restoring from git clears the warning.
  git(dir, "checkout", "--", ".kondo/library.md");
  assert.equal(checkDrift(dir).warnings.some((w) => w.code === "library_edited_outside_cli"), false);
});

// --- kondo 2.4 (spec: .kondo/refs/kondo-2.4-library.md) -------------------------------------------------------

const THEME = path.join(HERE, "fixtures", "library", "theme.css");
const STYLES = "site/src/styles/app.css";

function initRepo24() {
  const dir = initRepo();
  fs.copyFileSync(THEME, path.join(dir, STYLES));
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "styles");
  return dir;
}

const activity = (dir) => fs.readFileSync(kondoPaths(dir).activityLog, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.action === "library");
const writeLib = (dir, text) => fs.writeFileSync(libraryFile(dir), text);

test("2.4 3.1 selector: several components of one file, deduplicated by path + selector; gone says file or selector; move keeps the selector", () => {
  assert.equal(selectorInText(".btn { x }", ".btn"), true);
  assert.equal(selectorInText(".btn-x { x } .btnx {}", ".btn"), false, "a class needs a non-identifier character after it");
  assert.equal(selectorInText("a.btn:hover{}", ".btn"), true);
  assert.equal(selectorInText("[data-x=1] .y", "[data-x=1] .y"), true, "other selectors are literal text");
  const dir = initRepo24();
  const btn = cliJson(dir, "library", "add", "Botão", "--path", STYLES, "--selector", ".btn", "--user-said", SAID);
  assert.equal(btn.id, "botao");
  assert.equal(btn.selector, ".btn");
  const tip = cliJson(dir, "library", "add", "Dica", "--path", STYLES, "--selector", ".tip");
  assert.equal(tip.state, "proposed");
  assert.match(libText(dir), /- botao · component · active · site\/src\/styles\/app\.css — Botão\n  selector: \.btn\n  areas: all\n/);
  assert.throws(() => cli(dir, "library", "add", "Outro botão", "--path", STYLES, "--selector", ".btn"), /Already in the Library: botao/);
  assert.throws(() => cli(dir, "library", "add", "Ruim", "--path", STYLES, "--selector", "a\nb"), /one line/);
  assert.throws(() => cli(dir, "library", "add", "Longo", "--path", STYLES, "--selector", `.${"x".repeat(130)}`), /limit 120/);
  // Two entries without a selector on the same path stay refused.
  cli(dir, "library", "add", "Abas", "--path", "site/src/components/Abas.astro");
  assert.throws(() => cli(dir, "library", "add", "Abas 2", "--path", "site/src/components/Abas.astro"), /Already in the Library: abas.*--selector/);
  // The selector leaves the file: gone, reason selector (.btn-x does not count as .btn).
  const css = path.join(dir, STYLES);
  fs.writeFileSync(css, fs.readFileSync(css, "utf8").replace(/^\.btn \{.*\n\.btn\.sec \{.*\n/m, ""));
  const gone = libraryPayload(dir).components.find((c) => c.id === "botao");
  assert.equal(gone.gone, true);
  assert.equal(gone.goneReason, "selector");
  const w = libraryWarnings(dir).find((x) => x.code === "library_gone");
  assert.match(w.message, /reason: selector.*\.btn is not in site\/src\/styles\/app\.css/);
  assert.match(libraryPayload(dir).pending.find((p) => p.id === "botao").text, /\.btn is not in/);
  assert.equal(libraryPayload(dir).components.find((c) => c.id === "dica").gone, false);
  git(dir, "checkout", "--", STYLES);
  // The file moves: reason file; move keeps the selector.
  fs.mkdirSync(path.join(dir, "web"), { recursive: true });
  git(dir, "mv", STYLES, "web/app.css");
  git(dir, "commit", "-q", "-m", "mv");
  const moved = libraryPayload(dir).components.find((c) => c.id === "botao");
  assert.equal(moved.goneReason, "file");
  assert.match(libraryWarnings(dir).find((x) => x.code === "library_gone").message, /reason: file/);
  const res = cliJson(dir, "library", "move", "botao", "--path", "web/app.css");
  assert.equal(res.selector, ".btn");
  const after = libraryPayload(dir).components.find((c) => c.id === "botao");
  assert.equal(after.selector, ".btn");
  assert.equal(after.gone, false);
  assert.equal(after.goneReason, "");
});

test("2.4 3.2 ids: --id chooses it; a generated id is short (24, word boundary) with -2 on collision; --new-id only on an uncited proposal", () => {
  assert.equal(shortId("Interativo do capítulo figure interativa"), "interativo-do-capitulo");
  assert.ok(shortId("Interativo do capítulo figure interativa").length <= 24);
  assert.equal(shortId("supercalifragilisticexpialidocious-x"), "supercalifragilisticexpi");
  assert.equal(shortId("--cor-primaria"), "cor-primaria");
  const dir = initRepo24();
  const long = cliJson(dir, "library", "add", "Interativo do capítulo figure interativa", "--path", STYLES, "--selector", ".btn");
  assert.equal(long.id, "interativo-do-capitulo");
  const twin = cliJson(dir, "library", "add", "Interativo do capítulo figure outra", "--path", STYLES, "--selector", ".tip");
  assert.equal(twin.id, "interativo-do-capitulo-2");
  const chosen = cliJson(dir, "library", "add", "Palco", "--path", STYLES, "--selector", ".t-palco", "--id", "palco-t");
  assert.equal(chosen.id, "palco-t");
  assert.throws(() => cli(dir, "library", "add", "Abas", "--path", "site/src/components/Abas.astro", "--id", "palco-t"), /already used/);
  assert.throws(() => cli(dir, "library", "add", "Abas", "--path", "site/src/components/Abas.astro", "--id", "A_b"), /Invalid --id/);
  assert.throws(() => cli(dir, "library", "add", "Abas", "--path", "site/src/components/Abas.astro", "--id", "x"), /2 to 40/);
  // An existing long id (2.3) is read and kept.
  const text = libText(dir).replace("## Components\n", "## Components\n\n- interativo-do-capitulo-figure-intera · component · proposed · site/src/components/Tabs.astro — Velho\n  areas: all\n");
  writeLib(dir, text);
  assert.ok(readLibrary(dir).entries.some((e) => e.id === "interativo-do-capitulo-figure-intera"));
  cli(dir, "library", "edit", "palco-t", "--use-for", "a cena");
  assert.match(libText(dir), /- interativo-do-capitulo-figure-intera · component · proposed/);
  // --new-id: a proposal; refused on an active entry and on one an avoid cites.
  const ren = cliJson(dir, "library", "edit", "interativo-do-capitulo", "--new-id", "fig-interativa");
  assert.equal(ren.id, "fig-interativa");
  assert.equal(ren.oldId, "interativo-do-capitulo");
  assert.throws(() => cli(dir, "library", "edit", "fig-interativa", "--new-id", "palco-t"), /already used/);
  cli(dir, "library", "accept", "palco-t", "--user-said", SAID);
  assert.throws(() => cli(dir, "library", "edit", "palco-t", "--new-id", "palco", "--user-said", SAID), /only a proposed entry gets a new id/);
  cli(dir, "library", "avoid", "interativo-do-capitulo-2", "--to", "fig-interativa", "--user-said", SAID);
  cli(dir, "library", "add", "Nova", "--path", "site/src/components/Abas.astro");
  cli(dir, "library", "avoid", "palco-t", "--to", "nova", "--user-said", SAID);
  assert.throws(() => cli(dir, "library", "edit", "nova", "--new-id", "nova-2"), /cited by palco-t/);
});

test("2.4 3.3 library edit: a proposal is the agent's; on an active entry meaning needs the user's words, facts do not; activity and witness", () => {
  const dir = initRepo24();
  cli(dir, "library", "add", "Placa", "--path", STYLES, "--selector", ".btn", "--use-for", "errado");
  const p = cliJson(dir, "library", "edit", "placa", "--use-for", "um aviso fixo", "--name", "Placa de aviso");
  assert.deepEqual(p.changed.sort(), ["name", "use for"]);
  assert.equal(p.state, "proposed");
  assert.equal(p.by, "agent");
  assert.match(libText(dir), /- placa · component · proposed · site\/src\/styles\/app\.css — Placa de aviso\n  selector: \.btn\n  use for: um aviso fixo/);
  cli(dir, "library", "accept", "placa", "--user-said", SAID);
  for (const args of [["--name", "Outra"], ["--use-for", "x"], ["--not-for", "y"], ["--must", "z"], ["--must-not", "z"], ["--should", "z"], ["--should-not", "z"], ["--never", ".btn.x"], ["--areas", "all,"], ["--clear", "use-for"]]) {
    if (args[0] === "--areas") continue; // "all" is what it has: no change
    assert.throws(() => cli(dir, "library", "edit", "placa", ...args), /user's decision/, args.join(" "));
  }
  // Facts: path, selector, variants, states, appears.
  const f = cliJson(dir, "library", "edit", "placa", "--selector", ".tip", "--variant", "sec=.tip.sec", "--state", "hover=:hover", "--appears", "/mundo/");
  assert.deepEqual(f.changed.sort(), ["appears", "selector", "states", "variants"]);
  assert.equal(f.state, "active");
  const lines = libText(dir);
  assert.match(lines, /  selector: \.tip\n/);
  assert.match(lines, /  said: "pode registrar"|said: "pode registrar"/, "the user's earlier words stay");
  // Meaning with the user's words: recorded as their words.
  const m = cliJson(dir, "library", "edit", "placa", "--use-for", "aviso que não some", "--user-said", "a placa é um aviso fixo");
  assert.equal(m.by, "user");
  assert.match(libText(dir), /said: "a placa é um aviso fixo"/);
  assert.throws(() => cli(dir, "library", "edit", "placa", "--use-for", "aviso que não some", "--user-said", SAID), /Nothing to change/);
  assert.throws(() => cli(dir, "library", "edit", "placa", "--clear", "bogus"), /--clear bogus/);
  // Dedup by path + selector on edit.
  cli(dir, "library", "add", "Botão", "--path", STYLES, "--selector", ".btn");
  assert.throws(() => cli(dir, "library", "edit", "botao", "--selector", ".tip"), /Already in the Library: placa/);
  // Activity (action library, by and via) and the written.jsonl witness: check has no library_edited_outside_cli.
  const acts = activity(dir).filter((a) => /edited/.test(a.summary));
  assert.ok(acts.some((a) => a.by === "agent" && a.via === "cli"));
  assert.ok(acts.some((a) => a.by === "user" && a.via === "chat"));
  const witness = fs.readFileSync(kondoPaths(dir).witness, "utf8");
  assert.match(witness, /"item":"library"/);
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "library_edited_outside_cli"), JSON.stringify(checkDrift(dir).warnings));
  assert.deepEqual(strictFailures(dir, checkDrift(dir)).filter((w) => w.code.startsWith("library")), []);
  // A retired entry is not edited.
  cli(dir, "library", "remove", "botao");
  assert.throws(() => cli(dir, "library", "edit", "botao", "--use-for", "x"), /retired/);
});

test("2.4 3.4 tokens: only :root, html and themes; local variables counted; one entry per theme; file:line:col; long values clipped; --scope", () => {
  const css = fs.readFileSync(THEME, "utf8");
  const st = scopedTokens(css, "theme.css");
  assert.deepEqual(st.tokens.map((t) => t.name), ["--a", "--b", "--cor", "--icone"]);
  assert.equal(st.local, 4);
  assert.deepEqual(st.localNames.sort(), ["--a1", "--a2", "--btn-h", "--k"]);
  const cor = st.tokens.find((t) => t.name === "--cor");
  assert.deepEqual(cor.values, { default: "#111111", dark: "#eeeeee", light: "#ffffff" });
  assert.equal(cor.col, null, "alone on its line");
  assert.deepEqual([st.tokens[0].line, st.tokens[0].col, st.tokens[1].col], [2, 7, 15], "minified: line and column");
  assert.deepEqual(st.tokens[1].values, { default: "2px", dark: "3px" }, ":root inside prefers-color-scheme is the dark theme");
  assert.equal(st.tokens.find((t) => t.name === "--icone").kind, "other", "url(data:…) is never a color swatch");
  assert.deepEqual(tokenScopeOf([".btn"]), null);
  assert.deepEqual(tokenScopeOf(["html"]), { theme: "default", themes: ["default"], scope: "" });
  assert.deepEqual(tokenScopeOf(["@media (prefers-color-scheme: dark)", ":root"]), { theme: "dark", themes: ["dark"], scope: "" });
  assert.deepEqual(tokenScopeOf([".t-palco"], [".t-palco"]), { theme: "default", themes: ["default"], scope: ".t-palco" });
  const big = clipValue("x".repeat(2150));
  assert.equal(big.clipped, true);
  assert.equal(big.text, `${"x".repeat(60)}… (2.1 KB)`);
  assert.deepEqual(clipValue("8px"), { text: "8px", clipped: false, bytes: 3 });

  const dir = initRepo24();
  const out = cli(dir, "library", "tokens", STYLES).out;
  assert.match(out, /4 token\(s\) found, 4 new proposed; 4 local variable\(s\) ignored/);
  assert.match(out, /--cor: #111111 · dark: #eeeeee · light: #ffffff/);
  assert.match(out, /--a: 1px \(line 2, col 7\)/);
  assert.match(out, /--icone: url\("data:image\/svg\+xml;utf8,%3Csvg xmlns='http:\/\/www\.w3\.org… \(\d+ B\)/);
  assert.doesNotMatch(out, /--k|--btn-h|--a1/);
  const text = libText(dir);
  assert.match(text, /- a · space · proposed · site\/src\/styles\/app\.css:2:7 — --a\n/);
  assert.match(text, /- cor · color · proposed · site\/src\/styles\/app\.css:4 — --cor\n  value: #111111\n  value dark: #eeeeee\n  value light: #ffffff\n  areas: all/);
  assert.ok(!text.includes("fill='%23123456'/%3E%3Cpath"), "the long value is not copied whole");
  const view = libraryPayload(dir);
  const icone = view.foundations.find((x) => x.name === "--icone");
  assert.equal(icone.clipped, true);
  assert.ok(icone.bytes > 120);
  assert.match(icone.value, /… \(\d+ B\)$/);
  assert.equal(icone.kind, "other");
  const a = view.foundations.find((x) => x.name === "--a");
  assert.deepEqual([a.line, a.col, a.scope], [2, 7, ""]);
  assert.deepEqual(view.foundations.find((x) => x.name === "--cor").values, { default: "#111111", dark: "#eeeeee", light: "#ffffff" });
  // --scope: the tokens of .t-palco, with a scope: line.
  const sc = cliJson(dir, "library", "tokens", STYLES, "--scope", ".t-palco");
  assert.deepEqual(sc.added.map((t) => [t.name, t.scope]), [["--a1", ".t-palco"], ["--a2", ".t-palco"]]);
  assert.equal(sc.local, 2);
  assert.match(libText(dir), /- a1 · other · proposed · site\/src\/styles\/app\.css:18:12 — --a1\n  scope: \.t-palco\n  value: red\n/);
  assert.equal(libraryPayload(dir).foundations.find((x) => x.name === "--a1").scope, ".t-palco");
  assert.equal(libraryPayload(dir).foundations.find((x) => x.name === "--a1").value, "red", "read again by scope");
});

test("2.4 3.4 tokens again: the agent's out-of-scope proposals are rejected (by: agent, local variable); active ones go to pending", () => {
  const dir = initRepo24();
  // A 2.3 run proposed local variables too (and the user had accepted one of them).
  writeLib(dir, `# Library

## Foundations

- k · space · proposed · ${STYLES}:13 — --k
  value: 4px
  areas: all
  from: inferred from ${STYLES}
  added: 2026-12-01
- btn-h · space · active · ${STYLES}:13 — --btn-h
  value: 32px
  areas: all
  from: inferred from ${STYLES} · said: "pode"
  added: 2026-12-01

## Components
`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "2.3 library");
  // Read as before: no new warning, the value is still read.
  assert.deepEqual(libraryWarnings(dir), []);
  assert.equal(libraryPayload(dir).foundations.find((f) => f.id === "k").value, "4px");
  const pend = libraryPayload(dir).pending.find((p) => p.kind === "token-out-of-scope");
  assert.equal(pend.id, "btn-h");
  assert.match(pend.text, /local variable/);
  assert.deepEqual(pend.actions.map((x) => x.label), ["Remove"]);
  const res = cliJson(dir, "library", "tokens", STYLES);
  assert.deepEqual(res.rejected.map((r) => r.id), ["k"]);
  assert.match(libText(dir), /- k · space · rejected · site\/src\/styles\/app\.css:13 — --k\n  value: 4px\n  areas: all\n  from: inferred from site\/src\/styles\/app\.css\n  added: 2026-12-01\n  by: agent · reason: local variable\n/);
  assert.match(libText(dir), /- btn-h · space · active · /, "active entries are not touched");
  assert.ok(projectPending(dir).some((p) => p.kind === "token-out-of-scope" && p.id === "btn-h"));
  const again = cliJson(dir, "library", "tokens", STYLES);
  assert.deepEqual(again.rejected, []);
  assert.deepEqual(again.added, []);
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code.startsWith("library")), JSON.stringify(checkDrift(dir).warnings));
});

test("2.4 3.6 library_shot_stale: after a change to the component's file (with a selector, only in its hunks); no warning when the commit is gone", () => {
  const dir = initRepo24();
  const png = path.join(os.tmpdir(), `kondo-shot24-${process.pid}.png`);
  fs.writeFileSync(png, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("fake")]));
  cli(dir, "library", "add", "Botão", "--path", STYLES, "--selector", ".btn", "--user-said", SAID);
  cli(dir, "library", "add", "Abas", "--path", "site/src/components/Abas.astro", "--user-said", SAID);
  cli(dir, "library", "shot", "botao", "--file", png);
  cli(dir, "library", "shot", "abas", "--file", png);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "shots");
  const stale = () => libraryWarnings(dir).filter((w) => w.code === "library_shot_stale").map((w) => w.message.split(":")[0]);
  assert.deepEqual(stale(), []);
  // Another component of the same file changes: .btn's screenshot is still good.
  const css = path.join(dir, STYLES);
  fs.writeFileSync(css, fs.readFileSync(css, "utf8").replace(".t-palco { --a1: red;", ".t-palco { --a1: green;"));
  git(dir, "commit", "-q", "-am", "palco");
  assert.deepEqual(stale(), []);
  // .btn changes: stale (not strict).
  fs.writeFileSync(css, fs.readFileSync(css, "utf8").replace(".btn.sec { border: var(--b) solid; }", ".btn.sec { border: var(--b) dashed; }"));
  git(dir, "commit", "-q", "-am", "btn");
  assert.deepEqual(stale(), ["Library entry botao"]);
  assert.equal(libraryPayload(dir).components.find((c) => c.id === "botao").shotStale, true);
  assert.deepEqual(strictFailures(dir, checkDrift(dir)).filter((w) => w.code === "library_shot_stale"), []);
  // Without a selector, any change to the file.
  fs.appendFileSync(path.join(dir, "site/src/components/Abas.astro"), "<p/>\n");
  assert.equal(libraryPayload(dir).components.find((c) => c.id === "abas").shotStale, false, "only committed changes (HEAD) count");
  git(dir, "commit", "-q", "-am", "abas");
  assert.deepEqual(stale().sort(), ["Library entry abas", "Library entry botao"]);
  // A screenshot commit not in the history: no warning, shotCommitMissing.
  cli(dir, "library", "shot", "abas", "--file", png, "--sha", "abcdef1");
  const abas = libraryPayload(dir).components.find((c) => c.id === "abas");
  assert.equal(abas.shotStale, false);
  assert.equal(abas.shotCommitMissing, true);
  assert.deepEqual(stale(), ["Library entry botao"]);
  assert.match(cli(dir, "library", "show", "abas").out, /screenshot commit not found/);
});

test("2.4 4.1 usage fields: variants, states, must/must not/should/should not, never, appears; written, read, replaced, cleared, validated", () => {
  const dir = initRepo24();
  const res = cliJson(dir, "library", "add", "Botão", "--path", STYLES, "--selector", ".btn", "--use-for", "ação de uma janela", "--not-for", "navegação (use s-link)",
    "--variant", "primário=.btn", "--variant", "secundário=.btn.sec", "--state", "hover=:hover", "--state", "desabilitado=:disabled,[aria-disabled=true]",
    "--must", "`.btn.icon` sempre com aria-label", "--must-not", "duas `.btn` primárias na mesma janela", "--should", "verbo no rótulo",
    "--never", ".btn.perigo:disabled", "--appears", "/modulos/intro/1/", "--appears", "/mundo/", "--user-said", SAID);
  assert.equal(res.id, "botao");
  assert.match(libText(dir), new RegExp([
    "- botao · component · active · site/src/styles/app\\.css — Botão",
    "  selector: \\.btn",
    "  use for: ação de uma janela · not for: navegação \\(use s-link\\) · areas: all",
    "  variants: primário=\\.btn · secundário=\\.btn\\.sec",
    "  states: hover=:hover · desabilitado=:disabled,\\[aria-disabled=true\\]",
    "  must: `\\.btn\\.icon` sempre com aria-label",
    "  must not: duas `\\.btn` primárias na mesma janela",
    "  should: verbo no rótulo",
    "  never: \\.btn\\.perigo:disabled",
    "  appears: /modulos/intro/1/ · /mundo/",
    "  said: ",
  ].join("\n")));
  const c = libraryPayload(dir).components[0];
  assert.deepEqual(c.variants, [{ name: "primário", selector: ".btn" }, { name: "secundário", selector: ".btn.sec" }]);
  assert.deepEqual(c.states, [{ name: "hover", trigger: ":hover" }, { name: "desabilitado", trigger: ":disabled,[aria-disabled=true]" }]);
  assert.deepEqual(c.rules, [{ force: "must", text: "`.btn.icon` sempre com aria-label" }, { force: "must not", text: "duas `.btn` primárias na mesma janela" }, { force: "should", text: "verbo no rótulo" }]);
  assert.deepEqual(c.never, [".btn.perigo:disabled"]);
  assert.deepEqual(c.appears, ["/modulos/intro/1/", "/mundo/"]);
  // Edit: a given flag replaces that list; --clear empties it.
  cli(dir, "library", "edit", "botao", "--variant", "ícone=.btn.icon");
  assert.deepEqual(libraryPayload(dir).components[0].variants, [{ name: "ícone", selector: ".btn.icon" }]);
  assert.equal(libraryPayload(dir).components[0].states.length, 2, "other lists stay");
  cli(dir, "library", "edit", "botao", "--should", "rótulo curto", "--should", "verbo no infinitivo", "--user-said", "troca os should");
  assert.deepEqual(libraryPayload(dir).components[0].rules.map((r) => r.text), ["`.btn.icon` sempre com aria-label", "duas `.btn` primárias na mesma janela", "rótulo curto", "verbo no infinitivo"]);
  cli(dir, "library", "edit", "botao", "--clear", "states", "--clear", "appears");
  assert.deepEqual([libraryPayload(dir).components[0].states, libraryPayload(dir).components[0].appears], [[], []]);
  assert.doesNotMatch(libText(dir), /states:|appears:/);
  // Validation.
  assert.throws(() => cli(dir, "library", "edit", "botao", "--variant", "a=.x", "--variant", "A=.y"), /used twice/);
  assert.throws(() => cli(dir, "library", "edit", "botao", "--state", "sem-igual"), /not "name=trigger"/);
  assert.throws(() => cli(dir, "library", "edit", "botao", "--variant", `x=.${"y".repeat(125)}`), /limit 120/);
  assert.throws(() => cli(dir, "library", "edit", "abas", "--variant", "x=.y"), /not found/);
  // library_malformed covers hand-written variants/states out of the name=value format.
  writeLib(dir, libText(dir).replace("  variants: ícone=.btn.icon", "  variants: ícone · x=.a · x=.b\n  states: =:hover"));
  const bad = readLibrary(dir).malformed;
  assert.ok(bad.some((m) => /botao: variants "ícone" is not "name=selector"/.test(m)), bad.join("\n"));
  assert.ok(bad.some((m) => /variants name "x" is used twice/.test(m)));
  assert.ok(bad.some((m) => /states "=:hover"/.test(m)));
  assert.ok(libraryWarnings(dir).some((w) => w.code === "library_malformed"));
});

test("2.4 4.2 find and show: by intent, accent- and case-insensitive, top 10, avoid says use; show brings the tokens its selector uses", () => {
  const dir = initRepo24();
  fs.writeFileSync(path.join(dir, "site/src/components/Fichario.astro"), "<aside/>\n");
  cli(dir, "library", "add", "Fichário", "--path", "site/src/components/Fichario.astro", "--use-for", "Abas laterais de um painel", "--user-said", SAID);
  cli(dir, "library", "add", "Abas", "--path", "site/src/components/Abas.astro", "--use-for", "visões do mesmo objeto", "--user-said", SAID);
  cli(dir, "library", "add", "Tabs", "--path", "site/src/components/Tabs.astro", "--user-said", SAID);
  cli(dir, "library", "avoid", "tabs", "--to", "abas", "--user-said", SAID);
  cli(dir, "library", "add", "Botão", "--path", STYLES, "--selector", ".btn", "--variant", "sec=.btn.sec", "--state", "hover=:hover", "--must", "aria-label no ícone", "--user-said", SAID);
  cli(dir, "library", "tokens", STYLES, "--user-said", SAID);
  const f = libraryFind(dir, "ABAS laterais");
  assert.equal(f.results[0].id, "fichario", "two words beat one");
  assert.equal(f.results[0].score, 2);
  assert.ok(f.results.some((r) => r.id === "abas"));
  assert.equal(libraryFind(dir, "fichario").results[0].id, "fichario", "accents ignored");
  const tabs = libraryFind(dir, "tabs").results.find((r) => r.id === "tabs");
  assert.equal(tabs.use, "Abas");
  const text = cli(dir, "library", "find", "tabs").out;
  assert.match(text, /tabs · component · active · site\/src\/components\/Tabs\.astro — Tabs — AVOID: use Abas \(abas\)/);
  assert.match(text, /kondo library show tabs/);
  assert.match(cli(dir, "library", "find", "zzz").out, /Nothing in the Library/);
  assert.throws(() => cli(dir, "library", "find"), /Say what to look for/);
  for (let i = 0; i < 12; i += 1) {
    fs.writeFileSync(path.join(dir, `site/src/components/P${i}.astro`), "<p/>\n");
    cli(dir, "library", "add", `Painel ${i}`, "--path", `site/src/components/P${i}.astro`);
  }
  const many = cliJson(dir, "library", "find", "painel");
  assert.equal(many.results.length, 10);
  assert.equal(many.total, 13, "Fichário's use for says painel too");
  // show: everything, plus the foundations whose var(--x) is in the .btn blocks (.btn, .btn.sec), not .tip's --icone.
  const s = cliJson(dir, "library", "show", "botao");
  assert.equal(s.entry.selector, ".btn");
  assert.deepEqual(s.entry.variants, [{ name: "sec", selector: ".btn.sec" }]);
  assert.deepEqual(s.entry.rules, [{ force: "must", text: "aria-label no ícone" }]);
  assert.deepEqual(s.tokens.map((t) => t.name).sort(), ["--a", "--b", "--cor"]);
  const out = cli(dir, "library", "show", "botao").out;
  assert.match(out, /path: site\/src\/styles\/app\.css · selector: \.btn/);
  assert.match(out, /variants: sec=\.btn\.sec/);
  assert.match(out, /must: aria-label no ícone/);
  assert.match(out, /tokens used \(3\)/);
  const tok = cliJson(dir, "library", "show", "cor");
  assert.deepEqual(tok.entry.values, { default: "#111111", dark: "#eeeeee", light: "#ffffff" });
  assert.throws(() => cli(dir, "library", "show", "nada"), /not found/);
  // --json on library carries the payload structure.
  const all = cliJson(dir, "library");
  assert.ok(Array.isArray(all.components[0].variants));
});

test("2.4 4.3 brief: must, must not and never uncut; use for up to 200; variants and states by name; should within the budget; the find/show line", () => {
  const dir = initRepo24();
  createItem(dir, { id: "lab", title: "Lab", summary: "S" });
  const longMust = `M${"m".repeat(280)}`;
  const longUse = `U${"u".repeat(250)}`;
  cli(dir, "library", "add", "Botão", "--path", STYLES, "--selector", ".btn", "--use-for", longUse,
    "--variant", "primário=.btn", "--variant", "secundário=.btn.sec", "--state", "hover=:hover",
    "--must", longMust, "--must-not", "duas primárias", "--never", ".btn.perigo:disabled",
    ...Array.from({ length: 10 }, (_, i) => ["--should", `should ${i}`]).flat(), "--should-not", "caixa alta", "--user-said", SAID);
  const b = briefItem(dir, "lab").project?.library || briefItem(dir, "lab").library;
  assert.ok(b, "the Library reaches the brief");
  const c = b.components[0];
  assert.deepEqual(c.variants, ["primário", "secundário"]);
  assert.deepEqual(c.states, ["hover"]);
  const text = cli(dir, "brief", "lab").out;
  assert.ok(text.includes(`MUST: ${longMust}`), "must is never cut");
  assert.ok(text.includes("MUST NOT: duas primárias"));
  assert.ok(text.includes("NEVER: .btn.perigo:disabled"));
  assert.ok(text.includes(`use for: ${longUse.slice(0, 199)}…`));
  assert.ok(!text.includes(longUse));
  assert.match(text, /variants: primário, secundário\n/);
  assert.match(text, /states: hover\n/);
  assert.doesNotMatch(text, /=\.btn\.sec/, "selectors stay in show");
  assert.equal((text.match(/      SHOULD( NOT)?: /g) || []).length, 8);
  assert.match(text, /… \+3 more should line\(s\) \(kondo library show <id>\)/);
  assert.match(text, /More: kondo library find "<intent>" · kondo library show <id>/);
});

test("2.4 compatibility: a 2.3 ledger without the new fields reads and renders with no new warning, and a write keeps its lines", () => {
  const dir = initRepo();
  const lib23 = `# Library

## Foundations

- cor-primaria · color · active · site/src/styles/tokens.css:4 — --cor-primaria
  value: #1a73e8
  areas: all
  from: inferred from site/src/styles/tokens.css · said: "pode registrar"
  added: 2026-12-01

## Components

- abas · component · active · site/src/components/Abas.astro — Abas
  use for: visões do mesmo objeto · not for: passos de um fluxo · areas: all
  shot: refs/library/abas@914e849.png
  from: lab · said: "pode registrar as abas"
  uses: lab-2
  added: 2026-12-01
  custom: chave que o kondo não conhece
- tabs · component · active · avoid → abas · site/src/components/Tabs.astro — Tabs antigas
  areas: all
  added: 2026-12-01
`;
  writeLib(dir, lib23);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "2.3 ledger");
  assert.deepEqual(libraryWarnings(dir), []);
  assert.ok(!checkDrift(dir).warnings.some((w) => /^library_/.test(w.code)), JSON.stringify(checkDrift(dir).warnings));
  const data = buildUiPayload(dir).library;
  const abas = data.components.find((c) => c.id === "abas");
  assert.deepEqual([abas.selector, abas.variants, abas.states, abas.rules, abas.never, abas.appears, abas.shotStale, abas.shotCommitMissing, abas.goneReason], ["", [], [], [], [], [], false, false, ""], "a 2.3 screenshot (no shot commit line) is not checked");
  const cor = data.foundations[0];
  assert.deepEqual([cor.value, cor.values, cor.scope, cor.col, cor.clipped], ["#1a73e8", { default: "#1a73e8", dark: "#8ab4f8" }, "", null, false]);
  assert.ok(!data.pending.some((p) => p.kind === "token-out-of-scope"));
  assert.match(cli(dir, "library").out, /abas · active · site\/src\/components\/Abas\.astro — Abas/);
  // A write elsewhere leaves the 2.3 lines as they were.
  cli(dir, "library", "use", "abas", "--card", (createItem(dir, { id: "lab-3", title: "L", summary: "S" }), "lab-3"));
  assert.equal(libText(dir), lib23.replace("  uses: lab-2", "  uses: lab-2, lab-3"));
  assert.deepEqual(libraryWarnings(dir), []);
});

// --- kondo 2.4 fix round (cross-review) -------------------------------------------------------------

const witnessLines = (dir) => fs.readFileSync(kondoPaths(dir).witness, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((e) => e.item === "library");
const editedOutside = (dir) => checkDrift(dir).warnings.some((w) => w.code === "library_edited_outside_cli");

test("2.4 fix 1 witness: a hand change to any protected field of an attributed entry fails; every write records its lines; a factual write does not launder", () => {
  const dir = initRepo24();
  cli(dir, "library", "add", "Botão", "--path", STYLES, "--selector", ".btn", "--use-for", "ação", "--not-for", "navegação", "--must", "aria-label", "--must-not", "duas primárias", "--should", "verbo", "--should-not", "caixa alta", "--never", ".btn.x:disabled", "--user-said", SAID);
  assert.equal(editedOutside(dir), false);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "lib");
  const orig = libText(dir);
  const tamper = [
    ["- botao · component · active · site/src/styles/app.css — Botão", "- botao · component · active · site/src/styles/app.css — Botão novo"],
    ["use for: ação", "use for: outra coisa"],
    ["not for: navegação", "not for: nada"],
    ["areas: all", "areas: conteudo"],
    ["  must: aria-label\n", "  must: aria-label opcional\n"],
    ["  must not: duas primárias\n", ""],
    ["  should: verbo\n", "  should: substantivo\n"],
    ["  should not: caixa alta\n", ""],
    ["  never: .btn.x:disabled\n", ""],
  ];
  for (const [a, b] of tamper) {
    assert.ok(orig.includes(a), a);
    writeLib(dir, orig.replace(a, b));
    assert.equal(editedOutside(dir), true, `hand change: ${a.trim()}`);
  }
  // Facts may change by hand without the warning (they are not the user's meaning): the selector.
  writeLib(dir, orig.replace("selector: .btn", "selector: .tip"));
  assert.equal(editedOutside(dir), false);
  writeLib(dir, orig);
  // Every write records non-empty lines, factual ones included.
  const before = witnessLines(dir).length;
  cli(dir, "library", "edit", "botao", "--variant", "sec=.btn.sec");
  cli(dir, "library", "use", "botao", "--card", (createItem(dir, { id: "lab", title: "L", summary: "S" }), "lab"));
  const after = witnessLines(dir);
  assert.equal(after.length, before + 2);
  assert.ok(after.every((e) => e.lines.length > 0), "never lines: []");
  assert.equal(editedOutside(dir), false);
  // A hand edit, then a factual CLI write on the same entry: refused, the warning stays.
  writeLib(dir, libText(dir).replace("use for: ação", "use for: ação forjada"));
  assert.throws(() => cli(dir, "library", "edit", "botao", "--appears", "/mundo/"), /changed in \.kondo\/library\.md outside kondo/);
  createItem(dir, { id: "lab-2", title: "L2", summary: "S" });
  assert.throws(() => cli(dir, "library", "use", "botao", "--card", "lab-2"), /outside kondo/);
  assert.equal(editedOutside(dir), true);
  // The user's words recorded again settle it.
  cli(dir, "library", "edit", "botao", "--use-for", "ação correta", "--user-said", "isso, ação correta");
  assert.equal(editedOutside(dir), false);
});

test("2.4 fix 2 stale accept: the board's accept/reject carry the displayed fingerprint, checked under the lock (single, batch, reused id)", () => {
  const dir = initRepo24();
  cli(dir, "library", "add", "Botão", "--path", STYLES, "--selector", ".btn", "--must", "aria-label");
  const shown = libraryPayload(dir);
  const item = shown.pending.find((p) => p.id === "botao");
  const acc = item.actions.find((a) => a.label === "Accept");
  assert.equal(acc.api.body.fingerprint, shown.components[0].fingerprint);
  assert.throws(() => boardLibraryAction(dir, "botao", { action: "accept" }), /"fingerprint" is required/);
  // The agent changes the proposal after the board rendered it: the old click approves nothing.
  cli(dir, "library", "edit", "botao", "--must", "aria-label opcional");
  assert.throws(() => boardLibraryAction(dir, "botao", acc.api.body), /changed on disk since the board showed it/);
  assert.equal(readLibrary(dir).entries[0].state, "proposed");
  // --new-id, then the old id reused by another entry: the old click still approves nothing.
  const fresh = libraryPayload(dir).components[0].fingerprint;
  cli(dir, "library", "edit", "botao", "--new-id", "btn");
  cli(dir, "library", "add", "Outro", "--path", STYLES, "--selector", ".tip", "--id", "botao", "--must", "aria-label opcional");
  assert.throws(() => boardLibraryAction(dir, "botao", { action: "accept", fingerprint: fresh }), /changed on disk/);
  assert.equal(readLibrary(dir).entries.find((e) => e.id === "botao").state, "proposed");
  // The current fingerprint works, and records the click.
  const now = libraryPayload(dir).components.find((c) => c.id === "btn").fingerprint;
  assert.equal(boardLibraryAction(dir, "btn", { action: "reject", fingerprint: now }).state, "rejected");
  // Batch: one stale fingerprint refuses the whole batch.
  cli(dir, "library", "tokens", STYLES);
  const group = libraryPayload(dir).pending.find((p) => p.kind === "foundation").actions.find((a) => a.label === "Accept all").api.body;
  assert.equal(group.fingerprints.length, group.ids.length);
  assert.throws(() => boardLibraryAction(dir, group.ids[0], { ...group, fingerprints: undefined }), /"fingerprints" must list/);
  const css = path.join(dir, STYLES);
  fs.writeFileSync(css, fs.readFileSync(css, "utf8").replace("--cor: #111111", "--cor: #222222"));
  assert.throws(() => boardLibraryAction(dir, group.ids[0], group), /cor changed on disk/);
  assert.ok(readLibrary(dir).entries.filter((e) => e.kind !== "component").every((e) => e.state === "proposed"));
  // The CLI keeps requiring the user's words.
  assert.throws(() => cli(dir, "library", "accept", "botao"), /user's decision/);
  assert.throws(() => cli(dir, "library", "accept", "--file", STYLES), /user's decision/);
});

test("2.4 fix 3 data never becomes Markdown fields: CR/LF refused, ' · ' refused where it separates, kept whole in rules and values; round trip", () => {
  const dir = initRepo24();
  // A real file whose name holds a line break.
  const weird = "site/src/components/a\nb.astro";
  fs.writeFileSync(path.join(dir, weird), "<x/>\n");
  assert.throws(() => addComponent(dir, { name: "Quebra", path: weird }), /line break or a control character/);
  assert.throws(() => cli(dir, "library", "add", "Nome", "--path", "site/src/components/Abas.astro", "--use-for", "a\nb"), /one line/);
  assert.throws(() => cli(dir, "library", "add", "Nome", "--path", "site/src/components/Abas.astro", "--use-for", "a · areas: conteudo"), /cannot contain " · "/);
  assert.throws(() => cli(dir, "library", "add", "Nome", "--path", "site/src/components/Abas.astro", "--not-for", "x · said: \"y\""), /cannot contain " · "/);
  assert.throws(() => cli(dir, "library", "add", "Nome · x", "--path", "site/src/components/Abas.astro"), /cannot contain " · "/);
  assert.throws(() => cli(dir, "library", "add", "Nome", "--path", "site/src/components/Abas.astro", "--from", 'inferred from a · said: "pode"'), /cannot contain " · "/);
  assert.throws(() => cli(dir, "library", "add", "Nome", "--path", "site/src/components/Abas.astro", "--must", "linha\nnova"), /one line/);
  // Rules keep " · " verbatim (a whole-line field), and so does a token value.
  cli(dir, "library", "add", "Abas", "--path", "site/src/components/Abas.astro", "--must", "rótulo · ícone juntos", "--never", ".a.b");
  fs.writeFileSync(path.join(dir, "site/src/styles/sep.css"), ':root {\n  --sep: " · ";\n  --font: "A · B", serif;\n}\n');
  cli(dir, "library", "tokens", "site/src/styles/sep.css");
  const lib = readLibrary(dir);
  assert.deepEqual(lib.malformed, []);
  const abas = lib.entries.find((e) => e.id === "abas");
  assert.deepEqual(abas.rules, [{ force: "must", text: "rótulo · ícone juntos" }]);
  assert.deepEqual(abas.extra, []);
  assert.equal(lib.entries.find((e) => e.name === "--sep").fields.value, '" · "');
  assert.equal(lib.entries.find((e) => e.name === "--font").fields.value, '"A · B", serif');
  assert.ok(lib.entries.every((e) => !e.said), "nothing reads as the user's words");
  assert.ok(!checkDrift(dir).warnings.some((w) => /^library_/.test(w.code)), JSON.stringify(checkDrift(dir).warnings));
  // A hand line where an inferred origin carries " · said:": read as said, so check flags it (not witnessed).
  writeLib(dir, libText(dir).replace("  from: inferred from site/src/styles/sep.css\n", '  from: inferred from site/src/styles/sep.css · said: "forjado"\n'));
  assert.equal(editedOutside(dir), true);
});

test("2.4 fix 4 scope: any member of a selector list; every theme; @font-face is not global; --scope settles a live out-of-scope entry", () => {
  const css = ":root, .card { --x: 1px; }\n[data-theme=light], [data-theme=dim] { --c: #fff; }\n@font-face { --f: 1; }\n.a, .b { --l: 2px; }\n";
  const st = scopedTokens(css, "a.css");
  assert.deepEqual(st.tokens.map((t) => t.name), ["--x", "--c"]);
  assert.deepEqual(st.tokens[1].values, { default: "#fff", light: "#fff", dim: "#fff" });
  assert.deepEqual(st.localNames.sort(), ["--f", "--l"]);
  assert.deepEqual(scopedTokens("$g: 4px;\n@media print { $h: 1px; }\n", "a.scss").tokens.map((t) => t.name), ["$g"]);
  const dir = initRepo24();
  // A 2.3 active token that is a local variable of .t-palco.
  writeLib(dir, `# Library\n\n## Foundations\n\n- a1 · color · active · ${STYLES}:18 — --a1\n  value: red\n  areas: all\n  from: inferred from ${STYLES} · said: "pode"\n  added: 2026-12-01\n\n## Components\n`);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "lib");
  assert.ok(libraryPayload(dir).pending.some((p) => p.kind === "token-out-of-scope" && p.id === "a1"));
  const res = cliJson(dir, "library", "tokens", STYLES, "--scope", ".t-palco");
  assert.deepEqual(res.scoped, ["--a1"]);
  assert.match(libText(dir), /- a1 · color · active · site\/src\/styles\/app\.css:18:12 — --a1\n  scope: \.t-palco\n  value: red\n  areas: all\n  from: inferred from site\/src\/styles\/app\.css · said: "pode"\n/);
  assert.ok(!libraryPayload(dir).pending.some((p) => p.kind === "token-out-of-scope"));
  assert.equal(editedOutside(dir), false, "scope is a fact: the user's words stay valid");
});

test("2.4 fix 5 shot stale on minified CSS: only the rules that hold the selector (and their @media context); a 2.3 screenshot is not checked", () => {
  const dir = initRepo24();
  const min = path.join(dir, "site/src/styles/min.css");
  fs.writeFileSync(min, '.btn{color:red;content:"}"}.s-tab{color:blue}@media (min-width:9px){.btn{gap:1px}}\n');
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "min");
  const png = path.join(os.tmpdir(), `kondo-shot-min-${process.pid}.png`);
  fs.writeFileSync(png, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from("fake")]));
  cli(dir, "library", "add", "Botão", "--path", "site/src/styles/min.css", "--selector", ".btn", "--user-said", SAID);
  cli(dir, "library", "shot", "botao", "--file", png);
  assert.match(libText(dir), /  shot: refs\/library\/botao@[0-9a-f]+\.png\n  shot commit: [0-9a-f]+\n/);
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "shot");
  const stale = () => libraryPayload(dir).components.find((c) => c.id === "botao").shotStale;
  fs.writeFileSync(min, fs.readFileSync(min, "utf8").replace("color:blue", "color:green"));
  git(dir, "commit", "-q", "-am", "s-tab");
  assert.equal(stale(), false, ".s-tab on the same line does not mark .btn");
  fs.writeFileSync(min, fs.readFileSync(min, "utf8").replace("min-width:9px", "min-width:10px"));
  git(dir, "commit", "-q", "-am", "media");
  assert.equal(stale(), true, "the @media context of a .btn rule changed");
  // A 2.3 screenshot (shot: without shot commit), valid sha, file changed after: no new warning.
  const legacy = libText(dir).replace(/\n  shot commit: [0-9a-f]+/, "");
  writeLib(dir, legacy);
  git(dir, "commit", "-q", "-am", "legacy");
  fs.writeFileSync(min, fs.readFileSync(min, "utf8").replace("color:red", "color:pink"));
  git(dir, "commit", "-q", "-am", "btn");
  assert.equal(stale(), false);
  assert.ok(!libraryWarnings(dir).some((w) => w.code === "library_shot_stale"));
});

test("2.4 fix 6 selector kept as received; one (path, selector) collision policy for add, edit and move; equal names on other pairs are fine", () => {
  const dir = initRepo24();
  const css = path.join(dir, STYLES);
  fs.appendFileSync(css, '[data-x="a  b"]  .y { color: red; }\n');
  const sel = '[data-x="a  b"]  .y';
  cli(dir, "library", "add", "Atributo", "--path", STYLES, "--selector", `  ${sel} `);
  assert.ok(libText(dir).includes(`  selector: ${sel}\n`), "inside kept, outer whitespace trimmed");
  const c = libraryPayload(dir).components[0];
  assert.equal(c.selector, sel);
  assert.equal(c.gone, false);
  assert.throws(() => cli(dir, "library", "add", "Outro nome", "--path", STYLES, "--selector", sel), /Already in the Library: atributo/);
  // Equal names on different pairs.
  cli(dir, "library", "add", "Botão", "--path", STYLES, "--selector", ".btn");
  const twin = cliJson(dir, "library", "add", "Botão", "--path", STYLES, "--selector", ".tip");
  assert.equal(twin.id, "botao-2");
  // A rejected pair stays barred in add, edit and move; a retired one is free.
  cli(dir, "library", "reject", "botao", "--user-said", "não");
  assert.throws(() => cli(dir, "library", "add", "Btn", "--path", STYLES, "--selector", ".btn"), /rejected botao/);
  assert.throws(() => cli(dir, "library", "edit", "botao-2", "--selector", ".btn"), /rejected botao/);
  fs.mkdirSync(path.join(dir, "web"), { recursive: true });
  fs.copyFileSync(css, path.join(dir, "web/s.css"));
  cli(dir, "library", "add", "Btn web", "--path", "web/s.css", "--selector", ".btn");
  assert.throws(() => cli(dir, "library", "move", "btn-web", "--path", STYLES), /rejected botao/);
  cli(dir, "library", "remove", "botao-2");
  assert.equal(cliJson(dir, "library", "add", "Dica", "--path", STYLES, "--selector", ".tip").id, "dica");
});

test("2.4 fix 7 show: var() outside comments and strings; a '}' inside a string does not end the block", () => {
  const dir = initRepo24();
  fs.writeFileSync(path.join(dir, "site/src/styles/show.css"), '.btn { content: "}"; color: var(--cor); }\n/* .btn { x: var(--a) } */\n.btn.sec { content: "var(--icone)"; }\n.tip { padding: var(--b); }\n');
  cli(dir, "library", "tokens", STYLES, "--user-said", SAID);
  cli(dir, "library", "add", "Botão", "--path", "site/src/styles/show.css", "--selector", ".btn", "--user-said", SAID);
  assert.deepEqual(cliJson(dir, "library", "show", "botao").tokens.map((t) => t.name), ["--cor"]);
  cli(dir, "library", "add", "Folha", "--path", "site/src/styles/show.css", "--user-said", SAID);
  assert.deepEqual(cliJson(dir, "library", "show", "folha").tokens.map((t) => t.name).sort(), ["--b", "--cor"]);
});

test("2.4 fix 8: library foundations prints the column; clipped/bytes per value (bytesByTheme, clippedThemes); --must stays boolean outside library", () => {
  const dir = initRepo24();
  const long = `#${"a".repeat(2100)}`;
  fs.writeFileSync(path.join(dir, "site/src/styles/long.css"), `:root { --z: 1px; }\n[data-theme=dark] { --z: ${long}; }\n:root{--m:1;--n:2}\n`);
  cli(dir, "library", "tokens", "site/src/styles/long.css");
  assert.match(cli(dir, "library", "foundations").out, /--m: 1 \(site\/src\/styles\/long\.css:3:7\)/);
  const z = libraryPayload(dir).foundations.find((f) => f.name === "--z");
  assert.equal(z.value, "1px");
  assert.equal(z.clipped, false);
  assert.equal(z.bytes, 3);
  assert.deepEqual(z.bytesByTheme, { default: 3, dark: Buffer.byteLength(long) });
  assert.deepEqual(z.clippedThemes, ["dark"]);
  assert.match(z.values.dark, /… \(2\.1 KB\)$/);
  // Outside library, --must is a boolean: =false and a separate false both mean should.
  const r1 = cliJson(dir, "rule", "propose", "Regra um", "--must=false");
  const r2 = cliJson(dir, "rule", "propose", "Regra dois", "--must", "false");
  const r3 = cliJson(dir, "rule", "propose", "Regra três", "--must");
  assert.deepEqual([r1.strength, r2.strength, r3.strength], ["should", "should", "must"]);
});

// --- kondo 2.4 final round (review) --------------------------------------------------------------

test("2.4 final 1: library edit --path on an active entry needs git's proof or the user's words, like move", () => {
  const dir = initRepo();
  cli(dir, "library", "add", "Tabs", "--path", "site/src/components/Tabs.astro", "--user-said", SAID);
  fs.writeFileSync(path.join(dir, "site/src/components/Other.astro"), "<other/>\n");
  assert.throws(() => cli(dir, "library", "move", "tabs", "--path", "site/src/components/Other.astro"), /user's decision/);
  assert.throws(() => cli(dir, "library", "edit", "tabs", "--path", "site/src/components/Other.astro"), /user's decision/);
  assert.match(libText(dir), /tabs · component · active · site\/src\/components\/Tabs\.astro/);
  // A real move git records stays free.
  fs.mkdirSync(path.join(dir, "web"), { recursive: true });
  git(dir, "mv", "site/src/components/Tabs.astro", "web/Tabs.astro");
  git(dir, "commit", "-q", "-m", "mv");
  assert.deepEqual(cliJson(dir, "library", "edit", "tabs", "--path", "web/Tabs.astro").changed, ["path"]);
  // With the user's words, any file.
  assert.equal(cliJson(dir, "library", "edit", "tabs", "--path", "site/src/components/Other.astro", "--user-said", "aponta para Other").by, "user");
  // A proposal is the agent's.
  cli(dir, "library", "add", "Abas", "--path", "site/src/components/Abas.astro");
  assert.deepEqual(cliJson(dir, "library", "edit", "abas", "--path", "web/Tabs.astro").changed, ["path"]);
});

test("2.4 final 2: --name on a foundation is refused (the name is the CSS variable)", () => {
  const dir = initRepo24();
  cli(dir, "library", "tokens", STYLES, "--user-said", SAID);
  assert.throws(() => cli(dir, "library", "edit", "cor", "--name", "Cor primária", "--user-said", SAID), /name is the CSS variable \(--cor\).*kondo library tokens/);
  assert.equal(libraryPayload(dir).foundations.find((f) => f.id === "cor").gone, undefined);
});

test("2.4 final 3: a retired token can be registered again; --scope never overwrites another scope; no double pending for an unconfirmed active token", () => {
  const dir = initRepo24();
  cli(dir, "library", "tokens", STYLES);
  cli(dir, "library", "remove", "cor");
  const again = cliJson(dir, "library", "tokens", STYLES);
  assert.deepEqual(again.added.map((t) => [t.id, t.name]), [["cor-2", "--cor"]]);
  // Scope conflict: an entry with another scope keeps it and the output says so.
  cli(dir, "library", "tokens", STYLES, "--scope", ".t-palco");
  fs.appendFileSync(path.join(dir, STYLES), ".outro { --a1: pink; }\n");
  const before = libText(dir);
  const res = cliJson(dir, "library", "tokens", STYLES, "--scope", ".outro");
  assert.deepEqual(res.conflicts, [{ id: "a1", name: "--a1", scope: ".t-palco" }]);
  assert.match(cli(dir, "library", "tokens", STYLES, "--scope", ".outro").out, /scope conflict, not changed: a1 already has scope \.t-palco/);
  assert.equal(libText(dir), before);
  // An active foundation without the user's words, out of scope: one pending item (the group), not two.
  writeLib(dir, `# Library\n\n## Foundations\n\n- k · space · active · ${STYLES}:13 — --k\n  value: 4px\n  areas: all\n  added: 2026-12-01\n\n## Components\n`);
  const pend = libraryPayload(dir).pending.filter((p) => p.id === "k" || (p.kind === "foundation" && p.text.includes(STYLES)));
  assert.equal(pend.length, 1);
  assert.equal(pend[0].kind, "foundation");
});

test("2.4.1: a Library approved under 2.3 and never committed reads clean through the 2.3 witness; a later hand edit still fails", () => {
  const dir = initRepo();
  const lib = `# Library

## Components

- abas · component · active · site/src/components/Abas.astro — Abas
  use for: visões do mesmo objeto
  from: lab · said: "pode registrar as abas"
  added: 2026-12-01
- botao · component · active · site/src/components/Botao.astro — Botão
  via: board 2026-12-14
  added: 2026-12-01
`;
  writeLib(dir, lib);
  // What kondo 2.3 wrote to the witness: one hash per attribution line, bound to id, state, path and avoid.
  const h = (k) => crypto.createHash("sha256").update(k).digest("hex").slice(0, 16);
  const legacy = [
    h(`abas\nactive\nsite/src/components/Abas.astro\n\nfrom: lab · said: "pode registrar as abas"`),
    h(`botao\nactive\nsite/src/components/Botao.astro\n\nvia: board 2026-12-14`),
  ];
  fs.mkdirSync(kondoPaths(dir).cache, { recursive: true });
  fs.appendFileSync(kondoPaths(dir).witness, `${JSON.stringify({ ts: "2026-12-14T00:00:00.000Z", item: "library", lines: legacy })}\n`);
  assert.ok(!editedOutside(dir), "2.3-witnessed entries must not be flagged");
  // A factual 2.4 write goes through and records the canonical form.
  cliJson(dir, "library", "edit", "abas", "--appears", "/mundo/");
  assert.ok(!editedOutside(dir));
  // Once 2.4 wrote abas, its 2.3 hash no longer vouches for it: a hand edit of use for is caught.
  const written = libText(dir);
  writeLib(dir, written.replace("use for: visões do mesmo objeto", "use for: qualquer coisa"));
  assert.ok(editedOutside(dir), "a 2.4-witnessed entry must not fall back to the 2.3 witness");
  assert.throws(() => cli(dir, "library", "edit", "abas", "--appears", "/outro/"), /outside kondo/);
  writeLib(dir, written);
  // A committed entry is checked against git only, not the 2.3 witness.
  git(dir, "add", ".");
  git(dir, "commit", "-q", "-m", "library");
  writeLib(dir, libText(dir).replace("Botão\n", "Botão novo\n"));
  assert.ok(editedOutside(dir), "a committed entry must not fall back to the 2.3 witness");
  writeLib(dir, written);
  // A hand edit of what 2.3 bound (the path) is still caught.
  writeLib(dir, libText(dir).replace("Botao.astro — Botão", "Outro.astro — Botão"));
  assert.ok(editedOutside(dir));
});
