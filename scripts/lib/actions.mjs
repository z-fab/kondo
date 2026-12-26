// Everything that changes a card, for the command line and for the board alike. Each action runs in one
// write transaction: it reads, checks and writes, or it writes nothing.
import { KondoError, STAGES, actorOf, addLog, appendTo, assertId, assertReady, attribution, cardFiles, clip, docText, fail, isDate, needsUser, newCardDoc, oneLine, parseDoc, paths, readAreas, readCard, readCards, readConfig, readText, relative, setField, today, transaction, writeCard } from "./store.mjs";
import { addDecision, addNote, addQuestion, answerQuestion, parseMemory, readWitness, refId, recall, tampered } from "./memory.mjs";
import { PLAN_SECTIONS, readDesign, readPlan } from "./docs.mjs";
import { atHead, changedPaths, cleanRef, deliveryOf, fingerprint, identity, isSubmodule, refProblem, storedPaths } from "./delivery.mjs";
import { readProject } from "./project.mjs";
import { designOk, evaluate, load, notices, passage } from "./gates.mjs";

const PLAN = { aliases: PLAN_SECTIONS, titles: { tasks: "Tasks" }, order: ["goal", "approach", "tasks", "previous", "tests", "manual", "screens", "try"] };

// Runs one action. `via` is "cli" or "board"; what the user did on the board is left for the agent to read.
function act(repo, { via = "cli", userSaid, dryRun = false, now = new Date() } = {}, name, work) {
  assertReady(repo);
  const actor = actorOf({ via, userSaid });
  return transaction(repo, { dryRun }, (tx) => {
    const out = work({ tx, actor, now, read: (id) => readCard(repo, id, tx.read) });
    if (via === "board") tx.append(paths(repo).activity, `${JSON.stringify({ ts: now.toISOString(), kind: "write", source: "ui", action: name, item: out.id || "", summary: out.message })}\n`);
    return out;
  });
}

const open = (card, what) => {
  if (card.mergedInto) fail(`"${card.id}" was merged into "${card.mergedInto}".`);
  if (card.status === "done") fail(`"${card.id}" is done and does not take ${what}. A new request is a new card: kondo new <id> --follows ${card.id}`);
  if (card.status === "archived") fail(`"${card.id}" is archived. Bring it back first: kondo move ${card.id} shaping --user-said "..."`);
};

// A decision that may change an approved Design takes the approval away, on a paused card too: the pause
// stays, and the card waits in shaping.
function afterDecision(card, noDesign, now) {
  if (card.status === "building") return " The card is in building: if this asks for work, add it under Tasks in plan.md, even when it is small or done already.";
  if (card.status !== "ready" || noDesign) return "";
  addLog(card, `ready -> shaping by=agent via=cli — a new decision changes the approved Design`, { now });
  setField(card.doc, "status", "shaping");
  setField(card.doc, "design_ok", undefined);
  setField(card.doc, "rank", "");
  return ` It went back to shaping: the decision changes the approved Design.`;
}

// The line used as the source of a decision must have been written by kondo (or be in the last commit).
function trusted(repo, card, source) {
  const witness = readWitness(repo);
  const heads = atHead(repo, [relative(repo, card.files.card)]);
  if (!witness.exists || !heads.size) return;
  const id = refId(source);
  const forged = tampered(card, [...heads.values()][0], witness.of(card.id)).some((l) => parseMemory(l.text, l.section).id === id);
  if (forged) fail(`^${id} was not written by kondo, so it cannot be the source of a decision. Use the user's words with --user-said.`);
}

function checkLinks(repo, id, { follows = [], related = [] }) {
  const cards = new Map(readCards(repo, { merged: true }).map((c) => [c.id, c]));
  for (const other of [...follows, ...related]) {
    assertId(other);
    if (other === id) fail("A card cannot be linked to itself.");
    if (!cards.has(other)) fail(`There is no card "${other}".`, { code: "not_found", id: other });
  }
  const queue = [...follows];
  const seen = new Set();
  while (queue.length) {
    const at = queue.pop();
    if (at === id) fail(`"${id}" already comes before "${follows.join(", ")}": following it would close a circle.`);
    if (!seen.has(at)) queue.push(...(cards.get(at)?.follows || []));
    seen.add(at);
  }
}

function checkedAreas(repo, value) {
  const slugs = [...new Set([].concat(value).map(oneLine).filter(Boolean))];
  if (!slugs.length) return "";
  const areas = readAreas(repo);
  const active = areas.filter((a) => !a.retired).map((a) => a.slug);
  for (const slug of slugs) if (!active.includes(slug)) fail(`There is no area "${slug}" in use. Areas are lines of .kondo/areas.md${active.length ? `: ${active.join(", ")}` : ""}.`);
  return slugs.length === 1 ? slugs[0] : slugs;
}

export function createCard(repo, { id, title, summary = "", area = "", milestone = "", follows = [], related = [], ...options }) {
  return act(repo, options, "new", ({ tx, actor, now }) => {
    assertId(id);
    if (["new", "all", "merged", "refs", "design", "plan"].includes(id)) fail(`"${id}" is a reserved name.`);
    if (cardFiles(repo, id).exists) fail(`There is already a card "${id}".`);
    const name = oneLine(title);
    if (!name) fail("The card needs a --title.");
    if (oneLine(summary).length > 400) fail("The summary has more than 400 characters: one line is enough.");
    const areas = checkedAreas(repo, area);
    checkLinks(repo, id, { follows, related });
    const doc = newCardDoc({ id, title: name, summary: oneLine(summary), status: "idea", rank: "", ...(areas ? { area: areas } : {}), milestone: oneLine(milestone), delivery: "", next: "", blocked: "",
      ...(follows.length ? { follows } : {}), ...(related.length ? { related } : {}), created_at: today(now), updated_at: today(now) });
    const card = { id, doc, files: cardFiles(repo, id), log: [] };
    addLog(card, `new -> idea ${attribution(actor)}`, { now });
    writeCard(tx, repo, card, { now });
    const like = recall(repo, `${name} ${summary}`, { limit: 4 }).groups.filter((g) => g.id && g.id !== id && g.inTitle).slice(0, 3).map((g) => ({ id: g.id, title: g.title, stage: g.stage }));
    return { id, like, message: `Created "${id}" in idea.` };
  });
}

const FIELDS = ["title", "summary", "area", "milestone", "next", "blocked"];
export function setCard(repo, { id, follows = [], related = [], unlink = [], pause, until, resume = false, rank, commit, ...rest }) {
  const { via, userSaid, dryRun, now: at, ...fields } = rest;
  return act(repo, { via, userSaid, dryRun, now: at }, resume ? "resume" : pause ? "pause" : "set", ({ tx, actor, now, read }) => {
    const card = read(id);
    const changed = [];
    const set = (key, value) => {
      setField(card.doc, key, value);
      changed.push(key);
    };
    for (const key of FIELDS) {
      if (fields[key] === undefined) continue;
      if (["done", "archived"].includes(card.status) && !["area", "milestone"].includes(key)) open(card, `a new ${key}`);
      if (key === "area") {
        set(key, checkedAreas(repo, fields[key]));
        continue;
      }
      const value = oneLine(fields[key]);
      if (key === "title" && !value) fail("The title cannot be empty.");
      if (value.length > 400) fail(`${key} has more than 400 characters: one line is enough.`);
      set(key, value);
      if (key === "next") setField(card.doc, "next_at", now.toISOString());
    }
    if (rank !== undefined) {
      if (card.status !== "ready") fail("Only a card in ready has a place in the queue.");
      if (actor.by !== "user") fail(needsUser("The order of the queue"));
      if (!Number.isInteger(Number(rank)) || Number(rank) < 1) fail("--position is a number from 1.");
      const queue = readCards(repo).filter((c) => c.status === "ready" && c.id !== id).sort(byRank);
      queue.splice(Number(rank) - 1, 0, card);
      queue.forEach((c, i) => {
        if (c.rank === (i + 1) * 10) return;
        setField(c.doc, "rank", (i + 1) * 10);
        if (c !== card) writeCard(tx, repo, c, { now, touch: false });
      });
      changed.push("position");
    }
    const links = (key, added) => {
      const next = [...new Set([...card[key], ...added])].filter((x) => !unlink.includes(x));
      if (next.join() !== card[key].join() || card.doc.data.links_pending) {
        setField(card.doc, key, next.length ? next : undefined);
        card[key] = next;
      }
    };
    if (follows.length || related.length || unlink.length) {
      checkLinks(repo, id, { follows, related });
      const lost = unlink.filter((x) => !card.follows.includes(x) && !card.related.includes(x));
      if (lost.length) fail(`"${id}" has no link to ${lost.join(", ")}.`);
      links("follows", follows);
      links("related", related);
      setField(card.doc, "links_pending", undefined);
      changed.push("links");
    }
    if (pause !== undefined) {
      open(card, "a pause");
      if (actor.by !== "user") fail(needsUser("Pausing a card"));
      if (!oneLine(pause)) fail("Say why with --pause \"reason\".");
      const back = oneLine(until);
      if (!back) fail("A pause needs a date or a condition to come back: --until 2027-01-15 or --until \"when the new cover is ready\".");
      if (isDate(back) && back <= today(now)) fail("The date to come back must be in the future.");
      set("hold", oneLine(pause));
      setField(card.doc, "resume_when", back);
      addLog(card, `paused ${attribution(actor)} — ${oneLine(pause)}; back ${isDate(back) ? "on" : "when"} ${back}`, { now });
    }
    if (resume) {
      open(card, "a resume");
      if (actor.by !== "user") fail(needsUser("Resuming a card"));
      setField(card.doc, "hold", undefined);
      setField(card.doc, "resume_when", undefined);
      addLog(card, `resumed ${attribution(actor)}`, { now });
      changed.push("resumed");
    }
    if (commit !== undefined) {
      if (!["review", "done"].includes(card.status) || card.delivery !== "checkout") fail("--commit records where a checkout delivery was committed.");
      const ref = cleanRef(/^commit:/i.test(commit) ? commit : `commit:${commit}`);
      const problem = refProblem(repo, ref);
      if (problem) fail(problem);
      const list = storedPaths(card.doc.data) || [];
      if (!list.length || fingerprint(repo, list, ref.slice(7)) !== card.doc.data.checkout_hash) fail(`${ref} does not hold the files as they were delivered.`);
      set("delivery_commit", ref);
    }
    if (!changed.length) fail("Nothing to change.");
    writeCard(tx, repo, card, { now });
    return { id, changed, message: `Updated "${id}": ${changed.join(", ")}.` };
  });
}

export function ask(repo, { id, question, options = [], ...rest }) {
  return act(repo, rest, "ask", ({ tx, now, read }) => {
    const card = read(id);
    open(card, "questions");
    const out = addQuestion(repo, tx, card, { text: question, options });
    writeCard(tx, repo, card, { now });
    return { id, ...out, message: `Question ^${out.questionId} is open on "${id}".` };
  });
}

export function answer(repo, { id, question, answer: text, why, noDesign, source, ...rest }) {
  return act(repo, rest, "answer", ({ tx, actor, now, read }) => {
    const card = read(id);
    open(card, "answers");
    if (source) trusted(repo, card, source);
    const out = answerQuestion(repo, tx, card, { question, answer: text, why, noDesign, source, actor, now });
    const moved = afterDecision(card, noDesign, now);
    writeCard(tx, repo, card, { now });
    return { id, ...out, message: `Answered on "${id}" (^${out.memoryId}).${moved}` };
  });
}

export function note(repo, { id, text, decision = false, why, replaces, noDesign, source, exception, ...rest }) {
  return act(repo, rest, decision ? "decision" : "note", ({ tx, actor, now, read }) => {
    const card = read(id);
    if (decision) open(card, "decisions");
    else if (why || noDesign || source || exception) fail("--why, --source, --exception and --no-design-change go with --decision.");
    if (source) trusted(repo, card, source);
    if (exception) {
      const known = readProject(repo).guidelines.map((g) => g.id).filter(Boolean);
      if (!known.includes(String(exception).replace(/^\^/, ""))) fail(`There is no guideline ${exception} in the Project (kondo project lists them).`);
    }
    const out = decision ? addDecision(repo, tx, card, { text, why, replaces, noDesign, source, exception, actor, now }) : addNote(repo, tx, card, { text, replaces, actor, now });
    const moved = decision ? afterDecision(card, noDesign, now) : "";
    writeCard(tx, repo, card, { now });
    return { id, ...out, message: `${decision ? "Decision" : "Note"} ^${out.memoryId} on "${id}".${moved}` };
  });
}

export const byRank = (a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.created.localeCompare(b.created) || a.id.localeCompare(b.id);

// Points about the other cards: they inform, they do not stop.
function crowd(repo, card, to) {
  const cards = readCards(repo).filter((c) => c.id !== card.id);
  const config = readConfig(repo);
  const out = [];
  if (to === "building") {
    const busy = cards.filter((c) => c.status === "building" && !c.hold);
    if (busy.length >= config.building) out.push(`${busy.length + 1} cards in building now (the limit you set is ${config.building}): ${[...busy.map((c) => c.id), card.id].join(", ")}`);
    const ahead = cards.filter((c) => c.status === "ready" && !c.hold && (card.status !== "ready" || byRank(c, card) < 0)).sort(byRank);
    if (ahead.length) out.push(`It goes ahead of ${ahead.length} card(s) in the queue: ${ahead.slice(0, 3).map((c) => c.id).join(", ")}`);
  }
  if (to === "review") {
    const waiting = cards.filter((c) => c.status === "review");
    if (waiting.length >= config.review) out.push(`${waiting.length + 1} deliveries wait for the user (the limit you set is ${config.review})`);
  }
  return out;
}

export function moveCard(repo, { id, to, ref, note: why = "", adjust = [], accept = [], delivery, design, supersededBy, expect, ...rest }) {
  return act(repo, rest, to === "done" ? "approve" : `move-${to}`, ({ tx, actor, now, read }) => {
    if (!STAGES.includes(to)) fail(`Unknown stage "${to}". Stages: ${STAGES.join(", ")}.`);
    const card = read(id);
    const from = card.status;
    const view = load(repo, card, tx.read);
    const points = adjust.map(oneLine).filter(Boolean);
    const input = { ref, note: supersededBy && !oneLine(why) ? `replaced by ${supersededBy}` : why, adjust: points, accept: accept.map(oneLine), delivery, design };
    // The board says in which stage the card was shown: the same click means another thing in another stage.
    if (expect && from !== expect) throw new KondoError(`"${id}" is in ${from} now, not in ${expect}: look at it again and decide.`, { code: "missing", missing: [{ code: "other_stage", message: `it is in ${from} now, not in ${expect}` }] });
    const missing = evaluate(view, to, input, actor);
    if (supersededBy) {
      if (to !== "archived") missing.push({ code: "superseded", message: "--superseded-by goes with archived" });
      else if (supersededBy === id || !cardFiles(repo, supersededBy).exists) missing.push({ code: "superseded", message: `there is no other card "${supersededBy}"` });
    }
    if (missing.length) throw new KondoError(`"${id}" cannot go from ${from} to ${to} yet:\n${missing.map((m) => `  - ${m.message}`).join("\n")}`, { code: "missing", missing });

    const warnings = [...crowd(repo, card, to), ...notices(view).map((n) => n.message)];
    let extra = oneLine(input.note);
    setField(card.doc, "status", to);
    card.status = to;
    card.stage = to;
    if (passage(from, to).approvesDesign) setField(card.doc, "design_ok", designOk(card, view.design));
    if (to === "ready") setField(card.doc, "rank", Math.max(0, ...readCards(repo).filter((c) => c.status === "ready").map((c) => c.rank || 0)) + 10);
    else if (from === "ready") setField(card.doc, "rank", "");
    if (to === "shaping") setField(card.doc, "design_ok", undefined);
    if (to === "review") {
      const clean = cleanRef(ref);
      const all = clean === "checkout" ? changedPaths(repo) : null;
      const files = all && all.filter((f) => !isSubmodule(repo, f));
      if (files && files.length < all.length) warnings.push(`not covered by this delivery: ${all.filter((f) => !files.includes(f)).join(", ")} (a submodule is delivered by its own commit)`);
      if (files && !files.length) fail("The checkout has no change to deliver. Use --ref commit:<sha> for work that is already committed.");
      card.delivery = clean;
      setField(card.doc, "delivery", clean);
      setField(card.doc, "checkout_hash", files ? fingerprint(repo, files) : undefined);
      setField(card.doc, "checkout_paths", files || undefined);
      setField(card.doc, "delivery_commit", undefined);
      setField(card.doc, "next", "");
    }
    if (from === "review" && to === "building") {
      reopen(tx, card, view.plan, points);
      for (const key of ["checkout_hash", "checkout_paths", "delivery_commit", "delivery_id"]) setField(card.doc, key, undefined);
      setField(card.doc, "delivery", "");
      extra ||= clip(points.join("; "), 300);
    }
    let approved = "";
    if (to === "done") {
      approved = delivery;
      setField(card.doc, "delivery_id", delivery);
      setField(card.doc, "approved", delivery);
      setField(card.doc, "next", "");
      extra = [`delivery ${delivery}`, input.accept.length && `accepted without proof: ${input.accept.map((a) => JSON.stringify(a)).join(", ")}`, extra].filter(Boolean).join("; ");
    }
    // The implemented work of an older kondo that froze a scope: the new passages replace those marks.
    for (const key of ["design_outdated", "delivered_scope", "rework_from_seq"]) if (key in card.doc.data) setField(card.doc, key, undefined);
    addLog(card, `${from} -> ${to} ${attribution(actor)}${extra ? ` — ${extra}` : ""}`, { now });
    if (to === "review") {
      approved = identity(card, view.plan);
      setField(card.doc, "delivery_id", approved);
    }
    if (supersededBy) {
      const next = readCard(repo, supersededBy, tx.read);
      checkLinks(repo, supersededBy, { follows: [id] });
      setField(next.doc, "follows", [...new Set([...next.follows, id])]);
      writeCard(tx, repo, next, { now });
    }
    writeCard(tx, repo, card, { now });
    const pending = to === "review" ? view.plan.checks.filter((c) => c.state === "pending").map((c) => c.text) : [];
    return { id, from, to, delivery: approved, pending, warnings, message: `"${id}": ${from} -> ${to}${approved ? ` (delivery ${approved})` : ""}.` };
  });
}

// The Plan of a returned delivery: one task for each point, and every proof waits to be renewed.
function reopen(tx, card, plan, points) {
  const doc = plan.doc || parseDoc(`# Plan: ${card.title}\n`);
  for (const c of plan.checks) {
    const line = doc.lines[c.at];
    const before = c.proof ? `${c.proof.command} → ${c.proof.result}` : c.result ? `failed: ${c.result}` : c.previous;
    const prefix = line.match(/^\s*[-*]\s+/)[0];
    doc.lines[c.at] = `${prefix}[ ] ${c.text}${before ? ` — previous: ${before}` : ""}`;
  }
  appendTo(doc, "tasks", points.map((p) => `- [ ] ${p}`), PLAN);
  tx.write(card.files.plan, docText(doc));
}

// --- Marks of the user's own list (Your turn) ----------------------------------------------------
// They help the user keep track, on this computer only. A new delivery or Design starts a new list.

export const stepsKey = (card, design, plan, repo) => (["review", "done"].includes(card.stage) ? `d:${deliveryOf(repo, card, plan, { checkFiles: false }).id}` : `s:${card.stage}:${design.hash}`);
export function readSteps(repo, id, key) {
  try {
    const own = JSON.parse(readText(paths(repo).steps) || "{}")[id];
    return own?.key === key ? own.done : [];
  } catch {
    return [];
  }
}
export function markStep(repo, { id, step, done = true, dryRun = false }) {
  assertReady(repo);
  return transaction(repo, { dryRun }, (tx) => {
    const card = readCard(repo, id, tx.read);
    const key = stepsKey(card, readDesign(repo, card), readPlan(card), repo);
    const name = oneLine(step);
    if (!name || name.length > 300) fail("Which step?");
    let all = {};
    try {
      all = JSON.parse(tx.read(paths(repo).steps) || "{}");
    } catch {
      /* start again */
    }
    const marked = new Set(all[id]?.key === key ? all[id].done : []);
    if (done) marked.add(name);
    else marked.delete(name);
    all[id] = { key, done: [...marked] };
    tx.write(paths(repo).steps, `${JSON.stringify(all)}\n`);
    return { id, done: all[id].done, message: done ? "Marked." : "Unmarked." };
  });
}
