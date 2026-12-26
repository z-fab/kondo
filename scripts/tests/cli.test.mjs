import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { COMMANDS, OLD, help, main } from "../lib/cli.mjs";
import { notesOf } from "../lib/memory.mjs";
import { readCard } from "../lib/store.mjs";
import { bytes, commit, putCard, tempRepo } from "./helpers.mjs";

const KONDO = fileURLToPath(new URL("../kondo.mjs", import.meta.url));
const HOOK = fileURLToPath(new URL("../hooks/kondo-hook.mjs", import.meta.url));
async function run(repo, ...args) {
  let out = "";
  let err = "";
  const code = await main([...args, "--repo", repo], { out: (s) => (out += s), err: (s) => (err += s) });
  return { code, out, err };
}
const all = (repo) => bytes(repo);

test("the help lists the 13 commands and stays under 3 KB", () => {
  assert.equal(Object.keys(COMMANDS).length, 13);
  const text = help();
  for (const name of Object.keys(COMMANDS)) assert.match(text, new RegExp(`^${name}\\b`, "m"));
  assert.ok(Buffer.byteLength(text) <= 3072);
  for (const [name, c] of Object.entries(COMMANDS)) {
    for (const option of Object.keys(c.options)) if (!["user-said", "dry-run"].includes(option)) assert.ok(c.usage.includes(option), `${name}: --${option} is not in the help`);
  }
});

test("an old command says the new form and writes nothing", async (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  const before = all(repo);
  for (const [name, now] of Object.entries(OLD)) {
    const r = await run(repo, name, "a", "--anything", "x");
    assert.equal(r.code, 1);
    assert.ok(r.err.includes(now), name);
  }
  assert.deepEqual(all(repo), before);
});

test("wrong use is refused with the usage of the command, and writes nothing", async (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  const before = all(repo);
  for (const [args, message] of [
    [["note", "a", "x", "--nope"], /Unknown option --nope/], [["note", "a"], /Missing: text/], [["note", "a", "x", "y"], /Unexpected argument "y"/],
    [["set", "a", "--next"], /--next needs a value/], [["set", "a", "--next", "--blocked", "x"], /--next needs a value/], [["set", "a", "--next", "x", "--next", "y"], /given twice/],
    [["set", "a", "--resume=yes"], /takes no value/], [["set", "a"], /Nothing to change/], [["fly"], /Unknown command/], [["constructor"], /Unknown command/], [["note", "a", "x", "--constructor", "y"], /Unknown option/],
    [["status", "a"], /Unexpected argument/], [["project", "--when", "x"], /goes with a change/],
  ]) {
    const r = await run(repo, ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.err, message);
  }
  assert.deepEqual(all(repo), before);
});

test("an id that does not exist is an error in every command that takes one, and moves nothing", async (t) => {
  const repo = tempRepo(t, { git: true });
  putCard(repo, "a");
  fs.mkdirSync(path.join(repo, ".kondo/.cache"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".kondo/.cache/activity.jsonl"), `${JSON.stringify({ ts: "2026-01-02T00:00:00.000Z", kind: "write", source: "ui", item: "a", summary: "x" })}\n`);
  const before = all(repo);
  for (const args of [["brief", "zz"], ["check", "zz"], ["set", "zz", "--next", "x"], ["ask", "zz", "x?"], ["answer", "zz", "x", "--user-said", "x"], ["note", "zz", "x"], ["move", "zz", "shaping"], ["project", "zz"], ["new", "b", "--title", "B", "--follows", "zz"], ["status", "zz", "--seen"]]) {
    const r = await run(repo, ...args);
    assert.equal(r.code, 1, args.join(" "));
    assert.match(r.err, /no card "zz"|no section "zz"|Unexpected argument "zz"/);
  }
  assert.deepEqual(all(repo), before);
});

test("--dry-run writes nothing in any command that writes", async (t) => {
  const repo = tempRepo(t, { git: true });
  putCard(repo, "a", { body: "## Open Questions\n- [ ] Which? <!-- ^qqqq -->" });
  putCard(repo, "b", { status: "idea" });
  fs.mkdirSync(path.join(repo, ".kondo/.cache"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".kondo/.cache/activity.jsonl"), `${JSON.stringify({ ts: "2026-01-02T00:00:00.000Z", kind: "write", source: "ui", item: "a", summary: "Answered" })}\n`);
  const words = ["--user-said", "yes"];
  const calls = {
    init: [["--lang", "pt"]], status: [["--seen"]], new: [["c", "--title", "C"]], ask: [["a", "Why?"]], answer: [["a", "This", ...words]],
    project: [["--goal", "Go", ...words], ["--guideline", "Be short", ...words], ["--new-section", "voice", "--title", "Voice", "--when", "writing", ...words]],
    set: [["a", "--next", "x"], ["a", "--pause", "later", "--until", "2099-01-01", ...words]], note: [["a", "x"], ["a", "x", "--decision", ...words]], move: [["b", "shaping"]],
  };
  assert.deepEqual(Object.keys(calls).sort(), Object.keys(COMMANDS).filter((c) => COMMANDS[c].options["dry-run"]).sort());
  const before = all(repo);
  for (const [name, list] of Object.entries(calls)) {
    for (const args of list) {
      const r = await run(repo, name, ...args, "--dry-run");
      assert.equal(r.code, 0, `${name} ${args.join(" ")}: ${r.err}`);
      assert.deepEqual(all(repo), before, name);
    }
  }
});

test("a card goes from idea to done by the commands", async (t) => {
  const repo = tempRepo(t, { git: true });
  const ok = async (...args) => {
    const r = await run(repo, ...args);
    assert.equal(r.code, 0, `${args.join(" ")}\n${r.err}${r.out}`);
    return r.out;
  };
  const said = ["--user-said", "pode seguir"];
  await ok("init", "--lang", "pt");
  await ok("new", "dark-theme", "--title", "Dark theme", "--summary", "Read at night");
  await ok("move", "dark-theme", "shaping");
  await ok("ask", "dark-theme", "Follow the system?", "--option", "Yes", "--option", "No");
  await ok("answer", "dark-theme", "Yes, follow the system", ...said);
  const id = readCard(repo, "dark-theme").doc.lines.join("\n").match(/\^([a-z0-9]{4}) #s1/)[1];
  const dir = path.join(repo, ".kondo/cards/dark-theme");
  assert.match((await run(repo, "check", "dark-theme")).out, /no Design[\s\S]*no Plan/);
  fs.writeFileSync(path.join(dir, "design.md"), `## Overview\nIt follows the system ^${id}.\n\n## How it works\nx\n\n## Out of scope\nx\n`);
  fs.writeFileSync(path.join(dir, "plan.md"), "---\nplan_seq: 1\n---\n## Goal\nGo\n\n## Tasks\n- [ ] Colors\n\n## Tests\n- [ ] Contrast\n- [ ] On a phone\n\n## Try it\n- Open it at night\n");
  assert.match(await ok("check", "dark-theme"), /ready for ready, with the user's word/);
  assert.equal((await run(repo, "move", "dark-theme", "building")).code, 1);
  await ok("move", "dark-theme", "building", ...said);
  fs.writeFileSync(path.join(repo, "app.txt"), "dark\n");
  const plan = fs.readFileSync(path.join(dir, "plan.md"), "utf8");
  fs.writeFileSync(path.join(dir, "plan.md"), plan.replace("- [ ] Colors", "- [x] Colors").replace("- [ ] Contrast", "- [x] Contrast — evidence: npm test → 3 ok"));
  const out = JSON.parse(await ok("move", "dark-theme", "review", "--ref", "checkout", "--json"));
  assert.deepEqual(out.pending, ["On a phone"]);
  const sha = commit(repo);
  await ok("set", "dark-theme", "--commit", sha);
  assert.match(await ok("status"), /review {3}dark-theme/);
  assert.match((await run(repo, "move", "dark-theme", "done", "--delivery", out.delivery, ...said)).err, /On a phone/);
  await ok("move", "dark-theme", "done", "--delivery", out.delivery, "--accept", "On a phone", ...said);
  assert.match(await ok("recall", "follow the system"), /pode seguir|Yes, follow/);
  assert.match(await ok("brief", "dark-theme"), /Stage: done/);
  assert.equal((await run(repo, "check")).code, 0);
});

test("several processes writing at once lose nothing", async (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  fs.mkdirSync(path.join(repo, ".kondo/.cache"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".kondo/.cache/write.lock"), "999999"); // left by a dead process
  const exec = promisify(execFile);
  await Promise.all(Array.from({ length: 12 }, (_, i) => exec(process.execPath, [KONDO, "note", "a", `Note number ${i}`, "--repo", repo])));
  assert.equal(new Set(notesOf(readCard(repo, "a")).map((n) => n.text)).size, 12);
  assert.deepEqual(fs.readdirSync(path.join(repo, ".kondo/.cache")).filter((f) => f.startsWith("write.lock")), []);
});

test("the board changes are marked as read only when they were shown", async (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a");
  fs.mkdirSync(path.join(repo, ".kondo/.cache"), { recursive: true });
  const add = (ts, summary) => fs.appendFileSync(path.join(repo, ".kondo/.cache/activity.jsonl"), `${JSON.stringify({ ts, kind: "write", source: "ui", item: "a", summary })}\n`);
  add("2026-01-02T00:00:00.000Z", "First");
  assert.match((await run(repo, "status")).out, /1 change\(s\) made on the board/);
  assert.match((await run(repo, "status", "--seen")).out, /a: First/);
  add("2026-01-02T00:00:01.000Z", "Second");
  assert.match((await run(repo, "status", "--seen")).out, /Second/);
  assert.match((await run(repo, "status", "--seen")).out, /Nothing new/);
});

test("the session hook always gives a text, without Git and well before its limit", (t) => {
  const repo = tempRepo(t, { git: true });
  for (let i = 0; i < 80; i += 1) putCard(repo, `c${i}`, { status: ["idea", "shaping", "ready", "building", "review"][i % 5] });
  // A Git that never answers.
  const bin = path.join(repo, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, "git"), "#!/bin/sh\nsleep 30\n", { mode: 0o755 });
  const hook = (event, input) => spawnSync(process.execPath, [HOOK, event], { input: JSON.stringify(input), encoding: "utf8", env: { ...process.env, PATH: `${bin}:${process.env.PATH}` }, timeout: 4000 });
  const started = Date.now();
  const text = JSON.parse(hook("session-start", { cwd: path.join(repo, "bin") }).stdout).hookSpecificOutput.additionalContext;
  assert.ok(Date.now() - started < 3000);
  assert.match(text, /idea 16[\s\S]*kondo brief/);
  assert.ok(text.length < 4000, `${text.length} characters`);
  fs.mkdirSync(path.join(repo, ".kondo/cards/broken/broken.md"), { recursive: true });
  assert.match(hook("session-start", { cwd: repo }).stdout, /could not be made/);
  const denied = (file) => hook("pre-tool-use", { cwd: repo, tool_input: { file_path: file } }).stdout.includes("deny");
  assert.ok(denied(".kondo/cards/c1/c1.md"));
  assert.ok(denied(path.join(repo, ".kondo/cards/c1/merged/x/x.md")));
  for (const free of [".kondo/cards/c1/design.md", ".kondo/cards/c1/plan.md", ".kondo/project/index.md", "app.txt"]) assert.ok(!denied(free), free);
  assert.equal(hook("session-start", { cwd: path.dirname(repo) }).stdout, "");
});

test("status with 80 cards in a Git repository takes less than half a second", (t) => {
  const repo = tempRepo(t, { git: true });
  const text = "## Tasks\n- [ ] One\n\n## Tests\n- [ ] Two\n";
  for (let i = 0; i < 80; i += 1) putCard(repo, `c${i}`, { status: ["idea", "shaping", "ready", "building", "review"][i % 5], design: `## Overview\n${"x ".repeat(2000)}`, plan: text, body: `## Decisions\n${Array.from({ length: 12 }, (_, k) => `- 2026-01-02: [decision] One ${k}. (user, chat "1") ^${String(i * 12 + k).padStart(4, "0")} #s${k + 1}`).join("\n")}` });
  commit(repo);
  const times = Array.from({ length: 10 }, () => {
    const at = performance.now();
    assert.equal(spawnSync(process.execPath, [KONDO, "status", "--repo", repo]).status, 0);
    return performance.now() - at;
  }).sort((a, b) => a - b);
  assert.ok(times[5] < 500, `median ${Math.round(times[5])} ms`);
});

// --- The documents say what the code does ---------------------------------------------------------

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const doc = (name) => fs.readFileSync(path.join(ROOT, name), "utf8");

test("the skill lists every command and names only options that exist", () => {
  const skill = doc("skills/kondo/SKILL.md");
  const table = skill.slice(skill.indexOf("## Commands"), skill.indexOf("## Ending"));
  assert.deepEqual([...table.matchAll(/`([a-z]+)`/g)].map((m) => m[1]).sort(), Object.keys(COMMANDS).sort());
  const known = new Set(["repo", "json", "help", ...Object.values(COMMANDS).flatMap((c) => Object.keys(c.options))]);
  for (const name of ["skills/kondo/SKILL.md", "references/format.md", "references/first-card.md", "references/areas.md", "references/shaping.md", "README.md"]) for (const m of doc(name).replace(/^(claude|codex|agent|agy|git|node) .*$/gm, "").matchAll(/(?<![\w-])--([a-z][a-z-]+)/g)) if (!["scope", "test"].includes(m[1])) assert.ok(known.has(m[1]), `${name}: --${m[1]}`);
});

test("every file the skill and the references point to exists", () => {
  for (const name of ["skills/kondo/SKILL.md", "references/format.md", "references/areas.md", "references/shaping.md"]) {
    const from = path.dirname(path.join(ROOT, name));
    const targets = [...doc(name).replace(/```[\s\S]*?```/g, "").matchAll(/`((?:\.\.\/)+references\/[\w-]+\.md)`|\]\(([\w./-]+\.md)\)/g)].map((m) => m[1] || m[2]);
    assert.ok(targets.length || name !== "skills/kondo/SKILL.md", name);
    for (const target of targets) assert.ok(fs.existsSync(path.resolve(from, target)), `${name}: ${target}`);
  }
});

test("a new card with words like another says to check, not that they are the same", (t) => {
  const repo = tempRepo(t);
  const run = (...args) => spawnSync(process.execPath, [KONDO, ...args, "--repo", repo], { encoding: "utf8" });
  run("new", "a", "--title", "Dark theme", "--summary", "x");
  const r = run("new", "b", "--title", "Theme picker", "--summary", "x");
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /check if it is the same subject: a \(idea\)/);
  assert.doesNotMatch(r.stdout, /already a card about this/);
});

test("a decision made in building reminds of the task", (t) => {
  const repo = tempRepo(t);
  const run = (...args) => spawnSync(process.execPath, [KONDO, ...args, "--repo", repo], { encoding: "utf8" });
  run("new", "a", "--title", "Dark theme", "--summary", "x");
  const say = () => run("note", "a", "One more thing", "--decision", "--user-said", "ok").stdout;
  assert.doesNotMatch(say(), /under Tasks/);
  const file = path.join(repo, ".kondo/cards/a/a.md");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("status: idea", "status: building"));
  assert.match(say(), /add it under Tasks in plan\.md/);
});

test("the first card, by hand, runs from the start to Done", (t) => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(process.env.TMPDIR || "/tmp", "kondo-readme-")));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const script = doc("references/first-card.md").match(/```bash\n([\s\S]*?)```/)[1].replace(/^alias .*$/m, `kondo() { "${process.execPath}" "${KONDO}" "$@"; }`);
  const env = { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" };
  const r = spawnSync("bash", ["-e", "-o", "pipefail", "-c", script], { cwd: repo, encoding: "utf8", env });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.equal(readCard(repo, "open-reading").stage, "done");
});

test("the README and the manifests point to files that exist", () => {
  const files = [...doc("README.md").matchAll(/(?:src|srcset)="([^"]+)"|\]\((?!https?:|#)([^)#]+)/g)].map((m) => m[1] || m[2]);
  for (const f of [".codex-plugin/plugin.json", ".cursor-plugin/plugin.json"]) files.push(JSON.parse(doc(f)).logo || JSON.parse(doc(f)).interface.logo);
  assert.ok(files.length > 10);
  for (const f of files) assert.ok(doc(f).length, f);
});

test("every manifest has the same version, and the changelog starts with it", () => {
  const files = [".claude-plugin/plugin.json", ".codex-plugin/plugin.json", ".cursor-plugin/plugin.json", ".antigravity-plugin/plugin.json"].map((f) => JSON.parse(doc(f)).version);
  const markets = [".claude-plugin/marketplace.json", ".cursor-plugin/marketplace.json"].map((f) => JSON.parse(doc(f)).plugins[0].version);
  assert.equal(new Set([...files, ...markets]).size, 1);
  assert.equal(doc("CHANGELOG.md").match(/^## (\S+)/m)[1], files[0]);
});
