// kondo check: one card (what it still needs for its next stage) or the whole project (what is wrong).
import path from "node:path";
import { astray, STAGES, readCard, readCards, relative, scan } from "./store.mjs";
import { memoryOf, questionsOf, readWitness, tampered } from "./memory.mjs";
import { atHead, deliveryOf } from "./delivery.mjs";
import { inStep, load, missing, notices } from "./gates.mjs";
import { badUses, needsDefinition, readProject } from "./project.mjs";

// Facts that should never happen to a card file: { level: "error" | "warning", code, message }.
function integrity(repo, view, { heads, witness, known, areas }) {
  const { card, plan } = view;
  const out = [];
  const add = (level, code, message) => out.push({ level, code, message });
  if (!STAGES.includes(card.status)) add("error", "stage", `unknown stage "${card.status}"`);
  if (card.doc.data.id && card.doc.data.id !== card.id) add("error", "id", `the file says its id is "${card.doc.data.id}"`);
  for (const other of [...card.follows, ...card.related]) if (!known.has(other)) add("error", "link", `it is linked to "${other}", which does not exist`);
  for (const slug of card.areas) if (!areas.has(slug)) add("warning", "area", `the area "${slug}" is not in .kondo/areas.md`);
  // Lines are compared with the last commit: without one, or without the witness of this computer, there
  // is nothing to say about who wrote them.
  const before = heads.get(relative(repo, card.files.card)) ?? null;
  if (witness.exists && heads.size) {
    for (const line of tampered(card, before, witness.of(card.id))) {
      add("error", "written_by_hand", `a line of ${line.section} was not written by kondo: "${line.text.slice(0, 100)}"`);
    }
  }
  if (!["done", "archived"].includes(card.status)) for (const use of badUses(repo, view.design.uses)) add("warning", "uses", `the Design uses a part of the Project that does not exist: ${use}`);
  if (card.status === "done") {
    const now = deliveryOf(repo, card, plan);
    if (now.changed) add("error", "done_changed", `${now.changed} after the user approved it (delivery ${now.id}): put it back, or open a new card for the new work`);
    const last = card.log.findLast((e) => e.to === "done");
    if (last && last.by !== "user") add("warning", "no_approval", "it is done with no approval of the user in the Log");
  }
  if (card.status === "review") {
    const now = deliveryOf(repo, card, plan);
    if (now.changed) add("warning", "delivery_changed", `${now.changed} after the delivery ${now.id}: deliver it again before asking for the approval`);
  }
  return out;
}

function context(repo, cards, { all = false } = {}) {
  const areas = new Map(readProject(repo).areas.map((a) => [a.slug, a]));
  const used = new Set(cards.flatMap((c) => c.areas));
  const missing = [...areas.values()].filter((a) => (all || used.has(a.slug)) && needsDefinition(a)).map((a) => a.slug);
  return {
    areas, warnings: missing.length ? [{ level: "warning", code: "area_undefined", message: `areas with no goal written: ${missing.join(", ")}. Define each one with the user when you work on it, or add "| grouping" to its line in .kondo/areas.md` }] : [],
    heads: atHead(repo, cards.map((c) => relative(repo, c.files.card))),
    witness: readWitness(repo), known: new Set(scan(repo).cards.map((c) => c.id)),
  };
}

export function checkCard(repo, id) {
  const card = readCard(repo, id);
  const view = load(repo, card);
  const next = missing(view);
  const ctx = context(repo, [card]);
  const found = [...integrity(repo, view, ctx), ...ctx.warnings];
  return {
    id, stage: card.status, next: next.to, by: next.by, missing: next.missing,
    errors: found.filter((f) => f.level === "error"), notices: [...found.filter((f) => f.level === "warning"), ...notices(view)],
    ok: !next.missing.length && !found.some((f) => f.level === "error"),
  };
}

export function checkAll(repo) {
  const cards = readCards(repo, { merged: true });
  const ctx = context(repo, cards, { all: true });
  const out = ctx.warnings.map((w) => ({ id: "", ...w }));
  const owners = new Map();
  for (const card of cards) {
    const view = load(repo, card);
    for (const entry of integrity(repo, view, ctx)) out.push({ id: card.id, ...entry });
    if (["ready", "building"].includes(card.status) && !card.hold) for (const m of inStep(view)) out.push({ id: card.id, level: "warning", ...m });
    for (const e of [...memoryOf(card), ...questionsOf(card)]) {
      if (!e.id) continue;
      if (owners.has(e.id)) out.push({ id: card.id, level: "error", code: "same_id", message: `^${e.id} is also used in "${owners.get(e.id)}"` });
      owners.set(e.id, card.id);
    }
  }
  for (const c of scan(repo).cards) for (const name of ["design.md", "plan.md"]) if (astray(path.join(c.dir, name))) out.push({ id: c.id, level: "error", code: "outside", message: `${relative(repo, path.join(c.dir, name))} is a link to a file outside .kondo/, and is not read` });
  for (const folder of scan(repo).strays) out.push({ id: "", level: "warning", code: "stray", message: `${relative(repo, folder)} is not a card (it has no ${path.basename(folder)}.md)` });
  return { cards: cards.length, errors: out.filter((e) => e.level === "error"), warnings: out.filter((e) => e.level === "warning"), ok: !out.some((e) => e.level === "error") };
}
