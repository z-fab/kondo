// The 13 commands. This table gives the parser, the help and the list in the skill.
import fs from "node:fs";
import path from "node:path";
import { KondoError, assertReady, fail, findRoot } from "./store.mjs";
import { recall } from "./memory.mjs";
import { answer, ask, createCard, moveCard, note, setCard } from "./actions.mjs";
import { checkAll, checkCard } from "./check.mjs";
import { changeProject, init, readProject, readSection } from "./project.mjs";
import { brief, briefText, markSeen, overview, statusText, unread } from "./views.mjs";

const said = { "user-said": "text" };
const write = { "dry-run": "flag" };

// args: names of the positional arguments ("?" = optional). options: text, list (repeatable) or flag.
export const COMMANDS = {
  init: { usage: "[--lang pt|en]", about: "create or refresh .kondo/", args: [], options: { lang: "text", ...write } },
  status: { usage: "[--all] [--seen]", about: "what waits for the user, what is going on, what is next; --seen lists the board changes and marks them as read", args: [], options: { all: "flag", seen: "flag", ...write } },
  brief: { usage: "<id>", about: "everything to know before working on a card", args: ["id"], options: {} },
  recall: { usage: '"<subject>" | ^id [--all]', about: "what was decided or noted; --all includes replaced lines", args: ["subject"], options: { all: "flag" } },
  project: {
    usage: '[<section> ["<heading>"]] [--full] | --goal "…" | --audience "…" | --guideline "…" [--section <s>] [--replaces ^id] | --retire ^id | --new-section <s> [--title "…" --when "…"]',
    about: "what holds for the whole project; changing it takes --user-said", args: ["section?", "heading?"],
    options: { full: "flag", goal: "text", audience: "text", guideline: "text", section: "text", replaces: "text", retire: "text", "new-section": "text", title: "text", when: "text", ...said, ...write },
  },
  new: { usage: '<id> --title "…" --summary "…" [--area <a>]… [--milestone "…"] [--follows <id>] [--related <id>]', about: "a new card, in idea", args: ["id"], options: { title: "text", summary: "text", area: "list", milestone: "text", follows: "list", related: "list", ...said, ...write } },
  set: {
    usage: '<id> [--title|--summary|--next|--blocked|--milestone "…"] [--area <a>]… [--follows|--related|--unlink <id>] [--position <n>] [--pause "why" --until <date|"condition">] [--resume] [--commit <sha>]',
    about: "change a card; pause, resume and position take --user-said; --commit says where a checkout delivery was committed", args: ["id"],
    options: { title: "text", summary: "text", next: "text", blocked: "text", area: "list", milestone: "text", follows: "list", related: "list", unlink: "list", position: "text", pause: "text", until: "text", resume: "flag", commit: "text", ...said, ...write },
  },
  ask: { usage: '<id> "<question>" [--option "…"]…', about: "open a question for the user", args: ["id", "question"], options: { option: "list", ...write } },
  answer: { usage: '<id> "<answer>" [--question ^id] [--why "…"] [--no-design-change "why"] --user-said "…" | --source ^id', about: "record the user's answer", args: ["id", "answer"], options: { question: "text", why: "text", "no-design-change": "text", source: "text", ...said, ...write } },
  note: {
    usage: '<id> "<text>" [--replaces ^id] [--decision --user-said "…" | --source ^id] [--why "…"] [--no-design-change "why"] [--exception ^guideline]',
    about: "record a note, or a decision of the user", args: ["id", "text"],
    options: { decision: "flag", why: "text", replaces: "text", "no-design-change": "text", source: "text", exception: "text", ...said, ...write },
  },
  move: {
    usage: '<id> <stage> [--ref commit:<sha>|PR#<n>|tag:<t>|<url>|checkout] [--note "…"] [--adjust "…"]… [--delivery <d>] [--accept "…"]… [--superseded-by <id>]',
    about: "ready, building, done, archived and returns from review take --user-said", args: ["id", "stage"],
    options: { ref: "text", note: "text", adjust: "list", delivery: "text", accept: "list", "superseded-by": "text", ...said, ...write },
  },
  check: { usage: "[<id>]", about: "all a card needs for its next stage, or what is wrong in the project", args: ["id?"], options: {} },
  board: { usage: "[--open] [--port <n>] [--out <file.html>]", about: "the board in the browser, or a read-only file", args: [], options: { open: "flag", port: "text", out: "text" } },
};

const edit = (file) => `edit .kondo/cards/<id>/${file} and run: kondo check <id>`;
// Commands of the older versions: what to do instead.
export const OLD = {
  shape: edit("design.md"), plan: edit("plan.md"), step: `mark the task in the Plan: ${edit("plan.md")}`, test: `write the proof in the Plan (— evidence: <command> → <result>): ${edit("plan.md")}`,
  capture: 'kondo note <id> "…" (a decision: --decision --user-said "…")', inbox: 'kondo note <id> "…", or kondo new <id> for a subject with no card',
  show: "kondo brief <id>", resume: "kondo status, then kondo brief <id>", changes: "kondo status --seen", pending: "kondo status",
  link: "kondo set <id> --follows <other> or --related <other>", merge: 'kondo move <id> archived --superseded-by <other> --user-said "…"',
  approve: 'kondo move <id> done --delivery <d> --user-said "…"', rule: 'kondo project --guideline "…" --user-said "…"', term: "edit the glossary section in .kondo/project/",
  persona: "edit .kondo/project/personas.md", arch: "kondo project architecture; to change it, edit .kondo/project/architecture.md", readme: "kondo init", area: "edit .kondo/areas.md",
  serve: "kondo board", ui: "kondo board --out <file.html>", focus: "nothing: it is not needed any more", dod: "kondo check <id>, with the proofs in the Plan",
  journey: "it left kondo; write what you checked in the Plan", finding: "kondo ask or kondo new", library: "it left kondo; its files stay in .kondo/",
};

export function help() {
  const width = Math.max(...Object.keys(COMMANDS).map((c) => c.length));
  return ["kondo <command> [--repo <folder>] [--json]", "", ...Object.entries(COMMANDS).map(([name, c]) => `${name.padEnd(width)} ${c.usage}\n${" ".repeat(width + 1)}${c.about}`), "",
    'Every command that writes takes --dry-run. --user-said "…" carries the literal words of the user.', "Stages: idea, shaping, ready, building, review, done, archived."].join("\n");
}
const usage = (name) => `Usage: kondo ${name} ${COMMANDS[name].usage}\n${COMMANDS[name].about}`;

export function parse(argv) {
  const [name, ...rest] = argv;
  if (Object.hasOwn(OLD, name)) fail(`"kondo ${name}" does not exist any more. Now: ${OLD[name]}`, { code: "old_command" });
  if (!Object.hasOwn(COMMANDS, name)) fail(`Unknown command "${name}". Commands: ${Object.keys(COMMANDS).join(", ")}.`, { code: "usage" });
  const command = COMMANDS[name];
  const options = { ...command.options, repo: "text", json: "flag", help: "flag" };
  const wrong = (message) => fail(`${message}\n${usage(name)}`, { code: "usage" });
  const values = {};
  const args = [];
  for (let i = 0; i < rest.length; i += 1) {
    const item = rest[i];
    if (item === "--") {
      args.push(...rest.slice(i + 1));
      break;
    }
    if (item === "-h") values.help = true;
    if (item === "-h") continue;
    if (!item.startsWith("--")) {
      args.push(item);
      continue;
    }
    const eq = item.indexOf("=");
    const key = item.slice(2, eq < 0 ? undefined : eq);
    const kind = Object.hasOwn(options, key) ? options[key] : "";
    if (!kind) wrong(`Unknown option --${key}.`);
    if (kind === "flag") {
      if (eq >= 0) wrong(`--${key} takes no value.`);
      values[key] = true;
      continue;
    }
    const value = eq >= 0 ? item.slice(eq + 1) : rest[(i += 1)];
    if (value === undefined || (eq < 0 && value.startsWith("--"))) wrong(`--${key} needs a value.`);
    if (kind === "list") (values[key] ||= []).push(value);
    else if (key in values) wrong(`--${key} was given twice.`);
    else values[key] = value;
  }
  if (!values.help) {
    if (args.length > command.args.length) wrong(`Unexpected argument "${args[command.args.length]}".`);
    const absent = command.args.filter((a, i) => !a.endsWith("?") && !args[i]?.trim());
    if (absent.length) wrong(`Missing: ${absent.join(", ")}.`);
  }
  return { name, args, values };
}

const list = (title, items) => (items.length ? ["", title, ...items.map((x) => `  - ${x}`)] : []);
const plain = (out, v) => ({ data: out, text: `${v["dry-run"] ? "[dry run, nothing was written] " : ""}${out.message}${list("Notices", out.warnings || []).join("\n")}` });

const RUN = {
  init: (repo, a, v) => plain(init(repo, { lang: v.lang, dryRun: v["dry-run"] }), v),
  status: (repo, a, v) => {
    const events = v.seen ? unread(repo) : [];
    const data = overview(repo);
    const text = v.seen
      ? events.length ? ["Changes made on the board:", ...events.map((e) => `  ${e.ts.slice(0, 16).replace("T", " ")} ${e.item ? `${e.item}: ` : ""}${e.summary}`)].join("\n") : "Nothing new on the board."
      : statusText(data, { all: v.all, name: path.basename(repo) });
    if (v.seen) markSeen(repo, events, { dryRun: v["dry-run"] });
    return { data: v.seen ? { ...data, seen: events } : data, text };
  },
  brief: (repo, [id]) => {
    const data = brief(repo, id);
    return { data, text: briefText(data) };
  },
  recall: (repo, [subject], v) => {
    const data = recall(repo, subject, { all: v.all });
    const text = data.groups.flatMap((g) => [`${g.id || "inbox"}${g.stage ? ` (${g.stage})` : ""} — ${g.title}`, ...g.lines.slice(0, v.all || /^\^/.test(subject) ? undefined : 5).map((l) => {
      const what = l.kind === "decision" ? "decision" : l.kind === "question" ? "open question" : "note";
      return `  ${l.date ? `${l.date} ` : ""}${what}: ${l.question ? `${l.question} → ` : ""}${l.text}${l.why ? ` (why: ${l.why})` : ""}${l.replacedBy ? ` [replaced by ^${l.replacedBy}]` : ""}${l.quote && /^\^/.test(subject) ? ` — the user said: ${JSON.stringify(l.quote)}` : ""}${l.id ? ` ^${l.id}` : ""}`;
    })]).join("\n");
    return { data, text: text ? `${text}${data.total > data.groups.length ? `\n… ${data.total - data.groups.length} more card(s)` : ""}` : `Nothing about "${subject}".` };
  },
  project: (repo, [section, heading], v) => {
    const change = { goal: v.goal, audience: v.audience, guideline: v.guideline, retire: v.retire, newSection: v["new-section"] };
    if (Object.values(change).some((x) => x !== undefined)) {
      if (section) fail("To change the Project, use the options only (the section of a guideline goes in --section).");
      return plain(changeProject(repo, { ...change, section: v.section, replaces: v.replaces, title: v.title, when: v.when, userSaid: v["user-said"], dryRun: v["dry-run"] }), v);
    }
    const loose = ["section", "replaces", "title", "when", "user-said", "dry-run"].filter((k) => v[k] !== undefined);
    if (loose.length) fail(`--${loose[0]} goes with a change: --goal, --audience, --guideline, --retire or --new-section.`);
    if (section) {
      const data = readSection(repo, section, heading || "", { full: v.full });
      return { data, text: `${data.text}${data.headings.length ? `\n\nHeadings of ${data.slug} (kondo project ${data.slug} "<heading>", or --full):\n${data.headings.map((h) => `  - ${h}`).join("\n")}` : ""}` };
    }
    const p = readProject(repo);
    return { data: p, text: [`Goal: ${p.goal || "(not written)"}`, `Audience: ${p.audience || "(not written)"}`, ...list("Guidelines", p.guidelines.map((g) => `${g.id ? `^${g.id} ` : ""}${g.text}${g.section ? ` [${g.section}]` : g.scope.includes("all") ? "" : ` [${g.scope.join(", ")}]`}`)),
      ...list("Areas (kondo project <area>)", p.areas.filter((a) => a.defined).map((a) => `${a.slug} — ${a.name}`)),
      ...list("Sections (kondo project <section>)", p.sections.filter((s) => !s.area).map((s) => `${s.slug} — read when: ${s.when}${s.exists ? "" : " (the file does not exist)"}`)), ...list("Files not in the index", p.unlisted)].join("\n") };
  },
  new: (repo, [id], v) => {
    const out = createCard(repo, { id, title: v.title, summary: v.summary, area: v.area, milestone: v.milestone, follows: v.follows, related: v.related, userSaid: v["user-said"], dryRun: v["dry-run"] });
    return plain({ ...out, warnings: out.like.map((c) => `similar words in another card, check if it is the same subject: ${c.id} (${c.stage}) — ${c.title}`) }, v);
  },
  set: (repo, [id], v) => plain(setCard(repo, { id, title: v.title, summary: v.summary, next: v.next, blocked: v.blocked, area: v.area, milestone: v.milestone, follows: v.follows, related: v.related, unlink: v.unlink, rank: v.position, pause: v.pause, until: v.until, resume: v.resume, commit: v.commit, userSaid: v["user-said"], dryRun: v["dry-run"] }), v),
  ask: (repo, [id, question], v) => plain(ask(repo, { id, question, options: v.option, dryRun: v["dry-run"] }), v),
  answer: (repo, [id, text], v) => plain(answer(repo, { id, answer: text, question: v.question, why: v.why, noDesign: v["no-design-change"], source: v.source, userSaid: v["user-said"], dryRun: v["dry-run"] }), v),
  note: (repo, [id, text], v) => plain(note(repo, { id, text, decision: v.decision, why: v.why, replaces: v.replaces, noDesign: v["no-design-change"], source: v.source, exception: v.exception, userSaid: v["user-said"], dryRun: v["dry-run"] }), v),
  move: (repo, [id, to], v) => {
    const out = moveCard(repo, { id, to, ref: v.ref, note: v.note, adjust: v.adjust, accept: v.accept, delivery: v.delivery, supersededBy: v["superseded-by"], userSaid: v["user-said"], dryRun: v["dry-run"] });
    return plain(out, v);
  },
  check: (repo, [id]) => {
    if (id) {
      const data = checkCard(repo, id);
      const text = [`${id} (${data.stage})${data.ok ? data.next ? `: ready for ${data.next}${data.by === "user" ? ", with the user's word" : ""}` : ": nothing wrong" : ""}`,
        ...list("Wrong", data.errors.map((e) => e.message)), ...list(`Missing for ${data.next}`, data.missing.map((m) => m.message)), ...list("Notices", data.notices.map((n) => n.message))].join("\n");
      return { data, text, code: data.ok ? 0 : 1 };
    }
    const data = checkAll(repo);
    const show = (e) => `${e.id ? `${e.id}: ` : ""}${e.message}`;
    return { data, text: [`${data.cards} cards, ${data.errors.length} error(s), ${data.warnings.length} warning(s)`, ...list("Errors", data.errors.map(show)), ...list("Warnings", data.warnings.map(show))].join("\n"), code: data.ok ? 0 : 1 };
  },
  board: async (repo, a, v) => {
    if (v.out !== undefined) {
      if (v.open || v.port !== undefined) fail("--out writes a file; --open and --port go with the live board.");
      const { writeBoard } = await import("./board.mjs");
      const file = writeBoard(repo, path.resolve(v.out));
      return { data: { file }, text: `Board written to ${file} (read-only).` };
    }
    const port = v.port === undefined ? 0 : Number(v.port);
    if (!Number.isInteger(port) || port < 0 || port > 65535) fail("--port is a number from 0 to 65535.");
    const { startServer } = await import("./server.mjs");
    const { url } = await startServer(repo, { port, open: v.open });
    return { data: { url }, text: `Board at ${url} (Ctrl+C to stop)`, stay: true };
  },
};

export async function main(argv, { out = (s) => process.stdout.write(s), err = (s) => process.stderr.write(s) } = {}) {
  const json = argv.includes("--json");
  try {
    if (!argv.length || ["help", "--help", "-h"].includes(argv[0])) {
      out(`${help()}\n`);
      return 0;
    }
    if (["--version", "-v"].includes(argv[0])) {
      out(`${version()}\n`);
      return 0;
    }
    const { name, args, values } = parse(argv);
    if (values.help) {
      out(`${usage(name)}\n`);
      return 0;
    }
    const start = path.resolve(values.repo || process.cwd());
    if (!fs.existsSync(start)) fail(`The folder ${start} does not exist.`);
    const repo = name === "init" ? start : findRoot(start) || start;
    if (name !== "init") assertReady(repo);
    const result = await RUN[name](repo, args, values);
    out(json ? `${JSON.stringify({ ok: !result.code, ...result.data }, null, 2)}\n` : `${result.text}\n`);
    return result.code || 0;
  } catch (error) {
    if (!(error instanceof KondoError)) {
      err(json ? `${JSON.stringify({ ok: false, error: String(error?.message || error) })}\n` : `kondo: ${error?.stack || error}\n`);
      return 2;
    }
    const { message, code, missing } = error;
    if (json) out(`${JSON.stringify({ ok: false, error: message, ...(code ? { code } : {}), ...(missing ? { missing } : {}) }, null, 2)}\n`);
    else err(`${message}\n`);
    return 1;
  }
}

export function version() {
  try {
    return JSON.parse(fs.readFileSync(new URL("../../.claude-plugin/plugin.json", import.meta.url), "utf8")).version;
  } catch {
    return "";
  }
}
