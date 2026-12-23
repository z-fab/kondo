// The page of the board: puts the screens in place, handles clicks and keys, and talks to the server.
import { S, ICON, acceptedOf, boardHtml, canApprove, daysIn, decisionOf, documentHtml, filterHtml, keyOf, linksOf, memoryHits, memoryHtml, projectHtml, say, search, sheetHtml, stepsOf, summaryHtml, tabsOf, use, whereCounts, whereHtml } from "./screens.mjs";
import { esc } from "./markdown.mjs";
import { date, language, plural, reason, t } from "./words.mjs";

const $ = (id) => document.getElementById(id);
const css = (s) => CSS.escape(s);
const keep = {
  get: (k) => {
    try {
      return localStorage.getItem(`kondo3-${k}`);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      localStorage.setItem(`kondo3-${k}`, v);
    } catch {
      /* private window: the choice lasts while the page is open */
    }
  },
};

// --- Drawing -------------------------------------------------------------------------------------

function header() {
  const w = whereCounts();
  const n = Object.values(w).reduce((sum, list) => sum + list.length, 0);
  const nav = [["board", t("Board")], ["memory", t("Memory")], ["project", t("Project")]];
  return `<a class="skip" href="#main">${esc(t("Skip to the content"))}</a><span class="brand"><i aria-hidden="true"><svg width="14" height="14" viewBox="0 0 14 14" fill="currentColor"><rect x="1" y="1" width="3" height="12" rx="1"/><rect x="5.5" y="1" width="3" height="7" rx="1"/><rect x="10" y="1" width="3" height="9.5" rx="1"/></svg></i>kondo</span><span class="proj">${esc(S.model.name)}</span><nav aria-label="${esc(t("Pages"))}">${nav.map(([k, label]) => `<button type="button" data-act="page" data-v="${k}"${S.page === k ? ' aria-current="page"' : ""}>${esc(label)}</button>`).join("")}</nav><span class="sp"></span>${S.model.live ? "" : `<span class="copy">${esc(t("Copy of {date}, for reading", { date: date(S.model.day) }))}</span>`}<button type="button" class="btn wherebtn" data-act="where" aria-expanded="${S.where}" aria-controls="where">${esc(t("Where we are"))}${n ? `<b aria-label="${esc(plural(n, "{n} thing depends on you.", "{n} things depend on you."))}">${n}</b>` : ""}</button><button type="button" class="iconbtn" data-act="theme" aria-label="${esc(t("Light or dark"))}"><svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="8" cy="8" r="3"/><path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M3.4 12.6l1.1-1.1M11.5 4.5l1.1-1.1"/></svg></button>`;
}
const pages = {
  board: () => `<div class="shell"><div class="waffle">${summaryHtml()}</div><div class="filter">${filterHtml()}</div><div id="view">${boardHtml()}</div></div>`,
  memory: () => `<div class="shell"><div class="filter">${filterHtml()}</div>${memoryHtml()}</div>`,
  project: () => `<div class="shell">${projectHtml()}</div>`,
};

// A redraw keeps what the person is doing: the focus, what is typed in a field and the scroll.
function draw(where = "all") {
  const focus = document.activeElement;
  const mark = focus && focus !== document.body ? { id: focus.id, name: focus.name, act: focus.dataset?.act, v: focus.dataset?.v, card: focus.dataset?.id, from: focus.selectionStart, to: focus.selectionEnd, root: focus.closest("#dialog, #sheet, #where, #bar, #main")?.id } : null;
  const scroll = { x: $("cols")?.scrollLeft || 0, body: $("body")?.scrollTop || 0, where: $("where").scrollTop, menu: $("sheet").querySelector(".menu")?.open, details: [...document.querySelectorAll("details[open]")].map((d) => d.closest("li")?.id).filter(Boolean) };
  if (where === "all") {
    $("bar").innerHTML = header();
    $("main").innerHTML = pages[S.page]();
  }
  $("where").hidden = !S.where;
  $("where").innerHTML = S.where ? whereHtml() : "";
  $("where").scrollTop = scroll.where;
  const card = S.by.get(S.card);
  if (card) {
    const same = $("sheet").dataset.card === card.id;
    // Whatever happens, what is on the screen is this card and not the one before.
    try {
      $("card").innerHTML = sheetHtml(card);
    } catch (error) {
      console.error(error);
      $("card").innerHTML = `<header class="top"><h2 id="dtitle" tabindex="-1">${esc(card.title)}</h2><button type="button" class="iconbtn" data-act="close" aria-label="${esc(t("Close the card"))}">${ICON.close}</button></header><div class="body" id="body"><p class="intro">${esc(t("This card could not be shown. Read it with “kondo brief {id}”.", { id: card.id }))}</p></div>`;
    }
    $("sheet").dataset.card = card.id;
    if (!$("sheet").open) {
      $("sheet").showModal();
      $("dtitle").focus({ preventScroll: true });
    }
    $("body").scrollTop = same ? scroll.body : 0;
    for (const e of document.querySelectorAll("#card input[type=text]")) e.value = S.drafts.get(`${card.id}|${e.name}`) ?? e.value;
    if (same && scroll.menu && $("sheet").querySelector(".menu")) $("sheet").querySelector(".menu").open = true;
    watchDecision();
  } else if ($("sheet").open) $("sheet").close();
  for (const id of scroll.details) document.getElementById(id)?.querySelector("details")?.setAttribute("open", "");
  if ($("cols")) {
    $("cols").scrollLeft = scroll.x;
    edges();
    $("cols").addEventListener("scroll", edges, { passive: true });
  }
  if (mark?.root && !(document.activeElement && document.activeElement !== document.body && document.activeElement.isConnected && document.activeElement.closest("dialog"))) {
    const root = document.getElementById(mark.root);
    const again = (mark.id && document.getElementById(mark.id)) || (mark.name && root?.querySelector(`[name="${css(mark.name)}"]`)) || (mark.act && root?.querySelector(`[data-act="${css(mark.act)}"]${mark.v !== undefined ? `[data-v="${css(mark.v)}"]` : ""}${mark.card !== undefined ? `[data-id="${css(mark.card)}"]` : ""}`));
    if (again && !again.closest("[hidden]")) {
      again.focus({ preventScroll: true });
      if (typeof mark.from === "number" && again.setSelectionRange && ["text", "search"].includes(again.type)) again.setSelectionRange(mark.from, mark.to);
    }
  }
}

// The columns that do not fit are named at the edges, with a button to reach them.
function edges() {
  const wrap = $("cols");
  const box = wrap.getBoundingClientRect();
  const cols = [...wrap.querySelectorAll(".board:first-child .colwrap[data-col]")];
  const off = (test) => cols.filter((c) => test(c.getBoundingClientRect())).map((c) => c.dataset.col).join(", ");
  const left = off((r) => r.left + r.width / 2 < box.left);
  const right = off((r) => r.right - r.width / 2 > box.right);
  const html = `${left ? `<button type="button" class="btn sml" data-act="slide" data-v="-1">${ICON.left}${esc(left)}</button>` : "<span></span>"}${right ? `<button type="button" class="btn sml" data-act="slide" data-v="1">${esc(right)}${ICON.right}</button>` : ""}`;
  if ($("edge").innerHTML !== html) $("edge").innerHTML = html;
  $("edge").hidden = !left && !right;
}
// The decision follows the person at the top only while the end of "Your turn" is out of sight.
let watcher;
function watchDecision() {
  watcher?.disconnect();
  if (!$("decide")) return;
  watcher = new IntersectionObserver(([e]) => $("pin")?.classList.toggle("off", e.isIntersecting), { root: $("body"), threshold: 0.6 });
  watcher.observe($("decide"));
}

// --- Addresses -----------------------------------------------------------------------------------

function route() {
  const base = S.page === "project" ? `#project${S.section ? `/${S.section}` : ""}` : S.page === "memory" ? "#memory" : "#board";
  return S.card ? `#card/${S.card}${S.tab === "overview" ? "" : `/${S.tab}`}` : base;
}
function go(replace = false) {
  if (location.hash !== route()) history[replace ? "replaceState" : "pushState"](null, "", route());
}
function read() {
  const [page, a = "", b = ""] = decodeURIComponent(location.hash.slice(1)).split("/");
  if (page === "card" && S.by.has(a)) [S.card, S.tab] = [a, b || "overview"];
  else {
    S.card = "";
    if (["board", "memory", "project"].includes(page)) [S.page, S.section] = [page, page === "project" ? a : ""];
  }
}

let opener = null;
function open(id, tab = "overview") {
  hush();
  if (!S.card) opener = { id, at: document.activeElement?.closest("#where") ? "where" : "main" };
  Object.assign(S, { card: id, tab: tab || "overview", where: false, all: {} });
  $("dialog").close();
  go();
  draw("card");
  $("bar").innerHTML = header();
  $("dtitle").focus({ preventScroll: true });
}
function close() {
  const id = S.card;
  hush();
  S.card = "";
  go();
  draw();
  const back = opener && document.querySelector(`#main [data-act=open][data-id="${css(opener.id)}"]:not(span)`);
  (back || document.querySelector(`#main [data-act=open][data-id="${css(id)}"]:not(span)`) || $("main")).focus({ preventScroll: true });
  opener = null;
}

// --- Dialogs and messages ------------------------------------------------------------------------

let clock;
const hush = () => document.querySelectorAll(".toast").forEach((e) => (e.innerHTML = ""));
function toast(text, bad = false) {
  clearTimeout(clock);
  if ($("dialog").open && $("derr")) return problem(text);
  // While a dialog is open the page behind it is silent: the message goes inside.
  const box = $("sheet").open ? $("sheet").querySelector(".toast") : $("toast");
  hush();
  box.innerHTML = `<div class="${bad ? "bad" : ""}">${esc(text)}<button type="button" class="iconbtn" data-act="hush" aria-label="${esc(t("Close"))}">${ICON.close}</button></div>`;
  clock = setTimeout(hush, bad ? 12000 : 5000);
}
let submit = null;
let opened = 0;
function ask(title, body, { ok, danger = false, wide = false, run = null } = {}) {
  submit = run;
  opened = performance.now();
  $("dialog").className = `dialog ${wide ? "wide" : ""}`;
  $("dialog").innerHTML = `<form method="dialog"><header><h2 id="mtitle" tabindex="-1">${esc(title)}</h2><button type="button" class="iconbtn" data-act="cancel" aria-label="${esc(t("Close"))}">${ICON.close}</button></header><div class="dbody">${body}<p class="bad" id="derr" role="alert" hidden></p></div>${ok ? `<footer><button type="button" class="btn" data-act="cancel">${esc(t("Cancel"))}</button><button type="submit" class="btn ${danger ? "danger" : "primary"}">${esc(ok)}</button></footer>` : ""}</form>`;
  if (!$("dialog").open) $("dialog").showModal();
  ($("dialog").querySelector("[autofocus], .dbody input, .dbody textarea") || $("mtitle")).focus();
}
const field = (name, label, { hint = "", area = false, max = 500, value = "", optional = false, first = false } = {}) => `<label class="field"><span>${esc(label)}${optional ? ` <small>${esc(t("optional"))}</small>` : ""}</span>${area ? `<textarea name="${name}" rows="4" maxlength="${max}"${first ? " autofocus" : ""}>${esc(value)}</textarea>` : `<input type="text" name="${name}" maxlength="${max}" value="${esc(value)}"${first ? " autofocus" : ""}>`}${hint ? `<small>${esc(hint)}</small>` : ""}</label>`;
const problem = (text) => {
  $("derr").textContent = text;
  $("derr").hidden = false;
};
// A copy for reading does not change anything: it shows what to say to the agent.
const tell = (text) => ask(t("Say it in the chat"), `<p>${esc(t("This is a copy for reading. Tell the agent:"))}</p>${say(text)}`);

// --- Changes -------------------------------------------------------------------------------------

let busy = false;
// Right after a decision the next button may be under the same finger: a double click must not decide twice.
let quiet = 0;
let last = { x: -99, y: -99 };
const again = (e) => e.detail > 0 && performance.now() < quiet && Math.hypot(e.clientX - last.x, e.clientY - last.y) < 12;
const DECIDES = new Set(["decide", "approve", "changes", "answer", "own", "mark", "accept", "resume", "back"]);
async function act(action, fields, { message = "", chat = "" } = {}) {
  if (!S.model.live) return tell(chat), false;
  if (busy) return false;
  busy = true;
  document.body.classList.add("busy");
  try {
    const res = await fetch("api/act", { method: "POST", headers: { "Content-Type": "application/json", "X-Kondo-Token": TOKEN }, body: JSON.stringify({ action, ...fields }) });
    const data = await res.json();
    quiet = performance.now() + 600;
    if (data.board) use(data.board);
    if (!data.ok) {
      const text = data.missing?.length ? data.missing.map(reason).join(" ") : t(data.error);
      draw();
      if ($("dialog").open && $("derr")) problem(text);
      else toast(text, true);
      return false;
    }
    $("dialog").close();
    draw();
    if (!data.board) setTimeout(follow, 0);
    if (message) toast(message);
    // What was clicked may be gone: the focus goes to what comes next.
    if (S.card && document.activeElement === document.body) toTurn();
    return data;
  } catch {
    const text = t("The board is not running any more. Start it again with “kondo board”.");
    if ($("dialog").open && $("derr")) problem(text);
    else toast(text, true);
    return false;
  } finally {
    busy = false;
    document.body.classList.remove("busy");
  }
}
// What was just answered stays in the list as a finished step, so the count makes sense.
const doneOf = (c) => S.done.get(c.id) || S.done.set(c.id, []).get(c.id);
const remember = (c, entry) => (doneOf(c).push({ stage: c.stage, ...entry }), entry);
const here = () => S.by.get(S.card);
const toTurn = () => $("yt")?.focus({ preventScroll: true });

async function sendAnswer(c, key, text) {
  const q = c.questions.find((x) => keyOf(x) === key);
  const answer = text.trim();
  if (!q) return;
  if (!answer) {
    const input = document.querySelector(`#card [name="${css(`a-${key}`)}"]`);
    input?.setAttribute("aria-invalid", "true");
    input?.setAttribute("aria-describedby", "note");
    input?.focus();
    return toast(t("Write the answer first."), true);
  }
  const entry = { k: `q-${key}`, title: q.text, answer };
  const list = doneOf(c);
  remember(c, entry);
  const done = await act("answer", { id: c.id, question: key, answer }, { message: t("Answer saved"), chat: t("About “{title}”: {question} {answer}", { title: c.title, question: q.text, answer }) });
  if (!done) list.splice(list.findIndex((x) => x.k === entry.k), 1), draw("card");
  else S.drafts.delete(`${c.id}|a-${key}`), draw("card"), toTurn();
}

const DO = {
  // Pages and what is open
  page: ({ v }) => (Object.assign(S, { page: v, section: "", where: false }), go(), draw(), $("main").focus({ preventScroll: true }), scrollTo(0, 0)),
  open: ({ id, v }) => open(id, v),
  close,
  cancel: () => $("dialog").close(),
  hush,
  where: () => {
    S.where = !S.where;
    draw();
    (S.where ? $("wtitle") : document.querySelector(".wherebtn")).focus({ preventScroll: true });
  },
  theme: () => {
    const dark = document.documentElement.dataset.theme !== "dark";
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    keep.set("theme", dark ? "dark" : "light");
  },
  area: ({ v }) => ((S.area = v), draw()),
  stage: ({ v }) => ((S.stage = S.stage === v ? "" : v), v === "idea" && S.stage && (S.ideas = true), v === "archived" && S.stage && (S.archived = true), draw()),
  group: () => ((S.grouped = !S.grouped), keep.set("group", S.grouped ? "1" : ""), draw()),
  lane: ({ v }) => ((S.closed[`a-${v}`] = !S.closed[`a-${v}`]), draw()),
  ideas: () => ((S.ideas = !S.ideas), draw(), document.querySelector("[data-act=ideas]")?.focus({ preventScroll: true })),
  archived: () => ((S.archived = !S.archived), draw(), S.archived && ($("cols").scrollLeft = 1e5), document.querySelector("[data-act=archived]")?.focus({ preventScroll: true })),
  clear: () => ((S.q = ""), draw(), $("q").focus()),
  slide: ({ v }) => $("cols").scrollBy({ left: Number(v) * $("cols").clientWidth * 0.8, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }),
  inmemory: () => ((S.page = "memory"), go(), draw(), scrollTo(0, 0)),
  allquestions: () => ((S.allQuestions = !S.allQuestions), draw("card")),
  kind: ({ v }) => ((S.memory.kind = v), draw()),
  morememory: () => ((S.memory.more += 60), draw()),
  section: ({ v }) => {
    const [slug, head = ""] = v.split("#");
    if (S.card) Object.assign(S, { card: "" });
    Object.assign(S, { page: "project", section: slug });
    go();
    draw();
    const at = head && [...document.querySelectorAll("#main .md h2, #main .md h3, #main .md h4")].find((h) => h.id === `s-${head}` || h.textContent.trim().toLowerCase() === head.trim().toLowerCase());
    if (at) at.scrollIntoView();
    else scrollTo(0, 0);
  },
  // Inside a card
  tab: ({ v }) => {
    S.tab = v;
    go(true);
    draw("card");
    const bar = $("sheet").querySelector(".tabs");
    if ($("body").scrollTop > bar.offsetTop || document.activeElement?.closest(".turn, aside")) $("body").scrollTop = bar.offsetTop;
  },
  all: ({ v }) => ((S.all[v] = !S.all[v]), draw("card")),
  memory: ({ v }) => {
    S.tab = "memory";
    go(true);
    draw("card");
    $(`m-${S.card}-${v}`)?.scrollIntoView({ block: "center" });
    $(`m-${S.card}-${v}`)?.classList.add("flash");
  },
  jump: ({ v }, el) => (el.closest("dialog, article") || document).querySelector(`#${css(`s-${v}`)}`)?.scrollIntoView(),
  image: ({ v, title }) => ask(title || t("Image"), `<img class="big" src="${esc(v)}" alt="${esc(title || "")}">`, { wide: true }),
  file: async ({ v, title }) => {
    try {
      const res = await fetch(v);
      if (!res.ok) throw new Error("no");
      const text = await res.text();
      ask(title, /\.(md|markdown)$/i.test(title) ? documentHtml(text, {}, null, 3) : `<pre><code>${esc(text)}</code></pre>`, { wide: true });
    } catch {
      toast(t("This file does not open here: {path}", { path: title }), true);
    }
  },
  path: ({ v }) => ask(t("A file of the project"), `<p>${esc(t("This file is outside .kondo/. Open it in your editor:"))}</p>${say(v)}`),
  missing: ({ v }) => ask(t("This link leads nowhere"), `<p>${esc(t("The file does not exist or is outside the project:"))}</p><pre><code>${esc(v)}</code></pre>`),
  copy: async ({ v }, el) => {
    try {
      await navigator.clipboard.writeText(v);
      el.textContent = t("Copied");
    } catch {
      const range = document.createRange();
      range.selectNodeContents(el.parentElement.querySelector("code") || el);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      toast(t("Selected: copy it with the keyboard."));
    }
  },
  copyid: ({ v }) => navigator.clipboard?.writeText(v).then(() => toast(t("Copied")), () => toast(v)),
  // What the user decides
  answer: ({ id, v }) => sendAnswer(here(), id, v),
  mark: async ({ v }) => {
    const c = here();
    if (await act("step", { id: c.id, step: v, done: !c.steps.includes(v) })) toTurn();
  },
  accept: ({ v }) => {
    const key = `${S.card}|${here().delivery.id}|${v}`;
    S.accepted[key] = !S.accepted[key];
    quiet = performance.now() + 400;
    draw("card");
    toTurn();
  },
  decide: async ({ v }) => {
    const c = here();
    const start = v === "start";
    await act(v, { id: c.id, design: c.design.hash }, { message: start ? t("Started: the agent can build it") : t("Approved: it is in your queue"), chat: start ? t("I approve starting “{title}” ({id})", { title: c.title, id: c.id }) : t("I approve “{title}” ({id}) for the queue", { title: c.title, id: c.id }) }) && toTurn();
  },
  approve: () => {
    const c = here();
    if (acceptedOf(c).length < c.delivery.pending.filter((p) => p.state === "pending").length) {
      toast(t("To approve, first accept what was not verified."), true);
      return $("yt").scrollIntoView();
    }
    const yes = acceptedOf(c);
    if (!S.model.live) return tell(t("I approve “{title}” ({id}){rest}", { title: c.title, id: c.id, rest: yes.length ? `. ${t("I accept as it is: {items}", { items: yes.join("; ") })}` : "" }));
    const open_ = stepsOf(c).need.filter((r) => !r.done).map((r) => r.title);
    return ask(t("Approve the delivery?"), `<p>${esc(t("“{title}” goes to Done, and Done does not reopen.", { title: c.title }))}</p>${yes.length ? `<p>${esc(t("Accepted without proof:"))}</p><ul>${yes.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : ""}${open_.length ? `<p>${esc(t("Still open: {items}", { items: open_.join("; ") }))}</p>` : ""}`, { ok: t("Approve"), run: () => act("approve", { id: c.id, delivery: c.delivery.id, accept: yes }, { message: t("Approved: it is Done") }) });
  },
  changes: () => {
    const c = here();
    ask(t("Ask for changes"), `<p>${esc(t("The card goes back to Building, and each line becomes a task."))}</p>${field("adjust", t("What has to change, one per line"), { area: true, max: 4000, first: true })}`, { ok: t("Send to Building"), run: (f) => {
      const adjust = f.adjust.split("\n").map((x) => x.replace(/^\s*[-*]\s+/, "").trim()).filter(Boolean);
      if (!adjust.length) return problem(t("Write at least one line."));
      return act("changes", { id: c.id, delivery: c.delivery.id, adjust }, { message: t("Sent: it is back in Building"), chat: t("Changes for “{title}” ({id}): {items}", { title: c.title, id: c.id, items: adjust.join("; ") }) });
    } });
  },
  resume: () => act("resume", { id: S.card }, { message: t("Resumed"), chat: t("Resume “{title}” ({id})", { title: here().title, id: S.card }) }),
  pause: () => {
    const c = here();
    ask(t("Pause the card"), `${field("why", t("Why does it stop?"), { first: true, value: c.hold })}${field("until", t("When does it come back?"), { hint: t("A date (2027-03-01) or what has to happen first. On the date, the board reminds you."), max: 200 })}`, { ok: t("Pause"), run: (f) => (f.why.trim() && f.until.trim() ? act("pause", { id: c.id, why: f.why, until: f.until }, { message: t("Paused"), chat: t("Pause “{title}” ({id}): {why}. Back: {until}", { title: c.title, id: c.id, why: f.why, until: f.until }) }) : problem(t("Fill in both: why and when."))) });
  },
  archive: () => {
    const c = here();
    ask(t("Archive the card"), `<p>${esc(t("It leaves the board, and everything written stays. You can bring it back."))}</p>${field("why", t("Why?"), { first: true })}`, { ok: t("Archive"), run: (f) => (f.why.trim() ? act("archive", { id: c.id, why: f.why }, { message: t("Archived"), chat: t("Archive “{title}” ({id}): {why}", { title: c.title, id: c.id, why: f.why }) }) : problem(t("Write why."))) });
  },
  back: () => act("back", { id: S.card }, { message: t("Back in Shaping"), chat: t("Bring “{title}” ({id}) back to Shaping", { title: here().title, id: S.card }) }),
  idea: () => {
    const areas = S.model.areas.filter((a) => !a.retired);
    const now = areas.some((a) => a.slug === S.area) ? S.area : "";
    ask(t("Note an idea"), `${field("title", t("Title"), { first: true, max: 120 })}${field("summary", t("In one line, what is it?"), { optional: true, max: 280 })}${areas.length ? `<label class="field"><span>${esc(t("Area"))}</span><select name="area"><option value="">${esc(t("No area"))}</option>${areas.map((a) => `<option value="${esc(a.slug)}"${a.slug === now ? " selected" : ""}>${esc(a.name)}</option>`).join("")}</select></label>` : ""}`, { ok: t("Save the idea"), run: async (f) => {
      if (!f.title.trim()) return problem(t("Write a title."));
      const made = await act("idea", { title: f.title, summary: f.summary, ...(f.area ? { area: f.area } : {}) }, { message: t("Idea noted"), chat: t("Note an idea: {title}. {summary}", { title: f.title, summary: f.summary }) });
      if (made) {
        S.ideas = true;
        S.page = "board";
        draw();
      }
      return made;
    } });
  },
};

// --- Clicks and keys -----------------------------------------------------------------------------

document.addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]");
  const menu = document.querySelector(".menu[open]");
  if (menu && !e.target.closest(".menu summary")) menu.open = false;
  if (S.where && !e.target.closest("#where, .wherebtn, dialog, .toast")) {
    S.where = false;
    draw("card");
    document.querySelector(".wherebtn").setAttribute("aria-expanded", "false");
  }
  if (el && DECIDES.has(el.dataset.act)) {
    if (again(e)) return e.preventDefault();
    last = { x: e.clientX, y: e.clientY };
  }
  if (el && el.tagName !== "FORM" && el.dataset.act !== "own" && el.tagName !== "SELECT") DO[el.dataset.act]?.({ ...el.dataset }, el);
  else if (e.target === $("sheet")) close();
  else if (e.target === $("dialog") && performance.now() > opened + 500) $("dialog").close();
});
document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target;
  if (form.dataset.act === "answer") return sendAnswer(here(), form.dataset.id, form.querySelector("input").value);
  return submit?.(Object.fromEntries(new FormData(form)));
});
document.addEventListener("input", (e) => {
  // What is typed belongs to its card and question, and stays while the page is open.
  if (e.target.closest("#card .own")) return e.target.removeAttribute("aria-invalid"), void S.drafts.set(`${S.card}|${e.target.name}`, e.target.value);
  if (e.target.id !== "q") return;
  S.q = e.target.value;
  S.memory.more = 60;
  draw();
});
document.addEventListener("change", (e) => {
  if (e.target.id === "mcard") S.memory.card = e.target.value;
  else if (e.target.id === "mold") S.memory.old = e.target.checked;
  else return;
  draw();
});
$("sheet").addEventListener("cancel", (e) => (e.preventDefault(), close()));
$("dialog").addEventListener("close", () => ((submit = null), ($("dialog").innerHTML = "")));

document.addEventListener("keydown", (e) => {
  const typing = e.target.closest("input, textarea, select");
  if (e.key === "Escape") {
    if ($("dialog").open || S.card) return;
    if (S.where) DO.where();
    else if (S.q) DO.clear();
    return;
  }
  if (e.target.getAttribute("role") === "tab" && ["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
    const list = tabsOf(here()).map(([k]) => k);
    const at = list.indexOf(S.tab);
    const next = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: list.length - 1 }[e.key];
    e.preventDefault();
    DO.tab({ v: list[(next + list.length) % list.length] });
    $(`t-${S.tab}`).focus();
    return;
  }
  if (typing || e.metaKey || e.ctrlKey || e.altKey || $("dialog").open || S.card) return;
  if (e.key === "/" && $("q")) return e.preventDefault(), $("q").focus();
  if (e.key === "c") return e.preventDefault(), DO.idea();
  if (e.key.startsWith("Arrow") && S.page === "board") moveFocus(e);
});
function moveFocus(e) {
  const now = e.target.closest?.(".kcard");
  if (!now) {
    if (e.target.closest("button, a")) return;
    const first = document.querySelector("#cols .kcard");
    if (first) e.preventDefault(), first.focus();
    return;
  }
  e.preventDefault();
  const cols = [...now.closest(".board").querySelectorAll(".col")];
  const col = now.closest(".col");
  const cards = [...col.querySelectorAll(".kcard")];
  const at = cards.indexOf(now);
  if (e.key === "ArrowUp" || e.key === "ArrowDown") return cards[at + (e.key === "ArrowUp" ? -1 : 1)]?.focus();
  const step = e.key === "ArrowLeft" ? -1 : 1;
  for (let i = cols.indexOf(col) + step; i >= 0 && i < cols.length; i += step) {
    const there = [...cols[i].querySelectorAll(".kcard")];
    if (there.length) return there[Math.min(at, there.length - 1)].focus();
  }
}
addEventListener("popstate", () => (read(), draw()));
addEventListener("resize", () => $("cols") && edges());

// --- Start, and following the files --------------------------------------------------------------

async function follow() {
  if (document.hidden || busy) return;
  try {
    const data = await (await fetch(`api/board?stamp=${S.model.stamp}`)).json();
    if (busy || data.same || !data.board) return;
    use(data.board);
    draw();
  } catch {
    /* stopped: the next click says so */
  }
}
const theme = keep.get("theme");
document.documentElement.dataset.theme = theme || (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
S.grouped = keep.get("group") === "1";
language(DATA.lang);
use(DATA);
read();
draw();
if (DATA.live) {
  setInterval(follow, 4000);
  document.addEventListener("visibilitychange", follow);
}
