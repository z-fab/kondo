// What was decided and noted: questions, decisions (the user's) and notes (the agent's), one line each,
// in the card file. Replacing a line strikes it in place and points to the new one.
import crypto from "node:crypto";
import { CARD, actorOf, appendTo, assertId, bullets, clip, fail, fences, needsUser, oneLine, parseDoc, parseLog, paths, readCard, readCards, readText, scan, sha, setField, today, addLog } from "./store.mjs";

export const LIMITS = { question: 300, option: 120, decision: 500, note: 400, why: 300 };
const limited = (text, max, label) => {
  const clean = oneLine(text);
  if (!clean) fail(`${label} is empty.`);
  if (clean.length > max) fail(`${label} has ${clean.length} characters (limit ${max}). Keep one line and put long material in the card's refs/ folder.`);
  return clean;
};

// Older kinds are read as notes: info, discussion and watch stay in the file as they were written.
const KINDS = ["decision", "guideline", "note", "info", "discussion", "watch"];
const kindOf = (word) => (word === "decision" || word === "guideline" ? word : "note");
const STRUCK = /^~~(.+)~~\s+→\s+\^([a-z0-9]{4})$/;
const LINE = /^(\d{4}-\d{2}-\d{2}):\s+(?:\[([a-z]+)\]\s+)?(.*?)(?:\s+\((user|agent),\s*((?:[^()"]|"(?:[^"\\]|\\.)*")*)\))?(?:\s+\^([a-z0-9]{4}))?$/;
const LEGACY_BY = /\s+—\s+by=(user|agent)\s+via=(chat|board|cli)(?:\s+("(?:[^"\\]|\\.)*"))?$/;
const words = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return raw.slice(1, -1);
  }
};

export function parseMemory(raw, section = "notes") {
  const line = String(raw).trim();
  const struck = line.match(STRUCK);
  if (struck) return { ...parseMemory(struck[1], section), replacedBy: struck[2], raw: line };
  const seq = line.match(/\s+#s(\d+)$/);
  let core = seq ? line.slice(0, seq.index) : line;
  core = core.replace(/\s+#arch$/, "");
  const entry = {
    id: "", date: "", kind: section === "decisions" ? "decision" : "note", was: "", text: core, by: "", via: "", quote: "",
    why: "", questionId: "", sourceId: "", exception: "", noDesign: "", seq: seq ? Number(seq[1]) : 0, replacedBy: "", raw: line,
  };
  const m = core.match(LINE);
  if (!m) return entry;
  entry.date = m[1];
  entry.id = m[6] || "";
  if (m[2] && KINDS.includes(m[2])) {
    entry.was = m[2];
    entry.kind = kindOf(m[2]);
    entry.text = m[3];
  } else entry.text = m[2] ? `[${m[2]}] ${m[3]}` : m[3];
  if (m[4]) {
    const where = m[5].match(/^(\S+)(?:\s+("(?:[^"\\]|\\.)*"))?$/);
    Object.assign(entry, { by: m[4], via: where?.[1] || m[5], quote: where?.[2] ? words(where[2]) : "" });
  } else {
    const legacy = entry.text.match(LEGACY_BY);
    if (legacy) {
      Object.assign(entry, { by: legacy[1], via: legacy[2], quote: legacy[3] ? words(legacy[3]) : "" });
      entry.text = entry.text.slice(0, legacy.index);
    }
  }
  if (entry.kind === "decision" && entry.by && entry.id) {
    // Read from the end, so a separator inside a quoted reason stays text.
    for (const [key, pattern] of [
      ["questionId", / — q: \^([a-z0-9]{4})$/], ["sourceId", / — source: \^([a-z0-9]{4})$/],
      ["exception", / — exception to: ("(?:[^"\\]|\\.)*")$/], ["why", / — why: ("(?:[^"\\]|\\.)*")$/],
    ]) {
      const f = entry.text.match(pattern);
      if (!f) continue;
      entry[key] = f[1].startsWith('"') ? words(f[1]) : f[1];
      entry.text = entry.text.slice(0, f.index);
    }
  }
  const nd = entry.text.match(/\s+—\s+no design change:\s*(.+)$/);
  if (nd) {
    entry.noDesign = nd[1].replace(/\.$/, "").trim();
    entry.text = entry.text.slice(0, nd.index);
  }
  return entry;
}

export function formatMemory({ date, kind, text, actor, id, seq = 0, why = "", noDesign = "", questionId = "", sourceId = "", exception = "" }) {
  const dot = (t) => (/[.!?…:;]$/.test(t) ? t : `${t}.`);
  return [
    `${date}: [${kind}] ${dot(oneLine(text))}`,
    noDesign && ` — no design change: ${dot(oneLine(noDesign))}`,
    why && ` — why: ${JSON.stringify(oneLine(why))}`,
    exception && ` — exception to: ${JSON.stringify(oneLine(exception))}`,
    sourceId && ` — source: ^${sourceId}`,
    questionId && ` — q: ^${questionId}`,
    ` (${actor.by}, ${actor.via}${actor.quote ? ` ${JSON.stringify(actor.quote)}` : ""}) ^${id}`,
    seq ? ` #s${seq}` : "",
  ].filter(Boolean).join("");
}

const memoryIn = (doc) => ["decisions", "notes"].flatMap((key) => bullets(doc, key, CARD.aliases).map((b) => ({ ...parseMemory(b.text, key), at: b.at })));

// Every line of a card, decisions first; live() keeps those still in force.
export function memoryOf(card) {
  const asked = new Map(questionsOf(card).filter((q) => q.id).map((q) => [q.id, q.text]));
  return memoryIn(card.doc).map((e) => ({ ...e, question: asked.get(e.questionId) || "" }));
}
export const live = (entries) => entries.filter((e) => !e.replacedBy);
export const decisionsOf = (card) => live(memoryOf(card)).filter((e) => e.kind === "decision");
export const notesOf = (card) => live(memoryOf(card)).filter((e) => e.kind === "note");

// The card's sequence: the number of its last decision that may change the Design.
export const seqOf = (card) => Math.max(card.seq, 0, ...memoryIn(card.doc).map((e) => e.seq));

export function questionsOf(card) {
  return bullets(card.doc, "questions", CARD.aliases).flatMap((b) => {
    const m = b.text.match(/^\[([ xX])\]\s+(.+)$/);
    if (!m) return [];
    const id = m[2].match(/\s+<!-- \^([a-z0-9]{4}) -->$/);
    const text = id ? m[2].slice(0, id.index) : m[2];
    const options = text.match(/\s+—\s+options:\s+(.+)$/);
    return [{ at: b.at, done: m[1] !== " ", id: id?.[1] || "", text: oneLine(options ? text.slice(0, options.index) : text), options: options ? options[1].split("|").map((s) => s.trim()).filter(Boolean) : [] }];
  });
}
export const openQuestions = (card) => questionsOf(card).filter((q) => !q.done);

// --- Writing -------------------------------------------------------------------------------------

export function newId(repo, tx) {
  const files = [...scan(repo).cards.map((c) => `${c.dir}/${c.id}.md`), paths(repo).inbox];
  const taken = files.map((f) => (tx ? tx.read(f) : readText(f)) || "").join("\n");
  for (;;) {
    const id = Array.from(crypto.randomBytes(4), (b) => (b % 36).toString(36)).join("");
    if (!taken.includes(`^${id}`)) return id;
  }
}

export const refId = (ref) => {
  const id = String(ref || "").trim().replace(/^\^/, "");
  if (!/^[a-z0-9]{4}$/.test(id)) fail(`Invalid memory id "${ref}". Use the ^xxxx at the end of the line.`);
  return id;
};

function strike(card, ref, newRef, actor) {
  const old = memoryOf(card).find((e) => e.id === ref);
  if (!old) fail(`^${ref} is not in "${card.id}".`, { code: "not_found" });
  if (old.replacedBy) fail(`^${ref} was already replaced by ^${old.replacedBy}.`);
  if (old.kind === "decision" && actor.by !== "user") fail(needsUser(`Replacing decision ^${ref}`));
  const prefix = card.doc.lines[old.at].match(/^\s*[-*]\s+/)[0];
  card.doc.lines[old.at] = `${prefix}~~${old.raw}~~ → ^${newRef}`;
  return old;
}

export function addNote(repo, tx, card, { text, replaces, actor = actorOf(), now = new Date() }) {
  const clean = limited(text, LIMITS.note, "The note");
  const id = newId(repo, tx);
  if (replaces) {
    const old = strike(card, refId(replaces), id, actor);
    if (old.kind === "decision") fail(`^${old.id} is a decision; replace it with another decision (--decision).`);
  }
  appendTo(card.doc, "notes", [`- ${formatMemory({ date: today(now), kind: "note", text: clean, actor, id })}`], CARD);
  return { memoryId: id };
}

export function addDecision(repo, tx, card, { text, why = "", replaces, noDesign = "", questionId = "", exception = "", source, actor, now = new Date() }) {
  const clean = limited(text, LIMITS.decision, "The decision");
  let sourceId = "";
  let who = actor;
  if (source !== undefined) {
    if (actor.by === "user") fail("Use either --source or --user-said.");
    sourceId = refId(source);
    const line = live(memoryOf(card)).find((e) => e.id === sourceId);
    if (!line || line.by !== "user" || !line.quote) fail(`^${sourceId} must be a live line of "${card.id}" with the user's own words.`);
    who = { by: "user", via: "chat", quote: "" };
  }
  if (who.by !== "user") fail(needsUser("A decision"));
  const id = newId(repo, tx);
  let question = questionId;
  if (replaces) question ||= strike(card, refId(replaces), id, who).questionId;
  const seq = seqOf(card) + 1;
  card.seq = seq;
  setField(card.doc, "seq", seq);
  appendTo(card.doc, "decisions", [`- ${formatMemory({
    date: today(now), kind: "decision", text: clean, actor: who, id, seq, questionId: question, sourceId,
    why: why ? limited(why, LIMITS.why, "The reason") : "", noDesign: noDesign ? limited(noDesign, LIMITS.option, "The reason") : "", exception,
  })}`], CARD);
  return { memoryId: id, seq };
}

export function addQuestion(repo, tx, card, { text, options = [] }) {
  const clean = limited(text, LIMITS.question, "The question");
  if (/\s—\s+options:\s/.test(clean)) fail("Pass suggested answers with --option, not inside the question.");
  if (options.length === 1 || options.length > 4) fail("Suggest from 2 to 4 answers, or none.");
  const choices = options.map((o) => limited(o, LIMITS.option, "An answer"));
  if (choices.some((o) => o.includes("|"))) fail('A suggested answer cannot contain "|".');
  if (openQuestions(card).some((q) => fold(q.text) === fold(clean))) fail("This question is already open on the card.");
  const id = newId(repo, tx);
  appendTo(card.doc, "questions", [`- [ ] ${clean}${choices.length ? ` — options: ${choices.join(" | ")}` : ""} <!-- ^${id} -->`], CARD);
  return { questionId: id };
}

export function pickQuestion(card, which) {
  const open = openQuestions(card);
  if (!open.length) fail(`"${card.id}" has no open question.`);
  if (which === undefined || which === "") {
    if (open.length > 1) fail(`"${card.id}" has ${open.length} open questions. Say which one with --question <number, ^id or text>.`);
    return open[0];
  }
  const key = String(which).trim();
  const found = open.find((q) => q.id && q.id === key.replace(/^\^/, "")) || open.find((q) => q.text === key) || (/^\d+$/.test(key) ? open[Number(key) - 1] : null);
  if (found) return found;
  const close = open.filter((q) => fold(q.text).includes(fold(key)));
  if (close.length !== 1) fail(`${close.length || "No"} open question(s) match "${clip(key, 60)}".`);
  return close[0];
}

export function answerQuestion(repo, tx, card, { question, answer, actor, now = new Date(), ...rest }) {
  if (actor.by !== "user" && rest.source === undefined) fail(needsUser("An answer"));
  const q = pickQuestion(card, question);
  let questionId = q.id;
  if (!questionId) {
    questionId = newId(repo, tx);
    card.doc.lines[q.at] += ` <!-- ^${questionId} -->`;
  }
  card.doc.lines[q.at] = card.doc.lines[q.at].replace("[ ]", "[x]");
  const out = addDecision(repo, tx, card, { text: answer, questionId, actor, now, ...rest });
  addLog(card, `answered ${JSON.stringify(q.text)} by=user via=${actor.by === "user" ? actor.via : "chat"}${actor.quote ? ` ${JSON.stringify(actor.quote)}` : ""}`, { now });
  return { ...out, questionId, question: q.text };
}

// --- recall --------------------------------------------------------------------------------------

export const fold = (text) => String(text || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
const ENDINGS = ["cao", "ing", "ed", "es", "s", "ar", "er", "ir", "a", "o"];
export function stem(word) {
  let w = fold(word).replace(/coes$/, "cao").replace(/[oa]es$/, "ao");
  for (;;) {
    const end = ENDINGS.find((s) => w.endsWith(s) && w.length - s.length >= 4);
    if (!end) return w;
    w = w.slice(0, -end.length);
  }
}
const tokens = (text) => fold(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
const COMMON = new Set(tokens(`a o e as os de do da dos das em no na nos nas um uma uns umas por pelo pela para com que se ou ao aos
  como mais mas sem sobre entre quando onde isso esse essa este esta ser ter foi tem seu sua nao sim ja muito
  the of to in on for and or is an by with as at be it this that from how`));
function hits(terms, text) {
  const plain = fold(text);
  const stems = new Set(tokens(plain).map(stem));
  return terms.filter((t) => plain.includes(t) || (t.length >= 4 && stems.has(stem(t)))).length;
}

// Searches titles, summaries, questions, decisions and notes of every card, plus an old inbox.
export function recall(repo, query, { all = false, limit = 20 } = {}) {
  const exact = String(query || "").trim().match(/^\^([a-z0-9]{4})$/)?.[1];
  const every = [...new Set(tokens(query))];
  const terms = every.filter((t) => !COMMON.has(t)).length ? every.filter((t) => !COMMON.has(t)) : every;
  if (!terms.length) fail('Pass a subject, e.g. kondo recall "login".');
  const cards = readCards(repo, { merged: true });
  const old = parseDoc(readText(paths(repo).inbox) || "");
  const quiet = fences(old.lines);
  const inbox = old.lines.flatMap((l, i) => (!quiet[i] && /^\s*[-*]\s+\S/.test(l) ? [parseMemory(l.replace(/^\s*[-*]\s+/, ""))] : []));
  const groups = [...cards.map((c) => ({ id: c.id, title: c.title, stage: c.stage, summary: c.summary, entries: memoryOf(c), questions: openQuestions(c) })),
    { id: "", title: "Inbox (older kondo)", stage: "", summary: "", entries: inbox, questions: [] }]
    .map(({ entries, questions, ...g }) => {
      const score = (e) => (exact ? Number(e.id === exact) : hits(terms, `${e.question || ""} ${e.text} ${e.why || ""}`));
      const lines = [...entries, ...questions.map((q) => ({ ...q, kind: "question", date: "" }))]
        .map((e) => ({ ...e, hits: score(e) })).filter((e) => e.hits && (all || exact || !e.replacedBy))
        .sort((a, b) => b.hits - a.hits || String(b.date).localeCompare(String(a.date)));
      const title = exact ? 0 : hits(terms, `${g.title} ${g.id}`);
      const summary = exact ? 0 : hits(terms, g.summary);
      return { ...g, lines, inTitle: title > 0, inSummary: summary > 0, score: 3 * title + summary + lines.reduce((n, e) => n + e.hits, 0) };
    }).filter((g) => g.score).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return { query: String(query), total: groups.length, groups: groups.slice(0, limit) };
}

// Decisions, notes and Log lines added since `before` (the card text in git HEAD) that carry the user's
// name and were not written by kondo. A detection, not a guarantee: whoever can edit the file can also
// edit the witness.
export function tampered(card, before, witness) {
  const known = new Set(before === null ? [] : [...["decisions", "notes", "log"].flatMap((k) => bullets(parseDoc(before), k, CARD.aliases).map((b) => b.text))]);
  return ["decisions", "notes", "log"].flatMap((k) => bullets(card.doc, k, CARD.aliases).map((b) => ({ section: k, text: b.text })))
    .filter((l) => !known.has(l.text) && !witness.has(sha(l.text)))
    // Judged by the same parsers that read the card, so no spelling passes as the user's and escapes here.
    .filter((l) => {
      if (l.section === "log") {
        const e = parseLog(l.text);
        return Boolean(e.to) || e.by === "user" || /by\s*=\s*user/i.test(l.text);
      }
      const e = parseMemory(l.text, l.section);
      return e.kind === "decision" || e.by === "user";
    });
}

export function readWitness(repo) {
  const text = readText(paths(repo).witness);
  const byCard = new Map();
  for (const raw of (text || "").split("\n")) {
    try {
      const e = JSON.parse(raw);
      if (!byCard.has(e.item)) byCard.set(e.item, new Set());
      for (const h of e.lines) byCard.get(e.item).add(h);
    } catch {
      /* blank or torn line */
    }
  }
  return { exists: text !== null, of: (id) => byCard.get(assertId(id)) || new Set() };
}

export const cardOf = (repo, id, tx) => readCard(repo, id, tx?.read);
