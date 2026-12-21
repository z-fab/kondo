import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import os from "node:os";
import { initKondo, createItem, shapeItem, planItem, moveItem, updateStep, updateTest, strictFailures, checkDrift } from "./core.mjs";
import { parseStatusJson } from "./hooks/kondo-hook.mjs";

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), "hooks", "kondo-hook.mjs");
const SAID = "ok, pode seguir";
const PLAN = "## Goal\nShip it.\n\n## Approach\nThe simple way.\n\n## Tasks\n- [ ] Build it\n\n## Tests\n- [ ] It works";

const TMP_ROOT = path.join(os.tmpdir(), "kondo-hook-tests");

function seed() {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const dir = fs.mkdtempSync(path.join(TMP_ROOT, "run-"));
  execFileSync("git", ["init", "-b", "main"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: dir, stdio: "ignore" });
  fs.writeFileSync(path.join(dir, "README.md"), "base\n");
  execFileSync("git", ["add", "."], { cwd: dir, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: dir, stdio: "ignore" });
  initKondo(dir);
  return dir;
}

function makeReady(dir, id) {
  createItem(dir, { id, title: id, summary: "S", status: "shaping", userSaid: SAID });
  shapeItem(dir, { id, text: "Shape." });
  planItem(dir, { id, text: PLAN });
  moveItem(dir, { id, to: "ready" });
}

function makeBuilding(dir, id) {
  makeReady(dir, id);
  moveItem(dir, { id, to: "building", force: true, why: "test" });
}

function runHook(event, cwd, input = {}) {
  const r = spawnSync(process.execPath, [HOOK, event], {
    cwd,
    input: JSON.stringify({ cwd, ...input }),
    encoding: "utf8",
  });
  assert.equal(r.status, 0, r.stderr || r.stdout);
  return r.stdout.trim() ? JSON.parse(r.stdout) : null;
}

test("parseStatusJson: só o stdout válido conta; lixo não derruba o stop", () => {
  assert.deepEqual(parseStatusJson('{"building":[]}'), { building: [] });
  assert.equal(parseStatusJson('{"building":[]}\nError: warn'), null);
  assert.equal(parseStatusJson(""), null);
});

test("stop hook: check strict e lembrete de building podem sair juntos", () => {
  const dir = seed();
  makeBuilding(dir, "w");
  planItem(dir, { id: "w", text: PLAN });
  updateStep(dir, { id: "w", done: "1" });
  shapeItem(dir, { id: "w", text: "Desenho reescrito em building." });
  assert.ok(strictFailures(dir, checkDrift(dir)).length > 0);
  runHook("session-start", dir);
  const out = runHook("stop", dir);
  assert.ok(out?.systemMessage, out);
  assert.match(out.systemMessage, /kondo check --strict/);
  assert.match(out.systemMessage, /kondo resume/);
  assert.match(out.systemMessage, /w/);
});

test("stop hook: edições sem building lembram move com --user-said", () => {
  const dir = seed();
  makeReady(dir, "fila");
  runHook("session-start", dir);
  fs.writeFileSync(path.join(dir, "app.js"), "export {};\n");
  const out = runHook("stop", dir);
  assert.match(out?.systemMessage || "", /sem cartão em building/);
  assert.match(out.systemMessage, /fila/);
});

test("stop hook: building sem escrita na sessão com projeto editado lembra next/steps", () => {
  const dir = seed();
  makeBuilding(dir, "ativo");
  runHook("session-start", dir);
  fs.writeFileSync(path.join(dir, "app.js"), "export {};\n");
  const out = runHook("stop", dir);
  assert.match(out?.systemMessage || "", /next vazio|sem escrita/i);
  assert.match(out.systemMessage, /ativo/);
});

test("session-start menciona kondo resume", () => {
  const dir = seed();
  const out = runHook("session-start", dir);
  assert.match(out?.hookSpecificOutput?.additionalContext || "", /kondo resume/);
});
test("stop hook: depois de uma entrega na sessão não cobra o início de outro cartão em ready", () => {
  const dir = seed();
  makeReady(dir, "fila");
  makeBuilding(dir, "feito");
  runHook("session-start", dir);
  fs.writeFileSync(path.join(dir, "app.js"), "export {};\n");
  updateStep(dir, { id: "feito", done: "1" });
  updateTest(dir, { id: "feito", pass: "1", evidence: "node app.js → ok" });
  moveItem(dir, { id: "feito", to: "review", noRef: true, note: "Conferido" });
  const out = runHook("stop", dir);
  assert.doesNotMatch(out?.systemMessage || "", /sem cartão em building/);
});

test("stop hook: um arquivo apagado conta como edição e não derruba os outros avisos", () => {
  const dir = seed();
  makeReady(dir, "fila");
  runHook("session-start", dir);
  fs.rmSync(path.join(dir, "README.md"));
  const out = runHook("stop", dir);
  assert.match(out?.systemMessage || "", /sem cartão em building/);
});

test("stop hook: uma exclusão pendente de antes da sessão não é edição desta sessão", () => {
  const dir = seed();
  makeReady(dir, "fila");
  fs.rmSync(path.join(dir, "README.md"));
  runHook("session-start", dir);
  const out = runHook("stop", dir);
  assert.doesNotMatch(out?.systemMessage || "", /sem cartão em building/);
});

test("stop hook: registrar algo no inbox não silencia o lembrete de building", () => {
  const dir = seed();
  makeReady(dir, "fila");
  runHook("session-start", dir);
  spawnSync(process.execPath, [path.join(path.dirname(HOOK), "..", "kondo.mjs"), "capture", "--type", "info", "Uma ideia solta", "--repo", dir], { encoding: "utf8" });
  fs.writeFileSync(path.join(dir, "app.js"), "export {};\n");
  const out = runHook("stop", dir);
  assert.match(out?.systemMessage || "", /sem cartão em building/);
});

test("pre-tool-use: nega edição à mão das linhas com id do Project; overview.md e architecture.md seguem editáveis", () => {
  const dir = seed();
  fs.mkdirSync(path.join(dir, ".kondo", "project"), { recursive: true });
  for (const doc of ["rules", "practices", "glossary", "personas"]) {
    const out = runHook("pre-tool-use", dir, { tool_name: "Edit", tool_input: { file_path: path.join(dir, ".kondo", "project", `${doc}.md`) } });
    assert.equal(out?.hookSpecificOutput?.permissionDecision, "deny", doc);
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /kondo (rule|term|persona)/);
  }
  for (const doc of ["overview", "architecture"]) {
    assert.equal(runHook("pre-tool-use", dir, { tool_name: "Write", tool_input: { file_path: path.join(dir, ".kondo", "project", `${doc}.md`) } }), null, doc);
  }
});

test("pre-tool-use: nega Edit/Write no dod.json do cartão, inclusive em merged/; outros .json seguem livres", () => {
  const dir = seed();
  const files = [
    path.join(dir, ".kondo", "cards", "lab", "dod.json"),
    path.join(dir, ".kondo", "cards", "lab", "merged", "old", "dod.json"),
  ];
  for (const file of files) {
    for (const tool of ["Edit", "Write", "MultiEdit"]) {
      const out = runHook("pre-tool-use", dir, { tool_name: tool, tool_input: { file_path: file } });
      assert.equal(out?.hookSpecificOutput?.permissionDecision, "deny", `${tool} ${file}`);
      assert.match(out.hookSpecificOutput.permissionDecisionReason, /kondo dod <id>.*kondo journey.*kondo finding/);
    }
  }
  for (const rel of [["cards", "lab", "refs", "dod.json"], ["cards", "dod.json"], ["refs", "lab", "dod.json"], ["cards", "lab", "notes.json"]]) {
    assert.equal(runHook("pre-tool-use", dir, { tool_name: "Write", tool_input: { file_path: path.join(dir, ".kondo", ...rel) } }), null, rel.join("/"));
  }
});

test("pre-tool-use (2.4): nega Edit/Write em library.md e cita kondo library edit", () => {
  const dir = seed();
  for (const tool of ["Edit", "Write", "MultiEdit"]) {
    const out = runHook("pre-tool-use", dir, { tool_name: tool, tool_input: { file_path: path.join(dir, ".kondo", "library.md") } });
    assert.equal(out?.hookSpecificOutput?.permissionDecision, "deny", tool);
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /kondo library edit <id>/);
  }
});
