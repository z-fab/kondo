// What people and agents read: where the project is (status) and one card (brief).
import fs from "node:fs";

import { COLUMNS, clip, daysBetween, isDate, oneLine, paths, readCard, readCards, readConfig, readText, relative, stageSince, today, transaction } from "./store.mjs";
import { decisionsOf, notesOf, openQuestions } from "./memory.mjs";
import { lastDecision, planOpen } from "./docs.mjs";
import { deliveryOf } from "./delivery.mjs";
import { load, missing, notices } from "./gates.mjs";
import { byRank } from "./actions.mjs";
import { emptyArea, guidelinesFor, needsDefinition, readProject } from "./project.mjs";

// The last day something changed on a card, its Design and Plan (edited directly) included.
export function lastChange(card) {
  const days = [card.updated, card.created].filter(isDate);
  for (const file of [card.files.design, card.files.plan]) {
    const stat = fs.statSync(file, { throwIfNoEntry: false });
    if (stat) days.push(today(stat.mtime));
  }
  return days.sort().at(-1) || "";
}

// How a card stands in time: paused, back from a pause, or stopped for too long.
export function pace(card, { staleDays, day }) {
  if (["done", "archived"].includes(card.stage)) return { state: "" };
  if (card.hold) return isDate(card.resumeWhen) && card.resumeWhen <= day ? { state: "back", until: card.resumeWhen } : { state: "paused", until: card.resumeWhen };
  const since = lastChange(card);
  const days = since ? daysBetween(since, day) : 0;
  return ["shaping", "ready"].includes(card.stage) && days >= staleDays ? { state: "stale", days } : { state: "" };
}

// What was done on the board and not read yet. The place in the file is what counts, not the time: two
// changes can have the same one, and a slower process can write an earlier one later.
export function unread(repo) {
  const text = readText(paths(repo).activity) || "";
  let seen = {};
  try {
    seen = JSON.parse(readText(paths(repo).seen) || "{}") || {};
  } catch {
    /* never read */
  }
  const from = Number.isInteger(seen.offset) && seen.offset <= text.length ? seen.offset : 0;
  const before = Number.isInteger(seen.offset) ? "" : String(seen.board || "");
  let at = from;
  return text.slice(from).split("\n").slice(0, -1).flatMap((line) => {
    at += line.length + 1;
    try {
      const e = JSON.parse(line);
      return e.source === "ui" && e.kind === "write" && e.ts > before ? [{ ...e, end: at }] : [];
    } catch {
      return [];
    }
  });
}
// Marks as read only what was shown: a change made on the board in the meantime stays unread.
export function markSeen(repo, events, { dryRun = false } = {}) {
  if (!events.length) return;
  transaction(repo, { dryRun }, (tx) => tx.write(paths(repo).seen, `${JSON.stringify({ offset: Math.max(...events.map((e) => e.end)) })}\n`));
}

const WEIGHT = { building: 300, ready: 200, shaping: 100, idea: 0 };

// files: false leaves the delivered files unread (the session hook, which must not wait for Git).
export function overview(repo, { files = true, now = new Date(), cards = readCards(repo), project = readProject(repo) } = {}) {
  const config = readConfig(repo);
  const day = today(now);
  const stages = Object.fromEntries(COLUMNS.map((s) => [s, cards.filter((c) => c.stage === s)]));
  const active = cards.filter((c) => !["done", "archived"].includes(c.stage));
  const views = new Map(active.filter((c) => c.stage !== "idea").map((c) => [c.id, load(repo, c, undefined, { files })]));
  const line = (c, more = {}) => ({ id: c.id, title: c.title, stage: c.stage, ...more });
  const tempo = new Map(active.map((c) => [c.id, pace(c, { staleDays: config.staleDays, day })]));
  const going = (c) => !c.hold;
  const queue = stages.ready.sort(byRank);

  const review = stages.review.filter(going).map((c) => {
    const d = deliveryOf(repo, c, views.get(c.id).plan, { checkFiles: files });
    return line(c, { delivery: d.id, ref: d.ref, pending: d.pending.length, changed: d.changed, since: stageSince(c) });
  });
  // The questions that free the most: work that is waiting, then what is only waiting for the answer.
  const followers = (id) => active.filter((c) => c.follows.includes(id)).length;
  const questions = active.filter(going).flatMap((c) => {
    const open = openQuestions(c);
    const rest = views.has(c.id) ? missing(views.get(c.id)).missing.filter((m) => m.code !== "open_questions").length : 9;
    return open.map((q) => ({ ...line(c), question: q.text, questionId: q.id, options: q.options, weight: WEIGHT[c.stage] + 20 * followers(c.id) - 5 * open.length - rest }));
  }).sort((a, b) => b.weight - a.weight || a.id.localeCompare(b.id)).map(({ weight, ...q }) => q);
  const designs = stages.shaping.filter(going).filter((c) => !missing(views.get(c.id)).missing.length).map((c) => line(c));
  const building = stages.building.map((c) => {
    const { plan } = views.get(c.id);
    const open = planOpen(plan);
    return line(c, { next: c.next, blocked: c.blocked, paused: c.hold, tasks: { done: plan.tasks.length - open.length, total: plan.tasks.length }, doing: plan.tasks.filter((t) => t.state === "doing").map((t) => t.text), since: stageSince(c) });
  });
  // Finished work left in building: the user does not know that it waits for them.
  const finished = stages.building.filter(going).filter((c) => !c.blocked && !missing(views.get(c.id)).missing.length);
  const board = unread(repo);
  const epics = project.areas.filter((a) => a.defined && a.epic && !a.retired).flatMap((a) => {
    const own = cards.filter((c) => !c.mergedInto && c.stage !== "archived" && c.areas.includes(a.slug));
    if (!own.length || !own.every((c) => c.stage === "done")) return [];
    const next = a.ends ? `Check whether the end condition was reached: "${clip(a.ends, 200)}"` : "It can be closed with the user's OK.";
    return [{ id: "", kind: "epic", area: a.slug, text: `All cards in the epic ${clip(a.name, 60)} (${a.slug}) are done. ${next}` }];
  });
  const alerts = [
    ...review.filter((r) => r.changed).map((r) => ({ id: r.id, kind: "changed", text: `${r.changed} after the delivery: it has to be delivered again before you approve it` })),
    ...finished.map((c) => ({ id: c.id, kind: "finished", text: "every task is finished and the card is still in building: write the proofs and deliver it now (kondo move " + c.id + " review)" })),
    ...(board.length ? [{ id: "", kind: "board", text: `${board.length} change(s) made on the board and not read by the agent yet`, items: board.slice(-10).map((e) => ({ id: e.item, action: e.action, text: e.summary })) }] : []),
    ...epics,
    ...active.filter((c) => tempo.get(c.id).state === "back").map((c) => ({ id: c.id, kind: "back", text: `the pause ended on ${c.resumeWhen}: resume, pause again or archive?` })),
    ...active.filter((c) => tempo.get(c.id).state === "stale").sort((a, b) => tempo.get(b.id).days - tempo.get(a.id).days)
      .map((c) => ({ id: c.id, kind: "stale", text: `stopped in ${c.stage} for ${tempo.get(c.id).days} days: resume, pause or archive?` })),
  ];
  return {
    goal: project.goal, projectEmpty: project.empty || !project.goal, counts: Object.fromEntries(COLUMNS.map((s) => [s, stages[s].length])),
    review, designs, questions, building, queue: queue.filter(going).map((c, i) => line(c, { position: i + 1 })),
    paused: active.filter((c) => tempo.get(c.id).state === "paused").map((c) => line(c, { why: c.hold, until: c.resumeWhen })),
    ideas: stages.idea.length, alerts, limits: { building: config.building, review: config.review },
  };
}

const more = (list, n, how = "") => (list.length > n ? [`  … ${list.length - n} more${how}`] : []);
export function statusText(o, { all = false, name = "" } = {}) {
  const n = all ? Infinity : 3;
  const long = all ? Infinity : 6;
  const out = [`${name ? `${name} · ` : ""}${COLUMNS.map((s) => `${s} ${o.counts[s]}`).join(" · ")}`];
  if (o.goal) out.push(`Goal: ${clip(o.goal, 200)}`);
  const block = (title, lines) => lines.length && out.push("", title, ...lines);
  block("Waiting for the user", [
    ...o.review.slice(0, long).map((r) => `  review   ${r.id} — ${clip(r.title, 70)} (delivery ${r.delivery}${r.pending ? `, ${r.pending} without proof` : ""})`), ...more(o.review, long),
    ...o.designs.slice(0, long).map((d) => `  approve  ${d.id} — ${clip(d.title, 70)}: the Design is ready`), ...more(o.designs, long),
    ...o.questions.slice(0, n).map((q) => `  answer   ${q.id} — ${clip(q.question, 140)}${q.options.length ? ` [${q.options.map((x) => clip(x, 40)).join(" | ")}]` : ""}`),
    ...(o.questions.length > n ? [`  … ${o.questions.length} open questions in all`] : []),
  ]);
  block("In building", [...o.building.slice(0, long).map((b) => `  ${b.id} — ${clip(b.title, 60)} · ${b.tasks.done}/${b.tasks.total} tasks${b.paused ? ` · paused: ${clip(b.paused, 60)}` : b.blocked ? ` · blocked: ${clip(b.blocked, 80)}` : b.next ? ` · next: ${clip(b.next, 100)}` : ""}`), ...more(o.building, long)]);
  block("Next in the queue", [...o.queue.slice(0, all ? Infinity : 1).map((q) => `  ${q.position}. ${q.id} — ${clip(q.title, 80)}`), ...more(o.queue, all ? Infinity : 1)]);
  block("Notices", [...o.alerts.slice(0, n).map((a) => `  ${a.id ? `${a.id}: ` : ""}${a.text}`), ...more(o.alerts, n, " (kondo status --all)")]);
  if (all) block("Paused", o.paused.map((p) => `  ${p.id} — ${clip(p.why, 100)} (until ${clip(p.until || "?", 80)})`));
  if (o.projectEmpty) out.push("", "The project has no goal written yet: kondo project --goal \"...\" --user-said \"...\"");
  return out.join("\n");
}

// Everything to know before working on a card.
export function brief(repo, id) {
  const card = readCard(repo, id);
  const view = load(repo, card);
  const cards = readCards(repo, { merged: true });
  const project = readProject(repo);
  const areas = card.areas.map((slug) => project.areas.find((a) => a.slug === slug) || emptyArea({ slug }));
  const undefinedAreas = areas.filter(needsDefinition).map((a) => ({ code: "area_undefined",
    message: `Area "${a.slug}" is not defined. Propose defining it with the user. If they do not want that, mark it as grouping in .kondo/areas.md.` }));
  const at = (other) => cards.find((c) => c.id === other);
  const linked = [
    ...card.follows.map((x) => ["follows", x]), ...cards.filter((c) => c.follows.includes(id)).map((c) => ["followed by", c.id]),
    ...[...new Set([...card.related, ...cards.filter((c) => c.related.includes(id)).map((c) => c.id)])].map((x) => ["related to", x]),
  ].map(([how, x]) => ({ how, id: x, title: at(x)?.title || "(does not exist)", stage: at(x)?.stage || "", decisions: at(x) && how === "follows" ? decisionsOf(at(x)).slice(-5).map((d) => ({ id: d.id, text: d.text })) : [] }));
  const next = missing(view);
  return {
    id, title: card.title, summary: card.summary, stage: card.stage, since: stageSince(card), next: card.next, blocked: card.blocked,
    paused: card.hold ? { why: card.hold, until: card.resumeWhen } : null, area: card.area, areas, milestone: card.milestone, mergedInto: card.mergedInto,
    delivery: deliveryOf(repo, card, view.plan), toMove: next, notices: [...notices(view), ...undefinedAreas], questions: openQuestions(card).map(({ at: _, done, ...q }) => q),
    decisions: decisionsOf(card).map((d) => ({ id: d.id, date: d.date, question: d.question, text: d.text, why: d.why, exception: d.exception })),
    notes: notesOf(card).map((x) => ({ id: x.id, date: x.date, text: x.text })),
    design: { file: relative(repo, card.files.design), exists: view.design.exists, uses: view.design.uses },
    plan: { file: relative(repo, card.files.plan), exists: view.plan.exists, seq: view.plan.seq, last: lastDecision(card), goal: view.plan.goal, open: planOpen(view.plan).map((t) => ({ text: t.text, state: t.state })), tasks: view.plan.tasks.length, checks: view.plan.checks.map((c) => ({ text: c.text, state: c.state })) },
    links: linked, project: { goal: project.goal, guidelines: guidelinesFor(project, { areas: card.areas, uses: view.design.uses }).map((g) => ({ id: g.id, text: g.text, strength: g.strength, section: g.section })),
      sections: project.sections.filter((s) => !s.area) },
  };
}

export function briefText(b) {
  const out = [`${b.id} — ${b.title}`, `Stage: ${b.stage}${b.since ? ` since ${b.since}` : ""}${b.area ? ` · area ${b.areas.map((a) => a.slug).join(", ")}` : ""}${b.delivery ? ` · delivery ${b.delivery.id} (${b.delivery.ref || "no reference"})` : ""}`];
  if (b.summary) out.push(b.summary);
  if (b.mergedInto) out.push(`Merged into ${b.mergedInto}.`);
  if (b.paused) out.push(`PAUSED: ${b.paused.why} — until ${b.paused.until || "?"}`);
  if (b.delivery?.changed) out.push(`${b.delivery.changed} after the delivery: deliver it again before asking for the approval.`);
  if (b.next) out.push(`Next: ${b.next}`);
  if (b.blocked) out.push(`Blocked: ${b.blocked}`);
  const block = (title, lines) => lines.length && out.push("", title, ...lines.map((l) => `  - ${l}`));
  if (b.toMove.to) block(b.toMove.missing.length ? `Missing for ${b.toMove.to}` : `Ready for ${b.toMove.to}${b.toMove.by === "user" ? ": it takes the user's word" : ""}`, b.toMove.missing.map((m) => m.message));
  block("Notices", b.notices.map((n) => n.message));
  block("Open questions", b.questions.map((q) => `${q.id ? `^${q.id} ` : ""}${q.text}${q.options.length ? ` [${q.options.join(" | ")}]` : ""}`));
  block("Decisions", b.decisions.map((d) => `${d.id ? `^${d.id} ` : ""}${d.question ? `${d.question} → ` : ""}${d.text}${d.why ? ` (why: ${d.why})` : ""}${d.exception ? ` [exception to ${d.exception}]` : ""}`));
  block(`Notes${b.notes.length > 8 ? ` (last 8 of ${b.notes.length})` : ""}`, b.notes.slice(-8).map((n) => `${n.id ? `^${n.id} ` : ""}${n.text}`));
  block("Files", [b.design.exists ? b.design.file : `${b.design.file} (not written)`, `${b.plan.file}${b.plan.exists ? "" : " (not written)"}${b.plan.last && b.plan.seq !== b.plan.last ? ` — with all the decisions above taken into account, its plan_seq is ${b.plan.last}` : ""}`]);
  block(`Open tasks (${b.plan.open.length} of ${b.plan.tasks})`, b.plan.open.map((t) => `${t.state === "doing" ? "[doing] " : ""}${t.text}`));
  block("Linked cards", b.links.flatMap((l) => [`${l.how} ${l.id} (${l.stage}) — ${l.title}`, ...l.decisions.map((d) => `  ^${d.id} ${clip(d.text, 160)}`)]));
  if (b.project.goal) out.push("", `Project: ${clip(b.project.goal, 300)}`);
  const defined = b.areas.filter((a) => a.defined);
  for (const a of defined) {
    const fields = [["Goal", a.goal], ["Scope", a.scope], ["Out of scope", a.out]];
    if (a.epic) fields.push(["Ends when", a.ends || "all its cards are done"]);
    const lines = fields.map(([label, text]) => `${label}: ${clip(text, 600) || "(not written)"}`);
    if (fields.some(([, text]) => Array.from(oneLine(text)).length > 600)) lines.push(`Read the full area with kondo project ${a.slug}.`);
    block(`Area: ${a.name} (${a.slug})`, lines);
  }
  const areaRule = (g) => defined.some((a) => a.slug === g.section);
  block("Guidelines that hold here", b.project.guidelines.map((g) => `${areaRule(g) ? `[area ${g.section}] ` : ""}${g.id ? `^${g.id} ` : ""}${g.text}${g.strength === "should" ? " [a preference, not a rule]" : ""}`));
  if (b.project.guidelines.some(areaRule)) out.push("A rule of the Project wins over a rule of an area unless the user recorded an explicit exception. When two areas disagree, show both rules and let the user choose.");
  block("Sections of the Project (kondo project <section> [heading])", b.project.sections.map((s) => `${s.slug} — read when: ${s.when}`));
  return out.join("\n");
}
