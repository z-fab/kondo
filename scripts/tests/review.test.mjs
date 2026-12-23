// Cases found by the reviews of 3.0 by another model, each one a way to lose or forge something.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { paths, readCard, transaction } from "../lib/store.mjs";
import { createCard, moveCard, note } from "../lib/actions.mjs";
import { changeProject, init, readProject } from "../lib/project.mjs";
import { brief, briefText, markSeen, overview, unread } from "../lib/views.mjs";
import { decisionsOf } from "../lib/memory.mjs";
import { commit, gitIn, putCard, tempRepo } from "./helpers.mjs";

const HOOK = fileURLToPath(new URL("../hooks/kondo-hook.mjs", import.meta.url));
const STORE = new URL("../lib/store.mjs", import.meta.url).href;
const deadPid = () => Number(execFileSync(process.execPath, ["-p", "process.pid"], { encoding: "utf8" }));

test("init touches only the block between two marker lines", (t) => {
  const repo = tempRepo(t);
  const file = path.join(repo, "AGENTS.md");
  const mine = "The mark `<!-- kondo -->` opens the block.\n<!-- kondo --> is not alone here.\n\nMy own rule.\n\n```\n<!-- kondo -->\nexample\n<!-- /kondo -->\n```\n\n";
  fs.writeFileSync(file, `${mine}<!-- kondo -->\nold\n<!-- /kondo -->\n\nAfter.\n`);
  init(repo, { lang: "en" });
  const text = fs.readFileSync(file, "utf8");
  assert.ok(text.startsWith(mine) && text.endsWith("<!-- /kondo -->\n\nAfter.\n") && !text.includes("\nold\n"));
  fs.writeFileSync(file, "Only a mention of <!-- kondo --> and <!-- /kondo -->.\n");
  init(repo, { lang: "en" });
  assert.ok(fs.readFileSync(file, "utf8").startsWith("Only a mention of <!-- kondo --> and <!-- /kondo -->.\n\n<!-- kondo -->\n"));
});

test("taking the lock never writes through a link left in the cache", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  const outside = path.join(repo, "outside.txt");
  fs.writeFileSync(outside, "keep");
  fs.mkdirSync(paths(repo).cache, { recursive: true });
  fs.symlinkSync(outside, `${paths(repo).lock}.${process.pid}`);
  note(repo, { id: "a", text: "x" });
  assert.equal(fs.readFileSync(outside, "utf8"), "keep");
});

test("a dead owner's lock is cleared by one claim, and a dead claim by the next", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  const { lock, cache } = paths(repo);
  fs.mkdirSync(cache, { recursive: true });
  const dead = deadPid();
  fs.writeFileSync(lock, `${dead} abcd\n`);
  fs.writeFileSync(`${lock}.dead-abcd.1`, `${dead} ffff\n`);
  note(repo, { id: "a", text: "x" });
  assert.deepEqual(fs.readdirSync(cache).filter((f) => f.startsWith("write.lock")), []);
  // While the one who claimed it is alive, even if it does not move for a long time, nobody else clears it.
  fs.writeFileSync(lock, `${dead} abce\n`);
  fs.writeFileSync(`${lock}.dead-abce.1`, `${process.ppid} ffff\n`);
  const old = new Date(Date.now() - 3600000);
  fs.utimesSync(`${lock}.dead-abce.1`, old, old);
  assert.throws(() => transaction(repo, { wait: 150 }, () => ({})), /is writing/);
  assert.equal(fs.readFileSync(lock, "utf8"), `${dead} abce\n`);
});

test("many processes taking over a dead lock never write at the same time", async (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  const { lock, cache } = paths(repo);
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(lock, `${deadPid()} abcd\n`);
  const file = path.join(cache, "count");
  fs.writeFileSync(file, "0");
  const code = `import fs from "node:fs"; import { transaction } from ${JSON.stringify(STORE)};
    for (let i = 0; i < 15; i += 1) transaction(${JSON.stringify(repo)}, { wait: 20000 }, (tx) => { const n = Number(tx.read(${JSON.stringify(file)})); tx.write(${JSON.stringify(file)}, String(n + 1)); return {}; });`;
  const { spawn } = await import("node:child_process");
  await Promise.all(Array.from({ length: 8 }, () => new Promise((ok, no) => spawn(process.execPath, ["--input-type=module", "-e", code], { stdio: "inherit" }).on("exit", (c) => (c ? no(new Error(`exit ${c}`)) : ok())))));
  assert.equal(fs.readFileSync(file, "utf8"), "120");
});

test("spaces around a source do not hide that it was forged", (t) => {
  const repo = tempRepo(t, { git: true });
  createCard(repo, { id: "a", title: "A", summary: "a" });
  commit(repo);
  note(repo, { id: "a", text: "real" });
  const file = readCard(repo, "a").files.card;
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("## Notes\n", '## Notes\n- 2026-12-01: [note] Yes. (user, chat "Yes") ^zzzz\n'));
  assert.match(fs.readFileSync(file, "utf8"), /zzzz/);
  assert.throws(() => note(repo, { id: "a", text: "Yes", decision: true, source: " ^zzzz " }), /not written by kondo/);
  assert.equal(decisionsOf(readCard(repo, "a")).length, 0);
});

const RULES = "# Rules\n- r111 · must · active · scope: site — Site rule\n  said: \"site\"\n- r222 · should · active · scope: all — A preference\n- r333 · must · active · scope: all — Always\n";
test("the first change of an older Project keeps area guidelines and preferences as they were", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a", { fields: { area: "site" } });
  fs.mkdirSync(paths(repo).project, { recursive: true });
  const rules = path.join(paths(repo).project, "rules.md");
  fs.writeFileSync(rules, RULES);
  const seen = () => readProject(repo).guidelines.map((g) => [g.id, g.strength, g.scope.join()]).sort();
  const before = seen();
  changeProject(repo, { goal: "Go", userSaid: "Go" });
  assert.deepEqual(seen(), before);
  assert.match(briefText(brief(repo, "a")), /\^r111 Site rule[\s\S]*\^r222 A preference \[a preference|\^r222 A preference \[a preference[\s\S]*\^r111 Site rule/);
  for (const id of ["r111", "r222", "r333"]) changeProject(repo, { retire: `^${id}`, userSaid: "no more" });
  assert.deepEqual(seen(), []);
  assert.match(fs.readFileSync(rules, "utf8"), /r111 · must · retired · scope: site — Site rule — retired/);
  assert.throws(() => changeProject(repo, { retire: "^r333", userSaid: "again" }), /no guideline/);
});

test("retiring a guideline leaves other lines that mention it alone", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  const { guideline } = changeProject(repo, { guideline: "One rule", userSaid: "One rule" });
  const file = path.join(paths(repo).project, "index.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("## Goal\n", `## Goal\n- Comply with ^${guideline}\n`).replace("## Guidelines\n", `## Guidelines\n\`\`\`\n- example ^${guideline}\n\`\`\`\n`));
  changeProject(repo, { retire: `^${guideline}`, userSaid: "retire it" });
  const text = fs.readFileSync(file, "utf8");
  assert.ok(text.includes(`\n- Comply with ^${guideline}\n`) && text.includes(`\n- example ^${guideline}\n`));
  assert.equal(readProject(repo).guidelines.length, 0);
});

test("the session summary never calls Git, even with a checkout waiting for approval", (t) => {
  const repo = tempRepo(t, { git: true });
  putCard(repo, "a", { status: "building", design: "Text\n", plan: "## Goal\ng\n## Tasks\n- [x] t\n## Tests\n- [x] c — evidence: run → ok\n## Try it\n1. open\n" });
  commit(repo);
  fs.writeFileSync(path.join(repo, "code.js"), "1");
  moveCard(repo, { id: "a", to: "review", ref: "checkout" });
  const bin = path.join(repo, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "git"), `#!/bin/sh\necho called >> "${repo}/git-was-called"\nsleep 30\n`, { mode: 0o755 });
  const started = Date.now();
  const out = spawnSync(process.execPath, [HOOK, "session-start"], { input: JSON.stringify({ cwd: repo }), encoding: "utf8", env: { ...process.env, PATH: `${bin}:/usr/bin:/bin` } });
  assert.match(out.stdout, /review +a/);
  assert.ok(Date.now() - started < 3000);
  assert.ok(!fs.existsSync(path.join(repo, "git-was-called")));
  assert.equal(overview(repo).review[0].changed, "");
  assert.ok(gitIn(repo, "status", "--short"));
});

test("a card cannot take the name of its own documents", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  for (const id of ["plan", "design"]) assert.throws(() => createCard(repo, { id, title: "X" }), /reserved/);
});

test("a board change with the same time as one already read is still unread", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  const now = new Date("2026-12-23T10:00:00.000Z");
  note(repo, { id: "a", text: "one", via: "board", now });
  const shown = unread(repo);
  note(repo, { id: "a", text: "two", via: "board", now });
  note(repo, { id: "a", text: "three", via: "board", now: new Date(now - 1000) });
  markSeen(repo, shown);
  assert.equal(unread(repo).length, 2);
  markSeen(repo, unread(repo));
  assert.equal(unread(repo).length, 0);
});

test("the card file is protected under any of its names", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a", { design: "x\n" });
  fs.symlinkSync(path.join(paths(repo).cards, "a"), path.join(repo, "short"));
  const ask = (file) => spawnSync(process.execPath, [HOOK, "pre-tool-use"], { input: JSON.stringify({ cwd: repo, tool_input: { file_path: file } }), encoding: "utf8" }).stdout;
  for (const file of [".kondo/cards/a/a.md", ".kondo/cards/a/A.md", ".Kondo/cards/a/a.md", "short/a.md", ".kondo/cards/new/new.md"]) assert.match(ask(file), /deny/, file);
  for (const file of [".kondo/cards/a/design.md", "short/plan.md", ".kondo/cards/a/refs/a.md", "a/a.md"]) assert.equal(ask(file), "", file);
});
