/* kondo board client — vanilla JS, zero dependencies.
 *
 * A thin view over the payload built by ui.mjs (buildUiPayload). Two modes:
 *   - Static snapshot (kondo ui, file://): __KONDO_LIVE__ is null. Read-only: every action opens a
 *     dialog with the equivalent CLI command to copy.
 *   - Live (kondo serve): actions call the same-origin JSON API with X-Kondo-Token; each response
 *     carries a fresh state that replaces `model`.
 *
 * Layout, tokens, icon function and motion are ported from .kondo/refs/kondo-prototype/index.html. The waffle
 * allocation (waffleLayout, apportion) comes from ui/waffle.mjs, inlined before this file.
 * Every user-provided string goes through esc() before reaching innerHTML. localStorage is always
 * wrapped in try/catch (file:// may throw).
 */

const LIVE = typeof __KONDO_LIVE__ !== "undefined" && __KONDO_LIVE__ && __KONDO_LIVE__.enabled ? __KONDO_LIVE__ : null;
let model = DATA;
const RM = Boolean(typeof window !== "undefined" && window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);

// ---------- constants ----------
const STAGES = ["idea", "shaping", "ready", "building", "review", "done"];
const ALL = STAGES.concat("archived");
const COLS = ["shaping", "ready", "building", "review", "done"];
const SNAME = { idea: "Idea", shaping: "Shaping", ready: "Ready", building: "Building", review: "Review", done: "Done", archived: "Archived" };
const SCOLOR = Object.fromEntries(ALL.map((s) => [s, `var(--st-${s})`]));
const RULE = {
  shaping: "Shaping: enters only when you accept an idea, on the board or in chat",
  ready: "Ready needs no open questions, a Design up to date and a Plan written (a Goal and at least one task)",
  building: "Building needs a Plan up to date with at least one task and one test · going over the WIP limit needs a reason",
  review: "Review needs a delivery ref, a verification note, every task done or skipped with a reason, every test passed with evidence, and the Design and Plan up to date",
  done: "Done needs your approval, from the board or from chat",
  archived: "Archived: discarded, merged or superseded cards, kept searchable",
};
const LIM = model.limits || {};
const AGE_LIMIT = { idea: LIM.idea || 30, shaping: 7, ready: 7, building: 5, review: LIM.staleDays || 7 };
const MTYPES = ["decision", "discussion", "watch", "info"];
const MNAME = { decision: "Decision", discussion: "Discussion", watch: "Watch", info: "Info" };
const MICO = {
  decision: '<circle cx="8" cy="8" r="6.2"/><path d="M5.2 8.2l2 2 3.6-4"/>',
  discussion: '<path d="M2 2h12v9H7l-4 3v-3H2z"/>',
  watch: '<path d="M8 2 14.5 13.5h-13z"/><path d="M8 6.5v3.2M8 11.6v.2"/>',
  info: '<circle cx="8" cy="8" r="6.2"/><path d="M8 7.2v4M8 4.8v.2"/>',
};
const XDICO = '<circle cx="8" cy="8" r="6.2"/><path d="M3.8 12.2l8.4-8.4"/>';
const XICO = '<svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8"/></svg>';
const LANEICO = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><rect x="2" y="2.5" width="12" height="4.5" rx="1"/><rect x="2" y="9" width="12" height="4.5" rx="1"/></svg>';
const SEARCHICO = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/></svg>';
const U = '"<what the user said>"';

// ---------- area icons: one function and one style everywhere ----------
// Area = base silhouette + colour (areas.md); card = the same silhouette with one square cutout whose
// position varies per card (deterministic hash of the id). Unsorted = dashed ring.
function starPath() {
  let d = "";
  for (let k = 0; k < 10; k += 1) {
    const a = ((-90 + k * 36) * Math.PI) / 180;
    const r = k % 2 ? 6.8 : 15.5;
    d += `${k ? "L" : "M"}${(16 + Math.cos(a) * r).toFixed(2)} ${(17 + Math.sin(a) * r).toFixed(2)}`;
  }
  return `${d}Z`;
}
const SHAPES = {
  circle: { d: "M16 2a14 14 0 1 0 0 28a14 14 0 1 0 0-28Z", cx: [12.5, 16, 19.5], cy: [12.5, 16, 19.5] },
  square: { d: "M6 3h20a3 3 0 0 1 3 3v20a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z", cx: [11.5, 16, 20.5], cy: [11.5, 16, 20.5] },
  triangle: { d: "M16 2 31 29H1Z", cx: [13.5, 16, 18.5], cy: [19, 21.5, 24] },
  diamond: { d: "M16 1 31 16 16 31 1 16Z", cx: [12.5, 16, 19.5], cy: [14, 16, 18] },
  hexagon: { d: "M16 1.5 28.6 8.75v14.5L16 30.5 3.4 23.25V8.75Z", cx: [12.5, 16, 19.5], cy: [13, 16.5, 20] },
  star: { d: starPath(), cx: [14.5, 16, 17.5], cy: [16, 17.5, 19] },
};
const COLOR_INDEX = { amber: 0, teal: 1, sky: 2, violet: 3, orange: 4, slate: 5, lime: 6, rose: 7 };
const UNSORTED = { slug: "", name: "Unsorted", purpose: "Fits no area yet", cor: "var(--arx)", shape: "" };
let AREAS = {};
function indexAreas() {
  AREAS = {};
  (model.areas || []).forEach((a) => {
    AREAS[a.slug] = { ...a, cor: `var(--ar${COLOR_INDEX[a.color] ?? 0})` };
  });
}
const A = (slug) => (slug && AREAS[slug]) || UNSORTED;
const areaKey = (it) => (it.area && AREAS[it.area] ? it.area : "");

function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function areaIcon(slug, size = 20) {
  const a = A(slug);
  if (!a.shape) return `<svg class="gl" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true" style="color:${a.cor}"><circle cx="16" cy="16" r="12.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-dasharray="4.6 3.25"/><circle cx="16" cy="16" r="3.4" fill="currentColor"/></svg>`;
  const sh = SHAPES[a.shape] || SHAPES.circle;
  return `<svg class="gl" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true" style="color:${a.cor}"><path d="${sh.d}" fill="currentColor"/><path d="${sh.d}" transform="translate(16 ${a.shape === "triangle" ? 19 : 16}) scale(.4) translate(-16 -16)" style="fill:var(--card)"/></svg>`;
}
function itemIcon(id, slug, size = 20) {
  const a = A(slug);
  const h = hash(String(id));
  if (!a.shape) {
    const cx = [12.5, 16, 19.5][h % 3];
    const cy = [15, 18.5, 22][(h >>> 3) % 3];
    return `<svg class="gl" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true" style="color:${a.cor}"><circle cx="16" cy="16" r="12.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-dasharray="4.6 3.25"/><rect x="${cx - 3}" y="${cy - 5}" width="6" height="6" rx="1" fill="currentColor"/></svg>`;
  }
  const sh = SHAPES[a.shape] || SHAPES.circle;
  const cx = sh.cx[h % 3];
  const cy = sh.cy[(h >>> 3) % 3];
  return `<svg class="gl" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true" style="color:${a.cor}"><path d="${sh.d}" fill="currentColor"/><rect x="${cx - 3.2}" y="${cy - 3.2}" width="6.4" height="6.4" rx="1" style="fill:var(--card)"/></svg>`;
}
const ico = (it, size) => itemIcon(it.id, areaKey(it), size);

// ---------- utilities ----------
const $ = (id) => document.getElementById(id);
function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}
const cut = (s, n) => {
  const t = String(s ?? "");
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};
const pl = (n, s, p) => `${n} ${n === 1 ? s : p || `${s}s`}`;
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const fmt = (d) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${MON[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}` : "");
const TODAY = () => String(model.generatedAt || new Date().toISOString()).slice(0, 10);
const day = (d) => new Date(`${d}T12:00:00Z`).getTime();
const between = (a, b) => Math.round((day(b) - day(a)) / 864e5);
const ago = (d) => {
  if (!d) return "date unknown";
  const n = between(d.slice(0, 10), TODAY());
  return n <= 0 ? "today" : n === 1 ? "yesterday" : `${n} days ago`;
};
const fold = (t) => String(t ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const terms = (q) => fold(q).split(/[^\p{L}\p{N}^]+/u).filter(Boolean);
function storeGet(key) {
  try {
    return window.localStorage ? window.localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}
function storeSet(key, val) {
  try {
    if (window.localStorage) window.localStorage.setItem(key, val);
  } catch {
    /* file:// or privacy mode */
  }
}
function slugify(text) {
  return String(text || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").split("-").slice(0, 6).join("-").slice(0, 60).replace(/-+$/g, "");
}
const q = (text) => `"${String(text).replace(/(["\\$`])/g, "\\$1")}"`;

// ---------- model access ----------
let BY = {};
function reindex() {
  // Merged cards are not on the board, but they can be opened from their target.
  BY = Object.fromEntries([...(model.merged || []), ...(model.items || [])].map((i) => [i.id, i]));
  indexAreas();
}
const ITEMS = () => model.items || [];
const hasPlan = (it) => Boolean(it.plan && it.plan.exists);
const designState = (it) => (it.design && it.design.state) || null;
const planOf = (it) => it.plan || { exists: false, taskList: [], tests: [], tasks: { done: 0, doing: 0, total: 0 } };
const designOutdated = (it) => Boolean(designState(it) && designState(it).outdated);
// A Plan frozen by the user's choice (Design rewritten under the work, or the implemented scope delivered)
// is not to be rewritten, so it is never shown as outdated.
const planOutdated = (it) => Boolean(hasPlan(it) && it.plan.outdated && !it.plan.frozen);
// The Design was rewritten while the card was being built or reviewed: the user chooses what happens.
const designChanged = (it) => ["building", "review"].includes(it.status) && Boolean(designState(it) && designState(it).changedIn);
// The card that follows this one (confirmed first, then pending): the follow-up of a changed Design.
const followerOf = (it) => {
  const fo = linksOf(it).filter((l) => l.role === "followed by");
  return (fo.find((l) => !l.pending) || fo[0] || {}).id || "";
};
// The next step when --next is empty: the task under way, else the first one to do.
const nextTask = (it) => (tasksOf(it).find((x) => x.state === "doing") || tasksOf(it).find((x) => x.state === "todo") || {}).text || "";
const roundHint = (it) => it.inRework && !tasksOf(it).length ? "Add a task for this rework round" : "All tasks closed";
const alertParts = (it) => (it.alert && Array.isArray(it.alert.parts) ? it.alert.parts.filter((p) => p.code !== "hold") : []);
const tasksOf = (it) => planOf(it).taskList || [];
const testsOf = (it) => planOf(it).tests || [];
const taskCount = (it) => {
  const l = tasksOf(it);
  return { closed: l.filter((t) => t.state === "done" || t.state === "skipped").length, doing: l.filter((t) => t.state === "doing").length, total: l.length };
};
const testCount = (it) => {
  const l = testsOf(it);
  return {
    passed: l.filter((t) => t.state === "passed" || t.state === "kept").length,
    unproven: l.filter((t) => t.state === "unproven").length,
    stale: l.filter((t) => t.state === "stale").length,
    total: l.length,
  };
};

// ---------- gates: client-side mirror of core's evaluateTransition, to explain a disabled button ----------
// The server decides; these only say what is missing, in the user's words.
function designGate(it) {
  if (!designState(it)) return "no Design yet";
  if (designOutdated(it)) return `the Design is outdated (${pl(designState(it).changes, "decision")} since)`;
  return "";
}
function readyBlockers(it) {
  const out = [];
  if ((it.questions || []).length) out.push(pl(it.questions.length, "open question"));
  const d = designGate(it);
  if (d) out.push(d);
  if (!hasPlan(it)) out.push("no Plan");
  else if (!it.plan.written) out.push("the Plan needs a Goal and at least one task");
  else if (planOutdated(it)) out.push("the Plan is older than the Design");
  return out;
}
function startBlockers(it) {
  const out = [];
  if (!hasPlan(it)) return ["no Plan"];
  if (planOutdated(it)) out.push("the Plan is older than the Design");
  if (!tasksOf(it).length) out.push("no task in the Plan");
  if (!testsOf(it).length) out.push("no test in the Plan");
  return out;
}
function reviewBlockers(it) {
  const out = [];
  if (it.inRework && !tasksOf(it).length) out.push("add a task for this rework round");
  const open = tasksOf(it).filter((t) => t.state === "todo" || t.state === "doing").length;
  if (open) out.push(`${pl(open, "task")} still open`);
  const noWhy = tasksOf(it).filter((t) => t.state === "skipped" && !String(t.why || "").trim()).length;
  if (noWhy) out.push(`${pl(noWhy, "task")} skipped without a reason`);
  const noEv = testsOf(it).filter((t) => t.state !== "passed" && t.state !== "kept").length;
  if (noEv) out.push(`${pl(noEv, "test")} without evidence`);
  // Mirrors the core gate: a Plan with no tests or with malformed lines cannot go to review.
  if (hasPlan(it) && !testsOf(it).length) out.push("no test in the Plan");
  const bad = (planOf(it).issues || []).filter((i) => i.code === "malformed_plan").length;
  if (bad) out.push(`${pl(bad, "malformed line")} in the Plan`);
  if (!designChanged(it)) {
    const d = designGate(it);
    if (d) out.push(d);
    if (planOutdated(it)) out.push("the Plan is older than the Design");
  }
  return out;
}

// ---------- Copy prompt: what the agent should write, in the project's language ----------
// The board never calls an agent: it copies a ready-made request for the user to paste in chat.
const PT = () => model.lang === "pt";
function sinceRefs(it) {
  const st = designState(it);
  if (!st) return { refs: [], more: 0 };
  const refs = (st.since || []).filter((x) => /^\^/.test(x));
  return { refs: refs.slice(0, 4), more: Math.max(0, (st.changes || 0) - Math.min(4, refs.length)) };
}
function promptFor(it, kind) {
  const id = it.id;
  const { refs, more } = sinceRefs(it);
  const list = refs.join(", ");
  const pt = PT();
  if (kind === "design-write") return pt ? `Escreva o Design do card ${id} (narrativa curta, pontos ligados às decisões com ^id, Mermaid se ajudar e uma seção Out of scope) com kondo shape ${id}; depois rode kondo brief ${id}.` : `Write the Design of card ${id} (short narrative, points tied to the decisions by ^id, Mermaid if it helps, and an Out of scope section) with kondo shape ${id}; then run kondo brief ${id}.`;
  if (kind === "design-update") {
    const tail = pt ? (more ? " (e as outras mais novas que o Design)" : "") : more ? " (and the others newer than the Design)" : "";
    return pt ? `Atualize o Design do card ${id} com base nas decisões ${list || "mais novas que ele"}${list ? tail : ""}; depois rode kondo brief ${id}.` : `Update the Design of card ${id} from decisions ${list || "newer than it"}${list ? tail : ""}; then run kondo brief ${id}.`;
  }
  if (kind === "plan-write") return pt ? `Escreva o Plan do card ${id} a partir do Design (Goal, Approach, Tasks e Tests, com pelo menos uma task e um test) com kondo plan ${id}; depois rode kondo brief ${id}.` : `Write the Plan of card ${id} from its Design (Goal, Approach, Tasks and Tests, at least one task and one test) with kondo plan ${id}; then run kondo brief ${id}.`;
  if (kind === "plan-update" && it.inRework) return pt ? `Confira as tarefas e os testes da rodada de ajustes do cartão ${id} em relação ao Design atual. Depois de reconciliar o Plan, rode kondo plan ${id} --sync e kondo brief ${id}.` : `Check the tasks and tests for this rework round against the current Design of ${id}. After reconciling the Plan, run kondo plan ${id} --sync and kondo brief ${id}.`;
  if (kind === "plan-update") return pt ? `Atualize o Plan do card ${id} para o Design atual com kondo plan ${id}; depois rode kondo brief ${id}.` : `Update the Plan of card ${id} to the current Design with kondo plan ${id}; then run kondo brief ${id}.`;
  if (kind === "followup") return pt ? `O Design do card ${id} mudou durante ${designState(it).changedIn}. Proponha um card de continuação (kondo new <novo> ..., kondo link <novo> --follows ${id}) com o que mudou, e me pergunte se entrego o escopo implementado ou arquivo o ${id} como superseded.` : `The Design of card ${id} changed during ${designState(it).changedIn}. Propose a follow-up card (kondo new <new> ..., kondo link <new> --follows ${id}) with what changed, and ask me whether to deliver the implemented scope or archive ${id} as superseded.`;
  if (kind === "evidence") {
    const miss = testsOf(it).map((t, i) => ({ ...t, n: i + 1 })).filter((t) => t.state !== "passed" && t.state !== "kept");
    const ns = miss.map((t) => t.n).join(", ");
    if (miss.length === 1) {
      const n = miss[0].n;
      return pt ? `Rode o test ${n} do Plan do card ${id} e registre a evidência com kondo test ${id} --pass ${n} --evidence "<comando> → <resultado>"; depois rode kondo brief ${id}.` : `Run test ${n} of the Plan of card ${id} and record its evidence with kondo test ${id} --pass ${n} --evidence "<command> → <result>"; then run kondo brief ${id}.`;
    }
    return pt ? `Rode os tests ${ns} do Plan do card ${id} e registre a evidência de cada um com kondo test ${id} --pass <n> --evidence "<comando> → <resultado>"; depois rode kondo brief ${id}.` : `Run tests ${ns} of the Plan of card ${id} and record each one's evidence with kondo test ${id} --pass <n> --evidence "<command> → <result>"; then run kondo brief ${id}.`;
  }
  return "";
}
const promptBtn = (it, kind, label = "Copy prompt") => `<button type="button" class="btn quiet sml cprompt" data-copy="${esc(promptFor(it, kind))}" data-copy-msg="Prompt copied · paste it in chat" data-tip="${esc(`Copies a request for the agent:\n${promptFor(it, kind)}`)}">${label}</button>`;
const countIn = (s) => ITEMS().filter((i) => i.status === s).length;
// The Ready queue, by rank: the position goes into the state line.
const readyQueue = () => ITEMS().filter((i) => i.status === "ready").sort(sortCol("ready"));
const queuePos = (it) => readyQueue().findIndex((i) => i.id === it.id) + 1;
const active = (it) => it.status !== "done" && it.status !== "archived";
const days = (it) => (it.age && it.age.days !== null && it.age.days !== undefined ? it.age.days : null);
const needsLook = (it) => it.status === "idea" && Boolean(it.needsLook);
const isDiscarded = (m) => m.type === "decision" && /^✕/.test(String(m.text || "").trim());
const liveMem = (it) => (it.memory || []).filter((m) => !m.struck);
const agentOn = (it) => (active(it) && it.activity ? it.activity : null);
const isLive = (it) => (agentOn(it) || {}).kind === "write";
const VERB = { note: "editing Notes", capture: "capturing memory", step: "working through the tasks", test: "recording test evidence", shape: "rewriting the Design", plan: "rewriting the Plan", move: "moving the card", answer: "recording an answer", ask: "asking a question", set: "editing fields", link: "linking cards", merge: "merging", new: "creating the card", inbox: "filing memory", focus: "discussing" };
function sinceOf(at) {
  const mins = Math.max(0, Math.round((Date.parse(model.generatedAt) - Date.parse(at)) / 60000));
  return mins <= 1 ? "now" : `${mins}m ago`;
}
const ACTIVE_TIP = `Glow = an agent wrote to this card in the last ${LIM.activeMinutes || 15} min.\nHollow dot = an agent is discussing it (kondo focus), no writes.`;

// Links of a card, both directions, confirmed and pending.
function linksOf(it) {
  const L = it.links || { follows: [], followedBy: [], related: [], pending: [] };
  const out = [];
  L.follows.forEach((r) => out.push({ id: r.id, role: "follows", type: "follows", pending: false, proposer: it.id }));
  L.followedBy.forEach((r) => out.push({ id: r.id, role: "followed by", type: "follows", pending: false, proposer: r.id }));
  L.related.forEach((r) => out.push({ id: r.id, role: "related", type: "related", pending: false, proposer: it.id }));
  L.pending.forEach((r) =>
    out.push({ id: r.id, role: r.type === "related" ? "related" : r.direction === "out" ? "follows" : "followed by", type: r.type, pending: true, proposer: r.direction === "out" ? it.id : r.id, other: r.direction === "out" ? r.id : it.id })
  );
  return out.filter((l) => BY[l.id]);
}

// Entries of other cards that bear on this one: merged origins and confirmed links (context only).
function linkedContext(it) {
  if (it.brief && Array.isArray(it.brief.context)) return it.brief.context;
  const seen = new Set([it.id]);
  const out = [];
  const take = (id, rel) => {
    const o = BY[id];
    if (!o || seen.has(id)) return;
    seen.add(id);
    const lines = liveMem(o).filter((m) => m.type === "decision" || m.type === "watch").sort((a, b) => String(b.date).localeCompare(String(a.date))).slice(0, 2);
    if (lines.length) lines.forEach((m) => out.push({ card: id, title: o.title, rel, date: m.date, type: m.type, text: m.text, id: m.id, question: m.question, why: m.why }));
    else out.push({ card: id, title: o.title, rel, date: o.updated_at, type: "summary", text: o.summary, id: "" });
  };
  if (it.mergedInto) take(it.mergedInto, "merged-into");
  linksOf(it).filter((l) => !l.pending).forEach((l) => take(l.id, l.role === "followed by" ? "followed-by" : l.role));
  (it.mergedFrom || []).forEach((id) => take(id, "merged"));
  return out.slice(0, 5);
}

// The last transition into a stage (who, how, the quote).
const lastInto = (it, to) => [...(it.transitions || [])].reverse().find((t) => t.to === to) || null;
const enteredOn = (it, s) => (lastInto(it, s) || {}).date || "";

// ---------- the CLI equivalent of every board action ----------
const CMD = {
  accept: (id) => `kondo move ${id} shaping --user-said ${U}`,
  ready: (id) => `kondo move ${id} ready`,
  start: (id, force) => `kondo move ${id} building${force ? ' --force --why "<why over the WIP limit>"' : ""}`,
  deliverIncomplete: (id) => `kondo move ${id} review --incomplete --why "<why>" --ref commit:<sha> --note "<what was checked>"`,
  deliver: (id, ref, noRef) => `kondo move ${id} review ${noRef ? "--no-ref" : `--ref ${ref || "commit:<sha>"}`} --note "<what was checked>"`,
  approve: (id) => `kondo move ${id} done --user-said ${U}`,
  deliverScope: (id, to) => `kondo move ${id} ${to}${to === "review" ? ' --ref commit:<sha> --note "<what was checked>"' : ""} --user-said ${U}`,
  supersede: (id, by) => `kondo move ${id} archived --superseded-by ${by || "<new>"} --user-said ${U}`,
  testPass: (id, n) => `kondo test ${id} --pass ${n || "<n>"} --evidence "<command> → <result>"`,
  back: (id, to, rework = false) => `kondo move ${id} ${to} --note "<why>"${rework ? ` --rework --user-said ${U}` : ""}`,
  hold: (id) => `kondo set ${id} --hold "<reason>" --resume-when "<condition>" --user-said ${U}`,
  release: (id) => `kondo set ${id} --release --user-said ${U}`,
  reopen: (id) => `kondo move ${id} idea`,
  answer: (id, n) => `kondo answer ${id} --question ${n} --decision "<your answer>" --user-said ${U}`,
  ask: (id) => `kondo ask ${id} --question "<question>" --option "<answer 1>" --option "<answer 2>"`,
  capture: (id, type) => `kondo capture ${id ? `${id} ` : ""}--type ${type || "discussion"} "<text>"${type === "decision" ? ` --user-said ${U}` : ""}`,
  replace: (id, ref, type) => `kondo capture ${id} --type ${type || "info"} --replaces ^${ref} "<new text>"${type === "decision" ? ` --user-said ${U}` : ""}`,
  confirmDecision: (id, ref) => `kondo capture ${id} --type decision --replaces ^${ref} "<the decision>" --user-said ${U}`,
  file: (ref, id) => `kondo inbox file ^${ref} --item ${id || "<id>"}`,
  link: (id, type, other) => `kondo link ${id} --${type || "related"} ${other || "<other>"} --why "<why>" --user-said ${U}`,
  linkConfirm: (id, type, other) => `kondo link ${id} --${type} ${other} --confirm --user-said ${U}`,
  linkReject: (id, type, other) => `kondo link ${id} --${type} ${other} --reject --user-said ${U}`,
  merge: (id, into) => `kondo merge ${id} --into ${into || "<target>"} --user-said ${U}`,
  mergeDry: (id, into) => `kondo merge ${id} --into ${into || "<target>"} --dry-run`,
  stepDone: (id, n) => `kondo step ${id} --done ${n}`,
  stepUndo: (id, n) => `kondo step ${id} --undo ${n}`,
  stepAdd: (id) => `kondo step ${id} --add "<step>"`,
  stepSkip: (id, n) => `kondo step ${id} --skip ${n} --why "<why>"`,
  set: (id, flag, val) => `kondo set ${id} --${flag} ${val === undefined ? '"<value>"' : q(val)}`,
  new: (id, area) => `kondo new ${id || "<id>"} --title "<title>" --summary "<one line>"${area ? ` --area ${area}` : ""}`,
  shape: (id) => `kondo shape ${id} --text "<the Design>"`,
  plan: (id) => `kondo plan ${id} --text "<Goal, Approach, Tasks, Tests>"`,
  recall: (t, type, all) => `kondo recall ${q(t || "<subject>")}${type ? ` --type ${type}` : ""}${all ? " --all" : ""}`,
  check: () => "kondo check",
  lanes: () => "kondo status --by-area",
  inbox: () => "kondo inbox list",
  show: (id) => `kondo show ${id}`,
};

// ---------- UI state ----------
const E = { tab: "board", q: "", area: "*", shapeEdit: null, focus: "", hl: "", drawer: false, group: false, lanes: false, laneOff: new Set(), arch: false, health: false, card: null, sec: new Set(), mem: "", memAll: false, psec: "all", lkind: "all", lq: "" };
const MP = { q: "", type: "", area: "", card: "", past: false, unfiled: false, recall: null, recallKey: "" };
const UKEY = "kondo-board:ui";
function saveUI() {
  storeSet(UKEY, JSON.stringify({ drawer: E.drawer, group: E.group, lanes: E.lanes, laneOff: [...E.laneOff], arch: E.arch }));
}
function loadUI() {
  try {
    const u = JSON.parse(storeGet(UKEY) || "null");
    if (u) {
      E.drawer = Boolean(u.drawer);
      E.group = Boolean(u.group);
      E.lanes = Boolean(u.lanes);
      E.arch = Boolean(u.arch);
      E.laneOff = new Set(u.laneOff || []);
    }
  } catch {
    /* ignore */
  }
}

// ---------- toast, tip, dialogs ----------
let toastTimer = 0;
let toastUndo = null;
function hostEl() {
  for (const id of ["modal", "brief", "detail"]) {
    const d = $(id);
    if (d && d.open) return d;
  }
  return document.body;
}
function toast(msg, { undo = null, kind = "" } = {}) {
  const t = $("toast");
  if (!t) return;
  const host = hostEl();
  if (host && t.parentNode !== host && typeof host.appendChild === "function") host.appendChild(t);
  t.className = kind;
  if (kind === "error") msg = humanizeToastError(msg);
  t.innerHTML = `<span><b class="tmsg">${esc(msg)}</b></span>${undo ? '<button type="button" data-act="undo">Undo</button>' : ""}`;
  toastUndo = undo;
  t.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("on"), kind === "error" ? 7000 : undo ? 6400 : 2600);
}
function copyText(text, msg = "Copied") {
  const done = () => toast(msg);
  const fail = () => toast("Copy failed: select the text by hand", { kind: "error" });
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fail);
    else fail();
  } catch {
    fail();
  }
}
function showModal(id) {
  const d = $(id);
  if (d && typeof d.showModal === "function" && !d.open) d.showModal();
}
function closeModal(id) {
  const d = $(id);
  if (d && d.open && typeof d.close === "function") d.close();
}
const cmdLine = (text, label = "In chat") => `<div class="cmd"><span class="lbl">${esc(label)}</span><code>${esc(text)}</code><button type="button" class="btn sml" data-copy="${esc(text)}">Copy</button></div>`;

// Static snapshot: an action shows its command instead of running it.
function showCmd(title, cmds, note = "") {
  $("mbody").innerHTML = `<div class="around"><h2 id="mtitle">${esc(title)}</h2><button type="button" class="iconbtn" data-act="modal-close" aria-label="Close">${XICO}</button></div>
  <p class="sm" style="margin-top:8px">${note ? `${esc(note)} ` : ""}This snapshot is read-only. Do it in chat (the agent runs the command), or run <code>kondo serve</code> to act on the board.</p>
  <div class="cmds" style="margin-top:12px">${(Array.isArray(cmds) ? cmds : [cmds]).map((c) => cmdLine(c)).join("")}</div>
  <div class="actions" style="margin-top:18px;justify-content:flex-end"><button type="button" class="btn" data-act="modal-close">Close</button></div>`;
  showModal("modal");
}

// ---------- live API ----------
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: { "Content-Type": "application/json", "X-Kondo-Token": LIVE.csrfToken },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({ ok: false, error: `HTTP ${res.status}` }));
  if (!res.ok || !data.ok) throw new Error(data.error || `HTTP ${res.status}`);
  if (data.state) {
    model = data.state;
    reindex();
  }
  return data;
}
const itemUrl = (id, action = "") => `/api/items/${encodeURIComponent(id)}${action ? `/${action}` : ""}`;

// Runs a mutation, re-renders, and says what happened without repeating the command.
// Optimistic stage change: the card moves on the board at once and the server confirms in the background
// (a toast says when it is saved). If the server refuses, the board goes back to the server's state and
// the toast says why.
let PENDING = 0;
function moveNow(it, to, body, { msg, after } = {}) {
  const from = it.status;
  it.status = to;
  refresh(true);
  if (after) after();
  PENDING += 1;
  api("POST", itemUrl(it.id, "move"), body)
    .then(() => {
      PENDING -= 1;
      refresh(true);
      toast(msg || "Saved");
    })
    .catch((err) => {
      PENDING -= 1;
      it.status = from;
      refresh(true);
      toast(err.message, { kind: "error" });
      sync(true);
    });
}

// The button (or form submit) that started the current action, to show it is working.
let actor_ = null;
document.addEventListener("pointerdown", (e) => { actor_ = e.target.closest?.("button") || null; }, true);
document.addEventListener("submit", (e) => { actor_ = e.submitter || e.target.querySelector?.("button[type=submit]") || actor_; }, true);
async function act(fn, { msg, undo, after, errorEl } = {}) {
  const btn = actor_ && actor_.isConnected ? actor_ : null;
  actor_ = null;
  document.body.classList.add("busy");
  if (btn) {
    btn.classList.add("is-busy");
    btn.setAttribute("aria-busy", "true");
    btn.disabled = true;
  }
  const slow = setTimeout(() => toast("Working…"), 400);
  try {
    return await actInner(fn, { msg, undo, after, errorEl });
  } finally {
    clearTimeout(slow);
    document.body.classList.remove("busy");
    if (btn && btn.isConnected) {
      btn.classList.remove("is-busy");
      btn.removeAttribute("aria-busy");
      btn.disabled = false;
    }
  }
}
async function actInner(fn, { msg, undo, after, errorEl } = {}) {
  try {
    const out = await fn();
    refresh(true);
    if (after) after(out);
    toast(msg || "Saved", { undo });
    return out;
  } catch (err) {
    const box = errorEl ? (typeof errorEl === "string" ? $(errorEl) : errorEl) : null;
    if (box) box.textContent = err.message;
    toast(box ? "Could not save. Check the form." : err.message, { kind: "error" });
    return null;
  }
}
// One /api/state at a time (2.4.3): on a big ledger a state takes seconds, and the 5 s poll used to stack
// requests the server answers one by one, so a click waited behind all of them. A sync asked for while one
// is running runs once after it.
let SYNCING = null;
let SYNC_AGAIN = false;
function sync(quiet = false) {
  if (!LIVE) return Promise.resolve();
  if (SYNCING) {
    SYNC_AGAIN = true;
    return SYNCING;
  }
  SYNCING = syncOnce(quiet).finally(() => {
    SYNCING = null;
    if (SYNC_AGAIN) {
      SYNC_AGAIN = false;
      sync(true);
    }
  });
  return SYNCING;
}
async function syncOnce(quiet = false) {
  if (PENDING > 0) return; // an optimistic change is waiting for the server
  try {
    const res = await fetch("/api/state", { headers: { "X-Kondo-Token": LIVE.csrfToken } });
    const data = await res.json();
    if (data.ok) {
      const { generatedAt: _a, ...next } = data.state;
      const { generatedAt: _b, ...current } = model;
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        model = data.state;
        reindex();
        refresh(false, true);
      }
      if (!quiet) toast("Synced");
    }
  } catch (err) {
    if (!quiet) toast(err.message, { kind: "error" });
  }
}

// ---------- effects ----------
function flip(fn) {
  if (RM || typeof document.querySelectorAll !== "function") {
    fn();
    return;
  }
  const before = new Map();
  document.querySelectorAll("#view .kcard[data-card]").forEach((el) => before.set(el.dataset.card, el.getBoundingClientRect()));
  fn();
  document.querySelectorAll("#view .kcard[data-card]").forEach((el) => {
    if (typeof el.animate !== "function") return;
    const b = before.get(el.dataset.card);
    const a = el.getBoundingClientRect();
    if (b) {
      const dx = b.left - a.left;
      const dy = b.top - a.top;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) el.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: "none" }], { duration: 340, easing: "cubic-bezier(.2,.7,.2,1)" });
    } else el.animate([{ opacity: 0, transform: "scale(.94)" }, { opacity: 1, transform: "none" }], { duration: 280, easing: "ease-out" });
  });
}
function confetti(from) {
  if (RM || typeof document.createElement !== "function") return;
  const r = from && from.getBoundingClientRect ? from.getBoundingClientRect() : { left: innerWidth / 2, top: innerHeight / 2, width: 0, height: 0 };
  const cv = document.createElement("canvas");
  if (!cv.getContext) return;
  cv.id = "confetti";
  hostEl().appendChild(cv);
  const dpr = window.devicePixelRatio || 1;
  cv.width = innerWidth * dpr;
  cv.height = innerHeight * dpr;
  const g = cv.getContext("2d");
  g.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement);
  const cols = ["--ar0", "--ar1", "--ar2", "--ar3", "--ar4", "--ar7", "--action", "--ok"].map((v) => css.getPropertyValue(v).trim() || "#888");
  // Burst from the whole card, not a point: particles start along its top edge.
  const ps = Array.from({ length: 90 }, (_, i) => {
    const a = -Math.PI / 2 + (Math.random() - 0.5) * 2.0;
    const v = 3 + Math.random() * 5;
    return { x: r.left + Math.random() * Math.max(r.width, 1), y: r.top + Math.min(r.height, 24) * Math.random(), vx: Math.cos(a) * v, vy: Math.sin(a) * v, w: 4 + Math.random() * 4, h: 3 + Math.random() * 3, r: Math.random() * 6, vr: (Math.random() - 0.5) * 0.5, c: cols[i % cols.length] };
  });
  const t0 = performance.now();
  const D = 2200;
  (function tick(t) {
    const k = (t - t0) / D;
    g.clearRect(0, 0, innerWidth, innerHeight);
    if (k >= 1) {
      cv.remove();
      return;
    }
    ps.forEach((p) => {
      p.vy += 0.16;
      p.vx *= 0.99;
      p.x += p.vx;
      p.y += p.vy;
      p.r += p.vr;
      g.save();
      g.translate(p.x, p.y);
      g.rotate(p.r);
      g.globalAlpha = Math.max(0, 1 - k * k * k);
      g.fillStyle = p.c;
      g.fillRect(-p.w / 2, -p.h / 2, p.w, p.h);
      g.restore();
    });
    requestAnimationFrame(tick);
  })(t0);
}
// Merge animation: a ghost of the origin flies into the target card, which flashes.
function fly(fromRect, title, targetId) {
  const tg = document.querySelector(`#view .kcard[data-card="${CSS.escape(targetId)}"], #view [data-irow="${CSS.escape(targetId)}"]`);
  const flash = () => {
    if (!tg) return;
    tg.classList.remove("flash");
    void tg.offsetWidth;
    tg.classList.add("flash");
  };
  if (!tg) return;
  if (tg.scrollIntoView) tg.scrollIntoView({ block: "center", inline: "center", behavior: RM ? "auto" : "smooth" });
  if (RM || !fromRect) {
    flash();
    return;
  }
  setTimeout(() => {
    const b = tg.getBoundingClientRect();
    const g = document.createElement("div");
    g.className = "mergeghost";
    g.textContent = title;
    const w = Math.min(fromRect.width || 220, 260);
    g.style.cssText = `left:${fromRect.left}px;top:${fromRect.top}px;width:${w}px`;
    document.body.appendChild(g);
    g.animate([{ transform: "none", opacity: 1 }, { transform: `translate(${b.left - fromRect.left + (b.width - w) / 2}px,${b.top - fromRect.top + 8}px) scale(.55)`, opacity: 0.25 }], { duration: 620, easing: "cubic-bezier(.5,0,.2,1)" }).onfinish = () => {
      g.remove();
      flash();
    };
  }, 260);
}
function shake(el) {
  if (!el || RM) return;
  el.classList.remove("shake");
  void el.offsetWidth;
  el.classList.add("shake");
}

// ---------- shell ----------
function healthList() {
  const out = [];
  (model.check.errors || []).forEach((i) => out.push({ lv: "error", code: i.code, id: i.item, msg: i.message }));
  (model.check.warnings || []).forEach((i) => out.push({ lv: "warn", code: i.code, id: i.item, msg: i.message }));
  return out;
}
function renderNav() {
  const unfiled = (model.inbox || []).filter((m) => !m.struck).length;
  const pend = pendingAll().length;
  const lpend = pendingFor("library").length;
  const cur = (t) => (E.tab === t ? 'aria-current="page"' : "");
  $("nav").innerHTML = `<button type="button" class="navbtn" data-act="tab" data-v="board" ${cur("board")}>Board</button><button type="button" class="navbtn" data-act="tab" data-v="memory" ${cur("memory")} data-tip="Everything the project remembers: decisions, discussions, watch-outs and facts">Memory${unfiled ? ` <span class="pill y" data-tip="Unfiled entries in the inbox">${unfiled}</span>` : ""}</button><button type="button" class="navbtn" data-act="tab" data-v="project" ${cur("project")} data-tip="What holds for every card: goal, personas, glossary, guidelines, architecture and practices">Project${pend ? ` <span class="pill y" data-tip="Waiting for you in the Project and the Library">${pend}</span>` : ""}</button><button type="button" class="navbtn" data-act="tab" data-v="library" ${cur("library")} data-tip="What already exists in the code, to reuse: foundations and components">Library${lpend ? ` <span class="pill y" data-tip="Waiting for you in the Library">${lpend}</span>` : ""}</button>`;
  const h = healthList();
  const n = h.length;
  const errs = h.filter((x) => x.lv === "error").length;
  $("summary").innerHTML = `<button type="button" class="healthbtn" data-act="health" aria-expanded="${E.health}" data-tip="kondo check: guardrail warnings for this ledger">${n ? "<i></i>" : '<i class="ok"></i>'}Health${n ? ` · ${n}${errs ? ` (${errs} error${errs > 1 ? "s" : ""})` : ""}` : ""}</button>`;
}
function resumePanelRows() {
  const r = model.resume;
  if (!r?.cards?.length) return "";
  return r.cards.map((c) => {
    const meta = [
      c.decisions ? `${c.decisions} new decision${c.decisions > 1 ? "s" : ""}` : "",
      c.adjustments ? `${c.adjustments} adjustment${c.adjustments > 1 ? "s" : ""}` : "",
      c.pendingDesign ? `${c.pendingDesign} not in Design` : "",
    ].filter(Boolean).join(" · ") || "no changes since last session";
    const att = (c.attention || []).map((a) => a.text).join(" · ");
    return `<button type="button" class="hrow" data-open="${esc(c.id)}"><span class="ok">resume</span><span>${esc(c.id)}</span><span><b>${esc(c.title)}</b> · ${esc(meta)}${att ? ` · ${esc(att)}` : ""} · <i>${esc(c.suggested)}</i></span></button>`;
  }).join("");
}
function resumeBoardStrip() {
  const r = model.resume;
  if (!r?.cards?.length) return "";
  const chips = r.cards.slice(0, 5).map((c) => {
    const n = c.decisions + c.adjustments + c.pendingDesign;
    return `<button type="button" class="resumechip" data-open="${esc(c.id)}" data-tip="${esc(c.suggested)}">${esc(c.title)}${n ? ` · ${n}` : ""}</button>`;
  }).join("");
  return `<section class="resumestrip" aria-label="Since last session"><span class="rlbl">Since last session</span>${chips}</section>`;
}
function healthPop() {
  const el = $("healthpop");
  if (!E.health) {
    el.innerHTML = "";
    return;
  }
  const l = healthList();
  const resumeRows = resumePanelRows();
  el.innerHTML = `<section class="panel hpop" role="dialog" aria-label="Health">${resumeRows ? `<div class="panelhead"><b>Since last session</b><span class="sm">${esc(model.resume.since || "")}</span></div>${resumeRows}` : ""}<div class="panelhead"><b>Health</b><span class="line"><span class="badge">$ kondo check</span><button type="button" class="btn sml" data-act="health">Close</button></span></div>
  ${l.length ? l.map((h) => (h.id && BY[h.id] ? `<button type="button" class="hrow" data-open="${esc(h.id)}"><span class="${h.lv === "error" ? "warn" : "warn"}">${h.lv}</span><span title="${esc(h.code)}">${esc(h.code)}</span><span><b>${esc(BY[h.id].title)}</b> · ${esc(h.msg)}</span></button>` : `<div class="hrow"><span class="warn">${h.lv}</span><span title="${esc(h.code)}">${esc(h.code)}</span><span>${esc(h.msg)}</span></div>`)).join("") : '<div class="hrow"><span class="ok">ok</span><span>check</span><span>All checks pass</span></div>'}
  <div class="pfoot"><span class="sm">${l.length ? `${pl(l.length, "issue")} · warnings never block; they show where the ledger and the rules disagree` : "All checks pass"}</span><span class="sm">In chat: <code>kondo check</code></span></div></section>`;
}
function renderFoot() {
  if ($("kver")) $("kver").textContent = model.version || "";
  $("foot").innerHTML = `<span>${esc(model.repoName)} · ${LIVE ? "live from .kondo/" : `snapshot of ${fmt(TODAY())}`} · kondo${model.version ? ` ${esc(model.version)}` : ""}</span><span>${LIVE ? "Changes here are saved to this project." : "Read-only snapshot. Open the live board to make changes."}</span>`;
}

// Pages other than the board, each with its own hash.
const PAGES = ["memory", "project", "library"];
function render() {
  reindex();
  renderNav();
  const page = PAGES.includes(E.tab) ? E.tab : "board";
  if (page === "board") drawWaffle();
  else $("waffle").innerHTML = "";
  $("filter").innerHTML = page === "board" ? filterBar() : "";
  $("filter").style.display = page === "board" ? "" : "none";
  $("view").innerHTML = page === "memory" ? memoryPage() : page === "project" ? projectPage() : page === "library" ? libraryPage() : board();
  $("view").setAttribute("aria-label", { board: "Board", memory: "Memory", project: "Project", library: "Library" }[page]);
  healthPop();
  renderFoot();
  fadeEdges();
}
// A right-edge fade while the board is wider than the window and not scrolled to its end.
function fadeEdges(target) {
  if (typeof document.querySelectorAll !== "function") return;
  const list = target ? [target] : [...document.querySelectorAll("#view .boardwrap")];
  list.forEach((w) => {
    const over = w.scrollWidth > w.clientWidth + 2;
    w.classList.toggle("ovf", over);
    w.classList.toggle("end", over && w.scrollLeft + w.clientWidth >= w.scrollWidth - 2);
  });
}
function refresh(anim, keepDrafts) {
  if (anim && E.tab === "board") flip(render);
  else render();
  const d = $("detail");
  if (E.card && d && d.open) detail(keepDrafts);
}

// ---------- waffle ----------
const WAFFLE_ORDER = ALL;
function drawWaffle() {
  const box = $("waffle");
  box.innerHTML = waffle();
  const el = box.querySelector ? box.querySelector(".wsq") : null;
  if (el && el.clientWidth && el.clientWidth !== drawWaffle.w) {
    drawWaffle.w = el.clientWidth;
    box.innerHTML = waffle();
  }
}
function waffle() {
  const list = ITEMS();
  const counts = WAFFLE_ORDER.map(countIn);
  const box = $("waffle");
  const w = Math.max(160, drawWaffle.w || (box && box.clientWidth ? box.clientWidth - 88 : 900));
  const L = waffleLayout(counts, w);
  let sq = "";
  if (!L.proportional) {
    const sorted = list.slice().sort((a, b) => WAFFLE_ORDER.indexOf(a.status) - WAFFLE_ORDER.indexOf(b.status) || areaKey(a).localeCompare(areaKey(b)) || a.title.localeCompare(b.title));
    sq = sorted
      .map((it, i) => {
        const dim = (E.focus && E.focus !== it.status) || (E.area !== "*" && areaKey(it) !== E.area);
        const g = agentOn(it);
        return `<button type="button" class="sq ${dim ? "dim" : ""}" tabindex="${i === 0 ? 0 : -1}" style="--c:${SCOLOR[it.status]}" data-open="${esc(it.id)}" data-tipico="${esc(it.id)}" data-tip="${esc(it.title)} · ${SNAME[it.status]}${g ? (g.kind === "write" ? " · agent active" : " · agent discussing") : ""}" aria-label="${esc(it.title)}, ${SNAME[it.status]}"></button>`;
      })
      .join("");
  } else {
    let first = true;
    sq = WAFFLE_ORDER.map((s, si) => {
      let out = "";
      for (let k = 0; k < L.squares[si]; k += 1) {
        out += `<button type="button" class="sq ${E.focus && E.focus !== s ? "dim" : ""}" tabindex="${first ? 0 : -1}" style="--c:${SCOLOR[s]}" data-stage="${s}" data-tip="${SNAME[s]} · ${pl(counts[si], "card")} · shown as ${pl(L.squares[si], "square")}" aria-label="${SNAME[s]}, ${pl(counts[si], "card")}"></button>`;
        first = false;
      }
      return out;
    }).join("");
  }
  const looks = list.filter(needsLook).length;
  return `<section class="summary" aria-label="All cards by stage"><div class="wcount"><b>${L.total}</b><span>cards</span></div><div class="wsq">${sq}</div>
  <div class="wleg">${WAFFLE_ORDER.map((s, si) => `<button type="button" class="lg ${E.focus === s ? "on" : ""}" style="--c:${SCOLOR[s]}" data-stage="${s}" aria-pressed="${s === "idea" ? E.drawer : E.focus === s}" data-tip="${s === "idea" ? `Ideas live in the drawer, outside the board${looks ? ` · ${looks} to revisit` : ""}` : s === "archived" ? "Show the archived column" : `Highlight ${SNAME[s]}`}"><i></i>${SNAME[s]} <b>${counts[si]}</b></button>`).join("")}${L.proportional ? `<span class="wnote" data-tip="More cards than two rows can hold: the number of squares is fixed (${L.capacity}) and each stage gets its share (largest remainder, at least one square per stage with cards)">1 square ≈ ${esc(L.ratioLabel)} cards</span>` : ""}</div></section>`;
}

// ---------- filter bar ----------
function areaKeysWithItems() {
  const keys = (model.areas || []).filter((a) => !a.retired || ITEMS().some((i) => i.area === a.slug)).map((a) => a.slug).filter((k) => ITEMS().some((i) => areaKey(i) === k));
  if (ITEMS().some((i) => areaKey(i) === "")) keys.push("");
  return keys;
}
function filterBar() {
  const keys = areaKeysWithItems();
  const chip = (k, label, n, icon = "") => `<button type="button" class="chip ${E.area === k ? "on" : ""}" data-act="area" data-v="${esc(k)}" aria-pressed="${E.area === k}">${icon}${esc(label)} <b>${n}</b></button>`;
  const chips = chip("*", "All", ITEMS().length) + keys.map((k) => chip(k, k ? A(k).name : "Unsorted", ITEMS().filter((i) => areaKey(i) === k).length, areaIcon(k, 16))).join("");
  return `<div class="chips" role="group" aria-label="Filter by area">${chips}</div><span class="sep"></span><label class="search">${SEARCHICO}<input id="q" type="search" placeholder="Search cards" value="${esc(E.q)}" aria-label="Search cards" autocomplete="off"><kbd>/</kbd></label><button type="button" class="btn primary" data-act="capture" data-tip="Capture a decision, discussion, watch-out or fact (c)">Capture</button>`;
}

// ---------- board ----------
const inAreaFilter = (it) => E.area === "*" || E.area === "" ? (E.area === "" ? areaKey(it) === "" : true) : areaKey(it) === E.area;
function matches(it) {
  const t = terms(E.q);
  if (!t.length) return true;
  const hay = fold([it.id, it.title, it.summary, it.next, it.blocked, it.hold, it.resumeWhen, it.delivery, it.inRework ? "rework" : "", ...(it.openQuestions || []), ...liveMem(it).map((m) => m.text)].join(" "));
  return t.every((x) => hay.includes(x));
}
function highlightSet() {
  const its = ITEMS().filter(inAreaFilter);
  if (E.hl === "questions") return new Set(its.filter((i) => active(i) && (i.questions || []).length).map((i) => i.id));
  if (E.hl === "reviews") return new Set(its.filter((i) => i.status === "review").map((i) => i.id));
  return null;
}
function ring(it, s = it.status, size = 26) {
  const lim = AGE_LIMIT[s];
  const d = days(it);
  if (!lim) return "";
  if (d === null) return `<svg class="ring" width="${size}" height="${size}" viewBox="0 0 32 32" role="img" aria-label="age unknown"><title>Date unknown: no Log entry for this stage</title><circle class="trk" cx="16" cy="16" r="12.5"/><text x="16" y="20.4" text-anchor="middle">?</text></svg>`;
  const f = Math.min(1, d / lim);
  const r = 12.5;
  const c = 2 * Math.PI * r;
  const lv = d / lim >= 1 ? 2 : d / lim >= 0.5 ? 1 : 0;
  return `<svg class="ring lv${lv}" width="${size}" height="${size}" viewBox="0 0 32 32" role="img" aria-label="${d} days in this stage"><title>${pl(d, "day")} in ${SNAME[s]} · the dial is full at ${lim}</title><circle class="trk" cx="16" cy="16" r="${r}"/><circle class="arc" cx="16" cy="16" r="${r}" stroke-dasharray="${c.toFixed(1)}" style="--c:${c.toFixed(1)}px;stroke-dashoffset:${(c * (1 - f)).toFixed(1)}px" transform="rotate(-90 16 16)"/><path class="tickbg" d="M16 1v5.4"/><path class="tick" d="M16 .8v5.6"/><text x="16" y="20.4" text-anchor="middle">${d}</text></svg>`;
}
const level = (it, s = it.status) => {
  const lim = AGE_LIMIT[s];
  const d = days(it);
  if (!lim || d === null) return 0;
  return d / lim >= 1 ? 2 : d / lim >= 0.5 ? 1 : 0;
};
function agentLine(it) {
  const g = agentOn(it);
  if (!g) return "";
  const live = g.kind === "write";
  return `<span class="kwho" data-tip="${esc(ACTIVE_TIP)}"><i class="dot ${live ? "live" : "soft"}"></i><span>${live ? `<b>Agent</b> · ${esc(VERB[g.action] || "editing")} · ${sinceOf(g.at)}` : `Agent · discussing · ${sinceOf(g.at)}`}</span></span>`;
}
function card(it, hl) {
  const s = it.status;
  const cls = [];
  if (hl) cls.push(hl.has(it.id) ? "hl" : "miss");
  if (!matches(it)) cls.push("miss");
  if (s === "done" || s === "archived") {
    const to = it.mergedInto && BY[it.mergedInto] ? BY[it.mergedInto].title : "";
    const fo = linksOf(it).filter((x) => x.role === "followed by" && !x.pending).length;
    return `<button type="button" class="kcard mini ${s === "archived" ? "gone" : ""} ${cls.join(" ")}" ${LIVE && !it.hold ? 'draggable="true"' : ""} data-open="${esc(it.id)}" data-card="${esc(it.id)}">${ico(it, 16)}<span class="kt">${esc(it.title)}</span>${to ? `<span class="kto">Merged into ${esc(cut(to, 30))}</span>` : fo ? `<span class="kto">${pl(fo, "follow-up")}</span>` : ""}</button>`;
  }
  const nq = (it.questions || []).length;
  const ls = linksOf(it);
  const fl = ls.find((x) => x.role === "follows" && !x.pending);
  const nLinks = ls.filter((x) => x.role !== "follows" || x.pending).length;
  const pend = ls.filter((x) => x.pending).length;
  const hot = s === "review" && level(it) === 2;
  const live = isLive(it);
  let lead = "";
  let lcls = "";
  if (s === "shaping") {
    if (nq) {
      lead = esc(pl(nq, "open question"));
      lcls = "attn";
    } else {
      // What the badge already says (an outdated or missing document) is not repeated here.
      const all = readyBlockers(it);
      const bl = all.filter((b) => !badgeSays(it, b));
      lead = esc(bl.length ? `Not ready: ${bl[0]}` : all.length ? "" : "Everything in place for Ready");
    }
  } else if (s === "ready") {
    const bl = startBlockers(it).filter((b) => !badgeSays(it, b));
    if (!bl.length) lead = esc(`In the queue${it.rank !== null && it.rank !== undefined ? ` · #${it.rank}` : ""}`);
    else {
      lead = esc(`Not buildable: ${bl[0]}`);
      lcls = "attn";
    }
  } else if (s === "building") {
    const nx = it.blocked ? "" : it.next || nextTask(it);
    lead = it.blocked ? `<b>Blocked</b> ${esc(cut(it.blocked, 84))}` : nx ? `<b>${it.next ? "Next" : "Next task"}</b> ${esc(cut(nx, 84))}` : roundHint(it);
    if (it.blocked) lcls = "over";
  } else if (s === "review") {
    lead = esc(`Your review${days(it) !== null ? ` · ${days(it)}d` : ""}`);
    if (hot) lcls = "over";
  }
  if (it.hold) {
    lead = `<b>On hold</b> · ${esc(cut(it.hold, 84))}`;
    lcls = "attn";
  }
  const sup = [];
  if (it.rework) sup.push(`<i class="worktag">Rework #${esc(it.rework)}${!it.inRework && (s === "review" || s === "done") ? " delivered" : ""}</i>`);
  if (it.delivery === "checkout" && s === "review") sup.push(`<i class="worktag ${it.checkoutChanged ? "warn" : ""}">${it.checkoutChanged ? "Checkout changed" : "Local delivery · Awaiting validation"}</i>`);
  const db = dodBadge(it);
  if (db) sup.push(db);
  if (it.design?.size?.warning) sup.push('<i class="worktag warn">Long Design</i>');
  const al = alertParts(it);
  if (al.length) sup.push(`<i class="abadge" title="${esc(al.map((p) => ALERT_LABEL[p.code] || p.code).join("\n"))}">${esc(badgeText(it))}</i>`);
  if ((s === "building" || s === "review") && hasPlan(it)) {
    const c = taskCount(it);
    const t = testCount(it);
    const mini = (n, d, cls) => `<span class="mbar ${cls}" aria-hidden="true"><b style="width:${d ? Math.round((n / d) * 100) : 0}%"></b></span>`;
    if (c.total) sup.push(`<i class="prg" title="${c.closed} of ${c.total} tasks closed${c.doing ? ` · ${c.doing} doing` : ""}">${mini(c.closed, c.total, "tk")}${c.closed}/${c.total} tasks</i>`);
    if (t.total) sup.push(`<i class="prg ${t.passed < t.total && s === "review" ? "attn" : ""}" title="${t.passed} of ${t.total} tests passed with evidence">${mini(t.passed, t.total, "ts")}${t.passed}/${t.total} tests</i>`);
  }
  if (nq && s !== "shaping") sup.push(`<i class="attn">${pl(nq, "question")}</i>`);
  if (fl) sup.push(`<i title="Follows ${esc(BY[fl.id].title)}">↩ ${esc(cut(BY[fl.id].title, 26))}</i>`);
  if (nLinks) sup.push(`<i title="${pend ? `${pend} pending (suggested by an agent, waiting for you)` : "Related or followed-by cards"}">${nLinks} linked${pend ? ` · ${pend} pending` : ""}</i>`);
  const errs = (it.issues || []).filter((i) => i.level === "error").length;
  if (errs) sup.push(`<i class="attn" title="${esc(it.issues.filter((i) => i.level === "error").map((i) => i.message).join("\n"))}">${pl(errs, "error")}</i>`);
  return `<button type="button" class="kcard ${live ? "live" : hot ? "staleR" : ""} ${cls.join(" ")}" ${LIVE && !it.hold ? 'draggable="true"' : ""} data-open="${esc(it.id)}" data-card="${esc(it.id)}"><span class="kmeta">${ico(it, 20)}<span class="an">${esc(A(areaKey(it)).name)}</span>${ring(it)}</span><span class="kt">${esc(it.title)}</span>${lead ? `<span class="kd ${lcls}">${lead}</span>` : ""}${sup.length ? `<span class="ks">${sup.join("")}</span>` : ""}${agentLine(it)}</button>`;
}
function sortCol(s) {
  if (s === "ready") return (a, b) => (a.rank ?? 1e9) - (b.rank ?? 1e9) || a.id.localeCompare(b.id);
  return (a, b) => (days(b) ?? -1) - (days(a) ?? -1) || a.title.localeCompare(b.title);
}
function queues(its) {
  const qs = its.filter((i) => active(i) && (i.questions || []).length);
  const rv = its.filter((i) => i.status === "review");
  const nq = qs.reduce((n, i) => n + i.questions.length, 0);
  const tg = (key, title, n, tip) => `<button type="button" class="btn sml" data-act="hl" data-v="${key}" aria-pressed="${E.hl === key}" data-tip="${tip}">${title} <b>${n}</b></button>`;
  const msg = E.hl === "questions" ? `${pl(qs.length, "card")} highlighted${qs.some((i) => i.status === "idea") ? " (ideas in the drawer too)" : ""} · open one to answer, or answer in chat` : E.hl === "reviews" ? `${pl(rv.length, "card")} highlighted · approve on the card or in chat` : "";
  const unfiled = (model.inbox || []).filter((m) => !m.struck).length;
  return `<div class="queueBar"><span class="micro">Needs you</span>${tg("questions", "Questions", nq, "Highlight the cards with an open question for you")}${tg("reviews", "Reviews", rv.length, "Highlight the cards waiting for your review")}${msg ? `<span class="sm">${msg}</span>` : ""}<span class="sp"></span><button type="button" class="btn sml" data-act="lanes" aria-pressed="${E.lanes}" data-tip="Split the board into one lane per area\nIn chat: kondo status --by-area">${LANEICO}Group by area</button>${unfiled ? `<button type="button" class="btn sml" data-act="unfiled" data-tip="Memory entries without a card yet">Unfiled · ${unfiled}</button>` : ""}</div>`;
}
function wipFor(s) {
  if (s === "building") return LIM.wip;
  if (s === "review") return LIM.wipReview;
  return null;
}
function colHead(s, n) {
  const lim = wipFor(s);
  const tot = countIn(s);
  const over = lim !== null && lim !== undefined && tot > lim;
  const wip = lim !== null && lim !== undefined
    ? `<span class="pwip ${over ? "over" : ""}" data-tip="Project-wide soft WIP limit (.kondo/config): ${tot} of ${lim} in ${SNAME[s]}. ${over ? `Over it by ${tot - lim}: finish something before starting more.` : "Within the limit."}"><span class="pl">WIP</span><span class="wip ${over ? "over" : ""}"><span class="wtrack"><i style="width:${lim ? Math.min(1, tot / lim) * 100 : 100}%"></i></span>${over ? `<span class="whatch" style="width:${Math.round(Math.min(1.5, (tot - lim) / Math.max(1, lim)) * 28)}px"></span>` : ""}<span class="wtick"></span></span><b>${tot}/${lim}</b></span>`
    : "";
  return `<div class="colhead" style="--stage:${SCOLOR[s]}" data-tip="${esc(RULE[s] || "")}"><i class="smark"></i>${SNAME[s]}<b class="num">${n}</b>${wip}</div>`;
}
function board() {
  const its = ITEMS().filter(inAreaFilter);
  const hl = highlightSet();
  const cols = COLS.concat(E.arch ? ["archived"] : []);
  const dim = (s) => (E.focus && E.focus !== s ? "dim" : "");
  const inCol = (s, list = its) => list.filter((i) => i.status === s).sort(sortCol(s));
  const body = (s, g, lane) => `<div class="col" data-col="${s}">${g.length ? g.map((it) => card(it, hl)).join("") : lane ? '<p class="emptyl" aria-hidden="true"></p>' : `<p class="emptyl">No cards in ${SNAME[s]}</p>`}</div>`;
  const archCol = `<div><div class="colhead">&nbsp;</div><button type="button" class="archbtn" data-act="arch" data-tip="Show archived cards">Archived · ${inCol("archived").length}</button></div>`;
  const head = (s, n) => (s === "archived" ? colHead(s, n).replace(/<\/div>$/, `<span class="sp"></span><button type="button" class="iconbtn" data-act="arch" aria-label="Hide archived" data-tip="Hide the archived column">${XICO}</button></div>`).replace('class="colhead"', 'class="colhead archhead"') : colHead(s, n));
  const flat = () => `<div class="board ${E.arch ? "arch" : ""}">${cols.map((s) => `<div class="colwrap ${dim(s)}" id="col-${s}">${head(s, inCol(s).length)}${body(s, inCol(s))}</div>`).join("")}${E.arch ? "" : archCol}</div>`;
  const lanes = () => {
    const keys = areaKeysWithItems().filter((k) => its.some((i) => areaKey(i) === k && cols.includes(i.status)));
    keys.sort((a, b) => (a === "" ? 1 : 0) - (b === "" ? 1 : 0));
    return `<div class="lanesw ${E.arch ? "arch" : ""}"><div><div class="board">${cols.map((s) => `<div class="colwrap ${dim(s)}">${head(s, inCol(s).length)}</div>`).join("")}</div>
    ${keys.map((k) => {
      const li = its.filter((i) => areaKey(i) === k && cols.includes(i.status));
      const open = !E.laneOff.has(k || "_unsorted");
      return `<section class="lane" aria-label="${esc(A(k).name)}"><button type="button" class="lanehd" data-act="lane" data-v="${esc(k || "_unsorted")}" aria-expanded="${open}"><i class="chev"></i>${areaIcon(k, 18)}${esc(A(k).name)}<span class="num">${li.length}</span><span class="lc">${cols.map((s) => {
        const n = li.filter((i) => i.status === s).length;
        return n ? `<span style="--c:${SCOLOR[s]}"><i></i>${SNAME[s]} ${n}</span>` : "";
      }).join("")}</span></button>${open ? `<div class="board">${cols.map((s) => `<div class="colwrap ${dim(s)}">${body(s, inCol(s, li), true)}</div>`).join("")}</div>` : ""}</section>`;
    }).join("") || '<p class="emptyl" style="margin-top:12px">No cards on the board for this filter</p>'}</div>${E.arch ? "" : archCol}</div>`;
  };
  return `${resumeBoardStrip()}${queues(its)}<div class="work ${E.drawer ? "open" : ""}">${ideasDrawer(its, hl)}<div class="boardwrap">${E.lanes ? lanes() : flat()}</div></div>
  <div class="legend"><span>${ring({ age: { days: 2 } }, "shaping", 22)} dial = days in the stage, full at the stage threshold</span><span><i class="swatch" data-tip="${esc(ACTIVE_TIP)}"></i> soft glow = an agent is writing to the card</span><span data-tip="${esc(ACTIVE_TIP)}"><i class="dot soft"></i> hollow dot = an agent is discussing it</span><span><span class="wip over"><span class="wtrack"><i style="width:100%"></i></span><span class="whatch" style="width:10px"></span><span class="wtick"></span></span> hatched past the tick = over the soft WIP limit</span><span>keys: arrows move between cards · Enter opens · / search · c capture · Esc closes</span></div>`;
}

// ---------- ideas drawer ----------
function ideasDrawer(its, hl) {
  const list = its.filter((i) => i.status === "idea");
  const look = list.filter(needsLook);
  const n = list.length;
  if (!E.drawer) return `<button type="button" class="ideasbtn" data-act="drawer" aria-expanded="false" data-tip="Ideas stay outside the board until you accept one into Shaping">Ideas ${n}${look.length ? ` · <b>${look.length} to revisit</b>` : ""}</button>`;
  const since = (i) => (i.idle && i.idle.since) || i.updated_at || i.created_at || "";
  const srt = (a, b) => since(a).localeCompare(since(b)) || a.title.localeCompare(b.title);
  const row = (i) => {
    const qn = (i.questions || []).length;
    const m = liveMem(i).length;
    const miss = !matches(i) || (hl && !hl.has(i.id));
    return `<button type="button" class="irow ${miss ? "miss" : ""}" ${LIVE && !i.hold ? 'draggable="true"' : ""} data-open="${esc(i.id)}" data-irow="${esc(i.id)}">${ico(i, 18)}<span class="t">${esc(i.title)}</span><span class="m"><span>${E.group ? "" : `${esc(A(areaKey(i)).name)} · `}${ago(since(i))}</span>${i.hold ? `<span class="bd y" title="${esc(i.hold)}">On hold</span>` : ""}${i.design?.size?.warning ? '<span class="bd y">Long Design</span>' : ""}${needsLook(i) ? '<span class="bd y">needs a look</span>' : ""}${qn ? `<span class="bd">${pl(qn, "question")}</span>` : ""}${m ? `<span class="bd">${m} ${m === 1 ? "entry" : "entries"}</span>` : ""}${agentOn(i) ? '<span class="bd f">agent here</span>' : ""}</span></button>`;
  };
  const grp = (title, arr, cls = "", icon = "") => (arr.length ? `<div class="igroup ${cls}">${icon}${title} <span>${arr.length}</span></div>${arr.map(row).join("")}` : "");
  const keys = areaKeysWithItems();
  const body = E.group
    ? keys.map((k) => grp(esc(A(k).name), list.filter((i) => areaKey(i) === k).sort((a, b) => Number(needsLook(b)) - Number(needsLook(a)) || srt(a, b)), "", areaIcon(k, 14))).join("")
    : grp("Needs a look", look.slice().sort(srt), "look") + grp(look.length ? "Other ideas" : "All ideas", list.filter((i) => !needsLook(i)).sort(srt));
  return `<aside class="ideas" aria-label="Ideas"><div class="ih"><b>Ideas</b><span class="num">${n}</span>${look.length ? `<span class="pill y">${look.length} to revisit</span>` : ""}<span class="sp"></span><button type="button" class="btn sml" data-act="group" aria-pressed="${E.group}" data-tip="Group the ideas by area">By area</button><button type="button" class="iconbtn" data-act="drawer" aria-expanded="true" aria-label="Collapse ideas">${XICO}</button></div>
  <p class="isub">Cheap, and not on the board yet. Only you accept one: ${LIVE ? "drag it onto <b>Shaping</b>, open it," : "open it"} or say so in chat.</p>
  <div class="ilist">${body || `<p class="sm pad">No ideas${E.area !== "*" ? " in this area" : " yet"}.</p>`}</div>
  <div class="ifoot"><button type="button" class="btn sml" data-act="new">+ New idea</button><span class="sm">${AGE_LIMIT.idea} days untouched = needs a look</span></div></aside>`;
}

// ---------- mermaid: a tiny local renderer for simple flowcharts ----------
function wrapText(t, n = 20) {
  if (t.length <= n) return [t];
  const m = t.lastIndexOf(" ", n);
  return m < 4 ? [cut(t, n)] : [t.slice(0, m), cut(t.slice(m + 1), n)];
}
function parseNode(tok) {
  const m = String(tok).trim().replace(/;$/, "").match(/^([A-Za-z0-9_]+)\s*(?:\[\s*"?([^\]"]*)"?\s*\]|\{\s*"?([^}"]*)"?\s*\}|\(\s*\(?\s*"?([^)"]*)"?\s*\)?\s*\))?$/);
  if (!m) return null;
  if (m[2] !== undefined) return { id: m[1], txt: m[2].trim(), t: "box" };
  if (m[3] !== undefined) return { id: m[1], txt: m[3].trim(), t: "dec" };
  if (m[4] !== undefined) return { id: m[1], txt: m[4].trim(), t: "pill" };
  return { id: m[1], txt: "", t: "" };
}
function parseMermaid(src) {
  const lines = String(src).split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"));
  const head = (lines.shift() || "").match(/^(?:flowchart|graph)\s+(LR|RL|TD|TB|BT)\s*;?$/i);
  if (!head) return null;
  const dir = head[1].toUpperCase() === "LR" || head[1].toUpperCase() === "RL" ? "LR" : "TD";
  const nodes = new Map();
  const edges = [];
  const addNode = (n) => {
    const cur = nodes.get(n.id);
    if (!cur) nodes.set(n.id, { id: n.id, txt: n.txt || n.id, t: n.t || "box" });
    else if (n.t) Object.assign(cur, { txt: n.txt || cur.txt, t: n.t });
  };
  for (const line of lines) {
    const parts = line.split(/\s*(-->|-\.->|==>|---|-\.-)\s*(?:\|([^|]*)\|)?\s*/);
    if (parts.length === 1) {
      const n = parseNode(parts[0]);
      if (!n) return null;
      addNode(n);
      continue;
    }
    let prev = null;
    for (let i = 0; i < parts.length; i += 3) {
      const n = parseNode(parts[i]);
      if (!n) return null;
      addNode(n);
      if (prev) edges.push({ a: prev, b: n.id, label: (parts[i - 1] || "").trim(), dash: /\./.test(parts[i - 2]) });
      prev = n.id;
    }
  }
  if (!nodes.size || nodes.size > 24) return null;
  // Layers: longest path from the sources (cycles stop after N passes).
  const rank = new Map([...nodes.keys()].map((k) => [k, 0]));
  for (let pass = 0; pass < nodes.size; pass += 1) {
    let changed = false;
    edges.forEach((e) => {
      if (rank.get(e.b) < rank.get(e.a) + 1 && rank.get(e.a) + 1 < nodes.size) {
        rank.set(e.b, rank.get(e.a) + 1);
        changed = true;
      }
    });
    if (!changed) break;
  }
  const layers = [];
  [...nodes.keys()].forEach((k) => (layers[rank.get(k)] ||= []).push(k));
  const maxW = Math.max(...layers.map((l) => (l ? l.length : 0)));
  const pos = {};
  layers.forEach((l, li) => (l || []).forEach((k, i) => {
    const off = i + (maxW - l.length) / 2;
    pos[k] = dir === "LR" ? { c: li, r: off } : { c: off, r: li };
  }));
  return { dir, nodes: [...nodes.values()].map((n) => ({ ...n, ...pos[n.id] })), edges };
}
let uid = 0;
function renderFlow(g) {
  // Column gap fits the widest edge label (about 6px per character at 10.5px), never under 56px.
  const BW = 128, BH = 42, RH = 76;
  const widest = Math.max(0, ...g.edges.map((e) => (e.label ? e.label.length * 6 : 0)));
  const CW = BW + Math.max(56, widest + 16);
  const cols = Math.max(...g.nodes.map((n) => n.c)) + 1;
  const rows = Math.max(...g.nodes.map((n) => n.r)) + 1;
  const WD = cols * CW - (CW - BW) + 16;
  const H = rows * RH - (RH - BH) + 16;
  const m = `mk${(uid += 1)}`;
  const P = {};
  g.nodes.forEach((n) => (P[n.id] = { x: 8 + n.c * CW + BW / 2, y: 8 + n.r * RH + BH / 2, n }));
  let s = `<svg class="mersvg" viewBox="0 0 ${WD} ${H}" style="width:100%;max-width:${WD}px;min-width:${Math.round(WD * 0.92)}px" role="img" aria-label="Diagram"><defs><marker id="${m}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 10 5 0 10z" fill="var(--ink2)"/></marker></defs>`;
  g.edges.forEach((e) => {
    const p = P[e.a], qq = P[e.b];
    if (!p || !qq) return;
    let x1, y1, x2, y2, path;
    const horizontal = g.dir === "LR" ? p.n.c !== qq.n.c : p.n.r === qq.n.r;
    if (horizontal) {
      const d = qq.x >= p.x ? 1 : -1;
      x1 = p.x + (d * BW) / 2; y1 = p.y; x2 = qq.x - (d * BW) / 2; y2 = qq.y;
      const mx = (x1 + x2) / 2;
      path = `M${x1} ${y1} C${mx} ${y1} ${mx} ${y2} ${x2} ${y2}`;
    } else {
      const d = qq.y >= p.y ? 1 : -1;
      x1 = p.x; y1 = p.y + (d * BH) / 2; x2 = qq.x; y2 = qq.y - (d * BH) / 2;
      const my = (y1 + y2) / 2;
      path = `M${x1} ${y1} C${x1} ${my} ${x2} ${my} ${x2} ${y2}`;
    }
    s += `<path d="${path}" fill="none" stroke="var(--ink2)" stroke-width="1.3" ${e.dash ? 'stroke-dasharray="4 3"' : ""} marker-end="url(#${m})"/>`;
    if (e.label) s += `<text x="${(x1 + x2) / 2 + (horizontal ? 0 : 7)}" y="${(y1 + y2) / 2 + (horizontal ? -5 : 3)}" font-size="10.5" text-anchor="${horizontal ? "middle" : "start"}" fill="var(--ink2)" paint-order="stroke" stroke="var(--card)" stroke-width="4">${esc(e.label)}</text>`;
  });
  g.nodes.forEach((n) => {
    const p = P[n.id];
    const x = p.x - BW / 2, y = p.y - BH / 2;
    if (n.t === "dec") s += `<path d="M${p.x} ${y - 4} L${x + BW + 4} ${p.y} L${p.x} ${y + BH + 4} L${x - 4} ${p.y}Z" fill="var(--card)" stroke="var(--line)" stroke-width="1.2"/>`;
    else s += `<rect x="${x}" y="${y}" width="${BW}" height="${BH}" rx="${n.t === "pill" ? 20 : 5}" fill="var(--card)" stroke="var(--line)" stroke-width="1.2"/>`;
    const l = wrapText(n.txt, n.t === "dec" ? 13 : 18);
    l.forEach((t, i) => (s += `<text x="${p.x}" y="${p.y + 4 + (i - (l.length - 1) / 2) * 13}" font-size="12" text-anchor="middle" fill="var(--ink)">${esc(t)}</text>`));
  });
  return `${s}</svg>`;
}
function mermaidBlock(src) {
  let svg = null;
  try {
    const g = parseMermaid(src);
    svg = g ? renderFlow(g) : null;
  } catch {
    svg = null;
  }
  if (!svg) return `<figure><figcaption>Diagram (source)</figcaption><pre class="mersrc">${esc(src)}</pre></figure>`;
  return `<figure>${svg}<details class="dsrc"><summary>Mermaid source</summary><pre>${esc(src)}</pre></details></figure>`;
}

// ---------- the solution shape ----------
function memById(it, ref) {
  const all = (it.memory || []);
  let m = all.find((x) => x.id === ref);
  while (m && m.struck && m.replacedBy) m = all.find((x) => x.id === m.replacedBy) || null;
  return m;
}
// A Markdown link [label](url): the label may carry code; only web, relative and anchor targets become links.
const SAFE_URL = /^(https?:\/\/|\.{0,2}\/|#|[\w.-]+(\/|\.[a-z0-9]+|#|$))/i;
function mdLinks(html) {
  return html.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (all, label, url) => (SAFE_URL.test(url) && !/^[a-z][\w+.-]*:(?!\/\/)/i.test(url) ? `<a href="${url}" target="_blank" rel="noopener noreferrer">${label.replace(/`([^`]+)`/g, "<code>$1</code>")}</a>` : all));
}
function inlineMd(t, it) {
  return mdLinks(esc(t))
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/\^([a-z0-9]{4})(?![a-z0-9])/g, (all, ref) => {
      const m = it ? memById(it, ref) : null;
      if (!m) return `<span class="sref">^${ref}</span>`;
      return `<button type="button" class="sref" data-act="goto-entry" data-v="${esc(m.id)}" data-tip="${esc(`${MNAME[m.type]} · ${cut(m.text, 150)}`)}">${micon(m.type, isDiscarded(m))}^${esc(m.id)}</button>`;
    });
}
// The Design, rendered: headings, lists with ^id chips, Mermaid diagrams (local renderer) and an
// "Out of scope" section set apart.
function shapeMd(text, it) {
  let html = "";
  let list = false;
  let code = null;
  let lang = "";
  let oos = false;
  const close = () => {
    if (list) html += "</ul>";
    list = false;
  };
  const closeOos = () => {
    close();
    if (oos) html += "</div>";
    oos = false;
  };
  const fenceOut = () => (lang === "mermaid" ? `<div class="shdia">${mermaidBlock(code.join("\n"))}</div>` : `<pre>${esc(code.join("\n"))}</pre>`);
  for (const line of String(text || "").replace(/\r\n/g, "\n").split("\n")) {
    const fence = line.trim().match(/^```\s*([a-z]*)/i);
    if (fence) {
      if (code === null) {
        close();
        code = [];
        lang = fence[1].toLowerCase();
      } else {
        html += fenceOut();
        code = null;
      }
      continue;
    }
    if (code !== null) {
      code.push(line);
      continue;
    }
    const h = line.match(/^#{1,4}\s+(.+)$/);
    if (h) {
      closeOos();
      if (/^out of scope\b/i.test(h[1].trim())) {
        oos = true;
        html += `<div class="oos"><h4>${inlineMd(h[1], it)}</h4>`;
      } else html += `<h4>${inlineMd(h[1], it)}</h4>`;
      continue;
    }
    const li = line.match(/^\s*[-*]\s+(.*)$/);
    if (li) {
      if (!list) html += '<ul class="shpts">';
      list = true;
      html += `<li>${inlineMd(li[1], it)}</li>`;
      continue;
    }
    close();
    if (line.trim()) html += `<p>${inlineMd(line, it)}</p>`;
  }
  if (code !== null) html += fenceOut();
  closeOos();
  return html;
}
// "Design outdated · N decisions newer than this Design" with their ^ids, and the prompt.
function designOutdatedLine(it) {
  const st = designState(it);
  if (!st || !st.outdated) return "";
  const chips = (st.since || []).slice(0, 6).map((x) => (x.startsWith("^") ? inlineMd(x, it) : `<span class="sref">${esc(x)}</span>`)).join(" ");
  return `<div class="docflag"><span><b>Design outdated</b> · ${pl(st.changes, "decision")} newer than this Design${chips ? ` <span class="refs">${chips}</span>` : ""}</span><span class="sp"></span>${promptBtn(it, "design-update")}</div>`;
}
function planOutdatedLine(it) {
  if (!planOutdated(it)) return "";
  // While the Design itself is outdated, the Plan waits for it: no prompt to rewrite the Plan yet.
  const wait = designOutdated(it);
  return `<div class="docflag"><span><b>Plan outdated</b> · written for an earlier Design${wait ? " · update it after the Design" : ""}</span><span class="sp"></span>${wait ? "" : promptBtn(it, "plan-update")}</div>`;
}
function designCount(size) {
  const parts = [];
  if (size.warning && size.sections?.length) {
    size.sections.forEach((s) => { if (s.chars > 0 || s.heading !== "(intro)") parts.push(`${s.heading}: ${s.chars}`); });
  }
  parts.push(`Counted ${size.narrative} / ${size.threshold}${size.over ? ` (${size.over} over)` : ""}`);
  parts.push(`${size.mermaid} in diagrams · ${size.outOfScope} out of scope`);
  const advice = size.warning ? " You can still save. Shorten the narrative, move detail to refs/, or split the card if it holds more than one goal." : "";
  return esc(parts.join(" · ") + advice);
}
function designBlock(it, folded) {
  const sh = it.design || { text: "", state: null };
  const idea = it.status === "idea";
  const st = sh.state;
  const foot = `<p class="shfoot">The agent rewrites <code>${esc(sh.file || "design.md")}</code> in place when decisions change it. In chat: <code>kondo shape ${esc(it.id)}</code></p>`;
  const editBtn = `<button type="button" class="btn quiet sml" data-act="shape-edit" data-tip="Edit design.md yourself">${sh.text ? "Edit" : "Write it yourself"}</button>`;
  const hd = folded ? "" : `<div class="shapehd"><h3>Design</h3>${idea ? '<em class="sm">can be short</em>' : ""}<span class="sp"></span>${sh.text ? "" : promptBtn(it, "design-write")}${editBtn}</div>`;
  const editing = E.shapeEdit === it.id;
  const size = sh.size || designSize(sh.text);
  const meter = `<output class="design-count${size.warning ? " long" : ""}" aria-live="polite">${designCount(size)}</output>`;
  const editor = editing ? `<form class="shedit" data-form="shape"><textarea name="text" aria-label="Design">${esc(sh.text)}</textarea>${meter}<div class="actions"><button type="submit" class="btn primary sml">Save Design</button><button type="button" class="btn sml" data-act="shape-cancel">Cancel</button></div><p class="err" id="shape-err"></p></form>` : "";
  if (!sh.text && !editing) {
    return `<section class="shape empty">${hd}<p class="shnone"><b>No Design yet.</b>${idea ? " A first sketch is enough here: what the solution could be." : " The agent writes it from the decisions on this card: the narrative, the points tied to decisions, diagrams and Out of scope."}</p>${folded ? `<div class="line">${promptBtn(it, "design-write")}</div>` : ""}${foot}</section>`;
  }
  const meta = st ? `${st.updated ? `updated ${fmt(st.updated)}` : "date unknown"} · ${st.outdated ? `${pl(st.changes, "decision")} newer than this Design` : "up to date with the decisions"}` : "not stamped yet";
  return `<section class="shape" data-shape>${hd}<p class="shdraft">${idea ? "<b>First sketch</b> · " : ""}${esc(meta)}${folded ? ` ${editBtn}` : ""}</p>
  ${designOutdatedLine(it)}
  ${editing ? editor : `${size.warning ? meter : ""}<div class="shmd">${shapeMd(sh.text, it)}</div>`}
  ${foot}</section>`;
}

// ---------- memory ----------
const micon = (t, x) => `<svg class="mi" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${x ? XDICO : MICO[t] || MICO.info}</svg>`;
const byDate = (a, b) => String(b.date || "").localeCompare(String(a.date || ""));
const whoOf = (m) => (m.by === "user" ? `you · ${m.via === "chat" ? "in chat" : m.via || "board"}` : m.by === "agent" ? `agent · ${m.via || "cli"}` : "note");
function memRow(m, owner, mode = "card") {
  const o = owner ? BY[owner] : null;
  const disc = isDiscarded(m);
  const editable = mode !== "context" && !m.struck && m.id;
  const confirm = editable && o && m.type === "discussion" && m.by === "agent";
  const decision = m.question ? `${m.question} → ${m.text}` : m.text;
  const text = disc ? `<s>${esc(decision.replace(/^✕\s*/, ""))}</s> <span class="xd">✕ discarded</span>` : esc(decision);
  const quote = m.quote ? `<details class="mm"><summary>User quote</summary><p>${esc(m.quote)}</p></details>` : "";
  const meta = [whoOf(m), m.date ? fmt(m.date) : "date unknown"].filter(Boolean).join(" · ");
  const opener = mode === "page" && o;
  return `<li data-entry="${esc(m.id || "")}" class="t-${m.type} ${disc ? "disc" : ""} ${m.struck ? "old" : ""} rel"><span class="mt" data-tip="${MNAME[m.type] || m.type}${disc ? " · discarded option" : ""}${confirm ? " · captured by an agent: not a decision until you confirm" : ""}">${micon(m.type, disc)}</span><div>
  <p class="mx">${opener ? `<button type="button" class="mopen tx" data-open="${esc(o.id)}" data-entry-go="${esc(m.id || "")}">${text}</button>` : `<span class="tx">${text}</span>`}${m.struck && m.replacedBy ? ` <span class="rep">→ ^${esc(m.replacedBy)}</span>` : ""} <span class="mmeta">(${esc(meta)})</span>${mode !== "context" && (m.id || (editable && o)) ? `<span class="mtail">${m.id ? `<span class="mid">^${esc(m.id)}</span>` : ""}${editable && o ? `<button type="button" class="rp" data-act="replace" data-id="${esc(o.id)}" data-v="${esc(m.id)}">Replace…</button>` : ""}</span>` : ""}</p>
  ${m.why ? `<p class="mm">Why: ${esc(m.why)}</p>` : ""}
  ${quote}
  ${mode === "context" && m.card ? `<p class="mm">${esc(m.rel || "")} · <button type="button" data-open="${esc(m.card)}">${esc(m.title || m.card)}</button>${m.id ? ` · <span class="mono">^${esc(m.id)}</span>` : ""}</p>` : ""}
  ${confirm ? `<div class="trail"><button type="button" class="cf" data-act="confirm-decision" data-id="${esc(o.id)}" data-v="${esc(m.id)}">Confirm as decision</button><span class="mmeta">captured by an agent · not a decision until you confirm</span></div>` : ""}
  ${mode === "inbox" && m.id && !m.struck ? `<div class="trail inboxrow"><select data-file-target="${esc(m.id)}" aria-label="Card to file in"><option value="">File in a card…</option>${cardOptions("")}</select><button type="button" class="btn sml" data-act="file" data-v="${esc(m.id)}">File</button></div>` : ""}</div></li>`;
}
function memorySection(it) {
  const all = it.memory || [];
  const cur = all.filter((m) => !m.struck);
  const ctx = linkedContext(it);
  const chips = cur.length >= 5;
  const f = chips ? E.mem : "";
  const list = cur.filter((m) => !f || m.type === f).sort((a, b) => (a.type === "decision" ? 0 : 1) - (b.type === "decision" ? 0 : 1) || byDate(a, b));
  const limit = E.memAll || f ? Infinity : 6;
  const shown = list.slice(0, limit);
  // A replaced entry follows the entry that replaced it, struck.
  const withOld = shown.flatMap((m) => [m, ...all.filter((x) => x.struck && x.replacedBy === m.id)]);
  const ctxRows = ctx.filter((c) => !f || c.type === f).map((c) => ({ ...c, by: "", via: "", struck: false, type: c.type === "summary" ? "info" : c.type }));
  const chip = (key, name, n) => `<button type="button" class="${key === f ? "on" : ""}" data-act="memf" data-v="${key}" aria-pressed="${key === f}">${name} ${n}</button>`;
  return `<section class="mem" id="memsec"><div class="memhead"><h3>Memory <span>${cur.length}</span></h3><div class="tools"><button type="button" class="btn sml" data-act="capture" data-id="${esc(it.id)}">+ Capture</button></div></div>
  <p class="mhint">Only you create decisions. What an agent captures stays a Discussion until you confirm it.</p>
  ${chips ? `<div class="mchips">${chip("", "All", cur.length)}${MTYPES.map((t) => {
    const n = cur.filter((m) => m.type === t).length;
    return n ? chip(t, MNAME[t], n) : "";
  }).join("")}</div>` : ""}
  ${withOld.length ? `<ul class="mlist">${withOld.map((m) => memRow(m, it.id)).join("")}</ul>` : '<p class="sm">No entries on this card yet.</p>'}
  ${list.length > shown.length ? `<button type="button" class="srcbtn" data-act="memall">Show ${list.length - shown.length} more</button>` : ""}
  ${ctxRows.length ? `<h4 class="msub">Other cards · context only (${ctxRows.length})</h4><p class="sm">From merges and confirmed links. Check that each still applies here.</p><ul class="mlist">${ctxRows.map((m) => memRow(m, null, "context")).join("")}</ul>` : ""}</section>`;
}
function cardOptions(selected) {
  return ITEMS().slice().sort((a, b) => a.title.localeCompare(b.title)).map((i) => `<option value="${esc(i.id)}" ${i.id === selected ? "selected" : ""}>${esc(cut(i.title, 60))} · ${SNAME[i.status]}</option>`).join("");
}

// ---------- card detail ----------
function stateLine(it) {
  const s = it.status;
  const d = days(it);
  const dd = d === null ? "date unknown" : pl(d, "day");
  const nq = (it.questions || []).length;
  if (it.hold) return [`On hold · ${SNAME[s]} · ${dd}`, true];
  if (s === "idea") return needsLook(it) ? [`Needs a look · untouched for ${dd}`, true] : [`Idea · not accepted yet · last touched ${ago(it.updated_at)}`, false];
  if (s === "shaping") return nq ? [`Waiting for your answer on ${pl(nq, "question")} · ${dd}`, level(it) === 2] : [`Nothing waits on you · shaping for ${dd}`, false];
  if (s === "ready") {
    const all = startBlockers(it);
    const bl = all.filter((b) => !badgeSays(it, b)); // the alert strip below names an outdated or missing Plan
    return all.length ? [bl.length ? `Not buildable yet · ${bl[0]}` : "Not buildable yet", true] : [`Ready to build · #${queuePos(it)} in the queue · ${dd}`, false];
  }
  if (s === "building") {
    if (designChanged(it)) return ["The Design changed under this work · your choice below", true];
    if (it.blocked) return [`Blocked: ${cut(it.blocked, 90)}`, true];
    if (nq) return [`Blocked on ${pl(nq, "question")} for you · ${dd}`, true];
    const c = taskCount(it);
    const t = testCount(it);
    if (it.inRework) {
      const prior = it.priorDelivery || { done: 0, total: 0 };
      const adj = PT() ? `${c.closed}/${c.total} ajustes` : `${c.closed}/${c.total} adjustments`;
      const prev = prior.total ? (PT() ? ` · Entrega anterior · ${prior.done}/${prior.total} tarefas` : ` · Prior delivery · ${prior.done}/${prior.total} tasks`) : "";
      return [`Building · Rework ${it.rework} · ${adj}${prev} · ${dd}`, false];
    }
    return [`Building · ${c.closed} of ${c.total} tasks · ${t.passed} of ${t.total} tests · ${dd}`, false];
  }
  if (s === "review" && it.delivery === "checkout" && !it.checkoutChanged) return ["Local delivery · Awaiting validation", false];
  if (s === "review" && it.checkoutChanged) return ["Checkout changed · send back for verification", true];
  if (s === "review") return [`Waiting for your review · ${dd}`, level(it) === 2];
  if (s === "done") return [`Done · closed ${fmt(enteredOn(it, "done")) || "date unknown"}`, false];
  return [it.mergedInto ? `Archived · merged into ${BY[it.mergedInto] ? BY[it.mergedInto].title : it.mergedInto}` : `Archived${enteredOn(it, "archived") ? ` · ${fmt(enteredOn(it, "archived"))}` : ""}`, false];
}
// The one primary action of each state. A blocked button points to the exit checklist that names what is
// missing. Every other action lives in the Actions menu.
const EXIT_NAME = { shaping: "Ready when", ready: "Start when", building: "Review when" };
function primary(it) {
  const s = it.status;
  const B = (a, label, blockers = []) => `${blockers.length ? `<span data-tip="${esc(`Not yet: ${blockers.join(" · ")}${EXIT_NAME[s] ? `\nSee “${EXIT_NAME[s]}” below.` : ""}`)}">` : "<span>"}<button type="button" class="btn primary big" data-act="${a}" ${blockers.length && LIVE ? "disabled" : ""}>${label}</button></span>`;
  if (it.hold) return B("release", "Resume");
  if (s === "idea") return B("accept", "Accept to shaping");
  if (s === "shaping") return B("ready", "Move to Ready", readyBlockers(it));
  if (s === "ready") return B("start", "Start building", startBlockers(it));
  // Open tasks can be skipped in the delivery dialog; missing evidence and outdated documents cannot.
  if (s === "building" && dodOf(it) && !designChanged(it)) {
    const dp = dodPrimary(it, dodOf(it));
    if (dp) return dp;
  }
  if (s === "building") return B("deliver", "Move to review", designChanged(it) ? ["the Design changed: choose above"] : reviewBlockers(it).filter((b) => !/still open/.test(b)));
  if (s === "review") return it.checkoutChanged ? B("sendback-open", "Send back…") : '<span class="pacts"><button type="button" class="btn big" data-act="sendback-open">Send back…</button><button type="button" class="btn primary big" data-act="approve">Approve</button></span>';
  return "<span></span>";
}
// Every secondary action, in the same place for every state, only with what applies to the card now.
function actionsMenu(it) {
  const s = it.status;
  const items = [];
  const B = (act, label, v = "", danger = false) => items.push(`<button type="button" role="menuitem" class="${danger ? "danger" : ""}" data-act="${act}"${v ? ` data-v="${v}"` : ""}>${label}</button>`);
  const d = s === "building" && !designChanged(it) && !it.hold ? dodOf(it) : null;
  if (d && Array.isArray(d.actions) && d.actions.length > 1) {
    d.actions.slice(1).forEach((a, k) => {
      const j = k + 1;
      const inc = isIncompleteAct(a);
      const act = inc ? "deliver-incomplete" : !a.api && /move to review/i.test(a.label || "") ? "deliver" : "dod-act";
      items.push(`<button type="button" role="menuitem" data-act="${act}"${act === "dod-act" ? ` data-i="${j}"` : ""} data-tip="${esc(`In chat: ${a.cmd || ""}`)}">${esc(a.label)}</button>`);
    });
  }
  if (s === "ready" && queuePos(it) > 1) B("rank-up", "Move up in the queue");
  if (active(it) && !it.hold) B("hold", "Put on hold…");
  if (["idea", "shaping", "building", "review"].includes(s)) B("ask-open", "Add an open question…");
  if (s !== "archived") B("link-open", "Link to another card…");
  if (["idea", "shaping"].includes(s)) B("merge-open", "Merge into…");
  B("area-open", "Change area…");
  const back = { shaping: "idea", ready: "shaping", building: "ready", done: "building" }[s];
  if (back) B("back", { idea: "Back to idea…", shaping: "Back to shaping…", ready: "Back to ready…", building: "Reopen to building…" }[back], back);
  if (["idea", "shaping", "ready", "building"].includes(s)) B("discard", s === "idea" ? "Discard…" : "Archive…", "", true);
  if (s === "archived" && !it.mergedInto) B("reopen", "Reopen as idea");
  return `<details class="actmenu"><summary class="btn sml" aria-haspopup="menu">Actions<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></summary><div class="menu" role="menu" aria-label="Card actions">${items.join("")}</div></details>`;
}
function rail(it) {
  const s = it.status;
  const idx = STAGES.indexOf(s);
  return `<ol class="rail2 ${s === "archived" ? "arch" : ""}" aria-label="Stages">${STAGES.map((e, i) => {
    const been = Boolean(enteredOn(it, e)) || (e === "idea" && it.created_at);
    const cls = s === "archived" ? (been ? "past" : "") : i < idx ? "past" : i === idx ? "here" : "";
    const when = e === s ? enteredOn(it, e) || it.age?.since || "" : enteredOn(it, e) || (e === "idea" ? it.created_at : "");
    return `<li class="${cls}" style="--stage:${SCOLOR[e]}" ${cls === "here" ? 'aria-current="step"' : ""}><b>${SNAME[e]}</b><small>${cls === "here" ? (when ? `since ${fmt(when)}` : "since ?") : cls === "past" ? fmt(when) || "–" : ""}</small></li>`;
  }).join("")}${s === "archived" ? `<li class="here" style="--stage:${SCOLOR.archived}"><b>Archived</b><small>${fmt(enteredOn(it, "archived"))}</small></li>` : ""}</ol>`;
}
const H3 = (t, n, em) => `<h3>${t}${n !== undefined && n !== "" ? ` <span>${n}</span>` : ""}${em ? ` <em>${em}</em>` : ""}</h3>`;
const cchip = (o, pre = "") => `<button type="button" class="cchip" data-open="${esc(o.id)}">${ico(o, 18)}<span>${pre}${esc(cut(o.title, 40))}</span><small>${SNAME[o.status]}</small></button>`;
const apline = (label, t) => (t ? `<p class="apline"><b>${esc(label)}</b><span>${t.by === "user" ? (t.via === "chat" ? `by you · in chat${t.quote ? `: “${esc(t.quote)}”` : ""}` : "by you · board") : t.by === "agent" ? "by an agent · cli" : "author not recorded (v0.2 log)"}</span><span class="meta">${fmt(t.date)}</span></p>` : "");
function qCards(it) {
  const qs = it.questions || [];
  return qs.map((qq, i) => `<div class="qc" data-q="${i}"><span class="qn">Question ${i + 1} of ${qs.length}</span><p>${esc(qq.text)}</p>
    ${qq.options && qq.options.length ? `<div class="opts" role="group" aria-label="Suggested answers"><span class="sgl" data-tip="Suggested by the agent when it asked (kondo ask --option). One click records the answer as your decision.">suggested</span>${qq.options.map((v) => `<button type="button" class="opt" data-act="answer" data-i="${i}" data-v="${esc(v)}">${esc(v)}</button>`).join("")}</div>` : ""}
    <div class="ans"><input type="text" data-ans="${i}" placeholder="${qq.options && qq.options.length ? "Or write your own answer…" : "Your answer becomes a decision…"}" aria-label="Answer"><button type="button" class="btn" data-act="answer" data-i="${i}">Answer</button></div></div>`).join("");
}
const DOCICO = (dash) => `<svg class="docico" width="36" height="44" viewBox="0 0 34 40" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true"><path class="pg" d="M4 2h18l8 8v28H4z" ${dash ? 'stroke-dasharray="4 3"' : ""}/>${dash ? "" : '<path d="M22 2v8h8M9 17h16M9 23h16M9 29h10"/>'}</svg>`;
// The Plan is linked, not rendered: its path and the Goal in one line. Tasks and Tests follow it.
function planLink(it) {
  const pf = (it.plan && it.plan.file) || `.kondo/cards/${it.id}/plan.md`;
  if (!hasPlan(it)) return `<div class="doc missing">${DOCICO(1)}<div><b>No Plan yet</b><p class="sm">The agent writes <code>${esc(pf)}</code> from the Design: Goal, Approach, Tasks and Tests. ${designOutdated(it) ? "It comes after the Design is updated." : `In chat: <code>${esc(CMD.plan(it.id))}</code>`}</p></div>${designOutdated(it) ? "" : promptBtn(it, "plan-write")}</div>`;
  const pd = it.plan;
  return `<div class="doc">${DOCICO(0)}<div><div class="path">${esc(pd.file)}</div>${pd.goal ? `<p class="goal"><b>Goal</b> ${esc(cut(pd.goal, 200))}</p>` : '<p class="sm">No Goal yet: the Plan needs one.</p>'}</div><div class="docact"><button type="button" class="btn quiet sml" data-copy="${esc(pd.file)}" data-copy-msg="Path copied">Copy path</button>${pd.key && model.docs && model.docs[pd.key] ? '<button type="button" class="btn quiet sml" data-act="plan-view">Raw</button>' : ""}</div></div>`;
}
const planSection = (it) => `<section class="planblk">${H3("Plan")}${planLink(it)}${planOutdatedLine(it)}</section>`;
const TSTATE = { todo: "to do", doing: "doing", done: "done", skipped: "skipped" };
const BAR_NAME = { done: "done", skipped: "skipped", doing: "doing", todo: "to do", warn: "ticked without evidence" };
const BAR_LEGEND = "Green = done or passed · blue = doing · grey = skipped · amber = ticked without evidence · empty = to do";
function bar(parts, label) {
  const total = parts.reduce((n, p) => n + p.n, 0);
  if (!total) return "";
  const legend = parts.filter((p) => p.n).map((p) => `${BAR_NAME[p.c] || p.c}: ${p.n}`).join(" · ");
  return `<div class="pbar" role="img" aria-label="${esc(label)}" data-tip="${esc(`${legend}\n${BAR_LEGEND}`)}">${parts.filter((p) => p.n).map((p) => `<i class="${p.c}" style="flex:${p.n}"></i>`).join("")}</div>`;
}
// A read-only task row (Ready, the Build report, previous rounds): a dot, the text, the skip reason.
const taskRow = (t) => `<li class="t-${t.state}"><span class="tdot ${t.state}" aria-hidden="true"></span><span class="tx">${t.state === "skipped" ? `<s>${esc(t.text)}</s> <span class="sm">skipped: ${esc(t.why || "no reason")}</span>` : esc(t.text)}</span></li>`;
// Ready shows the tasks as planned (no state pill: they are all to do); Building ticks them.
function tasksBlock(it, { editable = false } = {}) {
  const list = tasksOf(it);
  const c = taskCount(it);
  const meta = list.length ? `${c.closed} of ${c.total} closed${c.doing ? ` · ${c.doing} doing` : ""}` : "";
  const rows = list.map((t, i) => {
    if (!editable) return taskRow(t);
    const cb = t.state !== "skipped" ? `<input type="checkbox" data-step="${i + 1}" ${t.state === "done" ? "checked" : ""} aria-label="Task done">` : '<span class="tdot skipped" aria-hidden="true"></span>';
    const tx = t.state === "skipped" ? `<s>${esc(t.text)}</s> <span class="sm">skipped: ${esc(t.why || "no reason")}</span>` : esc(t.text);
    return `<li class="t-${t.state}">${cb}<span class="tx">${tx}</span>${t.state === "doing" || t.state === "skipped" ? `<span class="tpill ${t.state}">${TSTATE[t.state]}</span>` : "<span></span>"}</li>`;
  }).join("");
  const done = list.filter((t) => t.state === "done").length;
  const skip = list.filter((t) => t.state === "skipped").length;
  return `<section class="pl-tasks">${H3("Tasks", list.length ? (editable ? `${c.closed}/${c.total}` : list.length) : "", editable && meta && c.closed === c.total ? "all closed" : "")}
  ${editable ? bar([{ n: done, c: "done" }, { n: skip, c: "skipped" }, { n: c.doing, c: "doing" }, { n: c.total - c.closed - c.doing, c: "todo" }], `${meta}`) : ""}
  ${list.length ? `<ul class="tasks">${rows}</ul>` : '<p class="sm">No tasks in the Plan.</p>'}
  ${editable ? '<form class="addnote" data-form="add-step"><input type="text" name="add" placeholder="Add a task" aria-label="Add a task"><button type="submit" class="btn">Add</button></form>' : ""}</section>`;
}
// The Plan's tests with their state; a passed test opens to its evidence.
function testRows(it) {
  return testsOf(it).map((t, i) => {
    const ev = t.evidence ? `${t.evidence.command} → ${t.evidence.result}` : "";
    const body = t.state === "passed"
      ? `<details class="ev"><summary><span class="tx">${esc(t.text)}</span></summary><p class="evline"><span class="lbl">evidence</span><code>${esc(ev)}</code></p></details>`
      : `<span class="tx">${esc(t.text)}</span>${t.state === "unproven" ? '<span class="sm warnx">ticked without evidence: it does not count</span>' : ""}${t.state === "stale" ? `<span class="sm warnx">stale from round ${esc(String(t.stale?.round || "?"))}: renew or keep with why</span>` : ""}${t.state === "kept" && t.kept ? `<span class="sm">kept (round ${esc(String(t.kept.round))}): ${esc(t.kept.why)}</span>` : ""}`;
    const pill = t.state === "passed" || t.state === "kept" ? "done" : t.state === "unproven" || t.state === "stale" ? "warn" : "todo";
    return `<li class="s-${t.state}" ${ev ? `data-tip="${esc(`Evidence: ${ev}`)}"` : ""}><span class="tn">${i + 1}</span><div>${body}</div><span class="tpill ${pill}">${t.state}</span></li>`;
  }).join("");
}
const missingEvidence = (it) => testsOf(it).filter((t) => t.state !== "passed" && t.state !== "kept").length;
function plannedTests(it) {
  const list = testsOf(it);
  return `<section class="pl-tests">${H3("Tests", list.length || "", list.length ? "run with evidence before Review" : "")}${list.length ? `<ol class="ptests">${list.map((t) => `<li>${esc(t.text)}</li>`).join("")}</ol>` : '<p class="sm">No tests in the Plan yet. Building needs at least one.</p>'}</section>`;
}
function previousRoundsBlock(it) {
  const rounds = (it.plan && it.plan.previousRounds) || [];
  if (!rounds.length) return "";
  const inner = rounds.map((r) => `<details class="prevr"><summary>Delivery ${esc(String(r.round))} · ${esc(String(r.progress.done))}/${esc(String(r.progress.total))} tasks</summary><ul class="tasks">${(r.tasks || []).map(taskRow).join("")}</ul></details>`).join("");
  return `<section class="pl-prev">${H3("Previous rounds")}${inner}</section>`;
}

// ---------- exit checklist: one component for Ready when, Start when and Review when ----------
// Each row: ok, label, a hint when it is missing, and optional content inside the row (the tests).
function exitList(title, checks, note = "") {
  const miss = checks.filter((c) => !c.ok).length;
  return `<section class="exit" aria-label="${esc(title)}"><div class="exhd"><h3>${title}</h3><span class="${miss ? "" : "okc"}">${miss ? `${miss} missing` : "all set"}</span></div><ul class="readywhen">${checks.map((c) => `<li class="${c.ok ? "ok" : ""}"><i aria-hidden="true">${c.ok ? "✓" : ""}</i><div class="exrow"><span>${c.label}${!c.ok && c.hint ? ` <span class="sm">· ${c.hint}</span>` : ""}</span>${c.more || ""}</div></li>`).join("")}</ul>${note ? `<p class="sm exnote">${note}</p>` : ""}</section>`;
}
function readyChecks(it) {
  const nq = (it.questions || []).length;
  const d = designState(it);
  return [
    { ok: !nq, label: "No open questions", hint: nq ? `${nq} left` : "" },
    { ok: Boolean(d) && !d.outdated, label: "Design up to date", hint: !d ? "no Design yet" : d.outdated ? `${pl(d.changes, "decision")} since` : "" },
    { ok: hasPlan(it) && it.plan.written, label: "Plan written with a Goal and a task", hint: !hasPlan(it) ? (!d || d.outdated ? `after the Design: <code>${esc(CMD.shape(it.id))}</code> first` : `in chat: <code>${esc(CMD.plan(it.id))}</code>`) : "Goal or task missing" },
    { ok: hasPlan(it) && !planOutdated(it), label: "Plan up to date with the Design", hint: hasPlan(it) ? "older than the Design" : "" },
  ];
}
function startChecks(it) {
  return [
    { ok: hasPlan(it) && !planOutdated(it), label: "Plan up to date", hint: hasPlan(it) ? "older than the Design" : "no Plan" },
    { ok: tasksOf(it).length > 0, label: "At least one task", hint: "" },
    { ok: testsOf(it).length > 0, label: "At least one test", hint: "" },
  ];
}
// Review when (2.0): the tasks, the Plan's tests with evidence, and the documents. The Definition of done
// (Project rules, Library reuse, persona journey) comes in 2.2.
function reviewChecks(it) {
  const c = taskCount(it);
  const t = testCount(it);
  const miss = missingEvidence(it);
  const tests = testsOf(it).length ? `<div class="exin"><ul class="tests">${testRows(it)}</ul>${miss ? `<div class="line">${promptBtn(it, "evidence")}</div>` : ""}</div>` : "";
  return [
    { ok: c.total > 0 && c.closed === c.total, label: `Tasks closed <span class="exm">${c.closed} of ${c.total}</span>`, hint: c.total ? `${c.total - c.closed} still open, in the list above` : it.inRework ? "add a task for this rework round" : "no tasks in the Plan" },
    { ok: t.total > 0 && t.passed === t.total, label: `Plan tests with evidence <span class="exm">${t.passed} of ${t.total}</span>`, hint: t.total ? `${pl(miss, "test")} without evidence` : "no test in the Plan", more: tests },
    designChanged(it) ? { ok: false, label: "Design and Plan up to date", hint: "the Design changed during the work: your choice above" } : { ok: !designOutdated(it) && !planOutdated(it), label: "Design and Plan up to date", hint: designOutdated(it) ? "the Design is outdated" : "the Plan is older than the Design" },
  ];
}
function deliveryRefs(it, none) {
  const ref = it.delivery && it.delivery !== "none" ? it.delivery : "";
  const ci = '<svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="8" cy="8" r="3"/><path d="M1 8h4M11 8h4"/></svg>';
  if (ref === "checkout") return `<p class="sm">${it.checkoutChanged ? "Local checkout changed since delivery." : "Local checkout · delivered without a commit."}</p>`;
  if (ref) return `<div class="refs"><span class="ref">${ci}${esc(ref)}</span></div>`;
  if (it.delivery === "none") return '<p class="sm">Delivered without a ref (the reason is in the History).</p>';
  return `<p class="sm">${none}</p>`;
}
function verifiedOf(it) {
  const t = lastInto(it, "review");
  const out = [];
  if (t && t.note) out.push(t.note);
  const since = t ? t.date : "";
  liveMem(it).filter((m) => m.section === "notes" && (!since || (m.date && m.date >= since))).slice(-3).forEach((m) => out.push(m.text));
  return out;
}

// ---------- the card's body: what waits for you, the stage's work, the exit checklist ----------
// 1. What waits for you: hold and rework notes, questions, the block, "Sent back", alerts and checks.
function waitsOnYou(it) {
  const nq = (it.questions || []).length;
  const back = lastInto(it, "building");
  const strips = (it.issues || []).filter((i) => !["stale_review", "stale_idea", "stale_building", "design_long", "checkout_changed", "design_outdated", "plan_outdated", "ready_without_plan"].includes(i.code));
  const qTitle = it.status === "review" ? "Decide before approving" : it.status === "idea" ? "Open questions" : "Waiting on you";
  return `${workNotices(it)}${nq ? `<section id="qsec">${H3(qTitle, nq)}<div class="qs">${qCards(it)}</div>${it.status === "idea" ? `<p class="sm" style="margin-top:8px">${nq === 1 ? "It travels" : "They travel"} with the card into Shaping.</p>` : ""}</section>` : ""}
  ${it.blocked && it.status === "building" ? `<div class="banner"><span><b>Blocked:</b> ${esc(it.blocked)}</span></div>` : ""}
  ${it.status === "building" && back && back.note && ["review", "done"].includes(back.from) ? `<div class="banner note"><span><b>Sent back:</b> ${esc(back.note)}</span></div>` : ""}
  ${alertStrip(it)}${strips.length ? `<div class="banner note"><span><b>Check:</b> ${strips.map((i) => esc(checkText(i, it))).join(" · ")}</span></div>` : ""}${choiceBlock(it)}`;
}
function similarBlock(it) {
  const sim = (it.similar || []).filter((x) => BY[x.id]);
  return `<section>${H3("Similar cards", sim.length || "")}${sim.length ? `<div class="cchips">${sim.map((x) => cchip(BY[x.id])).join("")}</div><p class="sm" style="margin-top:8px">${esc(sim[0].rule)} Merge it from Actions, or accept it as a card of its own.</p>` : '<p class="sm">Nothing similar found. This idea stands on its own.</p>'}</section>`;
}
// Building: the task in progress, or the first open one. The direction changes in chat, not here.
function nowSection(it) {
  const task = nextTask(it);
  const doing = tasksOf(it).some((x) => x.state === "doing");
  const what = task || it.next || roundHint(it);
  const why = task ? (doing ? "The task in progress, from the Plan." : "The first open task in the Plan.") : it.next ? "The next step the agent recorded." : "";
  return `<section class="lead">${H3("Now")}<p class="big">${esc(what)}</p><p class="sm" style="margin-top:8px">${why ? `${why} ` : ""}To change what comes next, say it in chat.</p></section>`;
}
// Review: what was delivered, in one block. Rows that need a look open by themselves.
function buildReport(it) {
  const ref = it.delivery && it.delivery !== "none" ? it.delivery : "";
  const head = ref === "checkout" ? `Delivered as the local checkout${it.checkoutChanged ? " · changed since" : ", without a commit"}` : ref ? `Delivered as <code>${esc(ref)}</code>` : it.delivery === "none" ? "Delivered without a ref (the reason is in the History)" : "No delivery ref recorded";
  const c = taskCount(it);
  const t = testCount(it);
  const skip = tasksOf(it).filter((x) => x.state === "skipped").length;
  const notes = verifiedOf(it);
  const miss = missingEvidence(it);
  const row = (ok, title, meta, body, open) => `<details class="rrow" ${open ? "open" : ""}><summary><span class="rst ${ok === "note" ? "note" : ok ? "ok" : "wait"}" aria-hidden="true">${ok === "note" ? "i" : ok ? "✓" : "!"}</span><b>${title}</b><span class="sm">${meta}</span></summary><div class="in">${body}</div></details>`;
  const tasksOk = c.closed === c.total;
  const testsOk = t.total > 0 && t.passed === t.total;
  const pf = (it.plan && it.plan.file) || "";
  const d = dodOf(it);
  const x = d ? dodReport(it, d, row) : null;
  return `<section class="report" aria-label="Build report"><div class="rhd"><div><b>Build report</b><div class="sm">${head}${d && d.round ? ` · round ${esc(String(d.round))}` : ""}${it.rework ? ` · rework #${esc(it.rework)}` : ""}</div></div>${x ? `<span class="sp"></span>${x.chip}` : ""}</div>
  ${x ? x.banner + x.tryIt : ""}
  ${row(tasksOk, "What was done", c.total ? `${c.closed - skip} done${skip ? ` · ${skip} skipped` : ""}${tasksOk ? "" : ` · ${c.total - c.closed} open`}` : "no tasks in the Plan", tasksOf(it).length ? `<ul class="tasks">${tasksOf(it).map(taskRow).join("")}</ul>` : '<p class="sm">No tasks in the Plan.</p>', !tasksOk)}
  ${row(testsOk, "Automated checks from the Plan", t.total ? `${t.passed} of ${t.total} with evidence · run by the agent` : "no tests in the Plan", t.total ? `<ul class="tests">${testRows(it)}</ul>${miss ? `<div class="line">${promptBtn(it, "evidence")}</div>` : ""}` : '<p class="sm">No tests in the Plan.</p>', !testsOk)}
  ${x ? x.rows : ""}
  ${row("note", "Agent notes", notes.length ? pl(notes.length, "note") : "none", notes.length ? `<ul class="plain">${notes.map((v) => `<li>${esc(cut(v, 240))}</li>`).join("")}</ul>` : '<p class="sm">No verification note. The rule asks for one on delivery.</p>', !x)}
  ${pf || (x && x.report) ? `<p class="rfoot sm">${x && x.report ? `Full report: <code>.kondo/${esc(x.report)}</code>${pf ? " · " : ""}` : ""}${pf ? `Plan: <code>${esc(pf)}</code>` : ""}${pf && it.plan.key && model.docs && model.docs[it.plan.key] ? ' <button type="button" class="btn quiet sml" data-act="plan-view">Raw</button>' : ""}</p>` : ""}</section>`;
}
// 2. The stage's own work and 3. its exit checklist.
function stageWork(it) {
  const s = it.status;
  if (s === "idea") return `${similarBlock(it)}${designBlock(it)}`;
  if (s === "shaping") {
    const note = hasPlan(it) ? "" : designOutdated(it) || !designState(it) ? "The agent writes the Plan once the Design is up to date." : `The agent writes the Plan as part of taking the card to Ready. ${promptBtn(it, "plan-write")}`;
    return `${designBlock(it)}${hasPlan(it) ? planSection(it) : ""}${exitList("Ready when", readyChecks(it), note)}`;
  }
  if (s === "ready") return `${planSection(it)}${hasPlan(it) ? `${tasksBlock(it)}${plannedTests(it)}` : ""}${exitList("Start when", startChecks(it))}`;
  if (s === "building") return `${nowSection(it)}${planSection(it)}${hasPlan(it) ? `${previousRoundsBlock(it)}${tasksBlock(it, { editable: true })}` : ""}${dodOf(it) ? dodList(it) : exitList("Review when", reviewChecks(it))}`;
  if (s === "review") return `${buildReport(it)}${previousRoundsBlock(it)}`;
  const inn = (it.mergedFrom || []).map((id) => BY[id]).filter(Boolean);
  const fo = linksOf(it).filter((x) => x.role === "followed by" && !x.pending).map((x) => BY[x.id]);
  const close = lastInto(it, s);
  if (s === "done") {
    return `<section class="lead">${H3("Outcome")}<p class="big">${esc(close && close.note ? cut(close.note, 240) : "Delivered and approved.")}</p></section>
    <section>${H3("Approval")}${close && close.by ? apline("✓ Approved", close) : '<p class="apline warn"><b>No approval record</b><span>This card reached Done without your recorded ok. Health flags it.</span></p>'}</section>
    <section class="cols2"><div>${H3("Merged in on the way", inn.length || "")}${inn.length ? `<div class="cchips">${inn.map((o) => cchip(o)).join("")}</div>` : '<p class="sm">No other card was merged into this one.</p>'}</div><div>${H3("What follows it", fo.length || "")}${fo.length ? `<div class="cchips">${fo.map((o) => cchip(o, "↳ ")).join("")}</div>` : '<p class="sm">Nothing yet. New content on this subject becomes a new card that follows it.</p>'}</div></section>
    <section>${H3("Delivery")}${deliveryRefs(it, "No delivery ref recorded for this card.")}</section>`;
  }
  const into = it.mergedInto && BY[it.mergedInto];
  return `<section class="lead">${H3("Outcome")}<p class="big">${esc(into ? `Its content was merged into “${into.title}”.` : close && close.note ? close.note : "Archived with no reason recorded.")}</p></section>
  <section>${H3("Where it went", into ? 1 : "")}${into ? `<div class="cchips">${cchip(into, "→ ")}</div>` : '<p class="sm">It did not become part of another card: it was closed.</p>'}</section>
  ${inn.length ? `<section>${H3("Merged in", inn.length)}<div class="cchips">${inn.map((o) => cchip(o)).join("")}</div></section>` : ""}
  <section>${H3("Delivery")}${deliveryRefs(it, "Nothing was delivered from this card.")}</section>`;
}
function historyEvents(it) {
  const ev = [];
  (it.log || []).forEach((l) => {
    const m = String(l).match(/^(\d{4}-\d{2}-\d{2}):\s*(.*)$/);
    const t = m ? m[2] : String(l);
    const st = t.match(/^([a-z-]+) -> ([a-z-]+)(.*)$/);
    ev.push({ d: m ? m[1] : "", t: st && SNAME[st[2]] ? `Stage · ${SNAME[st[1]] || st[1]} → ${SNAME[st[2]]}${st[3].replace(/\s+by=\S+\s+via=\S+/, "").replace(/^\s*—\s*/, " · ")}` : t, dec: /-> done/.test(t) });
  });
  (it.memory || []).forEach((m) => ev.push({ d: m.date, t: `${MNAME[m.type] || m.type}${m.struck ? " (replaced)" : ""} · ${m.text}`, dec: m.type === "decision" }));
  linksOf(it).forEach((l) => ev.push({ d: "", t: `Link · ${l.role}${l.pending ? " · pending your confirmation" : ""} ·`, o: l.id }));
  (it.mergedFrom || []).forEach((id) => ev.push({ d: (BY[id] || {}).updated_at || "", t: "Merged in ·", o: id }));
  if (it.mergedInto) ev.push({ d: it.updated_at, t: "Merged into ·", o: it.mergedInto });
  return ev.sort((a, b) => (a.d || "9999").localeCompare(b.d || "9999"));
}
function neighbourhood(it) {
  const nodes = [{ it, hop: 0 }];
  const edges = [];
  const seen = new Set([it.id]);
  const rels = (o) => {
    const r = linksOf(o).map((l) => ({ id: l.id, kind: l.type, pending: l.pending, dir: l.role }));
    if (o.mergedInto && BY[o.mergedInto]) r.push({ id: o.mergedInto, kind: "merged" });
    (o.mergedFrom || []).forEach((id) => r.push({ id, kind: "merged" }));
    return r;
  };
  const add = (from, r, hop) => {
    if (!BY[r.id]) return;
    let n = nodes.find((x) => x.it.id === r.id);
    if (!n) {
      if (seen.has(r.id)) return;
      seen.add(r.id);
      n = { it: BY[r.id], hop, parent: from };
      nodes.push(n);
    }
    if (!edges.some((e) => (e.a === from && e.b === n) || (e.a === n && e.b === from))) edges.push({ a: from, b: n, ...r });
  };
  rels(it).slice(0, 9).forEach((r) => add(nodes[0], r, 1));
  nodes.filter((n) => n.hop === 1).forEach((n) => rels(n.it).slice(0, 2).forEach((r) => add(n, r, 2)));
  if (nodes.length === 1) return '<p class="sm">No links or merges yet.</p>';
  const WD = 680, HT = 300, cx = WD / 2, cy = HT / 2;
  const h1 = nodes.filter((n) => n.hop === 1);
  h1.forEach((n, i) => {
    n.ang = (i / h1.length) * Math.PI * 2 - Math.PI / 2;
    n.x = cx + Math.cos(n.ang) * 170;
    n.y = cy + Math.sin(n.ang) * 95;
  });
  nodes[0].x = cx;
  nodes[0].y = cy;
  const kids = new Map();
  nodes.filter((n) => n.hop === 2).forEach((n) => {
    const k = kids.get(n.parent) || 0;
    kids.set(n.parent, k + 1);
    const a = n.parent.ang + (k ? 0.45 : -0.45);
    n.x = Math.max(40, Math.min(WD - 40, cx + Math.cos(a) * 300));
    n.y = Math.max(26, Math.min(HT - 34, cy + Math.sin(a) * 130));
  });
  const m = `gm${(uid += 1)}`;
  let s = `<svg class="graph" viewBox="0 0 ${WD} ${HT}" role="img" aria-label="Neighbourhood graph"><defs><marker id="${m}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0 10 5 0 10z" fill="var(--ink2)"/></marker></defs>`;
  edges.forEach((e) => {
    const fol = e.kind === "follows";
    const [p, qq] = fol && e.dir === "followed by" ? [e.b, e.a] : [e.a, e.b];
    const dx = qq.x - p.x, dy = qq.y - p.y, dd = Math.hypot(dx, dy) || 1;
    s += `<line class="ge" x1="${(p.x + (dx / dd) * 18).toFixed(1)}" y1="${(p.y + (dy / dd) * 18).toFixed(1)}" x2="${(qq.x - (dx / dd) * 18).toFixed(1)}" y2="${(qq.y - (dy / dd) * 18).toFixed(1)}" stroke="${e.kind === "merged" ? "var(--line)" : fol ? "var(--ink2)" : "var(--ink3)"}" stroke-width="${fol ? 1.7 : 1.3}" ${e.kind === "merged" ? 'stroke-dasharray="1 4"' : e.pending ? 'stroke-dasharray="5 4"' : ""} ${fol ? `marker-end="url(#${m})"` : ""}><title>${esc(e.kind === "merged" ? "merged (history, not a link)" : `${e.kind}${e.pending ? " · pending" : ""}`)}</title></line>`;
  });
  nodes.forEach((n) => {
    const sz = n.hop === 0 ? 34 : n.hop === 1 ? 26 : 18;
    s += `<g class="gn" transform="translate(${n.x.toFixed(1)} ${n.y.toFixed(1)})" data-open="${esc(n.it.id)}" opacity="${n.it.status === "archived" ? 0.55 : 1}"><title>${esc(n.it.title)} · ${SNAME[n.it.status]}</title><circle class="halo" r="${sz / 2 + 6}" stroke-width="3"/>${itemIcon(n.it.id, areaKey(n.it), sz).replace('<svg class="gl"', `<svg x="${-sz / 2}" y="${-sz / 2}"`)}<text y="${sz / 2 + 12}" text-anchor="middle" ${n.hop === 0 ? 'font-weight="700"' : ""} paint-order="stroke" stroke="var(--inset)" stroke-width="3">${esc(cut(n.it.title, n.hop === 0 ? 34 : 22))}</text></g>`;
  });
  return `<div class="graphbox">${s}</svg></div><p class="gcap">Click a node to open it. Solid = confirmed link, dashed = pending, dotted = merged. 1–2 hops.</p>`;
}
// The body of a folded section, rendered only when it is open (the graph is not cheap).
function secBody(it, k) {
  if (k === "shape") return designBlock(it, true);
  if (k === "graph") {
    const ls = linksOf(it);
    const links = ls.length ? `<div style="margin-top:12px">${ls.map((l) => `<div class="lrow">${ico(BY[l.id], 18)}<button type="button" class="t" data-open="${esc(l.id)}">${esc(cut(BY[l.id].title, 46))}</button><span class="pill">${l.role}${l.pending ? " · pending" : ""}</span><span class="sp"></span>${l.pending ? `<button type="button" class="btn sml" data-act="link-confirm" data-v="${esc(l.id)}">Confirm</button><button type="button" class="btn sml" data-act="link-reject" data-v="${esc(l.id)}">Not related</button>` : ""}</div>`).join("")}</div>` : "";
    return neighbourhood(it) + links;
  }
  if (k === "history") {
    const ev = historyEvents(it);
    return ev.length ? `<div class="events">${ev.map((e) => `<div class="${e.dec ? "d" : ""}"><b>${e.d ? fmt(e.d) : e.o ? "link" : "undated"}</b> ${esc(cut(e.t, 240))}${e.o && BY[e.o] ? ` <button type="button" class="hlink" data-open="${esc(e.o)}">${esc(cut(BY[e.o].title, 64))}</button>` : ""}</div>`).join("")}</div>` : '<p class="sm">Nothing in the log yet.</p>';
  }
  return "";
}
function secondary(it) {
  const D = (k, title, meta) => `<details data-sec="${k}" ${E.sec.has(k) ? "open" : ""}><summary>${title}<small>${meta}</small></summary><div class="in">${E.sec.has(k) ? secBody(it, k) : ""}</div></details>`;
  const ev = historyEvents(it);
  const ls = linksOf(it);
  const nb = ls.length + (it.mergedFrom || []).length + (it.mergedInto ? 1 : 0);
  const shapeFold = ["ready", "building", "review", "done", "archived"].includes(it.status) ? D("shape", "Design", it.design && it.design.text ? `${designState(it) ? (designState(it).updated ? `updated ${fmt(designState(it).updated)}` : "date unknown") : "not stamped"}${designOutdated(it) ? ` · outdated · ${pl(designState(it).changes, "decision")} newer` : ""}${it.design.size?.warning ? " · long narrative" : ""}${designChanged(it) ? ` · changed during ${designState(it).changedIn}` : ""}` : "none yet") : "";
  return `<div class="more">${shapeFold}
  ${D("graph", "Neighbourhood", nb ? pl(nb, "connection") : "no connections")}
  ${D("history", "History", `${pl(ev.length, "event")} · log, memory, stages, merges, links`)}
  </div>`;
}
// Opens or closes a folded section in place: no re-render, so focus and scroll stay where they are.
function setSec(k, open) {
  const d = document.querySelector(`#sheet details[data-sec="${k}"]`);
  const it = BY[E.card];
  if (open) E.sec.add(k);
  else E.sec.delete(k);
  if (!d || !it) return d;
  const inner = d.querySelector(".in");
  if (open && inner && !inner.innerHTML.trim()) inner.innerHTML = secBody(it, k);
  d.open = open;
  return d;
}
// kondo check messages, rewritten to address you.
function checkText(i, it) {
  const T = {
    design_cites_struck: "the Design cites a memory line that was replaced or does not exist: ask the agent to update it",
    test_without_evidence: `a test is ticked without evidence: ask the agent to run it and record the evidence (kondo test ${it.id} --pass <n> --evidence "…")`,
    ready_without_plan: `this card is ready without a Plan: ask the agent to write it (kondo plan ${it.id})`,
    review_with_questions: "you still have open questions on a card in review: answer them before approving",
    ready_with_questions: "this card is ready but you still have open questions",
    steps_stale: "no task marked in days: ask the agent where it stands",
    link_pending: "an agent proposed a link that waits for your confirmation (Neighbourhood, below)",
    done_without_approval: "this card reached Done without your recorded approval",
    edited_outside_cli: "the status changed by hand, without a Log line: ask the agent to use kondo move",
  };
  return T[i.code] || i.message;
}
// item.alert (core's cardAlert) as the first line of the detail: what is outdated, with the prompt that
// fixes it. "Design changed" in building/review carries the user's two choices.
const ALERT_LABEL = {
  design_changed: "Design changed",
  design_missing: "Design missing",
  design_outdated: "Design outdated",
  design_pending: "Decisions pending in the Design",
  plan_missing: "Plan missing",
  plan_outdated: "Plan outdated",
  plan_after_design: "Plan to update after the Design",
};
// The card badge: the outdated or missing documents by name ("Plan to update after the Design" goes
// with "Design outdated", which says it).
function badgeText(it) {
  const codes = alertParts(it).map((p) => p.code);
  const names = codes.filter((c) => c !== "plan_after_design" || !codes.includes("design_outdated")).map((c) => (c === "plan_after_design" ? "Plan outdated" : ALERT_LABEL[c] || c));
  return [...new Set(names)].join(" · ");
}
// A gate blocker the badge already names, so the card does not say it twice.
const BADGE_COVERS = [
  [/older than the Design/, "plan_outdated"],
  [/Design is outdated/, "design_outdated"],
  [/^no Design yet$/, "design_missing"],
  [/^no Plan$/, "plan_missing"],
];
const badgeSays = (it, blocker) => BADGE_COVERS.some(([re, code]) => re.test(blocker) && alertParts(it).some((p) => p.code === code));
// Where each alert points: the Design, the Plan, or the user's choice. The Copy prompt lives there.
const ALERT_GO = { design_changed: "choice", design_missing: "shape", design_outdated: "shape", plan_missing: "plan", plan_outdated: "plan", plan_after_design: "plan" };
const GO_LABEL = { choice: "Go to the choice", shape: "Go to the Design", plan: "Go to the Plan" };
function alertText(it, code) {
  const st = designState(it);
  if (code === "design_changed") return "your choice below";
  if (code === "design_pending") return "consolidate once when the discussion ends";
  if (code === "design_outdated") return st ? `${pl(st.changes, "decision")} newer than this Design` : "";
  if (code === "design_missing") return "the agent writes it from the decisions";
  if (code === "plan_missing") return "the agent writes it from the Design";
  if (code === "plan_outdated") return "written for an earlier Design";
  if (code === "plan_after_design") return "update it once the Design is updated";
  return "";
}
function alertStrip(it) {
  const parts = alertParts(it);
  if (!parts.length) return "";
  const rows = parts.map((p) => {
    const go = ALERT_GO[p.code];
    const text = alertText(it, p.code);
    return `<div class="arow ${p.code === "design_changed" ? "over" : ""}"><span class="adot" aria-hidden="true"></span><span><b>${esc(ALERT_LABEL[p.code] || p.code)}</b>${text ? ` · ${esc(text)}` : ""}</span><span class="sp"></span>${go ? `<button type="button" class="alink" data-act="goto-doc" data-v="${go}">${GO_LABEL[go]}</button>` : ""}</div>`;
  });
  return `<div class="alertstrip" role="status">${rows.join("")}</div>`;
}
// The user's two choices when the Design changed under the work. A card that already follows this one is
// shown and prefilled as the one that supersedes it.
function choiceBlock(it) {
  if (!designChanged(it)) return "";
  const to = it.status === "review" ? "done" : "review";
  const fo = followerOf(it);
  const pending = fo && linksOf(it).some((l) => l.id === fo && l.pending);
  return `<section class="achoice" id="dchoice" tabindex="-1"><p><b>The Design changed during ${esc(designState(it) ? designState(it).changedIn : it.status)}.</b> The agent proposes a follow-up card with what changed; you choose what happens to this one.</p>
    <div class="aopts"><div class="aopt"><button type="button" class="btn" data-act="scope-deliver">Deliver the implemented scope</button><span class="sm">${to === "review" ? "Moves to Review with what the Plan describes" : "Approves what was delivered"}</span><code>${esc(CMD.deliverScope(it.id, to))}</code></div>
    <div class="aopt"><button type="button" class="btn" data-act="supersede-open">Archive as superseded…</button>${fo ? `<span class="sm">Follow-up${pending ? " (proposed, confirmed when you archive)" : ""}:</span>${cchip(BY[fo])}` : '<span class="sm">Needs the new card that follows this one</span>'}<code>${esc(CMD.supersede(it.id, fo))}</code></div></div>
    ${fo ? "" : `<div class="line">${promptBtn(it, "followup", "Copy prompt · propose the follow-up")}</div>`}</section>`;
}
function workNotices(it) {
  const notes = [];
  if (it.hold) notes.push(`<div class="banner holdnote worknote"><div><p><b>On hold</b> · ${esc(it.hold)}</p>${it.resumeWhen ? `<p><b>Resume when</b> · ${esc(it.resumeWhen)}</p>` : ""}<p>Resume before moving or merging.${wipFor(it.status) ? " This card still counts toward WIP." : ""}</p></div></div>`);
  if (it.checkoutChanged && it.status === "review") notes.push('<div class="banner worknote"><span><b>The local checkout changed after delivery.</b> Send this back to Building for another check before approving.</span></div>');
  if (it.rework) notes.push(`<div class="banner note worknote"><span><b>${it.inRework ? "Rework" : "Round"} #${esc(it.rework)}</b> · ${it.inRework ? "Progress counts only this round. " : ""}Previous delivery saved in <code>refs/rework-${esc(it.rework)}/</code>.</span></div>`);
  if (it.resumeAttention?.length) notes.push(`<div class="banner note worknote"><span><b>Since last session</b> · ${esc(it.resumeAttention.map((a) => a.text).join(" · "))}</span></div>`);
  return notes.join("");
}
// One skeleton for every state. Header: area and id, the Actions menu, close; title; summary (the problem,
// not repeated below); the state sentence with the one primary action; the stages. Body, always in this
// order: what waits for you, the stage's work, its exit checklist, Memory, then the folded sections.
function sheetHTML(it) {
  const a = A(areaKey(it));
  const [state, hot] = stateLine(it);
  // In Review, an agent that only moved the card there is not working on it.
  const g0 = agentOn(it);
  const g = g0 && !(it.status === "review" && g0.action === "move") ? g0 : null;
  const live = isLive(it);
  return `<header class="sh"><div class="shtop"><span class="crumb">${ico(it, 24)}<b>${esc(a.name)}</b><span class="id">${esc(it.id)}</span></span><span class="shtools">${actionsMenu(it)}<button type="button" class="iconbtn" data-act="close-detail" aria-label="Close card">${XICO}</button></span></div>
  <h2 id="dtitle" tabindex="-1">${esc(it.title)}</h2><p class="sum" title="${esc(it.summary)}">${esc(it.summary)}</p>
  ${g ? (live ? `<p class="livestrip" data-tip="${esc(ACTIVE_TIP)}"><i class="dot live"></i><b>An agent is working on this card</b><span>· ${esc(VERB[g.action] || "editing")} · ${sinceOf(g.at)}</span><span class="typing" aria-hidden="true"><i></i><i></i><i></i></span></p>` : `<p class="livestrip soft" data-tip="${esc(ACTIVE_TIP)}"><i class="dot soft"></i><b>An agent is discussing this card</b><span>· read-only focus · ${sinceOf(g.at)}</span></p>`) : ""}
  <div class="shstate ${hot ? "hot" : ""}">${AGE_LIMIT[it.status] ? ring(it, it.status, 30) : ""}<span class="statepill">${esc(state)}</span><span class="sp"></span>${primary(it)}</div>
  ${rail(it)}</header>
  <div class="sb st-${it.status}">${waitsOnYou(it)}${stageWork(it)}${memorySection(it)}${secondary(it)}</div>`;
}
// Text typed in a form survives a re-render of the same card.
function grabDrafts(root) {
  const out = {};
  root.querySelectorAll("input[type=text],textarea").forEach((el, i) => {
    if (el.value) out[`${el.name || el.dataset.ans || ""}|${i}`] = el.value;
  });
  return out;
}
function putDrafts(root, d) {
  root.querySelectorAll("input[type=text],textarea").forEach((el, i) => {
    const k = `${el.name || el.dataset.ans || ""}|${i}`;
    if (k in d) el.value = d[k];
  });
}
function detail(keepDrafts) {
  const it = BY[E.card];
  const sh = $("sheet");
  if (!it) {
    closeModal("detail");
    E.card = null;
    return;
  }
  const old = sh.querySelector ? sh.querySelector(".sb") : null;
  const top = old ? old.scrollTop : 0;
  const drafts = keepDrafts && sh.querySelectorAll ? grabDrafts(sh) : null;
  sh.style.setProperty && sh.style.setProperty("--area", A(areaKey(it)).cor);
  sh.innerHTML = sheetHTML(it);
  const sb = sh.querySelector ? sh.querySelector(".sb") : null;
  if (sb) sb.scrollTop = detail.key === it.id ? top : 0;
  detail.key = it.id;
  if (it.hold) {
    sh.querySelectorAll("[data-act=back],[data-act=discard],[data-act=merge-open],[data-act=sendback-open],[data-act=scope-deliver],[data-act=supersede-open],[data-form=sendback] button[type=submit]").forEach((el) => { el.disabled = true; });
  }
  if (it.hold && it.status === "ready") sh.querySelectorAll("[data-act=shape-edit], [data-form=shape] button[type=submit]").forEach((el) => { el.disabled = true; });
  if (it.checkoutChanged) sh.querySelectorAll("[data-act=scope-deliver]").forEach((el) => { el.disabled = true; });
  if (drafts) {
    putDrafts(sh, drafts);
    const editor = sh.querySelector("[data-form=shape] textarea");
    if (editor) updateDesignCount(editor);
  }
}
function openCard(id) {
  if (!BY[id]) return;
  if (E.card !== id) {
    E.mem = "";
    E.memAll = false;
    E.shapeEdit = null;
    detail.key = "";
  }
  E.card = id;
  E.health = false;
  healthPop();
  closeModal("modal");
  const fresh = detail.key !== id;
  detail();
  showModal("detail");
  const sb = fresh && $("sheet").querySelector ? $("sheet").querySelector(".sb") : null;
  if (sb) sb.scrollTop = 0;
  const title = fresh && $("sheet").querySelector ? $("sheet").querySelector("#dtitle") : null;
  if (title && title.focus) title.focus({ preventScroll: true });
  try {
    history.replaceState(null, "", `#${id}`);
  } catch {
    /* file:// */
  }
}
function closeCard() {
  E.card = null;
  closeModal("detail");
  setHash(PAGES.includes(E.tab) ? E.tab : "");
}

// ---------- memory page ----------
function mpAll() {
  const out = [];
  ITEMS().forEach((it) => (it.memory || []).forEach((m) => out.push({ ...m, owner: it.id })));
  (model.inbox || []).forEach((m) => out.push({ ...m, owner: "" }));
  return out;
}
function mpHits() {
  const t = terms(MP.q);
  const recall = LIVE && t.length && MP.recall && MP.recallKey === mpRecallKey() ? MP.recall : null;
  const allowed = recall ? new Set(recall.groups.flatMap((g) => g.lines.map((l) => `${g.id}|${l.id}|${l.text}`))) : null;
  return mpAll().filter((m) => {
    const o = BY[m.owner];
    if (MP.unfiled && o) return false;
    if (MP.card && m.owner !== MP.card) return false;
    if (MP.area !== "" && (!o || areaKey(o) !== (MP.area === "_unsorted" ? "" : MP.area))) return false;
    if (MP.type && m.type !== MP.type) return false;
    if (m.struck && !MP.past) return false;
    if (!t.length) return true;
    if (allowed) return allowed.has(`${m.owner}|${m.id}|${m.text}`);
    const text = fold([m.id, `^${m.id}`, m.question, m.text, m.why, m.quote, m.owner, o && o.title].join(" "));
    return t.every((x) => text.includes(x));
  });
}
const mpRecallKey = () => `${MP.q}|${MP.type}|${MP.past}`;
async function mpRecall() {
  if (!LIVE || !terms(MP.q).length) return;
  const key = mpRecallKey();
  try {
    const params = new URLSearchParams({ q: MP.q });
    if (MP.type) params.set("type", MP.type);
    if (MP.past) params.set("all", "1");
    const res = await fetch(`/api/recall?${params}`, { headers: { "X-Kondo-Token": LIVE.csrfToken } });
    const data = await res.json();
    if (data.ok && key === mpRecallKey()) {
      MP.recall = data.result;
      MP.recallKey = key;
      const el = $("mplist");
      if (el) el.innerHTML = mpList();
    }
  } catch {
    /* fall back to the local search */
  }
}
function mpList() {
  const hits = mpHits().sort(byDate);
  const groups = new Map();
  hits.forEach((m) => {
    if (!groups.has(m.owner)) groups.set(m.owner, []);
    groups.get(m.owner).push(m);
  });
  const keys = [...groups.keys()].sort((a, b) => (a ? 0 : 1) - (b ? 0 : 1));
  const filed = keys.filter(Boolean).length;
  return `<p class="sm" role="status">${hits.length ? `${pl(hits.length, "entry", "entries")}${filed ? ` in ${pl(filed, "card")}` : ""} · newest first · click an entry to open its card${MP.q ? ` · In chat: <code>${esc(CMD.recall(MP.q, MP.type, MP.past))}</code>` : ""}` : "No entries found. Try another term, clear a filter, or include replaced entries."}</p>
  ${keys.map((k) => {
    const o = BY[k];
    const l = groups.get(k);
    return `<section class="mgroup">${o ? `<button type="button" class="mghd" data-open="${esc(o.id)}">${ico(o, 20)}<span class="t">${esc(o.title)}</span><small>${esc(A(areaKey(o)).name)} · ${SNAME[o.status]}</small><span class="sp"></span><small>${pl(l.length, "entry", "entries")}</small></button>` : `<div class="mghd"><span class="t">Unfiled</span><small>no card yet · stays out of agent briefs</small><span class="sp"></span><small>${pl(l.length, "entry", "entries")}</small></div>`}<ul class="mlist">${l.map((m) => memRow(m, o ? o.id : "", o ? "page" : "inbox")).join("")}</ul></section>`;
  }).join("")}`;
}
function memoryPage() {
  const all = mpAll().filter((m) => MP.past || !m.struck);
  const cnt = (f) => all.filter(f).length;
  const areaOf = (m) => (BY[m.owner] ? areaKey(BY[m.owner]) || "_unsorted" : null);
  const areas = areaKeysWithItems().map((k) => k || "_unsorted").filter((k) => all.some((m) => areaOf(m) === k));
  const unfiled = (model.inbox || []).filter((m) => !m.struck).length;
  const fb = (act, k, on, label, n, icon = "") => `<button type="button" data-act="${act}" data-v="${esc(k)}" aria-pressed="${on}">${icon}${label}${n === "" ? "" : `<b>${n}</b>`}</button>`;
  return `<div class="mpage"><aside class="mside" aria-label="Memory filters"><div><h2>Memory</h2><p class="sm" style="padding:0;margin-top:4px">What the project remembers, across every card (archived too). Only you create decisions.</p></div>
  <div><h4>Type</h4><div class="mfl">${fb("mp-type", "", !MP.type, "All types", all.length)}${MTYPES.map((t) => fb("mp-type", t, MP.type === t, MNAME[t], cnt((m) => m.type === t), micon(t))).join("")}</div></div>
  <div><h4>Area</h4><div class="mfl">${fb("mp-area", "", MP.area === "", "All areas", "")}${areas.map((k) => fb("mp-area", k, MP.area === k, esc(k === "_unsorted" ? "Unsorted" : A(k).name), cnt((m) => areaOf(m) === k), areaIcon(k === "_unsorted" ? "" : k, 16))).join("")}</div></div>
  <div><h4>Card</h4><select id="mpcard" aria-label="Filter by card" style="margin:0 8px;width:calc(100% - 16px)"><option value="">All cards, including archived</option>${cardOptions(MP.card)}</select></div>
  <div class="mfl">${fb("mp-unfiled", "", MP.unfiled, "Unfiled only", unfiled)}</div>
  <label class="chk"><input type="checkbox" id="mppast" ${MP.past ? "checked" : ""}> Include replaced entries</label>
  <p class="sm">In chat: <code>kondo recall "…"</code><br>with <code>--type</code> or <code>--all</code>; unfiled: <code>kondo inbox list</code></p></aside>
  <div><div class="mtop"><label class="search">${SEARCHICO}<input id="mq" type="search" placeholder="Search decisions, discussions, watch-outs, facts or ^ids" value="${esc(MP.q)}" aria-label="Search memory" autocomplete="off"><kbd>/</kbd></label><button type="button" class="btn" data-act="capture">+ Capture</button></div>
  <div id="mplist">${mpList()}</div></div></div>`;
}

// ---------- project page ----------
// DATA.project (buildUiPayload, contract in .kondo/refs/kondo-2.0-project.md 11.1). A ledger without it reads as an
// empty project. The content is the project's own text, in its language; the chrome stays in English.
const NO_PROJECT = { lang: "", empty: true, overview: null, personas: [], glossary: [], rules: [], practices: [], architecture: null, pending: [], files: [] };
const PJ = () => ({ ...NO_PROJECT, ...(model.project || {}) });
const PSECS = [["overview", "Overview"], ["personas", "Personas"], ["glossary", "Glossary"], ["rules", "Guidelines"], ["arch", "Architecture"], ["practices", "Practices"], ["files", "Files"]];
const PKIND = { rule: "Guideline", practice: "Practice", term: "Term", persona: "Persona", avoid_term: "Old term in new text", component: "Library component", foundation: "Library foundation", gone: "Gone from code", "token-out-of-scope": "Active token out of scope" };
// Backticks in project text become code; everything else is escaped.
const ptext = (t) => esc(t).replace(/`([^`]+)`/g, "<code>$1</code>");
const pchip = (cls, t) => `<span class="pchip ${cls}">${esc(t)}</span>`; // t is plain text
// A proposed line carries the strength the agent suggests, shown as a question, not as the firm tag.
const strengthTag = (s, proposed) => (proposed ? `<span class="${s === "must" ? "pmust" : "pshould"} tent" title="Suggested strength, waiting for you">${s === "must" ? "MUST" : "SHOULD"}?</span>` : s === "must" ? '<span class="pmust">MUST</span>' : '<span class="pshould">SHOULD</span>');
// Where a line came from, with the user's words when there are any (else "via board" when it was a click).
function origin(from, said, via) {
  const f = String(from || "").trim();
  const src = !f ? "" : /^(inferred|you |kondo)/i.test(f) ? esc(f) : `from <b>${esc(f)}</b>`;
  return [src, said ? `<q>${esc(said)}</q>` : via === "board" ? "via board" : ""].filter(Boolean).join(" · ");
}
const stateChip = (st, off) => (off ? pchip("", "Off") : st === "proposed" ? pchip("attn", "Proposed") : st === "retired" ? pchip("", "Retired") : pchip("ok", "Active"));
const scopeChips = (sc) => (sc || []).map((x) => pchip("", x === "all" ? "whole project" : x)).join("");
// One rule or practice: strength, text, scope, origin with the user's words; then id, state and briefs.
function ruleRow(r) {
  const o = origin(r.from, r.said, r.via);
  // A kondo default says so once, in its group: no scope chip or seal repeated on every line.
  const scope = r.kondo && (r.scope || []).every((x) => x === "all") ? "" : scopeChips(r.scope);
  const seal = r.kondo && !r.off && r.state !== "proposed" ? "" : stateChip(r.state, r.off);
  return `<li class="pent ${r.state === "retired" || r.off ? "retired" : r.state === "proposed" ? "proposed" : ""}" data-rule="${esc(r.id)}"><span>${strengthTag(r.strength, r.state === "proposed")}</span><div><p class="t">${ptext(r.text)}</p>${scope || o || r.replacedBy || r.off ? `<div class="m">${scope}${o ? `<span class="prov">${o}</span>` : ""}${r.replacedBy ? `<span class="prov">replaced by ${esc(r.replacedBy)}</span>` : ""}${r.off ? '<span class="prov">turned off for this project</span>' : ""}</div>` : ""}</div><div class="r"><span class="pid">${esc(r.id)}</span>${seal}${r.briefs ? `<span class="sm">in ${pl(r.briefs, "brief")}</span>` : ""}</div></li>`;
}
const listOr = (xs, none) => ((xs || []).length ? `<ul class="pul">${xs.map((x) => `<li>${ptext(typeof x === "string" ? x : [x.name, x.text || x.role].filter(Boolean).join(": "))}</li>`).join("")}</ul>` : `<p class="sm">${none}</p>`);
const psec = (k, title, file, body, extra = "") => `<section class="psec" id="p-${k}" aria-labelledby="ph-${k}"><div class="hd"><h2 id="ph-${k}">${title}</h2><span class="sm">${file}</span>${extra}</div>${body}</section>`;
function overviewSec(P) {
  const o = P.overview || {};
  const has = o.goal || o.for || (o.inScope || []).length || (o.outScope || []).length || (o.success || []).length;
  return psec("overview", "Overview", ".kondo/project/overview.md", has ? `<div class="pgrid2"><div class="ppanel ppad"><div class="peb">Goal</div><p class="pbig">${o.goal ? ptext(o.goal) : '<span class="sm">No goal written yet.</span>'}</p>${o.for ? `<dl class="pkv"><dt>For</dt><dd>${ptext(o.for)}</dd></dl>` : ""}</div>
  <div class="ppanel ppad"><div class="peb">In scope</div>${listOr(o.inScope, "Not written yet.")}<div class="peb">Out of scope</div>${listOr(o.outScope, "Not written yet.")}<div class="peb">Success</div>${listOr(o.success, "Not written yet.")}</div></div>` : '<p class="sm">No overview yet: goal, audience, what is in and out of scope, and what success looks like.</p>');
}
function personasSec(P) {
  const list = P.personas || [];
  const card = (p) => `<article class="ppanel pper ${p.state === "retired" ? "retired" : ""}"><div class="hd"><span class="pav" aria-hidden="true">${esc(String(p.name || "?").slice(0, 1).toUpperCase())}</span><div><h3>${esc(p.name)}</h3>${p.state === "proposed" ? pchip("attn", "Inferred · not research") : p.state === "retired" ? pchip("", "Retired") : pchip("ok", "Confirmed by you")}</div><span class="pid">${esc(p.id)}</span></div>
  <dl class="pkv">${[["Wants", p.wants], ["Knows", p.knows], ["Gets stuck on", p.stuckOn], ["Context", p.context]].filter(([, v]) => v).map(([k, v]) => `<dt>${k}</dt><dd>${ptext(v)}</dd>`).join("")}</dl>
  ${(p.questions || []).length ? `<div><div class="peb">Journey questions</div><ol class="pol">${p.questions.map((x) => `<li>${ptext(x)}</li>`).join("")}</ol></div>` : ""}${origin(p.from, p.said, p.via) ? `<p class="prov">${origin(p.from, p.said, p.via)}</p>` : ""}</article>`;
  return psec("personas", "Personas", ".kondo/project/personas.md · who uses the product", list.length ? `<div class="pgrid2${list.length === 1 ? " one" : ""}">${list.map(card).join("")}</div>` : '<p class="sm">No personas yet. The agent proposes them from what it reads; you confirm each one.</p>');
}
function glossarySec(P) {
  const list = P.glossary || [];
  return psec("glossary", "Glossary", ".kondo/project/glossary.md · the check flags an avoided term in new prose", list.length ? `<div class="ppanel"><table class="ptbl"><thead><tr><th scope="col">Term</th><th scope="col">Means</th><th scope="col">Avoid</th></tr></thead><tbody>${list.map((g) => `<tr class="${g.state === "proposed" || g.state === "retired" ? g.state : ""}"><td><div class="term">${esc(g.term)}</div>${g.state === "proposed" ? pchip("attn", "Proposed") : g.state === "retired" ? pchip("", "Retired") : ""}</td><td>${ptext(g.means)}${origin(g.from, "", g.via) ? `<div class="prov">${origin(g.from, "", g.via)}</div>` : ""}</td><td>${(g.avoid || []).length ? g.avoid.map((x) => (g.state === "active" || !g.state ? `<s>${esc(x)}</s>` : esc(x))).join(", ") : '<span class="sm">—</span>'}</td></tr>`).join("")}</tbody></table></div>` : '<p class="sm">No terms yet.</p>');
}
function rulesSec(P) {
  const list = P.rules || [];
  const live = list.filter((r) => r.state === "active");
  const counts = `<span class="sp"></span><span class="sm">${live.filter((r) => r.strength === "must").length} must · ${live.filter((r) => r.strength === "should").length} should</span>`;
  return psec("rules", "Guidelines", ".kondo/project/rules.md · product and experience", list.length ? `<ul class="ppanel plist">${list.map(ruleRow).join("")}</ul>` : '<p class="sm">No guidelines yet. One is born when you say something holds for every card.</p>', list.length ? counts : "");
}
function archSec(P) {
  const a = P.architecture || {};
  const out = a.outdated && (a.outdated.decisions || []).length ? `<div class="pstale" role="status">${pchip("attn", "Outdated")}<span>${a.outdated.decisions.map((d) => `Decision <b>${esc(d.mem)}</b> in <b>${esc(d.card)}</b>${d.text ? ` (${esc(cut(d.text, 90))})` : ""}`).join(" · ")} changes it. The agent updates it when it delivers the card; until then the check warns.</span></div>` : "";
  const has = (a.stack || []).length || (a.modules || []).length || (a.data || []).length || (a.integrations || []).length || (a.flow || []).length;
  const flow = (a.flow || []).map((x) => `<span>${esc(typeof x === "string" ? x : x.name || x.text)}</span>`).join('<i aria-hidden="true">→</i>');
  return psec("arch", "Architecture", ".kondo/project/architecture.md · the agent keeps it current with every decision that changes it", `${out}${has ? `<div class="pgrid2"><div class="ppanel ppad"><div class="peb">Stack</div>${(a.stack || []).length ? `<dl class="pkv">${a.stack.map((x) => `<dt>${esc(x.name)}</dt><dd>${ptext(x.text)}</dd>`).join("")}</dl>` : '<p class="sm">Not written yet.</p>'}<div class="peb">Data</div>${listOr(a.data, "Not written yet.")}<div class="peb">Integrations</div>${listOr(a.integrations, "Not written yet.")}${flow ? `<div class="peb">Main flow</div><div class="pflow">${flow}</div>` : ""}</div>
  <div class="ppanel ppad"><div class="peb">Modules</div>${(a.modules || []).length ? `<div class="pmods">${a.modules.map((m) => `<div class="pmod"><div><b>${esc(m.name)}</b>${m.path ? `<div><code>${esc(m.path)}</code></div>` : ""}</div><div>${ptext(m.role)}</div></div>`).join("")}</div>` : '<p class="sm">Not written yet.</p>'}</div></div>` : '<p class="sm">No architecture yet: stack, modules, data, integrations and the main flow.</p>'}`);
}
function practicesSec(P) {
  const list = P.practices || [];
  const own = list.filter((r) => !r.kondo);
  const kd = list.filter((r) => r.kondo);
  const kdMust = kd.filter((r) => r.strength === "must" && !r.off).length;
  const ownHtml = own.length ? `<div class="pgrp">This project</div><ul class="plist">${own.map(ruleRow).join("")}</ul>` : '<p class="sm pnone"><b>This project</b> · none yet; they come up from decisions, like the guidelines.</p>';
  const kdHtml = kd.length ? `<details class="pkds"><summary>${pl(kd.length, "kondo default")} · ${kdMust} must<span class="sm">added by init; turn one off by its id (<code>kondo rule off k04</code>)</span></summary><ul class="plist">${kd.map(ruleRow).join("")}</ul></details>` : "";
  return psec("practices", "Practices", ".kondo/project/practices.md · how to implement: kondo's defaults plus what this project learns", list.length ? `<div class="ppanel">${ownHtml}${kdHtml}</div>` : '<p class="sm">No practices yet.</p>');
}
function filesSec(P) {
  const list = P.files || [];
  return psec("files", "Files", "for agents and people without the skill", `<div class="pgrid2"><div class="ppanel ppad">${list.length ? `<ul class="pfiles">${list.map((x) => `<li><code>${esc(x)}</code></li>`).join("")}</ul>` : '<p class="sm">No project files yet.</p>'}</div><div class="ppanel ppad"><div class="peb">.kondo/README.md</div><p class="sm">Written by kondo; the project's AGENTS.md points to it. It says what each folder holds, that MUST lines are mandatory, where to look before creating something, and that <code>kondo brief &lt;id&gt;</code> gathers all of this for one card.</p></div></div>`);
}
// The one queue of what waits for the user, with the actions the CLI prepared (the board never builds them).
// Accepting a rule: the strength the agent suggested comes first, and both say what they accept as.
// The actions are the ones the CLI prepared; only their order and the accept labels change here.
function pendingActions(P, p) {
  const list = (p.actions || []).map((a, j) => ({ a, j }));
  if (p.kind !== "rule" && p.kind !== "practice") return list;
  const strengthOf = (x) => x.a.api && x.a.api.body && x.a.api.body.action === "accept" ? x.a.api.body.strength : "";
  const accepts = list.filter((x) => strengthOf(x));
  if (!accepts.length) return list;
  const line = [...(P.rules || []), ...(P.practices || [])].find((r) => r.id === p.id) || {};
  const first = (p.strength || line.strength) === "must" ? "must" : "should";
  const rank = (x) => (strengthOf(x) === first ? 0 : 1);
  return [...accepts.sort((a, b) => rank(a) - rank(b)).map((x) => ({ j: x.j, a: { ...x.a, label: `Accept as ${strengthOf(x).toUpperCase()}` } })), ...list.filter((x) => !strengthOf(x))];
}
function pendingAction(a, i, j, k = j) {
  const cls = `btn sml${k ? "" : " primary"}`;
  const ok = LIVE && a.api && PENDING_ROUTE.test(String(a.api.path || ""));
  if (!ok) return `<span class="pcmd" tabindex="0" data-tip="${esc(`In chat: ${a.cmd || ""}`)}"><button type="button" class="${cls}" disabled>${esc(a.label)}</button></span>`;
  return `<button type="button" class="${cls}" data-act="pending" data-i="${i}" data-j="${j}" data-tip="${esc(`In chat: ${a.cmd || ""}`)}">${esc(a.label)}</button>`;
}
// Pending answers go to the Project or the Library routes only (11.1 and 11.2).
const PENDING_ROUTE = /^\/api\/(project|library)\//;
function needsYou(entries) {
  const list = entries.map((x) => x.p);
  if (!list.length) return "";
  const P = PJ();
  return `<section class="pneeds" aria-labelledby="pneeds-h"><h2 id="pneeds-h">Needs you <span class="pill y">${list.length}</span></h2><p class="sm">The agent also raises these at the start of a session and asks in chat; answering there resolves them here.${LIVE ? "" : " This snapshot is read-only: click an answer, or press Enter on it, to open its command to copy."}</p>
  ${entries.map(({ p, i }) => `<div class="pask" data-pending="${esc(p.id)}"><div class="tx"><span class="pkind">${esc(PKIND[p.kind] || p.kind)}</span><p>${ptext(p.text)}</p>${p.src ? `<span class="prov">${esc(p.src)}</span>` : ""}</div><div class="acts">${pendingActions(P, p).map(({ a, j }, k) => pendingAction(a, i, j, k)).join("")}</div></div>`).join("")}</section>`;
}
// A request for the agent, in the project's language: audit the project and propose its pages.
function auditPrompt(P) {
  const pt = (P.lang || model.lang) === "pt";
  return pt
    ? "Audite este projeto para o kondo: leia o README, a pasta docs, o código e os cartões, e proponha o Overview, as Personas, o Glossário, a Arquitetura e as Practices do projeto em .kondo/project/. Tudo entra como proposta; eu confirmo por seção."
    : "Audit this project for kondo: read the README, the docs folder, the code and the cards, and propose the Overview, Personas, Glossary, Architecture and the project's Practices in .kondo/project/. Everything comes in as a proposal; I confirm it section by section.";
}
function projectEmpty(P) {
  const prompt = auditPrompt(P);
  return `<section class="pempty ppanel"><h2>Nothing recorded for this project yet</h2><p>The Project holds what is true for every card: the goal, who uses it, the words to use, the guidelines, the architecture and how to implement. The agent fills it in with an audit:</p>
  <ol class="pol"><li>It reads the README, the docs, the code and the cards.</li><li>It proposes the Overview, Personas, Glossary, Architecture and this project's Practices in <code>.kondo/project/</code>.</li><li>Everything comes in as a proposal. You confirm it section by section, here or in chat; a rule becomes active only with your words.</li></ol>
  <div class="line"><button type="button" class="btn primary" data-copy="${esc(prompt)}" data-copy-msg="Prompt copied · paste it in chat" data-tip="${esc(`Copies a request for the agent:\n${prompt}`)}">Copy prompt</button><span class="sm">Paste it in chat to start the audit.</span></div></section>`;
}
// A compact notice while the project was never audited and already has cards.
function auditNotice(P) {
  if ((P.overview && P.overview.audit) || !ITEMS().length) return "";
  const prompt = auditPrompt(P);
  return `<div class="paudit" role="status"><span><b>Not audited yet.</b> What is here was not read from the README, docs and code; the agent proposes the rest with an audit.</span><button type="button" class="btn sml" data-copy="${esc(prompt)}" data-copy-msg="Prompt copied · paste it in chat" data-tip="${esc(`Copies a request for the agent:\n${prompt}`)}">Copy prompt</button></div>`;
}
function projectPage() {
  const P = PJ();
  const head = '<div class="phead"><h1>Project</h1><p>What holds for every card. The agent keeps these pages current while it works; you step in when something is about to become a rule, when two things contradict, or when something was inferred.</p></div>';
  if (P.empty) return `<div class="ppage">${head}${needsYou(pendingFor("project"))}${projectEmpty(P)}${(P.practices || []).length ? practicesSec(P) : ""}</div>`;
  const n = { overview: "", personas: (P.personas || []).length, glossary: (P.glossary || []).length, rules: (P.rules || []).filter((r) => r.state !== "retired").length, arch: "", practices: (P.practices || []).filter((r) => !r.off).length, files: (P.files || []).length };
  const show = (k) => E.psec === "all" || E.psec === k;
  const R = { overview: overviewSec, personas: personasSec, glossary: glossarySec, rules: rulesSec, arch: archSec, practices: practicesSec, files: filesSec };
  const audit = P.overview && P.overview.audit;
  const side = `<nav class="pside" aria-label="Project sections"><button type="button" data-act="psec" data-v="all"${E.psec === "all" ? ' aria-current="true"' : ""}>All</button>${PSECS.map(([k, l]) => `<button type="button" data-act="psec" data-v="${k}"${E.psec === k ? ' aria-current="true"' : ""}>${l}<span class="c">${n[k]}</span></button>`).join("")}${audit ? `<p class="foot">Last audit ${esc(fmt(audit.date) || audit.date || "")}${audit.sha ? ` · <code>${esc(String(audit.sha).slice(0, 7))}</code>` : ""}</p>` : ""}</nav>`;
  return `<div class="ppage">${head}${auditNotice(P)}${needsYou(pendingFor("project"))}<div class="pcols">${side}<div class="pmain">${PSECS.filter(([k]) => show(k)).map(([k]) => R[k](P)).join("")}</div></div></div>`;
}

// ---------- one queue of what waits for the user: Project and Library ----------
// DATA.project.pending already carries the Library items (contract 11.2); library.pending may also hold some
// that are not there yet. One list, deduplicated, so the counters and the indices the buttons use agree.
const LIB_KINDS = new Set(["component", "foundation", "gone", "token-out-of-scope"]);
function pendingAll() {
  const own = PJ().pending || [];
  const key = (p) => `${p.kind}:${p.id}`;
  const seen = new Set(own.map(key));
  return [...own, ...(LB().pending || []).filter((p) => !seen.has(key(p)))];
}
const pendingFor = (page) => pendingAll().map((p, i) => ({ p, i })).filter(({ p }) => page !== "library" || LIB_KINDS.has(p.kind));

// ---------- library page ----------
// DATA.library (contract in .kondo/refs/kondo-2.0-project.md 11.2). A ledger without it reads as an empty Library.
// Foundations are drawn from their value only; the board never runs project code and never loads a file:
// a screenshot shows when the payload brings it as a data: image, else its path and commit.
const NO_LIBRARY = { foundations: [], components: [], pending: [] };
const LB = () => {
  const l = { ...NO_LIBRARY, ...(model.library || {}) };
  return { foundations: Array.isArray(l.foundations) ? l.foundations : [], components: Array.isArray(l.components) ? l.components : [], pending: Array.isArray(l.pending) ? l.pending : [] };
};
const LKINDS = [["all", "All"], ["foundations", "Foundations"], ["components", "Components"]];
const FKIND = { color: "Color", space: "Spacing", type: "Type", radius: "Radius", other: "Token" };
// Values that go into a style attribute: only plain CSS values, never a url(), a ; or a brace.
const safeColor = (v) => {
  const s = String(v || "").trim();
  return /^#[0-9a-f]{3,8}$/i.test(s) || /^(rgba?|hsla?|oklch|oklab|lab|lch|hwb)\([0-9a-z.,%\s/+-]*\)$/i.test(s) || /^[a-z]{3,20}$/i.test(s) ? s : "";
};
const safeLen = (v) => {
  const m = String(v || "").trim().match(/^(-?\d*\.?\d+)(px|rem|em|%)?$/i);
  if (!m) return null;
  const n = Number(m[1]);
  const u = (m[2] || "px").toLowerCase();
  return { css: `${n}${u}`, px: u === "rem" || u === "em" ? n * 16 : u === "%" ? null : n };
};
const safeFont = (v) => (/^[\w\s,"'./%-]{1,120}$/.test(String(v || "")) ? String(v) : "");
const isDataImg = (s) => /^data:image\/(png|jpeg|webp);base64,[a-z0-9+/=]+$/i.test(String(s || ""));
// 2.4 fields (contract 7 of .kondo/refs/kondo-2.4-library.md) are read defensively: absent or of the wrong type
// reads as empty, so a 2.3 payload draws exactly as before.
const lstr = (v) => (typeof v === "string" ? v : typeof v === "number" ? String(v) : "");
const larr = (v) => (Array.isArray(v) ? v : []);
// A long value (a data-URI of 2 KB) shows its first 60 characters and its size, never in full (3.4).
// Each value is judged by itself: clipped/bytes describe only the value they come with. Shapes read:
// - f.value with f.clipped / f.bytes (the default value);
// - f.values[theme] as a string (clipped/bytes at the top level then describe "default" only), or as an
//   object { text | value, clipped, bytes } (the per-theme shape);
// - a text the core already cut, ending in "… (2.1 KB)".
const LONG_VALUE = 120;
const kb = (n) => (n >= 1024 ? `${(n / 1024).toFixed(1)} KB` : `${n} B`);
const CUT_MARK = /…\s*\((\d+(?:[.,]\d+)?\s?(?:B|KB|MB))\)$/;
function tval(raw, meta) {
  const m = meta && typeof meta === "object" ? meta : {};
  const text = lstr(raw);
  const mark = text.match(CUT_MARK);
  // A cut value is always its first 60 characters plus the size: a flag on a shorter text belongs to another value.
  const clipped = (m.clipped === true && text.length > 60) || Boolean(mark) || text.length > LONG_VALUE;
  const bytes = Number(m.bytes);
  const size = Number.isFinite(bytes) && bytes > 0 ? kb(bytes) : mark ? mark[1] : kb(text.length);
  return { text, clipped, size, shown: clipped ? text.replace(CUT_MARK, "").slice(0, 60) : text };
}
const ownVal = (f) => tval(f.value, f);
function lvalue(t, cls = "") {
  if (!t.clipped) return `<code${cls ? ` class="${cls}"` : ""}>${esc(t.text)}</code>`;
  return `<code class="${cls ? `${cls} ` : ""}lclip" title="${esc(`Clipped: the full value has ${t.size}`)}">${esc(t.shown)}…</code><span class="lsize">${esc(t.size)}</span>`;
}
const tipVal = (t) => (t.clipped ? `${t.shown}… (${t.size})` : t.text);
function foundationSample(f, t = ownVal(f)) {
  const v = t.text;
  // A long value is never drawn as a sample; a url() (data-URI included) never passes the safe* checks below.
  if (t.clipped) return `<span class="lvalbox">${lvalue(t, "lval")}</span>`;
  if (f.kind === "color") {
    const cs = v.split(/\s*[|·]\s*|\s{2,}/).map(safeColor).filter(Boolean).slice(0, 6);
    if (!cs.length) return `<code class="lval">${esc(v)}</code>`;
    return `<span class="lsw">${cs.map((c) => `<span style="background:${esc(c)}" title="${esc(c)}"></span>`).join("")}</span>`;
  }
  if (f.kind === "space") {
    const l = safeLen(v);
    if (!l || l.px === null) return `<code class="lval">${esc(v)}</code>`;
    return `<span class="lspace"><span style="width:${Math.max(2, Math.min(220, l.px))}px"></span></span>`;
  }
  if (f.kind === "radius") {
    const l = safeLen(v);
    return l ? `<span class="lradius" style="border-radius:${esc(l.css)}"></span>` : `<code class="lval">${esc(v)}</code>`;
  }
  if (f.kind === "type") {
    const font = safeFont(v);
    const prop = /\d(px|rem|em)/.test(font) ? "font" : "font-family";
    return `<span class="ltype"${font ? ` style="${prop}:${esc(font)}"` : ""}>Aa · The quick brown fox</span>`;
  }
  return `<code class="lval">${esc(v)}</code>`;
}
// values: { default, dark?, light?, … }, default first. A string or an object { text | value, clipped, bytes }.
function themeValues(f) {
  const vals = f.values && typeof f.values === "object" && !Array.isArray(f.values) ? f.values : {};
  const out = [];
  for (const [k, raw] of Object.entries(vals)) {
    if (!k) continue;
    const obj = raw && typeof raw === "object" && !Array.isArray(raw);
    // Section 7: bytesByTheme { theme: bytes } and clippedThemes [theme]; else the object's own fields, else
    // (for the default) the top-level clipped/bytes; the "… (2.1 KB)" mark in the text stays a fallback.
    const byB = f.bytesByTheme && typeof f.bytesByTheme === "object" ? f.bytesByTheme[k] : undefined;
    const byC = Array.isArray(f.clippedThemes) ? f.clippedThemes.includes(k) : undefined;
    const base = obj ? raw : k === "default" ? f : {};
    const meta = { clipped: byC !== undefined ? byC : base.clipped, bytes: byB !== undefined ? byB : base.bytes };
    const t = tval(obj ? (raw.text !== undefined ? raw.text : raw.value) : raw, meta);
    if (t.text) out.push([k, t]);
  }
  return out.sort(([a], [b]) => (a === "default" ? -1 : b === "default" ? 1 : 0));
}
// A single-theme token with no visual sample (clipped, or kind other) shows its value once, in the top area.
const noSample = (f) => themeValues(f).length < 2 && (f.kind === "other" || (themeValues(f)[0] ? themeValues(f)[0][1] : ownVal(f)).clipped);
function foundationShot(f) {
  const th = themeValues(f);
  if (th.length < 2) return foundationSample(f, th.length ? th[0][1] : ownVal(f));
  // One sample per theme, side by side, each with its theme name; the value in the board's tooltip, which
  // also opens on focus (keyboard) and on tap (touch).
  return `<span class="lthemes">${th.map(([k, t]) => `<span class="lth" tabindex="0" data-theme-name="${esc(k)}" data-tip="${esc(`${k}: ${tipVal(t)}`)}" aria-label="${esc(`${k}: ${tipVal(t)}`)}">${foundationSample(f, t)}<span class="lthn">${esc(k)}</span></span>`).join("")}</span>`;
}
function componentShot(c) {
  if (isDataImg(c.shot)) return `<button type="button" class="lshotbtn" data-act="shot" data-src="${esc(c.shot)}" data-cap="${esc(`${c.name || c.id}${c.shotSha ? ` @${c.shotSha}` : ""}`)}"${c.shotPath ? ` data-path="${esc(c.shotPath)}"` : ""}${c.shotStale === true ? ' data-stale="1"' : ""}${c.shotCommitMissing === true ? ' data-nocommit="1"' : ""} aria-label="Open the screenshot of ${esc(c.name || c.id)}"><img src="${esc(c.shot)}" alt=""></button>`;
  if (c.shot) return `<span class="lnoshot"><span class="sm">screenshot</span><code>${esc(c.shot)}</code></span>`;
  if (isGone(c)) return '<span class="lnoshot"><span class="sm">Gone from code · no screenshot</span></span>';
  return '<span class="lnoshot"><span class="sm">No screenshot yet. The agent takes one during the Definition of done.</span></span>';
}
const libName = (id) => {
  const L = LB();
  const x = [...L.components, ...L.foundations].find((e) => e.id === id);
  return x ? x.name || x.id : id;
};
const cardRef = (id) => (BY[id] ? `<button type="button" class="lcref" data-open="${esc(id)}">${esc(cut(BY[id].title, 34))}</button>` : `<code>${esc(id)}</code>`);
const GONE_WHY = new Set(["file", "selector"]);
const goneReason = (e) => (GONE_WHY.has(e.goneReason) ? e.goneReason : "");
const isGone = (e) => Boolean(e.gone) || Boolean(goneReason(e));
function libBadges(e) {
  const out = [];
  // What needs attention first: gone, proposed, retired, avoid; then New and the screenshot state.
  const why = goneReason(e);
  if (why) out.push(`<span class="pchip over" title="${why === "selector" ? "The file exists, but the selector no longer appears in it" : "The file no longer exists"}">Gone from code · ${why === "selector" ? "selector" : "file"}</span>`);
  else if (e.gone) out.push(pchip("over", "Gone from code"));
  if (e.state === "proposed") out.push(pchip("attn", "Proposed"));
  if (e.state === "retired") out.push(pchip("", "Retired"));
  if (e.avoid) out.push(pchip("attn", `Avoid → ${libName(e.avoid)}`));
  if (e.isNew) out.push(pchip("act", "New"));
  if (e.shotStale === true) out.push('<span class="pchip attn lstale" title="The component changed after the commit of its screenshot">Old screenshot</span>');
  if (e.shotCommitMissing === true) out.push('<span class="pchip" title="The commit of the screenshot is not in this history (shallow clone or copied ledger)">Screenshot commit not found</span>');
  return out.join("");
}
function foundationCard(f) {
  const col = typeof f.col === "number" && Number.isFinite(f.col) && f.col > 0 ? `:${f.col}` : "";
  const scope = lstr(f.scope);
  const areas = larr(f.areas).map(lstr).filter(Boolean);
  return `<article class="ppanel lcard ${isGone(f) ? "gone " : ""}${f.state === "retired" ? "retired" : ""}" data-lib="${esc(f.id)}"><div class="lshot">${foundationShot(f)}<span class="cap">value read from CSS</span></div>
  <div class="lbd"><div class="lt"><b>${esc(f.name || f.id)}</b><span class="sp"></span>${libBadges(f)}</div><div class="lmeta"><span class="pkind">${esc(FKIND[f.kind] || "Token")}</span>${noSample(f) ? "" : lvalue(ownVal(f))}</div>
  ${f.avoid ? `<p class="sm">Use <b>${esc(libName(f.avoid))}</b> instead.</p>` : ""}
  <div class="lpath"><code>${esc(f.file || "")}${f.line ? `:${esc(String(f.line))}${col}` : ""}</code>${scope ? `<span class="lscope" title="Token declared outside :root, in this scope">scope <code>${esc(scope)}</code></span>` : ""}</div>${areas.length ? `<div class="lm">${scopeChips(areas)}</div>` : ""}</div></article>`;
}
// How to use a component (4.1): variants and states as chips with the selector in the tooltip, the rules by
// force, the invalid combinations, and the routes where it appears, as text to copy (the board never opens them).
const FORCES = [["must", "MUST", "do"], ["should", "SHOULD", "do"], ["must not", "MUST NOT", "dont"], ["should not", "SHOULD NOT", "dont"]];
const forceCls = (f) => `f-${f.replace(" ", "")}`;
function libChips(label, list, key) {
  const xs = larr(list).filter((x) => x && typeof x === "object" && lstr(x.name));
  if (!xs.length) return "";
  return `<div class="lchips" data-lfield="${label.toLowerCase()}"><span class="lk">${label}</span><span class="litems">${xs.map((x) => `<span class="pchip lvar" tabindex="0" data-tip="${esc(lstr(x[key]))}" aria-label="${esc(`${lstr(x.name)}: ${lstr(x[key])}`)}">${esc(lstr(x.name))}</span>`).join("")}</span></div>`;
}
function libRules(c) {
  const rules = larr(c.rules).filter((r) => r && typeof r === "object" && lstr(r.text) && FORCES.some(([f]) => f === r.force));
  if (!rules.length) return "";
  const col = (side, title) => {
    const rs = FORCES.filter(([, , s]) => s === side).flatMap(([f, tag]) => rules.filter((r) => r.force === f).map((r) => `<li><span class="lforce ${forceCls(f)}">${tag}</span><span>${ptext(r.text)}</span></li>`));
    return rs.length ? `<div class="l${side}"><span class="lk">${title}</span><ul>${rs.join("")}</ul></div>` : "";
  };
  return `<div class="lrules">${col("do", "Do")}${col("dont", "Don't")}</div>`;
}
function libNever(c) {
  const xs = larr(c.never).map(lstr).filter(Boolean);
  return xs.length ? `<div class="lnever"><span class="lk">Never</span><span class="litems">${xs.map((x) => `<code>${esc(x)}</code>`).join("")}</span></div>` : "";
}
function libAppears(c) {
  const xs = larr(c.appears).map(lstr).filter(Boolean);
  if (!xs.length) return "";
  return `<div class="lappears"><span class="lk">Appears on</span><span class="litems">${xs.map((x) => `<button type="button" class="lroute" data-copy="${esc(x)}" data-copy-msg="Route copied" aria-label="${esc(`Copy route ${x}`)}" title="Copy the route (the board does not open it)"><code>${esc(x)}</code></button>`).join("")}</span></div>`;
}
function goneNote(c) {
  const why = goneReason(c);
  const sel = lstr(c.selector);
  if (why === "selector") return `<p class="sm lnote over">The file exists, but the selector${sel ? ` <code>${esc(sel)}</code>` : ""} no longer appears in it. The agent looks for where it went.</p>`;
  return `<p class="sm lnote over">The path no longer exists.${c.movedTo ? ` Move to <code>${esc(c.movedTo)}</code>` : c.possibleMatch ? ` Possible match: <code>${esc(Array.isArray(c.possibleMatch) ? c.possibleMatch.join(", ") : c.possibleMatch)}</code>` : " The agent looks for where it went."}</p>`;
}
function componentCard(c) {
  const uses = larr(c.uses).map(lstr).filter(Boolean);
  const areas = larr(c.areas).map(lstr).filter(Boolean);
  const sel = lstr(c.selector);
  return `<article class="ppanel lcard ${isGone(c) ? "gone" : ""} ${c.state === "retired" ? "retired" : ""}" data-lib="${esc(c.id)}"><div class="lshot">${componentShot(c)}${c.shotSha ? `<span class="cap">@${esc(String(c.shotSha).slice(0, 7))}</span>` : ""}</div>
  <div class="lbd"><div class="lt"><b>${esc(c.name || c.id)}</b><span class="sp"></span>${libBadges(c)}</div>
  ${c.avoid ? `<p class="sm lnote">Use <b>${esc(libName(c.avoid))}</b> instead.</p>` : ""}
  ${isGone(c) ? goneNote(c) : ""}
  ${c.useFor || c.notFor ? `<p class="luse">${c.useFor ? `<span>Use for</span> ${ptext(c.useFor)}` : ""}${c.useFor && c.notFor ? " · " : ""}${c.notFor ? `<span>not for</span> ${ptext(c.notFor)}` : ""}</p>` : ""}
  ${libChips("Variants", c.variants, "selector")}${libChips("States", c.states, "trigger")}${libRules(c)}${libNever(c)}${libAppears(c)}<div class="lpath"><code>${esc(c.path || "")}</code>${sel ? `<code class="lsel" title="Selector">${esc(sel)}</code>` : ""}</div>
  <div class="lm"><span class="sm">${uses.length ? `${pl(uses.length, "use")}:` : "No reuse recorded yet"}</span>${uses.slice(0, 4).map(cardRef).join("")}${uses.length > 4 ? `<span class="sm">+${uses.length - 4}</span>` : ""}</div>
  ${c.card || areas.length ? `<div class="lm">${scopeChips(areas)}${c.card ? `<span class="prov">registered by ${cardRef(c.card)}</span>` : ""}</div>` : ""}</div></article>`;
}
const libHay = (e) => [e.id, e.name, e.path, e.file, lstr(e.value), e.useFor, e.notFor, e.kind, ...larr(e.areas).map(lstr), lstr(e.selector), lstr(e.scope), ...larr(e.variants).flatMap((x) => (x ? [lstr(x.name), lstr(x.selector)] : [])), ...larr(e.states).flatMap((x) => (x ? [lstr(x.name), lstr(x.trigger)] : [])), ...larr(e.appears).map(lstr)].join(" ").toLowerCase();
function libGrid() {
  const L = LB();
  const q = E.lq.trim().toLowerCase();
  const hit = (e) => !q || libHay(e).includes(q);
  const fs = E.lkind === "components" ? [] : L.foundations.filter(hit);
  const cs = E.lkind === "foundations" ? [] : L.components.filter(hit);
  if (!fs.length && !cs.length) return `<p class="sm lnone">Nothing matches${q ? ` “${esc(E.lq.trim())}”` : ""}.</p>`;
  return `${fs.length ? `<h2 class="lgh">Foundations <span class="sm">${fs.length}</span></h2><div class="lgrid">${fs.map(foundationCard).join("")}</div>` : ""}${cs.length ? `<h2 class="lgh">Components <span class="sm">${cs.length}</span></h2><div class="lgrid">${cs.map(componentCard).join("")}</div>` : ""}`;
}
function libraryAuditPrompt() {
  const pt = (PJ().lang || model.lang) === "pt";
  return pt
    ? "Monte a Library deste projeto para o kondo: leia o CSS de tokens (cores, espaçamento, tipografia, raio) com `kondo library tokens <arquivo.css>` e registre os componentes de interface que já existem em .kondo/library.md, cada um com o caminho, quando usar e quando não usar. Tudo entra como proposta; eu confirmo."
    : "Build this project's Library for kondo: read the token CSS (colors, spacing, type, radius) with `kondo library tokens <file.css>` and register the interface components that already exist in .kondo/library.md, each with its path, when to use it and when not to. Everything comes in as a proposal; I confirm it.";
}
function libraryEmpty() {
  const prompt = libraryAuditPrompt();
  return `<section class="pempty ppanel"><h2>The Library is empty</h2><p>The Library lists what already exists in the code, so the agent reuses it instead of creating it again: visual foundations (colors, spacing, type, radius) and interface components. The agent fills it in with an audit:</p>
  <ol class="pol"><li>It reads the token CSS with <code>kondo library tokens &lt;file.css&gt;</code>.</li><li>It registers the components that already exist, each with its path and when to use it.</li><li>Everything comes in as a proposal; you confirm it here or in chat. New components are added when a card that creates them is checked.</li></ol>
  <div class="line"><button type="button" class="btn primary" data-copy="${esc(prompt)}" data-copy-msg="Prompt copied · paste it in chat" data-tip="${esc(`Copies a request for the agent:\n${prompt}`)}">Copy prompt</button><span class="sm">Paste it in chat to start the audit.</span></div></section>`;
}
function libraryPage() {
  const L = LB();
  const head = '<div class="phead"><h1>Library</h1><p>What already exists in the code, to reuse: visual foundations and components, in <code>.kondo/library.md</code>. Each entry points to a file and says when to use it; the code stays the source. Component pictures are screenshots the agent takes during the check, with the commit. The board never runs project code.</p></div>';
  const needs = needsYou(pendingFor("library"));
  if (!L.foundations.length && !L.components.length) return `<div class="ppage lpage">${head}${needs}${libraryEmpty()}</div>`;
  const n = { all: L.foundations.length + L.components.length, foundations: L.foundations.length, components: L.components.length };
  const filters = `<div class="lfilters" role="group" aria-label="Show">${LKINDS.map(([k, l]) => `<button type="button" class="lfil" data-act="lkind" data-v="${k}" aria-pressed="${E.lkind === k}">${l} <span class="c">${n[k]}</span></button>`).join("")}<span class="sp"></span><label class="lsearch">${SEARCHICO}<input id="lq" type="search" value="${esc(E.lq)}" placeholder="Search: modal, tabs, color…" aria-label="Search the Library" autocomplete="off"></label></div>`;
  return `<div class="ppage lpage">${head}${needs}${filters}<div id="lgrid">${libGrid()}</div></div>`;
}

// ---------- definition of done (Building) and the build report (Review) ----------
// item.dod (contract 11.2), present from Building on. Missing reads as no check yet: the 2.0 checklist stays.
const dodOf = (it) => (it && it.dod && typeof it.dod === "object" ? it.dod : null);
const DOD_ROWS = [["tasks", "Tasks closed", "kondo"], ["tests", "Plan tests with evidence", "agent, recorded in kondo"], ["docs", "Design and Plan up to date", "kondo"], ["rules", "Project rules", "agent"], ["library", "Library reuse", "agent"], ["persona", "Persona journey", "agent, in the browser"]];
const DSTATE = { pass: ["ok", "✓", "pass"], fail: ["fail", "!", "fail"], pending: ["", "", "pending"], waived: ["waived", "–", "waived"] };
function dodRows(it) {
  const d = dodOf(it) || {};
  const rows = Array.isArray(d.rows) ? d.rows : [];
  return DOD_ROWS.map(([row, label, who]) => {
    const r = rows.find((x) => x && x.row === row) || {};
    return { row, label, who, state: DSTATE[r.state] ? r.state : "pending", sha: r.sha || "", evidence: r.evidence || "", why: r.why || "", detail: Array.isArray(r.detail) ? r.detail : [] };
  });
}
const dodMax = (d) => Number(d.maxChecks) || 3;
const dodPips = (d) => `<span class="dpips" aria-hidden="true">${Array.from({ length: dodMax(d) }, (_, i) => `<i class="${i < (Number(d.check) || 0) ? (i === (Number(d.check) || 0) - 1 && d.state === "checked" ? "o" : "f") : ""}"></i>`).join("")}</span>`;
function dodHead(d) {
  const n = Number(d.check) || 0;
  const of = `check ${n} of ${dodMax(d)}`;
  return {
    none: ["not checked yet", "", "The agent runs the check when the tasks close."],
    checking: [`${n ? of : "check"} · checking…`, "", "The agent is running the check now."],
    fixing: [`${of} · fixing`, "", "The check failed. Each failure became a fix task in the Plan; the agent is working on them."],
    pending: [`${of} · pending`, "", "A row could not run (no browser in the session, for example). The card stays in Building until it does or you send it marked incomplete."],
    needs_you: [`${of} · needs you`, "over", `${pl(dodMax(d), "check")} without passing. The agent stopped retrying: send it to Review marked incomplete, or keep it here.`],
    checked: [`${of} · passed`, "okc", "Every row passed on the latest commit. Ready for your Review."],
    incomplete: [`${of} · incomplete`, "over", d.incomplete || "Sent to Review with an incomplete check."],
  }[d.state] || ["not checked yet", "", ""];
}
// The 2.0 hints of the rows kondo computes (tasks, tests, docs): what is missing, in the row itself.
const DOD_HINT = { tasks: 0, tests: 1, docs: 2 };
function dodRow(it, r) {
  const [cls, icon, word] = DSTATE[r.state];
  const gate = DOD_HINT[r.row] !== undefined ? reviewChecks(it)[DOD_HINT[r.row]] : null;
  const hint = gate && !gate.ok && gate.hint && r.state !== "pass" && r.state !== "waived" ? ` <span class="sm">· ${gate.hint}</span>` : "";
  const prompt = r.row === "tests" && missingEvidence(it) ? `<div class="line">${promptBtn(it, "evidence")}</div>` : "";
  const c = taskCount(it);
  const t = testCount(it);
  const meta = r.row === "tasks" ? `${c.closed} of ${c.total}` : r.row === "tests" ? `${t.passed} of ${t.total}` : r.who;
  const tests = r.row === "tests" && testsOf(it).length ? `<ul class="tests">${testRows(it)}</ul>` : "";
  const more = r.detail.length || tests;
  return `<li class="drow d-${r.state} ${r.state === "pass" ? "ok" : ""}" data-row="${r.row}"><i class="${cls}" aria-hidden="true">${icon}</i><div class="exrow"><div class="dtop"><span>${r.label} <span class="exm">${esc(meta)}</span>${hint}</span><span class="dword ${cls}">${word}</span>${r.sha ? `<code class="dsha" title="Evidence recorded on this commit">@${esc(String(r.sha).slice(0, 7))}</code>` : ""}</div>
  ${r.state === "waived" ? `<p class="sm">Waived: ${ptext(r.why || "no reason recorded")}</p>` : ""}${r.evidence ? `<p class="dev">${ptext(r.evidence)}</p>` : ""}
  ${more ? `<details class="dmore" ${r.state === "fail" ? "open" : ""}><summary>${r.detail.length ? pl(r.detail.length, "detail") : "Show the tests"}</summary>${r.detail.length ? `<ul class="plain">${r.detail.map((x) => `<li>${ptext(x)}</li>`).join("")}</ul>` : ""}${tests}</details>` : ""}${prompt}</div></li>`;
}
function dodList(it) {
  const d = dodOf(it);
  const [state, cls, note] = dodHead(d);
  const rows = dodRows(it);
  const miss = rows.filter((r) => r.state !== "pass" && r.state !== "waived").length;
  return `<section class="exit" aria-label="Review when" data-dod="${esc(d.state || "none")}"><div class="exhd"><h3>Review when</h3><span class="${miss ? "" : "okc"}">${miss ? `${miss} missing` : "all set"}</span><span class="dstate ${cls}">Definition of done · ${esc(state)}</span><span class="sp"></span>${dodPips(d)}</div>${note ? `<p class="sm dnote1">${esc(note)}</p>` : ""}<ul class="readywhen">${rows.map((r) => dodRow(it, r)).join("")}</ul>
  <p class="sm exnote">Only written criteria fail the check: a Plan test, an active MUST rule, a duplicate component. Anything else a persona finds goes to the report without blocking. Evidence carries the commit; when the code changes, the row goes back to pending.</p></section>`;
}
// The card badge of section 6.3.
function dodBadge(it) {
  const d = dodOf(it);
  if (!d) return "";
  if (it.status === "review") return d.state === "incomplete" || d.incomplete ? `<i class="worktag warn" title="${esc(d.incomplete || "")}">Check incomplete</i>` : "";
  if (it.status !== "building") return "";
  const n = Number(d.check) || 0;
  const t = { checking: ["", "Checking"], fixing: ["warn", `Fixing · check ${n} of ${dodMax(d)}`], pending: ["warn", "Check pending"], needs_you: ["warn", "Needs you"], checked: ["", "Checked · ready for Review"] }[d.state];
  return t ? `<i class="worktag ${t[0]}">${t[1]}</i>` : "";
}
// A ready action from the payload: posted only when live and on the route it belongs to; else the command.
const itemRoute = (it, sub = "") => new RegExp(`^/api/items/${encodeURIComponent(it.id).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/${sub}`);
function readyBtn(a, okPath, attrs, cls, pre = "") {
  const tip = esc(`${pre}In chat: ${a.cmd || ""}`);
  if (LIVE && okPath) return `<button type="button" class="${cls}" ${attrs} data-tip="${tip}">${esc(a.label)}</button>`;
  return `<span class="pcmd" tabindex="0" data-tip="${tip}"><button type="button" class="${cls}" disabled>${esc(a.label)}</button></span>`;
}
// Building with a check: the primary is what dod.actions says (Check for review, Check again, Move to review,
// Send with incomplete check). "Move to review" without a route opens the delivery dialog, as before.
const isIncompleteAct = (a) => Boolean(a && a.api && a.api.body && a.api.body.incomplete);
function dodPrimary(it, d) {
  const acts = Array.isArray(d.actions) ? d.actions : [];
  if (!acts.length) return d.state === "checking" ? '<span><button type="button" class="btn primary big" disabled>Checking…</button></span>' : "";
  // What still blocks Review (the 2.0 gate hints), in the tip of every check action.
  const bl = reviewBlockers(it).filter((b) => !/still open/.test(b));
  const pre = bl.length ? `Not yet: ${bl.join(" · ")}\nSee “Review when” below.\n` : "";
  // Only actions[0] is the primary button; any extra actions go into the Actions menu.
  const a = acts[0];
  const cls = "btn primary big";
  // The move route needs a ref, a note and (incomplete) the reason: the delivery dialog asks for them.
  const inc = isIncompleteAct(a);
  if (inc || (!a.api && /move to review/i.test(a.label || ""))) {
    if (!LIVE) return `<span class="pacts">${readyBtn(a, false, "", cls, pre)}</span>`;
    return `<span class="pacts"><span data-tip="${esc(pre.trim())}"><button type="button" class="${cls}" data-act="${inc ? "deliver-incomplete" : "deliver"}" ${bl.length && !inc ? "disabled" : ""}>${esc(a.label)}</button></span></span>`;
  }
  return `<span class="pacts">${readyBtn(a, a.api && itemRoute(it).test(String(a.api.path || "")), `data-act="dod-act" data-i="0"`, cls, pre)}</span>`;
}

// Build report parts that come with the check (2.2 and 2.3).
const FKINDS = { breaks: ["breaks", "Breaks a criterion"], friction: ["friction", "Friction"], suggestion: ["suggestion", "Suggestion"] };
const FDECIDED = { fix: "Fix in this round: it becomes a task when the card goes back to Building", idea: "New idea, linked to this card", ignore: "Ignored" };
const personaName = (p) => {
  const x = (PJ().personas || []).find((y) => y.id === p || y.name === p);
  return x ? x.name : String(p || "Persona");
};
// file: the screenshot's path under .kondo/ (shotsPaths / shotPath), kept for copying when src is inline.
function shotThumb(src, cap, i, file = "") {
  if (isDataImg(src)) return `<button type="button" class="jshot" data-act="shot" data-src="${esc(src)}" data-cap="${esc(cap)}"${file ? ` data-path="${esc(file)}"` : ""} aria-label="Open screenshot ${i + 1}: ${esc(cap)}"><img src="${esc(src)}" alt=""><span class="n">${i + 1}</span></button>`;
  return `<button type="button" class="jshot ph" data-act="shot" data-src="${esc(src)}" data-cap="${esc(cap)}" aria-label="Screenshot ${i + 1}: ${esc(src)}"><span class="n">${i + 1}</span><code>${esc(String(src).split("/").pop())}</code></button>`;
}
function findingRow(it, ji, f, fi) {
  const k = FKINDS[f.kind] || ["suggestion", f.kind || "Finding"];
  const acts = Array.isArray(f.actions) ? f.actions : [];
  const ok = (a) => a.api && itemRoute(it, "findings/").test(String(a.api.path || ""));
  return `<div class="jfind ${f.decision ? "done" : ""}" data-finding="${esc(f.id)}"><span class="fk ${k[0]}">${esc(k[1])}</span><div class="fx"><p>${ptext(f.text)}</p>${f.cites ? `<span class="prov">cites <q>${esc(f.cites)}</q></span>` : ""}${f.decision ? `<span class="fdec">✓ ${esc(FDECIDED[f.decision] || f.decision)}</span>` : ""}</div>
  ${f.shot ? shotThumb(f.shot, f.text || "", 0, f.shotPath || "").replace('class="jshot', 'class="jshot fshot') : ""}${!f.decision && acts.length ? `<div class="acts">${acts.map((a, ai) => readyBtn(a, ok(a), `data-act="finding" data-j="${ji}" data-f="${fi}" data-k="${ai}"`, `btn sml${ai ? "" : " primary"}`)).join("")}</div>` : ""}</div>`;
}
function journeysBody(it, d) {
  const js = Array.isArray(d.journeys) ? d.journeys : [];
  const waived = dodRows(it).find((r) => r.row === "persona" && r.state === "waived");
  const note = '<p class="sm jsim">A persona-guided simulation, not user research: the agent uses the feature as the persona would, with her journey questions. Findings are worded neutrally.</p>';
  if (!js.length) return `${waived ? `<p class="sm">Waived: ${ptext(waived.why || "no reason recorded")}</p>` : '<p class="sm">No journey recorded on this delivery.</p>'}${note}`;
  return `${js.map((j, ji) => {
    const goal = j.goalMet === true ? pchip("ok", "Goal reached") : j.goalMet === false ? pchip("over", "Goal not reached") : pchip("", "Not run");
    const shots = (j.shots || []).filter(Boolean);
    return `<article class="jper"><div class="jhd"><span class="pav" aria-hidden="true">${esc(personaName(j.persona).slice(0, 1).toUpperCase())}</span><div><b>${esc(personaName(j.persona))}</b><div class="sm">${j.steps ? pl(Number(j.steps), "step") : "steps not recorded"}${j.check ? ` · check ${esc(String(j.check))}` : ""}</div></div><span class="sp"></span>${goal}</div>
    ${shots.length ? `<div class="jpath">${shots.map((s, i) => shotThumb(s, `${personaName(j.persona)} · step ${i + 1}`, i, (j.shotsPaths || [])[i] || "")).join("")}</div>` : ""}
    ${(j.findings || []).map((f, fi) => findingRow(it, ji, f, fi)).join("")}
    ${j.report ? `<p class="jrep sm">Report: <code>${esc(j.report)}</code> <button type="button" class="btn quiet sml" data-copy="${esc(`.kondo/${j.report}`)}" data-copy-msg="Path copied">Copy path</button></p>` : ""}</article>`;
  }).join("")}${note}`;
}
function rowSummary(it, row) {
  const r = dodRows(it).find((x) => x.row === row);
  const [cls, icon] = DSTATE[r.state];
  return { r, cls, icon };
}
// Review with a check: the report header, Try it yourself and the rows of 7.2.
function dodReport(it, d, row) {
  const inc = d.state === "incomplete" || Boolean(d.incomplete);
  const rules = rowSummary(it, "rules");
  const lib = rowSummary(it, "library");
  const per = rowSummary(it, "persona");
  const body = (s) => `${s.r.evidence ? `<p class="dev">${ptext(s.r.evidence)}</p>` : ""}${s.r.state === "waived" ? `<p class="sm">Waived: ${ptext(s.r.why || "no reason recorded")}</p>` : ""}${s.r.detail.length ? `<ul class="plain">${s.r.detail.map((x) => `<li>${ptext(x)}</li>`).join("")}</ul>` : ""}${s.r.sha ? `<p class="sm">on <code>${esc(String(s.r.sha).slice(0, 7))}</code></p>` : ""}` || '<p class="sm">Nothing recorded.</p>';
  const nf = (d.journeys || []).reduce((n, j) => n + (j.findings || []).length, 0);
  const tryIt = (d.tryIt || []).filter(Boolean);
  return {
    chip: inc ? pchip("over", "Check incomplete") : d.state === "checked" ? pchip("ok", "Check passed") : pchip("", "Check not finished"),
    banner: inc ? `<div class="rinc" role="status"><b>Sent with an incomplete check.</b> ${ptext(d.incomplete || "No reason recorded.")} Your call: approve as it is, or send it back.</div>` : "",
    tryIt: tryIt.length ? `<div class="rtry"><div class="peb">Try it yourself</div><ol>${tryIt.map((x) => `<li>${ptext(x)}</li>`).join("")}</ol></div>` : "",
    rows: `${row(rules.r.state === "pass" ? true : rules.r.state === "waived" ? "note" : false, "Project rules", rules.r.state, body(rules))}${row(lib.r.state === "pass" ? true : lib.r.state === "waived" ? "note" : false, "Library", lib.r.state, body(lib))}${row(per.r.state === "pass" ? true : per.r.state === "waived" ? "note" : false, "Persona journeys", `${pl((d.journeys || []).length, "persona")} · ${pl(nf, "finding")}`, journeysBody(it, d), true)}`,
    report: (d.journeys || []).map((j) => j.report).filter(Boolean)[0] || "",
  };
}

// ---------- dialogs: accept, move with reason, deliver, WIP, capture, merge, link, new idea ----------
function modal(html) {
  $("mbody").innerHTML = html;
  showModal("modal");
  const first = $("mbody").querySelector ? $("mbody").querySelector("input:not([type=hidden]):not([disabled]),textarea,select") : null;
  if (first && first.focus) first.focus();
}
const mhead = (title, eyebrow = "") => `<div class="around"><div>${eyebrow ? `<span class="micro">${esc(eyebrow)}</span>` : ""}<h2 id="mtitle" style="font-size:20px;margin-top:2px">${esc(title)}</h2></div><button type="button" class="iconbtn" data-act="modal-close" aria-label="Close">${XICO}</button></div>`;
const mfoot = (label, cli, cls = "primary") => `<div class="cmd" style="margin-top:16px"><span class="lbl">In chat</span><code>${esc(cli)}</code><button type="button" class="btn sml" data-copy="${esc(cli)}">Copy</button></div><p class="err" id="merr"></p><div class="actions" style="margin-top:14px;justify-content:flex-end"><button type="button" class="btn" data-act="modal-close">Cancel</button><button type="submit" class="btn ${cls} big">${esc(label)}</button></div>`;

function openAccept(id) {
  const it = BY[id];
  if (!LIVE) return showCmd(`Accept “${it.title}” to Shaping`, [CMD.accept(id), `kondo set ${id} --summary "<the problem, in one line>"`], "Accepting is your decision: the agent passes your words with --user-said.");
  modal(`<form data-form="accept" data-id="${esc(id)}"><div class="line" style="gap:12px">${ico(it, 40)}<div><span class="micro" style="color:var(--attn)">Accept to shaping</span><h2 id="mtitle" style="font-size:20px;margin-top:2px">${esc(it.title)}</h2></div></div>
  <p class="commit">Accepting means <b>“I commit to defining this”</b>. Discussing an idea never moves it; only this does, and only you can do it.</p>
  <label class="field">The problem, in one line<input name="summary" type="text" value="${esc(it.summary)}" maxlength="300" required></label>
  <label class="field">Area<select name="area"><option value="">Unsorted</option>${(model.areas || []).filter((a) => !a.retired).map((a) => `<option value="${esc(a.slug)}" ${a.slug === it.area ? "selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>
  <label class="field">New open questions (optional) <small class="muted">one per line · Shaping will ask you to answer them</small><textarea name="questions" placeholder="What has to be decided first?"></textarea></label>
  ${mfoot("Accept → Shaping", CMD.accept(id))}</form>`);
}
function openHold(it) {
  if (!LIVE) return showCmd("Put this card on hold", [CMD.hold(it.id)]);
  modal(`<form data-form="hold" data-id="${esc(it.id)}">${mhead("Put on hold", it.title)}
  <p class="sm" style="margin-top:8px">The card stays in ${SNAME[it.status]}${wipFor(it.status) ? " and still counts toward WIP" : ""}. Resume it before moving or merging.</p>
  <label class="field">Reason<input type="text" name="hold" required maxlength="400" placeholder="What are we waiting for?"></label>
  <label class="field">Resume when (optional)<input type="text" name="resumeWhen" maxlength="400" placeholder="What needs to happen first?"></label>
  ${mfoot("Put on hold", CMD.hold(it.id))}</form>`);
}
function openReason(it, to) {
  const canRework = it.status === "review" && to === "building";
  const archive = to === "archived";
  const title = archive ? `Archive “${cut(it.title, 50)}”?` : `Move back to ${SNAME[to]}?`;
  if (!LIVE) return showCmd(title, canRework ? [CMD.back(it.id, to), CMD.back(it.id, to, true)] : [CMD.back(it.id, to)], "Going back or archiving needs a reason in the Log.");
  modal(`<form data-form="reason" data-id="${esc(it.id)}" data-to="${to}">${mhead(title, `${SNAME[it.status]} → ${SNAME[to]}`)}
  <label class="field">${archive ? "Why are you setting it aside?" : "Why is it going back?"}<textarea name="note" required maxlength="300" placeholder="${archive ? "It stays searchable with its history." : "The agent reads this first."}"></textarea></label>
  ${canRework ? `<label class="field"><span class="chk"><input type="checkbox" name="rework"> Start a new rework round for this scope</span><small>Save the previous delivery, clear its tasks and reopen its tests for fresh evidence. Leave unchecked to keep the current Plan and progress.</small></label>` : ""}
  ${mfoot(archive ? "Archive" : `Back to ${SNAME[to]}`, CMD.back(it.id, to), archive ? "danger" : "primary")}</form>`);
}
function openDeliver(it, { scope = false, incomplete = false } = {}) {
  const open = tasksOf(it).map((t, i) => ({ ...t, n: i + 1 })).filter((t) => t.state === "todo" || t.state === "doing");
  const noEv = testsOf(it).filter((t) => t.state !== "passed" && t.state !== "kept").length;
  const cli = incomplete ? CMD.deliverIncomplete(it.id) : scope ? CMD.deliverScope(it.id, "review") : CMD.deliver(it.id);
  if (!LIVE && incomplete) return showCmd("Send with an incomplete check", [cli], "Only after the third failed check of the round, or with the persona journey pending: the reason goes with the delivery.");
  if (!LIVE) return showCmd(scope ? "Deliver the implemented scope" : `Move “${cut(it.title, 50)}” to Review`, [cli, cli.replace("commit:<sha>", "checkout")].map((cli) => open.length ? `${cli} ${open.map((t) => `--skip ${t.n}`).join(" ")} --why "<why the open tasks are not needed>"` : cli), "Review needs a delivery ref, a note on what was checked, every task done or skipped with a reason, and every test passed with evidence.");
  modal(`<form data-form="deliver" data-id="${esc(it.id)}" ${scope ? 'data-scope="1"' : ""}${incomplete ? ' data-incomplete="1"' : ""}>${mhead(incomplete ? "Send with an incomplete check" : scope ? "Deliver the implemented scope" : "Move to review", it.title)}
  ${incomplete ? `<p class="sm" style="margin-top:8px">The card goes to Review marked <b>Check incomplete</b>, with the reason. What did not pass goes with it; approving or sending it back is your call.</p><label class="field">Why send it incomplete?<textarea name="why" required maxlength="2000" placeholder="What did not pass, and why it can go to Review anyway"></textarea></label>` : ""}
  <p class="sm" style="margin-top:8px">Review needs a delivery ref, a note on what was checked${open.length ? `, the ${pl(open.length, "open task")} closed or skipped with a reason` : ""} and every test passed with evidence.</p>
  ${noEv ? `<div class="banner" style="margin-top:12px"><span><b>${pl(noEv, "test")} without evidence.</b> Only the agent records evidence (it runs the test). The move will be refused until then.</span>${promptBtn(it, "evidence")}</div>` : ""}
  ${scope ? `<label class="field"><span class="chk"><input type="checkbox" name="scopeOk" required> I choose to deliver what was implemented (the Plan describes it); what changed goes to a follow-up card</span></label>` : ""}
  <label class="field">Delivery ref <small class="muted">commit:&lt;sha&gt;, PR#n, tag:&lt;name&gt; or a URL</small><input name="ref" type="text" value="" placeholder="commit:abc1234" autocomplete="off"></label>
  <label class="field"><span class="chk"><input type="checkbox" name="checkout" data-act="checkout"> Review the local checkout without a commit</span><small>Changes after delivery will prevent approval until the work is verified again.</small></label>
  <label class="field"><span class="chk"><input type="checkbox" name="noRef" data-act="noref"> No ref (say why in the note)</span></label>
  <label class="field">What was checked<input name="note" type="text" required placeholder="One line: what you or the agent verified"></label>
  ${open.length ? `<label class="field">Skip the ${pl(open.length, "open task")}: why?<small class="muted">${open.map((t) => esc(cut(t.text, 60))).join(" · ")}</small><input name="skipWhy" type="text" required placeholder="Reason to skip"></label>` : ""}
  ${mfoot(incomplete ? "Send incomplete" : scope ? "Deliver this scope" : "Move to review", cli)}</form>`);
}
function openSupersede(it) {
  const first = followerOf(it);
  if (!LIVE) return showCmd("Archive as superseded", [CMD.supersede(it.id, first)], "The new card must exist first and should follow this one.");
  const fo = [...new Set(linksOf(it).filter((l) => l.role === "followed by").map((l) => l.id))];
  const others = ITEMS().filter((o) => o.id !== it.id && o.status !== "archived" && !fo.includes(o.id)).sort((a, b) => a.title.localeCompare(b.title));
  modal(`<form data-form="supersede" data-id="${esc(it.id)}">${mhead("Archive as superseded", it.title)}
  <p class="sm" style="margin-top:8px">This card is archived and the new card carries the changed Design forward. Only you make this call.</p>
  <label class="field">Superseded by<select name="by" required><option value="">Choose the new card…</option>${fo.length ? `<optgroup label="Follows this card">${fo.map((id) => `<option value="${esc(id)}" ${id === first ? "selected" : ""}>${esc(cut(BY[id].title, 60))} · ${SNAME[BY[id].status]}</option>`).join("")}</optgroup>` : ""}<optgroup label="Other cards">${others.map((o) => `<option value="${esc(o.id)}">${esc(cut(o.title, 60))} · ${SNAME[o.status]}</option>`).join("")}</optgroup></select></label>
  ${fo.length ? "" : `<p class="sm">No card follows this one yet. Ask the agent to propose it first. ${promptBtn(it, "followup")}</p>`}
  ${mfoot("Archive as superseded", CMD.supersede(it.id, first))}</form>`);
}
function openWip(it) {
  const tot = countIn("building");
  if (!LIVE) return showCmd("Start building over the WIP limit?", [CMD.start(it.id, true)]);
  modal(`<form data-form="wip" data-id="${esc(it.id)}">${mhead("Building is full", it.title)}
  <div class="line" style="gap:16px;margin-top:12px"><span class="wipn" style="--stage:var(--st-building)">${tot}/${LIM.wip}</span><p class="sm">Building is at its soft WIP limit (${LIM.wip}). Finishing or reviewing something first keeps work flowing. To start anyway, say why: it goes to the Log.</p></div>
  <label class="field">Why start it now?<input name="why" type="text" required placeholder="e.g. hotfix, blocks the release"></label>
  ${mfoot("Start anyway", CMD.start(it.id, true))}</form>`);
}
function openCapture(id = "", replace = null) {
  const owner = replace ? replace.owner : id;
  if (!LIVE) return showCmd(replace ? "Replace an entry" : "Capture memory", replace ? [CMD.replace(owner, replace.id, replace.type)] : [CMD.capture(id, "discussion"), CMD.capture(id, "watch"), CMD.capture(id, "decision")]);
  const old = replace ? (BY[owner].memory || []).find((m) => m.id === replace.id) : null;
  modal(`<form data-form="capture" ${replace ? `data-replaces="${esc(replace.id)}"` : ""}>${mhead(replace ? "Replace entry" : "Capture memory")}
  ${old ? `<p class="source" style="margin-top:8px"><s>${esc(old.text)}</s> <span class="mid">^${esc(old.id)}</span></p>` : ""}
  <label class="field">Save in<select name="owner" ${replace ? "disabled" : ""}>${replace ? "" : `<option value="">Unfiled · decide later</option>`}${cardOptions(owner)}</select></label>
  <label class="field">Type<select name="type">${MTYPES.map((t) => `<option value="${t}" ${(old ? old.type : "discussion") === t ? "selected" : ""}>${MNAME[t]}</option>`).join("")}</select></label>
  <label class="field">What should we remember?<textarea name="text" required maxlength="500" placeholder="Include the reason or trade-off. One point per entry. A discarded option starts with ✕."></textarea></label>
  <p class="sm" style="margin-top:12px">Only you create decisions: record one only if you made it. Unfiled entries stay out of agent briefs. This never changes the stage.</p>
  ${mfoot(replace ? "Save replacement" : "Save entry", replace ? CMD.replace(owner, replace.id, old ? old.type : "info") : CMD.capture(id, "discussion"))}</form>`);
}
function openPicker(it, kind) {
  const isMerge = kind === "merge";
  if (!LIVE) return showCmd(isMerge ? "Merge into…" : "Link…", isMerge ? [CMD.mergeDry(it.id), CMD.merge(it.id)] : [CMD.link(it.id, "related"), CMD.link(it.id, "follows")]);
  const targets = ITEMS().filter((o) => o.id !== it.id && o.status !== "archived" && !(isMerge && o.hold)).sort((a, b) => a.title.localeCompare(b.title));
  modal(`<form data-form="${isMerge ? "merge-plan" : "link"}" data-id="${esc(it.id)}">${mhead(isMerge ? "Merge into…" : "Link…", it.title)}
  <label class="field">${isMerge ? "Target card" : "Other card"}<select name="other" required><option value="">Choose a card…</option>${targets.map((o) => `<option value="${esc(o.id)}">${esc(cut(o.title, 60))} · ${SNAME[o.status]}</option>`).join("")}</select></label>
  ${isMerge ? '<div class="rule" style="margin:14px 0 0"><span><span class="pill">idea · shaping · ready</span> → <span class="pill m">content merges in · a Ready target goes back to Shaping</span></span><span><span class="pill">building · review · done</span> → <span class="pill f">this card follows it</span></span></div>' : `<label class="field">Type<select name="type"><option value="related">related · same subject, independent</option><option value="follows">follows · this card continues the other</option></select></label><label class="field">Why (one line)<input name="why" type="text" required></label>`}
  ${mfoot(isMerge ? "Show what changes" : "Link", isMerge ? CMD.mergeDry(it.id) : CMD.link(it.id))}</form>`);
}
function openMergeConfirm(it, into, plan) {
  const t = BY[into];
  modal(`<form data-form="merge" data-id="${esc(it.id)}" data-into="${esc(into)}">${mhead("Merge these two?")}
  <div class="mrg"><div class="mc">${ico(it, 24)}<b>${esc(cut(it.title, 60))}</b><span class="sm">${SNAME[it.status]}</span></div><span class="arrow">→</span><div class="mc keep">${ico(t, 24)}<b>${esc(cut(t.title, 60))}</b><span class="sm">${SNAME[t.status]}</span></div></div>
  <h4 class="micro muted" style="margin-bottom:6px">What changes (dry run)</h4><ul class="plan">${(plan.changes || []).map((c) => `<li>${esc(c)}</li>`).join("") || `<li>${esc(plan.rule || "")}</li>`}</ul>
  ${mfoot("Merge", CMD.merge(it.id, into))}</form>`);
}
function openNew() {
  if (!LIVE) return showCmd("New idea", [CMD.new()], "New cards start as ideas.");
  modal(`<form data-form="new">${mhead("New idea")}
  <p class="sm" style="margin-top:8px">New cards start as ideas, outside the board. Accept one into Shaping when you commit to defining it.</p>
  <label class="field">Title<input name="title" type="text" required maxlength="200"></label>
  <label class="field">Id <small class="muted">derived from the title</small><input name="id" type="text" placeholder="my-idea" pattern="[a-z0-9][a-z0-9-]*"></label>
  <label class="field">Summary (one line)<input name="summary" type="text" required maxlength="300"></label>
  <label class="field">Area<select name="area"><option value="">Unsorted</option>${(model.areas || []).filter((a) => !a.retired).map((a) => `<option value="${esc(a.slug)}">${esc(a.name)}</option>`).join("")}</select></label>
  ${mfoot("Create idea", CMD.new())}</form>`);
}
function openArea(it) {
  if (!LIVE) return showCmd("Change the area", [`kondo set ${it.id} --area <slug>`]);
  modal(`<form data-form="area" data-id="${esc(it.id)}">${mhead("Area", it.title)}
  <label class="field">Area<select name="area"><option value="">Unsorted</option>${(model.areas || []).filter((a) => !a.retired).map((a) => `<option value="${esc(a.slug)}" ${a.slug === it.area ? "selected" : ""}>${esc(a.name)} · ${esc(a.purpose)}</option>`).join("")}</select></label>
  ${mfoot("Save", CMD.set(it.id, "area", it.area || "<slug>"))}</form>`);
}
function openAsk(it) {
  if (!LIVE) return showCmd("Add an open question", [CMD.ask(it.id)], "Usually the agent asks while you talk; the answer becomes your decision.");
  modal(`<form data-form="ask" data-id="${esc(it.id)}">${mhead("Add an open question", it.title)}
  <label class="field">What has to be decided?<input type="text" name="question" required maxlength="300"></label>
  <label class="field">Suggested answers <small class="muted">separated by |  (optional)</small><input type="text" name="options"></label>
  ${mfoot("Add question", CMD.ask(it.id))}</form>`);
}
function openPlan(it) {
  const text = hasPlan(it) && it.plan.key && model.docs ? model.docs[it.plan.key] || "" : "";
  $("brbody").innerHTML = `<div class="around"><h2 id="brtitle">${esc((it.plan && it.plan.file) || "plan.md")}</h2><button type="button" class="iconbtn" data-act="brief-close" aria-label="Close">${XICO}</button></div><pre class="brief planpre" tabindex="0">${esc(text)}</pre>`;
  showModal("brief");
}

// ---------- moves (one place for buttons and drag and drop) ----------
function requestMove(it, to, origin) {
  if (!it || it.status === to) return;
  if (it.hold) return toast("Resume this card before moving it.", { kind: "error" });
  if (!(it.allowedMoves || []).includes(to)) {
    toast(`${SNAME[it.status]} → ${SNAME[to]} is not a step kondo allows. ${RULE[to] || ""}`, { kind: "error" });
    return;
  }
  if (it.status === "idea" && to === "shaping") return openAccept(it.id);
  if ((it.backMoves || []).includes(to)) return openReason(it, to);
  if (to === "review") return openDeliver(it);
  if (to === "done") return approve(it, origin);
  if (to === "building" && it.status === "ready" && countIn("building") >= LIM.wip) return openWip(it);
  const cli = to === "building" ? CMD.start(it.id) : to === "idea" ? CMD.reopen(it.id) : `kondo move ${it.id} ${to}`;
  if (!LIVE) return showCmd(`Move to ${SNAME[to]}`, [cli]);
  return moveNow(it, to, { to }, { msg: `Moved to ${SNAME[to]}` });
}
function approve(it, origin) {
  if (it.hold) return toast("Resume this card before approving it.", { kind: "error" });
  if (it.checkoutChanged) return openReason(it, "building");
  if (!LIVE) return showCmd(`Approve “${cut(it.title, 50)}”`, [CMD.approve(it.id)], "Approval is yours: in chat, the agent passes your words with --user-said.");
  return moveNow(it, "done", { to: "done" }, {
    msg: `Approved · ${cut(it.title, 40)}`,
    // After the re-render the old element is gone: celebrate on the card where it now sits (Done), or on
    // the detail's header when the card is open, waiting a frame for the new layout.
    after: () => requestAnimationFrame(() => {
      const sel = `.kcard[data-card="${CSS.escape(it.id)}"]`;
      const card = document.querySelector(`#view ${sel}`);
      const detail = document.querySelector("#detail[open] #dtitle");
      const target = detail && detail.offsetParent ? detail : card;
      if (card && !detail) card.scrollIntoView({ block: "nearest", inline: "nearest" });
      requestAnimationFrame(() => confetti(target && target.isConnected ? target : (origin && origin.isConnected ? origin : null)));
    }),
  });
}

// ---------- events ----------
function formData(form) {
  const out = {};
  for (const el of form.elements) {
    if (!el.name) continue;
    out[el.name] = el.type === "checkbox" ? el.checked : el.value;
  }
  return out;
}
const ACT = {
  tab: (el) => {
    E.tab = el.dataset.v;
    E.health = false;
    hideTip();
    setHash(PAGES.includes(E.tab) ? E.tab : "");
    render();
    if (E.tab === "memory") mpRecall();
  },
  theme: () => {
    const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    document.documentElement.dataset.theme = next;
    storeSet("kondo-theme", next);
  },
  health: () => {
    E.health = !E.health;
    renderNav();
    healthPop();
  },
  area: (el) => {
    E.area = el.dataset.v;
    render();
  },
  hl: (el) => {
    E.hl = E.hl === el.dataset.v ? "" : el.dataset.v;
    render();
  },
  lanes: () => {
    E.lanes = !E.lanes;
    saveUI();
    flip(render);
    toast(E.lanes ? "Grouped by area" : "Lanes off");
  },
  lane: (el) => {
    const k = el.dataset.v;
    E.laneOff.has(k) ? E.laneOff.delete(k) : E.laneOff.add(k);
    saveUI();
    render();
  },
  arch: () => {
    E.arch = !E.arch;
    saveUI();
    render();
  },
  drawer: () => {
    E.drawer = !E.drawer;
    saveUI();
    render();
  },
  group: () => {
    E.group = !E.group;
    saveUI();
    render();
  },
  unfiled: () => {
    Object.assign(MP, { q: "", type: "", area: "", card: "", past: false, unfiled: true });
    E.tab = "memory";
    render();
  },
  capture: (el) => openCapture(el.dataset.id || (E.card && $("detail").open ? E.card : "")),
  new: () => openNew(),
  undo: () => {
    const fn = toastUndo;
    toastUndo = null;
    $("toast").classList.remove("on");
    if (fn) fn();
  },
  "modal-close": () => closeModal("modal"),
  "brief-close": () => closeModal("brief"),
  "close-detail": () => closeCard(),
  accept: () => openAccept(E.card),
  ready: (el) => requestMove(BY[E.card], "ready", el),
  start: (el) => requestMove(BY[E.card], "building", el),
  deliver: (el) => requestMove(BY[E.card], "review", el),
  // Send with incomplete check: the delivery dialog, with the reason required.
  "deliver-incomplete": () => {
    const it = BY[E.card];
    if (!it || it.hold) return;
    return openDeliver(it, { incomplete: true });
  },
  approve: (el) => approve(BY[E.card], el),
  reopen: () => requestMove(BY[E.card], "idea"),
  back: (el) => openReason(BY[E.card], el.dataset.v),
  discard: () => openReason(BY[E.card], "archived"),
  "sendback-open": () => openReason(BY[E.card], "building"),
  hold: () => openHold(BY[E.card]),
  "ask-open": () => openAsk(BY[E.card]),
  release: () => {
    const it = BY[E.card];
    if (!LIVE) return showCmd("Resume this card", [CMD.release(it.id)]);
    return act(() => api("PATCH", itemUrl(it.id), { release: true }), { msg: "Card resumed" });
  },
  "shape-edit": () => {
    if (!LIVE) return showCmd("Rewrite the Design", [CMD.shape(E.card)], "Usually the agent writes the Design from the decisions and discussions.");
    E.shapeEdit = E.card;
    E.sec.add("shape");
    detail(true);
    const ta = document.querySelector("#sheet [data-form=shape] textarea");
    if (ta) ta.focus();
  },
  "shape-cancel": () => {
    E.shapeEdit = null;
    detail(true);
  },
  "goto-doc": (el) => {
    const k = el.dataset.v;
    let target = null;
    if (k === "choice") target = document.querySelector("#sheet #dchoice");
    else if (k === "plan") target = document.querySelector("#sheet .planblk");
    else if (k === "shape") target = document.querySelector("#sheet section[data-shape], #sheet section.shape") || setSec("shape", true);
    if (!target) return;
    target.scrollIntoView({ block: "start", behavior: RM ? "auto" : "smooth" });
    const focusable = target.matches && target.matches("details") ? target.querySelector("summary") : target.querySelector && (target.querySelector("h3") || target);
    if (focusable && focusable.focus) {
      if (!focusable.hasAttribute("tabindex") && focusable.tagName !== "SUMMARY") focusable.setAttribute("tabindex", "-1");
      focusable.focus({ preventScroll: true });
    }
  },
  "goto-entry": (el) => {
    const li = document.querySelector(`#sheet [data-entry="${CSS.escape(el.dataset.v)}"]`);
    if (!li) {
      E.memAll = true;
      E.mem = "";
      detail(true);
    }
    const target = document.querySelector(`#sheet [data-entry="${CSS.escape(el.dataset.v)}"]`);
    if (target) {
      target.scrollIntoView({ block: "center", behavior: RM ? "auto" : "smooth" });
      target.classList.add("hov");
      setTimeout(() => target.classList.remove("hov"), 1600);
    }
  },
  memf: (el) => {
    E.mem = el.dataset.v;
    detail(true);
  },
  memall: () => {
    E.memAll = true;
    detail(true);
  },
  "plan-view": () => openPlan(BY[E.card]),
  "scope-deliver": (el) => {
    const it = BY[E.card];
    if (it.status === "review") return approve(it, el);
    return openDeliver(it, { scope: true });
  },
  "supersede-open": () => openSupersede(BY[E.card]),
  "area-open": () => openArea(BY[E.card]),
  "merge-open": () => openPicker(BY[E.card], "merge"),
  "link-open": () => openPicker(BY[E.card], "link"),
  "link-confirm": (el) => linkDecision(el.dataset.v, "confirm"),
  "link-reject": (el) => linkDecision(el.dataset.v, "reject"),
  replace: (el) => openCapture(el.dataset.id, { owner: el.dataset.id, id: el.dataset.v, type: ((BY[el.dataset.id].memory || []).find((m) => m.id === el.dataset.v) || {}).type }),
  "confirm-decision": (el) => {
    const it = BY[el.dataset.id];
    const m = (it.memory || []).find((x) => x.id === el.dataset.v);
    if (!LIVE) return showCmd("Confirm as decision", [CMD.confirmDecision(it.id, m.id)], "A discussion becomes a decision only with your words.");
    act(() => api("POST", itemUrl(it.id, "capture"), { type: "decision", text: m.text, replaces: m.id }), { msg: "Confirmed as your decision" });
  },
  file: (el) => {
    const sel = document.querySelector(`[data-file-target="${CSS.escape(el.dataset.v)}"]`);
    const target = sel ? sel.value : "";
    if (!LIVE) return showCmd("File in a card", [CMD.file(el.dataset.v, target)]);
    if (!target) return shake(sel);
    act(() => api("POST", "/api/inbox/file", { id: el.dataset.v, item: target }), { msg: `Filed in ${BY[target].title}` });
  },
  answer: (el) => {
    const it = BY[E.card];
    const i = Number(el.dataset.i);
    const qq = it.questions[i];
    const input = document.querySelector(`#sheet [data-ans="${i}"]`);
    const decision = el.dataset.v || (input ? input.value.trim() : "");
    if (!LIVE) return showCmd("Answer the question", [CMD.answer(it.id, i + 1)], `“${cut(qq.text, 120)}”`);
    if (!decision) return shake(input);
    act(() => api("POST", itemUrl(it.id, "answer"), { question: String(i + 1), expectedText: qq.text, decision }), { msg: "Decision recorded" });
  },
  "rank-up": () => {
    const it = BY[E.card];
    const queue = ITEMS().filter((i) => i.status === "ready").sort(sortCol("ready"));
    const pos = queue.findIndex((i) => i.id === it.id);
    const above = queue[pos - 1];
    if (!above) return;
    const prev = it.rank;
    const want = Math.max(0, (above.rank ?? pos) - 1);
    if (!LIVE) return showCmd("Move up in the queue", [CMD.set(it.id, "rank", String(want))]);
    act(() => api("PATCH", itemUrl(it.id), { rank: String(want) }), {
      msg: "Moved up in the queue",
      undo: () => act(() => api("PATCH", itemUrl(it.id), { rank: prev === null || prev === undefined ? "" : String(prev) }), { msg: "Undone" }),
    });
  },
  psec: (el) => {
    const k = el.dataset.v;
    if (k !== "all" && !PSECS.some(([x]) => x === k)) return;
    E.psec = k;
    $("view").innerHTML = projectPage();
    const b = document.querySelector(`#view [data-act=psec][data-v="${k}"]`);
    if (b && b.focus) b.focus();
  },
  // A pending Project item: POST the action the CLI prepared; the answer carries the updated project.
  pending: (el) => {
    const p = pendingAll()[Number(el.dataset.i)];
    const a = p && (p.actions || [])[Number(el.dataset.j)];
    if (!a) return;
    if (!LIVE || !a.api || !PENDING_ROUTE.test(String(a.api.path || ""))) return showCmd(a.label, [a.cmd || ""]);
    // On any refusal (409: the entry changed on disk) the error toast shows, then the state is read again
    // so a stale proposal refreshes, as moveNow does.
    return act(async () => {
      const d = await api("POST", a.api.path, a.api.body || {});
      if (d.project) model.project = d.project;
      if (d.library) model.library = d.library;
      return d;
    }, { msg: `${a.label} · saved` }).then((out) => {
      if (out === null) sync(true);
      return out;
    });
  },
  // Library filters keep the focus on the pressed button.
  lkind: (el) => {
    const k = el.dataset.v;
    if (!LKINDS.some(([x]) => x === k)) return;
    E.lkind = k;
    $("view").innerHTML = libraryPage();
    const b = document.querySelector(`#view [data-act=lkind][data-v="${k}"]`);
    if (b && b.focus) b.focus();
  },
  // The check primary of a card in Building: POST the action the CLI prepared, on the card's own route.
  "dod-act": (el) => {
    const it = BY[E.card];
    const d = dodOf(it);
    const a = d && (d.actions || [])[Number(el.dataset.i)];
    if (!a) return;
    if (!LIVE || !a.api || !itemRoute(it).test(String(a.api.path || ""))) return showCmd(a.label, [a.cmd || ""]);
    return act(async () => {
      const r = await api("POST", a.api.path, a.api.body || {});
      if (r.item) putItem(r.item);
      return r;
    }, { msg: `${a.label} · sent` });
  },
  // A finding of the persona journey: Fix in this round, New idea or Ignore.
  finding: (el) => {
    const it = BY[E.card];
    const d = dodOf(it);
    const j = d && (d.journeys || [])[Number(el.dataset.j)];
    const f = j && (j.findings || [])[Number(el.dataset.f)];
    const a = f && (f.actions || [])[Number(el.dataset.k)];
    if (!a) return;
    if (!LIVE || !a.api || !itemRoute(it, "findings/").test(String(a.api.path || ""))) return showCmd(a.label, [a.cmd || ""]);
    return act(async () => {
      const r = await api("POST", a.api.path, a.api.body || {});
      if (r.item) putItem(r.item);
      return r;
    }, { msg: `${a.label} · saved` });
  },
  // A screenshot, larger. Only data: images are drawn; a file path is shown as the path.
  shot: (el) => {
    const src = el.dataset.src || "";
    const cap = el.dataset.cap || "";
    // Library screenshots carry their state (2.4): the note says why the picture may not match the code.
    const notes = [el.dataset.stale ? '<p class="shotnote" role="note"><span class="pchip attn">Old screenshot</span> The component changed after the commit of this screenshot.</p>' : "", el.dataset.nocommit ? '<p class="shotnote" role="note"><span class="pchip">Screenshot commit not found</span> The commit of this screenshot is not in this history.</p>' : ""].join("");
    $("mbody").innerHTML = `<div class="around"><h2 id="mtitle">${esc(cut(cap || "Screenshot", 80))}</h2><button type="button" class="iconbtn" data-act="modal-close" aria-label="Close">${XICO}</button></div>${notes}
    ${isDataImg(src) ? `<img class="shotbig" src="${esc(src)}" alt="${esc(cap)}">${el.dataset.path ? `<div class="cmds" style="margin-top:12px">${cmdLine(`.kondo/${el.dataset.path}`, "File")}</div>` : ""}` : `<p class="sm" style="margin-top:8px">The board only reads the ledger and never loads files, so this screenshot is not embedded. Open it from the repository:</p><div class="cmds" style="margin-top:12px">${cmdLine(`.kondo/${src}`, "File")}</div>`}
    <div class="actions" style="margin-top:16px;justify-content:flex-end"><button type="button" class="btn" data-act="modal-close">Close</button></div>`;
    showModal("modal");
  },
  noref: selectDelivery,
  checkout: selectDelivery,
};
// A card that comes back from the server replaces its old copy.
function putItem(item) {
  if (!item || !item.id) return;
  const list = model.items || [];
  const i = list.findIndex((x) => x.id === item.id);
  if (i >= 0) list[i] = item;
  else list.push(item);
  reindex();
}
function selectDelivery(el) {
  const { ref, checkout, noRef } = el.form.elements;
  if (el.checked) (el === checkout ? noRef : checkout).checked = false;
  ref.disabled = checkout.checked || noRef.checked;
  const id = el.form.dataset.id;
  const cli = CMD.deliver(id, checkout.checked ? "checkout" : "", noRef.checked) + (el.form.dataset.scope ? ` --user-said ${U}` : "") + (el.form.dataset.incomplete ? " --incomplete --why \"<why>\"" : "");
  el.form.querySelector(".cmd code").textContent = cli;
  el.form.querySelector(".cmd [data-copy]").dataset.copy = cli;
}
function linkDecision(otherId, mode) {
  const it = BY[E.card];
  const l = linksOf(it).find((x) => x.id === otherId && x.pending);
  if (!l) return;
  const other = l.proposer === it.id ? l.id : it.id;
  const cli = mode === "confirm" ? CMD.linkConfirm(l.proposer, l.type, other) : CMD.linkReject(l.proposer, l.type, other);
  if (!LIVE) return showCmd(mode === "confirm" ? "Confirm link" : "Reject link", [cli]);
  act(() => api("POST", itemUrl(l.proposer, "link"), { action: mode, type: l.type, other }), { msg: mode === "confirm" ? "Link confirmed" : "Link rejected" });
}

const FORMS = {
  accept: async (form, d) => {
    const it = BY[form.dataset.id];
    const err = $("merr");
    const summary = d.summary.trim();
    if (!summary) return shake(form.elements.summary);
    closeModal("modal");
    await act(async () => {
      if (summary !== it.summary || (d.area || "") !== (it.area || "")) await api("PATCH", itemUrl(it.id), { summary, area: d.area || "" });
      for (const line of String(d.questions || "").split("\n").map((x) => x.trim()).filter(Boolean)) await api("POST", itemUrl(it.id, "ask"), { question: line });
      return api("POST", itemUrl(it.id, "move"), { to: "shaping" });
    }, { msg: `Accepted · ${cut(it.title, 40)} → Shaping`, errorEl: err, after: () => fly(null, it.title, it.id) });
  },
  hold: (form, d) => {
    const id = form.dataset.id;
    const hold = d.hold.trim();
    if (!hold) return shake(form.elements.hold);
    return act(() => api("PATCH", itemUrl(id), { hold, resumeWhen: d.resumeWhen.trim() }), { msg: "Card on hold", errorEl: "merr", after: () => closeModal("modal") });
  },
  reason: (form, d) => {
    const it = BY[form.dataset.id];
    const to = form.dataset.to;
    if (!d.note.trim()) return shake(form.elements.note);
    const move = { to, note: d.note.trim() };
    if (d.rework) move.rework = true;
    return act(() => api("POST", itemUrl(it.id, "move"), move), { msg: d.rework ? "Rework started" : to === "archived" ? "Archived" : `Back to ${SNAME[to]}`, errorEl: "merr", after: () => closeModal("modal") });
  },
  deliver: (form, d) => {
    const it = BY[form.dataset.id];
    const ref = d.checkout ? "checkout" : (d.ref || "").trim();
    if (form.dataset.scope && !d.scopeOk) return shake(form.elements.scopeOk);
    if (!d.noRef && !ref) return shake(form.elements.ref);
    if (!d.note.trim()) return shake(form.elements.note);
    const inc = Boolean(form.dataset.incomplete);
    if (inc && !(d.why || "").trim()) return shake(form.elements.why);
    const open = tasksOf(it).map((t, i) => ({ ...t, n: i + 1 })).filter((t) => t.state === "todo" || t.state === "doing");
    if (open.length && !(d.skipWhy || "").trim()) return shake(form.elements.skipWhy);
    // One request: the server skips the open tasks and moves the card in the same write, or writes nothing.
    const skips = open.map((t) => ({ task: String(t.n), text: t.text, why: d.skipWhy.trim() }));
    return act(() => api("POST", itemUrl(it.id, "move"), { to: "review", ref: d.noRef ? "" : ref, noRef: Boolean(d.noRef), note: d.note.trim(), skips, ...(inc ? { incomplete: true, why: d.why.trim() } : {}) }), { msg: inc ? "In Review · check incomplete" : form.dataset.scope ? "Implemented scope delivered" : "Moved to review", errorEl: "merr", after: () => closeModal("modal") });
  },
  supersede: (form, d) => {
    const it = BY[form.dataset.id];
    if (!d.by) return shake(form.elements.by);
    return act(() => api("POST", itemUrl(it.id, "move"), { to: "archived", supersededBy: d.by }), { msg: `Archived · superseded by ${cut(BY[d.by] ? BY[d.by].title : d.by, 40)}`, errorEl: "merr", after: () => closeModal("modal") });
  },
  wip: (form, d) => {
    const it = BY[form.dataset.id];
    if (!d.why.trim()) return shake(form.elements.why);
    return act(() => api("POST", itemUrl(it.id, "move"), { to: "building", force: true, why: d.why.trim() }), { msg: "Started over the WIP limit", errorEl: "merr", after: () => closeModal("modal") });
  },
  capture: (form, d) => {
    const owner = form.dataset.replaces ? (form.elements.owner.value || E.card) : d.owner;
    const text = (d.text || "").replace(/\s+/g, " ").trim();
    if (!text) return shake(form.elements.text);
    const body = { type: d.type, text, replaces: form.dataset.replaces || "" };
    return act(() => api("POST", owner ? itemUrl(owner, "capture") : "/api/inbox", body), { msg: owner ? `Saved · ${cut(BY[owner].title, 40)}` : "Saved in Unfiled", errorEl: "merr", after: () => closeModal("modal") });
  },
  "merge-plan": async (form, d) => {
    const it = BY[form.dataset.id];
    if (!d.other) return shake(form.elements.other);
    try {
      const res = await api("POST", itemUrl(it.id, "merge"), { into: d.other, dryRun: true });
      openMergeConfirm(it, d.other, res.result || {});
    } catch (err) {
      $("merr").textContent = err.message;
    }
  },
  merge: (form) => {
    const it = BY[form.dataset.id];
    const into = form.dataset.into;
    const src = document.querySelector(`#view .kcard[data-card="${CSS.escape(it.id)}"], #view [data-irow="${CSS.escape(it.id)}"]`);
    const rect = src && src.getBoundingClientRect ? src.getBoundingClientRect() : null;
    const title = it.title;
    return act(() => api("POST", itemUrl(it.id, "merge"), { into }), {
      msg: `Merged into “${cut(BY[into].title, 34)}”`,
      errorEl: "merr",
      after: () => {
        closeModal("modal");
        closeCard();
        fly(rect, title, into);
      },
    });
  },
  link: (form, d) => {
    const it = BY[form.dataset.id];
    if (!d.other) return shake(form.elements.other);
    if (!d.why.trim()) return shake(form.elements.why);
    return act(() => api("POST", itemUrl(it.id, "link"), { action: "add", type: d.type, other: d.other, why: d.why.trim() }), {
      msg: "Linked",
      errorEl: "merr",
      after: () => closeModal("modal"),
      undo: () => act(() => api("POST", itemUrl(it.id, "link"), { action: "remove", type: d.type, other: d.other, why: "undone on the board" }), { msg: "Link removed" }),
    });
  },
  new: (form, d) => {
    const id = (d.id || "").trim() || slugify(d.title);
    if (!d.title.trim()) return shake(form.elements.title);
    if (!d.summary.trim()) return shake(form.elements.summary);
    return act(() => api("POST", "/api/items", { id, title: d.title.trim(), summary: d.summary.trim(), status: "idea", area: d.area || "" }), {
      msg: "Idea created",
      errorEl: "merr",
      after: () => {
        closeModal("modal");
        E.drawer = true;
        saveUI();
        render();
        openCard(id);
      },
    });
  },
  area: (form, d) => {
    const it = BY[form.dataset.id];
    const prev = it.area || "";
    return act(() => api("PATCH", itemUrl(it.id), { area: d.area || "" }), {
      msg: `Area · ${A(d.area).name}`,
      errorEl: "merr",
      after: () => closeModal("modal"),
      undo: () => act(() => api("PATCH", itemUrl(it.id), { area: prev }), { msg: "Undone" }),
    });
  },
  shape: (form, d) => {
    const it = BY[E.card];
    return act(() => api("POST", itemUrl(it.id, "shape"), { text: d.text }), { msg: "Design saved", errorEl: "shape-err", after: () => { E.shapeEdit = null; detail(); } });
  },
  ask: (form, d) => {
    const it = BY[E.card];
    if (!d.question.trim()) return shake(form.elements.question);
    const options = String(d.options || "").split("|").map((x) => x.trim()).filter(Boolean);
    return act(() => api("POST", itemUrl(it.id, "ask"), { question: d.question.trim(), options }), { msg: "Question added", errorEl: "merr", after: () => closeModal("modal") });
  },
  "add-step": (form, d) => {
    const it = BY[E.card];
    if (!d.add.trim()) return shake(form.elements.add);
    return act(() => api("POST", itemUrl(it.id, "step"), { add: d.add.trim() }), { msg: "Task added" });
  },
};
// Static snapshot: forms are never submitted; each shows its command.
const STATIC_FORM_CMD = {
  ask: () => [CMD.ask(E.card)],
  "add-step": () => [CMD.stepAdd(E.card)],
  supersede: () => [CMD.supersede(E.card)],
  shape: () => [CMD.shape(E.card)],
};
function onSubmit(event) {
  const form = event.target.closest && event.target.closest("form[data-form]");
  if (!form) return;
  event.preventDefault();
  const kind = form.dataset.form;
  if (!LIVE) return showCmd("In chat", (STATIC_FORM_CMD[kind] || (() => [CMD.show(E.card || "<id>")]))());
  if (FORMS[kind]) FORMS[kind](form, formData(form));
}

function openPcmd(el) {
  const tip = String(el.dataset?.tip || "");
  const m = tip.match(/(?:^|\n)In chat:\s*(.+)$/);
  const cmd = m ? m[1].trim() : tip.trim();
  const note = m ? tip.slice(0, m.index).trim() : "";
  const title = (el.textContent || "").trim() || "In chat";
  if (!cmd) return;
  showCmd(title, [cmd], note);
}
function onClick(event) {
  const t = event.target;
  if (!t.closest) return;
  // The Actions menu closes on a click outside it or on one of its items.
  document.querySelectorAll("details.actmenu[open]").forEach((d) => {
    if (!d.contains(t) || t.closest(".menu [data-act]")) d.open = false;
  });
  const copy = t.closest("[data-copy]");
  if (copy) {
    copyText(copy.dataset.copy, copy.dataset.copyMsg || "Copied");
    return;
  }
  const a = t.closest("[data-act]");
  if (a && ACT[a.dataset.act] && a.tagName !== "INPUT") {
    event.preventDefault();
    ACT[a.dataset.act](a, event);
    return;
  }
  if (a && a.tagName === "INPUT" && ACT[a.dataset.act]) {
    ACT[a.dataset.act](a, event);
    return;
  }
  const pcmd = t.closest(".pcmd");
  if (pcmd) {
    event.preventDefault();
    openPcmd(pcmd);
    return;
  }
  const stage = t.closest("[data-stage]");
  if (stage) {
    const s = stage.dataset.stage;
    if (s === "idea") ACT.drawer();
    else if (s === "archived") ACT.arch();
    else {
      E.focus = E.focus === s ? "" : s;
      render();
    }
    return;
  }
  const opener = t.closest("[data-open]");
  if (opener) {
    event.preventDefault();
    openCard(opener.dataset.open);
    if (opener.dataset.entryGo) setTimeout(() => ACT["goto-entry"]({ dataset: { v: opener.dataset.entryGo } }), 30);
    return;
  }
  const sec = t.closest("details[data-sec] > summary");
  if (sec) {
    event.preventDefault();
    const k = sec.parentNode.dataset.sec;
    setSec(k, !E.sec.has(k));
    if (sec.focus) sec.focus();
    return;
  }
  for (const id of ["detail", "modal", "brief"]) {
    if (t === $(id)) {
      if (id === "detail") closeCard();
      else closeModal(id);
      return;
    }
  }
  if (E.health && !t.closest("#healthpop") && !t.closest(".healthbtn")) {
    E.health = false;
    renderNav();
    healthPop();
  }
}
function onChange(event) {
  const t = event.target;
  if (t.name === "rework" && t.form?.dataset.form === "reason") {
    const cli = CMD.back(t.form.dataset.id, "building", t.checked);
    t.form.querySelector(".cmd code").textContent = cli;
    t.form.querySelector(".cmd [data-copy]").dataset.copy = cli;
  }
  const step = t.closest && t.closest("input[data-step]");
  if (step && E.card) {
    const it = BY[E.card];
    const n = step.dataset.step;
    const done = step.checked;
    if (!LIVE) {
      step.checked = !done;
      return showCmd(done ? "Mark the task done" : "Reopen the task", [done ? CMD.stepDone(it.id, n) : CMD.stepUndo(it.id, n)]);
    }
    act(() => api("POST", itemUrl(it.id, "step"), { step: n, done }), {
      msg: done ? "Task done" : "Task reopened",
      undo: () => act(() => api("POST", itemUrl(it.id, "step"), { step: n, done: !done }), { msg: "Undone" }),
    });
    return;
  }
  if (t.id === "mpcard") {
    MP.card = t.value;
    $("view").innerHTML = memoryPage();
  }
  if (t.id === "mppast") {
    MP.past = t.checked;
    $("view").innerHTML = memoryPage();
    mpRecall();
  }
}
const MP_ACT = {
  "mp-type": (v) => (MP.type = v),
  "mp-area": (v) => (MP.area = v),
  "mp-unfiled": () => (MP.unfiled = !MP.unfiled),
};
Object.entries(MP_ACT).forEach(([k, fn]) => {
  ACT[k] = (el) => {
    fn(el.dataset.v);
    $("view").innerHTML = memoryPage();
    mpRecall();
  };
});
let searchTimer = 0;
function updateDesignCount(editor) {
  const size = designSize(editor.value);
  const meter = editor.form.querySelector(".design-count");
  meter.textContent = designCount(size);
  meter.classList.toggle("long", Boolean(size.warning));
}
function onInput(event) {
  const t = event.target;
  if (t.form?.dataset.form === "shape" && t.name === "text") updateDesignCount(t);
  if (t.id === "q") {
    E.q = t.value;
    // Only the cards change: the input keeps focus and caret.
    const view = $("view");
    view.innerHTML = board();
    drawWaffle();
  }
  if (t.id === "lq") {
    E.lq = t.value;
    // Only the grid changes: the input keeps focus and caret.
    const g = $("lgrid");
    if (g) g.innerHTML = libGrid();
  }
  if (t.id === "mq") {
    MP.q = t.value;
    $("mplist").innerHTML = mpList();
    clearTimeout(searchTimer);
    searchTimer = setTimeout(mpRecall, 180);
  }
}

// ---------- drag and drop (live only; the same gates as the buttons) ----------
let dragId = null;
function onDragStart(e) {
  const c = e.target.closest && e.target.closest(".kcard[draggable],.irow[draggable]");
  if (!c) return;
  dragId = c.dataset.card || c.dataset.irow;
  e.dataTransfer.effectAllowed = "move";
  e.dataTransfer.setData("text/plain", dragId);
  if (c.dataset.irow) document.body.classList.add("dragidea");
  setTimeout(() => c.classList.add("dragging"), 0);
}
function onDragOver(e) {
  const c = e.target.closest && e.target.closest("[data-col]");
  if (!c || !dragId) return;
  e.preventDefault();
  document.querySelectorAll(".col.over").forEach((x) => x !== c && x.classList.remove("over"));
  c.classList.add("over");
}
function onDragEnd() {
  dragId = null;
  document.body.classList.remove("dragidea");
  document.querySelectorAll(".col.over,.dragging").forEach((x) => x.classList.remove("over", "dragging"));
}
function onDrop(e) {
  const c = e.target.closest && e.target.closest("[data-col]");
  if (!c || !dragId) return;
  e.preventDefault();
  const it = BY[dragId];
  onDragEnd();
  requestMove(it, c.dataset.col, c);
}

// ---------- keyboard ----------
function cardGrid() {
  const rail = [...document.querySelectorAll("#view .ideasbtn, #view .ideas .irow")];
  const cols = [...document.querySelectorAll("#view .col")].map((c) => [...c.querySelectorAll(".kcard")]);
  const arch = [...document.querySelectorAll("#view .archbtn")];
  return [rail, ...cols, arch].filter((l) => l.length);
}
const NAV = (t) => t.classList && ["kcard", "irow", "ideasbtn", "archbtn"].some((c) => t.classList.contains(c));
function onKey(e) {
  const t = e.target;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName || "");
  const dlg = ["modal", "brief", "detail"].some((id) => $(id) && $(id).open);
  const menu = t.closest && t.closest("details.actmenu[open]");
  if (menu && e.key === "Escape") {
    e.preventDefault();
    menu.open = false;
    menu.querySelector("summary").focus();
    return;
  }
  if (menu && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
    const list = [...menu.querySelectorAll(".menu [data-act]:not([disabled])")];
    const i = list.indexOf(t);
    const next = e.key === "ArrowDown" ? list[(i + 1) % list.length] : list[(i <= 0 ? list.length : i) - 1];
    if (next) {
      e.preventDefault();
      next.focus();
    }
    return;
  }
  const pcmd = t && t.closest && t.closest(".pcmd");
  if (pcmd && (e.key === "Enter" || e.key === " ") && !e.metaKey && !e.ctrlKey && !e.altKey) {
    e.preventDefault();
    openPcmd(pcmd);
    return;
  }
  if (e.key === "Escape") {
    hideTip();
    if ($("modal").open || $("brief").open) return; // native dialog closes itself
    if ($("detail").open) {
      e.preventDefault();
      closeCard();
      return;
    }
    if (E.health) {
      E.health = false;
      renderNav();
      healthPop();
      return;
    }
    if (t.id === "q" && E.q) {
      E.q = "";
      t.value = "";
      $("view").innerHTML = board();
      return;
    }
    if (E.hl || E.focus) {
      E.hl = "";
      E.focus = "";
      render();
    }
    return;
  }
  if (typing || dlg || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === "/") {
    e.preventDefault();
    const s = $(E.tab === "board" ? "q" : E.tab === "library" ? "lq" : "mq");
    if (s) s.focus();
    return;
  }
  if (e.key === "c") {
    e.preventDefault();
    openCapture("");
    return;
  }
  if (/^Arrow/.test(e.key) && NAV(t)) {
    const grid = cardGrid();
    let ci = grid.findIndex((l) => l.includes(t));
    if (ci < 0) return;
    let ri = grid[ci].indexOf(t);
    if (e.key === "ArrowDown") ri = Math.min(grid[ci].length - 1, ri + 1);
    if (e.key === "ArrowUp") ri = Math.max(0, ri - 1);
    if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const top = t.getBoundingClientRect().top;
      ci = Math.max(0, Math.min(grid.length - 1, ci + (e.key === "ArrowRight" ? 1 : -1)));
      let best = 0;
      let bd = Infinity;
      grid[ci].forEach((el, i) => {
        const dd = Math.abs(el.getBoundingClientRect().top - top);
        if (dd < bd) {
          bd = dd;
          best = i;
        }
      });
      ri = best;
    }
    e.preventDefault();
    grid[ci][ri].focus();
    return;
  }
  if (/^Arrow/.test(e.key) && !(t.classList && t.classList.contains("sq")) && E.tab === "board" && (t === document.body || t.id === "view")) {
    const first = document.querySelector("#view .kcard");
    if (first) {
      e.preventDefault();
      first.focus();
    }
  }
}

// ---------- tooltip ----------
// The chat command behind each button, appended to its tooltip.
const TIPCMD = {
  accept: () => CMD.accept(E.card),
  ready: () => CMD.ready(E.card),
  start: () => CMD.start(E.card),
  deliver: () => CMD.deliver(E.card),
  approve: () => CMD.approve(E.card),
  reopen: () => CMD.reopen(E.card),
  back: (el) => CMD.back(E.card, el.dataset.v),
  discard: () => CMD.back(E.card, "archived"),
  "sendback-open": () => CMD.back(E.card, "building"),
  hold: () => CMD.hold(E.card),
  release: () => CMD.release(E.card),
  capture: (el) => CMD.capture(el.dataset.id || "", "discussion"),
  new: () => CMD.new(),
  lanes: () => CMD.lanes(),
  health: () => CMD.check(),
  unfiled: () => CMD.inbox(),
  "merge-open": () => CMD.merge(E.card),
  "link-open": () => CMD.link(E.card),
  "ask-open": () => CMD.ask(E.card),
  answer: (el) => CMD.answer(E.card, Number(el.dataset.i) + 1),
  "rank-up": () => CMD.set(E.card, "rank"),
  "area-open": () => CMD.set(E.card, "area"),
  "shape-edit": () => CMD.shape(E.card),
  "scope-deliver": () => CMD.deliverScope(E.card, BY[E.card] && BY[E.card].status === "review" ? "done" : "review"),
  "supersede-open": () => CMD.supersede(E.card, BY[E.card] ? followerOf(BY[E.card]) : ""),
  "confirm-decision": (el) => CMD.confirmDecision(el.dataset.id, el.dataset.v),
  replace: (el) => CMD.replace(el.dataset.id, el.dataset.v),
  file: (el) => CMD.file(el.dataset.v),
  "link-confirm": () => "kondo link <id> --follows|--related <other> --confirm --user-said " + U,
  "link-reject": () => "kondo link <id> --follows|--related <other> --reject --user-said " + U,
};
function tipText(el) {
  const a = el.closest("[data-act]");
  const cli = a && TIPCMD[a.dataset.act] && (E.card || !/^(accept|ready|start|deliver|approve|reopen|back|discard|brief|answer)$/.test(a.dataset.act)) ? TIPCMD[a.dataset.act](a) : "";
  const own = el.dataset.tip || "";
  return [own, cli && !/In chat:/.test(own) ? `In chat: ${cli}` : ""].filter(Boolean).join("\n");
}
// The element whose tooltip is showing: a scroll moves the tip with it while it keeps the focus.
let TIP_EL = null;
function hideTip() {
  TIP_EL = null;
  const tip = $("tip");
  if (tip) tip.classList.remove("on");
}
function placeTip(el, tip) {
  const r = el.getBoundingClientRect();
  const w = tip.offsetWidth;
  tip.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
  tip.style.top = `${r.bottom + 8 + tip.offsetHeight > innerHeight ? r.top - tip.offsetHeight - 8 : r.bottom + 8}px`;
}
const inView = (el) => {
  const r = el.getBoundingClientRect();
  return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth;
};
// Focusing an element below the fold scrolls the page: the tip of the focused element follows it and only
// goes away when it leaves the viewport (or on focusout, Escape, pointerdown).
function onScrollTip() {
  const tip = $("tip");
  const a = document.activeElement;
  if (TIP_EL && tip && a && (a === TIP_EL || (TIP_EL.contains && TIP_EL.contains(a))) && inView(TIP_EL)) placeTip(TIP_EL, tip);
  else hideTip();
}
function onOver(e) {
  const el = e.target.closest && (e.target.closest("[data-tip]") || e.target.closest("[data-act]"));
  const tip = $("tip");
  const opened = el && (el.getAttribute && el.getAttribute("aria-expanded") === "true");
  const text = el && !opened && !(E.health && e.target.closest("#healthpop")) ? tipText(el) : "";
  if (!el || !tip || !text) {
    hideTip();
    return;
  }
  const host = hostEl();
  if (tip.parentNode !== host) host.appendChild(tip);
  const icon = el.dataset.tipico && BY[el.dataset.tipico] ? `<span class="tico">${ico(BY[el.dataset.tipico], 16)}</span>` : "";
  tip.innerHTML = icon + esc(text);
  tip.classList.add("on");
  TIP_EL = el;
  placeTip(el, tip);
}

// ---------- init ----------
function initTheme() {
  const saved = storeGet("kondo-theme");
  const dark = saved ? saved === "dark" : Boolean(window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}
function init() {
  initTheme();
  loadUI();
  reindex();
  const pill = $("mode-pill");
  pill.textContent = LIVE ? "Live" : 'Snapshot · run "kondo serve" to edit';
  pill.classList.toggle("live", Boolean(LIVE));
  $("sync-btn").hidden = !LIVE;
  $("proj-initial").textContent = String(model.repoName || "k").slice(0, 1).toUpperCase();
  E.area = "*";
  $("theme-toggle").addEventListener("click", ACT.theme);
  $("sync-btn").addEventListener("click", () => sync());
  document.addEventListener("click", onClick);
  document.addEventListener("submit", onSubmit);
  document.addEventListener("change", onChange);
  document.addEventListener("input", onInput);
  document.addEventListener("keydown", onKey);
  document.addEventListener("mouseover", onOver);
  document.addEventListener("focusin", onOver);
  document.addEventListener("focusout", hideTip);
  document.addEventListener("pointerdown", hideTip, true);
  if (typeof window.addEventListener === "function") window.addEventListener("hashchange", onHash);
  document.addEventListener("scroll", (e) => {
    onScrollTip();
    if (e.target && e.target.classList && e.target.classList.contains("boardwrap")) fadeEdges(e.target);
  }, true);
  if (LIVE) {
    document.addEventListener("dragstart", onDragStart);
    document.addEventListener("dragover", onDragOver);
    document.addEventListener("dragend", onDragEnd);
    document.addEventListener("drop", onDrop);
    window.addEventListener("focus", () => sync(true));
// Live progress: while the page is visible and no dialog is being filled in, poll the state so Tasks
// and Tests tick as the agent works (sync only re-renders when something changed).
if (LIVE && typeof setInterval === "function") {
  setInterval(() => {
    const m = $("modal");
    if (typeof document.hidden === "boolean" && document.hidden) return;
    if (m && m.open) return;
    if (SYNCING || (document.body && document.body.classList && document.body.classList.contains("busy"))) return;
    if (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName || "")) return;
    sync(true);
  }, 5000);
}
  }
  const d = $("detail");
  if (d && d.addEventListener) d.addEventListener("close", () => {
    if (E.card) closeCard();
  });
  render();
  setTimeout(() => document.body.classList.remove("boot"), 1200);
  if (typeof window.addEventListener === "function") window.addEventListener("resize", () => {
    if (E.tab !== "board") return;
    drawWaffle();
    fadeEdges();
  });
  onHash();
}
function setHash(h) {
  try {
    history.replaceState(null, "", h ? `#${h}` : location.pathname + location.search);
  } catch {
    /* file:// */
  }
}
// #<card id> opens the card, #memory and #project open their pages, an empty hash closes the card.
function onHash() {
  const h = decodeURIComponent(String(location.hash || "").slice(1));
  if (PAGES.includes(h)) {
    if (E.card) {
      E.card = null;
      closeModal("detail");
    }
    if (E.tab !== h) {
      E.tab = h;
      render();
      if (h === "memory") mpRecall();
    }
    return;
  }
  if (h && BY[h]) {
    if (E.card !== h || !$("detail").open) openCard(h);
    return;
  }
  if (!h && E.card) closeCard();
}

init();
