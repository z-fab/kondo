#!/usr/bin/env node
// Hooks for Claude Code. They run inside this process and never break a session.
//   session-start  gives the state of the product, with no Git and always with some text
//   pre-tool-use   keeps card files for the kondo commands (they carry the user's words)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const emit = (hookEventName, fields) => process.stdout.write(`${JSON.stringify({ hookSpecificOutput: { hookEventName, ...fields } })}\n`);
const NEXT = "Before working on a card run `kondo brief <id>`; before opening a new subject, `kondo recall \"<subject>\"`.";

async function sessionStart(input) {
  const { findRoot } = await import("../lib/store.mjs");
  const root = findRoot(input.cwd || process.cwd());
  if (!root) return;
  let text;
  try {
    const { overview, statusText } = await import("../lib/views.mjs");
    text = statusText(overview(root, { files: false }), { name: path.basename(root) });
  } catch (error) {
    text = `The summary could not be made (${String(error?.message || error).split("\n")[0].slice(0, 200)}). Run \`kondo check\`.`;
  }
  emit("SessionStart", { additionalContext: `State of the product in ${root}/.kondo (kondo):\n${text}\n\n${NEXT}` });
}

// cards/<id>/<id>.md, or cards/<a>/merged/<b>/<b>.md from an older kondo.
export function isCardFile(rel) {
  const parts = rel.split("/");
  if (parts[0] !== "cards" || parts.length < 3 || parts.length % 2 === 0) return false;
  for (let i = 2; i < parts.length - 1; i += 2) if (parts[i] !== "merged") return false;
  return parts.at(-1) === `${parts.at(-2)}.md`;
}

function real(file) {
  for (let at = file, rest = []; ; rest = [path.basename(at), ...rest], at = path.dirname(at)) {
    try {
      return path.join(fs.realpathSync.native(at), ...rest);
    } catch {
      if (path.dirname(at) === at) return file;
    }
  }
}

function preToolUse(input) {
  const file = input.tool_input?.file_path || input.tool_input?.path;
  if (typeof file !== "string" || !file) return;
  const asked = path.resolve(input.cwd || process.cwd(), file);
  // The same file has other names: through a link, or in capital letters where the disk ignores them.
  const guarded = [asked, real(asked)].some((full) => {
    const parts = full.toLowerCase().split(path.sep);
    const at = parts.lastIndexOf(".kondo");
    return at >= 0 && isCardFile(parts.slice(at + 1).join("/"));
  });
  if (!guarded) return;
  emit("PreToolUse", {
    permissionDecision: "deny",
    permissionDecisionReason: "The card file keeps the user's words and its history: only the kondo commands write it (kondo note, ask, answer, set, move). design.md and plan.md, next to it, are yours to edit; then run kondo check <id>.",
  });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const input = JSON.parse(fs.readFileSync(0, "utf8") || "{}");
    if (process.argv[2] === "session-start") await sessionStart(input);
    if (process.argv[2] === "pre-tool-use") preToolUse(input);
  } catch {
    /* a hook never breaks the session */
  }
}
