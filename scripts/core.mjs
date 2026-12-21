import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import { projectBrief, projectWarnings, personaNames } from "./project.mjs";
import { dodGate, dodAfterMove, dodWarnings, dodPrepareDelivery, dodConfirmDelivery, dodHasPendingDelivery, recordTestMark, clearTestMark, assertDodWitnessed, readDod, deliveryMark, sameTree } from "./dod.mjs";

export const KONDO_DIR = ".kondo";
// idea -> shaping -> ready -> building -> review -> done (+ archived). One meaning per stage.
export const STATUSES = ["idea", "shaping", "ready", "building", "review", "done", "archived"];
export const BOARD_COLUMNS = ["idea", "shaping", "ready", "building", "review", "done"];

const SLUG_RE = /^[a-z0-9][a-z0-9-]*$/;

export function todayIso(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function assertSlug(value, label = "id") {
  if (!value || typeof value !== "string" || !SLUG_RE.test(value)) {
    throw new Error(`Invalid ${label} "${value}". Use lowercase letters, numbers, and hyphens (e.g. "open-reading").`);
  }
  return value;
}

export function assertEnum(value, allowed, label) {
  if (!allowed.includes(value)) {
    throw new Error(`Invalid ${label} "${value}". Allowed: ${allowed.join(", ")}.`);
  }
  return value;
}

export function toPosixPath(p) {
  return p.split(path.sep).join("/");
}

function realpathNearest(targetAbs) {
  const missing = [];
  let cursor = targetAbs;
  while (!fs.existsSync(cursor)) {
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    missing.unshift(path.basename(cursor));
    cursor = parent;
  }
  const baseReal = fs.existsSync(cursor) ? fs.realpathSync(cursor) : cursor;
  return path.join(baseReal, ...missing);
}

export function resolveInsideRepo(repo, relOrAbs) {
  const repoAbs = path.resolve(repo);
  const repoReal = fs.existsSync(repoAbs) ? fs.realpathSync(repoAbs) : repoAbs;
  const target = path.resolve(repoAbs, relOrAbs);
  const lexicalRel = path.relative(repoAbs, target);
  if (lexicalRel.startsWith("..") || path.isAbsolute(lexicalRel)) {
    throw new Error(`Path escapes repository root: ${relOrAbs}`);
  }
  const targetReal = realpathNearest(target);
  const realRel = path.relative(repoReal, targetReal);
  if (realRel.startsWith("..") || path.isAbsolute(realRel)) {
    throw new Error(`Path escapes repository root via symlink: ${relOrAbs}`);
  }
  return { abs: targetReal, rel: toPosixPath(realRel) };
}

export function writeFileAtomic(targetPath, content) {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(targetPath)}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  fs.writeFileSync(tmp, content);
  fs.renameSync(tmp, targetPath);
}

export function kondoPaths(repo) {
  const root = path.resolve(repo);
  const base = path.join(root, KONDO_DIR);
  return {
    repo: root,
    base,
    gitignore: path.join(base, ".gitignore"),
    cards: path.join(base, "cards"),
    refs: path.join(base, "refs"),
    inbox: path.join(base, "inbox.md"),
    cache: path.join(base, ".cache"),
    boardHtml: path.join(base, ".cache", "board.html"),
    activityLog: path.join(base, ".cache", "activity.jsonl"),
    witness: path.join(base, ".cache", "written.jsonl"),
    lastAck: path.join(base, ".cache", "last-ack.txt"),
    resumeAck: path.join(base, ".cache", "resume-ack.txt"),
    sessionFile: path.join(base, ".cache", "session.json"),
    areas: path.join(base, "areas.md"),
    config: path.join(base, "config"),
  };
}

// --- Session + resume handoff cursor (gitignored cache) -------------------------------------------

function readSessionDoc(repo) {
  const file = kondoPaths(repo).sessionFile;
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    if (raw && typeof raw === "object") return raw;
  } catch {
    /* missing or legacy single-session file */
  }
  return null;
}

/** Rotates session.json: the previous `current` becomes `previous` for resume's default window. */
export function rotateSessionStart(repo, { startedAt, startHead = "", startDeleted = [] } = {}) {
  const p = kondoPaths(repo);
  fs.mkdirSync(p.cache, { recursive: true });
  const doc = readSessionDoc(repo);
  let previous = doc?.current || null;
  if (doc && !doc.current && doc.startedAt) {
  // legacy flat file from hooks before 1.4
    previous = { startedAt: doc.startedAt, startHead: doc.startHead || "", startDeleted: doc.startDeleted || [], endedAt: startedAt };
  }
  if (previous && !previous.endedAt) previous = { ...previous, endedAt: startedAt };
  writeFileAtomic(p.sessionFile, `${JSON.stringify({ current: { startedAt, startHead, startDeleted }, previous })}\n`);
}

export function defaultResumeSince(repo, now = new Date()) {
  const doc = readSessionDoc(repo);
  const prev = doc?.previous;
  const iso = prev?.startedAt;
  const base = iso && Number.isFinite(Date.parse(iso)) ? new Date(iso).toISOString() : parseSinceSpec("24h", now);
  // resume --ack marks everything up to then as read (agents without the SessionStart hook rely on it).
  const ack = readResumeAck(repo);
  return ack && Number.isFinite(Date.parse(ack)) && ack > base ? new Date(ack).toISOString() : base;
}

export function ackResumeCursor(repo, now = new Date()) {
  const p = kondoPaths(repo);
  fs.mkdirSync(p.cache, { recursive: true });
  const at = (now instanceof Date ? now : new Date(now)).toISOString();
  writeFileAtomic(p.resumeAck, `${at}\n`);
  return at;
}

export function readResumeAck(repo) {
  const file = kondoPaths(repo).resumeAck;
  if (!fs.existsSync(file)) return "";
  try {
    return fs.readFileSync(file, "utf8").trim();
  } catch {
    return "";
  }
}

export function gitHead(repo) {
  return gitExec(repo, ["rev-parse", "HEAD"]) || "";
}

export function gitHeadShort(repo) {
  const head = gitHead(repo);
  return head ? head.slice(0, 7) : "";
}

/** True when anything outside .kondo/ is dirty in the worktree (cheap porcelain check). */
export function worktreeDirtyOutsideKondo(repo) {
  const out = gitExec(repo, ["status", "--porcelain", "--", ".", ":(exclude).kondo"]);
  return Boolean(out && out.trim());
}

/** Whether any commit after `baseSha` touched tracked files outside .kondo/. */
export function repoChangedAfterCommit(repo, baseSha) {
  if (!baseSha || !/^[0-9a-f]{4,40}$/i.test(baseSha)) return false;
  const list = gitExec(repo, ["rev-list", `${baseSha}..HEAD`, "--", ".", ":(exclude).kondo"]);
  return Boolean(list && list.trim());
}

const EVIDENCE_HEAD_RE = /\s+@([0-9a-f]{7,40})(\+)?\s*$/i;

// --- Local activity log (.kondo/.cache/activity.jsonl — gitignored) ---

function shortClip(text, max = 90) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

// kind "write" is a change to the ledger; kind "focus" says an agent is discussing the card (see focusItem).
export const ACTIVITY_MINUTES = 15;

export function recordActivity(repo, { source = "cli", action, item = "", summary = "", kind = "write", by = "", via = "", now = new Date() }) {
  try {
    const p = kondoPaths(repo);
    fs.mkdirSync(p.cache, { recursive: true });
    const entry = {
      ts: (now instanceof Date ? now : new Date(now)).toISOString(),
      source: source === "ui" ? "ui" : "cli",
      kind: kind === "focus" ? "focus" : "write",
      action: String(action || ""),
      item: String(item || ""),
      summary: String(summary || ""),
      // Optional (kondo 2.0, Project writes): who wrote it.
      ...(by ? { by: String(by) } : {}),
      ...(via ? { via: String(via) } : {}),
    };
    fs.appendFileSync(p.activityLog, `${JSON.stringify(entry)}\n`);
  } catch {
    /* best effort — cache log must never break a ledger write */
  }
}

function readLastAck(repo) {
  const p = kondoPaths(repo);
  if (!fs.existsSync(p.lastAck)) return "";
  try {
    return fs.readFileSync(p.lastAck, "utf8").trim();
  } catch {
    return "";
  }
}

export function parseSinceSpec(since, now = new Date()) {
  if (!since) return null;
  const raw = String(since).trim();
  const rel = raw.match(/^(\d+)([mhd])$/i);
  if (rel) {
    const amount = Number(rel[1]);
    const unit = rel[2].toLowerCase();
    const mult = unit === "m" ? 60_000 : unit === "h" ? 3_600_000 : 86_400_000;
    return new Date(now.getTime() - amount * mult).toISOString();
  }
  const isoCandidate = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? `${raw}T00:00:00.000Z` : raw;
  const ms = Date.parse(isoCandidate);
  if (Number.isNaN(ms)) {
    throw new Error(`Invalid --since "${since}". Use a duration like 30m, 2h, 7d or an ISO date (YYYY-MM-DD).`);
  }
  return new Date(ms).toISOString();
}

export function readAllActivity(repo) {
  const p = kondoPaths(repo);
  if (!fs.existsSync(p.activityLog)) return [];
  const raw = fs.readFileSync(p.activityLog, "utf8");
  const events = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj.ts === "string") events.push(obj);
    } catch {
      /* ignore malformed line */
    }
  }
  return events;
}

// The latest agent activity per item within the last 15 minutes: { item -> { kind, at } }. A CLI write
// or a focus counts; board edits and reads do not. Events after `now` are ignored.
function activityByItem(repo, now = new Date()) {
  const end = (now instanceof Date ? now : new Date(now)).getTime();
  const start = end - ACTIVITY_MINUTES * 60_000;
  const latest = new Map();
  for (const e of readAllActivity(repo)) {
    const ms = Date.parse(e.ts);
    const kind = e.kind === "focus" ? "focus" : "write";
    if (!e.item || Number.isNaN(ms) || ms > end || ms < start) continue;
    if (kind === "write" && e.source !== "cli") continue;
    if (!latest.has(e.item) || latest.get(e.item).at <= e.ts) latest.set(e.item, { kind, at: e.ts });
  }
  return latest;
}

// A timestamp alone loses concurrent writes with identical millisecond timestamps.
// Bind the cursor to an exact prefix of board events. Replaced/truncated logs
// replay on the safe side rather than hiding an unrelated set of events.
function boardCursor(board, n = board.length) {
  const digest = crypto.createHash("sha256").update(JSON.stringify(board.slice(0, n))).digest("hex").slice(0, 24);
  return `${n}:${digest}`;
}

function cursorCount(board, token) {
  const n = Number(token.split(":")[0]);
  return Number.isSafeInteger(n) && n >= 0 && n <= board.length && boardCursor(board, n) === token ? n : -1;
}

function boardWindow(repo, events) {
  const board = events.filter((e) => e.source === "ui" && e.kind !== "focus");
  const ack = readLastAck(repo);
  if (ack && Number.isFinite(Date.parse(ack)) && /^\d{4}-/.test(ack)) {
    // v1.0 saved ISO dates. Keep its cutoff until the first explicit acknowledgement.
    return { board, unread: board.filter((e) => e.ts > ack), lastAck: ack, offset: 0 };
  }
  const offset = Math.max(0, cursorCount(board, ack));
  return { board, unread: board.slice(offset), lastAck: board[offset - 1]?.ts || null, offset };
}

export function countUnreadUiChanges(repo) {
  return boardWindow(repo, readAllActivity(repo)).unread.length;
}

export function readChanges(repo, options = {}) {
  ensureInitialized(repo);
  return options.ack ? withWriteLock(repo, () => readChangesImpl(repo, options)) : readChangesImpl(repo, options);
}

function readChangesImpl(repo, { since = "", source = "", all = false, ack = false, through = "", now = new Date() } = {}) {
  const p = ensureInitialized(repo);
  if (source && source !== "ui" && source !== "cli") {
    throw new Error(`Invalid --source "${source}". Allowed: ui, cli.`);
  }
  const inbox = !all && !since && source !== "cli";
  if (ack && !inbox) throw new Error("--ack only applies to unread board changes. Remove --all, --since or --source cli.");
  if (through && !ack) throw new Error("--through requires --ack.");
  const activity = readAllActivity(repo).filter((e) => e.kind !== "focus");
  const { board, unread, lastAck, offset } = boardWindow(repo, activity);
  const end = through ? cursorCount(board, through) : board.length;
  if (end < offset) throw new Error("Invalid or expired --through cursor. Read kondo changes again.");
  const cutoff = inbox ? lastAck : since ? parseSinceSpec(since, now) : null;
  const beforeEnd = through ? new Set(board.slice(0, end)) : null;
  const events = inbox
    ? (beforeEnd ? unread.filter((e) => beforeEnd.has(e)) : unread)
    : activity.filter((e) => (!source || e.source === source) && (!cutoff || e.ts > cutoff));

  // Also detect manual uncommitted edits inside .kondo/ (git already ignores .kondo/.cache/)
  const porcelain = all ? gitExec(repo, ["status", "--porcelain", "--", KONDO_DIR]) : "";
  const dirtyFiles = porcelain
    ? porcelain
        .split("\n")
        .filter(Boolean)
        .map((line) => ({ status: line.slice(0, 2).trim() || "?", file: line.slice(3).trim() }))
        .filter((d) => !d.file.startsWith(`${KONDO_DIR}/.cache/`))
    : [];

  let ackedAt = null;
  if (ack && events.length) {
    fs.mkdirSync(p.cache, { recursive: true });
    ackedAt = (now instanceof Date ? now : new Date(now)).toISOString();
    writeFileAtomic(p.lastAck, `${boardCursor(board, end)}\n`);
  }

  return {
    ok: true,
    repo: p.repo,
    repoName: path.basename(p.repo),
    since: cutoff || null,
    lastAck: lastAck || null,
    ackedAt,
    cursor: inbox ? boardCursor(board, end) : null,
    count: events.length,
    uiCount: events.filter((e) => e.source === "ui").length,
    cliCount: events.filter((e) => e.source === "cli").length,
    events,
    dirtyFiles,
  };
}

// --- Deterministic YAML frontmatter parser & serializer (supports inline comments & preserves extra keys) ---

function stripInlineComment(raw) {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed[0];
    let escaped = false;
    for (let i = 1; i < trimmed.length; i += 1) {
      const ch = trimmed[i];
      if (quote === '"' && ch === "\\" && !escaped) {
        escaped = true;
        continue;
      }
      if (ch === quote && !escaped) {
        if (quote === "'" && trimmed[i + 1] === "'") {
          i += 1;
          continue;
        }
        return trimmed.slice(0, i + 1);
      }
      escaped = false;
    }
    return trimmed;
  }
  const commentMatch = trimmed.match(/\s+#.*$/);
  return commentMatch ? trimmed.slice(0, commentMatch.index).trimEnd() : trimmed;
}

function parseScalar(raw) {
  const cleaned = stripInlineComment(raw);
  if (cleaned === "" || cleaned === "null" || cleaned === "~") return "";
  if (cleaned === "true") return true;
  if (cleaned === "false") return false;
  if (cleaned === "[]") return [];
  if (
    (cleaned.startsWith('"') && cleaned.endsWith('"') && cleaned.length >= 2) ||
    (cleaned.startsWith("'") && cleaned.endsWith("'") && cleaned.length >= 2)
  ) {
    if (cleaned.startsWith('"')) {
      try {
        return JSON.parse(cleaned);
      } catch {
        return cleaned.slice(1, -1);
      }
    }
    return cleaned.slice(1, -1).replace(/''/g, "'");
  }
  return cleaned;
}

function formatScalar(val) {
  if (val === null || val === undefined || val === "") return "";
  if (typeof val === "boolean" || typeof val === "number") return String(val);
  const str = String(val);
  const needsQuote =
    str === "true" ||
    str === "false" ||
    str === "null" ||
    str === "~" ||
    str === "[]" ||
    /[:#\n\r"']/.test(str) ||
    /^[-?[\]{},&*!|>%@`\s]/.test(str) ||
    /\s$/.test(str);
  return needsQuote ? JSON.stringify(str) : str;
}

export function parseFrontmatter(text) {
  const normalized = text.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    return { data: {}, body: normalized.trim() };
  }
  const endIdx = normalized.indexOf("\n---\n", 4);
  const eofEnd = normalized.endsWith("\n---") ? normalized.length - 4 : -1;
  const splitAt = endIdx !== -1 ? endIdx : eofEnd;
  if (splitAt === -1) {
    return { data: {}, body: normalized.trim() };
  }
  const yamlBlock = normalized.slice(4, splitAt);
  const body = normalized.slice(splitAt + (endIdx !== -1 ? 5 : 4)).replace(/^\n+/, "");
  const data = {};
  let currentListKey = null;

  for (const line of yamlBlock.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    const listMatch = line.match(/^\s*-\s+(.*)$/);
    if (listMatch && currentListKey) {
      if (!Array.isArray(data[currentListKey])) data[currentListKey] = [];
      data[currentListKey].push(String(parseScalar(listMatch[1])));
      continue;
    }
    currentListKey = null;
    const kvMatch = line.match(/^([a-zA-Z0-9_-]+):\s*(.*)$/);
    if (!kvMatch) continue;
    const [, key, rawVal] = kvMatch;
    if (stripInlineComment(rawVal) === "") {
      data[key] = "";
      currentListKey = key;
    } else {
      data[key] = parseScalar(rawVal);
    }
  }
  return { data, body: body.trimEnd() };
}

export function stringifyFrontmatter(data, body = "", keyOrder = []) {
  const keys = [...keyOrder, ...Object.keys(data).filter((k) => !keyOrder.includes(k))];
  const lines = ["---"];
  for (const key of keys) {
    if (!(key in data)) continue;
    const val = data[key];
    if (val === undefined) continue;
    if (Array.isArray(val)) {
      if (val.length === 0) {
        lines.push(`${key}: []`);
      } else {
        lines.push(`${key}:`);
        for (const entry of val) {
          lines.push(`  - ${formatScalar(entry)}`);
        }
      }
    } else {
      const formatted = formatScalar(val);
      lines.push(formatted === "" ? `${key}:` : `${key}: ${formatted}`);
    }
  }
  lines.push("---");
  const trimmedBody = (body || "").trim();
  return trimmedBody ? `${lines.join("\n")}\n\n${trimmedBody}\n` : `${lines.join("\n")}\n`;
}

// --- Markdown helpers ---

export function headingToAnchor(headingText) {
  return headingText
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
}

export function extractHeadingAnchors(markdown) {
  const anchors = new Set();
  for (const line of markdown.replace(/\r\n/g, "\n").split("\n")) {
    const m = line.match(/^#{1,6}\s+(.+?)\s*#*$/);
    if (m) {
      const slug = headingToAnchor(m[1]);
      if (slug) anchors.add(slug);
    }
  }
  return anchors;
}

// --- Git helpers ---

export function gitExec(repo, args) {
  try {
    return execFileSync("git", args, {
      cwd: path.resolve(repo),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

// Reads many `<rev>:<path>` blobs with one git process (git cat-file --batch); missing ones map to null.
function gitReadBlobs(repo, specs) {
  const out = new Map(specs.map((spec) => [spec, null]));
  if (!specs.length) return out;
  let buf;
  try {
    buf = execFileSync("git", ["cat-file", "--batch"], { cwd: path.resolve(repo), input: specs.join("\n") + "\n", stdio: ["pipe", "pipe", "ignore"], maxBuffer: 256 * 1024 * 1024 });
  } catch {
    return out;
  }
  let pos = 0;
  for (const spec of specs) {
    const nl = buf.indexOf(10, pos);
    if (nl < 0) break;
    const header = buf.subarray(pos, nl).toString("utf8");
    pos = nl + 1;
    const m = header.match(/^\S+ (\S+) (\d+)$/);
    if (!m) continue; // "<spec> missing" (or ambiguous)
    const size = Number(m[2]);
    if (m[1] === "blob") out.set(spec, buf.subarray(pos, pos + size).toString("utf8").trim());
    pos += size + 1;
  }
  return out;
}

export function extractCommitSha(ref) {
  if (!ref || typeof ref !== "string") return null;
  if (!/^commit:/i.test(ref)) return null;
  return ref.slice("commit:".length).trim();
}

export function gitCommitExists(repo, ref) {
  if (!ref || typeof ref !== "string") return false;
  if (!/^commit:/i.test(ref)) return true;
  const sha = extractCommitSha(ref);
  if (!sha || !/^[0-9a-f]{4,40}$/i.test(sha)) return false;
  return gitExec(repo, ["cat-file", "-e", `${sha}^{commit}`]) !== null;
}

export function gitLastModifiedEpoch(repo, relPath) {
  const out = gitExec(repo, ["log", "-1", "--format=%ct", "--", relPath]);
  const num = out ? Number(out) : NaN;
  return Number.isFinite(num) ? num : null;
}

export function gitLastModifiedDate(repo, relPath) {
  const out = gitExec(repo, ["log", "-1", "--format=%cs", "--", relPath]);
  return out || null;
}

export function gitIsPathDirty(repo, relPath) {
  const out = gitExec(repo, ["status", "--porcelain", "--", relPath]);
  return Boolean(out && out.length > 0);
}

// --- Init & Readers ---

export function initKondo(repo) {
  const p = kondoPaths(repo);
  const created = [];
  for (const dir of [p.base, p.cards]) {
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
      created.push(toPosixPath(path.relative(p.repo, dir)));
    }
  }
  if (!fs.existsSync(p.gitignore)) {
    fs.writeFileSync(p.gitignore, ".cache/\n");
    created.push(toPosixPath(path.relative(p.repo, p.gitignore)));
  }
  return { ok: true, dir: toPosixPath(path.relative(p.repo, p.base)), created };
}

// --- Git pre-commit hook (kondo init --hooks) ---

export const HOOK_MARKER = "# kondo-pre-commit: written by kondo init --hooks";

function shellQuote(text) {
  return `'${String(text).replace(/'/g, "'\\''")}'`;
}

export function preCommitScript(cliPath) {
  return [
    "#!/bin/sh",
    HOOK_MARKER,
    "if git diff --cached --name-only | grep -q '^\\.kondo/'; then",
    `  if ! node ${shellQuote(cliPath)} check --strict --repo "$(git rev-parse --show-toplevel)"; then`,
    `    echo "kondo: commit blocked, the .kondo ledger has errors or strict warnings (above). Fix them, or skip the hook with --no-verify." >&2`,
    "    exit 1",
    "  fi",
    "fi",
    "exit 0",
    "",
  ].join("\n");
}

// Honours core.hooksPath (relative paths count from the work tree root) and worktrees.
function hooksDirOf(repo, top) {
  const custom = gitExec(repo, ["config", "--path", "--get", "core.hooksPath"]);
  if (custom) return path.resolve(top, custom);
  return path.resolve(top, gitExec(repo, ["rev-parse", "--git-path", "hooks"]));
}

// Installs (or refreshes) kondo's pre-commit hook. A pre-commit that kondo did not write is never overwritten.
export function installPreCommitHook(repo, { cliPath }) {
  const top = gitExec(repo, ["rev-parse", "--show-toplevel"]);
  if (!top) throw new Error(`${path.resolve(repo)} is not a git repository.`);
  if (fs.realpathSync(top) !== fs.realpathSync(path.resolve(repo))) {
    throw new Error(`Run kondo init --hooks at the repository root (${top}), where .kondo/ lives.`);
  }
  const file = path.join(hooksDirOf(repo, top), "pre-commit");
  const rel = toPosixPath(path.relative(top, file)) || file;
  const script = preCommitScript(cliPath);
  if (!fs.existsSync(file)) {
    writeFileAtomic(file, script);
    fs.chmodSync(file, 0o755);
    return { ok: true, file: rel, status: "installed" };
  }
  const current = fs.readFileSync(file, "utf8");
  if (!current.includes(HOOK_MARKER)) {
    throw new Error(
      `${rel} exists and was not written by kondo, so it was left as is. To chain them: move it to pre-commit.local and call that from kondo's hook, ` +
        `or add to yours: git diff --cached --name-only | grep -q '^\\.kondo/' && node ${shellQuote(cliPath)} check --strict --repo "$(git rev-parse --show-toplevel)"`
    );
  }
  if (current === script) return { ok: true, file: rel, status: "unchanged" };
  writeFileAtomic(file, script);
  fs.chmodSync(file, 0o755);
  return { ok: true, file: rel, status: "updated" };
}

export function isInitialized(repo) {
  return fs.existsSync(kondoPaths(repo).cards);
}

function ensureInitialized(repo) {
  const p = kondoPaths(repo);
  if (!fs.existsSync(p.cards)) {
    throw new Error(`Repository is not initialized (${KONDO_DIR}/cards not found in ${p.repo}). Run "kondo init" first.`);
  }
  return p;
}

// --- Card folders ------------------------------------------------------------------------------
// One folder per card, named by its id:
//   .kondo/cards/<id>/<id>.md            the card (frontmatter + free text, Open Questions, Decisions, Notes, Log)
//   .kondo/cards/<id>/design.md          the Design
//   .kondo/cards/<id>/plan.md            the Plan (Goal, Approach, Tasks, Tests)
//   .kondo/cards/<id>/refs/              long material of the card
//   .kondo/cards/<id>/merged/<origin>/   a card merged into this one (its whole folder; merges nest)
// The paths derive from the id; a file existing is the link. Where a folder sits says whether the card
// was merged and into what. cardPaths() is the only place that builds these paths.

const MERGED_DIR = "merged";

// Every card folder under `dir` (and, recursively, the cards merged into each), in id order. A folder
// without its card file is a stray: listed apart so check can report it, never read as a card.
function walkCardFolders(dir, mergedInto, out) {
  if (!fs.existsSync(dir)) return out;
  const entries = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort();
  for (const name of entries) {
    const folder = path.join(dir, name);
    if (SLUG_RE.test(name) && fs.existsSync(path.join(folder, `${name}.md`))) {
      out.cards.push({ id: name, dir: folder, mergedInto });
      walkCardFolders(path.join(folder, MERGED_DIR), name, out);
    } else {
      out.strays.push(folder);
    }
  }
  return out;
}

export function scanCards(repo) {
  const p = ensureInitialized(repo);
  return walkCardFolders(p.cards, "", { cards: [], strays: [] });
}

// The folder of an existing card, wherever it sits (top level or merged), or "".
function locateCard(repo, id) {
  const p = kondoPaths(repo);
  const top = path.join(p.cards, id);
  if (fs.existsSync(path.join(top, `${id}.md`))) return top;
  return scanCards(repo).cards.find((c) => c.id === id)?.dir || "";
}

// The files of one card. An existing card is found where it is; a new one goes to .kondo/cards/<id>/.
export function cardPaths(repo, id) {
  assertSlug(id, "card id");
  const p = kondoPaths(repo);
  const dir = locateCard(repo, id) || path.join(p.cards, id);
  const rel = (abs) => toPosixPath(path.relative(p.repo, abs));
  const parent = path.dirname(dir);
  const mergedInto = path.basename(parent) === MERGED_DIR && path.dirname(parent) !== p.cards ? path.basename(path.dirname(parent)) : "";
  const files = {
    dir,
    card: path.join(dir, `${id}.md`),
    design: path.join(dir, "design.md"),
    plan: path.join(dir, "plan.md"),
    refs: path.join(dir, "refs"),
    merged: path.join(dir, MERGED_DIR),
  };
  return { ...files, mergedInto, rel: Object.fromEntries(Object.entries(files).map(([k, v]) => [k, rel(v)])) };
}

// True for a card file (cards/<id>/<id>.md, merged ones included), given a path relative to .kondo/.
export function isCardFileRel(relToKondo) {
  const parts = String(relToKondo).split("/");
  if (parts[0] !== "cards" || parts.length < 3 || parts.length % 2 === 0) return false;
  for (let i = 2; i < parts.length - 1; i += 2) if (parts[i] !== MERGED_DIR) return false;
  const name = parts.at(-1);
  return name.endsWith(".md") && name.slice(0, -3) === parts.at(-2);
}

const ITEM_KEY_ORDER = [
  "id",
  "title",
  "summary",
  "status",
  "rank",
  "milestone",
  "area",
  "delivery",
  "checkout_hash",
  "checkout_paths",
  "hold",
  "resume_when",
  "next",
  "blocked",
  "follows",
  "related",
  "links_pending",
  "created_at",
  "updated_at",
  "seq",
  "design_outdated",
  "delivered_scope",
];

function pickExtraKeys(data, knownKeys) {
  const extra = {};
  const set = new Set(knownKeys);
  for (const [k, v] of Object.entries(data)) {
    if (!set.has(k)) extra[k] = v;
  }
  return extra;
}

// --- Body sections ---------------------------------------------------------------------------
// The card body is free Markdown. kondo reads (and writes) only these sections:
//   ## Open Questions   unchecked "- [ ] ..." lines are pending decisions ("— options: a | b" suggests answers)
//   ## Decisions        "- YYYY-MM-DD: question -> decision" (one line per answered question)
//   ## Notes            dated notes (what was checked, links to reports, context)
//   ## Log              dated status changes only
// The Design lives in design.md and the Plan (with its Tasks, the card's steps) in plan.md.
// A schema says which headings a document has: aliases (anchor -> key), titles, canonical order, and
// whether an empty section is kept (the Plan keeps its scaffold) or dropped (the card).

const CARD_SCHEMA = {
  aliases: {
    "open-questions": "open-questions",
    "em-aberto": "open-questions",
    decisions: "decisions",
    decisoes: "decisions",
    notes: "notes",
    notas: "notes",
    log: "log",
  },
  titles: { "open-questions": "Open Questions", decisions: "Decisions", notes: "Notes", log: "Log" },
  order: ["open-questions", "decisions", "notes", "log"],
  keepEmpty: false,
};

export const PLAN_SECTIONS = ["Goal", "Approach", "Tasks", "Previous rounds", "Tests", "Try it"];
const PLAN_SCHEMA = {
  aliases: {
    goal: "goal", objetivo: "goal", approach: "approach", abordagem: "approach",
    tasks: "tasks", tarefas: "tasks",
    "previous-rounds": "previous-rounds", "rodadas-anteriores": "previous-rounds",
    tests: "tests", testes: "tests",
    "try-it": "try-it", experimente: "try-it", // kondo 2.2: 2 or 3 steps for the user (dod.mjs reads them)
  },
  titles: { goal: "Goal", approach: "Approach", tasks: "Tasks", "previous-rounds": "Previous rounds", tests: "Tests", "try-it": "Try it" },
  order: ["goal", "approach", "tasks", "previous-rounds", "tests", "try-it"],
  keepEmpty: true,
  optional: ["previous-rounds", "try-it"], // previous rounds: only once a rework round exists; Try it: optional
};
const ROUND_HEADING_RE = /^### Round (\d+)\s*$/;
const STALE_TEST_RE = / — stale \(round (\d+)\)(?:: (.+))?$/;
const KEPT_TEST_RE = / — kept \(round (\d+)\): (.+)$/;

function sectionKey(headingText, schema = CARD_SCHEMA) {
  return schema.aliases[headingToAnchor(headingText)] || null;
}

// Fenced code (CommonMark): a fence closes with the same character, at least as long as the opener, and no text after it.
function fenceNext(fence, line) {
  const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/); // 4+ spaces is indented code, not a fence
  if (!m) return fence;
  if (!fence) return { ch: m[1][0], len: m[1].length };
  return m[1][0] === fence.ch && m[1].length >= fence.len && !m[2].trim() ? null : fence;
}

// Splits the body into a preamble and ordered sections, keeping unknown sections verbatim.
export function splitSections(body, schema = CARD_SCHEMA) {
  const lines = String(body || "").replace(/\r\n/g, "\n").split("\n");
  const preamble = [];
  const sections = [];
  let current = null;
  let fence = null; // a "## x" line inside a fenced code block is code, not a section
  for (const line of lines) {
    const inFence = Boolean(fence);
    fence = fenceNext(fence, line);
    const heading = inFence ? null : line.match(/^##\s+(.+?)\s*$/);
    if (heading) {
      current = { key: sectionKey(heading[1], schema), heading: line, lines: [] };
      sections.push(current);
      continue;
    }
    if (current) current.lines.push(line);
    else preamble.push(line);
  }
  return { preamble, sections, schema };
}

export function joinSections({ preamble, sections, schema = CARD_SCHEMA }) {
  const parts = [];
  const pre = preamble.join("\n").trim();
  if (pre) parts.push(pre);
  for (const section of sections) {
    const content = section.lines.join("\n").replace(/^\n+|\n+$/g, "");
    if (!content && section.key && (!schema.keepEmpty || (schema.optional || []).includes(section.key))) continue; // drop empty kondo sections of a card
    parts.push(content ? `${section.heading}\n${content}` : section.heading);
  }
  return parts.join("\n\n");
}

function findSection(split, key) {
  return split.sections.find((s) => s.key === key) || null;
}

function ensureSection(split, key) {
  let section = findSection(split, key);
  if (section) return section;
  const schema = split.schema || CARD_SCHEMA;
  section = { key, heading: `## ${schema.titles[key]}`, lines: [] };
  const myIndex = schema.order.indexOf(key);
  let insertAt = split.sections.length;
  for (let i = 0; i < split.sections.length; i += 1) {
    const idx = schema.order.indexOf(split.sections[i].key);
    if (idx > myIndex) {
      insertAt = i;
      break;
    }
  }
  split.sections.splice(insertAt, 0, section);
  return section;
}

function appendToSection(body, key, line) {
  const split = splitSections(body);
  const section = ensureSection(split, key);
  while (section.lines.length && !section.lines.at(-1).trim()) section.lines.pop();
  section.lines.push(line);
  return joinSections(split);
}

// A skipped task stays a closed checkbox, so it counts as closed:
//   - [x] ~~Migrate saved progress~~ — skipped: nobody uses it yet
// "— skipped" without the colon (or with nothing after it) is a skip without a reason.
const SKIPPED_STEP_RE = /^~~(.+)~~\s+—\s+skipped\b\s*:?\s*(.*)$/;

function checkboxes(section) {
  if (!section) return [];
  const out = [];
  const fenced = fencedLines(section.lines);
  section.lines.forEach((line, lineIdx) => {
    if (fenced[lineIdx]) return;
    const m = line.match(/^(\s*[-*]\s+)\[([ xX/])\](\s+)(.+)$/);
    if (!m) return;
    const doing = m[2] === "/"; // a task under way (a Plan's Tasks only)
    const done = m[2] === "x" || m[2] === "X";
    const raw = m[4].trim();
    const skip = done ? raw.match(SKIPPED_STEP_RE) : null;
    out.push({ lineIdx, prefix: m[1], done, doing, space: m[3], text: skip ? skip[1].trim() : raw, skipped: Boolean(skip), why: skip ? skip[2].trim() : "" });
  });
  return out;
}

// An open question may carry suggested answers: "- [ ] Login first? — options: yes | no | later".
const QUESTION_OPTIONS_RE = /\s+—\s+options:\s+(.+)$/;
const QUESTION_ID_RE = /\s+<!-- \^([a-z0-9]{4}) -->$/;

export function splitQuestion(raw) {
  const line = String(raw || "");
  const id = line.match(QUESTION_ID_RE);
  const text = id ? line.slice(0, id.index) : line;
  const m = text.match(QUESTION_OPTIONS_RE);
  return {
    text: (m ? text.slice(0, m.index) : text).trim(),
    options: m ? m[1].split("|").map((s) => s.trim()).filter(Boolean) : [],
    ...(id ? { id: id[1] } : {}),
  };
}

function questionLine(text, options, id) {
  return `${text}${options.length ? ` — options: ${options.join(" | ")}` : ""} <!-- ^${id} -->`;
}

// Open questions with their suggested answers.
export function extractQuestions(body) {
  return checkboxes(findSection(splitSections(body), "open-questions"))
    .filter((c) => !c.done)
    .map((c) => splitQuestion(c.text));
}

export function extractOpenQuestions(body) {
  return extractQuestions(body).map((q) => q.text);
}

function bulletLines(body, key) {
  const section = findSection(splitSections(body), key);
  if (!section) return [];
  const fenced = fencedLines(section.lines);
  return section.lines.map((line, i) => (fenced[i] ? undefined : line.match(/^\s*[-*]\s+(.+)$/)?.[1]?.trim())).filter(Boolean);
}

export function extractDecisions(body) {
  return bulletLines(body, "decisions");
}

export function extractNotes(body) {
  return bulletLines(body, "notes");
}

export function extractLog(body) {
  return bulletLines(body, "log");
}

// The body minus the sections kondo manages: the free description and any custom sections.
export function extractContext(body) {
  const split = splitSections(body);
  return joinSections({ preamble: split.preamble, sections: split.sections.filter((s) => !s.key) });
}

// --- Size limits ------------------------------------------------------------------------------
// Cards, Designs and Plans are read by agents on every pass, so they stay small. Long material (full
// brainstorm answers, research, reports) goes to .kondo/refs/ (or the card's refs/) and is linked from a note.
export const LIMITS = {
  question: 300,
  option: 120,
  design: 5000, // narrative advisory only, never a gate
  decision: 500,
  decisionWhy: 300,
  note: 400,
  context: 1500, // free text at the top of a card
  planLines: 250,
  planSections: 10,
};

function assertShort(text, max, label) {
  const clean = String(text || "").trim();
  if (clean.length > max) {
    throw new Error(`${label} has ${clean.length} characters (limit ${max}). Keep it to one line and put long material in .kondo/refs/<name>.md, then link it in a note.`);
  }
  return clean;
}

// --- Items -----------------------------------------------------------------------------------

// "[a, b]" (hand-written), "a, b" or a block list: the ids in a link field.
function idList(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || "").replace(/^\[|\]$/g, "").split(",");
  return [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
}

export const LINK_TYPES = ["follows", "related"];

// "follows:<id>" / "related:<id>" entries of links_pending.
function pendingList(raw) {
  return idList(raw)
    .map((entry) => entry.match(/^(follows|related):([a-z0-9][a-z0-9-]*)$/))
    .filter(Boolean)
    .map((m) => ({ type: m[1], id: m[2] }));
}

// A card, read from its folder. Its steps are the Tasks of its plan.md; its Design is design.md.
export function readItem(repo, id, checkout = {}) {
  assertSlug(id, "item id");
  ensureInitialized(repo);
  const cp = cardPaths(repo, id);
  if (!fs.existsSync(cp.card)) {
    throw new Error(`Item "${id}" not found (${cp.rel.card}).`);
  }
  const raw = fs.readFileSync(cp.card, "utf8");
  const { data, body } = parseFrontmatter(raw);
  const frontmatterId = data.id !== undefined && data.id !== "" ? String(data.id) : id;
  const rank = data.rank === undefined || data.rank === "" || data.rank === null ? null : Number(data.rank);
  const plan = readPlanFile(cp);
  const steps = plan.exists ? extractTasks(plan.body) : [];
  const status = String(data.status || "idea");
  const log = extractLog(body);
  // The number survives delivery. Only an open round has a starting sequence (which can be 0).
  const rework = Number.isSafeInteger(Number(data.rework)) && Number(data.rework) > 0 ? Number(data.rework) : 0;
  return {
    id, // canonical identity is always the folder (and file) name
    frontmatterId,
    title: String(data.title || id),
    summary: String(data.summary || ""),
    status,
    rank: Number.isFinite(rank) ? rank : null,
    milestone: String(data.milestone || ""),
    area: String(data.area || ""),
    delivery: String(data.delivery || ""),
    checkoutHash: String(data.checkout_hash || ""),
    checkoutPaths: parseCheckoutPaths(data),
    checkoutChanged: data.delivery === "checkout" && status === "review"
      && !sameCheckout(repo, String(data.checkout_hash || ""), parseCheckoutPaths(data), checkout),
    hold: String(data.hold || ""),
    resumeWhen: String(data.resume_when || ""),
    next: String(data.next || ""),
    blocked: String(data.blocked || ""),
    follows: idList(data.follows),
    related: idList(data.related),
    linksPending: pendingList(data.links_pending),
    mergedInto: cp.mergedInto, // where the folder sits: cards/<target>/merged/<id>/
    created_at: String(data.created_at || ""),
    updated_at: String(data.updated_at || ""),
    seq: Number.isFinite(Number(data.seq)) && Number(data.seq) > 0 ? Number(data.seq) : 0,
    // The stage in which the Design was rewritten under work already underway ("" when not): the user
    // chooses between delivering the implemented scope and archiving the card as superseded.
    designOutdated: data.design_outdated ? String(data.design_outdated) : "",
    // The card's seq when the user chose to deliver the implemented scope (0 when not): see scopeSeq.
    deliveredScope: Number.isFinite(Number(data.delivered_scope)) && Number(data.delivered_scope) > 0 ? Number(data.delivered_scope) : 0,
    rework,
    inRework: status === "building" && rework > 0 && data.rework_from_seq !== undefined,
    extra: pickExtraKeys(data, ITEM_KEY_ORDER),
    body,
    openQuestions: extractOpenQuestions(body),
    questions: extractQuestions(body),
    decisions: extractDecisions(body),
    memory: extractMemory(body),
    steps,
    progress: { done: steps.filter((s) => s.done).length, total: steps.length },
    notes: extractNotes(body),
    log,
    stageSince: stageSinceFromLog(log, status, String(data.created_at || "")),
    context: extractContext(body),
    file: cp.rel.card,
    dir: cp.rel.dir,
    design: { file: cp.rel.design, exists: fs.existsSync(cp.design) },
    plan: { file: cp.rel.plan, exists: plan.exists },
  };
}

// The cards on the board: top-level folders only. With merged, also every card merged into another
// (recall, brief, check and memory ids see them; the board and the counts do not).
// Inside withReadMemo (one read-only board payload, 2.4.3) the scan is shared and each caller gets a copy;
// the brief of every card scanned every card again. Writes never run inside it.
let ITEMS_MEMO = null;
export function withReadMemo(fn) {
  if (ITEMS_MEMO) return fn();
  ITEMS_MEMO = new Map();
  try {
    return fn();
  } finally {
    ITEMS_MEMO = null;
  }
}

export function readItems(repo, { merged = false } = {}) {
  if (!ITEMS_MEMO) return scanItems(repo, { merged });
  const key = `${path.resolve(repo)}\n${merged}`;
  if (!ITEMS_MEMO.has(key)) ITEMS_MEMO.set(key, scanItems(repo, { merged }));
  return structuredClone(ITEMS_MEMO.get(key));
}

function scanItems(repo, { merged = false } = {}) {
  const checkout = {}; // One snapshot per scan. Never share a snapshot between operations.
  return scanCards(repo)
    .cards.filter((c) => merged || !c.mergedInto)
    .map((c) => readItem(repo, c.id, checkout));
}

// The card's sequence: its frontmatter value, or the highest #sN in its lines when that is higher (a line
// added by hand). nextSeq takes the next number for a line that may change the Design.
export function cardSeq(item) {
  return Math.max(Number(item.seq) || 0, 0, ...extractMemory(item.body || "").map((e) => e.seq || 0));
}

function nextSeq(item) {
  item.seq = cardSeq(item) + 1;
  return item.seq;
}

// Stamps every decision line of a body that has no seq yet (a new card's body), in file order.
function stampDecisionSeqs(item) {
  const split = splitSections(item.body);
  const section = findSection(split, "decisions");
  if (!section) return;
  const fenced = fencedLines(section.lines);
  let changed = false;
  section.lines = section.lines.map((l, i) => {
    const m = !fenced[i] && l.match(/^(\s*[-*]\s+)(.+)$/);
    if (!m) return l;
    const entry = parseMemoryLine(m[2], "decision");
    if (entry.struck || entry.type !== "decision" || entry.seq) return l;
    changed = true;
    return `${m[1]}${withSeq(m[2], nextSeq(item))}`;
  });
  if (changed) item.body = joinSections(split);
}

// --- The write witness (.kondo/.cache/written.jsonl — gitignored) ---------------------------------
// Every card write by kondo (CLI or board) records a hash of each Decisions / Notes / Log line it added:
//   {"ts":"...","item":"<id>","lines":["<sha256/16>", ...]}
// check compares a card with git HEAD: a Log line, or a memory line attributed to the user, added since
// then with no witness was written around kondo (edited_outside_cli). Without the file (a fresh clone,
// or a ledger written by an older kondo) the check only warns (unverified_lines).
const WITNESS_SECTIONS = ["decisions", "notes", "log"];
const lineHash = (line) => crypto.createHash("sha256").update(String(line).trim()).digest("hex").slice(0, 16);

function witnessLines(body) {
  return WITNESS_SECTIONS.flatMap((key) => bulletLines(body || "", key).map((line) => ({ key, line })));
}

// The lines of after that are not in before (as a multiset: a repeated line counts again).
function addedLines(before, after) {
  const left = new Map();
  for (const { line } of before) left.set(line, (left.get(line) || 0) + 1);
  return after.filter(({ line }) => {
    const n = left.get(line) || 0;
    if (n > 0) {
      left.set(line, n - 1);
      return false;
    }
    return true;
  });
}

function recordWitness(repo, id, beforeBody, afterBody) {
  try {
    const added = addedLines(witnessLines(beforeBody), witnessLines(afterBody));
    if (!added.length) return;
    const p = kondoPaths(repo);
    fs.mkdirSync(p.cache, { recursive: true });
    fs.appendFileSync(p.witness, `${JSON.stringify({ ts: new Date().toISOString(), item: id, lines: added.map((a) => lineHash(a.line)) })}\n`);
  } catch {
    /* best effort, like the activity log */
  }
}

// { exists, byItem: Map(id -> Set(hash)) }
function readWitness(repo) {
  const file = kondoPaths(repo).witness;
  if (!fs.existsSync(file)) return { exists: false, byItem: new Map() };
  const byItem = new Map();
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    if (!raw.trim()) continue;
    try {
      const e = JSON.parse(raw);
      if (!e || typeof e.item !== "string" || !Array.isArray(e.lines)) continue;
      if (!byItem.has(e.item)) byItem.set(e.item, new Set());
      for (const h of e.lines) byItem.get(e.item).add(String(h));
    } catch {
      /* a torn line is skipped */
    }
  }
  return { exists: true, byItem };
}

function writeItemFile(repo, item) {
  assertSlug(item.id, "item id");
  ensureInitialized(repo);
  const cp = cardPaths(repo, item.id);
  const beforeBody = fs.existsSync(cp.card) ? parseFrontmatter(fs.readFileSync(cp.card, "utf8")).body : "";
  const data = {
    id: item.id,
    title: item.title,
    summary: item.summary,
    status: item.status,
    rank: item.rank === null || item.rank === undefined ? "" : item.rank,
    milestone: item.milestone || "",
    area: item.area || undefined, // optional fields are only written when set
    delivery: item.delivery || "",
    checkout_hash: item.delivery === "checkout" ? item.checkoutHash : undefined,
    checkout_paths: item.delivery === "checkout" && item.checkoutHash && Array.isArray(item.checkoutPaths) ? item.checkoutPaths : undefined,
    hold: item.hold || undefined,
    resume_when: item.hold && item.resumeWhen || undefined,
    next: item.next || "",
    blocked: item.blocked || "",
    follows: item.follows?.length ? item.follows : undefined,
    related: item.related?.length ? item.related : undefined,
    links_pending: item.linksPending?.length ? item.linksPending.map((l) => `${l.type}:${l.id}`) : undefined,
    created_at: item.created_at,
    updated_at: item.updated_at,
    seq: item.seq ? item.seq : undefined,
    design_outdated: item.designOutdated ? item.designOutdated : undefined,
    delivered_scope: item.deliveredScope ? item.deliveredScope : undefined,
    ...(item.extra || {}),
  };
  // A later ordinary build cannot inherit a round (also covers exits via answer --move or merge).
  if (item.status !== "building") delete data.rework_from_seq;
  writeFileAtomic(cp.card, stringifyFrontmatter(data, item.body, ITEM_KEY_ORDER));
  recordWitness(repo, item.id, beforeBody, item.body);
  return cp.rel.card;
}

// --- Log lines, authority and age --------------------------------------------------------------
// A stage change is one Log line that says who moved it and through what:
//   - 2026-12-12: review -> done by=user via=chat "ok, aprovado" — checked on staging
//   - 2026-12-12: ready -> building by=agent via=cli force — WIP override: hotfix
// A line without attribution ("- 2026-11-28: ready -> building — note") parses, but carries no author.

export const QUOTE_MAX = 500;

function oneLine(text) {
  return String(text || "").replace(/\s+/g, " ").trim();
}

const LOG_LINE_RE = /^(\d{4}-\d{2}-\d{2}):\s+([a-z][a-z-]*)\s+->\s+([a-z][a-z-]*)(.*)$/;
const LOG_ATTRIBUTION_RE = /^\s+by=(user|agent)\s+via=(chat|board|cli)(?:\s+("(?:[^"\\]|\\.)*"))?(?:\s+(force))?(?=\s|$)/;
// Attribution tokens at the end of a line (" — by=user via=chat \"...\" force"), valid or not.
const TRAILING_ATTRIBUTION_RE = /\s*(?:—\s*)?by=\S*(?:\s+via=\S*)?(?:\s+"(?:[^"\\]|\\.)*")?(?:\s+force)?\s*$/;

export function parseLogLine(line) {
  const m = String(line || "").match(LOG_LINE_RE);
  if (!m) return null;
  const [, date, from, to] = m;
  let rest = m[4];
  const entry = { date, from, to, by: "", via: "", quote: "", force: false, note: "" };
  const attr = rest.match(LOG_ATTRIBUTION_RE);
  if (attr) {
    entry.by = attr[1];
    entry.via = attr[2];
    if (attr[3]) {
      try {
        entry.quote = JSON.parse(attr[3]);
      } catch {
        entry.quote = attr[3].slice(1, -1);
      }
    }
    entry.force = Boolean(attr[4]);
    rest = rest.slice(attr[0].length);
  }
  const note = rest.match(/^\s+—\s+(.*)$/);
  entry.note = note ? note[1].trim() : rest.trim();
  return entry;
}

export function parseLog(log) {
  return (log || []).map(parseLogLine).filter(Boolean);
}

// When the item entered its current stage: the last Log transition into it. Editing does not reset
// it. An idea that never moved has been an idea since created_at; anything else without a Log line
// is unknown ("" here).
export function stageSinceFromLog(log, status, createdAt = "") {
  const entries = parseLog(log);
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    if (entries[i].to === status) return entries[i].date;
  }
  if (status === "idea" && entries.length === 0 && /^\d{4}-\d{2}-\d{2}$/.test(createdAt)) return createdAt;
  return "";
}

export function ageInStage(item, now = new Date()) {
  const since = item.stageSince || "";
  const days = since ? daysBetween(since, todayIso(now)) : null;
  return { since: since || null, days: days === null ? null : Math.max(0, days) };
}

// Who is acting. The board is the user clicking (by=user via=board). From the CLI the agent acts
// alone (by=agent via=cli) unless it passes the user's literal words with --user-said.
export function resolveActor({ source = "cli", userSaid } = {}) {
  if (source === "ui") return { by: "user", via: "board", quote: "" };
  if (userSaid !== undefined && userSaid !== null && userSaid !== false) {
    const quote = oneLine(userSaid);
    if (!quote) throw new Error("--user-said cannot be empty: pass the user's literal words.");
    if (quote.length > QUOTE_MAX) throw new Error(`--user-said has ${quote.length} characters (limit ${QUOTE_MAX}). Quote the sentence where the user said it.`);
    return { by: "user", via: "chat", quote };
  }
  return { by: "agent", via: "cli", quote: "" };
}

function attribution(actor, { force = false } = {}) {
  if (!actor) return "";
  return ` by=${actor.by} via=${actor.via}${actor.quote ? ` ${JSON.stringify(actor.quote)}` : ""}${actor.sourceRef ? ` source=^${actor.sourceRef}` : ""}${force ? " force" : ""}`;
}

function logStatus(body, date, from, to, note, actor, { force = false } = {}) {
  const cleanNote = oneLine(note);
  return appendToSection(body, "log", `- ${date}: ${from} -> ${to}${attribution(actor, { force })}${cleanNote ? ` — ${cleanNote}` : ""}`);
}

function logAnswer(body, date, question, actor) {
  return appendToSection(body, "log", `- ${date}: answered ${JSON.stringify(oneLine(question))}${attribution(actor)}`);
}

// Backward moves and archiving need a reason in the Log.
const FORWARD = ["idea", "shaping", "ready", "building", "review", "done"];
export function needsReason(from, to) {
  if (to === "archived") return true;
  if (from === "archived") return false; // reopening is not a step back
  return FORWARD.indexOf(to) < FORWARD.indexOf(from);
}

function userOnlyMessage(what) {
  return `${what} is the user's decision. If the user said so in chat, pass their literal words with --user-said "..."; otherwise ask them (or they can do it on the board).`;
}

// --- Delivery refs -----------------------------------------------------------------------------
// commit:<sha>, PR#n, tag:<name> or a URL. "none" is stored by move review --no-ref --note (the
// reason is in the Log); it cannot be set by hand.
export const NO_DELIVERY = "none";
const DELIVERY_FORMAT_RE = /^(checkout|commit:[0-9a-f]{4,40}|PR#\d+|pr#\d+|tag:\S+|https?:\/\/\S+)$/i;

// Checkout delivery. The fingerprint covers only the change set at delivery: the paths that differ from
// HEAD (tracked diff, no rename pairing, plus untracked files), relative to the kondo repo and without
// .kondo/. Each entry is [path, mode, object id], with "" for a deleted path; symlinks hash their target
// text (mode 120000) and the executable bit counts, as in a git tree; submodules are skipped. The path
// list is stored on the card (checkout_paths, possibly empty) so later reads and the commit check compare
// the same files. Cards delivered before 1.1 have no list and keep the whole-tree fingerprint.
function gitLines(repo, args) {
  return execFileSync("git", args, {
    cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024,
  }).split("\0").filter(Boolean);
}
const CHECKOUT_PATHS = ["--", ".", ":(exclude).kondo"];

function assertNoConflicts(repo) {
  if (gitLines(repo, ["ls-files", "-u", "-z", ...CHECKOUT_PATHS]).length) throw new Error("Resolve merge conflicts before delivering the checkout.");
}

function checkoutChangePaths(repo) {
  const changed = gitLines(repo, ["diff", "--name-only", "-z", "--relative", "--no-renames", "HEAD", ...CHECKOUT_PATHS]);
  const others = gitLines(repo, ["ls-files", "--others", "--exclude-standard", "-z", ...CHECKOUT_PATHS]);
  return [...new Set([...changed, ...others])].filter((p) => !p.startsWith(".kondo/")).sort();
}

function objectFormat(repo) {
  return gitLines(repo, ["rev-parse", "--show-object-format"])[0]?.trim() || "sha1";
}

// [mode, id] of a file in the working tree, hashed in-process like git does; null for a submodule/dir.
function worktreeEntry(repo, name, algo) {
  const abs = path.join(repo, name);
  const stat = fs.lstatSync(abs, { throwIfNoEntry: false });
  if (!stat) return ["", ""];
  if (stat.isDirectory()) return null;
  const link = stat.isSymbolicLink();
  if (!link && !stat.isFile()) throw new Error(`Cannot fingerprint ${name}. Use a commit or PR reference.`);
  const mode = link ? "120000" : stat.mode & 0o100 ? "100755" : "100644";
  const hash = crypto.createHash(algo).update(`blob ${link ? Buffer.byteLength(fs.readlinkSync(abs, "buffer")) : stat.size}\0`);
  if (link) hash.update(fs.readlinkSync(abs, "buffer"));
  else {
    const buf = Buffer.allocUnsafe(65536);
    const fd = fs.openSync(abs, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
    try {
      let n;
      while ((n = fs.readSync(fd, buf)) > 0) hash.update(buf.subarray(0, n));
    } finally { fs.closeSync(fd); }
  }
  return [mode, hash.digest("hex")];
}

// The same entries at a revision, read with one ls-tree.
function revisionEntries(repo, revision) {
  const map = new Map();
  for (const row of gitLines(repo, ["ls-tree", "-rz", revision, "--", "."])) {
    const tab = row.indexOf("\t");
    const [mode, , id] = row.slice(0, tab).split(" ");
    map.set(row.slice(tab + 1), [mode, id]);
  }
  return map;
}

export function checkoutFingerprint(repo, { paths = null, revision = "" } = {}) {
  if (!revision && !paths) assertNoConflicts(repo);
  const list = paths || checkoutChangePaths(repo);
  const at = revision ? revisionEntries(repo, revision) : null;
  const algo = revision ? "" : objectFormat(repo);
  const digest = crypto.createHash("sha256");
  let hashed = 0;
  for (const name of list) {
    const entry = at ? at.get(name) || ["", ""] : worktreeEntry(repo, name, algo);
    if (!entry || entry[0] === "160000") continue;
    digest.update(JSON.stringify([name, ...entry]));
    hashed += 1;
  }
  return { hash: digest.digest("hex"), paths: list, hashed };
}

// Before 1.1: the whole tree outside .kondo/ (staging and committing identical files keep the proof).
function legacyCheckoutHash(repo, revision = "") {
  const entries = new Map();
  const rows = revision ? gitLines(repo, ["ls-tree", "-rz", revision, "--", "."]) : gitLines(repo, ["ls-files", "-sz", ...CHECKOUT_PATHS]);
  for (const line of rows) {
    const tab = line.indexOf("\t");
    const name = line.slice(tab + 1);
    if (name.startsWith(".kondo/")) continue;
    const [mode, id, stage] = line.slice(0, tab).split(" ");
    if (!revision && stage !== "0") throw new Error("Resolve merge conflicts before delivering the checkout.");
    entries.set(name, [mode, revision ? stage : id]);
  }
  if (!revision) {
    const changed = gitLines(repo, ["diff-files", "--name-only", "-z", ...CHECKOUT_PATHS]);
    const others = gitLines(repo, ["ls-files", "--others", "--exclude-standard", "-z", ...CHECKOUT_PATHS]);
    const algo = objectFormat(repo);
    for (const name of new Set([...changed, ...others])) {
      const entry = worktreeEntry(repo, name, algo);
      if (!entry) throw new Error(`Cannot fingerprint ${name}. Use a commit or PR reference.`);
      if (!entry[0]) entries.delete(name);
      else entries.set(name, entry);
    }
  }
  const digest = crypto.createHash("sha256");
  for (const name of [...entries.keys()].sort()) digest.update(JSON.stringify([name, ...entries.get(name)]));
  return digest.digest("hex");
}

// 2.4.5: the checkout as HEAD plus the files that differ from it ({ head, dirty: { path: [mode, id] } },
// "" for a deleted file). Stored with each piece of evidence so a commit delivery can tell which files
// of that checkout the commit does not hold (another session's work). null without HEAD or past 2000 paths.
export const OVERLAY_MAX_PATHS = 2000;
export function checkoutOverlay(repo) {
  try {
    const head = gitExec(repo, ["rev-parse", "HEAD"]);
    if (!head) return null;
    const paths = checkoutChangePaths(repo);
    if (paths.length > OVERLAY_MAX_PATHS) return null;
    const algo = objectFormat(repo);
    const dirty = Object.create(null);
    for (const name of paths) {
      const entry = worktreeEntry(repo, name, algo);
      // A directory where HEAD has a file, or a submodule: the overlay cannot say what replaced it.
      if (!entry) return null;
      dirty[name] = entry;
    }
    return { head, dirty };
  } catch {
    return null;
  }
}

const overlayMemo = new Map();
const entriesMemo = new Map();
function revisionEntriesMemo(repo, revision) {
  const key = `${path.resolve(repo)}\n${revision}`;
  if (!entriesMemo.has(key)) {
    if (entriesMemo.size > 8) entriesMemo.clear();
    entriesMemo.set(key, revisionEntries(repo, revision));
  }
  return entriesMemo.get(key);
}
// The files (outside .kondo/) where a recorded checkout overlay and a revision differ, and the files the
// card changed between its base and that revision: { differ: [...], card: [...] }, or null when git
// cannot answer (unknown commit, base or HEAD).
export function overlayVersusRevision(repo, overlay, revision, base) {
  if (!overlay || typeof overlay.head !== "string" || !overlay.dirty || typeof overlay.dirty !== "object" || !revision || !base) return null;
  const key = JSON.stringify([path.resolve(repo), overlay.head, overlay.dirty, revision, base]);
  if (overlayMemo.has(key)) return overlayMemo.get(key);
  let result = null;
  try {
    const diff = (from, to) => gitLines(repo, ["diff", "--name-only", "-z", "--relative", "--no-renames", from, to, ...CHECKOUT_PATHS])
      .filter((p) => !p.startsWith(".kondo/"));
    // Full commit ids, so the memo of a revision never answers for another.
    const rev = gitExec(repo, ["rev-parse", "--verify", "--quiet", `${revision}^{commit}`]);
    const from = gitExec(repo, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]);
    if (!rev || !from || gitExec(repo, ["cat-file", "-e", `${overlay.head}^{commit}`]) === null) throw new Error("unknown revision");
    // The base must lie under the delivered commit, else its diff does not describe the card's changes.
    execFileSync("git", ["merge-base", "--is-ancestor", from, rev], { cwd: repo, stdio: "ignore" });
    const at = revisionEntriesMemo(repo, rev);
    const atHead = revisionEntriesMemo(repo, overlay.head);
    const none = ["", ""];
    const differ = [];
    for (const name of new Set([...diff(overlay.head, revision), ...Object.keys(overlay.dirty)])) {
      if (name.startsWith(".kondo/")) continue;
      const was = Object.hasOwn(overlay.dirty, name) ? overlay.dirty[name] : atHead.get(name) || none;
      const now = at.get(name) || none;
      if (was[0] !== now[0] || was[1] !== now[1]) differ.push(name);
    }
    result = { differ: differ.sort(), card: diff(from, rev).sort() };
  } catch {
    result = null;
  }
  if (overlayMemo.size > 200) overlayMemo.clear();
  overlayMemo.set(key, result);
  return result;
}

// The card's checkout fingerprint now (or at a revision): its own path list, or the legacy whole tree.
export function cardCheckoutHash(repo, paths, revision = "") {
  return paths === null ? legacyCheckoutHash(repo, revision) : checkoutFingerprint(repo, { paths, revision }).hash;
}

// null when the card has no list (delivered before 1.1); [] is a real, empty change set.
function parseCheckoutPaths(data) {
  const raw = data.checkout_paths;
  if (raw === undefined || raw === null || raw === "") return null;
  if (Array.isArray(raw)) return raw.map(String).filter(Boolean);
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
    } catch { /* not JSON */ }
  }
  return null;
}

function sameCheckout(repo, expected, paths, checkout) {
  if (!expected) return false;
  // The cache is shared by every card read in one pass; each card has its own path list.
  const cache = checkout.byPaths || (checkout.byPaths = new Map());
  const key = JSON.stringify(paths);
  if (!cache.has(key)) {
    try { cache.set(key, cardCheckoutHash(repo, paths)); }
    catch { cache.set(key, null); }
  }
  return cache.get(key) === expected;
}

export function deliveryFormatOk(ref) {
  return ref === NO_DELIVERY || DELIVERY_FORMAT_RE.test(String(ref || ""));
}

// "Commit:ABC" and "commit:abc" are the same ref: the prefix (and the sha) are stored in lowercase.
export function normalizeDeliveryRef(ref) {
  const clean = String(ref || "").trim();
  if (/^checkout$/i.test(clean)) return "checkout";
  const m = clean.match(/^commit:(.*)$/i);
  return m ? `commit:${m[1].trim().toLowerCase()}` : clean;
}

// Returns a problem message, or "" when the ref is usable.
function deliveryProblem(repo, ref) {
  if (!DELIVERY_FORMAT_RE.test(ref)) return `Delivery ref must look like commit:<sha>, PR#<n>, checkout, tag:<name> or a URL (got "${ref}").`;
  if (/^commit:/i.test(ref) && !gitCommitExists(repo, ref)) return `Commit does not exist in git: ${ref}`;
  return "";
}

// --- Config (.kondo/config) ----------------------------------------------------------------------
// Simple "key: value" lines; "#" starts a comment. Missing file or keys fall back to the defaults.
//   wip.building: 2
//   wip.review: 3
//   lang: pt          the language of what the agent writes (kondo init; "" when not set)

export const DEFAULT_CONFIG = { wip: { building: 2, review: 3 } };

export function readConfig(repo) {
  const p = kondoPaths(repo);
  const config = { wip: { ...DEFAULT_CONFIG.wip }, lang: "" };
  if (!fs.existsSync(p.config)) return config;
  for (const raw of fs.readFileSync(p.config, "utf8").replace(/\r\n/g, "\n").split("\n")) {
    const line = raw.replace(/\s+#.*$/, "").trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^([a-z0-9_.-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase().replace(/_/g, ".");
    if (key === "lang") {
      if (/^[a-z]{2}$/i.test(m[2].trim())) config.lang = m[2].trim().toLowerCase();
      continue;
    }
    const val = Number(m[2].trim());
    if (!Number.isInteger(val) || val < 0) continue;
    if (key === "wip.building") config.wip.building = val;
    if (key === "wip.review") config.wip.review = val;
  }
  return config;
}

// --wip on the CLI overrides the building limit only.
function wipLimits(repo, wipOverride) {
  const { wip } = readConfig(repo);
  const n = wipOverride === undefined || wipOverride === null || wipOverride === "" ? NaN : Number(wipOverride);
  return Number.isInteger(n) && n >= 0 ? { ...wip, building: n } : wip;
}

// --- Areas (.kondo/areas.md) -----------------------------------------------------------------------
// One line per area, then a Log of why areas were created or retired:
//   - reading | Reading | How people read chapters | teal | circle
//   - billing | Billing | Plans and payments | amber | square | retired
//   ## Log
//   - 2026-12-12: new reading — three items about reading did not fit anywhere

export const AREA_COLORS = ["teal", "amber", "violet", "rose", "sky", "lime", "orange", "slate"];
export const AREA_SHAPES = ["circle", "square", "triangle", "diamond", "hexagon", "star"];
export const AREA_IDLE_DAYS = 30;
const AREA_LINE_RE = /^\s*[-*]\s+(.+)$/;
const AREA_LOG_RE = /^\s*[-*]\s+(\d{4}-\d{2}-\d{2}):\s+(new|retire)\s+([a-z0-9][a-z0-9-]*)((?:\s+by=\S+\s+via=\S+(?:\s+"(?:[^"\\]|\\.)*")?)?)(?:\s+—\s+(.*))?$/;

export function readAreas(repo) {
  const p = kondoPaths(repo);
  const out = { areas: [], log: [], file: toPosixPath(path.relative(p.repo, p.areas)), exists: fs.existsSync(p.areas) };
  if (!out.exists) return out;
  let inLog = false;
  for (const line of fs.readFileSync(p.areas, "utf8").replace(/\r\n/g, "\n").split("\n")) {
    if (/^##\s+/.test(line)) {
      inLog = /^##\s+log\s*$/i.test(line);
      continue;
    }
    if (inLog) {
      const m = line.match(AREA_LOG_RE);
      if (m) out.log.push({ date: m[1], action: m[2], slug: m[3], by: (m[4] || "").trim(), why: (m[5] || "").trim() });
      continue;
    }
    const m = line.match(AREA_LINE_RE);
    if (!m) continue;
    const parts = m[1].split("|").map((s) => s.trim());
    if (parts.length < 5 || !SLUG_RE.test(parts[0])) continue;
    out.areas.push({
      slug: parts[0],
      name: parts[1],
      purpose: parts[2],
      color: parts[3],
      shape: parts[4],
      retired: parts.slice(5).some((s) => s.toLowerCase() === "retired"),
    });
  }
  for (const area of out.areas) {
    area.created_at = out.log.filter((e) => e.slug === area.slug && e.action === "new").map((e) => e.date).at(-1) || "";
  }
  return out;
}

function writeAreas(repo, { areas, log }) {
  const p = ensureInitialized(repo);
  const lines = [
    "# Areas",
    "",
    "One line per area: slug | name | purpose | color | shape (| retired). Written by `kondo area`.",
    "",
    ...areas.map((a) => `- ${[a.slug, a.name, a.purpose, a.color, a.shape, ...(a.retired ? ["retired"] : [])].join(" | ")}`),
    "",
    "## Log",
    ...log.map((e) => `- ${e.date}: ${e.action} ${e.slug}${e.by ? ` ${e.by}` : ""}${e.why ? ` — ${e.why}` : ""}`),
  ];
  writeFileAtomic(p.areas, `${lines.join("\n")}\n`);
}

function areaField(value, label, max) {
  const clean = oneLine(value);
  if (!clean) throw new Error(`Missing ${label}.`);
  if (clean.includes("|")) throw new Error(`The ${label} cannot contain "|".`);
  if (clean.length > max) throw new Error(`The ${label} has ${clean.length} characters (limit ${max}).`);
  return clean;
}

// The least used color and shape whose pair is still free (deterministic).
function pickAreaLook(active, { color = "", shape = "" } = {}) {
  const taken = new Set(active.map((a) => `${a.color}/${a.shape}`));
  const uses = (key, val) => active.filter((a) => a[key] === val).length;
  let best = null;
  for (const s of shape ? [shape] : AREA_SHAPES) {
    for (const c of color ? [color] : AREA_COLORS) {
      if (taken.has(`${c}/${s}`)) continue;
      const score = uses("color", c) + uses("shape", s);
      if (!best || score < best.score) best = { color: c, shape: s, score };
    }
  }
  return best;
}

// Areas are proposed by the agent and confirmed by the user (board, or --user-said from the chat).
function createAreaImpl(repo, { slug, name, purpose, color = "", shape = "", why = "", userSaid, source = "cli", now = new Date() }) {
  assertSlug(slug, "area slug");
  ensureInitialized(repo);
  const actor = resolveActor({ source, userSaid });
  if (actor.by !== "user") throw new Error(userOnlyMessage(`Creating area "${slug}"`));
  const cleanWhy = areaField(why, "--why (why no existing area fits)", 300);
  const cleanName = areaField(name, "--name", 60);
  const cleanPurpose = areaField(purpose, "--purpose (one sentence)", 200);
  const cleanColor = oneLine(color).toLowerCase();
  const cleanShape = oneLine(shape).toLowerCase();
  if (cleanColor && !AREA_COLORS.includes(cleanColor) && !/^#[0-9a-f]{6}$/.test(cleanColor)) {
    throw new Error(`Invalid --color "${color}". Use one of ${AREA_COLORS.join(", ")} or #rrggbb.`);
  }
  if (cleanShape) assertEnum(cleanShape, AREA_SHAPES, "--shape");
  const state = readAreas(repo);
  if (state.areas.some((a) => a.slug === slug)) throw new Error(`Area "${slug}" already exists.`);
  const active = state.areas.filter((a) => !a.retired);
  const look = pickAreaLook(active, { color: cleanColor, shape: cleanShape });
  if (!look) {
    const clash = active.find((a) => (!cleanColor || a.color === cleanColor) && (!cleanShape || a.shape === cleanShape));
    throw new Error(`Color and shape ${cleanColor || "*"}/${cleanShape || "*"} are already used${clash ? ` by area "${clash.slug}"` : ""}. Pick another --color or --shape.`);
  }
  const area = { slug, name: cleanName, purpose: cleanPurpose, color: look.color, shape: look.shape, retired: false };
  state.areas.push(area);
  state.log.push({ date: todayIso(now), action: "new", slug, by: attribution(actor).trim(), why: cleanWhy });
  writeAreas(repo, state);
  recordActivity(repo, { source, action: "area", item: "", summary: `Area ${slug} created — ${shortClip(cleanWhy, 60)}`, now });
  return { ok: true, area: { ...area, created_at: todayIso(now) }, file: state.file };
}

function retireAreaImpl(repo, { slug, why = "", userSaid, source = "cli", now = new Date() }) {
  assertSlug(slug, "area slug");
  const actor = resolveActor({ source, userSaid });
  if (actor.by !== "user") throw new Error(userOnlyMessage(`Retiring area "${slug}"`));
  const cleanWhy = areaField(why, "--why", 300);
  const state = readAreas(repo);
  const area = state.areas.find((a) => a.slug === slug);
  if (!area) throw new Error(`Area "${slug}" not found in ${state.file}.`);
  if (area.retired) throw new Error(`Area "${slug}" is already retired.`);
  const inUse = readItems(repo).filter((i) => i.area === slug && ACTIVE_STATUSES.includes(i.status));
  if (inUse.length) {
    throw new Error(`Area "${slug}" still has ${inUse.length} active item(s) (${inUse.map((i) => i.id).join(", ")}). Move them to another area first (set <id> --area <slug>).`);
  }
  area.retired = true;
  state.log.push({ date: todayIso(now), action: "retire", slug, by: attribution(actor).trim(), why: cleanWhy });
  writeAreas(repo, state);
  recordActivity(repo, { source, action: "area", item: "", summary: `Area ${slug} retired — ${shortClip(cleanWhy, 60)}`, now });
  return { ok: true, area, file: state.file };
}

// Items in idea..review count as active for areas (done and archived do not).
export const ACTIVE_STATUSES = ["idea", "shaping", "ready", "building", "review"];

export function listAreas(repo) {
  ensureInitialized(repo);
  const state = readAreas(repo);
  const items = readItems(repo);
  const activeItems = items.filter((i) => ACTIVE_STATUSES.includes(i.status));
  const known = new Set(state.areas.map((a) => a.slug));
  const areas = state.areas.map((a) => ({ ...a, activeItems: activeItems.filter((i) => i.area === a.slug).length }));
  return {
    ok: true,
    file: state.file,
    areas,
    unsorted: activeItems.filter((i) => !i.area || !known.has(i.area)).length,
    log: state.log,
  };
}

function assertUsableArea(repo, slug) {
  if (!slug) return "";
  assertSlug(slug, "area");
  const area = readAreas(repo).areas.find((a) => a.slug === slug);
  if (!area) throw new Error(`Unknown area "${slug}". Create it with: kondo area new ${slug} --name "..." --purpose "..." --why "..."`);
  if (area.retired) throw new Error(`Area "${slug}" is retired.`);
  return slug;
}

// --- Items: create and update ------------------------------------------------------------------

// Names of a card's own documents and folders: a card with one of them as its id would collide with
// them (cards/<id>/plan.md, refs/, merged/).
export const RESERVED_IDS = ["plan", "design", "refs", "merged"];

export function assertFreeId(id) {
  if (RESERVED_IDS.includes(id)) throw new Error(`"${id}" is reserved (a card's ${RESERVED_IDS.join(", ")} documents and folders): pick another id.`);
  return id;
}

function createItemImpl(
  repo,
  { id, title, summary, status = "idea", milestone = "", area = "", next = "", body = "", userSaid, source = "cli", now = new Date() }
) {
  assertSlug(id, "item id");
  assertFreeId(id);
  if (!title || typeof title !== "string" || !title.trim()) throw new Error("Missing required title.");
  if (!summary || typeof summary !== "string" || !summary.trim()) throw new Error("Missing required summary.");
  assertEnum(status, STATUSES, "status");
  if (!["idea", "shaping", "ready"].includes(status)) {
    throw new Error(`New items start as idea, shaping or ready. Move to "${status}" afterwards.`);
  }
  ensureInitialized(repo);
  const existing = locateCard(repo, id);
  if (existing) throw new Error(`Item "${id}" already exists (${toPosixPath(path.relative(path.resolve(repo), existing))}).`);
  const today = todayIso(now);
  const actor = resolveActor({ source, userSaid });
  const similar = similarCards(repo, { title, summary });
  const item = {
    id,
    title: title.trim(),
    summary: summary.trim(),
    status: "idea",
    rank: null,
    milestone: String(milestone || "").trim(),
    area: assertUsableArea(repo, String(area || "").trim()),
    delivery: "",
    next: oneLine(next),
    blocked: "",
    created_at: today,
    updated_at: today,
    extra: {},
    body: String(body || "").trim(),
  };
  if (status === "ready" && extractOpenQuestions(item.body).length) {
    throw new Error("An item with open questions cannot start as ready. Use shaping.");
  }
  // Decisions are the user's: a body that brings them needs the user's words, and each line is stamped.
  item.body = importBodyMemory(repo, item.body, { actor, today, id });
  stampDecisionSeqs(item);
  // The creation line: who created the card.
  item.body = logStatus(item.body, today, "new", "idea", "", actor);
  // Starting past idea walks the same gates as a move: acceptance (shaping), then ready's rules.
  const path_ = status === "idea" ? [] : status === "shaping" ? ["shaping"] : ["shaping", "ready"];
  for (const to of path_) {
    const view = { ...item, openQuestions: extractOpenQuestions(item.body), steps: [], notes: extractNotes(item.body) };
    const gate = evaluateTransition(repo, view, to, { actor, note: "on creation" });
    if (gate.problems.length) throw new Error(`Cannot create "${id}" as ${status}: ${gate.problems.join(" ")}`);
    item.body = logStatus(item.body, today, item.status, to, "on creation", actor);
    item.status = to;
  }
  if (item.status === "ready") item.rank = nextRank(repo);
  const rel = writeItemFile(repo, item);
  recordActivity(repo, { source, action: "new", item: id, summary: `Created "${shortClip(item.title, 60)}" (${status})`, now });
  return { ok: true, id, file: rel, item: readItem(repo, id), similar };
}

// Memory lines brought by a new item's body. Decisions are the user's: any typed [decision] line
// (wherever it is) or Decisions line needs --user-said; typed ones are stamped and moved into
// ## Decisions, untyped Decisions lines get the phase-1 stamp. Every ^id ends up unique in the ledger:
// the first use of an id that is free keeps it, any other gets a new one (pointers to an id that
// clashed with the ledger follow the rename).
// true for the lines of fenced code blocks (``` or ~~~), fences included: they are examples, not memory.
function fencedLines(lines) {
  let fence = null;
  return lines.map((line) => {
    const before = Boolean(fence);
    fence = fenceNext(fence, line);
    return before || Boolean(fence);
  });
}

// The memory line with its own id (the trailing ^id, before an optional " #sN", inside the strike for a
// replaced line) set to newId, rewritten by position with the parser's tokens; any ^id cited in the text
// and the "→ ^new" pointer stay.
function withOwnId(raw, newId) {
  const struck = raw.match(STRUCK_RE);
  if (struck) {
    const start = raw.indexOf(struck[1]);
    return `${raw.slice(0, start)}${withOwnId(struck[1], newId)}${raw.slice(start + struck[1].length)}`;
  }
  const end = raw.trimEnd().length;
  const seq = raw.slice(0, end).match(SEQ_TOKEN_RE);
  let coreEnd = seq ? seq.index : end;
  const arch = raw.slice(0, coreEnd).match(ARCH_TOKEN_RE);
  if (arch) coreEnd = arch.index;
  const id = raw.slice(0, coreEnd).match(/\s\^([a-z0-9]{4})$/);
  if (!id) return raw;
  const at = coreEnd - 4;
  return `${raw.slice(0, at)}${newId}${raw.slice(coreEnd)}`;
}

function importBodyMemory(repo, body, { actor, today, id }) {
  const split = splitSections(body);
  const memLine = (l) => {
    const m = l.match(/^(\s*[-*]\s+)(.+)$/);
    return m ? { prefix: m[1], raw: m[2].trim(), entry: parseMemoryLine(m[2]) } : null;
  };
  const isTypedDecision = (x) => Boolean(x && x.entry.typed && x.entry.type === "decision");
  const decisions = findSection(split, "decisions");
  const sources = [split.preamble, ...split.sections.map((sec) => sec.lines)];
  const masks = new Map(sources.map((lines) => [lines, fencedLines(lines)]));
  const hasTyped = sources.some((lines) => lines.some((l, i) => !masks.get(lines)[i] && isTypedDecision(memLine(l))));
  const untyped = (l, i) => !masks.get(decisions.lines)[i] && /^\s*[-*]\s+\S/.test(l) && !isTypedDecision(memLine(l));
  const hasUntyped = Boolean(decisions && decisions.lines.some(untyped));
  if ((hasTyped || hasUntyped) && actor.by !== "user") throw new Error(userOnlyMessage(`Creating "${id}" with recorded decisions`));

  const ledger = collectMemoryIds(repo);
  const taken = new Set(ledger);
  const renamed = new Map();
  const moved = [];
  let changed = false;
  for (const lines of sources) {
    const mask = masks.get(lines);
    for (let i = 0; i < lines.length; i += 1) {
      if (mask[i]) continue;
      const x = memLine(lines[i]);
      if (!x) continue;
      const { prefix, raw, entry } = x;
      const typedDecision = isTypedDecision(x);
      let memId = entry.id;
      if (memId && taken.has(memId)) {
        const fresh = newMemoryId(taken);
        if (ledger.has(memId) && !renamed.has(memId)) renamed.set(memId, fresh);
        memId = fresh;
      } else if (!memId && typedDecision && !entry.struck) {
        memId = newMemoryId(taken);
      }
      if (memId) taken.add(memId);
      let line = lines[i];
      if (typedDecision && !entry.struck) {
        line = `${prefix}${formatMemoryLine({ date: entry.date || today, type: "decision", text: entry.text, actor, id: memId, noDesignChange: entry.noDesignChange })}`;
      } else if (memId !== entry.id) {
        // The ^id may be followed by its seq (" #sN"), inside the strike or at the end.
        line = `${prefix}${withOwnId(raw, memId)}`;
      }
      if (line !== lines[i]) changed = true;
      if (typedDecision && lines !== decisions?.lines) {
        moved.push(line);
        lines.splice(i, 1);
        mask.splice(i, 1);
        i -= 1;
        changed = true;
      } else {
        lines[i] = line;
      }
    }
  }
  if (hasUntyped) {
    // The attribution goes before a trailing ^id, so the parser still reads the id.
    decisions.lines = decisions.lines.map((l, i) => {
      if (!untyped(l, i)) return l;
      const t = l.trimEnd().replace(SEQ_TOKEN_RE, "");
      const m = t.match(/^(.*?)(\s+\^[a-z0-9]{4})$/);
      return `${(m ? m[1] : t).replace(TRAILING_ATTRIBUTION_RE, "")} —${attribution(actor)}${m ? m[2] : ""}`;
    });
    changed = true;
  }
  if (moved.length) {
    const section = ensureSection(split, "decisions");
    while (section.lines.length && !section.lines.at(-1).trim()) section.lines.pop();
    section.lines.push(...moved);
  }
  if (renamed.size) {
    for (const lines of [split.preamble, ...split.sections.map((sec) => sec.lines)]) {
      lines.forEach((l, i) => {
        lines[i] = l.replace(/~~(\s+→\s+)\^([a-z0-9]{4})$/, (all, arrow, ptr) => (renamed.has(ptr) ? `~~${arrow}^${renamed.get(ptr)}` : all));
      });
    }
  }
  return changed || renamed.size ? joinSections(split) : body;
}

function updateItemFieldsImpl(
  repo,
  { id, title, summary, milestone, area, delivery, next, blocked, rank, hold, resumeWhen, release = false, userSaid, source = "cli", now = new Date() }
) {
  assertSlug(id, "item id");
  const item = readItem(repo, id);
  const changed = [];
  if (hold !== undefined || resumeWhen !== undefined || release) {
    const actor = resolveActor({ source, userSaid });
    if (actor.by !== "user") throw new Error(userOnlyMessage("Placing or releasing a hold"));
    if (!ACTIVE_STATUSES.includes(item.status) || item.mergedInto) throw new Error("Only active cards can be put on hold.");
    if (release && (hold !== undefined || resumeWhen !== undefined)) throw new Error("Use --release separately from --hold and --resume-when.");
    if (release && !item.hold) throw new Error("This card is not on hold.");
    const reason = hold === undefined ? item.hold : oneLine(hold);
    if (!reason) throw new Error("Give a reason with --hold or use --release to resume.");
    const when = resumeWhen === undefined ? item.resumeWhen : oneLine(resumeWhen);
    assertShort(reason, LIMITS.note, "Hold reason");
    assertShort(when, LIMITS.note, "Resume condition");
    item.hold = release ? "" : reason;
    item.resumeWhen = release ? "" : when;
    item.body = appendToSection(item.body, "log", `- ${todayIso(now)}: ${release ? "hold released" : "hold"}${attribution(actor)} — ${reason}${when ? "; resume when: " + when : ""}`);
    changed.push(release ? "released" : "hold");
  }
  const text = (val, label, { required = false } = {}) => {
    const clean = String(val).trim();
    if (required && !clean) throw new Error(`${label} cannot be empty.`);
    return clean;
  };
  if (title !== undefined) {
    item.title = text(title, "Title", { required: true });
    changed.push("title");
  }
  if (summary !== undefined) {
    item.summary = text(summary, "Summary", { required: true });
    changed.push("summary");
  }
  if (milestone !== undefined) {
    item.milestone = text(milestone);
    changed.push("milestone");
  }
  if (area !== undefined) {
    item.area = assertUsableArea(repo, text(area));
    changed.push("area");
  }
  // One line each, so free text can never open a Markdown section.
  if (next !== undefined) {
    item.next = oneLine(next);
    item.extra = { ...(item.extra || {}), next_at: (now instanceof Date ? now : new Date(now)).toISOString() };
    changed.push("next");
  }
  if (blocked !== undefined) {
    item.blocked = oneLine(blocked);
    changed.push("blocked");
  }
  if (delivery !== undefined) {
    const val = normalizeDeliveryRef(text(delivery));
    if (val === NO_DELIVERY) throw new Error(`"${NO_DELIVERY}" is recorded by move <id> review --no-ref --note "..."; it cannot be set by hand.`);
    const problem = val ? deliveryProblem(repo, val) : "";
    if (problem) throw new Error(problem);
    if (val === "checkout") throw new Error("Record a checkout when delivering with move <id> review --ref checkout.");
    if (item.delivery === "checkout" && ["review", "done"].includes(item.status)) {
      const sha = extractCommitSha(val);
      let atCommit = "";
      try { atCommit = sha ? cardCheckoutHash(repo, item.checkoutPaths, sha) : ""; } catch { atCommit = ""; }
      if (!sha || atCommit !== item.checkoutHash) {
        throw new Error("Use a commit whose changed files match the reviewed checkout, or return to building and verify again.");
      }
      item.body = appendToSection(item.body, "log", `- ${todayIso(now)}: checkout recorded as ${val}`);
      item.checkoutHash = "";
      item.checkoutPaths = null;
    }
    if (item.status === "review") {
      let deliveredTree = "";
      try {
        const del = readDod(repo, id).delivered;
        deliveredTree = del && !del.noProject ? (del.tree || "") : "";
      } catch {
        deliveredTree = "";
      }
      if (deliveredTree) {
        const nextMark = deliveryMark(repo, val);
        if (!val || !sameTree(nextMark.tree, deliveredTree)) {
          throw new Error(`Cannot change delivery of "${id}" in review to "${val || "(empty)"}": its tree does not match the delivered Definition of done tree. Return to building and verify again.`);
        }
      }
    }
    item.delivery = val;
    changed.push("delivery");
  }
  if (rank !== undefined) {
    const num = rank === "" || rank === null ? null : Number(rank);
    if (num !== null && !Number.isFinite(num)) throw new Error(`Invalid rank: ${rank}`);
    item.rank = num;
    changed.push("rank");
  }
  if (changed.length === 0) throw new Error("No fields provided to update.");
  item.updated_at = todayIso(now);
  const rel = writeItemFile(repo, item);
  recordActivity(repo, { source, action: "set", item: id, summary: `Updated ${changed.join(", ")}`, now });
  return { ok: true, id, changed, file: rel, item: readItem(repo, id) };
}

function pickCheckbox(list, query, label, id) {
  if (list.length === 0) throw new Error(`Item "${id}" has no ${label}.`);
  if (query === undefined || query === null || query === "") {
    if (list.length === 1) return list[0];
    throw new Error(`Item "${id}" has ${list.length} ${label}; pass a 1-based index or a substring.`);
  }
  if (/^\d+$/.test(String(query).trim())) {
    const idx = Number(query) - 1;
    if (idx < 0 || idx >= list.length) throw new Error(`Index ${query} out of range (1..${list.length}).`);
    return list[idx];
  }
  const needle = String(query).toLowerCase();
  const matches = list.filter((c) => c.text.toLowerCase().includes(needle));
  if (matches.length === 0) throw new Error(`Nothing in the ${label} of "${id}" matches "${query}".`);
  if (matches.length > 1) throw new Error(`More than one entry matches "${query}"; be more specific.`);
  return matches[0];
}

export const MAX_OPTIONS = 6;

function addOpenQuestionImpl(repo, { id, question, options = [], source = "cli", now = new Date() }) {
  const text = oneLine(question);
  if (!text) throw new Error("Missing question text.");
  assertShort(text, LIMITS.question, "The question");
  if (QUESTION_OPTIONS_RE.test(` ${text}`)) throw new Error('The question cannot contain "— options:"; pass the answers with --option.');
  const list = (Array.isArray(options) ? options : [options]).map(oneLine).filter(Boolean);
  if (list.length > MAX_OPTIONS) throw new Error(`At most ${MAX_OPTIONS} suggested answers (got ${list.length}).`);
  for (const opt of list) {
    if (opt.includes("|")) throw new Error(`A suggested answer cannot contain "|": ${opt}`);
    assertShort(opt, LIMITS.option, "A suggested answer");
  }
  const item = readItem(repo, id);
  if (item.status === "ready") throw new Error(`"${id}" is ready; move it back to shaping before adding a question.`);
  const questionId = newMemoryId(collectMemoryIds(repo));
  item.body = appendToSection(item.body, "open-questions", `- [ ] ${questionLine(text, list, questionId)}`);
  item.updated_at = todayIso(now);
  writeItemFile(repo, item);
  recordActivity(repo, { source, action: "ask", item: id, summary: `Open question: ${shortClip(question, 70)}`, now });
  const after = readItem(repo, id);
  return { ok: true, id, openQuestions: after.openQuestions, questions: after.questions };
}

// Close the original checkbox and link the decision to it by id.
function answerOpenQuestionImpl(
  repo,
  { id, question = "", decision = "", moveTo = "", note = "", expectedText = "", noDesignChange = "", why = "", sourceRef, userSaid, arch = false, source = "cli", now = new Date() }
) {
  assertSlug(id, "item id");
  if (!decision || !decision.trim()) throw new Error("Missing required decision text.");
  assertShort(decision, LIMITS.decision, "The decision");
  const reason = assertShort(oneLine(why), LIMITS.decisionWhy, "The --why justification");
  const actor = resolveDecisionActor(repo, { source, userSaid, sourceRef, card: id });
  if (actor.by !== "user") throw new Error(userOnlyMessage("Answering a product question"));
  if (actor.sourceRef && moveTo) throw new Error("Moving a card needs the user's own words for this step: pass --user-said instead of --source.");
  const item = readItem(repo, id);
  const split = splitSections(item.body);
  const section = findSection(split, "open-questions");
  const open = checkboxes(section).filter((c) => !c.done);
  // Matched by the question text only, never by its suggested answers.
  const choices = open.map((c) => ({ ...c, ...splitQuestion(c.text) }));
  const target = choices.find((c) => c.id && question === `^${c.id}`)
    || pickCheckbox(choices, question, "open questions", id);
  const asked = target.text;
  if (expectedText && asked !== expectedText) {
    const err = new Error("The question changed on disk since the page loaded. Reload and try again.");
    err.code = "CONFLICT";
    throw err;
  }
  const today = todayIso(now);
  const taken = collectMemoryIds(repo);
  const questionId = target.id || newMemoryId(taken);
  taken.add(questionId);
  const original = section.lines[target.lineIdx];
  section.lines[target.lineIdx] = original.replace(/^(\s*[-*]\s+)\[ \]/, "$1[x]") + (target.id ? "" : ` <!-- ^${questionId} -->`);
  let body = joinSections(split);
  const seq = nextSeq(item);
  const memoryId = newMemoryId(taken);
  const decisionLine = formatMemoryLine({ date: today, type: "decision", text: decision, actor, id: memoryId, seq, noDesignChange, why: reason, questionId, arch: Boolean(arch) });
  body = appendToSection(body, "decisions", `- ${decisionLine}`);
  body = logAnswer(body, today, asked, actor);
  const prev = item.status;
  if (moveTo) {
    assertEnum(moveTo, ["idea", "shaping", "ready", "archived"], "move target");
    if (moveTo === "ready" && extractOpenQuestions(body).length) {
      throw new Error("Other questions are still open; answer them before moving to ready.");
    }
    const view = { ...item, body, openQuestions: extractOpenQuestions(body), notes: extractNotes(body) };
    // A step back or archiving needs the reason given explicitly; a forward move may default it.
    const reason = oneLine(note) || (needsReason(prev, moveTo) ? "" : "after decision");
    const gate = evaluateTransition(repo, view, moveTo, { actor, note: reason });
    if (gate.problems.length) throw new Error(`Cannot move "${id}" from ${prev} to ${moveTo}: ${gate.problems.join(" ")}`);
    item.status = moveTo;
    if (moveTo === "ready" && item.rank === null) item.rank = nextRank(repo);
    if (moveTo === "shaping" || moveTo === "idea") item.rank = null;
    body = logStatus(body, today, prev, moveTo, reason, actor);
  }
  item.body = body;
  item.updated_at = today;
  const rel = writeItemFile(repo, item);
  recordActivity(repo, {
    source,
    action: "answer",
    item: id,
    summary: `Answered "${shortClip(asked, 55)}" -> "${shortClip(decision, 75)}"${moveTo ? ` (${prev} -> ${moveTo})` : ""}`,
    now,
  });
  return { ok: true, id, memoryId, questionId, answered: asked, decision: decision.trim(), by: actor.by, via: actor.via, remainingOpenQuestions: readItem(repo, id).openQuestions.length, status: item.status, file: rel };
}

// A note is a memory line of type info (or the --type given).
function addNoteImpl(repo, { id, note, type = "info", replaces = "", userSaid, source = "cli", now = new Date() }) {
  assertSlug(id, "item id");
  if (!oneLine(note)) throw new Error("Missing note text.");
  const res = captureMemory(repo, { id, type, text: note, replaces, userSaid, source, now, action: "note" });
  return { ...res, notes: readItem(repo, id).notes };
}

// --- Memory lines ------------------------------------------------------------------------------
// What is durable in a conversation becomes one line in the card (Decisions or Notes) or, without a
// card, in .kondo/inbox.md:
//   - 2026-12-11: [decision] Free reading without an account. (user, chat "ok, sem conta") ^m3fa
//   - 2026-12-11: [watch] Test old numeric links on mobile. (agent, cli) ^m8ac
//   - ~~2026-12-11: [watch] Test old numeric links on mobile. (agent, cli) ^m8ac~~ → ^m9f1
// Untyped lines stay valid: in Decisions they are decisions, in Notes (and the inbox) info.
//
// The card's sequence. Every line that may change the Design (a decision written in the card, a content
// merge note) takes the next number of the card's `seq` (card frontmatter) and carries it at the end:
//   - 2026-12-11: [decision] Free reading without an account. (user, chat "ok") ^m3fa #s4
// A decision that does not change the Design says so in its text, and does not outdate it:
//   - 2026-12-11: [decision] Button label "Read". — no design change: wording only (user, chat "ok") ^m3fb #s5
// design.md keeps `design_seq` and plan.md `plan_seq`: the Design is outdated when a line has a seq above
// design_seq (no-design-change lines aside); the Plan when plan_seq < design_seq.

export const MEMORY_TYPES = ["decision", "discussion", "watch", "info"];
const MEMORY_ID_RE = /\^([a-z0-9]{4})(?![a-z0-9])/g;
const STRUCK_RE = /^~~(.+)~~\s+→\s+\^([a-z0-9]{4})$/;
// The attribution is only the last "(user|agent, where)" right before the optional ^id; "where" holds
// no parentheses outside a quoted citation, so parentheses in the text stay text.
const MEMORY_RE = /^(\d{4}-\d{2}-\d{2}):\s+(?:\[([a-z]+)\]\s+)?(.*?)(?:\s+\((user|agent),\s*((?:[^()"]|"(?:[^"\\]|\\.)*")*)\))?(?:\s+\^([a-z0-9]{4}))?$/;
// Phase-1 attribution at the end of a decision: " — by=user via=chat "quote"".
const LEGACY_BY_RE = /\s+—\s+by=(user|agent)\s+via=(chat|board|cli)(?:\s+("(?:[^"\\]|\\.)*"))?$/;
const SEQ_TOKEN_RE = /\s+#s(\d+)$/;
// A decision that changes the architecture (capture/answer --arch): " #arch" after the ^id, before " #sN".
const ARCH_TOKEN_RE = /\s+#arch$/;
const NO_DESIGN_CHANGE_RE = /\s+—\s+no design change:\s*(.+)$/;

function memoryAttribution(actor) {
  return `(${actor.by}, ${actor.via}${actor.quote ? ` ${JSON.stringify(actor.quote)}` : ""})`;
}

function unquote(raw) {
  try {
    return JSON.parse(raw);
  } catch {
    return raw.slice(1, -1);
  }
}

export function formatMemoryLine({ date, type, text, actor, id, seq = 0, noDesignChange = "", why = "", questionId = "", arch = false }) {
  const clean = oneLine(text);
  const punct = /[.!?…:;]$/.test(clean) ? "" : "."; // also after ")", so the text never ends like an attribution
  const reason = oneLine(noDesignChange);
  const ndc = reason ? ` — no design change: ${reason}${/[.!?…:;]$/.test(reason) ? "" : "."}` : "";
  const justification = why ? ` — why: ${JSON.stringify(why)}` : "";
  const evidence = actor.sourceRef ? ` — source: ^${actor.sourceRef}` : "";
  const question = questionId ? ` — q: ^${questionId}` : "";
  return `${date}: [${type}] ${clean}${punct}${ndc}${justification}${evidence}${question} ${memoryAttribution(actor)} ^${id}${arch ? " #arch" : ""}${seq ? ` #s${seq}` : ""}`;
}

// The line with its seq token set to n (replacing one it had).
function withSeq(raw, n) {
  return `${String(raw).trimEnd().replace(SEQ_TOKEN_RE, "")} #s${n}`;
}

// Parses the text of one bullet (without "- "). fallbackType is the type of an untyped line.
export function parseMemoryLine(raw, fallbackType = "info") {
  const line = String(raw || "").trim();
  const struck = line.match(STRUCK_RE);
  if (struck) return { ...parseMemoryLine(struck[1], fallbackType), struck: true, replacedBy: struck[2], raw: line };
  const seqMatch = line.match(SEQ_TOKEN_RE);
  let core = seqMatch ? line.slice(0, seqMatch.index) : line;
  const archMatch = core.match(ARCH_TOKEN_RE);
  if (archMatch) core = core.slice(0, archMatch.index);
  const entry = { date: "", type: fallbackType, typed: false, text: core, by: "", via: "", quote: "", id: "", seq: seqMatch ? Number(seqMatch[1]) : 0, noDesignChange: "", struck: false, replacedBy: "", raw: line };
  if (archMatch) entry.arch = true;
  const m = core.match(MEMORY_RE);
  if (!m) return entry;
  entry.date = m[1];
  if (m[2] && MEMORY_TYPES.includes(m[2])) {
    entry.type = m[2];
    entry.typed = true;
    entry.text = m[3];
  } else {
    entry.text = m[2] ? `[${m[2]}] ${m[3]}` : m[3];
  }
  if (m[4]) {
    entry.by = m[4];
    const where = m[5].match(/^(\S+)(?:\s+("(?:[^"\\]|\\.)*"))?$/);
    entry.via = where ? where[1] : m[5];
    entry.quote = where && where[2] ? unquote(where[2]) : "";
  }
  entry.id = m[6] || "";
  const legacy = !m[4] && entry.text.match(LEGACY_BY_RE);
  if (legacy) {
    entry.by = legacy[1];
    entry.via = legacy[2];
    entry.quote = legacy[3] ? unquote(legacy[3]) : "";
    entry.text = entry.text.slice(0, legacy.index);
  }
  // Parse the optional fields from the end so their delimiters inside a quoted justification are literal.
  if (entry.typed && entry.type === "decision" && m[4] && entry.id) {
    const fields = [
      ["questionId", / — q: \^([a-z0-9]{4})$/],
      ["sourceRef", / — source: \^([a-z0-9]{4})$/],
      ["why", / — why: ("(?:[^"\\]|\\.)*")$/],
    ];
    for (const [key, pattern] of fields) {
      const field = entry.text.match(pattern);
      if (!field) continue;
      entry[key] = key === "why" ? unquote(field[1]) : field[1];
      entry.text = entry.text.slice(0, field.index);
    }
  }
  const ndc = entry.text.match(NO_DESIGN_CHANGE_RE);
  if (ndc) {
    entry.noDesignChange = ndc[1].replace(/\.$/, "").trim();
    entry.text = entry.text.slice(0, ndc.index);
  }
  return entry;
}

function sectionMemory(section, key) {
  if (!section) return [];
  const fallback = key === "decisions" ? "decision" : "info";
  const fenced = fencedLines(section.lines);
  return section.lines
    .map((l, i) => (fenced[i] ? undefined : l.match(/^\s*[-*]\s+(.+)$/)?.[1]))
    .filter(Boolean)
    .map((t) => ({ ...parseMemoryLine(t, fallback), section: key }));
}

// Every memory line of an item, in file order (Decisions first, then Notes).
export function extractMemory(body) {
  const split = splitSections(body);
  const memory = [...sectionMemory(findSection(split, "decisions"), "decisions"), ...sectionMemory(findSection(split, "notes"), "notes")];
  if (!memory.some((e) => e.questionId)) return memory;
  const questions = new Map(checkboxes(findSection(split, "open-questions"))
    .filter((c) => c.done)
    .map((c) => splitQuestion(c.text))
    .filter((q) => q.id)
    .map((q) => [q.id, q.text]));
  return memory.map((e) => questions.has(e.questionId) ? { ...e, question: questions.get(e.questionId) } : e);
}

// --- The inbox (.kondo/inbox.md) ----------------------------------------------------------------

const INBOX_HEADER = ["# Inbox", "", "Memory lines without a card yet. Written by `kondo capture`; file one with `kondo inbox file ^id --item <id>`.", ""];

function inboxPath(repo) {
  return kondoPaths(repo).inbox;
}

function readInboxLines(repo) {
  const file = inboxPath(repo);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n") : [...INBOX_HEADER];
}

function writeInboxLines(repo, lines) {
  writeFileAtomic(inboxPath(repo), `${lines.join("\n").replace(/\n+$/, "")}\n`);
}

function inboxMemory(lines) {
  return lines
    .map((l) => l.match(/^\s*[-*]\s+(.+)$/)?.[1])
    .filter(Boolean)
    .map((t) => ({ ...parseMemoryLine(t, "info"), section: "inbox" }));
}

export function listInbox(repo, { all = false } = {}) {
  const p = ensureInitialized(repo);
  const entries = inboxMemory(readInboxLines(repo));
  return { ok: true, file: toPosixPath(path.relative(p.repo, inboxPath(repo))), entries: all ? entries : entries.filter((e) => !e.struck) };
}

// --- Short ids -----------------------------------------------------------------------------------

// Every ^id in the ledger (card files, merged ones included, and the inbox), so a new one is unique.
// Designs and Plans only cite ids; they never define one.
export function collectMemoryIds(repo) {
  const ids = new Set();
  const files = scanCards(repo).cards.map((c) => path.join(c.dir, `${c.id}.md`));
  if (fs.existsSync(inboxPath(repo))) files.push(inboxPath(repo));
  for (const file of files) {
    for (const m of fs.readFileSync(file, "utf8").matchAll(MEMORY_ID_RE)) ids.add(m[1]);
  }
  return ids;
}

export function randomMemoryId() {
  return Array.from(crypto.randomBytes(4), (b) => (b % 36).toString(36)).join("");
}

export function newMemoryId(taken, next = randomMemoryId) {
  for (let i = 0; i < 1000; i += 1) {
    const id = next();
    if (!taken.has(id)) return id;
  }
  throw new Error("Could not generate a unique memory id.");
}

// Where a ^id lives: an item id, "inbox", or "".
function memoryOwner(repo, ref) {
  if (inboxMemory(readInboxLines(repo)).some((e) => e.id === ref)) return "inbox";
  return readItems(repo, { merged: true }).find((i) => i.memory.some((e) => e.id === ref))?.id || "";
}

function cleanRef(ref) {
  const id = String(ref || "").trim().replace(/^\^/, "");
  if (!/^[a-z0-9]{4}$/.test(id)) throw new Error(`Invalid memory id "${ref}". Use the ^xxxx shown at the end of the line.`);
  return id;
}

// Only a line carrying the user's actual words can be a source. References never chain.
export function memoryQuotes(entries) {
  return new Map(entries.filter((e) => e.id && e.by === "user" && e.quote && !e.sourceRef).map((e) => [e.id, e.quote]));
}

// --source: the user's words already recorded on this card or in the inbox, on a line that still holds
// (not struck). Words from another card or a retracted line never lend authority.
function resolveDecisionActor(repo, { source, userSaid, sourceRef, card = "" }) {
  if (sourceRef === undefined) return resolveActor({ source, userSaid });
  if (userSaid !== undefined) throw new Error("Use either --source or --user-said.");
  const ref = cleanRef(sourceRef);
  // The inbox holds words not filed yet, which can back decisions on several cards.
  const own = [...inboxMemory(readInboxLines(repo)), ...(card ? readItem(repo, card).memory : [])];
  if (!memoryQuotes(own.filter((e) => !e.struck)).has(ref)) {
    throw new Error(`Source ^${ref} must be a live line ${card ? `of "${card}" or of the inbox` : "of the inbox"} carrying the user's own words.`);
  }
  return { by: "user", via: "chat", quote: "", sourceRef: ref };
}

// Strikes the line with ^ref in place and points it to the new one. Returns the old entry, or null.
function strikeInLines(lines, ref, newId, fallbackType) {
  for (let i = 0; i < lines.length; i += 1) {
    const m = lines[i].match(/^(\s*[-*]\s+)(.+)$/);
    if (!m) continue;
    const entry = parseMemoryLine(m[2], fallbackType);
    if (entry.id !== ref) continue;
    if (entry.struck) throw new Error(`^${ref} was already replaced by ^${entry.replacedBy}.`);
    lines[i] = `${m[1]}~~${m[2].trim()}~~ → ^${newId}`;
    return entry;
  }
  return null;
}

// capture: one memory line in a card (or the inbox without a card). A decision is the user's: from
// the CLI without --user-said it is stored as a discussion, with a warning.
function captureMemoryImpl(repo, { id = "", type = "info", text, replaces = "", noDesignChange = "", why = "", sourceRef, userSaid, arch = false, source = "cli", now = new Date(), action = "capture" }) {
  assertEnum(type, MEMORY_TYPES, "--type");
  const clean = oneLine(text);
  if (!clean) throw new Error("Missing the text to capture.");
  const ndc = oneLine(noDesignChange);
  if (ndc && type !== "decision") throw new Error("--no-design-change is for a decision (--type decision).");
  if (ndc) assertShort(ndc, LIMITS.option, "The --no-design-change reason");
  if ((why || sourceRef !== undefined) && type !== "decision") throw new Error("--why and --source are for --type decision.");
  if (arch && type !== "decision") throw new Error("--arch marks a decision that changes the architecture: use it with --type decision.");
  const reason = assertShort(oneLine(why), LIMITS.decisionWhy, "The --why justification");
  const actor = resolveDecisionActor(repo, { source, userSaid, sourceRef, card: id });
  const warnings = [];
  let stored = type;
  if (type === "decision" && actor.by !== "user") {
    stored = "discussion";
    warnings.push('Stored as discussion: a decision is the user\'s. If the user said it, capture again with --user-said "..." (and --replaces this line).');
    if (reason) warnings.push("The --why was not kept: it belongs to a decision; pass it again when you capture the decision.");
    if (arch) warnings.push("The --arch mark was not kept: it belongs to a decision; pass it again when you capture the decision.");
  }
  // The limit of the type actually stored.
  assertShort(clean, stored === "decision" ? LIMITS.decision : LIMITS.note, stored === "decision" ? "The decision" : "The note");
  const today = todayIso(now);
  const memId = newMemoryId(collectMemoryIds(repo));
  // A decision written in a card takes the card's next seq; in the inbox it has none until it is filed.
  const card = id ? readItem(repo, id) : null;
  const seq = card && stored === "decision" ? cardSeq(card) + 1 : 0;
  const ref = replaces ? cleanRef(replaces) : "";
  // A decision that rewords an answer keeps the link to the question it answers.
  const prior = ref && card && stored === "decision" ? card.memory.find((e) => e.id === ref && e.type === "decision") : null;
  const line = `- ${formatMemoryLine({ date: today, type: stored, text: clean, actor, id: memId, seq, noDesignChange: stored === "decision" ? ndc : "", why: stored === "decision" ? reason : "", questionId: prior?.questionId || "", arch: Boolean(arch) && stored === "decision" })}`;
  const strike = (lines, fallback) => {
    const old = strikeInLines(lines, ref, memId, fallback);
    if (old && old.type === "decision" && actor.by !== "user") throw new Error(userOnlyMessage(`Replacing decision ^${ref}`));
    // Rewording cannot hide a pending design change: a decision that still outdates the Design is not
    // replaced by a no-design-change one.
    if (old && ndc && id && old.type === "decision" && !old.noDesignChange) {
      const design = readDesign(repo, id);
      if (design.exists && old.seq > design.seq) {
        throw new Error(`^${ref} still outdates the Design of "${id}" (#s${old.seq} > design_seq ${design.seq}): update the Design first (kondo shape ${id} --text "..." or --mark --note "..."), or replace it without --no-design-change.`);
      }
    }
    return old;
  };
  const notFound = () => {
    const owner = memoryOwner(repo, ref);
    return new Error(owner ? `^${ref} is in ${owner === "inbox" ? "the inbox" : `"${owner}"`}; capture the replacement there.` : `^${ref} not found.`);
  };

  if (!id) {
    ensureInitialized(repo);
    const lines = readInboxLines(repo);
    if (ref && !strike(lines, "info")) throw notFound();
    while (lines.length && !lines.at(-1).trim()) lines.pop();
    lines.push(line);
    writeInboxLines(repo, lines);
    recordActivity(repo, { source, action, item: "", summary: `Inbox [${stored}] ${shortClip(clean, 70)}`, now });
    return { ok: true, id: "", inbox: true, memoryId: memId, type: stored, replaced: ref || null, warnings, line: line.slice(2) };
  }

  const item = card;
  if (seq) item.seq = seq;
  let body = item.body;
  if (ref) {
    const split = splitSections(body);
    const old = ["decisions", "notes"].map((key) => findSection(split, key)).some((sec, i) => sec && strike(sec.lines, i === 0 ? "decision" : "info"));
    if (!old) throw notFound();
    body = joinSections(split);
  }
  item.body = appendToSection(body, stored === "decision" ? "decisions" : "notes", line);
  item.updated_at = today;
  writeItemFile(repo, item);
  recordActivity(repo, { source, action, item: id, summary: `[${stored}] ${shortClip(clean, 80)}`, now });
  return { ok: true, id, inbox: false, memoryId: memId, type: stored, seq: seq || null, replaced: ref || null, warnings, line: line.slice(2) };
}

// Moves an inbox line to a card, keeping its date and id.
function fileInboxLineImpl(repo, { ref, item: itemId, source = "cli", now = new Date() }) {
  const memId = cleanRef(ref);
  assertSlug(itemId, "item id");
  const item = readItem(repo, itemId);
  const lines = readInboxLines(repo);
  const idx = lines.findIndex((l) => {
    const t = l.match(/^\s*[-*]\s+(.+)$/)?.[1];
    return t && parseMemoryLine(t).id === memId;
  });
  if (idx < 0) throw new Error(`^${memId} is not in the inbox.`);
  const raw = lines[idx].match(/^\s*[-*]\s+(.+)$/)[1].trim();
  const entry = parseMemoryLine(raw, "info");
  if (entry.struck) throw new Error(`^${memId} was replaced by ^${entry.replacedBy}; file that one.`);
  // A decision filed into a card takes the card's next seq (it may change the Design).
  const filed = entry.type === "decision" ? withSeq(raw, nextSeq(item)) : raw;
  item.body = appendToSection(item.body, entry.type === "decision" ? "decisions" : "notes", `- ${filed}`);
  item.updated_at = todayIso(now);
  writeItemFile(repo, item);
  lines.splice(idx, 1);
  writeInboxLines(repo, lines);
  recordActivity(repo, { source, action: "inbox", item: itemId, summary: `Filed ^${memId} from the inbox`, now });
  return { ok: true, id: itemId, memoryId: memId, type: entry.type, line: filed };
}

// --- recall --------------------------------------------------------------------------------------

export function normalizeText(text) {
  return String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

function searchTerms(query) {
  return [...new Set(normalizeText(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
}

// A light stemmer for Portuguese and English (on normalized text, accents gone): strips common endings
// again and again while 3 letters remain, so "filtros", "filtrar" and "filtro" meet at "filtr", and
// "notificações" and "notificação" at "notific".
const STEM_SUFFIXES = ["cao", "ing", "ed", "es", "s", "ar", "er", "ir", "a", "o"];
const STEM_MIN = 4; // a stem never goes below 4 letters: "como", "para", "parar" stay apart
export function stemWord(word) {
  // Plurals in -ões/-ães meet the singular first: "ações" -> "acao", "decisões" -> "decisao".
  let w = normalizeText(word).replace(/coes$/, "cao").replace(/[oa]es$/, "ao");
  for (let changed = true; changed; ) {
    changed = false;
    for (const suf of STEM_SUFFIXES) {
      if (w.endsWith(suf) && w.length - suf.length >= STEM_MIN) {
        w = w.slice(0, -suf.length);
        changed = true;
        break;
      }
    }
  }
  return w;
}

// Very common words: dropped from a query (unless it has nothing else), they would match every line.
const RECALL_STOP = new Set(("a o e as os de do da dos das em no na nos nas um uma uns umas por pelo pela para com que se ou ao aos " +
  "como mais mas sem sobre entre quando onde isso esse essa este esta ser ter foi tem seu sua nao sim ja muito " +
  "the of to in on for and or is an by with as at be it this that from how").split(" "));
let recallStopStems = null;
const isRecallStop = (t) => RECALL_STOP.has(t) || (recallStopStems ||= new Set([...RECALL_STOP].map(stemWord))).has(stemWord(t));

function recallTerms(query) {
  const terms = searchTerms(query);
  const meaningful = terms.filter((t) => !isRecallStop(t));
  return meaningful.length ? meaningful : terms;
}

// How many terms a text has: as a substring (as before), or a word with the same stem (inflections).
const hits = (terms, text) => {
  const norm = normalizeText(text);
  let stems = null;
  return terms.filter((t) => {
    if (norm.includes(t)) return true;
    stems ||= new Set(norm.split(/[^\p{L}\p{N}]+/u).filter(Boolean).map(stemWord));
    return t.length >= STEM_MIN && stems.has(stemWord(t));
  }).length;
};

export function matchingAnswer(item) {
  if (!item.next) return null;
  const fold = (s) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const next = fold(item.next);
  return item.memory.findLast((m) => {
    if (m.struck || m.type !== "decision") return false;
    const arrow = m.text.indexOf(" -> ");
    const question = m.question || (!m.questionId && arrow > 0 ? m.text.slice(0, arrow) : "");
    if (!question) return false;
    const q = fold(question);
    return q === next || (q.length >= 8 && (` ${next} `).includes(` ${q} `));
  })?.id || null;
}

function lastPlanOrStepWriteIso(repo, item, plan, activity) {
  const dates = [];
  // Day-only stamps count from the start of that day: a next set later the same day is newer, and the
  // writes of that day are seen at their exact time in the activity log below.
  if (plan.updated) dates.push(`${plan.updated}T00:00:00.000Z`);
  const stepsAt = String(item.extra?.steps_at || "");
  if (/^\d{4}-\d{2}-\d{2}$/.test(stepsAt)) dates.push(`${stepsAt}T00:00:00.000Z`);
  for (const e of activity) {
    if (e.item !== item.id || !["step", "test", "plan"].includes(e.action)) continue;
    if (e.ts) dates.push(e.ts);
  }
  dates.sort();
  return dates.at(-1) || "";
}

/** Building card whose next predates Plan/step activity or echoes an answered question. */
export function staleNextIssue(repo, item, docs, activity = readAllActivity(repo)) {
  if (item.status !== "building" || !item.next || item.hold) return null;
  const answered = matchingAnswer(item);
  const plan = readPlan(repo, item.id);
  const lastWrite = lastPlanOrStepWriteIso(repo, item, plan, activity);
  const nextAt = String(item.extra?.next_at || "");
  let stale = false;
  if (answered) stale = true;
  else if (nextAt && lastWrite && nextAt < lastWrite) stale = true;
  if (!stale) return null;
  return { answered, nextAt, lastWrite };
}

export function heldCardsMatching(repo, subjectText, { exclude = "" } = {}) {
  const terms = recallTerms(subjectText);
  if (!terms.length) return [];
  return readItems(repo).filter((i) => i.hold && i.id !== exclude && hits(terms, `${i.title} ${i.hold} ${i.resumeWhen}`) > 0)
    .map((i) => ({ id: i.id, title: i.title, hold: i.hold, resumeWhen: i.resumeWhen }));
}

// Searches memory lines in every card (done, archived and merged too) and the inbox; with cards, also titles
// and summaries. A line matches when it has any term (common words left out), inflections tolerated.
// Lines with more terms come first; cards rank by the terms of their matching lines plus a heavier weight
// for terms in the title; lines with the same count inside a card are newest first.
export function recallMemory(repo, { query, type = "", cards = false, all = false, source = false } = {}) {
  ensureInitialized(repo);
  const items = readItems(repo, { merged: true });
  const inbox = inboxMemory(readInboxLines(repo));
  const exact = source || /^\^[a-z0-9]{4}$/.test(String(query).trim()) ? cleanRef(query) : "";
  const terms = recallTerms(query);
  let sourceId = "";
  if (source) {
    const entries = [...inbox, ...items.flatMap((i) => i.memory)];
    const match = entries.find((e) => e.id === exact);
    if (!match) throw new Error(`^${exact} not found.`);
    sourceId = match.sourceRef || match.id;
  }
  if (!terms.length) throw new Error('Pass a subject to search, e.g. kondo recall "login".');
  if (type) assertEnum(type, MEMORY_TYPES, "--type");
  const keep = (e) => e.hits > 0 && (source || ((all || !e.struck) && (!type || e.type === type)));
  // More terms first; then newest; on the same day, the later line in the file is the newer one.
  const newest = (a, b) => b.hits - a.hits || b.date.localeCompare(a.date) || b.pos - a.pos;
  const scoreLine = (e) => {
    if (source) return e.id === sourceId ? 2 : Number(e.sourceRef === sourceId && e.type === "decision");
    if (exact) return Number(e.id === exact);
    return hits(terms, [e.question, e.text, e.why].filter(Boolean).join(" "));
  };
  const indexed = (list) => list.map((e, pos) => ({ ...e, pos, hits: scoreLine(e) }));
  const view = (e) => ({
    id: e.id, date: e.date, type: e.type, text: e.text, by: e.by, via: e.via, struck: e.struck, replacedBy: e.replacedBy,
    ...(e.question ? { question: e.question, questionId: e.questionId } : {}),
    ...(e.why ? { why: e.why } : {}),
    ...(e.sourceRef ? { sourceRef: e.sourceRef } : {}),
    ...(source && e.quote ? { quote: e.quote } : {}),
    ...(e.undelivered ? { undelivered: true } : {}),
  });
  const groups = [];
  for (const item of items) {
    // A card that delivered the implemented scope: its later decisions were not delivered (moved on).
    const left = new Set(undeliveredDecisions(repo, item).map((e) => e.id).filter(Boolean));
    const lines = indexed(item.memory).filter(keep).map((e) => (e.id && left.has(e.id) ? { ...e, undelivered: true } : e)).sort(newest);
    const titleHits = hits(terms, item.title);
    const cardMatch = !exact && cards && !type && hits(terms, `${item.title} ${item.summary}`) > 0;
    if (!lines.length && !cardMatch) continue;
    const score = lines.reduce((n, e) => n + e.hits, 0) + 3 * titleHits + (cards ? hits(terms, item.summary) : 0);
    groups.push({ id: item.id, title: item.title, status: item.status, mergedInto: item.mergedInto, score, cardMatch, lines: lines.map(view) });
  }
  const inboxLines = indexed(inbox).filter(keep).sort(newest);
  if (inboxLines.length) groups.push({ id: "", title: "Inbox (unfiled)", status: "inbox", mergedInto: "", score: inboxLines.reduce((n, e) => n + e.hits, 0), cardMatch: false, lines: inboxLines.map(view) });
  const latest = (g) => g.lines[0]?.date || "";
  groups.sort((a, b) => b.score - a.score || latest(b).localeCompare(latest(a)) || a.id.localeCompare(b.id));
  const held = heldCardsMatching(repo, query).map((h) => ({
    ...h,
    text: `On hold: ${h.id} — ${h.hold}${h.resumeWhen ? ` — resume when ${h.resumeWhen}` : ""}`,
  }));
  return {
    ok: true,
    query: String(query),
    terms,
    type: source ? null : type || null,
    ...(source ? { sourceId } : {}),
    count: groups.reduce((n, g) => n + g.lines.length, 0),
    withLines: groups.filter((g) => g.id && g.lines.length).length, // cards only
    inbox: inboxLines.length, // lines in the inbox
    titleOnly: groups.filter((g) => !g.lines.length).length,
    groups,
    held,
  };
}

// --- brief ---------------------------------------------------------------------------------------

export const BRIEF_LIMITS = { questions: 8, decisions: 12, watches: 8, context: 5 };
const BRIEF_ORDER = {
  "spec": ["questions", "decisions", "watches"], // --for spec (shaping the Design and the Plan)
  build: ["decisions", "watches", "questions"],
  review: ["watches", "decisions", "questions"],
};

// What an agent needs before working on a card, in one format. --for only reorders.
export function briefItem(repo, id, { for: purpose = "", now = new Date() } = {}) {
  if (purpose) assertEnum(purpose, Object.keys(BRIEF_ORDER), "--for");
  const item = readItem(repo, id);
  const live = item.memory.filter((e) => !e.struck).map(({ quote, raw, ...e }) => e);
  const last = (list, n) => ({ shown: list.slice(-n), more: Math.max(0, list.length - n) });
  const docs = docState(repo, item);
  const alert = cardAlert(repo, item, docs);
  return {
    ok: true,
    id,
    title: item.title,
    for: purpose || null,
    // kondo 2.0: goal, MUST rules of the card's scope (never cut), SHOULD up to 8, glossary terms the card
    // uses and the Plan's personas. null when the ledger has no .kondo/project/.
    project: projectBrief(repo, item, readPlan(repo, id)),
    alert,
    order: BRIEF_ORDER[purpose || "spec"],
    state: {
      stage: item.status,
      age: ageInStage(item, now),
      hold: item.hold, resumeWhen: item.resumeWhen, rework: item.rework, inRework: item.inRework, checkoutChanged: item.checkoutChanged,
      area: item.area,
      next: item.next,
      blocked: item.blocked,
      progress: item.progress,
      mergedInto: item.mergedInto,
      seq: docs.seq,
      design: { file: docs.design.file, exists: docs.design.exists, seq: docs.design.seq, updated: docs.design.updated, outdated: docs.design.outdated, changes: docs.design.changes, changedIn: docs.design.changedIn },
      plan: {
        file: docs.plan.file,
        exists: docs.plan.exists,
        seq: docs.plan.seq,
        outdated: docs.plan.outdated && !docs.plan.frozen,
        frozen: docs.plan.frozen,
        freshness: planFreshnessText(docs),
        written: docs.plan.written,
        tasks: { done: docs.plan.tasks.filter((t) => t.done).length, doing: docs.plan.tasks.filter((t) => t.doing).length, total: docs.plan.tasks.length },
        tests: { passed: docs.plan.tests.filter((t) => t.done && t.evidence).length, total: docs.plan.tests.length },
      },
    },
    delivered: deliveredScopeInfo(repo, item),
    questions: last(item.questions, BRIEF_LIMITS.questions),
    decisions: last(live.filter((e) => e.type === "decision"), BRIEF_LIMITS.decisions),
    watches: last(live.filter((e) => e.type === "watch"), BRIEF_LIMITS.watches),
    context: linkedContext(repo, item).slice(0, BRIEF_LIMITS.context),
    held: (() => {
      const subjects = new Set([`${item.title} ${item.summary}`]);
      for (const c of linkedContext(repo, item)) subjects.add(`${c.title || ""} ${c.text || ""}`);
      const out = [];
      const seen = new Set();
      for (const subj of subjects) {
        for (const h of heldCardsMatching(repo, subj, { exclude: item.id })) {
          if (seen.has(h.id)) continue;
          seen.add(h.id);
          out.push({ ...h, text: `On hold: ${h.title} (${h.id}) — resume when ${h.resumeWhen || h.hold}` });
        }
      }
      return out;
    })(),
  };
}

// --- Links ---------------------------------------------------------------------------------------
// follows: [id]   this card continues an earlier one (directional)
// related: [id]   same subject (symmetric: both cards list each other)
// links_pending:  "follows:<id>" / "related:<id>" proposed by the agent, on the proposing card, until
//                 the user confirms. Pending links never reach brief. Every change is one Log line:
//   - 2026-12-12: link proposed follows app-login by=agent via=cli — same flow, second step
// (actions: added | proposed | confirmed | rejected | removed; "followed-by" is follows seen from the other card)

const refOf = (items, id) => {
  const i = items.get(id);
  return { id, title: i ? i.title : "", status: i ? i.status : "unknown" };
};

// Links of one card, both directions, confirmed and pending.
export function computeLinks(items, id) {
  const all = items instanceof Map ? items : new Map(items.map((i) => [i.id, i]));
  const me = all.get(id);
  const others = [...all.values()].filter((i) => i.id !== id);
  const ref = (x) => refOf(all, x);
  const related = [...new Set([...me.related, ...others.filter((i) => i.related.includes(id)).map((i) => i.id)])].sort();
  return {
    follows: me.follows.map(ref),
    followedBy: others.filter((i) => i.follows.includes(id)).map((i) => ref(i.id)),
    related: related.map(ref),
    pending: [
      ...me.linksPending.map((l) => ({ ...l, direction: "out", ...ref(l.id), type: l.type })),
      ...others.flatMap((i) => i.linksPending.filter((l) => l.id === id).map((l) => ({ type: l.type, direction: "in", ...ref(i.id) }))),
    ],
  };
}

function followsReaches(items, start, goal) {
  const seen = new Set();
  const stack = [start];
  while (stack.length) {
    const n = stack.pop();
    if (n === goal) return true;
    if (seen.has(n)) continue;
    seen.add(n);
    for (const next of items.get(n)?.follows || []) stack.push(next);
  }
  return false;
}

const hasConfirmed = (a, b, type) => (type === "follows" ? a.follows.includes(b.id) : a.related.includes(b.id) || b.related.includes(a.id));
// The card that holds the pending link (the proposer); related is symmetric, so either one.
function pendingHolder(a, b, type) {
  if (a.linksPending.some((l) => l.type === type && l.id === b.id)) return a;
  if (type === "related" && b.linksPending.some((l) => l.type === type && l.id === a.id)) return b;
  return null;
}

// Refusals shared by link and merge: duplicate and follows cycle ("a follows b" must not close a loop).
function assertLinkable(items, a, b, type) {
  if (hasConfirmed(a, b, type)) throw new Error(`"${a.id}" and "${b.id}" are already linked (${type}).`);
  if (pendingHolder(a, b, type)) throw new Error(`A ${type} link between "${a.id}" and "${b.id}" is already pending: confirm it with link --confirm --user-said "...".`);
  if (type === "follows" && followsReaches(items, b.id, a.id)) throw new Error(`"${a.id}" cannot follow "${b.id}": "${b.id}" already follows it (a cycle).`);
}

function addEdge(a, b, type) {
  if (type === "follows") a.follows = [...a.follows, b.id];
  else {
    a.related = [...new Set([...a.related, b.id])];
    b.related = [...new Set([...b.related, a.id])];
  }
}

function linkLog(item, today, action, type, other, actor, why) {
  const clean = oneLine(why);
  item.body = appendToSection(item.body, "log", `- ${today}: link ${action} ${type} ${other}${attribution(actor)}${clean ? ` — ${clean}` : ""}`);
  item.updated_at = today;
}

// Logs on both cards; "followed-by" is how the other card sees a follows link.
function logBoth(a, b, today, action, type, actor, why) {
  linkLog(a, today, action, type, b.id, actor, why);
  linkLog(b, today, action, type === "follows" ? "followed-by" : type, a.id, actor, why);
}

// link: add (confirmed when the user says it, pending when the agent proposes), confirm, reject, remove.
function linkItemsImpl(repo, { id, type, other, why = "", confirm = false, reject = false, remove = false, userSaid, source = "cli", now = new Date() }) {
  assertSlug(id, "item id");
  assertSlug(other, "linked item id");
  assertEnum(type, LINK_TYPES, "link type (--follows or --related)");
  if ([confirm, reject, remove].filter(Boolean).length > 1) throw new Error("Use only one of --confirm, --reject or --remove.");
  if (id === other) throw new Error("A card cannot link to itself.");
  const a = readItem(repo, id);
  const b = readItem(repo, other);
  const items = new Map(readItems(repo, { merged: true }).map((i) => [i.id, i]));
  items.set(id, a);
  items.set(other, b);
  const actor = resolveActor({ source, userSaid });
  const reason = assertShort(oneLine(why), LIMITS.note, "The reason");
  const today = todayIso(now);
  const holder = pendingHolder(a, b, type);
  let action;
  let state;

  if (confirm || reject) {
    if (actor.by !== "user") throw new Error(userOnlyMessage(`${confirm ? "Confirming" : "Rejecting"} a link`));
    if (!holder) throw new Error(`No pending ${type} link between "${id}" and "${other}".`);
    const [from, to] = holder === a ? [a, b] : [b, a];
    holder.linksPending = holder.linksPending.filter((l) => !(l.type === type && l.id === to.id));
    if (confirm) {
      assertLinkable(items, from, to, type);
      addEdge(from, to, type);
    }
    action = confirm ? "confirmed" : "rejected";
    state = confirm ? "confirmed" : "rejected";
    logBoth(from, to, today, action, type, actor, reason);
  } else if (remove) {
    if (!reason) throw new Error('Removing a link needs --why "..." (the reason goes to the Log).');
    if (hasConfirmed(a, b, type)) {
      if (actor.by !== "user") throw new Error(userOnlyMessage("Removing a confirmed link"));
      if (type === "follows") {
        a.follows = a.follows.filter((x) => x !== b.id); // only this direction, never b following a
        logBoth(a, b, today, "removed", type, actor, reason);
      } else {
        a.related = a.related.filter((x) => x !== b.id);
        b.related = b.related.filter((x) => x !== a.id);
        logBoth(a, b, today, "removed", type, actor, reason);
      }
    } else if (holder) {
      const to = holder === a ? b : a;
      holder.linksPending = holder.linksPending.filter((l) => !(l.type === type && l.id === to.id));
      logBoth(holder, to, today, "removed", type, actor, reason);
    } else {
      throw new Error(`"${id}" and "${other}" have no ${type} link to remove.`);
    }
    action = "removed";
    state = "removed";
  } else {
    if (!reason) throw new Error('A link needs --why "..." (one line: what ties the two cards).');
    assertLinkable(items, a, b, type);
    if (actor.by === "user") {
      addEdge(a, b, type);
      action = "added";
      state = "confirmed";
    } else {
      a.linksPending = [...a.linksPending, { type, id: other }];
      action = "proposed";
      state = "pending";
    }
    logBoth(a, b, today, action, type, actor, reason);
  }
  writeItemFile(repo, a);
  writeItemFile(repo, b);
  for (const card of [id, other]) {
    recordActivity(repo, { source, action: "link", item: card, summary: `Link ${action}: ${id} ${type} ${other}${reason ? ` — ${shortClip(reason, 50)}` : ""}`, now });
  }
  const fresh = new Map(readItems(repo, { merged: true }).map((i) => [i.id, i]));
  return { ok: true, id, other, type, action, state, by: actor.by, via: actor.via, links: computeLinks(fresh, id) };
}

// Context for brief: up to 5 lines from confirmed linked cards and merged origins, newest first, each with
// its card. Pending links never appear. A card brings its two newest live decisions or watches, or its summary.
const LINK_ORDER = ["merged", "follows", "followed-by", "related"];

export function linkedContext(repo, item) {
  const all = new Map(readItems(repo, { merged: true }).map((i) => [i.id, i]));
  const mine = all.get(item.id) || item;
  const links = computeLinks(all, item.id);
  const sources = new Map();
  const take = (card, rel) => {
    if (card && card !== item.id && all.has(card) && !sources.has(card)) sources.set(card, rel);
  };
  if (mine.mergedInto) take(mine.mergedInto, "merged-into");
  links.follows.forEach((r) => take(r.id, "follows"));
  links.followedBy.forEach((r) => take(r.id, "followed-by"));
  links.related.forEach((r) => take(r.id, "related"));
  // Origins merged into this card, and into those origins in turn (A into B into C: C sees A), until the
  // chain ends or the context is full; a visited set guards against loops.
  const visited = new Set([item.id]);
  for (let level = [item.id]; level.length && sources.size < BRIEF_LIMITS.context; ) {
    const origins = [...all.values()].filter((i) => level.includes(i.mergedInto) && !visited.has(i.id)).map((i) => i.id);
    origins.forEach((o) => {
      visited.add(o);
      if (sources.size < BRIEF_LIMITS.context) take(o, "merged");
    });
    level = origins;
  }
  const lines = [];
  for (const [card, rel] of sources) {
    const src = all.get(card);
    const live = src.memory.map((e, pos) => ({ ...e, pos })).filter((e) => !e.struck && (e.type === "decision" || e.type === "watch"));
    live.sort((x, y) => y.date.localeCompare(x.date) || y.pos - x.pos);
    const picked = live.slice(0, 2).map((e) => ({ card, title: src.title, rel, date: e.date, type: e.type, text: e.text, id: e.id, ...(e.question ? { question: e.question } : {}), ...(e.why ? { why: e.why } : {}) }));
    lines.push(...(picked.length ? picked : [{ card, title: src.title, rel, date: src.updated_at || src.created_at, type: "summary", text: src.summary, id: "" }]));
  }
  const rank = (l) => LINK_ORDER.indexOf(l.rel === "merged-into" ? "merged" : l.rel);
  return lines.sort((x, y) => String(y.date || "").localeCompare(String(x.date || "")) || rank(x) - rank(y) || x.card.localeCompare(y.card)).slice(0, BRIEF_LIMITS.context);
}

// --- Merge ---------------------------------------------------------------------------------------
// merge <origin> --into <target>: by the stage of the target.
//   idea / shaping / ready  the content enters the target: the origin's summary and its open questions
//                           (once) are copied; its decisions stay in the origin and the target gets an info
//                           line pointing at them. A ready target goes back to shaping (its Design and Plan
//                           may be stale). The target's design.md, when it exists, is marked outdated.
//   building / review / done  no content moves: the origin itself gets `follows: <target>` and stays
//                           active, because work already underway must not be rewritten by a late idea.
// The origin of a content merge is archived ("merged into <target>" in its Log) and its whole folder moves to
// .kondo/cards/<target>/merged/<origin>/; no document is concatenated. Where it sits is the merge link.
// It needs the user (--user-said; the board is the user). --dry-run lists the changes and writes nothing.
function mergeItemsImpl(repo, { origin, into, dryRun = false, userSaid, source = "cli", now = new Date() }) {
  assertSlug(origin, "origin id");
  assertSlug(into, "target id");
  if (origin === into) throw new Error("Cannot merge a card into itself.");
  const o = readItem(repo, origin);
  const t = readItem(repo, into);
  if (o.hold || t.hold) throw new Error("Release the hold before merging cards.");
  if (o.status === "archived" || o.status === "done") throw new Error(`"${origin}" is ${o.status}: only active cards are merged.`);
  if (t.status === "archived") throw new Error(`"${into}" is archived: merge into an active card (or reopen it first).`);
  let actor = resolveActor({ source, userSaid });
  if (!dryRun && actor.by !== "user") throw new Error(userOnlyMessage(`Merging "${origin}" into "${into}"`));
  // A dry run shows what the real merge will write: by the user, with the quote they will pass.
  if (dryRun && actor.by !== "user") actor = { by: "user", via: "chat", quote: "…" };
  const today = todayIso(now);
  const items = new Map(readItems(repo, { merged: true }).map((i) => [i.id, i]));
  const targetStage = t.status;
  const changes = [];
  let rule;

  if (["building", "review", "done"].includes(targetStage)) {
    rule = "follow-up";
    assertLinkable(items, o, t, "follows");
    addEdge(o, t, "follows");
    logBoth(o, t, today, "added", "follows", actor, `merge: continues "${into}" (${targetStage}), no content moves`);
    changes.push(`${origin}: follows ${into} (${into} is ${targetStage}: no content moves, ${origin} stays ${o.status}); follows: [${o.follows.join(", ")}]`);
    changes.push(`${into}, ${origin}: updated_at ${today}; Log: link added`);
  } else {
    rule = "content";
    const taken = collectMemoryIds(repo);
    // The lines are shown in the dry run exactly as they are written.
    const addNoteLine = (text, seq = 0) => {
      const memId = dryRun ? "new" : newMemoryId(taken); // ^new stands for the id generated on write
      taken.add(memId);
      const line = `- ${formatMemoryLine({ date: today, type: "info", text, actor, id: memId, seq })}`;
      t.body = appendToSection(t.body, "notes", line);
      changes.push(`${into}: note ${line.slice(2)}`);
    };
    // New content enters the target: its first note takes the target's next seq, so the target's Design
    // (if any) becomes outdated until the next kondo shape. No document is concatenated.
    const seq = nextSeq(t);
    addNoteLine(`${AUTO_NOTE_PREFIX}${origin}: ${shortClip(o.summary, 300)}`, seq);
    t.seq = seq;
    changes.push(`${into}: seq ${seq} (merged ${origin})${t.design.exists ? `; ${t.design.file} becomes outdated (kondo shape ${into})` : ""}`);
    const live = o.memory.filter((e) => e.type === "decision" && !e.struck);
    const withId = live.filter((e) => e.id).map((e) => `^${e.id}`);
    const bare = live.length - withId.length;
    const there = [...withId, ...(bare ? [`${bare} without id`] : [])];
    addNoteLine(`${AUTO_NOTE_PREFIX}${origin} (decisions there: ${there.length ? there.join(", ") : "none"})`);
    // A question the target already has, open or answered, is not copied again.
    const known = new Set([
      ...checkboxes(findSection(splitSections(t.body), "open-questions")).map((c) => normalizeText(splitQuestion(c.text).text)),
    ]);
    // Older answers only recorded the question inline in the decision.
    const answered = extractMemory(t.body).filter((e) => e.type === "decision" && !e.questionId).map((e) => normalizeText(e.text));
    for (const q of o.questions) {
      if (known.has(normalizeText(q.text)) || answered.some((a) => a.startsWith(`${normalizeText(q.text)} -> `))) continue;
      known.add(normalizeText(q.text));
      const line = `- [ ] ${q.text}${q.options.length ? ` — options: ${q.options.join(" | ")}` : ""}`;
      t.body = appendToSection(t.body, "open-questions", line);
      changes.push(`${into}: open question ${line.slice(2)}`);
    }
    if (targetStage === "ready") {
      const view = { ...t, openQuestions: extractOpenQuestions(t.body), notes: extractNotes(t.body), log: extractLog(t.body) };
      const gate = evaluateTransition(repo, view, "shaping", { actor, note: `merged ${origin}` });
      if (gate.problems.length) throw new Error(`Cannot move "${into}" back to shaping: ${gate.problems.join(" ")}`);
      t.body = logStatus(t.body, today, "ready", "shaping", `merged ${origin}`, actor);
      changes.push(`${into}: ready -> shaping (merged ${origin}); rank ${t.rank ?? "-"} cleared`);
      t.status = "shaping";
      t.rank = null;
    }
    t.updated_at = today;
    const view = { ...o, openQuestions: extractOpenQuestions(o.body), notes: extractNotes(o.body), log: extractLog(o.body) };
    const gate = evaluateTransition(repo, view, "archived", { actor, note: `merged into ${into}` });
    if (gate.problems.length) throw new Error(`Cannot archive "${origin}": ${gate.problems.join(" ")}`);
    o.body = logStatus(o.body, today, o.status, "archived", `merged into ${into}`, actor);
    changes.push(`${origin}: ${o.status} -> archived (merged into ${into})`);
    changes.push(`${origin}: folder ${o.dir}/ moves to ${cardPaths(repo, into).rel.merged}/${origin}/`);
    if (o.next) changes.push(`${origin}: next cleared (was "${o.next}")`);
    if (o.blocked) changes.push(`${origin}: blocked cleared (was "${o.blocked}")`);
    changes.push(`${into}, ${origin}: updated_at ${today}`);
    o.status = "archived";
    o.next = "";
    o.blocked = "";
    o.updated_at = today;
  }
  if (!dryRun) {
    writeItemFile(repo, t);
    writeItemFile(repo, o);
    if (rule === "content") {
      const dest = cardPaths(repo, into).merged;
      fs.mkdirSync(dest, { recursive: true });
      fs.renameSync(cardPaths(repo, origin).dir, path.join(dest, origin));
    }
    for (const card of [into, origin]) recordActivity(repo, { source, action: "merge", item: card, summary: `Merged ${origin} into ${into} (${rule})`, now });
  }
  return { ok: true, origin, into, dryRun, wrote: !dryRun, rule, targetStage, targetAfter: t.status, originAfter: o.status, changes, by: actor.by, via: actor.via };
}

// --- Similar cards and focus -----------------------------------------------------------------------
const SIMILAR_STOP = new Set(("para como mais uma com que por dos das nos nas isso esse essa sobre onde entre quando ser ter sem mas foi tem seu sua ele ela the and for are not can how with from that this have into your what when will should about than then them they been " +
  // Words that say little about the subject (a verb of wish, a generic object): sharing them is not similarity.
  "permitir permite poder pode deve fazer usar novo nova novos novas todo toda todos todas cada mostrar adicionar criar ter allow allows add new use make show create all each user users usuario usuarios").split(" "));
// Short terms (SSO, API) match whole words only, so "sso" never hits "passos".
const similarHits = (terms, text) => {
  const norm = normalizeText(text);
  const words = new Set(norm.split(/[^\p{L}\p{N}]+/u));
  return terms.filter((t) => (t.length <= 4 ? words.has(t) : norm.includes(t))).length;
};
const SIMILAR_MIN = 3;
const SIMILAR_STRONG = 6;
const SIMILAR_TERMS = 2; // distinct meaningful terms shared

// Cards that look like a new one (the recall search over title and summary, loosened: the card does not
// need every term). Done and archived cards only show up when the match is strong.
export function similarCards(repo, { title = "", summary = "", exclude = "", limit = 3 } = {}) {
  const terms = searchTerms(`${title} ${summary}`).filter((t) => t.length >= 3 && !SIMILAR_STOP.has(t));
  if (!terms.length) return [];
  const rule = (i) => {
    if (i.status === "archived") return `${i.id} is archived: read its decisions (kondo recall) before repeating them`;
    if (["building", "review", "done"].includes(i.status)) return `${i.id} is ${i.status}: a follow-up card`;
    return `merge into ${i.id}: content enters ${i.id}${i.status === "ready" ? ` (${i.id} goes back to shaping)` : ""}`;
  };
  return readItems(repo)
    .filter((i) => i.id !== exclude)
    .map((i) => ({ i, score: 2 * similarHits(terms, i.title) + similarHits(terms, i.summary), shared: similarHits(terms, `${i.title} ${i.summary}`) }))
    // One shared word ("tarefas") is the project's vocabulary, not a similar card: two distinct terms at least.
    .filter(({ i, score, shared }) => shared >= SIMILAR_TERMS && score >= (["done", "archived"].includes(i.status) ? SIMILAR_STRONG : SIMILAR_MIN))
    .sort((x, y) => y.score - x.score || x.i.id.localeCompare(y.i.id))
    .slice(0, limit)
    .map(({ i, score }) => ({ id: i.id, title: i.title, status: i.status, score, rule: rule(i) }));
}

// focus: the agent says it is discussing this card; shows as active for 15 minutes (not a ledger write).
export function focusItem(repo, { id, source = "cli", now = new Date() }) {
  assertSlug(id, "item id");
  readItem(repo, id);
  recordActivity(repo, { source, kind: "focus", action: "focus", item: id, summary: "Focused (being discussed)", now });
  const at = (now instanceof Date ? now : new Date(now)).toISOString();
  return { ok: true, id, kind: "focus", at, until: new Date(Date.parse(at) + ACTIVITY_MINUTES * 60_000).toISOString() };
}

// --- Documents of a card: design.md and plan.md ------------------------------------------------------
// Both are Markdown with a small YAML frontmatter. They may be edited by hand (the hook allows it);
// kondo reads what is there.

function readDocFile(abs) {
  if (!fs.existsSync(abs)) return { exists: false, data: {}, body: "", raw: "" };
  const raw = fs.readFileSync(abs, "utf8");
  const { data, body } = parseFrontmatter(raw);
  return { exists: true, data, body, raw };
}

// The text given to shape/plan, without a frontmatter it may bring (a document passed back with --file).
function docBody(text) {
  const clean = String(text || "").replace(/\r\n/g, "\n");
  return (clean.startsWith("---\n") ? parseFrontmatter(clean).body : clean).trim();
}

const isIsoDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));

// --- The Design (cards/<id>/design.md) ----------------------------------------------------------------
// The narrative of the solution, points tied to the decisions (^ids), diagrams and Out of scope. It is
// rewritten in place by `kondo shape` (in any stage, idea included), which stamps it with the card's seq:
//   ---
//   card: open-reading
//   updated: 2026-12-03
//   design_seq: 13
//   ---
// It is outdated when a line of the card carries a seq above design_seq (decisions and content-merge notes;
// a decision captured with --no-design-change does not count). A rewrite takes the card's next seq (the
// card's seq moves with it), so a Plan stamped with the previous design_seq is outdated. `shape --mark
// --note` stamps the current seq without rewriting, for a Design that still holds (or was edited by hand).

const DESIGN_KEY_ORDER = ["card", "updated", "design_seq"];

const seqOf = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

const OUT_OF_SCOPE_HEADING = /^#{2,3}\s+(?:Out of scope|Fora d[eo] escopo)\b[^\n]*$/i;

// Also embedded in the board. Keep this pure and independent of the filesystem.
export function designSize(text, threshold = 5000) {
  const lines = String(text || "").replace(/\r\n/g, "\n").trim().split("\n");
  const buckets = { narrative: [], mermaid: [], outOfScope: [] };
  // Every "## " heading starts a section; Out of scope sections and Mermaid blocks stay out of the
  // narrative, so the narrative sections add up to the counted total.
  const parts = [{ heading: "(intro)", lines: [], outOfScope: false }];
  let fence = null, diagram = false, outside = false;
  for (const line of lines) {
    if (!fence && (/^##\s+/.test(line) || OUT_OF_SCOPE_HEADING.test(line))) {
      outside = OUT_OF_SCOPE_HEADING.test(line);
      parts.push({ heading: line.replace(/^#+\s+/, "").trim(), lines: [], outOfScope: outside });
    }
    const marker = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    const closing = fence && marker && marker[1][0] === fence[0] && marker[1].length >= fence.length && !marker[2].trim();
    if (!fence && marker) {
      fence = marker[1];
      diagram = /^mermaid(?:\s|$)/i.test(marker[2].trim());
    }
    const bucket = outside ? "outOfScope" : diagram ? "mermaid" : "narrative";
    buckets[bucket].push(line);
    if (bucket === "narrative") parts.at(-1).lines.push(line);
    if (closing) { fence = null; diagram = false; }
  }
  const count = (rows) => Array.from(rows.join("\n").trim()).length;
  const sections = parts.filter((p) => !p.outOfScope && (p.heading !== "(intro)" || count(p.lines)))
    .map((p) => ({ heading: p.heading, chars: count(p.lines) }));
  const narrative = count(buckets.narrative);
  const over = narrative > threshold ? narrative - threshold : 0;
  const warning = over
    ? `Counted ${narrative} / ${threshold} (${over} over). Consider shortening it, moving details to refs/, or splitting into two cards if it holds more than one problem/goal.`
    : "";
  return {
    narrative, mermaid: count(buckets.mermaid), outOfScope: count(buckets.outOfScope), total: count(lines),
    threshold, over, sections, warning,
  };
}

// Per-section breakdown for shape --dry-run and CLI output when over the narrative guideline.
export function formatDesignSizeDetail(size) {
  const lines = [];
  for (const s of size.sections || []) {
    if (s.chars > 0 || s.heading !== "(intro)") lines.push(`  ${s.heading}: ${s.chars}`);
  }
  lines.push(`Counted ${size.narrative} / ${size.threshold}${size.over ? ` (${size.over} over)` : ""}`);
  lines.push(`Mermaid: ${size.mermaid} · Out of scope: ${size.outOfScope} · Total: ${size.total}`);
  if (size.warning) lines.push(size.warning);
  return lines;
}

function patchDesign(before, name, replacement) {
  const section = String(name).trim().replace(/^##\s+/, "");
  const lines = before.split("\n");
  const fenced = fencedLines(lines);
  const heads = lines.flatMap((line, i) => !fenced[i] && /^##\s+/.test(line) ? [i] : []);
  const matches = heads.filter((i) => lines[i].replace(/^##\s+/, "").trim() === section);
  if (!section || matches.length !== 1) throw new Error(`--patch needs one exact ## heading. Found ${matches.length} for "${section}".`);
  const fragment = replacement.split("\n");
  let fence = null;
  for (const line of fragment) {
    if (!fence && /^##?\s+/.test(line)) throw new Error("--patch takes a section body, without a top-level or ## heading.");
    fence = fenceNext(fence, line);
  }
  if (fence) throw new Error("--patch contains an unclosed code fence.");
  const start = matches[0] + 1;
  const end = heads.find((i) => i >= start) ?? lines.length;
  return [...lines.slice(0, start), replacement, ...(end < lines.length ? [""] : []), ...lines.slice(end)].join("\n");
}

// One linear-time hunk, omitting the common prefix and suffix.
function designDiff(before, after) {
  if (before === after) return "";
  const old = before ? before.split("\n") : [], next = after.split("\n");
  let prefix = 0, suffix = 0;
  while (prefix < old.length && old[prefix] === next[prefix]) prefix++;
  while (suffix < Math.min(old.length, next.length) - prefix && old.at(-suffix - 1) === next.at(-suffix - 1)) suffix++;
  const removed = old.slice(prefix, old.length - suffix), added = next.slice(prefix, next.length - suffix);
  return [`@@ -${prefix + (removed.length ? 1 : 0)},${removed.length} +${prefix + (added.length ? 1 : 0)},${added.length} @@`,
    ...removed.map((line) => "-" + line), ...added.map((line) => "+" + line)].join("\n");
}

export function readDesign(repo, id) {
  const cp = cardPaths(repo, id);
  const doc = readDocFile(cp.design);
  return {
    exists: doc.exists,
    file: cp.rel.design,
    text: doc.body,
    size: designSize(doc.body, LIMITS.design),
    updated: isIsoDate(doc.data.updated) ? String(doc.data.updated) : "",
    seq: seqOf(doc.data.design_seq),
  };
}

// The live lines of a card written after the Design was stamped that may change it.
export function designChangesSince(item, designSeq) {
  return extractMemory(item.body || "").filter((e) => !e.struck && e.seq > designSeq && !e.noDesignChange);
}

// Stages that need a Design, and a Plan.
const NEEDS_DESIGN = ["shaping", "ready", "building", "review"];
const NEEDS_PLAN = ["ready", "building", "review"];

// The freshness of a card's Design and Plan, from the seqs. Reads the item's body (a view being moved
// sees the decision it is about to write).
export function docState(repo, item, { planBody: simulated } = {}) {
  const design = readDesign(repo, item.id);
  const plan = readPlan(repo, item.id, { body: simulated });
  // After the user delivered the implemented scope, lines up to that point are part of the delivery.
  const covered = scopeSeq(item);
  const changes = design.exists ? designChangesSince(item, Math.max(design.seq, covered)) : [];
  return {
    seq: cardSeq(item),
    design: {
      file: design.file,
      size: design.size,
      exists: design.exists,
      seq: design.seq,
      updated: design.updated,
      outdated: changes.length > 0,
      changes: changes.length,
      since: changes.map((e) => (e.id ? `^${e.id}` : `#s${e.seq}`)),
      changedIn: item.designOutdated || "",
    },
    plan: {
      file: plan.file,
      exists: plan.exists,
      seq: plan.seq,
      updated: plan.updated,
      outdated: plan.exists && design.exists && plan.seq < design.seq,
      // Settled by the user's choice (Design rewritten under the work, or the implemented scope delivered).
      frozen: planFrozen(item, design.seq),
      written: planWritten(plan),
      tasks: plan.tasks,
      tests: plan.tests,
      issues: plan.issues,
    },
  };
}

// The user's choice to deliver the implemented scope is recorded by the gate in the card's frontmatter
// (delivered_scope: <the card's seq at that move>), never read from free text. The rule, while the card is
// in review or done: everything up to that seq is the delivery, so decisions with seq <= it do not outdate
// the Design and a Plan older than a Design stamped <= it is not outdated. Anything later (a new decision,
// a Design rewritten in review) is the normal flow again. Going back to building clears it.
export function scopeSeq(item) {
  return ["review", "done"].includes(item.status) ? Number(item.deliveredScope) || 0 : 0;
}

export function deliversImplementedScope(item) {
  return scopeSeq(item) > 0;
}

// What a delivered scope covers and where the rest went: { seq, followUps: [{ id, pending }] } or null.
// The follow-ups are the cards that follow this one, confirmed or still pending the user's confirmation.
export function deliveredScopeInfo(repo, item) {
  const seq = scopeSeq(item);
  if (!seq) return null;
  const links = computeLinks(readItems(repo, { merged: true }), item.id);
  const followUps = [
    ...links.followedBy.map((r) => ({ id: r.id, pending: false })),
    ...links.pending.filter((l) => l.type === "follows" && l.direction === "in").map((l) => ({ id: l.id, pending: true })),
  ];
  return { seq, followUps };
}

// Decisions of a card that delivered the implemented scope that are not part of the delivery: the live
// decisions taken after the Plan the work followed (plan_seq), or after the delivered seq. They went (or
// should go) to the follow-up card. Empty when the card did not deliver a reduced scope.
export function undeliveredDecisions(repo, item) {
  const covered = scopeSeq(item);
  if (!covered) return [];
  const plan = readPlan(repo, item.id);
  const floor = plan.exists && plan.seq > 0 && plan.seq < covered ? plan.seq : covered;
  // Only decisions that changed the Design count (a --no-design-change line never left the delivered scope).
  return extractMemory(item.body || "").filter((e) => !e.struck && e.type === "decision" && !e.noDesignChange && e.seq > floor);
}

export function deliveredScopeText(info) {
  if (!info) return "";
  const rest = info.followUps.map((f) => `${f.id}${f.pending ? " (link pending)" : ""}`).join(", ");
  return `Delivered: scope of the Design up to seq ${info.seq}${rest ? `; the rest continues in ${rest}` : ""}`;
}

// The Plan's freshness in one phrase, the same for show and brief: "" when it is in step with the Design.
export function planFreshnessText(docs) {
  const p = docs.plan;
  if (!p.exists || !docs.design.exists || p.seq >= docs.design.seq) return "";
  const older = `older than the Design (design_seq ${docs.design.seq})`;
  if (p.frozen && docs.design.changedIn) return `${older}: it describes the implemented scope; do not rewrite it until the user chooses`;
  if (p.frozen) return `${older}: it describes the delivered scope`;
  return `OUTDATED: ${older}`;
}

// The Plan is not to be rewritten while the user chooses (Design rewritten in building or review), nor
// after the user delivered the implemented scope (for a Design stamped up to that point).
export function planFrozen(item, designSeq = 0) {
  if (Boolean(item.designOutdated) && ["building", "review"].includes(item.status)) return true;
  const covered = scopeSeq(item);
  return covered > 0 && designSeq <= covered;
}

// What is outdated on a card and the command that fixes it, in one line: the first line of the brief and
// the line every CLI write on the card prints. Closed and merged cards are never outdated.
export function cardAlert(repo, item, state = docState(repo, item)) {
  const id = item.id;
  if (item.hold) return { ok: false, parts: [{ code: "hold", text: item.hold }], text: `ON HOLD: ${item.hold}${item.resumeWhen ? " · resume when: " + item.resumeWhen : ""}` };
  const parts = [];
  const stage = item.status;
  const informative = stage === "idea" || stage === "shaping";
  const gate = ["ready", "building", "review"].includes(stage);
  const sinceLabel = state.design.since.slice(0, 6).join(", ");
  const pendingDesignText = (n) => {
    const word = n === 1 ? "decision" : "decisions";
    return `${n} ${word} not yet in the Design (${sinceLabel}): consolidate once with kondo shape ${id} when the discussion ends`;
  };
  const reworkSyncText = `consolidate the Design and run kondo plan ${id} --sync before re-delivering`;
  if (!item.mergedInto && ACTIVE_STATUSES.includes(stage)) {
    if (item.designOutdated && ["building", "review"].includes(stage) && !item.inRework) {
      const absorb = stage === "building" ? ` or absorb the decisions into this round (kondo plan ${id} --sync --user-said "...")` : "";
      parts.push({
        code: "design_changed",
        text: `Design changed during ${item.designOutdated} → propose a follow-up card (kondo new <new> ..., kondo link <new> --follows ${id}) and ask the user to choose: deliver the implemented scope (kondo move ${id} ${stage === "review" ? "done" : "review"} --user-said "..."), archive this card (kondo move ${id} archived --superseded-by <new> --user-said "...")${absorb}`,
      });
    }
    const reworkDocDrift = stage === "building" && item.inRework && !item.designOutdated
      && (state.design.outdated || (!state.plan.frozen && state.plan.exists && state.plan.outdated));
    if (reworkDocDrift) {
      parts.push({ code: "design_outdated", text: reworkSyncText });
    } else {
      if (!state.design.exists) {
        if (NEEDS_DESIGN.includes(stage)) parts.push({ code: "design_missing", text: `Design missing → kondo shape ${id} --text "..."` });
      } else if (state.design.outdated && !item.designOutdated) {
        if (informative) {
          parts.push({ code: "design_pending", text: pendingDesignText(state.design.changes) });
        } else {
          parts.push({ code: "design_outdated", text: `Design (${state.design.changes} change(s) since: ${state.design.since.slice(0, 3).join(", ")}) → kondo shape ${id}` });
        }
      }
      if (!reworkDocDrift && !state.plan.frozen) {
        if (!state.plan.exists) {
          if (NEEDS_PLAN.includes(stage)) parts.push({ code: "plan_missing", text: `Plan missing → kondo plan ${id} --text "..."` });
        } else if (state.plan.outdated) {
          parts.push({
            code: "plan_outdated",
            text: `Plan (older than the Design) → kondo plan ${id}${item.inRework ? " --sync" : ""}`,
          });
        } else if (state.design.outdated && !item.designOutdated && gate) {
          parts.push({ code: "plan_after_design", text: `Plan → kondo plan ${id}${item.inRework ? " --sync" : ""} (after the Design)` });
        }
      }
    }
  }
  const text = parts.length === 0 ? "Up to date"
    : informative ? parts.map((p) => p.text).join("; ")
    : `OUTDATED: ${parts.map((p) => p.text).join("; ")}`;
  return { ok: parts.length === 0 ? true : informative ? true : false, parts, text };
}

// shape: writes design.md and stamps it with the card's seq. --mark stamps a Design that still holds (or
// was edited by hand), without writing text, and logs why. Rewritten with the card in ready, the card goes
// back to shaping (the Plan is redone on the way back); in building or review, the card is marked
// design_outdated and the user chooses between delivering what is done and archiving it as superseded.
// The user's approval of a card that is already done but has no approval in its Log (a card done before
// kondo 1.0, or moved to done from another stage). It appends "done -> done" attributed to the user.
function approveDoneImpl(repo, { id, userSaid, note = "", source = "cli", now = new Date() }) {
  assertSlug(id, "item id");
  const item = readItem(repo, id);
  if (item.status !== "done") throw new Error(`"${id}" is ${item.status}, not done. To approve a delivery in review: kondo move ${id} done --user-said "..."`);
  const actor = resolveActor({ source, userSaid });
  if (actor.by !== "user") throw new Error(`Approving "${id}" is the user's call: pass their literal words with --user-said "...".`);
  const pending = checkDrift(repo).warnings.some((w) => w.item === id && w.code === "done_without_approval");
  if (!pending) throw new Error(`"${id}" already has the user's approval in its Log; nothing to record.`);
  const today = todayIso(now);
  const why = oneLine(note);
  if (why) assertShort(why, LIMITS.note, "The note");
  item.body = logStatus(item.body, today, "done", "done", why || "approved after the fact", actor);
  item.updated_at = today;
  writeItemFile(repo, item);
  recordActivity(repo, { source, action: "approve", item: id, summary: "done approved by the user", now });
  return { ok: true, id };
}

function shapeItemImpl(repo, { id, text, patch, pending = false, diff = false, dryRun = false, mark = false, note = "", userSaid, source = "cli", now = new Date() }) {
  assertSlug(id, "item id");
  const item = readItem(repo, id);
  if (pending) {
    if (text !== undefined || mark || patch !== undefined || diff || dryRun) throw new Error("Use --pending by itself.");
    const design = readDesign(repo, id);
    return { ok: true, id, design_seq: design.seq, pending: designChangesSince(item, Math.max(design.seq, scopeSeq(item))) };
  }
  if (mark && (text !== undefined || patch !== undefined)) throw new Error("--mark cannot be combined with Design edits.");
  if (item.mergedInto) throw new Error(`"${id}" was merged into "${item.mergedInto}"; shape that card instead.`);
  if (["done", "archived"].includes(item.status)) throw new Error(`"${id}" is ${item.status}: its Design is closed. Open a new card that follows it.`);
  const actor = resolveActor({ source, userSaid });
  const cp = cardPaths(repo, id);
  const today = todayIso(now);
  const before = readDocFile(cp.design);
  const why = oneLine(note);
  let body;
  if (mark) {
    if (!before.exists) throw new Error(`--mark stamps a Design that still holds; "${id}" has none yet (${cp.rel.design}). Pass --text "..." or --file <path>.`);
    if (!why) throw new Error(`shape --mark needs --note "..." saying why the Design still holds (or what was edited by hand).`);
    assertShort(why, LIMITS.note, "The note");
    // With the work under way, a decision newer than the Design is the user's: only the user says the
    // Design still holds in spite of it. --mark is not a way to discard a decision.
    if (["building", "review"].includes(item.status) && actor.by !== "user") {
      const pending = docState(repo, item).design;
      if (pending.outdated) {
        throw new Error(`"${id}" is in ${item.status} and has ${pending.changes} decision(s) newer than its Design (${pending.since.slice(0, 3).join(", ")}). Marking the Design as still valid is the user's call: ask the user and pass their words with --user-said "...", or rewrite the Design (kondo shape ${id} --text "..." | --file <path>), which marks the card design_outdated and leaves the user to choose between delivering the implemented scope and archiving it as superseded.`);
      }
    }
    body = before.body;
  } else {
    body = docBody(text);
    if (!body) throw new Error('Pass the Design with --text "..." or --file <path>.');
    if (patch !== undefined) body = patchDesign(before.body, patch, body);
  }
  const size = designSize(body, LIMITS.design);
  if (dryRun || diff) {
    return { ok: true, id, where: cp.rel.design, dryRun: true, size, ...(diff ? { diff: designDiff(before.body, body) } : {}) };
  }
  if (item.hold && item.status === "ready" && !mark) throw new Error("Release the hold before returning to shaping.");
  // A rewritten Design is an event: it takes the card's next seq, so a Plan written for the previous Design
  // becomes outdated. --mark stamps the current seq (nothing changed).
  const seq = mark ? cardSeq(item) : cardSeq(item) + 1;
  const keep = pickExtraKeys(before.data, DESIGN_KEY_ORDER);
  writeFileAtomic(cp.design, stringifyFrontmatter({ ...keep, card: id, updated: today, design_seq: seq }, body, DESIGN_KEY_ORDER));
  if (seq) item.seq = seq;
  let movedTo = "";
  let designOutdated = "";
  if (mark) {
    item.body = appendToSection(item.body, "log", `- ${today}: design marked${attribution(actor)} — ${why}`);
  } else if (item.status === "ready") {
    item.body = logStatus(item.body, today, "ready", "shaping", "design changed", actor);
    item.status = "shaping";
    item.rank = null;
    movedTo = "shaping";
  } else if (item.inRework) {
    // The same scope is being corrected. plan_seq still has to catch up with this rewrite.
    item.body = appendToSection(item.body, "log", `- ${today}: design updated in rework ${item.rework}${attribution(actor)} — #s${seq}`);
  } else if (["building", "review"].includes(item.status)) {
    designOutdated = item.status;
    item.designOutdated = item.status;
    item.body = appendToSection(item.body, "log", `- ${today}: design changed in ${item.status}${attribution(actor)} — the user chooses: deliver the implemented scope or archive as superseded`);
  }
  item.updated_at = today;
  writeItemFile(repo, item);
  const summary = movedTo ? "Design rewritten in ready (back to shaping)" : designOutdated ? `Design rewritten in ${designOutdated}` : `Design ${mark ? "marked" : before.exists ? "updated" : "written"}`;
  recordActivity(repo, { source, action: "shape", item: id, summary: `${summary} (seq ${seq})`, now });
  return { ok: true, id, where: cp.rel.design, size, created: !before.exists, marked: Boolean(mark), design_seq: seq, movedTo, designOutdated, alert: cardAlert(repo, readItem(repo, id)) };
}

// --- The Plan (cards/<id>/plan.md) ------------------------------------------------------------------
// A portable document, usable by any harness without kondo: a short header (card, link to the Design,
// legend of the states), then Goal, Approach, Tasks, Tests. `kondo plan` writes it whole (sections the
// text lacks are scaffolded empty) and stamps plan_seq with the Design's design_seq; the Plan is outdated
// when plan_seq < design_seq. `kondo step` marks its Tasks (the card's steps), `kondo test` its Tests:
//   - [ ] to do · - [/] doing · - [x] done · - [x] ~~task~~ — skipped: reason
//   - [ ] pending test · - [x] test — evidence: <command> → <result>      ("->" is read as the arrow too)

const PLAN_KEY_ORDER = ["card", "updated", "plan_seq"];
const PLAN_LEGEND = "Tasks: `- [ ]` to do · `- [/]` doing · `- [x]` done · `- [x] ~~task~~ — skipped: reason` · Tests: `- [ ]` pending · `- [x] test — evidence: <command> → <result>` · rework reopen: `— stale (round N)` · keep: `— kept (round N): why`";

function planHeader(item) {
  return [`# Plan: ${oneLine(item.title)}`, "", `Card: \`${item.id}\` · Design: [design.md](./design.md)`, "", PLAN_LEGEND];
}

// Lines of the header kondo writes: dropped from a given text, so a plan passed back is not doubled.
const isPlanHeaderLine = (line) => /^#\s/.test(line) || /^Card: `[^`]*`/.test(line) || line.startsWith("Tasks: `- [ ]`");

function readPlanFile(cp) {
  return { ...readDocFile(cp.plan), file: cp.rel.plan };
}

// "<command> → <result>" (or "->"), optionally " @<short-sha>" or "@<sha>+" when the tree was dirty.
export function parseEvidence(raw) {
  let text = oneLine(raw);
  let head = "";
  let dirty = false;
  const hm = text.match(EVIDENCE_HEAD_RE);
  if (hm) {
    head = hm[1];
    dirty = Boolean(hm[2]);
    text = text.slice(0, hm.index).trim();
  }
  const arrows = [...text.matchAll(/\s(→|->)\s/g)];
  if (!arrows.length) return null;
  const last = arrows.at(-1);
  const command = text.slice(0, last.index).trim();
  const result = text.slice(last.index + last[0].length).trim();
  if (!command || !result) return null;
  return { command, result, ...(head ? { head, dirty } : {}) };
}

export function formatEvidenceSuffix(repo) {
  const short = gitHeadShort(repo);
  if (!short) return "";
  const mark = worktreeDirtyOutsideKondo(repo) ? "+" : "";
  return ` @${short}${mark}`;
}

// Evidence recorded on a clean checkout at <sha> may need renewal once later commits touch the project.
// Evidence recorded on a dirty checkout ("+") cannot tell what was tested (committing that same work is
// the normal flow), so it is never flagged. One git call per sha and HEAD.
// HEAD is read once per repo per second, so a board refresh or a check costs one spawn, not one per test.
const RENEWAL_CACHE = new Map();
const HEAD_CACHE = new Map();
function cachedHead(repo) {
  const hit = HEAD_CACHE.get(repo);
  if (hit && Date.now() - hit.at < 1000) return hit.head;
  const head = gitHeadShort(repo);
  HEAD_CACHE.set(repo, { head, at: Date.now() });
  return head;
}
export function evidenceRenewalNeeded(repo, evidence) {
  if (!evidence?.head || evidence.dirty) return false;
  const key = `${repo}|${evidence.head}|${cachedHead(repo)}`;
  if (!RENEWAL_CACHE.has(key)) RENEWAL_CACHE.set(key, repoChangedAfterCommit(repo, evidence.head));
  return RENEWAL_CACHE.get(key);
}

const EVIDENCE_RE = /\s+—\s+evidence:\s*(.*)$/;

// The sections of plan.md, one per key: a repeated "## Tasks" (or any other) is merged into the first one,
// in file order, and reported. Every reader and writer of the Plan goes through here, so a task under a
// second "## Tasks" is never lost (and a write keeps a single section).
function planSplit(planBody) {
  const split = splitSections(planBody, PLAN_SCHEMA);
  const duplicates = [];
  const first = new Map();
  split.sections = split.sections.filter((sec) => {
    if (!sec.key) return true;
    const kept = first.get(sec.key);
    if (!kept) {
      first.set(sec.key, sec);
      return true;
    }
    while (kept.lines.length && !kept.lines.at(-1).trim()) kept.lines.pop();
    kept.lines.push("", ...sec.lines);
    duplicates.push(sec.heading.replace(/^##\s+/, "").trim());
    return false;
  });
  return { split, duplicates };
}

const CHECKBOX_LINE_RE = /^\s*[-*]\s+\[([ xX/])\]\s+\S/;
const LIST_MARKER_RE = /^\s*(?:[-*+]|\d+[.)])(?:\s|$)/;

// Tasks, Tests and the lines that do not follow the format, from the body of plan.md.
function planLists(planBody) {
  const { split, duplicates } = planSplit(planBody);
  const issues = duplicates.map((h) => ({ code: "malformed_plan", message: `"## ${h}" appears more than once: its lines were read as one section (keep a single "## ${h}")` }));
  const lint = (key, label) => {
    const section = findSection(split, key);
    if (!section) return [];
    const fenced = fencedLines(section.lines);
    // A continuation is a line indented 2+ spaces right under a checkbox item (or its continuation), that
    // is not itself a list marker. Blank lines and headings are allowed. Anything else is malformed: a list
    // marker that is not a checkbox ("1. Run it", "+ x", "  - sub") at any indent, or a loose sentence.
    let underItem = false;
    section.lines.forEach((line, i) => {
      if (fenced[i]) return;
      if (!line.trim()) {
        underItem = false;
        return;
      }
      if (/^#/.test(line)) {
        underItem = false;
        return;
      }
      if (CHECKBOX_LINE_RE.test(line)) {
        underItem = true;
        return;
      }
      if (!LIST_MARKER_RE.test(line) && underItem && /^ {2,}|^\t/.test(line)) return;
      underItem = false;
      issues.push({ code: "malformed_plan", message: `${label}: "${shortClip(line.trim(), 60)}" is not a "- [ ] ..." checkbox line` });
    });
    return checkboxes(section);
  };
  const tasks = lint("tasks", "Tasks").map((c) => {
    if (c.skipped && !c.why) issues.push({ code: "malformed_plan", message: `Tasks: "${shortClip(c.text, 50)}" is skipped without a reason (— skipped: <reason>)` });
    return c.skipped ? { text: c.text, done: true, skipped: true, why: c.why } : c.doing ? { text: c.text, done: false, doing: true } : { text: c.text, done: c.done };
  });
  const tests = lint("tests", "Tests").map((c) => {
    let raw = c.text;
    let kept = null;
    let stale = null;
    const keptM = raw.match(KEPT_TEST_RE);
    if (keptM) {
      kept = { round: Number(keptM[1]), why: keptM[2].trim() };
      raw = raw.slice(0, keptM.index).trim();
    } else {
      const staleM = raw.match(STALE_TEST_RE);
      if (staleM) {
        stale = { round: Number(staleM[1]), note: (staleM[2] || "").trim() };
        raw = raw.slice(0, staleM.index).trim();
      }
    }
    const m = raw.match(EVIDENCE_RE);
    const text = m ? raw.slice(0, m.index).trim() : raw;
    const evidence = m ? parseEvidence(m[1]) : null;
    if (c.doing) issues.push({ code: "malformed_plan", message: `Tests: "${shortClip(text, 50)}" is marked [/]; a test is pending [ ] or passed [x]` });
    if (m && !evidence) issues.push({ code: "malformed_plan", message: `Tests: the evidence of "${shortClip(text, 50)}" is not "<command> → <result>"` });
    if (c.done && !m && !kept) issues.push({ code: "test_without_evidence", message: `Tests: "${shortClip(text, 50)}" is checked without evidence (kondo test <id> --pass <n> --evidence "<command> → <result>")` });
    const done = kept ? true : c.done && !c.doing && !stale;
    return { text, done, evidence, stale, kept };
  });
  const goal = (findSection(split, "goal")?.lines || []).join("\n").trim();
  return { split, tasks, tests, issues, goal };
}

export function extractTasks(planBody) {
  return planLists(planBody).tasks;
}

export function extractTests(planBody) {
  return planLists(planBody).tests;
}

function tasksFromLines(lines) {
  const section = { lines };
  return checkboxes(section).map((c) => {
    const skip = c.skipped;
    return skip ? { text: c.text, done: true, skipped: true, why: c.why } : c.doing ? { text: c.text, done: false, doing: true } : { text: c.text, done: c.done };
  });
}

export function previousRoundsFromPlan(planBody) {
  const { split } = planSplit(planBody);
  const sec = findSection(split, "previous-rounds");
  if (!sec) return [];
  const out = [];
  let current = null;
  for (const line of sec.lines) {
    const m = line.match(ROUND_HEADING_RE);
    if (m) {
      current = { round: Number(m[1]), tasks: [] };
      out.push(current);
      continue;
    }
    if (current && CHECKBOX_LINE_RE.test(line)) current.tasks.push(...tasksFromLines([line]));
  }
  return out;
}

export function roundDeliveryProgress(planBody, round) {
  const found = previousRoundsFromPlan(planBody).find((r) => r.round === round);
  if (!found) return { done: 0, total: 0 };
  const tasks = found.tasks;
  return { done: tasks.filter((t) => t.done).length, total: tasks.length };
}

export function testReadyForDelivery(test) {
  if (test.kept) return true;
  if (test.stale) return false;
  return Boolean(test.done && test.evidence);
}

function appendRoundTasks(section, roundNum, taskLines) {
  while (section.lines.length && !section.lines.at(-1).trim()) section.lines.pop();
  const idx = section.lines.findIndex((l) => l.match(ROUND_HEADING_RE)?.[1] === String(roundNum));
  if (idx < 0) {
    if (section.lines.length) section.lines.push("");
    section.lines.push(`### Round ${roundNum}`, ...taskLines);
    return;
  }
  let end = idx + 1;
  while (end < section.lines.length && !ROUND_HEADING_RE.test(section.lines[end])) end += 1;
  section.lines.splice(end, 0, ...taskLines);
}

// body: a Plan body to read instead of the file's (a change simulated before it is written).
export function readPlan(repo, id, { body } = {}) {
  const file = readPlanFile(cardPaths(repo, id));
  const doc = body === undefined ? file : { ...file, body, raw: file.exists ? stringifyFrontmatter(file.data, body, PLAN_KEY_ORDER) : body };
  const lists = planLists(doc.body);
  return {
    exists: doc.exists,
    file: doc.file,
    updated: isIsoDate(doc.data.updated) ? String(doc.data.updated) : "",
    seq: seqOf(doc.data.plan_seq),
    text: doc.raw,
    body: doc.body,
    sections: lists.split.sections.map((sec) => sec.heading.replace(/^##\s+/, "").trim()),
    goal: doc.exists ? lists.goal : "",
    tasks: doc.exists ? lists.tasks : [],
    tests: doc.exists ? lists.tests : [],
    issues: doc.exists ? lists.issues : [],
    previousRounds: doc.exists ? previousRoundsFromPlan(doc.body) : [],
    personas: doc.exists ? planPersonas(doc.body, () => personaNames(repo)) : [],
  };
}

// The Plan's "Personas: …" line (kondo 2.0): at most two, each "name — why". The line is split by ";" (or
// by ",") only when every part has " — " or starts with a persona of personas.md, so a ";" or "," inside a
// why does not make a new persona. "nenhuma"/"none" (with its reason) and a missing line give [].
// names: the known persona names, or a function returning them (read only when needed).
export function planPersonas(planBody, names = []) {
  const lines = String(planBody || "").split("\n");
  const fenced = fencedLines(lines);
  const raw = lines.map((l, i) => (fenced[i] ? null : l.match(/^\s*(?:[-*]\s+)?(?:\*\*)?Personas(?:\*\*)?\s*:(?:\*\*)?\s*(.*)$/i)?.[1])).find((v) => v !== null && v !== undefined);
  if (raw === undefined || !raw.trim()) return [];
  if (/^(nenhuma|nenhum|none|no persona)\b/i.test(raw.trim())) return [];
  let known = null;
  const startsKnown = (part) => {
    known ??= (typeof names === "function" ? names() : names).map((n) => n.toLowerCase());
    const p = part.trim().toLowerCase();
    return known.some((n) => p === n || (p.startsWith(n) && /^[\s—–(:-]/.test(p.slice(n.length))));
  };
  const splits = (sep) => {
    const list = raw.split(sep);
    return list.length > 1 && list.every((part) => / (—|–) /.test(part) || startsKnown(part)) ? list : null;
  };
  const parts = splits(";") || splits(",") || [raw];
  return parts.map((part) => {
    const m = part.trim().match(/^(.+?)(?:\s+(?:—|–|-)\s+(.*)|\s*\((.*)\))?$/);
    if (!m) return null;
    return { name: m[1].trim().replace(/[.:]$/, ""), why: (m[2] || m[3] || "").trim() };
  }).filter((p) => p && p.name);
}

// A Plan is written when it exists, has a Goal and at least one task.
function planWritten(plan) {
  return plan.exists && Boolean(plan.goal) && plan.tasks.length > 0;
}

// The Plan's body from the given text: kondo's header, then the four sections in their order (missing
// ones empty). Free text before the first section becomes the Goal when there is no Goal section.
function planBody(item, text) {
  const { split } = planSplit(docBody(text));
  const pre = split.preamble.filter((l) => !isPlanHeaderLine(l));
  let keep = pre;
  if (!findSection(split, "goal") && pre.join("\n").trim()) {
    ensureSection(split, "goal").lines = pre;
    keep = [];
  }
  for (const key of PLAN_SCHEMA.order) ensureSection(split, key);
  split.preamble = [...planHeader(item), "", ...keep];
  return joinSections(split);
}

function planItemImpl(repo, { id, text, sync = false, userSaid, source = "cli", now = new Date() }) {
  assertSlug(id, "item id");
  const item = readItem(repo, id);
  if (item.mergedInto) throw new Error(`"${id}" was merged into "${item.mergedInto}"; plan that card instead.`);
  if (sync && text !== undefined && text !== "") throw new Error("--sync cannot be combined with --text or --file.");
  if (!sync && !docBody(text)) throw new Error('Pass the Plan with --text "..." or --file <path> (sections Goal, Approach, Tasks, Tests).');
  // A rewrite would drop Previous rounds and the stale marks that make old evidence count as not renewed.
  if (!sync && readItem(repo, id).inRework && readPlanFile(cardPaths(repo, id)).exists) {
    throw new Error(`"${id}" is in rework ${readItem(repo, id).rework}: keep its Plan. Add this round's tasks with kondo step ${id} --add "...", reconcile it with the Design with kondo plan ${id} --sync, and renew or keep the stale tests (kondo test ${id} --pass | --keep).`);
  }
  const cp = cardPaths(repo, id);
  const existed = fs.existsSync(cp.plan);
  const today = todayIso(now);
  const designSeq = readDesign(repo, id).seq;
  const actor = resolveActor({ source, userSaid });
  if (sync) {
    if (item.inRework) {
      if (!existed) throw new Error(`"${id}" has no Plan to sync. Write one with kondo plan ${id} --text "...".`);
      const state = docState(repo, item);
      if (!state.design.exists || state.design.outdated) throw new Error(`Update the Design before --sync: kondo shape ${id} --text "...".`);
    } else if (item.designOutdated && item.status === "building") {
      if (actor.by !== "user") {
        throw new Error(`The Design of "${id}" changed during building. To absorb the new decisions into this round and deliver the full scope, ask the user and pass their words with kondo plan ${id} --sync --user-said "..." (or deliver the implemented scope / archive as superseded).`);
      }
    } else {
      throw new Error(`plan --sync needs an open rework round on "${id}", or a Design rewritten in building with --user-said.`);
    }
  }
  const current = sync ? readPlanFile(cp) : null;
  const data = { ...current?.data, card: id, updated: today, plan_seq: designSeq };
  writeFileAtomic(cp.plan, stringifyFrontmatter(data, sync ? current.body : planBody(item, text), PLAN_KEY_ORDER));
  item.updated_at = today;
  if (sync && item.designOutdated && item.status === "building") {
    item.designOutdated = "";
    item.body = appendToSection(item.body, "log", `- ${today}: plan synced with Design changes in building${attribution(actor)}`);
  }
  writeItemFile(repo, item);
  const plan = readPlan(repo, id);
  recordActivity(repo, { source, action: "plan", item: id, summary: `Plan ${sync ? "synced" : existed ? "rewritten" : "written"} (${plan.tasks.length} tasks, ${plan.tests.length} tests)`, now });
  const after = readItem(repo, id);
  return { ok: true, id, file: plan.file, created: !existed, plan_seq: designSeq, tasks: plan.tasks.length, tests: plan.tests.length, issues: plan.issues, progress: after.progress, alert: cardAlert(repo, after) };
}

// Rewrites one checkbox section of plan.md and records the progress on the card.
function writePlanChange(repo, { id, item, cp, doc, split, summary, source, now, action }) {
  const today = todayIso(now);
  writeFileAtomic(cp.plan, stringifyFrontmatter(doc.data, joinSections(split), PLAN_KEY_ORDER));
  // Last change, kept in the card (Git-tracked) so steps_stale does not depend on the cache.
  item.extra = { ...(item.extra || {}), steps_at: today };
  item.updated_at = today;
  writeItemFile(repo, item);
  recordActivity(repo, { source, action, item: id, summary, now });
}

function openPlan(repo, id) {
  const item = readItem(repo, id);
  const cp = cardPaths(repo, id);
  const doc = readPlanFile(cp);
  if (!doc.exists) throw new Error(`"${id}" has no Plan yet (${cp.rel.plan}): write it first with kondo plan ${id} --text "..." (or --file).`);
  return { item, cp, doc, split: planSplit(doc.body).split };
}

// Marks one task (a checkbox of the Tasks section) skipped, with its reason, in place.
function skipTaskLine(section, target, why) {
  const reason = oneLine(why);
  if (!reason) throw new Error('Skipping a task needs --why "..." saying why it is not needed.');
  assertShort(reason, LIMITS.note, "The reason");
  section.lines[target.lineIdx] = `${target.prefix}[x]${target.space}~~${target.text}~~ — skipped: ${reason}`;
  return reason;
}

// The Plan body with the given skips applied ([{ task: <n|text>, why }]), without writing it.
// Each skip names the task by index (or text) and, from the board, also by its text: the task at that
// index must still have it. A task already skipped with the same reason counts as done (a retried
// delivery); with another reason it is refused.
function planWithSkips(repo, id, skips) {
  const { doc, split } = openPlan(repo, id);
  // The Plan as written must be well formed: the copy below is rewritten (duplicate sections merged), so
  // its own diagnostics would hide those of the file.
  const malformed = planLists(doc.body).issues.filter((i) => i.code === "malformed_plan");
  if (malformed.length) throw new Error(`"${id}" Plan has ${malformed.length} malformed line(s): ${malformed.slice(0, 3).map((i) => i.message).join("; ")}. Fix it with kondo plan ${id} --text "..." (or --file) before delivering.`);
  const section = findSection(split, "tasks");
  if (!section) throw new Error(`"${id}" Plan has no Tasks to skip.`);
  // Indexes refer to the Plan as it is now, so each target is resolved before any line changes.
  const targets = skips.map((sk) => {
    const t = pickCheckbox(checkboxes(section), sk.task, "tasks", id);
    const expected = oneLine(sk.text);
    if (expected && t.text !== expected) throw new Error(`Task ${sk.task} of "${id}" is now "${shortClip(t.text, 60)}", not "${shortClip(expected, 60)}": the Plan changed; reload it and try again.`);
    return t;
  });
  if (new Set(targets.map((t) => t.lineIdx)).size !== targets.length) throw new Error("The same task is skipped twice.");
  const texts = [];
  skips.forEach((sk, i) => {
    const t = targets[i];
    if (t.skipped) {
      if (t.why === oneLine(sk.why)) return; // already skipped for this reason: satisfied
      throw new Error(`Task "${t.text}" is already skipped (— skipped: ${t.why}).`);
    }
    skipTaskLine(section, t, sk.why);
    texts.push(t.text);
  });
  return { doc, body: joinSections(split), texts };
}

// Steps are the Tasks of plan.md: add one; mark one doing, done or back to do; or skip one with a reason
// (by 1-based index or substring). A mark that changes nothing writes nothing.
function updateStepImpl(repo, { id, add = "", doing, done, undo, skip, why = "", source = "cli", now = new Date() }) {
  const { item, cp, doc, split } = openPlan(repo, id);
  let summary;
  if (add && oneLine(add)) {
    const section = ensureSection(split, "tasks");
    while (section.lines.length && !section.lines.at(-1).trim()) section.lines.pop();
    section.lines.push(`- [ ] ${oneLine(add)}`);
    summary = `Task added: ${shortClip(add, 70)}`;
  } else if (doing !== undefined || done !== undefined || undo !== undefined || skip !== undefined) {
    const section = findSection(split, "tasks");
    const list = checkboxes(section);
    const query = [skip, doing, done, undo].find((q) => q !== undefined);
    const target = pickCheckbox(list, query, "tasks", id);
    const before = section.lines[target.lineIdx];
    if (skip !== undefined) {
      const reason = skipTaskLine(section, target, why);
      summary = `Task skipped: ${shortClip(target.text, 50)} — ${shortClip(reason, 40)}`;
    } else {
      const mark = doing !== undefined ? "/" : done !== undefined ? "x" : " ";
      section.lines[target.lineIdx] = `${target.prefix}[${mark}]${target.space}${target.text}`;
      summary = `Task ${mark === "x" ? "done" : mark === "/" ? "started" : "reopened"}: ${shortClip(target.text, 70)}`;
    }
    if (section.lines[target.lineIdx] === before) {
      return { ok: true, id, steps: item.steps, progress: item.progress, unchanged: true, alert: cardAlert(repo, item) };
    }
  } else {
    throw new Error('Pass --add <text>, --doing <n|text>, --done <n|text>, --undo <n|text> or --skip <n|text> --why "...".');
  }
  writePlanChange(repo, { id, item, cp, doc, split, summary, source, now, action: "step" });
  const after = readItem(repo, id);
  return { ok: true, id, steps: after.steps, progress: after.progress, alert: cardAlert(repo, after) };
}

// Tests of plan.md: --pass <n> with the evidence ("<command> → <result>"), or --undo <n> back to pending.
function updateTestImpl(repo, { id, pass, undo, keep, evidence = "", why = "", source = "cli", now = new Date() }) {
  const { item, cp, doc, split } = openPlan(repo, id);
  const actions = [pass, undo, keep].filter((x) => x !== undefined).length;
  if (actions !== 1) throw new Error('Pass exactly one of --pass <n|text> --evidence "...", --keep <n|text> --why "...", or --undo <n|text>.');
  const section = findSection(split, "tests");
  const list = checkboxes(section).map((c) => ({ ...c, text: c.text.replace(EVIDENCE_RE, "").replace(STALE_TEST_RE, "").replace(KEPT_TEST_RE, "").trim() }));
  const query = pass !== undefined ? pass : keep !== undefined ? keep : undo;
  const target = pickCheckbox(list, query, "tests", id);
  const before = section.lines[target.lineIdx];
  let summary;
  if (keep !== undefined) {
    const reason = oneLine(why);
    if (!reason) throw new Error('Keeping a stale test needs --why "..." saying why it is not affected by this round.');
    assertShort(reason, LIMITS.note, "The reason");
    const staleM = before.match(STALE_TEST_RE);
    const hasEv = Boolean(target.done && before.match(EVIDENCE_RE));
    if (!staleM && !hasEv) throw new Error(`Test "${target.text}" is not stale from a previous round; pass it with --pass --evidence instead.`);
    const round = staleM ? Number(staleM[1]) : (Number(item.rework) || 0) + 1;
    section.lines[target.lineIdx] = `${target.prefix}[x]${target.space}${target.text} — kept (round ${round}): ${reason}`;
    summary = `Test kept: ${shortClip(target.text, 50)} — ${shortClip(reason, 40)}`;
  } else if (pass !== undefined) {
    const ev = parseEvidence(evidence);
    if (!ev) throw new Error('A passed test needs --evidence "<command> → <result>" (what was run and what it showed).');
    assertShort(`${ev.command} → ${ev.result}`, LIMITS.note, "The evidence");
    section.lines[target.lineIdx] = `${target.prefix}[x]${target.space}${target.text} — evidence: ${ev.command} → ${ev.result}${formatEvidenceSuffix(repo)}`;
    summary = `Test passed: ${shortClip(target.text, 50)} — ${shortClip(ev.result, 40)}`;
  } else {
    section.lines[target.lineIdx] = `${target.prefix}[ ]${target.space}${target.text}`;
    summary = `Test reopened: ${shortClip(target.text, 70)}`;
  }
  const plan = () => readPlan(repo, id);
  if (pass !== undefined || undo !== undefined) assertDodWitnessed(repo, id);
  if (section.lines[target.lineIdx] === before) {
    if (pass !== undefined) recordTestMark(repo, id, target.text, now);
    const p = plan();
    return { ok: true, id, tests: p.tests, passed: p.tests.filter((t) => t.done && t.evidence && !t.stale).length, kept: p.tests.filter((t) => t.kept).length, total: p.tests.length, unchanged: true, alert: cardAlert(repo, item) };
  }
  writePlanChange(repo, { id, item, cp, doc, split, summary, source, now, action: "test" });
  if (pass !== undefined) recordTestMark(repo, id, target.text, now);
  else if (undo !== undefined) clearTestMark(repo, id, target.text);
  const p = plan();
  return { ok: true, id, tests: p.tests, passed: p.tests.filter((t) => t.done && t.evidence && !t.stale).length, kept: p.tests.filter((t) => t.kept).length, total: p.tests.length, alert: cardAlert(repo, readItem(repo, id)) };
}

function nextRank(repo) {
  const ranks = readItems(repo).filter((i) => i.status === "ready" && i.rank !== null).map((i) => i.rank);
  return ranks.length ? Math.max(...ranks) + 1 : 1;
}

// Allowed moves. Anything not listed here is refused; forward moves go one stage at a time.
const TRANSITIONS = {
  idea: ["shaping", "archived"],
  shaping: ["idea", "ready", "archived"],
  ready: ["shaping", "building", "archived"],
  building: ["ready", "review", "archived"],
  review: ["building", "done", "archived"],
  done: ["building", "archived"],
  archived: ["idea", "shaping"],
};

export function allowedMoves(status) {
  return TRANSITIONS[status] || [];
}

// Info lines written by merge itself; they never count as "what was checked".
export const AUTO_NOTE_PREFIX = "merged from ";

function hasVerificationNote(item) {
  const since = item.stageSince || stageSinceFromLog(item.log || [], item.status, item.created_at);
  // Only an info line (or an untyped legacy note) says what was checked; watches and discussions do not.
  return (item.notes || []).some((n) => {
    const entry = parseMemoryLine(n, "info");
    if (entry.type !== "info" || entry.struck || entry.text.startsWith(AUTO_NOTE_PREFIX)) return false; // merge lines are not a check
    if (!since) return true;
    return Boolean(entry.date && entry.date >= since);
  });
}

// The transition gates, in one place. CLI, board buttons and drag-and-drop all go through here.
//   idea|archived -> shaping   the user's acceptance and a one-line problem (summary)
//   shaping -> ready           no open questions, a Design up to date, a Plan written (Goal and a task)
//                              and not older than the Design
//   ready -> building          the Plan up to date with at least one task and one test; within the building
//                              WIP and review not over its limit, or force + reason
//   building -> review         a delivery ref, a note on what was checked, every task done or skipped with a
//                              reason, every test passed with evidence, Design and Plan up to date (a Design
//                              rewritten under the work: the user's choice to deliver the implemented scope)
//   review -> done             the user's approval
//   back / archive             a reason; archived --superseded-by <new> is the user's (the new card follows)
// Returns { problems, forced, delivery }: an empty problems list means the move may happen.
// The WIP limits come from .kondo/config only; --wip never loosens a gate.
// planBody: the Plan as it would be after this move's skips (see moveItem), judged instead of the file.
export function evaluateTransition(repo, item, to, { actor, ref = "", noRef = false, note = "", force = false, why = "", supersededBy = "", planBody, rework = false, incomplete = false } = {}) {
  const from = item.status;
  const id = item.id;
  const problems = [];
  const who = actor || { by: "agent", via: "cli", quote: "" };
  let forced = false;
  let delivery = item.delivery || "";
  let dodNote = "";
  let dodLog = "";
  let dodMark = null;
  if (rework && (from !== "review" || to !== "building")) {
    return { problems: ["--rework only applies to review -> building."], forced, delivery };
  }
  if (rework) {
    if (item.designOutdated && who.by !== "user") problems.push(userOnlyMessage(`The Design of "${id}" changed during review. Treating this change as same-scope rework`));
    delivery = "";
  }
  if (item.hold) return { problems: [`"${id}" is on hold. Release it first (kondo set ${id} --release --user-said "...").`], forced, delivery };
  if (from === to) return { problems: [`"${id}" is already ${to}.`], forced, delivery };
  if (!allowedMoves(from).includes(to)) {
    if (to === "done" && from === "building") {
      return { problems: [`Cannot move "${id}" from building to done: deliver first (kondo move ${id} review --ref commit:<sha> --note "..."), then the user approves it (kondo move ${id} done --user-said "...").`], forced, delivery };
    }
    return { problems: [`Cannot move "${id}" from ${from} to ${to}. Allowed: ${allowedMoves(from).join(", ") || "none"}.`], forced, delivery };
  }
  const cleanNote = oneLine(note);
  // A merged card lives in its target's folder: it is not reopened (a new card can follow the target).
  if (item.mergedInto) {
    return { problems: [`"${id}" was merged into "${item.mergedInto}" (${cardPaths(repo, id).rel.dir}); it stays archived. Open a new card that follows "${item.mergedInto}" instead.`], forced, delivery };
  }

  if (to === "shaping" && (from === "idea" || from === "archived")) {
    if (who.by !== "user") problems.push(userOnlyMessage(`Accepting "${id}" into shaping`));
    const summary = String(item.summary || "");
    if (!summary.trim()) problems.push(`"${id}" needs the problem in one line first (set ${id} --summary "...").`);
    else if (/\n/.test(summary)) problems.push(`"${id}" summary must be one line (the problem).`);
  }

  // Nothing becomes ready with open questions (shaping -> ready and building -> ready alike).
  if (to === "ready" && item.openQuestions.length) {
    problems.push(`"${id}" still has ${item.openQuestions.length} open question(s). Answer them first.`);
  }
  const docs = () => (docsCache ||= docState(repo, item, { planBody }));
  let docsCache = null;
  const designProblem = () => {
    const d = docs().design;
    if (!d.exists) return `"${id}" has no Design: run kondo shape ${id} --text "..." (or --file).`;
    if (d.outdated) return `"${id}" Design is outdated (${d.changes} change(s) since it was written: ${d.since.slice(0, 3).join(", ")}): update it with kondo shape ${id} --text "..." (or --file), or kondo shape ${id} --mark --note "..." if it still holds.`;
    return "";
  };
  const planOutdated = () => (docs().plan.outdated ? `"${id}" Plan is older than its Design (plan_seq ${docs().plan.seq} < design_seq ${docs().design.seq}): ${item.inRework ? `check the tasks and run kondo plan ${id} --sync` : `rewrite it with kondo plan ${id} --text "..." (or --file)`}.` : "");
  if (to === "ready" && from === "shaping") {
    const cp = cardPaths(repo, id);
    const dp = designProblem();
    if (dp) problems.push(dp);
    const plan = docs().plan;
    if (!plan.exists) problems.push(`"${id}" needs a Plan before ready (${cp.rel.plan}): kondo plan ${id} --text "..." (or --file).`);
    else if (!plan.written) problems.push(`"${id}" Plan needs a Goal and at least one task (${cp.rel.plan}): kondo plan ${id} --text "..." (or --file).`);
    else if (planOutdated()) problems.push(planOutdated());
  }

  if (from === "ready" && to === "building") {
    const plan = docs().plan;
    if (!plan.exists) problems.push(`"${id}" has no Plan (${plan.file}): kondo plan ${id} --text "..." (or --file).`);
    else {
      if (planOutdated()) problems.push(planOutdated());
      if (!plan.tasks.length || !plan.tests.length) problems.push(`"${id}" Plan needs at least one task and one test before building (${plan.tasks.length} task(s), ${plan.tests.length} test(s)): kondo plan ${id} --text "..." (or --file).`);
    }
    const limits = readConfig(repo).wip;
    const all = readItems(repo);
    const others = all.filter((i) => i.status === "building" && i.id !== id);
    const reviews = all.filter((i) => i.status === "review");
    const full = [];
    if (others.length >= limits.building) {
      full.push(`WIP is full: ${others.length}/${limits.building} building (${others.map((i) => i.id).join(", ")}). Finish something first`);
    }
    if (reviews.length > limits.review) {
      full.push(`${reviews.length} deliveries are waiting for review (limit ${limits.review}: ${reviews.map((i) => i.id).join(", ")}). Ask the user to review them first`);
    }
    if (full.length) {
      const reason = oneLine(why);
      if (force && reason) forced = true;
      else if (force) problems.push('--force needs --why "..." (the reason goes to the Log).');
      else problems.push(`${full.join(". ")}, or pass --force --why "...".`);
    }
  }

  if (to === "review") {
    // Sent back before: the old delivery and notes were for the earlier round, so this move must
    // bring its own ref (or --no-ref) and its own note.
    const resubmit = item.inRework || parseLog(item.log).some((e) => e.to === "review" || e.from === "review");
    const cleanRef = normalizeDeliveryRef(ref);
    if (cleanRef) {
      const problem = deliveryProblem(repo, cleanRef);
      if (problem) problems.push(problem);
      else delivery = cleanRef;
    } else if (noRef) {
      if (!cleanNote) problems.push("--no-ref needs --note explaining what was delivered.");
      else delivery = NO_DELIVERY;
    } else if (resubmit) {
      problems.push(`"${id}" was sent back from review before: resubmitting needs a fresh --ref commit:<sha> (or PR#n), or --no-ref --note "...", in this move.`);
    } else if (!item.delivery) {
      problems.push(`Moving to review needs --ref commit:<sha> (or PR#n), or --no-ref --note "...".`);
    } else if (item.delivery !== NO_DELIVERY) {
      // The stored ref is checked like a new one (it may have been edited by hand).
      delivery = normalizeDeliveryRef(item.delivery);
      const problem = deliveryProblem(repo, delivery);
      if (problem) problems.push(`Stored delivery is not usable: ${problem} Pass --ref with a valid one.`);
    }
    if (resubmit && !cleanNote) {
      problems.push(`Resubmitting "${id}" to review needs --note "..." on what was checked in this round (older notes do not count).`);
    } else if (!cleanNote && !hasVerificationNote(item)) {
      problems.push(`Moving "${id}" to review needs a note on what was checked: pass --note "..." or add one with kondo note ${id} --note "...".`);
    }
    const plan = docs().plan;
    const tasks = plan.tasks;
    if (item.inRework && !tasks.length) problems.push(`Rework ${item.rework} needs at least one task: kondo step ${id} --add "...".`);
    const open = tasks.filter((s) => !s.done);
    if (open.length) {
      problems.push(`${open.length} task(s) still open (${open.map((s) => s.text).slice(0, 3).join("; ")}): mark them with step --done <n> or skip them with step --skip <n> --why "...".`);
    }
    // A task skipped without a reason is not closed.
    const unexplained = tasks.filter((s) => s.skipped && !String(s.why || "").trim());
    if (unexplained.length) {
      problems.push(`${unexplained.length} task(s) skipped without a reason (${unexplained.map((s) => s.text).slice(0, 3).join("; ")}): skip them again with step --skip <n> --why "...".`);
    }
    const unproven = plan.tests.filter((t) => !testReadyForDelivery(t));
    if (unproven.length) {
      const staleN = unproven.filter((t) => t.stale).length;
      const hint = staleN
        ? `renew stale test(s) with kondo test ${id} --pass <n> --evidence "..." or keep with kondo test ${id} --keep <n> --why "not affected by this round"`
        : `kondo test ${id} --pass <n> --evidence "<command> → <result>"`;
      problems.push(`${unproven.length} test(s) without evidence (${unproven.map((t) => t.text).slice(0, 3).join("; ")}): ${hint}.`);
    }
    if (from === "building") {
      const dp = designProblem();
      if (dp) problems.push(dp);
      if (!plan.exists) problems.push(`"${id}" has no Plan (${plan.file}).`);
      else {
        const malformed = plan.issues.filter((i) => i.code === "malformed_plan");
        if (malformed.length) problems.push(`"${id}" Plan has ${malformed.length} malformed line(s): ${malformed.slice(0, 3).map((i) => i.message).join("; ")}. Fix it with kondo plan ${id} --text "..." (or --file).`);
        if (!plan.tests.length) problems.push(`"${id}" Plan has no tests (a ## Tests section with at least one "- [ ] ..." line): what proves the delivery? kondo plan ${id} --text "..." (or --file).`);
      }
      // The Design was rewritten under this work: only the user decides to deliver the implemented scope
      // (the Plan describes it); otherwise the card is archived as superseded by a follow-up.
      if (item.designOutdated) {
        if (who.by !== "user") problems.push(`The Design of "${id}" changed during ${item.designOutdated}. Propose a follow-up card (kondo new <new> ..., kondo link <new> --follows ${id}) and ask the user to choose: deliver the implemented scope (kondo move ${id} review --user-said "...") or archive this card (kondo move ${id} archived --superseded-by <new> --user-said "...").`);
      } else if (planOutdated()) problems.push(planOutdated());
      // kondo 2.2: the Definition of done (rules, library, persona; see dod.mjs). --incomplete only here.
      const dod = dodGate(repo, item, { incomplete, why, delivery, planBody });
      problems.push(...dod.problems);
      dodNote = dod.note;
      dodLog = dod.log || "";
      dodMark = dod.mark || null;
    }
  }
  if (incomplete && !(from === "building" && to === "review")) problems.push("--incomplete goes with move <id> review, out of building.");

  if (to === "done" && !item.delivery) {
    // Same as review: --no-ref needs the note and stores "none", so check passes right after.
    if (!noRef) problems.push(`"${id}" has no delivery ref. Record it with set --delivery or pass --no-ref --note.`);
    else if (!cleanNote) problems.push("--no-ref needs --note explaining what was delivered.");
    else delivery = NO_DELIVERY;
  }
  if (to === "done") {
    if (item.checkoutChanged) problems.push("Checkout changed since delivery. Return to building and verify again before approving.");
    if (who.by !== "user") problems.push(userOnlyMessage(`Moving "${id}" to done (approving the delivery)`));
  }

  // Archiving a card whose Design was rewritten under the work ends the user's choice: it is the user's.
  if (to === "archived" && item.designOutdated && !supersededBy && who.by !== "user") {
    problems.push(userOnlyMessage(`The Design of "${id}" changed during ${item.designOutdated}; archiving it`));
  }
  // Archived as superseded: the user's call; the new card follows this one.
  if (supersededBy) {
    if (to !== "archived") problems.push("--superseded-by goes with move <id> archived.");
    else if (who.by !== "user") problems.push(userOnlyMessage(`Archiving "${id}" as superseded by "${supersededBy}"`));
    if (supersededBy === id) problems.push(`"${id}" cannot supersede itself.`);
    else if (!locateCard(repo, supersededBy)) problems.push(`--superseded-by "${supersededBy}" is not a card: create it first (kondo new ${supersededBy} ...).`);
  }

  if (needsReason(from, to) && !cleanNote && !supersededBy) {
    problems.push(`Moving "${id}" from ${from} to ${to} needs --note saying why.`);
  }
  return { problems, forced, delivery, dodNote, dodLog, dodMark };
}

// Snapshot the reviewed files before replacing the working Plan. A legacy review may have no
// Plan or Design yet. Never invent their contents or replace a previous snapshot.
function writeRework(repo, item, today) {
  const cp = cardPaths(repo, item.id);
  const folder = path.join(cp.refs, `rework-${item.extra.rework}`);
  resolveInsideRepo(repo, cp.refs);
  const files = [cp.card, cp.plan, cp.design].filter((file) => fs.existsSync(file));
  for (const file of files) resolveInsideRepo(repo, file);
  const plan = readPlanFile(cp);
  const { split } = planSplit(plan.body);
  const roundNum = Number(item.extra.rework);
  const tasksSec = ensureSection(split, "tasks");
  const doneLines = [];
  const openLines = [];
  for (const task of checkboxes(tasksSec)) {
    const line = tasksSec.lines[task.lineIdx];
    if (task.done) doneLines.push(line);
    else openLines.push(line);
  }
  tasksSec.lines = openLines;
  if (doneLines.length) appendRoundTasks(ensureSection(split, "previous-rounds"), roundNum, doneLines);
  const tests = ensureSection(split, "tests");
  for (const test of checkboxes(tests)) {
    let base = test.text.replace(EVIDENCE_RE, "").replace(STALE_TEST_RE, "").replace(KEPT_TEST_RE, "").trim();
    const ev = test.text.match(EVIDENCE_RE);
    const staleNote = ev ? ev[1].trim() : "";
    tests.lines[test.lineIdx] = `${test.prefix}[ ]${test.space}${base} — stale (round ${roundNum})${staleNote ? `: ${staleNote}` : ""}`;
  }
  fs.mkdirSync(cp.refs, { recursive: true });
  fs.mkdirSync(folder);
  let reset = false;
  try {
    for (const file of files) fs.copyFileSync(file, path.join(folder, path.basename(file)), fs.constants.COPYFILE_EXCL);
    if (plan.exists) {
      writeFileAtomic(cp.plan, stringifyFrontmatter({ ...plan.data, updated: today }, joinSections(split), PLAN_KEY_ORDER));
      reset = true;
    }
    return writeItemFile(repo, item);
  } catch (err) {
    if (reset) writeFileAtomic(cp.plan, plan.raw);
    fs.rmSync(folder, { recursive: true, force: true });
    throw err;
  }
}

// Moves an item after its gate passes; the Log line records who moved it and how.
function moveItemImpl(
  repo,
  { id, to, ref = "", noRef = false, note = "", rank, force = false, why = "", supersededBy = "", skips = [], rework = false, incomplete = false, userSaid, source = "cli", now = new Date() }
) {
  assertSlug(id, "item id");
  assertEnum(to, STATUSES, "status");
  if (supersededBy) assertSlug(supersededBy, "--superseded-by");
  const item = readItem(repo, id);
  const from = item.status;
  const actor = resolveActor({ source, userSaid });
  // Recover a half-written delivery: the card reached Review, but confirming dod.json was interrupted.
  if (from === "review" && to === "review" && dodHasPendingDelivery(repo, item)) {
    dodConfirmDelivery(repo, { id });
    const after = readItem(repo, id);
    return { ok: true, id, from: "building", to: "review", by: actor.by, via: actor.via, forced: false, delivery: after.delivery, supersededBy: null, file: after.file, item: after, alert: cardAlert(repo, after), deliveredScope: 0, undelivered: [], followUps: [], recovered: true };
  }
  // Skips that go with a delivery are one write with the move: applied to a copy of the Plan, judged by
  // the gate on that copy, and written (with the move, in the same lock) only if the gate passes.
  const list = Array.isArray(skips) ? skips.filter(Boolean) : [];
  let skipped = null;
  if (list.length) {
    if (to !== "review") throw new Error("Skipping tasks with a move goes with move <id> review.");
    skipped = planWithSkips(repo, id, list.map((sk) => ({ task: sk.task, text: sk.text, why: sk.why })));
  }
  const gate = evaluateTransition(repo, item, to, { actor, ref, noRef, note, force, why, supersededBy, rework, incomplete, planBody: skipped ? skipped.body : undefined });
  if (gate.problems.length) throw new Error(gate.problems.join(" "));
  if (to === "review" && gate.delivery === "checkout") {
    const fp = checkoutFingerprint(repo);
    if (!fp.hashed) throw new Error("The checkout has no file changes outside .kondo/ to deliver (submodules are not fingerprinted). Deliver with --ref commit:<sha>, PR#n or --no-ref --note \"...\".");
    item.checkoutHash = fp.hash;
    item.checkoutPaths = fp.paths;
  }
  const today = todayIso(now);
  if (skipped && skipped.texts.length) {
    writeFileAtomic(cardPaths(repo, id).plan, stringifyFrontmatter(skipped.doc.data, skipped.body, PLAN_KEY_ORDER));
    item.extra = { ...(item.extra || {}), steps_at: today };
    recordActivity(repo, { source, action: "step", item: id, summary: `${skipped.texts.length} task(s) skipped on delivery: ${shortClip(skipped.texts.join("; "), 60)}`, now });
  }
  let successor = null;
  if (supersededBy) {
    successor = readItem(repo, supersededBy);
    const items = new Map(readItems(repo, { merged: true }).map((i) => [i.id, i]));
    if (!hasConfirmed(successor, item, "follows")) {
      // A follows link already proposed between the two is confirmed (the user said so in this move).
      const pending = pendingHolder(successor, item, "follows") === successor;
      if (pending) successor.linksPending = successor.linksPending.filter((l) => !(l.type === "follows" && l.id === id));
      assertLinkable(items.set(successor.id, successor), successor, item, "follows");
      addEdge(successor, item, "follows");
      linkLog(successor, today, pending ? "confirmed" : "added", "follows", id, actor, `supersedes "${id}"`);
    }
  }
  const cleanNote = [oneLine(note), supersededBy ? `superseded by ${supersededBy}` : ""].filter(Boolean).join("; ");
  // Delivering or approving with the Design rewritten under the work is the user's choice (the gate
  // asked for it); archiving ends it too.
  const endsDesignChoice = Boolean(item.designOutdated) && ["review", "done", "archived"].includes(to);
  const deliveredScope = endsDesignChoice && to === "review" ? `delivers the implemented scope (Design changed during ${item.designOutdated})` : "";
  if (endsDesignChoice) item.designOutdated = "";
  // The choice is recorded structurally: the seq the delivery covers (see scopeSeq).
  if (endsDesignChoice && ["review", "done"].includes(to)) item.deliveredScope = cardSeq(item);
  else if (to === "building" || to === "archived") item.deliveredScope = 0;
  item.status = to;
  item.delivery = gate.delivery;
  if (to === "ready") {
    item.rank = rank !== undefined && rank !== "" ? Number(rank) : item.rank ?? nextRank(repo);
  } else if (to !== "building") {
    item.rank = to === "shaping" || to === "idea" ? null : item.rank;
  }
  if (to === "done" || to === "archived") {
    item.next = "";
    item.blocked = "";
  }
  // The next step of the build is over once delivered: what comes next is the user's review.
  if (to === "review") item.next = "";
  let round = "";
  if (rework) {
    const n = item.rework + 1;
    item.extra = { ...item.extra, rework: n, rework_from_seq: cardSeq(item), steps_at: today };
    item.designOutdated = "";
    item.checkoutHash = "";
    item.checkoutPaths = null;
    item.next = cleanNote;
    item.extra = { ...item.extra, next_at: (now instanceof Date ? now : new Date(now)).toISOString() };
    item.blocked = "";
    round = `rework ${n} started (previous delivery: refs/rework-${n}/)`;
  } else if (item.inRework && to === "review") {
    const count = item.memory.filter((entry) => entry.type === "decision" && entry.seq > Number(item.extra.rework_from_seq)).length;
    round = `rework ${item.rework} closed: ${count} decision(s), ${item.steps.length} task(s), ${readPlan(repo, id).tests.length} test(s)`;
  }
  const logNote = [cleanNote, round, deliveredScope, gate.forced ? `WIP override: ${oneLine(why)}` : "", gate.dodNote || ""].filter(Boolean).join("; ");
  // kondo 2.2: the "no .kondo/project/" waiver in a Log line of its own, right before the move's line
  // (which keeps its exact form and stays the last one).
  if (gate.dodLog) item.body = appendToSection(item.body, "log", `- ${today}: ${gate.dodLog}`);
  item.body = logStatus(item.body, today, from, to, logNote, actor, { force: gate.forced });
  item.updated_at = today;
  const deliveringFromBuilding = from === "building" && to === "review";
  if (deliveringFromBuilding) {
    item.extra = { ...(item.extra || {}), dod_version: "2.2" };
    dodPrepareDelivery(repo, { id, item, mark: gate.dodMark, delivery: gate.delivery, incomplete, why, planBody: skipped ? skipped.body : undefined, now });
    if (process.env.KONDO_TEST_FAIL_AT === "move_after_prepare") throw new Error("Simulated failure after preparing delivery.");
  }
  const rel = rework ? writeRework(repo, item, today) : writeItemFile(repo, item);
  if (successor) writeItemFile(repo, successor);
  if (deliveringFromBuilding) {
    if (process.env.KONDO_TEST_FAIL_AT === "move_after_card") throw new Error("Simulated failure after writing card in review.");
    dodConfirmDelivery(repo, { id });
  } else {
    dodAfterMove(repo, { id, from, to, incomplete, why, source, now }); // kondo 2.2: fixes chosen in review
  }
  recordActivity(repo, { source, action: "move", item: id, summary: `${from} -> ${to}${logNote ? ` — ${shortClip(logNote, 60)}` : ""}`, now });
  const after = readItem(repo, id);
  // Delivering the implemented scope: the decisions it leaves out, so the agent records where they went.
  const delivering = endsDesignChoice && ["review", "done"].includes(to);
  const undelivered = delivering ? undeliveredDecisions(repo, after).map((e) => ({ id: e.id, seq: e.seq, text: e.text })) : [];
  const followUps = delivering ? deliveredScopeInfo(repo, after)?.followUps || [] : [];
  return { ok: true, id, from, to, by: actor.by, via: actor.via, forced: gate.forced, delivery: item.delivery, supersededBy: supersededBy || null, file: rel, item: after, alert: cardAlert(repo, after), deliveredScope: delivering ? after.deliveredScope : 0, undelivered, followUps };
}

// --- Dates -----------------------------------------------------------------------------------

function daysBetween(isoA, isoB) {
  if (!isoA || !isoB) return null;
  const a = Date.parse(`${isoA}T00:00:00Z`);
  const b = Date.parse(`${isoB}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.floor((b - a) / 86400000);
}

// --- Check -----------------------------------------------------------------------------------

function lastActivity(repo, item) {
  const dates = [item.updated_at].filter(Boolean);
  const gitDate = gitLastModifiedDate(repo, item.file);
  if (gitDate) dates.push(gitDate);
  return dates.sort().at(-1) || "";
}

// A Plan follows the fixed outline (Goal, Approach, Tasks, Tests) and stays short.
export function planShapeIssues(text) {
  const issues = [];
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const split = splitSections(parseFrontmatter(String(text || "")).body, PLAN_SCHEMA);
  const headings = split.sections.map((sec) => sec.heading.replace(/^##\s+/, "").trim());
  if (lines.length > LIMITS.planLines) issues.push({ code: "plan_too_long", message: `${lines.length} lines (limit ${LIMITS.planLines})` });
  if (headings.length > LIMITS.planSections) issues.push({ code: "plan_too_many_sections", message: `${headings.length} sections (limit ${LIMITS.planSections})` });
  const outside = split.sections.filter((sec) => !sec.key).map((sec) => sec.heading.replace(/^##\s+/, "").trim());
  if (outside.length) {
    issues.push({ code: "plan_outline", message: `sections outside ${PLAN_SECTIONS.join(" / ")}: ${outside.slice(0, 4).join("; ")}${outside.length > 4 ? "; …" : ""}` });
  }
  return issues;
}

// Thresholds (days) for the drift warnings.
export const STALE = { review: 7, idea: 30, steps: 3, areaIdle: AREA_IDLE_DAYS, linkPending: 7, inbox: 7 };

// The card files of one commit, by card id (top level or under any merged/ folder): Map(id -> rel path).
function cardFilesAt(repo, rev) {
  const out = gitExec(repo, ["ls-tree", "-r", "--name-only", rev, "--", `${KONDO_DIR}/cards`]);
  const byId = new Map();
  for (const rel of (out || "").split("\n").filter(Boolean)) {
    const posix = toPosixPath(rel);
    if (isCardFileRel(posix.slice(KONDO_DIR.length + 1))) byId.set(path.posix.basename(posix, ".md"), posix);
  }
  return byId;
}

// The commits whose lines a working tree legitimately brings without a local witness: HEAD, and, while a
// merge, cherry-pick, revert or rebase is in progress, the commits being brought in (MERGE_HEAD may list
// several). Lines that came from another clone through a finished merge are in HEAD already.
export function baselineRevs(repo) {
  const revs = ["HEAD"];
  for (const ref of ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "REBASE_HEAD"]) {
    const file = gitExec(repo, ["rev-parse", "--path-format=absolute", "--git-path", ref]);
    if (!file || !fs.existsSync(file)) continue;
    for (const sha of fs.readFileSync(file, "utf8").split(/\s+/).filter((x) => /^[0-9a-f]{7,64}$/.test(x))) revs.push(sha);
  }
  return revs;
}

// Cards whose file differs from git HEAD: Map(current rel path -> { data, body, bodies, untracked }).
// The HEAD version is found by card id, wherever the card lived (a merge moves it under merged/); a card
// absent from HEAD (new, untracked or only staged) is compared with an empty card. `bodies` holds every
// baseline version (HEAD and commits being merged in): a line in any of them is not new.
function itemsChangedSinceHead(repo, items) {
  const changed = new Map();
  if (!gitExec(repo, ["rev-parse", "--verify", "-q", "HEAD"])) return changed;
  const isCard = (rel) => isCardFileRel(toPosixPath(rel).slice(KONDO_DIR.length + 1)); // not design.md, plan.md, refs/
  const touched = new Set();
  const diff = gitExec(repo, ["diff", "--relative", "--name-only", "HEAD", "--", `${KONDO_DIR}/cards`]);
  const others = gitExec(repo, ["ls-files", "--others", "--exclude-standard", "--", `${KONDO_DIR}/cards`]);
  for (const rel of [...(diff || "").split("\n"), ...(others || "").split("\n")].filter(Boolean)) if (isCard(rel)) touched.add(toPosixPath(rel));
  if (!touched.size) return changed;
  const revs = baselineRevs(repo);
  const trees = new Map(revs.map((rev) => [rev, cardFilesAt(repo, rev)]));
  const wanted = items.filter((item) => touched.has(toPosixPath(item.file)));
  const specOf = (rev, id) => {
    const rel = trees.get(rev).get(id);
    return rel ? `${rev}:./${rel}` : null;
  };
  const blobs = gitReadBlobs(repo, [...new Set(wanted.flatMap((item) => revs.map((rev) => specOf(rev, item.id))).filter(Boolean))]);
  const versionAt = (rev, id) => {
    const spec = specOf(rev, id);
    const raw = spec ? blobs.get(spec) : null;
    return raw === null || raw === undefined ? null : parseFrontmatter(raw);
  };
  for (const item of items) {
    const rel = toPosixPath(item.file);
    if (!touched.has(rel)) continue;
    const head = versionAt("HEAD", item.id);
    const bodies = revs.map((rev) => (rev === "HEAD" ? head : versionAt(rev, item.id))).filter(Boolean).map((v) => v.body);
    changed.set(rel, head ? { ...head, bodies, untracked: false } : { data: {}, body: "", bodies, untracked: true });
  }
  return changed;
}

// Lines added to a card since HEAD that only the user's words or kondo itself may write (a Log line, a
// memory line attributed to the user), absent from every baseline version, and that no kondo write witnessed.
function unwitnessedLines(item, head, witness) {
  const seen = witness.byItem.get(item.id) || new Set();
  const known = new Set((head.bodies || [head.body]).flatMap((b) => witnessLines(b).map((x) => x.line)));
  return addedLines(witnessLines(head.body), witnessLines(item.body))
    .filter(({ line }) => !known.has(line))
    .filter(({ key, line }) => key === "log" || parseMemoryLine(line, key === "decisions" ? "decision" : "info").by === "user")
    .filter(({ line }) => !seen.has(lineHash(line)));
}

// Each cycle of confirmed follows links once, as a list of ids starting at its smallest id.
function followsCycles(byId) {
  const cycles = new Map();
  const state = new Map(); // 1 = on the path, 2 = done
  const path_ = [];
  const visit = (id) => {
    state.set(id, 1);
    path_.push(id);
    for (const next of byId.get(id).follows) {
      if (next === id || !byId.has(next)) continue; // self links are broken_link, not cycles
      if (state.get(next) === 1) {
        const loop = path_.slice(path_.indexOf(next));
        const start = loop.indexOf([...loop].sort()[0]);
        const norm = [...loop.slice(start), ...loop.slice(0, start)];
        cycles.set(norm.join(">"), norm);
      } else if (!state.has(next)) visit(next);
    }
    path_.pop();
    state.set(id, 2);
  };
  for (const id of [...byId.keys()].sort()) if (!state.has(id)) visit(id);
  return [...cycles.values()];
}

function lastStepActivity(events, id) {
  return events.filter((e) => e.item === id && e.action === "step").map((e) => e.ts.slice(0, 10)).sort().at(-1) || "";
}

// errors: the ledger is wrong (bad field, missing proof, broken link).
// warnings: the work is drifting (stale, too much at once, gaps in the rules).
// Every card is checked, the merged ones (archived, inside their target's folder) included.
export function checkDrift(repo, { staleDays = 7, wipOverride, now = new Date() } = {}) {
  const p = ensureInitialized(repo);
  const scan = scanCards(repo);
  const items = readItems(repo, { merged: true });
  const today = todayIso(now);
  const errors = [];
  const warnings = [];
  const add = (list, item, code, message) => list.push({ item: item?.id || "", code, message });
  const wip = wipLimits(repo, wipOverride);
  const areaState = readAreas(repo);
  const usesAreas = areaState.areas.some((a) => !a.retired);
  const activity = readAllActivity(repo);
  const changedSinceHead = itemsChangedSinceHead(repo, items);
  const witness = readWitness(repo);
  const byId = new Map(items.map((i) => [i.id, i]));
  // Every memory line by ^id (cards, merged ones too, and the inbox), built once when a Design cites one.
  let memIndex = null;
  const memoryIndex = () => {
    if (memIndex) return memIndex;
    memIndex = new Map();
    for (const e of [...items.flatMap((i) => i.memory), ...listInbox(repo, { all: true }).entries]) if (e.id) memIndex.set(e.id, e);
    return memIndex;
  };
  for (const stray of scan.strays) {
    const rel = toPosixPath(path.relative(p.repo, stray));
    add(errors, null, "stray_folder", `${rel}/ is not a card folder: it needs ${path.basename(stray)}.md inside (and a lowercase id as its name)`);
  }
  for (const loop of followsCycles(byId)) add(errors, byId.get(loop[0]), "follows_cycle", `follows cycle: ${[...loop, loop[0]].join(" -> ")}`);
  for (const item of items) {
    if (item.frontmatterId !== item.id) add(errors, item, "mismatched_id", `frontmatter id "${item.frontmatterId}" differs from the folder name`);
    if (item.hold) {
      const lastHold = item.log.filter(line => /^\d{4}-\d\d-\d\d: hold(?: released)? by=/.test(line)).at(-1) || "";
      if (!ACTIVE_STATUSES.includes(item.status) || !/^\d{4}-\d\d-\d\d: hold by=user via=(board|chat) /.test(lastHold)
          || !lastHold.endsWith(` — ${item.hold}${item.resumeWhen ? "; resume when: " + item.resumeWhen : ""}`)) {
        add(errors, item, "invalid_hold", "A hold needs an active card and the user's matching decision in its Log.");
      }
    }
    const linked = [
      ...item.follows.map((x) => ["follows", x]),
      ...item.related.map((x) => ["related", x]),
      ...item.linksPending.map((l) => [`pending ${l.type}`, l.id]),
    ];
    for (const [kind, other] of linked) {
      if (other === item.id) add(errors, item, "broken_link", `${kind} points to the card itself`);
      else if (!byId.has(other)) add(errors, item, "broken_link", `${kind} "${other}" is not a card in this ledger`);
    }
    for (const l of item.linksPending) {
      const proposed = item.log.map((line) => line.match(new RegExp(`^(\\d{4}-\\d{2}-\\d{2}): link proposed ${l.type} ${l.id}(?:\\s|$)`))?.[1]).filter(Boolean).at(-1);
      const waited = daysBetween(proposed || item.updated_at || item.created_at, today);
      if (waited !== null && waited > STALE.linkPending) add(warnings, item, "link_pending", `${l.type} link to "${l.id}" has waited ${waited} days for the user's confirmation`);
    }
    if (!STATUSES.includes(item.status)) {
      add(errors, item, "invalid_status", `status "${item.status}" is not one of ${STATUSES.join(", ")}`);
      continue;
    }
    if (["review", "done"].includes(item.status)) {
      if (!item.delivery) add(errors, item, "missing_delivery", `${item.status} without a delivery ref`);
      else if (/^commit:/i.test(item.delivery) && !gitCommitExists(repo, item.delivery)) {
        add(errors, item, "broken_commit", `delivery ${item.delivery} is not in git`);
      }
    }
    if (item.delivery === "checkout" && item.status === "review") {
      add(warnings, item, item.checkoutChanged ? "checkout_changed" : "checkout_pending",
        item.checkoutChanged ? "Checkout differs from the delivery or cannot be verified. Record the matching commit or recheck the changes." :
          `Local delivery. After committing, run kondo set ${item.id} --delivery commit:<sha>.`);
    }
    if (item.delivery && !deliveryFormatOk(item.delivery)) {
      add(warnings, item, "invalid_delivery", `delivery "${item.delivery}" is not commit:<sha>, PR#n, tag:<name> or a URL`);
    }
    // Size and outline warnings guide the work still to be done: a done or archived card is history.
    const closed = item.status === "done" || item.status === "archived";
    if (item.plan.exists && !closed) {
      const plan = readPlan(repo, item.id);
      for (const issue of planShapeIssues(plan.text)) add(warnings, item, issue.code, `${plan.file}: ${issue.message}`);
    }
    const custom = splitSections(item.body).sections.filter((sec) => !sec.key).map((sec) => sec.heading.replace(/^##\s+/, ""));
    if (custom.length && !closed) {
      add(warnings, item, "item_custom_sections", `sections outside the card outline (${custom.slice(0, 4).join("; ")}${custom.length > 4 ? "; …" : ""}): move them to ${item.design.file} or ${item.plan.file}`);
    }
    const intro = splitSections(item.body).preamble.join("\n").trim();
    if (intro.length > LIMITS.context && !closed) {
      add(warnings, item, "context_too_long", `free text at the top has ${intro.length} characters (limit ${LIMITS.context}): move detail to ${item.design.file}`);
    }
    const age = ageInStage(item, now);
    if (item.status === "ready" && item.openQuestions.length) {
      add(warnings, item, "ready_with_questions", `ready but ${item.openQuestions.length} question(s) still open`);
    }
    const docs = docState(repo, item);
    if (docs.design.size.warning && !closed) add(warnings, item, "design_long", docs.design.size.warning);
    if (ACTIVE_STATUSES.includes(item.status) && !item.mergedInto) {
      if (docs.design.outdated) {
        add(warnings, item, "design_outdated", `${docs.design.file}: ${docs.design.changes} change(s) since design_seq ${docs.design.seq} (${docs.design.since.slice(0, 3).join(", ")}): update it with kondo shape ${item.id} (or --mark --note "..." if it still holds)`);
      }
      if (item.designOutdated) {
        add(warnings, item, "design_outdated", `the Design was rewritten during ${item.designOutdated}: the user chooses to deliver the implemented scope or to archive the card (move archived --superseded-by <new>)`);
      }
      if (docs.plan.outdated && !docs.plan.frozen) {
        add(warnings, item, "plan_outdated", `${docs.plan.file}: plan_seq ${docs.plan.seq} < design_seq ${docs.design.seq}: rewrite it with kondo plan ${item.id}`);
      }
    }
    if (item.status === "ready" && !docs.plan.written) {
      add(warnings, item, "ready_without_plan", docs.plan.exists
        ? `ready with a Plan without a Goal or tasks (${docs.plan.file}): kondo plan ${item.id} --text "..."`
        : `ready without a Plan (kondo plan ${item.id} --text "..." writes ${docs.plan.file})`);
    }
    if (!closed) {
      for (const issue of docs.plan.issues) add(warnings, item, issue.code, `${docs.plan.file}: ${issue.message.replace("<id>", item.id)}`);
    }
    if (docs.design.exists) {
      for (const ref of new Set([...readDesign(repo, item.id).text.matchAll(MEMORY_ID_RE)].map((m) => m[1]))) {
        const entry = memoryIndex().get(ref);
        if (!entry) add(warnings, item, "design_cites_struck", `${docs.design.file} cites ^${ref}, which is not a memory line of the ledger`);
        else if (entry.struck) add(warnings, item, "design_cites_struck", `${docs.design.file} cites ^${ref}, which was replaced by ^${entry.replacedBy}`);
      }
    }
    if (item.status === "building") {
      // An open task of the Plan is the next step.
      if (!item.next && !item.blocked && !docs.plan.tasks.some((t) => !t.done)) add(warnings, item, "no_next_step", "building without a next step (set --next, or add a task to the Plan)");
      const idle = daysBetween(lastActivity(repo, item), today);
      if (idle !== null && idle > staleDays) add(warnings, item, "stale_building", `building, untouched for ${idle} days`);
      const stepsAt = /^\d{4}-\d{2}-\d{2}$/.test(String(item.extra.steps_at || "")) ? item.extra.steps_at : "";
      const lastMove = [item.stageSince, stepsAt, lastStepActivity(activity, item.id)].filter(Boolean).sort().at(-1) || "";
      const still = lastMove ? daysBetween(lastMove, today) : null;
      if (still !== null && still > STALE.steps) add(warnings, item, "steps_stale", `building for ${still} days without a step marked (step --done / --skip)`);
      const staleNext = staleNextIssue(repo, item, docs, activity);
      if (staleNext) {
        const bits = [
          staleNext.answered ? "next mentions an answered question" : "",
          staleNext.nextAt && staleNext.lastWrite ? "next is older than the latest Plan or step change" : "",
        ].filter(Boolean).join("; ");
        add(warnings, item, "stale_next", bits || "next may be stale");
      }
    }
    if (["building", "review"].includes(item.status)) {
      for (const t of docs.plan.tests) {
        if (t.stale) add(warnings, item, "stale_test_evidence", `test "${shortClip(t.text, 50)}" is stale from rework (round ${t.stale.round})`);
        // Only while building: once delivered, later commits (an integration, other cards) are not this test's.
        else if (item.status === "building" && t.evidence && evidenceRenewalNeeded(repo, t.evidence)) {
          add(warnings, item, "stale_test_evidence", `evidence of "${shortClip(t.text, 50)}" may need renewal (recorded before later project changes)`);
        }
      }
    }
    if (item.status === "review") {
      const waited = age.days ?? daysBetween(item.updated_at, today);
      if (waited !== null && waited > STALE.review) add(warnings, item, "stale_review", `waiting for the user's review for ${waited} days`);
      if (item.openQuestions.length) add(warnings, item, "review_with_questions", `in review with ${item.openQuestions.length} open question(s)`);
    }
    if (item.status === "idea") {
      const idle = daysBetween(lastActivity(repo, item), today);
      if (idle !== null && idle > STALE.idea) add(warnings, item, "stale_idea", `idea untouched for ${idle} days: accept, merge or archive it`);
    }
    if (usesAreas && ACTIVE_STATUSES.includes(item.status) && item.status !== "idea" && !item.area) {
      add(warnings, item, "no_area", "active item without an area (set --area <slug>; shown as Unsorted)");
    }
    if (item.status === "done") {
      // The approval must come after the last entry into review: a reopened card cannot reuse the
      // approval of an earlier cycle.
      const entries = parseLog(item.log);
      const targets = entries.map((e) => e.to);
      const doneIdx = targets.lastIndexOf("done");
      const reviewIdx = targets.lastIndexOf("review");
      const entry = doneIdx >= 0 ? entries[doneIdx] : null;
      const byUser = entry && entry.by === "user" && (entry.via === "board" || (entry.via === "chat" && entry.quote));
      // `kondo approve` records the user's approval of a card that is already done (done -> done, by the
      // user, last in the Log): it settles a card that reached done without one (e.g. before kondo 1.0).
      const addDone = (msg) => add(warnings, item, "done_without_approval", `${msg}. If the user approved it: kondo approve ${item.id} --user-said "..."`);
      const last = entries.at(-1);
      const approvedLater = last && last.from === "done" && last.to === "done" && last.by === "user" && (last.via === "board" || (last.via === "chat" && last.quote));
      if (approvedLater) {
        // approved after the fact
      } else if (!entry) addDone("done without a Log line recording the user's approval");
      else if (doneIdx < reviewIdx) addDone(`done without the user's approval after the last review (${entries[reviewIdx].date}); the approval of ${entry.date} was for an earlier delivery`);
      else if (doneIdx !== entries.length - 1) addDone(`done, but the Log moved on after the approval of ${entry.date} (last: ${entries.at(-1).from} -> ${entries.at(-1).to})`);
      else if (entry.from !== "review") addDone(`moved to done on ${entry.date} from ${entry.from}, not from review`);
      else if (!byUser) addDone(`moved to done on ${entry.date} without the user's approval`);
    }
    const head = changedSinceHead.get(item.file);
    if (head) {
      const forged = unwitnessedLines(item, head, witness);
      if (forged.length) {
        const first = forged[0].line.length > 120 ? `${forged[0].line.slice(0, 119)}…` : forged[0].line;
        const what = `${forged.length} line(s) added since the last commit (Log, or memory attributed to the user) that kondo did not write; first: "${first}"`;
        if (witness.exists) add(warnings, item, "edited_outside_cli", `${what}. Only kondo writes them (kondo capture / answer / move with --user-said): remove the line and record it through the CLI`);
        else add(warnings, item, "unverified_lines", `${what}? No write journal (.kondo/.cache/written.jsonl, absent in a fresh clone), so this cannot be confirmed: check the lines by hand`);
      }
    }
    if (head && !head.untracked) {
      const headStatus = String(head.data.status || "idea");
      // The transitions added since HEAD must form a chain from the HEAD status to the current one.
      const before = [...extractLog(head.body)];
      const added = parseLog(item.log.filter((line) => {
        const i = before.indexOf(line);
        if (i < 0) return true;
        before.splice(i, 1);
        return false;
      }));
      if (headStatus !== item.status || added.length) {
        const chained = added.every((e, i) => i === 0 || e.from === added[i - 1].to);
        if (!added.length || !chained || added[0].from !== headStatus || added.at(-1).to !== item.status) {
          add(warnings, item, "edited_outside_cli", `status changed from ${headStatus} to ${item.status} since the last commit without a Log line (use kondo move)`);
        }
      }
    }
  }
  for (const stage of ["building", "review"]) {
    const list = items.filter((i) => i.status === stage);
    if (list.length > wip[stage]) {
      add(warnings, null, "wip_over", `${list.length} items in ${stage} (limit ${wip[stage]}): ${list.map((i) => i.id).join(", ")}`);
    }
  }
  for (const area of areaState.areas.filter((a) => !a.retired)) {
    const mine = items.filter((i) => i.area === area.slug);
    if (mine.some((i) => ACTIVE_STATUSES.includes(i.status))) continue;
    const last = [area.created_at, ...mine.map((i) => i.updated_at)].filter(Boolean).sort().at(-1) || "";
    const idle = last ? daysBetween(last, today) : null;
    if (idle !== null && idle > STALE.areaIdle) {
      add(warnings, null, "area_idle", `area "${area.slug}" has had no active item for ${idle} days: merge or retire it (area retire ${area.slug} --why "...")`);
    }
  }
  // Memory lines left in the inbox for over a week: one warning with the count and the oldest line.
  const inboxStale = listInbox(repo).entries
    .filter((e) => (daysBetween(e.date, today) ?? 0) > STALE.inbox)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (inboxStale.length) {
    const oldest = inboxStale[0];
    add(warnings, null, "inbox_pending", `${inboxStale.length} inbox line(s) older than ${STALE.inbox} days; the oldest is from ${oldest.date}: file it with kondo inbox file ${oldest.id ? `^${oldest.id}` : "^<id>"} --item <id>`);
  }
  for (const w of projectWarnings(repo)) warnings.push(w);
  for (const w of dodWarnings(repo)) warnings.push(w); // kondo 2.2: the Definition of done (dod.mjs)
  for (const w of warnings) {
    if (STRICT_DOC_WARNINGS.has(w.code) && byId.get(w.item)?.hold) w.message = `Deferred by user (${byId.get(w.item).hold}) · ${w.message}`;
  }
  return { ok: errors.length === 0, repo: p.repo, errors, warnings, wip };
}

// The warnings that fail `check --strict` (with the errors): the ledger was edited around the CLI, a card
// reached done without the user's approval, or a card in ready, building or review has an outdated Design
// or Plan.
const STRICT_WARNINGS = new Set(["edited_outside_cli", "done_without_approval", "project_edited_outside_cli", "library_edited_outside_cli"]);
const STRICT_DOC_WARNINGS = new Set(["design_outdated", "plan_outdated"]);
const STRICT_DOC_STAGES = ["ready", "building", "review"];

export function strictFailures(repo, res) {
  const byId = new Map(readItems(repo, { merged: true }).map((i) => [i.id, i]));
  return res.warnings.filter((w) => STRICT_WARNINGS.has(w.code) || (STRICT_DOC_WARNINGS.has(w.code) && !byId.get(w.item)?.hold && STRICT_DOC_STAGES.includes(byId.get(w.item)?.status)));
}

// --- Status ----------------------------------------------------------------------------------

function byRank(a, b) {
  const ra = a.rank ?? Number.MAX_SAFE_INTEGER;
  const rb = b.rank ?? Number.MAX_SAFE_INTEGER;
  return ra - rb || a.id.localeCompare(b.id);
}

function byRecent(a, b) {
  return (b.updated_at || "").localeCompare(a.updated_at || "") || a.id.localeCompare(b.id);
}

export function compactItem(item, now = new Date(), activity = null) {
  return {
    id: item.id,
    title: item.title,
    summary: item.summary,
    status: item.status,
    rank: item.rank,
    milestone: item.milestone,
    area: item.area,
    delivery: item.delivery,
    next: item.next,
    blocked: item.blocked,
    progress: item.progress,
    hold: item.hold, resumeWhen: item.resumeWhen, rework: item.rework, inRework: item.inRework, checkoutChanged: item.checkoutChanged,
    openQuestions: item.openQuestions,
    updated_at: item.updated_at,
    ageInStage: ageInStage(item, now),
    ...(activity ? { activity } : {}),
  };
}

// What the user has to act on, then what is moving, then the queue.
export function getStatus(repo, { milestone = "", staleDays = 7, wipOverride, all = false, now = new Date() } = {}) {
  const p = ensureInitialized(repo);
  const allItems = readItems(repo);
  const items = milestone ? allItems.filter((i) => i.milestone === milestone) : allItems;
  const active = items.filter((i) => i.status !== "archived");
  const counts = Object.fromEntries(STATUSES.map((s) => [s, items.filter((i) => i.status === s).length]));
  const check = checkDrift(repo, { staleDays, wipOverride, now });
  const activity = activityByItem(repo, now);
  // "[write now]" / "[focus now]": an agent wrote (or focused) the card in the last 15 minutes; closed
  // cards (done, archived) are not being worked on, so they never carry it.
  const compact = (i) => compactItem(i, now, ["done", "archived"].includes(i.status) ? null : activity.get(i.id));
  const decide = active.filter((i) => i.openQuestions.length && !["done"].includes(i.status)).sort(byRecent);
  const review = active.filter((i) => i.status === "review").sort(byRecent);
  const building = active.filter((i) => i.status === "building").sort(byRecent);
  const ready = active.filter((i) => i.status === "ready").sort(byRank);
  // Links the agent proposed wait for the user's confirmation (link ... --confirm|--reject --user-said).
  const links = active.flatMap((i) => i.linksPending.map((l) => ({ id: i.id, title: i.title, type: l.type, other: l.id })));
  return {
    ok: true,
    repo: p.repo,
    repoName: path.basename(p.repo),
    counts,
    // WIP is project-wide (the numbers the move gate uses), even when filtered by milestone.
    wip: {
      scope: "project",
      building: { count: allItems.filter((i) => i.status === "building").length, limit: check.wip.building },
      review: { count: allItems.filter((i) => i.status === "review").length, limit: check.wip.review },
    },
    needsYou: { decide: decide.map(compact), review: review.map(compact), links },
    building: building.map(compact),
    ready: ready.map(compact),
    check: { errors: check.errors.length, warnings: check.warnings.length, issues: [...check.errors, ...check.warnings] },
    unreadUiChanges: countUnreadUiChanges(repo),
    ...(all ? { items: items.map(compact) } : {}),
  };
}

export function getItemDetail(repo, id, { staleDays = 7, wipOverride, now = new Date() } = {}) {
  const item = readItem(repo, id);
  const check = checkDrift(repo, { staleDays, wipOverride, now });
  const issues = [...check.errors, ...check.warnings].filter((i) => i.item === id);
  const activity = activityByItem(repo, now).get(id);
  const cards = readItems(repo, { merged: true });
  const quotes = item.memory.some((e) => e.sourceRef)
    ? memoryQuotes([...inboxMemory(readInboxLines(repo)), ...cards.flatMap((i) => i.memory)])
    : new Map();
  return {
    ok: true,
    item: {
      ...item,
      memory: item.memory.map((e) => e.sourceRef ? { ...e, quote: quotes.get(e.sourceRef) || "" } : e),
      ageInStage: ageInStage(item, now),
      allowedMoves: item.mergedInto ? [] : allowedMoves(item.status), // a merged card is not reopened
      docs: docState(repo, item),
      alert: cardAlert(repo, item),
      delivered: deliveredScopeInfo(repo, item),
      links: computeLinks(cards, id),
      mergedFrom: cards.filter((o) => o.mergedInto === id).map((o) => o.id),
      ...(activity ? { activity } : {}),
    },
    issues,
  };
}

// --- The write lock ----------------------------------------------------------------------------------
// Every mutation runs inside one exclusive lock (.kondo/.cache/write.lock, created with "wx"), so a CLI
// write and a board write cannot overwrite each other: each Impl reads its cards inside the lock, right
// before writing them. Nested mutations (note -> capture) reuse the lock held by this process. A lock
// older than 60 s whose process is gone is stale and is taken over; waiting gives up after 15 s.
const LOCK_STALE_MS = 60_000;
const LOCK_FOREIGN_STALE_MS = 600_000; // another host's process cannot be checked: wait longer
const LOCK_WAIT_MS = 15_000;
const heldLocks = new Set(); // per repo (resolved .kondo path)

// The token (pid, host, random) says who holds the lock: only the holder releases it, and a lock is
// taken over only when old and, on this host, its process is gone.
// Returns the exact content judged stale (so the takeover acts on that lock and no other), or null.
function staleLockContent(lock) {
  try {
    const age = Date.now() - fs.statSync(lock).mtimeMs;
    if (age <= LOCK_STALE_MS) return null;
    const content = fs.readFileSync(lock, "utf8");
    const [pid, host] = content.trim().split(":");
    if (host !== os.hostname()) return age > LOCK_FOREIGN_STALE_MS ? content : null;
    if (Number(pid) > 0) {
      try {
        process.kill(Number(pid), 0);
        return null; // alive
      } catch (err) {
        return err.code === "ESRCH" ? content : null;
      }
    }
    return content;
  } catch {
    return null;
  }
}

// Two processes may judge the same lock stale. The takeover renames it aside (atomic: only one rename
// of a given file succeeds) and checks that what it moved is still the stale lock it judged; if another
// process already replaced it with a fresh lock, that lock is put back untouched.
function takeOverStaleLock(lock, token, judged) {
  const aside = `${lock}.stale-${token.replace(/[^\w]/g, "")}`;
  try {
    fs.renameSync(lock, aside);
  } catch {
    return; // someone else moved it first
  }
  let moved = "";
  try {
    moved = fs.readFileSync(aside, "utf8");
  } catch {
    /* gone */
  }
  if (moved !== judged) {
    try {
      fs.linkSync(aside, lock); // put the fresh lock back, unless a newer one exists already
    } catch {
      /* a newer lock is in place */
    }
  }
  fs.rmSync(aside, { force: true });
}

export function withWriteLock(repo, fn) {
  const p = kondoPaths(repo);
  if (heldLocks.has(p.base)) return fn();
  const lock = path.join(p.cache, "write.lock");
  const token = `${process.pid}:${os.hostname()}:${crypto.randomBytes(6).toString("hex")}`;
  fs.mkdirSync(p.cache, { recursive: true });
  const started = Date.now();
  let delay = 5;
  for (;;) {
    try {
      fs.writeFileSync(lock, token, { flag: "wx" });
      break;
    } catch (err) {
      if (err.code !== "EEXIST") throw err;
      const judged = staleLockContent(lock);
      if (judged !== null) takeOverStaleLock(lock, token, judged);
      else if (Date.now() - started > LOCK_WAIT_MS) throw new Error("Could not take the kondo write lock (.kondo/.cache/write.lock is held by another process).");
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delay);
      delay = Math.min(delay * 2, 100);
    }
  }
  heldLocks.add(p.base);
  try {
    return fn();
  } finally {
    heldLocks.delete(p.base);
    try {
      if (fs.readFileSync(lock, "utf8") === token) fs.rmSync(lock, { force: true });
    } catch {
      /* already gone */
    }
  }
}

export const createArea = (repo, ...args) => withWriteLock(repo, () => createAreaImpl(repo, ...args));
export const retireArea = (repo, ...args) => withWriteLock(repo, () => retireAreaImpl(repo, ...args));
export const createItem = (repo, ...args) => withWriteLock(repo, () => createItemImpl(repo, ...args));
export const updateItemFields = (repo, ...args) => withWriteLock(repo, () => updateItemFieldsImpl(repo, ...args));
export const addOpenQuestion = (repo, ...args) => withWriteLock(repo, () => addOpenQuestionImpl(repo, ...args));
export const answerOpenQuestion = (repo, ...args) => withWriteLock(repo, () => answerOpenQuestionImpl(repo, ...args));
export const addNote = (repo, ...args) => withWriteLock(repo, () => addNoteImpl(repo, ...args));
export const captureMemory = (repo, ...args) => withWriteLock(repo, () => captureMemoryImpl(repo, ...args));
export const fileInboxLine = (repo, ...args) => withWriteLock(repo, () => fileInboxLineImpl(repo, ...args));
export const linkItems = (repo, ...args) => withWriteLock(repo, () => linkItemsImpl(repo, ...args));
// A dry run writes nothing: no lock, no .cache.
export const mergeItems = (repo, opts = {}) => (opts.dryRun ? mergeItemsImpl(repo, opts) : withWriteLock(repo, () => mergeItemsImpl(repo, opts)));
export const shapeItem = (repo, opts = {}) => (opts.pending || opts.dryRun || opts.diff ? shapeItemImpl(repo, opts) : withWriteLock(repo, () => shapeItemImpl(repo, opts)));
export const approveDone = (repo, ...args) => withWriteLock(repo, () => approveDoneImpl(repo, ...args));
export const planItem = (repo, ...args) => withWriteLock(repo, () => planItemImpl(repo, ...args));
export const updateStep = (repo, ...args) => withWriteLock(repo, () => updateStepImpl(repo, ...args));
export const updateTest = (repo, ...args) => withWriteLock(repo, () => updateTestImpl(repo, ...args));
export const moveItem = (repo, ...args) => withWriteLock(repo, () => moveItemImpl(repo, ...args));
