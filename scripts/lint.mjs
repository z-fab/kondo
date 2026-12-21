import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveInsideRepo } from "./core.mjs";
import { readLibrary, tokenScopeOf } from "./library.mjs";

const CSS = new Set([".css", ".scss", ".sass", ".less"]);
const MARKUP = new Set([".astro", ".svelte", ".vue", ".html"]);
const MAX_FILE_SIZE = 2 * 1024 * 1024;
const IDENT = "[a-zA-Z0-9_\\p{L}-]";
const ESCAPE = String.raw`\\(?:[\da-fA-F]{1,6}[\t ]?|[^\n])`;
const CLASS = new RegExp(`\\[[^\\]]*\\]|${ESCAPE}|(\\.(?:-?(?:[a-zA-Z_\\p{L}]|${ESCAPE}|\\x01)|--)(?:${IDENT}|${ESCAPE}|\\x01)*)`, "gu");
const IDENT_EDGE = new RegExp(`^(?:${IDENT}|[\\\\\\x01])`, "u");
const TOKEN = new RegExp(`^(--${IDENT}+)\\s*:`, "u");
const PREPROCESSOR_TOKEN = new RegExp(`^([$@]${IDENT}+)\\s*:`, "u");
const DECLARATION = /^(?:[\w-]+|[$@][\w-]+)\s*:/;
const COLOR = /(?<![\w-])(?:#(?:[\da-f]{8}|[\da-f]{6}|[\da-f]{4}|[\da-f]{3})(?![\w-])|(?:rgba?|hsla?|oklch)\()/gi;

function git(cwd, args, { missing = false, differences = false } = {}) {
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", ...args], {
      cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    if (differences && error.status === 1) return error.stdout;
    if (missing && [1, 128].includes(error.status)) return "";
    throw error;
  }
}

function diffBase(repo, base, fallback) {
  const commit = (ref) => git(repo, ["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`], { missing: true }).trim();
  let warning;
  if (base) {
    const resolved = commit(base);
    if (resolved) return { resolved };
    if (!fallback) throw new Error(`Unknown Library lint base "${base}".`);
    warning = `Stored Library lint base "${base}" is unavailable. Used the default diff base.`;
  }
  const head = commit("HEAD");
  if (head) {
    for (const ref of ["refs/heads/main", "refs/heads/master", "refs/remotes/origin/HEAD", "refs/remotes/origin/main", "refs/remotes/origin/master"]) {
      if (!commit(ref)) continue;
      const mergeBase = git(repo, ["merge-base", head, ref], { missing: true }).trim();
      if (mergeBase) return { resolved: mergeBase, warning };
    }
  }
  return { resolved: head, warning };
}

function readStyleFile(file) {
  const { O_RDONLY, O_NONBLOCK, O_NOFOLLOW } = fs.constants;
  const fd = fs.openSync(file, O_RDONLY | O_NONBLOCK | O_NOFOLLOW);
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return undefined;
    if (stat.size > MAX_FILE_SIZE) return null;
    const bytes = Buffer.allocUnsafe(stat.size);
    let length = 0;
    while (length < bytes.length) {
      const read = fs.readSync(fd, bytes, length, bytes.length - length, null);
      if (!read) break;
      length += read;
    }
    // A concurrent append must not turn a partial snapshot into the input to lint.
    const size = fs.fstatSync(fd).size;
    if (size > MAX_FILE_SIZE) return null;
    if (size !== length) return undefined;
    return bytes.subarray(0, length);
  } finally {
    fs.closeSync(fd);
  }
}

function* checkoutFiles(repo, base, skipped) {
  const files = git(repo, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]).split("\0");
  const baseline = new Map();
  const renamed = new Map();
  if (base) {
    for (const row of git(repo, ["ls-tree", "-rlz", base]).split("\0")) {
      const match = row.match(/^100(?:644|755) blob ([\da-f]+) +([\d]+)\t([\s\S]+)$/);
      if (match) baseline.set(match[3], { oid: match[1], size: Number(match[2]) });
    }
    const paths = git(repo, ["diff", "--cached", "--relative", "--name-status", "-z", "--diff-filter=R",
      "--find-renames", "--no-ext-diff", "--no-textconv", base, "--"]).split("\0");
    for (let i = 0; i + 2 < paths.length; i += 3) renamed.set(paths[i + 2], paths[i + 1]);
  }
  let temp;
  const root = fs.realpathSync(repo);
  try {
    for (const file of [...new Set(files)].filter(Boolean).sort()) {
      const ext = path.extname(file).toLowerCase();
      if ((!CSS.has(ext) && !MARKUP.has(ext)) || file.startsWith(".kondo/")) continue;
      const target = path.join(repo, file);
      let bytes;
      try {
        if (!fs.lstatSync(target, { throwIfNoEntry: false })?.isFile()) continue;
        const abs = fs.realpathSync(target);
        if (abs !== path.join(root, file)) continue;
        bytes = readStyleFile(abs);
      } catch (error) {
        if (["ENOENT", "ENOTDIR", "ELOOP"].includes(error.code)) continue;
        throw error;
      }
      const beforePath = renamed.get(file) || file;
      const blob = baseline.get(beforePath);
      if (bytes === null || (bytes && blob?.size > MAX_FILE_SIZE)) {
        skipped.push(file);
        continue;
      }
      if (!bytes) continue;
      if (blob?.size === bytes.length) {
        const digest = createHash(blob.oid.length === 64 ? "sha256" : "sha1")
          .update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
        if (digest === blob.oid) continue;
      }
      const src = bytes.toString("utf8").replace(/\r\n/g, "\n");
      if (src.includes("\0")) continue;
      let added = null;
      if (blob) {
        const before = git(repo, ["cat-file", "blob", `${base}:./${beforePath}`]).replace(/\r\n/g, "\n");
        if (before === src) continue;
        // Diff raw snapshots outside the project so Git cannot run a worktree clean filter.
        temp ||= fs.mkdtempSync(path.join(os.tmpdir(), "kondo-lint-"));
        fs.writeFileSync(path.join(temp, "before"), before);
        fs.writeFileSync(path.join(temp, "after"), src);
        const patch = git(temp, ["diff", "--no-index", "--no-ext-diff", "--no-textconv", "--no-color", "--text",
          "--unified=0", "--inter-hunk-context=0", "--", "before", "after"], { differences: true });
        added = new Set();
        for (const [, start, length = "1"] of patch.matchAll(/^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/gm)) {
          for (let i = 0; i < Number(length); i += 1) added.add(Number(start) + i);
        }
        if (!added.size) continue;
      }
      yield { file, ext, src, added };
    }
  } finally {
    if (temp) fs.rmSync(temp, { recursive: true, force: true });
  }
}

const blank = (text) => text.replace(/[^\n]/g, " ");

function* styleBlocks(src, ext) {
  if (CSS.has(ext)) {
    yield { text: src, offset: 0, ext };
    return;
  }
  if (ext === ".astro") src = src.replace(/^---[\t ]*\n(?:[^\n]*\n)*?---[\t ]*(?=\n|$)/, blank);
  // Skip comments, raw-text elements and complete opening tags, including quoted attributes.
  const tags = /<!--[\s\S]*?(?:-->|$)|<(style|script|textarea|title)\b((?:"[^"]*"|'[^']*'|[^'">])*)(?<!\/)>([\s\S]*?)<\/\1\s*>|<[a-z][\w:-]*\b(?:"[^"]*"|'[^']*'|[^'">])*?>/gi;
  for (const match of src.matchAll(tags)) {
    const [, tag, attrs, text] = match;
    if (tag?.toLowerCase() !== "style") continue;
    const lang = attrs.match(/\blang\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    const offset = match.index + "<style".length + attrs.length + 1;
    yield { text, offset, ext: lang ? `.${(lang[1] || lang[2] || lang[3]).toLowerCase()}` : ".css" };
  }
}

function maskCss(src, ext) {
  const strings = /"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'/y;
  const literals = /\/\*[\s\S]*?(?:\*\/|$)|\burl\(\s*(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(?:\\.|[^)'"])*?)\s*\)|['"]/;
  const preprocessors = /\/\/[^\n]*|[#@]\{/;
  const tokens = new RegExp(ext === ".css" ? literals.source : `${literals.source}|${preprocessors.source}`, "gi");
  let code = "";
  let selectors = "";
  let end = 0;
  let match;
  while ((match = tokens.exec(src))) {
    const index = match.index;
    code += src.slice(end, index);
    selectors += src.slice(end, index);
    let value = match[0];
    if (value === "'" || value === '"') {
      strings.lastIndex = index;
      value = strings.exec(src)?.[0] || value;
      selectors += value;
      code += blank(value);
    } else if (value === "#{" || value === "@{") {
      const interpolation = /[{}"'\\]/g;
      interpolation.lastIndex = index + 2;
      let depth = 1;
      let part;
      while (depth && (part = interpolation.exec(src))) {
        if (part[0] === "{") depth += 1;
        else if (part[0] === "}") depth -= 1;
        else if (part[0] === "\\") interpolation.lastIndex += 1;
        else {
          strings.lastIndex = part.index;
          if (strings.exec(src)) interpolation.lastIndex = strings.lastIndex;
        }
      }
      value = src.slice(index, depth ? src.length : interpolation.lastIndex);
      const masked = value.replace(/[^\n]/g, "\x01");
      selectors += masked;
      code += masked;
    } else {
      selectors += blank(value);
      code += blank(value);
    }
    end = index + value.length;
    tokens.lastIndex = end;
  }
  return { code: code + src.slice(end), selectors: selectors + src.slice(end) };
}

function* topLevelDelimiters(code, delimiters, groups = 0) {
  for (let i = 0; i < code.length; i += 1) {
    const char = code[i];
    if (char === "\\") {
      i += 1;
      continue;
    }
    if (char === "(" || char === "[") groups += 1;
    if (char === ")" || char === "]") groups = Math.max(0, groups - 1);
    if (!groups && delimiters.includes(char)) yield i;
  }
  return groups;
}

function* braceStatements(code) {
  let start = 0;
  for (const end of topLevelDelimiters(code, "{};")) {
    yield { start, end, char: code[end] };
    start = end + 1;
  }
  yield { start, end: code.length, char: ";" };
}

function* sassStatements(code) {
  const lines = [];
  let start = 0;
  for (const line of code.split("\n")) {
    if (line.trim()) lines.push({ start, end: start + line.length, indent: line.match(/^[\t ]*/)[0].length, text: line.trim() });
    start += line.length + 1;
  }
  const indents = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    while (indents.length && line.indent <= indents.at(-1)) {
      indents.pop();
      yield { start: line.start, end: line.start, char: "}" };
    }
    let end = line.end;
    const declaration = /^(?:[\w-]+|[$@][\w-]+):\s+\S/.test(line.text);
    let unclosed = topLevelDelimiters(line.text, "").next().value;
    while (lines[i + 1]) {
      if (!lines[i].text.endsWith(",") && !unclosed && !(declaration && lines[i + 1].indent > line.indent)) break;
      i += 1;
      end = lines[i].end;
      unclosed = topLevelDelimiters(lines[i].text, "", unclosed).next().value;
    }
    const block = lines[i + 1]?.indent > line.indent;
    if (block) indents.push(line.indent);
    yield { start: line.start, end, char: block ? "{" : ";" };
  }
}

function* classMatches(selector) {
  // Skip attributes, escape sequences outside classes, and dynamic class names.
  for (const match of selector.matchAll(CLASS)) {
    if (match[1] && !match[0].includes("\x01")) yield match;
  }
}

function selectorParts(raw, code = maskCss(raw, ".css").code) {
  const parts = [];
  let start = 0;
  for (const end of [...topLevelDelimiters(code, ","), code.length]) {
    const value = raw.slice(start, end);
    parts.push({ text: value.trim(), start: start + value.search(/\S|$/) });
    start = end + 1;
  }
  return parts;
}

function* neverMatches(selector, rule) {
  for (let at = selector.indexOf(rule); at !== -1; at = selector.indexOf(rule, at + rule.length)) {
    if (IDENT_EDGE.test(rule) && IDENT_EDGE.test(selector[at - 1] || "")) continue;
    if (IDENT_EDGE.test(rule.at(-1)) && IDENT_EDGE.test(selector[at + rule.length] || "")) continue;
    yield at;
  }
}

function nestedSelector(part, start, refs, parent) {
  let text = "";
  let cursor = 0;
  const pieces = [];
  const inherited = [];
  const append = (end) => {
    if (end <= cursor) return;
    pieces.push({ from: text.length, to: text.length + end - cursor, offset: start + cursor, local: true });
    text += part.slice(cursor, end);
  };
  for (const ref of refs) {
    append(ref.index);
    const from = text.length;
    for (const piece of parent.pieces) {
      pieces.push({ from: from + piece.from, to: from + piece.to, offset: piece.offset, local: false });
    }
    text += parent.text;
    inherited.push({ from, to: text.length });
    cursor = ref.index + 1;
  }
  append(part.length);
  return { text, pieces, inherited, scopeEligible: parent.scopeEligible };
}

function* neverFindings(selector, never, changedLine) {
  for (const rule of never) {
    for (const from of neverMatches(selector.text, rule)) {
      const to = from + rule.length;
      if (selector.inherited.some((part) => part.from <= from && to <= part.to)) continue;
      let inheritedLine = 0;
      let localLine = 0;
      for (const piece of selector.pieces) {
        const start = Math.max(from, piece.from);
        const length = Math.min(to, piece.to) - start;
        if (length <= 0) continue;
        const line = changedLine(piece.offset + start - piece.from, length);
        if (piece.local && line) {
          localLine = line;
          break;
        }
        inheritedLine ||= line;
      }
      const line = localLine || inheritedLine;
      if (line) yield { kind: "never", line, text: rule };
    }
  }
}

function* colorMatches(value) {
  const pattern = new RegExp(COLOR);
  let match;
  while ((match = pattern.exec(value))) {
    const color = match[0].endsWith("(") ? colorCall(value, match.index) : match[0];
    pattern.lastIndex = match.index + color.length;
    if (!/\bvar\(\s*--/i.test(color)) yield { color, index: match.index };
  }
}

function* cssFindings({ text, offset, ext }, never, colors, tokenScopes, changedLine) {
  const { code, selectors } = maskCss(text, ext);
  const scopes = [{ selectors: [], token: false }];
  const statements = ext === ".sass" ? sassStatements(code) : braceStatements(code);
  for (const { start, end, char } of statements) {
    const chunk = code.slice(start, end);
    const index = start + chunk.search(/\S|$/);
    const value = chunk.trim();
    const location = (relative, span) => changedLine(offset + index + relative, span);
    if (char === "{") {
      const selector = !/^[@$]|^[\w-]+:\s*$/.test(value);
      const parent = scopes.at(-1);
      if (selector) {
        for (const match of classMatches(value)) {
          const line = location(match.index, match[0].length);
          if (line) yield { kind: "new-class", line, text: match[0] };
        }
        const raw = selectors.slice(index, end);
        const resolved = [];
        for (const part of selectorParts(raw, code.slice(index, end))) {
          const nesting = /\\[^\n]|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|(&)/g;
          const refs = [...part.text.matchAll(nesting)].filter((m) => m[1]);
          const start = offset + index + part.start;
          if (!refs.length || !parent.selectors.length) {
            resolved.push(nestedSelector(part.text, start, [], { scopeEligible: !parent.selectors.length }));
            continue;
          }
          for (const outer of parent.selectors) {
            resolved.push(nestedSelector(part.text, start, refs, outer));
          }
        }
        for (const candidate of resolved) yield* neverFindings(candidate, never, changedLine);
        const token = resolved.every((candidate) => candidate.scopeEligible) &&
          Boolean(tokenScopeOf([resolved.map((candidate) => candidate.text).join(", ")], tokenScopes));
        scopes.push({ selectors: resolved, token });
      } else {
        // At-rules group the current scope. Nested property namespaces start their own.
        scopes.push(value.startsWith("@") ? parent : { selectors: [], token: false });
      }
      continue;
    }
    const decl = value.match(DECLARATION);
    if (decl) {
      const topLevelToken = scopes.length === 1 && ext !== ".css" && CSS.has(ext) && value.match(PREPROCESSOR_TOKEN);
      const tokenScope = scopes.at(-1).token || topLevelToken;
      const token = topLevelToken || value.match(TOKEN);
      if (token && tokenScope) {
        const line = location(0, token[1].length);
        if (line) yield { kind: "new-token", line, text: token[1] };
      }
      if (colors && !tokenScope) {
        for (const { color, index: at } of colorMatches(value.slice(decl[0].length))) {
          const line = location(decl[0].length + at, color.length);
          if (line) yield { kind: "loose-color", line, text: color.replace(/\s+/g, " ") };
        }
      }
    }
    if (char === "}" && scopes.length > 1) scopes.pop();
  }
}

function colorCall(value, start) {
  let depth = 0;
  let end = value.indexOf("(", start);
  do {
    if (value[end] === "(") depth += 1;
    if (value[end] === ")") depth -= 1;
    end += 1;
  } while (end < value.length && depth);
  return value.slice(start, end);
}

function styleFields(entry) {
  const result = {};
  for (const line of entry.extra || []) {
    const match = line.trim().match(/^(selector|variants|states|never):\s*(.+)$/i);
    if (match) (result[match[1].toLowerCase()] ||= []).push(match[2]);
  }
  // Older readers preserve unrecognized continuation lines in extra.
  const merged = { ...result, ...entry.fields };
  // kondo 2.4 readers parse the usage lines into structured fields.
  const pairs = (xs, key) => (Array.isArray(xs) && xs.length ? xs.map((x) => `${x.name}=${x[key]}`).join(" · ") : undefined);
  const variants = pairs(entry.variants, "selector");
  const states = pairs(entry.states, "trigger");
  if (variants) merged.variants = variants;
  if (states) merged.states = states;
  if (Array.isArray(entry.never) && entry.never.length) merged.never = entry.never;
  return merged;
}

const list = (value) => [value ?? []].flat().flatMap((part) => String(part).split(/\s+·\s+/)).filter(Boolean);
const triggers = (value) => list(value).map((part) => part.slice(part.indexOf("=") + 1));
const words = (value) => String(value).replace(/([a-z\d])([A-Z])/g, "$1 $2").normalize("NFD")
  .replace(/\p{M}/gu, "").toLowerCase().match(/[\p{L}\d]+/gu) || [];

function matchEntries(entries, text) {
  const terms = words(text);
  const normal = terms.join("");
  return entries.map(({ id, names, terms: entryTerms }) => ({
    id, score: names.includes(normal) ? terms.length + 1 : terms.filter((term) => entryTerms.has(term)).length,
  })).filter(({ score }) => score).sort((a, b) => b.score - a.score || a.id.localeCompare(b.id))
    .slice(0, 3).map(({ id }) => id);
}

function lintEntries(repo) {
  resolveInsideRepo(repo, ".kondo/library.md");
  return readLibrary(repo).entries.map((entry) => {
    const fields = styleFields(entry);
    return {
      id: entry.id, name: entry.name, kind: entry.kind, state: entry.state, useFor: fields["use for"],
      selectors: list(fields.selector), variants: triggers(fields.variants), states: triggers(fields.states),
      variantHints: list(fields.variants),
      never: list(fields.never), scope: entry.kind !== "component" ? fields.scope || "" : "",
    };
  });
}

export function libraryLintCriteria(repo) {
  return lintEntries(repo).map(({ name, kind, state, selectors, variants, states, never, scope }) =>
    JSON.stringify([kind === "component" ? "" : name, kind === "color", state, selectors.sort(),
      variants.sort(), states.sort(), never.sort(), scope])).sort().join("\n");
}

export function libraryLint(repo, { diff = false, base, fallback = false } = {}) {
  const { resolved, warning } = diff ? diffBase(repo, base, fallback) : { resolved: "" };
  const registeredClasses = new Set();
  const registeredTokens = new Set();
  const tokenScopes = new Set();
  const never = new Set();
  let colors = false;
  const search = lintEntries(repo).filter(({ state }) => !["rejected", "retired"].includes(state)).map((entry) => {
    const scopes = entry.scope ? selectorParts(entry.scope).map((part) => part.text).filter(Boolean) : [];
    for (const scope of scopes) tokenScopes.add(scope);
    for (const rule of entry.never) never.add(rule);
    for (const selector of [...entry.selectors, ...entry.variants, ...entry.states, ...entry.never, ...scopes]) {
      for (const match of classMatches(maskCss(selector, ".css").code)) registeredClasses.add(match[0]);
    }
    if (entry.kind !== "component") registeredTokens.add(entry.name);
    if (entry.kind === "color" && entry.state === "active") colors = true;
    const values = [entry.id, entry.name, entry.useFor, ...entry.selectors, ...entry.variantHints];
    return { id: entry.id, names: values.map((value) => words(value ?? "").join("")), terms: new Set(values.flatMap((value) => words(value ?? ""))) };
  });
  const files = [];
  const skipped = [];
  const findings = [];
  const scopes = [...tokenScopes];
  for (const { file, src, ext, added } of checkoutFiles(repo, resolved, skipped)) {
    files.push(file);
    const starts = [0, ...Array.from(src.matchAll(/\n/g), (match) => match.index + 1)];
    const lineAt = (offset) => {
      let low = 0;
      let high = starts.length;
      while (low + 1 < high) {
        const mid = (low + high) >>> 1;
        if (starts[mid] <= offset) low = mid;
        else high = mid;
      }
      return low + 1;
    };
    const changedLine = (offset, length) => {
      const first = lineAt(offset);
      if (!added) return first;
      const last = lineAt(offset + length - 1);
      for (let line = first; line <= last; line += 1) if (added.has(line)) return line;
      return 0;
    };
    const seen = new Set();
    for (const block of styleBlocks(src, ext)) {
      for (const finding of cssFindings(block, never, colors, scopes, changedLine)) {
        const { kind, line, text } = finding;
        if (kind === "new-class" && registeredClasses.has(text)) continue;
        if (kind === "new-token" && registeredTokens.has(text)) continue;
        const key = JSON.stringify([kind, line, text]);
        if (seen.has(key)) continue;
        seen.add(key);
        const similar = kind === "new-class" || kind === "new-token" ? matchEntries(search, text) : [];
        findings.push({ kind, file, line, text, similar });
      }
    }
  }
  return { base: resolved, files, findings, skipped, ...(warning ? { warning } : {}) };
}
