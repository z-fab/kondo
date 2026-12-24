// Compares how two versions read the same project. Reads only.
//   node scripts/tests/compare.mjs --old <folder of kondo 2.x> <repo> [<repo> ...]
//   node scripts/tests/compare.mjs --old <folder> --golden <repo>    prints the old reading as JSON
import path from "node:path";
import { pathToFileURL } from "node:url";
import { readCards, stageSince } from "../lib/store.mjs";
import { memoryOf, openQuestions } from "../lib/memory.mjs";
import { readDesign, readPlan } from "../lib/docs.mjs";

const line = (m) => ({ id: m.id, date: m.date, text: m.text, by: m.by, quote: m.quote, seq: m.seq });

export function snapshot(repo) {
  return Object.fromEntries(readCards(repo, { merged: true }).map((c) => {
    const plan = readPlan(c);
    const memory = memoryOf(c);
    const design = readDesign(repo, c);
    return [c.id, {
      status: c.status, title: c.title, summary: c.summary, hold: c.hold, delivery: c.delivery, mergedInto: c.mergedInto, since: stageSince(c),
      decisions: memory.filter((m) => m.kind === "decision").map(line), notes: memory.filter((m) => m.kind === "note").map(line),
      questions: openQuestions(c).map((q) => q.text), log: c.log.length,
      tasks: plan.tasks.map((t) => [t.text, t.state === "done" || t.state === "skipped"]), tests: plan.tests.map((t) => t.text),
      design: design.exists, designBehind: design.exists && design.uncovered.length > 0,
    }];
  }));
}

export async function oldSnapshot(repo, plugin) {
  const core = await import(pathToFileURL(path.resolve(plugin, "scripts/core.mjs")));
  return Object.fromEntries(core.readItems(repo, { merged: true }).map((c) => {
    const plan = core.readPlan(repo, c.id);
    const docs = core.docState(repo, c);
    return [c.id, {
      status: c.status, title: c.title, summary: c.summary, hold: c.hold, delivery: c.delivery, mergedInto: c.mergedInto, since: c.stageSince,
      decisions: c.memory.filter((m) => m.type === "decision").map(line), notes: c.memory.filter((m) => m.type !== "decision").map(line),
      questions: c.openQuestions, log: c.log.length,
      tasks: plan.tasks.map((t) => [t.text, t.done]), tests: plan.tests.map((t) => t.text),
      design: docs.design.exists, designBehind: docs.design.outdated,
    }];
  }));
}

export function differences(before, after) {
  const out = [];
  for (const id of new Set([...Object.keys(before), ...Object.keys(after)])) {
    for (const key of new Set([...Object.keys(before[id] || {}), ...Object.keys(after[id] || {})])) {
      const [a, b] = [before[id]?.[key], after[id]?.[key]].map((v) => JSON.stringify(v));
      if (a !== b) out.push({ id, key, before: a, after: b });
    }
  }
  return out;
}

export const totals = (s) => {
  const all = Object.values(s);
  const count = (key) => all.reduce((n, c) => n + c[key].length, 0);
  return { cards: all.length, decisions: count("decisions"), notes: count("notes"), questions: count("questions"), tasks: count("tasks"), tests: count("tests") };
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const old = args.splice(args.indexOf("--old"), 2)[1];
  if (args[0] === "--golden") console.log(JSON.stringify(await oldSnapshot(args[1], old), null, 1));
  else {
    for (const repo of args) {
      const [before, after] = [await oldSnapshot(repo, old), snapshot(repo)];
      const diff = differences(before, after);
      console.log(path.basename(repo), JSON.stringify(totals(after)), diff.length ? `${diff.length} difference(s)` : "same reading");
      for (const d of diff.slice(0, 20)) console.log(" ", d.id, d.key, d.before?.slice(0, 200), "=>", d.after?.slice(0, 200));
      if (diff.length) process.exitCode = 1;
    }
  }
}
