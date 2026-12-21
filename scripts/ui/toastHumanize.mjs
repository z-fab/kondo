// Error toasts read as sentences: the server's messages often end with the CLI command that fixes the
// problem (for the agent). On the board that command confuses, so each sentence loses the command part
// (a known "kondo <command>", quoted or in parentheses) and the words left dangling before it; the other
// sentences of the message stay.
const KONDO_COMMANDS = "init|status|show|new|set|ask|answer|step|test|note|capture|inbox|recall|brief|approve|shape|plan|link|merge|focus|move|area|check|resume|changes|ui|serve|library|project|rule|term|persona|dod|journey|finding|arch|pending|readme";
const COMMAND_RE = new RegExp(`["'\`]?\\bkondo\\s+(?:${KONDO_COMMANDS})\\b`, "i");

function cleanSentence(sentence) {
  let text = sentence;
  // Parenthesized groups that hold a command go away whole.
  text = text.replace(/\s*\(([^()]*)\)/g, (all, inner) => (COMMAND_RE.test(inner) ? "" : all));
  const at = text.search(COMMAND_RE);
  if (at >= 0) text = text.slice(0, at);
  text = text.replace(/\s{2,}/g, " ").trim();
  for (let prev = ""; prev !== text; ) {
    prev = text;
    text = text.replace(/(?:^|\s)(?:use|run|with|try|via|or|and|then|it|first|e\.g\.)\s*[:,;]?$/i, "").replace(/[\s:,;"'`(]+$/, "").trim();
  }
  if (!text) return "";
  return /[.!?]$/.test(text) ? text : `${text}.`;
}

export function humanizeToastError(msg) {
  if (typeof msg !== "string" || !msg) return msg;
  const sentences = msg.replace(/\s+/g, " ").trim().split(/(?<=[.!?])\s+(?=[A-Z"“0-9])/);
  const kept = sentences.map(cleanSentence).filter(Boolean);
  return kept.length ? kept.join(" ") : msg.trim();
}
