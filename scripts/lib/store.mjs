// Files of .kondo/: paths, Markdown documents, cards, configuration and the write transaction.
// Everything that touches the disk goes through here. A document is edited line by line, so a write
// changes only the lines it targets and an old card keeps every other byte.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const STAGES = ["idea", "shaping", "ready", "building", "review", "done", "archived"];
export const COLUMNS = STAGES.slice(0, -1);
export const SLUG = /^[a-z0-9][a-z0-9-]*$/;

export class KondoError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = "KondoError";
    Object.assign(this, details);
  }
}
export const fail = (message, details) => {
  throw new KondoError(message, details);
};

export const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
export const clip = (text, max) => {
  const chars = Array.from(oneLine(text));
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};
export const isDate = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? "")) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`));
export function today(now = new Date()) {
  return [now.getFullYear(), String(now.getMonth() + 1).padStart(2, "0"), String(now.getDate()).padStart(2, "0")].join("-");
}
export const daysBetween = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000);
export const sha = (text, size = 16) => crypto.createHash("sha256").update(text).digest("hex").slice(0, size);

// --- Paths ---------------------------------------------------------------------------------------

export function paths(repo) {
  const root = path.resolve(repo);
  const base = path.join(root, ".kondo");
  const cache = path.join(base, ".cache");
  return {
    root, base, cache,
    cards: path.join(base, "cards"),
    project: path.join(base, "project"),
    refs: path.join(base, "refs"),
    inbox: path.join(base, "inbox.md"),
    areas: path.join(base, "areas.md"),
    config: path.join(base, "config"),
    witness: path.join(cache, "written.jsonl"),
    activity: path.join(cache, "activity.jsonl"),
    seen: path.join(cache, "seen.json"),
    steps: path.join(cache, "steps.json"),
    lock: path.join(cache, "write.lock"),
  };
}

export const relative = (repo, abs) => path.relative(path.resolve(repo), abs).split(path.sep).join("/");
export const initialized = (repo) => fs.existsSync(paths(repo).cards);

// The nearest folder at or above `start` that has .kondo/cards, or "".
export function findRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (initialized(dir)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return "";
    dir = parent;
  }
}

export function assertReady(repo) {
  if (!initialized(repo)) fail(`No .kondo/ in ${path.resolve(repo)}. Start with: kondo init`);
}

export function assertId(id) {
  if (typeof id !== "string" || !SLUG.test(id)) fail(`Invalid id "${id ?? ""}". Use lowercase letters, numbers and hyphens.`);
  return id;
}

// The real path of a file that may not exist yet (its nearest existing parent is resolved).
function realTarget(target) {
  const missing = [];
  let cursor = path.resolve(target);
  for (;;) {
    // Asked once: a file (the lock of another process) may be gone between two questions.
    try {
      return path.join(fs.realpathSync(cursor), ...missing);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    // A link to a file that does not exist yet would be created at the other end.
    if (fs.lstatSync(cursor, { throwIfNoEntry: false })?.isSymbolicLink()) fail(`Refusing to follow a broken link: ${cursor}`);
    const parent = path.dirname(cursor);
    if (parent === cursor) break;
    missing.unshift(path.basename(cursor));
    cursor = parent;
  }
  return path.resolve(target);
}

export function inside(base, target) {
  const rel = path.relative(realTarget(base), realTarget(target));
  return rel === "" || (!rel.startsWith(`..${path.sep}`) && rel !== ".." && !path.isAbsolute(rel));
}

// A document of .kondo/ that is really somewhere else (a link out, or into a hidden folder) is not read.
// A path relative to .kondo/ that leaves it ("..", or another disk) or enters a hidden folder.
export const leaves = (rel) => path.isAbsolute(rel) || rel.split(path.sep).some((p) => p.startsWith("."));
export function astray(file) {
  const at = path.resolve(file).lastIndexOf(`${path.sep}.kondo${path.sep}`);
  if (at < 0) return false;
  const base = path.resolve(file).slice(0, at + 7);
  if (leaves(path.relative(base, path.resolve(file)))) return false;
  try {
    return leaves(path.relative(fs.realpathSync.native(base), fs.realpathSync.native(file)));
  } catch {
    return false;
  }
}
export const readText = (file) => {
  if (astray(file)) return null;
  try {
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
};

// --- The write transaction -----------------------------------------------------------------------
// Writes are collected and applied together at the end, under one lock per project. A dry run collects
// them and stops there, so it cannot write by omission.

const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
function running(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

// The lock appears complete (a link to a finished file) and says who owns it, with a mark no other lock
// ever had. A lock left by a dead process is removed only by whoever holds the claim for that very mark;
// the claim of a process that died too is followed by the next one. So a process that was suspended can
// never remove a lock it did not claim, no matter how late it wakes up.
function acquire(lock, wait) {
  fs.mkdirSync(path.dirname(lock), { recursive: true });
  const mark = crypto.randomBytes(8).toString("hex");
  const mine = `${lock}.${mark}`;
  const content = `${process.pid} ${mark}\n`;
  const link = (to) => {
    try {
      fs.linkSync(mine, to);
      return true;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
      return false;
    }
  };
  const read = (file) => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return null;
    const [, pid, own] = (stat.isFile() ? readText(file) || "" : "").match(/^(\d+)(?: ([0-9a-f]+))?\s*$/) || [];
    // Without an owner (a lock of an older kondo, cut short): only its age says something.
    return { mark: own || `${stat.ino}-${Math.trunc(stat.mtimeMs)}`, pid: Number(pid || 0), alive: pid ? running(Number(pid)) : Date.now() - stat.mtimeMs < 2000 };
  };
  const clear = (dead) => {
    for (let n = 1; n < 50; n += 1) {
      const claim = `${lock}.dead-${dead.mark}.${n}`;
      if (link(claim)) {
        if (read(lock)?.mark === dead.mark) fs.rmSync(lock, { force: true });
        for (let k = n; k > 0; k -= 1) fs.rmSync(`${lock}.dead-${dead.mark}.${k}`, { force: true });
        return;
      }
      if (read(claim)?.alive !== false) return;
    }
  };
  const started = Date.now();
  fs.writeFileSync(mine, content, { flag: "wx" });
  try {
    for (;;) {
      if (link(lock)) return () => readText(lock) === content && fs.rmSync(lock, { force: true });
      const held = read(lock);
      if (held && !held.alive) clear(held);
      if (Date.now() - started > wait) fail(`Another kondo process (pid ${held?.pid || "?"}) is writing. Try again in a moment.`);
      if (held) pause(held.alive ? 25 : 2);
    }
  } finally {
    fs.rmSync(mine, { force: true });
  }
}

function writeAtomic(file, content) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
  try {
    fs.writeFileSync(tmp, content);
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

export function transaction(repo, { dryRun = false, outside = [], wait = 5000 } = {}, work) {
  const p = paths(repo);
  let release = () => {};
  if (!dryRun) {
    if (!inside(p.base, p.lock)) fail("Refusing to write outside .kondo/: .kondo/.cache is a link to another place.");
    release = acquire(p.lock, wait);
  }
  try {
    const writes = new Map();
    const appends = new Map();
    const guard = (file) => {
      if (!inside(p.base, file) && !outside.includes(path.resolve(file))) fail(`Refusing to write outside .kondo/: ${file}`);
      return path.resolve(file);
    };
    const tx = {
      dryRun,
      read: (file) => writes.get(path.resolve(file)) ?? readText(file),
      write: (file, content) => writes.set(guard(file), content),
      append: (file, content) => {
        const key = guard(file);
        appends.set(key, (appends.get(key) || "") + content);
      },
    };
    const result = work(tx);
    if (!dryRun) {
      // The witness goes first, so a line is never in a card before it. The files follow in the order they
      // were asked for: stopping halfway leaves a card that check reports and the same action completes.
      for (const [file, content] of appends) {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        guard(file);
        const fd = fs.openSync(file, fs.constants.O_APPEND | fs.constants.O_CREAT | fs.constants.O_WRONLY | (fs.constants.O_NOFOLLOW || 0), 0o644);
        try {
          fs.writeSync(fd, content);
        } finally {
          fs.closeSync(fd);
        }
      }
      for (const [file, content] of writes) if (readText(file) !== content) writeAtomic(guard(file), content);
    }
    return { ...result, ...(dryRun ? { dryRun: true } : {}), files: [...writes.keys()].filter((f) => !inside(p.cache, f)).map((f) => relative(repo, f)) };
  } finally {
    release();
  }
}

// --- Markdown documents --------------------------------------------------------------------------

function unquote(raw) {
  const text = raw.trim();
  if (text.startsWith('"')) {
    const m = text.match(/^"(?:[^"\\]|\\.)*"/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {
        return m[0].slice(1, -1);
      }
    }
  }
  if (text.startsWith("'")) {
    const m = text.match(/^'(?:[^']|'')*'/);
    if (m) return m[0].slice(1, -1).replace(/''/g, "'");
  }
  const plain = text.replace(/\s+#.*$/, "").trim();
  return plain === "null" || plain === "~" ? "" : plain;
}

function quote(value) {
  const text = String(value ?? "");
  if (text === "") return "";
  return /^(true|false|null|~|\[\])$/.test(text) || /[:#\n\r"']/.test(text) || /^[-?[\]{},&*!|>%@`\s]/.test(text) || /\s$/.test(text) ? JSON.stringify(text) : text;
}

export function parseDoc(text) {
  const source = String(text ?? "");
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const lines = source.replace(/\r\n/g, "\n").split("\n");
  const doc = { eol, lines, data: {}, head: 0 };
  if (lines[0] === "---") {
    const end = lines.indexOf("---", 1);
    if (end > 0) {
      doc.head = end + 1;
      let list = "";
      for (const line of lines.slice(1, end)) {
        const item = line.match(/^\s*-\s+(.*)$/);
        if (item && list) {
          if (!Array.isArray(doc.data[list])) doc.data[list] = [];
          doc.data[list].push(unquote(item[1]));
          continue;
        }
        if (list && /^\s*(#|$)/.test(line)) continue;
        const field = line.match(/^([A-Za-z0-9_-]+):\s*(.*)$/);
        list = "";
        if (!field) continue;
        const value = unquote(field[2]);
        doc.data[field[1]] = value === "[]" ? [] : value;
        if (value === "") list = field[1];
      }
    }
  }
  return doc;
}

export const docText = (doc) => doc.lines.join(doc.eol);
export const docBody = (doc) => doc.lines.slice(doc.head).join("\n").trim();

// Sets, replaces or (with undefined) removes one frontmatter field. Other lines stay as they are.
export function setField(doc, key, value) {
  if (!doc.head) {
    doc.lines.unshift("---", "---", "");
    doc.head = 2;
  }
  const at = doc.lines.findIndex((l, i) => i > 0 && i < doc.head - 1 && l.startsWith(`${key}:`));
  let end = at + 1;
  // A list goes to its last item; the comments between the items stay.
  if (at > 0) for (let i = end; i < doc.head - 1 && /^\s*(-\s+|#|$)/.test(doc.lines[i]); i += 1) if (/^\s*-\s+/.test(doc.lines[i])) end = i + 1;
  const comments = at > 0 && value !== undefined ? doc.lines.slice(at + 1, end).filter((l) => /^\s*#/.test(l)) : [];
  const next = value === undefined ? []
    : Array.isArray(value) ? (value.length ? [`${key}:`, ...value.map((v) => `  - ${quote(v)}`)] : [])
      : [`${key}: ${quote(value)}`.trimEnd()];
  next.splice(1, 0, ...comments);
  if (at > 0) doc.lines.splice(at, end - at, ...next);
  else doc.lines.splice(doc.head - 1, 0, ...next);
  doc.head = doc.lines.indexOf("---", 1) + 1;
  if (value === undefined) delete doc.data[key];
  else doc.data[key] = Array.isArray(value) ? value.map(String) : String(value ?? "");
}

export function anchor(text) {
  return String(text).trim().toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[`*_~]/g, "")
    .replace(/[^\p{L}\p{N}\s-]/gu, "").trim().replace(/\s+/g, "-").replace(/-+/g, "-");
}

// For each line, true when it sits in a fenced code block (the fences included).
export function fences(lines) {
  let open = null;
  return lines.map((line) => {
    const m = line.match(/^ {0,3}(`{3,}|~{3,})(.*)$/);
    if (!open) {
      if (m && !(m[1][0] === "`" && m[2].includes("`"))) open = m[1];
      return Boolean(open);
    }
    if (m && m[1][0] === open[0] && m[1].length >= open.length && !m[2].trim()) open = null;
    return true;
  });
}

// The "## " sections as line ranges: [{ key, title, start, end }], start = the heading's line.
export function sectionsOf(doc, aliases = {}) {
  const fenced = fences(doc.lines);
  const out = [];
  for (let i = doc.head; i < doc.lines.length; i += 1) {
    const m = !fenced[i] && doc.lines[i].match(/^##\s+(.+?)\s*#*\s*$/);
    if (!m) continue;
    if (out.length) out.at(-1).end = i;
    out.push({ key: aliases[anchor(m[1])] || "", title: m[1], start: i, end: doc.lines.length });
  }
  return out;
}

const BULLET = /^(\s*[-*]\s+)(.+?)\s*$/;
// The bullets of the sections with that key: [{ at, prefix, text }].
export function bullets(doc, key, aliases) {
  const fenced = fences(doc.lines);
  const out = [];
  for (const s of sectionsOf(doc, aliases).filter((x) => x.key === key)) {
    for (let i = s.start + 1; i < s.end; i += 1) {
      const m = !fenced[i] && doc.lines[i].match(BULLET);
      if (m) out.push({ at: i, prefix: m[1], text: m[2] });
    }
  }
  return out;
}

// Appends lines to a section, creating it in the given order when it is missing.
export function appendTo(doc, key, added, { aliases, titles, order }) {
  const all = sectionsOf(doc, aliases);
  const found = all.find((s) => s.key === key);
  if (found) {
    let end = found.end;
    while (end > found.start + 1 && !doc.lines[end - 1].trim()) end -= 1;
    doc.lines.splice(end, 0, ...added);
    return;
  }
  const after = all.find((s) => s.key && order.indexOf(s.key) > order.indexOf(key));
  if (after) {
    doc.lines.splice(after.start, 0, `## ${titles[key]}`, ...added, "");
    return;
  }
  while (doc.lines.length && !doc.lines.at(-1).trim()) doc.lines.pop();
  doc.lines.push("", `## ${titles[key]}`, ...added, "");
}

// --- Cards ---------------------------------------------------------------------------------------

export const CARD = {
  aliases: {
    "open-questions": "questions", "em-aberto": "questions", questions: "questions", perguntas: "questions",
    decisions: "decisions", decisoes: "decisions", notes: "notes", notas: "notes", log: "log",
  },
  titles: { questions: "Open Questions", decisions: "Decisions", notes: "Notes", log: "Log" },
  order: ["questions", "decisions", "notes", "log"],
};

function walk(dir, mergedInto, out) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  for (const name of entries.filter((e) => e.isDirectory() && !e.name.startsWith(".")).map((e) => e.name).sort()) {
    const folder = path.join(dir, name);
    if (SLUG.test(name) && fs.existsSync(path.join(folder, `${name}.md`)) && !astray(path.join(folder, `${name}.md`))) {
      out.cards.push({ id: name, dir: folder, mergedInto });
      walk(path.join(folder, "merged"), name, out);
    } else out.strays.push(folder);
  }
}

// Every card folder, those merged into another card by an older kondo included.
export function scan(repo) {
  assertReady(repo);
  const out = { cards: [], strays: [] };
  walk(paths(repo).cards, "", out);
  return out;
}

export function cardFiles(repo, id) {
  assertId(id);
  const top = path.join(paths(repo).cards, id);
  const found = fs.existsSync(path.join(top, `${id}.md`)) && !astray(path.join(top, `${id}.md`)) ? { dir: top, mergedInto: "" } : scan(repo).cards.find((c) => c.id === id);
  const dir = found?.dir || top;
  return {
    exists: Boolean(found), dir, mergedInto: found?.mergedInto || "",
    card: path.join(dir, `${id}.md`), design: path.join(dir, "design.md"), plan: path.join(dir, "plan.md"), refs: path.join(dir, "refs"),
  };
}

const number = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
const ids = (raw) => [...new Set((Array.isArray(raw) ? raw : String(raw || "").replace(/^\[|\]$/g, "").split(",")).map((x) => String(x).trim()).filter(Boolean))];

// The facts of one card file. Memory, Design and Plan are read by memory.mjs and docs.mjs.
export function readCard(repo, id, read = readText) {
  const files = cardFiles(repo, id);
  const text = files.exists ? read(files.card) : null;
  if (text === null) fail(`There is no card "${id}".`, { code: "not_found", id });
  const doc = parseDoc(text);
  const d = doc.data;
  const status = String(d.status || "idea");
  const areas = ids(d.area);
  const pending = ids(d.links_pending).map((x) => x.match(/^(follows|related):(.+)$/)).filter(Boolean);
  return {
    id, doc, files, status,
    stage: STAGES.includes(status) ? status : "idea",
    title: String(d.title || id), summary: String(d.summary || ""),
    rank: d.rank === undefined || d.rank === "" || !Number.isFinite(Number(d.rank)) ? null : Number(d.rank),
    areas, area: areas[0] || "", milestone: String(d.milestone || ""),
    delivery: String(d.delivery || ""), next: String(d.next || ""), blocked: String(d.blocked || ""),
    hold: String(d.hold || ""), resumeWhen: String(d.resume_when || ""),
    // Links an older kondo left waiting for a confirmation are links now.
    follows: [...new Set([...ids(d.follows), ...pending.filter((m) => m[1] === "follows").map((m) => m[2])])],
    related: [...new Set([...ids(d.related), ...pending.filter((m) => m[1] === "related").map((m) => m[2])])],
    created: String(d.created_at || ""), updated: String(d.updated_at || ""),
    seq: number(d.seq), mergedInto: files.mergedInto,
    log: bullets(doc, "log", CARD.aliases).map((b) => parseLog(b.text)),
  };
}

export const readCards = (repo, { merged = false } = {}) => scan(repo).cards.filter((c) => merged || !c.mergedInto).map((c) => readCard(repo, c.id));

// Writes a card and leaves a witness of each memory and Log line it added (see tampered in memory.mjs).
export function writeCard(tx, repo, card, { now = new Date(), touch = true } = {}) {
  if (touch) setField(card.doc, "updated_at", today(now));
  const before = tx.read(card.files.card);
  const seen = new Map();
  const count = (line, n) => seen.set(line, (seen.get(line) || 0) + n);
  const guarded = (doc) => ["decisions", "notes", "log"].flatMap((key) => bullets(doc, key, CARD.aliases).map((b) => b.text));
  if (before !== null) for (const line of guarded(parseDoc(before))) count(line, 1);
  const added = guarded(card.doc).filter((line) => {
    if (!seen.get(line)) return true;
    count(line, -1);
    return false;
  });
  tx.write(card.files.card, docText(card.doc));
  if (added.length) tx.append(paths(repo).witness, `${JSON.stringify({ ts: now.toISOString(), item: card.id, lines: added.map((l) => sha(l)) })}\n`);
}

export function newCardDoc(fields) {
  const doc = parseDoc("---\n---\n");
  for (const [key, value] of Object.entries(fields)) setField(doc, key, value);
  return doc;
}

// --- The Log -------------------------------------------------------------------------------------

const LOG_LINE = /^(\d{4}-\d{2}-\d{2}):\s+([a-z][a-z-]*)\s+->\s+([a-z][a-z-]*)(.*)$/;
const BY = /^\s+by=(user|agent)\s+via=(chat|board|cli)(?:\s+("(?:[^"\\]|\\.)*"))?(?:\s+force)?(?=\s|$)/;

export function parseLog(line) {
  const date = line.match(/^(\d{4}-\d{2}-\d{2}):/)?.[1] || "";
  const m = line.match(LOG_LINE);
  if (!m) return { date, from: "", to: "", by: "", via: "", quote: "", note: line.replace(/^\S+:\s*/, ""), raw: line };
  const entry = { date, from: m[2], to: m[3], by: "", via: "", quote: "", note: "", raw: line };
  let rest = m[4];
  const by = rest.match(BY);
  if (by) {
    Object.assign(entry, { by: by[1], via: by[2], quote: by[3] ? unquote(by[3]) : "" });
    rest = rest.slice(by[0].length);
  }
  entry.note = rest.replace(/^\s*—\s*/, "").trim();
  return entry;
}

export const attribution = (actor) => `by=${actor.by} via=${actor.via}${actor.quote ? ` ${JSON.stringify(actor.quote)}` : ""}`;

export function addLog(card, text, { now = new Date() } = {}) {
  const line = `${today(now)}: ${text}`;
  appendTo(card.doc, "log", [`- ${line}`], CARD);
  card.log.push(parseLog(line));
}

// The day the card entered its stage, or "" when the Log does not say.
export function stageSince(card) {
  const move = card.log.findLast((e) => e.to === card.status);
  if (move) return move.date;
  return card.status === "idea" && isDate(card.created) ? card.created : "";
}

// Who acts: the board is the user's click; the CLI is the agent unless it brings the user's own words.
export function actorOf({ via = "cli", userSaid } = {}) {
  if (via === "board") return { by: "user", via: "board", quote: "" };
  if (userSaid === undefined) return { by: "agent", via: "cli", quote: "" };
  const words = oneLine(userSaid);
  if (!words) fail("--user-said cannot be empty: pass the user's literal words.");
  if (words.length > 500) fail(`--user-said has ${words.length} characters (limit 500). Quote the sentence where the user said it.`);
  return { by: "user", via: "chat", quote: words };
}

export const needsUser = (what) => `${what} is the user's decision. Pass their literal words with --user-said "...", or ask them.`;

// --- Configuration and areas ---------------------------------------------------------------------

export function readConfig(repo) {
  const config = { lang: "", building: 2, review: 3, staleDays: 14 };
  for (const raw of (readText(paths(repo).config) || "").split(/\r?\n/)) {
    const m = raw.replace(/\s+#.*$/, "").trim().match(/^([a-z][\w.-]*)\s*:\s*(\S+)$/i);
    if (!m) continue;
    const key = m[1].toLowerCase().replace(/_/g, ".");
    if (key === "lang" && /^[a-z]{2}$/i.test(m[2])) config.lang = m[2].toLowerCase();
    if (!/^\d+$/.test(m[2])) continue;
    if (key === "wip.building") config.building = Number(m[2]);
    if (key === "wip.review") config.review = Number(m[2]);
    if (key === "stale.days" && Number(m[2]) > 0) config.staleDays = Number(m[2]);
  }
  return config;
}

// areas.md, one per line: "- slug | name | purpose | color | shape (| grouping) (| retired)".
export function readAreas(repo) {
  const areas = [];
  const doc = parseDoc(readText(paths(repo).areas) || "");
  const end = sectionsOf(doc)[0]?.start ?? doc.lines.length;
  for (const line of doc.lines.slice(0, end)) {
    const parts = line.match(/^\s*[-*]\s+(.+)$/)?.[1].split("|").map((s) => s.trim());
    if (!parts || parts.length < 2 || !SLUG.test(parts[0])) continue;
    const flags = parts.slice(5);
    areas.push({ slug: parts[0], name: parts[1], purpose: parts[2] || "", color: parts[3] || "slate", shape: parts[4] || "circle", grouping: flags.includes("grouping"), retired: flags.includes("retired") });
  }
  return areas;
}
