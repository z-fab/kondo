import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { leaves, paths, readCard } from "../lib/store.mjs";
import { boardData, boardFile, page, writeBoard } from "../lib/board.mjs";
import { startServer } from "../lib/server.mjs";
import { ask, moveCard, note, setCard } from "../lib/actions.mjs";
import { overview } from "../lib/views.mjs";
import { language, missed, t } from "../ui/words.mjs";
import * as ui from "../ui/screens.mjs";
import { bytes, commit, putCard, tempRepo } from "./helpers.mjs";

const UI = fileURLToPath(new URL("../ui/", import.meta.url));
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const PLAN = "## Goal\nGet there\n## Tasks\n- [ ] one\n## Tests\n- [ ] a check\n## Try it\n1. open it\n";
const DONE = "## Goal\nGet there\n## Tasks\n- [x] one\n## Tests\n- [x] a check — evidence: npm test → ok\n- [ ] not run\n## Try it\n1. open it\n";
const BAD = `<img src=x onerror="alert(1)"></script><script>alert(2)</script>`;

// A project with a card in every situation the board draws.
function full(t_) {
  const repo = tempRepo(t_, { git: true });
  const p = paths(repo);
  fs.writeFileSync(p.areas, "- web | Website | purpose | teal | square\n");
  putCard(repo, "idea", { status: "idea", body: "## Open questions\n- [ ] Which one? — options: A | B\n" });
  putCard(repo, "empty");
  putCard(repo, "asking", { fields: { area: "web", related: "[idea]" }, body: "## Open questions\n- [ ] Red or blue? — options: Red | Blue <!-- ^q111 -->\n- [ ] Free one? <!-- ^q222 -->\n\n## Notes\n- 2026-12-01: [note] Seen on the phone. ^n111\n" });
  const dir = putCard(repo, "written", { design: "It does this.\n\n## Prototype\n![Screen](refs/a.png) and [the page](refs/p.html)\n\n```mermaid\nflowchart LR\n  A[One] --> B{Two}\n```\n\n[gone](refs/none.md) [out](../../../../etc/hosts) [notes](refs/n.md) [code](../../../app.txt) [other](../asking/asking.md)\n", plan: PLAN });
  fs.mkdirSync(path.join(dir, "refs"));
  fs.writeFileSync(path.join(dir, "refs", "a.png"), PNG);
  fs.writeFileSync(path.join(dir, "refs", "p.html"), "<script>1</script>");
  fs.writeFileSync(path.join(dir, "refs", "n.md"), "# Notes\n");
  putCard(repo, "good", { design: "It does this.\n", plan: PLAN });
  putCard(repo, "queued", { status: "ready", design: "It does this.\n", plan: PLAN });
  putCard(repo, "doing", { status: "building", fields: { next: "go on" }, design: "It does this.\n", plan: PLAN });
  putCard(repo, "blocked", { status: "building", fields: { blocked: "no access" }, design: "It does this.\n", plan: PLAN });
  putCard(repo, "paused", { fields: { hold: "waiting", resume_when: "2027-01-01" } });
  putCard(repo, "back", { fields: { hold: "waiting", resume_when: "2026-01-03" } });
  putCard(repo, "evil", { fields: { title: BAD, summary: BAD }, body: `## Notes\n- 2026-12-01: [note] ${BAD} ^n666\n`, design: `${BAD}\n\n[x](javascript:alert(1)) ![y](https://example.invalid/a.png)\n` });
  putCard(repo, "gone", { status: "archived", body: "## Log\n- 2026-12-02: shaping -> archived by=user via=board — not now\n" });
  putCard(repo, "old", { status: "done", body: "## Log\n- 2026-12-02: review -> done by=user via=board\n" });
  putCard(repo, "given", { status: "building", design: "It does this.\n", plan: DONE });
  putCard(repo, "broken", { status: "building", design: "It does this.\n", plan: DONE });
  commit(repo);
  fs.writeFileSync(path.join(repo, "app.txt"), "two\n");
  const sha = commit(repo);
  moveCard(repo, { id: "given", to: "review", ref: `commit:${sha}`, note: "It works" });
  moveCard(repo, { id: "broken", to: "review", ref: `commit:${sha}` });
  const plan = path.join(p.cards, "broken", "plan.md");
  fs.writeFileSync(plan, fs.readFileSync(plan, "utf8").replace("- [ ] not run", "- [ ] not run — failed: red"));
  return repo;
}
const draw = (repo, live = true) => {
  ui.use(boardData(repo, { live }));
  Object.assign(ui.S, { page: "board", q: "", area: "*", ideas: true, archived: true, card: "", tab: "overview", section: "", accepted: {}, done: new Map(), drafts: new Map(), all: {} });
};
function everything() {
  const out = [ui.summaryHtml(), ui.filterHtml(), ui.boardHtml(), ui.whereHtml(), ui.memoryHtml(), ui.projectHtml()];
  for (const c of ui.S.model.cards) for (const [tab] of ui.tabsOf(c)) {
    ui.S.tab = tab;
    out.push(ui.sheetHtml(c));
  }
  return out;
}

test("the page is one script that compiles, with the data escaped", (t_) => {
  const repo = full(t_);
  const html = page(boardData(repo, { live: true }), { token: "ab" });
  assert.equal(html.match(/<script>/g).length, 1);
  assert.equal(html.match(/<\/script>/g).length, 1);
  new vm.Script(html.match(/<script>\n([\s\S]*)<\/script>/)[1]);
  assert.ok(!/\{\{[A-Z]+\}\}/.test(html));
});

test("no text of a card becomes markup", (t_) => {
  const repo = full(t_);
  draw(repo);
  for (const q of ["", "onerror", "alert"]) {
    ui.S.q = q;
    for (const html of everything()) {
      assert.ok(!/<img src=x|<script|(href|src)="?javascript:/i.test(html), html.match(/.{60}(<img src=x|<script|="javascript:).{0,40}/is)?.[0]);
      assert.ok(!html.includes('src="https://'));
    }
  }
});

test("every phrase of the board has its Portuguese, and none is left over", (t_) => {
  const repo = full(t_);
  language("pt");
  t_.after(() => language("en"));
  missed.clear();
  for (const grouped of [false, true]) for (const live of [true, false]) {
    draw(repo, live);
    ui.S.grouped = grouped;
    everything();
    for (const q of ["zzzz", "does", "phone"]) {
      ui.S.q = q;
      ui.boardHtml();
    }
  }
  const source = ["screens.mjs", "board.js"].map((f) => fs.readFileSync(path.join(UI, f), "utf8")).join("\n");
  const words = fs.readFileSync(path.join(UI, "words.mjs"), "utf8");
  for (const m of source.matchAll(/\bt\("((?:[^"\\]|\\.)*)"/g)) t(m[1]);
  for (const m of source.matchAll(/\bplural\([^;]*?"((?:[^"\\]|\\.)*)", "((?:[^"\\]|\\.)*)"/g)) t(m[1]), t(m[2]);
  for (const m of words.slice(words.indexOf("const REASONS"), words.indexOf("let lang")).matchAll(/\w+: "((?:[^"\\]|\\.)*)"/g)) t(m[1]);
  assert.deepEqual([...missed], []);
  const keys = [...words.slice(0, words.indexOf("const REASONS")).matchAll(/"((?:[^"\\]|\\.)*)": "(?:[^"\\]|\\.)*"/g)].map((m) => m[1]);
  assert.deepEqual(keys.filter((k) => !source.includes(`"${k}"`) && !words.slice(words.indexOf("const REASONS")).includes(`"${k}"`) && k !== "This page is of a board that stopped. Open it again with “kondo board”."), []);
  assert.equal(new Set(keys).size, keys.length);
});

test("the panel shows the same as status", (t_) => {
  const repo = full(t_);
  const o = overview(repo);
  const d = boardData(repo).order;
  assert.deepEqual([d.review, d.designs, d.queue, d.building], [o.review, o.designs, o.queue, o.building].map((l) => l.map((c) => c.id)));
  assert.equal(d.questions.length, o.questions.length);
});

test("your turn: what each stage asks, in order", (t_) => {
  const repo = full(t_);
  draw(repo);
  const at = (id) => ui.stepsOf(ui.S.by.get(id));
  assert.deepEqual(at("asking").need.map((s) => s.k), ["stopped", "q-^q111", "q-^q222"]);
  assert.deepEqual([at("good").need.map((s) => s.k), at("good").kind], [["read"], "queue"]);
  assert.equal(at("queued").kind, "start");
  assert.deepEqual([at("given").need.map((s) => s.k), at("given").kind], [["try", "accept"], "review"]);
  assert.deepEqual([at("doing").need, at("doing").kind], [[], ""]);
  assert.equal(ui.canApprove(ui.S.by.get("given")), true);
  assert.equal(ui.canApprove(ui.S.by.get("broken")), false);
  assert.match(ui.turnHtml(ui.S.by.get("broken")), /has to deliver it again/);
  assert.ok(!/data-act="approve"/.test(ui.turnHtml(ui.S.by.get("broken"))));
  assert.match(ui.turnHtml(ui.S.by.get("paused")), /waiting/);
  assert.equal(at("back").need[0].k, "stopped");
});

test("links of a document lead to what they are", (t_) => {
  const repo = full(t_);
  const { links } = boardData(repo).cards.find((c) => c.id === "written");
  assert.deepEqual(Object.fromEntries(Object.entries(links).map(([k, v]) => [k, v.kind])), { "refs/a.png": "image", "refs/p.html": "page", "refs/none.md": "missing", "../../../../etc/hosts": "outside", "refs/n.md": "text", "../../../app.txt": "code", "../asking/asking.md": "card" });
});

test("search finds words in any part, without accents, and says where", (t_) => {
  const repo = tempRepo(t_);
  putCard(repo, "a", { fields: { title: "Página" }, body: "## Notes\n- 2026-12-01: [note] A ação é lenta. ^n111\n" });
  draw(repo);
  assert.deepEqual(ui.search("pagina").get("a"), {});
  assert.equal(ui.search("PAGINA acao").get("a").place, "Found in a note");
  assert.match(ui.search("acao").get("a").excerpt, /A <mark>ação<\/mark> é lenta/);
  assert.equal(ui.search("nothing").size, 0);
  assert.equal(ui.search("  "), null);
});

test("the copy for reading has everything inside and changes nothing in .kondo", (t_) => {
  const repo = full(t_);
  const before = bytes(path.join(repo, ".kondo"));
  const out = writeBoard(repo, path.join(repo, "board.html"));
  const html = fs.readFileSync(out, "utf8");
  assert.deepEqual(bytes(path.join(repo, ".kondo")), before);
  assert.ok(html.includes(`data:image/png;base64,${PNG.toString("base64")}`));
  assert.ok(html.includes("connect-src") === false && html.includes("img-src data:"));
  assert.ok(html.includes(".kondo/cards/written/refs/p.html"));
  writeBoard(repo, out);
  fs.writeFileSync(path.join(repo, "mine.html"), "<p>mine</p>");
  assert.throws(() => writeBoard(repo, path.join(repo, "mine.html")), /not a board/);
  assert.throws(() => writeBoard(repo, path.join(repo, "x.txt")), /\.html/);
});

test("only files of .kondo open, and never through a link or a hidden folder", (t_) => {
  const repo = full(t_);
  const base = paths(repo).base;
  fs.mkdirSync(paths(repo).cache, { recursive: true });
  fs.writeFileSync(path.join(paths(repo).cache, "x.txt"), "x");
  fs.symlinkSync(path.join(repo, "app.txt"), path.join(base, "cards", "written", "refs", "link.txt"));
  fs.symlinkSync(paths(repo).cache, path.join(base, "cards", "written", "refs", "hidden"));
  assert.ok(boardFile(repo, "cards/written/refs/a.png"));
  for (const bad of ["", ".", "../app.txt", "cards/../../app.txt", ".cache/x.txt", "cards/written/refs/link.txt", "cards/written/refs/hidden/x.txt", "cards", "/etc/hosts", "none"]) assert.equal(boardFile(repo, bad), "", bad);
});

// --- The live board ------------------------------------------------------------------------------

async function live(t_, repo) {
  const s = await startServer(repo);
  t_.after(() => s.server.close());
  const { port } = s.server.address();
  // The secret part of the addresses is left out in the tests; "!" sends the address as it is.
  const at = (u) => (u.startsWith("!") ? u.slice(1) : u.startsWith("/files/") ? s.files + u.slice(7) : s.home + u.slice(1));
  const send = (method, url, { headers = {}, body } = {}) => new Promise((ok, no) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: at(url), headers: { Host: `127.0.0.1:${port}`, ...headers }, agent: false }, (res) => {
      const parts = [];
      res.on("data", (c) => parts.push(c)).on("end", () => {
        const text = Buffer.concat(parts).toString("utf8");
        ok({ status: res.statusCode, headers: res.headers, text, json: /json/.test(res.headers["content-type"] || "") ? JSON.parse(text) : null });
      });
    });
    req.on("error", no);
    req.end(body);
  });
  const good = { "Content-Type": "application/json", "X-Kondo-Token": s.token, Origin: `http://127.0.0.1:${port}`, "Sec-Fetch-Site": "same-origin" };
  return { ...s, port, send, good, act: (action, fields) => send("POST", "/api/act", { headers: good, body: JSON.stringify({ action, ...fields }) }) };
}

test("the server answers only this computer, this page and valid requests", async (t_) => {
  const repo = full(t_);
  const s = await live(t_, repo);
  assert.equal(s.server.address().address, "127.0.0.1");
  const home = await s.send("GET", "/");
  assert.equal(home.status, 200);
  assert.match(home.headers["content-security-policy"], /default-src 'none'.*frame-ancestors 'none'/);
  assert.deepEqual([home.headers["x-content-type-options"], home.headers["x-frame-options"], home.headers["cache-control"], home.headers["referrer-policy"]], ["nosniff", "DENY", "no-store", "no-referrer"]);
  assert.equal((await s.send("GET", "/", { headers: { Host: "evil.example" } })).status, 403);
  const before = bytes(paths(repo).cards);
  const body = JSON.stringify({ action: "resume", id: "paused" });
  const without = (key) => Object.fromEntries(Object.entries(s.good).filter(([k]) => k !== key));
  for (const [headers, status] of [
    [without("X-Kondo-Token"), 403], [{ ...s.good, "X-Kondo-Token": "0".repeat(64) }, 403], [{ ...s.good, "X-Kondo-Token": "é".repeat(64) }, 403],
    [{ ...s.good, Origin: "http://evil.example" }, 403], [{ ...s.good, Origin: "null" }, 403], [{ ...s.good, "Sec-Fetch-Site": "cross-site" }, 403], [{ ...s.good, "Sec-Fetch-Site": "same-site" }, 403],
    [{ ...s.good, "Content-Type": "text/plain" }, 415], [{ ...s.good, Host: "evil.example" }, 403],
  ]) assert.equal((await s.send("POST", "/api/act", { headers, body })).status, status);
  for (const [text, status] of [["{", 400], ["[]", 400], ["null", 400], ['{"action":"nope"}', 400], ['{"action":"constructor"}', 400], ['{"action":"resume"}', 400], ['{"action":"resume","id":["paused"]}', 400], ['{"action":"resume","id":"paused","via":"cli"}', 400], [JSON.stringify({ action: "resume", id: "x".repeat(300000) }), 413]]) assert.equal((await s.send("POST", "/api/act", { headers: s.good, body: text })).status, status, text.slice(0, 60));
  for (const [m, u, status] of [["PUT", "/api/act", 405], ["DELETE", "/", 405], ["GET", "/api/act", 404], ["POST", "/", 404]]) assert.equal((await s.send(m, u, { headers: s.good, ...(m === "POST" ? { body: "{}" } : {}) })).status, status, `${m} ${u}`);
  assert.deepEqual(bytes(paths(repo).cards), before);
});

test("files: images by content, pages shut in a sandbox, nothing outside", async (t_) => {
  const repo = full(t_);
  const s = await live(t_, repo);
  fs.writeFileSync(path.join(paths(repo).cards, "written", "refs", "fake.png"), "<html>");
  fs.writeFileSync(path.join(paths(repo).cards, "written", "refs", "bin.dat"), Buffer.from([1, 0, 2]));
  const get = (u) => s.send("GET", `/files/${u}`);
  assert.deepEqual([(await get("cards/written/refs/a.png")).headers["content-type"]], ["image/png"]);
  const proto = await get("cards/written/refs/p.html");
  assert.equal(proto.headers["content-security-policy"], "sandbox allow-scripts");
  assert.match((await get("cards/written/refs/n.md")).headers["content-type"], /text\/plain/);
  for (const [u, status] of [["cards/written/refs/fake.png", 415], ["cards/written/refs/bin.dat", 415], ["..%2f..%2fapp.txt", 404], ["%2e%2e/app.txt", 404], [".cache/written.jsonl", 404], [".gitignore", 404], ["%E0%A4%A", 400], ["cards%00", 404], ["config", 404]]) assert.equal((await get(u)).status, status, u);
});

test("the clicks do what the command line does, as the user", async (t_) => {
  const repo = full(t_);
  const s = await live(t_, repo);
  const card = (id) => readCard(repo, id);
  const shown = async (id) => (await s.send("GET", "/api/board")).json.board.cards.find((c) => c.id === id);
  const ok = async (action, fields) => {
    const r = await s.act(action, fields);
    assert.equal(r.status, 200, r.text.slice(0, 400));
    return r.json;
  };
  await ok("answer", { id: "asking", question: "q111", answer: "Red" });
  const d = (await shown("asking")).memory.find((m) => m.kind === "decision");
  assert.deepEqual([d.text, d.by, d.via, d.question], ["Red.", "user", "board", "Red or blue?"]);

  // A Design that changed after it was shown is not approved.
  const old = (await shown("good")).design.hash;
  const file = path.join(paths(repo).cards, "good", "design.md");
  fs.appendFileSync(file, "\nMore.\n");
  const no = await s.act("queue", { id: "good", design: old });
  assert.deepEqual([no.status, no.json.missing[0].code, card("good").status], [409, "other_design", "shaping"]);
  await ok("step", { id: "good", step: "read", done: true });
  assert.deepEqual((await shown("good")).steps, ["read"]);
  await ok("queue", { id: "good", design: (await shown("good")).design.hash });
  assert.deepEqual([card("good").status, card("good").log.at(-1).by, card("good").log.at(-1).via], ["ready", "user", "board"]);
  await ok("start", { id: "queued", design: (await shown("queued")).design.hash });

  // The delivery: the identity on the screen, and each item without proof.
  const { delivery } = await shown("given");
  assert.equal((await s.act("approve", { id: "given" })).status, 400);
  assert.equal((await s.act("approve", { id: "given", delivery: "00000000", accept: ["not run"] })).status, 409);
  assert.equal((await s.act("changes", { id: "given", delivery: "00000000", adjust: ["x"] })).status, 409);
  assert.equal((await s.act("approve", { id: "given", delivery: delivery.id })).json.missing[0].code, "unaccepted");
  const broken = await shown("broken");
  assert.equal((await s.act("approve", { id: "broken", delivery: broken.delivery.id, accept: ["not run"] })).status, 422);
  assert.equal(card("given").status, "review");
  await ok("approve", { id: "given", delivery: delivery.id, accept: ["not run"] });
  assert.equal(card("given").status, "done");
  await ok("changes", { id: "broken", delivery: broken.delivery.id, adjust: ["bigger", "red"] });
  assert.equal(card("broken").status, "building");
  assert.match(fs.readFileSync(card("broken").files.plan, "utf8"), /- \[ \] .*bigger[\s\S]*- \[ \] .*red/);

  await ok("pause", { id: "empty", why: "later", until: "2027-02-01" });
  assert.equal(card("empty").hold, "later");
  await ok("resume", { id: "empty" });
  assert.equal(card("empty").hold, "");
  await ok("archive", { id: "empty", why: "no need" });
  await ok("back", { id: "empty" });
  assert.equal(card("empty").status, "shaping");
  const made = await ok("idea", { title: "Olá, Mundo!", summary: "Something", area: "web" });
  assert.equal(made.id, "ola-mundo");
  assert.equal((await ok("idea", { title: "Olá Mundo" })).id, "ola-mundo-2");
  assert.equal((await ok("idea", { title: "Plan" })).id, "plan-idea");
  assert.equal(card("ola-mundo").status, "idea");
  assert.equal((await s.act("resume", { id: "nobody" })).status, 404);
  assert.equal((await s.act("resume", { id: "../x" })).status, 422);
});

test("an open page learns that a file changed", async (t_) => {
  const repo = full(t_);
  const s = await live(t_, repo);
  const { stamp } = (await s.send("GET", "/api/board")).json.board;
  assert.deepEqual((await s.send("GET", `/api/board?stamp=${stamp}`)).json, { same: true });
  note(repo, { id: "asking", text: "new" });
  assert.ok((await s.send("GET", `/api/board?stamp=${stamp}`)).json.board);
  ask(repo, { id: "asking", question: "Another?" });
  setCard(repo, { id: "asking", next: "go" });
});

// --- From the review of the board ----------------------------------------------------------------

const planOf = (repo, id) => path.join(paths(repo).cards, id, "plan.md");
const card = async (s, id) => (await s.send("GET", "/api/board")).json.board.cards.find((c) => c.id === id);

test("a click made for one stage does nothing in another", async (t_) => {
  const repo = full(t_);
  const s = await live(t_, repo);
  const before = bytes(paths(repo).cards);
  const good = await card(s, "good");
  for (const [action, fields] of [["changes", { delivery: "00000000", adjust: ["Darker"] }], ["start", { design: good.design.hash }], ["approve", { delivery: "00000000" }], ["back", {}]]) {
    const r = await s.act(action, { id: "good", ...fields });
    assert.deepEqual([r.status, r.json.missing[0].code], [409, "other_stage"], action);
  }
  assert.deepEqual(bytes(paths(repo).cards), before);
});

test("a document that is a link out of .kondo/ is not read, and check says so", async (t_) => {
  const repo = full(t_);
  const secret = path.join(repo, "secret.txt");
  fs.writeFileSync(secret, "SECRET words\n");
  fs.mkdirSync(paths(repo).cache, { recursive: true });
  fs.writeFileSync(path.join(paths(repo).cache, "hidden.md"), "SECRET cache\n");
  const dir = path.join(paths(repo).cards, "good");
  for (const [name, to] of [["design.md", secret], ["plan.md", path.join(paths(repo).cache, "hidden.md")]]) {
    fs.rmSync(path.join(dir, name));
    fs.symlinkSync(to, path.join(dir, name));
  }
  fs.mkdirSync(paths(repo).project, { recursive: true });
  fs.symlinkSync(secret, path.join(paths(repo).project, "architecture.md"));
  fs.mkdirSync(path.join(paths(repo).cards, "leak"));
  fs.symlinkSync(secret, path.join(paths(repo).cards, "leak", "leak.md"));
  assert.doesNotMatch(JSON.stringify(boardData(repo, { live: true })), /SECRET/);
  const { checkProject } = await import("../lib/check.mjs").then((m) => ({ checkProject: m.checkProject || m.check || m.checkAll }));
  assert.equal(JSON.stringify(checkProject(repo)).match(/"outside"/g).length, 2);
});

test("the way out of a folder is seen in every form", () => {
  for (const rel of ["..", path.join("..", "x"), ".cache", path.join("a", ".b"), path.resolve("/other")]) assert.ok(leaves(rel), rel);
  assert.ok(!leaves(path.join("cards", "a", "design.md")));
});

test("a page that does not know the secret address finds nothing", async (t_) => {
  const repo = full(t_);
  const s = await live(t_, repo);
  for (const [u, status] of [["!/", 403], ["!/api/board", 404], ["!/files/cards/written/refs/a.png", 404], [`!${s.files}api/board`, 404]]) {
    const r = await s.send("GET", u);
    assert.equal(r.status, status, u);
    assert.ok(!r.text.includes(s.token) && !r.text.includes(s.home) && !r.text.includes("written"), u);
  }
  assert.equal((await s.send("POST", "!/api/act", { headers: s.good, body: "{}" })).status, 403);
  // A page of .kondo/ sees its own address, and it must not lead to the board.
  assert.notEqual(s.home, s.files);
  assert.equal((await s.send("GET", "/files/cards/written/refs/a.png")).status, 200);
});

test("accepting on one card says nothing about another with the same delivery", (t_) => {
  const repo = full(t_);
  putCard(repo, "twin", { status: "building", design: "It does this.\n", plan: DONE });
  const ref = readCard(repo, "given").delivery;
  moveCard(repo, { id: "twin", to: "review", ref, note: "It works" });
  draw(repo);
  const [a, b] = ["given", "twin"].map((id) => ui.S.by.get(id));
  assert.notEqual(a.delivery.id, b.delivery.id);
  ui.S.accepted[`given|${a.delivery.id}|not run`] = true;
  assert.deepEqual([ui.acceptedOf(a), ui.acceptedOf(b)], [["not run"], []]);
});

test("a checkout delivered without a record of its files cannot be approved", (t_) => {
  const repo = full(t_);
  putCard(repo, "bare", { status: "review", fields: { delivery: "checkout" }, design: "It does this.\n", plan: DONE });
  const { delivery } = boardData(repo).cards.find((c) => c.id === "bare");
  assert.match(delivery.changed, /no record/);
  assert.throws(() => moveCard(repo, { id: "bare", to: "done", delivery: delivery.id, accept: ["not run"], userSaid: "ok" }), /cannot be compared/);
});

test("names of cards, areas and links are only names", (t_) => {
  const repo = full(t_);
  for (const id of ["constructor", "tostring", "valueof"]) putCard(repo, id, { design: "[a](constructor) ![b](toString) [c](__proto__)\n", body: "## Open questions\n- [ ] Red?\n" });
  draw(repo);
  for (const id of ["constructor", "tostring", "valueof"]) for (const tab of ["overview", "design", "plan"]) {
    Object.assign(ui.S, { card: id, tab });
    assert.match(ui.sheetHtml(ui.S.by.get(id)), new RegExp(`<code>${id}</code>`));
  }
});

test("what was written is not reported as refused when the board cannot be read again", async (t_) => {
  const repo = full(t_);
  const s = await live(t_, repo);
  fs.symlinkSync(path.join(repo, "nowhere"), path.join(paths(repo).cards, "written", "refs", "dead.md"));
  fs.appendFileSync(path.join(paths(repo).cards, "written", "design.md"), "\n[dead](refs/dead.md)\n");
  assert.equal((await s.act("resume", { id: "paused" })).status, 200);
  fs.rmSync(paths(repo).areas);
  fs.mkdirSync(paths(repo).areas);
  const r = await s.act("pause", { id: "asking", why: "later", until: "2027-01-01" });
  assert.deepEqual([r.status, r.json.ok, r.json.board], [200, true, undefined]);
  assert.equal(readCard(repo, "asking").hold, "later");
});

test("a question is found by its id before its place", async (t_) => {
  const repo = tempRepo(t_);
  putCard(repo, "a", { body: "## Open questions\n- [ ] First? <!-- ^zz11 -->\n- [ ] Second? <!-- ^0001 -->\n- [ ] Second? And third? <!-- ^zz33 -->\n" });
  const { pickQuestion } = await import("../lib/memory.mjs");
  const c = readCard(repo, "a");
  assert.deepEqual(["^0001", "0001", "1", "3", "Second?"].map((q) => pickQuestion(c, q).id), ["0001", "0001", "zz11", "zz33", "0001"]);
});

test("an idea shows the cards that speak of the same subject", (t_) => {
  const repo = full(t_);
  putCard(repo, "one", { status: "idea", fields: { title: "Newsletter with weekly summary", summary: "Send the best articles" } });
  putCard(repo, "two", { status: "done", fields: { title: "Weekly newsletter", summary: "Delivered by email" } });
  draw(repo);
  assert.deepEqual(ui.similar(ui.S.by.get("one")).map((c) => c.id), ["two"]);
  assert.deepEqual(ui.similar(ui.S.by.get("empty")), []);
});

test("a Plan that cannot be read does not count as nothing pending", (t_) => {
  const repo = full(t_);
  const { delivery } = boardData(repo).cards.find((c) => c.id === "given");
  const plan = planOf(repo, "given");
  fs.renameSync(plan, path.join(repo, "moved.md"));
  fs.symlinkSync(path.join(repo, "moved.md"), plan);
  assert.throws(() => moveCard(repo, { id: "given", to: "done", delivery: delivery.id, userSaid: "ok" }), /cannot be read/);
});

test("an empty list of delivered files proves nothing", (t_) => {
  const repo = full(t_);
  putCard(repo, "none", { status: "review", fields: { delivery: "checkout", checkout_hash: "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855", checkout_paths: "[]" }, design: "It does this.\n", plan: DONE });
  assert.ok(boardData(repo).cards.find((c) => c.id === "none").delivery.changed);
});

test("a delivery whose Plan is gone cannot be approved", (t_) => {
  const repo = full(t_);
  for (const how of [(p) => fs.rmSync(p), (p) => fs.symlinkSync("nowhere.md", p)]) {
    how(planOf(repo, "given"));
    const { delivery } = boardData(repo).cards.find((c) => c.id === "given");
    assert.throws(() => moveCard(repo, { id: "given", to: "done", delivery: delivery.id, userSaid: "ok" }), /there is no Plan/);
  }
});

test("every gray leans away from red, so a warm screen does not turn it pink, and text on it stays readable", () => {
  const css = fs.readFileSync(path.join(UI, "board.css"), "utf8");
  const dark = css.indexOf(":root[data-theme=dark]");
  const themes = { light: css.slice(0, dark), dark: css.slice(dark, css.indexOf("/* Base */")) };
  const linear = (hex) => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const light = ([r, g, b]) => 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const cube = (v) => (v > 0.008856 ? Math.cbrt(v) : 7.787 * v + 16 / 116);
  // The a* axis of CIE Lab: above zero is red, below zero is green.
  const red = (hex) => { const c = linear(hex); return 500 * (cube((0.4124 * c[0] + 0.3576 * c[1] + 0.1805 * c[2]) / 0.95047) - cube(light(c))); };
  const contrast = (one, two) => { const [a, b] = [one, two].map((hex) => light(linear(hex)) + 0.05).sort((x, y) => y - x); return a / b; };
  for (const [theme, text] of Object.entries(themes)) {
    const color = (name) => text.match(new RegExp(`--${name}:(#[0-9A-F]{6})`))[1];
    for (const name of ["canvas", ...(theme === "dark" ? ["card"] : []), "inset", "line", "line2", "ink", "ink2", "ink3", "st-archived", "arx"]) {
      assert.ok(red(color(name)) < -0.8, `${theme} --${name} ${color(name)} is too close to red`);
    }
    for (const ink of ["ink", "ink2"]) for (const under of ["canvas", "card", "inset"]) {
      assert.ok(contrast(color(ink), color(under)) >= 4.5, `${theme} --${ink} on --${under}`);
    }
  }
});

test("the marks of a step share no class with a rule of their own, so nothing else restyles them", () => {
  const css = fs.readFileSync(path.join(UI, "board.css"), "utf8");
  for (const [, state] of css.matchAll(/\.mk\.([a-z]+)\{/g)) {
    assert.doesNotMatch(css, new RegExp(`(^|[},])\\.${state}[{:,]`, "m"), `.${state} also styles something else`);
  }
});
