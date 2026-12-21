import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import crypto from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  initKondo,
  createItem,
  readItem,
  updateItemFields,
  addOpenQuestion,
  answerOpenQuestion,
  addNote,
  updateStep,
  planItem,
  readPlan,
  readDesign,
  cardPaths,
  scanCards,
  readItems,
  isCardFileRel,
  moveItem,
  checkDrift,
  getStatus,
  parseFrontmatter,
  stringifyFrontmatter,
  resolveInsideRepo,
  readChanges,
  planShapeIssues,
  LIMITS,
  parseLogLine,
  readAreas,
  listAreas,
  createArea,
  retireArea,
  readConfig,
  evaluateTransition,
  getItemDetail,
  captureMemory,
  listInbox,
  fileInboxLine,
  recallMemory,
  briefItem,
  linkItems,
  mergeItems,
  focusItem,
  similarCards,
  withWriteLock,
  recordActivity,
  splitSections,
  extractNotes,
  shapeItem,
  docState,
  cardAlert,
  cardSeq,
  updateTest,
  parseEvidence,
  newMemoryId,
  collectMemoryIds,
  parseMemoryLine,
  strictFailures,
  HOOK_MARKER,
  todayIso,
} from "./core.mjs";
import { runCli } from "./kondo.mjs";
import { generateBoardHtml, buildUiPayload, renderBoardHtml } from "./ui.mjs";
import { createRequestHandler, startServer } from "./server.mjs";
import { apportion, waffleLayout, wafflePerRow } from "./ui/waffle.mjs";

function makeTempGitRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-test-"));
  execFileSync("git", ["init"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "README.md"), "# Test Repo\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  const sha = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
  return { dir, sha };
}

function addCommit(dir, relPath, content, msg) {
  const full = path.join(dir, relPath);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  execFileSync("git", ["add", relPath], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", msg], { cwd: dir, stdio: "ignore" });
  return execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: dir, encoding: "utf8" }).trim();
}

const TEST_PORT = 4173;
const SAME_ORIGIN = `http://127.0.0.1:${TEST_PORT}`;

function makeHandler(dir) {
  const csrfToken = crypto.randomBytes(32).toString("hex");
  return { csrfToken, handle: createRequestHandler(dir, { csrfToken, port: TEST_PORT }) };
}

// Drives the request handler with in-memory req/res objects (no socket needed).
async function call(handle, { method = "GET", url = "/", headers = {}, body } = {}) {
  const chunks =
    body === undefined
      ? []
      : [Buffer.isBuffer(body) ? body : Buffer.from(typeof body === "string" ? body : JSON.stringify(body))];
  const req = Readable.from(chunks);
  req.method = method;
  req.url = url;
  const merged = { host: `127.0.0.1:${TEST_PORT}`, ...headers };
  req.headers = Object.fromEntries(
    Object.entries(merged)
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => [k.toLowerCase(), v])
  );
  const res = {
    statusCode: 0,
    headers: {},
    body: Buffer.alloc(0),
    headersSent: false,
    writeHead(status, h = {}) {
      this.statusCode = status;
      this.headersSent = true;
      for (const [k, v] of Object.entries(h)) this.headers[k.toLowerCase()] = v;
    },
    end(chunk) {
      if (chunk) this.body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    },
  };
  await handle(req, res);
  const text = res.body.toString("utf8");
  const json = String(res.headers["content-type"] || "").includes("json") ? JSON.parse(text) : null;
  return { status: res.statusCode, headers: res.headers, text, json, body: res.body };
}

function mutate(handle, token, method, url, body, headers = {}) {
  return call(handle, {
    method,
    url,
    body,
    headers: { "content-type": "application/json", "x-kondo-token": token, origin: SAME_ORIGIN, ...headers },
  });
}

// Minimal fake DOM able to run board.js.
function runBoardScript(html, extra = {}) {
  const script = html.match(/<script>([\s\S]*)<\/script>/)[1];
  const els = {};
  const listeners = {};
  const makeEl = (id = "") => ({
    id,
    value: "",
    checked: false,
    textContent: "",
    innerHTML: "",
    hidden: false,
    dataset: {},
    open: false,
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
    addEventListener(ev, fn) { listeners[`${id}:${ev}`] = fn; },
    setAttribute() {},
    showModal() { this.open = true; },
    close() { this.open = false; },
    appendChild() {},
    remove() {},
    querySelector() { return null; },
    querySelectorAll() { return []; },
    focus() {},
  });
  const throwingStorage = {
    getItem() { throw new Error("SecurityError"); },
    setItem() { throw new Error("SecurityError"); },
  };
  const ctx = {
    window: { localStorage: throwingStorage, matchMedia() { return { matches: false }; }, addEventListener() {} },
    location: { hash: "", pathname: "/", search: "" },
    history: { replaceState() {} },
    document: {
      documentElement: { dataset: {} },
      body: { classList: { add() {}, remove() {} } },
      activeElement: null,
      getElementById(id) { return (els[id] ||= makeEl(id)); },
      createElement(tag) { return makeEl(tag); },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener(ev, fn) { listeners[`document:${ev}`] = fn; },
    },
    navigator: {},
    setTimeout() {},
    console,
    ...extra,
  };
  const vmCtx = vm.createContext(ctx);
  vm.runInContext(script, vmCtx);
  return { els, listeners, vmCtx };
}

function seed() {
  const { dir, sha } = makeTempGitRepo();
  initKondo(dir);
  return { dir, sha };
}

// The Design is outdated by seq (decisions after design_seq).
const shapeOutdated = (dir, item) => docState(dir, item).design.outdated;

// The user's literal words, as an agent would pass them from the chat.
const SAID = "ok, pode seguir";

// The card file of the new layout, .kondo/cards/<id>/<id>.md, and a hand-written one (for drift tests).
const itemFile = (dir, id) => path.join(dir, ".kondo", "cards", id, `${id}.md`);
const cardDir = (dir, id) => path.join(dir, ".kondo", "cards", id);
function writeCard(dir, id, text) {
  fs.mkdirSync(cardDir(dir, id), { recursive: true });
  fs.writeFileSync(itemFile(dir, id), text);
}
// Every card file (merged ones included), for byte-identity checks.
const ledgerBytes = (dir) => scanCards(dir).cards.map((c) => fs.readFileSync(path.join(c.dir, `${c.id}.md`), "utf8")).join("\n=====\n");

// A Plan as ready and building need it: a Goal, one task and one test.
const PLAN = "## Goal\nShip it.\n\n## Approach\nThe simple way.\n\n## Tasks\n- [ ] Build it\n\n## Tests\n- [ ] It works";
// The same Plan once the work is under way and proven: no task left (tests add their own) and the test
// passed with evidence, so review waits only on what each test adds.
const PLAN_PROVEN = "## Goal\nShip it.\n\n## Approach\nThe simple way.\n\n## Tasks\n\n## Tests\n- [x] It works — evidence: node --test → 1 pass";

// idea -> shaping (accepted) -> ready (with a Design and a Plan), through the gates.
function makeReady(dir, id, { title = id, summary = "S" } = {}) {
  createItem(dir, { id, title, summary, status: "shaping", userSaid: SAID });
  shapeItem(dir, { id, text: "Shape." });
  planItem(dir, { id, text: PLAN });
  return moveItem(dir, { id, to: "ready" });
}

function makeBuilding(dir, id, opts) {
  makeReady(dir, id, opts);
  const moved = moveItem(dir, { id, to: "building", force: true, why: "test setup" });
  planItem(dir, { id, text: PLAN_PROVEN });
  return moved;
}

function makeReview(dir, id, sha, opts) {
  makeBuilding(dir, id, opts);
  return moveItem(dir, { id, to: "review", ref: `commit:${sha}`, note: "tests pass" });
}


test("frontmatter keeps unknown keys and the folder name is the id", () => {
  const raw = ["---", "id: x # comment", "flag: false", 'quoted: "false"', "list:", "  - a", "---", "", "Body."].join("\n");
  const parsed = parseFrontmatter(raw);
  assert.equal(parsed.data.flag, false);
  assert.equal(parsed.data.quoted, "false");
  assert.deepEqual(parsed.data.list, ["a"]);
  assert.equal(parseFrontmatter(stringifyFrontmatter(parsed.data, parsed.body)).data.flag, false);

  const { dir } = seed();
  writeCard(
    dir,
    "keep",
    "---\nid: other\ntitle: Keep\nsummary: S\nstatus: idea\nhorizon: now\nowner: ana\ncreated_at: 2026-11-01\nupdated_at: 2026-11-01\n---\n\nText.\n"
  );
  updateItemFields(dir, { id: "keep", next: "go" });
  const text = fs.readFileSync(itemFile(dir, "keep"), "utf8");
  assert.match(text, /owner: ana/);
  assert.match(text, /horizon: now/);
  assert.equal(readItem(dir, "keep").frontmatterId, "keep");
  assert.equal(readItem(dir, "keep").context, "Text.");
});

test("stages: questions block ready, decisions are recorded once, review needs proof, done only from review", () => {
  const { dir, sha } = seed();
  createItem(dir, { id: "pricing", title: "Pricing", summary: "Free or paid" });
  assert.throws(() => moveItem(dir, { id: "pricing", to: "review", ref: `commit:${sha}` }), /Cannot move .* from idea to review/);
  moveItem(dir, { id: "pricing", to: "shaping", userSaid: SAID });
  addOpenQuestion(dir, { id: "pricing", question: "Keep reading free?" });
  addOpenQuestion(dir, { id: "pricing", question: "Charge for AI?" });
  assert.throws(() => moveItem(dir, { id: "pricing", to: "ready" }), /2 open question/);
  answerOpenQuestion(dir, { id: "pricing", question: "1", decision: "Yes, always free", userSaid: "sim, sempre grátis" });
  assert.throws(() => answerOpenQuestion(dir, { id: "pricing", decision: "x", moveTo: "ready", expectedText: "Keep reading free?", userSaid: SAID }), /changed on disk/);
  answerOpenQuestion(dir, { id: "pricing", decision: "Only the certificate", userSaid: "só o certificado" });
  shapeItem(dir, { id: "pricing", text: "Free reading; only the certificate is paid." });
  planItem(dir, { id: "pricing", text: PLAN });
  const res = moveItem(dir, { id: "pricing", to: "ready" });
  assert.equal(res.to, "ready");
  let item = readItem(dir, "pricing");
  assert.deepEqual(item.openQuestions, []);
  assert.equal(item.decisions.length, 2);
  assert.equal(item.memory[0].question, "Keep reading free?");
  assert.equal(item.memory[0].text, "Yes, always free.");
  assert.equal(item.memory.filter((m) => m.question === "Keep reading free?").length, 1);
  assert.ok(item.log.some((l) => l.includes('answered "Keep reading free?" by=user via=chat "sim, sempre grátis"')));
  assert.equal(item.rank, 1);
  assert.match(item.log.at(-1), /shaping -> ready/);

  moveItem(dir, { id: "pricing", to: "building" });
  assert.throws(() => moveItem(dir, { id: "pricing", to: "review" }), /needs --ref/);
  assert.throws(() => moveItem(dir, { id: "pricing", to: "review", ref: "commit:deadbeef" }), /does not exist/);
  assert.throws(() => moveItem(dir, { id: "pricing", to: "review", ref: "whatever" }), /must look like/);
  assert.throws(() => moveItem(dir, { id: "pricing", to: "review", noRef: true }), /needs --note/);
  assert.throws(
    () => moveItem(dir, { id: "pricing", to: "review", ref: `commit:${sha}`, note: "x" }),
    /1 task\(s\) still open \(Build it\).*1 test\(s\) without evidence \(It works\): kondo test pricing --pass <n> --evidence/
  );
  updateStep(dir, { id: "pricing", done: "1" });
  updateTest(dir, { id: "pricing", pass: "1", evidence: "npm test → 12 pass" });
  moveItem(dir, { id: "pricing", to: "review", ref: `commit:${sha}`, note: "checked on staging" });
  assert.throws(() => moveItem(dir, { id: "pricing", to: "building" }), /needs --note/);
  moveItem(dir, { id: "pricing", to: "done", note: "checked on staging", userSaid: "ok, aprovado" });
  item = readItem(dir, "pricing");
  assert.equal(item.status, "done");
  assert.equal(item.delivery, `commit:${sha}`);
  moveItem(dir, { id: "pricing", to: "building", note: "button broken on mobile" });
  assert.equal(readItem(dir, "pricing").status, "building");
  assert.throws(() => moveItem(dir, { id: "pricing", to: "archived" }), /needs --note/);
  assert.throws(() => createItem(dir, { id: "x1", title: "X", summary: "S", status: "building" }), /start as idea, shaping or ready/);
  assert.throws(() => createItem(dir, { id: "x2", title: "X", summary: "S", status: "ready", body: "## Open Questions\n- [ ] q", userSaid: SAID }), /cannot start as ready/);
});

test("building items show progress, next step and blockers; notes are dated", () => {
  const { dir } = seed();
  makeBuilding(dir, "reader", { title: "Reader", summary: "Open chapters" });
  updateStep(dir, { id: "reader", add: "Route by slug" });
  assert.match(fs.readFileSync(path.join(cardDir(dir, "reader"), "plan.md"), "utf8"), /## Tasks\n- \[ \] Route by slug\n/, "steps are the Tasks of plan.md");
  updateStep(dir, { id: "reader", add: "Move saved progress" });
  const done = updateStep(dir, { id: "reader", done: "slug" });
  assert.deepEqual(done.progress, { done: 1, total: 2 });
  updateStep(dir, { id: "reader", undo: 1 });
  assert.equal(readItem(dir, "reader").progress.done, 0);
  updateItemFields(dir, { id: "reader", next: "Write the redirect", blocked: "Waiting on SEO review" });
  addNote(dir, { id: "reader", note: "Tested on iPhone\nall good" });
  const item = readItem(dir, "reader");
  assert.equal(item.next, "Write the redirect");
  assert.equal(item.blocked, "Waiting on SEO review");
  assert.match(item.notes[0], /^\d{4}-\d{2}-\d{2}: \[info\] Tested on iPhone all good\. \(agent, cli\) \^[a-z0-9]{4}$/);
  assert.throws(() => updateStep(dir, { id: "reader" }), /--add/);
});

test("check: ledger errors vs drift warnings (no next step, stale, too much at once, ready with questions)", () => {
  const { dir, sha } = seed();
  for (const id of ["a", "b", "c", "d"]) makeBuilding(dir, id);
  updateItemFields(dir, { id: "a", next: "do it" });
  makeReview(dir, "rev", sha);
  writeCard(dir, "bad", "---\nid: bad\ntitle: Bad\nsummary: S\nstatus: planned\n---\n");
  writeCard(dir, "ghost", `---\nid: ghost\ntitle: G\nsummary: S\nstatus: review\ndelivery: commit:deadbeef\n---\n`);
  writeCard(dir, "q", "---\nid: q\ntitle: Q\nsummary: S\nstatus: ready\n---\n\n## Open Questions\n- [ ] still open\n");
  fs.mkdirSync(path.join(dir, ".kondo", "cards", "stray"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".kondo", "cards", "stray", "design.md"), "x\n");
  const res = checkDrift(dir, { now: new Date("2099-01-01") });
  const codes = (list) => list.map((i) => `${i.item}:${i.code}`).sort();
  assert.deepEqual(codes(res.errors), [":stray_folder", "bad:invalid_status", "ghost:broken_commit"]);
  assert.match(res.errors.find((e) => e.code === "stray_folder").message, /\.kondo\/cards\/stray\/ is not a card folder: it needs stray\.md/);
  const warnings = codes(res.warnings);
  assert.ok(warnings.includes("b:no_next_step") && !warnings.includes("a:no_next_step"));
  assert.ok(warnings.includes("a:stale_building"));
  assert.ok(warnings.includes(":wip_over"));
  assert.ok(warnings.includes("q:ready_with_questions"));
  assert.ok(warnings.includes("q:ready_without_plan"));
  assert.equal(runCli(["check", "--repo", dir]).code, 1);
});

test("status: needs-you first (decide, review), then building, then the ready queue by rank", () => {
  const { dir, sha } = seed();
  createItem(dir, { id: "q", title: "Q", summary: "S", status: "shaping", body: "## Open Questions\n- [ ] Which provider?", userSaid: SAID });
  makeReady(dir, "second", { title: "Second" });
  makeReady(dir, "first", { title: "First" });
  updateItemFields(dir, { id: "first", rank: "0" });
  makeBuilding(dir, "ship", { title: "Ship" });
  updateItemFields(dir, { id: "ship", next: "write tests" });
  makeReview(dir, "rev", sha, { title: "Rev" });
  const st = getStatus(dir);
  assert.deepEqual(st.needsYou.decide.map((i) => i.id), ["q"]);
  assert.deepEqual(st.needsYou.review.map((i) => i.id), ["rev"]);
  assert.deepEqual(st.building.map((i) => i.id), ["ship"]);
  assert.deepEqual(st.ready.map((i) => i.id), ["first", "second"]);
  const out = runCli(["status", "--repo", dir]).out;
  assert.match(out, /Needs you · decide \(1\):\n  - q: Q — \? Which provider\?/);
  assert.match(out, /Needs you · review \(1\)/);
  assert.match(out, /Building \(1\):\n  - ship: Ship — next: write tests \(0d in stage\)/);
  assert.ok(out.indexOf("first") < out.indexOf("second"));
});

test("layout: one folder per card; init creates cards/; Design and Plan live next to the card; no items or specs folders", () => {
  const { dir } = seed();
  assert.deepEqual(fs.readdirSync(path.join(dir, ".kondo")).sort(), [".gitignore", "cards"]);
  createItem(dir, { id: "s", title: "S", summary: "One line" });
  const cp = cardPaths(dir, "s");
  assert.equal(cp.rel.card, ".kondo/cards/s/s.md");
  assert.equal(cp.rel.design, ".kondo/cards/s/design.md");
  assert.equal(cp.rel.plan, ".kondo/cards/s/plan.md");
  assert.equal(cp.rel.refs, ".kondo/cards/s/refs");
  const item = readItem(dir, "s");
  assert.equal(item.file, ".kondo/cards/s/s.md");
  assert.deepEqual([item.design, item.plan], [{ file: ".kondo/cards/s/design.md", exists: false }, { file: ".kondo/cards/s/plan.md", exists: false }]);
  const raw = fs.readFileSync(itemFile(dir, "s"), "utf8");
  assert.doesNotMatch(raw, /^spec\s*:/m, "no spec field: the path derives from the id");
  assert.ok(!fs.existsSync(path.join(dir, ".kondo", "items")) && !fs.existsSync(path.join(dir, ".kondo", "specs")));
  assert.throws(() => createItem(dir, { id: "s", title: "S", summary: "x" }), /already exists \(\.kondo\/cards\/s\)/);
  assert.throws(() => resolveInsideRepo(dir, "../outside.md"), /outside/);
  // An old layout is not read: no compatibility, no migration.
  fs.mkdirSync(path.join(dir, ".kondo", "items"));
  fs.writeFileSync(path.join(dir, ".kondo", "items", "old.md"), "---\nid: old\ntitle: O\nsummary: S\nstatus: idea\n---\n");
  assert.deepEqual(scanCards(dir).cards.map((c) => c.id), ["s"]);
  const other = makeTempGitRepo().dir;
  fs.mkdirSync(path.join(other, ".kondo", "items"), { recursive: true });
  assert.throws(() => runCli(["status", "--repo", other]), /not initialized \(\.kondo\/cards not found/);
});

test("CLI: every command runs, errors are explicit, help lists the stages", () => {
  const { dir, sha } = seed();
  const cli = (...args) => runCli([...args, "--repo", dir]);
  assert.match(runCli(["--help"]).out, /idea -> shaping -> ready -> building -> review -> done/);
  assert.throws(() => cli("new", "feat", "--title", "Feature", "--summary", "Do it", "--status", "shaping"), /--user-said/);
  cli("new", "feat", "--title", "Feature", "--summary", "Do it", "--status", "shaping", "--user-said", "pode aceitar");
  cli("ask", "feat", "--question", "Which way?");
  assert.throws(() => cli("spec", "new", "feat", "--item", "feat"), /Unknown command "spec"/);
  assert.throws(() => cli("answer", "feat", "--decision", "This way"), /--user-said/);
  const answered = cli("answer", "feat", "--decision", "This way", "--user-said", "esse caminho").out;
  assert.match(answered, /stage shaping\)$/, "shaping captures leave the reminder in the brief");
  assert.match(cli("shape", "feat", "--text", "This way.").out, /^Design of feat written in \.kondo\/cards\/feat\/design\.md \(design_seq 2\)$/);
  assert.throws(() => cli("move", "feat", "ready"), /needs a Plan before ready \(\.kondo\/cards\/feat\/plan\.md\): kondo plan feat/);
  assert.throws(() => cli("plan", "feat"), /Usage: kondo plan/);
  assert.match(cli("plan", "feat", "--text", "## Goal\nShip.\n\n## Tests\n- [ ] works").out, /Plan of feat written in \.kondo\/cards\/feat\/plan\.md \(0 tasks, 1 tests, plan_seq 2\)/);
  assert.throws(() => cli("move", "feat", "ready"), /Plan needs a Goal and at least one task/);
  cli("plan", "feat", "--text", "## Goal\nShip.\n\n## Tasks\n- [ ] first\n- [ ] second\n\n## Tests\n- [ ] works");
  cli("move", "feat", "ready");
  assert.match(cli("move", "feat", "building").out, /by=agent via=cli/);
  assert.match(cli("step", "feat", "--doing", "1").out, /0\/2 tasks done · doing: first/);
  assert.match(fs.readFileSync(path.join(cardDir(dir, "feat"), "plan.md"), "utf8"), /^- \[\/\] first$/m);
  assert.match(cli("step", "feat", "--done", "1").out, /1\/2 tasks done$/);
  cli("step", "feat", "--skip", "2", "--why", "not needed");
  assert.throws(() => cli("test", "feat", "--pass", "1"), /--evidence "<command> → <result>"/);
  assert.throws(() => cli("test", "feat", "--pass", "1", "--evidence", "ran it"), /--evidence "<command> → <result>"/);
  assert.match(cli("test", "feat", "--pass", "1", "--evidence", "node --test -> 3 pass").out, /^feat: 1\/1 tests passed with evidence$/);
  assert.match(fs.readFileSync(path.join(cardDir(dir, "feat"), "plan.md"), "utf8"), /^- \[x\] works — evidence: node --test → 3 pass(?: @[0-9a-f]{7}\+?)?$/m, "the arrow is normalised");
  cli("set", "feat", "--next", "ship");
  cli("note", "feat", "--note", "looks fine");
  assert.match(cli("move", "feat", "review", "--ref", `commit:${sha}`).out, /building -> review/);
  const shown = cli("show", "feat").out;
  assert.match(shown, /Can move to: building, done, archived/);
  assert.match(shown, /Folder: \.kondo\/cards\/feat\/\nUp to date\nDesign: \.kondo\/cards\/feat\/design\.md \(design_seq 2 of seq 2\)\nPlan: \.kondo\/cards\/feat\/plan\.md \(plan_seq 2; 2\/2 tasks, 1\/1 tests\)/);
  assert.equal(JSON.parse(cli("status", "--json").out).needsYou.review[0].id, "feat");
  assert.throws(() => cli("move", "feat"), /target stage/);
  assert.throws(() => cli("show"), /needs an item id/);
  assert.throws(() => cli("frobnicate"), /Unknown command/);
  assert.throws(() => runCli(["status", "--repo", dir, "--title"]), /requires a value/);
});

test("server: live page, state, every mutation through core, and proof rules surface as 422", async () => {
  const { dir, sha } = seed();
  const { csrfToken, handle } = makeHandler(dir);
  const page = await call(handle, { url: "/" });
  assert.equal(page.status, 200);
  assert.ok(page.text.includes(csrfToken));
  assert.match(page.headers["content-security-policy"], /connect-src 'self'/);

  const mut = (method, url, body) => mutate(handle, csrfToken, method, url, body);
  assert.equal((await mut("POST", "/api/items", { id: "web", title: "Web", summary: "From UI", status: "shaping" })).status, 201);
  assert.equal((await mut("POST", "/api/items/web/ask", { question: "Mobile first?" })).status, 200);
  const conflict = await mut("POST", "/api/items/web/answer", { question: "1", expectedText: "Something else", decision: "Yes" });
  assert.equal(conflict.status, 409);
  assert.equal((await mut("POST", "/api/items/web/answer", { question: "1", expectedText: "Mobile first?", decision: "Yes" })).status, 200);
  planItem(dir, { id: "web", text: PLAN });
  const stale = await mut("POST", "/api/items/web/move", { to: "ready" });
  assert.equal(stale.status, 422, "the answer outdated nothing yet: there is no Design");
  assert.match(stale.json.error, /has no Design/);
  assert.equal((await mut("POST", "/api/items/web/shape", { text: "Mobile first." })).status, 200);
  assert.match((await mut("POST", "/api/items/web/move", { to: "ready" })).json.error, /Plan is older than its Design/);
  planItem(dir, { id: "web", text: PLAN });
  assert.equal((await mut("POST", "/api/items/web/shape", { mark: true })).status, 422, "--mark needs a note");
  { const r = await mut("POST", "/api/items/web/shape", { mark: true, note: "still holds" }); assert.equal(r.status, 200, JSON.stringify(r.json)); }
  assert.match(readItem(dir, "web").log.at(-1), /design marked by=user via=board — still holds$/);
  const answered = await mut("POST", "/api/items/web/move", { to: "ready" });
  assert.equal(answered.json.state.items.find((i) => i.id === "web").status, "ready");
  await mut("POST", "/api/items/web/move", { to: "building" });
  assert.equal((await mut("POST", "/api/items/web/step", { step: "1", doing: true })).status, 200);
  assert.deepEqual(readItem(dir, "web").steps[0], { text: "Build it", done: false, doing: true });
  await mut("POST", "/api/items/web/step", { step: "1", done: true });
  await mut("POST", "/api/items/web/step", { add: "Layout" });
  await mut("POST", "/api/items/web/step", { step: "2", done: true });
  assert.equal((await mut("POST", "/api/items/web/test", { test: "1" })).status, 422, "a pass needs evidence");
  assert.equal((await mut("POST", "/api/items/web/test", { evidence: "x → y" })).status, 400);
  const passed = await mut("POST", "/api/items/web/test", { test: "1", evidence: "opened on Android → layout ok" });
  assert.equal(passed.status, 200);
  const { head: evHead, dirty: evDirty, ...evidence } = passed.json.result.tests[0].evidence;
  assert.match(evHead, /^[0-9a-f]{7}$/, "the evidence records the commit it was taken on (1.4)");
  assert.equal(typeof evDirty, "boolean");
  assert.deepEqual([{ ...passed.json.result.tests[0], evidence }], [{ text: "It works", done: true, evidence: { command: "opened on Android", result: "layout ok" }, stale: null, kept: null }]);
  await mut("POST", "/api/items/web/test", { test: "1", undo: true });
  assert.equal(readPlan(dir, "web").tests[0].done, false);
  await mut("POST", "/api/items/web/test", { test: "1", evidence: "opened on Android → layout ok" });
  await mut("PATCH", "/api/items/web", { next: "Polish", blocked: "" });
  await mut("POST", "/api/items/web/note", { note: "Checked on Android" });
  const noRef = await mut("POST", "/api/items/web/move", { to: "review" });
  assert.equal(noRef.status, 422);
  assert.match(noRef.json.error, /needs --ref/);
  assert.equal((await mut("POST", "/api/items/web/move", { to: "review", ref: `commit:${sha}` })).status, 200);
  const item = readItem(dir, "web");
  assert.equal(item.status, "review");
  assert.deepEqual(item.progress, { done: 2, total: 2 });
  assert.equal(item.next, "", "delivering clears the next step of the build (f7 #5)");
  assert.equal(item.notes.length, 1);
  assert.equal((await mut("POST", "/api/items/web/evidence", { kind: "human" })).status, 404);
  assert.equal((await mut("POST", "/api/personas", { name: "x" })).status, 404);
  assert.equal((await call(handle, { url: "/api/assets/x.png" })).status, 404);
  const state = await call(handle, { url: "/api/state" });
  assert.deepEqual(state.json.state.needsYou.review, ["web"]);
});

test("server: token, Origin, Sec-Fetch-Site and Host guard every mutation", async () => {
  const { dir } = seed();
  const { csrfToken, handle } = makeHandler(dir);
  const body = { id: "sneaky", title: "Sneaky", summary: "No" };
  const exists = () => fs.existsSync(itemFile(dir, "sneaky"));
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items", body, { "x-kondo-token": undefined })).status, 403);
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items", body, { "x-kondo-token": "0".repeat(64) })).status, 403);
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items", body, { origin: "https://evil.example" })).status, 403);
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items", body, { "sec-fetch-site": "cross-site" })).status, 403);
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items", body, { host: "evil.example" })).status, 403);
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items", body, { "content-type": "text/plain" })).status, 415);
  assert.equal(exists(), false);
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items", body, { origin: `http://localhost:${TEST_PORT}`, host: `localhost:${TEST_PORT}` })).status, 201);
  assert.equal(exists(), true);
});

test("board: static snapshot is read-only with copyable commands; live mode has the forms and the fixed defects", () => {
  const { dir, sha } = seed();
  createItem(dir, { id: "q", title: "Pricing <b>", summary: "S", status: "shaping", body: "## Open Questions\n- [ ] Free?", userSaid: SAID });
  createItem(dir, { id: "iq", title: "Idea with a question", summary: "S" });
  addOpenQuestion(dir, { id: "iq", question: "Who is it for?", options: ["Students", "Teachers"] });
  makeBuilding(dir, "rev", { title: "Rev" });
  updateStep(dir, { id: "rev", add: "one" });
  updateStep(dir, { id: "rev", done: "1" });
  moveItem(dir, { id: "rev", to: "review", ref: `commit:${sha}`, note: "checked" });
  makeBuilding(dir, "b", { title: "Builder" });
  updateItemFields(dir, { id: "b", blocked: "API key" });
  const out = path.join(dir, ".kondo", ".cache", "board.html");
  generateBoardHtml(dir, { outPath: out });
  const html = fs.readFileSync(out, "utf8");
  assert.doesNotMatch(html, /https?:\/\/(?!127\.0\.0\.1)[a-z]/i, "no external URLs");
  assert.match(html, /function waffleLayout/, "the waffle allocation is inlined");
  assert.doesNotMatch(html, /^export /m);
  const { els, vmCtx } = runBoardScript(html);
  assert.match(els["mode-pill"].textContent, /kondo serve/);
  const board = els.view.innerHTML;
  for (const label of ["Shaping", "Ready", "Building", "Review", "Done"]) assert.match(board, new RegExp(`smark"></i>${label}<b`));
  assert.match(board, /Ideas 1/, "ideas live in the collapsed drawer");
  assert.match(board, /<b>Blocked<\/b> API key/);
  assert.match(board, /Pricing &lt;b&gt;/);
  assert.doesNotMatch(board, /Pricing <b>/);
  assert.match(board, /class="pwip/, "WIP bar on the column headers");
  assert.match(els.waffle.innerHTML, /<b>4<\/b><span>cards<\/span>/);
  vm.runInContext('openCard("rev");', vmCtx);
  const sheet = els.sheet.innerHTML;
  assert.match(sheet, /data-act="approve"/);
  assert.match(sheet, /Send back/);
  assert.doesNotMatch(sheet, /data-form=/);
  vm.runInContext('approve(BY["rev"]);', vmCtx);
  assert.match(els.mbody.innerHTML, /kondo move rev done --user-said &quot;&lt;what the user said&gt;&quot;/, "static commands carry the required args");
  vm.runInContext('requestMove(BY["q"], "idea");', vmCtx);
  assert.match(els.mbody.innerHTML, /kondo move q idea --note &quot;&lt;why&gt;&quot;/);
  vm.runInContext('openAccept("iq");', vmCtx);
  assert.match(els.mbody.innerHTML, /kondo move iq shaping --user-said/);

  const live = renderBoardHtml(buildUiPayload(dir), { interactive: true, csrfToken: "a".repeat(64) });
  const liveRun = runBoardScript(live, { fetch: async () => ({ ok: true, json: async () => ({ ok: true }) }) });
  const L = liveRun.els;
  assert.match(L["mode-pill"].textContent, /Live/);
  vm.runInContext('openCard("q");', liveRun.vmCtx);
  assert.match(L.sheet.innerHTML, /data-act="answer"/);
  vm.runInContext('openCard("iq");', liveRun.vmCtx);
  assert.match(L.sheet.innerHTML, /data-act="answer" data-i="0" data-v="Students"/, "suggested answers as chips");
  assert.doesNotMatch(L.sheet.innerHTML, /move to ready/i, "answering in an idea never offers ready");
  vm.runInContext('openDeliver(BY["b"]);', liveRun.vmCtx);
  assert.match(L.mbody.innerHTML, /name="ref" type="text" value=""/, "resubmission starts with an empty ref");
  assert.match(L.mbody.innerHTML, /name="noRef" data-act="noref"/);
  for (const [id, to] of [["b", "ready"], ["rev", "building"], ["q", "idea"]]) {
    L.mbody.innerHTML = "";
    vm.runInContext(`requestMove(BY["${id}"], "${to}");`, liveRun.vmCtx);
    assert.match(L.mbody.innerHTML, /data-form="reason"/, `${id} -> ${to} asks for a reason`);
  }
  vm.runInContext("openNew();", liveRun.vmCtx);
  assert.doesNotMatch(L.mbody.innerHTML, /value="ready"|value="shaping"/, "new cards start as ideas");
});

test("waffle: one square per card up to two rows, then a fixed capacity by largest remainder (min 1)", () => {
  const perRow = wafflePerRow(400);
  assert.equal(perRow, 25);
  const small = waffleLayout([3, 2, 0, 1, 0, 0, 0], 400);
  assert.equal(small.proportional, false);
  assert.deepEqual(small.squares, [3, 2, 0, 1, 0, 0, 0]);
  const exact = waffleLayout([20, 10, 5, 5, 5, 5, 0], 400);
  assert.equal(exact.proportional, false, "50 cards fill exactly two rows of 25");
  const big = waffleLayout([100, 50, 3, 0, 1, 40, 6], 400);
  assert.equal(big.proportional, true);
  assert.equal(big.capacity, 50);
  assert.equal(big.squares.reduce((a, b) => a + b, 0), 50, "the strip is always full");
  assert.equal(big.squares[3], 0, "an empty stage gets no square");
  assert.ok(big.squares[4] >= 1 && big.squares[2] >= 1, "a stage with one card still shows");
  assert.ok(big.squares[0] > big.squares[1] && big.squares[1] > big.squares[5]);
  assert.equal(big.ratioLabel, "4");
  const skew = apportion([1000, 1, 1, 1], 10);
  assert.deepEqual(skew, [7, 1, 1, 1]);
  assert.deepEqual(apportion([2, 1], 3), [2, 1]);
  assert.deepEqual(apportion([0, 0], 5), [0, 0]);
  assert.equal(waffleLayout([7, 8], 400).ratioLabel, "1");
  assert.equal(waffleLayout([60, 15], 400).ratioLabel, "1.5");
});

test("board payload: areas, questions with options, Design state, links, activity, brief, Plan outline, inbox, limits", () => {
  const { dir, sha } = seed();
  createArea(dir, { slug: "reading", name: "Reading", purpose: "How people read", why: "test", userSaid: SAID, color: "teal", shape: "circle" });
  createItem(dir, { id: "idea1", title: "Night mode", summary: "Dark theme", area: "reading" });
  addOpenQuestion(dir, { id: "idea1", question: "Which palette?", options: ["Warm", "Cold"] });
  createItem(dir, { id: "sh", title: "Open reading", summary: "No account", status: "shaping", userSaid: SAID, area: "reading" });
  captureMemory(dir, { id: "sh", type: "decision", text: "No login to read.", userSaid: SAID });
  planItem(dir, { id: "sh", text: "## Goal\nOpen.\n\n## Tasks\n- [x] Route\n- [/] Redirect\n- [x] ~~Migrate~~ — skipped: nobody\n\n## Tests\n- [ ] Chapter opens without login\n- [x] Old links redirect — evidence: curl -I /c/12 → 301\n- [x] Hand-ticked" });
  shapeItem(dir, { id: "sh", text: "Shape text. ^zzzz" });
  captureMemory(dir, { id: "sh", type: "decision", text: "Reading stays open.", userSaid: SAID });
  linkItems(dir, { id: "idea1", type: "related", other: "sh", why: "same subject" });
  makeBuilding(dir, "bb", { title: "Build" });
  focusItem(dir, { id: "idea1" });
  captureMemory(dir, { type: "watch", text: "Unfiled entry." });
  makeReview(dir, "rv", sha, { title: "Rev" });

  const p = buildUiPayload(dir);
  const by = Object.fromEntries(p.items.map((i) => [i.id, i]));
  assert.deepEqual(p.areas.map((a) => [a.slug, a.color, a.shape]), [["reading", "teal", "circle"]]);
  assert.match(by.idea1.questions[0].id, /^[a-z0-9]{4}$/);
  assert.deepEqual(by.idea1.questions.map(({ text, options }) => ({ text, options })), [{ text: "Which palette?", options: ["Warm", "Cold"] }]);
  assert.equal(by.sh.design.file, ".kondo/cards/sh/design.md");
  assert.equal(by.sh.design.text, "Shape text. ^zzzz");
  assert.ok(by.sh.issues.some((i) => i.code === "design_cites_struck" && /cites \^zzzz, which is not a memory line/.test(i.message)));
  assert.equal(by.sh.design.state.outdated, true, "a decision after the Design marks it outdated");
  assert.deepEqual([by.sh.seq, by.sh.design.state.design_seq, by.sh.design.state.changes], [3, 2, 1]);
  assert.deepEqual([by.sh.plan.seq, by.sh.plan.outdated, by.sh.plan.written], [0, true, true], "a Plan written before the Design is older than it");
  assert.match(by.sh.alert.text, /^1 decision not yet in the Design \(\^[a-z0-9]{4}\): consolidate once with kondo shape sh when the discussion ends; Plan \(older than the Design\) → kondo plan sh$/);
  assert.equal(by.sh.alert.ok, true);
  assert.deepEqual(by.idea1.design, { file: ".kondo/cards/idea1/design.md", size: { narrative: 0, mermaid: 0, outOfScope: 0, total: 0, threshold: 5000, over: 0, sections: [], warning: "" }, exists: false, text: "", state: null });
  assert.equal(by.sh.plan.exists, true);
  assert.equal(by.sh.plan.key, ".kondo/cards/sh/plan.md");
  assert.deepEqual(by.sh.plan.sections, ["Goal", "Approach", "Tasks", "Tests"]);
  assert.ok(by.sh.plan.bytes > 0);
  assert.deepEqual(by.sh.plan.tasks, { done: 2, skipped: 1, doing: 1, total: 3 });
  assert.equal(by.sh.plan.goal, "Open.", "the Goal travels as one line");
  assert.deepEqual(Object.keys(by.sh.design).sort(), ["exists", "file", "size", "state", "text"]);
  assert.ok(by.sh.design.size && typeof by.sh.design.size.total === "number");
  assert.deepEqual(Object.keys(by.sh.design.state).sort(), ["changedIn", "changes", "design_seq", "outdated", "seq", "since", "updated"], "no shaped_at/decisions/entries compatibility fields");
  assert.equal(by.sh.design.state.since.length, 1);
  assert.equal(p.lang, "en");
  assert.deepEqual(by.sh.plan.taskList, [
    { text: "Route", state: "done" },
    { text: "Redirect", state: "doing" },
    { text: "Migrate", state: "skipped", why: "nobody" },
  ]);
  assert.deepEqual(by.sh.plan.tests, [
    { text: "Chapter opens without login", done: false, state: "pending", evidence: null, stale: null, kept: null },
    { text: "Old links redirect", done: true, state: "passed", evidence: { command: "curl -I /c/12", result: "301" }, stale: null, kept: null },
    { text: "Hand-ticked", done: true, state: "unproven", evidence: null, stale: null, kept: null },
  ]);
  assert.deepEqual(by.sh.plan.issues.map((i) => i.code), ["test_without_evidence"]);
  assert.deepEqual(by.sh.progress, { done: 2, total: 3 }, "progress comes from the Plan's Tasks");
  assert.match(p.docs[".kondo/cards/sh/plan.md"], /^---\ncard: sh\n/);
  assert.equal(by.idea1.plan.exists, false);
  assert.ok(!("spec" in by.sh) && !("specs" in p) && !("shape" in by.sh));
  assert.equal(by.idea1.links.pending.length, 1, "an agent-proposed link stays pending");
  assert.equal(by.idea1.activity.kind, "focus");
  assert.match(by.sh.brief.text, /^\$ kondo brief sh --for spec\n/);
  assert.equal(by.bb.brief.for, "build");
  assert.equal(by.rv.brief.for, "review");
  assert.equal(by.idea1.brief, null);
  assert.ok(by.bb.backMoves.includes("ready") && by.bb.backMoves.includes("archived"));
  assert.ok(by.rv.allowedMoves.includes("done"));
  assert.equal(p.inbox.length, 1);
  assert.equal(p.limits.wip, 2);
  assert.equal(typeof p.limits.idea, "number");
  assert.equal(typeof p.limits.activeMinutes, "number");
  assert.ok(Array.isArray(p.check.warnings));
  assert.ok(!("body" in by.sh), "the raw body stays out of the page");
});

test("polish: ideas use one idle clock for the drawer and stale_idea; memory chips count only the card's own entries", () => {
  const { dir } = seed();
  createItem(dir, { id: "old-idea", title: "Old idea", summary: "S" });
  createItem(dir, { id: "fresh-idea", title: "Fresh idea", summary: "S" });
  const old = new Date(Date.now() - 40 * 864e5).toISOString();
  const file = itemFile(dir, "old-idea");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(/^(created_at|updated_at): .*$/gm, `$1: ${old.slice(0, 10)}`));
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-qm", "old"], { cwd: dir, env: { ...process.env, GIT_AUTHOR_DATE: old, GIT_COMMITTER_DATE: old } });
  const p = buildUiPayload(dir);
  const by = Object.fromEntries(p.items.map((i) => [i.id, i]));
  assert.equal(by["old-idea"].idle.days, 40);
  assert.equal(by["old-idea"].needsLook, true);
  assert.equal(by["fresh-idea"].needsLook, false);
  const stale = checkDrift(dir).warnings.filter((w) => w.code === "stale_idea").map((w) => w.item);
  assert.deepEqual(stale, ["old-idea"], "the board and kondo check agree");

  createItem(dir, { id: "mem", title: "Mem", summary: "S", status: "shaping", userSaid: SAID });
  createItem(dir, { id: "ctx", title: "Ctx", summary: "S", status: "shaping", userSaid: SAID });
  for (let i = 0; i < 3; i += 1) captureMemory(dir, { id: "ctx", type: "decision", text: `Context decision ${i}.`, userSaid: SAID });
  linkItems(dir, { id: "mem", type: "related", other: "ctx", why: "same subject", userSaid: SAID });
  for (let i = 0; i < 8; i += 1) captureMemory(dir, { id: "mem", type: i % 2 ? "watch" : "info", text: `Own entry ${i}.` });
  const run = runBoardScript(renderBoardHtml(buildUiPayload(dir)));
  vm.runInContext('openCard("mem");', run.vmCtx);
  const sheet = run.els.sheet.innerHTML;
  assert.match(sheet, /data-act="memf" data-v="" aria-pressed="true">All 8</);
  assert.match(sheet, />Watch 4</);
  assert.match(sheet, /Show 2 more/);
  assert.match(sheet, /Other cards · context only/);
});

test("board phase 6: Design rendered with Out of scope, Plan linked with Tasks and Tests, alerts, Copy prompt, gate hints", () => {
  const { dir } = seed();
  createItem(dir, { id: "sh", title: "Leitura aberta", summary: "Ler sem conta não pode perder o progresso", status: "shaping", userSaid: SAID });
  const dec = captureMemory(dir, { id: "sh", type: "decision", text: "Não exigir login para ler.", userSaid: SAID });
  const ref = dec.entry ? dec.entry.id : readItem(dir, "sh").memory.find((m) => m.type === "decision").id;
  shapeItem(dir, { id: "sh", text: `A leitura é aberta. ^${ref}\n\n\`\`\`mermaid\nflowchart LR\n  A[Leitor] --> B[Capítulo]\n\`\`\`\n\n## Out of scope\n- Sincronizar entre aparelhos` });
  captureMemory(dir, { id: "sh", type: "decision", text: "O progresso fica no aparelho.", userSaid: SAID });
  makeBuilding(dir, "bb", { title: "Build" });
  planItem(dir, { id: "bb", text: "## Goal\nShip it.\n\n## Tasks\n- [x] Route\n- [/] Redirect\n- [ ] Docs\n- [x] ~~Migrate~~ — skipped: nobody\n\n## Tests\n- [ ] Opens without login\n- [x] Redirects — evidence: curl -I /c/12 → 301" });
  makeBuilding(dir, "dc", { title: "Design changed" });
  shapeItem(dir, { id: "dc", text: "A new shape." });

  const p = buildUiPayload(dir);
  assert.equal(p.lang, "pt", "the project's words are Portuguese");
  const run = runBoardScript(renderBoardHtml(p));
  vm.runInContext('openCard("sh");', run.vmCtx);
  let sheet = run.els.sheet.innerHTML;
  assert.match(sheet, /<h3>Design<\/h3>/);
  assert.match(sheet, /class="oos"><h4>Out of scope<\/h4>/, "Out of scope is set apart");
  assert.match(sheet, /<svg[^>]*class="mdia|<figure>/, "Mermaid goes through the local renderer");
  assert.match(sheet, /<b>Design outdated<\/b> · 1 decision newer than this Design/);
  assert.match(sheet, /Atualize o Design do card sh com base nas decisões \^[a-z0-9]{4}; depois rode kondo brief sh\./, "Copy prompt in the project's language, with the ids newer than the Design");
  assert.match(sheet, /<h3>Ready when<\/h3><span class="">3 missing<\/span>/, "the exit checklist says what is missing for Ready");
  assert.doesNotMatch(sheet, /shaped|Taking shape|\bspec\b/i);
  vm.runInContext('openCard("bb");', run.vmCtx);
  sheet = run.els.sheet.innerHTML;
  assert.match(sheet, /\.kondo\/cards\/bb\/plan\.md/);
  assert.match(sheet, /<b>Goal<\/b> Ship it\./);
  assert.match(sheet, /class="tpill doing">doing</);
  assert.match(sheet, /<s>Migrate<\/s> <span class="sm">skipped: nobody<\/span>/);
  assert.match(sheet, /<code>curl -I \/c\/12 → 301<\/code>/, "evidence is expandable");
  assert.match(sheet, /Rode o test 1 do Plan do card bb e registre a evidência com kondo test bb --pass 1/, "missing evidence has its prompt (one test: singular)");
  assert.match(sheet, /<h3>Review when<\/h3><span class="">2 missing<\/span>/, "the exit checklist says what is missing for Review");
  assert.match(sheet, /Tasks closed <span class="exm">2 of 4<\/span> <span class="sm">· 2 still open/);
  assert.match(sheet, /Plan tests with evidence <span class="exm">1 of 2<\/span> <span class="sm">· 1 test without evidence/);
  assert.match(run.els.view.innerHTML, /2\/4 tasks/, "card badge: tasks closed (done + skipped)");
  assert.match(run.els.view.innerHTML, /1\/2 tests/);
  vm.runInContext('openCard("dc");', run.vmCtx);
  sheet = run.els.sheet.innerHTML;
  assert.match(sheet, /class="alertstrip"/);
  assert.match(sheet, /data-act="scope-deliver"/);
  assert.match(sheet, /data-act="supersede-open"/);
  assert.match(sheet, /kondo move dc archived --superseded-by &lt;new&gt; --user-said/);
  assert.match(sheet, /kondo move dc review --ref commit:&lt;sha&gt; --note &quot;&lt;what was checked&gt;&quot; --user-said/);
  assert.match(sheet, /Proponha um card de continuação/);
  assert.match(run.els.view.innerHTML, /class="abadge"[^>]*>Design changed</, "the card carries the alert badge");
});

test("status --by-area groups active cards by lane, Unsorted last; GET /api/recall searches memory", async () => {
  const { dir } = seed();
  createArea(dir, { slug: "reading", name: "Reading", purpose: "How people read", why: "test", userSaid: SAID, color: "teal", shape: "circle" });
  createItem(dir, { id: "a1", title: "In area", summary: "S", area: "reading" });
  createItem(dir, { id: "u1", title: "No area", summary: "S" });
  captureMemory(dir, { id: "a1", type: "watch", text: "Leitura sem conta perde o progresso." });
  const res = runCli(["status", "--by-area", "--repo", dir]);
  assert.equal(res.code, 0);
  assert.ok(res.out.indexOf("Reading (reading)") < res.out.indexOf("Unsorted"));
  assert.match(res.out, /\[idea\] a1: In area/);
  const { csrfToken, handle } = makeHandler(dir);
  const r = await call(handle, { url: "/api/recall?q=leitura", headers: { "x-kondo-token": csrfToken } });
  assert.equal(r.status, 200);
  assert.equal(r.json.result.groups[0].id, "a1");
  const bad = await call(handle, { url: "/api/recall?q=x&type=nope", headers: { "x-kondo-token": csrfToken } });
  assert.equal(bad.status, 400);
});

test("startServer binds 127.0.0.1 and round-trips over real HTTP", async (t) => {
  const { dir } = seed();
  await assert.rejects(startServer(dir, { host: "0.0.0.0" }), /only binds to 127\.0\.0\.1/);
  let srv;
  try {
    srv = await startServer(dir, { port: 0 });
  } catch (err) {
    if (err && (err.code === "EPERM" || err.code === "EACCES")) return t.skip(`port binding not permitted (${err.code})`);
    throw err;
  }
  try {
    assert.equal(srv.server.address().address, "127.0.0.1");
    const body = JSON.stringify({ id: "via-http", title: "Via HTTP", summary: "Real socket" });
    const headers = { "Content-Type": "application/json" };
    assert.equal((await fetch(`${srv.url}api/items`, { method: "POST", headers, body })).status, 403);
    assert.equal((await fetch(`${srv.url}api/items`, { method: "POST", headers: { ...headers, "X-Kondo-Token": srv.csrfToken }, body })).status, 201);
    assert.equal(readItem(dir, "via-http").title, "Via HTTP");
  } finally {
    await srv.close();
  }
});

test("changes: board edits are tracked apart from CLI edits and can be acknowledged", async () => {
  const { dir } = seed();
  createItem(dir, { id: "a", title: "A", summary: "S", status: "shaping", body: "## Open Questions\n- [ ] Q?", userSaid: SAID });
  const { csrfToken, handle } = makeHandler(dir);
  await mutate(handle, csrfToken, "POST", "/api/items/a/answer", { question: "1", decision: "Yes" });
  assert.equal(getStatus(dir).unreadUiChanges, 1);
  assert.match(runCli(["status", "--repo", dir]).out, /Unread board updates: 1/);
  const res = readChanges(dir, { source: "ui", ack: true });
  assert.equal(res.events[0].action, "answer");
  assert.equal(getStatus(dir).unreadUiChanges, 0);
});

test("size and outline: long notes are refused, the Plan follows its outline, cards keep their four sections", () => {
  const { dir } = seed();
  createItem(dir, { id: "big", title: "Big", summary: "S", status: "shaping", userSaid: SAID });
  assert.throws(() => addNote(dir, { id: "big", note: "x".repeat(LIMITS.note + 1) }), /limit 400.*\.kondo\/refs/);
  assert.throws(() => addOpenQuestion(dir, { id: "big", question: "q".repeat(LIMITS.question + 1) }), /limit 300/);
  addOpenQuestion(dir, { id: "big", question: "Short?" });
  assert.throws(() => answerOpenQuestion(dir, { id: "big", decision: "d".repeat(LIMITS.decision + 1), userSaid: SAID }), /limit 500/);
  assert.match(shapeItem(dir, { id: "big", text: "d".repeat(LIMITS.design + 1) }).size.warning, /Counted 5001 \/ 5000 \(1 over\)/);
  shapeItem(dir, { id: "big", text: "Short again" });

  planItem(dir, { id: "big", text: "Only a goal." });
  const fresh = readPlan(dir, "big").text;
  assert.deepEqual(fresh.match(/^## .+$/gm), ["## Goal", "## Approach", "## Tasks", "## Tests"]);
  assert.deepEqual(planShapeIssues(fresh), []);
  assert.equal(checkDrift(dir).warnings.length, 0);

  const diary = ["## Goal", "x", "## Tasks", "- [ ] y", ...Array.from({ length: 12 }, (_, i) => `## Round ${i + 1} (2026-11-2${i % 9})\nnotes`)].join("\n");
  fs.writeFileSync(path.join(cardDir(dir, "big"), "plan.md"), diary);
  const codes = planShapeIssues(diary).map((i) => i.code);
  assert.deepEqual(codes, ["plan_too_many_sections", "plan_outline"]);
  assert.deepEqual(planShapeIssues(Array(LIMITS.planLines + 5).fill("line").join("\n")).map((i) => i.code), ["plan_too_long"]);
  assert.ok(checkDrift(dir).warnings.some((w) => w.code === "plan_outline" && /cards\/big\/plan\.md: .*Round 1/.test(w.message)));

  const item = itemFile(dir, "big");
  fs.appendFileSync(item, `\n## Problem\nlong story\n\n## Steps\n- [ ] a\n\n${"z".repeat(LIMITS.context)}\n`);
  const warn = checkDrift(dir).warnings.filter((w) => w.code === "item_custom_sections");
  assert.match(warn[0].message, /\(Problem; Steps\): move them to \.kondo\/cards\/big\/design\.md or \.kondo\/cards\/big\/plan\.md/, "## Steps is no longer a card section");
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "context_too_long"), "text under a custom section is not context");
  fs.writeFileSync(item, fs.readFileSync(item, "utf8").replace("---\n\n", `---\n\n${"c".repeat(LIMITS.context + 10)}\n\n`));
  assert.ok(checkDrift(dir).warnings.some((w) => w.code === "context_too_long"));
  assert.equal(readItem(dir, "big").steps.length, 1, "the card's own ## Steps is not read; the Plan's Tasks are");
});

// --- kondo 2.0, phase 1: rules -----------------------------------------------------------------

const codesOf = (list, id) => list.filter((w) => w.item === id).map((w) => w.code);

test("gate idea -> shaping: needs the user's acceptance and a one-line problem; no stage skipping", () => {
  const { dir } = seed();
  createItem(dir, { id: "idea1", title: "Idea", summary: "Readers lose their place" });
  assert.throws(() => moveItem(dir, { id: "idea1", to: "ready" }), /Cannot move .* from idea to ready/);
  assert.throws(() => moveItem(dir, { id: "idea1", to: "building" }), /Cannot move .* from idea to building/);
  assert.throws(() => moveItem(dir, { id: "idea1", to: "shaping" }), /user's decision.*--user-said/);
  assert.throws(() => moveItem(dir, { id: "idea1", to: "shaping", userSaid: "   " }), /cannot be empty/);
  assert.throws(() => moveItem(dir, { id: "idea1", to: "shaping", userSaid: "x".repeat(501) }), /limit 500/);
  const res = moveItem(dir, { id: "idea1", to: "shaping", userSaid: "boa, \"aceita\" essa" });
  assert.equal(res.by, "user");
  const line = readItem(dir, "idea1").log.at(-1);
  assert.match(line, /idea -> shaping by=user via=chat "boa, \\"aceita\\" essa"$/);
  assert.deepEqual(parseLogLine(line), { date: line.slice(0, 10), from: "idea", to: "shaping", by: "user", via: "chat", quote: 'boa, "aceita" essa', force: false, note: "" });
  assert.throws(() => moveItem(dir, { id: "idea1", to: "building" }), /from shaping to building/);

  writeCard(dir, "blank", "---\nid: blank\ntitle: Blank\nsummary:\nstatus: idea\n---\n");
  assert.throws(() => moveItem(dir, { id: "blank", to: "shaping", userSaid: SAID }), /problem in one line/);
  assert.equal(evaluateTransition(dir, readItem(dir, "blank"), "shaping", { actor: { by: "user", via: "board" } }).problems.length, 1);

  // Creating past idea walks the same gates.
  assert.throws(() => createItem(dir, { id: "c1", title: "C", summary: "S", status: "shaping" }), /--user-said/);
  const c2 = () => createItem(dir, { id: "c2", title: "C", summary: "S", status: "ready", userSaid: SAID });
  assert.throws(c2, /has no Design.*needs a Plan before ready/, "a new card has no Design nor Plan: it cannot start as ready");
  assert.equal(fs.existsSync(cardDir(dir, "c2")), false, "a refused creation writes nothing");
  const c3 = createItem(dir, { id: "c3", title: "C", summary: "S", status: "shaping", userSaid: SAID }).item;
  assert.deepEqual(c3.log.map((l) => parseLogLine(l).to), ["idea", "shaping"]);
});

test("gate shaping -> ready: no open questions, the Design up to date, a Plan with a Goal and a task, not older than the Design", () => {
  const { dir } = seed();
  createItem(dir, { id: "s", title: "S", summary: "S", status: "shaping", userSaid: SAID, body: "## Open Questions\n- [ ] Which?" });
  const problems = evaluateTransition(dir, readItem(dir, "s"), "ready").problems.join(" ");
  assert.match(problems, /1 open question/);
  assert.match(problems, /"s" has no Design: run kondo shape s --text/);
  assert.match(problems, /needs a Plan before ready \(\.kondo\/cards\/s\/plan\.md\): kondo plan s --text/);
  shapeItem(dir, { id: "s", text: "First take." });
  answerOpenQuestion(dir, { id: "s", decision: "This", userSaid: "this one" });
  assert.equal(readItem(dir, "s").seq, 2, "the answer took the card's next seq (the Design took the first)");
  planItem(dir, { id: "s", text: PLAN });
  assert.throws(() => moveItem(dir, { id: "s", to: "ready" }), /Design is outdated \(1 change\(s\) since it was written: \^[a-z0-9]{4}\): update it with kondo shape s/);
  shapeItem(dir, { id: "s", text: "This." });
  assert.throws(() => moveItem(dir, { id: "s", to: "ready" }), /Plan is older than its Design \(plan_seq 1 < design_seq 3\)/);
  planItem(dir, { id: "s", text: "## Goal\nShip.\n\n## Tests\n- [ ] ok" });
  assert.throws(() => moveItem(dir, { id: "s", to: "ready" }), /Plan needs a Goal and at least one task/);
  planItem(dir, { id: "s", text: "## Tasks\n- [ ] do\n\n## Tests\n- [ ] ok" });
  assert.throws(() => moveItem(dir, { id: "s", to: "ready" }), /Plan needs a Goal/);
  fs.rmSync(path.join(cardDir(dir, "s"), "plan.md"));
  assert.throws(() => moveItem(dir, { id: "s", to: "ready" }), /needs a Plan before ready/, "the file existing is the link");
  planItem(dir, { id: "s", text: PLAN });
  assert.equal(moveItem(dir, { id: "s", to: "ready" }).to, "ready");
  assert.match(readItem(dir, "s").log.at(-1), /shaping -> ready by=agent via=cli$/);
  // A decision that does not change the Design keeps it up to date.
  createItem(dir, { id: "n", title: "N", summary: "S", status: "shaping", userSaid: SAID });
  shapeItem(dir, { id: "n", text: "Shape." });
  planItem(dir, { id: "n", text: PLAN });
  captureMemory(dir, { id: "n", type: "decision", text: "Button says Read", noDesignChange: "wording only", userSaid: "pode ser" });
  assert.equal(shapeOutdated(dir, readItem(dir, "n")), false);
  assert.equal(moveItem(dir, { id: "n", to: "ready" }).to, "ready");
  // answer --move ready goes through the same gate: the answer itself outdates the Design.
  createItem(dir, { id: "t", title: "T", summary: "S", status: "shaping", userSaid: SAID, body: "## Open Questions\n- [ ] Q?" });
  shapeItem(dir, { id: "t", text: "Shape." });
  planItem(dir, { id: "t", text: PLAN });
  assert.throws(() => answerOpenQuestion(dir, { id: "t", decision: "Yes", moveTo: "ready", userSaid: SAID }), /Design is outdated/);
  assert.equal(readItem(dir, "t").openQuestions.length, 1, "a refused move writes nothing");
  assert.equal(answerOpenQuestion(dir, { id: "t", decision: "Yes", moveTo: "ready", noDesignChange: "already in the Design", userSaid: SAID }).status, "ready");
  assert.match(readItem(dir, "t").decisions[0], /Yes\. — no design change: already in the Design\. — q: \^[a-z0-9]{4} \(user, chat "ok, pode seguir"\) \^[a-z0-9]{4} #s2$/);
});

test("gate ready -> building: the Plan up to date, with at least one task and one test", () => {
  const { dir } = seed();
  makeReady(dir, "p");
  planItem(dir, { id: "p", text: "## Goal\nShip.\n\n## Tasks\n- [ ] do" });
  assert.throws(() => moveItem(dir, { id: "p", to: "building" }), /needs at least one task and one test before building \(1 task\(s\), 0 test\(s\)\)/);
  planItem(dir, { id: "p", text: PLAN });
  // A Design stamped later than the Plan (here --mark after a decision): the Plan is redone first.
  captureMemory(dir, { id: "p", type: "decision", text: "Also on mobile", userSaid: SAID });
  shapeItem(dir, { id: "p", mark: true, note: "mobile was already covered" });
  assert.equal(readItem(dir, "p").status, "ready", "--mark does not send the card back");
  assert.throws(() => moveItem(dir, { id: "p", to: "building" }), /Plan is older than its Design \(plan_seq 1 < design_seq 2\)/);
  planItem(dir, { id: "p", text: PLAN });
  assert.equal(moveItem(dir, { id: "p", to: "building" }).to, "building");
});

test("gate ready -> building: WIP limit from .kondo/config, or --force --why logged", () => {
  const { dir } = seed();
  fs.writeFileSync(path.join(dir, ".kondo", "config"), "# limits\nwip.building: 1\nwip.review: 1 # one at a time\n");
  assert.deepEqual(readConfig(dir).wip, { building: 1, review: 1 });
  makeReady(dir, "a");
  makeReady(dir, "b");
  moveItem(dir, { id: "a", to: "building" });
  assert.throws(() => moveItem(dir, { id: "b", to: "building" }), /WIP is full: 1\/1 building \(a\).*--force --why/);
  assert.throws(() => moveItem(dir, { id: "b", to: "building", force: true }), /--force needs --why/);
  assert.throws(() => moveItem(dir, { id: "b", to: "building", wipOverride: 2 }), /WIP is full/, "--wip never loosens the gate");
  assert.throws(() => runCli(["move", "b", "building", "--wip", "5", "--repo", dir]), /WIP is full/);
  const forced = moveItem(dir, { id: "b", to: "building", force: true, why: "hotfix for launch" });
  assert.equal(forced.forced, true);
  assert.match(readItem(dir, "b").log.at(-1), /ready -> building by=agent via=cli force — WIP override: hotfix for launch$/);
  assert.equal(parseLogLine(readItem(dir, "b").log.at(-1)).force, true);
  // the CLI
  makeReady(dir, "c");
  assert.throws(() => runCli(["move", "c", "building", "--repo", dir]), /WIP is full/);
  assert.match(runCli(["move", "c", "building", "--force", "--why", "demo", "--repo", dir]).out, /by=agent via=cli force/);
});

test("gate building -> review: delivery, a verification note, every task closed, every test with evidence, Design and Plan up to date", () => {
  const { dir, sha } = seed();
  makeBuilding(dir, "r");
  updateStep(dir, { id: "r", add: "Route by slug" });
  updateStep(dir, { id: "r", add: "Migrate progress" });
  updateStep(dir, { id: "r", done: "1" });
  const problems = evaluateTransition(dir, readItem(dir, "r"), "review", { ref: `commit:${sha}` }).problems.join(" ");
  assert.match(problems, /note on what was checked/);
  assert.match(problems, /1 task\(s\) still open \(Migrate progress\).*--skip/);
  assert.throws(() => updateStep(dir, { id: "r", skip: "2" }), /needs --why/);
  const skipped = updateStep(dir, { id: "r", skip: "2", why: "nobody has saved progress yet" });
  assert.deepEqual(skipped.steps[1], { text: "Migrate progress", done: true, skipped: true, why: "nobody has saved progress yet" });
  assert.deepEqual(skipped.progress, { done: 2, total: 2 });
  assert.match(readPlan(dir, "r").text, /## Tasks\n- \[x\] Route by slug\n- \[x\] ~~Migrate progress~~ — skipped: nobody has saved progress yet\n/);
  assert.doesNotMatch(fs.readFileSync(itemFile(dir, "r"), "utf8"), /Steps|Route by slug/, "the card has no ## Steps");
  updateStep(dir, { id: "r", undo: "Migrate" });
  assert.deepEqual(readItem(dir, "r").steps[1], { text: "Migrate progress", done: false });
  updateStep(dir, { id: "r", doing: "Migrate" });
  assert.deepEqual(readItem(dir, "r").steps[1], { text: "Migrate progress", done: false, doing: true });
  assert.match(evaluateTransition(dir, readItem(dir, "r"), "review", { ref: `commit:${sha}` }).problems.join(" "), /1 task\(s\) still open/, "doing is not done");
  runCli(["step", "r", "--skip", "2", "--why", "not needed", "--repo", dir]);
  // Tests: a pending one, and one ticked by hand without evidence, both block.
  const planFile = path.join(cardDir(dir, "r"), "plan.md");
  fs.writeFileSync(planFile, fs.readFileSync(planFile, "utf8").replace(/## Tests\n/, "## Tests\n- [ ] Old links work\n- [x] Saved by hand\n"));
  assert.match(evaluateTransition(dir, readItem(dir, "r"), "review", { ref: `commit:${sha}` }).problems.join(" "), /2 test\(s\) without evidence \(Old links work; Saved by hand\): kondo test r --pass <n> --evidence/);
  updateTest(dir, { id: "r", pass: "Old links", evidence: "curl -I /c/12 → 301" });
  updateTest(dir, { id: "r", pass: "Saved by hand", evidence: "npm test -> ok" });
  // A decision while building outdates the Design: review waits for it.
  captureMemory(dir, { id: "r", type: "decision", text: "Keep the old URLs too", userSaid: SAID });
  assert.match(evaluateTransition(dir, readItem(dir, "r"), "review", { ref: `commit:${sha}` }).problems.join(" "), /Design is outdated/);
  shapeItem(dir, { id: "r", mark: true, note: "old URLs were in the Design", userSaid: SAID }); // in building it is the user's call (f7 #1)
  assert.throws(() => moveItem(dir, { id: "r", to: "review", ref: `commit:${sha}` }), /note on what was checked/);
  addNote(dir, { id: "r", note: "Ran the suite, all green" });
  assert.throws(() => moveItem(dir, { id: "r", to: "review", ref: `commit:${sha}` }), /Plan is older than its Design/);
  planItem(dir, { id: "r", text: readPlan(dir, "r").text }); // passed back whole: same tasks and tests, stamped again
  const moved = moveItem(dir, { id: "r", to: "review", ref: `commit:${sha}` });
  assert.equal(moved.to, "review", "a note written while building counts as the verification note");
});

test("gate review -> done: the user's approval; --user-said in the CLI, by=user via=board on the board", async () => {
  const { dir, sha } = seed();
  makeReview(dir, "d", sha);
  assert.throws(() => moveItem(dir, { id: "d", to: "done" }), /user's decision.*--user-said/);
  assert.throws(() => runCli(["move", "d", "done", "--repo", dir]), /--user-said/);
  assert.equal(readItem(dir, "d").status, "review");
  assert.match(runCli(["move", "d", "done", "--user-said", "ok, aprovado", "--repo", dir]).out, /by=user via=chat/);
  const entry = parseLogLine(readItem(dir, "d").log.at(-1));
  assert.deepEqual([entry.from, entry.to, entry.by, entry.via, entry.quote], ["review", "done", "user", "chat", "ok, aprovado"]);

  makeReview(dir, "e", sha);
  createItem(dir, { id: "f", title: "F", summary: "S" });
  createItem(dir, { id: "g", title: "G", summary: "S", status: "shaping", userSaid: SAID, body: "## Open Questions\n- [ ] Q?" });
  const { csrfToken, handle } = makeHandler(dir);
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items/e/move", { to: "done" })).status, 200);
  assert.match(readItem(dir, "e").log.at(-1), /review -> done by=user via=board$/);
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items/f/move", { to: "shaping" })).status, 200);
  assert.match(readItem(dir, "f").log.at(-1), /idea -> shaping by=user via=board$/);
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items/g/answer", { question: "1", decision: "Yes" })).status, 200);
  assert.match(readItem(dir, "g").decisions[0], /\[decision\] Yes\. — q: \^[a-z0-9]{4} \(user, board\) \^[a-z0-9]{4} #s1$/);
  const refused = await mutate(handle, csrfToken, "POST", "/api/items/g/move", { to: "ready" });
  assert.equal(refused.status, 422);
  assert.match(refused.json.error, /needs a Plan/);
  createItem(dir, { id: "h", title: "H", summary: "S", status: "shaping", userSaid: SAID, body: "## Open Questions\n- [ ] Free?" });
  runCli(["answer", "h", "--decision", "Yes", "--user-said", "sim, grátis", "--repo", dir]);
  assert.match(readItem(dir, "h").decisions[0], /\[decision\] Yes\. — q: \^[a-z0-9]{4} \(user, chat "sim, grátis"\) \^[a-z0-9]{4} #s1$/);
});

test("age in stage: from the last Log transition into the stage; editing does not reset it; unknown without Log", () => {
  const { dir } = seed();
  const d = (iso) => new Date(`${iso}T12:00:00`);
  createItem(dir, { id: "a", title: "A", summary: "S", status: "shaping", userSaid: SAID, now: d("2026-12-01") });
  shapeItem(dir, { id: "a", text: "A.", now: d("2026-12-02") });
  planItem(dir, { id: "a", text: PLAN, now: d("2026-12-02") });
  moveItem(dir, { id: "a", to: "ready", now: d("2026-12-02") });
  moveItem(dir, { id: "a", to: "building", now: d("2026-12-03") });
  updateItemFields(dir, { id: "a", next: "go", now: d("2026-12-09") });
  assert.equal(readItem(dir, "a").stageSince, "2026-12-03");
  const st = getStatus(dir, { now: d("2026-12-10") });
  assert.deepEqual(st.building[0].ageInStage, { since: "2026-12-03", days: 7 });
  assert.deepEqual(getItemDetail(dir, "a", { now: d("2026-12-10") }).item.ageInStage, { since: "2026-12-03", days: 7 });
  createItem(dir, { id: "fresh", title: "F", summary: "S", now: d("2026-12-05") });
  assert.equal(readItem(dir, "fresh").stageSince, "2026-12-05", "an idea that never moved is an idea since created_at");

  writeCard(dir, "nolog", "---\nid: nolog\ntitle: L\nsummary: S\nstatus: building\nnext: x\nupdated_at: 2026-11-01\n---\n");
  const detail = JSON.parse(runCli(["show", "nolog", "--json", "--repo", dir]).out);
  assert.deepEqual(detail.item.ageInStage, { since: null, days: null });
  assert.match(runCli(["show", "nolog", "--repo", dir]).out, /since: unknown/);
  assert.match(runCli(["status", "--repo", dir]).out, /nolog: L — next: x \(age unknown\)/);
  const json = JSON.parse(runCli(["status", "--json", "--repo", dir]).out);
  assert.ok(json.building.every((i) => "ageInStage" in i));
});

test("areas: .kondo/areas.md, new needs --why, unique color+shape, retire, Unsorted", () => {
  const { dir } = seed();
  const cli = (...args) => runCli([...args, "--repo", dir]);
  assert.throws(() => createArea(dir, { slug: "reading", name: "Reading", purpose: "How people read", userSaid: SAID }), /--why/);
  assert.throws(() => cli("area", "new", "reading", "--name", "Reading", "--purpose", "How people read", "--user-said", "sim"), /--why/);
  assert.throws(() => cli("area", "new", "reading", "--name", "Reading", "--purpose", "How people read", "--why", "w"), /user's decision.*--user-said/);
  cli("area", "new", "reading", "--name", "Reading", "--purpose", "How people read chapters", "--why", "three reading items did not fit", "--user-said", "cria leitura");
  const second = createArea(dir, { slug: "billing", name: "Billing", purpose: "Plans and payments", why: "pricing items", userSaid: SAID });
  assert.notEqual(second.area.color, "teal");
  assert.notEqual(second.area.shape, "circle");
  assert.throws(() => createArea(dir, { slug: "dup", name: "D", purpose: "P", color: "teal", shape: "circle", why: "w", userSaid: SAID }), /already used by area "reading"/);
  assert.throws(() => createArea(dir, { slug: "reading", name: "R", purpose: "P", why: "w", userSaid: SAID }), /already exists/);
  assert.throws(() => createArea(dir, { slug: "x", name: "A|B", purpose: "P", why: "w", userSaid: SAID }), /cannot contain "\|"/);
  assert.throws(() => createArea(dir, { slug: "x", name: "X", purpose: "P", shape: "blob", why: "w", userSaid: SAID }), /Invalid --shape/);
  const text = fs.readFileSync(path.join(dir, ".kondo", "areas.md"), "utf8");
  assert.match(text, /^- reading \| Reading \| How people read chapters \| teal \| circle$/m);
  assert.match(text, /^## Log\n- \d{4}-\d{2}-\d{2}: new reading by=user via=chat "cria leitura" — three reading items did not fit$/m);
  assert.equal(readAreas(dir).log[0].why, "three reading items did not fit");
  assert.equal(readAreas(dir).areas.length, 2);

  createItem(dir, { id: "r1", title: "R1", summary: "S", area: "reading" });
  createItem(dir, { id: "loose", title: "Loose", summary: "S" });
  assert.throws(() => updateItemFields(dir, { id: "loose", area: "nope" }), /Unknown area "nope"/);
  assert.match(fs.readFileSync(itemFile(dir, "r1"), "utf8"), /^milestone:\narea: reading\ndelivery:/m);
  assert.doesNotMatch(fs.readFileSync(itemFile(dir, "loose"), "utf8"), /area:/, "no area key is written when unset");
  const list = listAreas(dir);
  assert.deepEqual(list.areas.map((a) => [a.slug, a.activeItems]), [["reading", 1], ["billing", 0]]);
  assert.equal(list.unsorted, 1);
  assert.match(cli("area", "list").out, /reading: Reading — How people read chapters \[teal circle\] 1 active[\s\S]*Unsorted: 1 active/);

  assert.throws(() => retireArea(dir, { slug: "reading", why: "merged", userSaid: SAID }), /still has 1 active item\(s\) \(r1\)/);
  assert.throws(() => cli("area", "retire", "billing", "--user-said", "pode"), /--why/);
  assert.throws(() => cli("area", "retire", "billing", "--why", "merged"), /--user-said/);
  cli("area", "retire", "billing", "--why", "merged into reading", "--user-said", "pode aposentar");
  assert.equal(readAreas(dir).areas.find((a) => a.slug === "billing").retired, true);
  assert.throws(() => updateItemFields(dir, { id: "loose", area: "billing" }), /retired/);
  cli("set", "loose", "--area", "reading");
  assert.equal(readItem(dir, "loose").area, "reading");
  // a retired area's color/shape can be reused
  createArea(dir, { slug: "again", name: "Again", purpose: "P", color: second.area.color, shape: second.area.shape, why: "w", userSaid: SAID });
});

test("WIP: defaults building 2 / review 3, .kondo/config overrides, --wip overrides building", () => {
  const { dir, sha } = seed();
  assert.deepEqual(readConfig(dir).wip, { building: 2, review: 3 });
  for (const id of ["a", "b", "c"]) makeBuilding(dir, id);
  let warn = checkDrift(dir).warnings.filter((w) => w.code === "wip_over");
  assert.equal(warn.length, 1);
  assert.match(warn[0].message, /3 items in building \(limit 2\)/);
  assert.equal(checkDrift(dir, { wipOverride: 3 }).warnings.filter((w) => w.code === "wip_over").length, 0);
  assert.doesNotMatch(runCli(["check", "--wip", "3", "--repo", dir]).out, /wip_over/);
  fs.writeFileSync(path.join(dir, ".kondo", "config"), "wip.building: 5\nwip_review: 1\n");
  assert.equal(checkDrift(dir).warnings.filter((w) => w.code === "wip_over").length, 0);
  for (const id of ["a", "b"]) moveItem(dir, { id, to: "review", ref: `commit:${sha}`, note: "ok" });
  assert.match(checkDrift(dir).warnings.find((w) => w.code === "wip_over").message, /2 items in review \(limit 1\)/);
  const st = getStatus(dir);
  assert.deepEqual(st.wip, { scope: "project", building: { count: 1, limit: 5 }, review: { count: 2, limit: 1 } });
  assert.match(runCli(["status", "--repo", dir]).out, /WIP building 1\/5 · review 2\/1/);
});

test("check: new drift warnings (stale review/idea, questions in review, ready without plan, steps stale, no area, area idle)", () => {
  const { dir, sha } = seed();
  const far = new Date("2099-01-01");
  makeReview(dir, "rev", sha);
  addOpenQuestion(dir, { id: "rev", question: "Mobile too?" });
  createItem(dir, { id: "idea1", title: "I", summary: "S" });
  makeBuilding(dir, "bld");
  updateItemFields(dir, { id: "bld", next: "x" });
  writeCard(dir, "rdy", "---\nid: rdy\ntitle: R\nsummary: S\nstatus: ready\nrank: 1\n---\n");

  let res = checkDrift(dir);
  assert.deepEqual(codesOf(res.warnings, "rev"), ["review_with_questions"]);
  assert.deepEqual(codesOf(res.warnings, "rdy"), ["ready_without_plan"]);
  assert.match(res.warnings.find((w) => w.item === "rdy").message, /kondo plan rdy --text "\.\.\." writes \.kondo\/cards\/rdy\/plan\.md/);
  assert.deepEqual(codesOf(res.warnings, "idea1"), []);
  assert.deepEqual(codesOf(res.warnings, "bld"), []);
  assert.ok(!res.warnings.some((w) => w.code === "no_area"), "no_area only once the project defines areas");

  res = checkDrift(dir, { now: far });
  assert.ok(codesOf(res.warnings, "rev").includes("stale_review"));
  assert.ok(codesOf(res.warnings, "idea1").includes("stale_idea"));
  assert.ok(codesOf(res.warnings, "bld").includes("steps_stale"));

  // a step marked recently keeps steps_stale away
  const soon = new Date(Date.now() + 2 * 86400000);
  updateStep(dir, { id: "bld", add: "one" });
  assert.ok(!codesOf(checkDrift(dir, { now: soon }).warnings, "bld").includes("steps_stale"));
  assert.ok(codesOf(checkDrift(dir, { now: new Date(Date.now() + 5 * 86400000) }).warnings, "bld").includes("steps_stale"));

  createArea(dir, { slug: "core", name: "Core", purpose: "P", why: "w", userSaid: SAID });
  createArea(dir, { slug: "empty", name: "Empty", purpose: "P", why: "w", userSaid: SAID });
  updateItemFields(dir, { id: "bld", area: "core" });
  res = checkDrift(dir);
  assert.ok(codesOf(res.warnings, "rev").includes("no_area"));
  assert.ok(!codesOf(res.warnings, "bld").includes("no_area"));
  assert.ok(!codesOf(res.warnings, "idea1").includes("no_area"), "ideas may stay unsorted");
  assert.ok(!res.warnings.some((w) => w.code === "area_idle"));
  const idle = checkDrift(dir, { now: far }).warnings.filter((w) => w.code === "area_idle");
  assert.equal(idle.length, 1);
  assert.match(idle[0].message, /area "empty"/);
});

test("check: done_without_approval and edited_outside_cli (vs git HEAD)", () => {
  const { dir, sha } = seed();
  makeReview(dir, "ok", sha);
  moveItem(dir, { id: "ok", to: "done", userSaid: "aprovado" });
  makeReview(dir, "sneak", sha);
  fs.appendFileSync(itemFile(dir, "sneak"), `- 2026-12-12: review -> done by=agent via=cli\n`);
  fs.writeFileSync(itemFile(dir, "sneak"), fs.readFileSync(itemFile(dir, "sneak"), "utf8").replace("status: review", "status: done"));
  writeCard(dir, "unattr", "---\nid: unattr\ntitle: L\nsummary: S\nstatus: done\ndelivery: PR#1\n---\n\n## Log\n- 2026-10-20: review -> done — checked\n");
  let res = checkDrift(dir);
  // The Log lines appended by hand are also caught by the write witness (f7 #2).
  assert.deepEqual(codesOf(res.warnings, "sneak"), ["done_without_approval", "edited_outside_cli"]);
  assert.deepEqual(codesOf(res.warnings, "ok"), []);
  assert.deepEqual(codesOf(res.warnings, "unattr"), ["done_without_approval", "edited_outside_cli"], "no legacy exemption: an unattributed approval is not the user's");

  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "ledger"], { cwd: dir, stdio: "ignore" });
  makeBuilding(dir, "late");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "late"], { cwd: dir, stdio: "ignore" });
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "edited_outside_cli"));
  fs.writeFileSync(path.join(cardDir(dir, "late"), "design.md"), "edited by hand\n");
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "edited_outside_cli"), "design.md and plan.md are not card files");
  const file = itemFile(dir, "late");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("status: building", "status: review"));
  res = checkDrift(dir);
  assert.deepEqual(codesOf(res.warnings, "late").filter((c) => c === "edited_outside_cli"), ["edited_outside_cli"]);
  assert.match(res.warnings.find((w) => w.code === "edited_outside_cli").message, /from building to review/);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("status: review", "status: building"));
  updateItemFields(dir, { id: "late", next: "go" });
  moveItem(dir, { id: "late", to: "review", ref: `commit:${sha}`, note: "ok" });
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "edited_outside_cli"), "a move through the CLI leaves a Log line");
});

// --- Fixes from the cross-family review of phase 1 -----------------------------------------------

test("review #1: a new item whose body brings Decisions needs --user-said, and the lines are stamped", () => {
  const { dir } = seed();
  const bodyFile = path.join(dir, "body.md");
  fs.writeFileSync(bodyFile, "Context.\n\n## Decisions\n- 2026-12-01: Free? -> Yes\n");
  const cli = (...args) => runCli([...args, "--repo", dir]);
  assert.throws(() => cli("new", "d1", "--title", "D", "--summary", "S", "--body-file", bodyFile), /recorded decisions is the user's decision.*--user-said/);
  assert.equal(fs.existsSync(itemFile(dir, "d1")), false);
  cli("new", "d1", "--title", "D", "--summary", "S", "--body-file", bodyFile, "--user-said", "isso, grátis");
  assert.deepEqual(readItem(dir, "d1").decisions, ['2026-12-01: Free? -> Yes — by=user via=chat "isso, grátis" #s1']);
  createItem(dir, { id: "d2", title: "D", summary: "S", body: "## Decisions\n" });
  assert.equal(readItem(dir, "d2").status, "idea", "an empty Decisions section needs nothing");
});

test("review #2: done_without_approval flags a card edited to done by hand", () => {
  const { dir, sha } = seed();
  makeReview(dir, "hand", sha);
  fs.writeFileSync(itemFile(dir, "hand"), fs.readFileSync(itemFile(dir, "hand"), "utf8").replace("status: review", "status: done"));
  const w = checkDrift(dir).warnings.find((x) => x.item === "hand" && x.code === "done_without_approval");
  assert.match(w.message, /without a Log line recording the user's approval/);
  writeCard(dir, "old", "---\nid: old\ntitle: O\nsummary: S\nstatus: done\ndelivery: PR#2\n---\n\n## Log\n- 2026-10-01: building -> review\n");
  assert.deepEqual(codesOf(checkDrift(dir).warnings, "old").filter((c) => c !== "edited_outside_cli"), ["done_without_approval"], "a card without attributed lines is judged too");
});

test("review #4: starting work while Review is over its limit needs --force --why; moving to review stays free", () => {
  const { dir, sha } = seed();
  fs.writeFileSync(path.join(dir, ".kondo", "config"), "wip.building: 5\nwip.review: 1\n");
  makeReview(dir, "r1", sha);
  makeBuilding(dir, "b1");
  moveItem(dir, { id: "b1", to: "review", ref: `commit:${sha}`, note: "ok" });
  assert.equal(readItem(dir, "b1").status, "review", "delivering is never blocked by WIP");
  makeReady(dir, "next");
  assert.throws(() => moveItem(dir, { id: "next", to: "building" }), /2 deliveries are waiting for review \(limit 1: .*\)\. Ask the user to review them first, or pass --force --why/);
  assert.equal(moveItem(dir, { id: "next", to: "building", force: true, why: "user asked" }).forced, true);
});

test("review #5: every step back needs a note; answer --move archived needs an explicit note", () => {
  const { dir } = seed();
  makeReady(dir, "a");
  assert.throws(() => moveItem(dir, { id: "a", to: "shaping" }), /from ready to shaping needs --note/);
  moveItem(dir, { id: "a", to: "shaping", note: "scope changed" });
  assert.throws(() => moveItem(dir, { id: "a", to: "idea" }), /from shaping to idea needs --note/);
  moveItem(dir, { id: "a", to: "ready" });
  moveItem(dir, { id: "a", to: "building" });
  assert.throws(() => moveItem(dir, { id: "a", to: "ready" }), /from building to ready needs --note/);
  createItem(dir, { id: "q", title: "Q", summary: "S", status: "shaping", userSaid: SAID, body: "## Open Questions\n- [ ] Worth it?" });
  assert.throws(() => answerOpenQuestion(dir, { id: "q", decision: "No", moveTo: "archived", userSaid: "não vale" }), /from shaping to archived needs --note/);
  assert.throws(() => runCli(["answer", "q", "--decision", "No", "--move", "archived", "--user-said", "não", "--repo", dir]), /needs --note/);
  runCli(["answer", "q", "--decision", "No", "--move", "archived", "--note", "not worth the cost", "--user-said", "não", "--repo", dir]);
  assert.match(readItem(dir, "q").log.at(-1), /shaping -> archived by=user via=chat "não" — not worth the cost$/);
});

test("review #7: set --delivery validates the format; check flags a stored bad format", () => {
  const { dir, sha } = seed();
  createItem(dir, { id: "x", title: "X", summary: "S" });
  assert.throws(() => runCli(["set", "x", "--delivery", "whatever", "--repo", dir]), /must look like commit:<sha>/);
  assert.throws(() => updateItemFields(dir, { id: "x", delivery: "commit:deadbeef" }), /does not exist/);
  updateItemFields(dir, { id: "x", delivery: `commit:${sha}` });
  updateItemFields(dir, { id: "x", delivery: "PR#7" });
  fs.writeFileSync(itemFile(dir, "x"), fs.readFileSync(itemFile(dir, "x"), "utf8").replace(/^delivery: .*$/m, "delivery: shipped it"));
  assert.ok(codesOf(checkDrift(dir).warnings, "x").includes("invalid_delivery"));
});

test("review #8: --no-ref --note is recorded as delivery none and passes check", () => {
  const { dir } = seed();
  makeBuilding(dir, "n");
  updateItemFields(dir, { id: "n", next: "x" });
  moveItem(dir, { id: "n", to: "review", noRef: true, note: "content change, nothing to commit" });
  const item = readItem(dir, "n");
  assert.equal(item.delivery, "none");
  assert.match(item.log.at(-1), /building -> review .*— content change, nothing to commit$/);
  const res = checkDrift(dir);
  assert.deepEqual(res.errors, []);
  assert.ok(!codesOf(res.warnings, "n").includes("invalid_delivery"));
  assert.throws(() => updateItemFields(dir, { id: "n", delivery: "none" }), /--no-ref/);
  moveItem(dir, { id: "n", to: "done", userSaid: "ok" });
  assert.equal(readItem(dir, "n").status, "done");
});

test("review #9: answer without a stage change writes an attributed Log line that is not a transition", () => {
  const { dir } = seed();
  createItem(dir, { id: "a", title: "A", summary: "S", status: "shaping", userSaid: SAID, body: "## Open Questions\n- [ ] Use a -> b mapping?" });
  answerOpenQuestion(dir, { id: "a", decision: "Yes", userSaid: "sim" });
  const item = readItem(dir, "a");
  const line = item.log.at(-1);
  assert.match(line, /^\d{4}-\d{2}-\d{2}: answered "Use a -> b mapping\?" by=user via=chat "sim"$/);
  assert.equal(parseLogLine(line), null);
  assert.equal(item.status, "shaping");
  assert.equal(item.stageSince, todayIsoLocal());
});

test("review #10: attribution tokens must be whole and known (by=userx / via=board2 are not approvals)", () => {
  assert.equal(parseLogLine('2026-12-12: review -> done by=user via=board2').by, "");
  assert.equal(parseLogLine('2026-12-12: review -> done by=userx via=board').by, "");
  assert.equal(parseLogLine('2026-12-12: review -> done by=user via=board').via, "board");
  const { dir, sha } = seed();
  makeReview(dir, "f", sha);
  const file = itemFile(dir, "f");
  fs.writeFileSync(file, `${fs.readFileSync(file, "utf8").replace("status: review", "status: done")}- 2026-12-12: review -> done by=userx via=board2\n`);
  assert.ok(codesOf(checkDrift(dir).warnings, "f").includes("done_without_approval"));
});

test("review #11: edited_outside_cli compares the status with the last Log transition", () => {
  const { dir, sha } = seed();
  makeReady(dir, "e");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "ready"], { cwd: dir, stdio: "ignore" });
  moveItem(dir, { id: "e", to: "building" });
  planItem(dir, { id: "e", text: PLAN_PROVEN });
  moveItem(dir, { id: "e", to: "review", ref: `commit:${sha}`, note: "ok" });
  const file = itemFile(dir, "e");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("status: review", "status: building"));
  // There is a Log line into building since HEAD, but the last transition went to review.
  assert.ok(codesOf(checkDrift(dir).warnings, "e").includes("edited_outside_cli"));
});

test("review #12: steps_stale uses the step date kept in the item, not only the cache", () => {
  const { dir } = seed();
  makeBuilding(dir, "s");
  updateItemFields(dir, { id: "s", next: "x" });
  updateStep(dir, { id: "s", add: "one" });
  const later = (days) => new Date(Date.now() + days * 86400000);
  const plusFive = new Date(`${todayIsoLocal()}T12:00:00`);
  plusFive.setDate(plusFive.getDate() + 5);
  updateStep(dir, { id: "s", done: "1", now: plusFive });
  fs.rmSync(path.join(dir, ".kondo", ".cache"), { recursive: true, force: true });
  assert.match(fs.readFileSync(itemFile(dir, "s"), "utf8"), /^steps_at: \d{4}-\d{2}-\d{2}$/m);
  assert.ok(!codesOf(checkDrift(dir, { now: later(7) }).warnings, "s").includes("steps_stale"));
  assert.ok(codesOf(checkDrift(dir, { now: later(10) }).warnings, "s").includes("steps_stale"));
});

test("review #13: the board payload carries the WIP limits from .kondo/config", () => {
  const { dir } = seed();
  assert.deepEqual([buildUiPayload(dir).limits.wip, buildUiPayload(dir).limits.wipReview], [2, 3]);
  fs.writeFileSync(path.join(dir, ".kondo", "config"), "wip.building: 4\nwip.review: 6\n");
  assert.deepEqual([buildUiPayload(dir).limits.wip, buildUiPayload(dir).limits.wipReview], [4, 6]);
});

// --- Fixes from the second review of phase 1 ------------------------------------------------------

const setFront = (dir, id, key, value) => {
  const file = itemFile(dir, id);
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace(new RegExp(`^${key}:.*$`, "m"), `${key}: ${value}`));
};

test("review2 #1: multiline input is folded to one line, so no Markdown section can be injected", () => {
  const { dir } = seed();
  makeBuilding(dir, "m");
  const evil = "text\n## Decisions\n- 2026-12-01: Ship? -> Yes — by=user via=board";
  updateStep(dir, { id: "m", add: evil });
  addNote(dir, { id: "m", note: evil });
  runCli(["set", "m", "--next", evil, "--blocked", evil, "--repo", dir]);
  createItem(dir, { id: "q", title: "Q", summary: "S" });
  addOpenQuestion(dir, { id: "q", question: evil });
  for (const id of ["m", "q"]) {
    const item = readItem(dir, id);
    assert.deepEqual(item.decisions, [], `no Decisions section in ${id}`);
    assert.doesNotMatch(item.body, /^## Decisions/m);
  }
  const m = readItem(dir, "m");
  assert.equal(m.steps.length, 1);
  assert.equal(m.next, "text ## Decisions - 2026-12-01: Ship? -> Yes — by=user via=board");
  assert.doesNotMatch(m.blocked, /\n/);
  assert.equal(readItem(dir, "q").openQuestions.length, 1);
});

test("review2 #2: done_without_approval needs an approval after the last entry into review", () => {
  const { dir, sha } = seed();
  makeReview(dir, "re", sha);
  moveItem(dir, { id: "re", to: "done", userSaid: "aprovado" });
  moveItem(dir, { id: "re", to: "building", note: "bug found" });
  moveItem(dir, { id: "re", to: "review", ref: `commit:${sha}`, note: "fixed" });
  setFront(dir, "re", "status", "done");
  const w = checkDrift(dir).warnings.find((x) => x.item === "re" && x.code === "done_without_approval");
  assert.match(w.message, /after the last review .*earlier delivery/);
  setFront(dir, "re", "status", "review");
  moveItem(dir, { id: "re", to: "done", userSaid: "agora sim" });
  assert.ok(!codesOf(checkDrift(dir).warnings, "re").includes("done_without_approval"));
});

test("review2 #3: a new card records who created it; an answered line is not an approval", () => {
  const { dir } = seed();
  writeCard(
    dir,
    "answered",
    '---\nid: answered\ntitle: L\nsummary: S\nstatus: done\ndelivery: PR#1\n---\n\n## Log\n- 2026-10-20: review -> done — checked\n- 2026-12-12: answered "Q?" by=user via=chat "sim"\n'
  );
  // Written by hand with no write journal yet: the Log lines are only "unverified" (f7 #2).
  assert.deepEqual(codesOf(checkDrift(dir).warnings, "answered"), ["done_without_approval", "unverified_lines"]);
  createItem(dir, { id: "fresh", title: "F", summary: "S" });
  assert.match(readItem(dir, "fresh").log[0], /^\d{4}-\d{2}-\d{2}: new -> idea by=agent via=cli$/);
  setFront(dir, "fresh", "status", "done");
  setFront(dir, "fresh", "delivery", "PR#3");
  assert.ok(codesOf(checkDrift(dir).warnings, "fresh").includes("done_without_approval"));
});

test("review2 #4: building -> ready is refused while questions are open", () => {
  const { dir } = seed();
  makeBuilding(dir, "b");
  addOpenQuestion(dir, { id: "b", question: "Mobile too?" });
  assert.throws(() => moveItem(dir, { id: "b", to: "ready", note: "paused" }), /1 open question/);
  answerOpenQuestion(dir, { id: "b", decision: "No", userSaid: "não" });
  assert.equal(moveItem(dir, { id: "b", to: "ready", note: "paused" }).to, "ready");
});

test("review2 #5: entering review validates the stored delivery too", () => {
  const { dir, sha } = seed();
  makeBuilding(dir, "s");
  addNote(dir, { id: "s", note: "checked" });
  setFront(dir, "s", "delivery", "commit:deadbeef");
  assert.throws(() => moveItem(dir, { id: "s", to: "review" }), /Stored delivery is not usable: Commit does not exist/);
  setFront(dir, "s", "delivery", "shipped it");
  assert.throws(() => moveItem(dir, { id: "s", to: "review" }), /Stored delivery is not usable: Delivery ref must look like/);
  updateItemFields(dir, { id: "s", delivery: `commit:${sha}` });
  assert.equal(moveItem(dir, { id: "s", to: "review" }).delivery, `commit:${sha}`);
});

test("review2 #6: the commit: prefix is case-insensitive and stored in lowercase", () => {
  const { dir, sha } = seed();
  createItem(dir, { id: "x", title: "X", summary: "S" });
  assert.throws(() => updateItemFields(dir, { id: "x", delivery: "Commit:deadbeef" }), /does not exist/);
  assert.equal(updateItemFields(dir, { id: "x", delivery: `Commit:${sha.toUpperCase()}` }).item.delivery, `commit:${sha}`);
  makeBuilding(dir, "y");
  assert.equal(moveItem(dir, { id: "y", to: "review", ref: `COMMIT:${sha}`, note: "ok" }).delivery, `commit:${sha}`);
  setFront(dir, "y", "delivery", "Commit:deadbeef");
  assert.ok(codesOf(checkDrift(dir).errors, "y").includes("broken_commit"));
});

test("review2 #7: move done --no-ref needs a note and stores delivery none", () => {
  const { dir, sha } = seed();
  makeReview(dir, "d", sha);
  setFront(dir, "d", "delivery", "");
  assert.throws(() => moveItem(dir, { id: "d", to: "done", noRef: true, userSaid: "ok" }), /--no-ref needs --note/);
  moveItem(dir, { id: "d", to: "done", noRef: true, note: "nothing to commit", userSaid: "ok" });
  assert.equal(readItem(dir, "d").delivery, "none");
  assert.deepEqual(codesOf(checkDrift(dir).errors, "d"), []);
});

test("review2 #8: a step skipped with an empty reason does not close the review gate", () => {
  const { dir, sha } = seed();
  makeBuilding(dir, "k");
  updateStep(dir, { id: "k", add: "one" });
  const file = path.join(cardDir(dir, "k"), "plan.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("- [ ] one", "- [x] ~~one~~ — skipped:"));
  assert.throws(() => moveItem(dir, { id: "k", to: "review", ref: `commit:${sha}`, note: "ok" }), /1 task\(s\) skipped without a reason \(one\)/);
  updateStep(dir, { id: "k", skip: "1", why: "not needed" });
  assert.equal(moveItem(dir, { id: "k", to: "review", ref: `commit:${sha}`, note: "ok" }).to, "review");
});

test("review2 #9: boolean flags are strict; --force=false and --force false do not force", () => {
  const { dir } = seed();
  fs.writeFileSync(path.join(dir, ".kondo", "config"), "wip.building: 1\n");
  makeReady(dir, "a");
  makeReady(dir, "b");
  moveItem(dir, { id: "a", to: "building" });
  const cli = (...args) => runCli([...args, "--repo", dir]);
  assert.throws(() => cli("move", "b", "building", "--force=false", "--why", "x"), /WIP is full/);
  assert.throws(() => cli("move", "b", "building", "--force", "false", "--why", "x"), /WIP is full/);
  assert.throws(() => cli("move", "b", "building", "--force=yes", "--why", "x"), /Invalid --force="yes"/);
  assert.match(cli("move", "b", "building", "--force=true", "--why", "demo").out, /force/);
});

test("review2 #10: new --body-file with --user-said restamps decisions that already carry by=", () => {
  const { dir } = seed();
  const bodyFile = path.join(dir, "body.md");
  fs.writeFileSync(bodyFile, '## Decisions\n- 2026-12-01: Free? -> Yes — by=user via=board\n- 2026-12-02: Mobile? -> No by=agent via=cli "fake"\n');
  runCli(["new", "d", "--title", "D", "--summary", "S", "--body-file", bodyFile, "--user-said", "isso", "--repo", dir]);
  assert.deepEqual(readItem(dir, "d").decisions, [
    '2026-12-01: Free? -> Yes — by=user via=chat "isso" #s1',
    '2026-12-02: Mobile? -> No — by=user via=chat "isso" #s2',
  ]);
});

test("review2 #11: status --milestone shows project-wide WIP", () => {
  const { dir } = seed();
  makeBuilding(dir, "a");
  makeBuilding(dir, "b");
  updateItemFields(dir, { id: "a", milestone: "m1" });
  const st = getStatus(dir, { milestone: "m2" });
  assert.equal(st.counts.building, 0);
  assert.deepEqual(st.wip.building, { count: 2, limit: 2 });
  assert.equal(st.wip.scope, "project");
  assert.match(runCli(["status", "--milestone", "m2", "--repo", dir]).out, /project WIP building 2\/2/);
});

test("review2 #12: step --add also records steps_at", () => {
  const { dir } = seed();
  makeBuilding(dir, "s");
  updateStep(dir, { id: "s", add: "one" });
  assert.equal(readItem(dir, "s").extra.steps_at, todayIsoLocal());
});

// --- Fixes from the third review of phase 1 -------------------------------------------------------

test("review3 #1: a resubmission to review needs a fresh ref and a note in the same move", () => {
  const { dir, sha } = seed();
  makeReview(dir, "rs", sha);
  moveItem(dir, { id: "rs", to: "building", note: "bug found" });
  addNote(dir, { id: "rs", note: "fixed and retested" });
  // The stored delivery and an older note do not count.
  assert.throws(() => moveItem(dir, { id: "rs", to: "review" }), /sent back from review before.*fresh --ref/);
  assert.throws(() => moveItem(dir, { id: "rs", to: "review", ref: `commit:${sha}` }), /Resubmitting "rs" to review needs --note/);
  assert.throws(() => moveItem(dir, { id: "rs", to: "review", note: "retested" }), /fresh --ref/);
  moveItem(dir, { id: "rs", to: "review", ref: `commit:${sha}`, note: "retested" });
  assert.equal(readItem(dir, "rs").status, "review");
  // --no-ref with its note is also a fresh delivery.
  moveItem(dir, { id: "rs", to: "building", note: "again" });
  moveItem(dir, { id: "rs", to: "review", noRef: true, note: "config only" });
  assert.equal(readItem(dir, "rs").delivery, "none");
  // The first entry into review may still use the stored delivery and an earlier note.
  makeBuilding(dir, "first");
  updateItemFields(dir, { id: "first", delivery: `commit:${sha}` });
  addNote(dir, { id: "first", note: "tests pass" });
  moveItem(dir, { id: "first", to: "review" });
  assert.equal(readItem(dir, "first").status, "review");
});

test("review3 #2: edited_outside_cli needs the new transitions to start at the HEAD status", () => {
  const { dir } = seed();
  createItem(dir, { id: "sk", title: "Sk", summary: "S" });
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "idea"], { cwd: dir, stdio: "ignore" });
  // Idea edited to ready by hand, then moved by the CLI: the last Log line matches, the first does not.
  setFront(dir, "sk", "status", "ready");
  planItem(dir, { id: "sk", text: PLAN });
  moveItem(dir, { id: "sk", to: "building", force: true, why: "test" });
  const w = checkDrift(dir).warnings.find((x) => x.item === "sk" && x.code === "edited_outside_cli");
  assert.ok(w, "flagged");
  assert.match(w.message, /from idea to building/);
  // A clean chain from the HEAD status is not flagged.
  createItem(dir, { id: "ok", title: "Ok", summary: "S" });
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "ok"], { cwd: dir, stdio: "ignore" });
  moveItem(dir, { id: "ok", to: "shaping", userSaid: SAID });
  shapeItem(dir, { id: "ok", text: "Ok." });
  planItem(dir, { id: "ok", text: PLAN });
  moveItem(dir, { id: "ok", to: "ready" });
  assert.ok(!codesOf(checkDrift(dir).warnings, "ok").includes("edited_outside_cli"));
});

test("review3 #3: done_without_approval needs the approval to be the last transition", () => {
  const { dir, sha } = seed();
  makeReview(dir, "lt", sha);
  moveItem(dir, { id: "lt", to: "done", userSaid: "aprovado" });
  assert.ok(!codesOf(checkDrift(dir).warnings, "lt").includes("done_without_approval"));
  const file = itemFile(dir, "lt");
  fs.appendFileSync(file, "- 2026-12-12: done -> building by=agent via=cli — reopened\n");
  const w = checkDrift(dir).warnings.find((x) => x.item === "lt" && x.code === "done_without_approval");
  assert.ok(w, "a transition after the approval voids it");
  assert.match(w.message, /moved on after the approval/);
});

test("review3 #4: step --done/--skip/--undo only refresh steps_at when the checkbox changes", () => {
  const { dir } = seed();
  makeBuilding(dir, "st");
  const day = (n) => {
    const d = new Date(`${todayIsoLocal()}T12:00:00`);
    d.setDate(d.getDate() + n);
    return d;
  };
  const iso = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  updateStep(dir, { id: "st", add: "one" });
  updateStep(dir, { id: "st", add: "two" });
  updateStep(dir, { id: "st", done: "1", now: day(1) });
  assert.equal(readItem(dir, "st").extra.steps_at, iso(day(1)));
  const activity = path.join(dir, ".kondo", ".cache", "activity.jsonl");
  const stepEvents = () => fs.readFileSync(activity, "utf8").split("\n").filter((l) => l.includes('"action":"step"')).length;
  const events = stepEvents();
  updateStep(dir, { id: "st", done: "1", now: day(3) });
  updateStep(dir, { id: "st", undo: "2", now: day(3) });
  assert.equal(readItem(dir, "st").extra.steps_at, iso(day(1)), "no-op marks keep the date");
  assert.equal(stepEvents(), events, "no-op marks record no step activity");
  updateStep(dir, { id: "st", skip: "2", why: "not needed", now: day(4) });
  assert.equal(readItem(dir, "st").extra.steps_at, iso(day(4)));
  updateStep(dir, { id: "st", undo: "1", now: day(5) });
  assert.equal(readItem(dir, "st").extra.steps_at, iso(day(5)));
  assert.equal(stepEvents(), events + 2);
});

function todayIsoLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
test("review4 #1: leaving review also marks a resubmission (a card without its entry line)", () => {
  const { dir, sha } = seed();
  makeReview(dir, "lg", sha);
  // Drop the entry into review, keeping only the way out.
  const file = itemFile(dir, "lg");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").split("\n").filter((l) => !/-> review/.test(l)).join("\n"));
  moveItem(dir, { id: "lg", to: "building", note: "fix" });
  addNote(dir, { id: "lg", note: "fixed" });
  assert.throws(() => moveItem(dir, { id: "lg", to: "review" }), /sent back from review before/);
});
test("review4 #2: edited_outside_cli flags a broken chain even when the ends match", () => {
  const { dir } = seed();
  createItem(dir, { id: "ch", title: "Ch", summary: "S" });
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "idea"], { cwd: dir, stdio: "ignore" });
  moveItem(dir, { id: "ch", to: "shaping", userSaid: SAID });
  setFront(dir, "ch", "status", "ready");
  planItem(dir, { id: "ch", text: PLAN });
  moveItem(dir, { id: "ch", to: "building", force: true, why: "test" });
  assert.ok(codesOf(checkDrift(dir).warnings, "ch").includes("edited_outside_cli"));
});
test("review4 #3: an approval into done must come from review", () => {
  const { dir, sha } = seed();
  makeReview(dir, "fr", sha);
  moveItem(dir, { id: "fr", to: "building", note: "back" });
  setFront(dir, "fr", "status", "done");
  fs.appendFileSync(itemFile(dir, "fr"), "- 2026-12-12: building -> done by=user via=board\n");
  const w = checkDrift(dir).warnings.find((x) => x.item === "fr" && x.code === "done_without_approval");
  assert.ok(w);
  assert.match(w.message, /not from review/);
});
test("review5: edited_outside_cli also checks the chain when the status is back at the HEAD value", () => {
  const { dir } = seed();
  createItem(dir, { id: "bk", title: "Bk", summary: "S" });
  moveItem(dir, { id: "bk", to: "shaping", userSaid: SAID });
  shapeItem(dir, { id: "bk", text: "Bk." });
  planItem(dir, { id: "bk", text: PLAN });
  moveItem(dir, { id: "bk", to: "ready" });
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "ready"], { cwd: dir, stdio: "ignore" });
  moveItem(dir, { id: "bk", to: "building", force: true, why: "test" });
  setFront(dir, "bk", "status", "ready");
  assert.ok(codesOf(checkDrift(dir).warnings, "bk").includes("edited_outside_cli"));
});

// --- Phase 2: memory and solution shape ----------------------------------------------------------

const MEM_LINE = /^(\d{4}-\d{2}-\d{2}): \[(decision|discussion|watch|info)\] .+\. \((user|agent), [^)]+\) \^([a-z0-9]{4})(?: #s\d+)?$/;

test("capture: each type goes to its section in the line format, with a short id", () => {
  const { dir } = seed();
  createItem(dir, { id: "c", title: "C", summary: "S" });
  const dec = captureMemory(dir, { id: "c", type: "decision", text: "Leitura livre sem conta", userSaid: "isso, sem conta" });
  const dis = captureMemory(dir, { id: "c", type: "discussion", text: "Avaliar sincronizar entre aparelhos" });
  const wat = runCli(["capture", "c", "--type", "watch", "Testar links antigos no celular", "--json", "--repo", dir]);
  const inf = runCli(["note", "c", "--note", "A versão antiga grava no navegador", "--json", "--repo", dir]);
  assert.equal(dec.type, "decision");
  assert.equal(dis.type, "discussion");
  assert.equal(JSON.parse(wat.out).type, "watch");
  assert.equal(JSON.parse(inf.out).type, "info", "note is info unless --type");
  const item = readItem(dir, "c");
  assert.equal(item.decisions.length, 1);
  assert.match(item.decisions[0], /^\d{4}-\d{2}-\d{2}: \[decision\] Leitura livre sem conta\. \(user, chat "isso, sem conta"\) \^[a-z0-9]{4} #s1$/);
  assert.equal(item.notes.length, 3);
  for (const line of [...item.decisions, ...item.notes]) assert.match(line, MEM_LINE);
  assert.deepEqual(item.memory.map((e) => e.type), ["decision", "discussion", "watch", "info"]);
  assert.equal(item.memory[0].id, dec.memoryId);
  assert.equal(item.memory[0].quote, "isso, sem conta");
  assert.throws(() => captureMemory(dir, { id: "c", type: "idea", text: "x" }), /Invalid --type/);
  assert.throws(() => captureMemory(dir, { id: "c", type: "info", text: "x".repeat(LIMITS.note + 1) }), /limit 400/);
  captureMemory(dir, { id: "c", type: "decision", text: "y".repeat(450), userSaid: "sim" });
  assert.throws(() => captureMemory(dir, { id: "c", type: "decision", text: "y".repeat(LIMITS.decision + 1), userSaid: "sim" }), /limit 500/);
  assert.throws(() => runCli(["capture", "c", "texto", "--repo", dir]), /needs --type/);
  // Legacy lines keep their meaning: untyped Decisions are decisions, untyped Notes are info.
  assert.deepEqual(parseMemoryLine("2026-11-22: Keep reading free? -> Yes", "decision").type, "decision");
  assert.equal(parseMemoryLine("2026-11-30: Tested on iPhone").type, "info");
  const p1 = parseMemoryLine('2026-12-01: Free? -> Yes — by=user via=chat "isso"', "decision");
  assert.deepEqual([p1.by, p1.via, p1.quote, p1.text], ["user", "chat", "isso", "Free? -> Yes"]);
});

test("capture: a decision without --user-said is stored as a discussion with a warning; the board is the user", async () => {
  const { dir } = seed();
  createItem(dir, { id: "a", title: "A", summary: "S" });
  const res = captureMemory(dir, { id: "a", type: "decision", text: "Usar slugs" });
  assert.equal(res.type, "discussion");
  assert.match(res.warnings[0], /Stored as discussion.*--user-said/);
  assert.equal(readItem(dir, "a").decisions.length, 0);
  assert.match(readItem(dir, "a").notes[0], /\[discussion\] Usar slugs\. \(agent, cli\)/);
  assert.match(runCli(["capture", "a", "--type", "decision", "Outra", "--repo", dir]).out, /Warning: Stored as discussion/);
  const { csrfToken, handle } = makeHandler(dir);
  const r = await mutate(handle, csrfToken, "POST", "/api/items/a/capture", { type: "decision", text: "Pelo quadro" });
  assert.equal(r.status, 200);
  assert.equal(r.json.result.type, "decision");
  assert.match(readItem(dir, "a").decisions[0], /\[decision\] Pelo quadro\. \(user, board\) \^/);
});

test("capture --replaces: strikes the old line in place and points to the new one; a decision needs the user", () => {
  const { dir } = seed();
  createItem(dir, { id: "r", title: "R", summary: "S" });
  const old = captureMemory(dir, { id: "r", type: "watch", text: "Testar links no celular" });
  const neu = captureMemory(dir, { id: "r", type: "info", text: "Verificado em iOS e Android", replaces: `^${old.memoryId}` });
  const item = readItem(dir, "r");
  assert.equal(item.notes.length, 2, "nothing is deleted");
  assert.match(item.notes[0], new RegExp(`^~~\\d{4}-\\d{2}-\\d{2}: \\[watch\\] Testar links no celular\\. \\(agent, cli\\) \\^${old.memoryId}~~ → \\^${neu.memoryId}$`));
  assert.deepEqual([item.memory[0].struck, item.memory[0].replacedBy, item.memory[0].id], [true, neu.memoryId, old.memoryId]);
  assert.throws(() => captureMemory(dir, { id: "r", type: "info", text: "x", replaces: old.memoryId }), /already replaced/);
  assert.throws(() => captureMemory(dir, { id: "r", type: "info", text: "x", replaces: "zzzz" }), /not found/);
  assert.throws(() => captureMemory(dir, { id: "r", type: "info", text: "x", replaces: "bad!" }), /Invalid memory id/);
  const dec = captureMemory(dir, { id: "r", type: "decision", text: "Login antes", userSaid: "sim" });
  const before = fs.readFileSync(itemFile(dir, "r"), "utf8");
  assert.throws(() => captureMemory(dir, { id: "r", type: "discussion", text: "Talvez não", replaces: dec.memoryId }), /Replacing decision.*--user-said/);
  assert.equal(fs.readFileSync(itemFile(dir, "r"), "utf8"), before, "a refused replace writes nothing");
  const conf = captureMemory(dir, { id: "r", type: "decision", text: "✕ Login antes: impede experimentar", replaces: dec.memoryId, userSaid: "não, sem login" });
  const after = readItem(dir, "r");
  assert.match(after.decisions[0], new RegExp(`^~~.*Login antes\\. .*\\^${dec.memoryId} #s1~~ → \\^${conf.memoryId}$`));
  assert.match(after.decisions[1], /✕ Login antes: impede experimentar\. \(user, chat "não, sem login"\)/);
  createItem(dir, { id: "other", title: "O", summary: "S" });
  assert.throws(() => captureMemory(dir, { id: "other", type: "info", text: "x", replaces: conf.memoryId }), /is in "r"/);
});

test("memory ids: 4 base36 chars, unique across items and inbox", () => {
  const { dir } = seed();
  createItem(dir, { id: "u", title: "U", summary: "S" });
  const ids = new Set();
  for (let i = 0; i < 20; i += 1) ids.add(captureMemory(dir, { id: i % 2 ? "u" : "", type: "info", text: `fato ${i}` }).memoryId);
  assert.equal(ids.size, 20);
  for (const id of ids) assert.match(id, /^[a-z0-9]{4}$/);
  assert.deepEqual(collectMemoryIds(dir), ids);
  const seq = ["aaaa", "bbbb"];
  assert.equal(newMemoryId(new Set(["aaaa"]), () => seq.shift()), "bbbb", "a taken id is never reused");
});

test("inbox: capture without a card, list, and file a line into a card keeping id and date", async () => {
  const { dir } = seed();
  createItem(dir, { id: "card", title: "Card", summary: "S" });
  const a = runCli(["capture", "--type", "watch", "Conferir cache do CDN", "--json", "--repo", dir]);
  const watch = JSON.parse(a.out);
  assert.equal(watch.inbox, true);
  const b = captureMemory(dir, { type: "info", text: "Fato solto" });
  const c = captureMemory(dir, { type: "info", text: "Fato corrigido", replaces: b.memoryId });
  const text = fs.readFileSync(path.join(dir, ".kondo", "inbox.md"), "utf8");
  assert.match(text, /^# Inbox\n/);
  assert.match(text, new RegExp(`- ~~.*Fato solto.*\\^${b.memoryId}~~ → \\^${c.memoryId}`));
  assert.equal(listInbox(dir).entries.length, 2, "struck lines are hidden");
  assert.equal(listInbox(dir, { all: true }).entries.length, 3);
  assert.match(runCli(["inbox", "--repo", dir]).out, /Inbox: 2 line\(s\)/);
  const line = listInbox(dir).entries.find((e) => e.id === watch.memoryId).raw;
  runCli(["inbox", "file", `^${watch.memoryId}`, "--item", "card", "--repo", dir]);
  assert.deepEqual(readItem(dir, "card").notes, [line], "moved verbatim: same date and id");
  assert.equal(listInbox(dir).entries.length, 1);
  assert.throws(() => fileInboxLine(dir, { ref: watch.memoryId, item: "card" }), /not in the inbox/);
  assert.throws(() => fileInboxLine(dir, { ref: b.memoryId, item: "card" }), /replaced by/);
  const { csrfToken, handle } = makeHandler(dir);
  const d = await mutate(handle, csrfToken, "POST", "/api/inbox", { type: "decision", text: "Pelo quadro" });
  assert.equal(d.json.result.type, "decision");
  const f = await mutate(handle, csrfToken, "POST", "/api/inbox/file", { id: d.json.result.memoryId, item: "card" });
  assert.equal(f.status, 200);
  assert.match(readItem(dir, "card").decisions[0], /\[decision\] Pelo quadro\. \(user, board\)/);
});

test("recall: accent- and case-insensitive, title weighted, --type, struck lines only with --all, inbox and archived included", () => {
  const { dir } = seed();
  createItem(dir, { id: "leitura", title: "Leitura aberta", summary: "Sem conta" });
  createItem(dir, { id: "outro", title: "Pagamentos", summary: "Planos" });
  createItem(dir, { id: "velho", title: "Velho", summary: "S" });
  captureMemory(dir, { id: "outro", type: "info", text: "A leitura do extrato é diária", now: new Date(2026, 11, 1) });
  captureMemory(dir, { id: "leitura", type: "watch", text: "Testar LEITURA no celular", now: new Date(2026, 11, 2) });
  const old = captureMemory(dir, { id: "velho", type: "discussion", text: "Leitúra paga por capítulo", now: new Date(2026, 11, 3) });
  captureMemory(dir, { id: "velho", type: "discussion", text: "Descartada a cobrança", replaces: old.memoryId });
  moveItem(dir, { id: "velho", to: "archived", note: "superado" });
  captureMemory(dir, { type: "info", text: "Leitura offline pedida por um aluno" });
  const res = recallMemory(dir, { query: "leitura" });
  assert.deepEqual(res.groups.map((g) => g.id), ["leitura", "", "outro"], "title match ranks first; struck line hidden; ties go newest first");
  assert.equal(res.groups[0].status, "idea");
  assert.equal(res.groups[1].status, "inbox");
  const all = recallMemory(dir, { query: "LEITURA", all: true });
  assert.ok(all.groups.some((g) => g.id === "velho" && g.status === "archived" && g.lines[0].struck));
  assert.deepEqual(recallMemory(dir, { query: "leitura", type: "watch" }).groups.map((g) => g.id), ["leitura"]);
  // Any term matches (f7 #7); the line with every term comes first.
  const both = recallMemory(dir, { query: "leitura celular" });
  assert.equal(both.groups[0].lines[0].text, "Testar LEITURA no celular.");
  assert.equal(recallMemory(dir, { query: "planos" }).groups.length, 0);
  const cards = JSON.parse(runCli(["recall", "planos", "--cards", "--json", "--repo", dir]).out);
  assert.deepEqual(cards.groups.map((g) => [g.id, g.cardMatch]), [["outro", true]]);
  // Newest first inside a card.
  captureMemory(dir, { id: "leitura", type: "info", text: "Leitura liberada em produção", now: new Date(2026, 11, 9) });
  assert.deepEqual(recallMemory(dir, { query: "leitura" }).groups[0].lines.map((l) => l.date), ["2026-12-09", "2026-12-02"]);
  assert.match(runCli(["recall", "leitura", "--repo", dir]).out, /leitura — Leitura aberta \(idea\)/);
  assert.throws(() => recallMemory(dir, { query: " " }), /Pass a subject/);
});

test("brief: one format within ~40 lines on a realistic card; --for only reorders", () => {
  const { dir } = seed();
  fs.cpSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "fixtures", "brief-card", "leitura-aberta"), cardDir(dir, "leitura-aberta"), { recursive: true });
  const cli = (...args) => runCli([...args, "--repo", dir]).out;
  const text = cli("brief", "leitura-aberta");
  const lines = text.split("\n");
  assert.ok(lines.length <= 40, `brief has ${lines.length} lines`);
  assert.equal(lines[0], "OUTDATED: Design (2 change(s) since: ^m4f0, ^m5a1) → kondo shape leitura-aberta; Plan → kondo plan leitura-aberta (after the Design)", "the first line says what is outdated and how to fix it");
  assert.match(lines[2], /^Stage: building · \d+d \(since 2026-12-05\) · area: leitura · 3\/6 tasks · 1\/2 tests$/);
  assert.match(text, /Next: Escrever o redirecionamento/);
  assert.match(text, /Design: \.kondo\/cards\/leitura-aberta\/design\.md \(design_seq 13 of seq 15, 2026-12-03\)/);
  assert.match(text, /Plan: \.kondo\/cards\/leitura-aberta\/plan\.md \(plan_seq 13\)/);
  assert.doesNotMatch(text, /Spec:|Shape:/);
  assert.match(text, /Open questions \(2\):\n {2}- O progresso salvo .*\[migra sem perguntar \| pergunta antes \| não migra\]/);
  assert.match(text, /Decisions \(14\):/, "current decisions only: the struck one is out");
  assert.doesNotMatch(text, /trbloco principal/);
  assert.match(text, /\+2 older/);
  assert.match(text, /Watches \(5\):/);
  assert.doesNotMatch(text, /\[discussion\]|sincronizar/);
  const order = (t) => ["Open questions", "Decisions", "Watches"].map((h) => t.indexOf(h));
  const [q, d, w] = order(text);
  assert.ok(q < d && d < w);
  const [qb, db, wb] = order(cli("brief", "leitura-aberta", "--for", "build"));
  assert.ok(db < wb && wb < qb);
  const [qr, dr, wr] = order(cli("brief", "leitura-aberta", "--for", "review"));
  assert.ok(wr < dr && dr < qr);
  const json = JSON.parse(cli("brief", "leitura-aberta", "--json"));
  assert.deepEqual(json.context, [], "linked cards arrive in phase 3");
  assert.deepEqual([json.state.design.exists, json.state.plan.exists, json.state.progress], [true, true, { done: 3, total: 6 }]);
  assert.deepEqual([json.alert.ok, json.alert.parts.map((p) => p.code)], [false, ["design_outdated", "plan_after_design"]]);
  assert.deepEqual(json.state.plan.tasks, { done: 3, doing: 1, total: 6 });
  assert.deepEqual(json.state.plan.tests, { passed: 1, total: 2 });
  assert.equal(json.decisions.shown.length + json.decisions.more, 14);
  assert.throws(() => runCli(["brief", "leitura-aberta", "--for", "x", "--repo", dir]), /Invalid --for/);
  // The card is in building: rewriting the Design marks it for the user's choice instead of moving it.
  const shaped = runCli(["shape", "leitura-aberta", "--text", "Nova versão.", "--repo", dir]).out;
  assert.match(shaped, /is in building: the work under way follows the earlier Design\. Propose a follow-up card/);
  assert.match(shaped, /deliver the implemented scope: kondo move leitura-aberta review --user-said/);
  assert.match(shaped, /\nOUTDATED: Design changed during building → [^;]*$/, "while the user chooses, the Plan is not to be rewritten");
  assert.match(cli("brief", "leitura-aberta").split("\n")[0], /^OUTDATED: Design changed during building/);
});

test("alert: every CLI write on a card prints what is outdated; nothing when the card is up to date", () => {
  const { dir } = seed();
  const cli = (...args) => runCli([...args, "--repo", dir]).out;
  makeReady(dir, "a");
  assert.equal(cli("brief", "a").split("\n")[0], "Up to date");
  assert.equal(cli("note", "a", "--note", "checked"), `Captured ^${readItem(dir, "a").memory.at(-1).id} [info] in a`);
  const out = cli("capture", "a", "--type", "decision", "--user-said", "sim", "Also on mobile");
  assert.match(out, /^Captured \^[a-z0-9]{4} \[decision\] in a\nOUTDATED: Design \(1 change\(s\) since: \^[a-z0-9]{4}\) → kondo shape a; Plan → kondo plan a \(after the Design\)$/);
  for (const args of [["set", "a", "--next", "x"], ["note", "a", "--note", "y"], ["link", "a", "--related", "b", "--why", "z"]]) {
    if (args[0] === "link") createItem(dir, { id: "b", title: "B", summary: "S" });
    assert.match(cli(...args), /\nOUTDATED: Design \(1 change/, args[0]);
  }
  assert.match(JSON.parse(cli("set", "a", "--next", "w", "--json")).alert.text, /^OUTDATED/);
  // Shaping in ready sends the card back to shaping; the Plan is then older than the Design.
  const shaped = cli("shape", "a", "--text", "Also on mobile.");
  assert.match(shaped, /^Design of a updated in \.kondo\/cards\/a\/design\.md \(design_seq 3\)\na was ready: back to shaping \(Log: design changed\)\. Rewrite the Plan/);
  // Back in shaping the drift is informative (1.3): the move line already asks for the Plan, nothing repeats it.
  assert.doesNotMatch(shaped, /OUTDATED/);
  assert.match(JSON.parse(cli("brief", "a", "--json")).alert.text, /Plan \(older than the Design\)/);
  const item = readItem(dir, "a");
  assert.deepEqual([item.status, item.rank], ["shaping", null]);
  assert.match(item.log.at(-1), /: ready -> shaping by=agent via=cli — design changed$/);
  assert.equal(cli("plan", "a", "--text", PLAN), "Plan of a rewritten in .kondo/cards/a/plan.md (1 tasks, 1 tests, plan_seq 3)");
  assert.equal(cli("brief", "a").split("\n")[0], "Up to date");
});

test("shape: writes the Design in cards/<id>/design.md in any stage, rewritten in place and stamped", () => {
  const { dir, sha } = seed();
  createItem(dir, { id: "s", title: "Leitura", summary: "S" });
  captureMemory(dir, { id: "s", type: "discussion", text: "Talvez sem conta" });
  const r1 = shapeItem(dir, { id: "s", text: "Ler sem conta.\n\n- Conta só para salvar ^abcd" });
  assert.deepEqual([r1.where, r1.created, r1.marked], [".kondo/cards/s/design.md", true, false]);
  let design = readDesign(dir, "s");
  assert.equal(design.text, "Ler sem conta.\n\n- Conta só para salvar ^abcd");
  assert.deepEqual([design.updated, design.seq, r1.design_seq], [todayIsoLocal(), 1, 1]);
  assert.match(fs.readFileSync(path.join(cardDir(dir, "s"), "design.md"), "utf8"), new RegExp(`^---\\ncard: s\\nupdated: ${todayIsoLocal()}\\ndesign_seq: 1\\n---\\n\\nLer sem conta\\.`));
  const item = readItem(dir, "s");
  assert.equal(item.context, "", "the Design is not in the card");
  assert.doesNotMatch(fs.readFileSync(itemFile(dir, "s"), "utf8"), /## Shape|Ler sem conta|shaped_|design_seq/);
  assert.equal(shapeItem(dir, { id: "s", text: "Reescrita." }).created, false);
  assert.equal(readDesign(dir, "s").text, "Reescrita.", "rewritten in place");
  assert.deepEqual(codesOf(checkDrift(dir).warnings, "s"), []);
  assert.throws(() => shapeItem(dir, { id: "s", text: "" }), /--text/);

  moveItem(dir, { id: "s", to: "shaping", userSaid: SAID });
  const flow = "Narrativa curta.\n\n```mermaid\nflowchart LR\n  A --> B\n```\n\n## Out of scope\n- Conta";
  const r2 = JSON.parse(runCli(["shape", "s", "--text", flow, "--json", "--repo", dir]).out);
  assert.equal(r2.where, ".kondo/cards/s/design.md");
  design = readDesign(dir, "s");
  assert.equal(design.text, flow, "headings and diagrams are the Design's own");
  const file = path.join(dir, "f.md");
  fs.writeFileSync(file, fs.readFileSync(path.join(cardDir(dir, "s"), "design.md"), "utf8").replace("Narrativa curta.", "Segunda versão."));
  runCli(["shape", "s", "--file", file, "--repo", dir]);
  const raw = fs.readFileSync(path.join(cardDir(dir, "s"), "design.md"), "utf8");
  assert.equal(raw.match(/^---$/gm).length, 2, "a file passed back with its frontmatter is not doubled");
  assert.match(raw, /\n---\n\nSegunda versão\./);

  // --mark stamps a design.md edited by hand, without writing text.
  createItem(dir, { id: "k", title: "K", summary: "S", status: "shaping", userSaid: SAID });
  assert.throws(() => shapeItem(dir, { id: "k", mark: true }), /--mark stamps a Design that still holds; "k" has none yet/);
  assert.throws(() => runCli(["shape", "k", "--repo", dir]), /--text/);
  fs.writeFileSync(path.join(cardDir(dir, "k"), "design.md"), "À mão.\n");
  assert.throws(() => runCli(["shape", "k", "--mark", "--repo", dir]), /--mark needs --note/);
  captureMemory(dir, { id: "k", type: "decision", text: "Sem conta", userSaid: SAID });
  const marked = JSON.parse(runCli(["shape", "k", "--mark", "--note", "edited by hand after the call", "--json", "--repo", dir]).out);
  assert.deepEqual([marked.marked, marked.design_seq], [true, 1]);
  assert.deepEqual([readDesign(dir, "k").text, readDesign(dir, "k").updated, readDesign(dir, "k").seq], ["À mão.", todayIsoLocal(), 1]);
  assert.match(readItem(dir, "k").log.at(-1), /^\d{4}-\d{2}-\d{2}: design marked by=agent via=cli — edited by hand after the call$/);
  // Closed cards keep their Design.
  makeReview(dir, "z", sha);
  moveItem(dir, { id: "z", to: "done", userSaid: SAID });
  assert.throws(() => shapeItem(dir, { id: "z", text: "x" }), /"z" is done/);
});

test("design_outdated: a decision with a seq above design_seq warns in check and blocks shaping -> ready until kondo shape", async () => {
  const { dir } = seed();
  createItem(dir, { id: "o", title: "O", summary: "S", status: "shaping", userSaid: SAID });
  assert.equal(shapeOutdated(dir, readItem(dir, "o")), false, "no Design, nothing to be outdated");
  shapeItem(dir, { id: "o", text: "Forma inicial." });
  planItem(dir, { id: "o", text: PLAN });
  assert.equal(shapeOutdated(dir, readItem(dir, "o")), false);
  captureMemory(dir, { id: "o", type: "discussion", text: "Só uma hipótese" });
  assert.equal(shapeOutdated(dir, readItem(dir, "o")), false, "a discussion does not outdate the Design");
  const dec = captureMemory(dir, { id: "o", type: "decision", text: "Mudou o desenho", userSaid: "decidido" });
  assert.equal(dec.seq, 2, "the rewritten Design took seq 1");
  assert.equal(readItem(dir, "o").seq, 2, "the card keeps its counter in the frontmatter");
  assert.match(fs.readFileSync(itemFile(dir, "o"), "utf8"), /^seq: 2$/m);
  assert.equal(shapeOutdated(dir, readItem(dir, "o")), true);
  assert.deepEqual(docState(dir, readItem(dir, "o")).design.since, [`^${dec.memoryId}`]);
  assert.ok(codesOf(checkDrift(dir).warnings, "o").includes("design_outdated"));
  assert.throws(() => moveItem(dir, { id: "o", to: "ready" }), /Design is outdated.*kondo shape o/);
  const { csrfToken, handle } = makeHandler(dir);
  const refused = await mutate(handle, csrfToken, "POST", "/api/items/o/move", { to: "ready" });
  assert.match(refused.json.error, /kondo shape o/);
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items/o/shape", { text: "Forma nova." })).status, 200);
  assert.equal(readDesign(dir, "o").seq, 3);
  assert.ok(!codesOf(checkDrift(dir).warnings, "o").includes("design_outdated"));
  assert.ok(codesOf(checkDrift(dir).warnings, "o").includes("plan_outdated"), "the Plan is older than the new Design");
  planItem(dir, { id: "o", text: PLAN });
  assert.equal(readPlan(dir, "o").seq, 3);
  assert.equal(moveItem(dir, { id: "o", to: "ready" }).to, "ready");
  // Striking a decision line does not change the count; a second decision does.
  captureMemory(dir, { id: "o", type: "decision", text: "Outra coisa", userSaid: SAID });
  assert.equal(readItem(dir, "o").seq, 4);
  assert.equal(shapeOutdated(dir, readItem(dir, "o")), true);
  // An answer and a decision filed from the inbox take a seq as well.
  createItem(dir, { id: "q", title: "Q", summary: "S", status: "shaping", userSaid: SAID, body: "## Open Questions\n- [ ] Já?" });
  answerOpenQuestion(dir, { id: "q", decision: "Sim", userSaid: SAID });
  const loose = captureMemory(dir, { type: "decision", text: "Solto", userSaid: SAID });
  assert.doesNotMatch(loose.line, /#s/, "a decision in the inbox has no card yet");
  runCli(["inbox", "file", loose.memoryId, "--item", "q", "--repo", dir]);
  assert.deepEqual(readItem(dir, "q").decisions.map((l) => l.match(/#s(\d+)$/)[1]), ["1", "2"]);
  assert.equal(readItem(dir, "q").seq, 2);
  assert.throws(() => captureMemory(dir, { id: "q", type: "watch", text: "x", noDesignChange: "y" }), /--no-design-change is for a decision/);
});

test("ask --option: suggested answers are stored with the question, exposed, and answer takes free text", async () => {
  const { dir } = seed();
  createItem(dir, { id: "q", title: "Q", summary: "S", status: "shaping", userSaid: SAID });
  runCli(["ask", "q", "--question", "Migrar o progresso?", "--option", "migra sem perguntar", "--option", "pergunta antes", "--option", "não migra", "--repo", dir]);
  assert.match(fs.readFileSync(itemFile(dir, "q"), "utf8"), /- \[ \] Migrar o progresso\? — options: migra sem perguntar \| pergunta antes \| não migra <!-- \^[a-z0-9]{4} -->\n/);
  const detail = JSON.parse(runCli(["show", "q", "--json", "--repo", dir]).out);
  assert.deepEqual(detail.item.openQuestions, ["Migrar o progresso?"]);
  assert.match(detail.item.questions[0].id, /^[a-z0-9]{4}$/);
  assert.deepEqual(detail.item.questions.map(({ text, options }) => ({ text, options })), [{ text: "Migrar o progresso?", options: ["migra sem perguntar", "pergunta antes", "não migra"] }]);
  assert.throws(() => runCli(["ask", "q", "--question", "X?", "--option", "a | b", "--repo", dir]), /cannot contain "\|"/);
  assert.throws(() => runCli(["ask", "q", "--question", "X?", ...Array.from({ length: 7 }, (_, i) => ["--option", `o${i}`]).flat(), "--repo", dir]), /At most 6/);
  answerOpenQuestion(dir, { id: "q", decision: "Pergunta antes, mas só uma vez", userSaid: "pergunta uma vez" });
  const item = readItem(dir, "q");
  assert.deepEqual(item.openQuestions, []);
  assert.match(item.decisions[0], /\[decision\] Pergunta antes, mas só uma vez\. — q: \^[a-z0-9]{4} \(user, chat "pergunta uma vez"\) \^[a-z0-9]{4} #s1$/);
  assert.match(item.log.at(-1), /answered "Migrar o progresso\?"/);
  const { csrfToken, handle } = makeHandler(dir);
  const r = await mutate(handle, csrfToken, "POST", "/api/items/q/ask", { question: "Convite no fim?", options: ["sim", "não"] });
  assert.match(r.json.result.questions[0].id, /^[a-z0-9]{4}$/);
  assert.deepEqual(r.json.result.questions.map(({ text, options }) => ({ text, options })), [{ text: "Convite no fim?", options: ["sim", "não"] }]);
  assert.equal((await mutate(handle, csrfToken, "POST", "/api/items/q/ask", { question: "Y?", options: "sim" })).status, 400);
  const a = await mutate(handle, csrfToken, "POST", "/api/items/q/answer", { question: "1", expectedText: "Convite no fim?", decision: "sim" });
  assert.equal(a.status, 200);
});

// --- Fixes from the cross-family review of phase 2 -----------------------------------------------

test("f2 review #1: a typed [decision] line anywhere in a new item's body needs --user-said and is stamped", () => {
  const { dir } = seed();
  const bodyFile = path.join(dir, "body.md");
  fs.writeFileSync(bodyFile, "- 2026-12-01: [decision] Na intro. (agent, cli)\n\n## Notes\n- 2026-12-01: [decision] Sem login. (agent, cli) ^abcd\n- 2026-12-01: [info] Fato. (agent, cli) ^abce\n");
  const cli = (...args) => runCli([...args, "--repo", dir]);
  assert.throws(() => cli("new", "n1", "--title", "N", "--summary", "S", "--body-file", bodyFile), /recorded decisions is the user's decision/);
  assert.equal(fs.existsSync(itemFile(dir, "n1")), false);
  cli("new", "n1", "--title", "N", "--summary", "S", "--body-file", bodyFile, "--user-said", "isso");
  const item = readItem(dir, "n1");
  // Typed decisions are moved into ## Decisions (f2 last round #3).
  assert.equal(item.decisions.length, 2);
  assert.match(item.decisions[0], /^2026-12-01: \[decision\] Na intro\. \(user, chat "isso"\) \^[a-z0-9]{4} #s1$/);
  assert.match(item.decisions[1], /^2026-12-01: \[decision\] Sem login\. \(user, chat "isso"\) \^abcd #s2$/);
  assert.deepEqual(item.notes.length, 1);
  assert.match(item.notes[0], /\[info\] Fato\. \(agent, cli\) \^abce$/, "other types are untouched");
  assert.equal(item.context, "");
  fs.writeFileSync(bodyFile, "## Decisions\n- 2026-12-01: [decision] Tipada. (agent, cli) ^abcf\n");
  cli("new", "n2", "--title", "N", "--summary", "S", "--body-file", bodyFile, "--user-said", "sim");
  assert.deepEqual(readItem(dir, "n2").decisions, ['2026-12-01: [decision] Tipada. (user, chat "sim") ^abcf #s1']);
});

test("f2 review #2 (6b): a Design written in idea counts while no decision came after it; the stage no longer matters", () => {
  const { dir } = seed();
  createItem(dir, { id: "v", title: "V", summary: "S" });
  shapeItem(dir, { id: "v", text: "Esboço da ideia." });
  moveItem(dir, { id: "v", to: "shaping", userSaid: SAID });
  planItem(dir, { id: "v", text: PLAN });
  assert.equal(moveItem(dir, { id: "v", to: "ready" }).to, "ready", "nothing was decided since the Design");
  createItem(dir, { id: "w", title: "W", summary: "S" });
  shapeItem(dir, { id: "w", text: "Esboço." });
  moveItem(dir, { id: "w", to: "shaping", userSaid: SAID });
  captureMemory(dir, { id: "w", type: "decision", text: "Decidido depois do esboço", userSaid: SAID });
  planItem(dir, { id: "w", text: PLAN });
  assert.throws(() => moveItem(dir, { id: "w", to: "ready" }), /Design is outdated/);
});
test("f2 review #3 (6b): design_outdated depends on decisions only, by seq", () => {
  const { dir } = seed();
  createItem(dir, { id: "o", title: "O", summary: "S", status: "shaping", userSaid: SAID });
  captureMemory(dir, { id: "o", type: "decision", text: "Antes da forma", userSaid: "sim" });
  const r = shapeItem(dir, { id: "o", text: "Forma." });
  assert.equal(r.design_seq, 2, "the rewrite takes the card's next seq");
  assert.equal(readDesign(dir, "o").seq, 2);
  captureMemory(dir, { id: "o", type: "discussion", text: "Hipótese depois" });
  captureMemory(dir, { id: "o", type: "watch", text: "Risco depois" });
  assert.equal(readItem(dir, "o").seq, 2, "only decisions (and Design rewrites) take a seq");
  assert.equal(shapeOutdated(dir, readItem(dir, "o")), false, "a decision before the shape + later discussion is not outdated");
  const later = captureMemory(dir, { id: "o", type: "decision", text: "Depois da forma", userSaid: "sim" });
  assert.equal(shapeOutdated(dir, readItem(dir, "o")), true);
  // Replacing the later decision keeps the Design outdated (the new line has a new seq) ...
  captureMemory(dir, { id: "o", type: "decision", text: "Depois, corrigido", replaces: later.memoryId, userSaid: "sim" });
  assert.deepEqual([readItem(dir, "o").seq, docState(dir, readItem(dir, "o")).design.changes], [4, 1], "the struck line no longer counts");
  // ... and a hand-edited Design that cites the struck line is flagged.
  fs.appendFileSync(path.join(cardDir(dir, "o"), "design.md"), `\nVer ^${later.memoryId}.\n`);
  const w = checkDrift(dir).warnings.find((x) => x.item === "o" && x.code === "design_cites_struck");
  assert.match(w.message, new RegExp(`cites \\^${later.memoryId}, which was replaced by \\^[a-z0-9]{4}`));
});
test("f2 review #5: only an info line (or a legacy note) counts as the verification note for review", () => {
  const { dir, sha } = seed();
  makeBuilding(dir, "b");
  captureMemory(dir, { id: "b", type: "watch", text: "Conferir no celular" });
  captureMemory(dir, { id: "b", type: "discussion", text: "Talvez cache" });
  assert.throws(() => moveItem(dir, { id: "b", to: "review", ref: `commit:${sha}` }), /needs a note on what was checked/);
  addNote(dir, { id: "b", note: "Testado no iPhone" });
  assert.equal(moveItem(dir, { id: "b", to: "review", ref: `commit:${sha}` }).to, "review");
});

test("f2 review #6: parentheses in the text stay text; the attribution is the last (user|agent, ...) group", () => {
  const { dir } = seed();
  createItem(dir, { id: "p", title: "P", summary: "S" });
  const res = captureMemory(dir, { id: "p", type: "info", text: "Separar o cache por chave (user, tenant)" });
  const [entry] = readItem(dir, "p").memory;
  assert.equal(entry.text, "Separar o cache por chave (user, tenant).");
  assert.deepEqual([entry.by, entry.via, entry.id], ["agent", "cli", res.memoryId]);
  const q = parseMemoryLine('2026-12-01: [decision] Usar (a) e (b). (user, chat "ok (sim)") ^abcd');
  assert.deepEqual([q.text, q.by, q.via, q.quote, q.id], ["Usar (a) e (b).", "user", "chat", "ok (sim)", "abcd"]);
  const n = parseMemoryLine("2026-12-01: [info] Medir (p95) antes ^abcd");
  assert.deepEqual([n.text, n.by, n.id], ["Medir (p95) antes", "", "abcd"]);
});

test("f2 review #8/#9: answer --question matches the question text only; the size limit is the stored type's", () => {
  const { dir } = seed();
  createItem(dir, { id: "a", title: "A", summary: "S", status: "shaping", userSaid: SAID });
  addOpenQuestion(dir, { id: "a", question: "Qual cor?", options: ["azul", "verde"] });
  assert.throws(() => answerOpenQuestion(dir, { id: "a", question: "verde", decision: "verde", userSaid: "verde" }), /Nothing in the open questions/);
  assert.equal(answerOpenQuestion(dir, { id: "a", question: "cor", decision: "verde", userSaid: "verde" }).answered, "Qual cor?");
  assert.throws(() => captureMemory(dir, { id: "a", type: "decision", text: "y".repeat(450) }), /The note has 450 characters \(limit 400\)/);
  assert.equal(captureMemory(dir, { id: "a", type: "decision", text: "y".repeat(450), userSaid: "sim" }).type, "decision");
});

test("f2 review #10/#11: recall orders same-day lines by file position, keeps 1-character terms, and the header counts cards", () => {
  const { dir } = seed();
  createItem(dir, { id: "r", title: "Rodadas", summary: "Planos" });
  createItem(dir, { id: "t", title: "Planos de entrega", summary: "S" });
  const day = new Date(2026, 11, 5);
  captureMemory(dir, { id: "r", type: "info", text: "Entrega da fase 2 primeiro", now: day });
  captureMemory(dir, { id: "r", type: "info", text: "Entrega da fase 3", now: day });
  captureMemory(dir, { id: "r", type: "info", text: "Entrega da fase 2 depois", now: day });
  const res = recallMemory(dir, { query: "fase 2" });
  assert.deepEqual(res.terms, ["fase", "2"]);
  // Any term matches (f7 #7): lines with every term first, then by file position.
  assert.deepEqual(res.groups[0].lines.map((l) => l.text), ["Entrega da fase 2 depois.", "Entrega da fase 2 primeiro.", "Entrega da fase 3."]);
  assert.equal(recallMemory(dir, { query: "3" }).count, 1);
  const out = runCli(["recall", "planos", "--cards", "--repo", dir]).out;
  assert.match(out.split("\n")[0], /^recall "planos": 0 line\(s\) in 0 card\(s\); 2 card\(s\) matched by title\/summary only$/);
  assert.match(runCli(["recall", "entrega", "--cards", "--repo", dir]).out.split("\n")[0], /3 line\(s\) in 1 card\(s\); 1 card\(s\) matched by title\/summary only$/);
});

// --- Last round of the phase 2 review ----------------------------------------------------------------


test("f2 last #3/#4: imported typed decisions move into ## Decisions; duplicate or taken ids are regenerated", () => {
  const { dir } = seed();
  createItem(dir, { id: "own", title: "O", summary: "S" });
  const taken = captureMemory(dir, { id: "own", type: "info", text: "Já existe" }).memoryId;
  const body = [
    "Intro.",
    `- 2026-12-01: [decision] Na intro. (agent, cli) ^${taken}`,
    "",
    "## Notes",
    "- 2026-12-01: [info] Primeira. (agent, cli) ^dupa",
    "- 2026-12-01: [info] Repetida. (agent, cli) ^dupa",
    `- ~~2026-12-01: [watch] Velha. (agent, cli) ^${taken}~~ → ^dupa`,
  ].join("\n");
  createItem(dir, { id: "imp", title: "I", summary: "S", body, userSaid: "sim" });
  const item = readItem(dir, "imp");
  assert.equal(item.decisions.length, 1);
  assert.match(item.decisions[0], /\[decision\] Na intro\./);
  assert.equal(item.context, "Intro.");
  const ids = [...collectMemoryIds(dir)];
  const all = [...readItem(dir, "own").memory, ...item.memory].map((e) => e.id);
  assert.equal(new Set(all).size, all.length, `ids unique: ${all.join(",")}`);
  assert.notEqual(item.decisions[0].match(/\^([a-z0-9]{4}) #s\d+$/)[1], taken);
  assert.deepEqual(item.memory.filter((e) => e.section === "notes").map((e) => e.id).slice(0, 1), ["dupa"], "the first use keeps its free id");
  assert.equal(item.memory.at(-1).replacedBy, "dupa", "a pointer to a body id stays");
  assert.ok(ids.length >= 5);
  // A typed decision brought by the body is visible to recall and counts for the shape.
  assert.equal(recallMemory(dir, { query: "intro", type: "decision" }).count, 1);
  assert.equal(readItem(dir, "imp").seq, 1, "an imported decision takes a seq");
  assert.equal(shapeItem(dir, { id: "imp", text: "x" }).design_seq, 2);
});

test("f2 last #6: the recall header counts the inbox apart from cards", () => {
  const { dir } = seed();
  createItem(dir, { id: "h", title: "H", summary: "S" });
  captureMemory(dir, { id: "h", type: "info", text: "Cache por chave" });
  captureMemory(dir, { type: "info", text: "Cache no CDN" });
  const res = recallMemory(dir, { query: "cache" });
  assert.deepEqual([res.count, res.withLines, res.inbox], [2, 1, 1]);
  assert.match(runCli(["recall", "cache", "--repo", dir]).out.split("\n")[0], /^recall "cache": 2 line\(s\) in 1 card\(s\) and the inbox$/);
  captureMemory(dir, { id: "h", type: "info", text: "Só no cartão: chave" });
  assert.match(runCli(["recall", "chave", "--repo", dir]).out.split("\n")[0], /^recall "chave": 2 line\(s\) in 1 card\(s\)$/);
});

// --- Phase 3: links, merge, similar cards, focus ----------------------------------------------------


test("links: the agent proposes (pending), the user confirms; with --user-said it is confirmed at once", () => {
  const { dir } = seed();
  for (const id of ["a", "b", "c"]) createItem(dir, { id, title: id.toUpperCase(), summary: `Resumo ${id}` });
  const pending = linkItems(dir, { id: "b", type: "follows", other: "a", why: "second step of a" });
  assert.equal(pending.state, "pending");
  assert.deepEqual(readItem(dir, "b").linksPending, [{ type: "follows", id: "a" }]);
  assert.deepEqual(readItem(dir, "b").follows, []);
  assert.match(fs.readFileSync(itemFile(dir, "b"), "utf8"), /links_pending:\n {2}- "follows:a"/);
  // One Log line in both cards, same style as stage changes.
  assert.ok(readItem(dir, "b").log.includes("%s: link proposed follows a by=agent via=cli — second step of a".replace("%s", todayIso())));
  assert.match(readItem(dir, "a").log.at(-1), /: link proposed followed-by b by=agent via=cli — second step of a$/);
  // The pending link shows in both cards, as pending, not as a link.
  const show = JSON.parse(runCli(["show", "a", "--json", "--repo", dir]).out).item.links;
  assert.deepEqual(show.pending.map((l) => [l.type, l.direction, l.id]), [["follows", "in", "b"]]);
  assert.deepEqual(show.followedBy, []);
  // Only the user confirms.
  assert.throws(() => linkItems(dir, { id: "b", type: "follows", other: "a", confirm: true }), /the user's decision/);
  const ok = linkItems(dir, { id: "b", type: "follows", other: "a", confirm: true, userSaid: "sim, é continuação" });
  assert.equal(ok.state, "confirmed");
  assert.deepEqual(readItem(dir, "b").follows, ["a"]);
  assert.deepEqual(readItem(dir, "b").linksPending, []);
  assert.match(readItem(dir, "b").log.at(-1), /link confirmed follows a by=user via=chat "sim, é continuação"$/);
  const links = JSON.parse(runCli(["show", "a", "--json", "--repo", dir]).out).item.links;
  assert.deepEqual(links.followedBy.map((r) => r.id), ["b"]);
  assert.match(runCli(["show", "a", "--repo", dir]).out, /Followed by: b/);
  // Directly confirmed when the user says it; related is symmetric.
  const rel = runCli(["link", "a", "--related", "c", "--why", "same login flow", "--user-said", "sim, ligue", "--repo", dir]);
  assert.match(rel.out, /a related c: confirmed/);
  assert.deepEqual([readItem(dir, "a").related, readItem(dir, "c").related], [["c"], ["a"]]);
  // Reject drops the proposal and says so in the Log.
  linkItems(dir, { id: "c", type: "follows", other: "b", why: "maybe" });
  linkItems(dir, { id: "c", type: "follows", other: "b", reject: true, userSaid: "não" });
  assert.deepEqual(readItem(dir, "c").linksPending, []);
  assert.match(readItem(dir, "b").log.at(-1), /link rejected followed-by c by=user via=chat "não"$/);
  // The board is the user: a link added there is confirmed.
  linkItems(dir, { id: "c", type: "related", other: "b", why: "board", source: "ui" });
  assert.deepEqual(readItem(dir, "c").related.sort(), ["a", "b"]);
});

test("links: refuses self, duplicates, unknown ids, missing reason and follows cycles", () => {
  const { dir } = seed();
  for (const id of ["a", "b", "c"]) createItem(dir, { id, title: id, summary: "S" });
  const U = { userSaid: SAID };
  assert.throws(() => linkItems(dir, { id: "a", type: "follows", other: "a", why: "x", ...U }), /cannot link to itself/);
  assert.throws(() => linkItems(dir, { id: "a", type: "follows", other: "zz", why: "x", ...U }), /not found/);
  assert.throws(() => linkItems(dir, { id: "a", type: "follows", other: "b", ...U }), /needs --why/);
  assert.throws(() => linkItems(dir, { id: "a", type: "sibling", other: "b", why: "x", ...U }), /link type/);
  linkItems(dir, { id: "b", type: "follows", other: "a", why: "x", ...U });
  assert.throws(() => linkItems(dir, { id: "b", type: "follows", other: "a", why: "x", ...U }), /already linked/);
  linkItems(dir, { id: "c", type: "follows", other: "b", why: "x", ...U });
  // a -> c would close a -> c -> b -> a ; so would a pending-then-confirmed one.
  assert.throws(() => linkItems(dir, { id: "a", type: "follows", other: "c", why: "x", ...U }), /cycle/);
  assert.throws(() => linkItems(dir, { id: "a", type: "follows", other: "b", why: "x", ...U }), /cycle/);
  linkItems(dir, { id: "a", type: "related", other: "b", why: "x" });
  assert.throws(() => linkItems(dir, { id: "b", type: "related", other: "a", why: "x" }), /already pending/);
  assert.throws(() => runCli(["link", "a", "--follows", "b", "--related", "c", "--why", "x", "--repo", dir]), /not both/);
  // Cards were not touched by the refusals.
  assert.deepEqual(readItem(dir, "a").follows, []);
});

test("links: remove needs a reason; a confirmed link is the user's to remove; pending can be withdrawn", () => {
  const { dir } = seed();
  for (const id of ["a", "b"]) createItem(dir, { id, title: id, summary: "S" });
  linkItems(dir, { id: "b", type: "follows", other: "a", why: "x", userSaid: SAID });
  assert.throws(() => linkItems(dir, { id: "b", type: "follows", other: "a", remove: true, userSaid: SAID }), /needs --why/);
  assert.throws(() => linkItems(dir, { id: "b", type: "follows", other: "a", remove: true, why: "wrong" }), /the user's decision/);
  // Only the stated direction: "a follows b" is not the link that exists.
  assert.throws(() => linkItems(dir, { id: "a", type: "follows", other: "b", remove: true, why: "wrong card", userSaid: SAID }), /no follows link to remove/);
  assert.deepEqual(readItem(dir, "b").follows, ["a"]);
  linkItems(dir, { id: "b", type: "follows", other: "a", remove: true, why: "wrong card", userSaid: SAID });
  assert.deepEqual(readItem(dir, "b").follows, []);
  assert.match(readItem(dir, "a").log.at(-1), /link removed followed-by b by=user via=chat ".*" — wrong card$/);
  linkItems(dir, { id: "a", type: "related", other: "b", why: "maybe" });
  linkItems(dir, { id: "a", type: "related", other: "b", remove: true, why: "withdrawn" });
  assert.deepEqual(readItem(dir, "a").linksPending, []);
  assert.throws(() => linkItems(dir, { id: "a", type: "related", other: "b", remove: true, why: "x" }), /no related link to remove/);
});

test("brief: confirmed links and merged origins give up to 5 context lines with their card; pending never appears", () => {
  const { dir } = seed();
  for (const id of ["main", "prev", "kin", "pend", "gone"]) createItem(dir, { id, title: id, summary: `Resumo de ${id}` });
  captureMemory(dir, { id: "prev", type: "decision", text: "Login só por e-mail", userSaid: SAID, now: new Date(2026, 11, 3) });
  captureMemory(dir, { id: "prev", type: "watch", text: "Conferir o fluxo no iPhone", now: new Date(2026, 11, 5) });
  captureMemory(dir, { id: "kin", type: "decision", text: "Sem cadastro", userSaid: SAID, now: new Date(2026, 11, 9) });
  captureMemory(dir, { id: "pend", type: "decision", text: "Segredo pendente", userSaid: SAID });
  captureMemory(dir, { id: "gone", type: "decision", text: "Decisão da origem", userSaid: SAID, now: new Date(2026, 11, 7) });
  linkItems(dir, { id: "main", type: "follows", other: "prev", why: "x", userSaid: SAID });
  linkItems(dir, { id: "main", type: "related", other: "kin", why: "x", userSaid: SAID });
  linkItems(dir, { id: "main", type: "related", other: "pend", why: "x" }); // pending
  mergeItems(dir, { origin: "gone", into: "main", userSaid: SAID });
  const ctx = briefItem(dir, "main").context;
  assert.deepEqual(ctx.map((c) => [c.card, c.rel, c.type]), [["kin", "related", "decision"], ["gone", "merged", "decision"], ["prev", "follows", "watch"], ["prev", "follows", "decision"]]);
  assert.ok(!ctx.some((c) => c.card === "pend" || /Segredo/.test(c.text)));
  const text = runCli(["brief", "main", "--repo", dir]).out;
  assert.match(text, /Context from linked cards:\n {2}- kin \(related\): Sem cadastro/);
  // The other side sees the follows link too (followed-by), still not the pending one.
  assert.deepEqual(briefItem(dir, "prev").context.map((c) => [c.card, c.rel]), [["main", "followed-by"]]);
  assert.deepEqual(briefItem(dir, "pend").context, [], "a pending link gives no context to either card");
  // Confirming makes it appear.
  linkItems(dir, { id: "main", type: "related", other: "pend", confirm: true, userSaid: SAID });
  assert.ok(briefItem(dir, "main").context.some((c) => c.card === "pend"));
  // Never more than 5.
  for (const id of ["x1", "x2", "x3", "x4"]) {
    createItem(dir, { id, title: id, summary: "S" });
    captureMemory(dir, { id, type: "decision", text: `Decisão ${id}`, userSaid: SAID });
    linkItems(dir, { id: "main", type: "related", other: id, why: "x", userSaid: SAID });
  }
  assert.equal(briefItem(dir, "main").context.length, 5);
});

test("merge into idea/shaping: content enters the target, decisions stay and are referenced, origin archived; dry-run writes nothing", () => {
  const { dir } = seed();
  createItem(dir, { id: "tgt", title: "Alvo", summary: "Resumo do alvo", status: "shaping", userSaid: SAID });
  createItem(dir, { id: "org", title: "Origem", summary: "Problema da origem", body: "## Open Questions\n- [ ] Qual plano? — options: a | b\n- [ ] Pergunta repetida" });
  addOpenQuestion(dir, { id: "tgt", question: "Pergunta repetida" });
  const dec = captureMemory(dir, { id: "org", type: "decision", text: "Só web", userSaid: SAID });
  const before = ledgerBytes(dir);
  const dry = runCli(["merge", "org", "--into", "tgt", "--dry-run", "--repo", dir, "--json"]);
  const plan = JSON.parse(dry.out);
  assert.equal(plan.dryRun, true);
  assert.equal(plan.rule, "content");
  assert.ok(plan.changes.some((c) => /^tgt: open question \[ \] Qual plano\? — options: a \| b$/.test(c)))
  assert.ok(plan.changes.includes("tgt: note " + `${plan.changes.find((c) => c.startsWith("tgt: note ")).slice(10)}`));
  assert.ok(plan.changes.some((c) => /^tgt: note \d{4}-\d{2}-\d{2}: \[info\] merged from org: Problema da origem\. \(user, chat "…"\) \^new #s1$/.test(c)), "full summary, exactly as written (attribution included)");
  assert.ok(plan.changes.includes("tgt: seq 1 (merged org)"), "no Design yet: nothing becomes outdated");
  assert.ok(plan.changes.some((c) => /org: idea -> archived/.test(c)));
  assert.equal(ledgerBytes(dir), before, "dry-run writes nothing");
  assert.equal(fs.existsSync(path.join(dir, ".kondo", ".cache", "activity.jsonl")) && fs.readFileSync(path.join(dir, ".kondo", ".cache", "activity.jsonl"), "utf8").includes('"merge"'), false);
  // The user's words are needed to merge for real.
  assert.throws(() => runCli(["merge", "org", "--into", "tgt", "--repo", dir]), /the user's decision/);
  assert.equal(ledgerBytes(dir), before);
  const res = runCli(["merge", "org", "--into", "tgt", "--user-said", "sim, junte", "--repo", dir]);
  assert.match(res.out, /Merged org into tgt \(content\)/);
  const t = readItem(dir, "tgt");
  assert.equal(t.status, "shaping");
  assert.deepEqual(t.openQuestions, ["Pergunta repetida", "Qual plano?"], "open questions copied once");
  assert.deepEqual(t.questions.find((q) => q.text === "Qual plano?").options, ["a", "b"]);
  assert.deepEqual(t.decisions, [], "decisions are not copied");
  const notes = t.notes.map((n) => parseMemoryLine(n, "info"));
  assert.ok(notes.some((n) => n.text === "merged from org: Problema da origem." || n.text === "merged from org: Problema da origem"));
  assert.ok(notes.some((n) => n.text === `merged from org (decisions there: ^${dec.memoryId}).` && n.by === "user" && n.via === "chat"));
  const o = readItem(dir, "org");
  assert.equal(o.status, "archived");
  assert.equal(o.mergedInto, "tgt");
  assert.equal(o.dir, ".kondo/cards/tgt/merged/org", "the origin's folder moves into the target's merged/");
  assert.ok(fs.existsSync(path.join(dir, ".kondo", "cards", "tgt", "merged", "org", "org.md")));
  assert.equal(fs.existsSync(path.join(dir, ".kondo", "cards", "org")), false);
  assert.equal(cardPaths(dir, "org").card, path.join(dir, ".kondo", "cards", "tgt", "merged", "org", "org.md"));
  assert.doesNotMatch(fs.readFileSync(cardPaths(dir, "org").card, "utf8"), /merged_into/, "the location is the record");
  assert.deepEqual(readItems(dir).map((i) => i.id).sort(), ["tgt"], "a merged card is not top-level");
  assert.deepEqual(readItems(dir, { merged: true }).map((i) => i.id).sort(), ["org", "tgt"]);
  assert.deepEqual(getItemDetail(dir, "tgt").item.mergedFrom, ["org"]);
  assert.deepEqual(getItemDetail(dir, "org").item.allowedMoves, [], "a merged card is not reopened");
  assert.throws(() => moveItem(dir, { id: "org", to: "idea", note: "volta" }), /was merged into "tgt".*Open a new card that follows "tgt"/);
  assert.match(o.log.at(-1), /: idea -> archived by=user via=chat "sim, junte" — merged into tgt$/);
  assert.equal(recallMemory(dir, { query: "web" }).groups[0].id, "org", "the origin's decisions stay consultable");
  assert.equal(checkDrift(dir).errors.length, 0);
  // Origin archived or done, itself, or an archived target are refused.
  assert.throws(() => mergeItems(dir, { origin: "org", into: "tgt", userSaid: SAID }), /is archived: only active/);
  assert.throws(() => mergeItems(dir, { origin: "tgt", into: "tgt", userSaid: SAID }), /into itself/);
  createItem(dir, { id: "o2", title: "O2", summary: "S" });
  assert.throws(() => mergeItems(dir, { origin: "o2", into: "org", userSaid: SAID }), /"org" is archived/);
});

test("merge into ready: same content move, the target goes back to shaping and the seq makes its Design outdated", () => {
  const { dir } = seed();
  makeReady(dir, "rdy");
  assert.equal(shapeOutdated(dir, readItem(dir, "rdy")), false);
  createItem(dir, { id: "org", title: "Origem", summary: "Problema novo", body: "## Open Questions\n- [ ] E o mobile?" });
  const before = ledgerBytes(dir);
  const plan = mergeItems(dir, { origin: "org", into: "rdy", dryRun: true });
  assert.ok(plan.changes.some((c) => c.startsWith("rdy: ready -> shaping (merged org)")));
  assert.ok(plan.changes.includes("rdy: seq 2 (merged org); .kondo/cards/rdy/design.md becomes outdated (kondo shape rdy)"));
  assert.ok(plan.changes.includes("org: folder .kondo/cards/org/ moves to .kondo/cards/rdy/merged/org/"));
  assert.equal(plan.targetAfter, "shaping");
  assert.equal(ledgerBytes(dir), before);
  assert.equal(readItem(dir, "rdy").seq, 1, "dry-run bumps nothing");
  mergeItems(dir, { origin: "org", into: "rdy", userSaid: SAID });
  const t = readItem(dir, "rdy");
  assert.equal(t.status, "shaping");
  assert.equal(t.rank, null);
  assert.match(t.log.at(-1), /: ready -> shaping by=user via=chat "ok, pode seguir" — merged org$/);
  assert.deepEqual(t.openQuestions, ["E o mobile?"]);
  assert.equal(readItem(dir, "org").status, "archived");
  const design = readDesign(dir, "rdy");
  assert.deepEqual([t.seq, design.seq, design.text], [2, 1, "Shape."], "the merge bumps the target's seq; the Design text is untouched");
  assert.match(fs.readFileSync(itemFile(dir, "rdy"), "utf8"), /^seq: 2$/m);
  assert.equal(shapeOutdated(dir, t), true);
  assert.ok(!fs.readFileSync(path.join(cardDir(dir, "rdy"), "design.md"), "utf8").includes("outdated"), "no flag in the Design file");
  assert.match(checkDrift(dir).warnings.find((w) => w.item === "rdy" && w.code === "design_outdated").message, /kondo shape rdy/);
  answerOpenQuestion(dir, { id: "rdy", decision: "Sim", userSaid: SAID });
  assert.throws(() => moveItem(dir, { id: "rdy", to: "ready" }), /Design is outdated \(2 change/);
  shapeItem(dir, { id: "rdy", text: "Shaped again." });
  assert.equal(readDesign(dir, "rdy").seq, 4);
  planItem(dir, { id: "rdy", text: PLAN });
  assert.equal(moveItem(dir, { id: "rdy", to: "ready" }).to, "ready");
});

test("merge into building/review/done: no content moves; the origin stays and follows the target (choice documented)", () => {
  const { dir, sha } = makeTempGitRepo();
  initKondo(dir);
  makeBuilding(dir, "bld");
  makeReview(dir, "rev", sha);
  makeReview(dir, "dn", sha);
  moveItem(dir, { id: "dn", to: "done", userSaid: "aprovado" });
  for (const target of ["bld", "rev", "dn"]) {
    const id = `o-${target}`;
    createItem(dir, { id, title: id, summary: "Ideia nova", body: "## Open Questions\n- [ ] Algo?" });
    const before = ledgerBytes(dir);
    const plan = mergeItems(dir, { origin: id, into: target, dryRun: true });
    assert.equal(plan.rule, "follow-up");
    assert.equal(ledgerBytes(dir), before);
    mergeItems(dir, { origin: id, into: target, userSaid: SAID });
    const o = readItem(dir, id);
    assert.equal(o.status, "idea", "the origin is not archived");
    assert.deepEqual(o.follows, [target]);
    assert.equal(o.mergedInto, "");
    assert.match(o.log.at(-1), new RegExp(`link added follows ${target} by=user via=chat`));
    assert.deepEqual(readItem(dir, target).openQuestions, [], "nothing copied into work underway");
    assert.equal(readItem(dir, target).status, target === "bld" ? "building" : target === "rev" ? "review" : "done");
  }
  // Already following: refused (and a target that follows the origin would be a cycle).
  assert.throws(() => mergeItems(dir, { origin: "o-bld", into: "bld", userSaid: SAID }), /already linked/);
  makeBuilding(dir, "bld2");
  createItem(dir, { id: "early", title: "Early", summary: "S" });
  linkItems(dir, { id: "bld2", type: "follows", other: "early", why: "x", userSaid: SAID });
  assert.throws(() => mergeItems(dir, { origin: "early", into: "bld2", userSaid: SAID }), /cycle/);
});

test("new shows up to 3 similar cards with the merge rule that applies, in --json as similar; it never blocks", () => {
  const { dir, sha } = makeTempGitRepo();
  initKondo(dir);
  createItem(dir, { id: "idea-login", title: "Login por link mágico", summary: "Entrar por e-mail sem senha" });
  createItem(dir, { id: "shape-login", title: "Login social", summary: "Entrar com conta Google no login", status: "shaping", userSaid: SAID });
  makeBuilding(dir, "bld-login", { title: "Login com e-mail e senha", summary: "Tela de login e cadastro" });
  makeReady(dir, "rdy-login", { title: "Login rápido", summary: "Entrar com login salvo" });
  createItem(dir, { id: "other", title: "Relatórios", summary: "Exportar PDF" });
  createItem(dir, { id: "old", title: "Login antigo", summary: "Sem relação" });
  moveItem(dir, { id: "old", to: "archived", note: "obsoleto" });
  const res = JSON.parse(runCli(["new", "novo-login", "--title", "Login por e-mail", "--summary", "Entrar no login com e-mail e senha", "--repo", dir, "--json"]).out);
  assert.equal(res.item.id, "novo-login", "creation is never blocked");
  assert.ok(res.similar.length <= 3 && res.similar.length >= 2);
  assert.ok(!res.similar.some((s) => s.id === "other" || s.id === "novo-login"));
  assert.ok(!res.similar.some((s) => s.id === "old"), "archived cards need a strong match");
  const byId = Object.fromEntries(res.similar.map((s) => [s.id, s.rule]));
  if (byId["bld-login"]) assert.equal(byId["bld-login"], "bld-login is building: a follow-up card");
  const idea = similarCards(dir, { title: "Login por link", summary: "Entrar por e-mail sem senha" }).find((s) => s.id === "idea-login");
  assert.equal(idea.rule, "merge into idea-login: content enters idea-login");
  assert.match(similarCards(dir, { title: "Login rápido", summary: "Entrar com login salvo", exclude: "rdy-login" })[0].rule, /^merge into|is building/);
  const text = runCli(["new", "n2", "--title", "Login por link mágico", "--summary", "Entrar por e-mail sem senha", "--repo", dir]).out;
  assert.match(text, /Similar cards:\n {2}- idea-login \(idea\): .* — merge into idea-login: content enters idea-login/);
  assert.equal(similarCards(dir, { title: "Zzz", summary: "Qqq" }).length, 0);
  assert.equal(readItem(dir, "n2").status, "idea");
});

test("focus: marks a card as active for 15 min (kind focus), apart from writes (kind write); it expires", () => {
  const { dir } = seed();
  createItem(dir, { id: "a", title: "A", summary: "S" });
  createItem(dir, { id: "b", title: "B", summary: "S" });
  const t0 = new Date();
  focusItem(dir, { id: "a", now: t0 });
  const log = fs.readFileSync(path.join(dir, ".kondo", ".cache", "activity.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(log.filter((e) => e.item === "a").map((e) => e.kind), ["write", "focus"], "the CLI write of new is kind write");
  const at = (min) => new Date(t0.getTime() + min * 60_000);
  const act = (id, now) => getItemDetail(dir, id, { now }).item.activity;
  assert.deepEqual(act("a", at(14)), { kind: "focus", at: t0.toISOString() });
  assert.equal(act("a", at(16)), undefined, "expired after 15 minutes");
  assert.equal(act("b", at(0)).kind, "write", "a write made just now (new) also marks the card");
  assert.equal(act("b", at(20)), undefined);
  const st = getStatus(dir, { now: at(1) });
  assert.equal(JSON.parse(JSON.stringify(st)).needsYou.decide.length, 0);
  moveItem(dir, { id: "a", to: "shaping", userSaid: SAID, now: at(3) });
  assert.equal(act("a", at(4)).kind, "write", "the latest event wins");
  // Not a change for "changes", and reading never counts.
  assert.ok(!readChanges(dir, { all: true }).events.some((e) => e.kind === "focus"));
  runCli(["show", "b", "--repo", dir]);
  const cli = JSON.parse(runCli(["focus", "b", "--json", "--repo", dir]).out);
  assert.equal(cli.kind, "focus");
  assert.match(runCli(["show", "b", "--repo", dir]).out, /Active: focus at \d\d:\d\d UTC/);
  assert.throws(() => focusItem(dir, { id: "zz" }), /not found/);
  // Status lists the activity of the cards it shows.
  makeBuilding(dir, "w");
  assert.equal(JSON.parse(runCli(["status", "--json", "--repo", dir]).out).building.find((i) => i.id === "w").activity.kind, "write");
});

test("check: link_pending after 7 days, broken links and follows cycles are errors", () => {
  const { dir } = seed();
  for (const id of ["a", "b", "c"]) createItem(dir, { id, title: id, summary: "S" });
  linkItems(dir, { id: "b", type: "follows", other: "a", why: "x", now: new Date(2026, 11, 1) });
  const warn = (now) => checkDrift(dir, { now }).warnings.filter((w) => w.code === "link_pending");
  assert.equal(warn(new Date(2026, 11, 8)).length, 0, "7 days is still fine");
  assert.match(warn(new Date(2026, 11, 9))[0].message, /follows link to "a" has waited 8 days/);
  assert.equal(warn(new Date(2026, 11, 9))[0].item, "b");
  // Hand edits: unknown id and a cycle.
  const edit = (id, fn) => fs.writeFileSync(itemFile(dir, id), fn(fs.readFileSync(itemFile(dir, id), "utf8")));
  edit("c", (t) => t.replace("status: idea", "status: idea\nfollows:\n  - ghost\n  - c"));
  let errors = checkDrift(dir).errors.filter((e) => e.item === "c");
  assert.deepEqual(errors.map((e) => e.code), ["broken_link", "broken_link"]);
  edit("c", (t) => t.replace("follows:\n  - ghost\n  - c", "follows:\n  - b"));
  edit("b", (t) => t.replace(/links_pending:\n.*\n/, "follows:\n  - c\n"));
  edit("a", (t) => t.replace("status: idea", "status: idea\nfollows: [c]"));
  errors = checkDrift(dir).errors.filter((e) => e.code === "follows_cycle");
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /^follows cycle: b -> c -> b$/);
  assert.equal(checkDrift(dir).ok, false);
  edit("b", (t) => t.replace("follows:\n  - c\n", ""));
  assert.equal(checkDrift(dir).errors.length, 0);
  edit("a", (t) => t.replace("status: idea\nfollows: [c]", "status: idea"));
  assert.equal(checkDrift(dir).errors.length, 0);
});

test("server: link (add/confirm/reject/remove), merge with dry-run and focus are board actions by the user", async () => {
  const { dir } = seed();
  for (const id of ["a", "b", "c"]) createItem(dir, { id, title: id, summary: "S" });
  linkItems(dir, { id: "b", type: "follows", other: "a", why: "agent idea" });
  const { csrfToken, handle } = makeHandler(dir);
  const mut = (url, body) => mutate(handle, csrfToken, "POST", url, body);
  assert.equal((await mut("/api/items/b/link", { type: "follows", other: "a", action: "confirm" })).status, 200);
  assert.deepEqual(readItem(dir, "b").follows, ["a"]);
  assert.match(readItem(dir, "b").log.at(-1), /link confirmed follows a by=user via=board/);
  const added = await mut("/api/items/c/link", { type: "related", other: "a", why: "same subject" });
  assert.equal(added.status, 200);
  assert.equal(added.json.result.state, "confirmed");
  assert.equal((await mut("/api/items/c/link", { type: "related", other: "a", action: "remove", why: "no" })).status, 200);
  assert.equal((await mut("/api/items/c/link", { type: "related", other: "a", action: "explode" })).status, 400);
  assert.equal((await mut("/api/items/c/link", { type: "follows", other: "c", why: "x" })).status, 422);
  const before = ledgerBytes(dir);
  const dry = await mut("/api/items/c/merge", { into: "a", dryRun: true });
  assert.equal(dry.status, 200);
  assert.equal(dry.json.result.dryRun, true);
  assert.equal(ledgerBytes(dir), before);
  const real = await mut("/api/items/c/merge", { into: "a" });
  assert.equal(real.status, 200);
  assert.match(readItem(dir, "c").log.at(-1), /idea -> archived by=user via=board — merged into a$/);
  assert.equal((await mut("/api/items/a/merge", { into: "a" })).status, 422);
  const focus = await mut("/api/items/b/focus", {});
  assert.equal(focus.status, 200);
  assert.equal(focus.json.result.kind, "focus");
  assert.equal((await mut("/api/items/zz/focus", {})).status, 404);
});

test("f3 fixes: importBodyMemory ignores fenced code; a legacy decision ending in ^id is stamped before the id", () => {
  const { dir } = seed();
  const body = [
    "Texto.",
    "",
    "```md",
    "- 2026-12-01: [decision] Exemplo dentro de código. (agent, cli) ^abcd",
    "```",
    "",
    "~~~",
    "- 2026-12-01: [decision] Outro exemplo. (agent, cli)",
    "~~~",
    "",
    "## Notes",
    "- 2026-12-01: [info] Fato real. (agent, cli) ^abce",
  ].join("\n");
  // Without the user's words it is accepted: the fenced lines are not decisions.
  const made = createItem(dir, { id: "fenced", title: "F", summary: "S", body });
  assert.deepEqual(made.item.decisions, []);
  assert.match(fs.readFileSync(itemFile(dir, "fenced"), "utf8"), /```md\n- 2026-12-01: \[decision\] Exemplo dentro de código\. \(agent, cli\) \^abcd\n```/, "fenced text is untouched");
  assert.match(fs.readFileSync(itemFile(dir, "fenced"), "utf8"), /~~~\n- 2026-12-01: \[decision\] Outro exemplo\. \(agent, cli\)\n~~~/);
  // Outside the fence the rule still holds.
  assert.throws(() => createItem(dir, { id: "real", title: "R", summary: "S", body: "```\nx\n```\n\n- 2026-12-01: [decision] Decisão de verdade. (agent, cli)" }), /recorded decisions is the user's decision/);
  // Legacy Decisions line that already ends with ^id.
  const legacy = createItem(dir, { id: "leg", title: "L", summary: "S", body: "## Decisions\n- 2026-11-01: Sem login (legacy) ^q1w2\n- 2026-11-02: Sem rastreio", userSaid: "ok, mantenha" });
  assert.deepEqual(legacy.item.memory.map((e) => [e.text, e.by, e.id]).slice(0, 1), [["Sem login (legacy)", "user", "q1w2"]]);
  assert.match(fs.readFileSync(itemFile(dir, "leg"), "utf8"), /- 2026-11-01: Sem login \(legacy\) — by=user via=chat "ok, mantenha" \^q1w2 #s1\n/);
  assert.equal(legacy.item.memory[1].id, "");
});

// --- Cross review of phase 3 ------------------------------------------------------------------------

test("f3 review #1: mutations run under one write lock, released on success and on error; a stale lock is taken over", () => {
  const { dir } = seed();
  const lock = path.join(dir, ".kondo", ".cache", "write.lock");
  createItem(dir, { id: "a", title: "A", summary: "S" });
  assert.equal(fs.existsSync(lock), false, "released after a write");
  assert.throws(() => linkItems(dir, { id: "a", type: "follows", other: "a", why: "x" }), /itself/);
  assert.equal(fs.existsSync(lock), false, "released after an error");
  // Held by someone else (fresh): the write waits and gives up; nothing is written.
  withWriteLock(dir, () => {
    assert.equal(fs.existsSync(lock), true, "held while the write runs");
    createItem(dir, { id: "nested", title: "N", summary: "S" }); // the same process re-enters
  });
  assert.equal(fs.existsSync(lock), false);
  const age = (sec) => {
    const old = new Date(Date.now() - sec * 1000);
    fs.utimesSync(lock, old, old);
  };
  // Younger than 60 s it is never stale, even with a dead pid (checked by the wait test below being absent: not slept here).
  fs.writeFileSync(lock, `999999:${os.hostname()}:dead`);
  age(120);
  createItem(dir, { id: "b", title: "B", summary: "S" });
  assert.ok(fs.existsSync(itemFile(dir, "b")), "a lock older than 60 s whose pid is dead is taken over");
  assert.equal(fs.existsSync(lock), false);
  // link reads both cards inside the lock: a card changed just before sees its change kept.
  addOpenQuestion(dir, { id: "a", question: "Q?" });
  linkItems(dir, { id: "b", type: "related", other: "a", why: "x", userSaid: SAID });
  assert.deepEqual(readItem(dir, "a").openQuestions, ["Q?"]);
});

test("f3 review #2: fences are tracked over the whole body: ## inside a fence is not a section; fenced Notes are not memory", () => {
  const { dir } = seed();
  const body = ["Intro.", "", "```md", "## Decisions", "- 2026-12-01: [decision] Exemplo. (agent, cli) ^abcd", "```", "", "## Notes", "```", "- 2026-12-01: [info] Dentro do código. (agent, cli) ^abce", "```", "- 2026-12-01: [info] Fora. (agent, cli) ^abcf"].join("\n");
  const made = createItem(dir, { id: "fz", title: "F", summary: "S", body });
  assert.deepEqual(made.item.decisions, []);
  assert.deepEqual(made.item.memory.map((e) => e.id), ["abcf"], "only the unfenced line is memory");
  assert.match(fs.readFileSync(itemFile(dir, "fz"), "utf8"), /```md\n## Decisions\n- 2026-12-01: \[decision\] Exemplo\. \(agent, cli\) \^abcd\n```/);
});

test("f3 review #3: the automatic merge notes do not count as the note on what was checked for review", () => {
  const { dir, sha } = makeTempGitRepo();
  initKondo(dir);
  makeBuilding(dir, "bld");
  createItem(dir, { id: "o", title: "O", summary: "Algo" });
  mergeItems(dir, { origin: "o", into: "bld", userSaid: SAID }); // follow-up: no note
  createItem(dir, { id: "o2", title: "O2", summary: "Algo" });
  makeReady(dir, "rdy");
  mergeItems(dir, { origin: "o2", into: "rdy", userSaid: SAID });
  assert.ok(readItem(dir, "rdy").notes.some((n) => /merged from o2/.test(n)));
  // Put an auto line in a building card and try review: still needs the verification note.
  const f = itemFile(dir, "bld");
  fs.writeFileSync(f, fs.readFileSync(f, "utf8") + "\n## Notes\n- 2026-12-12: [info] merged from o (decisions there: none). (user, chat \"x\") ^zzz1\n");
  assert.throws(() => moveItem(dir, { id: "bld", to: "review", ref: `commit:${sha}` }), /needs a note on what was checked/);
  noteOk: {
    addNote(dir, { id: "bld", note: "Conferido no staging" });
    moveItem(dir, { id: "bld", to: "review", ref: `commit:${sha}` });
    break noteOk;
  }
  assert.equal(readItem(dir, "bld").status, "review");
});

test("f3 review #5: brief follows merged origins transitively (A into B into C: C sees A)", () => {
  const { dir } = seed();
  for (const id of ["a", "b", "c"]) createItem(dir, { id, title: id, summary: `Resumo ${id}` });
  captureMemory(dir, { id: "a", type: "decision", text: "Decisão do A", userSaid: SAID });
  mergeItems(dir, { origin: "a", into: "b", userSaid: SAID });
  mergeItems(dir, { origin: "b", into: "c", userSaid: SAID });
  const cards = briefItem(dir, "c").context.map((x) => x.card);
  assert.ok(cards.includes("a") && cards.includes("b"));
});

test("f3 review #6/#7/#8: merge skips questions the target already answered; dry-run shows every question with options; legacy decisions are counted", () => {
  const { dir } = seed();
  createItem(dir, { id: "tgt", title: "T", summary: "S", status: "shaping", userSaid: SAID, body: "## Open Questions\n- [ ] Já respondida?" });
  answerOpenQuestion(dir, { id: "tgt", question: "Já respondida?", decision: "sim", userSaid: SAID });
  createItem(dir, { id: "org", title: "O", summary: "Resumo", body: "## Open Questions\n- [ ] Já respondida? — options: x | y\n- [ ] Nova? — options: p | q\n\n## Decisions\n- 2026-11-01: Legada sem id" , userSaid: SAID });
  captureMemory(dir, { id: "org", type: "decision", text: "Com id", userSaid: SAID });
  const plan = mergeItems(dir, { origin: "org", into: "tgt", dryRun: true });
  assert.ok(plan.changes.some((c) => c === "tgt: open question [ ] Nova? — options: p | q"));
  assert.ok(!plan.changes.some((c) => /Já respondida/.test(c)));
  assert.ok(plan.changes.some((c) => /\(decisions there: \^[a-z0-9]{4}, 1 without id\)/.test(c)));
  mergeItems(dir, { origin: "org", into: "tgt", userSaid: SAID });
  assert.deepEqual(readItem(dir, "tgt").openQuestions, ["Nova?"]);
});

test("f3 review #9: similar cards keep 3-letter terms and acronyms, whole words only", () => {
  const { dir } = seed();
  createItem(dir, { id: "sso", title: "Entrada via SSO", summary: "Login corporativo com SSO" });
  createItem(dir, { id: "pass", title: "Passos do tutorial", summary: "Guia" });
  // Two distinct shared terms (f7 #8): "sso" and "corporativo".
  const found = similarCards(dir, { title: "Suporte a SSO", summary: "SSO corporativo para empresas" }).map((s) => s.id);
  assert.deepEqual(found, ["sso"]);
});

test("f3 review #10: status --all --json lists every item with activity; link and merge mark both cards; focus is not a pending board change", () => {
  const { dir } = seed();
  for (const id of ["a", "b", "c"]) createItem(dir, { id, title: id, summary: "S" });
  linkItems(dir, { id: "a", type: "related", other: "b", why: "x", userSaid: SAID });
  const all = JSON.parse(runCli(["status", "--all", "--json", "--repo", dir]).out);
  assert.deepEqual(all.items.map((i) => i.id), ["a", "b", "c"]);
  assert.ok(all.items.every((i) => i.activity.kind === "write"));
  const events = fs.readFileSync(path.join(dir, ".kondo", ".cache", "activity.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.deepEqual(events.filter((e) => e.action === "link").map((e) => e.item), ["a", "b"]);
  mergeItems(dir, { origin: "c", into: "a", userSaid: SAID });
  assert.equal(fs.readFileSync(path.join(dir, ".kondo", ".cache", "activity.jsonl"), "utf8").split("\n").filter((l) => l.includes('"merge"')).length, 2);
  const before = getStatus(dir).unreadUiChanges;
  focusItem(dir, { id: "a", source: "ui" });
  assert.equal(getStatus(dir).unreadUiChanges, before);
  // Stamping a legacy decision with trailing spaces still puts the attribution before ^id.
  const made = createItem(dir, { id: "ws", title: "W", summary: "S", body: "## Decisions\n- 2026-11-01: Sem login ^q1w2   ", userSaid: "ok" });
  assert.equal(made.item.memory[0].id, "q1w2");
  assert.equal(made.item.memory[0].by, "user");
});

// --- Final round of the phase 3 review ---------------------------------------------------------------

test("f3 final #1/#2: only the holder releases the lock; re-entry is per repo", () => {
  const a = seed().dir;
  const b = seed().dir;
  const lockA = path.join(a, ".kondo", ".cache", "write.lock");
  withWriteLock(a, () => {
    assert.match(fs.readFileSync(lockA, "utf8"), new RegExp(`^${process.pid}:`));
    // Someone replaced the lock (took it over): we must not delete theirs.
    fs.writeFileSync(lockA, "1:otherhost:theirs");
    // A write in another repo takes that repo's own lock, not the held one.
    createItem(b, { id: "x", title: "X", summary: "S" });
    assert.ok(fs.existsSync(itemFile(b, "x")));
    assert.equal(fs.existsSync(path.join(b, ".kondo", ".cache", "write.lock")), false);
  });
  assert.equal(fs.readFileSync(lockA, "utf8"), "1:otherhost:theirs", "not released: the token is not ours");
});

test("f3 final #3: a fence closes with the same char and at least the same length; fenced notes do not verify review", () => {
  const body = ["````md", "```", "## Decisions", "```", "## Notes", "````", "", "## Notes", "- 2026-12-01: [info] Real. (agent, cli) ^abcd"].join("\n");
  const { sections } = splitSections(body);
  assert.deepEqual(sections.map((x) => x.key), ["notes"], "the shorter ``` does not close a ```` fence");
  assert.deepEqual(extractNotes("## Notes\n```\n- 2026-12-01: [info] Dentro. (agent, cli)\n```\n- fora"), ["fora"]);
});

test("f3 final #4: merged origins are followed to the end of the chain (more than 3 levels), loops are safe", () => {
  const { dir } = seed();
  const ids = ["n0", "n1", "n2", "n3", "n4"];
  for (const id of ids) createItem(dir, { id, title: id, summary: `Resumo ${id}` });
  for (let i = 0; i < 4; i += 1) mergeItems(dir, { origin: ids[i], into: ids[i + 1], userSaid: SAID });
  assert.deepEqual(briefItem(dir, "n4").context.map((c) => c.card).sort(), ["n0", "n1", "n2", "n3"]);
  assert.ok(fs.existsSync(path.join(dir, ".kondo", "cards", "n4", "merged", "n3", "merged", "n2", "merged", "n1", "merged", "n0", "n0.md")), "folders nest");
  assert.equal(readItem(dir, "n0").mergedInto, "n1", "the direct parent folder is the target");
  assert.deepEqual(scanCards(dir).cards.map((c) => c.id).sort(), ids);
  assert.equal(checkDrift(dir).errors.length, 0);
});

test("f3 final #5: only an answered line that starts with the exact question counts", () => {
  const { dir } = seed();
  createItem(dir, { id: "tgt", title: "T", summary: "S", status: "shaping", userSaid: SAID, body: "## Open Questions\n- [ ] Plano grátis?" });
  answerOpenQuestion(dir, { id: "tgt", decision: "mais -> ou menos", userSaid: SAID });
  createItem(dir, { id: "org", title: "O", summary: "S", body: "## Open Questions\n- [ ] Plano grátis?\n- [ ] Plano\n- [ ] mais" });
  mergeItems(dir, { origin: "org", into: "tgt", userSaid: SAID });
  assert.deepEqual(readItem(dir, "tgt").openQuestions, ["Plano", "mais"], "'Plano' and 'mais' are different questions from the answered one");
});

test("f3 final #6: dry-run lists every changed field, notes as the user with ^new, takes no lock and creates no cache", () => {
  const { dir } = seed();
  makeReady(dir, "rdy");
  createItem(dir, { id: "org", title: "O", summary: "S", next: "fazer isso" });
  fs.rmSync(path.join(dir, ".kondo", ".cache"), { recursive: true, force: true });
  const plan = mergeItems(dir, { origin: "org", into: "rdy", dryRun: true });
  assert.equal(fs.existsSync(path.join(dir, ".kondo", ".cache")), false, "no .cache, no lock");
  assert.ok(plan.changes.some((c) => /^rdy: note .*\(user, chat "…"\) \^new$/.test(c)));
  assert.ok(plan.changes.some((c) => /^rdy: ready -> shaping .*rank 1 cleared/.test(c)));
  assert.ok(plan.changes.some((c) => /^org: next cleared \(was "fazer isso"\)/.test(c)));
  assert.ok(plan.changes.some((c) => /org: idea -> archived \(merged into rdy\)/.test(c)));
});

test("f3 final #7: on equal timestamps the later activity line wins; status text marks any stage", () => {
  const { dir } = seed();
  createItem(dir, { id: "a", title: "A", summary: "S" });
  const t = new Date();
  recordActivity(dir, { action: "x", item: "a", now: t });
  recordActivity(dir, { action: "focus", item: "a", kind: "focus", now: t });
  assert.equal(getItemDetail(dir, "a", { now: t }).item.activity.kind, "focus");
  createItem(dir, { id: "b", title: "B", summary: "S" });
  makeReady(dir, "r");
  assert.match(runCli(["status", "--all", "--repo", dir]).out, /- a: A.*\[(write|focus) now\]/);
  assert.match(runCli(["status", "--repo", dir]).out, /- r: r.*\[write now\]/);
});
test("f3 close: lock from another host waits 10 min; fenced checkboxes are not questions", () => {
  const { dir } = seed();
  const lock = path.join(dir, ".kondo", ".cache", "write.lock");
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  fs.writeFileSync(lock, "1:another-host:abc");
  const old = new Date(Date.now() - 120_000);
  fs.utimesSync(lock, old, old);
  // 2 minutes old on another host: not stale. A very old one is taken over.
  const veryOld = new Date(Date.now() - 700_000);
  fs.utimesSync(lock, veryOld, veryOld);
  createItem(dir, { id: "lk", title: "Lk", summary: "S" });
  assert.ok(!fs.existsSync(lock), "released after takeover");
  createItem(dir, { id: "fq", title: "Fq", summary: "S", body: "## Open questions\n\n```\n- [ ] Exemplo?\n```\n- [ ] Real?\n" });
  assert.deepEqual(readItem(dir, "fq").openQuestions, ["Real?"]);
});
test("f3 close 2: an indented ~~~ is code, not a fence; questions after it still count", () => {
  const { dir } = seed();
  createItem(dir, { id: "iq", title: "Iq", summary: "S", body: "## Open questions\n\n    ~~~\n\n- [ ] Real?\n" });
  assert.deepEqual(readItem(dir, "iq").openQuestions, ["Real?"]);
});

// --- kondo 2.0 fase 5b: check --strict, init --hooks, inbox_pending ------------------------------

const KONDO_CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), "kondo.mjs");

function commitAll(dir, msg) {
  execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", msg], { cwd: dir, stdio: "ignore" });
}

function gitSpawn(dir, args) {
  return spawnSync("git", args, { cwd: dir, encoding: "utf8" });
}

test("check --strict: exit 1 on errors and on the strict warnings only; ordinary warnings and clean ledgers pass", () => {
  const strictCode = (dir) => runCli(["check", "--strict", "--repo", dir]).code;
  const plainCode = (dir) => runCli(["check", "--repo", dir]).code;

  // An error fails both modes.
  let { dir, sha } = seed();
  writeCard(dir, "bad", "---\nid: bad\ntitle: B\nsummary: S\nstatus: planned\n---\n");
  assert.equal(plainCode(dir), 1);
  assert.equal(strictCode(dir), 1);

  // A clean ledger passes both.
  ({ dir } = seed());
  makeReady(dir, "clean");
  commitAll(dir, "clean");
  assert.equal(plainCode(dir), 0);
  assert.equal(strictCode(dir), 0);

  // An ordinary warning (building without a next step) stays a warning under --strict.
  ({ dir } = seed());
  makeBuilding(dir, "nn");
  commitAll(dir, "nn");
  assert.ok(checkDrift(dir).warnings.some((w) => w.code === "no_next_step"));
  assert.equal(strictCode(dir), 0);

  // edited_outside_cli: a committed review card whose status was changed by hand.
  ({ dir, sha } = seed());
  makeReview(dir, "late", sha);
  commitAll(dir, "late");
  const lateFile = itemFile(dir, "late");
  fs.writeFileSync(lateFile, fs.readFileSync(lateFile, "utf8").replace("status: review", "status: building"));
  assert.ok(checkDrift(dir).warnings.some((w) => w.code === "edited_outside_cli"));
  assert.equal(plainCode(dir), 0);
  assert.equal(strictCode(dir), 1);

  // done_without_approval: a committed review card moved to done by hand, with no Log line.
  ({ dir, sha } = seed());
  makeReview(dir, "sneak", sha);
  commitAll(dir, "sneak");
  const sneakFile = itemFile(dir, "sneak");
  fs.writeFileSync(sneakFile, fs.readFileSync(sneakFile, "utf8").replace("status: review", "status: done"));
  assert.ok(checkDrift(dir).warnings.some((w) => w.code === "done_without_approval"));
  assert.equal(plainCode(dir), 0);
  assert.equal(strictCode(dir), 1);

  // design_outdated / plan_outdated: only cards in ready, building or review block; the same warning in shaping does not.
  ({ dir, sha } = seed());
  makeReady(dir, "r");
  captureMemory(dir, { id: "r", type: "decision", text: "Mudou o desenho", userSaid: "decidido" });
  createItem(dir, { id: "s", title: "S", summary: "S", status: "shaping", userSaid: SAID });
  shapeItem(dir, { id: "s", text: "Forma." });
  captureMemory(dir, { id: "s", type: "decision", text: "Mudou a forma", userSaid: "decidido" });
  makeBuilding(dir, "b");
  captureMemory(dir, { id: "b", type: "decision", text: "Outra", userSaid: "decidido" });
  shapeItem(dir, { id: "b", mark: true, note: "ainda vale", userSaid: "ainda vale" }); // building: the user's call (f7 #1)
  makeReady(dir, "nb");
  captureMemory(dir, { id: "nb", type: "decision", text: "Só texto", noDesignChange: "copy", userSaid: "decidido" });
  const outdated = checkDrift(dir).warnings.filter((w) => w.code === "design_outdated").map((w) => w.item).sort();
  assert.deepEqual(outdated, ["r", "s"]);
  assert.deepEqual(checkDrift(dir).warnings.filter((w) => w.code === "plan_outdated").map((w) => w.item), ["b"]);
  assert.deepEqual(strictFailures(dir, checkDrift(dir)).map((w) => [w.item, w.code]).sort(), [["b", "plan_outdated"], ["r", "design_outdated"]]);
  assert.equal(strictCode(dir), 1);

  // --json keeps the full report and lists what --strict blocks on.
  const json = JSON.parse(runCli(["check", "--strict", "--json", "--repo", dir]).out);
  assert.deepEqual(json.strictFailures.map((w) => w.item).sort(), ["b", "r"]);
  assert.equal(JSON.parse(runCli(["check", "--json", "--repo", dir]).out).strictFailures, undefined);
});

test("init --hooks: installs a pre-commit that runs check --strict, is idempotent, and only installs on an initialised repo", () => {
  const { dir } = seed();
  const before = ledgerBytes(dir);
  const first = runCli(["init", "--hooks", "--repo", dir]).out;
  assert.match(first, /already initialized/);
  assert.match(first, /pre-commit hook installed: \.git\/hooks\/pre-commit/);
  const hook = path.join(dir, ".git", "hooks", "pre-commit");
  const script = fs.readFileSync(hook, "utf8");
  assert.ok(script.includes(HOOK_MARKER));
  assert.ok(script.includes(`node '${KONDO_CLI}' check --strict --repo "$(git rev-parse --show-toplevel)"`));
  assert.ok((fs.statSync(hook).mode & 0o111) !== 0, "the hook is executable");
  assert.equal(ledgerBytes(dir), before, "init --hooks touches no cards");

  assert.match(runCli(["init", "--hooks", "--repo", dir]).out, /pre-commit hook unchanged/);
  assert.equal(fs.readFileSync(hook, "utf8"), script);
});

test("init --hooks: refuses a pre-commit kondo did not write, and follows core.hooksPath", () => {
  const { dir } = makeTempGitRepo();
  fs.mkdirSync(path.join(dir, ".git", "hooks"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".git", "hooks", "pre-commit"), "#!/bin/sh\necho mine\n");
  assert.throws(() => runCli(["init", "--hooks", "--repo", dir]), /was not written by kondo/);
  assert.equal(fs.readFileSync(path.join(dir, ".git", "hooks", "pre-commit"), "utf8"), "#!/bin/sh\necho mine\n");

  const { dir: custom } = seed();
  execFileSync("git", ["config", "core.hooksPath", ".githooks"], { cwd: custom });
  runCli(["init", "--hooks", "--repo", custom]);
  assert.ok(fs.existsSync(path.join(custom, ".githooks", "pre-commit")));
  assert.ok(!fs.existsSync(path.join(custom, ".git", "hooks", "pre-commit")));
});

test("the installed pre-commit blocks a commit that stages a broken .kondo, allows a clean one, and ignores commits without .kondo", () => {
  const { dir } = seed();
  runCli(["init", "--hooks", "--repo", dir]);
  const item = path.join(cardDir(dir, "bad"), "bad.md");
  fs.mkdirSync(path.dirname(item), { recursive: true });
  fs.writeFileSync(item, "---\nid: bad\ntitle: B\nsummary: S\nstatus: planned\n---\n");
  execFileSync("git", ["add", ".kondo"], { cwd: dir, stdio: "ignore" });
  const blocked = gitSpawn(dir, ["commit", "-m", "broken ledger"]);
  assert.notEqual(blocked.status, 0);
  assert.match(blocked.stderr, /kondo: commit blocked/);
  assert.match(blocked.stdout + blocked.stderr, /bad \(invalid_status\)/, "git sends hook output to stderr");

  fs.writeFileSync(item, "---\nid: bad\ntitle: B\nsummary: S\nstatus: idea\n---\n");
  execFileSync("git", ["add", ".kondo"], { cwd: dir, stdio: "ignore" });
  const allowed = gitSpawn(dir, ["commit", "-m", "clean ledger"]);
  assert.equal(allowed.status, 0, allowed.stderr);

  fs.writeFileSync(item, "---\nid: bad\ntitle: B\nsummary: S\nstatus: planned\n---\n");
  fs.writeFileSync(path.join(dir, "README.md"), "# Test Repo\n\nmais uma linha\n");
  execFileSync("git", ["add", "README.md"], { cwd: dir, stdio: "ignore" });
  const unrelated = gitSpawn(dir, ["commit", "-m", "readme only"]);
  assert.equal(unrelated.status, 0, "a commit without .kondo staged does not run the check");
});

test("inbox_pending: inbox lines older than 7 days warn once, with the count and the oldest date; struck lines do not count", () => {
  const { dir } = seed();
  fs.writeFileSync(
    path.join(dir, ".kondo", "inbox.md"),
    "# Inbox\n\n- 2026-12-01: Fato antigo ^aaaa\n- 2026-12-04: Fato mais novo ^bbbb\n- 2026-12-10: Recente ^cccc\n- ~~2026-11-20: Velho~~ → ^dddd\n"
  );
  const pending = (day) => checkDrift(dir, { now: new Date(`${day}T12:00:00Z`) }).warnings.filter((w) => w.code === "inbox_pending");
  assert.equal(pending("2026-12-08").length, 0, "a line of exactly 7 days is not older than 7");
  assert.equal(pending("2026-12-09").length, 1, "8 days old is older than 7");
  const [warn] = pending("2026-12-12");
  assert.equal(pending("2026-12-12").length, 1, "one warning, however many lines");
  assert.equal(warn.item, "");
  assert.equal(
    warn.message,
    "2 inbox line(s) older than 7 days; the oldest is from 2026-12-01: file it with kondo inbox file ^aaaa --item <id>"
  );
  assert.equal(runCli(["check", "--strict", "--repo", dir]).code, 0, "inbox_pending is not a strict warning");
});

// --- kondo 2.0 fase 6a: the Claude Code hook on the card layout -------------------------------------

test("board: error toasts remove embedded kondo CLI fragments", async () => {
  const { humanizeToastError } = await import("./ui/toastHumanize.mjs");
  const hold = humanizeToastError('"x" is on hold. Release it first (kondo set x --release --user-said "...").');
  assert.doesNotMatch(hold, /kondo /);
  assert.match(hold, /on hold/i);
  const deliver = humanizeToastError("Cannot deliver, use kondo move a review --ref commit:abc first.");
  assert.doesNotMatch(deliver, /kondo /);
  assert.match(deliver, /Cannot deliver/i);
});

test("pre-tool-use hook: denies edits to card files (merged ones too) and inbox.md; allows design.md, plan.md and refs/", () => {
  const { dir } = seed();
  createItem(dir, { id: "a", title: "A", summary: "S" });
  createItem(dir, { id: "b", title: "B", summary: "S" });
  mergeItems(dir, { origin: "b", into: "a", userSaid: SAID });
  const hook = path.join(path.dirname(fileURLToPath(import.meta.url)), "hooks", "kondo-hook.mjs");
  const decide = (file, cwd = dir) => {
    const r = spawnSync(process.execPath, [hook, "pre-tool-use"], { input: JSON.stringify({ cwd, tool_name: "Edit", tool_input: { file_path: file } }), encoding: "utf8" });
    assert.equal(r.status, 0);
    return r.stdout.trim() ? JSON.parse(r.stdout).hookSpecificOutput.permissionDecision : "allow";
  };
  assert.equal(decide(".kondo/cards/a/a.md"), "deny");
  assert.equal(decide(path.join(dir, ".kondo", "cards", "a", "merged", "b", "b.md")), "deny");
  assert.equal(decide(".kondo/inbox.md"), "deny");
  assert.equal(decide(".kondo/cards/a/design.md"), "allow");
  assert.equal(decide(".kondo/cards/a/plan.md"), "allow");
  assert.equal(decide(".kondo/cards/a/refs/a.md"), "allow", "a ref named like the card is not the card file");
  assert.equal(decide(".kondo/cards/a/merged/b/plan.md"), "allow");
  assert.equal(decide("src/a.md"), "allow");
  assert.deepEqual(
    [".kondo/cards/a/a.md", ".kondo/cards/a/merged/b/b.md", ".kondo/cards/a/design.md", ".kondo/cards/a/refs/a.md", ".kondo/inbox.md"].map((f) => isCardFileRel(f.replace(".kondo/", ""))),
    [true, true, false, false, false],
    "core and hook agree on what a card file is"
  );
  const { dir: bare } = makeTempGitRepo();
  assert.equal(decide(".kondo/cards/a/a.md", bare), "allow", "no .kondo/cards: the hook stays out");
});

test("6b: a Design rewritten in building waits for the user's choice: deliver the implemented scope, or archive as superseded", async () => {
  const { dir, sha } = seed();
  makeBuilding(dir, "b1");
  const r = shapeItem(dir, { id: "b1", text: "Desenho novo, maior." });
  assert.deepEqual([r.movedTo, r.designOutdated], ["", "building"]);
  const item = readItem(dir, "b1");
  assert.deepEqual([item.status, item.designOutdated], ["building", "building"], "the card stays in building, flagged");
  assert.match(fs.readFileSync(itemFile(dir, "b1"), "utf8"), /^design_outdated: building$/m);
  assert.match(item.log.at(-1), /design changed in building by=agent via=cli — the user chooses/);
  assert.equal(cardAlert(dir, item).parts[0].code, "design_changed");
  assert.ok(codesOf(checkDrift(dir).warnings, "b1").includes("design_outdated"));
  addNote(dir, { id: "b1", note: "checked" });
  assert.throws(
    () => moveItem(dir, { id: "b1", to: "review", ref: `commit:${sha}` }),
    /The Design of "b1" changed during building\. Propose a follow-up card .* deliver the implemented scope .* archive this card \(kondo move b1 archived --superseded-by <new>/
  );
  // Deliver: the user's words, and the Log says what was delivered. The Plan is not rewritten.
  moveItem(dir, { id: "b1", to: "review", ref: `commit:${sha}`, userSaid: "entrega o que foi feito" });
  const delivered = readItem(dir, "b1");
  assert.deepEqual([delivered.status, delivered.designOutdated], ["review", ""]);
  assert.match(delivered.log.at(-1), /building -> review by=user via=chat "entrega o que foi feito" — delivers the implemented scope \(Design changed during building\)$/);

  // Archive as superseded: the follow-up must exist, only the user archives, the link is recorded.
  makeBuilding(dir, "b2");
  shapeItem(dir, { id: "b2", text: "Outro desenho." });
  assert.throws(() => moveItem(dir, { id: "b2", to: "archived", supersededBy: "b3", userSaid: SAID }), /--superseded-by "b3" is not a card: create it first/);
  createItem(dir, { id: "b3", title: "Continuação", summary: "O desenho novo" });
  assert.throws(() => moveItem(dir, { id: "b2", to: "archived", supersededBy: "b3" }), /the user's decision/);
  assert.throws(() => moveItem(dir, { id: "b2", to: "archived", supersededBy: "b2", userSaid: SAID }), /cannot supersede itself/);
  assert.throws(() => moveItem(dir, { id: "b2", to: "review", supersededBy: "b3", userSaid: SAID }), /--superseded-by goes with move <id> archived/);
  const out = runCli(["move", "b2", "archived", "--superseded-by", "b3", "--user-said", "arquiva, segue no b3", "--repo", dir]).out;
  assert.match(out, /building -> archived/);
  const archived = readItem(dir, "b2");
  assert.deepEqual([archived.status, archived.designOutdated], ["archived", ""]);
  assert.match(archived.log.at(-1), /building -> archived by=user via=chat "arquiva, segue no b3" — superseded by b3$/);
  const b3 = readItem(dir, "b3");
  assert.deepEqual(b3.follows, ["b2"]);
  assert.match(fs.readFileSync(itemFile(dir, "b3"), "utf8"), /follows b2 .*supersedes "b2"/);
  assert.equal(cardAlert(dir, archived).text, "Up to date", "a closed card is never outdated");

  // The board archives the same way (by=user via=board).
  makeBuilding(dir, "b4");
  shapeItem(dir, { id: "b4", text: "x" });
  createItem(dir, { id: "b5", title: "B5", summary: "S" });
  const { csrfToken, handle } = makeHandler(dir);
  const res = await mutate(handle, csrfToken, "POST", "/api/items/b4/move", { to: "archived", supersededBy: "b5" });
  assert.equal(res.status, 200);
  assert.equal(res.json.result.supersededBy, "b5");
  assert.match(readItem(dir, "b4").log.at(-1), /building -> archived by=user via=board — superseded by b5$/);
});

test("6b: test --pass needs evidence as <command> → <result>; --undo reopens; parseEvidence takes the last arrow", () => {
  const { dir } = seed();
  makeBuilding(dir, "t");
  planItem(dir, { id: "t", text: "## Goal\nG.\n\n## Tasks\n- [ ] a\n\n## Tests\n- [ ] Abre\n- [ ] Fecha" });
  assert.deepEqual(parseEvidence("npm test -- --grep a->b -> 3 pass"), { command: "npm test -- --grep a->b", result: "3 pass" });
  assert.deepEqual(parseEvidence("curl → 200"), { command: "curl", result: "200" });
  assert.equal(parseEvidence("ran it"), null);
  assert.equal(parseEvidence(" → 200"), null);
  assert.throws(() => updateTest(dir, { id: "t", pass: "1" }), /--evidence/);
  assert.throws(() => updateTest(dir, { id: "t", pass: "9", evidence: "a → b" }), /Index 9 out of range \(1..2\)/);
  assert.throws(() => updateTest(dir, { id: "t", pass: "1", undo: "1", evidence: "a → b" }), /Pass exactly one of --pass <n\|text> --evidence .*, --keep <n\|text> --why .*, or --undo <n\|text>/);
  const res = updateTest(dir, { id: "t", pass: "Fecha", evidence: "node --test → ok" });
  assert.deepEqual([res.passed, res.total], [1, 2]);
  assert.match(readPlan(dir, "t").text, /^- \[ \] Abre\n- \[x\] Fecha — evidence: node --test → ok(?: @[0-9a-f]{7}\+?)?$/m);
  assert.match(runCli(["test", "t", "--undo", "2", "--repo", dir]).out, /^t: 0\/2 tests passed with evidence/);
  assert.match(readPlan(dir, "t").text, /^- \[ \] Fecha$/m, "undo drops the evidence");
  assert.throws(() => runCli(["test", "t", "--repo", dir]), /--pass <n\|text> --evidence/);
  // step --doing and --undo on a doing task.
  updateStep(dir, { id: "t", doing: "1" });
  assert.match(readPlan(dir, "t").text, /^- \[\/\] a$/m);
  updateStep(dir, { id: "t", undo: "1" });
  assert.match(readPlan(dir, "t").text, /^- \[ \] a$/m);
});

test("6b check: ready_without_plan, test_without_evidence, malformed_plan, design_cites_struck", () => {
  const { dir } = seed();
  makeReady(dir, "nop");
  fs.rmSync(path.join(cardDir(dir, "nop"), "plan.md"));
  makeReady(dir, "nogoal");
  fs.writeFileSync(path.join(cardDir(dir, "nogoal"), "plan.md"), fs.readFileSync(path.join(cardDir(dir, "nogoal"), "plan.md"), "utf8").replace(/## Goal\n[^#]*/, ""));
  makeBuilding(dir, "bad");
  const planFile = path.join(cardDir(dir, "bad"), "plan.md");
  fs.writeFileSync(planFile, fs.readFileSync(planFile, "utf8")
    .replace(/## Tasks\n/, "## Tasks\n- uma tarefa sem caixa\n- [x] ~~pulada~~ — skipped:\n")
    .replace(/## Tests\n/, "## Tests\n- [/] meio testado\n- [x] marcado à mão\n- [x] prova ruim — evidence: rodei\n"));
  const w = checkDrift(dir).warnings;
  const of = (item, code) => w.filter((x) => x.item === item && x.code === code).map((x) => x.message);
  assert.match(of("nop", "ready_without_plan")[0], /ready without a Plan \(kondo plan nop --text/);
  assert.match(of("nogoal", "ready_without_plan")[0], /ready with a Plan without a Goal or tasks/);
  const malformed = of("bad", "malformed_plan").join("\n");
  assert.match(malformed, /Tasks: "- uma tarefa sem caixa" is not a "- \[ \] \.\.\." checkbox line/);
  assert.match(malformed, /Tasks: "pulada" is skipped without a reason/);
  assert.match(malformed, /Tests: "meio testado" is marked \[\/\]/);
  assert.match(malformed, /Tests: the evidence of "prova ruim" is not "<command> → <result>"/);
  assert.match(of("bad", "test_without_evidence")[0], /"marcado à mão" is checked without evidence \(kondo test bad --pass/);
  const out = runCli(["check", "--repo", dir]).out;
  assert.match(out, /malformed_plan/);
  assert.equal(runCli(["check", "--strict", "--repo", dir]).code, 0, "plan format warnings do not block a commit");
});
