// kondo 2.1 — the Library: foundations (tokens) and components, by reference, in .kondo/library.md.
//
//   # Library
//   ## Foundations
//   - cor-primaria · color · proposed · site/src/styles/tokens.css:12 — --cor-primaria
//     value: #1a73e8
//     areas: all
//     from: inferred from site/src/styles/tokens.css
//     added: 2026-12-14
//   ## Components
//   - abas · component · active · site/src/components/Abas.astro — Abas
//     use for: visões do mesmo objeto · not for: passos de um fluxo · areas: all
//     shot: refs/library/abas@914e849.png
//     from: lab-modal · said: "pode registrar as abas"
//     card: lab-modal
//     uses: lab-2, lab-3
//     added: 2026-12-14
//
// The id line: id, kind (component | color | space | type | radius | other), state (proposed | active |
// retired | rejected), "avoid → <id>" when another entry is preferred, the path (a foundation adds
// ":<line>") and, after " — ", the name (left out when it equals the id). Continuation lines (2-space
// indent) are "key: value" pairs joined by " · "; "from: … · said: "…"" carries the user's words, and
// "via: board <date>" a board click. A line kondo does not know is kept as it is.
//
// The code is the source: the path is a reference, never a copy. "Gone from code" is computed when the
// file is read (the path does not exist in the checkout), with movedTo when the file seems to have moved.
// A foundation's value and line are read again from its CSS file each time; kondo never runs project code.
// The lock: an active entry needs the user's words (--user-said, or a board click), like the rules.
//
// This module imports core.mjs only; project.mjs imports it (brief, check, pending, the audit).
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
  readItem,
  resolveActor,
  resolveInsideRepo,
  todayIso,
  isInitialized,
  toPosixPath,
  recordActivity,
  baselineRevs,
} from "./core.mjs";
import { imageBudget, REF_IMAGE_MAX } from "./refs.mjs";

export const LIBRARY_SECTIONS = ["Foundations", "Components"];
export const FOUNDATION_KINDS = ["color", "space", "type", "radius", "other"];
const KINDS = ["component", ...FOUNDATION_KINDS];
const FILE_STATES = ["proposed", "active", "retired", "rejected"];
export const LIBRARY_NEW_DAYS = 14;
export const LIBRARY_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const ID_RE = LIBRARY_ID_RE;
const ENTRY_RE = /^[-*]\s+([a-z0-9][a-z0-9-]{0,39})\s+·\s+(.+?)(?:\s+—\s+(.*))?$/;
const AVOID_RE = /^avoid\s*(?:→|->)\s*([a-z0-9][a-z0-9-]{0,39})$/;
const CSS_EXT = new Set([".css", ".scss", ".sass", ".less", ".pcss"]);
const TEXT_MAX = 300;
const KNOWN_KEYS = new Set(["use for", "not for", "areas", "shot", "shot commit", "from", "said", "via", "card", "uses", "added", "by", "reason"]);
// kondo 2.4: keys that take the whole line (their value may hold " · " as a list separator).
export const RULE_FORCES = ["must", "must not", "should", "should not"];
const LINE_KEYS = new Set(["selector", "scope", "variants", "states", "never", "appears", ...RULE_FORCES]);
const SELECTOR_MAX = 120;
const VALUE_MAX = 120;
const VALUE_CLIP = 60;

const oneLine = (text) => String(text ?? "").replace(/\s+/g, " ").trim();
const clip = (text, max = 160) => (String(text).length > max ? `${String(text).slice(0, max - 1)}…` : String(text));
const listField = (v) => String(v || "").split(",").map((s) => s.trim()).filter(Boolean);
// Commands are copied into a shell: single quotes (POSIX '\'' escape), as in project.mjs.
const shq = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;
const SAID_ARG = "--user-said '...'";

export function libraryFile(repo) {
  return path.join(kondoPaths(repo).base, "library.md");
}

const HINT = {
  pt: "Fundamentos (tokens) e componentes, por referência: o código é a fonte. Uma entrada por linha: - <id> · <tipo> · <estado> · <caminho> — <nome>; abaixo, value, use for · not for · areas, shot, from. Só a CLI escreve (kondo library add|edit|tokens|accept|reject|avoid|move|remove|use|shot).",
  en: "Foundations (tokens) and components, by reference: the code is the source. One entry per line: - <id> · <kind> · <state> · <path> — <name>; below it value, use for · not for · areas, shot, from. Only the CLI writes it (kondo library add|edit|tokens|accept|reject|avoid|move|remove|use|shot).",
};

export function libraryTemplate(lang = "en") {
  return `# Library\n\n<!-- ${HINT[lang === "pt" ? "pt" : "en"]} -->\n\n## Foundations\n\n## Components\n`;
}

// --- Reading -------------------------------------------------------------------------------------

// masked[i]: line i is inside an HTML comment or a fenced block; open[i]: one is still open before line i.
function maskLines(lines) {
  const masked = [];
  const open = [];
  let fence = null;
  let comment = false;
  for (const line of lines) {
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
  }
  open.push(Boolean(fence || comment));
  return { masked, open };
}

const isHeading = (line) => /^##\s+/.test(line);
const headingName = (line) => line.trim().replace(/^##\s+/, "").trim();
const isContinuation = (line) => /^(\s{2,}|\t)\S/.test(line);

function parseSaid(raw) {
  const v = String(raw || "").trim();
  if (!v.startsWith('"')) return v;
  try {
    return String(JSON.parse(v));
  } catch {
    return v.slice(1, -1);
  }
}

function parseHead(m, section) {
  const tokens = m[2].split(/\s+·\s+/).map((t) => t.trim()).filter(Boolean);
  const e = {
    id: m[1],
    kind: tokens[0] || "",
    state: "",
    avoid: "",
    path: "",
    line: null,
    name: oneLine(m[3] || "") || m[1],
    col: null,
    fields: {},
    themeValues: {},
    variants: [],
    states: [],
    rules: [],
    never: [],
    appears: [],
    issues: [],
    from: "",
    said: "",
    via: "",
    extra: [],
    section,
  };
  for (const t of tokens.slice(1)) {
    const av = t.match(AVOID_RE);
    if (FILE_STATES.includes(t)) e.state = t;
    else if (av) e.avoid = av[1];
    else e.path = t;
  }
  const lc = e.path.match(/^(.*):(\d+):(\d+)$/);
  const lm = lc || e.path.match(/^(.*):(\d+)$/);
  if (lm && e.kind !== "component") {
    e.path = lm[1];
    e.line = Number(lm[2]);
    if (lc) e.col = Number(lc[3]);
  }
  // No state written (a hand line, as the spec's example): it reads as active, and waits in pending
  // until the user's words are on it.
  if (!e.state) e.state = "active";
  return e;
}

function parseContinuation(e, line) {
  const t = line.trim();
  const fs1 = t.match(/^from:\s*(.*?)(?:\s+·\s+said:\s*(".*"|\S.*))?$/i);
  if (fs1) {
    e.from = fs1[1].trim();
    if (fs1[2]) e.said = parseSaid(fs1[2]);
    return;
  }
  const said = t.match(/^said:\s*(.*)$/i);
  if (said) {
    e.said = parseSaid(said[1]);
    return;
  }
  // kondo 2.4: a theme's value ("value dark: #000") and the whole-line keys.
  const dv = t.match(/^value:\s*(.*)$/i);
  if (dv) {
    e.fields.value = dv[1].trim();
    return;
  }
  const tv = t.match(/^value\s+([a-z0-9][a-z0-9-]*):\s*(.*)$/i);
  if (tv) {
    e.themeValues[tv[1].toLowerCase()] = tv[2].trim();
    return;
  }
  const lk = t.match(/^([a-z][a-z ]*?):\s*(.*)$/i);
  if (lk && LINE_KEYS.has(lk[1].toLowerCase())) {
    parseLineKey(e, lk[1].toLowerCase(), lk[2].trim());
    return;
  }
  const parts = t.split(/\s+·\s+/);
  const pairs = parts.map((p) => p.match(/^([a-z][a-z ]*?):\s*(.*)$/i));
  if (pairs.some((p) => !p || !KNOWN_KEYS.has(p[1].toLowerCase()))) {
    e.extra.push(line);
    return;
  }
  for (const [, k, v] of pairs) {
    const key = k.toLowerCase();
    if (key === "via") e.via = v.trim();
    else e.fields[key] = v.trim();
  }
}

// "name=value" pairs joined by " · " (variants: name=selector; states: name=trigger). Problems go to e.issues.
function parsePairs(e, key, raw) {
  const out = [];
  for (const part of raw.split(/\s+·\s+/).map((x) => x.trim()).filter(Boolean)) {
    const eq = part.indexOf("=");
    const name = eq > 0 ? part.slice(0, eq).trim() : "";
    const value = eq > 0 ? part.slice(eq + 1).trim() : "";
    if (!name || !value) {
      e.issues.push(`${e.id}: ${key} "${clip(part, 40)}" is not "name=${key === "states" ? "trigger" : "selector"}"`);
      continue;
    }
    if (value.length > SELECTOR_MAX) e.issues.push(`${e.id}: ${key} "${name}" has ${value.length} characters (limit ${SELECTOR_MAX})`);
    if (out.some((x) => x.name.toLowerCase() === name.toLowerCase())) e.issues.push(`${e.id}: ${key} name "${name}" is used twice`);
    out.push(key === "states" ? { name, trigger: value } : { name, selector: value });
  }
  return out;
}

function parseLineKey(e, key, value) {
  if (key === "selector" || key === "scope") e.fields[key] = value;
  else if (key === "variants") e.variants.push(...parsePairs(e, key, value));
  else if (key === "states") e.states.push(...parsePairs(e, key, value));
  else if (key === "never") e.never.push(...value.split(/\s+·\s+/).map((x) => x.trim()).filter(Boolean));
  else if (key === "appears") e.appears.push(...value.split(/\s+·\s+/).map((x) => x.trim()).filter(Boolean));
  else if (value) e.rules.push({ force: key, text: value });
}

// The file, parsed: { exists, text, entries, malformed }. Missing file: empty.
export function readLibrary(repo) {
  const file = libraryFile(repo);
  const exists = fs.existsSync(file);
  const text = exists ? fs.readFileSync(file, "utf8") : "";
  return { exists, ...parseLibraryText(text) };
}

// The text of a library.md, parsed: { text, entries, malformed } (also used on git baselines).
export function parseLibraryText(text) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const { masked } = maskLines(lines);
  const entries = [];
  const malformed = [];
  let section = "";
  let cur = null;
  lines.forEach((line, i) => {
    if (masked[i]) return;
    if (isHeading(line)) {
      section = headingName(line);
      cur = null;
      return;
    }
    if (!LIBRARY_SECTIONS.some((s) => s.toLowerCase() === section.toLowerCase())) return;
    const m = line.match(ENTRY_RE);
    if (m) {
      cur = parseHead(m, section);
      if (!KINDS.includes(cur.kind) || !cur.path) {
        malformed.push(`.kondo/library.md: "${clip(line.trim(), 60)}" is not "- <id> · <kind> · <state> · <path> — <name>" (kind: ${KINDS.join(", ")})`);
        cur = null;
        return;
      }
      entries.push(cur);
      return;
    }
    if (cur && isContinuation(line)) {
      parseContinuation(cur, line);
      return;
    }
    if (/^[-*]\s/.test(line)) malformed.push(`.kondo/library.md: "${clip(line.trim(), 60)}" is not "- <id> · <kind> · <state> · <path> — <name>"`);
    if (line.trim()) cur = null;
  });
  for (const e of entries) for (const issue of e.issues) malformed.push(`.kondo/library.md: ${issue}`);
  const seen = new Set();
  for (const e of entries) {
    if (seen.has(e.id)) malformed.push(`.kondo/library.md: id ${e.id} is used twice; give one of them a new id`);
    seen.add(e.id);
  }
  return { text, entries, malformed };
}

const hasUserWord = (e) => Boolean(e.said) || /^board\b/i.test(e.via);
const isFoundation = (e) => e.kind !== "component";
const viaOf = (e) => (/^board\b/i.test(e.via) ? "board" : e.said ? "chat" : "");
const confirmed = (e) => e.state === "active" && hasUserWord(e);
const awaitsUser = (e) => e.state === "proposed" || (e.state === "active" && !hasUserWord(e));

// --- Tokens from a CSS file ------------------------------------------------------------------------

const COLOR_VALUE = /^(#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(.*\)|transparent|currentcolor|white|black)$/i;

// The kind of a token: by name first (radius, shadows and timings), then by value and name.
export function tokenKind(name, value) {
  const n = String(name).toLowerCase().replace(/^(--|\$|@)/, "");
  const v = String(value).trim();
  // kondo 2.4: an image (url(data:…) above all) is never drawn as a swatch.
  if (/(^|[^a-z-])url\s*\(/i.test(v)) return "other";
  if (/radius|raio|rounded|arredond|corner|canto/.test(n)) return "radius";
  // Short radius names (--r, --r-sm, --r2, --rad, --round-lg) only when the value is a length or a list of them.
  if (/^(r|rad|round)(-[a-z0-9-]*|\d+)?$/.test(n) && /^(-?[\d.]+(px|rem|em|%)?)(\s+-?[\d.]+(px|rem|em|%)?){0,3}$/.test(v)) return "radius";
  if (/shadow|sombra|elevation|z-?index|duration|ease|easing|transition|opacity|breakpoint|blur/.test(n)) return "other";
  if (COLOR_VALUE.test(v)) return "color";
  if (/colou?r|(^|-)cor(-|$)|(^|-)bg(-|$)|background|fundo|(^|-)fg(-|$)|accent|brand|primary|secondary|surface|(^|-)ink(-|$)/.test(n)) return "color";
  if (/font|fonte|family|(^|-)text(-|$)|texto|(^|-)type(-|$)|tipo|leading|line-height|letter|tracking|weight|peso/.test(n) || /\b(serif|sans-serif|monospace)\b/.test(v)) return "type";
  if (/space|spacing|espaco|espaço|gap|margin|padding|inset|gutter|(^|-)size(-|$)|(^|-)s-?\d/.test(n)) return "space";
  if (/^-?[\d.]+(px|rem|em)$/.test(v)) return "space";
  return "other";
}

// Custom properties (--x) of a CSS file, plus $x (Sass) and @x (Less) variables in those files.
// Scans declarations respecting quoted strings (with escapes), comments (/* ... */ and // in Sass/Less),
// and balanced parentheses/brackets (url(...), calc(...), rgb(...)). First definition of a name wins.
// Returns [{ name, value, line, kind }].
export function parseTokens(text, file = "") {
  const seen = new Set();
  const out = [];
  for (const d of parseTokenDecls(text, file)) {
    if (seen.has(d.name)) continue;
    seen.add(d.name);
    out.push({ name: d.name, value: d.value, line: d.line, kind: tokenKind(d.name, d.value) });
  }
  return out;
}

// kondo 2.4: every declaration, in order, with its column and the preludes of the blocks around it
// (outer first: "@media (prefers-color-scheme: dark)", ":root"). Returns [{ name, value, line, col, blocks }].
export function parseTokenDecls(text, file = "") {
  const src = String(text || "");
  const ext = path.extname(file).toLowerCase();
  const allowLineComments = ext === ".scss" || ext === ".sass" || ext === ".less";
  const allowDollar = ext === ".scss" || ext === ".sass";
  const allowAt = ext === ".less";
  const n = src.length;
  const out = [];
  const blocks = [];
  let preludeStart = 0;
  let i = 0;
  let line = 1;
  let atDeclStart = true;
  const cleanPrelude = (raw) => oneLine(raw.replace(/\/\*[\s\S]*?\*\//g, " ").replace(allowLineComments ? /(^|\s)\/\/[^\n]*/g : /$^/, " "));

  const isIdent = (c) => (c >= "a" && c <= "z") || (c >= "A" && c <= "Z") || (c >= "0" && c <= "9") || c === "_" || c === "-";
  const isWs = (c) => c === " " || c === "\t" || c === "\n" || c === "\r" || c === "\f";

  const skipQuoted = (quote) => {
    const start = i;
    i += 1;
    while (i < n) {
      const ch = src[i];
      if (ch === "\\") {
        if (i + 1 < n && src[i + 1] === "\n") line += 1;
        i += 2;
        continue;
      }
      if (ch === "\n") line += 1;
      i += 1;
      if (ch === quote) break;
    }
    return src.slice(start, i);
  };

  const skipBlockComment = () => {
    i += 2;
    while (i < n) {
      if (src[i] === "\n") line += 1;
      if (src[i] === "*" && src[i + 1] === "/") {
        i += 2;
        return;
      }
      i += 1;
    }
  };

  const skipLineComment = () => {
    i += 2;
    while (i < n && src[i] !== "\n") i += 1;
  };

  const skipWsAndComments = () => {
    while (i < n) {
      const ch = src[i];
      if (isWs(ch)) {
        if (ch === "\n") line += 1;
        i += 1;
      } else if (ch === "/" && src[i + 1] === "*") {
        skipBlockComment();
      } else if (allowLineComments && ch === "/" && src[i + 1] === "/") {
        skipLineComment();
      } else {
        break;
      }
    }
  };

  const isVarStart = () => {
    if (src[i] === "-" && src[i + 1] === "-" && i + 2 < n && isIdent(src[i + 2])) return 2;
    if (allowDollar && src[i] === "$" && i + 1 < n && isIdent(src[i + 1])) return 1;
    if (allowAt && src[i] === "@" && i + 1 < n && isIdent(src[i + 1])) return 1;
    return 0;
  };

  while (i < n) {
    skipWsAndComments();
    if (i >= n) break;
    const ch = src[i];
    if (ch === "{" || ch === "}" || ch === ";") {
      if (ch === "{") blocks.push(cleanPrelude(src.slice(preludeStart, i)));
      else if (ch === "}") blocks.pop();
      atDeclStart = true;
      i += 1;
      preludeStart = i;
      continue;
    }
    const prefixLen = atDeclStart ? isVarStart() : 0;
    if (prefixLen > 0) {
      const nameStart = i;
      const col = nameStart - src.lastIndexOf("\n", nameStart - 1);
      const nameLine = line;
      i += prefixLen;
      while (i < n && isIdent(src[i])) i += 1;
      const name = src.slice(nameStart, i);
      skipWsAndComments();
      if (i < n && src[i] === ":") {
        i += 1;
        let val = "";
        let parenDepth = 0;
        let bracketDepth = 0;
        let urlDepth = 0;
        while (i < n) {
          const c = src[i];
          if (c === '"' || c === "'") {
            val += skipQuoted(c);
            continue;
          }
          if (c === "/" && src[i + 1] === "*") {
            skipBlockComment();
            val += " ";
            continue;
          }
          if (allowLineComments && c === "/" && src[i + 1] === "/" && urlDepth === 0) {
            skipLineComment();
            val += " ";
            continue;
          }
          if (c === "(") {
            parenDepth += 1;
            if (urlDepth === 0 && /(?:^|[^A-Za-z0-9_-])url\s*$/i.test(val)) urlDepth = parenDepth;
            val += c;
            i += 1;
            continue;
          }
          if (c === ")") {
            if (urlDepth > 0 && parenDepth === urlDepth) urlDepth = 0;
            if (parenDepth > 0) parenDepth -= 1;
            val += c;
            i += 1;
            continue;
          }
          if (c === "[") {
            bracketDepth += 1;
            val += c;
            i += 1;
            continue;
          }
          if (c === "]") {
            if (bracketDepth > 0) bracketDepth -= 1;
            val += c;
            i += 1;
            continue;
          }
          if ((c === ";" || c === "}") && parenDepth === 0 && bracketDepth === 0) {
            if (c === ";") i += 1;
            break;
          }
          if (c === "\n") line += 1;
          val += c;
          i += 1;
        }
        const value = oneLine(val).replace(/\s*!(default|global|important)\s*$/i, "");
        if (value) out.push({ name, value, line: nameLine, col, blocks: blocks.slice() });
        atDeclStart = true;
        preludeStart = i;
        continue;
      }
      atDeclStart = false;
      continue;
    }
    if (ch === '"' || ch === "'") {
      skipQuoted(ch);
      atDeclStart = false;
      continue;
    }
    if (ch === "(") {
      let depth = 1;
      i += 1;
      while (i < n && depth > 0) {
        const c = src[i];
        if (c === '"' || c === "'") {
          skipQuoted(c);
          continue;
        }
        if (c === "/" && src[i + 1] === "*") {
          skipBlockComment();
          continue;
        }
        if (c === "(") depth += 1;
        else if (c === ")") depth -= 1;
        else if (c === "\n") line += 1;
        i += 1;
      }
      atDeclStart = false;
      continue;
    }
    if (ch === "\n") line += 1;
    atDeclStart = false;
    i += 1;
  }
  return out;
}

// --- Token scope (kondo 2.4) ------------------------------------------------------------------------
// A token is declared in :root or html, in a theme selector ([data-theme…], :root[data-theme…]), in :root
// inside @media (prefers-color-scheme: …), or in a scope the user named (--scope ".t-palco"). Anything
// else is a component's local variable. Sass/Less variables outside any rule are global, so tokens too.

const normSel = (s) => oneLine(s).replace(/\s*,\s*/g, ", ");
const themeKey = (raw) => String(raw || "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "theme";

function splitSelectorList(sel) {
  const out = [];
  let depth = 0;
  let cur = "";
  for (const c of sel) {
    if (c === "(" || c === "[") depth += 1;
    else if ((c === ")" || c === "]") && depth > 0) depth -= 1;
    if (c === "," && depth === 0) {
      out.push(cur.trim());
      cur = "";
    } else cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function classifySelector(part, scopes) {
  const s = oneLine(part);
  if (/^(:root|html)$/i.test(s)) return { theme: "default", scope: "" };
  const m = s.match(/^(?::root|html)?\[\s*data-theme\s*(?:[~|^$*]?=\s*(["']?)([^"'\]]*)\1\s*(?:[is]\s*)?)?\]$/i);
  if (m) return { theme: themeKey(m[2]), scope: "" };
  const sc = scopes.find((x) => normSel(x) === normSel(s));
  if (sc) return { theme: "default", scope: normSel(sc) };
  return null;
}

// At-rules a token rule may sit in; any other (@font-face, @keyframes, @property, @page …) is not global.
const TRANSPARENT_AT = /^@(media|supports|layer|container)\b/i;

// { theme, themes, scope } when the declaration is in token scope; null for a local variable.
// The rule (2.4): a selector list is in scope when ANY member is a token selector (:root, html, a theme
// selector, or a scope the user named); every theme of the recognized members is recorded. Without a
// selector, only top-level Sass/Less variables are global.
export function tokenScopeOf(blocks, scopes = [], name = "") {
  const ats = blocks.filter((b) => b.startsWith("@"));
  const sels = blocks.filter((b) => !b.startsWith("@"));
  if (!sels.length) return blocks.length === 0 && /^[$@]/.test(name) ? { theme: "default", themes: ["default"], scope: "" } : null;
  if (sels.length !== 1 || ats.some((b) => !TRANSPARENT_AT.test(b))) return null;
  const media = ats.map((b) => b.match(/prefers-color-scheme\s*:\s*([a-z-]+)/i)?.[1]).find(Boolean);
  const parts = splitSelectorList(sels[0]).map((p) => classifySelector(p, scopes)).filter(Boolean);
  if (!parts.length) return null;
  const themes = [...new Set(parts.map((p) => (p.theme === "default" && media ? themeKey(media) : p.theme)))];
  themes.sort((x, y) => (x === "default" ? -1 : y === "default" ? 1 : 0));
  return { theme: themes[0], themes, scope: parts.find((p) => p.scope)?.scope || "" };
}

// The tokens of a CSS text, by scope: { tokens: [{ name, kind, value, values, line, col, scope }], local,
// localNames, names }. One token per name: values per theme ("default" first); the position is the default
// declaration's (col only when another declaration shares the line, as in minified CSS).
export function scopedTokens(text, file = "", scopes = []) {
  const decls = parseTokenDecls(text, file);
  const perLine = new Map();
  for (const d of decls) perLine.set(d.line, (perLine.get(d.line) || 0) + 1);
  const byName = new Map();
  const names = new Map();
  for (const d of decls) {
    if (!names.has(d.name)) names.set(d.name, d);
    const sc = tokenScopeOf(d.blocks, scopes, d.name);
    if (!sc) continue;
    if (!byName.has(d.name)) byName.set(d.name, { name: d.name, values: {}, first: d, at: null, scope: sc.scope });
    const t = byName.get(d.name);
    for (const theme of sc.themes) if (!(theme in t.values)) t.values[theme] = d.value;
    if (sc.themes.includes("default") && !t.at) t.at = d;
    if (sc.scope && !t.scope) t.scope = sc.scope;
  }
  const tokens = [...byName.values()].map((t) => {
    const at = t.at || t.first;
    const values = { default: t.values.default ?? Object.values(t.values)[0], ...t.values };
    return {
      name: t.name,
      kind: tokenKind(t.name, values.default),
      value: values.default,
      values,
      line: at.line,
      col: perLine.get(at.line) > 1 ? at.col : null,
      scope: t.scope,
    };
  });
  const localNames = [...names.keys()].filter((n) => !byName.has(n));
  return { tokens, local: localNames.length, localNames, names };
}

const fmtBytes = (n) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

// A value as it is shown: above 120 characters, the first 60 and the size. { text, clipped, bytes }.
export function clipValue(value) {
  const v = String(value ?? "");
  const bytes = Buffer.byteLength(v);
  if (v.length <= VALUE_MAX) return { text: v, clipped: false, bytes };
  return { text: `${v.slice(0, VALUE_CLIP)}… (${fmtBytes(bytes)})`, clipped: true, bytes };
}

// --- Safe file reading inside the repository ---------------------------------------------------------

const MAX_REPO_FILE_BYTES = 2 * 1024 * 1024;

function realOrNull(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
}

function inside(child, parent) {
  return child === parent || child.startsWith(parent + path.sep);
}

// True only when rel resolves (following symlinks) to a regular file strictly inside the repository.
function isRegularRepoFile(repo, rel) {
  if (typeof rel !== "string" || !rel || rel.includes("\0")) return false;
  const root = kondoPaths(repo).repo;
  const repoReal = realOrNull(root);
  const real = realOrNull(path.join(root, rel));
  if (!repoReal || !real || !inside(real, repoReal) || real === repoReal) return false;
  try {
    return fs.statSync(real).isFile();
  } catch {
    return false;
  }
}

// Reads a regular file strictly inside the repository without blocking on FIFOs/devices. Returns Buffer or null.
function readRepoFile(repo, rel, { maxBytes = MAX_REPO_FILE_BYTES } = {}) {
  if (typeof rel !== "string" || !rel || rel.includes("\0")) return null;
  const root = kondoPaths(repo).repo;
  const repoReal = realOrNull(root);
  const real = realOrNull(path.join(root, rel));
  if (!repoReal || !real || !inside(real, repoReal) || real === repoReal) return null;
  let fd;
  try {
    fd = fs.openSync(real, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0));
    const st = fs.fstatSync(fd);
    if (!st.isFile() || st.size > maxBytes) return null;
    const buf = Buffer.alloc(st.size);
    let off = 0;
    while (off < st.size) {
      const n = fs.readSync(fd, buf, off, st.size - off, off);
      if (n <= 0) break;
      off += n;
    }
    return off === st.size ? buf : null;
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

function gitBlobSha(buf) {
  return crypto.createHash("sha1").update(`blob ${buf.length}\0`).update(buf).digest("hex");
}

// --- Gone from code, and where it went ----------------------------------------------------------------

function git(repo, args) {
  try {
    return execFileSync("git", args, { cwd: kondoPaths(repo).repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 64 * 1024 * 1024 });
  } catch {
    return null;
  }
}

// Lazy, per read: the repository's files (tracked and untracked, not ignored), git renames, and blob hashes.
function checkoutContext(repo) {
  const root = kondoPaths(repo).repo;
  let files = null;
  let renames = null;
  const origBlobs = new Map();
  const fileBlobs = new Map();
  const fileSize = (rel) => {
    const repoReal = realOrNull(root);
    const real = realOrNull(path.join(root, rel));
    if (!repoReal || !real || !inside(real, repoReal) || real === repoReal) return -1;
    try {
      const st = fs.statSync(real);
      return st.isFile() ? st.size : -1;
    } catch {
      return -1;
    }
  };
  return {
    exists: (rel) => isRegularRepoFile(repo, rel),
    sizeOf: fileSize,
    blobOf(rel) {
      if (!fileBlobs.has(rel)) {
        const buf = readRepoFile(repo, rel);
        fileBlobs.set(rel, buf ? gitBlobSha(buf) : null);
      }
      return fileBlobs.get(rel);
    },
    origBlob(rel) {
      if (origBlobs.has(rel)) return origBlobs.get(rel);
      let sha = String(git(repo, ["rev-parse", "--verify", "--quiet", `HEAD:./${rel}`]) || "").trim();
      if (!sha) sha = String(git(repo, ["rev-parse", "--verify", "--quiet", `:./${rel}`]) || "").trim();
      if (!sha) {
        const del = String(git(repo, ["log", "-n", "1", "--diff-filter=D", "--pretty=format:%H", "--", rel]) || "").trim();
        if (del) sha = String(git(repo, ["rev-parse", "--verify", "--quiet", `${del}^:./${rel}`]) || "").trim();
      }
      let info = null;
      if (/^[0-9a-f]{40,64}$/.test(sha)) {
        const sz = Number(String(git(repo, ["cat-file", "-s", sha]) || "").trim());
        if (Number.isFinite(sz) && sz > 0) info = { sha, size: sz };
      }
      origBlobs.set(rel, info);
      return info;
    },
    files() {
      if (files) return files;
      const out = git(repo, ["ls-files", "--cached", "--others", "--exclude-standard"]);
      files = out === null ? [] : [...new Set(out.split("\n").filter(Boolean))].filter((f) => !f.startsWith(".kondo/"));
      return files;
    },
    renames() {
      if (renames) return renames;
      renames = new Map();
      const add = (out) => {
        for (const line of String(out || "").split("\n")) {
          const parts = line.split("\t");
          if (/^R\d*$/.test(parts[0]) && parts.length === 3 && !renames.has(parts[1])) renames.set(parts[1], parts[2]);
        }
      };
      // Staged renames first (the newest), then the history, newest first.
      add(git(repo, ["diff", "--cached", "-M", "--name-status", "--diff-filter=R"]));
      add(git(repo, ["log", "-M", "--diff-filter=R", "--name-status", "--pretty=format:", "-n", "500"]));
      return renames;
    },
  };
}

// True when newRel is a verified move of oldRel: git recorded the rename, or newRel has identical content
// (same git blob hash) as oldRel had in git.
function hasMoveProof(ctx, oldRel, newRel) {
  let cur = oldRel;
  for (let hop = 0; hop < 10; hop += 1) {
    const next = ctx.renames().get(cur);
    if (!next) break;
    if (next === newRel && ctx.exists(next)) return true;
    cur = next;
  }
  const orig = ctx.origBlob(oldRel);
  if (orig && ctx.sizeOf(newRel) === orig.size && ctx.blobOf(newRel) === orig.sha) return true;
  return false;
}

// Where a missing file went:
//   - movedTo: only when proved by a git rename (followed to an existing path) or a unique file with
//     identical content hash to the original blob in git.
//   - possibleMatch: files that merely share the filename (or multiple identical-content candidates);
//     never auto-suggested as movedTo and gets no Move button.
function findMoved(ctx, rel) {
  let cur = rel;
  for (let hop = 0; hop < 10; hop += 1) {
    const next = ctx.renames().get(cur);
    if (!next) break;
    if (ctx.exists(next)) return { movedTo: next, possibleMatch: "" };
    cur = next;
  }
  const orig = ctx.origBlob(rel);
  if (orig) {
    const sameContent = ctx.files()
      .filter((f) => f !== rel && ctx.sizeOf(f) === orig.size && ctx.blobOf(f) === orig.sha);
    if (sameContent.length === 1) return { movedTo: sameContent[0], possibleMatch: "" };
    if (sameContent.length > 1) return { movedTo: "", possibleMatch: sameContent };
  }
  const base = path.posix.basename(rel);
  const dirs = rel.split("/").slice(0, -1);
  const scored = ctx.files()
    .filter((f) => f !== rel && path.posix.basename(f) === base && ctx.exists(f))
    .map((f) => {
      const parts = f.split("/").slice(0, -1);
      let common = 0;
      while (common < Math.min(parts.length, dirs.length) && parts[common] === dirs[common]) common += 1;
      return { f, score: common };
    })
    .sort((a, b) => b.score - a.score || a.f.length - b.f.length)
    .map((x) => x.f);
  if (!scored.length) return { movedTo: "", possibleMatch: "" };
  return { movedTo: "", possibleMatch: scored.length === 1 ? scored[0] : scored };
}

// --- The view (the board's DATA.library; contract in .kondo/refs/kondo-2.0-project.md, section 11.2) ------

function daysSince(date, now) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ""))) return null;
  const then = new Date(`${date}T00:00:00`);
  const today = new Date(`${todayIso(now)}T00:00:00`);
  return Math.round((today - then) / 86400000);
}

// kondo 2.4: is a selector in a file's text? A class (".btn") must be followed by a character that cannot
// be part of a CSS identifier; any other selector is looked up as literal text. kondo does not parse CSS.
const escapeRe = (t) => String(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const CLASS_SEL = /^\.[A-Za-z_\u00A0-\uFFFF-][\w\u00A0-\uFFFF-]*$/;
export function selectorInText(text, selector) {
  const sel = String(selector || "");
  if (!sel) return true;
  if (CLASS_SEL.test(sel)) return new RegExp(`${escapeRe(sel)}(?![\\w\\u00A0-\\uFFFF\\\\-])`).test(String(text));
  return String(text).includes(sel);
}

// kondo 2.4: a small CSS scanner that respects comments and strings (kondo never interprets CSS beyond
// this). clean: the text with comments blanked; blank: also the inside of strings blanked (same length, so
// indexes match). rules: every block, nested ones included, with its prelude, the preludes around it (ctx:
// @media, @layer, a parent rule) and its body.
export function cssRules(text) {
  const src = String(text || "");
  const n = src.length;
  let clean = "";
  let blank = "";
  let i = 0;
  while (i < n) {
    const c = src[i];
    if (c === "/" && src[i + 1] === "*") {
      let end = src.indexOf("*/", i + 2);
      end = end < 0 ? n : end + 2;
      const seg = src.slice(i, end).replace(/[^\n]/g, " ");
      clean += seg;
      blank += seg;
      i = end;
      continue;
    }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== "\n") j += src[j] === "\\" ? 2 : 1;
      j = Math.min(j + 1, n);
      const seg = src.slice(i, j);
      clean += seg;
      blank += seg.length > 1 ? `${c}${seg.slice(1, -1).replace(/[^\n]/g, " ")}${seg.slice(-1)}` : seg;
      i = j;
      continue;
    }
    clean += c;
    blank += c;
    i += 1;
  }
  const rules = [];
  const stack = [];
  let start = 0;
  for (let k = 0; k < blank.length; k += 1) {
    const c = blank[k];
    if (c === ";") start = k + 1;
    else if (c === "{") {
      stack.push({ prelude: oneLine(clean.slice(start, k)), bodyStart: k + 1, ctx: stack.map((x) => x.prelude) });
      start = k + 1;
    } else if (c === "}") {
      const b = stack.pop();
      if (b) rules.push({ ctx: b.ctx, prelude: b.prelude, body: clean.slice(b.bodyStart, k), bodyBlank: blank.slice(b.bodyStart, k) });
      start = k + 1;
    }
  }
  return { clean, blank, rules };
}

// The rules whose selector list has a member that holds the selector (with the class boundary of
// selectorInText); startsWith: the member must start with it (show's "blocks that start with the selector").
function rulesOf(parsed, selector, { startsWith = false } = {}) {
  return parsed.rules.filter((r) => !r.prelude.startsWith("@") && splitSelectorList(r.prelude).some((m) => (startsWith
    ? m.startsWith(selector) && selectorInText(m.slice(0, selector.length + 1), selector)
    : selectorInText(m, selector))));
}

// kondo 2.4: the screenshot is older than the component when the component changed between the screenshot's
// commit and HEAD. Without a selector, any change to the file. With one, a change to the sequence of rules
// that hold the selector (prelude, declarations and the @media/@layer context), so changing another
// component of the same file (even on the same minified line) does not count. Only screenshots taken with
// 2.4 or later (the "shot commit:" line kondo writes) are checked; a 2.3 screenshot gives no new warning.
// A commit missing from the history (shallow clone, copied ledger): { stale: false, missing: true }.
function shotState(repo, e, cache) {
  const sha = String(e.fields["shot commit"] || "");
  if (!sha || !e.fields.shot) return { stale: false, missing: false };
  const key = `${sha}\n${e.path}\n${e.fields.selector || ""}`;
  if (cache.has(key)) return cache.get(key);
  const read = (rev) => {
    const k = `rev\n${rev}\n${e.path}`;
    if (!cache.has(k)) cache.set(k, git(repo, ["show", `${rev}:./${e.path}`]));
    return cache.get(k);
  };
  let res = { stale: false, missing: false };
  const commit = String(git(repo, ["rev-parse", "--verify", "--quiet", `${sha}^{commit}`]) || "").trim();
  if (!commit) res = { stale: false, missing: true };
  else {
    const before = read(commit);
    const after = read("HEAD");
    const sel = e.fields.selector || "";
    if (before === null || after === null) res.stale = before !== after;
    else if (!sel) res.stale = before !== after;
    else {
      const sig = (text) => {
        const k = `sig\n${text.length}\n${crypto.createHash("sha1").update(text).digest("hex")}\n${sel}`;
        if (!cache.has(k)) cache.set(k, JSON.stringify(rulesOf(cssRules(text), sel).map((r) => [r.ctx.join(" > "), r.prelude, oneLine(r.body)])));
        return cache.get(k);
      };
      res.stale = sig(before) !== sig(after);
    }
  }
  cache.set(key, res);
  return res;
}

// Every entry with what is computed on read: gone (and why: "file" or "selector"), movedTo, possibleMatch,
// isNew, the screenshot's age, and a foundation's live value(s) and position (2.4: read by scope).
// One read of the Library per board payload (2.4.3): the board builds a brief for every card, and each brief
// read the whole Library again, with a git show per screenshot. Inside withLibraryMemo the read is shared
// (each caller gets its own copy); outside it, every call reads fresh.
let ENTRIES_MEMO = null;
export function withLibraryMemo(fn) {
  if (ENTRIES_MEMO) return fn();
  ENTRIES_MEMO = new Map();
  try {
    return fn();
  } finally {
    ENTRIES_MEMO = null;
  }
}

export function libraryEntries(repo, { now = new Date() } = {}) {
  if (!ENTRIES_MEMO) return readLibraryEntries(repo, { now });
  const day = now instanceof Date && !Number.isNaN(now.getTime()) ? now.toISOString().slice(0, 10) : String(now);
  const key = `${path.resolve(repo)}\n${day}`;
  if (!ENTRIES_MEMO.has(key)) ENTRIES_MEMO.set(key, readLibraryEntries(repo, { now }));
  return structuredClone(ENTRIES_MEMO.get(key));
}

function readLibraryEntries(repo, { now = new Date() } = {}) {
  const lib = readLibrary(repo);
  const ctx = checkoutContext(repo);
  const textCache = new Map();
  const textOf = (rel) => {
    if (!textCache.has(rel)) {
      const buf = readRepoFile(repo, rel);
      textCache.set(rel, buf ? buf.toString("utf8") : null);
    }
    return textCache.get(rel);
  };
  const scopedCache = new Map();
  const scopedOf = (rel, scope) => {
    const key = `${rel}\n${scope}`;
    if (!scopedCache.has(key)) {
      const text = textOf(rel);
      scopedCache.set(key, text === null ? null : scopedTokens(text, rel, scope ? [scope] : []));
    }
    return scopedCache.get(key);
  };
  const shots = new Map();
  const entries = lib.entries.map((e) => {
    const live = !["retired", "rejected"].includes(e.state);
    const fileMissing = live && !ctx.exists(e.path);
    let gone = fileMissing;
    let goneReason = fileMissing ? "file" : "";
    let tokenMissing = false;
    let outOfScope = false;
    let value = e.fields.value || "";
    let values = { default: value, ...e.themeValues };
    let line = e.line;
    let col = e.col;
    if (isFoundation(e) && live) {
      if (fileMissing) {
        value = "";
        values = { default: "" };
        line = null;
        col = null;
      } else {
        const st = scopedOf(e.path, e.fields.scope || "");
        const tok = st?.tokens.find((t) => t.name === e.name);
        const any = st?.names.get(e.name);
        if (tok) {
          value = tok.value;
          values = tok.values;
          line = tok.line;
          col = tok.col;
        } else if (any) {
          // A 2.3 entry for what is now a local variable: still read (no new warning), flagged for pending.
          outOfScope = true;
          value = any.value;
          values = { default: any.value };
          line = any.line;
          col = null;
        } else {
          gone = true;
          tokenMissing = true;
          value = "";
          values = { default: "" };
          line = null;
          col = null;
        }
      }
    }
    if (!isFoundation(e) && live && !fileMissing && e.fields.selector) {
      const text = textOf(e.path);
      if (text !== null && !selectorInText(text, e.fields.selector)) {
        gone = true;
        goneReason = "selector";
      }
    }
    const shot = !isFoundation(e) && live && !fileMissing ? shotState(repo, e, shots) : { stale: false, missing: false };
    const moved = fileMissing ? findMoved(ctx, e.path) : { movedTo: "", possibleMatch: "" };
    return {
      ...e,
      line,
      col,
      gone,
      goneReason,
      tokenMissing,
      outOfScope,
      shotStale: shot.stale,
      shotCommitMissing: shot.missing,
      movedTo: moved.movedTo,
      possibleMatch: moved.possibleMatch,
      isNew: (daysSince(e.fields.added, now) ?? Infinity) <= LIBRARY_NEW_DAYS,
      value,
      values,
    };
  });
  return { ...lib, entries };
}

const areasOf = (e) => (listField(e.fields.areas).length ? listField(e.fields.areas) : ["all"]);
const shotSha = (shot) => String(shot || "").match(/@([0-9a-f]{7,40})\.png$/i)?.[1] || "";

const API = (id, body) => ({ method: "POST", path: `/api/library/${id}`, body });

// What of the Library waits for the user: proposals (and active lines without the user's words), and
// entries gone from code. Same format as project.pending.
export function libraryPending(repo, { lib = libraryEntries(repo) } = {}) {
  const out = [];
  // Foundations wait as one item per CSS file (a stylesheet can hold dozens of tokens): Accept all / Reject
  // all. The single-id commands keep working.
  const byFile = new Map();
  for (const e of lib.entries) {
    if (e.gone || !isFoundation(e) || !awaitsUser(e)) continue;
    if (!byFile.has(e.path)) byFile.set(e.path, []);
    byFile.get(e.path).push(e);
  }
  for (const [file, list] of byFile) {
    const first = list[0].id;
    const ids = list.map((e) => e.id);
    const kinds = FOUNDATION_KINDS.map((k) => [k, list.filter((e) => e.kind === k).length]).filter(([, n]) => n).map(([k, n]) => `${n} ${k}`);
    const names = list.slice(0, 4).map((e) => e.name).join(", ");
    out.push({
      kind: "foundation",
      id: first,
      text: `${list.length} token${list.length === 1 ? "" : "s"} from ${file}`,
      src: `${kinds.join(" · ")} · ${names}${list.length > 4 ? `, +${list.length - 4} more` : ""} · ${list.some((e) => e.state === "active") ? "some active without the user's words" : "proposed by the agent"}`,
      actions: [
        { label: "Accept all", cmd: `kondo library accept --file ${shq(file)} ${SAID_ARG}`, api: API(first, { action: "accept-all", file, ids, fingerprints: list.map(entryFingerprint) }) },
        { label: "Reject all", cmd: `kondo library reject --file ${shq(file)} ${SAID_ARG}`, api: API(first, { action: "reject-all", file, ids, fingerprints: list.map(entryFingerprint) }) },
      ],
    });
  }
  for (const e of lib.entries) {
    if (e.gone) {
      const actions = [];
      if (e.movedTo) actions.push({ label: `Move to ${e.movedTo}`, cmd: `kondo library move ${e.id} --path ${shq(e.movedTo)}`, api: API(e.id, { action: "move", path: e.movedTo }) });
      actions.push({ label: "Remove", cmd: `kondo library remove ${e.id} ${SAID_ARG}`, api: API(e.id, { action: "remove" }) });
      const text = e.tokenMissing
        ? `${e.name}: not defined in ${e.path} any more`
        : e.goneReason === "selector"
          ? `${e.name}: ${e.fields.selector} is not in ${e.path} any more`
          : `${e.name}: ${e.path} is not in the code any more${e.movedTo ? `; it seems to have moved to ${e.movedTo}` : ""}`;
      out.push({
        kind: "gone",
        id: e.id,
        text,
        src: `${isFoundation(e) ? `foundation (${e.kind})` : "component"} · gone from code${e.goneReason === "selector" ? " (selector)" : ""}`,
        actions,
      });
      continue;
    }
    // kondo 2.4: an active token that is now a local variable is not cleaned by the agent: the user decides.
    if (isFoundation(e) && e.outOfScope && confirmed(e)) {
      out.push({
        kind: "token-out-of-scope",
        id: e.id,
        text: `${e.name}: a local variable of ${e.path}, outside the token scope (:root, html, themes${e.fields.scope ? `, ${e.fields.scope}` : ""})`,
        src: `active foundation (${e.kind}) · keep it with kondo library tokens ${shq(e.path)} --scope '<selector>', or remove it`,
        actions: [
          { label: "Remove", cmd: `kondo library remove ${e.id} ${SAID_ARG}`, api: API(e.id, { action: "remove" }) },
        ],
      });
      continue;
    }
    if (!awaitsUser(e) || isFoundation(e)) continue;
    const foundation = false;
    const unconfirmed = e.state === "active";
    out.push({
      kind: foundation ? "foundation" : "component",
      id: e.id,
      text: foundation
        ? `${e.name}: ${e.value} (${e.kind})`
        : `${e.name} · ${e.path}${e.fields["use for"] ? ` — use for: ${e.fields["use for"]}` : ""}${e.fields["not for"] ? ` · not for: ${e.fields["not for"]}` : ""}`,
      src: [
        foundation ? `${e.path}${e.line ? `:${e.line}` : ""}` : "",
        e.from ? (/^inferred/i.test(e.from) ? e.from : `from ${e.from}`) : (unconfirmed ? "written in the file" : "proposed by the agent"),
        unconfirmed ? "active without the user's words, so not in any brief" : "",
      ].filter(Boolean).join(" · "),
      actions: [
        { label: "Accept", cmd: `kondo library accept ${e.id} ${SAID_ARG}`, api: API(e.id, { action: "accept", fingerprint: entryFingerprint(e) }) },
        { label: "Reject", cmd: `kondo library reject ${e.id} ${SAID_ARG}`, api: API(e.id, { action: "reject", fingerprint: entryFingerprint(e) }) },
      ],
    });
  }
  return out;
}

// The board's view of one entry (contract: .kondo/refs/kondo-2.0-project.md 11.2, plus kondo-2.4-library.md 7).
function foundationView(e) {
  const shown = clipValue(e.value);
  // Per value (2.4 fix): values[theme] is the shown text; bytesByTheme and clippedThemes describe each one;
  // clipped and bytes describe the default value only.
  const per = Object.entries(e.values || { default: e.value }).map(([k, v]) => [k, clipValue(v)]);
  return {
    id: e.id, kind: e.kind, name: e.name, value: shown.text, file: e.path, line: e.line ?? null,
    state: e.state, avoid: e.avoid, areas: areasOf(e), from: e.from, via: viaOf(e),
    values: Object.fromEntries(per.map(([k, c]) => [k, c.text])), scope: e.fields.scope || "", col: e.col ?? null,
    clipped: shown.clipped, bytes: shown.bytes,
    bytesByTheme: Object.fromEntries(per.map(([k, c]) => [k, c.bytes])),
    clippedThemes: per.filter(([, c]) => c.clipped).map(([k]) => k),
    fingerprint: entryFingerprint(e),
    ...(e.gone ? { gone: true } : {}),
  };
}

function componentView(e) {
  return {
    id: e.id, name: e.name, path: e.path, useFor: e.fields["use for"] || "", notFor: e.fields["not for"] || "",
    areas: areasOf(e), state: e.state, avoid: e.avoid, gone: e.gone, movedTo: e.movedTo,
    ...(e.possibleMatch ? { possibleMatch: e.possibleMatch } : {}),
    shot: e.fields.shot || "", shotPath: e.fields.shot || "", shotSha: shotSha(e.fields.shot), card: e.fields.card || "",
    uses: listField(e.fields.uses), isNew: e.isNew,
    selector: e.fields.selector || "",
    variants: e.variants.map((v) => ({ name: v.name, selector: v.selector })),
    states: e.states.map((v) => ({ name: v.name, trigger: v.trigger })),
    rules: e.rules.map((r) => ({ force: r.force, text: r.text })),
    never: [...e.never],
    appears: [...e.appears],
    shotStale: Boolean(e.shotStale),
    shotCommitMissing: Boolean(e.shotCommitMissing),
    goneReason: e.goneReason || "",
    fingerprint: entryFingerprint(e),
  };
}

export function libraryPayload(repo, { now = new Date() } = {}) {
  const lib = libraryEntries(repo, { now });
  const shown = lib.entries.filter((e) => e.state !== "rejected");
  return {
    foundations: shown.filter(isFoundation).map(foundationView),
    components: shown.filter((e) => !isFoundation(e)).map(componentView),
    pending: libraryPending(repo, { lib }),
  };
}

// The board's CSP only allows img-src data:, so the board payload carries each component's screenshot as
// a data:image/png;base64 URI read via the shared refs.mjs reader (containment under .kondo/refs/,
// regular file check, size and magic-byte signature on the open fd, and a shared payload budget). Above
// the limit (or invalid/outside refs/), shot stays the path (no data:) and the board shows it as text.
// shotPath always keeps the path, so the user can copy it.
export const SHOT_MAX = REF_IMAGE_MAX;
export const SHOTS_MAX = 4 * 1024 * 1024;

export function inlineShots(repo, library, { max = SHOT_MAX, total = SHOTS_MAX, budget = null } = {}) {
  const b = budget || imageBudget(total);
  const safeFallback = (val) => (/^data:/i.test(String(val || "").trim()) ? "" : (val || ""));
  const components = library.components.map((c) => {
    const rel = c.shotPath || c.shot;
    if (!rel || !/^refs\/library\/[^/\\]+\.png$/i.test(rel)) {
      return { ...c, shot: safeFallback(c.shot), shotPath: rel || "" };
    }
    const img = b.take(repo, rel, { maxBytes: max });
    if (!img || img.mime !== "image/png") return { ...c, shot: safeFallback(rel), shotPath: rel };
    return { ...c, shot: img.dataUri, shotPath: rel };
  });
  return { ...library, components };
}

// True when no entry is live (proposed or active).
export function libraryEmpty(repo) {
  return !readLibrary(repo).entries.some((e) => ["proposed", "active"].includes(e.state));
}

// --- Brief and check ---------------------------------------------------------------------------------

const inArea = (e, area) => areasOf(e).includes("all") || (area && areasOf(e).includes(area));

// The Library's part of `kondo brief <id>`: the confirmed components of the card's area (name, path, use
// for / not for, and, from 2.4, the selector, the variants' and states' names and the component's rules),
// the entries to avoid (with the preferred one), and a count of the foundations.
export const LIBRARY_BRIEF_SHOULD_MAX = 8;
export const LIBRARY_BRIEF_USE_MAX = 200;

export function libraryBrief(repo, item) {
  const lib = libraryEntries(repo);
  const live = lib.entries.filter((e) => confirmed(e) && inArea(e, item.area));
  const byId = new Map(lib.entries.map((e) => [e.id, e]));
  const foundations = live.filter((e) => isFoundation(e) && !e.avoid && !e.gone);
  return {
    components: live.filter((e) => !isFoundation(e) && !e.avoid).map((e) => ({
      id: e.id, name: e.name, path: e.path, useFor: e.fields["use for"] || "", notFor: e.fields["not for"] || "", gone: e.gone,
      ...(e.fields.selector ? { selector: e.fields.selector } : {}),
      ...(e.variants.length ? { variants: e.variants.map((v) => v.name) } : {}),
      ...(e.states.length ? { states: e.states.map((v) => v.name) } : {}),
      ...(e.rules.length ? { rules: e.rules.map((r) => ({ force: r.force, text: r.text })) } : {}),
      ...(e.never.length ? { never: [...e.never] } : {}),
    })),
    avoid: live.filter((e) => e.avoid).map((e) => ({ id: e.id, name: e.name, path: e.path, to: e.avoid, toName: byId.get(e.avoid)?.name || e.avoid, toPath: byId.get(e.avoid)?.path || "" })),
    foundations: { count: foundations.length, files: [...new Set(foundations.map((e) => e.path))] },
  };
}

// must, must not and never are never cut; use for / not for up to 200 characters each; variants and states by
// name only; should / should not while they fit (LIBRARY_BRIEF_SHOULD_MAX lines in all).
export function formatLibraryBrief(l) {
  if (!l || (!l.components.length && !l.avoid.length && !l.foundations.count)) return "";
  const lines = ["  Library:"];
  let shouldLeft = LIBRARY_BRIEF_SHOULD_MAX;
  let shouldMore = 0;
  for (const c of l.components) {
    const use = [c.useFor ? `use for: ${clip(c.useFor, LIBRARY_BRIEF_USE_MAX)}` : "", c.notFor ? `not for: ${clip(c.notFor, LIBRARY_BRIEF_USE_MAX)}` : ""].filter(Boolean).join(" · ");
    lines.push(`    - ${c.name} · ${c.path}${c.selector ? ` ${c.selector}` : ""}${use ? ` — ${use}` : ""}${c.gone ? " (gone from code)" : ""}`);
    if (c.variants?.length) lines.push(`      variants: ${c.variants.join(", ")}`);
    if (c.states?.length) lines.push(`      states: ${c.states.join(", ")}`);
    for (const r of (c.rules || []).filter((x) => x.force === "must" || x.force === "must not")) lines.push(`      ${r.force.toUpperCase()}: ${r.text}`);
    for (const n of c.never || []) lines.push(`      NEVER: ${n}`);
    for (const r of (c.rules || []).filter((x) => x.force === "should" || x.force === "should not")) {
      if (shouldLeft > 0) {
        lines.push(`      ${r.force.toUpperCase()}: ${r.text}`);
        shouldLeft -= 1;
      } else shouldMore += 1;
    }
  }
  if (shouldMore) lines.push(`    … +${shouldMore} more should line(s) (kondo library show <id>)`);
  for (const a of l.avoid) lines.push(`    - AVOID ${a.name} · ${a.path} → use ${a.toName}${a.toPath ? ` (${a.toPath})` : ""}`);
  if (l.foundations.count) lines.push(`    - Foundations: ${l.foundations.count} token(s) in ${l.foundations.files.join(", ")} (kondo library foundations)`);
  lines.push(`    More: kondo library find "<intent>" · kondo library show <id>`);
  return lines.join("\n");
}

// --- Find and show (kondo 2.4) -----------------------------------------------------------------------

const fold = (t) => String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
export const LIBRARY_FIND_MAX = 10;

// kondo library find "<text>": accent- and case-insensitive, ranked by the number of words found, then by
// name. Live entries only (proposed and active); an avoid entry says which one to use.
export function libraryFind(repo, query) {
  const words = [...new Set(fold(query).split(/[^\p{L}\p{N}]+/u).filter(Boolean))];
  if (!words.length) throw new Error('Say what to look for: kondo library find "<text>".');
  const lib = libraryEntries(repo);
  const byId = new Map(lib.entries.map((e) => [e.id, e]));
  const hits = [];
  for (const e of lib.entries) {
    if (!["proposed", "active"].includes(e.state)) continue;
    const hay = fold([
      e.id, e.name, e.fields["use for"], e.fields["not for"], e.fields.selector, e.path,
      ...e.variants.flatMap((v) => [v.name, v.selector]), ...e.states.flatMap((v) => [v.name, v.trigger]), ...e.appears,
    ].filter(Boolean).join(" \n "));
    const found = words.filter((w) => hay.includes(w));
    if (!found.length) continue;
    hits.push({ e, score: found.length, found });
  }
  hits.sort((a, b) => b.score - a.score || a.e.name.localeCompare(b.e.name));
  const results = hits.slice(0, LIBRARY_FIND_MAX).map(({ e, score, found }) => ({
    id: e.id,
    kind: e.kind,
    name: e.name,
    state: e.state,
    path: e.path,
    selector: e.fields.selector || "",
    useFor: e.fields["use for"] || "",
    notFor: e.fields["not for"] || "",
    avoid: e.avoid,
    use: e.avoid ? (byId.get(e.avoid)?.name || e.avoid) : "",
    score,
    words: found,
    cmd: `kondo library show ${e.id}`,
  }));
  return { query: String(query), words, total: hits.length, results };
}

export function formatLibraryFind(res) {
  if (!res.results.length) return `Nothing in the Library for "${res.query}". Before creating, search the code too (k01).`;
  const lines = [`${res.total} entr${res.total === 1 ? "y" : "ies"} for "${res.query}"${res.total > res.results.length ? ` (top ${res.results.length})` : ""}:`];
  for (const r of res.results) {
    const where = `${r.path}${r.selector ? ` ${r.selector}` : ""}`;
    const use = r.avoid ? ` — AVOID: use ${r.use} (${r.avoid})` : r.useFor ? ` — use for: ${clip(r.useFor, 100)}` : "";
    lines.push(`  - ${r.id} · ${r.kind} · ${r.state} · ${where} — ${r.name}${use}`);
    lines.push(`    ${r.cmd}`);
  }
  return lines.join("\n");
}

// kondo library show <id>: everything about one entry, and (components) the foundations whose var(--name)
// appears in its file, or, with a selector, in the blocks that start with it.
export function libraryShow(repo, id) {
  const lib = libraryEntries(repo);
  const e = findEntry(lib, id);
  const view = isFoundation(e) ? foundationView(e) : componentView(e);
  const byId = new Map(lib.entries.map((x) => [x.id, x]));
  let tokens = [];
  if (!isFoundation(e) && !e.gone) {
    const buf = readRepoFile(repo, e.path);
    if (buf) {
      // var() outside comments and strings (2.4 fix: a "}" inside a string does not end the block).
      const parsed = cssRules(buf.toString("utf8"));
      const text = e.fields.selector
        ? rulesOf(parsed, e.fields.selector, { startsWith: true }).map((r) => r.bodyBlank).join("\n")
        : CSS_EXT.has(path.extname(e.path).toLowerCase()) ? parsed.blank : parsed.clean;
      const used = new Set([...text.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)].map((m) => m[1]));
      tokens = lib.entries
        .filter((f) => isFoundation(f) && !["rejected", "retired"].includes(f.state) && used.has(f.name))
        .map((f) => ({ id: f.id, name: f.name, kind: f.kind, value: clipValue(f.value).text, state: f.state, file: f.path }));
    }
  }
  return {
    entry: {
      ...view,
      kind: e.kind,
      from: e.from,
      said: e.said,
      via: viaOf(e),
      added: e.fields.added || "",
      ...(e.avoid ? { use: byId.get(e.avoid)?.name || e.avoid } : {}),
    },
    tokens,
  };
}

export function formatLibraryShow(res) {
  const e = res.entry;
  const lines = [`${e.id} · ${e.kind} · ${e.state}${e.avoid ? ` · avoid → ${e.avoid} (use ${e.use})` : ""} — ${e.name}`];
  if (e.kind === "component") {
    lines.push(`  path: ${e.path}${e.selector ? ` · selector: ${e.selector}` : ""}${e.gone ? ` [GONE from code: ${e.goneReason}]` : ""}`);
    if (e.useFor) lines.push(`  use for: ${e.useFor}`);
    if (e.notFor) lines.push(`  not for: ${e.notFor}`);
    if (e.variants.length) lines.push(`  variants: ${e.variants.map((v) => `${v.name}=${v.selector}`).join(" · ")}`);
    if (e.states.length) lines.push(`  states: ${e.states.map((v) => `${v.name}=${v.trigger}`).join(" · ")}`);
    for (const r of e.rules) lines.push(`  ${r.force}: ${r.text}`);
    for (const n of e.never) lines.push(`  never: ${n}`);
    if (e.appears.length) lines.push(`  appears: ${e.appears.join(" · ")}`);
    if (e.shotPath) lines.push(`  shot: ${e.shotPath}${e.shotStale ? " [older than the component: take it again]" : ""}${e.shotCommitMissing ? " [screenshot commit not found]" : ""}`);
    if (e.card) lines.push(`  card: ${e.card}`);
    if (e.uses.length) lines.push(`  uses: ${e.uses.join(", ")}`);
    if (res.tokens.length) {
      lines.push(`  tokens used (${res.tokens.length}):`);
      for (const t of res.tokens) lines.push(`    - ${t.name}: ${t.value} (${t.id})`);
    }
  } else {
    lines.push(`  ${e.file}${e.line ? `:${e.line}${e.col ? `:${e.col}` : ""}` : ""}${e.scope ? ` · scope: ${e.scope}` : ""}${e.gone ? " [GONE from code]" : ""}`);
    for (const [theme, v] of Object.entries(e.values || {})) lines.push(`  value${theme === "default" ? "" : ` ${theme}`}: ${v}`);
  }
  lines.push(`  areas: ${e.areas.join(", ")}`);
  if (e.from) lines.push(`  from: ${e.from}${e.said ? ` · said: ${JSON.stringify(e.said)}` : ""}`);
  if (e.added) lines.push(`  added: ${e.added}`);
  return lines.join("\n");
}

// --- The write witness of the Library (.kondo/.cache/written.jsonl, same journal as cards & Project) --
// kondo 2.4: the user's word (said, via: board) is bound to a canonical form of what they approved: id,
// state, path, avoid, name, use for, not for, areas, the rules (must, must not, should, should not), never,
// and the attribution itself. Every write records, under item "library", the hash of each entry it wrote
// (never an empty list). check parses .kondo/library.md, git HEAD (and active merge/cherry-pick/revert/
// rebase baselines) with the same reader: an entry with the user's word whose canonical form is neither in a
// baseline nor witnessed fails (library_edited_outside_cli). A 2.3 ledger committed to git reads as its
// own baseline, so it gives no new warning and is never rewritten.
const lineHash = (key) => crypto.createHash("sha256").update(String(key)).digest("hex").slice(0, 16);

export function canonicalEntry(e) {
  const f = e.fields || {};
  return JSON.stringify([
    "library-2.4", e.id, e.state, e.path, e.avoid || "", e.name, f["use for"] || "", f["not for"] || "", areasOf(e).join(","),
    RULE_FORCES.map((force) => (e.rules || []).filter((r) => r.force === force).map((r) => r.text)),
    [...(e.never || [])], e.said || "", e.via || "",
  ]);
}

// The proposal as the board shows it (2.4): what the user approves with a click. Live values included.
export function entryFingerprint(e) {
  const f = e.fields || {};
  return lineHash(JSON.stringify([
    e.id, e.kind, e.state, e.path, e.avoid || "", e.name, f.selector || "", f.scope || "", f["use for"] || "", f["not for"] || "", areasOf(e).join(","),
    e.values || { default: f.value || "", ...(e.themeValues || {}) },
    (e.rules || []).map((r) => [r.force, r.text]), e.never || [], (e.variants || []).map((v) => [v.name, v.selector]),
    (e.states || []).map((v) => [v.name, v.trigger]), e.appears || [],
  ]));
}

function witnessHashes(repo) {
  return readWitness(repo).seen;
}

// seen: every hash; ids: the entries a 2.4.2+ write recorded (their 2.3 hashes no longer vouch for them).
function readWitness(repo) {
  const file = kondoPaths(repo).witness;
  const seen = new Set();
  const ids = new Set();
  if (!fs.existsSync(file)) return { seen, ids };
  for (const raw of fs.readFileSync(file, "utf8").split("\n")) {
    try {
      const e = JSON.parse(raw);
      if (e?.item !== "library" || !Array.isArray(e.lines)) continue;
      for (const h of e.lines) seen.add(String(h));
      if (Array.isArray(e.ids)) for (const id of e.ids) ids.add(String(id));
    } catch {
      /* a torn line is skipped */
    }
  }
  return { seen, ids };
}

function revLibraryText(repo, rev) {
  try {
    return execFileSync("git", ["show", `${rev}:./.kondo/library.md`], { cwd: kondoPaths(repo).repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return "";
  }
}

// Lazy: is this canonical form known (a git baseline or the witness)?
function knownCanon(repo) {
  let base = null;
  let seen = null;
  return (key) => {
    if (!base) {
      base = new Set();
      for (const rev of baselineRevs(repo)) {
        const text = revLibraryText(repo, rev);
        if (text) for (const e of parseLibraryText(text).entries) base.add(canonicalEntry(e));
      }
    }
    if (base.has(key)) return true;
    if (!seen) seen = witnessHashes(repo);
    return seen.has(lineHash(key));
  };
}

// kondo 2.3 witness (migration): 2.3 recorded, per attribution line, the hash of
// "<id>\n<state>\n<path>\n<avoid>\n<line>". An entry whose attribution lines are all in that witness was written by
// kondo 2.3 with the user's words; it counts as known until 2.4 writes it or git holds it (see below). It binds what 2.3
// bound (id, state, path, avoid and the words), so a ledger approved under 2.3 and never committed reads clean.
const LEGACY_ATTRIBUTION = /^\s+(?:said:|via:\s*board\b|from:.*\s·\s+said:|.*\s·\s+via:\s*board\b)/i;

function legacyWitnessedIds(repo) {
  let text = "";
  try {
    text = fs.readFileSync(libraryFile(repo), "utf8");
  } catch {
    return new Set();
  }
  const lines = text.split("\n");
  const { masked } = maskLines(lines);
  const keys = new Map();
  let section = "";
  let cur = null;
  for (let i = 0; i < lines.length; i += 1) {
    if (masked[i]) continue;
    const line = lines[i];
    if (isHeading(line)) {
      section = headingName(line);
      cur = null;
      continue;
    }
    const m = line.match(ENTRY_RE);
    if (m) {
      cur = parseHead(m, section);
      if (!keys.has(cur.id)) keys.set(cur.id, []);
      continue;
    }
    if (cur && LEGACY_ATTRIBUTION.test(line)) {
      keys.get(cur.id).push(`${cur.id}\n${cur.state}\n${cur.path}\n${cur.avoid}\n${line.trim()}`);
      continue;
    }
    if (!isContinuation(line) && line.trim()) cur = null;
  }
  // The 2.3 witness vouches only for entries 2.4 never wrote and git does not hold: once either has the
  // full form, the 2.3 hash (which binds id, state, path, avoid and the words, not the meaning) stops counting.
  const { seen, ids: written24 } = readWitness(repo);
  const committed = new Set();
  for (const rev of baselineRevs(repo)) {
    const text = revLibraryText(repo, rev);
    if (text) for (const e of parseLibraryText(text).entries) committed.add(e.id);
  }
  const ok = new Set();
  for (const [id, list] of keys) {
    if (written24.has(id) || committed.has(id)) continue;
    if (list.length && list.every((k) => seen.has(lineHash(k)))) ok.add(id);
  }
  return ok;
}

function unwitnessedLibraryEntries(repo, lib) {
  const known = knownCanon(repo);
  const flagged = lib.entries.filter((e) => hasUserWord(e) && !known(canonicalEntry(e)));
  if (!flagged.length) return flagged;
  const legacy = legacyWitnessedIds(repo);
  return flagged.filter((e) => !legacy.has(e.id));
}

// Before a write: an entry the write touches that carries the user's word, and keeps the same word, must be
// as kondo wrote it (or as committed); otherwise a factual write would bless a hand edit.
function assertUntampered(repo, before, after) {
  const prev = new Map(before.entries.map((e) => [e.id, e]));
  let known = null;
  let legacy = null;
  for (const e of after) {
    const old = prev.get(e.oldId || e.id);
    if (!old || !hasUserWord(old)) continue;
    if (e.said !== old.said || e.via !== old.via) continue; // the write records the user's word again
    known ||= knownCanon(repo);
    if (!known(canonicalEntry(old)) && !(legacy ||= legacyWitnessedIds(repo)).has(old.id)) {
      throw new Error(`Library entry ${old.id} carries the user's words but was changed in .kondo/library.md outside kondo (kondo check: library_edited_outside_cli). Restore it (git checkout -- .kondo/library.md, or undo the hand edit) or record the user's words again (kondo library edit ${old.id} ... --user-said "..."), then retry.`);
    }
  }
}

function recordWitness(repo, entries) {
  if (!entries.length) return;
  try {
    const p = kondoPaths(repo);
    fs.mkdirSync(p.cache, { recursive: true });
    fs.appendFileSync(p.witness, `${JSON.stringify({ ts: new Date().toISOString(), item: "library", lines: entries.map((e) => lineHash(canonicalEntry(e))), ids: entries.map((e) => e.id) })}\n`);
  } catch {
    /* best effort, like the card and Project witness */
  }
}

// kondo check: entries gone from code (library_gone), lines kondo cannot read (library_malformed),
// and hand-edited attribution lines (library_edited_outside_cli).
export function libraryWarnings(repo) {
  if (!fs.existsSync(libraryFile(repo))) return [];
  const lib = libraryEntries(repo);
  const out = lib.malformed.map((message) => ({ item: "", code: "library_malformed", message }));
  const forged = unwitnessedLibraryEntries(repo, lib);
  if (forged.length) {
    const f = forged[0];
    out.push({
      item: "",
      code: "library_edited_outside_cli",
      message: `${forged.length} Library entr${forged.length === 1 ? "y" : "ies"} with the user's words (said, via: board) changed in .kondo/library.md since the last commit in a way kondo did not write (state, path, avoid, name, use for, not for, areas, rules, never or the attribution); first: ${f.id}${f.said ? ` said: "${clip(f.said, 100)}"` : ` via: ${f.via}`}. Only kondo records the user's words: restore the entry (git checkout -- .kondo/library.md) and record the change with kondo library ... --user-said`,
    });
  }
  for (const e of lib.entries.filter((x) => x.gone)) {
    const msg = e.tokenMissing
      ? `Library entry ${e.id} (${e.name}) is no longer defined in ${e.path}: update the path (kondo library move ${e.id} --path <new path>) or ask the user to remove it (kondo library remove ${e.id} --user-said '...')`
      : e.goneReason === "selector"
        ? `Library entry ${e.id} (reason: selector): ${e.fields.selector} is not in ${e.path} any more: fix the selector (kondo library edit ${e.id} --selector '<selector>') or ask the user to remove it (kondo library remove ${e.id} --user-said '...')`
        : `Library entry ${e.id} (reason: file) points to ${e.path}, which is not in the checkout${e.movedTo
        ? `: it seems to have moved to ${e.movedTo} (kondo library move ${e.id} --path ${shq(e.movedTo)})`
        : `: update the path (kondo library move ${e.id} --path <new path>) or ask the user to remove it (kondo library remove ${e.id} --user-said '...')`}`;
    out.push({ item: e.fields.card || "", code: "library_gone", message: msg });
  }
  // kondo 2.4: the screenshot is older than the last change to the component (not strict).
  for (const e of lib.entries.filter((x) => x.shotStale && !x.gone)) {
    out.push({
      item: e.fields.card || "",
      code: "library_shot_stale",
      message: `Library entry ${e.id}: ${e.fields.shot} is older than the last change to ${e.path}${e.fields.selector ? ` (${e.fields.selector})` : ""}: take the screenshot again, open it to check component, theme and state, then kondo library shot ${e.id} --file <png>`,
    });
  }
  return out;
}

// --- Library audit record (## Audit in .kondo/library.md) -------------------------------------------

export function libraryAudit(repo) {
  const file = libraryFile(repo);
  if (!fs.existsSync(file)) return null;
  const lines = fs.readFileSync(file, "utf8").replace(/\r\n/g, "\n").split("\n");
  const { masked } = maskLines(lines);
  let inAudit = false;
  for (let i = 0; i < lines.length; i += 1) {
    if (masked[i]) continue;
    if (isHeading(lines[i])) {
      inAudit = headingName(lines[i]).toLowerCase() === "audit";
      continue;
    }
    if (!inAudit) continue;
    const m = lines[i].trim().match(/^[-*]\s+(\d{4}-\d{2}-\d{2})(?:\s+·\s+([0-9a-f]{7,40}))?/i);
    if (m) return { date: m[1], sha: m[2] || "" };
  }
  return null;
}

// Writes/updates the ## Audit line in .kondo/library.md (creating the file if missing). Unlocked: callers hold the lock.
export function markLibraryAuditUnlocked(repo, { date = todayIso(), sha = "" } = {}) {
  const line = `- ${date}${sha ? ` · ${sha}` : ""}`;
  editLibrary(repo, (lines) => {
    const { masked } = maskLines(lines);
    const at = lines.findIndex((l, i) => !masked[i] && isHeading(l) && headingName(l).toLowerCase() === "audit");
    if (at < 0) {
      while (lines.length && !lines.at(-1).trim()) lines.pop();
      lines.push("", "## Audit", "", line);
      return;
    }
    let end = at + 1;
    while (end < lines.length && !(isHeading(lines[end]) && !masked[end])) end += 1;
    const keep = lines.slice(at + 1, end).filter((l, i) => masked[at + 1 + i] && l.trim());
    lines.splice(at + 1, end - at - 1, "", ...keep, ...(keep.length ? [""] : []), line, ...(end < lines.length ? [""] : []));
  });
}

// --- Writing -------------------------------------------------------------------------------------

function entryLines(e) {
  const meta = [e.kind, e.state];
  if (e.avoid) meta.push(`avoid → ${e.avoid}`);
  meta.push(isFoundation(e) && e.line ? `${e.path}:${e.line}${e.col ? `:${e.col}` : ""}` : e.path);
  const out = [`- ${e.id} · ${meta.join(" · ")}${e.name && e.name !== e.id ? ` — ${oneLine(e.name)}` : ""}`];
  const f = e.fields || {};
  if (f.selector) out.push(`  selector: ${f.selector}`);
  if (f.scope) out.push(`  scope: ${f.scope}`);
  if (isFoundation(e) && f.value) out.push(`  value: ${oneLine(f.value)}`);
  for (const [theme, v] of Object.entries(e.themeValues || {})) if (v) out.push(`  value ${theme}: ${oneLine(v)}`);
  const use = [f["use for"] ? `use for: ${f["use for"]}` : "", f["not for"] ? `not for: ${f["not for"]}` : "", `areas: ${areasOf(e).join(", ")}`].filter(Boolean);
  out.push(`  ${use.join(" · ")}`);
  if (e.variants?.length) out.push(`  variants: ${e.variants.map((v) => `${v.name}=${v.selector}`).join(" · ")}`);
  if (e.states?.length) out.push(`  states: ${e.states.map((v) => `${v.name}=${v.trigger}`).join(" · ")}`);
  for (const force of RULE_FORCES) for (const r of (e.rules || []).filter((x) => x.force === force)) out.push(`  ${force}: ${oneLine(r.text)}`);
  for (const n of e.never || []) out.push(`  never: ${n}`);
  if (e.appears?.length) out.push(`  appears: ${e.appears.join(" · ")}`);
  if (f.shot) out.push(`  shot: ${f.shot}`);
  if (f.shot && f["shot commit"]) out.push(`  shot commit: ${f["shot commit"]}`);
  const fromSaid = [e.from ? `from: ${oneLine(e.from)}` : "", e.said ? `said: ${JSON.stringify(oneLine(e.said))}` : ""].filter(Boolean).join(" · ");
  if (fromSaid) out.push(`  ${fromSaid}`);
  if (e.via) out.push(`  via: ${oneLine(e.via)}`);
  if (f.card) out.push(`  card: ${f.card}`);
  if (f.uses) out.push(`  uses: ${f.uses}`);
  if (f.added) out.push(`  added: ${f.added}`);
  const byReason = [f.by ? `by: ${f.by}` : "", f.reason ? `reason: ${f.reason}` : ""].filter(Boolean).join(" · ");
  if (byReason) out.push(`  ${byReason}`);
  out.push(...(e.extra || []));
  return out;
}

function requireLedger(repo) {
  if (!isInitialized(repo)) throw new Error(`Repository is not initialized (.kondo/cards not found in ${kondoPaths(repo).repo}). Run "kondo init" first.`);
}

function safeTarget(repo, abs) {
  const root = kondoPaths(repo).repo;
  const rel = toPosixPath(path.relative(root, abs));
  try {
    return resolveInsideRepo(root, rel).abs;
  } catch {
    throw new Error(`Refusing to write ${rel}: it resolves outside the repository (a symbolic link). Replace the link with a real file or folder inside the repository.`);
  }
}

function langOf(repo) {
  return readConfig(repo).lang === "pt" ? "pt" : "en";
}

// Writes .kondo/library.md from the template when it does not exist (kondo project audit --done does it,
// so a ledger audited in 2.1 has the file even with nothing in it). Unlocked: callers hold the lock.
export function ensureLibraryFileUnlocked(repo) {
  const file = safeTarget(repo, libraryFile(repo));
  if (fs.existsSync(file)) return false;
  writeFileAtomic(file, libraryTemplate(langOf(repo)));
  return true;
}

// renames: { newId: oldId } of a --new-id write, so the check before the write finds the old entry.
function editLibrary(repo, fn, { renames = {} } = {}) {
  const file = safeTarget(repo, libraryFile(repo));
  const text = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : libraryTemplate(langOf(repo));
  const lines = text.replace(/\r\n/g, "\n").replace(/\n+$/, "").split("\n");
  const before = parseLibraryText(lines.join("\n"));
  const result = fn(lines);
  const out = `${lines.join("\n").replace(/\n+$/, "")}\n`;
  const after = parseLibraryText(out);
  // The entries this write produced or changed (by their written block; a renamed one by its old block).
  const was = new Map(before.entries.map((e) => [e.id, entryLines(e).join("\n")]));
  const written = after.entries.filter((e) => was.get(renames[e.id] || e.id) !== entryLines(e).join("\n") || renames[e.id]);
  assertUntampered(repo, before, written.map((e) => (renames[e.id] ? { ...e, oldId: renames[e.id] } : e)));
  writeFileAtomic(file, out);
  recordWitness(repo, written);
  return result;
}

function locateEntry(lines, id) {
  const { masked } = maskLines(lines);
  for (let i = 0; i < lines.length; i += 1) {
    if (masked[i]) continue;
    const m = lines[i].match(ENTRY_RE);
    if (!m || m[1] !== id) continue;
    let end = i + 1;
    while (end < lines.length && !masked[end] && isContinuation(lines[end])) end += 1;
    return { start: i, end };
  }
  return null;
}

function insertInSection(lines, sectionName, newLines) {
  const { masked, open } = maskLines(lines);
  if (open[lines.length]) throw new Error("The file ends inside an HTML comment or a code fence; close it before kondo writes here.");
  const at = lines.findIndex((l, i) => !masked[i] && isHeading(l) && headingName(l).toLowerCase() === sectionName.toLowerCase());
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

function replaceEntry(repo, entry) {
  editLibrary(repo, (lines) => {
    const at = locateEntry(lines, entry.id);
    if (!at) throw new Error(`${entry.id} not found in .kondo/library.md.`);
    lines.splice(at.start, at.end - at.start, ...entryLines(entry));
  });
}

function findEntry(lib, id) {
  const e = lib.entries.find((x) => x.id === id);
  if (!e) throw new Error(`Library entry "${id}" not found in .kondo/library.md (kondo library lists them).`);
  return e;
}

function userOnly(what) {
  return `${what} is the user's decision. If the user said so in chat, pass their literal words with --user-said "..."; otherwise ask them (or they can do it on the board).`;
}

function userWord(actor, now) {
  if (actor.via === "board") return { said: "", via: `board ${todayIso(now)}` };
  return { said: actor.quote, via: "" };
}

function done(repo, extra, summary, actor) {
  const who = actor ? ` (by=${actor.by} via=${actor.via}${actor.quote ? ` ${JSON.stringify(clip(actor.quote, 80))}` : ""})` : "";
  recordActivity(repo, { source: actor?.via === "board" ? "ui" : "cli", action: "library", item: "", summary: `${summary}${who}`, by: actor?.by, via: actor?.via });
  return { ok: true, ...extra };
}

export function slugify(name) {
  return String(name || "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/^(--|\$|@)/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36)
    .replace(/-+$/, "");
}

// kondo 2.4: a generated id is short: the first words of the name, cut at a word boundary, up to 24
// characters (a single longer word is cut). Ids that exist are never changed.
export const GENERATED_ID_MAX = 24;
export function shortId(name, max = GENERATED_ID_MAX) {
  const full = String(name || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/^(--|\$|@)/, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (full.length <= max) return full;
  let out = "";
  for (const w of full.split("-")) {
    const next = out ? `${out}-${w}` : w;
    if (next.length > max) break;
    out = next;
  }
  return out || full.slice(0, max).replace(/-+$/, "");
}

function freeId(lib, base) {
  const taken = new Set(lib.entries.map((e) => e.id));
  if (!taken.has(base)) return base;
  for (let i = 2; i < 1000; i += 1) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
  throw new Error("Could not generate a unique id.");
}

// --id / --new-id: lowercase letters, digits and hyphens, 2 to 40 characters, unique in the Library.
const CHOSEN_ID_RE = /^[a-z0-9][a-z0-9-]{1,39}$/;
function chosenId(lib, raw, label = "--id") {
  const id = String(raw ?? "").trim();
  if (!CHOSEN_ID_RE.test(id)) throw new Error(`Invalid ${label} "${id}": use lowercase letters, digits and hyphens, 2 to 40 characters.`);
  const taken = lib.entries.find((e) => e.id === id);
  if (taken) throw new Error(`${label} ${id} is already used in the Library (${taken.state}, ${taken.path}). Pick another id.`);
  return id;
}

// A selector (or a scope, a trigger, a never): one line, up to 120 characters, without the line's separators.
function cleanSelector(raw, label) {
  const t = String(raw ?? "").trim();
  if (/[\r\n]/.test(t)) throw new Error(`${label} cannot span lines: write it on one line.`);
  if (t.length > SELECTOR_MAX) throw new Error(`${label} has ${t.length} characters (limit ${SELECTOR_MAX}).`);
  if (/\s·\s|\s—\s/.test(t)) throw new Error(`${label} cannot contain " · " or " — " (they separate the line's fields).`);
  return t;
}

const asList = (v) => (v === undefined || v === null ? undefined : (Array.isArray(v) ? v : [v]));

// --variant "name=selector" / --state "name=trigger" (repeatable): unique names, values up to 120 characters.
function pairFlags(list, key) {
  const flag = key === "states" ? "--state" : "--variant";
  const valueName = key === "states" ? "trigger" : "selector";
  const out = [];
  for (const raw of list) {
    const t = oneLine(raw);
    const eq = t.indexOf("=");
    const name = eq > 0 ? t.slice(0, eq).trim() : "";
    const value = eq > 0 ? t.slice(eq + 1).trim() : "";
    if (!name || !value) throw new Error(`${flag} "${t}" is not "name=${valueName}".`);
    if (/\s·\s|\s—\s/.test(name) || name.length > 40) throw new Error(`${flag} "${t}": the name has up to 40 characters and no " · " or " — ".`);
    const v = cleanSelector(value, `${flag} ${name}`);
    if (out.some((x) => x.name.toLowerCase() === name.toLowerCase())) throw new Error(`${flag}: the name "${name}" is used twice; names are unique in the entry.`);
    out.push(key === "states" ? { name, trigger: v } : { name, selector: v });
  }
  return out;
}

const FLAG_FORCE = { must: "must", mustNot: "must not", should: "should", shouldNot: "should not" };

// The 2.4 usage fields given to add or edit: only the ones passed (an edit replaces that whole list).
function usageFields(o) {
  const out = {};
  if (asList(o.variant)) out.variants = pairFlags(asList(o.variant), "variants");
  if (asList(o.state)) out.states = pairFlags(asList(o.state), "states");
  for (const [k, force] of Object.entries(FLAG_FORCE)) {
    const list = asList(o[k]);
    if (list) out[force] = list.map((t) => cleanText(t, `--${force.replace(" ", "-")}`, TEXT_MAX, { wholeLine: true })).filter(Boolean);
  }
  if (asList(o.never)) out.never = asList(o.never).map((t) => cleanSelector(t, "--never")).filter(Boolean);
  if (asList(o.appears)) out.appears = asList(o.appears).map((t) => cleanSelector(t, "--appears")).filter(Boolean);
  return out;
}

// Free text written into library.md (2.4): one line (CR/LF refused, not folded). Where " · " separates the
// line's fields (name, use for, not for, from), it is refused; a whole-line field (the rules) keeps it as is.
function cleanText(text, label, max = TEXT_MAX, { wholeLine = false } = {}) {
  const raw = String(text ?? "");
  if (/[\r\n]/.test(raw)) throw new Error(`${label} cannot span lines: write it on one line.`);
  const t = oneLine(raw);
  if (t.length > max) throw new Error(`${label} has ${t.length} characters (limit ${max}). Say it in one sentence.`);
  if (t.includes(" — ")) throw new Error(`${label} cannot contain " — " (it separates the line's fields); use a comma or a colon.`);
  if (!wholeLine && /\s·\s/.test(t)) throw new Error(`${label} cannot contain " · " (it separates the line's fields); use a comma.`);
  return t;
}

// A regular file inside the repository that exists, as a repository-relative POSIX path.
function repoFile(repo, raw, label = "--path") {
  const value = String(raw || "").trim();
  if (!value) throw new Error(`Missing ${label}.`);
  const root = kondoPaths(repo).repo;
  let rel;
  try {
    rel = resolveInsideRepo(root, value).rel;
  } catch {
    throw new Error(`${label} ${value} is outside the repository. Point to a file inside it.`);
  }
  if (!isRegularRepoFile(repo, rel)) throw new Error(`${label} ${value} does not exist or is not a regular file inside the repository.`);
  if (rel.startsWith(".kondo/")) throw new Error(`${label} ${value} is inside .kondo/: the Library points to the project's code.`);
  if (/\s·\s|\s—\s/.test(rel)) throw new Error(`${label} ${value} contains " · " or " — ", which separate the line's fields.`);
  if (/[\u0000-\u001f\u007f]/.test(rel)) throw new Error(`${label} ${JSON.stringify(value)} contains a line break or a control character; the Library writes one entry per line.`);
  return rel;
}

function areaList(repo, areas) {
  const raw = (Array.isArray(areas) ? areas.join(",") : String(areas || "")).split(",").map((s) => s.trim()).filter(Boolean);
  if (!raw.length || raw.includes("all")) return ["all"];
  const known = new Set(readAreas(repo).areas.filter((a) => !a.retired).map((a) => a.slug));
  for (const s of raw) if (!known.has(s)) throw new Error(`Unknown area "${s}" in --areas. Use "all" or one of: ${[...known].join(", ") || "(no areas yet: kondo area new)"}.`);
  return [...new Set(raw)];
}

// --from: a card (<card> or <card>^<mem>, checked against the ledger) or "inferred from …".
function fromText(repo, from = []) {
  const list = (Array.isArray(from) ? from : [from]).map((x) => cleanText(x, "--from")).filter(Boolean);
  return list.map((raw) => {
    if (/^inferred\b/i.test(raw)) return raw;
    const m = raw.match(/^([a-z0-9][a-z0-9-]*)(?:\s*\^([a-z0-9]{4}))?$/);
    if (!m) throw new Error(`Invalid --from "${raw}". Use a card id, <card>^<memory id> or "inferred from …".`);
    const item = readItem(repo, m[1]);
    if (m[2] && !item.memory.some((e) => e.id === m[2])) throw new Error(`--from ${raw}: ^${m[2]} is not a memory line of "${m[1]}".`);
    return m[2] ? `${m[1]} ^${m[2]}` : m[1];
  }).join(", ");
}

function cardId(repo, card) {
  if (!card) return "";
  return readItem(repo, String(card).trim()).id;
}

// kondo 2.4: one collision policy for add, edit and move, by the (path, selector) pair, compared exactly
// as written (the selector keeps its inside; only the outer whitespace is trimmed). A retired entry frees its
// pair; a rejected one keeps it (the user said no to that component: it is not proposed again). Equal names
// on different pairs do not collide.
function assertPairFree(lib, rel, sel, exceptId) {
  const other = lib.entries.find((x) => x.id !== exceptId && !isFoundation(x) && x.path === rel && (x.fields.selector || "") === sel && x.state !== "retired");
  if (!other) return;
  const where = `${rel}${sel ? ` ${sel}` : ""}`;
  if (other.state === "rejected") throw new Error(`The user rejected ${other.id} (${where}). It is not proposed again.`);
  const hint = !sel ? ` To register another component of the same file, pass --selector "<selector>".` : "";
  throw new Error(`Already in the Library: ${other.id} (${other.state}, ${where}).${hint}`);
}

// kondo library add <name> --path <file> [--selector "<sel>"] [--id <slug>]: a component. Proposed, or
// active with the user's words. Deduplicated by path + selector (2.4).
function addComponentImpl(repo, { name, path: file, selector = "", id: wantedId, useFor = "", notFor = "", areas = "", from = [], card = "", userSaid, source = "cli", now = new Date(), ...usage }) {
  requireLedger(repo);
  const clean = cleanText(name, "The name", 80);
  if (!clean) throw new Error('Missing the component\'s name: kondo library add "<name>" --path <file>.');
  const rel = repoFile(repo, file);
  const sel = cleanSelector(selector, "--selector");
  const lib = readLibrary(repo);
  const base = wantedId !== undefined && wantedId !== "" ? chosenId(lib, wantedId) : shortId(clean);
  if (!base) throw new Error(`"${clean}" has no letters or digits to make an id from; use another name or --id <slug>.`);
  assertPairFree(lib, rel, sel, "");
  const extra = usageFields(usage);
  const actor = resolveActor({ source, userSaid });
  const cardRef = cardId(repo, card);
  const entry = {
    id: freeId(lib, base),
    kind: "component",
    state: actor.by === "user" ? "active" : "proposed",
    avoid: "",
    path: rel,
    line: null,
    col: null,
    name: clean,
    fields: {
      selector: sel,
      "use for": cleanText(useFor, "--use-for"),
      "not for": cleanText(notFor, "--not-for"),
      areas: areaList(repo, areas).join(", "),
      card: cardRef,
      added: todayIso(now),
    },
    themeValues: {},
    variants: extra.variants || [],
    states: extra.states || [],
    rules: RULE_FORCES.flatMap((force) => (extra[force] || []).map((text) => ({ force, text }))),
    never: extra.never || [],
    appears: extra.appears || [],
    from: fromText(repo, from) || cardRef,
    ...(actor.by === "user" ? userWord(actor, now) : { said: "", via: "" }),
    extra: [],
  };
  editLibrary(repo, (lines) => insertInSection(lines, "Components", entryLines(entry)));
  return done(repo, { id: entry.id, kind: "component", state: entry.state, name: clean, path: rel, selector: sel, by: actor.by, via: actor.via }, `Library ${entry.id} ${entry.state}: ${clean} (${rel}${sel ? ` ${sel}` : ""})`, actor);
}

const LOCAL_REASON = "local variable";
const clipThemes = (values) => Object.fromEntries(Object.entries(values).filter(([k]) => k !== "default").map(([k, v]) => [k, clipValue(v).text]));

// kondo library tokens <file.css> [--scope "<sel>"]: one foundation per token not yet in the Library. Only
// the token scope is proposed (:root, html, themes, and the scope given); local variables are only counted.
// The same variable in several themes is one entry (value:, value dark: …). Running it again adds only what
// is new, and rejects (by: agent, reason: local variable) the agent's proposals that are out of scope.
// Reads the file; runs nothing.
function tokensImpl(repo, { file, areas = "", scope = "", userSaid, source = "cli", now = new Date() }) {
  requireLedger(repo);
  const rel = repoFile(repo, file, "The CSS file");
  if (!CSS_EXT.has(path.extname(rel).toLowerCase())) throw new Error(`${rel} is not a CSS file (${[...CSS_EXT].join(", ")}).`);
  const buf = readRepoFile(repo, rel);
  if (!buf) throw new Error(`Could not read ${rel} as a regular file inside the repository.`);
  const text = buf.toString("utf8");
  const given = scope ? cleanSelector(scope, "--scope") : "";
  if (scope && !given) throw new Error("--scope is empty: pass the selector of the block that holds the tokens.");
  const st = scopedTokens(text, rel, given ? [given] : []);
  const actor = resolveActor({ source, userSaid });
  const lib = readLibrary(repo);
  const mine = lib.entries.filter((e) => isFoundation(e) && e.path === rel);
  // A retired entry does not block registering the variable again; a live or rejected one does.
  const byName = new Map();
  for (const e of mine) if (e.state !== "retired" && !byName.has(e.name)) byName.set(e.name, e);
  const areaText = areaList(repo, areas).join(", ");
  const added = [];
  const skipped = [];
  const revived = [];
  const scoped = [];
  const conflicts = [];
  const rejected = [];
  const replaced = new Map();
  const newLines = [];
  const state = actor.by === "user" ? "active" : "proposed";
  for (const t of st.tokens) {
    const old = byName.get(t.name);
    if (old) {
      // An agent's proposal rejected as a local variable comes back when it is now in scope (--scope).
      if (old.state === "rejected" && old.fields.by === "agent" && old.fields.reason === LOCAL_REASON) {
        const fields = { ...old.fields, scope: t.scope, value: clipValue(t.value).text };
        delete fields.by;
        delete fields.reason;
        replaced.set(old.id, { ...old, state, kind: t.kind, line: t.line, col: t.col, fields, themeValues: clipThemes(t.values), ...(actor.by === "user" ? userWord(actor, now) : {}) });
        revived.push(t.name);
      } else if (["proposed", "active"].includes(old.state) && given && t.scope === given && old.fields.scope && old.fields.scope !== given) {
        // Never overwrite another scope silently: report the conflict.
        conflicts.push({ id: old.id, name: t.name, scope: old.fields.scope });
      } else if (["proposed", "active"].includes(old.state) && given && t.scope === given && !old.fields.scope) {
        // A live entry out of scope (a 2.3 token, or a proposal) gets the scope the user named; its state,
        // id and authorship stay, and the "token-out-of-scope" item resolves.
        replaced.set(old.id, { ...old, line: t.line, col: t.col, fields: { ...old.fields, scope: given } });
        scoped.push(t.name);
      } else skipped.push(t.name);
      continue;
    }
    const entry = {
      id: freeId(lib, shortId(t.name) || "token"),
      kind: t.kind,
      state,
      avoid: "",
      path: rel,
      line: t.line,
      col: t.col,
      name: t.name,
      fields: { scope: t.scope, value: clipValue(t.value).text, areas: areaText, added: todayIso(now) },
      themeValues: clipThemes(t.values),
      variants: [], states: [], rules: [], never: [], appears: [],
      from: `inferred from ${rel}`,
      ...(actor.by === "user" ? userWord(actor, now) : { said: "", via: "" }),
      extra: [],
    };
    lib.entries.push(entry);
    byName.set(t.name, entry);
    newLines.push(...entryLines(entry));
    added.push({ id: entry.id, name: t.name, kind: t.kind, value: clipValue(t.value).text, values: Object.fromEntries(Object.entries(t.values).map(([k, v]) => [k, clipValue(v).text])), line: t.line, col: t.col, scope: t.scope, state: entry.state });
  }
  // The agent's own proposals that are now out of scope are withdrawn; active entries wait for the user.
  for (const e of mine) {
    if (e.state !== "proposed" || hasUserWord(e) || replaced.has(e.id)) continue;
    const own = e.fields.scope && e.fields.scope !== given ? scopedTokens(text, rel, [given, e.fields.scope].filter(Boolean)) : st;
    if (own.tokens.some((t) => t.name === e.name) || !own.names.has(e.name)) continue;
    replaced.set(e.id, { ...e, state: "rejected", fields: { ...e.fields, by: "agent", reason: LOCAL_REASON } });
    rejected.push({ id: e.id, name: e.name });
  }
  if (newLines.length || replaced.size) {
    editLibrary(repo, (lines) => {
      for (const [id, next] of replaced) {
        const at = locateEntry(lines, id);
        if (at) lines.splice(at.start, at.end - at.start, ...entryLines(next));
      }
      if (newLines.length) insertInSection(lines, "Foundations", newLines);
    });
  }
  const res = { file: rel, scope: given, found: st.tokens.length, local: st.local, added, skipped, revived, scoped, conflicts, rejected, by: actor.by, via: actor.via };
  if (!added.length && !replaced.size) return { ok: true, ...res };
  return done(repo, res, `Library: ${added.length} foundation(s) ${state} from ${rel}${rejected.length ? `, ${rejected.length} local variable proposal(s) rejected` : ""}${revived.length ? `, ${revived.length} back in scope` : ""}${scoped.length ? `, scope ${given} written on ${scoped.length}` : ""}`, actor);
}

function decide(repo, { id, userSaid, source = "cli", now = new Date(), what }) {
  requireLedger(repo);
  const actor = resolveActor({ source, userSaid });
  if (actor.by !== "user") throw new Error(userOnly(`${what} ${id}`));
  const e = findEntry(readLibrary(repo), id);
  return { actor, e, word: userWord(actor, now) };
}

function acceptImpl(repo, opts) {
  const { actor, e, word } = decide(repo, { ...opts, what: "Accepting Library entry" });
  if (!awaitsUser(e)) throw new Error(`${e.id} is ${e.state}${e.state === "active" ? " already" : ""}; only a proposed entry is accepted.`);
  replaceEntry(repo, { ...e, state: "active", ...word });
  return done(repo, { id: e.id, state: "active", by: actor.by, via: actor.via }, `Library ${e.id} accepted`, actor);
}

function rejectImpl(repo, opts) {
  const { actor, e, word } = decide(repo, { ...opts, what: "Rejecting Library entry" });
  if (!awaitsUser(e)) throw new Error(`${e.id} is ${e.state}; only a proposed entry is rejected (an active one is removed: kondo library remove ${e.id} --user-said "...").`);
  replaceEntry(repo, { ...e, state: "rejected", ...word });
  return done(repo, { id: e.id, state: "rejected", by: actor.by, via: actor.via }, `Library ${e.id} rejected`, actor);
}

// kondo library accept|reject --file <css>: every foundation of that file still waiting for the user, in one
// write. When ids is provided (from the board), validates under the same lock that every id is still
// waiting and belongs to that file, and updates ONLY those ids (never tokens added after rendering).
function bulkImpl(repo, { file, ids, to, userSaid, source = "cli", now = new Date() }) {
  requireLedger(repo);
  const what = to === "active" ? "Accepting" : "Rejecting";
  const actor = resolveActor({ source, userSaid });
  const rel = toPosixPath(String(file || "").trim()).replace(/^\.\//, "");
  if (!rel) throw new Error(`Say which CSS file: kondo library ${to === "active" ? "accept" : "reject"} --file <file.css> --user-said "...".`);
  if (actor.by !== "user") throw new Error(userOnly(`${what} the tokens of ${rel}`));
  const lib = readLibrary(repo);
  let list;
  if (ids !== undefined) {
    if (!Array.isArray(ids) || !ids.length || ids.some((x) => typeof x !== "string" || !ID_RE.test(x))) {
      throw new Error('Field "ids" must be a non-empty list of valid Library ids.');
    }
    const unique = [...new Set(ids)];
    const byId = new Map(lib.entries.map((e) => [e.id, e]));
    list = [];
    for (const id of unique) {
      const e = byId.get(id);
      if (!e) throw new Error(`Library entry "${id}" not found in .kondo/library.md.`);
      if (!isFoundation(e) || e.path !== rel) throw new Error(`${id} is not a foundation of ${rel}.`);
      if (!awaitsUser(e)) throw new Error(`${id} changed on disk (now ${e.state}) and is no longer waiting for the user.`);
      list.push(e);
    }
  } else {
    list = lib.entries.filter((e) => isFoundation(e) && e.path === rel && awaitsUser(e));
    if (!list.length) throw new Error(`No token of ${rel} waits for the user (kondo library foundations lists them).`);
  }
  const word = userWord(actor, now);
  editLibrary(repo, (lines) => {
    for (const e of list) {
      const at = locateEntry(lines, e.id);
      if (at) lines.splice(at.start, at.end - at.start, ...entryLines({ ...e, state: to, ...word }));
    }
  });
  const updatedIds = list.map((e) => e.id);
  const names = list.map((e) => e.name);
  return done(repo, { file: rel, ids: updatedIds, names, count: updatedIds.length, state: to, by: actor.by, via: actor.via }, `Library: ${updatedIds.length} token(s) of ${rel} ${to === "active" ? "accepted" : "rejected"}`, actor);
}

// kondo library avoid <id> --to <id>: it exists, but use the other one (k10).
function avoidImpl(repo, { to = "", ...opts }) {
  const { actor, e, word } = decide(repo, { ...opts, what: "Marking to avoid" });
  const target = String(to || "").trim();
  if (!target) throw new Error(`Say which entry to use instead: kondo library avoid ${e.id} --to <id> --user-said "...".`);
  if (target === e.id) throw new Error("An entry cannot point to itself.");
  const pref = findEntry(readLibrary(repo), target);
  if (["rejected", "retired"].includes(pref.state)) throw new Error(`${target} is ${pref.state}; point to a live entry.`);
  if (pref.avoid) throw new Error(`${target} is itself marked to avoid (→ ${pref.avoid}); point to ${pref.avoid}.`);
  if (["rejected", "retired"].includes(e.state)) throw new Error(`${e.id} is ${e.state}.`);
  // Avoiding is the user's word on the entry: a proposal becomes an active "avoid" line.
  replaceEntry(repo, { ...e, state: "active", avoid: target, ...word });
  return done(repo, { id: e.id, avoid: target, by: actor.by, via: actor.via }, `Library ${e.id}: avoid, use ${target}`, actor);
}

// kondo library move <id> --path <file>: the file moved. On an active entry, a verified git rename or
// identical content hash needs no --user-said; without that proof, moving an active entry requires --user-said.
function moveImpl(repo, { id, path: file, userSaid, source = "cli", now = new Date() }) {
  requireLedger(repo);
  const actor = resolveActor({ source, userSaid });
  const lib = readLibrary(repo);
  const e = findEntry(lib, id);
  if (["rejected", "retired"].includes(e.state)) throw new Error(`${e.id} is ${e.state}.`);
  const rel = repoFile(repo, file);
  if (rel === e.path) throw new Error(`${e.id} already points to ${rel}.`);
  if (!isFoundation(e)) assertPairFree(lib, rel, e.fields.selector || "", e.id);
  if (e.state === "active" && actor.by !== "user" && !hasMoveProof(checkoutContext(repo), e.path, rel)) {
    throw new Error(userOnly(`Moving the active Library entry ${e.id} to ${rel} without a verified git rename or identical content`));
  }
  // The selector (2.4) goes along: it is part of the entry, not of the path.
  const next = relocated(repo, e, rel);
  if (actor.by === "user" && e.state === "active") Object.assign(next, userWord(actor, now));
  replaceEntry(repo, next);
  return done(repo, { id: e.id, path: rel, from: e.path, selector: e.fields.selector || "", by: actor.by, via: actor.via }, `Library ${e.id} moved: ${e.path} -> ${rel}`, actor);
}

// The entry pointing to rel; a foundation reads its position and value(s) again from there.
function relocated(repo, e, rel) {
  const next = { ...e, path: rel };
  if (isFoundation(e)) {
    const buf = readRepoFile(repo, rel);
    const st = buf ? scopedTokens(buf.toString("utf8"), rel, e.fields.scope ? [e.fields.scope] : []) : null;
    const tok = st?.tokens.find((t) => t.name === e.name);
    const any = st?.names.get(e.name);
    next.line = tok ? tok.line : any ? any.line : null;
    next.col = tok ? tok.col : null;
    if (tok) {
      next.fields = { ...e.fields, value: clipValue(tok.value).text };
      next.themeValues = clipThemes(tok.values);
    } else if (any) next.fields = { ...e.fields, value: clipValue(any.value).text };
  }
  return next;
}

// kondo library edit <id>: corrects an entry in place (2.4). A proposed entry is the agent's to edit and stays
// proposed. On an active entry, what it means (name, use for, not for, areas and its rules: must, must not,
// should, should not, never) needs the user's words; facts (path, selector, variants, states, appears) do not.
// --new-id only on a proposed entry that no "avoid →" cites. A list flag replaces that whole list; --clear
// empties a field.
const MEANING = new Set(["name", "use for", "not for", "areas", "must", "must not", "should", "should not", "never"]);
const CLEARABLE = { "use-for": "use for", "not-for": "not for", selector: "selector", variants: "variants", variant: "variants", states: "states", state: "states", must: "must", "must-not": "must not", should: "should", "should-not": "should not", never: "never", appears: "appears" };

function editImpl(repo, { id, name, useFor, notFor, path: file, selector, areas, newId, clear, userSaid, source = "cli", now = new Date(), ...usage }) {
  requireLedger(repo);
  const actor = resolveActor({ source, userSaid });
  const lib = readLibrary(repo);
  const e = findEntry(lib, id);
  if (["rejected", "retired"].includes(e.state)) throw new Error(`${e.id} is ${e.state}; only a proposed or active entry is edited.`);
  let next = { ...e, fields: { ...e.fields }, themeValues: { ...e.themeValues }, variants: [...e.variants], states: [...e.states], rules: [...e.rules], never: [...e.never], appears: [...e.appears], extra: [...e.extra] };
  const changed = new Set();
  const set = (key, before, after, apply) => {
    if (JSON.stringify(before) === JSON.stringify(after)) return;
    apply(after);
    changed.add(key);
  };
  const clears = (asList(clear) || []).map((c) => {
    const key = CLEARABLE[String(c).trim().toLowerCase()];
    if (!key) throw new Error(`--clear ${c}: use one of ${[...new Set(Object.keys(CLEARABLE))].join(", ")}.`);
    return key;
  });
  if (name !== undefined && isFoundation(e)) {
    throw new Error(`${e.id} is a foundation: its name is the CSS variable (${e.name}), which kondo reads from the file. A renamed variable comes in through kondo library tokens <file.css>; the old entry is then gone from code.`);
  }
  if (name !== undefined) {
    const c = cleanText(name, "--name", 80);
    if (!c) throw new Error("--name cannot be empty.");
    set("name", e.name, c, (v) => { next.name = v; });
  }
  for (const [key, val, label] of [["use for", useFor, "--use-for"], ["not for", notFor, "--not-for"]]) {
    const after = clears.includes(key) ? "" : val !== undefined ? cleanText(val, label) : undefined;
    if (after !== undefined) set(key, e.fields[key] || "", after, (v) => { next.fields[key] = v; });
  }
  if (areas !== undefined) set("areas", areasOf(e).join(", "), areaList(repo, areas).join(", "), (v) => { next.fields.areas = v; });
  const sel = clears.includes("selector") ? "" : selector !== undefined ? cleanSelector(selector, "--selector") : undefined;
  if (sel !== undefined) {
    if (isFoundation(e)) throw new Error(`${e.id} is a foundation: --selector is for components (a token outside :root uses kondo library tokens --scope).`);
    set("selector", e.fields.selector || "", sel, (v) => { next.fields.selector = v; });
  }
  if (file !== undefined) {
    const rel = repoFile(repo, file);
    if (rel !== e.path) {
      // The same rule as library move: on an active entry, the path is a fact only when git proves the move
      // (a recorded rename or identical content); otherwise it needs the user's words.
      if (e.state === "active" && actor.by !== "user" && !hasMoveProof(checkoutContext(repo), e.path, rel)) {
        throw new Error(userOnly(`Pointing the active Library entry ${e.id} to ${rel} without a verified git rename or identical content`));
      }
      next = { ...relocated(repo, next, rel) };
      changed.add("path");
    }
  }
  const u = usageFields(usage);
  for (const key of ["variants", "states", "never", "appears"]) {
    const after = clears.includes(key) ? [] : u[key];
    if (after !== undefined) set(key, e[key], after, (v) => { next[key] = v; });
  }
  for (const force of RULE_FORCES) {
    const after = clears.includes(force) ? [] : u[force];
    if (after === undefined) continue;
    const before = e.rules.filter((r) => r.force === force).map((r) => r.text);
    set(force, before, after, (v) => {
      next.rules = RULE_FORCES.flatMap((f) => (f === force ? v.map((text) => ({ force, text })) : next.rules.filter((r) => r.force === f)));
    });
  }
  if ((changed.has("variants") || changed.has("states") || changed.has("never") || changed.has("appears") || RULE_FORCES.some((f) => changed.has(f))) && isFoundation(e)) {
    throw new Error(`${e.id} is a foundation: variants, states, rules and appears are for components.`);
  }
  if (newId !== undefined && newId !== e.id) {
    if (e.state !== "proposed") throw new Error(`${e.id} is ${e.state}: only a proposed entry gets a new id (an active one may already be cited in cards, reports and chats).`);
    const citing = lib.entries.find((x) => x.avoid === e.id);
    if (citing) throw new Error(`${e.id} is cited by ${citing.id} (avoid → ${e.id}); its id stays.`);
    next.id = chosenId(lib, newId, "--new-id");
    changed.add("id");
  }
  if (!changed.size) throw new Error(`Nothing to change on ${e.id}: pass a flag with a new value (kondo library show ${e.id} shows the entry).`);
  const meaning = [...changed].filter((k) => MEANING.has(k));
  if (e.state === "active" && actor.by !== "user" && meaning.length) {
    throw new Error(userOnly(`Changing what the active Library entry ${e.id} means (${meaning.join(", ")})`));
  }
  if (!isFoundation(e) && (changed.has("path") || changed.has("selector"))) {
    assertPairFree(lib, next.path, next.fields.selector || "", e.id);
  }
  if (e.state === "active" && actor.by === "user") Object.assign(next, userWord(actor, now));
  editLibrary(repo, (lines) => {
    const at = locateEntry(lines, e.id);
    if (!at) throw new Error(`${e.id} not found in .kondo/library.md.`);
    lines.splice(at.start, at.end - at.start, ...entryLines(next));
  }, { renames: next.id !== e.id ? { [next.id]: e.id } : {} });
  const fields = [...changed];
  return done(repo, { id: next.id, ...(next.id !== e.id ? { oldId: e.id } : {}), state: next.state, changed: fields, by: actor.by, via: actor.via }, `Library ${e.id} edited: ${fields.join(", ")}${next.id !== e.id ? ` (new id ${next.id})` : ""}`, actor);
}

// kondo library remove <id>: the entry is retired (kept, so the history stays). An active entry is the
// user's: removing it needs their words. The agent may withdraw its own proposal.
function removeImpl(repo, { id, userSaid, source = "cli", now = new Date() }) {
  requireLedger(repo);
  const actor = resolveActor({ source, userSaid });
  const e = findEntry(readLibrary(repo), id);
  if (["rejected", "retired"].includes(e.state)) throw new Error(`${e.id} is ${e.state} already.`);
  if (e.state === "active" && actor.by !== "user") throw new Error(userOnly(`Removing the active Library entry ${e.id}`));
  replaceEntry(repo, { ...e, state: "retired", ...(actor.by === "user" ? userWord(actor, now) : {}) });
  return done(repo, { id: e.id, state: "retired", by: actor.by, via: actor.via }, `Library ${e.id} removed`, actor);
}

// kondo library use <id> --card <card>: the card reused the entry.
function useImpl(repo, { id, card }) {
  requireLedger(repo);
  if (!card) throw new Error(`Say which card reused it: kondo library use ${id || "<id>"} --card <card>.`);
  const c = cardId(repo, card);
  const e = findEntry(readLibrary(repo), id);
  if (["rejected", "retired"].includes(e.state)) throw new Error(`${e.id} is ${e.state}.`);
  const uses = listField(e.fields.uses);
  if (uses.includes(c)) return { ok: true, id: e.id, card: c, uses, changed: false };
  uses.push(c);
  replaceEntry(repo, { ...e, fields: { ...e.fields, uses: uses.join(", ") } });
  return done(repo, { id: e.id, card: c, uses, changed: true }, `Library ${e.id} reused by ${c}`, null);
}

// kondo library shot <id> --file <png> [--sha <commit>]: copies the screenshot to
// .kondo/refs/library/<id>@<sha>.png and records it on the entry.
function shotImpl(repo, { id, file, sha = "" }) {
  requireLedger(repo);
  const e = findEntry(readLibrary(repo), id);
  const src = path.resolve(String(file || ""));
  if (!file || !fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error(`--file ${file || ""} does not exist: pass the PNG the agent took.`);
  const bytes = fs.readFileSync(src);
  if (bytes.length < 8 || bytes.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") throw new Error(`${file} is not a PNG.`);
  let commit = String(sha || "").trim();
  if (commit && !/^[0-9a-f]{7,40}$/i.test(commit)) throw new Error(`Invalid --sha "${sha}". Use a commit sha (7 to 40 hex characters).`);
  if (!commit) commit = String(git(repo, ["rev-parse", "--short", "HEAD"]) || "").trim();
  if (!commit) throw new Error("No commit to name the screenshot after: pass --sha <commit>.");
  const rel = `refs/library/${e.id}@${commit.toLowerCase()}.png`;
  writeFileAtomic(safeTarget(repo, path.join(kondoPaths(repo).base, rel)), bytes);
  replaceEntry(repo, { ...e, fields: { ...e.fields, shot: rel, "shot commit": commit.toLowerCase() } });
  return done(repo, { id: e.id, shot: rel, sha: commit.toLowerCase(), file: `.kondo/${rel}` }, `Library ${e.id} screenshot ${rel}`, null);
}

// --- Board actions (server.mjs: POST /api/library/<id>) -----------------------------------------------
// The click is the user's word: every write is by=user via=board.
export const LIBRARY_ACTIONS = ["accept", "reject", "avoid", "move", "remove", "accept-all", "reject-all"];

export function boardLibraryAction(repo, id, body = {}) {
  if (typeof id !== "string" || !ID_RE.test(id)) throw new Error(`Invalid Library id "${id}".`);
  const action = String(body.action || "");
  const opts = { id, source: "ui" };
  // kondo 2.4: accept and reject carry the fingerprint of the proposal as displayed; it is checked under the
  // same lock as the write, so a click on a stale card (changed, or a reused id) approves nothing.
  if (action === "accept" || action === "reject") {
    if (typeof body.fingerprint !== "string" || !body.fingerprint) throw new Error(`Field "fingerprint" is required for "${action}": reload the board.`);
    return withWriteLock(repo, () => {
      const e = findEntry(libraryEntries(repo), id);
      if (entryFingerprint(e) !== body.fingerprint) throw new Error(`${id} changed on disk since the board showed it; nothing was ${action}ed. Reload the board and decide on what it shows now.`);
      return (action === "accept" ? acceptImpl : rejectImpl)(repo, opts);
    });
  }
  if (action === "avoid") return avoidLibrary(repo, { ...opts, to: body.to || "" });
  if (action === "move") return moveLibrary(repo, { ...opts, path: body.path || "" });
  if (action === "remove") return removeLibrary(repo, opts);
  if (action === "accept-all" || action === "reject-all") {
    if (!Array.isArray(body.ids) || !body.ids.length || body.ids.some((x) => typeof x !== "string" || !ID_RE.test(x))) {
      throw new Error(`Field "ids" must be a non-empty list of valid Library ids for "${action}".`);
    }
    if (!Array.isArray(body.fingerprints) || body.fingerprints.length !== body.ids.length || body.fingerprints.some((x) => typeof x !== "string" || !x)) {
      throw new Error(`Field "fingerprints" must list one fingerprint per id for "${action}": reload the board.`);
    }
    // Validate the id, its file, and every displayed batch id (and its fingerprint) under the same write lock as the write.
    return withWriteLock(repo, () => {
      const live = libraryEntries(repo);
      body.ids.forEach((x, i) => {
        const cur = live.entries.find((y) => y.id === x);
        if (cur && entryFingerprint(cur) !== body.fingerprints[i]) throw new Error(`${x} changed on disk since the board showed it; nothing was ${action === "accept-all" ? "accepted" : "rejected"}. Reload the board and decide on what it shows now.`);
      });
      const e = findEntry(readLibrary(repo), id);
      if (!isFoundation(e)) throw new Error(`${id} is a component; "${action}" is for the tokens of a CSS file.`);
      const file = String(body.file || "") || e.path;
      if (file !== e.path) throw new Error(`${id} is in ${e.path}, not in ${file}.`);
      return bulkImpl(repo, { file, ids: body.ids, to: action === "accept-all" ? "active" : "rejected", source: "ui" });
    });
  }
  throw new Error(`Field "action" must be ${LIBRARY_ACTIONS.join(", ")}.`);
}

// --- Text view (kondo library) ------------------------------------------------------------------------

export function formatLibraryText(view, section = "") {
  const lines = [];
  if (!section || section === "components") {
    lines.push(`Components (${view.components.length}):`);
    for (const c of view.components) {
      const tags = [c.isNew ? "new" : "", c.avoid ? `avoid → ${c.avoid}` : "", c.gone ? `GONE from code${c.goneReason === "selector" ? " (selector)" : ""}${c.movedTo ? `, moved to ${c.movedTo}?` : ""}` : "", c.shotStale ? "screenshot older than the component" : "", c.uses.length ? `${c.uses.length} use(s)` : ""].filter(Boolean);
      const use = [c.useFor ? `use for: ${c.useFor}` : "", c.notFor ? `not for: ${c.notFor}` : ""].filter(Boolean).join(" · ");
      lines.push(`  - ${c.id} · ${c.state} · ${c.path}${c.selector ? ` ${c.selector}` : ""} — ${c.name}${use ? ` · ${use}` : ""}${tags.length ? ` [${tags.join("; ")}]` : ""}`);
    }
  }
  if (!section || section === "foundations") {
    lines.push(`Foundations (${view.foundations.length}):`);
    for (const f of view.foundations) lines.push(`  - ${f.id} · ${f.kind} · ${f.state} — ${f.name}: ${f.value} (${f.file}${f.line ? `:${f.line}${f.col ? `:${f.col}` : ""}` : ""})${f.avoid ? ` [avoid → ${f.avoid}]` : ""}`);
  }
  if (view.pending.length) lines.push(`Waiting for the user: ${view.pending.length} (kondo pending)`);
  return lines.join("\n");
}

// --- Locked writers ----------------------------------------------------------------------------------

const locked = (impl) => (repo, ...args) => withWriteLock(repo, () => impl(repo, ...args));
export const addComponent = locked(addComponentImpl);
export const libraryTokens = locked(tokensImpl);
export const acceptLibrary = locked(acceptImpl);
export const rejectLibrary = locked(rejectImpl);
export const avoidLibrary = locked(avoidImpl);
export const moveLibrary = locked(moveImpl);
export const removeLibrary = locked(removeImpl);
export const useLibrary = locked(useImpl);
export const shotLibrary = locked(shotImpl);
export const editLibraryEntry = locked(editImpl);
export const acceptLibraryFile = locked((repo, o) => bulkImpl(repo, { ...o, to: "active" }));
export const rejectLibraryFile = locked((repo, o) => bulkImpl(repo, { ...o, to: "rejected" }));
