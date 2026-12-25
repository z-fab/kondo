// What the board shows, as HTML text. No access to the page here: board.js puts these on the screen and
// handles the clicks, and the tests read them as they are.
import { esc, inline, markdown, slug } from "./markdown.mjs";
import { date, plural, t } from "./words.mjs";

export const STAGES = ["idea", "shaping", "ready", "building", "review", "done", "archived"];
export const COLUMNS = ["shaping", "ready", "building", "review", "done"];
export const NAME = { idea: "Idea", shaping: "Shaping", ready: "Ready", building: "Building", review: "Review", done: "Done", archived: "Archived" };

// The model and what is open on the screen.
export const S = {
  model: null, by: new Map(), byArea: new Map(), page: "board", q: "", area: "*", stage: "", grouped: false, ideas: false, archived: false, closed: {}, where: false, allQuestions: false,
  card: "", tab: "overview", all: {}, accepted: {}, done: new Map(), drafts: new Map(), section: "", heading: "", memory: { kind: "", card: "", old: false, more: 60 },
};
export function use(model) {
  S.model = model;
  S.by = new Map(model.cards.map((c) => [c.id, c]));
  S.byArea = new Map(model.areas.map((a) => [a.slug, a]));
  checkArea();
}

export function checkArea() {
  if (S.area !== "*" && !filterAreas().some((a) => a.slug === S.area)) S.area = "*";
}

// --- Small parts ---------------------------------------------------------------------------------

const svg = (body, size = 16, box = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 ${box} ${box}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const ICON = {
  close: svg('<path d="M4 4l8 8M12 4l-8 8"/>'), search: svg('<circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5 14 14"/>', 14), down: svg('<path d="M4 6l4 4 4-4"/>', 12),
  left: svg('<path d="M10 3 5 8l5 5"/>', 12), right: svg('<path d="M6 3l5 5-5 5"/>', 12), section: svg('<path d="M4 2.5h8v11H4zM6 6h4M6 8.5h4"/>'), file: svg('<path d="M4 2h5l3 3v9H4zM9 2v3h3"/>', 14),
};
const attrs = (o) => Object.entries(o).filter(([, v]) => v !== undefined && v !== false).map(([k, v]) => ` ${k}="${v === true ? "" : esc(v)}"`).join("");
// Every click has data-act; data-v and data-id say on what. Together they also find the button again after a redraw.
const button = (label, act, { v, id, cls = "btn", ...more } = {}) => `<button type="button" class="${cls}"${attrs({ "data-act": act, "data-v": v, "data-id": id, ...more })}>${label}</button>`;
const section = (title, count, body, note = "", id) => `<section class="k"><h3${attrs({ id })}>${esc(title)}${count !== "" && count !== undefined ? `<span>${esc(count)}</span>` : ""}</h3>${note ? `<p class="kn">${esc(note)}</p>` : ""}${body}</section>`;
const MARK = { done: "Done step", doing: "In progress", todo: "To do", skip: "Skipped", failed: "Failed" };
const mark = (state) => `<i class="mk ${state}" role="img" aria-label="${esc(t(MARK[state]))}"></i>`;
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);
const dim = (text) => `<p class="tx dim">${esc(text)}</p>`;
export const say = (text) => `<div class="say"><code>${esc(text)}</code>${button(esc(t("Copy")), "copy", { v: text })}</div>`;

const PATHS = {
  circle: ["M16 2a14 14 0 1 0 0 28a14 14 0 1 0 0-28Z", [12.5, 16, 19.5], [12.5, 16, 19.5]], square: ["M6 3h20a3 3 0 0 1 3 3v20a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3Z", [11.5, 16, 20.5], [11.5, 16, 20.5]],
  triangle: ["M16 2 31 29H1Z", [13.5, 16, 18.5], [19, 21.5, 24]], diamond: ["M16 1 31 16 16 31 1 16Z", [12.5, 16, 19.5], [14, 16, 18]],
  hexagon: ["M16 1.5 28.6 8.75v14.5L16 30.5 3.4 23.25V8.75Z", [12.5, 16, 19.5], [13, 16.5, 20]],
  star: ["M16 1.5 20 11.5 30.7 12.2 22.5 19.1 25.1 29.5 16 23.8 6.9 29.5 9.5 19.1 1.3 12.2 12 11.5Z", [14.5, 16, 17.5], [16, 17.5, 19]],
};
const COLORS = ["amber", "teal", "sky", "violet", "orange", "slate", "lime", "rose"];
export const areaOf = (slug) => S.byArea.get(slug) || { slug: "", name: t("No area"), color: "", shape: "" };
const colorOf = (a) => (a.slug ? `var(--ar${Math.max(0, COLORS.indexOf(a.color))})` : "var(--arx)");
function hash(s) {
  let h = 2166136261;
  for (let i = 0; i < s.length; i += 1) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}
// The shape and color say the area; the place of the small square says the card.
export function icon(slug, id = "", size = 20) {
  const a = areaOf(slug);
  const h = hash(id);
  const [d, xs, ys] = PATHS[a.shape] || PATHS.circle;
  const x = id ? xs[h % 3] : 16;
  const y = id ? ys[(h >>> 3) % 3] : ys[1];
  return `<svg class="gl" width="${size}" height="${size}" viewBox="0 0 32 32" aria-hidden="true" style="color:${colorOf(a)}">${a.slug
    ? `<path d="${d}" fill="currentColor"/><rect x="${x - 3.2}" y="${y - 3.2}" width="6.4" height="6.4" rx="1" style="fill:var(--card)"/>`
    : `<circle cx="16" cy="16" r="12.5" fill="none" stroke="currentColor" stroke-width="2.6" stroke-dasharray="4.6 3.25"/><rect x="${x - 3}" y="${y - 3}" width="6" height="6" rx="1" fill="currentColor"/>`}</svg>`;
}
const mainArea = (c) => areaOf(c.areas.find((slug) => S.byArea.has(slug)));
const iconOf = (c, size) => icon(mainArea(c).slug, c.id, size);
const areaNames = (c) => c.areas.filter((slug) => S.byArea.has(slug)).map((slug) => areaOf(slug).name);
function areaLabel(c, compact = false) {
  const names = areaNames(c);
  if (names.length < 2) return compact ? "" : `<span class="an">${esc(mainArea(c).name)}</span>`;
  const all = names.join(", ");
  return `<span class="an"${attrs({ title: all, role: "img", "aria-label": all })}><span>${esc(names[0])}</span> +${names.length - 1}</span>`;
}

// --- Facts about a card --------------------------------------------------------------------------

const between = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5);
export const daysIn = (c) => (c.since ? Math.max(0, between(c.since, S.model.day)) : null);
const ago = (day) => {
  if (!day) return t("Unknown");
  const n = between(day, S.model.day);
  return n <= 0 ? t("today") : plural(n, "{n} day ago", "{n} days ago");
};
const closed = (c) => ["done", "archived"].includes(c.stage);
const stopped = (c) => c.pace.state === "stale" || c.pace.state === "back";
export const decisions = (c) => c.memory.filter((m) => m.kind === "decision");
export const notes = (c) => c.memory.filter((m) => m.kind !== "decision");
const tasksDone = (c) => c.plan.tasks.filter((x) => x.state === "done" || x.state === "skipped").length;
const kinds = (c, kind) => c.plan.checks.filter((x) => (kind === "tests" ? x.kind !== "screens" : x.kind === kind));
const passed = (list) => list.filter((x) => x.state === "passed").length;
const position = (c) => S.model.order.queue.indexOf(c.id) + 1;
const lacks = (c, ...codes) => c.toMove.missing.filter((m) => codes.includes(m.code));
const entered = (c, stage) => c.log.findLast((e) => e.to === stage);
const failedChecks = (c) => (c.delivery ? c.delivery.pending.filter((p) => p.state === "failed") : []);
const waiting = (c) => (c.delivery ? c.delivery.pending.filter((p) => p.state === "pending") : []);
export const acceptedOf = (c) => waiting(c).map((p) => p.text).filter((x) => S.accepted[`${c.id}|${c.delivery.id}|${x}`]);
// The user can decide: the queue, the start or the delivery.
export function decisionOf(c) {
  if (c.hold || c.mergedInto) return "";
  if (c.stage === "review") return "review";
  if (c.toMove.missing.length) return "";
  return { shaping: "queue", ready: "start" }[c.stage] || "";
}
export function linksOf(c) {
  const out = [];
  const add = (id, role) => S.by.has(id) && !out.some((l) => l.card.id === id) && out.push({ card: S.by.get(id), role });
  if (c.mergedInto) add(c.mergedInto, "Merged into");
  S.model.cards.filter((o) => o.mergedInto === c.id).forEach((o) => add(o.id, "Merged into this"));
  c.follows.forEach((id) => add(id, "Continues"));
  S.model.cards.filter((o) => o.follows.includes(c.id)).forEach((o) => add(o.id, "Continued by"));
  c.related.forEach((id) => add(id, "Related"));
  S.model.cards.filter((o) => o.related.includes(c.id)).forEach((o) => add(o.id, "Related"));
  return out;
}

// --- Text of a document --------------------------------------------------------------------------

// Names come from the documents: only what is really in the list counts.
const own = (list, name) => (Object.hasOwn(list, name) ? list[name] : undefined);
export const address = (link) => (S.model.live ? `${S.model.files}${link.rel.split("/").map(encodeURIComponent).join("/")}` : link.href || "");
const picture = (link) => (S.model.live ? address(link) : S.model.images?.[link.rel] || "");
function handlers(links, card) {
  return {
    diagram: t("Diagram"), prefix: "s-",
    image: (name, alt) => {
      const link = own(links, name);
      const src = link?.kind === "image" ? picture(link) : "";
      if (src) return button(`<img src="${esc(src)}" alt="${esc(alt)}" loading="lazy">`, "image", { v: src, cls: "shot", "aria-label": t("Open the image: {name}", { name: alt || name }), "data-title": alt || link.path });
      const why = !link || link.kind === "missing" ? t("This image does not exist: {path}", { path: link?.path || name }) : link.kind === "image" ? t("This image is too large for a copy: {path}", { path: link.path }) : t("This image is outside .kondo/: {path}", { path: link.path });
      return `<span class="gone">${esc(why)}</span>`;
    },
    link: (name, html) => {
      if (name.startsWith("#")) return button(html, "jump", { v: name.slice(1), cls: "lk" });
      const link = own(links, name);
      if (!link || link.kind === "missing" || link.kind === "outside") return button(html, "missing", { v: link?.path || name, cls: "lk broken" });
      if (link.kind === "card") return button(html, "open", { id: link.card, v: link.tab, cls: "lk" });
      if (link.kind === "code" || !S.model.live) return link.href ? `<a href="${esc(link.href)}" target="_blank" rel="noopener">${html}</a>` : button(html, "path", { v: link.path, cls: "lk" });
      if (link.kind === "page") return `<a href="${esc(address(link))}" target="_blank" rel="noopener">${html}</a>`;
      return link.kind === "image" ? button(html, "image", { v: address(link), cls: "lk", "data-title": link.path }) : button(html, "file", { v: address(link), cls: "lk", "data-title": link.path });
    },
    ref: (id) => {
      const m = card && [...card.memory, ...card.replaced].find((x) => x.id === id);
      return m ? button(`^${id}`, "memory", { v: id, cls: "mref", title: cut(m.text, 200) }) : `<span class="mref">^${id}</span>`;
    },
  };
}
export const documentHtml = (text, links = {}, card = null, base = 3) => `<div class="md">${markdown(text, { ...handlers(links, card), base })}</div>`;
const line = (text, c) => inline(text, c ? { link: handlers(c.links, c).link, ref: handlers(c.links, c).ref } : {});

// --- The board -----------------------------------------------------------------------------------

const LIMIT = { idea: 30, building: 5, review: 7 };
function ring(c) {
  const limit = LIMIT[c.stage] || S.model.limits.stale;
  const n = daysIn(c);
  const words = n === null ? t("The history does not say when it entered this stage") : plural(n, "{n} day in this stage", "{n} days in this stage");
  const part = n === null ? 0 : Math.min(1, n / limit);
  const around = 2 * Math.PI * 12.5;
  return `<svg class="ring ${part >= 1 ? "late" : part >= 0.5 ? "half" : ""}" width="26" height="26" viewBox="0 0 32 32" role="img" aria-label="${esc(words)}"><title>${esc(words)}</title><circle class="trk" cx="16" cy="16" r="12.5"/>${part ? `<circle class="arc" cx="16" cy="16" r="12.5" stroke-dasharray="${around.toFixed(1)}" stroke-dashoffset="${(around * (1 - part)).toFixed(1)}" transform="rotate(-90 16 16)"/>` : ""}<text x="16" y="20.4" text-anchor="middle">${n === null ? "?" : n > 99 ? "99+" : n}</text></svg>`;
}
const bar = (n, total, cls) => `<span class="mbar ${cls}" aria-hidden="true"><b style="width:${total ? Math.round((n / total) * 100) : 0}%"></b></span>`;

// The one line that says what the card waits for.
function lead(c) {
  if (c.hold) return [c.pace.state === "back" ? t("The pause ended") : t("Paused"), c.pace.state === "back" ? "attn" : "", c.hold];
  if (c.questions.length && c.stage !== "building") return [plural(c.questions.length, "{n} open question", "{n} open questions"), "attn"];
  if (c.stage === "shaping") return c.toMove.missing.length ? ["", "", t("The agent is {doing}.", { doing: t(todoOf(c)) })] : [t("Waiting for your approval"), "attn"];
  if (c.stage === "ready") return c.toMove.missing.length ? [t("Not ready any more"), "attn", t(todoOf(c))] : [t("#{n} in your queue", { n: position(c) }), ""];
  if (c.stage === "building") {
    if (c.blocked) return [t("Blocked"), "over", c.blocked];
    const now = c.plan.tasks.find((x) => x.state === "doing") || c.plan.tasks.find((x) => x.state === "todo");
    return now ? [t("Now"), "", now.text] : c.next ? [t("Next"), "", c.next] : ["", ""];
  }
  if (c.stage === "review") return [c.delivery.changed ? t("It has to be delivered again") : t("Your review"), c.delivery.changed ? "attn" : "over"];
  return ["", ""];
}
function todoOf(c) {
  if (lacks(c, "no_design").length) return "writing the Design";
  if (lacks(c, "design_behind").length) return "bringing your decisions into the Design";
  if (lacks(c, "no_plan", "plan_tasks", "plan_goal", "plan_tests").length) return "writing the Plan";
  return "fixing points of the Design and the Plan";
}

export function cardHtml(c, hit) {
  const found = hit?.place ? `<span class="why"><b>${esc(t(hit.place))}</b>${hit.excerpt}</span>` : "";
  const links = linksOf(c);
  if (closed(c)) return `<button type="button" class="kcard mini" data-act="open" data-id="${esc(c.id)}">${iconOf(c, 16)}<span class="kt">${esc(c.title)}</span>${areaLabel(c, true)}${c.mergedInto && S.by.has(c.mergedInto) ? `<span class="kto">${esc(t("Merged into {title}", { title: cut(S.by.get(c.mergedInto).title, 40) }))}</span>` : ""}${found}</button>`;
  const [strong, tone, rest] = lead(c);
  const facts = [];
  if (c.pace.state === "stale") facts.push(`<i class="stop">${esc(plural(c.pace.days, "Stopped for {n} day", "Stopped for {n} days"))}</i>`);
  if (c.stage === "building" && c.questions.length) facts.push(`<i class="attn">${esc(plural(c.questions.length, "{n} open question", "{n} open questions"))}</i>`);
  if (failedChecks(c).length) facts.push(`<i class="stop">${esc(plural(failedChecks(c).length, "{n} failed", "{n} failed"))}</i>`);
  if (waiting(c).length) facts.push(`<i class="stop">${esc(plural(waiting(c).length, "{n} without proof", "{n} without proof"))}</i>`);
  if (["building", "review"].includes(c.stage)) {
    const tests = kinds(c, "tests");
    if (c.plan.tasks.length) facts.push(`<i>${bar(tasksDone(c), c.plan.tasks.length, "tk")}${esc(t("{n}/{m} tasks", { n: tasksDone(c), m: c.plan.tasks.length }))}</i>`);
    if (tests.length) facts.push(`<i>${bar(passed(tests), tests.length, "ts")}${esc(t("{n}/{m} tests", { n: passed(tests), m: tests.length }))}</i>`);
  }
  if (links.length) facts.push(`<i>${esc(plural(links.length, "{n} linked card", "{n} linked cards"))}</i>`);
  return `<button type="button" class="kcard ${c.working ? "live" : c.stage === "review" ? "hot" : ""}" data-act="open" data-id="${esc(c.id)}"><span class="kmeta">${iconOf(c, 20)}${areaLabel(c)}${ring(c)}</span><span class="kt">${esc(c.title)}</span>${strong || rest ? `<span class="kd ${tone}">${strong ? `<b>${esc(strong)}</b>` : ""}${rest ? ` ${esc(cut(rest, 90))}` : ""}</span>` : ""}${facts.length ? `<span class="ks">${facts.join("")}</span>` : ""}${c.working ? `<span class="kwho"><i class="dot live"></i>${esc(t("The agent is working on it"))}</span>` : ""}${found}</button>`;
}

const fold = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const belongs = (c, slug) => slug === "*" || (slug ? c.areas.includes(slug) : !mainArea(c).slug);
const inArea = (c) => belongs(c, S.area);
function filterAreas() {
  const areas = S.model.areas.filter((a) => !a.retired || S.model.cards.some((c) => !closed(c) && belongs(c, a.slug)));
  if (areas.length && S.model.cards.some((c) => belongs(c, ""))) areas.push(areaOf(""));
  return areas;
}
const byStage = {
  ready: (a, b) => (position(a) || 1e6) - (position(b) || 1e6), done: (a, b) => b.changed.localeCompare(a.changed), archived: (a, b) => b.changed.localeCompare(a.changed),
};
const column = (stage, hits) => S.model.cards.filter((c) => c.stage === stage && inArea(c) && (!hits || hits.has(c.id))).sort(byStage[stage] || ((a, b) => (daysIn(b) ?? -1) - (daysIn(a) ?? -1) || a.title.localeCompare(b.title)));

// Every word has to be somewhere in the card; the excerpt comes from the first place that is not in view.
export function search(q) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  if (!words.length) return null;
  const hits = new Map();
  for (const c of S.model.cards) {
    if (!inArea(c)) continue;
    const places = [["", c.title], ["Found in the id", c.id], ["Found in the summary", c.summary], ["Found in the next step", c.next], ["Found in the block", c.blocked], ...c.questions.map((x) => ["Found in a question", x.text]),
      ...decisions(c).map((x) => ["Found in a decision", `${x.question ? `${x.question} ` : ""}${x.text}`]), ...notes(c).map((x) => ["Found in a note", x.text]), ["Found in the Design", c.design.text], ["Found in the Plan", `${c.plan.goal} ${c.plan.tasks.map((x) => x.text).join(" ")} ${c.plan.checks.map((x) => x.text).join(" ")}`]].map(([place, text]) => [place, String(text || ""), fold(text)]);
    if (!words.every((w) => places.some((p) => p[2].includes(w)))) continue;
    if (words.every((w) => places[0][2].includes(w))) hits.set(c.id, {});
    else {
      const best = places.slice(1).map((p) => [p, words.filter((w) => p[2].includes(w)).length]).sort((a, b) => b[1] - a[1])[0][0];
      hits.set(c.id, { place: best[0], excerpt: excerpt(best[1], words) });
    }
  }
  return hits;
}
function excerpt(text, words) {
  const clean = text.replace(/\s+/g, " ");
  // Folding may change the length of the text: positions come from folding each letter.
  let low = "";
  const at = [];
  [...clean].forEach((ch, i) => {
    const f = fold(ch);
    low += f;
    for (let k = 0; k < f.length; k += 1) at.push(i);
  });
  const chars = [...clean];
  const word = words.find((w) => low.includes(w));
  if (!word) return esc(cut(clean, 90));
  const from = at[low.indexOf(word)];
  const to = at[low.indexOf(word) + word.length - 1] + 1;
  const start = Math.max(0, from - 34);
  const end = Math.min(chars.length, to + 50);
  return `${start ? "…" : ""}${esc(chars.slice(start, from).join(""))}<mark>${esc(chars.slice(from, to).join(""))}</mark>${esc(chars.slice(to, end).join(""))}${end < chars.length ? "…" : ""}`;
}

export function summaryHtml() {
  const cards = S.model.cards.filter(inArea);
  const of = (s) => cards.filter((c) => c.stage === s);
  return `<div class="wcount"><b>${cards.length}</b><span>${esc(plural(cards.length, "card", "cards"))}</span></div><div class="wsq" aria-hidden="true">${STAGES.flatMap((s) => of(s).map((c) => `<span class="sq ${S.stage && S.stage !== s ? "dim" : ""}" style="--c:var(--st-${s})" title="${esc(`${c.title} (${NAME[s]})`)}" data-act="open" data-id="${esc(c.id)}"></span>`)).join("")}</div><div class="wleg">${STAGES.filter((s) => of(s).length).map((s) => button(`<i style="--c:var(--st-${s})"></i>${NAME[s]} <b>${of(s).length}</b>`, "stage", { v: s, cls: `lg ${S.stage === s ? "on" : ""}`, "aria-pressed": String(S.stage === s) })).join("")}</div>`;
}
export function filterHtml() {
  const chip = (slug, label, n, pic = "") => button(`${pic}${esc(label)} <b>${n}</b>`, "area", { v: slug, cls: `chip ${S.area === slug ? "on" : ""}`, "aria-pressed": String(S.area === slug) });
  const count = (slug) => S.model.cards.filter((c) => belongs(c, slug)).length;
  const areas = filterAreas();
  const find = S.page === "memory" ? t("Search the memory") : t("Search cards");
  return `<div class="chips" role="group" aria-label="${esc(t("Filter by area"))}">${chip("*", t("All"), S.model.cards.length)}${areas.map((a) => chip(a.slug, a.name, count(a.slug), icon(a.slug, "", 16))).join("")}</div><span class="sp"></span><label class="search">${ICON.search}<input type="search" id="q" name="q" value="${esc(S.q)}" placeholder="${esc(find)}" aria-label="${esc(find)}" autocomplete="off"><kbd aria-hidden="true">/</kbd></label>${areas.length && S.page === "board" ? button(`<i aria-hidden="true"></i>${esc(t("Group by area"))}`, "group", { cls: "btn sw", role: "switch", "aria-checked": String(S.grouped) }) : ""}${button(esc(t("Note an idea")), "idea", { cls: "btn primary" })}`;
}

function heading(stage, shown, total, hits) {
  const limit = { building: S.model.limits.building, review: S.model.limits.review }[stage];
  const all = S.model.cards.filter((c) => c.stage === stage && !c.hold).length;
  const over = limit && all > limit;
  const tip = !limit ? "" : over ? t("{n} in {stage}, and the limit you set is {m}: finish something before starting more", { n: all, m: limit, stage: NAME[stage] }) : t("{n} in {stage}; the limit you set is {m}", { n: all, m: limit, stage: NAME[stage] });
  return `<h2 class="colhead" style="--stage:var(--st-${stage})" id="h-${stage}"><i class="smark" aria-hidden="true"></i>${NAME[stage]}<span class="num">${hits ? esc(t("{n} of {m}", { n: shown, m: total })) : total}</span>${limit ? `<span class="pwip ${over ? "over" : ""}" title="${esc(tip)}"><span aria-hidden="true">${bar(Math.min(all, limit), limit, "st")}</span><span aria-label="${esc(tip)}">${all}/${limit}</span></span>` : ""}${stage === "archived" ? button(ICON.close, "archived", { cls: "iconbtn", "aria-label": t("Hide the archived cards") }) : ""}</h2>`;
}
function columnHtml(stage, cards, hits, lane) {
  return `<div class="col" role="list" aria-labelledby="h-${stage}">${cards.map((c) => `<div role="listitem">${cardHtml(c, hits?.get(c.id))}</div>`).join("") || (lane ? "" : `<p class="emptyl">${esc(hits ? t("No match") : t("No cards"))}</p>`)}</div>`;
}

// An ordinary section owns its address, even when an undefined area shares its slug.
const areaRoute = (a) => S.model.project.sections.some((s) => !s.area && s.slug === a.slug) ? `area:${a.slug}` : a.slug;
const noGoal = () => t("This area has no goal and no rules yet.");
const defineArea = () => t("Ask the agent to define the area with you, or say that it only groups cards.");
function areaStrip() {
  const a = S.byArea.get(S.area);
  if (!a || (a.grouping && !a.defined)) return "";
  if (!a.defined) return `<div class="area-strip"><div><p class="area-goal">${esc(noGoal())}</p><p class="area-sub">${esc(defineArea())}</p></div></div>`;
  const on = handlers(a.links);
  const link = (name, html) => name.startsWith("#") ? button(html, "section", { v: areaRoute(a) + name, cls: "lk" }) : on.link(name, html);
  let sub = esc(t("Permanent"));
  if (a.epic) {
    const cards = S.model.cards.filter((c) => inArea(c) && !c.mergedInto && c.stage !== "archived");
    const done = cards.filter((c) => c.stage === "done").length;
    const progress = plural(cards.length, "Epic, {done} of {n} card done.", "Epic, {done} of {n} cards done.", { done });
    const end = a.ends ? `${esc(t("Ends when:"))} ${inline(a.ends, { link })}` : esc(t("Ends when all its cards are done"));
    sub = `${esc(progress)} ${end}`;
  }
  return `<div class="area-strip"><div><p class="area-goal">${inline(a.goal, { link })}</p><p class="area-sub">${sub}</p></div>${button(esc(t("See the area")), "section", { v: areaRoute(a), cls: "btn sml" })}</div>`;
}

export function boardHtml() {
  return areaStrip() + columnsHtml();
}

function columnsHtml() {
  const { model } = S;
  if (!model.cards.length) return `<div class="none"><h2>${esc(t("No cards yet"))}</h2><p>${esc(t("Tell the agent what you want to make, or note an idea here. It becomes the first card."))}</p>${button(esc(t("Note an idea")), "idea", { cls: "btn primary" })}</div>`;
  const hits = search(S.q);
  const count = (s) => column(s, hits).length;
  const cols = [...COLUMNS, ...(S.archived ? ["archived"] : [])];
  let top = "";
  if (hits) {
    const n = STAGES.reduce((sum, s) => sum + count(s), 0);
    const inMemory = memoryHits(S.q).length;
    top = `<div class="found" role="status"><b>${esc(n ? plural(n, "{n} card matches “{q}”", "{n} cards match “{q}”", { q: S.q }) : t("No card matches “{q}”", { q: S.q }))}</b>${count("idea") && !S.ideas ? button(esc(plural(count("idea"), "Show {n} idea", "Show {n} ideas")), "ideas", { cls: "btn sml" }) : ""}${count("archived") && !S.archived ? button(esc(plural(count("archived"), "Show {n} archived card", "Show {n} archived cards")), "archived", { cls: "btn sml" }) : ""}${inMemory ? button(esc(plural(inMemory, "See {n} entry in Memory", "See {n} entries in Memory")), "inmemory", { cls: "btn sml" }) : ""}${button(esc(t("Clear search")), "clear", { cls: "btn sml" })}</div>`;
    if (!n) return `${top}<div class="none"><h2>${esc(t("Nothing here with these words"))}</h2><p>${esc(S.area !== "*" ? t("The search looks only at the area you chose. Try all areas, or fewer words.") : t("The search looks at titles, summaries, questions, decisions, notes, Designs and Plans. Try fewer words."))}</p>${S.area !== "*" ? button(esc(t("Search all areas")), "area", { v: "*" }) : ""}</div>`;
  }
  const ideas = column("idea", hits);
  const drawer = S.ideas ? `<aside class="ideas" aria-label="${esc(t("Ideas"))}"><div class="ih"><h2>${esc(t("Ideas"))}</h2><span class="num">${ideas.length}</span>${button(ICON.close, "ideas", { cls: "iconbtn", "aria-label": t("Hide the ideas"), "aria-expanded": "true" })}</div><p>${esc(t("Noted, and nobody is defining them. To start one, tell the agent."))}</p><div class="ilist">${ideas.map((c) => `<button type="button" class="irow" data-act="open" data-id="${esc(c.id)}">${iconOf(c, 18)}<span><b>${esc(c.title)}</b><small>${areaLabel(c, true) || esc(mainArea(c).name)}, ${esc([ago(c.changed), c.questions.length ? plural(c.questions.length, "{n} open question", "{n} open questions") : ""].filter(Boolean).join(", "))}</small>${hits?.get(c.id)?.place ? `<span class="why"><b>${esc(t(hits.get(c.id).place))}</b>${hits.get(c.id).excerpt}</span>` : ""}</span></button>`).join("") || dim(t("No ideas"))}</div></aside>`
    : button(esc(`${t("Ideas")} ${ideas.length}`), "ideas", { cls: "sidebtn dash", "aria-expanded": "false" });
  const old = S.archived ? "" : button(esc(`${t("Archived")} ${count("archived")}`), "archived", { cls: "sidebtn", "aria-expanded": "false" });
  const head = (s) => heading(s, count(s), column(s).length, hits);
  const grid = `style="--cols:${cols.length}"`;
  const dimmed = (s) => (S.stage && S.stage !== s && cols.includes(S.stage) ? "dim" : "");
  let body;
  if (!S.grouped) body = `<div class="board" ${grid}>${cols.map((s) => `<div class="colwrap ${dimmed(s)}" data-col="${NAME[s]}">${head(s)}${columnHtml(s, column(s, hits), hits)}</div>`).join("")}</div>`;
  else {
    const lanes = [...model.areas.map((a) => a.slug), ""].map((slug) => [slug, cols.map((s) => column(s, hits).filter((c) => mainArea(c).slug === slug))]).filter(([, by]) => by.some((x) => x.length));
    body = `<div class="board" ${grid}>${cols.map((s) => `<div class="colwrap ${dimmed(s)}" data-col="${NAME[s]}">${head(s)}</div>`).join("")}</div>${lanes.map(([slug, by]) => {
      const open = !S.closed[`a-${slug || "-"}`];
      return `<section class="lane"><h3>${button(`${open ? ICON.down : ICON.right}${icon(slug, "", 18)}${esc(areaOf(slug).name)}<span class="num">${by.flat().length}</span>`, "lane", { v: slug || "-", cls: "lanehd", "aria-expanded": String(open) })}</h3>${open ? `<div class="board" ${grid}>${by.map((list, i) => `<div class="colwrap ${dimmed(cols[i])}">${columnHtml(cols[i], list, hits, true)}</div>`).join("")}</div>` : ""}</section>`;
    }).join("")}`;
  }
  return `${top}<div class="work">${drawer}<div class="middle"><div class="edge" id="edge" hidden></div><div class="boardwrap" id="cols" tabindex="-1">${body}</div></div>${old}</div>
  <p class="legend"><span>${esc(t("The number is how many days the card is in the stage; the ring fills up as it takes longer than expected."))}</span><span>${esc(t("Keys: arrows move between cards, Enter opens, / searches, c notes an idea, Esc closes."))}</span></p>`;
}

// --- Where we are --------------------------------------------------------------------------------

export function whereCounts() {
  const o = S.model.order;
  return { review: o.review, designs: o.designs, questions: o.questions, stopped: o.stopped.filter((id) => !o.questions.some((q) => q.id === id)), next: o.queue.slice(0, 1) };
}
export function whereHtml() {
  const w = whereCounts();
  const o = S.model.order;
  const row = (id, title, sub, label) => {
    const c = S.by.get(id);
    return `<li><button type="button" class="wa ${label ? "" : "info"}" data-act="open" data-id="${esc(id)}">${iconOf(c, 20)}<span><b>${esc(title)}</b><small>${sub}</small></span>${label ? `<em>${esc(t(label))}</em>` : ""}</button></li>`;
  };
  const group = (title, note, rows, more = "") => (rows.length ? `<section><h3>${esc(t(title))}</h3><p>${esc(note)}</p><ul>${rows.join("")}</ul>${more}</section>` : "");
  const title = (id) => S.by.get(id).title;
  const total = w.review.length + w.designs.length + w.questions.length + w.stopped.length + w.next.length;
  const first = w.review.length ? plural(w.review.length, "Start with the delivery: it is ready and waits for your approval.", "Start with the {n} deliveries: they are ready and wait for your approval.") : w.designs.length ? t("Start with the Designs that wait for your approval.") : w.questions.length ? t("Start with the first answer.") : "";
  const shown = S.allQuestions ? w.questions : w.questions.slice(0, 3);
  const calm = [...o.building.map((id) => {
    const c = S.by.get(id);
    return row(id, c.title, esc(c.hold ? t("Paused") : c.blocked ? `${t("Blocked")}: ${cut(c.blocked, 80)}` : t("The agent is building it: {n} of {m} tasks done", { n: tasksDone(c), m: c.plan.tasks.length })));
  }), ...o.paused.filter((id) => !o.building.includes(id)).map((id) => row(id, title(id), esc(`${t("Paused")}: ${cut(S.by.get(id).hold, 60)}`)))];
  return `<div class="around"><h2 id="wtitle" tabindex="-1">${esc(t("Where we are"))}</h2>${button(ICON.close, "where", { cls: "iconbtn", "aria-label": t("Close") })}</div>
  <p class="wlead">${total ? `<b>${esc(plural(total, "{n} thing depends on you.", "{n} things depend on you."))}</b> ${esc(first)}` : `<b>${esc(t("Nothing depends on you now."))}</b>`}</p>
  ${group("Review", t("Try it, then approve or ask for changes."), w.review.map((id) => {
    const c = S.by.get(id);
    return row(id, c.title, esc(c.delivery.changed ? t("It changed after the delivery: the agent has to deliver it again") : failedChecks(c).length ? t("A check failed: it cannot be approved") : waiting(c).length ? plural(waiting(c).length, "{n} item was not verified: you accept it or not", "{n} items were not verified: you accept them or not") : t("Everything has proof")), "Review");
  }))}
  ${group("Approve", t("The Design is ready to read."), w.designs.map((id) => row(id, title(id), esc(t("Approve it and the card enters your queue")), "Read")))}
  ${group("Answer", w.questions.length > 3 && !S.allQuestions ? t("The 3 that free the most work, of {n}.", { n: w.questions.length }) : t("The agent cannot go on with these without you."), shown.map(({ id, question }) => {
    const c = S.by.get(id);
    const q = c.questions.find((x) => x.id === question || x.text === question);
    return row(id, cut(q?.text || c.title, 140), `${c.pace.state === "stale" ? `<span class="stop">${esc(plural(c.pace.days, "Stopped for {n} day", "Stopped for {n} days"))}</span> ` : ""}${esc(cut(c.title, 60))}`, "Answer");
  }), w.questions.length > 3 ? button(esc(S.allQuestions ? t("Show fewer") : t("Show all {n}", { n: w.questions.length })), "allquestions", { cls: "more", "aria-expanded": String(S.allQuestions) }) : "")}
  ${group("Decide", t("These cards stopped: resume, pause or archive."), w.stopped.map((id) => row(id, title(id), esc(S.by.get(id).pace.state === "back" ? t("The pause ended") : plural(S.by.get(id).pace.days, "Stopped for {n} day", "Stopped for {n} days")), "Decide")))}
  ${group("Start next", t("First in your queue. The agent starts when you approve."), w.next.map((id) => row(id, title(id), esc(plural(S.by.get(id).plan.tasks.length, "{n} task planned", "{n} tasks planned")), "Open")))}
  ${calm.length ? `<section class="wfyi"><h3>${esc(t("Just so you know"))}</h3><ul>${calm.join("")}</ul></section>` : ""}`;
}

// --- An open card --------------------------------------------------------------------------------

function stateOf(c) {
  const n = daysIn(c);
  const long = (now, one, many) => (n ? plural(n, one, many) : t(now));
  if (c.mergedInto) return [t("Merged into another card"), false];
  if (c.hold) return [c.pace.state === "back" ? t("The pause ended") : t("Paused"), c.pace.state === "back"];
  if (c.pace.state === "stale") return [plural(c.pace.days, "Stopped for {n} day", "Stopped for {n} days"), true];
  if (c.questions.length && !["idea", "building", "review"].includes(c.stage)) return [long("Waiting for your answer", "Waiting for your answer, {n} day", "Waiting for your answer, {n} days"), true];
  if (["shaping", "ready"].includes(c.stage) && decisionOf(c)) return [c.stage === "ready" ? t("#{n} in your queue", { n: position(c) }) : t("Waiting for your approval"), c.stage === "shaping"];
  return {
    idea: [t("Nobody is defining it yet"), false], shaping: [long("Being defined", "Being defined, {n} day", "Being defined, {n} days"), false], ready: [t("Not ready any more"), true],
    building: [long("Being built", "Being built, {n} day", "Being built, {n} days"), false], review: [long("Waiting for your review", "Waiting for your review, {n} day", "Waiting for your review, {n} days"), true],
    done: [t("Done on {date}", { date: date(entered(c, "done")?.date) }), false], archived: [t("Archived on {date}", { date: date(entered(c, "archived")?.date) }), false],
  }[c.stage];
}

export const keyOf = (q) => (q.id ? `^${q.id}` : q.text);
function questionBody(c, q) {
  const key = keyOf(q);
  return `<div class="qa">${q.options.length ? `<div class="opts">${q.options.map((o) => button(esc(o), "answer", { id: key, v: o })).join("")}</div>` : ""}<form class="own" data-act="answer" data-id="${esc(key)}"><input type="text" name="a-${esc(key)}" maxlength="500" aria-label="${esc(t("Your answer to: {q}", { q: q.text }))}" placeholder="${esc(q.options.length ? t("Or write your own answer") : t("Write your answer"))}"><button type="submit" class="btn" data-act="own" data-id="${esc(key)}">${esc(t("Save answer"))}</button></form></div>`;
}

// The steps of the user, in order: required ones, optional ones and the decision that closes them.
export function stepsOf(c) {
  const need = (S.done.get(c.id) || []).filter((x) => x.stage === c.stage).map((x) => ({ ...x, done: true }));
  const extra = [];
  const kind = decisionOf(c);
  const marked = (k) => c.steps.includes(k);
  const three = button(esc(t("Resume")), "resume") + button(esc(t("Pause…")), "pause") + button(esc(t("Archive…")), "archive");
  if (stopped(c)) (kind ? extra : need).push({ k: "stopped", title: c.pace.state === "back" ? t("The pause ended: resume, pause again or archive?") : t("Resume, pause or archive?"), sub: c.pace.state === "back" ? c.hold : `${plural(c.pace.days, "No change for {n} day.", "No change for {n} days.")}${c.questions.length ? ` ${t("Answering a question also resumes it.")}` : ""}`, acts: three });
  if (c.stage !== "idea" && !closed(c) && !c.hold) for (const q of c.questions) (kind && kind !== "review" ? extra : need).push({ k: `q-${keyOf(q)}`, title: q.text, body: questionBody(c, q) });
  if (kind === "review") {
    const items = waiting(c);
    const yes = acceptedOf(c);
    const before = (text) => c.plan.checks.find((x) => x.text === text)?.previous;
    need.push({ k: "try", title: c.plan.tryIt.length ? t("Try it") : t("Look at the delivery"), sub: c.plan.tryIt.length ? "" : t("The agent left no steps to try. You can ask for them."), can: t("Mark as done"), done: marked("try"), note: t("Marked as done by you"), body: c.plan.tryIt.length ? `<ol class="steps">${c.plan.tryIt.map((x) => `<li>${line(x, c)}</li>`).join("")}</ol>` : "" });
    if (items.length) need.push({ k: "accept", title: t("Accept what was not verified"), sub: t("These have no proof. Accept each one as it is, or ask for changes."), done: yes.length === items.length, note: t("Accepted by you"), keep: true, body: `<ul class="acc">${items.map((p) => `<li><span>${line(p.text, c)}${before(p.text) ? `<small>${esc(t("Proof of the delivery before: {proof}", { proof: before(p.text) }))}</small>` : ""}</span>${yes.includes(p.text) ? `<span class="yes">${mark("done")}${esc(t("Accepted"))}</span>${button(esc(t("Undo")), "accept", { v: p.text, cls: "btn quiet" })}` : button(esc(t("Accept as it is")), "accept", { v: p.text })}</li>`).join("")}</ul>` });
  }
  if (kind === "queue" || kind === "start") need.push({ k: "read", title: t("Read the Design"), sub: t("It says what will be made and what stays out."), can: t("Mark as read"), done: marked("read"), note: t("Marked as read by you"), acts: button(esc(t("Open the Design")), "tab", { v: "design" }) });
  return { need, extra, kind };
}

export const canApprove = (c) => !c.delivery?.changed && !failedChecks(c).length;
export function decideButtons(c, cls = "btn big") {
  const kind = decisionOf(c);
  if (!kind) return "";
  if (kind !== "review") return button(esc(kind === "start" ? t("Approve the start") : t("Approve for the queue")), "decide", { v: kind, cls: `${cls} primary` });
  return button(esc(t("Ask for changes…")), "changes", { cls: `${cls} ${canApprove(c) ? "" : "primary"}` }) + (canApprove(c) ? button(esc(t("Approve…")), "approve", { cls: `${cls} primary` }) : "");
}

function stepHtml(r, n, current, optional) {
  const acts = r.done ? (r.can && S.model.live ? button(esc(t("Undo")), "mark", { v: r.k, cls: "btn quiet" }) : "") : `${r.acts || ""}${r.can && S.model.live ? button(esc(r.can), "mark", { v: r.k }) : ""}`;
  const note = r.done ? (r.answer ? `<p class="sub">${esc(t("You answered"))} <q>${esc(r.answer)}</q></p>` : r.note ? `<p class="sub">${esc(r.note)}</p>` : "") : r.sub ? `<p class="sub">${esc(r.sub)}</p>` : "";
  return `<li class="step ${r.done ? "off" : ""} ${current ? "now" : ""} ${optional ? "opt" : ""}"><span class="nb">${r.done ? mark("done") : optional ? "" : n}</span><div class="st"><div class="sh"><h4>${esc(r.title)}</h4>${current ? `<em class="nx">${esc(t("Next"))}</em>` : ""}${acts ? `<span class="acts">${acts}</span>` : ""}</div>${note}${r.body && (!r.done || r.keep) ? `<div class="sb">${r.body}</div>` : ""}</div></li>`;
}

export function turnHtml(c) {
  const [state, hot] = stateOf(c);
  const { need, extra, kind } = stepsOf(c);
  const more = extra.length ? `<p class="grp"><b>${esc(t("Optional"))}</b> ${esc(kind ? t("You can decide without these.") : t("Nothing here holds the card."))}</p><ol class="steplist">${extra.map((r) => stepHtml(r, 0, false, true)).join("")}</ol>` : "";
  const head = `<h3 id="yt" tabindex="-1">${esc(t("Your turn"))}</h3>`;
  const quiet = (strong, rest, tail = "", right = state) => `<section class="turn quiet" aria-labelledby="yt"><div class="calm">${head}<p><b>${esc(strong)}</b> ${esc(rest)}</p>${right ? `<span class="state">${c.working ? '<i class="dot live"></i>' : ""}${esc(right)}</span>` : ""}</div>${tail}${more}</section>`;
  if (c.stage === "idea" && !c.hold) return quiet(t("Start when you want."), t("Say this to the agent in the chat, and the card goes to Shaping."), say(t("Let us define “{title}” ({id})", { title: c.title, id: c.id })));
  if (c.hold && c.pace.state !== "back") return quiet(t("Paused."), `${c.hold}. ${t("Back: {when}", { when: /^\d{4}-/.test(c.until) ? date(c.until) : c.until || "?" })}`.replace(/\.\./g, "."), `<p class="calmacts">${button(esc(t("Resume")), "resume")}</p>`, "");
  if (!need.length && !kind) {
    const text = {
      shaping: [t("Nothing for you now."), t("The agent is {doing}.", { doing: t(todoOf(c)) })], ready: [t("Nothing for you now."), t("The agent is {doing}.", { doing: t(todoOf(c)) })], building: [t("Nothing for you now."), c.blocked ? `${t("Blocked")}: ${c.blocked}` : t("The card comes back to you in Review.")],
      done: [t("Nothing left for you."), t("Done does not reopen. A new request becomes a new card.")], archived: [t("Nothing left for you."), ""],
    }[c.stage];
    return quiet(text[0], text[1]);
  }
  const did = need.filter((r) => r.done).length;
  const left = need.length - did;
  const at = need.findIndex((r) => !r.done);
  const open = kind === "review" && need.some((r) => r.k === "accept" && !r.done);
  const why = kind !== "review" ? "" : c.delivery.changed ? t("Something changed after the delivery, so it cannot be approved. The agent has to deliver it again.") : failedChecks(c).length ? t("A check failed, so it cannot be approved: {name}", { name: failedChecks(c).map((p) => p.text).join("; ") }) : open ? t("To approve, first accept what was not verified.") : "";
  const last = why || (left ? plural(left, "{n} step above is still open. You can decide anyway.", "{n} steps above are still open. You can decide anyway.") : t("Your steps are done."));
  const after = c.stage === "shaping" ? (left ? t("After that, the agent finishes the Design and the Plan and asks for your approval.") : t("Nothing else for you now. The agent goes on from here.")) : left ? t("After that, the agent goes on.") : t("Nothing else for you now.");
  const title = { review: t("Approve or ask for changes"), queue: t("Approve it for the queue"), start: t("Approve the start") }[kind];
  return `<section class="turn ${!left && !kind ? "all" : ""}" aria-labelledby="yt"><header>${head}<span class="state ${hot ? "hot" : ""}">${esc(state)}</span><span class="pg"><span>${esc(!left && !kind ? t("All done") : t("{n} of {m} done", { n: did, m: need.length + (kind ? 1 : 0) }))}</span><i aria-hidden="true">${need.map((r) => `<u class="${r.done ? "on" : ""}"></u>`).join("")}${kind ? "<u></u>" : ""}</i></span></header>
  <ol class="steplist">${need.map((r, i) => stepHtml(r, i + 1, i === at, false)).join("")}</ol>${more}
  ${kind ? `<div class="decide ${!left ? "now" : ""}" id="decide"><span class="nb">${need.length + 1}</span><div class="st"><div class="sh"><h4>${esc(title)}</h4>${!left ? `<em class="nx">${esc(t("Next"))}</em>` : ""}</div><p class="sub">${esc(last)}</p></div><span class="acts">${decideButtons(c)}</span></div>` : `<p class="then">${esc(after)}</p>`}</section>`;
}

const rows = (key, list, cap = 5) => {
  const open = S.all[key] || list.length <= cap + 1;
  return `<ul class="rows">${(open ? list : list.slice(0, cap)).map((r) => `<li>${r.state ? mark(r.state) : ""}<div>${r.text}${r.sub ? `<small>${r.sub}</small>` : ""}</div></li>`).join("")}</ul>${list.length > cap + 1 ? button(esc(open ? t("Show fewer") : t("Show all {n}", { n: list.length })), "all", { v: key, cls: "more", "aria-expanded": String(Boolean(open)) }) : ""}`;
};
const TASK = { done: "done", doing: "doing", todo: "todo", skipped: "skip" };
const CHECK = { passed: "done", pending: "todo", failed: "failed" };
const taskRows = (c) => c.plan.tasks.map((x) => ({ state: TASK[x.state], text: x.state === "doing" ? `<b>${line(x.text, c)}</b>` : line(x.text, c), sub: x.state === "skipped" ? esc(t("Skipped: {why}", { why: x.why || t("no reason written") })) : "" }));
const checkRows = (c, kind) => kinds(c, kind).map((x) => ({
  state: CHECK[x.state], text: line(x.text, c),
  sub: x.state === "failed" ? esc(t("Failed: {why}", { why: x.result })) : x.proof ? `${esc(t("Proof:"))} ${line(`${x.proof.command}, ${x.proof.result}`, c)}` : x.previous ? esc(t("Proof of the delivery before: {proof}", { proof: x.previous })) : "",
}));
function work(c, cap, key = "") {
  const tests = kinds(c, "tests");
  const screens = kinds(c, "screens");
  return `${c.plan.tasks.length ? section(t("Tasks"), t("{n} of {m}", { n: tasksDone(c), m: c.plan.tasks.length }), rows(`${key}tasks`, taskRows(c), cap)) : ""}${tests.length ? section(t("Tests"), t("{n} of {m}", { n: passed(tests), m: tests.length }), rows(`${key}tests`, checkRows(c, "tests"), cap), c.plan.manualWhy) : ""}${screens.length ? section(t("Screens compared"), t("{n} of {m}", { n: passed(screens), m: screens.length }), rows(`${key}screens`, checkRows(c, "screens"), cap)) : ""}`;
}

// The start of the Design: its first paragraph and its first diagram.
function opening(c) {
  const lines = c.design.text.split("\n");
  const at = lines.findIndex((l) => l.trim() && !/^\s*(#|```|~~~|\||>|!\[|<!--|---)/.test(l));
  let end = at;
  while (end >= 0 && end < lines.length && lines[end].trim() && !/^\s*(#|```|\|)/.test(lines[end])) end += 1;
  const flow = c.design.text.match(/```mermaid\n[\s\S]*?\n```/)?.[0] || "";
  return at < 0 && !flow ? "" : documentHtml(`${at < 0 ? "" : lines.slice(at, end).join("\n")}\n\n${flow}`, c.links, c);
}
function shots(c) {
  const list = c.plan.images.map((i) => ({ ...i, link: own(c.links, i.target) }));
  if (!list.length) return "";
  const show = S.all.shots ? list : list.slice(0, 4);
  return section(t("Screens"), list.length, `<div class="shots">${show.map((i) => handlers(c.links, c).image(i.target, i.text)).join("")}</div>${list.length > 4 ? button(esc(S.all.shots ? t("Show fewer") : t("Show all {n}", { n: list.length })), "all", { v: "shots", cls: "more", "aria-expanded": String(Boolean(S.all.shots)) }) : ""}`);
}

// Cards that speak of the same subject: the rarer the words in common, the closer they are.
const wordsOf = (c) => new Set(fold(`${c.title} ${c.summary}`).match(/[a-z0-9]{4,}/g) || []);
export function similar(c) {
  const linked = new Set([c.id, ...linksOf(c).map((l) => l.card.id)]);
  const all = S.model.cards.filter((o) => !o.mergedInto).map((o) => ({ o, words: wordsOf(o) }));
  const own_ = wordsOf(c);
  const weight = new Map([...own_].map((w) => [w, Math.log(all.length / all.filter((x) => x.words.has(w)).length)]));
  return all.filter((x) => !linked.has(x.o.id)).map((x) => ({ o: x.o, common: [...own_].filter((w) => x.words.has(w) && weight.get(w) > 1) }))
    .filter((x) => x.common.length > 1).sort((a, b) => b.common.reduce((n, w) => n + weight.get(w), 0) - a.common.reduce((n, w) => n + weight.get(w), 0)).slice(0, 3).map((x) => x.o);
}
const similarRows = (c) => {
  const list = similar(c);
  return list.length ? section(t("Similar cards"), "", `<div class="srows">${list.map((o) => sideRow(iconOf(o, 18), o.title, o.mergedInto ? "" : NAME[o.stage], "open", { id: o.id })).join("")}</div>`) : "";
};

function overview(c) {
  const text = (x) => `<p class="tx">${line(x, c)}</p>`;
  if (c.stage === "idea") return section(t("What it is"), "", c.summary ? text(c.summary) : dim(t("No summary yet."))) + (c.questions.length ? section(t("Open questions"), c.questions.length, `<div class="qlist">${c.questions.map((q) => `<div><h4>${esc(q.text)}</h4>${questionBody(c, q)}</div>`).join("")}</div>`, t("They can wait until we define this card.")) : "") + noteRows(c) + similarRows(c);
  let html = "";
  if (c.stage === "shaping" || c.stage === "ready") html += section(t("What it will do"), "", c.design.exists ? opening(c) : dim(t("The Design is not written yet.")));
  if (c.stage === "building") {
    const now = c.plan.tasks.filter((x) => x.state === "doing").map((x) => x.text);
    html += section(t("Working on now"), "", now.length ? now.map(text).join("") : c.next ? text(c.next) : dim(t("The agent has not written which task it is on.")));
    if (c.blocked) html += section(t("Blocked"), "", text(c.blocked));
  }
  if (c.stage === "review" || c.stage === "done") {
    const came = entered(c, "review")?.note;
    html += section(t("What was delivered"), "", text(came || c.summary));
  }
  if (c.stage === "archived") html += section(t("Why it was archived"), "", text(entered(c, "archived")?.note || (c.mergedInto ? t("It was merged into another card.") : t("No reason written."))));
  return html + shots(c) + work(c, 5) + noteRows(c);
}
const noteRows = (c) => (notes(c).length ? section(t("Notes of the agent"), notes(c).length, rows("notes", [...notes(c)].reverse().map((n) => ({ text: line(n.text, c), sub: esc(date(n.date)) })), 3)) : "");

export function memoryRow(m, c, showCard = false) {
  const who = m.kind === "decision" || m.by === "user" ? t("You") : t("Agent");
  return `<li id="m-${esc(c.id)}-${esc(m.id)}" class="${m.replacedBy ? "old" : ""}">${m.question ? `<p class="mq">${esc(m.question)}</p>` : ""}<p class="mx">${line(m.text, c)}</p>${m.why ? `<p class="mw">${esc(t("Why: {why}", { why: m.why }))}</p>` : ""}${m.exception ? `<p class="mw">${esc(t("Exception to {rule}", { rule: m.exception }))}</p>` : ""}${m.quote && fold(m.quote) !== fold(m.text) ? `<details><summary>${esc(t("Your words"))}</summary><q>${esc(m.quote)}</q></details>` : ""}<p class="mm">${[who, date(m.date), m.id ? `<code>^${esc(m.id)}</code>` : "", m.replacedBy ? esc(t("replaced by {id}", { id: `^${m.replacedBy}` })) : "", showCard ? button(esc(cut(c.title, 60)), "open", { id: c.id, v: "memory", cls: "lk" }) : ""].filter(Boolean).join(", ")}</p></li>`;
}

function tabHtml(c) {
  if (S.tab === "overview") return overview(c);
  if (S.tab === "design") {
    if (!c.design.exists) return dim(t("The Design is not written yet."));
    const out = c.memory.filter((m) => c.design.uncovered.includes(m.id));
    return `${out.length ? `<div class="notice"><b>${esc(plural(out.length, "{n} decision is not in the Design yet", "{n} decisions are not in the Design yet"))}</b><ul>${out.map((m) => `<li>${line(m.text, c)}</li>`).join("")}</ul></div>` : ""}${documentHtml(c.design.text, c.links, c)}`;
  }
  if (S.tab === "plan") {
    if (!c.plan.exists) return dim(t("The agent writes the Plan after the Design."));
    return `<p class="kn lone">${esc(t("Written for the agent. What you decide is in the Design."))}</p>${c.plan.goal ? section(t("Goal"), "", documentHtml(c.plan.goal, c.links, c)) : ""}${work(c, 999, "p")}${c.plan.approach ? section(t("Approach"), "", documentHtml(c.plan.approach, c.links, c, 4)) : ""}`;
  }
  if (S.tab === "memory") {
    const list = (all) => (all.length ? `<ul class="mlist">${[...all].reverse().map((m) => memoryRow(m, c)).join("")}</ul>` : dim(t("None yet.")));
    return section(t("Decisions"), decisions(c).length, list(decisions(c)), t("Yours.")) + section(t("Notes"), notes(c).length, list(notes(c)), t("Written by the agent.")) + (c.replaced.length ? section(t("Replaced"), c.replaced.length, list(c.replaced)) : "");
  }
  const events = [...c.log].reverse().map((e) => {
    const what = e.to ? (e.from && e.from !== "new" ? t("From {from} to {to}", { from: NAME[e.from] || e.from, to: NAME[e.to] || e.to }) : t("Noted in {to}", { to: NAME[e.to] || e.to })) : other(e);
    return `<li><time>${esc(date(e.date) || "?")}</time><div><p>${esc(what)}${e.by ? ` <span>${esc(e.by === "user" ? t("by you") : t("by the agent"))}</span>` : ""}</p>${e.quote ? `<q>${esc(e.quote)}</q>` : ""}${e.note ? `<p class="mw">${line(e.note, c)}</p>` : ""}</div></li>`;
  });
  return section(t("History"), "", events.length ? `<ol class="time">${events.join("")}</ol>` : dim(t("No history yet.")));
}
function other(e) {
  const said = e.text;
  const q = said.match(/^answered "(.*)"$/s);
  if (q) return t("Answered: {q}", { q: q[1].replace(/\\"/g, '"') });
  return { paused: t("Paused"), resumed: t("Resumed") }[said] || said;
}

function gate(c) {
  const row = (ok, label, value = "", who = "") => ({ ok, label, value, who });
  const work_ = [row(c.plan.tasks.length > 0 && tasksDone(c) === c.plan.tasks.length, t("Tasks finished"), t("{n} of {m}", { n: tasksDone(c), m: c.plan.tasks.length })), row(kinds(c, "tests").length > 0 && passed(kinds(c, "tests")) === kinds(c, "tests").length, t("Tests with proof"), t("{n} of {m}", { n: passed(kinds(c, "tests")), m: kinds(c, "tests").length })), ...(kinds(c, "screens").length ? [row(passed(kinds(c, "screens")) === kinds(c, "screens").length, t("Screens match the prototype"), t("{n} of {m}", { n: passed(kinds(c, "screens")), m: kinds(c, "screens").length }))] : [])];
  let title;
  let list;
  if (c.mergedInto || c.stage === "archived") return "";
  if (c.stage === "idea") [title, list] = [t("To start Shaping"), [row(false, t("You choose to define it"), "", "you")]];
  else if (c.stage === "shaping" || c.stage === "ready") {
    title = c.stage === "shaping" ? t("To enter the queue") : t("To start Building");
    const total = decisions(c).filter((m) => !m.noDesign).length;
    list = [row(!c.questions.length, t("Questions answered"), c.questions.length ? plural(c.questions.length, "{n} open", "{n} open") : "", "you"),
      row(c.design.exists && !c.design.uncovered.length, t("Design covers your decisions"), !c.design.exists ? t("Not written") : total ? t("{n} of {m}", { n: total - c.design.uncovered.length, m: total }) : ""),
      ...(lacks(c, "design_links").length ? [row(false, t("Files the Design points to"), plural(c.design.broken.length, "{n} missing", "{n} missing"))] : []),
      row(c.plan.exists && !lacks(c, "plan_tasks", "plan_goal").length, t("Plan with goal and tasks"), c.plan.tasks.length || t("Not written")),
      row(kinds(c, "tests").length > 0 && !lacks(c, "plan_manual").length, t("Tests planned"), kinds(c, "tests").length || t("None yet")),
      ...(lacks(c, "plan_behind").length ? [row(false, t("Plan follows the last decision"))] : []), ...(lacks(c, "plan_screens").length ? [row(false, t("Screens to compare with the prototype"))] : []), ...(lacks(c, "plan_format").length ? [row(false, t("Plan written in the right format"))] : []),
      row(false, t("Your approval"), "", "you")];
  } else if (c.stage === "building") [title, list] = [t("To reach Review"), [...work_, row(c.plan.tryIt.length > 0, t("Steps for you to try"), c.plan.tryIt.length || "")]];
  else if (c.stage === "review") [title, list] = [t("To be Done"), [...work_, row(!c.delivery.changed, t("The same since the delivery")), ...(waiting(c).length ? [row(acceptedOf(c).length === waiting(c).length, t("What was not verified, accepted"), t("{n} of {m}", { n: acceptedOf(c).length, m: waiting(c).length }), "you")] : []), row(false, t("Your approval"), "", "you")]];
  else [title, list] = [t("Closed with"), [...work_.filter((r) => !/ 0$/.test(r.value)), row(true, t("Your approval"), date(entered(c, "done")?.date))]];
  return side(title, "", `<ul class="gate">${list.map((r) => `<li class="${r.ok ? "" : r.who}">${mark(r.ok ? "done" : "todo")}<span>${esc(r.label)}</span><small>${esc(!r.ok && r.who ? r.value || t("You") : r.value)}</small></li>`).join("")}</ul>`);
}
const side = (title, count, body) => `<section><h3>${esc(title)}${count ? `<span>${count}</span>` : ""}</h3>${body}</section>`;
const sideRow = (pic, title, sub, act, o) => button(`<span class="pic">${pic}</span><span><b>${esc(title)}</b><small>${esc(sub)}</small></span>`, act, { ...o, cls: "srow" });

function prototype(c) {
  const at = c.design.text.search(/^##\s+(prot[óo]tipo|prototype)\b/im);
  if (at < 0) return "";
  const part = c.design.text.slice(at).replace(/^.*\n/, "").split(/^##\s/m)[0];
  const images = Object.entries(c.links).filter(([name, l]) => l.kind === "image" && part.includes(`](${name}`));
  const page = [...part.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)].map((m) => [m[1], own(c.links, m[2])]).find(([, l]) => l?.kind === "page");
  const open = page ? page[1] : (() => {
    const named = part.match(/`([^`]+\.html?)`/)?.[1];
    return named && own(c.links, named)?.kind === "page" ? own(c.links, named) : null;
  })();
  if (!images.length && !open) return "";
  const src = images.length ? picture(images[0][1]) : "";
  return side(t("Prototype"), "", `<div class="proto">${src ? button(`<img src="${esc(src)}" alt="">`, "image", { v: src, cls: "", "aria-label": t("Open the image: {name}", { name: t("Prototype") }), "data-title": images[0][1].path }) : ""}<p>${open ? `<a href="${esc(address(open))}" target="_blank" rel="noopener">${esc(t("Open the prototype"))}</a>` : button(esc(t("See it in the Design")), "tab", { v: "design", cls: "lk" })}</p></div>`);
}

function sideHtml(c) {
  const links = linksOf(c);
  const uses = c.design.uses.map((u) => [u, S.model.project.sections.find((s) => s.slug === u.split("#")[0])]).filter(([, s]) => s);
  const facts = [c.delivery?.ref ? [t("Delivery"), `<code>${esc(c.delivery.ref.replace(/^commit:/, "").slice(0, 24))}</code>`] : null, c.milestone ? [t("Milestone"), esc(c.milestone)] : null, [t("Created"), esc(date(c.created) || t("Unknown"))], [t("Last change"), esc(ago(c.changed))]].filter(Boolean);
  return `${gate(c)}${prototype(c)}${uses.length ? side(t("From the Project"), "", `<div class="srows">${uses.map(([u, s]) => sideRow(ICON.section, s.title, u.split("#").slice(1).join("#") || t("Whole section"), "section", { v: u })).join("")}</div>`) : ""}${links.length ? side(t("Linked cards"), links.length, `<div class="srows">${links.map((l) => sideRow(iconOf(l.card, 20), cut(l.card.title, 80), `${t(l.role)}, ${NAME[l.card.stage]}`, "open", { id: l.card.id })).join("")}</div>`) : ""}${side(t("Details"), "", `<dl class="facts">${facts.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${v}</dd></div>`).join("")}</dl>`)}`;
}

function rail(c) {
  if (c.mergedInto) return "";
  const list = c.stage === "archived" ? STAGES : STAGES.slice(0, -1);
  const at = list.indexOf(c.stage);
  return `<ol class="rail" style="--n:${list.length}">${list.map((s, i) => {
    const day = i <= at ? entered(c, s)?.date || (s === "idea" ? c.created : "") : "";
    return `<li class="${i === at ? "here" : i < at && (day || c.stage !== "archived") ? "past" : ""}" style="--stage:var(--st-${s})"${i === at ? ' aria-current="step"' : ""}><b>${NAME[s]}</b><small>${day ? esc(i === at && !closed(c) ? t("since {date}", { date: date(day) }) : date(day)) : ""}</small></li>`;
  }).join("")}</ol>`;
}

export const tabsOf = (c) => [["overview", t("Overview")], ["design", "Design"], ...(c.stage === "idea" && !c.plan.exists ? [] : [["plan", "Plan"]]), ["memory", t("Decisions and notes"), c.memory.length], ["history", t("History")]];
export function sheetHtml(c) {
  const a = mainArea(c);
  const names = areaNames(c);
  const tabs = tabsOf(c);
  if (!tabs.some(([k]) => k === S.tab)) S.tab = "overview";
  const menu = [!closed(c) && !c.hold && ["pause", t("Pause…")], c.hold && !c.mergedInto && !closed(c) && ["resume", t("Resume")], c.stage !== "archived" && ["archive", t("Archive…")], c.stage === "archived" && !c.mergedInto && !entered(c, "done") && ["back", t("Bring it back to Shaping")], ["copyid", t("Copy the id")]].filter(Boolean);
  return `<header class="top"><span class="crumb">${iconOf(c, 24)}<b${attrs({ class: names.length > 1 ? "multiple" : undefined })} style="color:${colorOf(a)}">${esc(names.join(", ") || a.name)}</b><code>${esc(c.id)}</code></span><span class="tools"><span class="pin off" id="pin">${decideButtons(c, "btn")}</span><details class="menu"><summary class="btn" id="menu">${esc(t("Actions"))}${ICON.down}</summary><div>${menu.map(([act, label]) => button(esc(label), act, { v: c.id, cls: "" })).join("")}</div></details>${button(ICON.close, "close", { cls: "iconbtn", "aria-label": t("Close the card") })}</span></header>
  <div class="body" id="body"><div class="intro"><h2 id="dtitle" tabindex="-1">${esc(c.title)}</h2>${c.summary ? `<p class="sum">${esc(c.summary)}</p>` : ""}${rail(c)}${turnHtml(c)}</div>
  <div class="tabs" role="tablist" aria-label="${esc(t("Parts of the card"))}">${tabs.map(([k, label, n]) => button(`${esc(label)}${n ? `<small>${n}</small>` : ""}`, "tab", { v: k, cls: "", role: "tab", name: `t-${k}`, "aria-selected": String(S.tab === k), "aria-controls": "panel", tabindex: S.tab === k ? "0" : "-1" }).replace(` name="t-${k}"`, ` id="t-${k}"`)).join("")}</div>
  <div class="split"><div class="main" role="tabpanel" id="panel" aria-labelledby="t-${S.tab}">${tabHtml(c)}</div><aside aria-label="${esc(t("About the card"))}">${sideHtml(c)}</aside></div></div>`;
}

// --- Memory and Project --------------------------------------------------------------------------

export function memoryHits(q, { kind = "", card = "", old = false, area = S.area } = {}) {
  const words = fold(q).split(/\s+/).filter(Boolean);
  return S.model.cards.filter((c) => belongs(c, area) && (!card || c.id === card)).flatMap((c) => [...c.memory, ...(old ? c.replaced : [])].map((m) => ({ m, c })))
    .filter(({ m }) => (!kind || (kind === "decision") === (m.kind === "decision")) && words.every((w) => fold(`${m.text} ${m.question} ${m.why} ${m.quote} ${m.id}`).includes(w)))
    .sort((a, b) => b.m.date.localeCompare(a.m.date));
}
export function memoryHtml() {
  const f = S.memory;
  const hits = memoryHits(S.q, f);
  const chip = (v, label) => button(esc(label), "kind", { v, cls: `chip ${f.kind === v ? "on" : ""}`, "aria-pressed": String(f.kind === v) });
  const cards = S.model.cards.filter((c) => c.memory.length && inArea(c)).sort((a, b) => a.title.localeCompare(b.title));
  return `<div class="phead"><h1>${esc(t("Memory"))}</h1><p>${esc(t("Decisions are yours; notes are the agent's. Every card is here, the archived ones too."))}</p></div>
  <div class="mbar2">${chip("", t("All"))}${chip("decision", t("Decisions"))}${chip("note", t("Notes"))}<label>${esc(t("Card"))} <select name="mcard" id="mcard"><option value="">${esc(t("All cards"))}</option>${cards.map((c) => `<option value="${esc(c.id)}"${c.id === f.card ? " selected" : ""}>${esc(cut(c.title, 60))}</option>`).join("")}</select></label><label class="ck"><input type="checkbox" id="mold"${f.old ? " checked" : ""}> ${esc(t("Show the replaced ones"))}</label></div>
  <p class="kn" role="status">${esc(plural(hits.length, "{n} entry", "{n} entries"))}${S.q ? ` ${esc(t("with “{q}”", { q: S.q }))}` : ""}</p>${hits.length ? `<ul class="mlist wide">${hits.slice(0, f.more).map(({ m, c }) => memoryRow(m, c, true)).join("")}</ul>${hits.length > f.more ? button(esc(t("Show more")), "morememory", { cls: "btn" }) : ""}` : dim(t("Nothing here with these words."))}`;
}

const rules = (list) => `<ul class="mlist">${list.map((g) => `<li><p class="mx">${inline(g.text)}</p>${g.quote && fold(g.quote) !== fold(g.text) ? `<details><summary>${esc(t("Your words"))}</summary><q>${esc(g.quote)}</q></details>` : ""}<p class="mm">${[g.strength === "should" ? esc(t("A preference")) : "", g.scope.includes("all") ? "" : esc(t("Only for: {areas}", { areas: g.scope.map((s) => areaOf(s).name || s).join(", ") })), esc(date(g.date)), g.id ? `<code>^${esc(g.id)}</code>` : ""].filter(Boolean).join(", ")}</p></li>`).join("")}</ul>`;

function areaPage(a) {
  const heading = `<h2 class="area-title">${icon(a.slug, "", 22)}${esc(a.name)}</h2>`;
  const kind = a.retired ? t("Closed") : !a.defined ? (a.grouping ? t("Only groups cards") : "") : a.epic ? t("Epic") : t("Permanent");
  const intro = !a.defined && !a.grouping ? `${noGoal()} ${defineArea()}` : "";
  let body = heading + `<p class="area-sub area-kind">${esc([kind, intro].filter(Boolean).join(" "))}</p>`;
  if (a.defined) {
    const part = (title, text) => text ? section(title, "", documentHtml(text, a.links, null, 4), "", `s-${slug(title)}`) : "";
    body += part(t("Goal"), a.goal) + part(t("Scope"), a.scope) + part(t("Out of scope"), a.out);
    if (a.epic) body += part(t("Ends when"), a.ends);
    const list = S.model.project.guidelines.filter((g) => g.section === a.slug);
    body += section(t("Guidelines of the area"), list.length, list.length ? rules(list) : dim(t("None yet.")), "", `s-${slug(t("Guidelines"))}`);
  }
  const rank = (c) => c.stage === "archived" ? 2 : closed(c) ? 1 : 0;
  const cards = S.model.cards.filter((c) => belongs(c, a.slug)).sort((x, y) => rank(x) - rank(y));
  body += section(t("Cards"), cards.length, cards.length ? `<div class="srows">${cards.map((c) => sideRow(iconOf(c, 20), c.title, NAME[c.stage], "open", { id: c.id })).join("")}</div>` : dim(t("No cards")));
  const entries = memoryHits("", { area: a.slug, kind: "decision" });
  if (entries.length) {
    const more = entries.length > 8 ? button(esc(t("Show all {n}", { n: entries.length })), "inmemory", { v: a.slug, cls: "more" }) : "";
    body += section(t("Decisions in the cards"), entries.length, `<ul class="mlist">${entries.slice(0, 8).map(({ m, c }) => `<li><p class="mx">${inline(m.text)}</p><p class="mm">${esc(c.title)}</p></li>`).join("")}</ul>${more}`);
  }
  return body;
}

export function projectHtml() {
  const p = S.model.project;
  const sections = p.sections.filter((s) => !s.area);
  const areas = S.model.areas.slice().sort((a, b) => Number(a.retired) - Number(b.retired));
  const now = sections.find((s) => s.slug === S.section);
  const area = areas.find((a) => areaRoute(a) === S.section);
  const current = now || area ? S.section : "";
  const item = (slug, title) => button(esc(title), "section", { v: slug, cls: "", "aria-current": current === slug ? "page" : undefined });
  let nav = item("", t("Overview")) + sections.map((s) => item(s.slug, s.title)).join("");
  if (areas.length) nav += `<p class="area-nav">${esc(t("Areas"))}</p>` + areas.map((a) => item(areaRoute(a), a.name)).join("");
  let body;
  if (area) body = areaPage(area);
  else if (now) {
    body = `<h2>${esc(now.title)}</h2>${now.when ? `<p class="when"><b>${esc(t("Read when"))}</b> ${esc(now.when)}</p>` : ""}${now.exists ? documentHtml(now.text.replace(/^#\s+.*\n?/, ""), now.links) : `<p class="gone">${esc(t("This file does not exist: {path}", { path: now.file }))}</p>`}`;
  } else {
    const general = p.guidelines.filter((g) => !g.section);
    body = `${section(t("Goal"), "", p.goal ? documentHtml(p.goal, p.links) : dim(t("Not written yet. Tell the agent what the project is for.")))}${section(t("Audience"), "", p.audience ? documentHtml(p.audience, p.links) : dim(t("Not written yet.")))}${section(t("Guidelines"), general.length || "", general.length ? rules(general) : dim(t("None yet. A choice that holds for every card becomes a guideline.")))}${sections.length ? section(t("Sections"), sections.length, `<div class="srows">${sections.map((s) => sideRow(ICON.section, s.title, s.when ? t("Read when: {when}", { when: s.when }) : "", "section", { v: s.slug })).join("")}</div>`) : ""}`;
  }
  return `<div class="phead"><h1>${esc(t("Project"))}</h1><p>${esc(t("What holds for every card. The agent reads the overview always, and a section when a card needs it."))}</p></div><div class="proj2"><nav aria-label="${esc(t("Sections"))}">${nav}</nav><article>${body}</article></div>`;
}
