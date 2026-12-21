// Text form of `kondo brief` (briefItem): used by the CLI and embedded in the board's Agent brief.
const clip = (text, max = 160) => (String(text).length > max ? `${String(text).slice(0, max - 1)}…` : String(text));

export function formatBriefText(res) {
  const s = res.state;
  const age = s.age.since ? `${s.age.days}d (since ${s.age.since})` : "since: unknown";
  // The first line says what is outdated and the command that fixes it (or "Up to date").
  const lines = [
    res.alert.text,
    `${res.id} — ${res.title}`,
    `Stage: ${s.stage} · ${age}${s.area ? ` · area: ${s.area}` : ""}${s.progress.total ? ` · ${s.progress.done}/${s.progress.total} tasks` : ""}${s.plan.tests.total ? ` · ${s.plan.tests.passed}/${s.plan.tests.total} tests` : ""}${s.mergedInto ? ` · merged into ${s.mergedInto}` : ""}`,
  ];
  if (s.hold) lines.push("Hold: " + s.hold + (s.resumeWhen ? " · resume when " + s.resumeWhen : ""));
  if (s.rework) lines.push("Rework " + s.rework + (!s.inRework && ["review", "done"].includes(s.stage) ? " delivered" : ""));
  if (s.checkoutChanged) lines.push("Checkout changed since verification.");
  const decision = (e) => {
    if (e.question) return `${clip(e.question, 46)} → ${clip(e.text, 110)}`;
    const split = e.text.indexOf(" -> ");
    return split > 0
      ? `${clip(e.text.slice(0, split), 46)} → ${clip(e.text.slice(split + 4), 110)}`
      : clip(e.text);
  };
  const why = (e) => e.why ? ` — why: ${e.why}` : "";
  if (s.next) lines.push(`Next: ${clip(s.next)}`);
  if (s.blocked) lines.push(`Blocked: ${clip(s.blocked)}`);
  if (s.design.exists) lines.push(`Design: ${s.design.file} (design_seq ${s.design.seq} of seq ${s.seq}${s.design.updated ? `, ${s.design.updated}` : ""})`);
  else lines.push(`Design: none yet (kondo shape ${res.id} writes ${s.design.file})`);
  if (s.plan.exists) lines.push(`Plan: ${s.plan.file} (plan_seq ${s.plan.seq}${s.plan.freshness ? `, ${s.plan.freshness}` : ""})`);
  else if (!["idea", "shaping"].includes(s.stage)) lines.push(`Plan: none (kondo plan ${res.id} writes ${s.plan.file})`);
  if (res.delivered) {
    const rest = res.delivered.followUps.map((f) => `${f.id}${f.pending ? " (link pending)" : ""}`).join(", ");
    lines.push(`Delivered: scope of the Design up to seq ${res.delivered.seq}${rest ? `; the rest continues in ${rest}` : ""}`);
  }
  const more = (n) => (n ? [`  … +${n} older (kondo recall / show)`] : []);
  const blocks = {
    questions: () => [`Open questions (${res.questions.shown.length + res.questions.more}):`, ...res.questions.shown.map((q) => `  - ${clip(q.text)}${q.options.length ? ` [${q.options.join(" | ")}]` : ""}`), ...more(res.questions.more)],
    decisions: () => [`Decisions (${res.decisions.shown.length + res.decisions.more}):`, ...res.decisions.shown.map((e) => `  - ${e.date || "-"} ${decision(e)}${why(e)}${e.id ? ` ^${e.id}` : ""}`), ...more(res.decisions.more)],
    watches: () => [`Watches (${res.watches.shown.length + res.watches.more}):`, ...res.watches.shown.map((e) => `  - ${clip(e.text)}${e.id ? ` ^${e.id}` : ""}`), ...more(res.watches.more)],
  };
  for (const key of res.order) {
    const block = blocks[key]();
    if (block.length > 1) lines.push(...block);
  }
  if (res.context.length) lines.push("Context from linked cards:", ...res.context.map((c) => `  - ${c.card} (${c.rel}): ${c.type === "decision" ? decision(c) : clip(c.text)}${why(c)}${c.id ? ` ^${c.id}` : ""}`));
  if (res.held?.length) lines.push("Related holds:", ...res.held.map((h) => `  - ${h.text}`));
  return lines.join("\n");
}
