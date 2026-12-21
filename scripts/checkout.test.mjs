import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  checkoutFingerprint, cardCheckoutHash, initKondo, createItem, moveItem, planItem, shapeItem,
  readItem, readItems, updateItemFields, checkDrift,
} from "./core.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const id = "feat";

function gitRepo(t) {
  const repo = path.join(here, ".tmp-checkout-" + process.pid);
  fs.rmSync(repo, { recursive: true, force: true });
  fs.mkdirSync(repo, { recursive: true });
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" }).trim();
  execFileSync("git", ["init"], { cwd: repo });
  git("config", "user.name", "Kondo");
  git("config", "user.email", "k@example.com");
  fs.writeFileSync(path.join(repo, "a.md"), "one");
  git("add", ".");
  git("commit", "-m", "base");
  return { repo, git, commit: () => { git("add", "."); git("commit", "-m", "c"); return git("rev-parse", "HEAD"); } };
}

test("checkout fingerprints only files changed from HEAD, not the whole tree", (t) => {
  const { repo } = gitRepo(t);
  fs.writeFileSync(path.join(repo, "tracked.md"), "dirty");
  fs.writeFileSync(path.join(repo, "new.txt"), "n");
  fs.mkdirSync(path.join(repo, ".kondo", "cards"), { recursive: true });
  fs.writeFileSync(path.join(repo, ".kondo", "ignore.txt"), "ignored");
  const fp = checkoutFingerprint(repo);
  assert.deepEqual(fp.paths.sort(), ["new.txt", "tracked.md"]);
  const full = fs.readFileSync(path.join(repo, "a.md"), "utf8");
  fs.writeFileSync(path.join(repo, "a.md"), full + "\n");
  const fp2 = checkoutFingerprint(repo);
  assert.ok(fp2.paths.includes("a.md"));
});

test("set --delivery accepts a commit equivalent on the fingerprinted paths only", (t) => {
  const { repo, commit } = gitRepo(t);
  initKondo(repo);
  createItem(repo, { id, title: "F", summary: "S" });
  moveItem(repo, { id, to: "shaping", userSaid: "ok" });
  shapeItem(repo, { id, text: "D" });
  planItem(repo, { id, text: "## Goal\nG\n\n## Tasks\n- [x] T\n\n## Tests\n- [x] X — evidence: t → ok" });
  moveItem(repo, { id, to: "ready" });
  moveItem(repo, { id, to: "building" });
  fs.writeFileSync(path.join(repo, "tracked.md"), "x");
  fs.writeFileSync(path.join(repo, "noise-before.txt"), "old");
  moveItem(repo, { id, to: "review", ref: "checkout", note: "Checked" });
  const item = readItem(repo, id);
  fs.writeFileSync(path.join(repo, "noise-after.txt"), "unrelated");
  assert.equal(readItem(repo, id).checkoutChanged, false);
  const sha = commit();
  updateItemFields(repo, { id, delivery: `commit:${sha}` });
  assert.match(readItem(repo, id).delivery, /^commit:/);
  fs.writeFileSync(path.join(repo, "noise-after.txt"), "still unrelated");
  assert.equal(readItem(repo, id).checkoutChanged, false);
});

test("done with checkout delivery does not warn checkout_changed", (t) => {
  const { repo, commit } = gitRepo(t);
  initKondo(repo);
  createItem(repo, { id, title: "F", summary: "S" });
  moveItem(repo, { id, to: "shaping", userSaid: "ok" });
  shapeItem(repo, { id, text: "D" });
  planItem(repo, { id, text: "## Goal\nG\n\n## Tasks\n- [x] T\n\n## Tests\n- [x] X — evidence: t → ok" });
  moveItem(repo, { id, to: "ready" });
  moveItem(repo, { id, to: "building" });
  fs.writeFileSync(path.join(repo, "work.txt"), "delivered");
  moveItem(repo, { id, to: "review", ref: "checkout", note: "Checked" });
  moveItem(repo, { id, to: "done", userSaid: "Approved" });
  assert.equal(readItem(repo, id).delivery, "checkout");
  fs.writeFileSync(path.join(repo, "work.txt"), "changed after done");
  const warnings = checkDrift(repo).warnings.filter((w) => w.item === id);
  assert.ok(!warnings.some((w) => w.code === "checkout_changed"));
});
test("two checkout deliveries keep their own fingerprints in one read pass", (t) => {
  const { repo } = gitRepo(t);
  initKondo(repo);
  const deliver = (card, file) => {
    createItem(repo, { id: card, title: card, summary: "S" });
    moveItem(repo, { id: card, to: "shaping", userSaid: "ok" });
    shapeItem(repo, { id: card, text: "D" });
    planItem(repo, { id: card, text: "## Goal\nG\n\n## Tasks\n- [x] T\n\n## Tests\n- [x] X — evidence: t → ok" });
    moveItem(repo, { id: card, to: "ready" });
    moveItem(repo, { id: card, to: "building", force: true, why: "test" });
    fs.writeFileSync(path.join(repo, file), card);
    moveItem(repo, { id: card, to: "review", ref: "checkout", note: "Checked" });
  };
  deliver("one", "one.txt");
  deliver("two", "two.txt");
  const both = readItems(repo).filter((i) => ["one", "two"].includes(i.id));
  assert.deepEqual(both.map((i) => i.checkoutChanged), [false, false]);
  fs.writeFileSync(path.join(repo, "two.txt"), "changed");
  const after = Object.fromEntries(readItems(repo).map((i) => [i.id, i.checkoutChanged]));
  assert.equal(after.one, false);
  assert.equal(after.two, true);
});

function toReview(repo, card = id) {
  createItem(repo, { id: card, title: card, summary: "S" });
  moveItem(repo, { id: card, to: "shaping", userSaid: "ok" });
  shapeItem(repo, { id: card, text: "D" });
  planItem(repo, { id: card, text: "## Goal\nG\n\n## Tasks\n- [x] T\n\n## Tests\n- [x] X — evidence: t → ok" });
  moveItem(repo, { id: card, to: "ready" });
  moveItem(repo, { id: card, to: "building", force: true, why: "test" });
}

test("an empty checkout cannot be delivered; symlinks and the executable bit count", (t) => {
  const { repo, commit } = gitRepo(t);
  initKondo(repo);
  toReview(repo);
  assert.throws(() => moveItem(repo, { id, to: "review", ref: "checkout", note: "Checked" }), /no file changes outside \.kondo/);
  fs.writeFileSync(path.join(repo, "run.sh"), "echo hi");
  fs.symlinkSync("a.md", path.join(repo, "link.md"));
  moveItem(repo, { id, to: "review", ref: "checkout", note: "Checked" });
  assert.equal(readItem(repo, id).checkoutChanged, false);
  const sha = commit();
  assert.equal(readItem(repo, id).checkoutChanged, false, "committing the same files keeps the proof");
  fs.chmodSync(path.join(repo, "run.sh"), 0o755);
  assert.equal(readItem(repo, id).checkoutChanged, true, "chmod +x after delivery is a change");
  // The commit holds what was delivered (mode 100644): it is equivalent even if the file changed later.
  updateItemFields(repo, { id, delivery: "commit:" + sha });
  assert.match(readItem(repo, id).delivery, /^commit:/);
});

test("a checkout delivered before 1.1 (no checkout_paths) keeps the whole-tree fingerprint", (t) => {
  const { repo } = gitRepo(t);
  initKondo(repo);
  toReview(repo);
  fs.writeFileSync(path.join(repo, "work.txt"), "delivered");
  moveItem(repo, { id, to: "review", ref: "checkout", note: "Checked" });
  const file = path.join(repo, ".kondo", "cards", id, id + ".md");
  const text = fs.readFileSync(file, "utf8");
  // Simulate the 1.0 card: whole-tree hash, no path list.
  const legacy = cardCheckoutHash(repo, null);
  const old = text.replace(/^checkout_paths:.*\n(?:\s+- .*\n)*/m, "").replace(/^checkout_hash:.*$/m, "checkout_hash: " + legacy);
  assert.notEqual(old, text);
  fs.writeFileSync(file, old);
  assert.equal(readItem(repo, id).checkoutPaths, null);
  assert.equal(readItem(repo, id).checkoutChanged, false);
  fs.writeFileSync(path.join(repo, "work.txt"), "changed");
  assert.equal(readItem(repo, id).checkoutChanged, true);
});

test("a commit with a different mode on a delivered file is not equivalent", (t) => {
  const { repo, commit, git } = gitRepo(t);
  initKondo(repo);
  toReview(repo);
  fs.writeFileSync(path.join(repo, "run.sh"), "echo hi");
  moveItem(repo, { id, to: "review", ref: "checkout", note: "Checked" });
  fs.chmodSync(path.join(repo, "run.sh"), 0o755);
  const sha = commit();
  assert.throws(() => updateItemFields(repo, { id, delivery: "commit:" + sha }), /match the reviewed checkout/);
});

test("checkout in a kondo repo below the git root fingerprints paths relative to it", (t) => {
  const { repo: root, git } = gitRepo(t);
  const repo = path.join(root, "app");
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(repo, "x.js"), "1");
  git("add", "."); git("commit", "-m", "app");
  initKondo(repo);
  toReview(repo);
  fs.writeFileSync(path.join(repo, "x.js"), "2");
  moveItem(repo, { id, to: "review", ref: "checkout", note: "Checked" });
  assert.deepEqual(readItem(repo, id).checkoutPaths, ["x.js"]);
  assert.equal(readItem(repo, id).checkoutChanged, false);
  fs.writeFileSync(path.join(repo, "x.js"), "3");
  assert.equal(readItem(repo, id).checkoutChanged, true);
});
