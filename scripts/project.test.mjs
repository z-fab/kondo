import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { execFileSync } from "node:child_process";
import {
  initKondo,
  createItem,
  createArea,
  captureMemory,
  readItem,
  readPlan,
  readConfig,
  briefItem,
  checkDrift,
  planItem,
  shapeItem,
  readChanges,
  planPersonas,
} from "./core.mjs";
import { runCli } from "./kondo.mjs";
import { buildUiPayload } from "./ui.mjs";
import { createRequestHandler } from "./server.mjs";
import {
  readProject,
  proposeRule,
  acceptRule,
  rejectRule,
  ruleOff,
  addTerm,
  projectPending,
  sessionLines,
  proseOf,
  shq,
  editPersona,
  fixTerm,
  synonymTerm,
  markAudit,
  projectPayload,
  avoidedInProse,
  AGENTS_START,
  AGENTS_END,
  KONDO_PRACTICES,
  PROJECT_DOCS,
} from "./project.mjs";

const SAID = "ok, vale para tudo";

function tempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-project-"));
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir });
  fs.writeFileSync(path.join(dir, "README.md"), "# Test\n");
  execFileSync("git", ["add", "."], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

function initRepo(lang = "pt") {
  const dir = tempRepo();
  runCli(["init", "--lang", lang, "--repo", dir]);
  return dir;
}

const cli = (dir, ...args) => runCli([...args, "--repo", dir]);
const cliJson = (dir, ...args) => JSON.parse(cli(dir, ...args, "--json").out);
const projectFile = (dir, doc) => path.join(dir, ".kondo", "project", `${doc}.md`);
const snapshot = (dir) => Object.fromEntries([
  ...PROJECT_DOCS.map((d) => [d, fs.readFileSync(projectFile(dir, d), "utf8")]),
  ["readme", fs.readFileSync(path.join(dir, ".kondo", "README.md"), "utf8")],
  ["agents", fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8")],
  ["config", fs.readFileSync(path.join(dir, ".kondo", "config"), "utf8")],
]);

const writeGoal = (dir, goal) => { const f = path.join(dir, ".kondo/project/overview.md"); fs.writeFileSync(f, fs.readFileSync(f, "utf8").replace(/^## Goal\n/m, `## Goal\n\n${goal}\n`)); };

test("init creates .kondo/project/, practices k01–k10, lang, README and the AGENTS.md block; a second run writes nothing", () => {
  const dir = tempRepo();
  const first = cliJson(dir, "init", "--lang", "pt");
  assert.deepEqual(first.project.created.sort(), PROJECT_DOCS.map((d) => `.kondo/project/${d}.md`).sort());
  assert.equal(readConfig(dir).lang, "pt");
  const practices = readProject(dir).practices;
  assert.deepEqual(practices.map((p) => [p.id, p.strength, p.state]), KONDO_PRACTICES.map((k) => [k[0], k[1], "active"]));
  assert.equal(practices[0].text, KONDO_PRACTICES[0][2], "Portuguese text word for word");
  assert.match(fs.readFileSync(path.join(dir, ".kondo", "README.md"), "utf8"), /kondo brief <id>/);
  assert.match(fs.readFileSync(path.join(dir, ".kondo", "README.md"), "utf8"), /obrigatórias/);
  const before = snapshot(dir);
  const second = cliJson(dir, "init");
  assert.deepEqual(second.project.created, []);
  assert.equal(second.project.readme.status, "unchanged");
  assert.equal(second.project.agents.status, "unchanged");
  assert.deepEqual(snapshot(dir), before, "init is idempotent");
  // An English ledger gets the English README and the same ids.
  const en = initRepo("en");
  assert.match(fs.readFileSync(path.join(en, ".kondo", "README.md"), "utf8"), /mandatory/);
  assert.equal(readProject(en).practices.length, 10);
});

test("the AGENTS.md block is idempotent and touches nothing outside it; CLAUDE.md is used when only it exists", () => {
  const dir = tempRepo();
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Mine\n\nMy own rules.\n");
  cli(dir, "init", "--lang", "en");
  const once = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.ok(once.startsWith("# Mine\n\nMy own rules.\n\n"));
  assert.equal(once.split(AGENTS_START).length, 2);
  // Text added after the block survives; the block is rewritten in place (here, in Portuguese).
  fs.writeFileSync(path.join(dir, "AGENTS.md"), `${once}\nAfter the block.\n`);
  const res = cliJson(dir, "readme", "--lang", "pt");
  assert.equal(res.agents.status, "updated");
  const twice = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.ok(twice.startsWith("# Mine\n\nMy own rules.\n\n"));
  assert.ok(twice.endsWith("\nAfter the block.\n"));
  assert.match(twice, /Este projeto registra/);
  assert.equal(twice.split(AGENTS_START).length, 2);
  assert.equal(twice.split(AGENTS_END).length, 2);
  assert.equal(cliJson(dir, "readme", "--lang", "pt").agents.status, "unchanged");

  const onlyClaude = tempRepo();
  fs.writeFileSync(path.join(onlyClaude, "CLAUDE.md"), "# Claude\n");
  const r = cliJson(onlyClaude, "init");
  assert.equal(r.project.agents.file, "CLAUDE.md");
  assert.ok(!fs.existsSync(path.join(onlyClaude, "AGENTS.md")));
  assert.match(fs.readFileSync(path.join(onlyClaude, "CLAUDE.md"), "utf8"), /^# Claude\n\n<!-- kondo -->/);
});

test("a MUST without --user-said stays proposed; accept with the user's words makes it active; accept without them is refused", () => {
  const dir = initRepo();
  const res = cliJson(dir, "rule", "propose", "Todo Painel abre em tela cheia.", "--must");
  assert.equal(res.state, "proposed");
  assert.equal(res.strength, "must");
  assert.throws(() => cli(dir, "rule", "accept", res.id, "--must"), /user's decision/);
  const acc = cliJson(dir, "rule", "accept", res.id, "--must", "--user-said", SAID);
  assert.deepEqual([acc.state, acc.strength, acc.by, acc.via], ["active", "must", "user", "chat"]);
  const rule = readProject(dir).rules.find((r) => r.id === res.id);
  assert.equal(rule.said, SAID);
  assert.match(fs.readFileSync(projectFile(dir, "rules"), "utf8"), new RegExp(`- ${res.id} · must · active · scope: all — Todo Painel abre em tela cheia\\.\\n  said: "${SAID}"`));
  // With the user's words at once, a proposal is active; from a decision it cites card and line.
  createItem(dir, { id: "lab", title: "Lab", summary: "S", status: "shaping", userSaid: SAID });
  const dec = captureMemory(dir, { id: "lab", type: "decision", text: "Labs em tela cheia.", userSaid: "isso vale pra todos os labs" });
  const direct = proposeRule(dir, { text: "Todo lab volta ao ponto da leitura.", from: [`lab^${dec.memoryId}`], userSaid: "isso vale pra todos os labs" });
  assert.equal(direct.state, "active");
  assert.equal(readProject(dir).rules.find((r) => r.id === direct.id).from, `lab ^${dec.memoryId}`);
  assert.throws(() => proposeRule(dir, { text: "Outra.", from: ["lab^zzzz"] }), /not a memory line/);
});

test("a rejected rule is kept and never proposed again", () => {
  const dir = initRepo();
  const r = proposeRule(dir, { text: "Toda tela tem modo escuro." });
  assert.throws(() => rejectRule(dir, { id: r.id }), /user's decision/);
  rejectRule(dir, { id: r.id, userSaid: "não, sem modo escuro" });
  assert.equal(readProject(dir).rules.find((x) => x.id === r.id).state, "rejected");
  assert.throws(() => proposeRule(dir, { text: "toda tela tem modo escuro" }), /rejected/);
  assert.throws(() => cli(dir, "rule", "propose", "Toda tela tem modo escuro.", "--user-said", "sim"), /rejected/);
  assert.equal(projectPending(dir).filter((p) => p.kind === "rule").length, 0);
  assert.equal(buildUiPayload(dir).project.rules.length, 0, "rejected lines are not listed");
});

test("rule off turns a kondo default off (k-ids only, the user's call)", () => {
  const dir = initRepo();
  assert.throws(() => ruleOff(dir, { id: "k04" }), /user's decision/);
  const r = proposeRule(dir, { text: "Algo.", userSaid: SAID });
  assert.throws(() => ruleOff(dir, { id: r.id, userSaid: SAID }), /kondo's defaults/);
  const off = cliJson(dir, "rule", "off", "k04", "--user-said", "pode desligar o k04");
  assert.equal(off.state, "off");
  const k04 = buildUiPayload(dir).project.practices.find((p) => p.id === "k04");
  assert.deepEqual([k04.state, k04.off, k04.kondo], ["retired", true, true]);
  createItem(dir, { id: "c", title: "C", summary: "S" });
  assert.ok(!briefItem(dir, "c").project.must.some((m) => m.id === "k04"));
  // Turned on again with the user's words.
  acceptRule(dir, { id: "k04", userSaid: "volta o k04" });
  assert.ok(briefItem(dir, "c").project.must.some((m) => m.id === "k04"));
});

test("brief: the goal, every MUST of the card's scope (never cut), none of another area, SHOULD up to 8, terms and the Plan's personas", () => {
  const dir = initRepo();
  createArea(dir, { slug: "conteudo", name: "Conteúdo", purpose: "Texto", why: "w", userSaid: SAID });
  createArea(dir, { slug: "mapa", name: "Mapa", purpose: "Mapa", why: "w", userSaid: SAID });
  const mine = [];
  for (let i = 1; i <= 14; i += 1) mine.push(proposeRule(dir, { text: `Regra obrigatória de conteúdo número ${i}.`, strength: "must", scope: "conteudo", userSaid: SAID }).id);
  const other = proposeRule(dir, { text: "Regra só do mapa.", strength: "must", scope: "mapa", userSaid: SAID }).id;
  for (let i = 1; i <= 6; i += 1) proposeRule(dir, { text: `Recomendação ${i}.`, scope: "conteudo", userSaid: SAID });
  const proposed = proposeRule(dir, { text: "Ainda proposta.", strength: "must", scope: "conteudo" }).id;
  fs.writeFileSync(projectFile(dir, "overview"), fs.readFileSync(projectFile(dir, "overview"), "utf8").replace("## Goal\n", "## Goal\n\nEnsinar arquitetura de IA brincando.\n"));
  addTerm(dir, { term: "Módulo", means: "unidade do mapa", avoid: "bloco", userSaid: SAID });
  addTerm(dir, { term: "Selo", means: "certificado", userSaid: SAID });
  cli(dir, "persona", "propose", "Aluna iniciante", "--wants", "aprender sem medo", "--user-said", SAID);
  createItem(dir, { id: "texto", title: "Texto do Módulo", summary: "Reescrever", status: "shaping", area: "conteudo", userSaid: SAID });
  shapeItem(dir, { id: "texto", text: "O desenho." });
  planItem(dir, { id: "texto", text: "## Goal\nReescrever.\n\n## Approach\nPersonas: Aluna iniciante — é quem lê o capítulo\n\n## Tasks\n- [ ] Escrever\n\n## Tests\n- [ ] Lido" });
  assert.deepEqual(readPlan(dir, "texto").personas, [{ name: "Aluna iniciante", why: "é quem lê o capítulo" }]);
  const b = briefItem(dir, "texto").project;
  assert.equal(b.goal, "Ensinar arquitetura de IA brincando.");
  const mustIds = b.must.map((m) => m.id);
  for (const id of [...mine, "k01", "k02", "k03", "k04", "k05"]) assert.ok(mustIds.includes(id), `${id} in the brief`);
  assert.equal(b.must.length, 19, "every MUST of the scope, none cut");
  assert.ok(!mustIds.includes(other), "no MUST of another area");
  assert.ok(!mustIds.includes(proposed), "a proposed rule is not in the brief");
  assert.equal(b.should.length, 8);
  assert.equal(b.shouldMore, 3);
  assert.deepEqual(b.terms.map((t) => t.term), ["Módulo"]);
  assert.equal(b.personas[0].name, "Aluna iniciante");
  assert.equal(b.personas[0].wants, "aprender sem medo");
  const text = cli(dir, "brief", "texto").out;
  for (const id of mine) assert.ok(text.includes(`- ${id} `));
  assert.ok(!text.includes(other));
  // The other area's card gets the map rule, not the content ones.
  createItem(dir, { id: "rota", title: "Rota", summary: "S", status: "shaping", area: "mapa", userSaid: SAID });
  const m = briefItem(dir, "rota").project.must.map((x) => x.id);
  assert.ok(m.includes(other) && !m.includes(mine[0]));
  // 14 + 5 MUST lines apply to conteudo: over the limit.
  assert.ok(checkDrift(dir).warnings.some((w) => w.code === "must_over_limit" && /conteudo/.test(w.message)));
  // A Plan without the line, or with "nenhuma", has no personas.
  assert.deepEqual(readPlan(dir, "rota").personas, []);
});

test("check flags an avoided term in prose, never in paths, file names or code", () => {
  const dir = initRepo();
  addTerm(dir, { term: "Módulo", means: "unidade do mapa", avoid: ["bloco", "blocos"], userSaid: SAID });
  createItem(dir, { id: "limpo", title: "Mapa dos módulos", summary: "Ler `bloco.json` em blocos/mapa e bloco.md" });
  shapeItem(dir, { id: "limpo", text: "Os dados ficam em `blocos/<id>/` e em blocos/manifesto.json.\n\n```js\nconst bloco = load();\n```\n\nNada mais." });
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "avoid_term_in_prose"), JSON.stringify(checkDrift(dir).warnings));
  createItem(dir, { id: "sujo", title: "Novo bloco no mapa", summary: "S" });
  const hits = checkDrift(dir).warnings.filter((w) => w.code === "avoid_term_in_prose");
  assert.equal(hits.length, 1);
  assert.equal(hits[0].item, "sujo");
  assert.match(hits[0].message, /"bloco".*title/);
  const prose = proseOf("veja `bloco` e src/bloco.js, bloco.md, mas o bloco fica.");
  assert.equal(prose.match(/bloco/g).length, 1, prose);
  // Accepting the word as a synonym clears the warning.
  const t = readProject(dir).terms[0].id;
  cli(dir, "term", "synonym", t, "--word", "bloco", "--user-said", "pode usar bloco também");
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "avoid_term_in_prose"));
});

test("arch_outdated: a decision captured with --arch outdates architecture.md until kondo arch update", () => {
  const dir = initRepo();
  createItem(dir, { id: "api", title: "API", summary: "S", status: "shaping", userSaid: SAID });
  const plain = captureMemory(dir, { id: "api", type: "decision", text: "Sem login.", userSaid: SAID });
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "arch_outdated"));
  const res = cliJson(dir, "capture", "api", "--type", "decision", "Trocar SQLite por Postgres.", "--arch", "--user-said", "vamos de postgres");
  const line = readItem(dir, "api").memory.find((e) => e.id === res.memoryId);
  assert.equal(line.arch, true);
  assert.equal(line.seq, 2);
  assert.ok(!readItem(dir, "api").memory.find((e) => e.id === plain.memoryId).arch);
  const w = checkDrift(dir).warnings.filter((x) => x.code === "arch_outdated");
  assert.equal(w.length, 1);
  assert.match(w[0].message, new RegExp(`api \\^${res.memoryId}`));
  assert.deepEqual(cliJson(dir, "arch").outdated.decisions.map((d) => d.mem), [res.memoryId]);
  assert.deepEqual(buildUiPayload(dir).project.architecture.outdated, { decisions: [{ card: "api", mem: res.memoryId, text: "Trocar SQLite por Postgres." }] });
  cli(dir, "arch", "update", "--text", "# Architecture\n\n## Stack\n\n- Postgres — dados\n\n## Modules\n\n- api · src/api — HTTP\n\n## Data\n\n## Integrations\n\n## Main flow\n");
  assert.ok(!checkDrift(dir).warnings.some((x) => x.code === "arch_outdated"));
  const arch = buildUiPayload(dir).project.architecture;
  assert.deepEqual(arch.modules, [{ name: "api", path: "src/api", role: "HTTP" }]);
  assert.equal(arch.outdated, null);
  // --arch is for decisions only; answer --arch marks the answer.
  assert.throws(() => cli(dir, "capture", "api", "--type", "info", "x", "--arch"), /--arch/);
  cli(dir, "ask", "api", "--question", "Qual fila?");
  cli(dir, "answer", "api", "--decision", "Redis.", "--arch", "--user-said", "redis");
  assert.ok(checkDrift(dir).warnings.some((x) => x.code === "arch_outdated"));
});

test("pending lists proposed rules, terms, personas, avoided words and open questions, each with its commands", () => {
  const dir = initRepo();
  const r = proposeRule(dir, { text: "Sem cor solta." });
  const t = cliJson(dir, "term", "add", "Tarefa", "--means", "pedido do cliente");
  const p = cliJson(dir, "persona", "propose", "Professora", "--from", "inferred from README");
  addTerm(dir, { term: "Módulo", avoid: "bloco", userSaid: SAID });
  createItem(dir, { id: "c", title: "Um bloco", summary: "S" });
  cli(dir, "ask", "c", "--question", "Qual cor?");
  const res = cliJson(dir, "pending");
  const kinds = res.items.map((i) => `${i.kind}:${i.id.split(/[#^]/)[0]}`);
  assert.deepEqual(kinds.sort(), [`avoid_term:${readProject(dir).terms.find((x) => x.text === "Módulo").id}`, `persona:${p.id}`, "question:c", `rule:${r.id}`, `term:${t.id}`].sort());
  const rule = res.items.find((i) => i.id === r.id);
  assert.deepEqual(rule.actions.map((a) => a.cmd), [
    `kondo rule accept ${r.id} --should --user-said '...'`,
    `kondo rule accept ${r.id} --must --user-said '...'`,
    `kondo rule reject ${r.id} --user-said '...'`,
  ]);
  assert.deepEqual(rule.actions[1].api, { method: "POST", path: `/api/project/rules/${r.id}`, body: { action: "accept", strength: "must" } });
  assert.match(res.items.find((i) => i.kind === "persona").src, /inferred from README/);
  assert.match(cli(dir, "pending").out, /kondo persona confirm/);
  // The board's list leaves the cards' questions to the board itself.
  assert.ok(!buildUiPayload(dir).project.pending.some((i) => i.kind === "question"));
  // "Fix the text" moves the word off the user's list (it is now the agent's job).
  cli(dir, "term", "fix", readProject(dir).terms.find((x) => x.text === "Módulo").id, "--word", "bloco", "--user-said", "corrige o texto");
  assert.ok(!projectPending(dir).some((i) => i.kind === "avoid_term"));
  assert.ok(checkDrift(dir).warnings.some((w) => w.code === "avoid_term_in_prose" && /asked to fix/.test(w.message)));
});

test("payload: DATA.project follows the 2.0 contract", () => {
  const dir = initRepo();
  const empty = buildUiPayload(dir).project;
  assert.deepEqual(Object.keys(empty).sort(), ["architecture", "empty", "files", "glossary", "lang", "overview", "pending", "personas", "practices", "rules"]);
  assert.equal(empty.lang, "pt");
  assert.equal(empty.empty, true);
  assert.deepEqual(empty.overview, { goal: "", for: "", inScope: [], outScope: [], success: [], audit: null });
  assert.deepEqual(Object.keys(empty.architecture).sort(), ["data", "flow", "integrations", "modules", "outdated", "stack"]);
  assert.deepEqual(empty.files, [".kondo/README.md", ...PROJECT_DOCS.map((d) => `.kondo/project/${d}.md`)]);
  assert.deepEqual(Object.keys(empty.practices[0]).sort(), ["briefs", "from", "id", "kondo", "off", "replacedBy", "said", "scope", "state", "strength", "text", "via"]);
  const r = proposeRule(dir, { text: "Sem cor solta.", strength: "must" });
  addTerm(dir, { term: "Módulo", means: "unidade", avoid: "bloco, blocos" });
  cli(dir, "persona", "propose", "Aluna", "--wants", "aprender", "--knows", "pouco", "--stuck-on", "jargão", "--context", "celular", "--journey", "Onde começo?", "--journey", "Quanto falta?");
  const p = buildUiPayload(dir).project;
  assert.equal(p.empty, false);
  assert.deepEqual(Object.keys(p.rules[0]).sort(), ["briefs", "from", "id", "replacedBy", "said", "scope", "state", "strength", "text", "via"]);
  assert.deepEqual([p.rules[0].id, p.rules[0].state, p.rules[0].strength, p.rules[0].scope], [r.id, "proposed", "must", ["all"]]);
  assert.deepEqual(Object.keys(p.glossary[0]).sort(), ["avoid", "from", "id", "means", "state", "term", "via"]);
  assert.deepEqual(p.glossary[0].avoid, ["bloco", "blocos"]);
  assert.deepEqual(Object.keys(p.personas[0]).sort(), ["context", "from", "id", "knows", "name", "questions", "said", "state", "stuckOn", "via", "wants"]);
  assert.deepEqual(p.personas[0].questions, ["Onde começo?", "Quanto falta?"]);
  assert.equal(p.personas[0].stuckOn, "jargão");
  for (const item of p.pending) {
    assert.deepEqual(Object.keys(item).sort(), ["actions", "id", "kind", "src", "text"]);
    assert.ok(["rule", "practice", "term", "persona", "avoid_term"].includes(item.kind));
    for (const a of item.actions) {
      assert.deepEqual(Object.keys(a).sort(), ["api", "cmd", "label"]);
      assert.equal(a.api.method, "POST");
      assert.match(a.api.path, /^\/api\/project\/(rules|terms|personas)\/[a-z0-9]+$/);
    }
  }
  // A ledger without .kondo/project/ still has the key, with empty lists.
  const legacy = tempRepo();
  initKondo(legacy);
  const lp = buildUiPayload(legacy).project;
  assert.deepEqual([lp.rules, lp.practices, lp.personas, lp.glossary, lp.pending, lp.files], [[], [], [], [], [], []]);
  assert.equal(lp.architecture.outdated, null);
});

const PORT = 4174;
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

test("server: the Project routes take the token, origin and limits of the others, and write by=user via=board", async () => {
  const dir = initRepo();
  const { token, handle } = handler(dir);
  const r = proposeRule(dir, { text: "Sem cor solta." });
  const url = `/api/project/rules/${r.id}`;
  assert.equal((await post(handle, url, { action: "accept" })).status, 403, "no token");
  assert.equal((await post(handle, url, { action: "accept" }, { "x-kondo-token": token, origin: "http://evil.example" })).status, 403, "cross origin");
  assert.equal((await post(handle, url, { action: "accept" }, { "x-kondo-token": token, "content-type": "text/plain" })).status, 415);
  assert.equal((await post(handle, url, { action: "explode" }, { "x-kondo-token": token })).status, 400);
  assert.equal((await post(handle, url, { action: "accept", strength: "huge" }, { "x-kondo-token": token })).status, 400);
  assert.equal(readProject(dir).rules[0].state, "proposed", "nothing written by refused requests");
  const ok = await post(handle, url, { action: "accept", strength: "must" }, { "x-kondo-token": token });
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.json).sort(), ["ok", "project"]);
  assert.equal(ok.json.project.rules[0].state, "active");
  assert.equal(ok.json.project.rules[0].strength, "must");
  const rule = readProject(dir).rules[0];
  assert.match(rule.via, /^board \d{4}-\d{2}-\d{2}$/);
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "rule_without_quote"), "a board click is the user's word");
  const again = await post(handle, url, { action: "accept", strength: "must" }, { "x-kondo-token": token });
  assert.equal(again.status, 422);
  assert.equal(again.json.ok, false);
  assert.equal((await post(handle, "/api/project/rules/rzzz", { action: "accept" }, { "x-kondo-token": token })).status, 404);
  // Terms and personas.
  const t = addTerm(dir, { term: "Módulo", avoid: "bloco" });
  const tr = await post(handle, `/api/project/terms/${t.id}`, { action: "accept" }, { "x-kondo-token": token });
  assert.equal(tr.json.project.glossary[0].state, "active");
  const syn = await post(handle, `/api/project/terms/${t.id}`, { action: "synonym", word: "bloco" }, { "x-kondo-token": token });
  assert.deepEqual(syn.json.project.glossary[0].avoid, []);
  const p = cliJson(dir, "persona", "propose", "Aluna");
  assert.equal((await post(handle, `/api/project/personas/${p.id}`, { action: "accept" }, { "x-kondo-token": token })).status, 400);
  const pc = await post(handle, `/api/project/personas/${p.id}`, { action: "confirm" }, { "x-kondo-token": token });
  assert.equal(pc.json.project.personas[0].state, "active");
  // Oversized bodies are refused like on the other routes.
  const big = await post(handle, url, { action: "accept", pad: "x".repeat(300 * 1024) }, { "x-kondo-token": token });
  assert.equal(big.status, 413);
});

test("a ledger fresh from init has no new check warning, before or after cards", () => {
  const dir = tempRepo();
  cli(dir, "init");
  const fresh = cliJson(dir, "check");
  assert.deepEqual([fresh.errors, fresh.warnings], [[], []]);
  // init over a ledger with cards adds no warning either.
  const old = tempRepo();
  initKondo(old);
  createItem(old, { id: "a", title: "Primeiro cartão", summary: "Algo para fazer" });
  const before = checkDrift(old).warnings.map((w) => w.code);
  cli(old, "init");
  assert.deepEqual(checkDrift(old).warnings.map((w) => w.code), before);
  // A hand edit that drops a section is reported; an active rule without the user's words too.
  fs.writeFileSync(projectFile(old, "rules"), "# Rules\n\n## Rules\n\n- r1ab · must · active · scope: all — Escrita à mão.\n");
  fs.writeFileSync(projectFile(old, "personas"), "# Personas\n");
  const codes = checkDrift(old).warnings.map((w) => w.code);
  assert.ok(codes.includes("rule_without_quote"));
  assert.ok(codes.includes("project_structure"));
});

test("SessionStart lines: the goal and the pending count; with cards and an empty Project, the audit reminder", () => {
  const dir = initRepo();
  assert.deepEqual(sessionLines(dir), ["Projeto: sem objetivo no overview · 0 item(ns) do Project esperam o usuário"]);
  createItem(dir, { id: "a", title: "A", summary: "S" });
  const lines = sessionLines(dir);
  assert.match(lines[1], /auditoria/);
  for (const l of lines) assert.ok(l.length <= 200);
  proposeRule(dir, { text: "Sem cor solta." });
  const after = sessionLines(dir);
  assert.match(after[0], /1 item\(ns\) do Project esperam o usuário \(kondo pending\)/);
  // The reminder holds until the Audit line is written, even with proposals (review r4 #2).
  assert.match(after[1], /^Project ainda sem auditoria \(1 cartão\(ões\)\): proponha a auditoria/);
  assert.throws(() => markAudit(dir, { sha: "abc1234" }), /no Goal yet/, "the audit needs a Goal");
  writeGoal(dir, "Ensinar IA com blocos.");
  markAudit(dir, { sha: "abc1234" });
  assert.equal(sessionLines(dir).length, 1, "the Audit line ends the reminder");
  assert.equal(projectPayload(dir).empty, false);
  const legacy = tempRepo();
  initKondo(legacy);
  createItem(legacy, { id: "a", title: "A", summary: "S" });
  assert.match(sessionLines(legacy)[0], /^No \.kondo\/project\/ and 1 card\(s\): run kondo init/, "no lang: English, as langOf");
});

test("2.0: kondo status opens with the Project line and the audit reminder, in the project's language", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-status20-"));
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const cli = (...args) => execFileSync("node", [path.join(path.dirname(new URL(import.meta.url).pathname), "kondo.mjs"), ...args, "--repo", repo], { encoding: "utf8" });
  cli("init", "--lang", "en");
  cli("new", "first", "--title", "First card", "--summary", "S");
  const out = cli("status");
  assert.match(out.split("\n")[0], /^Project: no goal in the overview yet · 0 Project item\(s\) waiting/);
  assert.match(out, /Empty Project with 1 card\(s\): propose the audit/);
});

// --- Review round (cross review of the 2.0 core) ---------------------------------------------------

test("review #1: an active rule without the user's words stays out of the brief, waits in pending and is accepted with them", () => {
  const dir = initRepo();
  const rules = projectFile(dir, "rules");
  fs.appendFileSync(rules, "\n- r9zz · must · active · scope: all — Escrita à mão sem citação.\n");
  createItem(dir, { id: "c", title: "C", summary: "S" });
  assert.ok(!briefItem(dir, "c").project.must.some((m) => m.id === "r9zz"));
  assert.ok(briefItem(dir, "c").project.must.some((m) => m.id === "k01"), "kondo defaults need no quote");
  const item = projectPending(dir).find((i) => i.id === "r9zz");
  assert.equal(item.kind, "rule");
  assert.match(item.src, /without the user's words/);
  assert.throws(() => acceptRule(dir, { id: "r9zz" }), /user's decision/);
  acceptRule(dir, { id: "r9zz", userSaid: "sim, vale" });
  assert.ok(briefItem(dir, "c").project.must.some((m) => m.id === "r9zz"));
  assert.ok(!projectPending(dir).some((i) => i.id === "r9zz"));
  assert.throws(() => acceptRule(dir, { id: "r9zz", userSaid: "de novo" }), /already active/);
  // Rejecting an unconfirmed active line works too.
  fs.appendFileSync(rules, "- r8zz · should · active · scope: all — Outra sem citação.\n");
  rejectRule(dir, { id: "r8zz", userSaid: "não" });
  assert.equal(readProject(dir).rules.find((r) => r.id === "r8zz").state, "rejected");
});

test("review #2: a .kondo/project (or one of its files) linked outside the repository is never written", () => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-outside-"));
  const dir = initRepo();
  const rules = projectFile(dir, "rules");
  const outFile = path.join(outside, "rules.md");
  fs.copyFileSync(rules, outFile);
  fs.rmSync(rules);
  fs.symlinkSync(outFile, rules);
  const before = fs.readFileSync(outFile, "utf8");
  assert.throws(() => proposeRule(dir, { text: "Nada fora." }), /outside the repository/);
  assert.equal(fs.readFileSync(outFile, "utf8"), before);

  const dir2 = tempRepo();
  initKondo(dir2);
  fs.symlinkSync(outside, path.join(dir2, ".kondo", "project"));
  assert.throws(() => cli(dir2, "init"), /outside the repository/);
  assert.deepEqual(fs.readdirSync(outside), ["rules.md"], "nothing created through the folder link");
});

test("review #3: the writer skips HTML comments like the reader", () => {
  const dir = initRepo();
  const rules = projectFile(dir, "rules");
  const commented = "<!--\n- r5cc · should · proposed · scope: all — Linha comentada.\n-->";
  fs.writeFileSync(rules, `# Rules\n\n## Rules\n\n${commented}\n`);
  assert.throws(() => rejectRule(dir, { id: "r5cc", userSaid: "não" }), /not found/);
  const r = proposeRule(dir, { text: "Nova." });
  const text = fs.readFileSync(rules, "utf8");
  assert.ok(text.includes(commented), "the comment is untouched");
  assert.ok(text.indexOf(`- ${r.id}`) > text.indexOf("-->"), "inserted after the comment, not inside it");
  assert.equal(readProject(dir).rules.length, 1);
  // A section that ends inside an unclosed comment is refused, not written into.
  fs.writeFileSync(rules, "# Rules\n\n## Rules\n\n<!-- aberto\n");
  assert.throws(() => proposeRule(dir, { text: "Outra." }), /HTML comment/);
});

test("review #4: rewriting a line keeps the indented lines kondo does not know, in order", () => {
  const dir = initRepo();
  const r = proposeRule(dir, { text: "Sem cor solta." });
  const rules = projectFile(dir, "rules");
  fs.writeFileSync(rules, fs.readFileSync(rules, "utf8").replace(`— Sem cor solta.\n`, `— Sem cor solta.\n  note: vem da revisão de março\n  ver também: docs/cores.md\n`));
  acceptRule(dir, { id: r.id, userSaid: "aceito" });
  const text = fs.readFileSync(rules, "utf8");
  assert.match(text, new RegExp(`- ${r.id} · should · active · scope: all — Sem cor solta\\.\\n  said: "aceito"\\n  note: vem da revisão de março\\n  ver também: docs/cores\\.md\\n`));
});

test("review #5: persona edit cannot rename to a rejected (or existing) persona", () => {
  const dir = initRepo();
  const a = cliJson(dir, "persona", "propose", "Professora");
  cli(dir, "persona", "reject", a.id, "--user-said", "não");
  const b = cliJson(dir, "persona", "propose", "Aluna");
  const c = cliJson(dir, "persona", "propose", "Mãe");
  assert.throws(() => editPersona(dir, { id: b.id, name: "professora" }), /rejected/);
  assert.throws(() => editPersona(dir, { id: b.id, name: "Mãe" }), new RegExp(`exists: ${c.id}`));
  assert.equal(editPersona(dir, { id: b.id, name: "Aluna", wants: "aprender" }).state, "proposed");
});

test("review #6: only markers on their own line delimit the AGENTS.md block, and the first install appends byte for byte", () => {
  const dir = tempRepo();
  const mention = "Write the block as `<!-- kondo -->` ... `<!-- /kondo -->` if you must.\n\nMore of my text.   \n\n\n";
  fs.writeFileSync(path.join(dir, "AGENTS.md"), mention);
  cli(dir, "init", "--lang", "en");
  const once = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.ok(once.startsWith(mention), "the author's text, trailing spaces included, is untouched");
  assert.equal(cliJson(dir, "readme", "--lang", "pt").agents.status, "updated");
  const twice = fs.readFileSync(path.join(dir, "AGENTS.md"), "utf8");
  assert.ok(twice.startsWith(mention));
  assert.match(twice, /Este projeto registra/);
  assert.doesNotMatch(twice, /This project keeps/);
  // A start marker without its end is refused, not guessed.
  fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Mine\n<!-- kondo -->\nhalf a block\n");
  assert.throws(() => cli(dir, "readme"), /without a "<!-- \/kondo -->" line/);
});

test("review #7: an --arch decision keeps the Architecture outdated after its card is merged", () => {
  const dir = initRepo();
  createItem(dir, { id: "a", title: "A", summary: "S", status: "shaping", userSaid: SAID });
  createItem(dir, { id: "b", title: "B", summary: "S", status: "shaping", userSaid: SAID });
  const d = captureMemory(dir, { id: "a", type: "decision", text: "Fila no Redis.", userSaid: "redis", arch: true });
  cli(dir, "merge", "a", "--into", "b", "--user-said", "junta");
  assert.ok(fs.existsSync(path.join(dir, ".kondo", "cards", "b", "merged", "a")));
  const w = checkDrift(dir).warnings.filter((x) => x.code === "arch_outdated");
  assert.equal(w.length, 1);
  assert.match(w[0].message, new RegExp(`a \\^${d.memoryId}`));
  cli(dir, "arch", "update");
  assert.ok(!checkDrift(dir).warnings.some((x) => x.code === "arch_outdated"));
});

test("review #8: inline code with any number of backticks is not prose", () => {
  assert.doesNotMatch(proseOf("use ``bloco`` and ```bloco``` here"), /bloco/);
  assert.doesNotMatch(proseOf("``a `bloco` b``"), /bloco/);
  assert.match(proseOf("o bloco fica, `x` também"), /bloco/);
  const dir = initRepo();
  addTerm(dir, { term: "Módulo", avoid: "bloco", userSaid: SAID });
  createItem(dir, { id: "c", title: "Ler ``bloco`` do mapa", summary: "S" });
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "avoid_term_in_prose"));
});

test("review #9: term fix is the user's choice; synonym and fix record who chose, from the chat or the board", async () => {
  const dir = initRepo();
  const t = addTerm(dir, { term: "Módulo", avoid: "bloco, blocos", userSaid: SAID });
  assert.throws(() => fixTerm(dir, { id: t.id, word: "bloco" }), /user's decision/);
  assert.throws(() => cli(dir, "term", "fix", t.id, "--word", "bloco"), /user's decision/);
  fixTerm(dir, { id: t.id, word: "bloco", userSaid: "corrige" });
  const { token, handle } = handler(dir);
  const res = await post(handle, `/api/project/terms/${t.id}`, { action: "synonym", word: "blocos" }, { "x-kondo-token": token });
  assert.equal(res.status, 200);
  const text = fs.readFileSync(projectFile(dir, "glossary"), "utf8");
  assert.match(text, /\n  choice: fix bloco · said: "corrige"\n/);
  assert.match(text, /\n  choice: synonym blocos · via: board \d{4}-\d{2}-\d{2}\n/);
  const term = readProject(dir).terms[0];
  assert.equal(term.said, SAID, "the term's own quote is kept");
  assert.equal(term.choices.length, 2);
});

test("review #10: suggested commands quote with single quotes, so $ and backticks never expand", () => {
  assert.equal(shq("it's $HOME `x`"), `'it'\\''s $HOME \`x\`'`);
  const quoted = execFileSync("sh", ["-c", `printf %s ${shq("it's $HOME `x`")}`], { encoding: "utf8" });
  assert.equal(quoted, "it's $HOME `x`");
  const dir = initRepo();
  addTerm(dir, { term: "Módulo", avoid: "d'$bloco", userSaid: SAID });
  createItem(dir, { id: "c", title: "A d'$bloco aqui", summary: "S" });
  proposeRule(dir, { text: "Sem cor." });
  const items = projectPending(dir, { questions: true });
  const cmds = items.flatMap((i) => i.actions.map((a) => a.cmd));
  assert.ok(cmds.length > 0);
  for (const cmd of cmds) assert.ok(!cmd.includes('"'), cmd);
  assert.ok(cmds.some((c) => c.includes(`--word 'd'\\''$bloco'`)), cmds.join("\n"));
  assert.ok(cmds.every((c) => !/--user-said/.test(c) || c.includes("--user-said '...'")));
});

test("review #11: fix/synonym need \"word\" only when the term avoids more than one word, and the error says so", async () => {
  const dir = initRepo();
  const one = addTerm(dir, { term: "Módulo", avoid: "bloco", userSaid: SAID });
  const two = addTerm(dir, { term: "Selo", avoid: "certificado, diploma", userSaid: SAID });
  const { token, handle } = handler(dir);
  assert.equal((await post(handle, `/api/project/terms/${one.id}`, { action: "fix" }, { "x-kondo-token": token })).status, 200);
  const bad = await post(handle, `/api/project/terms/${two.id}`, { action: "synonym" }, { "x-kondo-token": token });
  assert.equal(bad.status, 422);
  assert.match(bad.json.error, /"word" in the board's request body.*required when the term avoids more than one/);
  assert.throws(() => synonymTerm(dir, { id: two.id, userSaid: "ok" }), /--word on the CLI/);
});

test("review #12: a long goal is cut so the SessionStart line keeps the pending count", () => {
  const dir = initRepo();
  const goal = "Ensinar arquitetura de IA ".repeat(20).trim();
  fs.writeFileSync(projectFile(dir, "overview"), fs.readFileSync(projectFile(dir, "overview"), "utf8").replace("## Goal\n", `## Goal\n\n${goal}\n`));
  proposeRule(dir, { text: "Sem cor solta." });
  const [line] = sessionLines(dir);
  assert.ok(line.length <= 200, line);
  assert.match(line, /1 item\(ns\) do Project esperam o usuário \(kondo pending\)$/);
  assert.match(line, /…/);
});

// --- Review round 4 (Fable) -------------------------------------------------------------------------

const PLAN = (personas) => `## Goal\nFazer.\n\n## Approach\nPersonas: ${personas}\n\n## Tasks\n- [ ] Escrever\n\n## Tests\n- [ ] Lido`;

test("review r4 #1: avoid in Project docs skips attribution lines, retired/rejected entries and quotes; plurals and 'bloco/Módulo' count", () => {
  const dir = initRepo();
  const t = addTerm(dir, { term: "Módulo", avoid: "bloco", userSaid: SAID });
  const docHits = () => avoidedInProse(dir).filter((h) => h.file).map((h) => h.places[0]);
  // The user's own words in said:/from:, a quote and a retired rule are not new prose.
  proposeRule(dir, { text: "Mapa com nomes curtos.", userSaid: "o bloco tem que ter nome curto" });
  const r = proposeRule(dir, { text: "Todo bloco tem dono." });
  rejectRule(dir, { id: r.id, userSaid: SAID });
  fs.appendFileSync(projectFile(dir, "overview"), '\nO usuário disse "bloco" uma vez.\n');
  assert.deepEqual(docHits(), [], "said, rejected entry and quote are skipped");
  // A plural and a word glued to a slash are prose.
  fs.appendFileSync(projectFile(dir, "overview"), "\nOs blocos do mapa.\n");
  assert.deepEqual(docHits(), ["overview.md"]);
  const out = checkDrift(dir).warnings.find((w) => w.code === "avoid_term_in_prose");
  assert.match(out.message, new RegExp(`kondo term fix ${t.id} --word 'bloco' --user-said '\\.\\.\\.'`));
  assert.match(proseOf("ver bloco/Módulo"), /bloco Módulo/);
  assert.doesNotMatch(proseOf("em src/bloco/index.js"), /bloco/, "a path is still left out");
});

test("review r4 #2: the audit reminder holds until the Audit line, in the project's language; kondo project audit --done writes it", () => {
  const dir = initRepo("en");
  createItem(dir, { id: "a", title: "A", summary: "S" });
  proposeRule(dir, { text: "Short names." });
  const lines = sessionLines(dir);
  assert.match(lines[1], /^Project not audited yet \(1 card\(s\)\): propose the audit/);
  assert.equal(projectPayload(dir).overview.audit, null);
  assert.equal(projectPayload(dir).empty, false, "empty keeps its meaning");
  writeGoal(dir, "Teach AI.");
  const res = cliJson(dir, "project", "audit", "--done", "--sha", "abc1234");
  assert.equal(res.audit.sha, "abc1234");
  assert.match(fs.readFileSync(projectFile(dir, "overview"), "utf8"), /## Audit\n\n- \d{4}-\d{2}-\d{2} · abc1234\n?$/);
  assert.deepEqual(projectPayload(dir).overview.audit.sha, "abc1234");
  assert.equal(sessionLines(dir).length, 1);
  cli(dir, "project", "audit", "--done", "--sha", "def5678");
  assert.equal((fs.readFileSync(projectFile(dir, "overview"), "utf8").match(/^- \d{4}/gm) || []).length, 1, "the audit line is replaced, not repeated");
  // 2.1: without --done, the audit prints its reading plan (and still points to --done).
  assert.match(cli(dir, "project", "audit").out, /audit --done/);
});

test("review r4 #5: init --lang retranslates kondo's intact defaults; readme --lang records the language", () => {
  const dir = initRepo("pt");
  const k = (d) => readProject(d).practices.find((e) => e.id === "k01").text;
  const k02 = KONDO_PRACTICES.find((x) => x[0] === "k02");
  const before = k(dir);
  // k02 edited by hand stays as the user left it.
  fs.writeFileSync(projectFile(dir, "practices"), fs.readFileSync(projectFile(dir, "practices"), "utf8").replace(k02[2], "Minha versão da k02."));
  const res = cliJson(dir, "init", "--lang", "en");
  assert.equal(k(dir), KONDO_PRACTICES[0][3]);
  assert.notEqual(k(dir), before);
  assert.ok(res.project.retranslated.includes("k01"));
  assert.ok(!res.project.retranslated.includes("k02"));
  assert.equal(readProject(dir).practices.find((e) => e.id === "k02").text, "Minha versão da k02.");
  assert.equal(readConfig(dir).lang, "en");
  cli(dir, "readme", "--lang", "pt");
  assert.equal(readConfig(dir).lang, "pt");
});

test("review r4 #6: check reports malformed entry lines, missing state or strength and duplicate ids; a fresh ledger has none", () => {
  const fresh = initRepo();
  assert.deepEqual(checkDrift(fresh).warnings, []);
  const dir = initRepo();
  fs.appendFileSync(projectFile(dir, "rules"), [
    "- isto não é uma entrada",
    "- r1ab · scope: all — Sem força nem estado.",
    "- r2ab · should · proposed · scope: all — Uma.",
    "- r2ab · should · proposed · scope: all — Outra com o mesmo id.",
    "",
  ].join("\n"));
  const msgs = checkDrift(dir).warnings.filter((w) => w.code === "project_malformed").map((w) => w.message);
  assert.ok(msgs.some((m) => /isto não é uma entrada/.test(m)), msgs.join("\n"));
  assert.ok(msgs.some((m) => /r1ab has no state/.test(m)));
  assert.ok(msgs.some((m) => /r1ab has no strength/.test(m)));
  assert.ok(msgs.some((m) => /id r2ab is used twice/.test(m)));
});

test("review r4 #7: the Plan's Personas line splits by known names or ' — ', and check flags more than two and unknown names", () => {
  assert.deepEqual(planPersonas("Personas: Aluna — lê; e revisa, sempre"), [{ name: "Aluna", why: "lê; e revisa, sempre" }], "a ';' inside a why is not a new persona");
  assert.deepEqual(planPersonas("Personas: Aluna; Professora", ["Aluna", "Professora"]).map((p) => p.name), ["Aluna", "Professora"]);
  assert.deepEqual(planPersonas("Personas: Aluna — lê; Professora — corrige").map((p) => p.name), ["Aluna", "Professora"]);
  const dir = initRepo();
  const a = cliJson(dir, "persona", "propose", "Aluna");
  cli(dir, "persona", "confirm", a.id, "--user-said", SAID);
  createItem(dir, { id: "c", title: "C", summary: "S", status: "shaping", userSaid: SAID });
  shapeItem(dir, { id: "c", text: "O desenho." });
  planItem(dir, { id: "c", text: PLAN("Aluna — lê; Diretor — aprova; Mãe — acompanha") });
  const msgs = checkDrift(dir).warnings.filter((w) => w.code === "plan_personas").map((w) => w.message);
  assert.ok(msgs.some((m) => /3 personas \(at most two\)/.test(m)), msgs.join("\n"));
  assert.ok(msgs.some((m) => /"Diretor" is not in .kondo\/project\/personas.md: propose it \(kondo persona propose 'Diretor'/.test(m)));
  assert.ok(!msgs.some((m) => /"Aluna"/.test(m)));
});

test("review r4 #8: Project writes enter the activity log (changes, resume) with who wrote them; the payload says via", async () => {
  const dir = initRepo();
  const r = proposeRule(dir, { text: "Sem cor solta.", userSaid: SAID });
  const events = readChanges(dir, { all: true }).events.filter((e) => e.action === "project");
  assert.equal(events.length, 1);
  assert.match(events[0].summary, new RegExp(`Rule ${r.id} active .*by=user via=chat`));
  assert.equal(events[0].by, "user");
  assert.equal(events[0].via, "chat");
  assert.equal(projectPayload(dir).rules[0].via, "chat");
  const p = proposeRule(dir, { text: "Nomes curtos." });
  assert.equal(projectPayload(dir).rules.find((x) => x.id === p.id).via, "");
  const { token, handle } = handler(dir);
  await post(handle, `/api/project/rules/${p.id}`, { action: "accept" }, { "x-kondo-token": token });
  const board = readChanges(dir).events.filter((e) => e.action === "project");
  assert.equal(board.length, 1, "the board's write is an unread change");
  assert.equal(board[0].source, "ui");
  assert.match(board[0].summary, /by=user via=board/);
  assert.equal(projectPayload(dir).rules.find((x) => x.id === p.id).via, "board");
});

test("review r4 #4: a said line typed by hand into the Project is flagged against the write witness", () => {
  const dir = initRepo();
  proposeRule(dir, { text: "Pela CLI.", userSaid: SAID });
  assert.ok(!checkDrift(dir).warnings.some((w) => w.code === "project_edited_outside_cli"));
  fs.appendFileSync(projectFile(dir, "rules"), `- r9yy · must · active · scope: all — À mão.\n  from: chat · said: "eu nunca disse isso"\n`);
  const w = checkDrift(dir).warnings.find((x) => x.code === "project_edited_outside_cli");
  assert.ok(w);
  assert.match(w.message, /eu nunca disse isso/);
});

test("2.4 3.5: avoid_term_in_prose skips the default practices k01–k10 and backtick code in every document; a user's practice is still checked", () => {
  const dir = initRepo();
  assert.match(fs.readFileSync(projectFile(dir, "practices"), "utf8"), /k07 .*módulo/, "k07 says módulo (code)");
  addTerm(dir, { term: "Seção", means: "unidade do mapa", avoid: ["módulo"], userSaid: SAID });
  const hits = () => checkDrift(dir).warnings.filter((w) => w.code === "avoid_term_in_prose");
  assert.deepEqual(hits(), [], "no false positive from k07");
  assert.ok(!projectPending(dir).some((p) => p.kind === "avoid_term"));
  // Backtick code in a Project doc and in a card does not count.
  writeGoal(dir, "Cada `módulo` do código vira uma Seção.");
  createItem(dir, { id: "cod", title: "Mapa", summary: "Renomear o `módulo` de rotas" });
  assert.deepEqual(hits(), []);
  // A practice written by the user is checked.
  cli(dir, "rule", "propose", "Cada módulo tem um dono", "--practice");
  const h = hits();
  assert.equal(h.length, 1);
  assert.match(h[0].message, /"módulo".*practices\.md/);
});
