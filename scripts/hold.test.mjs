import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import {
  initKondo, createItem, readItem, updateItemFields, moveItem, shapeItem, planItem,
  checkDrift, strictFailures, cardAlert,
} from "./core.mjs";

const id = "lab";
function fixture(t) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-hold-"));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init");
  git("config", "user.name", "Kondo");
  git("config", "user.email", "kondo@example.com");
  const write = (name, text) => fs.writeFileSync(path.join(repo, name), text);
  const commit = () => { git("add", "."); git("commit", "-m", "test"); return "commit:" + git("rev-parse", "--short", "HEAD"); };
  write("a.md", "initial");
  const base = commit();
  initKondo(repo);
  createItem(repo, { id, title: "Lab", summary: "Try it" });
  const move = (to, args = {}) => moveItem(repo, { id, to, ...args });
  const set = (args) => updateItemFields(repo, { id, ...args });
  const build = () => {
    move("shaping", { userSaid: "Yes" });
    shapeItem(repo, { id, text: "Lab" });
    planItem(repo, { id, text: "## Goal\nLab\n\n## Tasks\n- [x] Lab\n\n## Tests\n- [x] Open — evidence: node test → ok" });
    move("ready");
    move("building");
  };
  return { repo, move, set, build, write, commit, base, item: () => readItem(repo, id) };
}

test("hold requires user consent and suspends only document warnings until released", t => {
  const { repo, move, set, build, item } = fixture(t);
  assert.throws(() => set({ hold: "Wait" }), /user/);
  set({ source: "ui", hold: "Wait" });
  assert.throws(() => move("shaping", { userSaid: "OK" }), /on hold/);
  set({ source: "ui", release: true });
  build();
  shapeItem(repo, { id, text: "New lab" });
  const strict = () => strictFailures(repo, checkDrift(repo)).map(w => w.code);
  assert.ok(strict().includes("design_outdated"));
  set({ hold: "Wait", resumeWhen: "After demo", userSaid: "Leave it for now" });
  assert.equal(item().resumeWhen, "After demo");
  assert.match(item().body, /Leave it for now/);
  assert.match(cardAlert(repo, item()).text, /ON HOLD/);
  assert.ok(checkDrift(repo).warnings.some(w => w.code === "design_outdated" && w.message.includes("Deferred")));
  assert.ok(!strict().includes("design_outdated"));
  assert.equal(strictFailures(repo, { warnings: [{ item: id, code: "edited_outside_cli" }] }).length, 1);
  assert.throws(() => move("review", { ref: "checkout", note: "Checked", userSaid: "OK" }), /on hold/);
  assert.throws(() => set({ release: true }), /user/);
  set({ release: true, userSaid: "Go" });
  assert.equal(item().hold, "");
  assert.ok(strict().includes("design_outdated"));
});

test("checkout detects changes, skips ledger, accepts only equivalent commit", t => {
  const { repo, move, set, build, item, write, base, commit } = fixture(t);
  build();
  write("a.md", "changed");
  write("new file", "new");
  move("review", { ref: "checkout", note: "Checked" });
  assert.equal(item().delivery, "checkout");
  set({ title: "Lab test" });
  assert.equal(item().checkoutChanged, false);
  assert.ok(checkDrift(repo).warnings.some(w => w.code === "checkout_pending"));
  write("new file", "updated");
  assert.equal(item().checkoutChanged, true);
  assert.throws(() => move("done", { userSaid: "OK" }), /Checkout changed/);
  assert.throws(() => set({ delivery: base }), /match the reviewed checkout/);
  write("new file", "new");
  write("a.md", "another");
  assert.equal(item().checkoutChanged, true);
  write("a.md", "changed");
  const sha = commit();
  assert.equal(item().checkoutChanged, false);
  set({ delivery: sha });
  assert.equal(item().delivery, sha);
  move("done", { userSaid: "Approved" });
});
