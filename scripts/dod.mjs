// kondo 2.2/2.3 — the Definition of done: the check that is the exit of Building (spec 6, 7; contract 11.2).
//
// State per card, written only by the CLI (and the board's finding route): .kondo/cards/<id>/dod.json
//   checks:   [{ round, n, at, failed }]            a check is opened by `kondo dod <id> --start`; at most 3
//                                                    per round (round = rework + 1; a rework opens a new one)
//   rows:     { rules|library|persona: { round, check, state, sha, tree, evidence, why, detail, at } }
//   tests:    { "<test text>": { tree, sha, at } }  checkout fingerprint recorded when `kondo test --pass` runs
//   tryIt:    ["step", ...]                          `kondo dod <id> --try` (else the Plan's "## Try it")
//   incomplete: { round, why, at } | null            set by `move <id> review --incomplete --why`
//   journeys: [{ round, check, persona, goalMet, steps, report, shots, sha, at, findings: [...] }]
//   nextFinding: n                                   finding ids are f1, f2, ... per card
//   delivered: { round, tree, sha, ref, checks, noProject, rows, at, pending? } | null
//
// Rows tasks, tests and docs are computed from the Plan and the Design (the same rules as the move gate);
// rules, library and persona are recorded by the agent. Each recorded row keeps the checkout it was
// recorded on (`tree`: kondo's whole-tree fingerprint outside .kondo/, so committing the same files keeps
// it; `sha`: the short HEAD, "+" when dirty, for people). When the code changes the row reads as pending.
//
// core.mjs imports this module (the gate, the move hook) and this module imports core.mjs: nothing here
// touches a core binding at load time.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  readItem,
  readPlan,
  docState,
  cardPaths,
  kondoPaths,
  readConfig,
  writeFileAtomic,
  withWriteLock,
  recordActivity,
  resolveActor,
  resolveInsideRepo,
  todayIso,
  gitHead,
  updateStep,
  createItem,
  linkItems,
  gitHeadShort,
  gitExec,
  baselineRevs,
  worktreeDirtyOutsideKondo,
  cardCheckoutHash,
  checkoutOverlay,
  overlayVersusRevision,
  normalizeDeliveryRef,
  testReadyForDelivery,
  toPosixPath,
  assertSlug,
  scanCards,
} from "./core.mjs";
import { shq, readProject, projectExists } from "./project.mjs";
import { readLibrary } from "./library.mjs";
import { libraryLint, libraryLintCriteria } from "./lint.mjs";
import { imageBudget, REF_IMAGE_MAX } from "./refs.mjs";

export const DOD_ROWS = ["tasks", "tests", "docs", "rules", "library", "persona"];
export const AGENT_ROWS = ["rules", "library", "persona"];
export const ROW_STATES = ["pass", "fail", "pending", "waived"];
export const FINDING_KINDS = ["breaks", "friction", "suggestion"];
export const FINDING_DECISIONS = ["fix", "idea", "ignore"];
export const MAX_CHECKS = 3;
export const DOD_STAGES = new Set(["building", "review", "done"]);
const TEXT_MAX = 400;
const LINT_EVIDENCE_MAX = 2000;
const LINT_DETAIL_MAX = 30;
const MAX_TRY = 3;
const SAID_ARG = `--user-said ${shq("...")}`;

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const clip = (text, max = 160) => (String(text).length > max ? `${String(text).slice(0, max - 1)}…` : String(text));

// Two empty or failed fingerprints NEVER count as equal.
export const sameTree = (a, b) => Boolean(a && b && a === b);

// 2.4.5: evidence recorded on a checkout that also held other work (another session's files) still covers
// a commit delivery when every file that differs between that checkout and the commit lies outside the
// card's own changes (Building base .. commit). Those outside files are added to outside (a Set), for the
// delivery's Log line. A card file that changed after the evidence was recorded still refuses it.
export function evidenceCovers(repo, rec, mark, base, outside = null) {
  if (!rec) return false;
  if (sameTree(rec.tree, mark.tree)) return true;
  const m = String(mark.ref || "").match(/^commit:([0-9a-f]{4,64})$/i);
  if (!m || !mark.tree || !rec.tree || !rec.overlay) return false;
  const cmp = overlayVersusRevision(repo, rec.overlay, m[1], base);
  // No change of the card between its base and the commit: nothing tells the card's files apart.
  if (!cmp || !cmp.card.length) return false;
  const card = new Set(cmp.card);
  if (cmp.differ.some((p) => card.has(p))) return false;
  if (outside) for (const p of cmp.differ) outside.add(p);
  return true;
}

// The current checkout mark plus its overlay on HEAD, for a piece of evidence being recorded.
function evidenceMark(repo) {
  const mark = checkoutMark(repo);
  const overlay = mark.tree ? checkoutOverlay(repo) : null;
  return { ...mark, ...(overlay ? { overlay } : {}) };
}

function cleanShort(text, label, max = TEXT_MAX) {
  const clean = oneLine(text);
  if (clean.length > max) throw new Error(`${label} has ${clean.length} characters (limit ${max}). Say it in one short line.`);
  return clean;
}

// --- State file & witness ----------------------------------------------------------------------------

function dodFile(repo, id) {
  return path.join(cardPaths(repo, id).dir, "dod.json");
}

function emptyDod() {
  return { checks: [], rows: {}, tests: {}, tryIt: [], incomplete: null, journeys: [], nextFinding: 1, delivered: null };
}

export function readDod(repo, id) {
  const file = dodFile(repo, id);
  if (!fs.existsSync(file)) return emptyDod();
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${toPosixPath(path.relative(path.resolve(repo), file))} is not valid JSON. Only kondo writes it: restore it from git.`);
  }
  const base = emptyDod();
  return {
    checks: Array.isArray(data.checks) ? data.checks : base.checks,
    rows: data.rows && typeof data.rows === "object" ? data.rows : base.rows,
    tests: data.tests && typeof data.tests === "object" ? data.tests : base.tests,
    tryIt: Array.isArray(data.tryIt) ? data.tryIt.map(String) : base.tryIt,
    incomplete: data.incomplete && typeof data.incomplete === "object" ? data.incomplete : null,
    journeys: Array.isArray(data.journeys) ? data.journeys : base.journeys,
    nextFinding: Number.isInteger(data.nextFinding) && data.nextFinding > 0 ? data.nextFinding : 1,
    delivered: data.delivered && typeof data.delivered === "object" ? data.delivered : null,
    ...(typeof data.lintBase === "string" ? { lintBase: data.lintBase } : {}),
  };
}

// The write witness (.kondo/.cache/written.jsonl, the journal of the cards and the Project): each dod.json
// kondo writes is recorded by the hash of its content under "dod/<id>". Both the gate and any CLI rewrite
// verify the previous version before consuming or overwriting it: a dod.json that differs from git HEAD
// (and any active merge/cherry-pick/revert/rebase base) and whose content kondo never wrote was edited by
// hand (dod_edited_outside_cli), even in a fresh clone without the local journal.
const contentHash = (text) => crypto.createHash("sha256").update(String(text)).digest("hex").slice(0, 16);

function witnessedDod(repo) {
  const file = kondoPaths(repo).witness;
  if (!fs.existsSync(file)) return null;
  const seen = new Map();
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    try {
      const e = JSON.parse(raw);
      if (!String(e?.item || "").startsWith("dod/") || !Array.isArray(e.lines)) continue;
      if (!seen.has(e.item)) seen.set(e.item, new Set());
      for (const h of e.lines) seen.get(e.item).add(String(h));
    } catch {
      /* a torn line is skipped */
    }
  }
  return seen;
}

function revDodText(repo, file, rev) {
  try {
    const rel = toPosixPath(path.relative(fs.realpathSync(kondoPaths(repo).repo), fs.realpathSync(file)));
    return execFileSync("git", ["show", `${rev}:./${rel}`], { cwd: kondoPaths(repo).repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return null;
  }
}

export function dodTamperedMessage(repo, id, { witness } = {}) {
  const file = dodFile(repo, id);
  if (!fs.existsSync(file)) return "";
  const w = witness !== undefined ? witness : witnessedDod(repo);
  const text = fs.readFileSync(file, "utf8");
  if (w?.get(`dod/${id}`)?.has(contentHash(text))) return "";
  for (const rev of baselineRevs(repo)) {
    if (revDodText(repo, file, rev) === text) return "";
  }
  const rel = toPosixPath(path.relative(path.resolve(repo), file));
  return `${rel} was changed outside kondo (it differs from the last commit and kondo did not write it). Only kondo writes it: restore it (git checkout -- ${rel}) and record the rows with kondo dod ${id} --row ...`;
}

export function assertDodWitnessed(repo, id) {
  const msg = dodTamperedMessage(repo, id);
  if (msg) throw new Error(msg);
}

function writeDod(repo, id, dod) {
  const file = dodFile(repo, id);
  resolveInsideRepo(repo, file);
  assertDodWitnessed(repo, id);
  const text = `${JSON.stringify(dod, null, 2)}\n`;
  writeFileAtomic(file, text);
  try {
    const p = kondoPaths(repo);
    fs.mkdirSync(p.cache, { recursive: true });
    fs.appendFileSync(p.witness, `${JSON.stringify({ ts: new Date().toISOString(), item: `dod/${id}`, lines: [contentHash(text)] })}\n`);
  } catch {
    /* best effort, like the card witness */
  }
}

// --- Checkout & delivery identity --------------------------------------------------------------------

// { sha, tree }: the short HEAD ("+" when the tree outside .kondo/ is dirty) and the whole-tree fingerprint.
// ctx (optional) caches it for one read of many cards (the board payload).
export function checkoutMark(repo, ctx = null) {
  if (ctx && ctx.mark) return ctx.mark;
  if (process.env.KONDO_TEST_EMPTY_FINGERPRINT === "1") {
    const mark = { sha: "", tree: "" };
    if (ctx) ctx.mark = mark;
    return mark;
  }
  let sha = "";
  let tree = "";
  try {
    const head = gitHeadShort(repo);
    sha = head ? `${head}${worktreeDirtyOutsideKondo(repo) ? "+" : ""}` : "";
  } catch {
    sha = "";
  }
  try {
    tree = cardCheckoutHash(repo, null);
  } catch {
    tree = "";
  }
  const mark = { sha, tree };
  if (ctx) ctx.mark = mark;
  return mark;
}

// One delivery identity: the commit's tree when --ref commit:<sha> is given, else the current checkout.
export function deliveryMark(repo, ref = "", ctx = null) {
  const norm = normalizeDeliveryRef(ref);
  const m = norm.match(/^commit:([0-9a-f]{4,64})$/i);
  if (m) {
    if (process.env.KONDO_TEST_EMPTY_FINGERPRINT === "1") return { sha: "", tree: "", ref: norm };
    const rev = m[1];
    let sha = "";
    let tree = "";
    try {
      sha = gitExec(repo, ["rev-parse", "--short", rev]) || rev.slice(0, 7);
    } catch {
      sha = rev.slice(0, 7);
    }
    try {
      tree = cardCheckoutHash(repo, null, rev);
    } catch {
      tree = "";
    }
    return { sha, tree, ref: norm };
  }
  return { ...checkoutMark(repo, ctx), ref: norm };
}

export function recordTestMark(repo, id, testText, now = new Date()) {
  const dod = readDod(repo, id);
  const mark = evidenceMark(repo);
  dod.tests[testText] = { tree: mark.tree, sha: mark.sha, ...(mark.overlay ? { overlay: mark.overlay } : {}), at: (now instanceof Date ? now : new Date(now)).toISOString() };
  writeDod(repo, id, dod);
}

export function clearTestMark(repo, id, testText) {
  if (!fs.existsSync(dodFile(repo, id))) return;
  const dod = readDod(repo, id);
  if (!dod.tests[testText]) return;
  delete dod.tests[testText];
  writeDod(repo, id, dod);
}

// --- Applicability helpers (item 2) ------------------------------------------------------------------

function activeMustRulesForCard(repo, item) {
  try {
    if (!projectExists(repo)) return [];
    const p = readProject(repo);
    return [...p.rules, ...p.practices].filter((e) =>
      e.state === "active" && e.strength === "must" && (e.scope.includes("all") || (item.area && e.scope.includes(item.area)))
    );
  } catch {
    return [];
  }
}

function activeLibraryForCard(repo, item) {
  try {
    const lib = readLibrary(repo);
    return lib.entries.filter((e) => {
      if (e.state !== "active") return false;
      const areas = String(e.fields?.areas || "all").split(",").map((s) => s.trim()).filter(Boolean);
      return areas.includes("all") || (item.area && areas.includes(item.area));
    });
  } catch {
    return [];
  }
}

function criteriaHash(repo, item, plan, rowName, lint = false) {
  if (rowName === "rules") {
    const sig = activeMustRulesForCard(repo, item)
      .map((r) => `${r.id}\0${oneLine(r.text)}`)
      .sort()
      .join("\n");
    return contentHash(`rules\n${sig}`);
  }
  if (rowName === "library") {
    if (lint) {
      try {
        return contentHash(`library lint\n${libraryLintCriteria(repo)}`);
      } catch {
        return "";
      }
    }
    const sig = activeLibraryForCard(repo, item)
      .map((e) => `${e.id}\0${e.path}`)
      .sort()
      .join("\n");
    return contentHash(`library\n${sig}`);
  }
  if (rowName === "persona") {
    const names = (plan?.personas || []).map((p) => oneLine(p.name).toLowerCase()).sort();
    return contentHash(`persona\n${names.length ? names.join("\n") : "none"}`);
  }
  return "";
}

function hasAnyActiveLibrary(repo) {
  try {
    return readLibrary(repo).entries.some((e) => e.state === "active");
  } catch {
    return false;
  }
}

// The "no .kondo/project/" waiver applies ONLY when there is no Project AND no active Library AND the Plan
// names no personas. Otherwise each applicable row requires its own record.
function noProjectApplies(repo, plan) {
  return !projectExists(repo) && !hasAnyActiveLibrary(repo) && !(plan.personas || []).length;
}

function waiverRefusalReason(repo, item, plan, row) {
  if (row === "rules") {
    const musts = activeMustRulesForCard(repo, item);
    if (musts.length) {
      return `Cannot waive rules: active MUST rule(s) apply to "${item.id}" (${musts.map((r) => r.id).slice(0, 5).join(", ")}). Check them and record pass or fail.`;
    }
  }
  if (row === "library") {
    const entries = activeLibraryForCard(repo, item);
    if (entries.length) {
      return `Cannot waive library: active Library entries apply to "${item.id}" (${entries.map((e) => e.id).slice(0, 5).join(", ")}). Check them and record pass or fail.`;
    }
  }
  if (row === "persona") {
    const named = (plan.personas || []).map((p) => p.name);
    if (named.length) {
      return `Cannot waive persona: the Plan of "${item.id}" names persona(s) (${named.join(", ")}). Run the journey or record pending without a browser.`;
    }
  }
  return "";
}

// --- Rounds and checks -------------------------------------------------------------------------------

export function roundOf(item) {
  return (Number(item.rework) || 0) + 1;
}

function checksOf(dod, round) {
  return dod.checks.filter((c) => c.round === round).sort((a, b) => a.n - b.n);
}

function lastCheck(dod, round) {
  return checksOf(dod, round).at(-1) || null;
}

function lang(repo) {
  return readConfig(repo).lang === "pt" ? "pt" : "en";
}

// The Plan's "Personas: nenhuma — <reason>" (or "none — reason"): the reason, or "" when the Plan names
// personas, has no line, or says none without a reason.
export function personaWaiver(planBody) {
  const lines = String(planBody || "").split("\n");
  let fence = false;
  for (const line of lines) {
    if (/^ {0,3}(```|~~~)/.test(line)) {
      fence = !fence;
      continue;
    }
    if (fence) continue;
    const m = line.match(/^\s*(?:[-*]\s+)?(?:\*\*)?Personas(?:\*\*)?\s*:(?:\*\*)?\s*(.*)$/i);
    if (!m) continue;
    const raw = m[1].trim();
    const none = raw.match(/^(nenhuma|nenhum|none|no persona)\b\s*(?:[—–:(-]+\s*)?(.*?)\)?\s*$/i);
    return none ? oneLine(none[2]).replace(/^[—–:-]+\s*/, "") : "";
  }
  return "";
}

// The Plan's "## Try it" (or "## Experimente"): its list items, at most 3.
export function planTryIt(planBody) {
  const lines = String(planBody || "").split("\n");
  const out = [];
  let inside = false;
  let fence = false;
  for (const line of lines) {
    if (/^ {0,3}(```|~~~)/.test(line)) fence = !fence;
    if (fence) continue;
    const h = line.match(/^##\s+(.+?)\s*$/);
    if (h) {
      inside = /^(try it|experimente)$/i.test(h[1].trim());
      continue;
    }
    if (!inside) continue;
    const item = line.match(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX/]\]\s+)?(.+)$/);
    if (item) out.push(oneLine(item[1]));
  }
  return out.slice(0, MAX_TRY);
}

// --- Test evidence identity --------------------------------------------------------------------------

function testEvidenceInfo(repo, test, dod) {
  const rec = dod?.tests?.[test.text];
  if (rec && rec.tree) {
    if (!test.evidence?.head || String(rec.sha || "").startsWith(test.evidence.head)) {
      return { tree: rec.tree, sha: rec.sha || test.evidence?.head || "", overlay: rec.overlay || null };
    }
  }
  if (test.evidence?.head && !test.evidence.dirty) {
    try {
      const tree = cardCheckoutHash(repo, null, test.evidence.head);
      return { tree, sha: test.evidence.head };
    } catch {
      return { tree: "", sha: test.evidence.head };
    }
  }
  const sha = test.evidence?.head ? `${test.evidence.head}${test.evidence.dirty ? "+" : ""}` : "";
  return { tree: "", sha };
}

function testIdentityProblem(repo, test, mark, dod, { id, requireIdentity, outside = null }) {
  if (test.kept || test.stale || !test.done || !test.evidence) return "";
  const ev = testEvidenceInfo(repo, test, dod);
  if (!ev.tree) {
    if (requireIdentity || test.evidence.head) {
      return `test "${clip(test.text, 50)}" has no verified checkout fingerprint (${ev.sha || "untracked"}): renew with kondo test ${id} --pass <n> --evidence "..." or keep with kondo test ${id} --keep <n> --why "..."`;
    }
    return "";
  }
  if (!mark.tree) {
    return `could not fingerprint the delivery (${mark.ref || mark.sha || "checkout"}) to verify test "${clip(test.text, 50)}"`;
  }
  if (!evidenceCovers(repo, ev, mark, dod?.lintBase, outside)) {
    return `test "${clip(test.text, 50)}" ran on another checkout (${ev.sha || "?"}) than the delivery (${mark.sha || "?"}): renew with kondo test ${id} --pass <n> --evidence "..." or keep with kondo test ${id} --keep <n> --why "..."`;
  }
  return "";
}

// --- Rows --------------------------------------------------------------------------------------------

// tasks, tests and docs: the same rules as the move gate (building -> review), plus test identity.
function computedRows(repo, item, mark, dod, { requireIdentity = true, planBody } = {}) {
  const ds = docState(repo, item, planBody !== undefined ? { planBody } : undefined);
  const plan = ds.plan;
  const tasks = plan.tasks;
  const open = tasks.filter((t) => !t.done);
  const unexplained = tasks.filter((t) => t.skipped && !String(t.why || "").trim());
  const taskDetail = [
    ...open.map((t) => `open: ${t.text}`),
    ...unexplained.map((t) => `skipped without a reason: ${t.text}`),
    ...(item.inRework && !tasks.length ? ["no task for this rework round"] : []),
  ];
  const closed = tasks.length - open.length;
  const tests = plan.tests;
  const missing = tests.filter((t) => !testReadyForDelivery(t));
  const wrongTree = tests.filter((t) => testReadyForDelivery(t) && Boolean(testIdentityProblem(repo, t, mark, dod, { id: item.id, requireIdentity })));
  const testDetail = [
    ...(!plan.exists ? ["no Plan"] : !tests.length ? ["no test in the Plan"] : []),
    ...missing.map((t) => `${t.stale ? "stale" : "no evidence"}: ${t.text}`),
    ...wrongTree.map((t) => testIdentityProblem(repo, t, mark, dod, { id: item.id, requireIdentity })),
  ];
  const testsGood = tests.length - missing.length - wrongTree.length;
  let testState = "pass";
  if (!plan.exists || !tests.length || missing.length) testState = "fail";
  else if (wrongTree.length || (requireIdentity && !mark.tree)) testState = "pending";
  const docDetail = [];
  if (!ds.design.exists) docDetail.push("no Design");
  else if (ds.design.outdated) docDetail.push(`Design outdated (${ds.design.changes} decision(s) since it was written)`);
  if (item.designOutdated) docDetail.push(`the Design changed during ${item.designOutdated}: the user's choice (deliver the implemented scope or archive)`);
  else if (ds.plan.outdated) docDetail.push("the Plan is older than the Design");
  if (!plan.exists) docDetail.push("no Plan");
  const row = (name, state, evidence, detail) => ({ row: name, state, sha: mark.sha, evidence, why: "", detail: detail.slice(0, 6) });
  return [
    row("tasks", !taskDetail.length ? "pass" : "fail", `${closed} of ${tasks.length} closed`, taskDetail),
    row("tests", testState, `${testsGood} of ${tests.length} with evidence`, testDetail),
    row("docs", !docDetail.length ? "pass" : "fail", docDetail.length ? "" : "Design and Plan up to date", docDetail),
  ];
}

// A ledger without .kondo/project/ (and without an active Library or Plan personas) has no rules, Library
// or personas: the agent rows have nothing to fail against and read as waived, with that reason.
export const NO_PROJECT_WHY = "no .kondo/project/ in this ledger: no rules, Library or personas to check (kondo init creates it)";

// A recorded row as it reads now: from another round, recorded on another checkout (or empty tree), or
// whose applicable criteria changed since it was recorded, it is pending. A fail recorded on another
// checkout NEVER turns into a waiver.
function agentRow(repo, item, name, dod, round, mark, plan, noProject = false, outside = null) {
  const rec = dod.rows[name];
  const sameRound = Boolean(rec && rec.round === round);
  const fresh = sameRound && evidenceCovers(repo, rec, mark, dod.lintBase, outside);
  if (sameRound && rec.state === "fail" && !fresh) {
    const baseDetail = Array.isArray(rec.detail) ? rec.detail : [];
    const reason = !mark.tree
      ? `recorded as fail on ${rec.sha || "another checkout"}; could not fingerprint the checkout`
      : `recorded as fail on ${rec.sha || "another checkout"}; the code changed since: record it again`;
    return {
      row: name, state: "pending", sha: rec.sha || "", evidence: rec.evidence || "", why: rec.why || "",
      detail: [reason, ...baseDetail], recorded: false, stale: true, check: rec.check,
    };
  }
  if (noProject && !fresh) {
    return { row: name, state: "waived", sha: mark.sha, evidence: "", why: NO_PROJECT_WHY, detail: [], recorded: false, auto: true, noProject: true };
  }
  if (name === "persona") {
    const waiver = personaWaiver(plan.body);
    if (waiver && !fresh && !(plan.personas || []).length) {
      return { row: name, state: "waived", sha: mark.sha, evidence: "", why: waiver, detail: ["Plan: Personas: none"], recorded: false, auto: true };
    }
  }
  if (!sameRound) return { row: name, state: "pending", sha: "", evidence: "", why: "", detail: [], recorded: false };
  const base = { row: name, state: rec.state, sha: rec.sha || "", evidence: rec.evidence || "", why: rec.why || "", detail: Array.isArray(rec.detail) ? rec.detail : [], recorded: true, check: rec.check };
  if (!fresh) {
    const reason = !mark.tree
      ? `recorded as ${rec.state} on ${rec.sha || "another checkout"}; could not fingerprint the checkout`
      : `recorded as ${rec.state} on ${rec.sha || "another checkout"}; the code changed since: record it again`;
    return { ...base, state: "pending", detail: [reason, ...base.detail], recorded: false, stale: true };
  }
  if ((rec.state === "pass" || rec.state === "waived") && rec.criteria && rec.criteria !== criteriaHash(repo, item, plan, name, rec.lint)) {
    const reason = `recorded as ${rec.state} on ${rec.sha || "this checkout"}; criteria changed since this row was recorded: record it again`;
    return { ...base, state: "pending", detail: [reason, ...base.detail], recorded: false, stale: true, criteriaChanged: true };
  }
  return base;
}

function proposedRuleIds(repo) {
  try {
    if (!projectExists(repo)) return new Set();
    const p = readProject(repo);
    return new Set([...p.rules, ...p.practices].filter((r) => r.state === "proposed").map((r) => r.id));
  } catch {
    return new Set();
  }
}

// --- The view (item.dod, contract 11.2) ------------------------------------------------------------------

function findingActions(id, f) {
  if (f.decision) return [];
  const api = (decision) => ({ method: "POST", path: `/api/items/${id}/findings/${f.id}`, body: { decision } });
  return [
    { label: "Fix in this round", cmd: `kondo finding ${id} ${f.id} fix ${SAID_ARG}`, api: api("fix") },
    { label: "New idea", cmd: `kondo finding ${id} ${f.id} idea ${SAID_ARG}`, api: api("idea") },
    { label: "Ignore", cmd: `kondo finding ${id} ${f.id} ignore ${SAID_ARG}`, api: api("ignore") },
  ];
}

function stateActions(id, state, { checks, failedOut, personaOnlyPending }) {
  const start = { label: checks ? "Check again" : "Check for review", cmd: `kondo dod ${id} --start`, api: { method: "POST", path: `/api/items/${id}/dod`, body: { action: "start" } } };
  const incomplete = {
    label: "Send with incomplete check",
    cmd: `kondo move ${id} review --incomplete --why ${shq("...")} --ref commit:<sha> --note ${shq("...")}`,
    // The board fills why (and ref/note when it has them) before posting.
    api: { method: "POST", path: `/api/items/${id}/move`, body: { to: "review", incomplete: true, why: "" } },
  };
  if (state === "none") return [start];
  if (state === "checked") return [{ label: "Move to review", cmd: `kondo move ${id} review --ref commit:<sha> --note ${shq("...")}`, api: null }];
  if (state === "fixing") return failedOut ? [incomplete] : [start];
  if (state === "pending") return personaOnlyPending ? [incomplete] : [];
  return [];
}

// item: a card (readItem) or its id. ctx: { mark } shared across cards of one read.
export function dodView(repo, itemOrId, ctx = null) {
  const item = typeof itemOrId === "string" ? readItem(repo, itemOrId) : itemOrId;
  const id = item.id;
  const dod = readDod(repo, id);
  const round = roundOf(item);
  const plan = readPlan(repo, id);
  const checks = checksOf(dod, round);
  const last = checks.at(-1) || null;
  const failedOut = Boolean(last && last.failed && checks.length >= MAX_CHECKS);
  const incomplete = dod.incomplete && ["review", "done"].includes(item.status) ? oneLine(dod.incomplete.why) : "";

  // In Review / Done, show the rows recorded at delivery (snapshot) so switching branches later does not
  // alter the Review Build report.
  const useSnapshot = ["review", "done"].includes(item.status)
    && dod.delivered
    && dod.delivered.round === round
    && Array.isArray(dod.delivered.rows)
    && dod.delivered.rows.length > 0;

  let rows;
  if (useSnapshot) {
    rows = dod.delivered.rows.map((r) => ({ ...r, recorded: r.state !== "pending" }));
  } else {
    const mark = checkoutMark(repo, ctx);
    const noProj = noProjectApplies(repo, plan);
    rows = [
      ...computedRows(repo, item, mark, dod, { requireIdentity: !noProj }),
      ...AGENT_ROWS.map((name) => agentRow(repo, item, name, dod, round, mark, plan, noProj)),
    ];
  }

  const persona = rows.find((r) => r.row === "persona");
  const personaOnlyPending = Boolean(
    persona && persona.state === "pending" && persona.recorded
    && rows.every((r) => r.row === "persona" || r.state === "pass" || r.state === "waived")
  );
  const allPass = rows.every((r) => r.state === "pass" || r.state === "waived");
  const proposed = proposedRuleIds(repo);
  const rulesRow = rows.find((r) => r.row === "rules");
  const ruleBlocked = Boolean(rulesRow && rulesRow.recorded && rulesRow.state !== "pass" && [...rulesRow.detail, rulesRow.evidence].some((t) => [...proposed].some((rid) => new RegExp(`\\b${rid}\\b`).test(t))));
  let state;
  if (incomplete) state = "incomplete";
  else if (checks.length && ((item.openQuestions || []).length || ruleBlocked)) state = "needs_you";
  else if (allPass) state = "checked";
  else if (!checks.length) state = "none";
  else if (last.failed) state = "fixing";
  else if (rows.some((r) => r.state === "pending" && r.recorded)) state = "pending";
  else state = "checking";
  const tryIt = dod.tryIt.length ? dod.tryIt.slice(0, MAX_TRY) : planTryIt(plan.body);
  return {
    round,
    check: checks.length,
    maxChecks: MAX_CHECKS,
    state,
    incomplete,
    rows: rows.map(({ row, state: s, sha, evidence, why, detail }) => ({ row, state: s, sha, evidence, why, detail })),
    journeys: dod.journeys.map((j) => ({
      persona: j.persona,
      check: j.check,
      round: j.round,
      goalMet: j.goalMet === true ? true : j.goalMet === false ? false : null,
      steps: Number.isInteger(j.steps) ? j.steps : null,
      report: j.report,
      shots: j.shots || [],
      findings: (j.findings || []).map((f) => ({
        id: f.id, kind: f.kind, text: f.text, cites: f.cites || "", shot: f.shot || "", decision: f.decision || "",
        actions: findingActions(id, f),
      })),
    })),
    tryIt,
    actions: item.status === "building" ? stateActions(id, state, { checks: checks.length, failedOut, personaOnlyPending }) : [],
  };
}

// --- The gate (building -> review), called by core's evaluateTransition ---------------------------------

// The 1.4 gates (tasks, tests, Design and Plan) stay in core; this adds test-identity checking and the
// agent rows. --incomplete lets the card through with rows that do not pass, only after the third failed
// check of the round or when the persona journey is the ONLY pending row (no browser) and every other row
// is pass or waived, and always with the reason.
export function dodGate(repo, item, { incomplete = false, why = "", delivery = "", planBody } = {}) {
  const id = item.id;
  const tampered = dodTamperedMessage(repo, id);
  if (tampered) return { problems: [tampered], note: "", log: "", mark: null };
  const dod = readDod(repo, id);
  const round = roundOf(item);
  const mark = deliveryMark(repo, delivery);
  const plan = readPlan(repo, id);
  const ds = docState(repo, item, planBody !== undefined ? { planBody } : undefined);
  const noProj = noProjectApplies(repo, plan);
  const problems = [];
  const notes = [];
  const outside = new Set();

  // Item 1: compare the computed tests row against the delivery identity (never bypassed by --incomplete).
  if (!noProj && !mark.tree) {
    problems.push(`could not fingerprint the delivery (${mark.ref || mark.sha || "checkout"}) to verify tests and Definition of done`);
  } else {
    for (const t of ds.plan.tests) {
      const tp = testIdentityProblem(repo, t, mark, dod, { id, requireIdentity: !noProj, outside });
      if (tp) problems.push(tp);
    }
  }

  const rows = AGENT_ROWS.map((name) => agentRow(repo, item, name, dod, round, mark, plan, noProj, outside));
  if (outside.size) {
    const list = [...outside].sort();
    notes.push(`evidence recorded with ${list.length} file(s) of other work outside the commit: ${clip(list.slice(0, 5).join(", "), 160)}${list.length > 5 ? ", …" : ""}`);
  }

  // Item 2(b): re-validate any non-auto waiver against current applicability.
  for (const r of rows) {
    if (r.state === "waived" && !r.auto) {
      const refusal = waiverRefusalReason(repo, item, plan, r.row);
      if (refusal) problems.push(refusal);
    }
  }

  const bad = rows.filter((r) => r.state !== "pass" && r.state !== "waived");
  const waived = rows.filter((r) => r.state === "waived");
  // The ledger-wide waiver (no .kondo/project/) is not a choice of this card: it stays out of the Log.
  const chosen = waived.filter((r) => !(r.auto && r.noProject));
  // The ledger-wide waiver goes to the Log in a line of its own (the move's line keeps its exact form).
  const log = rows.some((r) => r.auto && r.noProject) ? "DoD: rules, library and persona waived (no .kondo/project/)" : "";
  if (chosen.length) notes.push(`DoD waived: ${chosen.map((r) => `${r.row} (${clip(r.why, 80)})`).join(", ")}`);
  const describe = (r) => `${r.row} ${r.recorded || r.stale ? r.state : "not recorded"}${r.criteriaChanged ? " (criteria changed since this row was recorded)" : r.stale ? " (the code changed since it was recorded)" : ""}${r.detail.length && !r.stale ? ` (${clip(r.detail.join("; "), 80)})` : ""}`;
  if (!incomplete) {
    if (bad.length) {
      const checks = checksOf(dod, round);
      const hint = !checks.length
        ? `start the check with kondo dod ${id} --start, then record each row with kondo dod ${id} --row <row> pass|fail|pending|waived --evidence "..."`
        : `record each row with kondo dod ${id} --row <row> pass|fail|pending|waived --evidence "..." (waived needs --why)`;
      problems.push(`Definition of done of "${id}" is not met: ${bad.map(describe).join(", ")}: ${hint}.`);
    }
    return { problems, note: notes.join("; "), log, mark };
  }
  const reason = oneLine(why);
  if (!reason) problems.push('--incomplete needs --why "..." (the reason is shown with the delivery).');
  if (!bad.length) problems.push(`Every row of the Definition of done of "${id}" passes: deliver without --incomplete.`);
  const last = lastCheck(dod, round);
  const failedOut = Boolean(last && last.failed && checksOf(dod, round).length >= MAX_CHECKS);
  const persona = rows.find((r) => r.row === "persona");
  const otherBad = rows.filter((r) => r.row !== "persona" && r.state !== "pass" && r.state !== "waived");
  const personaOnlyPending = persona.state === "pending" && persona.recorded && !otherBad.length;
  if (bad.length && !failedOut && !personaOnlyPending) {
    problems.push(`--incomplete is allowed only after the ${MAX_CHECKS}rd failed check of the round (${checksOf(dod, round).length} so far) or when the persona journey is the only pending row (no browser: kondo dod ${id} --row persona pending --evidence "...") and every other row passes or is waived.`);
  }
  if (reason) notes.push(`check incomplete: ${clip(reason, 120)}`);
  return { problems, note: notes.join("; "), log, mark };
}

// Recoverable delivery (item 3 & 7): prepare dod.json with pending: true BEFORE writing the card in Review,
// then confirm (clear pending) after the card is written.
export function dodPrepareDelivery(repo, { id, item, mark = null, delivery = "", incomplete = false, why = "", planBody, now = new Date() }) {
  const card = item || readItem(repo, id);
  const dod = readDod(repo, id);
  const round = roundOf(card);
  const effectiveMark = mark || deliveryMark(repo, delivery);
  const plan = readPlan(repo, id);
  const noProj = noProjectApplies(repo, plan);
  const snapRows = [
    ...computedRows(repo, card, effectiveMark, dod, { requireIdentity: !noProj, planBody }),
    ...AGENT_ROWS.map((name) => agentRow(repo, card, name, dod, round, effectiveMark, plan, noProj)),
  ].map(({ row, state: s, sha, evidence, why: w, detail }) => ({ row, state: s, sha, evidence, why: w, detail }));
  dod.incomplete = incomplete ? { round, why: oneLine(why), at: todayIso(now) } : null;
  dod.delivered = {
    round,
    tree: effectiveMark.tree,
    sha: effectiveMark.sha,
    ref: delivery || effectiveMark.ref || "",
    ...(/^commit:/i.test(effectiveMark.ref || "") ? { commit: gitExec(repo, ["rev-parse", "--verify", "--quiet", `${effectiveMark.ref.slice(7)}^{commit}`]) || "" } : {}),
    checks: checksOf(dod, round).length,
    noProject: noProj,
    rows: snapRows,
    at: todayIso(now),
    pending: true,
  };
  writeDod(repo, id, dod);
}

export function dodConfirmDelivery(repo, { id }) {
  if (!fs.existsSync(dodFile(repo, id))) return;
  const dod = readDod(repo, id);
  if (!dod.delivered?.pending) return;
  delete dod.delivered.pending;
  writeDod(repo, id, dod);
}

export function dodHasPendingDelivery(repo, item) {
  if (!fs.existsSync(dodFile(repo, item.id))) return false;
  try {
    const dod = readDod(repo, item.id);
    return Boolean(dod.delivered?.pending && dod.delivered.round === roundOf(item));
  } catch {
    return false;
  }
}

// After a move (core's moveItem, inside the write lock): going back to Building adds the tasks of the
// findings the user chose to fix in this round. (Deliveries use dodPrepareDelivery + dodConfirmDelivery.)
export function dodAfterMove(repo, { id, from, to, incomplete = false, why = "", delivery = "", mark = null, source = "cli", now = new Date() }) {
  const item = readItem(repo, id);
  if (to === "review" && from === "building") {
    dodPrepareDelivery(repo, { id, item, mark, delivery, incomplete, why, now });
    dodConfirmDelivery(repo, { id });
    return;
  }
  if (to === "building") {
    const dod = readDod(repo, id);
    if (from === "ready" || from === "done" || (from === "review" && item.inRework) || dod.lintBase === undefined) {
      dod.lintBase = gitHead(repo);
      writeDod(repo, id, dod);
    }
    applyFindingFixes(repo, item, { source, now });
  }
}

function fixTaskText(repo, row, check, text) {
  const pt = lang(repo) === "pt";
  return clip(`${pt ? "Ajustar" : "Fix"} (DoD · ${row} · ${pt ? "conferência" : "check"} ${check}): ${oneLine(text)}`, 300);
}

function findingTaskText(repo, f) {
  const pt = lang(repo) === "pt";
  return clip(`${pt ? "Ajustar" : "Fix"} (${pt ? "achado" : "finding"} ${f.id}): ${oneLine(f.text)}${f.cites ? ` — ${f.cites}` : ""}`, 300);
}

function applyFindingFixes(repo, item, { source, now }) {
  if (!fs.existsSync(dodFile(repo, item.id))) return;
  const dod = readDod(repo, item.id);
  const due = dod.journeys.flatMap((j) => j.findings || []).filter((f) => f.decision === "fix" && !f.task);
  if (!due.length || !readPlan(repo, item.id).exists) return;
  assertDodWitnessed(repo, item.id);
  for (const f of due) {
    updateStep(repo, { id: item.id, add: findingTaskText(repo, f), source, now });
    f.task = true;
  }
  writeDod(repo, item.id, dod);
}

// --- Writers -------------------------------------------------------------------------------------------

function buildingItem(repo, id, what) {
  assertSlug(id, "item id");
  const item = readItem(repo, id);
  if (item.status !== "building") throw new Error(`${what} is the exit of Building; "${id}" is ${item.status}.`);
  if (item.mergedInto) throw new Error(`"${id}" was merged into "${item.mergedInto}".`);
  return item;
}

function startCheckImpl(repo, { id, source = "cli", now = new Date() }) {
  const item = buildingItem(repo, id, "The Definition of done");
  assertDodWitnessed(repo, id);
  const dod = readDod(repo, id);
  const round = roundOf(item);
  const checks = checksOf(dod, round);
  const last = checks.at(-1);
  if (last && !last.failed) throw new Error(`Check ${last.n} of round ${round} is still open: record the rows (kondo dod ${id} --row <row> pass|fail|pending|waived --evidence "...").`);
  if (checks.length >= MAX_CHECKS) {
    throw new Error(`"${id}" used its ${MAX_CHECKS} checks in round ${round}: stop and send it with the check incomplete (kondo move ${id} review --incomplete --why "..." --ref ... --note "..."), or ask the user.`);
  }
  const n = checks.length + 1;
  dod.checks.push({ round, n, at: (now instanceof Date ? now : new Date(now)).toISOString(), failed: false });
  writeDod(repo, id, dod);
  const actor = resolveActor({ source });
  recordActivity(repo, { source, action: "dod", item: id, summary: `Check ${n} of ${MAX_CHECKS} started (round ${round}) (by=${actor.by} via=${actor.via})`, by: actor.by, via: actor.via, now });
  return { ok: true, id, round, check: n, maxChecks: MAX_CHECKS, dod: dodView(repo, id) };
}

// Marks the open check failed and adds the fix task to the Plan.
function failCheck(repo, id, dod, check, row, text, { source, now }) {
  check.failed = true;
  updateStep(repo, { id, add: fixTaskText(repo, row, check.n, text), source, now });
}

function recordRowImpl(repo, { id, row, state, evidence = "", why = "", detail = [], source = "cli", now = new Date() }, lint = null) {
  const item = buildingItem(repo, id, "The Definition of done");
  assertDodWitnessed(repo, id);
  if (["tasks", "tests", "docs"].includes(row)) throw new Error(`The ${row} row is computed by kondo from the Plan and the Design; record ${AGENT_ROWS.join(", ")}.`);
  if (!AGENT_ROWS.includes(row)) throw new Error(`Unknown row "${row}". Use: ${AGENT_ROWS.join(", ")}.`);
  if (!ROW_STATES.includes(state)) throw new Error(`Row state must be ${ROW_STATES.join(", ")} (got "${state || ""}").`);
  const checkedEvidence = cleanShort(evidence, "The evidence", lint ? LINT_EVIDENCE_MAX : TEXT_MAX);
  const ev = [checkedEvidence, lint?.summary, lint?.warning].filter(Boolean).join(" · ");
  const reason = cleanShort(why, "The reason");
  const details = lint?.detail ?? (Array.isArray(detail) ? detail : [detail]).map((d) => cleanShort(d, "A detail", 200)).filter(Boolean).slice(0, 10);
  if (state === "waived" && !reason) throw new Error(`Waiving the ${row} row needs --why "..." (it is shown with the delivery).`);
  if (state !== "waived" && !ev) throw new Error(`A ${state} row needs --evidence "..." (what was checked and what it showed).`);
  if (state === "fail" && !details.length && !ev) throw new Error('A failed row needs --detail "..." (the rule broken, the duplicate, the test).');
  const dod = readDod(repo, id);
  const round = roundOf(item);
  const check = lastCheck(dod, round);
  if (!check) throw new Error(`Start the check first: kondo dod ${id} --start.`);
  if (check.failed && state !== "fail") {
    const out = checksOf(dod, round).length >= MAX_CHECKS;
    throw new Error(out
      ? `Check ${check.n} of ${MAX_CHECKS} failed: stop and send "${id}" with the check incomplete (kondo move ${id} review --incomplete --why "..." --ref ... --note "...").`
      : `Check ${check.n} failed: do the fix tasks in the Plan, then check again (kondo dod ${id} --start).`);
  }
  const mark = evidenceMark(repo);
  const plan = readPlan(repo, id);
  if (state === "waived") {
    const refusal = waiverRefusalReason(repo, item, plan, row);
    if (refusal) throw new Error(refusal);
    const prev = dod.rows[row];
    if (prev && prev.round === round && prev.state === "fail" && !sameTree(prev.tree, mark.tree)) {
      throw new Error(`Cannot waive ${row}: it failed on another checkout (${prev.sha || "?"}) in this round. Verify on the current checkout and record pass or fail.`);
    }
  }
  if (row === "persona" && state === "pass") {
    const here = dod.journeys.filter((j) => j.round === round && j.check === check.n);
    const named = plan.personas.map((p) => p.name.toLowerCase());
    const ok = (j) => j.goalMet === true && !(j.findings || []).some((f) => f.kind === "breaks") && sameTree(j.tree, mark.tree);
    const missing = named.length ? named.filter((n) => !here.some((j) => j.persona.toLowerCase() === n && ok(j))) : here.some(ok) ? [] : ["(any persona)"];
    if (missing.length) {
      throw new Error(`The persona row passes only with a journey of this check on this code, goal met and nothing that breaks a criterion (missing: ${missing.join(", ")}): kondo journey ${id} --persona <name> --check ${check.n} --goal met --report <file.md>. Without a browser record it pending (kondo dod ${id} --row persona pending --evidence "no browser").`);
    }
  }
  dod.rows[row] = { round, check: check.n, state, sha: mark.sha, tree: mark.tree, ...(mark.overlay ? { overlay: mark.overlay } : {}), criteria: criteriaHash(repo, item, plan, row, Boolean(lint)), evidence: ev || reason, why: reason, detail: details, at: (now instanceof Date ? now : new Date(now)).toISOString(), ...(lint ? { lint: true } : {}) };
  if (state === "fail") failCheck(repo, id, dod, check, row, lint?.failure ?? (details.join("; ") || ev), { source, now });
  writeDod(repo, id, dod);
  recordActivity(repo, { source, action: "dod", item: id, summary: `DoD ${row}: ${state}${state === "waived" ? ` — ${clip(reason, 50)}` : ev ? ` — ${clip(ev, 50)}` : ""} (check ${check.n})`, now });
  return { ok: true, id, row, state, check: check.n, sha: mark.sha, taskAdded: state === "fail", dod: dodView(repo, id) };
}

function hasLintReason(part, subject) {
  if (!part.startsWith(subject)) return false;
  const suffix = part.slice(subject.length);
  if (!/^(?:\s|:(?=\s)|—|$)/.test(suffix)) return false;
  const separator = suffix.match(/^\s*(?::|—|because\b|porque\b)/);
  return Boolean(separator && suffix.slice(separator[0].length).replace(/\s/g, "").length >= 3);
}

function recordLibraryLintImpl(repo, id, { evidence = "", source = "cli", now = new Date() } = {}) {
  buildingItem(repo, id, "The Definition of done");
  assertDodWitnessed(repo, id);
  const { lintBase } = readDod(repo, id);
  const { base, files, findings, skipped, warning } = libraryLint(repo, { diff: true, base: lintBase, fallback: true });
  // Evidence names each exception, e.g. ".legacy: required by the embedded widget".
  const exceptions = String(evidence).split(/[;\n]+/).map((part) => part.trim());
  const detail = [];
  const failures = [];
  for (const { kind, file, line, text, similar } of findings) {
    const location = `${file}:${line}`;
    const item = `${location} ${kind} ${text}`;
    const needsLocation = kind === "loose-color" || kind === "never";
    const justified = exceptions.some((part) => hasLintReason(part, `${location} ${text}`) ||
      (!needsLocation && hasLintReason(part, text)));
    detail.push(`${item}${similar.length ? ` (similar: ${similar.join(", ")})` : ""}${justified ? " (justified)" : ""}`);
    if (!justified) failures.push(item);
  }
  if (detail.length > LINT_DETAIL_MAX) {
    const omitted = detail.length - LINT_DETAIL_MAX + 1;
    detail.splice(LINT_DETAIL_MAX - 1, omitted, `+${omitted} more`);
  }
  const checked = `Library lint checked ${files.length} file(s)${base ? ` since ${base.slice(0, 12)}` : ""}`;
  const skippedSummary = skipped.length ? `Skipped ${skipped.length} file(s) over 2 MB.` : "";
  return recordRowImpl(repo, {
    id, row: "library", state: failures.length ? "fail" : "pass", source, now, evidence,
  }, { detail, failure: failures.join("; "), summary: oneLine(evidence) ? "" : checked,
    warning: [warning, skippedSummary].filter(Boolean).join(" ") });
}

function setTryItImpl(repo, { id, steps = [], source = "cli", now = new Date() }) {
  assertSlug(id, "item id");
  const item = readItem(repo, id);
  if (!DOD_STAGES.has(item.status)) throw new Error(`"Try it" goes with the delivery: "${id}" is ${item.status}.`);
  assertDodWitnessed(repo, id);
  const list = (Array.isArray(steps) ? steps : [steps]).map((s) => cleanShort(s, "A step", 200)).filter(Boolean);
  if (!list.length) throw new Error('Pass the steps with --try "..." (2 or 3).');
  if (list.length > MAX_TRY) throw new Error(`At most ${MAX_TRY} steps for the user to try (got ${list.length}).`);
  const dod = readDod(repo, id);
  dod.tryIt = list;
  writeDod(repo, id, dod);
  recordActivity(repo, { source, action: "dod", item: id, summary: `Try it: ${list.length} step(s)`, now });
  return { ok: true, id, tryIt: list };
}

// --- Journey (2.3) -----------------------------------------------------------------------------------

function slugOf(text) {
  return String(text).toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "persona";
}

function sourceFile(file, label, ext) {
  const abs = path.resolve(String(file || ""));
  if (!file || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Error(`${label} not found: ${file || "(none)"}.`);
  if (ext && !ext.test(abs)) throw new Error(`${label} must be a ${ext === PNG_RE ? ".png" : ".md"} file: ${file}.`);
  return abs;
}
const PNG_RE = /\.png$/i;
const MD_RE = /\.(md|markdown|txt)$/i;

// Validate --cites against a Plan test (number or text) or an active MUST rule (id or text) in scope.
function validateCites(repo, item, plan, cites) {
  if (!cites) return;
  const q = cites.toLowerCase();
  const tests = plan.tests || [];
  const musts = activeMustRulesForCard(repo, item);
  const numM = q.match(/^(?:test\s+|#)?(\d+)$/i);
  if (numM) {
    const idx = Number(numM[1]);
    if (idx >= 1 && idx <= tests.length) return;
  }
  const matchTest = tests.some((t) => {
    const lt = t.text.toLowerCase();
    return lt === q || (q.length >= 3 && lt.includes(q));
  });
  if (matchTest) return;
  const matchRule = musts.some((r) => {
    const rid = r.id.toLowerCase();
    const rt = r.text.toLowerCase();
    return rid === q || rt === q || (q.length >= 3 && rt.includes(q));
  });
  if (matchRule) return;
  const options = [
    ...tests.map((t, i) => `test ${i + 1}: "${clip(t.text, 50)}"`),
    ...musts.map((r) => `rule ${r.id}: "${clip(r.text, 50)}"`),
  ];
  throw new Error(`--cites "${cites}" does not match a Plan test or an active MUST rule in scope. Valid options: ${options.length ? options.join("; ") : "(none)"}.`);
}

function journeyReportText({ persona, check, round, goalMet, steps, sha, lang: lg, original, shots, findings }) {
  const pt = lg === "pt";
  const head = [
    `# ${pt ? "Jornada" : "Journey"}: ${persona} · ${pt ? "conferência" : "check"} ${check}${round > 1 ? ` · ${pt ? "rodada" : "round"} ${round}` : ""}`,
    "",
    pt
      ? `> Simulação guiada pela persona "${persona}", feita pelo agente no navegador. Não é pesquisa com usuários.`
      : `> A simulation guided by the persona "${persona}", run by the agent in the browser. It is not research with users.`,
    "",
    `- ${pt ? "Objetivo cumprido" : "Goal met"}: ${goalMet ? (pt ? "sim" : "yes") : (pt ? "não" : "no")}`,
    ...(steps !== null ? [`- ${pt ? "Passos" : "Steps"}: ${steps}`] : []),
    ...(sha ? [`- ${pt ? "Código" : "Code"}: ${sha}`] : []),
    ...(shots.length ? [`- ${pt ? "Capturas" : "Screenshots"}: ${shots.map((s) => path.posix.basename(s)).join(", ")}`] : []),
    "",
  ];
  const kinds = { breaks: pt ? "Fere um critério" : "Breaks a criterion", friction: pt ? "Atrito" : "Friction", suggestion: pt ? "Sugestão" : "Suggestion" };
  const tail = findings.length
    ? ["", `## ${pt ? "Achados" : "Findings"}`, "", ...findings.map((f) => `- ${f.id} · ${kinds[f.kind]} — ${f.text}${f.cites ? ` (${pt ? "cita" : "cites"}: ${f.cites})` : ""}${f.shot ? ` · ${path.posix.basename(f.shot)}` : ""}`)]
    : [];
  return `${head.join("\n")}${original.trim()}\n${tail.join("\n")}\n`;
}

function recordJourneyImpl(repo, { id, persona, check, goal, steps, report, shots = [], findings = [], source = "cli", now = new Date() }) {
  const item = buildingItem(repo, id, "The persona journey");
  assertDodWitnessed(repo, id);
  const name = cleanShort(persona, "The persona", 80);
  if (!name) throw new Error("Pass the persona with --persona <name>.");
  const n = Number(check);
  if (!Number.isInteger(n) || n < 1) throw new Error("Pass the check with --check <n> (the open check of the Definition of done).");
  if (!["met", "unmet"].includes(goal)) throw new Error("Pass --goal met|unmet.");
  let stepCount = null;
  if (steps !== undefined && steps !== null && steps !== "") {
    stepCount = Number(steps);
    if (!Number.isInteger(stepCount) || stepCount < 0) throw new Error(`Invalid --steps "${steps}". Use a non-negative integer.`);
  }
  const plan = readPlan(repo, id);
  const reportAbs = sourceFile(report, "The report", MD_RE);
  const shotAbs = (Array.isArray(shots) ? shots : [shots]).filter(Boolean).map((s) => sourceFile(s, "The screenshot", PNG_RE));
  const list = (Array.isArray(findings) ? findings : []).map((f) => {
    if (!FINDING_KINDS.includes(f.kind)) throw new Error(`A finding's kind must be ${FINDING_KINDS.join(", ")} (got "${f.kind || ""}").`);
    const text = cleanShort(f.text, "A finding");
    if (!text) throw new Error("A finding needs its text: --finding <kind> \"text\".");
    const cites = cleanShort(f.cites || "", "The cited criterion", 200);
    if (f.kind === "breaks" && !cites) throw new Error(`A finding that breaks a criterion cites the Plan test or the rule it breaks: --cites "..." ("${clip(text, 40)}").`);
    if (cites) validateCites(repo, item, plan, cites);
    return { kind: f.kind, text, cites, shotSrc: f.shot ? sourceFile(f.shot, "The finding's screenshot", PNG_RE) : "" };
  });
  const dod = readDod(repo, id);
  const round = roundOf(item);
  const open = lastCheck(dod, round);
  if (!open) throw new Error(`Start the check first: kondo dod ${id} --start.`);
  if (open.n !== n) throw new Error(`The open check of "${id}" is ${open.n} (round ${round}): pass --check ${open.n}.`);

  // Paths: refs/<id>/check-<n>.md and refs/<id>/check-<n>/NN.png (round > 1: r<round>-check-<n>); a second
  // persona in the same check gets its own -<persona> suffix. Re-recording the same persona keeps finding
  // ids and user decisions (ignore, fix, idea) rather than erasing them.
  const others = dod.journeys.filter((j) => j.round === round && j.check === n);
  const same = others.find((j) => j.persona.toLowerCase() === name.toLowerCase());
  const baseName = `${round > 1 ? `r${round}-` : ""}check-${n}`;
  const stem = same ? path.posix.basename(same.report, ".md") : others.length ? `${baseName}-${slugOf(name)}` : baseName;
  const p = kondoPaths(repo);
  const relDir = `refs/${id}`;
  const reportRel = `${relDir}/${stem}.md`;
  const shotsRel = `${relDir}/${stem}`;
  const reportDest = resolveInsideRepo(repo, path.join(p.base, reportRel)).abs;
  const shotsDest = resolveInsideRepo(repo, path.join(p.base, shotsRel)).abs;
  const mark = evidenceMark(repo);
  const ov = mark.overlay ? { overlay: mark.overlay } : {};

  // Item 6: preserve finding ids & decisions when re-recording the same persona in the same check.
  let fid = dod.nextFinding;
  const prevPool = same ? (same.findings || []).map((f) => ({ ...f })) : [];
  const normText = (t) => oneLine(t).toLowerCase();
  const recorded = list.map((f) => {
    const idx = prevPool.findIndex((pf) => normText(pf.text) === normText(f.text));
    if (idx >= 0) {
      const prev = prevPool.splice(idx, 1)[0];
      return {
        ...prev,
        kind: f.kind,
        text: f.text,
        cites: f.cites,
        shotSrc: f.shotSrc,
        shot: "",
      };
    }
    return { id: `f${fid++}`, kind: f.kind, text: f.text, cites: f.cites, shotSrc: f.shotSrc, shot: "", decision: "", task: false };
  });
  // Never erase findings that already carry a user decision (fix, idea, ignore).
  for (const prev of prevPool) {
    if (prev.decision) {
      const oldShotAbs = prev.shot ? path.join(p.base, prev.shot) : "";
      recorded.push({
        ...prev,
        shotSrc: oldShotAbs && fs.existsSync(oldShotAbs) ? oldShotAbs : "",
        shot: "",
      });
    }
  }

  // Item 3: prepare new attachments in a staging dir first; swap and clean up old attachments ONLY after
  // dod.json is persisted. On any error, restore the previous attachments and report.
  const stamp = `${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  const shotsStage = path.join(path.dirname(shotsDest), `.${path.basename(shotsDest)}.stage-${stamp}`);
  const shotsBackup = path.join(path.dirname(shotsDest), `.${path.basename(shotsDest)}.bak-${stamp}`);
  const hadReport = fs.existsSync(reportDest);
  const oldReport = hadReport ? fs.readFileSync(reportDest, "utf8") : null;
  let movedOldToBackup = false;
  let movedStageToDest = false;
  let wroteReport = false;
  let persisted = false;
  const shotsOut = [];
  let journey;
  let breaks = [];

  try {
    let k = 0;
    const copyShot = (src) => {
      k += 1;
      fs.mkdirSync(shotsStage, { recursive: true });
      const nn = String(k).padStart(2, "0");
      fs.copyFileSync(src, path.join(shotsStage, `${nn}.png`));
      return `${shotsRel}/${nn}.png`;
    };
    for (const s of shotAbs) shotsOut.push(copyShot(s));
    for (const f of recorded) if (f.shotSrc) f.shot = copyShot(f.shotSrc);
    if (process.env.KONDO_TEST_FAIL_AT === "journey_after_stage") throw new Error("Simulated failure after staging journey shots.");

    const original = fs.readFileSync(reportAbs, "utf8");
    const reportContent = journeyReportText({ persona: name, check: n, round, goalMet: goal === "met", steps: stepCount, sha: mark.sha, lang: lang(repo), original, shots: shotsOut, findings: recorded });

    if (fs.existsSync(shotsDest)) {
      fs.renameSync(shotsDest, shotsBackup);
      movedOldToBackup = true;
    }
    if (fs.existsSync(shotsStage)) {
      fs.renameSync(shotsStage, shotsDest);
      movedStageToDest = true;
    }
    writeFileAtomic(reportDest, reportContent);
    wroteReport = true;
    if (process.env.KONDO_TEST_FAIL_AT === "journey_before_dod") throw new Error("Simulated failure before persisting dod.json.");

    journey = {
      round, check: n, persona: name, goalMet: goal === "met", steps: stepCount, report: reportRel, shots: shotsOut,
      sha: mark.sha, tree: mark.tree, ...ov, at: (now instanceof Date ? now : new Date(now)).toISOString(),
      findings: recorded.map(({ shotSrc, ...f }) => f),
    };
    dod.journeys = dod.journeys.filter((j) => j !== same);
    dod.journeys.push(journey);
    dod.nextFinding = fid;
    // A finding that breaks a written criterion fails the persona row: one fix task per finding.
    breaks = journey.findings.filter((f) => f.kind === "breaks");
    if (breaks.length) {
      dod.rows.persona = {
        round, check: n, state: "fail", sha: mark.sha, tree: mark.tree, ...ov, criteria: criteriaHash(repo, item, plan, "persona"),
        evidence: `journey ${reportRel}: ${breaks.length} finding(s) break a criterion`, why: "",
        detail: breaks.map((f) => clip(`${f.id}: ${f.text} (${f.cites})`, 200)), at: journey.at,
      };
      open.failed = true;
      for (const f of breaks) {
        if (!f.task) {
          updateStep(repo, { id, add: fixTaskText(repo, "persona", n, `${f.text} — ${f.cites}`), source, now });
          f.task = true;
        }
      }
    } else if (goal === "unmet" && dod.rows.persona && dod.rows.persona.round === round && dod.rows.persona.state === "pass") {
      dod.rows.persona = {
        round, check: n, state: "pending", sha: mark.sha, tree: mark.tree, ...ov, criteria: criteriaHash(repo, item, plan, "persona"),
        evidence: `journey ${reportRel} (${name}) had goal unmet`, why: "",
        detail: [`${name}: goal unmet`], at: journey.at,
      };
    }
    writeDod(repo, id, dod);
    persisted = true;
  } catch (err) {
    if (!persisted) {
      // Rollback staged/swapped files so previous attachments stay intact.
      try {
        if (movedStageToDest) fs.rmSync(shotsDest, { recursive: true, force: true });
        if (movedOldToBackup && fs.existsSync(shotsBackup)) fs.renameSync(shotsBackup, shotsDest);
        if (wroteReport) {
          if (hadReport) writeFileAtomic(reportDest, oldReport);
          else fs.rmSync(reportDest, { force: true });
        }
        fs.rmSync(shotsStage, { recursive: true, force: true });
      } catch {
        /* best effort rollback */
      }
    }
    throw err;
  }
  // Clean up old attachments and record activity ONLY after dod.json is persisted (never roll back after persist).
  try {
    if (movedOldToBackup) fs.rmSync(shotsBackup, { recursive: true, force: true });
  } catch {
    /* best effort cleanup */
  }
  try {
    recordActivity(repo, { source, action: "journey", item: id, summary: `Journey ${name} (check ${n}): goal ${goal}, ${journey.findings.length} finding(s)${breaks.length ? `, ${breaks.length} break a criterion` : ""}`, now });
  } catch {
    /* best effort activity */
  }
  return { ok: true, id, report: `.kondo/${reportRel}`, shots: shotsOut.map((s) => `.kondo/${s}`), findings: journey.findings.map((f) => ({ id: f.id, kind: f.kind, text: f.text })), personaFail: breaks.length > 0, dod: dodView(repo, id) };
}

// --- Findings: the user's decision ------------------------------------------------------------------------

function freeIdeaId(repo, base) {
  const p = kondoPaths(repo);
  const taken = (cand) => fs.existsSync(path.join(p.cards, cand)) || (() => { try { readItem(repo, cand); return true; } catch { return false; } })();
  let cand = base.slice(0, 60).replace(/-+$/, "");
  for (let i = 2; taken(cand); i += 1) cand = `${base.slice(0, 56).replace(/-+$/, "")}-${i}`;
  return cand;
}

function cardExists(repo, id) {
  try {
    readItem(repo, id);
    return true;
  } catch {
    return false;
  }
}

function decideFindingImpl(repo, { id, fid, decision, userSaid, source = "cli", now = new Date() }) {
  assertSlug(id, "item id");
  if (!FINDING_DECISIONS.includes(decision)) throw new Error(`A finding's decision is ${FINDING_DECISIONS.join(", ")} (got "${decision || ""}").`);
  const actor = resolveActor({ source, userSaid });
  if (actor.by !== "user") throw new Error(`Deciding a finding is the user's choice: ask the user, then pass their words with --user-said "...".`);
  assertDodWitnessed(repo, id);
  const item = readItem(repo, id);
  const dod = readDod(repo, id);
  const finding = dod.journeys.flatMap((j) => j.findings || []).find((f) => f.id === fid);
  if (!finding) throw new Error(`Finding ${fid} not found in "${id}" (kondo dod ${id} lists them).`);

  // Item 3: recover an interrupted `idea` decision cleanly without creating a second card.
  if (finding.decision && !(finding.decision === "idea" && finding.pending)) {
    if (finding.decision === decision) return { ok: true, id, fid, decision, unchanged: true, idea: finding.idea || "", item: readItem(repo, id) };
    throw new Error(`Finding ${fid} of "${id}" was already decided: ${finding.decision}.`);
  }
  if (finding.decision === "idea" && finding.pending && decision !== "idea") {
    throw new Error(`Finding ${fid} of "${id}" was already decided: idea (pending completion).`);
  }

  let idea = "";
  let recovered = false;
  if (decision === "fix" && !finding.task && item.status === "building") {
    updateStep(repo, { id, add: findingTaskText(repo, finding), source, now });
    finding.task = true;
  }
  if (decision === "idea") {
    if (finding.pending && finding.idea) {
      idea = finding.idea;
      recovered = true;
    } else {
      idea = freeIdeaId(repo, `${id}-${fid}`);
      finding.decision = "idea";
      finding.idea = idea;
      finding.pending = true;
      finding.decidedAt = (now instanceof Date ? now : new Date(now)).toISOString();
      finding.by = actor.by;
      finding.via = actor.via;
      if (actor.quote) finding.said = actor.quote;
      // Persist the pending decision FIRST so an interruption can be recovered idempotently.
      writeDod(repo, id, dod);
    }
    if (process.env.KONDO_TEST_FAIL_AT === "finding_after_pending") throw new Error("Simulated failure after persisting pending idea decision.");
    if (!cardExists(repo, idea)) {
      createItem(repo, { id: idea, title: clip(finding.text, 100), summary: finding.text, status: "idea", area: item.area, source, userSaid, now });
    }
    if (process.env.KONDO_TEST_FAIL_AT === "finding_after_create") throw new Error("Simulated failure after creating idea card.");
    const ideaCard = readItem(repo, idea);
    if (!ideaCard.related.includes(id)) {
      linkItems(repo, { id: idea, type: "related", other: id, why: `finding ${fid} of ${id}`, source, userSaid, now });
    }
    delete finding.pending;
    writeDod(repo, id, dod);
  } else {
    finding.decision = decision;
    finding.decidedAt = (now instanceof Date ? now : new Date(now)).toISOString();
    finding.by = actor.by;
    finding.via = actor.via;
    if (actor.quote) finding.said = actor.quote;
    writeDod(repo, id, dod);
  }
  const what = decision === "fix" ? (finding.task ? "fix: task in the Plan" : "fix: the task enters the Plan when the card goes back to Building") : decision === "idea" ? `new idea ${idea}` : "ignored";
  recordActivity(repo, { source, action: "finding", item: id, summary: `Finding ${fid}: ${what} (by=${actor.by} via=${actor.via})`, by: actor.by, via: actor.via, now });
  return { ok: true, id, fid, decision, task: Boolean(finding.task), idea, recovered, item: readItem(repo, id) };
}

// --- check (spec 10) -------------------------------------------------------------------------------------
//   dod_evidence_other_commit  a card in review whose recorded rows (pass, waived, fail) of the delivered
//                              round were recorded on another checkout than the delivery's
//   review_without_check       a card in review delivered with a 2.2+ marker whose dod.json is missing,
//                              lacks a delivery record, or has no check and no "no project" waiver
//   dod_edited_outside_cli     dod.json differs from git HEAD (and active merge/rebase bases) and kondo
//                              never wrote that content
export function dodWarnings(repo) {
  const out = [];
  const add = (item, code, message) => out.push({ item, code, message });
  let witness;
  for (const card of scanCards(repo).cards) {
    let item;
    try {
      item = readItem(repo, card.id);
    } catch {
      continue;
    }
    const file = path.join(card.dir, "dod.json");
    const hasFile = fs.existsSync(file);
    const requiresDod = Boolean(item.extra?.dod_version);
    if (hasFile) {
      witness ??= witnessedDod(repo);
      const tampered = dodTamperedMessage(repo, card.id, { witness });
      if (tampered) add(card.id, "dod_edited_outside_cli", tampered);
    }
    if (item.status !== "review") continue;
    const round = roundOf(item);
    if (!hasFile) {
      if (requiresDod) {
        add(card.id, "review_without_check", `"${card.id}" reached review (dod ${item.extra.dod_version}) without a dod.json report: restore it or send it back to building and run kondo dod ${card.id} --start`);
      }
      continue;
    }
    let dod;
    try {
      dod = readDod(repo, card.id);
    } catch {
      if (requiresDod) {
        add(card.id, "review_without_check", `"${card.id}" reached review (dod ${item.extra.dod_version}) with an unreadable dod.json: restore it from git or send it back to building and run kondo dod ${card.id} --start`);
      }
      continue;
    }
    const d = dod.delivered;
    if (!d || d.round !== round) {
      if (requiresDod) {
        add(card.id, "review_without_check", `"${card.id}" reached review (dod ${item.extra.dod_version}) without a delivery check record (round ${round}): send it back to building and run kondo dod ${card.id} --start`);
      }
      continue;
    }
    if (!d.checks && !d.noProject) {
      add(card.id, "review_without_check", `"${card.id}" reached review with no Definition of done check (round ${d.round}): send it back to building and run kondo dod ${card.id} --start`);
    }
    const other = AGENT_ROWS.filter((name) => {
      const r = dod.rows[name];
      if (!r || r.round !== d.round || !["pass", "waived", "fail"].includes(r.state)) return false;
      const ref = d.commit ? `commit:${d.commit}` : normalizeDeliveryRef(d.ref || "");
      return !evidenceCovers(repo, r, { tree: d.tree, ref }, dod.lintBase);
    });
    if (other.length) {
      add(card.id, "dod_evidence_other_commit", `the Definition of done row(s) ${other.join(", ")} of "${card.id}" were recorded on another checkout than the delivery (${d.sha || "?"}): the evidence does not cover what was delivered`);
    }
  }
  return out;
}

// --- Screenshots for the board ----------------------------------------------------------------------------
// The board's CSP allows only data: images: journey and finding screenshots go inline as data URIs via the
// shared refs.mjs reader (containment under .kondo/refs/, fstat regular file, magic bytes, size limit, and
// a shared payload budget). Above the limit (or invalid/outside refs/) the plain path goes instead.
export const SHOT_MAX = REF_IMAGE_MAX;
export const SHOT_CARD_MAX = 4 * 1024 * 1024;

export function inlineShots(repo, view, { max = SHOT_MAX, cardMax = SHOT_CARD_MAX, budget = null } = {}) {
  if (!view) return view;
  const b = budget || imageBudget(cardMax);
  const inline = (rel) => {
    if (!rel) return rel;
    const img = b.take(repo, rel, { maxBytes: max });
    if (img) return img.dataUri;
    return /^data:/i.test(String(rel).trim()) ? "" : rel;
  };
  return {
    ...view,
    journeys: view.journeys.map((j) => ({
      ...j,
      shots: j.shots.map(inline),
      shotsPaths: j.shots.slice(),
      findings: j.findings.map((f) => ({ ...f, shot: inline(f.shot), shotPath: f.shot })),
    })),
  };
}

// --- Text ----------------------------------------------------------------------------------------------

const STATE_LABEL = {
  none: "not started",
  checking: "Checking",
  fixing: "Fixing",
  pending: "Check pending",
  needs_you: "Needs you",
  checked: "Checked · ready for Review",
  incomplete: "Check incomplete",
};

export function dodStateText(v) {
  if (v.state === "fixing") return `Fixing · check ${v.check} of ${v.maxChecks}`;
  if (v.state === "checking") return `Checking · check ${v.check} of ${v.maxChecks}`;
  return STATE_LABEL[v.state] || v.state;
}

export function formatDodText(id, v) {
  const lines = [`Definition of done of ${id}: ${dodStateText(v)} · round ${v.round}${v.incomplete ? ` · incomplete: ${v.incomplete}` : ""}`];
  for (const r of v.rows) {
    const bits = [r.evidence, r.why && r.why !== r.evidence ? `why: ${r.why}` : "", r.sha ? `@${r.sha}` : ""].filter(Boolean).join(" · ");
    lines.push(`  ${r.state.padEnd(7)} ${r.row}${bits ? ` — ${bits}` : ""}`);
    for (const d of r.detail) lines.push(`          ${d}`);
  }
  for (const j of v.journeys) {
    lines.push(`Journey ${j.persona} (check ${j.check}${j.round > 1 ? `, round ${j.round}` : ""}): goal ${j.goalMet ? "met" : "not met"}${j.steps !== null ? `, ${j.steps} steps` : ""} — .kondo/${j.report}`);
    for (const f of j.findings) lines.push(`  ${f.id} [${f.kind}] ${f.text}${f.cites ? ` (cites ${f.cites})` : ""}${f.decision ? ` → ${f.decision}` : ` — kondo finding ${id} ${f.id} fix|idea|ignore --user-said "..."`}`);
  }
  if (v.tryIt.length) lines.push(`Try it: ${v.tryIt.map((s, i) => `${i + 1}. ${s}`).join(" ")}`);
  if (v.actions.length) lines.push(`Next: ${v.actions.map((a) => `${a.label} (${a.cmd})`).join(" · ")}`);
  return lines.join("\n");
}

// The brief's section for a card in building: the rows and what is missing.
export function formatDodBrief(v) {
  if (!v) return "";
  const missing = v.rows.filter((r) => r.state !== "pass" && r.state !== "waived");
  const lines = [
    "",
    `## Definition of done (${dodStateText(v)}, round ${v.round})`,
    v.rows.map((r) => `${r.row} ${r.state}`).join(" · "),
    missing.length ? `Missing: ${missing.map((r) => `${r.row}${r.detail.length ? ` (${clip(r.detail.join("; "), 100)})` : ""}`).join("; ")}` : "Every row passes or is waived.",
  ];
  if (v.actions.length) lines.push(`Next: ${v.actions[0].cmd}`);
  return `${lines.join("\n")}\n`;
}

// --- Locked writers --------------------------------------------------------------------------------------

const locked = (impl) => (repo, ...args) => withWriteLock(repo, () => impl(repo, ...args));
export const startCheck = locked(startCheckImpl);
export const recordDodRow = locked(recordRowImpl);
export const recordLibraryLint = locked(recordLibraryLintImpl);
export const setTryIt = locked(setTryItImpl);
export const recordJourney = locked(recordJourneyImpl);
export const decideFinding = locked(decideFindingImpl);
