import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { initKondo, createItem, moveItem, readItem, readDesign, shapeItem, designSize, checkDrift, strictFailures, resolveActor } from "./core.mjs";

function setup(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-design-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  initKondo(repo);
  createItem(repo, { id: "lab", title: "Painel", summary: "Modal" });
  return repo;
}

test("Design length is advisory and counts the narrative only", (t) => {
  const repo = setup(t);
  const suffix = "\n\n~~~mermaid\ngraph TD\n  A --> B\n~~~\n\n## Out of scope\n" + "c".repeat(6000);
  const size = designSize("á".repeat(5000) + suffix);
  assert.equal(size.narrative, 5000);
  assert.equal(size.warning, "");
  assert.ok(size.mermaid > 0);
  assert.ok(size.outOfScope > 6000);
  const text = "á".repeat(5001) + suffix;
  assert.match(shapeItem(repo, { id: "lab", text }).size.warning, /5001/);
  assert.equal(readDesign(repo, "lab").text, text);
  const check = checkDrift(repo);
  assert(check.warnings.some((w) => w.code === "design_long"));
  assert(!strictFailures(repo, check).some((w) => w.code === "design_long"));
  // A done or archived card is history: size warnings no longer apply.
  moveItem(repo, { id: "lab", to: "archived", note: "superseded", userSaid: "pode arquivar" });
  assert(!checkDrift(repo).warnings.some((w) => w.code === "design_long" && w.item === "lab"));
  assert.equal(designSize("## Out of scope\nIgnored\n## Goals\nMain").narrative, "## Goals\nMain".length);
});

test("Patch by exact heading ignores fenced headings, avoids ambiguous edits and preserves other sections", (t) => {
  const repo = setup(t);
  const text = "Intro\n~~~\n## Modal\n~~~\n## Modal\nOld\n\n## Out of scope\nOther";
  const opts = { id: "lab", patch: "Modal", text: "New" };
  shapeItem(repo, { id: "lab", text });
  const seq = readItem(repo, "lab").seq;
  const preview = shapeItem(repo, { ...opts, diff: true });
  assert.match(preview.diff, /-Old\n\+New/);
  assert.equal(readItem(repo, "lab").seq, seq);
  assert.equal(readDesign(repo, "lab").text, text);
  assert.throws(() => shapeItem(repo, { ...opts, patch: "Wrong" }), /exact/);
  assert.throws(() => shapeItem(repo, { ...opts, text: "~~~\ncode" }), /unclosed/);
  assert.throws(() => shapeItem(repo, { ...opts, text: "## New heading" }), /body/);
  shapeItem(repo, opts);
  assert.equal(readDesign(repo, "lab").text, text.replace("Old", "New"));
  shapeItem(repo, { id: "lab", text: text + "\n## Modal" });
  assert.throws(() => shapeItem(repo, opts), /Found 2/);
});

test("CLI keeps decisions pending for a single consolidation without noisy captures", async (t) => {
  const repo = setup(t);
  const { runCli } = await import("./kondo.mjs");
  const cli = (...args) => runCli([...args, "--repo", repo]).out;
  const quote = "a".repeat(500);
  assert.equal(resolveActor({ userSaid: quote }).quote, quote);
  assert.throws(() => resolveActor({ userSaid: quote + "a" }), /limit 500/);
  cli("shape", "lab", "--text", "## Goal\nFirst");
  assert.doesNotMatch(cli("capture", "lab", "--type", "decision", "--user-said", quote, "Second"), /OUTDATED/);
  cli("capture", "lab", "--type", "decision", "--user-said", "sim", "--no-design-change", "minor", "Copy tweak");
  const pending = JSON.parse(cli("shape", "lab", "--pending", "--json"));
  assert.deepEqual(pending.pending.map(e => e.text), ["Second."]);
  assert.match(cli("brief", "lab"), /^1 decision not yet in the Design/);
  assert.match(cli("shape", "lab", "--patch", "Goal", "--text", "Second", "--diff"), /-First\n\+Second/);
  assert.match(cli("shape", "lab", "--text", "x".repeat(5001), "--dry-run"), /Counted 5001 \/ 5000 \(1 over\)/);
  assert.equal(readDesign(repo, "lab").text, "## Goal\nFirst");
  cli("shape", "lab", "--patch", "Goal", "--text", "Second");
  assert.match(cli("shape", "lab", "--pending"), /0 pending/);
});
