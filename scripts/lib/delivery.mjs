// What was delivered: the reference, the files behind a checkout delivery, and one identity that changes
// with any of them. An approval is given to an identity, so it never reaches a delivery nobody saw.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { fail, sha } from "./store.mjs";

export function git(repo, args, { input, timeout = 20000, optional = true } = {}) {
  try {
    return execFileSync("git", args, { cwd: repo, encoding: "utf8", input, timeout, maxBuffer: 128 * 1024 * 1024, stdio: [input === undefined ? "ignore" : "pipe", "pipe", "ignore"], env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
  } catch (error) {
    if (optional) return null;
    throw error;
  }
}
const names = (text) => (text || "").split("\0").filter(Boolean);
const OUTSIDE = ["--", ".", ":(exclude).kondo"];

export function headOf(repo, options) {
  return (git(repo, ["rev-parse", "--short=12", "HEAD"], options) || "").trim();
}

// The text of several files at HEAD, read with one process: Map(path -> text or null).
export function atHead(repo, files, options) {
  const out = new Map(files.map((f) => [f, null]));
  if (!files.length) return out;
  let buffer;
  try {
    buffer = execFileSync("git", ["cat-file", "--batch"], { cwd: repo, input: `${files.map((f) => `HEAD:./${f}`).join("\n")}\n`, maxBuffer: 256 * 1024 * 1024, stdio: ["pipe", "pipe", "ignore"], timeout: options?.timeout ?? 20000 });
  } catch {
    return new Map(); // no Git here: nothing to compare with
  }
  let at = 0;
  for (const file of files) {
    const end = buffer.indexOf(10, at);
    if (end < 0) break;
    const m = buffer.subarray(at, end).toString().match(/ blob (\d+)$/);
    at = end + 1;
    if (!m) continue;
    out.set(file, buffer.subarray(at, at + Number(m[1])).toString("utf8"));
    at += Number(m[1]) + 1;
  }
  return out;
}

// --- References ----------------------------------------------------------------------------------

const REF = /^(checkout|commit:[0-9a-f]{4,40}|pr#\d+|tag:\S+|https?:\/\/\S+)$/i;
export function cleanRef(ref) {
  const text = String(ref || "").trim();
  if (/^checkout$/i.test(text)) return "checkout";
  if (/^pr#\d+$/i.test(text)) return `PR#${text.slice(3)}`;
  return /^commit:/i.test(text) ? text.toLowerCase() : text;
}
export function refProblem(repo, ref) {
  if (!REF.test(ref)) return `The delivery must be checkout, commit:<sha>, PR#<n>, tag:<name> or a URL (got "${ref}").`;
  const commit = ref.match(/^commit:(.+)$/)?.[1];
  if (commit && git(repo, ["cat-file", "-e", `${commit}^{commit}`]) === null) return `There is no commit ${commit} in this repository.`;
  const tag = ref.match(/^tag:(.+)$/)?.[1];
  if (tag && git(repo, ["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`]) === null) return `There is no tag ${tag} in this repository.`;
  return "";
}

// --- Checkout deliveries -------------------------------------------------------------------------
// The files that differed from HEAD at the delivery, .kondo/ left out. Committing them as they are keeps
// the fingerprint; changing one of them does not. Other files are other work.

export function changedPaths(repo) {
  if (names(git(repo, ["ls-files", "-u", "-z", ...OUTSIDE], { optional: false })).length) fail("Resolve the merge conflicts before delivering the checkout.");
  const tracked = names(git(repo, ["diff", "--name-only", "-z", "--relative", "--no-renames", "HEAD", ...OUTSIDE], { optional: false }));
  const fresh = names(git(repo, ["ls-files", "--others", "--exclude-standard", "-z", ...OUTSIDE], { optional: false }));
  return [...new Set([...tracked, ...fresh])].filter((p) => !p.startsWith(".kondo/")).sort();
}

function entryOf(repo, name, algorithm) {
  const file = path.join(repo, name);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return ["", ""];
  if (stat.isDirectory()) return null; // a submodule: its own repository holds the change
  const content = stat.isSymbolicLink() ? fs.readlinkSync(file, "buffer") : fs.readFileSync(file);
  const mode = stat.isSymbolicLink() ? "120000" : stat.mode & 0o100 ? "100755" : "100644";
  return [mode, crypto.createHash(algorithm).update(`blob ${content.length}\0`).update(content).digest("hex")];
}

// A submodule is a folder here and its files are not in the fingerprint.
export const isSubmodule = (repo, name) => Boolean(fs.lstatSync(path.join(repo, name), { throwIfNoEntry: false })?.isDirectory());

// Same digest as kondo 1.1 to 2.4.5, so a delivery already waiting for review keeps its proof.
export function fingerprint(repo, list, revision = "") {
  const algorithm = (git(repo, ["rev-parse", "--show-object-format"]) || "sha1").trim();
  const tree = new Map();
  if (revision) {
    for (const row of names(git(repo, ["ls-tree", "-rz", revision, "--", "."], { optional: false }))) {
      const [mode, , id] = row.slice(0, row.indexOf("\t")).split(" ");
      tree.set(row.slice(row.indexOf("\t") + 1), [mode, id]);
    }
  }
  const digest = crypto.createHash("sha256");
  for (const name of list) {
    const entry = revision ? tree.get(name) || ["", ""] : entryOf(repo, name, algorithm);
    if (entry && entry[0] !== "160000") digest.update(JSON.stringify([name, ...entry]));
  }
  return digest.digest("hex");
}

export const storedPaths = (data) => {
  const raw = data.checkout_paths;
  if (Array.isArray(raw)) return raw;
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

export function checkoutChanged(repo, card) {
  if (card.delivery !== "checkout" || !card.doc.data.checkout_hash) return false;
  const list = storedPaths(card.doc.data);
  if (!list) return true; // delivered before 1.1, without the list of files: nothing to compare with
  try {
    return fingerprint(repo, list) !== card.doc.data.checkout_hash;
  } catch {
    return true;
  }
}

// --- Identity ------------------------------------------------------------------------------------

export function identity(card, plan, { ref = card.delivery, hash = card.doc.data.checkout_hash || "", round = card.log.filter((e) => e.to === "review").length } = {}) {
  return sha(JSON.stringify([card.id, ref, ref === "checkout" ? hash : "", round,
    plan.tasks.map((t) => [t.text, t.state, t.why]), plan.checks.map((c) => [c.kind, c.text, c.state, c.proof?.command || "", c.proof?.result || c.result])]), 8);
}

// The delivery of a card in Review or Done, as it is now. `changed` says why it is no longer the one
// that was delivered ("" when it still is).
export function deliveryOf(repo, card, plan, { checkFiles = card.stage === "review" } = {}) {
  if (!["review", "done"].includes(card.stage)) return null;
  const now = identity(card, plan);
  const stored = card.doc.data.delivery_id || "";
  const unknown = checkFiles && card.delivery === "checkout" && !card.doc.data.checkout_hash;
  const changed = unknown ? "the delivered files cannot be compared (there is no record of them)" : checkFiles && checkoutChanged(repo, card) ? "the delivered files changed" : stored && stored !== now ? "the Plan changed" : "";
  return {
    id: stored || now, ref: card.delivery, commit: card.doc.data.delivery_commit || "", changed,
    pending: plan.checks.filter((c) => c.state !== "passed").map((c) => ({ text: c.text, state: c.state, kind: c.kind })),
  };
}
