#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { pathToFileURL, fileURLToPath } from "node:url";
import {
  initKondo,
  getStatus,
  getItemDetail,
  createItem,
  updateItemFields,
  addOpenQuestion,
  answerOpenQuestion,
  addNote,
  updateStep,
  updateTest,
  planItem,
  readItem,
  cardAlert,
  moveItem,
  checkDrift,
  strictFailures,
  installPreCommitHook,
  readChanges,
  createArea,
  retireArea,
  listAreas,
  captureMemory,
  listInbox,
  fileInboxLine,
  recallMemory,
  briefItem,
  shapeItem,
  formatDesignSizeDetail,
  approveDone,
  linkItems,
  mergeItems,
  focusItem,
  kondoPaths,
  isInitialized,
  planFreshnessText,
  deliveredScopeText,
  readItems,
  readConfig,
  STATUSES,
} from "./core.mjs";
import { generateBoardHtml, projectLanguage } from "./ui.mjs";
import {
  initProject,
  writeReadme,
  projectPayload,
  projectPending,
  formatProjectText,
  formatPendingText,
  formatProjectBrief,
  proposeRule,
  acceptRule,
  rejectRule,
  retireRule,
  ruleOff,
  addTerm,
  acceptTerm,
  rejectTerm,
  retireTerm,
  synonymTerm,
  fixTerm,
  proposePersona,
  confirmPersona,
  rejectPersona,
  retirePersona,
  editPersona,
  archState,
  updateArch,
  markAudit,
  projectExists,
  PROJECT_SECTION_NAMES,
  LANGS,
  sessionLines,
  auditPlan,
  formatAuditText,
} from "./project.mjs";
import {
  libraryPayload,
  formatLibraryText,
  addComponent,
  libraryTokens,
  editLibraryEntry,
  libraryFind,
  formatLibraryFind,
  libraryShow,
  formatLibraryShow,
  acceptLibrary,
  rejectLibrary,
  avoidLibrary,
  moveLibrary,
  removeLibrary,
  useLibrary,
  shotLibrary,
  acceptLibraryFile,
  rejectLibraryFile,
} from "./library.mjs";
import { formatBriefText } from "./ui/brieftext.mjs";
import { startServer } from "./server.mjs";
import { resume, formatResume } from "./resume.mjs";
import { libraryLint } from "./lint.mjs";
import { dodView, startCheck, recordDodRow, recordLibraryLint, setTryIt, recordJourney, decideFinding, formatDodText, formatDodBrief, DOD_STAGES } from "./dod.mjs";

const SELF_PATH = fileURLToPath(import.meta.url);

const USAGE = `kondo — product state ledger for coding agents

Stages: idea -> shaping -> ready -> building -> review -> done (+ archived)

Layout: one folder per card, .kondo/cards/<id>/: <id>.md (the card; only the CLI writes it), design.md
(the Design, kondo shape), plan.md (the Plan: Goal, Approach, Tasks, Tests; kondo plan), refs/. A card
merged into another moves to .kondo/cards/<target>/merged/<id>/.

Gates (the same for the CLI and the board):
  idea -> shaping      the user's acceptance (--user-said) and a one-line problem (summary)
  shaping -> ready     no open questions, the Design up to date (kondo shape), and a Plan with a Goal and at
                       least one task, not older than the Design (kondo plan)
  ready -> building    the Plan up to date with at least one task and one test; building under its WIP limit
                       and review not over its limit, or --force --why "..."
  building -> review   --ref (or --no-ref --note), a note on what was checked, every task done or skipped with a
                       reason, every test passed with evidence (kondo test), Design and Plan up to date
  review -> done       the user's approval (--user-said)
  back / archived      --note with the reason (also answer --move archived|idea); archived --superseded-by <new>
                       is the user's (--user-said) and makes <new> follow the card

Design and Plan outdatedness (by sequence): every decision written in a card takes the card's next seq
("#s12" at the end of the line); design.md keeps design_seq, plan.md plan_seq. The Design is outdated when
a line has a seq above design_seq (unless captured with --no-design-change "reason"); the Plan when
plan_seq < design_seq. kondo brief shows it on its first line, and writes report drift during execution.
Rewriting the Design (kondo shape) in ready sends the card back to shaping; in building (except rework) or review it marks
the card: propose a follow-up card and let the user choose between delivering the implemented scope
(move review|done --user-said) and archiving the card (move archived --superseded-by <new> --user-said).

The user's decisions (accept an idea, answer a question, approve a delivery) need the user's literal
words from the chat: --user-said "ok, aprovado". The Log records by=user via=chat "<quote>".

Memory: one line per durable fact, in the card (Decisions / Notes) or, without a card, .kondo/inbox.md:
  - 2026-12-11: [decision] Free reading without an account. (user, chat "ok, sem conta") ^m3fa #s4
Types: decision (the user's choice; needs --user-said, otherwise stored as discussion), discussion,
watch (a risk with a concrete check), info (a fact, with its source). --replaces strikes the old line
in place and points it to the new one; nothing is deleted.

Links: follows (this card continues an earlier one) and related (same subject), each with a one-line
reason in the Log of both cards. A link the agent proposes stays pending (not in brief) until the user
confirms it with their words; with --user-said it is confirmed at once. No self link, duplicate or follows cycle.

Merge: the target's stage decides. idea/shaping/ready: the origin's summary and open questions enter the
target (its decisions stay, the target gets a pointer), a ready target goes back to shaping, the target's
seq goes up (its Design becomes outdated), and the origin is archived and its folder moves into
cards/<target>/merged/.
building/review/done: nothing moves; the origin stays and follows the target.
Merging is the user's decision (--user-said); --dry-run shows the changes and writes nothing.

Project (.kondo/project/: overview, personas, glossary, rules, architecture, practices): what holds for the
whole project. Rules, terms and personas are lines with id and a state (proposed | active | retired); rules
also have a strength (must | should) and a scope (areas or all). The lock: active or must needs the user's
words (--user-said); without them a line stays proposed. A rejected line is kept and never proposed again.
practices.md starts with kondo's defaults k01–k10 (active, no quote needed; turned off by id).
--from on rule, term and persona: a memory line (<card>^<mem>) or "inferred from <source>" (an audit).

Usage:
  kondo init [--hooks] [--lang pt|en]                    create .kondo/ and .kondo/project/, lang in .kondo/config,
                                                         .kondo/README.md and the <!-- kondo --> block in AGENTS.md
                                                         (CLAUDE.md when only it exists); --hooks also installs the
                                                         git pre-commit check
  kondo readme [--lang pt|en]                            (re)write .kondo/README.md and the AGENTS.md block (--lang records it)
  kondo project [overview|personas|glossary|rules|arch|practices] [--json]
  kondo project audit [--since <sha>] [--json]           the audit's reading plan (README, docs, code, CSS, cards) and the
                                                         commands to propose each thing; with --since (or the Audit line)
                                                         only the files changed since that commit. Writes nothing
  kondo project audit --done [--sha <commit>]            record the end of the audit (overview.md, "## Audit")
  kondo library [foundations|components] [--json]       the Library (.kondo/library.md): tokens and components, by reference
  kondo library add "name" --path <file> [--selector "<sel>"] [--id <slug>] [--name "..."] [--use-for "..."] [--not-for "..."] [--areas <area,...|all>] [--from ...] [--card <id>] [--user-said "..."]
      usage fields (repeatable, on add and edit): --variant "name=selector" --state "name=trigger" --must "..." --must-not "..." --should "..." --should-not "..." --never "<selector>" --appears "<route>"
  kondo library edit <id> [--name] [--use-for] [--not-for] [--path] [--selector] [--areas] [--new-id <slug>] [usage fields] [--clear <field>] [--user-said "..."]
      correct an entry in place; on an active entry, name, use for, not for, areas and rules need --user-said (path, selector, variants, states, appears do not)
  kondo library lint [--diff [<base>]] [--base <ref>] [--strict] [--json]   new classes, tokens, loose colors and never combos not in the Library
  kondo library find "<text>" [--json]                   search by intent (accents and case ignored), top 10
  kondo library show <id> [--json]                       everything about one entry, with the tokens its file uses
  kondo library tokens <file.css> [--file <file.css>] [--scope "<sel>"] [--areas ...] [--user-said "..."]   propose the tokens of :root, html and themes (local variables are only counted)
  kondo library accept|reject|remove <id> --user-said "..."   (the agent may remove its own proposal without it)
  kondo library accept|reject --file <file.css> --user-said "..."   accept or reject every proposed token from that CSS file
  kondo library avoid <id> --to <id> --user-said "..."   it exists, but use the other one
  kondo library move <id> --path <file> [--user-said "..."]   the file moved (a gone entry suggests the new path)
  kondo library use <id> --card <id>                     record that a card reused the entry
  kondo library shot <id> --file <png> [--sha <commit>]  copy a screenshot to .kondo/refs/library/<id>@<sha>.png
  kondo pending [--json]                                 what waits for the user (Project and cards), with the commands
  kondo rule propose "text" [--must] [--scope <area,...|all>] [--from <card>^<mem> ...] [--practice] [--user-said "..."]
  kondo rule accept <id> [--must|--should] --user-said "..."
  kondo rule reject|retire <id> [--replaced-by <id>] --user-said "..."
  kondo rule off <k-id> --user-said "..."                turn off a kondo default (k01–k10)
  kondo term add "term" --means "..." [--avoid "word, word"] [--from ...] [--user-said "..."]
  kondo term accept|reject|retire <id> --user-said "..."
  kondo term synonym <id> --word <w> --user-said "..."   the word leaves the avoid list
  kondo term fix <id> --word <w> --user-said "..."       the user asks the agent to fix the prose that uses the word
  kondo persona propose "name" [--wants] [--knows] [--stuck-on] [--context] [--journey "..." ...] [--from ...] [--user-said "..."]
  kondo persona confirm|reject|retire <id> --user-said "..."
  kondo persona edit <id> [--name] [--wants] [--knows] [--stuck-on] [--context] [--journey ...] [--user-said "..."]
  kondo arch [--json]                                    the Architecture, and the --arch decisions newer than it
  kondo arch update [--text "..." | --file <path>]       rewrite it (optional) and record the --arch decisions as in
  kondo status [--all] [--by-area] [--milestone <m>] [--json]
                                                         what needs the user (questions, deliveries, proposed links),
                                                         what is moving, the queue; [write now] / [focus now] = an agent
                                                         wrote (or focused) the card in the last 15 min (not on done/archived)
  kondo show <id> [--json]
  kondo new <id> --title "..." --summary "..." [--status idea|shaping --user-said "..."] [--milestone <m>] [--area <slug>] [--next "..."] [--body "..." | --body-file <path>]
  kondo set <id> [--title] [--summary] [--milestone] [--area <slug>] [--next "..."] [--blocked "..."] [--delivery <ref>] [--rank <n>]
  kondo set <id> --hold "reason" [--resume-when "condition"] --user-said "..."
  kondo set <id> --release --user-said "..."
  kondo ask <id> --question "..." [--option "..." ...]   add an open question, with suggested answers
  kondo answer <id> --decision "..." (--user-said "..." | --source ^id) [--why "..."] [--question <n|text|^id>] [--no-design-change "why"] [--arch] [--move idea|shaping|ready|archived [--note "why"]]
  kondo step <id> --add "..." | --doing <n|text> | --done <n|text> | --undo <n|text> | --skip <n|text> --why "..."   the Tasks of plan.md
  kondo test <id> --pass <n|text> --evidence "<command> → <result>" | --keep <n|text> --why "..." | --undo <n|text>
  kondo test <id> --pass <n> --evidence-from-last        stdin JSON {command,result,exitCode:0} from the last test
  kondo note <id> --note "..." [--type t] [--replaces ^id]   a memory line (info unless --type)
  kondo capture [<id>] --type decision|discussion|watch|info "text" [--replaces ^id] [--user-said "..." | --source ^id] [--why "..."] [--no-design-change "why"] [--arch]
                                                         --arch: a decision that changes the architecture
  kondo inbox [list] [--all] [--json]                    memory lines without a card
  kondo inbox file <^id> --item <id>                     move an inbox line to a card (keeps date and id)
  kondo recall ^id --source                             show the full quote and all decisions sharing it
  kondo recall "subject" [--type t] [--cards] [--all]    search memory (every card, archived too) and the inbox
  kondo brief <id> [--for spec|build|review]             what to know before working on a card
  kondo approve <id> --user-said "..." [--note "..."]   record the user's approval of a card already done without one
  kondo shape <id> --pending                            inspect unincorporated decisions
  kondo shape <id> [--patch "section"] (--text "..." | --file <path>) [--dry-run | --diff]
  kondo shape <id> --text "..." | --file <path>          write the Design (cards/<id>/design.md); stamps design_seq
  kondo shape <id> --mark --note "..." [--user-said "..."]   stamp a Design that still holds (or was edited by hand);
                                                         in building/review with a decision newer than the Design it is
                                                         the user's call (--user-said), never a way to discard a decision
  kondo plan <id> --sync [--user-said "..."]             rework: reconcile tasks with the Design; building after a Design rewrite: absorb decisions (needs --user-said)
  kondo plan <id> --text "..." | --file <path>           write the Plan (cards/<id>/plan.md): Goal, Approach, Tasks, Tests; stamps plan_seq
  kondo link <id> --follows|--related <other> --why "..." [--user-said "..."]   propose (or, with the user's words, confirm) a link
  kondo link <id> --follows|--related <other> --confirm|--reject --user-said "..."
  kondo link <id> --follows|--related <other> --remove --why "..." [--user-said "..."]
  kondo merge <origin> --into <target> [--dry-run] --user-said "..."
  kondo focus <id>                                       mark the card as being discussed (15 min, not a write)
  kondo move <id> building --rework --note "review feedback"
  kondo move <id> <stage> [--ref checkout|commit:<sha>|PR#n] [--no-ref] [--note "..."] [--rank <n>] [--force --why "..."] [--user-said "..."]
  kondo move <id> archived --superseded-by <new> --user-said "..."   archive a card a follow-up replaces
  kondo move <id> review --ref ... --note "..." --skip <n> [--skip <n>] --why "..."   deliver, skipping open tasks in the same write
  kondo move <id> review --incomplete --why "..." --ref ... --note "..."   deliver with the check incomplete: only after
                                                         the 3rd failed check of the round, or when the persona row is
                                                         the only pending row (no browser) and every other row passes/waives
  kondo dod <id> [--json]                                the Definition of done: rows, checks, journeys, findings, Try it
  kondo dod <id> --start                                 open the next check of the round (at most 3; a rework opens a round)
  kondo dod <id> --row rules|library|persona pass|fail|pending|waived --evidence "..." [--why "..."] [--detail "..." ...]
  kondo dod <id> --row library --lint [--evidence "...; ..."]   record the library row from the lint of the card's diff
      exceptions, separated by ";": ".class: reason" or "--token: reason" (new class, new token);
      "file:line <text>: reason" (loose color, never); the reason follows ":", "—", "because" or "porque"
                                                         record a row (waived needs --why; fail adds a fix task to the Plan
                                                         and fails the check; persona pass needs a journey; no browser: pending)
  kondo dod <id> --try "step" [--try "step" ...]         2 or 3 steps for the user to try (else the Plan's "## Try it")
  kondo journey <id> --persona <name> --check <n> --goal met|unmet [--steps <n>] --report <file.md> [--shot <png> ...]
                [--finding breaks|friction|suggestion "text" [--cites "test or rule"] [--finding-shot <png>]] ...
                                                         copy the report and screenshots to .kondo/refs/<id>/check-<n>(.md|/NN.png);
                                                         a finding that breaks a criterion fails the persona row
  kondo finding <id> <fid> fix|idea|ignore --user-said "..."   the user's decision on a journey finding
  kondo area list [--json]                               areas, with active items (no area = Unsorted)
  kondo area new <slug> --name "..." --purpose "..." --why "..." --user-said "..." [--color <c>] [--shape <s>]
  kondo area retire <slug> --why "..." --user-said "..."
  kondo check [--stale-days <n>] [--wip <n>] [--strict] [--json]
                                                         exit 1 on errors; --strict also on edited_outside_cli,
                                                         done_without_approval, and design_outdated / plan_outdated
                                                         of a card in ready, building or review
  kondo resume [id] [--since <2h|7d|YYYY-MM-DD>] [--ack] [--json]   handoff since last session; --ack marks it read
  kondo changes [--ack [--through <cursor>]] [--json]        unread board updates only
  kondo changes [--source ui|cli] [--since <2h|7d|YYYY-MM-DD>] [--all] [--json]   inspect history
  kondo ui [--out <path>] [--open]                       static read-only board (file://)
  kondo serve [--port <n>] [--open]                      interactive board on http://127.0.0.1:<port>

Every command takes --repo <path> (default: current directory).
WIP limits live in .kondo/config ("wip.building: 2", "wip.review: 3"); --wip changes the building limit
shown by status/check only, never the gate of move.
`;

const BOOL_FLAGS = new Set(["lint", "json", "strict", "hooks", "open", "no-ref", "all", "ack", "help", "serve", "force", "cards", "mark", "confirm", "reject", "remove", "dry-run", "by-area", "rework", "release", "sync", "pending", "diff", "evidence-from-last", "must", "should", "arch", "practice", "incomplete", "start"]);
const MULTI_FLAGS = new Set(["option", "skip", "from", "journey", "avoid", "detail", "try", "shot",
  // kondo 2.4: the Library's usage fields (repeatable on library add|edit; --must/--should are booleans elsewhere).
  "variant", "state", "must", "must-not", "should", "should-not", "never", "appears", "clear"]);
const LIBRARY_VALUE_FLAGS = new Set(["must", "should"]);

// kondo journey: each --finding <kind> "text" takes two values, and the --cites / --finding-shot after it
// belong to it. They are taken out of argv before the generic parse.
function extractFindings(argv) {
  const rest = [];
  const findings = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--finding") {
      const kind = argv[i + 1];
      const text = argv[i + 2];
      if (kind === undefined || text === undefined || kind.startsWith("--") || text.startsWith("--")) {
        throw new Error('--finding needs a kind and the text: --finding breaks|friction|suggestion "text".');
      }
      findings.push({ kind, text, cites: "", shot: "" });
      i += 2;
      continue;
    }
    if (arg === "--cites" || arg === "--finding-shot") {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith("--")) throw new Error(`Flag "${arg}" requires a value.`);
      if (!findings.length) throw new Error(`${arg} goes after the --finding it belongs to.`);
      findings.at(-1)[arg === "--cites" ? "cites" : "shot"] = value;
      i += 1;
      continue;
    }
    rest.push(arg);
  }
  return { rest, findings };
}

function parseArgs(argv) {
  const positionals = [];
  const flags = {};
  const isBoolean = (key) => (BOOL_FLAGS.has(key) && !(positionals[0] === "library" && LIBRARY_VALUE_FLAGS.has(key))) ||
    (key === "source" && positionals[0] === "recall") ||
    (key === "done" && positionals[0] === "project");

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--") {
      positionals.push(...argv.slice(i + 1));
      break;
    }
    if (!arg.startsWith("--")) {
      positionals.push(arg);
      continue;
    }
    const eqIdx = arg.indexOf("=");
    if (eqIdx !== -1) {
      const key = arg.slice(2, eqIdx);
      const val = arg.slice(eqIdx + 1);
      if (isBoolean(key)) {
        flags[key] = parseBool(val, key);
        continue;
      }
      if (MULTI_FLAGS.has(key)) {
        flags[key] = [...(flags[key] || []), val];
      } else {
        flags[key] = val;
      }
      continue;
    }
    const key = arg.slice(2);
    if (isBoolean(key)) {
      // "--force false" is read as a value, never as force plus a stray word.
      const nextArg = argv[i + 1];
      if (nextArg === "true" || nextArg === "false") {
        flags[key] = nextArg === "true";
        i += 1;
      } else {
        flags[key] = true;
      }
      continue;
    }
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) {
      throw new Error(`Flag "--${key}" requires a value.`);
    }
    if (MULTI_FLAGS.has(key)) {
      flags[key] = [...(flags[key] || []), next];
    } else {
      flags[key] = next;
    }
    i += 1;
  }
  return { positionals, flags };
}

// Booleans are strict: only true or false.
function parseBool(raw, key) {
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`Invalid --${key}="${raw}". Use --${key}, --${key}=true or --${key}=false.`);
}

function parseCount(raw, label, fallback) {
  if (raw === undefined) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new Error(`Invalid --${label} "${raw}". Use a non-negative integer.`);
  return n;
}

function parsePort(raw) {
  if (raw === undefined) return 0;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    throw new Error(`Invalid --port "${raw}". Use an integer between 0 and 65535 (0 picks a free port).`);
  }
  return n;
}

function readOptionalBody(flags) {
  if (flags["body-file"]) {
    return fs.readFileSync(path.resolve(flags["body-file"]), "utf8");
  }
  return typeof flags.body === "string" ? flags.body : "";
}

function progressText(item) {
  const bits = [];
  if (item.progress?.total) bits.push(`${item.progress.done}/${item.progress.total} tasks`);
  if (item.blocked) bits.push(`BLOCKED: ${item.blocked}`);
  else if (item.next) bits.push(`next: ${item.next}`);
  return bits.join(" · ");
}

function ageText(age) {
  if (!age || age.days === null || age.days === undefined) return "age unknown";
  return `${age.days}d in stage`;
}

function conditions(item) {
  return [
    item.inRework ? "Rework " + item.rework : item.rework ? "Rework " + item.rework + (["review", "done"].includes(item.status) ? " delivered" : "") : "",
    item.hold ? "Hold · " + item.hold + (item.resumeWhen ? " · resume when " + item.resumeWhen : "") : "",
    item.checkoutChanged ? "Checkout changed since verification" : "",
  ].filter(Boolean).join(" · ");
}

function formatStatusText(st, all, items) {
  const c = st.counts;
  const w = st.wip;
  const lines = [
    `kondo: ${st.repoName} | idea ${c.idea} · shaping ${c.shaping} · ready ${c.ready} · building ${c.building} · review ${c.review} · done ${c.done} | project WIP building ${w.building.count}/${w.building.limit} · review ${w.review.count}/${w.review.limit}${st.check.errors || st.check.warnings ? ` | check: ${st.check.errors}E ${st.check.warnings}W` : ""}`,
  ];
  if (st.unreadUiChanges > 0) lines.push(`Unread board updates: ${st.unreadUiChanges} (run "kondo changes")`);
  const list = (title, rows, render, max = 6) => {
    if (!rows.length) return;
    lines.push(`\n${title} (${rows.length}):`);
    rows.slice(0, all ? rows.length : max).forEach((r) => lines.push(`  - ${r.id}: ${r.title}${conditions(r) ? " · " + conditions(r) : ""}${render(r) ? ` — ${render(r)}` : ""}${r.activity ? ` [${r.activity.kind} now]` : ""}`));
    if (!all && rows.length > max) lines.push(`  ... +${rows.length - max} more (status --all)`);
  };
  list("Needs you · decide", st.needsYou.decide, (i) => `? ${i.openQuestions[0]}${i.openQuestions.length > 1 ? ` (+${i.openQuestions.length - 1})` : ""}`);
  list("Needs you · review", st.needsYou.review, (i) => `${i.delivery || "no ref"} — waiting for your ok (${ageText(i.ageInStage)})`);
  list("Needs you · confirm links", st.needsYou.links || [], (l) => `${l.type === "follows" ? `follows ${l.other}` : `related to ${l.other}`} (proposed; kondo link ${l.id} --${l.type} ${l.other} --confirm|--reject --user-said "...")`);
  list("Building", st.building, (i) => `${progressText(i) || "no next step"} (${ageText(i.ageInStage)})`);
  list("Ready (queue)", st.ready, (i) => `#${i.rank ?? "-"} ${i.summary}`, 5);
  if (all) {
    for (const stage of ["idea", "shaping", "done", "archived"]) {
      list(stage[0].toUpperCase() + stage.slice(1), items.filter((i) => i.status === stage), (i) => i.summary);
    }
  }
  if (st.check.issues.length) {
    lines.push(`\nCheck (${st.check.errors}E ${st.check.warnings}W):`);
    st.check.issues.slice(0, 6).forEach((d) => lines.push(`  ${d.item || "-"} (${d.code}): ${d.message}`));
    if (st.check.issues.length > 6) lines.push(`  ... +${st.check.issues.length - 6} more (run "check")`);
  }
  return lines.join("\n");
}

// status --by-area: the board's swimlanes in text. One lane per area (in areas.md order), Unsorted last;
// archived cards are left out.
const LANE_STAGES = ["idea", "shaping", "ready", "building", "review", "done"];
function groupByArea(areas, items) {
  const known = new Set(areas.map((a) => a.slug));
  const live = items.filter((i) => i.status !== "archived");
  const lanes = areas
    .map((a) => ({ area: a.slug, name: a.name, items: live.filter((i) => i.area === a.slug) }))
    .filter((l) => l.items.length);
  const unsorted = live.filter((i) => !i.area || !known.has(i.area));
  if (unsorted.length) lanes.push({ area: "", name: "Unsorted", items: unsorted });
  return lanes.map((l) => ({
    ...l,
    items: l.items.slice().sort((a, b) => LANE_STAGES.indexOf(a.status) - LANE_STAGES.indexOf(b.status) || a.id.localeCompare(b.id)),
  }));
}

function formatByAreaText(res) {
  const lines = [`kondo: ${res.repoName} by area (${res.byArea.length} lane${res.byArea.length === 1 ? "" : "s"})`];
  for (const lane of res.byArea) {
    const counts = LANE_STAGES.map((s) => [s, lane.items.filter((i) => i.status === s).length]).filter(([, n]) => n);
    lines.push(`\n${lane.name}${lane.area ? ` (${lane.area})` : ""} — ${counts.map(([s, n]) => `${s} ${n}`).join(" · ")}`);
    lane.items.forEach((i) => lines.push(`  - [${i.status}] ${i.id}: ${i.title}${i.activity ? ` [${i.activity.kind} now]` : ""}`));
  }
  return lines.join("\n");
}

function linkLines(links) {
  if (!links) return [];
  const ids = (list) => list.map((r) => r.id).join(", ");
  return [
    links.follows.length ? `Follows: ${ids(links.follows)}` : null,
    links.followedBy.length ? `Followed by: ${ids(links.followedBy)}` : null,
    links.related.length ? `Related: ${ids(links.related)}` : null,
    ...links.pending.map((l) => `Pending link (${l.direction === "in" ? "proposed by " : "to "}${l.id}): ${l.type === "follows" && l.direction === "in" ? "follows this card" : l.type}`),
  ].filter(Boolean);
}

function formatShowText({ item, issues }) {
  const lines = [
    `${item.id} — ${item.title}`,
    `Stage: ${item.status}${item.status === "ready" && item.rank !== null ? ` (#${item.rank} in queue)` : ""} · ${item.ageInStage.since ? `${item.ageInStage.days}d (since ${item.ageInStage.since})` : "since: unknown"}${item.milestone ? ` | milestone: ${item.milestone}` : ""}`,
    conditions(item),
    `Area: ${item.area || "Unsorted"}`,
    `Summary: ${item.summary}`,
    item.status === "building" ? `Progress: ${progressText(item) || "no next step"}` : null,
    item.delivery ? `Delivery: ${item.delivery}` : null,
    `Folder: ${item.dir}/`,
    `${item.alert.text}`,
    `Design: ${item.docs.design.exists ? `${item.docs.design.file} (design_seq ${item.docs.design.seq} of seq ${item.docs.seq}${item.docs.design.outdated ? ", OUTDATED" : ""})` : "none yet (kondo shape)"}`,
    `Plan: ${item.docs.plan.exists ? `${item.docs.plan.file} (plan_seq ${item.docs.plan.seq}${planFreshnessText(item.docs) ? `, ${planFreshnessText(item.docs)}` : ""}; ${item.progress.done}/${item.progress.total} tasks, ${item.docs.plan.tests.filter((t) => t.done && t.evidence).length}/${item.docs.plan.tests.length} tests)` : "none yet (kondo plan)"}`,
    item.delivered ? deliveredScopeText(item.delivered) : null,
    item.mergedInto ? `Merged into: ${item.mergedInto}` : null,
    item.mergedFrom?.length ? `Merged here: ${item.mergedFrom.join(", ")}` : null,
    item.activity ? `Active: ${item.activity.kind} at ${item.activity.at.slice(11, 16)} UTC` : null,
    ...linkLines(item.links),
    `Can move to: ${item.allowedMoves.join(", ") || "-"}`,
  ].filter(Boolean);
  if (item.body) {
    // Leave the canonical question and quote in JSON and recall. Keep the answer visible in text.
    const body = item.body.split("\n").map((line) => {
      if (line.length < 220 || !line.includes("[decision]") || !line.includes(" -> ")) return line;
      const entry = item.memory.find((m) => m.id && !m.struck && line.includes("^" + m.id) && line.includes(m.text));
      if (!entry) return line;
      const split = entry.text.indexOf(" -> ");
      return split < 0 ? line : "- " + entry.date + " [decision] " + clip(entry.text.slice(0, split), 52) + " → " + entry.text.slice(split + 4) + " ^" + entry.id;
    }).join("\n");
    lines.push("\n" + body);
  }
  if (issues.length) {
    lines.push("\nCheck:");
    issues.forEach((d) => lines.push(`  (${d.code}) ${d.message}`));
  }
  return lines.join("\n");
}

function formatCheckText(res) {
  const lines = [`kondo check: ${res.errors.length} error(s), ${res.warnings.length} warning(s)`];
  for (const [label, list] of [["Errors", res.errors], ["Warnings", res.warnings]]) {
    if (!list.length) continue;
    lines.push(`\n${label}:`);
    list.forEach((d) => lines.push(`  ${d.item || "-"} (${d.code}): ${d.message}`));
  }
  return lines.join("\n");
}

function openFileInBrowser(targetPath) {
  if (process.platform === "win32") {
    execFileSync("cmd", ["/c", "start", "", targetPath], { stdio: "ignore" });
    return;
  }
  execFileSync(process.platform === "darwin" ? "open" : "xdg-open", [targetPath], { stdio: "ignore" });
}

const json = (obj) => JSON.stringify(obj, null, 2);

export function runCli(argv) {
  const extracted = extractFindings(argv);
  const { positionals, flags } = parseArgs(extracted.rest);
  const cmd = positionals[0] || "status";
  if (flags.help || cmd === "help" || cmd === "-h") return { code: 0, out: USAGE };
  const repo = path.resolve(flags.repo || process.cwd());
  const asJson = Boolean(flags.json);
  const staleDays = parseCount(flags["stale-days"], "stale-days", 7);
  const wipOverride = parseCount(flags.wip, "wip", undefined);
  const userSaid = flags["user-said"];
  const id = positionals[1];
  const needId = () => {
    if (!id) throw new Error(`"${cmd}" needs an item id.`);
    return id;
  };
  const done = (res, text) => ({ code: 0, out: asJson ? json(res) : text });
  // During discovery, keep freshness in the brief and JSON without repeating it on each capture.
  const wrote = (res, text, cardId) => {
    let alert = res.alert;
    if (!alert && cardId) {
      try {
        alert = cardAlert(repo, readItem(repo, cardId));
      } catch {
        alert = null; // the card moved (merged) or is gone: nothing to say
      }
    }
    const out = alert ? { ...res, alert } : res;
    if (alert && !alert.ok && cardId && ["answer", "capture", "note"].includes(cmd)) {
      const stage = readItem(repo, cardId).status;
      if (stage === "idea" || stage === "shaping") return done(out, text);
    }
    return done(out, alert && !alert.ok ? `${text}
${alert.text}` : text);
  };

  if (cmd === "init") {
    if (flags.lang !== undefined && !LANGS.includes(flags.lang)) throw new Error(`Invalid --lang "${flags.lang}". Use ${LANGS.join(" or ")}.`);
    const res = initKondo(repo);
    const lang = flags.lang || (readConfig(repo).lang ? "" : detectLang(repo));
    const project = initProject(repo, { lang });
    const projectText = `Project: ${project.created.length ? `created ${project.created.length} file(s) in .kondo/project/` : ".kondo/project/ complete"} (lang ${project.lang}${project.retranslated?.length ? `; ${project.retranslated.join(", ")} rewritten in ${project.lang}` : ""}); ${project.readme.file} ${project.readme.status}; ${project.agents.file} block ${project.agents.status}`;
    const text = `${res.created.length ? `Initialized ${res.dir} (${res.created.join(", ")})` : `${res.dir} already initialized`}\n${projectText}`;
    if (!flags.hooks) return done({ ...res, project }, text);
    const hook = installPreCommitHook(repo, { cliPath: SELF_PATH });
    return done({ ...res, project, hook }, `${text}\npre-commit hook ${hook.status}: ${hook.file}`);
  }
  if (cmd === "readme") {
    if (flags.lang !== undefined && !LANGS.includes(flags.lang)) throw new Error(`Invalid --lang "${flags.lang}". Use ${LANGS.join(" or ")}.`);
    const res = writeReadme(repo, { lang: flags.lang || "" });
    return done(res, `${res.readme.file} ${res.readme.status} (lang ${res.lang}); ${res.agents.file} block ${res.agents.status}`);
  }
  if (cmd === "project") {
    const sub = positionals[1] || "";
    if (sub === "audit") {
      // kondo 2.1: without --done, the reading plan (it writes nothing).
      if (!flags.done) {
        const plan = auditPlan(repo, { since: flags.since || "" });
        return done(plan, formatAuditText(plan));
      }
      const res = markAudit(repo, { sha: flags.sha || "" });
      return done(res, `Audit recorded in ${res.file}: ${res.audit.date}${res.audit.sha ? ` · ${res.audit.sha}` : ""}`);
    }
    const section = sub ? PROJECT_SECTION_NAMES[sub] : "";
    if (sub && !section) throw new Error(`Unknown section "${sub}". Use: overview, personas, glossary, rules, arch, practices.`);
    if (!projectExists(repo)) throw new Error('No .kondo/project/ yet. Run "kondo init" (it keeps everything that exists).');
    const view = projectPayload(repo);
    return done(section ? { ok: true, section, [section]: view[section] } : { ok: true, ...view }, formatProjectText(view, section));
  }
  if (cmd === "library") {
    const sub = positionals[1] || "";
    const target = positionals[2];
    if (!sub || sub === "foundations" || sub === "components") {
      const view = libraryPayload(repo);
      return done(sub ? { ok: true, section: sub, [sub]: view[sub], pending: view.pending } : { ok: true, ...view }, formatLibraryText(view, sub));
    }
    // kondo 2.4: the usage fields of library add|edit (repeatable; in edit a flag replaces that list).
    const usage = {
      variant: flags.variant, state: flags.state, must: flags.must, mustNot: flags["must-not"],
      should: flags.should, shouldNot: flags["should-not"], never: flags.never, appears: flags.appears,
    };
    if (sub === "add") {
      const name = flags.name !== undefined ? flags.name : positionals.slice(2).join(" ");
      const res = addComponent(repo, { name, path: flags.path, selector: flags.selector || "", id: flags.id, useFor: flags["use-for"] || "", notFor: flags["not-for"] || "", areas: flags.areas || "", from: flags.from || [], card: flags.card || "", userSaid, ...usage });
      return done(res, `${res.id}: component "${res.name}" ${res.state} (${res.path}${res.selector ? ` ${res.selector}` : ""})${res.state === "proposed" ? ` — waits for the user: kondo library accept ${res.id} --user-said "..."` : ""}`);
    }
    if (sub === "tokens") {
      const res = libraryTokens(repo, { file: target || flags.file, areas: flags.areas || "", scope: flags.scope || "", userSaid });
      const pos = (t) => `line ${t.line}${t.col ? `, col ${t.col}` : ""}`;
      const themes = (t) => Object.entries(t.values || {}).filter(([k]) => k !== "default").map(([k, v]) => ` · ${k}: ${v}`).join("");
      const list = res.added.map((t) => `  - ${t.id} · ${t.kind} — ${t.name}: ${t.value}${themes(t)} (${pos(t)}${t.scope ? `, scope ${t.scope}` : ""})`);
      const tail = [
        res.local ? `${res.local} local variable(s) ignored` : "",
        res.rejected.length ? `${res.rejected.length} proposal(s) rejected as local variables (${res.rejected.map((r) => r.id).join(", ")})` : "",
        res.revived.length ? `${res.revived.length} back in scope (${res.revived.join(", ")})` : "",
        res.conflicts?.length ? `scope conflict, not changed: ${res.conflicts.map((c) => `${c.id} already has scope ${c.scope}`).join(", ")}; the entry keeps its scope` : "",
        res.scoped?.length ? `scope ${res.scope} written on ${res.scoped.length} existing entr${res.scoped.length === 1 ? "y" : "ies"} (${res.scoped.join(", ")})` : "",
      ].filter(Boolean);
      return done(res, `${res.file}${res.scope ? ` (scope ${res.scope})` : ""}: ${res.found} token(s) found, ${res.added.length} new ${res.by === "user" ? "active" : "proposed"}${res.skipped.length ? `, ${res.skipped.length} already in the Library` : ""}${tail.length ? `; ${tail.join("; ")}` : ""}${list.length ? `\n${list.join("\n")}` : ""}`);
    }
    if (sub === "lint") {
      const base = typeof flags.base === "string" ? flags.base : flags.diff && positionals[2] ? positionals[2] : undefined;
      if (positionals.length > (flags.diff && !flags.base && positionals[2] ? 3 : 2)) throw new Error("Usage: kondo library lint [--diff [<base>]] [--base <ref>] [--strict] [--json]");
      const res = libraryLint(repo, { diff: Boolean(flags.diff) || base !== undefined, base });
      const lines = res.findings.map((f) => `  ${f.file}:${f.line} ${f.kind} ${f.text}${f.similar && f.similar.length ? ` (similar: ${f.similar.join(", ")})` : ""}`);
      const head = `Library lint: ${res.files.length} file(s)${res.base ? ` since ${String(res.base).slice(0, 12)}` : ""}, ${res.findings.length} finding(s)`;
      const out = done({ ok: true, ...res }, lines.length ? `${head}\n${lines.join("\n")}` : head);
      return flags.strict && res.findings.length ? { ...out, code: 1 } : out;
    }
    if (sub === "find") {
      const query = positionals.slice(2).join(" ");
      const res = libraryFind(repo, query);
      return done({ ok: true, ...res }, formatLibraryFind(res));
    }
    if (sub === "show") {
      if (!target) throw new Error("Usage: kondo library show <id> [--json]");
      const res = libraryShow(repo, target);
      return done({ ok: true, ...res }, formatLibraryShow(res));
    }
    if (sub === "edit") {
      if (!target) throw new Error("Usage: kondo library edit <id> [--name] [--use-for] [--not-for] [--path] [--selector] [--areas] [--new-id] [--variant ...] [--clear <field>] [--user-said \"...\"]");
      const res = editLibraryEntry(repo, {
        id: target, name: flags.name, useFor: flags["use-for"], notFor: flags["not-for"], path: flags.path, selector: flags.selector,
        areas: flags.areas, newId: flags["new-id"], clear: flags.clear, userSaid, ...usage,
      });
      return done(res, `${res.id}: edited (${res.changed.join(", ")})${res.oldId ? `, was ${res.oldId}` : ""} [by=${res.by} via=${res.via}]`);
    }
    if ((sub === "accept" || sub === "reject") && flags.file && !target) {
      const res = (sub === "accept" ? acceptLibraryFile : rejectLibraryFile)(repo, { file: flags.file, userSaid });
      return done(res, `${res.file}: ${res.count} token(s) ${res.state} [by=${res.by} via=${res.via}]`);
    }
    if (!target) throw new Error(`Usage: kondo library ${sub} <id> ...`);
    if (sub === "accept" || sub === "reject" || sub === "remove") {
      const fn = { accept: acceptLibrary, reject: rejectLibrary, remove: removeLibrary }[sub];
      const res = fn(repo, { id: target, userSaid });
      return done(res, `${res.id}: ${res.state} [by=${res.by} via=${res.via}]`);
    }
    if (sub === "avoid") {
      const res = avoidLibrary(repo, { id: target, to: flags.to || "", userSaid });
      return done(res, `${res.id}: avoid, use ${res.avoid} [by=${res.by} via=${res.via}]`);
    }
    if (sub === "move") {
      const res = moveLibrary(repo, { id: target, path: flags.path, userSaid });
      return done(res, `${res.id}: ${res.from} -> ${res.path}`);
    }
    if (sub === "use") {
      const res = useLibrary(repo, { id: target, card: flags.card || "" });
      return done(res, `${res.id}: ${res.changed === false ? "already" : "now"} reused by ${res.card} (${res.uses.length} card(s))`);
    }
    if (sub === "shot") {
      const res = shotLibrary(repo, { id: target, file: flags.file, sha: flags.sha || "" });
      return done(res, `${res.id}: screenshot ${res.file}`);
    }
    throw new Error(`Unknown "library ${sub}". Use: library [foundations|components] | add | edit | find | show | lint | tokens | accept | reject | avoid | move | remove | use | shot.`);
  }
  if (cmd === "pending") {
    const items = projectPending(repo, { questions: true });
    return done({ ok: true, count: items.length, items }, formatPendingText(items));
  }
  if (cmd === "rule") {
    const sub = positionals[1];
    const target = positionals[2];
    const said = { userSaid };
    if (sub === "propose") {
      const text = flags.text !== undefined ? flags.text : positionals.slice(2).join(" ");
      if (flags.must && flags.should) throw new Error("Use --must or --should, not both.");
      const res = proposeRule(repo, { text, strength: flags.must ? "must" : "should", scope: flags.scope || "", from: flags.from || [], practice: Boolean(flags.practice), ...said });
      return done(res, `${res.id}: ${res.kind} ${res.state} (${res.strength}, scope ${res.scope.join(", ")}) in ${res.file}${res.state === "proposed" ? ` — waits for the user: kondo rule accept ${res.id} [--must] --user-said "..." | kondo rule reject ${res.id} --user-said "..."` : ""}`);
    }
    if (!target) throw new Error(`Usage: kondo rule ${sub || "propose|accept|reject|retire|off"} <id> ...`);
    if (sub === "accept") {
      if (flags.must && flags.should) throw new Error("Use --must or --should, not both.");
      const res = acceptRule(repo, { id: target, strength: flags.must ? "must" : flags.should ? "should" : "", ...said });
      return done(res, `${res.id}: active (${res.strength}) [by=${res.by} via=${res.via}]`);
    }
    if (sub === "reject") {
      const res = rejectRule(repo, { id: target, ...said });
      return done(res, `${res.id}: rejected; it is not proposed again [by=${res.by} via=${res.via}]`);
    }
    if (sub === "retire") {
      const res = retireRule(repo, { id: target, replacedBy: flags["replaced-by"] || "", ...said });
      return done(res, `${res.id}: ${res.state}${res.replacedBy ? ` (replaced by ${res.replacedBy})` : ""} [by=${res.by} via=${res.via}]`);
    }
    if (sub === "off") {
      const res = ruleOff(repo, { id: target, ...said });
      return done(res, `${res.id}: off [by=${res.by} via=${res.via}]`);
    }
    throw new Error(`Unknown "rule ${sub}". Use: rule propose | accept | reject | retire | off.`);
  }
  if (cmd === "term") {
    const sub = positionals[1];
    const target = positionals[2];
    if (sub === "add") {
      const term = flags.term !== undefined ? flags.term : positionals.slice(2).join(" ");
      const res = addTerm(repo, { term, means: flags.means || "", avoid: flags.avoid || [], from: flags.from || [], userSaid });
      return done(res, `${res.id}: term "${res.term}" ${res.state}${res.avoid.length ? ` (avoid: ${res.avoid.join(", ")})` : ""}${res.state === "proposed" ? ` — waits for the user: kondo term accept ${res.id} --user-said "..."` : ""}`);
    }
    if (!target) throw new Error(`Usage: kondo term ${sub || "add|accept|reject|retire|synonym|fix"} <id> ...`);
    if (sub === "accept" || sub === "reject" || sub === "retire") {
      const fn = { accept: acceptTerm, reject: rejectTerm, retire: retireTerm }[sub];
      const res = fn(repo, { id: target, userSaid });
      return done(res, `${res.id}: ${res.state} [by=${res.by} via=${res.via}]`);
    }
    if (sub === "synonym") {
      const res = synonymTerm(repo, { id: target, word: flags.word || "", userSaid });
      return done(res, `${res.id}: "${res.word}" accepted as a synonym (avoid: ${res.avoid.join(", ") || "-"}) [by=${res.by} via=${res.via}]`);
    }
    if (sub === "fix") {
      const res = fixTerm(repo, { id: target, word: flags.word || "", userSaid });
      return done(res, `${res.id}: fix "${res.word}" in prose (the check keeps pointing to it until the text changes)`);
    }
    throw new Error(`Unknown "term ${sub}". Use: term add | accept | reject | retire | synonym | fix.`);
  }
  if (cmd === "persona") {
    const sub = positionals[1];
    const target = positionals[2];
    const fields = {};
    for (const [flag, key] of [["wants", "wants"], ["knows", "knows"], ["stuck-on", "stuckOn"], ["context", "context"], ["journey", "journey"]]) {
      if (flags[flag] !== undefined) fields[key] = flags[flag];
    }
    if (sub === "propose") {
      const name = flags.name !== undefined ? flags.name : positionals.slice(2).join(" ");
      const res = proposePersona(repo, { name, from: flags.from || [], userSaid, ...fields });
      return done(res, `${res.id}: persona "${res.name}" ${res.state}${res.state === "proposed" ? ` — waits for the user: kondo persona confirm ${res.id} --user-said "..."` : ""}`);
    }
    if (!target) throw new Error(`Usage: kondo persona ${sub || "propose|confirm|reject|edit|retire"} <id> ...`);
    if (sub === "confirm" || sub === "reject" || sub === "retire") {
      const fn = { confirm: confirmPersona, reject: rejectPersona, retire: retirePersona }[sub];
      const res = fn(repo, { id: target, userSaid });
      return done(res, `${res.id}: ${res.state} [by=${res.by} via=${res.via}]`);
    }
    if (sub === "edit") {
      const res = editPersona(repo, { id: target, name: flags.name, userSaid, ...fields });
      return done(res, `${res.id}: edited (${res.state})`);
    }
    throw new Error(`Unknown "persona ${sub}". Use: persona propose | confirm | reject | edit | retire.`);
  }
  if (cmd === "arch") {
    const sub = positionals[1] || "";
    if (sub === "update") {
      const text = flags.file ? fs.readFileSync(path.resolve(flags.file), "utf8") : flags.text;
      const res = updateArch(repo, { text });
      return done(res, `${res.file} ${text !== undefined ? "rewritten" : "stamped"}; --arch decisions recorded: ${res.recorded.join(", ") || "none"}${res.missing.length ? `\nWarning (project_structure): missing section(s) ${res.missing.map((m) => `"## ${m}"`).join(", ")}` : ""}`);
    }
    if (sub) throw new Error(`Unknown "arch ${sub}". Use: arch | arch update [--text|--file].`);
    const res = archState(repo);
    const status = res.outdated
      ? `OUTDATED: ${res.outdated.decisions.length} --arch decision(s) newer than it:\n${res.outdated.decisions.map((d) => `  - ${d.card} ^${d.mem}: ${clip(d.text, 120)}`).join("\n")}\nUpdate it (kondo arch update --file <path>, or kondo arch update if it still holds).`
      : "Up to date.";
    return done(res, `${res.file}\n${status}\n\n${res.text.trim()}`);
  }
  if (cmd === "status" || cmd === "now") {
    if (flags["by-area"]) {
      const st = getStatus(repo, { milestone: flags.milestone || "", staleDays, wipOverride, all: true });
      const res = { ...st, byArea: groupByArea(listAreas(repo).areas, st.items) };
      return done(res, formatByAreaText(res));
    }
    const st = getStatus(repo, { milestone: flags.milestone || "", staleDays, wipOverride, all: Boolean(flags.all) });
    // kondo 2.0: the project's goal, what of the Project waits for the user, and the audit reminder (spec 3.8).
    const projectLines = sessionLines(repo);
    const text = formatStatusText(st, Boolean(flags.all), st.items || []);
    return done({ ...st, project: projectLines }, projectLines.length ? `${projectLines.join("\n")}\n\n${text}` : text);
  }
  if (cmd === "resume") {
    const res = resume(repo, { id, since: flags.since, ack: Boolean(flags.ack) });
    return done(res, formatResume(res));
  }
  if (cmd === "changes") {
    const res = readChanges(repo, { since: flags.since || "", source: flags.source || "", all: Boolean(flags.all), ack: Boolean(flags.ack), through: flags.through });
    return done(res, formatChangesText(res));
  }
  if (cmd === "show") {
    const detail = getItemDetail(repo, needId(), { staleDays, wipOverride });
    return done(detail, formatShowText(detail));
  }
  if (cmd === "new") {
    const res = createItem(repo, {
      id: needId(), title: flags.title, summary: flags.summary, status: flags.status || "idea",
      milestone: flags.milestone || "", area: flags.area || "", next: flags.next || "", body: readOptionalBody(flags), userSaid,
    });
    const similar = res.similar.map((s) => `\n  - ${s.id} (${s.status}): ${clip(s.title, 60)} — ${s.rule}`).join("");
    return wrote(res, `Created ${res.file} (${res.item.status})${similar ? `\nSimilar cards:${similar}` : ""}`, res.id);
  }
  if (cmd === "set") {
    const fields = {};
    for (const key of ["title", "summary", "milestone", "area", "next", "blocked", "delivery", "rank"]) {
      if (flags[key] !== undefined) fields[key] = flags[key];
    }
    const res = updateItemFields(repo, { id: needId(), ...fields, hold: flags.hold, resumeWhen: flags["resume-when"], release: Boolean(flags.release), userSaid });
    return wrote(res, `Updated ${res.id}: ${res.changed.join(", ")}`, res.id);
  }
  if (cmd === "ask") {
    const res = addOpenQuestion(repo, { id: needId(), question: flags.question, options: flags.option || [] });
    return wrote(res, `${res.id}: ${res.openQuestions.length} open question(s)`, res.id);
  }
  if (cmd === "answer") {
    const res = answerOpenQuestion(repo, { id: needId(), question: flags.question, decision: flags.decision, moveTo: flags.move || "", note: flags.note || "", noDesignChange: flags["no-design-change"] || "", why: flags.why, sourceRef: flags.source, arch: Boolean(flags.arch), userSaid });
    return wrote(res, `Answered in ${res.id}: "${res.answered}" -> "${res.decision}" (${res.remainingOpenQuestions} still open, stage ${res.status})`, res.id);
  }
  if (cmd === "step") {
    const res = updateStep(repo, { id: needId(), add: flags.add, doing: flags.doing, done: flags.done, undo: flags.undo, skip: flags.skip === undefined ? undefined : flags.skip.at(-1), why: flags.why || "" });
    const doing = res.steps.filter((s) => s.doing).map((s) => s.text);
    return wrote(res, `${res.id}: ${res.progress.done}/${res.progress.total} tasks done${doing.length ? ` · doing: ${doing.join("; ")}` : ""}`, res.id);
  }
  if (cmd === "test") {
    let evidence = flags.evidence || "";
    if (flags["evidence-from-last"]) {
      if (!flags.pass || flags.undo || flags.evidence !== undefined || process.stdin.isTTY) {
        throw new Error("Use --pass <n> --evidence-from-last with the last test result piped as JSON.");
      }
      const last = JSON.parse(fs.readFileSync(0, "utf8"));
      const valid = (v) => typeof v === "string" && v.trim() && !/[\r\n]/.test(v);
      if (last?.exitCode !== 0 || !valid(last.command) || !valid(last.result) || /\s(?:→|->)\s/.test(last.result)) {
        throw new Error("Expected a successful test with command, single-line result and exitCode 0.");
      }
      evidence = last.command + " → " + last.result;
    }
    const res = updateTest(repo, { id: needId(), pass: flags.pass, undo: flags.undo, keep: flags.keep, evidence, why: flags.why || "" });
    return wrote(res, `${res.id}: ${res.passed}/${res.total} tests passed with evidence${res.kept ? ` · ${res.kept} kept from the previous round` : ""}`, res.id);
  }
  if (cmd === "note") {
    const res = addNote(repo, { id: needId(), note: flags.note, type: flags.type || "info", replaces: flags.replaces || "", userSaid });
    return wrote(res, captureText(res), res.id);
  }
  if (cmd === "capture") {
    // kondo capture [<id>] --type t "text": the text is the last positional (or --text).
    const rest = positionals.slice(1);
    const text = flags.text !== undefined ? flags.text : rest.pop();
    if (rest.length > 1) throw new Error('Usage: kondo capture [<id>] --type decision|discussion|watch|info "text" (quote the text).');
    if (!flags.type) throw new Error("capture needs --type decision|discussion|watch|info.");
    const res = captureMemory(repo, { id: rest[0] || "", type: flags.type, text, replaces: flags.replaces || "", noDesignChange: flags["no-design-change"] || "", why: flags.why, sourceRef: flags.source, arch: Boolean(flags.arch), userSaid });
    return wrote(res, captureText(res), res.id);
  }
  if (cmd === "inbox") {
    const sub = positionals[1] || "list";
    if (sub === "list") {
      const res = listInbox(repo, { all: Boolean(flags.all) });
      const lines = [`Inbox: ${res.entries.length} line(s) — ${res.file}`, ...res.entries.map(memoryText)];
      return done(res, lines.join("\n"));
    }
    if (sub === "file") {
      if (!positionals[2] || !flags.item) throw new Error("Usage: kondo inbox file <^id> --item <id>");
      const res = fileInboxLine(repo, { ref: positionals[2], item: flags.item });
      return wrote(res, `Filed ^${res.memoryId} in ${res.id} (${res.type})`, res.id);
    }
    throw new Error(`Unknown "inbox ${sub}". Use: inbox list | inbox file <^id> --item <id>`);
  }
  if (cmd === "recall") {
    const query = positionals.slice(1).join(" ") || flags.query;
    const res = recallMemory(repo, { query, type: flags.type || "", cards: Boolean(flags.cards), all: Boolean(flags.all), source: Boolean(flags.source) });
    return done(res, formatRecallText(res));
  }
  if (cmd === "brief") {
    const res = briefItem(repo, needId(), { for: flags.for || "" });
    // kondo 2.2: a card in building lists the rows of the Definition of done and what is missing.
    const dod = res.state.stage === "building" ? dodView(repo, id) : null;
    return done(dod ? { ...res, dod } : res, formatBriefText(res) + formatProjectBrief(res.project) + formatDodBrief(dod));
  }
  if (cmd === "dod") {
    const cardId = needId();
    if (flags.start) {
      const res = startCheck(repo, { id: cardId });
      return wrote(res, `${cardId}: check ${res.check} of ${res.maxChecks} started (round ${res.round})\n${formatDodText(cardId, res.dod)}`, cardId);
    }
    if (flags.row !== undefined && flags.lint) {
      if (flags.row !== "library") throw new Error("--lint only applies to the library row: kondo dod <id> --row library --lint [--evidence \".x: reason\"]");
      const res = recordLibraryLint(repo, cardId, { evidence: flags.evidence || "" });
      return wrote(res, `${cardId}: library ${res.state} by lint (check ${res.check}${res.sha ? ` @${res.sha}` : ""})${res.taskAdded ? "; fix task added to the Plan, the check failed" : ""}\n${formatDodText(cardId, res.dod)}`, cardId);
    }
    if (flags.row !== undefined) {
      const res = recordDodRow(repo, { id: cardId, row: flags.row, state: positionals[2] || "", evidence: flags.evidence || "", why: flags.why || "", detail: flags.detail || [] });
      return wrote(res, `${cardId}: ${res.row} ${res.state} (check ${res.check}${res.sha ? ` @${res.sha}` : ""})${res.taskAdded ? "; fix task added to the Plan, the check failed" : ""}\n${formatDodText(cardId, res.dod)}`, cardId);
    }
    if (flags.try !== undefined) {
      const res = setTryIt(repo, { id: cardId, steps: flags.try });
      return done(res, `${cardId}: Try it — ${res.tryIt.map((s, i) => `${i + 1}. ${s}`).join(" ")}`);
    }
    const item = readItem(repo, cardId);
    if (!DOD_STAGES.has(item.status)) throw new Error(`The Definition of done starts in Building; "${cardId}" is ${item.status}.`);
    const view = dodView(repo, item);
    return done({ ok: true, id: cardId, dod: view }, formatDodText(cardId, view));
  }
  if (cmd === "journey") {
    const res = recordJourney(repo, {
      id: needId(), persona: flags.persona || "", check: flags.check, goal: flags.goal || "", steps: flags.steps,
      report: flags.report || "", shots: flags.shot || [], findings: extracted.findings,
    });
    const found = res.findings.map((f) => `\n  ${f.id} [${f.kind}] ${clip(f.text, 100)}`).join("");
    return wrote(res, `${res.id}: journey recorded in ${res.report} (${res.shots.length} screenshot(s))${found}${res.personaFail ? "\nA finding breaks a criterion: the persona row failed and the fix task is in the Plan." : ""}`, res.id);
  }
  if (cmd === "finding") {
    const fid = positionals[2];
    const decision = positionals[3];
    if (!fid || !decision) throw new Error('Usage: kondo finding <id> <fid> fix|idea|ignore --user-said "..."');
    const res = decideFinding(repo, { id: needId(), fid, decision, userSaid });
    const what = res.decision === "fix" ? (res.task ? "a fix task is in the Plan" : "the fix task enters the Plan when the card goes back to Building") : res.decision === "idea" ? `new idea ${res.idea}, related to ${res.id}` : "ignored";
    return wrote(res, `${res.id} ${res.fid}: ${res.decision}${res.unchanged ? " (already)" : ""} — ${what}`, res.id);
  }
  if (cmd === "approve") {
    const res = approveDone(repo, { id: needId(), userSaid, note: flags.note || "" });
    return wrote(res, `${res.id}: done, approved by the user (Log: done -> done)`, res.id);
  }
  if (cmd === "shape") {
    if (flags.text === undefined && !flags.file && !flags.mark && !flags.pending) throw new Error('Usage: kondo shape <id> --pending | [--patch "heading"] (--text "..." | --file <path>) [--dry-run | --diff] | --mark --note "..."');
    const text = flags.file ? fs.readFileSync(path.resolve(flags.file), "utf8") : flags.text;
    const res = shapeItem(repo, { id: needId(), text, mark: Boolean(flags.mark), note: flags.note || "", userSaid,
      patch: flags.patch, diff: Boolean(flags.diff), pending: Boolean(flags.pending), dryRun: Boolean(flags["dry-run"]) });
    if (res.pending) return done(res, [
      `Design of ${res.id}: ${res.pending.length} pending change(s) since #s${res.design_seq}`,
      ...res.pending.map((e) => `  #s${e.seq}${e.id ? " ^" + e.id : ""} ${e.text}`),
    ].join("\n"));
    const size = res.size;
    const sizeLines = formatDesignSizeDetail(size);
    const warning = size.warning ? `Warning (design_long): ${size.warning}` : "";
    if (res.dryRun) return done(res, [
      `Preview of ${res.where} (nothing written)`,
      ...sizeLines,
      flags.diff ? res.diff || "No changes" : "",
    ].filter(Boolean).join("\n"));
    const lines = [`Design of ${res.id} ${res.marked ? "marked" : res.created ? "written" : "updated"} in ${res.where} (design_seq ${res.design_seq})`];
    if (size.warning) lines.push(...sizeLines);
    if (res.movedTo) lines.push(`${res.id} was ready: back to shaping (Log: design changed). Rewrite the Plan (kondo plan ${res.id}) before moving it to ready again.`);
    if (res.designOutdated) {
      lines.push(`${res.id} is in ${res.designOutdated}: the work under way follows the earlier Design. Propose a follow-up card (kondo new <new> ..., kondo link <new> --follows ${res.id}) and ask the user to choose:`);
      lines.push(`  deliver the implemented scope: kondo move ${res.id} ${res.designOutdated === "review" ? "done" : "review"} --user-said "..."`);
      lines.push(`  or archive this card: kondo move ${res.id} archived --superseded-by <new> --user-said "..."`);
      if (res.designOutdated === "building") lines.push(`  or absorb into this round: kondo plan ${res.id} --sync --user-said "..."`);
    }
    return wrote(res, lines.join("\n"), res.id);
  }
  if (cmd === "plan") {
    if (flags.sync && (flags.text !== undefined || flags.file)) throw new Error("Use --sync alone.");
    if (!flags.sync && flags.text === undefined && !flags.file) throw new Error('Usage: kondo plan <id> --text "..." | --file <path>');
    const text = flags.file ? fs.readFileSync(path.resolve(flags.file), "utf8") : flags.text;
    const res = planItem(repo, { id: needId(), text, sync: Boolean(flags.sync), userSaid });
    const issues = res.issues.map((i) => `Warning (${i.code}): ${i.message.replace("<id>", res.id)}`);
    const verb = flags.sync ? "synced" : res.created ? "written" : "rewritten";
    return wrote(res, [`Plan of ${res.id} ${verb} in ${res.file} (${res.tasks} tasks, ${res.tests} tests, plan_seq ${res.plan_seq})`, ...issues].join("\n"), res.id);
  }
  if (cmd === "link") {
    if (flags.follows !== undefined && flags.related !== undefined) throw new Error("Use --follows or --related, not both.");
    const type = flags.follows !== undefined ? "follows" : flags.related !== undefined ? "related" : "";
    if (!type) throw new Error('Usage: kondo link <id> --follows|--related <other> --why "..." [--confirm|--reject|--remove]');
    const res = linkItems(repo, {
      id: needId(), type, other: flags[type], why: flags.why || "", confirm: Boolean(flags.confirm), reject: Boolean(flags.reject), remove: Boolean(flags.remove), userSaid,
    });
    return wrote(res, `${res.id} ${res.type} ${res.other}: ${res.state}${res.state === "pending" ? " (waits for the user: link ... --confirm --user-said \"...\")" : ""} [by=${res.by} via=${res.via}]`, res.id);
  }
  if (cmd === "merge") {
    if (!flags.into) throw new Error("Usage: kondo merge <origin> --into <target> [--dry-run] --user-said \"...\"");
    const res = mergeItems(repo, { origin: needId(), into: flags.into, dryRun: Boolean(flags["dry-run"]), userSaid });
    const head = res.dryRun ? `Dry run: merge ${res.origin} into ${res.into} (${res.rule}, target ${res.targetStage}); nothing written` : `Merged ${res.origin} into ${res.into} (${res.rule}) [by=${res.by} via=${res.via}]`;
    const text = [head, ...res.changes.map((c) => `  - ${c}`)].join("\n");
    return res.dryRun ? done(res, text) : wrote(res, text, res.into);
  }
  if (cmd === "focus") {
    const res = focusItem(repo, { id: needId() });
    return done(res, `Focused ${res.id} until ${res.until.slice(11, 16)} UTC (15 min)`);
  }
  if (cmd === "move") {
    const to = positionals[2];
    if (!to) throw new Error(`"move" needs a target stage (${STATUSES.join(", ")}).`);
    const res = moveItem(repo, {
      id: needId(), to, rework: Boolean(flags.rework), ref: flags.ref || "", noRef: Boolean(flags["no-ref"]), note: flags.note || "", rank: flags.rank,
      force: Boolean(flags.force), why: flags.why || "", supersededBy: flags["superseded-by"] || "", incomplete: Boolean(flags.incomplete), userSaid,
      // --skip <n|text> (repeatable) with --why "...": open tasks skipped in the same write as the delivery.
      skips: (flags.skip || []).map((task) => ({ task, why: flags.why || "" })),
    });
    const lines = [`${res.id}: ${res.from} -> ${res.to}${res.delivery && ["review", "done"].includes(res.to) ? ` (${res.delivery})` : ""}${res.supersededBy ? ` (superseded by ${res.supersededBy}, which now follows it)` : ""} [by=${res.by} via=${res.via}${res.forced ? " force" : ""}]`];
    if (res.deliveredScope) {
      const target = res.followUps.length ? res.followUps.map((f) => f.id).join(", ") : "<follow-up>";
      lines.push(`Delivered: scope of the Design up to seq ${res.deliveredScope}${res.followUps.length ? `; the rest continues in ${target}` : ""}.`);
      if (res.undelivered.length) {
        lines.push(`Not delivered here (decisions after the Plan this delivery followed): ${res.undelivered.map((e) => `^${e.id}`).join(", ")}. Next: record where each one went, so design.md and recall do not read them as delivered:`);
        for (const e of res.undelivered) lines.push(`  kondo capture ${res.id} --type info "Not delivered here: moved to ${target}." --replaces ^${e.id} --user-said "..."   (${clip(e.text, 70)})`);
      }
    }
    return wrote(res, lines.join("\n"), res.id);
  }
  if (cmd === "area") {
    const sub = positionals[1] || "list";
    if (sub === "list") {
      const res = listAreas(repo);
      const lines = [`Areas (${res.areas.filter((a) => !a.retired).length}) — ${res.file}`];
      for (const a of res.areas) lines.push(`  - ${a.slug}: ${a.name} — ${a.purpose} [${a.color} ${a.shape}] ${a.retired ? "retired" : `${a.activeItems} active`}`);
      lines.push(`  - Unsorted: ${res.unsorted} active`);
      return done(res, lines.join("\n"));
    }
    if (sub === "new") {
      if (!positionals[2]) throw new Error('Usage: kondo area new <slug> --name "..." --purpose "..." --why "..." [--color <c>] [--shape <s>]');
      const res = createArea(repo, { slug: positionals[2], name: flags.name, purpose: flags.purpose, color: flags.color || "", shape: flags.shape || "", why: flags.why || "", userSaid });
      return done(res, `Created area ${res.area.slug} (${res.area.color} ${res.area.shape}) in ${res.file}`);
    }
    if (sub === "retire") {
      if (!positionals[2]) throw new Error('Usage: kondo area retire <slug> --why "..."');
      const res = retireArea(repo, { slug: positionals[2], why: flags.why || "", userSaid });
      return done(res, `Retired area ${res.area.slug}`);
    }
    throw new Error(`Unknown "area ${sub}". Use: area list | area new <slug> ... | area retire <slug> --why "..."`);
  }
  if (cmd === "check") {
    const res = checkDrift(repo, { staleDays, wipOverride });
    const blocking = flags.strict ? strictFailures(repo, res) : [];
    const failed = res.errors.length > 0 || blocking.length > 0;
    if (asJson) return { code: failed ? 1 : 0, out: json(flags.strict ? { ...res, strictFailures: blocking } : res) };
    let text = formatCheckText(res);
    if (blocking.length) text += `\n\n--strict: failing on ${blocking.length} warning(s): ${[...new Set(blocking.map((w) => w.code))].join(", ")}.`;
    return { code: failed ? 1 : 0, out: text };
  }
  if (cmd === "serve" || (cmd === "ui" && flags.serve)) {
    const port = parsePort(flags.port);
    if (!isInitialized(repo)) throw new Error(`Repository is not initialized (.kondo/cards not found in ${repo}). Run "kondo init" first.`);
    return { code: 0, out: "", serve: { repo, port, staleDays, open: Boolean(flags.open) } };
  }
  if (cmd === "ui") {
    const p = kondoPaths(repo);
    const res = generateBoardHtml(repo, { outPath: flags.out ? path.resolve(flags.out) : p.boardHtml, staleDays });
    if (flags.open) openFileInBrowser(res.file);
    return done(res, `Generated board: ${res.file}`);
  }
  throw new Error(`Unknown command "${cmd}". Run "kondo --help".`);
}

// The language of a ledger without lang in .kondo/config: the cards' words, then AGENTS.md, CLAUDE.md, README.md.
function detectLang(repo) {
  const docs = ["AGENTS.md", "CLAUDE.md", "README.md"]
    .map((f) => path.join(repo, f))
    .filter((f) => fs.existsSync(f))
    .map((f) => ({ title: fs.readFileSync(f, "utf8").slice(0, 20000), summary: "" }));
  return projectLanguage([...readItems(repo, { merged: true }), ...docs]);
}

function memoryText(e) {
  const text = e.question ? `${e.question} → ${e.text}` : e.type === "decision" ? e.text.replace(" -> ", " → ") : e.text;
  const body = `${e.date ? `${e.date} ` : ""}[${e.type}] ${text}${e.why ? ` — why: ${e.why}` : ""}${e.id ? ` ^${e.id}` : ""}`;
  return `  - ${e.struck ? `~~${body}~~ → ^${e.replacedBy}` : body}${e.undelivered ? " [not delivered: after the delivered scope, moved on]" : ""}`;
}

function captureText(res) {
  const where = res.inbox ? "the inbox" : res.id;
  const lines = [`Captured ^${res.memoryId} [${res.type}] in ${where}${res.replaced ? ` (replaces ^${res.replaced})` : ""}`];
  for (const w of res.warnings || []) lines.push(`Warning: ${w}`);
  return lines.join("\n");
}

function formatRecallText(res) {
  const lines = [`recall "${res.query}"${res.type ? ` [${res.type}]` : ""}: ${res.count} line(s) in ${res.withLines} card(s)${res.inbox ? " and the inbox" : ""}${res.titleOnly ? `; ${res.titleOnly} card(s) matched by title/summary only` : ""}`];
  for (const g of res.groups) {
    lines.push(`\n${g.id ? `${g.id} — ${g.title} (${g.status})` : g.title}${g.cardMatch && !g.lines.length ? " · card matches" : ""}`);
    for (const e of g.lines) {
      lines.push(memoryText(e));
      if (res.sourceId && e.sourceRef) lines.push(`    Source: ^${e.sourceRef}`);
      if (e.quote) lines.push(`    User said: ${e.quote}`);
    }
  }
  if (res.held?.length) {
    lines.push("\nOn hold (same subject):");
    for (const h of res.held) lines.push(`  - ${h.id} — ${h.hold}${h.resumeWhen ? ` · resume when ${h.resumeWhen}` : ""}`);
  }
  return lines.join("\n");
}

const clip = (text, max = 160) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

function formatChangesText(res) {
  const scope = res.cursor ? "from the board" : res.since ? `since ${res.since}` : "all recorded";
  const lines = [
    `kondo changes: ${res.count} update(s) ${scope} (${res.uiCount} ui, ${res.cliCount} cli)${res.ackedAt ? " [acknowledged]" : ""}`,
  ];
  if (res.events.length) {
    for (const ev of res.events) {
      const time = ev.ts.slice(0, 16).replace("T", " ");
      lines.push(`  - ${ev.item || "-"} [${ev.source} ${time}]: ${ev.summary}`);
    }
  } else {
    lines.push("  (no recorded activity in this window)");
  }
  if (res.cursor && !res.ackedAt && res.count) lines.push(`After reading: kondo changes --ack --through ${res.cursor}`);
  if (res.dirtyFiles.length) {
    lines.push(`\nUncommitted .kondo/ files (${res.dirtyFiles.length}):`);
    for (const d of res.dirtyFiles.slice(0, 12)) {
      lines.push(`  [${d.status}] ${d.file}`);
    }
    if (res.dirtyFiles.length > 12) {
      lines.push(`  ... +${res.dirtyFiles.length - 12} more`);
    }
  }
  return lines.join("\n");
}


const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href;
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  }
})();

export async function serveFromCli({ repo, port, staleDays, open }, { stdout = process.stdout } = {}) {
  const srv = await startServer(repo, { port, staleDays, open });
  stdout.write(`kondo serve: ${srv.url}  (repo: ${repo})\nEditing writes to .kondo/ through the same proof rules as the CLI. Press Ctrl+C to stop.\n`);
  return srv;
}

if (isMain) {
  try {
    const { code, out, serve } = runCli(process.argv.slice(2));
    if (serve) {
      const srv = await serveFromCli(serve);
      const stop = () => {
        srv.close().then(() => process.exit(0));
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    } else {
      if (out) process.stdout.write(`${out}\n`);
      process.exit(code);
    }
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exit(1);
  }
}
