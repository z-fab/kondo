import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getStatus,
  readItems,
  readPlan,
  readDesign,
  designSize,
  checkDrift,
  allowedMoves,
  withReadMemo,
  kondoPaths,
  readConfig,
  readAreas,
  listInbox,
  memoryQuotes,
  computeLinks,
  parseLog,
  ageInStage,
  docState,
  cardAlert,
  briefItem,
  similarCards,
  needsReason,
  STATUSES,
  BOARD_COLUMNS,
  MEMORY_TYPES,
  AREA_COLORS,
  AREA_SHAPES,
  ACTIVITY_MINUTES,
  STALE,
  gitLastModifiedDate,
  roundDeliveryProgress,
} from "./core.mjs";
import { formatBriefText } from "./ui/brieftext.mjs";
import { resume } from "./resume.mjs";
import { projectPayload } from "./project.mjs";
import { dodView, inlineShots, DOD_STAGES } from "./dod.mjs";
import { libraryPayload, withLibraryMemo, inlineShots as inlineLibraryShots } from "./library.mjs";
import { imageBudget } from "./refs.mjs";

// The plugin's own version (from its manifest), shown in the board header and footer.
const KONDO_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(new URL("../.claude-plugin/plugin.json", import.meta.url), "utf8")).version || "";
  } catch {
    return "";
  }
})();

// Frontend sources live as real files (scripts/ui/*) and are inlined into one self-contained HTML document.
const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "ui");
const ASSET_FILES = { template: "template.html", css: "board.css", js: "board.js", waffle: "waffle.mjs" };

// Stages that get an Agent brief in the card detail (section 7).
const BRIEF_STAGES = new Set(["shaping", "ready", "building", "review"]);
const BRIEF_FOR = { shaping: "spec", ready: "build", building: "build", review: "review" };

export function safeJsonForScript(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const DOC_PREVIEW_MAX = 24000;
function previewText(raw) {
  return raw.length > DOC_PREVIEW_MAX ? `${raw.slice(0, DOC_PREVIEW_MAX)}\n\n...(truncated)` : raw;
}

/**
 * How long an idea has gone untouched, by the same clock as kondo check's stale_idea: the later of
 * updated_at and the last git commit that touched the item file.
 */
export function ideaIdle(repo, item, now = new Date()) {
  const since = [item.updated_at, gitLastModifiedDate(repo, item.file)].filter(Boolean).sort().at(-1) || "";
  if (!since) return { since: "", days: null };
  const days = Math.round((Date.parse(`${now.toISOString().slice(0, 10)}T12:00:00Z`) - Date.parse(`${since.slice(0, 10)}T12:00:00Z`)) / 864e5);
  return { since: since.slice(0, 10), days };
}

// The first line of the Plan's Goal, shown as one line on the card detail (the Plan is linked, not rendered).
export function planGoal(text) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const at = lines.findIndex((l) => /^##\s+Goal\s*$/i.test(l.trim()));
  if (at < 0) return "";
  for (const l of lines.slice(at + 1)) {
    if (/^#{1,6}\s/.test(l.trim())) break;
    if (l.trim()) return l.trim();
  }
  return "";
}

// The language of the project's own words, for the prompts the board copies (the UI stays in English).
const PT_WORDS = /\b(não|que|para|com|uma|dos|das|é|são|quando|como|sem|mais|já|também|está|isso|pelo|pela)\b|ção\b|ções\b|ã|õ/gi;
const EN_WORDS = /\b(the|and|with|for|without|when|is|are|of|to|should|this|that|user|from)\b/gi;
export function projectLanguage(cards) {
  const text = cards.map((c) => [c.title, c.summary, ...(c.memory || []).map((m) => m.text)].join(" ")).join(" ");
  const pt = (text.match(PT_WORDS) || []).length;
  const en = (text.match(EN_WORDS) || []).length;
  return pt > en && pt >= 2 ? "pt" : "en";
}

const taskState = (t) => (t.skipped ? "skipped" : t.done ? "done" : t.doing ? "doing" : "todo");

/** What the board shows of a Plan without opening it: size, outline, Tasks and Tests with their state. */
export function planSummary(plan, docs = null) {
  const text = String(plan.text || "");
  return {
    file: plan.file,
    exists: plan.exists,
    key: plan.exists ? plan.file : "",
    lines: text ? text.replace(/\n+$/, "").split("\n").length : 0,
    bytes: Buffer.byteLength(text, "utf8"),
    sections: plan.sections,
    goal: planGoal(text),
    seq: plan.seq,
    outdated: docs ? docs.plan.outdated : false,
    frozen: docs ? Boolean(docs.plan.frozen) : false,
    written: docs ? docs.plan.written : false,
    tasks: { done: plan.tasks.filter((t) => t.done).length, skipped: plan.tasks.filter((t) => t.skipped).length, doing: plan.tasks.filter((t) => t.doing).length, total: plan.tasks.length },
    // [{ text, state: todo|doing|done|skipped, why }]
    taskList: plan.tasks.map((t) => ({ text: t.text, state: taskState(t), ...(t.skipped ? { why: t.why } : {}) })),
    // [{ text, done, state: pending|passed|unproven, evidence: { command, result } | null }]
    tests: plan.tests.map((t) => {
      let state = "pending";
      if (t.kept) state = "kept";
      else if (t.stale) state = "stale";
      else if (t.done) state = t.evidence ? "passed" : "unproven";
      return { text: t.text, done: t.done, state, evidence: t.evidence, stale: t.stale || null, kept: t.kept || null };
    }),
    previousRounds: (plan.previousRounds || []).map((r) => ({
      round: r.round,
      tasks: r.tasks.map((t) => ({ text: t.text, state: taskState(t), ...(t.skipped ? { why: t.why } : {}) })),
      progress: { done: r.tasks.filter((tt) => tt.done).length, total: r.tasks.length },
    })),
    issues: plan.issues || [],
  };
}

/**
 * Content-Security-Policy for the board. Static snapshots never talk to the network; live pages may
 * only fetch their own origin. `frame-ancestors` is only honoured as an HTTP header.
 */
export function contentSecurityPolicy({ interactive = false, header = false } = {}) {
  const parts = [
    "default-src 'none'",
    "style-src 'unsafe-inline'",
    "script-src 'unsafe-inline'",
    "img-src data:",
  ];
  if (interactive) parts.push("connect-src 'self'");
  parts.push("base-uri 'none'", "form-action 'none'");
  if (header) parts.push("frame-ancestors 'none'");
  return parts.join("; ");
}

// The activity cache (.kondo/.cache/activity.jsonl, not in Git), newest last. Read-only here.
function readActivityEvents(repo) {
  const file = kondoPaths(repo).activityLog;
  if (!fs.existsSync(file)) return [];
  const out = [];
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e && typeof e.ts === "string") out.push(e);
    } catch {
      /* malformed line */
    }
  }
  return out;
}

// Who ticked each step and when, from the activity cache ("Step done: <text>"). Unknown stays empty.
function stepMeta(item, events) {
  const mine = events.filter((e) => e.item === item.id && e.action === "step");
  return item.steps.map((s) => {
    if (!s.done) return { by: "", at: "" };
    const prefix = String(s.text).replace(/\s+/g, " ").trim().slice(0, 60);
    const hit = [...mine].reverse().find((e) => /^Step (done|skipped): /.test(e.summary || "") && String(e.summary).includes(prefix.slice(0, 40)));
    return hit ? { by: hit.source === "ui" ? "you" : "agent", at: hit.ts } : { by: "", at: "" };
  });
}

// Area colour and shape, normalised: colour names index the board's palette (--ar0..7), shapes
// index its silhouettes. An area keeps what areas.md says; unknown values fall back by position.
function areaView(areas) {
  return areas.map((a, i) => {
    const color = AREA_COLORS.includes(a.color) ? a.color : AREA_COLORS[i % AREA_COLORS.length];
    const shape = AREA_SHAPES.includes(a.shape) ? a.shape : AREA_SHAPES[i % AREA_SHAPES.length];
    return { slug: a.slug, name: a.name, purpose: a.purpose, color, shape, retired: Boolean(a.retired), created_at: a.created_at || "" };
  });
}

/** Builds the JSON payload rendered by board.js (static snapshot and live server alike). */
export function buildUiPayload(repo, opts = {}) {
  return withReadMemo(() => withLibraryMemo(() => buildUiPayloadOnce(repo, opts)));
}

function buildUiPayloadOnce(repo, { staleDays = 7, now = new Date(), imageBudgetBytes } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const wipLimits = readConfig(repo).wip; // .kondo/config (defaults building 2, review 3)
  const status = getStatus(repo, { staleDays, now: nowDate, all: true });
  const check = checkDrift(repo, { staleDays, now: nowDate });
  let resumeSummary = null;
  try {
    const handoff = resume(repo, { now: nowDate });
    resumeSummary = { since: handoff.since, sinceLabel: handoff.sinceLabel, cards: handoff.cards.map((c) => ({
      id: c.id, title: c.title, status: c.status, inRework: c.inRework, rework: c.rework,
      decisions: c.since.decisions.length, adjustments: c.since.adjustments.length, pendingDesign: c.since.pendingDesign.length,
      attention: c.since.attention, suggested: c.suggested,
    })) };
  } catch {
    resumeSummary = null;
  }
  // Every card, merged ones included (they live inside their target's folder): the board lists the
  // top-level cards as `items` and the merged ones apart, as `merged`, so they can still be opened.
  const everyCard = readItems(repo, { merged: true });
  const byId = new Map(everyCard.map((i) => [i.id, i]));
  const inbox = listInbox(repo, { all: true }).entries;
  const quotes = memoryQuotes([...inbox, ...everyCard.flatMap((i) => i.memory)]);
  const withQuote = (e) => e.sourceRef ? { ...e, quote: quotes.get(e.sourceRef) || "" } : e;
  const activity = new Map((status.items || []).filter((i) => i.activity).map((i) => [i.id, i.activity]));
  const events = readActivityEvents(repo);
  const docs = {};
  const dodCtx = {}; // kondo 2.2: one checkout fingerprint for every card's Definition of done
  const budget = imageBudget(imageBudgetBytes); // shared across every inlined image in this payload (DoD + Library)
  const views = everyCard.map((item) => {
    const planDoc = readPlan(repo, item.id);
    const ds = docState(repo, item);
    const plan = planSummary(planDoc, ds);
    const priorDelivery = item.rework > 0 && planDoc.exists
      ? roundDeliveryProgress(planDoc.body, item.rework)
      : { done: 0, total: 0 };
    if (plan.exists) docs[plan.file] = previewText(planDoc.text);
    const issues = [...check.errors.map((i) => ({ ...i, level: "error" })), ...check.warnings.map((i) => ({ ...i, level: "warning" }))].filter((i) => i.item === item.id);
    const d = ds.design;
    const design = {
      file: d.file,
      size: d.size,
      exists: d.exists,
      text: d.exists ? readDesign(repo, item.id).text : "",
      state: d.exists
        ? { seq: ds.seq, design_seq: d.seq, updated: d.updated, outdated: d.outdated, changes: d.changes, since: d.since, changedIn: d.changedIn }
        : null,
    };
    const act = activity.get(item.id);
    let activityView = null;
    if (act) {
      const ev = [...events].reverse().find((e) => e.item === item.id && e.ts === act.at) || {};
      activityView = { kind: act.kind, at: act.at, action: ev.action || "", summary: ev.summary || "" };
    }
    let brief = null;
    if (BRIEF_STAGES.has(item.status)) {
      try {
        const res = briefItem(repo, item.id, { for: BRIEF_FOR[item.status], now: nowDate });
        brief = { for: res.for, text: `$ kondo brief ${item.id} --for ${res.for}\n\n${formatBriefText(res)}`, context: res.context };
      } catch {
        brief = null;
      }
    }
    const view = {
      id: item.id,
      title: item.title,
      summary: item.summary,
      status: item.status,
      rank: item.rank,
      milestone: item.milestone,
      area: item.area,
      delivery: item.delivery,
      checkoutChanged: Boolean(item.checkoutChanged),
      hold: item.hold || "",
      resumeWhen: item.resumeWhen || "",
      rework: item.rework || 0,
      inRework: Boolean(item.inRework),
      priorDelivery,
      next: item.next,
      blocked: item.blocked,
      follows: item.follows,
      related: item.related,
      linksPending: item.linksPending,
      mergedInto: item.mergedInto,
      created_at: item.created_at,
      updated_at: item.updated_at,
      openQuestions: item.openQuestions,
      questions: item.questions, // [{ text, options }]
      decisions: item.decisions,
      memory: item.memory.map(withQuote), // typed lines, struck ones included
      steps: item.steps,
      stepMeta: stepMeta(item, events),
      progress: item.progress,
      notes: item.notes,
      log: item.log,
      transitions: parseLog(item.log),
      context: item.context,
      file: item.file,
      dir: item.dir,
      seq: ds.seq,
      design,
      plan,
      alert: cardAlert(repo, item, ds),
      issues,
      allowedMoves: item.mergedInto ? [] : allowedMoves(item.status), // a merged card is not reopened
      backMoves: item.mergedInto ? [] : allowedMoves(item.status).filter((to) => needsReason(item.status, to)),
      age: ageInStage(item, nowDate),
      activity: activityView,
      links: computeLinks(byId, item.id),
      mergedFrom: everyCard.filter((o) => o.mergedInto === item.id).map((o) => o.id),
      brief,
      resumeAttention: resumeSummary?.cards.find((c) => c.id === item.id)?.attention || [],
      // Ideas: one clock for the drawer and for stale_idea (the last edit, in the file or in git).
      idle: item.status === "idea" ? ideaIdle(repo, item, nowDate) : null,
      needsLook: item.status === "idea" && ideaIdle(repo, item, nowDate).days > STALE.idea,
      similar: item.status === "idea" ? similarCards(repo, { title: item.title, summary: item.summary, exclude: item.id, limit: 3 }) : [],
    };
    // kondo 2.2: the Definition of done, from building on (contract 11.2).
    if (DOD_STAGES.has(item.status) && !item.mergedInto) view.dod = inlineShots(repo, dodView(repo, item, dodCtx), { budget });
    return view;
  });
  const items = views.filter((v) => !v.mergedInto);
  const areaState = readAreas(repo);
  const lang = readConfig(repo).lang || projectLanguage(everyCard);
  return {
    repoName: status.repoName,
    version: KONDO_VERSION,
    lang,
    generatedAt: nowDate.toISOString(),
    counts: status.counts,
    needsYou: { decide: status.needsYou.decide.map((i) => i.id), review: status.needsYou.review.map((i) => i.id), links: status.needsYou.links },
    milestones: [...new Set(items.map((i) => i.milestone).filter(Boolean))].sort(),
    areas: areaView(areaState.areas),
    items,
    merged: views.filter((v) => v.mergedInto),
    inbox: inbox.map(withQuote),
    docs, // plan.md previews, by path
    check: {
      errors: check.errors,
      warnings: check.warnings,
    },
    unreadUiChanges: status.unreadUiChanges,
    resume: resumeSummary,
    enums: { statuses: STATUSES, columns: BOARD_COLUMNS, memoryTypes: MEMORY_TYPES },
    limits: { staleDays, wip: wipLimits.building, wipReview: wipLimits.review, idea: STALE.idea, steps: STALE.steps, activeMinutes: ACTIVITY_MINUTES },
    wip: status.wip,
    // kondo 2.0, the Project page (contract: .kondo/refs/kondo-2.0-project.md, section 11.1). Parsed from
    // .kondo/project/; every list is empty when a file (or the folder) does not exist.
    // {
    //   lang: "pt",                       content language (.kondo/config, else guessed from the cards)
    //   empty: true,                      no overview goal, persona, term or project rule yet
    //   overview: { goal, for, inScope: [], outScope: [], success: [], audit: null | { date, sha } },
    //   personas: [{ id, name, state, wants, knows, stuckOn, context, questions: [], from, said, via }],
    //   glossary: [{ id, term, means, avoid: [], state, from, via }],
    //   rules:     [{ id, strength, state, scope: [], text, from, said, via, replacedBy, briefs }],
    //   practices: [{ id, strength, state, scope: [], text, from, said, via, replacedBy, briefs, kondo, off }],
    //   architecture: { stack: [{ name, text }], modules: [{ name, path, role }], data: [], integrations: [], flow: [],
    //                   outdated: null | { decisions: [{ card, mem, text }] } },
    //   pending: [{ kind: "rule" | "practice" | "term" | "persona" | "avoid_term", id, text, src,
    //               actions: [{ label, cmd, api: { method: "POST", path, body } }] }],
    //   files: [".kondo/README.md", ".kondo/project/overview.md", …]   (the ones that exist)
    // }
    // state is proposed | active | retired (a kondo default turned off is retired with off: true; rejected
    // lines are left out); strength is must | should; via is "chat" | "board" | "" (how the user's word came); briefs is 0 (not tracked yet); said is the user's
    // quote ("" when the user clicked on the board or no quote exists). The board POSTs api.body to
    // api.path (server.mjs) and gets { ok, project } back.
    project: projectPayload(repo, { lang }),
    // kondo 2.1, the Library page (contract: .kondo/refs/kondo-2.0-project.md, section 11.2), from .kondo/library.md:
    // { foundations: [{ id, kind, name, value, file, line, state, avoid, areas, from, via }],
    //   components: [{ id, name, path, useFor, notFor, areas, state, avoid, gone, movedTo, shot, shotSha, card, uses, isNew }],
    //   pending: [ same format as project.pending; kind "component" | "foundation" | "gone" | "token-out-of-scope" ] }
    // kondo 2.4 (.kondo/refs/kondo-2.4-library.md, section 7), read defensively (absent = empty):
    //   components[] + { selector, variants: [{ name, selector }], states: [{ name, trigger }],
    //     rules: [{ force: "must"|"must not"|"should"|"should not", text }], never: [], appears: [],
    //     shotStale, shotCommitMissing, goneReason: "file"|"selector"|"", fingerprint }
    //   foundations[] + { values: { default, dark?, light?, … }, scope, col, clipped, bytes, bytesByTheme,
    //     clippedThemes, fingerprint } (value and values above 120 characters come as the first 60 and the size;
    //     clipped/bytes describe the default value, bytesByTheme/clippedThemes each theme). fingerprint is a hash
    //     of the displayed fields; accept/reject send it back (fingerprints for a batch) and get 409 if it changed.
    // project.pending already includes library.pending. Board answers POST /api/library/<id>.
    // shot is a data:image/png;base64 URI (the CSP only allows data: images) up to ~400 KB per image and
    // ~4 MB for the Library; above that, the path without data:. shotPath always keeps the path.
    library: inlineLibraryShots(repo, libraryPayload(repo), { budget }),
  };
}

function readUiAsset(name) {
  return fs.readFileSync(path.join(UI_DIR, name), "utf8");
}

// The waffle module is plain ES module code; inlined in a classic script, its exports become globals.
function waffleForScript() {
  return readUiAsset(ASSET_FILES.waffle).replace(/^export\s+/gm, "");
}

function toastHumanizeForScript() {
  return readUiAsset("toastHumanize.mjs").replace(/^export\s+/gm, "");
}

// Inline-safe: a literal "</script" or "</style" inside the sources would end the element early.
function inlineScript(js) {
  return js.replace(/<\/(script)/gi, "<\\/$1").replace(/<!--/g, "<\\!--");
}

function inlineStyle(css) {
  return css.replace(/<\/(style)/gi, "<\\/$1");
}

/** Renders the self-contained board HTML from a payload built by buildUiPayload(). */
export function renderBoardHtml(payload, { interactive = false, csrfToken = "" } = {}) {
  if (interactive && !/^[0-9a-f]{32,128}$/.test(String(csrfToken))) {
    throw new Error("Interactive board requires a hex CSRF token.");
  }
  const template = readUiAsset(ASSET_FILES.template);
  const css = readUiAsset(ASSET_FILES.css);
  const js = readUiAsset(ASSET_FILES.js);
  const live = interactive ? safeJsonForScript({ enabled: true, csrfToken }) : "null";
  const script = [
    `const DATA = ${safeJsonForScript(payload)};`,
    `const __KONDO_LIVE__ = ${live};`,
    // Keep the editor counter identical to the CLI, including excluded sections.
    inlineScript(designSize.toString()),
    inlineScript(waffleForScript()),
    inlineScript(toastHumanizeForScript()),
    inlineScript(js),
  ].join("\n");

  // Function replacers: payload text must never be interpreted as `$&`-style replacement patterns.
  const values = {
    CSP: contentSecurityPolicy({ interactive }),
    TITLE: escapeHtml(payload.repoName || "board"),
    STYLE: inlineStyle(css),
    SCRIPT: script,
  };
  return template.replace(/\{\{(CSP|TITLE|STYLE|SCRIPT)\}\}/g, (_, key) => values[key]);
}

/** Writes the static, read-only board (default .kondo/.cache/board.html). */
export function generateBoardHtml(repo, { outPath, staleDays = 7, now = new Date() }) {
  const outAbs = path.resolve(outPath);
  const outDir = path.dirname(outAbs);
  fs.mkdirSync(outDir, { recursive: true });
  const payload = buildUiPayload(repo, { staleDays, now });
  fs.writeFileSync(outAbs, renderBoardHtml(payload, { interactive: false }));
  return { ok: true, file: outAbs, itemsCount: payload.items.length };
}
