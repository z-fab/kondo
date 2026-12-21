#!/usr/bin/env node
// kondo — hooks do Claude Code. Zero dependências, falha aberta: qualquer erro sai com 0 e sem decisão,
// e nunca bloqueia um repositório sem .kondo/.
//
// Uso: node kondo-hook.mjs <session-start|pre-tool-use|stop>   (o evento também vem em hook_event_name)
//   session-start  injeta o `kondo status` como contexto (com o objetivo do projeto e o que do Project espera o
//                  usuário) e guarda o HEAD e a hora de início
//   pre-tool-use   nega Edit/Write/MultiEdit direto no arquivo do cartão (.kondo/cards/<id>/<id>.md, inclusive
//                  os fundidos em merged/), em .kondo/inbox.md e em .kondo/project/{rules,practices,glossary,
//                  personas}.md e no dod.json do cartão; design.md, plan.md, overview.md e architecture.md podem
//                  ser editados
//   stop           roda `kondo check` e, se houve commit sem nenhuma captura, dá um aviso único

import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const KONDO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "kondo.mjs");
const SESSION_FILE = path.join(".kondo", ".cache", "session.json");
const ACTIVITY_FILE = path.join(".kondo", ".cache", "activity.jsonl");
const STATUS_MAX_LINES = 40;
const CMD_TIMEOUT_MS = 2500;
const EVENT_BY_NAME = { SessionStart: "session-start", PreToolUse: "pre-tool-use", Stop: "stop" };

function emit(obj) {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function readInput() {
  try {
    const raw = fs.readFileSync(0, "utf8");
    return raw.trim() ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

// The nearest folder at or above `start` that has an initialized .kondo/ (cards folder present).
function kondoRoot(start) {
  let dir = path.resolve(start);
  for (;;) {
    if (fs.existsSync(path.join(dir, ".kondo", "cards"))) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return "";
    dir = parent;
  }
}

function gitHead(root) {
  const r = spawnSync("git", ["-C", root, "rev-parse", "HEAD"], { encoding: "utf8", timeout: CMD_TIMEOUT_MS });
  return r.status === 0 ? r.stdout.trim() : "";
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

// True when the ledger has a write (CLI or board) at or after `since`.
function writtenSince(root, since, action = "") {
  const t = Date.parse(since);
  if (!Number.isFinite(t)) return false;
  let text = "";
  try {
    text = fs.readFileSync(path.join(root, ACTIVITY_FILE), "utf8");
  } catch {
    return false;
  }
  return text.split("\n").some((line) => {
    if (!line.trim()) return false;
    try {
      const e = JSON.parse(line);
      return e.kind === "write" && (!action || e.action === action) && Date.parse(e.ts) >= t;
    } catch {
      return false;
    }
  });
}

// Paths already deleted when the session started (a deletion left pending from before is not this session's).
function deletedPaths(root) {
  const r = spawnSync("git", ["-C", root, "ls-files", "-z", "--deleted", "--", ".", ":(exclude).kondo"], { encoding: "utf8", timeout: GIT_TIMEOUT_MS });
  return r.status === 0 ? r.stdout.split("\0").filter(Boolean) : [];
}

function runKondo(root, args) {
  const r = spawnSync(process.execPath, [KONDO, ...args, "--repo", root], { encoding: "utf8", timeout: CMD_TIMEOUT_MS });
  return {
    status: r.status,
    stdout: (r.stdout || "").trim(),
    stderr: (r.stderr || "").trim(),
    error: Boolean(r.error),
  };
}

export function parseStatusJson(stdout) {
  if (!stdout) return null;
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

function cardWrittenSince(root, itemId, since) {
  const t = Date.parse(since);
  if (!itemId || !Number.isFinite(t)) return false;
  let text = "";
  try {
    text = fs.readFileSync(path.join(root, ACTIVITY_FILE), "utf8");
  } catch {
    return false;
  }
  return text.split("\n").some((line) => {
    if (!line.trim()) return false;
    try {
      const e = JSON.parse(line);
      return e.kind === "write" && e.item === itemId && Date.parse(e.ts) >= t;
    } catch {
      return false;
    }
  });
}

async function sessionStart(input) {
  const root = kondoRoot(input.cwd || process.cwd());
  if (!root) return;
  const cache = path.join(root, ".kondo", ".cache");
  fs.mkdirSync(cache, { recursive: true });
  const startedAt = new Date().toISOString();
  // Loaded only here: the other events (every PreToolUse) keep the hook free of the kondo core.
  // Only a new conversation starts a session: compact/resume continue the same one, so the
  // "since last session" window and the edit baseline stay put.
  const fresh = !input?.source || ["startup", "clear"].includes(input.source);
  if (fresh) {
    const { rotateSessionStart } = await import("../core.mjs");
    rotateSessionStart(root, { startedAt, startHead: gitHead(root), startDeleted: deletedPaths(root) });
  }
  const status = runKondo(root, ["status"]);
  const statusText = status.stdout || status.stderr;
  if (status.error || status.status !== 0 || !statusText) return;
  const lines = statusText.split("\n");
  const shown = lines.slice(0, STATUS_MAX_LINES).join("\n") + (lines.length > STATUS_MAX_LINES ? "\n… (kondo status --all para o resto)" : "");
  // kondo 2.0: `kondo status` opens with the project's goal, what of the Project waits for the user and the audit reminder.
  let resumeBlock = "";
  try {
    const { resume, formatResumeCompact } = await import("../resume.mjs");
    const handoff = resume(root, {});
    const compact = formatResumeCompact(handoff);
    if (compact) resumeBlock = `\n\nRetomada (kondo resume · desde a última sessão):\n${compact}`;
  } catch {
    /* fail open */
  }
  emit({
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: `Estado do produto pelo kondo (${root}):\n${shown}${resumeBlock}\nAntes de trabalhar num cartão rode \`kondo brief <id>\`; para retomar trabalho em andamento, \`kondo resume\`; antes de uma ideia nova, \`kondo recall\`.`,
    },
  });
}

// The card file: cards/<id>/<id>.md, or cards/<a>/merged/<b>/<b>.md (the basename equals its folder).
// Same rule as isCardFileRel in core.mjs; kept here so the hook loads nothing.
function isCardFile(rel) {
  const parts = rel.split("/");
  if (parts[0] !== "cards" || parts.length < 3 || parts.length % 2 === 0) return false;
  for (let i = 2; i < parts.length - 1; i += 2) if (parts[i] !== "merged") return false;
  const name = parts.at(-1);
  return name.endsWith(".md") && name.slice(0, -3) === parts.at(-2);
}

// kondo 2.2: cards/<id>/dod.json or cards/<a>/merged/<b>/dod.json (the same folder rule as the card file).
function isDodFile(rel) {
  const parts = rel.split("/");
  if (parts.at(-1) !== "dod.json") return false;
  return isCardFile([...parts.slice(0, -1), `${parts.at(-2)}.md`].join("/"));
}

const PROJECT_LOCKED = {
  "project/rules.md": "kondo rule propose|accept|reject|retire",
  "project/practices.md": "kondo rule propose --practice|accept|reject|retire|off",
  "project/glossary.md": "kondo term add|accept|reject|synonym|fix|retire",
  "project/personas.md": "kondo persona propose|confirm|reject|edit|retire",
};

function preToolUse(input) {
  const ti = input.tool_input || {};
  const file = ti.file_path || ti.path;
  if (typeof file !== "string" || !file) return;
  const abs = path.resolve(input.cwd || process.cwd(), file);
  const root = kondoRoot(path.dirname(abs));
  if (!root) return;
  const rel = path.relative(path.join(root, ".kondo"), abs).split(path.sep).join("/");
  // The Project's lines with id carry the user's words: only the CLI (or the board) writes them.
  const projectDoc = PROJECT_LOCKED[rel];
  if (projectDoc) {
    emit({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Não edite .kondo/${rel} à mão: as linhas com id guardam a palavra do usuário e só a CLI as escreve. Use ${projectDoc}. overview.md e architecture.md podem ser editados (architecture.md também com kondo arch update --file).`,
      },
    });
    return;
  }
  // kondo 2.1: the Library's entries carry the user's words too.
  if (rel === "library.md") {
    emit({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "Não edite .kondo/library.md à mão: as entradas guardam a palavra do usuário e só a CLI as escreve. Para corrigir uma entrada, use kondo library edit <id>; o resto é kondo library add|tokens|accept|reject|avoid|move|remove|use|shot.",
      },
    });
    return;
  }
  // kondo 2.2: the Definition of done of a card (cards/<id>/dod.json, merged ones included) is the CLI's.
  if (isDodFile(rel)) {
    emit({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: `Não edite .kondo/${rel} à mão: a conferência (linhas, conferências, jornadas, achados) só a CLI escreve. Use kondo dod <id> --start|--row|--try, kondo journey ou kondo finding.`,
      },
    });
    return;
  }
  if (!(isCardFile(rel) || rel === "inbox.md")) return;
  emit({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason:
        "Use the kondo CLI (kondo capture/note/ask/move/...). Não edite à mão o arquivo do cartão (.kondo/cards/<id>/<id>.md) nem .kondo/inbox.md; design.md e plan.md podem ser editados (um design.md editado à mão se carimba com kondo shape <id> --mark).",
    },
  });
}

// A reminder only. Compare the project's changes with the session start, ignoring the ledger.
const GIT_TIMEOUT_MS = 3000;

function editedProject(root, session) {
  const git = (...args) => spawnSync("git", ["-C", root, ...args], { encoding: "utf8", timeout: GIT_TIMEOUT_MS });
  const paths = ["--", ".", ":(exclude).kondo"];
  if (session.startHead && git("diff", "--quiet", session.startHead, "HEAD", ...paths).status === 1) return true;
  const dirty = git("status", "--porcelain=v1", "-z", "-uno", ...paths);
  const fresh = git("ls-files", "-zo", "--exclude-standard", ...paths);
  // A path that no longer exists (deleted, or under a folder replaced by a file) counts as a change.
  const changed = (file) => {
    if (!file) return false;
    try {
      const st = fs.lstatSync(path.join(root, file), { throwIfNoEntry: false });
      if (!st) return !(session.startDeleted || []).includes(file);
      return st.mtimeMs >= Date.parse(session.startedAt) - 1;
    } catch {
      return true;
    }
  };
  return (dirty.status === 0 && dirty.stdout.split("\0").some(row => changed(row.slice(3)))) ||
    (fresh.status === 0 && fresh.stdout.split("\0").some(changed));
}

function stop(input) {
  const root = kondoRoot(input.cwd || process.cwd());
  if (!root) return;
  const problems = [];
  const check = runKondo(root, ["check", "--strict"]);
  if (!check.error && typeof check.status === "number" && check.status !== 0) {
    problems.push("Há pendências no registro do produto. Rode `kondo check --strict`.");
  }
  // session.json is { current, previous } since 1.4 (a flat object before).
  const sessionDoc = readJson(path.join(root, SESSION_FILE));
  const session = sessionDoc?.current || sessionDoc;
  if (session && session.startHead) {
    const head = gitHead(root);
    if (head && head !== session.startHead && !writtenSince(root, session.startedAt)) {
      problems.push("Houve commit nesta sessão e nada foi registrado no kondo (kondo note/capture/move review --ref commit:<sha>).");
    }
  }
  const status = runKondo(root, ["status", "--json"]);
  const snapshot = status.status === 0 && !status.error ? parseStatusJson(status.stdout) : null;
  if (snapshot) {
    const building = snapshot.building || [];
    const ready = snapshot.ready || [];
    const activeBuilding = building.filter((c) => !c.hold);
    const activeReady = ready.filter((c) => !c.hold);
    // Git is only asked when a reminder could follow, and at most once.
    let editedCache;
    const edited = () => (editedCache ??= Boolean(session && (activeBuilding.length || activeReady.length) && editedProject(root, session)));
    // No card written in the session (a delivery or a move counts): the edits had no card behind them.
    // A card moved in the session (started, delivered) means the edits had a card behind them.
    if (activeReady.length && !activeBuilding.length && !writtenSince(root, session?.startedAt, "move") && edited()) {
      problems.push("Houve edições no projeto sem cartão em building. Antes de seguir, registre o início com a fala literal do usuário (kondo move <id> building --user-said \"...\"). Ready: " + activeReady.map((c) => c.id).join(", "));
    }
    // An empty next is always worth a line; a card not written this session only matters if the project changed.
    const noNext = activeBuilding.filter((c) => !String(c.next || "").trim());
    const unwritten = activeBuilding.filter((c) => !noNext.includes(c) && session && !cardWrittenSince(root, c.id, session.startedAt));
    if (noNext.length || unwritten.length) {
      const staleNext = [...noNext, ...(unwritten.length && edited() ? unwritten : [])];
      if (staleNext.length) {
        problems.push("Cartão em building com next vazio, ou sem escrita nesta sessão enquanto o projeto mudou. Atualize próximo passo ou tasks (kondo set --next / kondo step): " + staleNext.map((c) => c.id).join(", "));
      }
    }
    const complete = activeBuilding.filter((c) => c.progress?.total > 0 && c.progress.done === c.progress.total);
    if (complete.length) {
      problems.push("Tasks concluídas em building. Confira testes e evidências com kondo resume antes de mover para review: " + complete.map((c) => c.id).join(", "));
    }
  }
  if (problems.length) emit({ systemMessage: problems.join(" ") });
}

const HANDLERS = { "session-start": sessionStart, "pre-tool-use": preToolUse, stop };

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  try {
    const input = readInput();
    const name = process.argv[2] || EVENT_BY_NAME[input.hook_event_name] || "";
    const handler = HANDLERS[name];
    if (handler) await handler(input);
  } catch {
    /* fail open: a hook must never break the session */
  }
  process.exitCode = 0;
}
