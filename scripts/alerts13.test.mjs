import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  initKondo, createItem, captureMemory, shapeItem, planItem, moveItem, readItem,
  cardAlert, designSize, formatDesignSizeDetail, checkDrift, strictFailures,
  updateStep, updateTest,
} from "./core.mjs";
import { runCli } from "./kondo.mjs";

const SAID = "ok";

function tmp(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-alerts13-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  initKondo(repo);
  return repo;
}

test("alerts by stage: idea and shaping inform; ready/building/review gate", (t) => {
  const repo = tmp(t);
  createItem(repo, { id: "i", title: "I", summary: "S", status: "idea" });
  captureMemory(repo, { id: "i", type: "decision", text: "First", userSaid: SAID });
  let alert = cardAlert(repo, readItem(repo, "i"));
  assert.equal(alert.ok, true);
  assert.doesNotMatch(alert.text, /^OUTDATED/);

  createItem(repo, { id: "sh", title: "Sh", summary: "S", status: "shaping", userSaid: SAID });
  shapeItem(repo, { id: "sh", text: "## Goal\nOne" });
  captureMemory(repo, { id: "sh", type: "decision", text: "Two", userSaid: SAID });
  captureMemory(repo, { id: "sh", type: "decision", text: "Three", userSaid: SAID });
  alert = cardAlert(repo, readItem(repo, "sh"));
  assert.equal(alert.ok, true);
  assert.match(alert.text, /^2 decisions not yet in the Design/);
  assert.match(alert.text, /consolidate once with kondo shape sh when the discussion ends/);
  assert.doesNotMatch(alert.text, /^OUTDATED/);

  planItem(repo, { id: "sh", text: "## Goal\nG\n\n## Tasks\n- [ ] t\n\n## Tests\n- [ ] x" });
  shapeItem(repo, { id: "sh", text: "## Goal\nTwo and Three." });
  planItem(repo, { id: "sh", text: "## Goal\nG\n\n## Tasks\n- [ ] t\n\n## Tests\n- [ ] x" });
  moveItem(repo, { id: "sh", to: "ready" });
  captureMemory(repo, { id: "sh", type: "decision", text: "Four", userSaid: SAID });
  alert = cardAlert(repo, readItem(repo, "sh"));
  assert.equal(alert.ok, false);
  assert.match(alert.text, /^OUTDATED: Design \(1 change/);

  moveItem(repo, { id: "sh", to: "building", force: true, why: "test" });
  alert = cardAlert(repo, readItem(repo, "sh"));
  assert.equal(alert.ok, false);
  assert.match(alert.text, /^OUTDATED:/);
});

test("alerts: building scope change vs rework consolidate", (t) => {
  const repo = tmp(t);
  const id = "w";
  createItem(repo, { id, title: "W", summary: "S", status: "shaping", userSaid: SAID });
  shapeItem(repo, { id, text: "Scope." });
  planItem(repo, { id, text: "## Goal\nG\n\n## Tasks\n- [ ] a\n\n## Tests\n- [ ] t" });
  moveItem(repo, { id, to: "ready" });
  moveItem(repo, { id, to: "building", force: true, why: "test" });
  shapeItem(repo, { id, text: "Bigger scope." });
  let alert = cardAlert(repo, readItem(repo, id));
  assert.deepEqual(alert.parts.map((p) => p.code), ["design_changed"]);
  assert.match(alert.text, /absorb the decisions into this round/);
  assert.match(alert.text, /OUTDATED: Design changed during building/);

  updateStep(repo, { id, done: 1 });
  updateTest(repo, { id, pass: 1, evidence: "t → ok" });
  moveItem(repo, { id, to: "review", ref: "PR#1", note: "checked", userSaid: SAID });
  moveItem(repo, { id, to: "building", rework: true, note: "fix" });
  captureMemory(repo, { id, type: "decision", text: "Trap fix", userSaid: SAID });
  alert = cardAlert(repo, readItem(repo, id));
  assert.match(alert.text, /consolidate the Design and run kondo plan w --sync before re-delivering/);
  assert.doesNotMatch(alert.text, /follow-up card/);
  shapeItem(repo, { id, text: "Trap fix applied." });
  alert = cardAlert(repo, readItem(repo, id));
  assert.match(alert.text, /consolidate the Design and run kondo plan w --sync before re-delivering/);
});

test("alerts: shaping capture stays quiet; brief still informs", (t) => {
  const repo = tmp(t);
  const cli = (...args) => runCli([...args, "--repo", repo]).out;
  createItem(repo, { id: "lab", title: "Lab", summary: "S", status: "shaping", userSaid: SAID });
  shapeItem(repo, { id: "lab", text: "## Goal\nFirst" });
  assert.doesNotMatch(cli("capture", "lab", "--type", "decision", "--user-said", SAID, "Second"), /OUTDATED|not yet in the Design/);
  assert.match(cli("brief", "lab"), /1 decision not yet in the Design/);
});

test("design size: sections, Portuguese out of scope, over count and dry-run detail", (t) => {
  const repo = tmp(t);
  const text = [
    "Intro line.",
    "## Goals",
    "Main body.",
    "```mermaid",
    "flowchart LR",
    "  A --> B",
    "```",
    "## Fora do escopo",
    "Not now.",
  ].join("\n");
  const size = designSize(text);
  assert.ok(size.outOfScope >= "Not now.".length);
  assert.ok(size.sections.some((s) => s.heading === "Goals" && s.chars > 0));
  const long = "x".repeat(5001);
  const big = designSize(long);
  assert.equal(big.over, 1);
  assert.match(big.warning, /Counted 5001 \/ 5000 \(1 over\)/);
  assert.match(formatDesignSizeDetail(big).join("\n"), /Mermaid:/);
  const cli = (...args) => runCli([...args, "--repo", repo]).out;
  createItem(repo, { id: "lab", title: "Lab", summary: "S" });
  assert.match(cli("shape", "lab", "--text", long, "--dry-run"), /\(intro\):/);
  shapeItem(repo, { id: "lab", text: long });
  const check = checkDrift(repo);
  assert.ok(check.warnings.some((w) => w.code === "design_long"));
  assert.equal(strictFailures(repo, check).some((w) => w.code === "design_long"), false);
});