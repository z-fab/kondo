// kondo 2.0 — the Project: what holds for the whole project, in .kondo/project/.
//
//   .kondo/project/overview.md      Goal, For whom, In scope, Out of scope, Success, Audit
//   .kondo/project/personas.md      Personas (lines with id)
//   .kondo/project/glossary.md      Terms (lines with id)
//   .kondo/project/rules.md         Rules (lines with id, must|should)
//   .kondo/project/architecture.md  Stack, Modules, Data, Integrations, Main flow (+ arch_seq in the frontmatter)
//   .kondo/project/practices.md     Kondo defaults (k01–k10), Project (lines with id, must|should)
//   .kondo/README.md                what is in each folder and how to look things up (generated)
//
// A line with id (rules, practices, terms, personas), the same style as the memory:
//   - r7k2 · must · active · scope: conteudo — Todo Painel abre em modal de tela cheia.
//     from: painel-modal ^w6o7 · said: "quero que todo painel abra em tela cheia"
// Strength (must|should) only in rules.md and practices.md. File states: proposed | active | retired |
// rejected (kept so the same text is never proposed again) | off (a kondo default turned off; k-ids only).
// Continuation lines (2-space indent): "key: value"; "from: … · said: "…"" on one line; "via: board <date>"
// when the user clicked on the board (it counts as the user's word); "replaced by: <id>" on a retired line.
// Terms: means, avoid (", "), fix (", ": words the agent was told to fix in the text). Personas: wants,
// knows, stuck on, context, journey (" | ").
// The lock: active or must needs the user's words (--user-said, or a board click). Without them a new line
// is proposed. k01–k10 are kondo's defaults: active without a quote, turned off by id.
//
// core.mjs imports this module (brief, check) and this module imports core.mjs: nothing here touches a
// core binding at load time.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  kondoPaths,
  writeFileAtomic,
  withWriteLock,
  readConfig,
  readAreas,
  readItems,
  readItem,
  readPlan,
  readDesign,
  parseFrontmatter,
  stringifyFrontmatter,
  resolveActor,
  resolveInsideRepo,
  todayIso,
  isInitialized,
  toPosixPath,
  assertEnum,
  ACTIVE_STATUSES,
  recordActivity,
} from "./core.mjs";
import { libraryBrief, formatLibraryBrief, libraryWarnings, libraryPending, libraryEmpty, libraryFile, libraryAudit, markLibraryAuditUnlocked } from "./library.mjs";

export const PROJECT_DOCS = ["overview", "personas", "glossary", "rules", "architecture", "practices"];
export const PROJECT_SECTIONS = {
  overview: ["Goal", "For whom", "In scope", "Out of scope", "Success", "Audit"],
  personas: ["Personas"],
  glossary: ["Terms"],
  rules: ["Rules"],
  architecture: ["Stack", "Modules", "Data", "Integrations", "Main flow"],
  practices: ["Kondo defaults", "Project"],
};
const TITLES = { overview: "Overview", personas: "Personas", glossary: "Glossary", rules: "Rules", architecture: "Architecture", practices: "Practices" };
// `kondo project <section>`: "arch" is the short name of architecture.
export const PROJECT_SECTION_NAMES = { overview: "overview", personas: "personas", glossary: "glossary", rules: "rules", arch: "architecture", architecture: "architecture", practices: "practices" };
export const LANGS = ["pt", "en"];
export const MUST_LIMIT = 15;
export const BRIEF_SHOULD_MAX = 8;
const TEXT_MAX = 400;
const STRENGTHS = ["must", "should"];
const FILE_STATES = ["proposed", "active", "retired", "rejected", "off"];
const KONDO_ID_RE = /^k\d{2}$/;
const ENTRY_ID_RE = /^[a-z][a-z0-9]{2,7}$/;
const ENTRY_RE = /^[-*]\s+([a-z][a-z0-9]{2,7})\s+·\s+(.+?)\s+—\s+(.*)$/;
const FROM_REF_RE = /^([a-z0-9][a-z0-9-]*)\s*\^([a-z0-9]{4})$/;

// kondo's default practices (spec 3.6). The Portuguese text is the spec's, word for word.
export const KONDO_PRACTICES = [
  ["k01", "must", "Antes de criar função, componente ou estilo, procurar se já existe (busca no código e Library). Achou parecido: reaproveitar ou dizer por que não.",
    "Before creating a function, component or style, search whether it already exists (code search and Library). Found something similar: reuse it or say why not."],
  ["k02", "must", "Mudança de comportamento vem com teste que falharia antes dela.",
    "A behaviour change comes with a test that would fail before it."],
  ["k03", "must", "Sem segredo, chave ou dado pessoal em código, cartão, log ou captura; use variável de ambiente ou o cofre do projeto.",
    "No secret, key or personal data in code, card, log or screenshot; use an environment variable or the project's vault."],
  ["k04", "must", "Não silenciar falha para passar: nada de pular ou desligar teste, nem engolir exceção. Corrija ou registre como bloqueio.",
    "Do not silence a failure to pass: no skipping or disabling tests, no swallowing exceptions. Fix it or record it as a blocker."],
  ["k05", "must", "Dependência nova só com o motivo dito ao usuário; antes, ver se a biblioteca padrão ou o que o projeto já usa resolve.",
    "A new dependency only with the reason told to the user; first check whether the standard library or what the project already uses solves it."],
  ["k06", "should", "A menor mudança que resolve o cartão. Generalidade ou recurso fora do Plan vira ideia (`kondo new`), não código.",
    "The smallest change that solves the card. Generality or a feature outside the Plan becomes an idea (`kondo new`), not code."],
  ["k07", "should", "Seguir as convenções do arquivo e do módulo (nomes, estrutura, estilo) em vez de preferência própria.",
    "Follow the conventions of the file and the module (names, structure, style) instead of your own preference."],
  ["k08", "should", "Apagar o código e a documentação que a mudança deixa sem uso, e atualizar os documentos que ela afeta (README, Arquitetura) na mesma entrega.",
    "Delete the code and documentation the change leaves unused, and update the documents it affects (README, Architecture) in the same delivery."],
  ["k09", "should", "Mensagem de erro diz o que aconteceu e o que fazer.",
    "An error message says what happened and what to do."],
  ["k10", "should", "Duas implementações da mesma coisa: a preferida vira regra e a outra vai para \"Evitar\" na Library.",
    "Two implementations of the same thing: the preferred one becomes a rule and the other goes to \"Avoid\" in the Library."],
];
const KONDO_FROM = "kondo default";

const HINTS = {
  pt: {
    overview: "Objetivo do projeto em uma linha; listas com \"- \". Audit: data e commit da última auditoria (\"- 2026-12-14 · abc1234\").",
    personas: "Uma persona por linha: - <id> · proposed|active|retired — nome; abaixo, wants/knows/stuck on/context/journey. Use kondo persona propose|confirm|edit|retire.",
    glossary: "Um termo por linha: - <id> · proposed|active|retired — termo; abaixo, means e avoid (palavras a evitar em prosa). Use kondo term add|synonym|retire.",
    rules: "Uma regra por linha: - <id> · must|should · proposed|active|retired · scope: <áreas|all> — texto; abaixo, from/said. Só a palavra do usuário ativa uma regra (kondo rule propose|accept|reject|retire).",
    architecture: "Stack: \"- nome — papel\"; Modules: \"- nome · caminho — papel\"; Data, Integrations, Main flow: listas. Se houver docs/ARCHITECTURE.md, resuma e aponte para ele. Atualize com kondo arch update.",
    practices: "Kondo defaults: o padrão do kondo, desligável por id (kondo rule off k04). Project: boas práticas do projeto, como as regras (kondo rule propose --practice).",
  },
  en: {
    overview: "The project's goal in one line; lists with \"- \". Audit: date and commit of the last audit (\"- 2026-12-14 · abc1234\").",
    personas: "One persona per line: - <id> · proposed|active|retired — name; below it wants/knows/stuck on/context/journey. Use kondo persona propose|confirm|edit|retire.",
    glossary: "One term per line: - <id> · proposed|active|retired — term; below it means and avoid (words to avoid in prose). Use kondo term add|synonym|retire.",
    rules: "One rule per line: - <id> · must|should · proposed|active|retired · scope: <areas|all> — text; below it from/said. Only the user's words make a rule active (kondo rule propose|accept|reject|retire).",
    architecture: "Stack: \"- name — role\"; Modules: \"- name · path — role\"; Data, Integrations, Main flow: lists. When docs/ARCHITECTURE.md exists, summarise and point to it. Update with kondo arch update.",
    practices: "Kondo defaults: kondo's own, turned off by id (kondo rule off k04). Project: the project's practices, like rules (kondo rule propose --practice).",
  },
};

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const clip = (text, max = 160) => (String(text).length > max ? `${String(text).slice(0, max - 1)}…` : String(text));
const normalizeText = (text) => oneLine(text).toLowerCase().replace(/[.!;:]+$/, "");
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function projectPaths(repo) {
  const p = kondoPaths(repo);
  const dir = path.join(p.base, "project");
  return {
    repo: p.repo,
    base: p.base,
    dir,
    readme: path.join(p.base, "README.md"),
    file: (doc) => path.join(dir, `${doc}.md`),
    rel: (abs) => toPosixPath(path.relative(p.repo, abs)),
  };
}

export function projectExists(repo) {
  return fs.existsSync(projectPaths(repo).dir);
}

function langOf(repo, lang) {
  if (lang && LANGS.includes(lang)) return lang;
  const conf = readConfig(repo).lang;
  return LANGS.includes(conf) ? conf : "en";
}

// --- Templates -------------------------------------------------------------------------------------

function practiceText(k, lang) {
  return lang === "pt" ? k[2] : k[3];
}

export function projectTemplate(doc, lang = "en") {
  const l = LANGS.includes(lang) ? lang : "en";
  const lines = [`# ${TITLES[doc]}`, "", `<!-- ${HINTS[l][doc]} -->`, ""];
  for (const section of PROJECT_SECTIONS[doc]) {
    lines.push(`## ${section}`, "");
    if (doc === "practices" && section === "Kondo defaults") {
      for (const k of KONDO_PRACTICES) {
        lines.push(...entryLines({ id: k[0], strength: k[1], state: "active", scope: ["all"], text: practiceText(k, l), from: KONDO_FROM }, "rule"));
      }
      lines.push("");
    }
  }
  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}

// --- Reading -------------------------------------------------------------------------------------

// Which lines are HTML comments or fenced blocks: masked[i] for each line, and open[i] = a comment or a
// fence is still open before line i (lines.length + 1 entries). The reader and the writer use the same
// mask, so a line the reader ignores is never edited, and nothing is inserted inside a comment.
function maskLines(lines) {
  const masked = [];
  const open = [];
  let fence = null;
  let comment = false;
  lines.forEach((line) => {
    open.push(Boolean(fence || comment));
    const t = line.trim();
    let skip = false;
    if (fence) {
      if (t.startsWith(fence)) fence = null;
      skip = true;
    } else if (/^(```|~~~)/.test(t)) {
      fence = t.slice(0, 3);
      skip = true;
    } else if (comment) {
      if (t.includes("-->")) comment = false;
      skip = true;
    } else if (t.startsWith("<!--")) {
      if (!t.slice(4).includes("-->")) comment = true;
      skip = true;
    }
    masked.push(skip);
  });
  open.push(Boolean(fence || comment));
  return { masked, open };
}

const isHeading = (line) => /^##\s+/.test(line);

// The body of a project doc split into sections by "## " headings. Comments and fenced blocks are kept
// apart so a parser never reads them as content.
function docSections(text) {
  const { data, body } = parseFrontmatter(String(text || ""));
  const lines = body.split("\n");
  const { masked } = maskLines(lines);
  const sections = [];
  let current = { name: "", lines: [], start: 0 };
  lines.forEach((line, i) => {
    if (!masked[i] && isHeading(line)) {
      sections.push(current);
      current = { name: line.trim().replace(/^##\s+/, "").trim(), lines: [], start: i };
      return;
    }
    current.lines.push(masked[i] ? "" : line);
  });
  sections.push(current);
  return { data, body, sections };
}

function sectionOf(doc, name) {
  return doc.sections.find((s) => s.name.toLowerCase() === name.toLowerCase()) || null;
}

function bullets(section) {
  if (!section) return [];
  return section.lines.map((l) => l.match(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/)?.[1]?.trim()).filter(Boolean);
}

function proseLines(section) {
  if (!section) return [];
  return section.lines.map((l) => l.trim().replace(/^(?:[-*+]|\d+[.)])\s+/, "")).filter(Boolean);
}

function parseSaid(raw) {
  const v = String(raw || "").trim();
  if (!v) return "";
  if (v.startsWith('"')) {
    try {
      return String(JSON.parse(v));
    } catch {
      return v.slice(1, -1);
    }
  }
  return v;
}

// Entries (lines with id) of one section, with their continuation lines.
function parseEntries(section, sectionName = "") {
  if (!section) return [];
  const out = [];
  let cur = null;
  for (const line of section.lines) {
    const m = line.match(ENTRY_RE);
    if (m) {
      const tokens = m[2].split(/\s+·\s+/).map((t) => t.trim());
      const scopeTok = tokens.find((t) => /^scope:/i.test(t));
      cur = {
        id: m[1],
        strength: tokens.find((t) => STRENGTHS.includes(t)) || "",
        state: tokens.find((t) => FILE_STATES.includes(t)) || "",
        scope: scopeTok ? scopeTok.replace(/^scope:\s*/i, "").split(",").map((s) => s.trim()).filter(Boolean) : [],
        text: m[3].trim(),
        fields: {},
        from: "",
        said: "",
        via: "",
        replacedBy: "",
        choices: [],
        section: sectionName,
      };
      out.push(cur);
      continue;
    }
    if (cur && /^(\s{2,}|\t)\S/.test(line)) {
      const t = line.trim();
      const fs1 = t.match(/^from:\s*(.*?)(?:\s+·\s+said:\s*(".*"|\S.*))?$/i);
      if (fs1) {
        cur.from = fs1[1].trim();
        if (fs1[2]) cur.said = parseSaid(fs1[2]);
        continue;
      }
      const kv = t.match(/^([a-z][a-z ]*?):\s*(.*)$/i);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      if (key === "said") cur.said = parseSaid(kv[2]);
      else if (key === "choice") cur.choices.push(kv[2].trim());
      else if (key === "via") cur.via = kv[2].trim();
      else if (key === "replaced by") cur.replacedBy = kv[2].trim();
      else cur.fields[key] = kv[2].trim();
      continue;
    }
    if (line.trim()) cur = null;
  }
  return out;
}

const listField = (v, sep = ",") => String(v || "").split(sep).map((s) => s.trim()).filter(Boolean);

function readDocText(repo, doc) {
  const file = projectPaths(repo).file(doc);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null;
}

// Everything in .kondo/project/, parsed. Missing files read as empty.
export function readProject(repo) {
  const exists = projectExists(repo);
  const docs = {};
  for (const doc of PROJECT_DOCS) {
    const text = exists ? readDocText(repo, doc) : null;
    docs[doc] = { exists: text !== null, text: text || "", parsed: docSections(text || "") };
  }
  const ov = docs.overview.parsed;
  const auditLine = proseLines(sectionOf(ov, "Audit"))[0] || "";
  const auditM = auditLine.match(/(\d{4}-\d{2}-\d{2})(?:\s*·\s*([0-9a-f]{7,40}))?/i);
  const overview = {
    goal: proseLines(sectionOf(ov, "Goal"))[0] || "",
    for: proseLines(sectionOf(ov, "For whom")).join(" "),
    inScope: bullets(sectionOf(ov, "In scope")),
    outScope: bullets(sectionOf(ov, "Out of scope")),
    success: bullets(sectionOf(ov, "Success")),
    audit: auditM ? { date: auditM[1], sha: auditM[2] || "" } : null,
  };
  const personas = parseEntries(sectionOf(docs.personas.parsed, "Personas"), "Personas");
  const terms = parseEntries(sectionOf(docs.glossary.parsed, "Terms"), "Terms");
  const rules = parseEntries(sectionOf(docs.rules.parsed, "Rules"), "Rules");
  const practices = [
    ...parseEntries(sectionOf(docs.practices.parsed, "Kondo defaults"), "Kondo defaults"),
    ...parseEntries(sectionOf(docs.practices.parsed, "Project"), "Project"),
  ];
  const ar = docs.architecture.parsed;
  const architecture = {
    stack: bullets(sectionOf(ar, "Stack")).map((b) => {
      const at = b.indexOf(" — ");
      return at < 0 ? { name: b, text: "" } : { name: b.slice(0, at).trim(), text: b.slice(at + 3).trim() };
    }),
    modules: bullets(sectionOf(ar, "Modules")).map((b) => {
      const at = b.indexOf(" — ");
      const head = at < 0 ? b : b.slice(0, at);
      const [name, ...rest] = head.split(/\s+·\s+/);
      return { name: name.trim(), path: rest.join(" · ").replace(/^`|`$/g, "").trim(), role: at < 0 ? "" : b.slice(at + 3).trim() };
    }),
    data: bullets(sectionOf(ar, "Data")),
    integrations: bullets(sectionOf(ar, "Integrations")),
    flow: bullets(sectionOf(ar, "Main flow")),
    archSeq: archSeqOf(ar.data),
  };
  return { exists, docs, overview, personas, terms, rules, practices, architecture };
}

// Is the user's word on the line: a quote from the chat, or a click on the board.
const hasUserWord = (e) => Boolean(e.said) || /^board\b/i.test(e.via);
const isKondoId = (id) => KONDO_ID_RE.test(id);
// A rule that applies: active, and either kondo's default or backed by the user's words. An active line
// without them (a hand edit, a merge) waits in pending like a proposal.
const confirmedRule = (e) => e.state === "active" && (isKondoId(e.id) || hasUserWord(e));
const unconfirmedRule = (e) => e.state === "active" && !isKondoId(e.id) && !hasUserWord(e);
const liveState = (e) => ["proposed", "active", "retired", "off"].includes(e.state);

// --- Writing -------------------------------------------------------------------------------------

const KIND_FIELDS = { term: ["means", "avoid", "fix"], persona: ["wants", "knows", "stuck on", "context", "journey"], rule: [] };
const COMMON_KEYS = ["from", "said", "via", "replaced by", "choice"];

function entryLines(e, kind) {
  const meta = kind === "rule"
    ? [e.strength || "should", e.state, `scope: ${(e.scope.length ? e.scope : ["all"]).join(", ")}`]
    : [e.state];
  const out = [`- ${e.id} · ${meta.join(" · ")} — ${oneLine(e.text)}`];
  for (const key of KIND_FIELDS[kind]) if (e.fields?.[key]) out.push(`  ${key}: ${oneLine(e.fields[key])}`);
  const fromSaid = [e.from ? `from: ${oneLine(e.from)}` : "", e.said ? `said: ${JSON.stringify(oneLine(e.said))}` : ""].filter(Boolean).join(" · ");
  if (fromSaid) out.push(`  ${fromSaid}`);
  if (e.via) out.push(`  via: ${oneLine(e.via)}`);
  if (e.replacedBy) out.push(`  replaced by: ${e.replacedBy}`);
  if (kind === "term") for (const c of e.choices || []) out.push(`  choice: ${oneLine(c)}`);
  return out;
}

// Continuation lines kondo does not write for this kind (a hand note, a newer key): kept, in order.
function unknownContinuation(lines, kind) {
  const known = new Set([...KIND_FIELDS[kind], ...COMMON_KEYS]);
  return lines.filter((l) => {
    const key = l.trim().match(/^([a-z][a-z ]*?):/i)?.[1]?.toLowerCase();
    return !key || !known.has(key);
  });
}

// The lines of a doc and the position of one entry (id line + continuation), by id.
function locateEntry(lines, id) {
  const { masked } = maskLines(lines);
  for (let i = 0; i < lines.length; i += 1) {
    if (masked[i]) continue;
    const m = lines[i].match(ENTRY_RE);
    if (!m || m[1] !== id) continue;
    let end = i + 1;
    while (end < lines.length && !masked[end] && /^(\s{2,}|\t)\S/.test(lines[end])) end += 1;
    return { start: i, end };
  }
  return null;
}

function insertInSection(lines, sectionName, newLines) {
  const { masked, open } = maskLines(lines);
  if (open[lines.length]) throw new Error("The file ends inside an HTML comment or a code fence; close it (\"-->\" or the fence) before kondo writes here.");
  const at = lines.findIndex((l, i) => !masked[i] && isHeading(l) && l.trim().replace(/^##\s+/, "").toLowerCase() === sectionName.toLowerCase());
  if (at < 0) {
    while (lines.length && !lines.at(-1).trim()) lines.pop();
    lines.push("", `## ${sectionName}`, "", ...newLines);
    return;
  }
  let end = at + 1;
  while (end < lines.length && !(isHeading(lines[end]) && !masked[end])) end += 1;
  let pos = end;
  while (pos > at + 1 && !lines[pos - 1].trim()) pos -= 1;
  if (open[pos]) throw new Error(`"## ${sectionName}" ends inside an HTML comment or a code fence; close it before kondo writes here.`);
  const before = pos === at + 1 ? [""] : [];
  const after = end < lines.length ? [""] : [];
  lines.splice(pos, end - pos, ...before, ...newLines, ...after);
}

function requireProject(repo) {
  if (!isInitialized(repo)) throw new Error(`Repository is not initialized (.kondo/cards not found in ${kondoPaths(repo).repo}). Run "kondo init" first.`);
  if (!projectExists(repo)) throw new Error('No .kondo/project/ yet. Run "kondo init" (it creates the Project files and keeps everything else).');
}

// The real path of a file kondo writes, refused when it (or a folder above it, such as .kondo/project)
// is a symbolic link that leaves the repository.
function safeTarget(repo, abs) {
  const root = kondoPaths(repo).repo;
  const rel = toPosixPath(path.relative(root, abs));
  try {
    return resolveInsideRepo(root, rel).abs;
  } catch {
    throw new Error(`Refusing to write ${rel}: it resolves outside the repository (a symbolic link). Replace the link with a real file or folder inside the repository.`);
  }
}

function writeSafe(repo, abs, content) {
  writeFileAtomic(safeTarget(repo, abs), content);
}

// Rewrites one doc: fn(lines) changes the lines in place.
function editDoc(repo, doc, fn) {
  const file = safeTarget(repo, projectPaths(repo).file(doc));
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : projectTemplate(doc, langOf(repo));
  const lines = text.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  const result = fn(lines);
  writeFileAtomic(file, `${lines.join("\n").replace(/\n+$/, "")}\n`);
  return result;
}

function replaceEntry(repo, doc, entry, kind) {
  editDoc(repo, doc, (lines) => {
    const at = locateEntry(lines, entry.id);
    if (!at) throw new Error(`${entry.id} not found in .kondo/project/${doc}.md.`);
    const keep = unknownContinuation(lines.slice(at.start + 1, at.end), kind);
    const written = entryLines(entry, kind);
    lines.splice(at.start, at.end - at.start, ...written, ...keep);
    witnessLines(repo, doc, written);
  });
}

// --- The write witness of the Project (.kondo/.cache/written.jsonl, the same journal as the cards) ----
// Every attribution line kondo writes (said, via: board, choice) is recorded by hash under the item
// "project/<doc>". check compares the file with git HEAD: an attribution line added since then that kondo
// did not write was typed by hand (project_edited_outside_cli). Without the journal (a fresh clone) the
// check stays silent.
const isAttribution = (line) => /^\s+(?:said:|choice:|via:\s*board\b|from:.*\s·\s+said:)/i.test(line);
const lineHash = (line) => crypto.createHash("sha256").update(String(line).trim()).digest("hex").slice(0, 16);

function witnessLines(repo, doc, lines) {
  const added = lines.filter(isAttribution);
  if (!added.length) return;
  try {
    const p = kondoPaths(repo);
    fs.mkdirSync(p.cache, { recursive: true });
    fs.appendFileSync(p.witness, `${JSON.stringify({ ts: new Date().toISOString(), item: `project/${doc}`, lines: added.map(lineHash) })}\n`);
  } catch {
    /* best effort, like the card witness */
  }
}

function insertWitnessed(repo, doc, section, newLines) {
  editDoc(repo, doc, (lines) => insertInSection(lines, section, newLines));
  witnessLines(repo, doc, newLines);
}

function headText(repo, rel) {
  try {
    return execFileSync("git", ["show", `HEAD:${rel}`], { cwd: kondoPaths(repo).repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
}

// Attribution lines added since HEAD that kondo did not write.
function unwitnessedAttribution(repo, project) {
  const file = kondoPaths(repo).witness;
  if (!fs.existsSync(file)) return [];
  const seen = new Map();
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    try {
      const e = JSON.parse(raw);
      if (!String(e?.item || "").startsWith("project/") || !Array.isArray(e.lines)) continue;
      if (!seen.has(e.item)) seen.set(e.item, new Set());
      for (const h of e.lines) seen.get(e.item).add(String(h));
    } catch {
      /* a torn line is skipped */
    }
  }
  const out = [];
  for (const doc of Object.keys(ENTRY_SECTIONS)) {
    if (!project.docs[doc].exists) continue;
    const rel = `.kondo/project/${doc}.md`;
    const head = new Set(headText(repo, rel).split("\n").map((l) => l.trim()));
    const lines = project.docs[doc].text.split("\n");
    const { masked } = maskLines(lines);
    for (const [i, line] of lines.entries()) {
      if (masked[i] || !isAttribution(line) || head.has(line.trim())) continue;
      if (!seen.get(`project/${doc}`)?.has(lineHash(line))) out.push({ rel, line: line.trim() });
    }
  }
  return out;
}

function allIds(project) {
  return new Set([...project.personas, ...project.terms, ...project.rules, ...project.practices].map((e) => e.id));
}

function newEntryId(project, prefix) {
  const taken = allIds(project);
  for (let i = 0; i < 1000; i += 1) {
    const id = prefix + Array.from(crypto.randomBytes(3), (b) => (b % 36).toString(36)).join("");
    if (!taken.has(id)) return id;
  }
  throw new Error("Could not generate a unique id.");
}

function userOnly(what) {
  return `${what} is the user's decision. If the user said so in chat, pass their literal words with --user-said "..."; otherwise ask them (or they can do it on the board).`;
}

// The user's word, as written on the line: { said, via }.
function userWord(actor, now) {
  if (actor.via === "board") return { said: "", via: `board ${todayIso(now)}` };
  return { said: actor.quote, via: "" };
}

function cleanText(text, label, max = TEXT_MAX) {
  const t = oneLine(text);
  if (!t) throw new Error(`Missing ${label}.`);
  if (t.length > max) throw new Error(`${label} has ${t.length} characters (limit ${max}). Say it in one sentence.`);
  if (t.includes(" — ")) throw new Error(`${label} cannot contain " — " (it separates the line's fields); use a comma or a colon.`);
  return t;
}

function assertEntryId(id, label = "id") {
  if (!ENTRY_ID_RE.test(String(id || ""))) throw new Error(`Invalid ${label} "${id}". Use the id shown at the start of the line (e.g. r7k2, k04).`);
  return id;
}

// --from <card>^<mem> (validated against the card's memory) or "inferred from …".
function fromText(repo, from = []) {
  const list = (Array.isArray(from) ? from : [from]).map(oneLine).filter(Boolean);
  return list.map((raw) => {
    const m = raw.match(FROM_REF_RE);
    if (m) {
      const item = readItem(repo, m[1]);
      if (!item.memory.some((e) => e.id === m[2])) throw new Error(`--from ${raw}: ^${m[2]} is not a memory line of "${m[1]}".`);
      return `${m[1]} ^${m[2]}`;
    }
    if (/^inferred\b/i.test(raw)) return raw;
    throw new Error(`Invalid --from "${raw}". Use <card>^<memory id> (e.g. lab-modal^w6o7) or "inferred from …".`);
  }).join(", ");
}

function scopeList(repo, scope) {
  const raw = (Array.isArray(scope) ? scope.join(",") : String(scope || "")).split(",").map((s) => s.trim()).filter(Boolean);
  if (!raw.length || raw.includes("all")) return ["all"];
  const areas = new Set(readAreas(repo).areas.filter((a) => !a.retired).map((a) => a.slug));
  for (const s of raw) if (!areas.has(s)) throw new Error(`Unknown area "${s}" in --scope. Use "all" or one of: ${[...areas].join(", ") || "(no areas yet: kondo area new)"}.`);
  return [...new Set(raw)];
}

function findRule(project, id) {
  const inRules = project.rules.find((e) => e.id === id);
  if (inRules) return { entry: inRules, doc: "rules" };
  const inPractices = project.practices.find((e) => e.id === id);
  if (inPractices) return { entry: inPractices, doc: "practices" };
  throw new Error(`Rule ${id} not found in .kondo/project/rules.md or practices.md.`);
}

// The result of a Project write, also recorded in the activity log (kondo changes, resume, the board's
// unread updates) with who wrote it: by=user via=chat|board, or by=agent via=cli.
function done(repo, extra, summary = "", actor = null) {
  if (summary) {
    const who = actor ? ` (by=${actor.by} via=${actor.via}${actor.quote ? ` ${JSON.stringify(clip(actor.quote, 80))}` : ""})` : "";
    recordActivity(repo, { source: actor?.via === "board" ? "ui" : "cli", action: "project", item: "", summary: `${summary}${who}`, by: actor?.by, via: actor?.via });
  }
  return { ok: true, ...extra };
}

function proposeRuleImpl(repo, { text, strength = "should", scope = [], from = [], practice = false, userSaid, source = "cli", now = new Date() }) {
  requireProject(repo);
  const clean = cleanText(text, "The rule");
  assertEnum(strength, STRENGTHS, "strength");
  const project = readProject(repo);
  const same = [...project.rules, ...project.practices].filter((e) => normalizeText(e.text) === normalizeText(clean));
  const rejected = same.find((e) => e.state === "rejected");
  if (rejected) throw new Error(`The user rejected this rule (${rejected.id}${rejected.said ? `: "${rejected.said}"` : ""}). It is not proposed again.`);
  const live = same.find((e) => e.state !== "retired");
  if (live) throw new Error(`The same rule exists: ${live.id} (${live.state}).`);
  const actor = resolveActor({ source, userSaid });
  const doc = practice ? "practices" : "rules";
  const entry = {
    id: newEntryId(project, "r"),
    strength,
    state: actor.by === "user" ? "active" : "proposed",
    scope: scopeList(repo, scope),
    text: clean,
    from: fromText(repo, from),
    ...(actor.by === "user" ? userWord(actor, now) : { said: "", via: "" }),
    replacedBy: "",
  };
  insertWitnessed(repo, doc, practice ? "Project" : "Rules", entryLines(entry, "rule"));
  return done(repo, { id: entry.id, kind: practice ? "practice" : "rule", state: entry.state, strength: entry.strength, scope: entry.scope, file: `.kondo/project/${doc}.md`, by: actor.by, via: actor.via }, `${practice ? "Practice" : "Rule"} ${entry.id} ${entry.state} (${entry.strength}): ${clip(clean, 80)}`, actor);
}

function acceptRuleImpl(repo, { id, strength = "", userSaid, source = "cli", now = new Date() }) {
  requireProject(repo);
  assertEntryId(id);
  const actor = resolveActor({ source, userSaid });
  if (actor.by !== "user") throw new Error(userOnly(`Accepting rule ${id}`));
  const { entry, doc } = findRule(readProject(repo), id);
  if (strength) assertEnum(strength, STRENGTHS, "strength");
  const next = strength || entry.strength || "should";
  // An active line without the user's words (a hand edit, a merge) is confirmed like a proposal.
  if (entry.state === "active" && next === entry.strength && !unconfirmedRule(entry)) throw new Error(`${id} is already active (${entry.strength}).`);
  if (!["proposed", "off", "active"].includes(entry.state)) throw new Error(`${id} is ${entry.state}; only a proposed rule (or a kondo default turned off) is accepted.`);
  const updated = { ...entry, state: "active", strength: next, ...userWord(actor, now) };
  replaceEntry(repo, doc, updated, "rule");
  return done(repo, { id, state: "active", strength: next, by: actor.by, via: actor.via }, `Rule ${id} accepted (${next})`, actor);
}

function rejectRuleImpl(repo, { id, userSaid, source = "cli", now = new Date() }) {
  requireProject(repo);
  assertEntryId(id);
  const actor = resolveActor({ source, userSaid });
  if (actor.by !== "user") throw new Error(userOnly(`Rejecting rule ${id}`));
  const { entry, doc } = findRule(readProject(repo), id);
  if (entry.state !== "proposed" && !unconfirmedRule(entry)) throw new Error(`${id} is ${entry.state}; only a proposed rule (or an active one without the user's words) is rejected (an active one is retired: kondo rule retire ${id}).`);
  replaceEntry(repo, doc, { ...entry, state: "rejected", ...userWord(actor, now) }, "rule");
  return done(repo, { id, state: "rejected", by: actor.by, via: actor.via }, `Rule ${id} rejected`, actor);
}

function retireRuleImpl(repo, { id, replacedBy = "", userSaid, source = "cli", now = new Date() }) {
  requireProject(repo);
  assertEntryId(id);
  const actor = resolveActor({ source, userSaid });
  if (actor.by !== "user") throw new Error(userOnly(`Retiring rule ${id}`));
  const project = readProject(repo);
  const { entry, doc } = findRule(project, id);
  if (isKondoId(id)) return ruleOffImpl(repo, { id, userSaid, source, now });
  if (!["active", "proposed"].includes(entry.state)) throw new Error(`${id} is ${entry.state}.`);
  if (replacedBy) {
    assertEntryId(replacedBy, "--replaced-by");
    findRule(project, replacedBy);
  }
  replaceEntry(repo, doc, { ...entry, state: "retired", replacedBy, ...userWord(actor, now) }, "rule");
  return done(repo, { id, state: "retired", replacedBy: replacedBy || null, by: actor.by, via: actor.via }, `Rule ${id} retired${replacedBy ? ` (replaced by ${replacedBy})` : ""}`, actor);
}

function ruleOffImpl(repo, { id, userSaid, source = "cli", now = new Date() }) {
  requireProject(repo);
  if (!isKondoId(String(id || ""))) throw new Error(`"rule off" is for kondo's defaults (k01–k10); retire a project rule with kondo rule retire ${id || "<id>"} --user-said "...".`);
  const actor = resolveActor({ source, userSaid });
  if (actor.by !== "user") throw new Error(userOnly(`Turning off ${id}`));
  const { entry } = findRule(readProject(repo), id);
  if (entry.state === "off") throw new Error(`${id} is already off.`);
  replaceEntry(repo, "practices", { ...entry, state: "off", ...userWord(actor, now) }, "rule");
  return done(repo, { id, state: "off", by: actor.by, via: actor.via }, `Kondo default ${id} turned off`, actor);
}

// --- Terms ---

function findTerm(project, idOrTerm) {
  const t = project.terms.find((e) => e.id === idOrTerm) || project.terms.find((e) => e.state !== "rejected" && e.text.toLowerCase() === String(idOrTerm || "").toLowerCase());
  if (!t) throw new Error(`Term ${idOrTerm} not found in .kondo/project/glossary.md.`);
  return t;
}

function addTermImpl(repo, { term, means = "", avoid = [], from = [], userSaid, source = "cli", now = new Date() }) {
  requireProject(repo);
  const clean = cleanText(term, "The term", 80);
  const project = readProject(repo);
  const same = project.terms.filter((e) => e.text.toLowerCase() === clean.toLowerCase());
  const rejected = same.find((e) => e.state === "rejected");
  if (rejected) throw new Error(`The user rejected the term "${clean}" (${rejected.id}). It is not proposed again.`);
  const live = same.find((e) => e.state !== "retired");
  if (live) throw new Error(`The term exists: ${live.id} (${live.state}).`);
  const actor = resolveActor({ source, userSaid });
  const avoidList = listField(Array.isArray(avoid) ? avoid.join(",") : avoid);
  const entry = {
    id: newEntryId(project, "t"),
    state: actor.by === "user" ? "active" : "proposed",
    text: clean,
    fields: { means: oneLine(means), avoid: avoidList.join(", ") },
    from: fromText(repo, from),
    ...(actor.by === "user" ? userWord(actor, now) : { said: "", via: "" }),
  };
  insertWitnessed(repo, "glossary", "Terms", entryLines(entry, "term"));
  return done(repo, { id: entry.id, kind: "term", state: entry.state, term: clean, avoid: avoidList, by: actor.by, via: actor.via }, `Term ${entry.id} "${clean}" ${entry.state}`, actor);
}

function setTermState(repo, { id, to, from: allowed, userSaid, source = "cli", now = new Date(), what }) {
  requireProject(repo);
  const actor = resolveActor({ source, userSaid });
  if (actor.by !== "user") throw new Error(userOnly(`${what} term ${id}`));
  const t = findTerm(readProject(repo), id);
  if (!allowed.includes(t.state)) throw new Error(`${t.id} is ${t.state}.`);
  replaceEntry(repo, "glossary", { ...t, state: to, ...userWord(actor, now) }, "term");
  return done(repo, { id: t.id, state: to, by: actor.by, via: actor.via }, `Term ${t.id} "${t.text}" ${to}`, actor);
}

const acceptTermImpl = (repo, o) => setTermState(repo, { ...o, to: "active", from: ["proposed"], what: "Accepting" });
const rejectTermImpl = (repo, o) => setTermState(repo, { ...o, to: "rejected", from: ["proposed"], what: "Rejecting" });
const retireTermImpl = (repo, o) => setTermState(repo, { ...o, to: "retired", from: ["proposed", "active"], what: "Retiring" });

function pickAvoidWord(t, word) {
  const avoid = listField(t.fields.avoid);
  if (word) {
    const hit = avoid.find((w) => w.toLowerCase() === String(word).toLowerCase());
    if (!hit) throw new Error(`"${word}" is not in the avoid list of ${t.id} (${avoid.join(", ") || "empty"}).`);
    return { avoid, word: hit };
  }
  if (avoid.length !== 1) throw new Error(`${t.id} avoids ${avoid.length ? avoid.join(", ") : "nothing"}: say which word (--word on the CLI, "word" in the board's request body). The word is required when the term avoids more than one.`);
  return { avoid, word: avoid[0] };
}

// "Accept as synonym": the word leaves the avoid list (the user's choice).
function synonymTermImpl(repo, { id, word = "", userSaid, source = "cli", now = new Date() }) {
  requireProject(repo);
  const actor = resolveActor({ source, userSaid });
  const project = readProject(repo);
  // kondo term synonym <word>: the term that avoids it.
  let t = project.terms.find((e) => e.id === id);
  if (!t && !word) {
    t = project.terms.find((e) => e.state === "active" && listField(e.fields.avoid).some((w) => w.toLowerCase() === String(id).toLowerCase()));
    word = id;
  }
  if (!t) t = findTerm(project, id);
  if (actor.by !== "user") throw new Error(userOnly(`Accepting "${word || "a word"}" as a synonym of ${t.text}`));
  const pick = pickAvoidWord(t, word);
  const fields = {
    ...t.fields,
    avoid: pick.avoid.filter((w) => w !== pick.word).join(", "),
    fix: listField(t.fields.fix).filter((w) => w.toLowerCase() !== pick.word.toLowerCase()).join(", "),
  };
  replaceEntry(repo, "glossary", { ...t, fields, choices: [...t.choices, choiceText("synonym", pick.word, actor, now)] }, "term");
  return done(repo, { id: t.id, word: pick.word, avoid: listField(fields.avoid), by: actor.by, via: actor.via }, `Term ${t.id}: "${pick.word}" accepted as a synonym of "${t.text}"`, actor);
}

// "Fix the text": the agent corrects the prose that uses the word when it next touches it.
// It settles the user's pending item, so it is the user's choice too.
function fixTermImpl(repo, { id, word = "", userSaid, source = "cli", now = new Date() }) {
  requireProject(repo);
  const actor = resolveActor({ source, userSaid });
  const t = findTerm(readProject(repo), id);
  if (actor.by !== "user") throw new Error(userOnly(`Asking to fix the text that uses "${word || "a word"}" (instead of ${t.text})`));
  const pick = pickAvoidWord(t, word);
  const fix = listField(t.fields.fix);
  if (!fix.some((w) => w.toLowerCase() === pick.word.toLowerCase())) fix.push(pick.word);
  replaceEntry(repo, "glossary", { ...t, fields: { ...t.fields, fix: fix.join(", ") }, choices: [...t.choices, choiceText("fix", pick.word, actor, now)] }, "term");
  return done(repo, { id: t.id, word: pick.word, fix, by: actor.by, via: actor.via }, `Term ${t.id}: fix "${pick.word}" in prose (use "${t.text}")`, actor);
}

// One "choice:" line of a term: the user's answer to an avoided word, with their words or the board click.
//   choice: synonym bloco · said: "pode usar bloco"      choice: fix bloco · via: board 2026-12-14
function choiceText(action, word, actor, now) {
  const w = userWord(actor, now);
  return `${action} ${word} · ${w.via ? `via: ${w.via}` : `said: ${JSON.stringify(oneLine(w.said))}`}`;
}

// --- Personas ---

const PERSONA_FIELDS = { wants: "wants", knows: "knows", stuckOn: "stuck on", context: "context" };

function personaFields(opts, base = {}) {
  const fields = { ...base };
  for (const [opt, key] of Object.entries(PERSONA_FIELDS)) if (opts[opt] !== undefined) fields[key] = oneLine(opts[opt]);
  if (opts.journey !== undefined) {
    const list = (Array.isArray(opts.journey) ? opts.journey : [opts.journey]).flatMap((q) => String(q).split("|")).map(oneLine).filter(Boolean);
    fields.journey = list.join(" | ");
  }
  return fields;
}

function findPersona(project, id) {
  const p = project.personas.find((e) => e.id === id);
  if (!p) throw new Error(`Persona ${id} not found in .kondo/project/personas.md.`);
  return p;
}

function proposePersonaImpl(repo, { name, from = [], userSaid, source = "cli", now = new Date(), ...opts }) {
  requireProject(repo);
  const clean = cleanText(name, "The persona's name", 80);
  const project = readProject(repo);
  const same = project.personas.filter((e) => e.text.toLowerCase() === clean.toLowerCase());
  if (same.some((e) => e.state === "rejected")) throw new Error(`The user rejected the persona "${clean}". It is not proposed again.`);
  const live = same.find((e) => e.state !== "retired");
  if (live) throw new Error(`The persona exists: ${live.id} (${live.state}).`);
  const actor = resolveActor({ source, userSaid });
  const entry = {
    id: newEntryId(project, "p"),
    state: actor.by === "user" ? "active" : "proposed",
    text: clean,
    fields: personaFields(opts),
    from: fromText(repo, from),
    ...(actor.by === "user" ? userWord(actor, now) : { said: "", via: "" }),
  };
  insertWitnessed(repo, "personas", "Personas", entryLines(entry, "persona"));
  return done(repo, { id: entry.id, kind: "persona", state: entry.state, name: clean, by: actor.by, via: actor.via }, `Persona ${entry.id} "${clean}" ${entry.state}`, actor);
}

function setPersonaState(repo, { id, to, from: allowed, userSaid, source = "cli", now = new Date(), what }) {
  requireProject(repo);
  assertEntryId(id);
  const actor = resolveActor({ source, userSaid });
  if (actor.by !== "user") throw new Error(userOnly(`${what} persona ${id}`));
  const p = findPersona(readProject(repo), id);
  if (!allowed.includes(p.state)) throw new Error(`${id} is ${p.state}.`);
  replaceEntry(repo, "personas", { ...p, state: to, ...userWord(actor, now) }, "persona");
  return done(repo, { id, state: to, by: actor.by, via: actor.via }, `Persona ${id} ${to}`, actor);
}

const confirmPersonaImpl = (repo, o) => setPersonaState(repo, { ...o, to: "active", from: ["proposed"], what: "Confirming" });
const rejectPersonaImpl = (repo, o) => setPersonaState(repo, { ...o, to: "rejected", from: ["proposed"], what: "Rejecting" });
const retirePersonaImpl = (repo, o) => setPersonaState(repo, { ...o, to: "retired", from: ["proposed", "active"], what: "Retiring" });

// An active persona is the user's: changing it needs their words.
function editPersonaImpl(repo, { id, name, userSaid, source = "cli", now = new Date(), ...opts }) {
  requireProject(repo);
  assertEntryId(id);
  const actor = resolveActor({ source, userSaid });
  const p = findPersona(readProject(repo), id);
  if (p.state === "active" && actor.by !== "user") throw new Error(userOnly(`Editing the confirmed persona ${id}`));
  if (!["proposed", "active"].includes(p.state)) throw new Error(`${id} is ${p.state}.`);
  const newName = name !== undefined ? cleanText(name, "The persona's name", 80) : p.text;
  if (newName.toLowerCase() !== p.text.toLowerCase()) {
    const same = readProject(repo).personas.filter((e) => e.id !== id && e.text.toLowerCase() === newName.toLowerCase());
    if (same.some((e) => e.state === "rejected")) throw new Error(`The user rejected the persona "${newName}". It is not proposed again, not even as a new name.`);
    const live = same.find((e) => e.state !== "retired");
    if (live) throw new Error(`The persona exists: ${live.id} (${live.state}).`);
  }
  const updated = { ...p, text: newName, fields: personaFields(opts, p.fields) };
  if (actor.by === "user") Object.assign(updated, userWord(actor, now));
  replaceEntry(repo, "personas", updated, "persona");
  return done(repo, { id, state: updated.state, by: actor.by, via: actor.via }, `Persona ${id} edited`, actor);
}

// --- Architecture ---------------------------------------------------------------------------------
// architecture.md keeps, in its frontmatter, the card seq up to which its --arch decisions are in:
//   arch_seq:
//     - lab-modal:12
// A live decision captured with --arch whose seq is above its card's entry makes the Architecture outdated.

function archSeqOf(data) {
  const out = new Map();
  for (const raw of Array.isArray(data?.arch_seq) ? data.arch_seq : []) {
    const m = String(raw).match(/^([a-z0-9][a-z0-9-]*):(\d+)$/);
    if (m) out.set(m[1], Number(m[2]));
  }
  return out;
}

function archDecisions(repo) {
  // Merged cards too: a decision keeps outdating the Architecture after its card is merged into another.
  return readItems(repo, { merged: true }).flatMap((item) => item.memory
    .filter((e) => e.arch && !e.struck && e.type === "decision")
    .map((e) => ({ card: item.id, mem: e.id, text: e.text, seq: e.seq || 0 })));
}

export function archOutdated(repo, project = readProject(repo)) {
  if (!project.docs.architecture.exists) return null;
  const seen = project.architecture.archSeq;
  const decisions = archDecisions(repo).filter((d) => d.seq > (seen.get(d.card) || 0));
  return decisions.length ? { decisions: decisions.map(({ card, mem, text }) => ({ card, mem, text })) } : null;
}

export function archState(repo) {
  requireProject(repo);
  const project = readProject(repo);
  const { architecture: a, docs } = project;
  return {
    ok: true,
    file: ".kondo/project/architecture.md",
    exists: docs.architecture.exists,
    text: docs.architecture.text,
    stack: a.stack, modules: a.modules, data: a.data, integrations: a.integrations, flow: a.flow,
    outdated: archOutdated(repo, project),
  };
}

// kondo arch update [--text|--file]: rewrites the body (when given) and records every --arch decision as in.
function updateArchImpl(repo, { text }) {
  requireProject(repo);
  const file = safeTarget(repo, projectPaths(repo).file("architecture"));
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : projectTemplate("architecture", langOf(repo));
  const { data, body } = parseFrontmatter(current);
  const seqs = archSeqOf(data);
  for (const d of archDecisions(repo)) seqs.set(d.card, Math.max(seqs.get(d.card) || 0, d.seq));
  const nextBody = text !== undefined && text !== null ? String(text).replace(/^---\n[\s\S]*?\n---\n/, "") : body;
  const nextData = { ...data, arch_seq: [...seqs].sort(([a], [b]) => a.localeCompare(b)).map(([c, n]) => `${c}:${n}`) };
  if (!nextData.arch_seq.length) delete nextData.arch_seq;
  writeFileAtomic(file, Object.keys(nextData).length ? stringifyFrontmatter(nextData, nextBody) : `${nextBody.trim()}\n`);
  const missing = PROJECT_SECTIONS.architecture.filter((s) => !sectionOf(docSections(nextBody), s));
  return done(repo, { file: ".kondo/project/architecture.md", recorded: nextData.arch_seq || [], missing }, `Architecture ${text !== undefined && text !== null ? "rewritten" : "stamped"}`, null);
}

// kondo project audit --done: the Audit line of overview.md ("- <date> · <sha>"), which ends the audit
// reminder. The next audit reads what changed since this commit.
function markAuditImpl(repo, { sha = "", now = new Date() } = {}) {
  requireProject(repo);
  if (!projectPayload(repo).overview.goal) throw new Error("The Overview has no Goal yet. Show the user the Overview you propose, write it in .kondo/project/overview.md, then run kondo project audit --done.");
  let commit = String(sha || "").trim();
  if (commit && !/^[0-9a-f]{7,40}$/i.test(commit)) throw new Error(`Invalid --sha "${sha}". Use a commit sha (7 to 40 hex characters).`);
  if (!commit) {
    try {
      commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: kondoPaths(repo).repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      commit = "";
    }
  }
  const line = `- ${todayIso(now)}${commit ? ` · ${commit}` : ""}`;
  editDoc(repo, "overview", (lines) => {
    const { masked } = maskLines(lines);
    const at = lines.findIndex((l, i) => !masked[i] && isHeading(l) && /^##\s+audit\s*$/i.test(l.trim()));
    if (at < 0) {
      while (lines.length && !lines.at(-1).trim()) lines.pop();
      lines.push("", "## Audit", "", line);
      return;
    }
    let end = at + 1;
    while (end < lines.length && !(isHeading(lines[end]) && !masked[end])) end += 1;
    // Comments under the heading stay; the previous audit line is replaced.
    const keep = lines.slice(at + 1, end).filter((l, i) => masked[at + 1 + i] && l.trim());
    lines.splice(at + 1, end - at - 1, "", ...keep, ...(keep.length ? [""] : []), line, ...(end < lines.length ? [""] : []));
  });
  // kondo 2.1: an audit covers the Library, so .kondo/library.md exists with its own Audit record after it.
  markLibraryAuditUnlocked(repo, { date: todayIso(now), sha: commit });
  return done(repo, { file: ".kondo/project/overview.md", audit: { date: todayIso(now), sha: commit } }, `Audit recorded: ${line.slice(2)}`, null);
}

// --- The audit's reading plan (kondo project audit [--since <sha>]) ---------------------------------------
// What to read (README, docs, code and CSS files, cards) and the commands to propose each thing. With
// --since, or the Audit line's commit, only the files changed since that commit (git diff --name-only, plus
// new untracked files). It writes nothing.

const CODE_EXT = new Set([".js", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".jsx", ".astro", ".vue", ".svelte", ".html", ".py", ".rb", ".go", ".rs", ".java", ".kt", ".swift", ".php", ".cs", ".c", ".cc", ".cpp", ".h", ".sh"]);
const AUDIT_CSS_EXT = new Set([".css", ".scss", ".sass", ".less", ".pcss"]);
const AUDIT_DOC_EXT = new Set([".md", ".mdx", ".markdown", ".rst", ".txt"]);

function gitOut(repo, args) {
  try {
    return execFileSync("git", args, { cwd: kondoPaths(repo).repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
}

const gitList = (out) => String(out || "").split("\n").map((l) => l.trim()).filter(Boolean);

// Every file of the checkout without git: a bounded walk that skips dot folders and node_modules.
function walkFiles(root, limit = 5000) {
  const out = [];
  const stack = [""];
  while (stack.length && out.length < limit) {
    const rel = stack.pop();
    let dirents = [];
    try {
      dirents = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const d of dirents) {
      if (d.name.startsWith(".") || d.name === "node_modules") continue;
      const child = rel ? `${rel}/${d.name}` : d.name;
      if (d.isDirectory()) stack.push(child);
      else if (d.isFile()) out.push(child);
    }
  }
  return out.sort();
}

export function auditPlan(repo, { since = "" } = {}) {
  if (!isInitialized(repo)) throw new Error(`Repository is not initialized (.kondo/cards not found in ${kondoPaths(repo).repo}). Run "kondo init" first.`);
  const root = kondoPaths(repo).repo;
  const audit = projectExists(repo) ? readProject(repo).overview.audit : null;
  let base = String(since || "").trim() || audit?.sha || "";
  let sinceFrom = since ? "flag" : base ? "audit" : "";
  let note = "";
  let commit = "";
  if (base) {
    if (!/^[0-9a-zA-Z][0-9a-zA-Z._/~^-]*$/.test(base)) throw new Error(`Invalid --since "${base}". Use a commit sha.`);
    commit = String(gitOut(repo, ["rev-parse", "--verify", "--quiet", `${base}^{commit}`]) || "").trim();
    if (!commit && sinceFrom === "flag") throw new Error(`Commit "${base}" is not in this repository. Use a commit of git log.`);
    // The Audit line's commit is gone (rewritten history, a shallow clone): the whole checkout, with a note.
    if (!commit) {
      note = `The Audit line's commit ${base} is not in this repository: reading everything.`;
      base = "";
      sinceFrom = "";
    }
  }
  let all;
  let changedCards = null;
  const listAllFiles = () => {
    const listed = gitOut(repo, ["ls-files", "--cached", "--others", "--exclude-standard"]);
    return listed === null ? walkFiles(root) : [...new Set(gitList(listed))].filter((f) => fs.existsSync(path.join(root, f))).sort();
  };
  const libraryFull = sinceFrom === "audit" && !libraryAudit(repo);
  if (base) {
    const changed = [...gitList(gitOut(repo, ["diff", "--name-only", commit])), ...gitList(gitOut(repo, ["ls-files", "--others", "--exclude-standard"]))];
    all = [...new Set(changed)].filter((f) => fs.existsSync(path.join(root, f))).sort();
    changedCards = new Set(all.map((f) => f.match(/^\.kondo\/cards\/([a-z0-9][a-z0-9-]*)\//)?.[1]).filter(Boolean));
  } else {
    all = listAllFiles();
  }
  const files = { readme: [], docs: [], code: [], css: [] };
  for (const f of all) {
    if (f.startsWith(".kondo/")) continue;
    const name = path.posix.basename(f);
    const ext = path.posix.extname(f).toLowerCase();
    if (/^readme(\.|$)/i.test(name)) files.readme.push(f);
    else if (AUDIT_CSS_EXT.has(ext)) files.css.push(f);
    else if (AUDIT_DOC_EXT.has(ext)) files.docs.push(f);
    else if (CODE_EXT.has(ext) && !/\.min\.js$/.test(name)) files.code.push(f);
  }
  // When the repo has a 2.0 Project audit but the Library has never been audited, scan all existing
  // code and CSS files in full for the Library instead of filtering them by the 2.0 audit SHA.
  if (libraryFull) {
    const fullFiles = listAllFiles();
    const codeSet = new Set(files.code);
    const cssSet = new Set(files.css);
    for (const f of fullFiles) {
      if (f.startsWith(".kondo/")) continue;
      const name = path.posix.basename(f);
      const ext = path.posix.extname(f).toLowerCase();
      if (AUDIT_CSS_EXT.has(ext)) cssSet.add(f);
      else if (CODE_EXT.has(ext) && !/\.min\.js$/.test(name)) codeSet.add(f);
    }
    files.code = [...codeSet].sort();
    files.css = [...cssSet].sort();
    note = note ? `${note} Library has not been audited yet: listing all code and CSS files in full.` : "Library has not been audited yet: listing all code and CSS files in full.";
  }
  const cards = readItems(repo)
    .filter((i) => i.status !== "archived" && (!changedCards || changedCards.has(i.id)))
    .map((i) => ({ id: i.id, status: i.status, title: i.title }));
  const src = files.readme[0] || "README.md";
  const commands = [
    { what: "Overview", cmd: "write .kondo/project/overview.md (Goal, For whom, In scope, Out of scope, Success) and show it to the user" },
    { what: "Personas", cmd: `kondo persona propose ${shq("<name>")} --wants ${shq("…")} --stuck-on ${shq("…")} --from ${shq(`inferred from ${src}`)}` },
    { what: "Glossary", cmd: `kondo term add ${shq("<term>")} --means ${shq("…")} --avoid ${shq("<old word>")} --from ${shq("inferred from <file>")}` },
    { what: "Architecture", cmd: "kondo arch update --file <path>   (Stack, Modules, Data, Integrations, Main flow)" },
    { what: "Practices", cmd: `kondo rule propose ${shq("<practice>")} --practice --from ${shq("inferred from <file>")}` },
    ...files.css.map((f) => ({ what: "Library foundations", cmd: `kondo library tokens ${shq(f)}` })),
    { what: "Library components", cmd: `kondo library add ${shq("<Name>")} --path <file> --use-for ${shq("…")} --not-for ${shq("…")} --from ${shq("inferred from audit")}` },
    { what: "Close", cmd: "kondo project audit --done   (records the date and commit; the next audit reads only what changed)" },
  ];
  const libraryMode = base && !libraryFull ? "since" : "full";
  return { ok: true, writes: false, mode: base ? "since" : "full", libraryMode, since: base || null, sinceFrom: sinceFrom || null, note, files, cards, commands };
}

export function formatAuditText(plan, { max = 40 } = {}) {
  const lines = [
    plan.mode === "since"
      ? `Audit of what changed since ${plan.since}${plan.sinceFrom === "audit" ? " (the last Audit line)" : ""}: read these files, propose what is new (terms, modules, components, tokens). This command writes nothing.`
      : "Audit: read these files and cards, then propose Overview, Personas, Glossary, Architecture, Practices and the Library. Everything enters as a proposal for the user to confirm by section. This command writes nothing.",
  ];
  if (plan.note) lines.push(plan.note);
  const list = (label, items) => {
    lines.push(`${label} (${items.length}):`);
    for (const f of items.slice(0, max)) lines.push(`  - ${f}`);
    if (items.length > max) lines.push(`  … +${items.length - max} more (--json lists all)`);
  };
  list("README", plan.files.readme);
  list("Docs", plan.files.docs);
  list("Code", plan.files.code);
  list("CSS", plan.files.css);
  lines.push(`Cards (${plan.cards.length}):`);
  for (const c of plan.cards.slice(0, max)) lines.push(`  - ${c.id} (${c.status}): ${clip(c.title, 100)}`);
  if (plan.cards.length > max) lines.push(`  … +${plan.cards.length - max} more`);
  lines.push("Then propose:");
  for (const c of plan.commands) lines.push(`  ${c.what}: ${c.cmd}`);
  return lines.join("\n");
}

// --- Avoided terms in prose ------------------------------------------------------------------------

// The prose of a text: without HTML comments, fenced blocks, inline code, paths and file names.
export function proseOf(text) {
  const lines = String(text || "").replace(/<!--[\s\S]*?-->/g, " ").split("\n");
  let fence = null;
  const kept = lines.map((line) => {
    const t = line.trim();
    if (fence) {
      if (t.startsWith(fence)) fence = null;
      return "";
    }
    if (/^(```|~~~)/.test(t)) {
      fence = t.slice(0, 3);
      return "";
    }
    return line;
  });
  return kept.join("\n")
    .replace(/(?<!`)(`+)(?!`)[^\n]*?(?<!`)\1(?!`)/g, " ")
    .split(/(\s+)/)
    .map((tok) => {
      const core = tok.replace(/^[("'[«“‘*_]+|[)"'\]»”’*_,.;:!?]+$/gu, "");
      // Two words joined by a slash ("bloco/Módulo") are prose, not a path: the slash becomes a space.
      if (/^[\p{L}]+\/[\p{L}]+$/u.test(core) && (/[\p{Lu}]/u.test(core) || /[^\x00-\x7F]/.test(core))) return tok.replace("/", " ");
      if (/[\\/]/.test(core)) return " ";
      if (/^[\p{L}\p{N}_-]+(?:\.[\p{L}\p{N}_-]+)+$/u.test(core)) return " ";
      return tok;
    })
    .join("");
}

// The word, or its simple plural (s, es), as a whole word.
function wordRe(word) {
  return new RegExp(`(?<![\\p{L}\\p{N}_-])${escapeRe(word)}(?:e?s)?(?![\\p{L}\\p{N}_-])`, "iu");
}

// kondo 2.4: the default practices (k01–k10) are kondo's words, in a technical vocabulary ("módulo" in k07
// is code, not the glossary's term): avoid_term_in_prose skips them. A practice of the user's is checked.
const DEFAULT_PRACTICE_RE = /^k(0[1-9]|10)$/;

// The prose of a Project doc: without the attribution lines (from, said, choice, via), the lines that no
// longer hold (retired, rejected, off), kondo's default practices (k01–k10) and anything in double quotes
// (a quote is the user's words). Inline code goes later, in proseOf.
function projectDocProse(text) {
  const lines = stripFrontmatter(text).split("\n");
  const { masked } = maskLines(lines);
  let dropEntry = false;
  const kept = lines.map((line, i) => {
    if (masked[i]) return "";
    const m = line.match(ENTRY_RE);
    if (m) {
      dropEntry = DEFAULT_PRACTICE_RE.test(m[1]) || m[2].split(/\s+·\s+/).some((t) => ["retired", "rejected", "off"].includes(t.trim()));
      return dropEntry ? "" : line;
    }
    if (/^(\s{2,}|\t)\S/.test(line)) {
      if (dropEntry) return "";
      if (/^\s*(from|said|choice|via|replaced by):/i.test(line)) return "";
      return line;
    }
    dropEntry = false;
    return line;
  });
  return kept.join("\n").replace(/"[^"\n]*"|“[^”\n]*”|«[^»\n]*»/g, " ");
}

function stripFrontmatter(text) {
  return parseFrontmatter(String(text || "")).body;
}

// Every avoided word found in prose: [{ term, word, card, places: ["title", "design.md", …], file }].
export function avoidedInProse(repo, project = readProject(repo)) {
  const terms = project.terms.filter((t) => t.state === "active").flatMap((t) => listField(t.fields.avoid).map((word) => ({ t, word, re: wordRe(word) })));
  if (!terms.length) return [];
  const hits = [];
  for (const item of readItems(repo)) {
    if (!ACTIVE_STATUSES.includes(item.status)) continue;
    const texts = [["title", item.title], ["summary", item.summary]];
    if (item.design.exists) texts.push(["design.md", stripFrontmatter(readDesign(repo, item.id).text)]);
    if (item.plan.exists) texts.push(["plan.md", readPlan(repo, item.id).body]);
    const prose = texts.map(([where, text]) => [where, proseOf(text)]);
    for (const { t, word, re } of terms) {
      const places = prose.filter(([, text]) => re.test(text)).map(([where]) => where);
      if (places.length) hits.push({ term: t, word, card: item.id, places, file: "" });
    }
  }
  for (const doc of PROJECT_DOCS) {
    if (doc === "glossary" || !project.docs[doc].exists) continue;
    const prose = proseOf(projectDocProse(project.docs[doc].text));
    for (const { t, word, re } of terms) if (re.test(prose)) hits.push({ term: t, word, card: "", places: [`${doc}.md`], file: `.kondo/project/${doc}.md` });
  }
  return hits;
}

// --- Check -------------------------------------------------------------------------------------

// The names of the personas (rejected ones left out), for the Plan's "Personas:" line.
export function personaNames(repo) {
  if (!projectExists(repo)) return [];
  return readProject(repo).personas.filter((p) => p.state !== "rejected").map((p) => p.text);
}

const ENTRY_SECTIONS = { personas: [["Personas", "persona"]], glossary: [["Terms", "term"]], rules: [["Rules", "rule"]], practices: [["Kondo defaults", "rule"], ["Project", "rule"]] };

// "- " lines of the entry sections that kondo cannot read, entries without a state (or a rule without its
// strength), and ids used twice in the Project.
function malformedEntries(project) {
  const out = [];
  const seen = new Map();
  for (const [doc, sections] of Object.entries(ENTRY_SECTIONS)) {
    if (!project.docs[doc].exists) continue;
    const rel = `.kondo/project/${doc}.md`;
    for (const [name, kind] of sections) {
      const section = sectionOf(project.docs[doc].parsed, name);
      if (!section) continue;
      for (const line of section.lines) {
        if (!/^[-*]\s/.test(line)) continue;
        const m = line.match(ENTRY_RE);
        if (!m) {
          out.push(`${rel}: "${clip(line.trim(), 60)}" is not "- <id> · ${kind === "rule" ? "must|should · " : ""}<state>${kind === "rule" ? " · scope: <areas|all>" : ""} — <text>"`);
          continue;
        }
        const tokens = m[2].split(/\s+·\s+/).map((t) => t.trim());
        if (!tokens.some((t) => FILE_STATES.includes(t))) out.push(`${rel}: ${m[1]} has no state (proposed, active, retired, rejected${kind === "rule" ? ", off" : ""})`);
        if (kind === "rule" && !tokens.some((t) => STRENGTHS.includes(t))) out.push(`${rel}: ${m[1]} has no strength (must or should)`);
        if (seen.has(m[1])) out.push(`${rel}: id ${m[1]} is used twice (also in .kondo/project/${seen.get(m[1])}.md); give one of them a new id`);
        else seen.set(m[1], doc);
      }
    }
  }
  return out;
}

// The Project's warnings for kondo check. Nothing when .kondo/project/ does not exist (a 1.x ledger).
export function projectWarnings(repo) {
  // kondo 2.1: the Library's warnings (library_gone, library_malformed) ride along, with or without a Project.
  if (!projectExists(repo)) return libraryWarnings(repo);
  const out = [];
  const add = (item, code, message) => out.push({ item, code, message });
  const project = readProject(repo);
  const paths = projectPaths(repo);
  for (const doc of PROJECT_DOCS) {
    const rel = paths.rel(paths.file(doc));
    if (!project.docs[doc].exists) {
      add("", "project_structure", `${rel} is missing: kondo init writes it again (nothing else is touched)`);
      continue;
    }
    const missing = PROJECT_SECTIONS[doc].filter((s) => !sectionOf(project.docs[doc].parsed, s));
    if (missing.length) add("", "project_structure", `${rel} lacks the section(s) ${missing.map((s) => `"## ${s}"`).join(", ")}`);
  }
  for (const m of malformedEntries(project)) add("", "project_malformed", m);
  const forged = unwitnessedAttribution(repo, project);
  if (forged.length) {
    add("", "project_edited_outside_cli", `${forged.length} attribution line(s) (said, via: board, choice) added to the Project since the last commit that kondo did not write; first, in ${forged[0].rel}: "${clip(forged[0].line, 100)}". Only kondo records the user's words: remove the line and record it with kondo rule|term|persona ... --user-said`);
  }
  // The Plan's "Personas:" line: at most two, each one in personas.md.
  const known = new Map(project.personas.filter((p) => p.state !== "rejected").map((p) => [p.text.toLowerCase(), p]));
  for (const item of readItems(repo)) {
    if (!ACTIVE_STATUSES.includes(item.status) || !item.plan.exists) continue;
    const personas = readPlan(repo, item.id).personas;
    if (personas.length > 2) add(item.id, "plan_personas", `${item.plan.file} names ${personas.length} personas (at most two): keep the two the card serves most`);
    for (const p of personas) {
      if (!known.has(p.name.toLowerCase())) add(item.id, "plan_personas", `${item.plan.file}: persona "${p.name}" is not in .kondo/project/personas.md: propose it (kondo persona propose ${shq(p.name)} --from 'inferred from ${item.id}') or use a known name`);
    }
  }
  for (const hit of avoidedInProse(repo, project)) {
    const fix = listField(hit.term.fields.fix).some((w) => w.toLowerCase() === hit.word.toLowerCase());
    const where = hit.card ? hit.places.join(", ") : hit.file;
    add(hit.card, "avoid_term_in_prose", `"${hit.word}" is in the glossary's avoid list (use "${hit.term.text}") and appears in ${where}${fix ? ": the user asked to fix the text" : `: ask the user whether to fix the text (kondo term fix ${hit.term.id} --word ${shq(hit.word)} --user-said '...') or accept it as a synonym (kondo term synonym ${hit.term.id} --word ${shq(hit.word)} --user-said '...'); both are the user's choice`}`);
  }
  const outdated = archOutdated(repo, project);
  if (outdated) {
    const list = outdated.decisions.slice(0, 3).map((d) => `${d.card} ^${d.mem}`).join(", ");
    add("", "arch_outdated", `.kondo/project/architecture.md is older than ${outdated.decisions.length} --arch decision(s) (${list}${outdated.decisions.length > 3 ? ", …" : ""}): update it with kondo arch update --file <path> (or kondo arch update if it still holds)`);
  }
  const musts = [...project.rules, ...project.practices].filter((e) => e.state === "active" && e.strength === "must");
  const areas = new Set([...readAreas(repo).areas.filter((a) => !a.retired).map((a) => a.slug), ...musts.flatMap((e) => e.scope).filter((s) => s !== "all")]);
  const buckets = areas.size ? [...areas] : ["all"];
  for (const area of buckets) {
    const n = musts.filter((e) => e.scope.includes("all") || e.scope.includes(area)).length;
    if (n > MUST_LIMIT) add("", "must_over_limit", `${n} active MUST lines apply to ${area === "all" ? "the project" : `area "${area}"`} (limit ${MUST_LIMIT}, counting scope all): merge rules or lower some to should`);
  }
  for (const e of [...project.rules, ...project.practices.filter((p) => !isKondoId(p.id))]) {
    if (e.state === "active" && !hasUserWord(e)) {
      add("", "rule_without_quote", `${e.id} is active${e.strength === "must" ? " and must" : ""} without the user's words: record them (kondo rule accept ${e.id} --user-said "...") or put it back to proposed`);
    }
  }
  out.push(...libraryWarnings(repo));
  return out;
}

// --- Brief ---------------------------------------------------------------------------------------

const inScope = (e, area) => e.scope.includes("all") || (area && e.scope.includes(area));

// The Project's part of `kondo brief <id>`: null when the ledger has no .kondo/project/.
export function projectBrief(repo, item, plan) {
  if (!projectExists(repo)) {
    // A ledger with .kondo/library.md but no .kondo/project/: the Library still reaches the brief, alone.
    if (!fs.existsSync(libraryFile(repo))) return null;
    const library = libraryBrief(repo, item);
    if (!library.components.length && !library.avoid.length && !library.foundations.count) return null;
    return { libraryOnly: true, goal: "", must: [], should: [], shouldMore: 0, terms: [], personas: [], library };
  }
  const project = readProject(repo);
  const rules = [...project.rules, ...project.practices].filter((e) => confirmedRule(e) && inScope(e, item.area));
  const view = (e) => ({ id: e.id, text: e.text, scope: e.scope });
  const should = rules.filter((e) => e.strength === "should");
  const cardText = [item.title, item.summary, item.design?.exists ? stripFrontmatter(readDesign(repo, item.id).text) : ""].join("\n");
  const prose = proseOf(cardText);
  const terms = project.terms
    .filter((t) => t.state === "active")
    .filter((t) => [t.text, ...listField(t.fields.avoid)].some((w) => wordRe(w).test(prose)))
    .map((t) => ({ id: t.id, term: t.text, means: t.fields.means || "", avoid: listField(t.fields.avoid) }));
  const personas = (plan?.personas || []).map((p) => {
    const match = project.personas.find((e) => e.state !== "rejected" && e.text.toLowerCase() === p.name.toLowerCase());
    return { name: p.name, why: p.why, id: match?.id || "", state: match?.state || "", wants: match?.fields.wants || "", stuckOn: match?.fields["stuck on"] || "" };
  });
  return {
    goal: project.overview.goal,
    must: rules.filter((e) => e.strength === "must").map(view), // never cut
    should: should.slice(0, BRIEF_SHOULD_MAX).map(view),
    shouldMore: Math.max(0, should.length - BRIEF_SHOULD_MAX),
    terms,
    personas,
    // kondo 2.1: the Library of the card's area (confirmed components, what to avoid, the foundations' count).
    library: libraryBrief(repo, item),
  };
}

export function formatProjectBrief(p) {
  if (!p) return "";
  if (p.libraryOnly) return `\n${formatLibraryBrief(p.library)}`;
  const lines = ["", "Project:"];
  lines.push(`  Goal: ${p.goal || "(none yet: .kondo/project/overview.md)"}`);
  if (p.must.length) {
    lines.push(`  MUST (${p.must.length}):`);
    for (const r of p.must) lines.push(`    - ${r.id} ${r.text}`);
  }
  if (p.should.length) {
    lines.push(`  SHOULD (${p.should.length + p.shouldMore}):`);
    for (const r of p.should) lines.push(`    - ${r.id} ${r.text}`);
    if (p.shouldMore) lines.push(`    … +${p.shouldMore} more (kondo project rules)`);
  }
  if (p.terms.length) {
    lines.push("  Terms:");
    for (const t of p.terms) lines.push(`    - ${t.term}${t.means ? `: ${clip(t.means, 120)}` : ""}${t.avoid.length ? ` (avoid: ${t.avoid.join(", ")})` : ""}`);
  }
  if (p.personas.length) {
    lines.push("  Personas:");
    for (const x of p.personas) lines.push(`    - ${x.name}${x.why ? ` — ${clip(x.why, 120)}` : ""}${x.id ? "" : " (not in personas.md)"}`);
  }
  const library = formatLibraryBrief(p.library);
  if (library) lines.push(library);
  return lines.join("\n");
}

// --- Pending ---------------------------------------------------------------------------------------

const API = (kind, id, body) => ({ method: "POST", path: `/api/project/${kind}/${id}`, body });
// Commands are copied into a shell: single quotes (POSIX '\'' escape), so $ and ` never expand.
export const shq = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;
const SAID_ARG = `--user-said ${shq("...")}`;

function srcOf(e, fallback) {
  const bits = [];
  if (e.from) bits.push(/^inferred/i.test(e.from) ? e.from : `from ${e.from}`);
  return bits.join(" · ") || fallback;
}

// What waits for the user: proposed rules, practices, terms and personas, avoided words in prose and
// (questions: true) the cards' open questions. Each item carries the command (and the board route) of
// each answer.
export function projectPending(repo, { questions = false } = {}) {
  const out = [];
  if (projectExists(repo)) {
    const project = readProject(repo);
    for (const e of [...project.rules.map((r) => ["rule", r]), ...project.practices.map((r) => ["practice", r])]) {
      const [kind, r] = e;
      const unconfirmed = unconfirmedRule(r);
      if (r.state !== "proposed" && !unconfirmed) continue;
      out.push({
        kind,
        id: r.id,
        text: r.text,
        src: unconfirmed
          ? `${srcOf(r, "written in the file")} · active ${r.strength || "should"} without the user's words, so not in any brief · scope ${r.scope.join(", ") || "all"}`
          : `${srcOf(r, "proposed by the agent")} · suggested ${r.strength || "should"} · scope ${r.scope.join(", ") || "all"}`,
        actions: [
          { label: "Accept", cmd: `kondo rule accept ${r.id} --should ${SAID_ARG}`, api: API("rules", r.id, { action: "accept", strength: "should" }) },
          { label: "Accept as MUST", cmd: `kondo rule accept ${r.id} --must ${SAID_ARG}`, api: API("rules", r.id, { action: "accept", strength: "must" }) },
          { label: "Reject", cmd: `kondo rule reject ${r.id} ${SAID_ARG}`, api: API("rules", r.id, { action: "reject" }) },
        ],
      });
    }
    for (const t of project.terms.filter((x) => x.state === "proposed")) {
      out.push({
        kind: "term",
        id: t.id,
        text: `${t.text}${t.fields.means ? `: ${t.fields.means}` : ""}${t.fields.avoid ? ` (avoid: ${t.fields.avoid})` : ""}`,
        src: srcOf(t, "proposed by the agent"),
        actions: [
          { label: "Accept", cmd: `kondo term accept ${t.id} ${SAID_ARG}`, api: API("terms", t.id, { action: "accept" }) },
          { label: "Reject", cmd: `kondo term reject ${t.id} ${SAID_ARG}`, api: API("terms", t.id, { action: "reject" }) },
        ],
      });
    }
    for (const p of project.personas.filter((x) => x.state === "proposed")) {
      out.push({
        kind: "persona",
        id: p.id,
        text: `${p.text}${p.fields.wants ? ` — wants: ${p.fields.wants}` : ""}`,
        src: `${srcOf(p, "proposed by the agent")}${/^inferred/i.test(p.from) ? " · inferred, not research" : ""}`,
        actions: [
          { label: "Confirm", cmd: `kondo persona confirm ${p.id} ${SAID_ARG}`, api: API("personas", p.id, { action: "confirm" }) },
          { label: "Reject", cmd: `kondo persona reject ${p.id} ${SAID_ARG}`, api: API("personas", p.id, { action: "reject" }) },
        ],
      });
    }
    // One item per avoided word; a word the user already sent to "fix" waits for the agent, not the user.
    const byWord = new Map();
    for (const hit of avoidedInProse(repo, project)) {
      if (listField(hit.term.fields.fix).some((w) => w.toLowerCase() === hit.word.toLowerCase())) continue;
      const key = `${hit.term.id}:${hit.word.toLowerCase()}`;
      if (!byWord.has(key)) byWord.set(key, { term: hit.term, word: hit.word, where: [] });
      byWord.get(key).where.push(hit.card ? `${hit.card} (${hit.places.join(", ")})` : hit.file);
    }
    for (const { term, word, where } of byWord.values()) {
      out.push({
        kind: "avoid_term",
        id: term.id,
        text: `"${word}" in prose; the glossary says "${term.text}"`,
        src: `in ${where.slice(0, 4).join("; ")}${where.length > 4 ? `; +${where.length - 4} more` : ""}`,
        word,
        actions: [
          { label: "Fix the text", cmd: `kondo term fix ${term.id} --word ${shq(word)} ${SAID_ARG}`, api: API("terms", term.id, { action: "fix", word }) },
          { label: "Accept as synonym", cmd: `kondo term synonym ${term.id} --word ${shq(word)} ${SAID_ARG}`, api: API("terms", term.id, { action: "synonym", word }) },
        ],
      });
    }
  }
  // kondo 2.1: the Library's items (proposals and entries gone from code), in the same format.
  if (isInitialized(repo)) out.push(...libraryPending(repo));
  if (questions && isInitialized(repo)) {
    for (const item of readItems(repo)) {
      if (!ACTIVE_STATUSES.includes(item.status)) continue;
      item.questions.forEach((q, i) => {
        const ref = q.id ? `^${q.id}` : String(i + 1);
        out.push({
          kind: "question",
          id: `${item.id}${q.id ? `^${q.id}` : `#${i + 1}`}`,
          text: q.text,
          src: `card ${item.id} (${item.status})`,
          actions: [{ label: "Answer", cmd: `kondo answer ${item.id} --question ${ref} --decision ${shq("...")} ${SAID_ARG}`, api: null }],
        });
      });
    }
  }
  return out;
}

// How the user's word reached the line: "chat" (a quote), "board" (a click) or "" (none, or kondo's default).
const viaOf = (e) => (/^board\b/i.test(e.via) ? "board" : e.said ? "chat" : "");

// --- Payload (the board's DATA.project; contract in .kondo/refs/kondo-2.0-project.md, section 11.1) -------

export function projectPayload(repo, { lang = "" } = {}) {
  const project = readProject(repo);
  const paths = projectPaths(repo);
  const ruleView = (e) => ({
    id: e.id,
    strength: e.strength || "should",
    state: e.state === "off" ? "retired" : e.state,
    scope: e.scope.length ? e.scope : ["all"],
    text: e.text,
    from: e.from,
    said: e.said,
    via: viaOf(e),
    replacedBy: e.replacedBy,
    briefs: 0, // not tracked yet
  });
  const rules = project.rules.filter(liveState).map(ruleView);
  const practices = project.practices.filter(liveState).map((e) => ({ ...ruleView(e), kondo: isKondoId(e.id), off: e.state === "off" }));
  const personas = project.personas.filter(liveState).map((e) => ({
    id: e.id, name: e.text, state: e.state, wants: e.fields.wants || "", knows: e.fields.knows || "", stuckOn: e.fields["stuck on"] || "",
    context: e.fields.context || "", questions: listField(e.fields.journey, "|"), from: e.from, said: e.said, via: viaOf(e),
  }));
  const glossary = project.terms.filter(liveState).map((e) => ({ id: e.id, term: e.text, means: e.fields.means || "", avoid: listField(e.fields.avoid), state: e.state, from: e.from, via: viaOf(e) }));
  const { archSeq, ...arch } = project.architecture;
  const files = [paths.readme, ...PROJECT_DOCS.map((d) => paths.file(d))].filter((f) => fs.existsSync(f)).map((f) => paths.rel(f));
  return {
    lang: lang || langOf(repo),
    empty: !project.overview.goal && !personas.length && !glossary.length && !rules.length && !practices.some((p) => !p.kondo),
    overview: project.overview,
    personas,
    glossary,
    rules,
    practices,
    architecture: { ...arch, outdated: project.exists ? archOutdated(repo, project) : null },
    pending: projectPending(repo).map(({ word, ...item }) => item),
    files,
  };
}

// --- Board actions (server.mjs: POST /api/project/<kind>/<id>) -------------------------------------
// The click is the user's word: every write is by=user via=board.
export function boardProjectAction(repo, kind, id, body = {}) {
  const action = String(body.action || "");
  const opts = { id, source: "ui" };
  if (kind === "rules") {
    if (action === "accept") return acceptRule(repo, { ...opts, strength: body.strength || "" });
    if (action === "reject") return rejectRule(repo, opts);
    if (action === "retire") return retireRule(repo, opts);
    throw new Error('Field "action" must be accept, reject or retire.');
  }
  if (kind === "terms") {
    if (action === "accept") return acceptTerm(repo, opts);
    if (action === "reject") return rejectTerm(repo, opts);
    if (action === "synonym") return synonymTerm(repo, { ...opts, word: body.word || "" });
    if (action === "fix") return fixTerm(repo, { ...opts, word: body.word || "" });
    throw new Error('Field "action" must be accept, reject, synonym or fix.');
  }
  if (kind === "personas") {
    if (action === "confirm") return confirmPersona(repo, opts);
    if (action === "reject") return rejectPersona(repo, opts);
    throw new Error('Field "action" must be confirm or reject.');
  }
  throw new Error(`Unknown project kind "${kind}".`);
}

// --- init, README and the AGENTS.md block ------------------------------------------------------------

export const AGENTS_START = "<!-- kondo -->";
export const AGENTS_END = "<!-- /kondo -->";

const README_TEXT = {
  pt: `# .kondo — o registro do produto

Gerado pelo kondo (\`kondo readme\`); não edite à mão, rode o comando de novo. Serve a qualquer agente, com ou sem o skill do kondo.

## O que há em cada pasta

- \`cards/<id>/\` — um cartão por pasta: \`<id>.md\` (o cartão: estágio no frontmatter, perguntas, decisões, notas e Log; só a CLI escreve), \`design.md\` (o Design), \`plan.md\` (o Plan: Goal, Approach, Tasks, Tests) e \`refs/\`. Um cartão fundido em outro fica em \`cards/<alvo>/merged/<id>/\`.
- \`project/\` — o que vale para o projeto inteiro: \`overview.md\` (objetivo, para quem, escopo, sucesso), \`personas.md\`, \`glossary.md\` (termo, significado, palavras a evitar), \`rules.md\` (diretrizes de produto e experiência), \`architecture.md\` (stack, módulos, dados, integrações, fluxo principal) e \`practices.md\` (boas práticas: o padrão do kondo k01–k10 e as do projeto).
- \`inbox.md\` — memória ainda sem cartão.
- \`areas.md\` — as áreas do produto (o \`scope\` das regras usa estes nomes).
- \`refs/\` — relatórios, capturas e pesquisa.
- \`config\` — limites de WIP e a língua do conteúdo (\`lang\`).

## Regras obrigatórias

Cada regra é uma linha com id: \`- r7k2 · must · active · scope: <área|all> — texto\`. As linhas \`must · active\` de \`project/rules.md\` e \`project/practices.md\` são obrigatórias em todo trabalho do escopo (a área do cartão, ou \`all\`). \`should\` é recomendação. \`proposed\` ainda espera o usuário e não vale; \`retired\`, \`rejected\` e \`off\` não valem.

## Antes de criar algo

Procure se já existe: busca no código, \`project/architecture.md\` (módulos e caminhos) e \`project/glossary.md\` (os nomes certos; a coluna avoid lista palavras a não usar em texto). Achou parecido: reaproveite ou diga por que não (k01).

## Trabalho em andamento

\`kondo status\` mostra o que está em building, review e na fila. Sem o kondo: os cartões com \`status: building\` no frontmatter de \`cards/*/<id>.md\`; o próximo passo está em \`next:\` e as tarefas em \`plan.md\`.

## Antes de trabalhar num cartão

\`kondo brief <id>\` junta tudo para o cartão: o objetivo do projeto, as regras MUST do escopo (inteiras), as SHOULD, os termos do glossário que aparecem no cartão, as personas do Plan, decisões, perguntas e alertas. \`kondo pending\` lista o que espera o usuário.
`,
  en: `# .kondo — the product ledger

Written by kondo (\`kondo readme\`); do not edit by hand, run the command again. It serves any agent, with or without kondo's skill.

## What is in each folder

- \`cards/<id>/\` — one card per folder: \`<id>.md\` (the card: stage in the frontmatter, questions, decisions, notes and Log; only the CLI writes it), \`design.md\` (the Design), \`plan.md\` (the Plan: Goal, Approach, Tasks, Tests) and \`refs/\`. A card merged into another lives in \`cards/<target>/merged/<id>/\`.
- \`project/\` — what holds for the whole project: \`overview.md\` (goal, for whom, scope, success), \`personas.md\`, \`glossary.md\` (term, meaning, words to avoid), \`rules.md\` (product and experience guidelines), \`architecture.md\` (stack, modules, data, integrations, main flow) and \`practices.md\` (good practices: kondo's defaults k01–k10 and the project's own).
- \`inbox.md\` — memory without a card yet.
- \`areas.md\` — the product's areas (the rules' \`scope\` uses these names).
- \`refs/\` — reports, screenshots and research.
- \`config\` — WIP limits and the content language (\`lang\`).

## Mandatory rules

Each rule is a line with id: \`- r7k2 · must · active · scope: <area|all> — text\`. The \`must · active\` lines of \`project/rules.md\` and \`project/practices.md\` are mandatory for all work in their scope (the card's area, or \`all\`). \`should\` is a recommendation. \`proposed\` still waits for the user and does not apply; \`retired\`, \`rejected\` and \`off\` do not apply.

## Before creating something

Search whether it exists: code search, \`project/architecture.md\` (modules and paths) and \`project/glossary.md\` (the right names; the avoid column lists words not to use in prose). Found something similar: reuse it or say why not (k01).

## Work in progress

\`kondo status\` shows what is in building, in review and in the queue. Without kondo: the cards with \`status: building\` in the frontmatter of \`cards/*/<id>.md\`; the next step is in \`next:\` and the tasks in \`plan.md\`.

## Before working on a card

\`kondo brief <id>\` gathers everything for the card: the project's goal, the MUST rules of its scope (whole), the SHOULD ones, the glossary terms the card uses, the Plan's personas, decisions, questions and alerts. \`kondo pending\` lists what waits for the user.
`,
};

const AGENTS_TEXT = {
  pt: "## kondo\n\nEste projeto registra o estado do produto em `.kondo/`. Antes de trabalhar, leia `.kondo/README.md`: as linhas `must · active` de `.kondo/project/rules.md` e `.kondo/project/practices.md` são obrigatórias, e `kondo brief <id>` junta tudo o que vale para um cartão.",
  en: "## kondo\n\nThis project keeps its product state in `.kondo/`. Before working, read `.kondo/README.md`: the `must · active` lines of `.kondo/project/rules.md` and `.kondo/project/practices.md` are mandatory, and `kondo brief <id>` gathers everything that holds for a card.",
};

export function readmeText(lang) {
  return README_TEXT[LANGS.includes(lang) ? lang : "en"];
}

export function agentsBlock(lang) {
  return `${AGENTS_START}\n${AGENTS_TEXT[LANGS.includes(lang) ? lang : "en"]}\n${AGENTS_END}`;
}

// The block in AGENTS.md (or CLAUDE.md when only it exists). Only the text between the markers changes.
function writeAgentsBlockImpl(repo, lang) {
  const root = kondoPaths(repo).repo;
  const agents = path.join(root, "AGENTS.md");
  const claude = path.join(root, "CLAUDE.md");
  const target = fs.existsSync(agents) || !fs.existsSync(claude) ? "AGENTS.md" : "CLAUDE.md";
  // A symlink (CLAUDE.md -> AGENTS.md) is written through, never replaced; it must stay in the repo.
  const abs = safeTarget(repo, path.join(root, target));
  const before = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "";
  const block = agentsBlock(lang);
  // Only markers alone on their line count: a mention of "<!-- kondo -->" inside a sentence or code is text.
  const markerRe = (m) => new RegExp(`^${escapeRe(m)}[ \\t]*\\r?$`, "m");
  const startM = markerRe(AGENTS_START).exec(before);
  const endM = startM ? markerRe(AGENTS_END).exec(before.slice(startM.index + startM[0].length)) : null;
  if (startM && !endM) throw new Error(`${target} has a "${AGENTS_START}" line without a "${AGENTS_END}" line after it; fix the block by hand and run kondo readme again.`);
  let after;
  if (startM) {
    const endAt = startM.index + startM[0].length + endM.index + endM[0].length;
    after = before.slice(0, startM.index) + block + before.slice(endAt);
  } else {
    // First install: append, leaving every byte of the author's text as it was.
    const sep = !before ? "" : before.endsWith("\n\n") ? "" : before.endsWith("\n") ? "\n" : "\n\n";
    after = `${before}${sep}${block}\n`;
  }
  if (after === before) return { file: target, status: "unchanged" };
  writeFileAtomic(abs, after);
  return { file: target, status: before ? (startM ? "updated" : "added") : "created" };
}

function writeReadmeImpl(repo, { lang } = {}) {
  if (!isInitialized(repo)) throw new Error(`Repository is not initialized (.kondo/cards not found in ${kondoPaths(repo).repo}). Run "kondo init" first.`);
  const l = langOf(repo, lang);
  if (lang && LANGS.includes(lang)) setConfigLang(repo, lang);
  const paths = projectPaths(repo);
  const text = readmeText(l);
  const before = fs.existsSync(paths.readme) ? fs.readFileSync(paths.readme, "utf8") : null;
  if (before !== text) writeSafe(repo, paths.readme, text);
  return {
    ok: true,
    lang: l,
    readme: { file: paths.rel(paths.readme), status: before === null ? "created" : before === text ? "unchanged" : "updated" },
    agents: writeAgentsBlockImpl(repo, l),
  };
}

// lang: <code> in .kondo/config (the line is replaced or added; the rest of the file is kept).
function setConfigLang(repo, lang) {
  const file = kondoPaths(repo).config;
  const before = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const lines = before.trim() ? before.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n") : [];
  const at = lines.findIndex((l) => /^\s*lang\s*:/i.test(l));
  if (at >= 0) lines[at] = `lang: ${lang}`;
  else lines.push(`lang: ${lang}`);
  const after = `${lines.join("\n")}\n`;
  if (after !== before) writeSafe(repo, file, after);
}

// kondo init: .kondo/project/ with the templates (only the missing files), lang in .kondo/config, the
// README and the AGENTS.md block. Running it again writes nothing new.
function initProjectImpl(repo, { lang = "" } = {}) {
  if (!isInitialized(repo)) throw new Error("Run initKondo first.");
  if (lang && !LANGS.includes(lang)) throw new Error(`Invalid --lang "${lang}". Use ${LANGS.join(" or ")}.`);
  const l = lang || (LANGS.includes(readConfig(repo).lang) ? readConfig(repo).lang : "en");
  if (lang || !readConfig(repo).lang) setConfigLang(repo, l);
  const paths = projectPaths(repo);
  const created = [];
  fs.mkdirSync(safeTarget(repo, paths.dir), { recursive: true });
  for (const doc of PROJECT_DOCS) {
    const file = paths.file(doc);
    if (fs.existsSync(file)) {
      safeTarget(repo, file);
      continue;
    }
    writeSafe(repo, file, projectTemplate(doc, l));
    created.push(paths.rel(file));
  }
  // --lang: kondo's defaults still word for word in another language are rewritten in this one.
  const retranslated = [];
  if (lang) {
    for (const e of readProject(repo).practices) {
      const k = KONDO_PRACTICES.find((x) => x[0] === e.id);
      if (!k || e.text === practiceText(k, l)) continue;
      if (!LANGS.some((other) => e.text === practiceText(k, other))) continue; // edited by hand: kept
      replaceEntry(repo, "practices", { ...e, text: practiceText(k, l) }, "rule");
      retranslated.push(e.id);
    }
  }
  const readme = writeReadmeImpl(repo, { lang: l });
  return { ok: true, lang: l, created, retranslated, readme: readme.readme, agents: readme.agents };
}

// --- Text views (kondo project) ----------------------------------------------------------------------

function entryText(e, kind) {
  const head = kind === "rule" ? `${e.id} · ${e.strength} · ${e.state} · scope: ${e.scope.join(", ")}` : `${e.id} · ${e.state}`;
  return `  - ${head} — ${e.text ?? e.name ?? e.term}`;
}

export function formatProjectText(view, section = "") {
  const lines = [];
  const want = (s) => !section || section === s;
  if (want("overview")) {
    const o = view.overview;
    lines.push("Overview:", `  Goal: ${o.goal || "-"}`, `  For whom: ${o.for || "-"}`);
    if (o.inScope.length) lines.push(`  In scope: ${o.inScope.join("; ")}`);
    if (o.outScope.length) lines.push(`  Out of scope: ${o.outScope.join("; ")}`);
    if (o.success.length) lines.push(`  Success: ${o.success.join("; ")}`);
    lines.push(`  Audit: ${o.audit ? `${o.audit.date}${o.audit.sha ? ` · ${o.audit.sha}` : ""}` : "never"}`);
  }
  if (want("personas")) {
    lines.push(`Personas (${view.personas.length}):`);
    for (const p of view.personas) lines.push(`  - ${p.id} · ${p.state} — ${p.name}${p.wants ? ` · wants: ${p.wants}` : ""}${p.stuckOn ? ` · stuck on: ${p.stuckOn}` : ""}`);
  }
  if (want("glossary")) {
    lines.push(`Glossary (${view.glossary.length}):`);
    for (const t of view.glossary) lines.push(`  - ${t.id} · ${t.state} — ${t.term}${t.means ? `: ${t.means}` : ""}${t.avoid.length ? ` (avoid: ${t.avoid.join(", ")})` : ""}`);
  }
  if (want("rules")) {
    lines.push(`Rules (${view.rules.length}):`);
    for (const r of view.rules) lines.push(`${entryText(r, "rule")}${r.said ? ` · said: "${clip(r.said, 80)}"` : ""}`);
  }
  if (want("architecture")) {
    const a = view.architecture;
    lines.push("Architecture:");
    if (a.stack.length) lines.push(`  Stack: ${a.stack.map((s) => s.name).join(", ")}`);
    for (const m of a.modules) lines.push(`  - ${m.name}${m.path ? ` · ${m.path}` : ""}${m.role ? ` — ${m.role}` : ""}`);
    if (a.outdated) lines.push(`  OUTDATED: ${a.outdated.decisions.length} --arch decision(s) newer (kondo arch)`);
  }
  if (want("practices")) {
    lines.push(`Practices (${view.practices.length}):`);
    for (const r of view.practices) lines.push(`${entryText(r, "rule")}${r.off ? " (off)" : ""}`);
  }
  if (!section && view.pending.length) lines.push(`Waiting for the user: ${view.pending.length} (kondo pending)`);
  return lines.join("\n");
}

export function formatPendingText(items) {
  if (!items.length) return "Nothing waits for the user.";
  const lines = [`Waiting for the user (${items.length}):`];
  for (const it of items) {
    lines.push(`- [${it.kind}] ${it.id}: ${clip(it.text, 140)} — ${it.src}`);
    for (const a of it.actions) lines.push(`    ${a.label}: ${a.cmd}`);
  }
  return lines.join("\n");
}

// The SessionStart lines (hook): the goal and how many Project items wait for the user; with cards and
// an empty Project, a reminder to propose the audit. Each line stays within 200 characters.
export function sessionLines(repo) {
  const cap = (line) => (line.length > 200 ? `${line.slice(0, 199)}…` : line);
  const cards = readItems(repo).length;
  const pt = langOf(repo) === "pt";
  const lines = [];
  if (projectExists(repo)) {
    const view = projectPayload(repo);
    const n = view.pending.length;
    // The goal is cut first, so the count always fits in the line.
    const goal = view.overview.goal ? clip(view.overview.goal, 100) : "";
    lines.push(cap(pt
      ? `Projeto: ${goal || "sem objetivo no overview"} · ${n} item(ns) do Project esperam o usuário${n ? " (kondo pending)" : ""}`
      : `Project: ${goal || "no goal in the overview yet"} · ${n} Project item(s) waiting for the user${n ? " (kondo pending)" : ""}`));
    // The audit is due while the Overview has no Audit line, even after some proposals.
    if (cards && view.overview.audit === null) {
      const head = view.empty
        ? (pt ? `Project vazio com ${cards} cartão(ões)` : `Empty Project with ${cards} card(s)`)
        : (pt ? `Project ainda sem auditoria (${cards} cartão(ões))` : `Project not audited yet (${cards} card(s))`);
      lines.push(cap(pt
        ? `${head}: proponha a auditoria (Overview, Personas, Glossário, Arquitetura, Practices e Library, tudo como proposta; roteiro: kondo project audit) antes do próximo cartão.`
        : `${head}: propose the audit (Overview, Personas, Glossary, Architecture, Practices and Library, all as proposals; plan: kondo project audit) before the next card.`));
    } else if (cards && libraryEmpty(repo) && !libraryAudit(repo)) {
      // kondo 2.1: audited before the Library existed (no .kondo/library.md) and still nothing in it.
      lines.push(cap(pt
        ? `Library vazia com ${cards} cartão(ões): proponha a auditoria da Library (kondo project audit: componentes e tokens que já existem, tudo como proposta).`
        : `Empty Library with ${cards} card(s): propose the Library audit (kondo project audit: the components and tokens that already exist, all as proposals).`));
    }
  } else if (cards) {
    lines.push(cap(pt
      ? `Sem .kondo/project/ e com ${cards} cartão(ões): rode kondo init e proponha a auditoria (Overview, Personas, Glossário, Arquitetura e Practices, tudo como proposta).`
      : `No .kondo/project/ and ${cards} card(s): run kondo init and propose the audit (Overview, Personas, Glossary, Architecture and Practices, all as proposals).`));
  }
  return lines;
}

// --- Locked writers ----------------------------------------------------------------------------------

const locked = (impl) => (repo, ...args) => withWriteLock(repo, () => impl(repo, ...args));
export const initProject = locked(initProjectImpl);
export const writeReadme = locked(writeReadmeImpl);
export const proposeRule = locked(proposeRuleImpl);
export const acceptRule = locked(acceptRuleImpl);
export const rejectRule = locked(rejectRuleImpl);
export const retireRule = locked(retireRuleImpl);
export const ruleOff = locked(ruleOffImpl);
export const addTerm = locked(addTermImpl);
export const acceptTerm = locked(acceptTermImpl);
export const rejectTerm = locked(rejectTermImpl);
export const retireTerm = locked(retireTermImpl);
export const synonymTerm = locked(synonymTermImpl);
export const fixTerm = locked(fixTermImpl);
export const proposePersona = locked(proposePersonaImpl);
export const confirmPersona = locked(confirmPersonaImpl);
export const rejectPersona = locked(rejectPersonaImpl);
export const retirePersona = locked(retirePersonaImpl);
export const editPersona = locked(editPersonaImpl);
export const updateArch = locked(updateArchImpl);
export const markAudit = locked(markAuditImpl);
