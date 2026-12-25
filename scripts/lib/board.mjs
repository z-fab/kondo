// The data of the board and its page. The page is one file with everything inside: the live server sends it,
// and `kondo board --out` writes it to disk as a copy for reading.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { fail, inside, leaves, paths, readAreas, readCards, readConfig, readText, relative, scan, sha, stageSince, today } from "./store.mjs";
import { live, memoryOf, openQuestions } from "./memory.mjs";
import { linksIn } from "./docs.mjs";
import { deliveryOf } from "./delivery.mjs";
import { load, missing } from "./gates.mjs";
import { readSteps, stepsKey } from "./actions.mjs";
import { lastChange, overview, pace } from "./views.mjs";
import { readProject, readSection } from "./project.mjs";

const UI = fileURLToPath(new URL("../ui/", import.meta.url));
const IMAGE = 3 * 1024 * 1024; // one image inside a copy for reading
const IMAGES = 24 * 1024 * 1024; // all of them
const WORKING = 15 * 60 * 1000; // a file changed less than this ago: someone is on it

export const TYPES = {
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif", ".svg": "image/svg+xml",
  ".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8", ".js": "text/javascript; charset=utf-8",
};
const SIGNATURES = { "image/png": /^\x89PNG/, "image/jpeg": /^\xff\xd8\xff/, "image/gif": /^GIF8/, "image/webp": /^RIFF.{4}WEBP/s };
// An image is one by its content, not by its name.
export const isImage = (bytes, type) => Boolean(SIGNATURES[type]?.test(bytes.subarray(0, 12).toString("latin1")));

// A file the board may show: inside .kondo/ for real, with no hidden folder on the way (the cache is one).
export function boardFile(repo, rel) {
  const base = paths(repo).base;
  const file = path.resolve(base, rel);
  const outside = (p) => !p || leaves(p);
  try {
    if (outside(path.relative(base, file)) || outside(path.relative(fs.realpathSync(base), fs.realpathSync(file)))) return "";
    return fs.statSync(file).isFile() ? file : "";
  } catch {
    return "";
  }
}

// Where a link of a document leads: { kind: image | page | text | card | code | missing | outside, path }.
function target(repo, from, raw, cards) {
  let name = raw.split("#")[0].split("?")[0];
  try {
    name = decodeURIComponent(name);
  } catch {
    /* read as written */
  }
  const file = path.resolve(from, name);
  let safe = false;
  try {
    safe = inside(repo, file);
  } catch {
    /* a broken link */
  }
  if (!safe) return { kind: "outside", path: raw };
  const shown = relative(repo, file);
  if (!fs.existsSync(file)) return { kind: "missing", path: shown };
  const card = shown.match(/^\.kondo\/cards\/(?:[^/]+\/merged\/)*([^/]+)(?:\/(\1|design|plan)\.md)?$/);
  if (card && cards.has(card[1])) return { kind: "card", path: shown, card: card[1], tab: card[2] === "design" || card[2] === "plan" ? card[2] : "overview" };
  const rel = path.relative(paths(repo).base, file).split(path.sep).join("/");
  if (rel.startsWith("..") || !boardFile(repo, rel)) return { kind: "code", path: shown };
  const type = TYPES[path.extname(file).toLowerCase()] || "";
  return { kind: type.startsWith("image/") ? "image" : type.startsWith("text/html") ? "page" : "text", path: shown, rel };
}

function linksOf(repo, from, text, cards) {
  const out = Object.create(null);
  for (const l of linksIn(text || "")) if (!/^(#|[a-z][a-z0-9+.-]*:)/i.test(l.target)) out[l.target] ??= target(repo, from, l.target, cards);
  return out;
}

const entry = ({ id, date, text, by, via, quote, why, question, exception, noDesign, replacedBy, kind }) => ({ id, date, text, by, via, quote, why, question, exception, noDesign, replacedBy, kind });

// An event that is not a move says who did it inside its text.
function event({ date, from, to, by, via, quote, note }) {
  if (to) return { date, from, to, by, via, quote, note, text: "" };
  const m = note.match(/^(.*?)\s+by=(user|agent)\s+via=(\w+)(?:\s+("(?:[^"\\]|\\.)*"))?/s);
  return { date, from, to, by: m?.[2] || "", via: m?.[3] || "", quote: m?.[4] ? m[4].slice(1, -1).replace(/\\(.)/g, "$1") : "", note: m ? note.slice(m[0].length).replace(/^\s*—\s*/, "") : "", text: m ? m[1] : note };
}

function touched(card) {
  const files = [card.files.card, card.files.design, card.files.plan].map((f) => fs.statSync(f, { throwIfNoEntry: false })?.mtimeMs || 0);
  return Math.max(...files);
}

export function boardData(repo, { now = new Date(), live: isLive = false } = {}) {
  const day = today(now);
  const config = readConfig(repo);
  const project = readProject(repo);
  const every = readCards(repo, { merged: true });
  const known = new Set(every.map((c) => c.id));
  const own = every.filter((c) => !c.mergedInto);
  const sum = overview(repo, { now, cards: own, project });
  const last = new Map();
  for (const line of (readText(paths(repo).activity) || "").split("\n").slice(-200)) {
    try {
      const e = JSON.parse(line);
      if (e.source === "ui") last.set(e.item, Date.parse(e.ts));
    } catch {
      /* not a line of ours */
    }
  }
  const cards = every.map((card) => {
    const view = load(repo, card);
    const { design, plan } = view;
    const memory = memoryOf(card);
    const at = touched(card);
    const active = !card.mergedInto && !["done", "archived"].includes(card.stage);
    const next = active ? missing(view) : { to: "", by: "", missing: [] };
    return {
      id: card.id, title: card.title, summary: card.summary, stage: card.mergedInto ? "archived" : card.stage, area: card.area, areas: card.areas, milestone: card.milestone,
      next: card.next, blocked: card.blocked, hold: card.hold, until: card.resumeWhen, mergedInto: card.mergedInto, follows: card.follows, related: card.related,
      created: card.created, changed: lastChange(card), since: card.mergedInto ? "" : stageSince(card), pace: active ? pace(card, { staleDays: config.staleDays, day }) : { state: "" },
      questions: openQuestions(card).map((q) => ({ id: q.id, text: q.text, options: q.options })),
      memory: live(memory).map(entry), replaced: memory.filter((e) => e.replacedBy).map(entry),
      log: card.log.map(event),
      design: { exists: design.exists, text: design.text, hash: design.hash, updated: design.updated, uses: design.uses, uncovered: design.uncovered.map((d) => d.id), broken: design.broken },
      plan: { exists: plan.exists, goal: plan.goal, approach: plan.approach, manualWhy: plan.manualWhy, tryIt: plan.tryIt, tasks: plan.tasks.map(({ at: _, ...t }) => t), checks: plan.checks.map(({ at: _, ...c }) => c), images: linksIn(plan.text).filter((l) => l.image).map((l) => ({ target: l.target, text: l.text })) },
      delivery: card.mergedInto ? null : deliveryOf(repo, card, plan), toMove: next,
      steps: active && ["shaping", "ready", "review"].includes(card.stage) ? readSteps(repo, card.id, stepsKey(card, design, plan, repo)) : [],
      links: linksOf(repo, card.files.dir, `${design.text}\n\n${plan.text}`, known),
      // An agent is on it: the files changed a moment ago, and not by a click here.
      working: card.stage === "building" && now - at < WORKING && !(Math.abs((last.get(card.id) || 0) - at) < 3000) ? new Date(at).toISOString() : "",
    };
  });
  const sections = project.sections.map((s) => {
    const text = s.exists ? readSection(repo, s.slug, "", { full: true }).text : "";
    return { slug: s.slug, title: s.title, when: s.when, file: s.file, exists: s.exists, area: s.area, text, links: linksOf(repo, paths(repo).project, text, known) };
  });
  const areas = readAreas(repo).map((a) => {
    const section = sections.find((s) => s.area && s.slug === a.slug);
    return { ...a, ...project.areas.find((item) => item.slug === a.slug), links: section?.links || {} };
  });
  return {
    version: JSON.parse(readText(path.join(UI, "../../.claude-plugin/plugin.json"))).version,
    name: path.basename(path.resolve(repo)), lang: config.lang === "pt" ? "pt" : "en", day, live: isLive, stamp: stampOf(repo),
    limits: { building: config.building, review: config.review, stale: config.staleDays },
    areas,
    order: {
      review: sum.review.map((c) => c.id), designs: sum.designs.map((c) => c.id), questions: sum.questions.map((q) => ({ id: q.id, question: q.questionId || q.question })),
      building: sum.building.map((c) => c.id), queue: sum.queue.map((c) => c.id), paused: sum.paused.map((c) => c.id), stopped: sum.alerts.filter((a) => a.kind === "stale" || a.kind === "back").map((a) => a.id),
    },
    cards,
    project: {
      exists: project.exists, goal: project.goal, audience: project.audience, links: linksOf(repo, paths(repo).project, `${project.goal}\n\n${project.audience}`, known),
      guidelines: project.guidelines.map((g) => ({ id: g.id, text: g.text, quote: g.quote, date: g.date || "", section: g.section, scope: g.scope, strength: g.strength })),
      sections,
    },
  };
}

// Changes when any file the board shows changes; cheap enough to ask every few seconds.
export function stampOf(repo) {
  const p = paths(repo);
  const all = [p.areas, p.config, p.steps, p.project, p.cards];
  for (const c of scan(repo).cards) all.push(c.dir, path.join(c.dir, `${c.id}.md`), path.join(c.dir, "design.md"), path.join(c.dir, "plan.md"));
  try {
    all.push(...fs.readdirSync(p.project).map((f) => path.join(p.project, f)));
  } catch {
    /* no Project yet */
  }
  return sha(all.map((f) => {
    const s = fs.statSync(f, { throwIfNoEntry: false });
    return s ? `${f} ${s.mtimeMs} ${s.size}` : f;
  }).join("\n"));
}

// --- The page ------------------------------------------------------------------------------------

export const policy = (isLive) => `default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src ${isLive ? "'self'" : "data:"}; ${isLive ? "connect-src 'self'; " : ""}base-uri 'none'; form-action 'none'`;
const json = (data) => JSON.stringify(data).replace(/[<>&\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
// The scripts are modules for the tests and one plain script for the page.
const plain = (name) => fs.readFileSync(path.join(UI, name), "utf8").replace(/^import .*$/gm, "").replace(/^export (?=const|function|let)/gm, "").replace(/<\/(script)/gi, "<\\/$1");

// The logo of the README, in the color of the theme.
const logo = () => fs.readFileSync(path.join(UI, "../../assets/mark-light.svg"), "utf8").trim().replace(/#[0-9A-F]{6}/g, "currentColor");

export function page(data, { token = "" } = {}) {
  const parts = {
    LANG: data.lang === "pt" ? "pt-BR" : "en", CSP: policy(data.live), TITLE: data.name.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`),
    STYLE: fs.readFileSync(path.join(UI, "board.css"), "utf8").replace(/<\/(style)/gi, "<\\/$1"),
    SCRIPT: `"use strict";\nconst DATA = ${json(data)};\nconst TOKEN = ${json(token)};\nconst LOGO = ${json(logo())};\n${["markdown.mjs", "words.mjs", "screens.mjs", "board.js"].map(plain).join("\n")}`,
  };
  return fs.readFileSync(path.join(UI, "template.html"), "utf8").replace(/\{\{([A-Z]+)\}\}/g, (all, key) => parts[key] ?? all);
}

// A copy for reading: images go inside; other files open from where they are.
export function writeBoard(repo, file) {
  const out = path.resolve(file);
  if (!/\.html?$/i.test(out)) fail("--out writes an .html file.");
  if (fs.existsSync(out) && !/<meta name="generator" content="kondo"/.test((readText(out) || "").slice(0, 2000))) fail(`${out} exists and is not a board: choose another name.`);
  const data = boardData(repo);
  let left = IMAGES;
  const seen = new Map();
  for (const links of [...data.cards, data.project, ...data.project.sections].map((x) => x.links)) {
    for (const link of Object.values(links)) {
      if (link.kind === "code" || link.rel) link.href = path.relative(path.dirname(out), path.join(path.resolve(repo), link.path)).split(path.sep).map(encodeURIComponent).join("/");
      if (link.kind !== "image") continue;
      if (!seen.has(link.rel)) {
        const from = boardFile(repo, link.rel);
        const size = fs.statSync(from).size;
        const type = TYPES[path.extname(from).toLowerCase()];
        const bytes = size <= Math.min(IMAGE, left) ? fs.readFileSync(from) : null;
        const good = bytes && (type === "image/svg+xml" || isImage(bytes, type));
        if (good) left -= size;
        seen.set(link.rel, good ? `data:${type};base64,${bytes.toString("base64")}` : "");
      }
      // The same image used twice is stored once.
      if (seen.get(link.rel)) (data.images ??= {})[link.rel] = seen.get(link.rel);
    }
  }
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, page(data));
  return out;
}
