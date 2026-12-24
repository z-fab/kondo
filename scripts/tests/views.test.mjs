import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { brief, briefText, overview, statusText } from "../lib/views.mjs";
import { changeProject, init, readProject, readSection } from "../lib/project.mjs";
import { moveCard, note, setCard } from "../lib/actions.mjs";
import { checkCard } from "../lib/check.mjs";
import { bytes, putCard, tempRepo } from "./helpers.mjs";

const OK = { userSaid: "vale para tudo" };
const at = (day) => new Date(`${day}T12:00:00`);
const put = (repo, name, text) => {
  const file = path.join(repo, ".kondo", name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test("the summary shows at most three questions and three notices, with the total", (t) => {
  const repo = tempRepo(t);
  for (let i = 0; i < 5; i += 1) putCard(repo, `c${i}`, { status: "shaping", body: `## Open Questions\n- [ ] Question ${i}?` });
  const o = overview(repo, { now: at("2026-03-01") });
  const text = statusText(o);
  assert.equal(text.match(/^ {2}answer/gm).length, 3);
  assert.match(text, /5 open questions in all/);
  assert.equal(text.match(/stopped in shaping/g).length, 3);
  assert.match(text, /2 more \(kondo status --all\)/);
  assert.equal(statusText(o, { all: true }).match(/^ {2}answer/gm).length, 5);
});

test("the first question is the one that frees the most work", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a", { status: "idea", body: "## Open Questions\n- [ ] Idea?" });
  putCard(repo, "b", { status: "shaping", body: "## Open Questions\n- [ ] Alone?" });
  putCard(repo, "c", { status: "shaping", body: "## Open Questions\n- [ ] Holds another?" });
  putCard(repo, "d", { status: "idea", fields: { follows: "[c]" } });
  putCard(repo, "e", { status: "building", body: "## Open Questions\n- [ ] Stops the work?" });
  assert.deepEqual(overview(repo).questions.map((q) => q.id), ["e", "c", "b", "a"]);
});

test("a card is stopped after 14 days, never while paused, and comes back when the pause ends", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a", { status: "shaping" });
  const kinds = (day) => overview(repo, { now: at(day) }).alerts.map((a) => a.kind);
  assert.deepEqual(kinds("2026-01-15"), []);
  assert.deepEqual(kinds("2026-01-16"), ["stale"]);
  setCard(repo, { id: "a", pause: "waits for the cover", until: "2026-02-01", now: at("2026-01-16"), ...OK });
  assert.deepEqual(kinds("2026-01-31"), []);
  assert.deepEqual(kinds("2026-02-01"), ["back"]);
  put(repo, "config", "stale.days: 3\n");
  putCard(repo, "b", { status: "ready" });
  assert.deepEqual(kinds("2026-01-05"), ["stale"]);
});

test("finished work left in building is a notice in status and at the start of a session, until it is delivered", (t) => {
  const repo = tempRepo(t);
  const plan = (state) => `## Goal\nGo\n## Tasks\n- [x] one\n- [${state}] two\n## Tests\n- [x] a check — evidence: npm test → ok\n## Try it\n1. open it\n`;
  const kinds = () => overview(repo, { files: false }).alerts.map((a) => a.kind);
  putCard(repo, "a", { status: "building", design: "## Overview\nx\n## Out of scope\n- y\n", plan: plan("/") });
  assert.deepEqual(kinds(), []);
  put(repo, "cards/a/plan.md", plan("x"));
  assert.deepEqual(kinds(), ["finished"]);
  assert.match(statusText(overview(repo)), /Notices\n  a: every task is finished .*kondo move a review/);
  setCard(repo, { id: "a", blocked: "the test server is down" });
  assert.deepEqual(kinds(), []);
  setCard(repo, { id: "a", blocked: "" });
  moveCard(repo, { id: "a", to: "review", ref: "PR#1", note: "done" });
  assert.deepEqual(kinds(), []);
});

test("a project without index.md is read from its files, with nothing written", (t) => {
  const repo = tempRepo(t);
  put(repo, "config", "lang: pt\n");
  put(repo, "project/overview.md", "# Overview\n\n## Goal\nEnsinar.\n\n## For whom\n- Quem programa\n\n## Out of scope\n- Vídeo\n");
  put(repo, "project/rules.md", '# Rules\n\n- rabc · must · active · scope: all — Frases curtas.\n  from: x · said: "frases curtas"\n- rdef · should · active · scope: site — Sem sombra.\n- rghi · must · proposed · scope: all — Não vale.\n');
  put(repo, "project/practices.md", "# P\n- k01 · must · active · scope: all — Padrão.\n");
  put(repo, "project/architecture.md", `# Architecture\n\nIntro.\n\n## Data\nNo Git.\n### Backup\nDiário.\n\n## Modules\n${"- módulo\n".repeat(500)}`);
  put(repo, "project/personas.md", "# Personas\n\n<!-- vazio -->\n");
  putCard(repo, "a", { fields: { area: "site" }, design: "---\nuses:\n  - architecture#Data\n  - nope\n---\n## Overview\nx" });
  const before = bytes(repo);
  const p = readProject(repo);
  assert.equal(p.goal, "Ensinar.");
  assert.deepEqual(p.guidelines.map((g) => [g.id, g.quote]), [["rabc", "frases curtas"], ["rdef", ""]]);
  assert.deepEqual(p.sections.map((s) => s.slug), ["architecture", "overview", "rules"]);
  assert.equal(readSection(repo, "architecture", "data").text, "## Data\nNo Git.\n### Backup\nDiário.");
  const whole = readSection(repo, "architecture");
  assert.deepEqual([whole.text, whole.headings], ["# Architecture\n\nIntro.", ["Data", "Modules"]]);
  assert.ok(readSection(repo, "architecture", "", { full: true }).text.length > 3000);
  assert.throws(() => readSection(repo, "architecture", "nope"), /It has: Data, Backup, Modules/);
  assert.deepEqual(brief(repo, "a").project.guidelines.map((g) => g.id), ["rabc", "rdef"]);
  assert.match(checkCard(repo, "a").notices.map((n) => n.message).join(), /nope/);
  assert.deepEqual(bytes(repo), before);
});

test("the Project changes only with the user's words; the first change writes the index and keeps the old files", (t) => {
  const repo = tempRepo(t);
  put(repo, "project/overview.md", "# Overview\n\n## Goal\nTeach.\n");
  put(repo, "project/rules.md", '- rabc · must · active · scope: all — Short sentences.\n  from: x · said: "short"\n');
  assert.throws(() => changeProject(repo, { guideline: "Be kind" }), /user's decision/);
  const { guideline } = changeProject(repo, { guideline: "Be kind", ...OK });
  let p = readProject(repo);
  assert.deepEqual([p.exists, p.goal, p.guidelines.map((g) => g.text)], [true, "Teach.", ["Short sentences.", "Be kind."]]);
  assert.match(fs.readFileSync(path.join(repo, ".kondo/project/rules.md"), "utf8"), /rabc/);
  changeProject(repo, { newSection: "voice", title: "Voice", when: "writing for the user", ...OK });
  const own = changeProject(repo, { guideline: "No slang", section: "voice", ...OK }).guideline;
  changeProject(repo, { guideline: "Be kind and brief", replaces: guideline, ...OK });
  changeProject(repo, { retire: "rabc", ...OK });
  p = readProject(repo);
  assert.deepEqual(p.guidelines.map((g) => [g.section, g.text]), [["", "Be kind and brief."], ["voice", "No slang."]]);
  // A guideline of a section holds for the cards whose Design uses it.
  putCard(repo, "a", { design: "---\nuses:\n  - voice\n---\n## Overview\nx" });
  putCard(repo, "b", {});
  assert.ok(brief(repo, "a").project.guidelines.some((g) => g.id === own));
  assert.ok(!brief(repo, "b").project.guidelines.some((g) => g.id === own));
  note(repo, { id: "a", text: "Slang in this card", decision: true, exception: `^${own}`, ...OK });
  assert.match(briefText(brief(repo, "a")), /\[exception to \^/);
  assert.throws(() => note(repo, { id: "a", text: "x", decision: true, exception: "^zzzz", ...OK }), /no guideline/);
});

test("init twice changes nothing, refreshes an old block of AGENTS.md and keeps the rest", (t) => {
  const repo = tempRepo(t);
  fs.writeFileSync(path.join(repo, "AGENTS.md"), "# Mine\n\n<!-- kondo -->\nold\n<!-- /kondo -->\n\n## After\n");
  init(repo, { lang: "pt" });
  const agents = fs.readFileSync(path.join(repo, "AGENTS.md"), "utf8");
  assert.match(agents, /^# Mine\n\n<!-- kondo -->\n## kondo[\s\S]*<!-- \/kondo -->\n\n## After\n$/);
  const before = bytes(repo);
  init(repo);
  assert.deepEqual(bytes(repo), before);
  assert.equal(readProject(repo).lang, "pt");
});
