// The Design (for the user) and the Plan (for the agent), read from the files the agent edits directly.
import fs from "node:fs";
import path from "node:path";
import { anchor, docBody, fences, inside, isDate, oneLine, parseDoc, readText, sectionsOf, sha } from "./store.mjs";
import { decisionsOf } from "./memory.mjs";

export const DESIGN_SECTIONS = {
  overview: "overview", "visao-geral": "overview", summary: "overview", resumo: "overview",
  "how-it-works": "how", "como-funciona": "how",
  prototype: "prototype", prototipo: "prototype",
  decisions: "decisions", decisoes: "decisions",
  "out-of-scope": "out", "fora-do-escopo": "out", "fora-de-escopo": "out",
};
export const PLAN_SECTIONS = {
  goal: "goal", objetivo: "goal", approach: "approach", abordagem: "approach",
  tasks: "tasks", tarefas: "tasks", tests: "tests", testes: "tests",
  "how-to-check": "manual", "como-conferir": "manual", screens: "screens", telas: "screens",
  "try-it": "try", experimente: "try", "como-testar": "try", "previous-rounds": "previous", "rodadas-anteriores": "previous",
};
const number = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);

// Links and images of a text, outside code: [{ image, text, target }].
export function linksIn(text) {
  const lines = String(text).split("\n");
  const fenced = fences(lines);
  return lines.flatMap((line, i) => (fenced[i] ? [] : [...line.replace(/`[^`]*`/g, "").matchAll(/(!?)\[([^\]]*)\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g)]
    .map((m) => ({ image: m[1] === "!", text: m[2], target: m[3] }))));
}

export function readDesign(repo, card) {
  const raw = readText(card.files.design);
  if (raw === null) return { exists: false, text: "", hash: "", seq: 0, updated: "", sections: [], cited: new Set(), links: [], broken: [], uses: [], uncovered: decisionsOf(card).filter((d) => !d.noDesign) };
  const doc = parseDoc(raw);
  const text = docBody(doc);
  const base = path.dirname(card.files.design);
  const cited = new Set([...text.matchAll(/\^([a-z0-9]{4})(?![a-z0-9])/g)].map((m) => m[1]));
  const links = linksIn(text);
  // An older Design is stamped: what was decided up to design_seq was already considered in it.
  const seq = number(doc.data.design_seq);
  return {
    exists: Boolean(text), text, hash: sha(text), seq, cited, links,
    updated: isDate(doc.data.updated) ? doc.data.updated : "",
    sections: sectionsOf(doc, DESIGN_SECTIONS),
    uses: [doc.data.uses || []].flat().filter(Boolean),
    broken: links.filter((l) => !/^(#|[a-z][a-z0-9+.-]*:)/i.test(l.target)).filter((l) => {
      let target = l.target.split("#")[0].split("?")[0];
      try {
        target = decodeURIComponent(target);
      } catch {
        /* read as written */
      }
      const file = path.resolve(base, target);
      return !inside(repo, file) || !fs.existsSync(file);
    }).map((l) => l.target),
    uncovered: decisionsOf(card).filter((d) => !d.noDesign && !(d.id && cited.has(d.id)) && !(d.seq ? d.seq <= seq : seq > 0)),
  };
}

const BOX = /^(\s*[-*]\s+)\[([ xX/])\]\s+(.+?)\s*$/;
// A proof: "<command> → <result>", with an optional commit mark left by an older kondo.
export function parseProof(raw) {
  const text = oneLine(raw).replace(/\s+@[0-9a-f]{7,40}\+?$/, "");
  const at = Math.max(text.lastIndexOf(" → "), text.lastIndexOf(" -> "));
  if (at < 1) return null;
  const command = text.slice(0, at).trim();
  const result = text.slice(at).replace(/^ (→|->) /, "").trim();
  return command && result ? { command, result } : null;
}

function readBoxes(doc, sections, key, issues) {
  const fenced = fences(doc.lines);
  const out = [];
  for (const s of sections.filter((x) => x.key === key)) {
    let under = false;
    for (let at = s.start + 1; at < s.end; at += 1) {
      const line = doc.lines[at];
      if (fenced[at] || !line.trim() || /^#/.test(line)) continue;
      const m = line.match(BOX);
      if (m) {
        under = true;
        out.push({ at, prefix: m[1], mark: m[2].toLowerCase(), raw: m[3] });
      } else if (/^\s*(?:[-*+]|\d+[.)])\s/.test(line) || !(under && /^(?: {2,}|\t)/.test(line))) {
        if (key !== "manual" || /^\s*(?:[-*+]|\d+[.)])\s/.test(line)) issues.push(`${s.title}: "${oneLine(line).slice(0, 60)}" is not a "- [ ] ..." line`);
      }
    }
  }
  return out;
}

// One test, screen or manual check: passed (with a proof), failed or pending.
function readCheck(box, kind, issues) {
  let text = box.raw;
  const check = { at: box.at, kind, state: "pending", proof: null, result: "", previous: "", text: "" };
  const previous = text.match(/\s+—\s+previous:\s*(.*?)(?=\s+—\s+(?:failed|evidence):|$)/);
  if (previous) {
    check.previous = previous[1].trim();
    text = text.slice(0, previous.index) + text.slice(previous.index + previous[0].length);
  }
  const failed = text.match(/\s+—\s+failed:\s*(.*)$/);
  const proof = text.match(/\s+—\s+evidence:\s*(.*)$/);
  // Marks of an older kondo: neither renews a proof here.
  const old = text.match(/\s+—\s+(?:kept|stale) \(round \d+\):?\s*(.*)$/);
  check.text = text.slice(0, Math.min(...[failed, proof, old].filter(Boolean).map((m) => m.index), text.length)).trim();
  if (old?.[1] && !check.previous) check.previous = old[1].trim();
  if (failed) Object.assign(check, { state: "failed", result: failed[1].trim() });
  else if (proof && !old) {
    check.proof = parseProof(proof[1]);
    if (!check.proof) issues.push(`"${check.text.slice(0, 50)}": write the proof as "— evidence: <command> → <result>"`);
    else if (box.mark === "x") check.state = "passed";
  }
  if (box.mark === "x" && check.state === "pending" && !old && !proof) issues.push(`"${check.text.slice(0, 50)}" is checked without a proof (— evidence: <command> → <result>)`);
  return check;
}

export function readPlan(card, read = readText) {
  const raw = read(card.files.plan);
  const empty = { exists: false, doc: null, text: "", seq: 0, updated: "", goal: "", approach: "", tasks: [], checks: [], tests: [], screens: [], manual: [], manualWhy: "", tryIt: [], issues: [], hash: "" };
  if (raw === null) return empty;
  const doc = parseDoc(raw);
  const sections = sectionsOf(doc, PLAN_SECTIONS);
  const issues = [];
  const prose = (key) => sections.filter((s) => s.key === key).map((s) => doc.lines.slice(s.start + 1, s.end).join("\n").trim()).join("\n\n").trim();
  const tasks = readBoxes(doc, sections, "tasks", issues).map((b) => {
    const skip = b.raw.match(/^~~(.+)~~\s+—\s+skipped\b\s*:?\s*(.*)$/);
    if (skip && !skip[2]) issues.push(`Task "${skip[1].slice(0, 50)}" is skipped without a reason (— skipped: <reason>)`);
    return { at: b.at, text: skip ? skip[1] : b.raw, state: skip ? "skipped" : b.mark === "x" ? "done" : b.mark === "/" ? "doing" : "todo", why: skip?.[2] || "" };
  });
  const checks = ["tests", "screens", "manual"].flatMap((key) => readBoxes(doc, sections, key, issues).map((b) => readCheck(b, key, issues)));
  const twice = checks.find((c, i) => checks.findIndex((x) => x.text === c.text) !== i);
  if (twice) issues.push(`"${twice.text.slice(0, 50)}" appears twice; each check needs its own words`);
  return {
    exists: true, doc, text: docBody(doc), hash: sha(docBody(doc)),
    // Written by the agent: the last decision this Plan takes into account.
    seq: number(doc.data.plan_seq),
    updated: isDate(doc.data.updated) ? doc.data.updated : "",
    goal: prose("goal"), approach: prose("approach"), tasks, checks, issues,
    tests: checks.filter((c) => c.kind === "tests"), screens: checks.filter((c) => c.kind === "screens"), manual: checks.filter((c) => c.kind === "manual"),
    manualWhy: prose("manual").split("\n").filter((l) => l.trim() && !/^\s*[-*]\s/.test(l)).join(" ").trim(),
    tryIt: sections.filter((s) => s.key === "try").flatMap((s) => doc.lines.slice(s.start + 1, s.end)).map((l) => l.match(/^\s*(?:[-*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.+)$/)?.[1]?.trim()).filter(Boolean),
  };
}

// The last decision that may change the Design; the Plan has to have taken it into account.
export const lastDecision = (card) => Math.max(0, ...decisionsOf(card).filter((d) => !d.noDesign).map((d) => d.seq));
export const planBehind = (card, plan) => plan.exists && plan.seq < lastDecision(card);
export const planOpen = (plan) => plan.tasks.filter((t) => t.state === "todo" || t.state === "doing");
export { anchor };
