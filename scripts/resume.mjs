// Read-only handoff since the last session (or --since). No LLM; derives signals from the ledger.
import {
  readChanges, readItem, readItems, readAllActivity, readPlan, docState, cardAlert, designChangesSince, scopeSeq,
  defaultResumeSince, parseSinceSpec, todayIso, matchingAnswer, staleNextIssue, evidenceRenewalNeeded, ackResumeCursor,
} from "./core.mjs";
import { dodView } from "./dod.mjs";

function decisionLineView(e) {
  if (e.question) return { id: e.id, text: `${e.question} → ${e.text}`, date: e.date };
  return { id: e.id, text: e.text, date: e.date };
}

// Memory and Log dates are local days (todayIso), so the cut is the local day of the window start.
const localDay = (iso) => todayIso(new Date(iso));

function userDecisionsSince(item, sinceIso) {
  const cut = localDay(sinceIso);
  return item.memory.filter((e) => !e.struck && e.type === "decision" && e.by === "user" && e.date >= cut)
    .map(decisionLineView);
}

// A rework request is read from the card Log (in git, full text), not the local activity cache:
// "- <day>: review -> building <attribution> — <note>; rework N started (...)".
const REWORK_LOG_RE = /^(?:-\s+)?(\d{4}-\d{2}-\d{2}):\s+review -> building\b.*? — (.*?);?\s*rework (\d+) started\b/;

function adjustmentsSince(item, events, sinceIso) {
  const out = [];
  const cut = localDay(sinceIso);
  for (const line of item.log || []) {
    const m = String(line).match(REWORK_LOG_RE);
    if (m && m[1] >= cut) out.push({ kind: "rework", text: m[2].trim() || `rework ${m[3]}`, at: m[1], round: Number(m[3]) });
  }
  for (const e of events) {
    if (e.item !== item.id || e.ts <= sinceIso) continue;
    if (e.action === "step" && String(e.summary || "").startsWith("Task added:")) {
      out.push({ kind: "task", text: e.summary.replace(/^Task added:\s*/, ""), at: e.ts });
    }
  }
  return out;
}

function testReady(t) {
  if (t.kept) return true;
  if (t.stale) return false;
  return Boolean(t.done && t.evidence);
}

function attentionPoints(repo, item, plan, activity) {
  const points = [];
  for (const t of plan.tests) {
    if (t.stale) points.push({ code: "stale_test", text: `evidence of "${t.text}" must be renewed (stale from round ${t.stale.round})` });
    else if (item.status === "building" && t.evidence && evidenceRenewalNeeded(repo, t.evidence)) {
      points.push({ code: "evidence_renewal", text: `evidence of "${t.text}" may need renewal` });
    }
  }
  const staleNext = staleNextIssue(repo, item, null, activity);
  if (staleNext?.answered) points.push({ code: "answered_next", text: `next mentions an answered question (^${staleNext.answered})` });
  else if (staleNext) points.push({ code: "stale_next", text: "next is older than the latest Plan or step change" });
  if (item.hold) points.push({ code: "hold", text: `on hold · ${item.hold}${item.resumeWhen ? ` · resume when ${item.resumeWhen}` : ""}` });
  return points;
}

function suggestedAction(item, plan, alert, answered, pendingDesign, attention) {
  if (item.mergedInto) return `Continue in ${item.mergedInto}`;
  if (item.hold) return `Resume when: ${item.resumeWhen || item.hold}`;
  if (["archived", "done"].includes(item.status)) return "Closed";
  if (item.blocked) return `Unblock or update blocked · ${item.blocked}`;
  if (item.checkoutChanged) return "Verify the delivery again (checkout changed)";
  if (item.openQuestions.length) return `Await answer · ${item.openQuestions[0]}`;
  if (pendingDesign.length && item.status === "building" && item.inRework) return "Consolidate the Design and update the round tasks";
  if (pendingDesign.length) return "Consolidate the Design";
  if (!alert.ok && alert.text.startsWith("OUTDATED")) {
    return alert.text.startsWith("OUTDATED: consolidate") ? "Consolidate the Design and sync the Plan before re-delivering" : "Update the outdated Design or Plan";
  }
  if (answered) return `Update next — question already answered (^${answered})`;
  const renew = attention.find((p) => p.code === "stale_test" || p.code === "evidence_renewal");
  if (renew && item.status === "building") return "Renew test evidence for this round";
  if (item.status === "review") return "Await user review";
  if (item.status === "ready") return "Move to building when execution is approved";
  if (item.status === "building") {
    if (!plan.tasks.length) return "Add tasks for this rework round";
    const task = plan.tasks.find((t) => t.doing) || plan.tasks.find((t) => !t.done);
    if (task) return item.next || task.text;
    if (!plan.tests.length) return "Define tests for this round";
    const test = plan.tests.find((t) => !testReady(t));
    if (test) return `Verify and record evidence · ${test.text}`;
    return "Verify the complete delivery and submit for review";
  }
  return item.next || (item.status === "idea" ? "Await user acceptance" : "Consolidate the Design and Plan");
}

function buildCard(repo, item, sinceIso, activity) {
  const docs = docState(repo, item);
  const plan = readPlan(repo, item.id);
  const alert = cardAlert(repo, item, docs);
  const answered = matchingAnswer(item);
  const covered = scopeSeq(item);
  const pendingDesign = designChangesSince(item, Math.max(docs.design.seq, covered)).map(decisionLineView);
  const decisions = userDecisionsSince(item, sinceIso);
  const adjustments = adjustmentsSince(item, activity, sinceIso);
  const attention = attentionPoints(repo, item, plan, activity);
  const recent = activity.filter((e) => e.item === item.id && e.ts > sinceIso);
  const suggested = suggestedAction(item, plan, alert, answered, pendingDesign, attention);
  return {
    id: item.id,
    title: item.title,
    status: item.status,
    hold: item.hold,
    resumeWhen: item.resumeWhen,
    rework: item.rework,
    inRework: item.inRework,
    delivery: item.delivery,
    checkoutChanged: item.checkoutChanged,
    next: item.next,
    blocked: item.blocked,
    progress: item.progress,
    tests: plan.tests,
    alert,
    since: { decisions, adjustments, pendingDesign, attention },
    possibleAnsweredNext: answered,
    suggested,
    action: suggested,
    recent: recent.slice(-3),
    recentCount: recent.length,
    // kondo 2.2: the rows of the Definition of done of a card in building and what is missing.
    dod: item.status === "building" && !item.mergedInto ? dodView(repo, item) : null,
  };
}

export function resume(repo, { id, since, ack = false, now = new Date() } = {}) {
  const sinceIso = since ? parseSinceSpec(since, now) : defaultResumeSince(repo, now);
  if (ack) ackResumeCursor(repo, now);
  const inbox = readChanges(repo);
  const activity = readAllActivity(repo);
  const unread = inbox.events.filter((e) => !id || e.item === id);
  const targets = new Set(unread.map((e) => e.item));
  const order = ["building", "review", "ready", "shaping", "idea", "done", "archived"];
  const items = id ? [readItem(repo, id)] : readItems(repo)
    .filter((i) => targets.has(i.id) || i.hold || i.checkoutChanged || i.status === "building" || i.status === "review" ||
      (i.status === "shaping" && i.openQuestions.length) || i.status === "ready" ||
      activity.some((e) => e.item === i.id && e.ts > sinceIso))
    .sort((a, b) => Number(targets.has(b.id)) - Number(targets.has(a.id)) || order.indexOf(a.status) - order.indexOf(b.status) ||
      (a.rank ?? Infinity) - (b.rank ?? Infinity) || a.id.localeCompare(b.id));
  const cards = items.map((item) => buildCard(repo, item, sinceIso, activity));
  return {
    ok: true,
    since: sinceIso,
    sinceLabel: since ? "custom window" : "last session",
    unreadUiChanges: unread.length,
    ackedAt: ack ? (now instanceof Date ? now : new Date(now)).toISOString() : null,
    cards,
  };
}

export function formatResume(res) {
  const lines = [`Resume · since ${res.sinceLabel} (${res.since}) · ${res.unreadUiChanges} unread board updates` +
    (res.unreadUiChanges ? " (kondo changes)" : "")];
  if (!res.cards.length) lines.push("No active handoff. See kondo status --all for the full board.");
  for (const c of res.cards) {
    const head = `${c.title} · ${c.status}${c.inRework ? ` · Rework ${c.rework}` : c.rework ? ` · rework ${c.rework}` : ""}`;
    const counts = [
      c.since.decisions.length ? `${c.since.decisions.length} new decision${c.since.decisions.length > 1 ? "s" : ""}` : "",
      c.since.adjustments.length ? `${c.since.adjustments.length} adjustment${c.since.adjustments.length > 1 ? "s" : ""} requested` : "",
      c.since.pendingDesign.length ? `${c.since.pendingDesign.length} decision${c.since.pendingDesign.length > 1 ? "s" : ""} not in the Design` : "",
    ].filter(Boolean);
    lines.push("", head);
    lines.push(counts.length ? `  Since last session: ${counts.join(" · ")}` : "  Since last session: no new decisions or adjustments");
    if (c.since.attention.length) lines.push(`  Attention: ${c.since.attention.map((a) => a.text).join(" · ")}`);
    lines.push(`  Suggested: ${c.suggested}`);
    if (!c.alert.ok && c.action !== c.alert.text) lines.push("  " + c.alert.text);
    if (c.delivery) lines.push(`  Delivery: ${c.delivery}${c.checkoutChanged ? " (changed)" : ""}`);
    if (c.dod) {
      const missing = c.dod.rows.filter((r) => r.state !== "pass" && r.state !== "waived").map((r) => `${r.row} ${r.state}`);
      lines.push(`  Definition of done: ${c.dod.state} (check ${c.dod.check} of ${c.dod.maxChecks}, round ${c.dod.round})${missing.length ? ` · missing: ${missing.join(", ")}` : " · every row passes"}`);
    }
    if (res.cards.length === 1 && c.tests.length) {
      for (const t of c.tests) {
        const ev = t.done && t.evidence ? `${t.evidence.command} → ${t.evidence.result}` : "pending";
        lines.push(`    ${t.text} · ${ev}`);
      }
    }
    if (c.recentCount > c.recent.length) lines.push(`  … ${c.recentCount - c.recent.length} earlier updates`);
    for (const e of c.recent) lines.push("  " + e.ts.slice(0, 16) + " [" + e.source + "] " + e.summary);
  }
  return lines.join("\n");
}

/** Compact summary for SessionStart hook (bounded lines). */
export function formatResumeCompact(res, { maxCards = 5, maxLines = 12 } = {}) {
  const lines = [];
  const slice = res.cards.slice(0, maxCards);
  for (const c of slice) {
    const bits = [];
    if (c.since.decisions.length) bits.push(`${c.since.decisions.length} decisions`);
    if (c.since.adjustments.length) bits.push(`${c.since.adjustments.length} adjustments`);
    if (c.since.pendingDesign.length) bits.push(`${c.since.pendingDesign.length} not in Design`);
    const att = c.since.attention[0]?.text;
    const line = `${c.id}: ${bits.join(", ") || "quiet"}${att ? ` · ${att}` : ""} → ${c.suggested}`;
    lines.push(line.length > 200 ? `${line.slice(0, 199)}…` : line);
    if (lines.length >= maxLines) break;
  }
  if (res.cards.length > slice.length) lines.push(`… +${res.cards.length - slice.length} more (kondo resume)`);
  return lines.join("\n");
}