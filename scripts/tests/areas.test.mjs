import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { paths, readAreas, readCard, readCards } from "../lib/store.mjs";
import { changeProject, guidelinesFor, readProject } from "../lib/project.mjs";
import { createCard, setCard } from "../lib/actions.mjs";
import { brief, briefText, overview } from "../lib/views.mjs";
import { checkAll, checkCard } from "../lib/check.mjs";
import { main } from "../lib/cli.mjs";
import { bytes, putCard, tempRepo } from "./helpers.mjs";

const lines = `- site | Website | Public pages | blue | circle
- app | Application
- voice | Voice
- group | Group | | | | grouping
- old | Old | | | | retired
- both | Both | | | | retired | grouping
- unused | Unused
`;
const site = "## Goal\nInform.\n## Scope\nArticles.\n## Out of scope\nAds.\n## Guidelines\n- Include links.\n";
const app = "## Objetivo\nLer.\n## Escopo\nTextos.\n## Fora do escopo\nVídeos.\n## Termina quando\nHouver leitores.\n## Diretrizes\n- Usar títulos.\n";
const voice = "## Goal\n<!-- later -->\n## Scope\nWriting.\n## Ends when\nSoon.\n## Guidelines\n- Be direct.\n";
const section = (repo, slug, text) => fs.writeFileSync(path.join(paths(repo).project, `${slug}.md`), text);
function setup(t, files = { site, app, voice }) {
  const repo = tempRepo(t);
  fs.writeFileSync(paths(repo).areas, lines);
  fs.mkdirSync(paths(repo).project);
  section(repo, "index", ["## Guidelines", "- Be clear.", "## Sections", ...Object.keys(files).map((s) => `- [${s}](${s}.md) — read when: needed`)].join("\n"));
  for (const [slug, text] of Object.entries(files)) section(repo, slug, text);
  return repo;
}

async function run(repo, ...args) {
  let out = "", err = "";
  const code = await main([...args, "--repo", repo], { out: (s) => (out += s), err: (s) => (err += s) });
  assert.equal(code, 0, err || out);
  return args.includes("--json") ? JSON.parse(out) : out;
}

test("only listed sections with a goal define areas, in either language", (t) => {
  const repo = setup(t);
  section(repo, "unused", site);
  const before = bytes(repo);
  assert.deepEqual(readAreas(repo).map((a) => [a.grouping, a.retired]), [
    [false, false], [false, false], [false, false], [true, false], [false, true], [true, true], [false, false],
  ]);
  const p = readProject(repo);
  assert.deepEqual(p.sections.map((s) => [s.slug, s.area]), [["site", true], ["app", true], ["voice", undefined]]);
  assert.deepEqual(p.areas.map((a) => a.slug), readAreas(repo).map((a) => a.slug));
  assert.deepEqual(p.areas[0], { slug: "site", name: "Website", purpose: "Public pages", defined: true, grouping: false, retired: false,
    epic: false, goal: "Inform.", scope: "Articles.", out: "Ads.", ends: "", file: ".kondo/project/site.md" });
  assert.deepEqual(p.areas[1], { slug: "app", name: "Application", purpose: "", defined: true, grouping: false, retired: false,
    epic: true, goal: "Ler.", scope: "Textos.", out: "Vídeos.", ends: "Houver leitores.", file: ".kondo/project/app.md" });
  for (const a of p.areas.slice(2)) assert.deepEqual([a.defined, a.epic, a.goal, a.scope, a.out, a.ends, a.file], [false, false, "", "", "", "", ""]);
  assert.deepEqual(bytes(repo), before);
});

test("without an index the old files still hold, and without areas a section stays ordinary", (t) => {
  const repo = tempRepo(t);
  fs.mkdirSync(paths(repo).project);
  section(repo, "overview", site);
  fs.writeFileSync(paths(repo).areas, "- overview | Overview\n");
  const old = readProject(repo);
  assert.equal(old.goal, "Inform.");
  assert.equal(old.sections[0].area, undefined);
  assert.equal(old.areas[0].defined, false);
  const plain = tempRepo(t);
  fs.mkdirSync(paths(plain).project);
  section(plain, "index", "## Sections\n- [Site](site.md)");
  section(plain, "site", site);
  assert.deepEqual(readProject(plain).areas, []);
  assert.equal(readProject(plain).sections[0].area, undefined);
});

test("scalar, inline and block areas read in order without rewriting a card", (t) => {
  const repo = setup(t);
  for (const [id, area] of [["a", "site"], ["b", "[site, app, site]"], ["c", "\n  - site\n  - app\n  - site"], ["d", ""], ["e", "[app]"]]) putCard(repo, id, { fields: { area } });
  const before = bytes(repo);
  assert.deepEqual(readCards(repo).map((c) => [c.area, c.areas]), [["site", ["site"]], ["site", ["site", "app"]], ["site", ["site", "app"]], ["", []], ["app", ["app"]]]);
  assert.deepEqual(bytes(repo), before);
  // A write changes only the lines it is about.
  setCard(repo, { id: "e", title: "Edited" });
  assert.match(fs.readFileSync(readCard(repo, "e").files.card, "utf8"), /^area: \[app\]$/m);
});

test("new and set take repeated areas and set replaces or clears all of them", async (t) => {
  const repo = setup(t);
  await run(repo, "new", "one", "--title", "One", "--area", "site", "--area", "app", "--area", "site");
  const raw = () => fs.readFileSync(readCard(repo, "one").files.card, "utf8");
  assert.match(raw(), /^area:\n  - site\n  - app\n[^ ]/m);
  await run(repo, "set", "one", "--area", "app", "--area", "group");
  assert.deepEqual(readCard(repo, "one").areas, ["app", "group"]);
  await run(repo, "set", "one", "--area", "site", "--area", "site");
  assert.match(raw(), /^area: site$/m);
  await run(repo, "set", "one", "--area", "");
  assert.deepEqual(readCard(repo, "one").areas, []);
  createCard(repo, { id: "two", title: "Two", area: "app", via: "board" });
  assert.equal(readCard(repo, "two").doc.data.area, "app");
  setCard(repo, { id: "two", area: "site", via: "board" });
  assert.equal(readCard(repo, "two").doc.data.area, "site");
  const before = bytes(repo);
  for (const slug of ["old", "unknown"]) {
    const area = ["site", slug];
    assert.throws(() => createCard(repo, { id: "bad", title: "Bad", area }), new RegExp(slug));
    assert.throws(() => setCard(repo, { id: "two", area }), new RegExp(slug));
  }
  assert.deepEqual(bytes(repo), before);
});

test("area rules follow membership, ordinary sections follow citations and old scopes match any area", (t) => {
  const repo = setup(t);
  section(repo, "rules", "- r123 · should · active · scope: app, old — Short.\n");
  const project = readProject(repo);
  const rules = (input) => guidelinesFor(project, input).map((g) => g.text);
  assert.deepEqual(rules({ area: "site" }), ["Be clear.", "Include links."]);
  // A Design may still cite the area of others.
  assert.deepEqual(rules({ area: "site", uses: ["app"] }), ["Be clear.", "Include links.", "Usar títulos."]);
  assert.deepEqual(rules({ areas: ["voice", "app"] }), ["Be clear.", "Usar títulos.", "Short."]);
  assert.deepEqual(rules({ uses: ["voice#Scope"] }), ["Be clear.", "Be direct."]);
  assert.deepEqual(rules({ areas: ["site", "app"] }), ["Be clear.", "Include links.", "Usar títulos.", "Short."]);
});

test("new area sections start with local headings and a comment about the optional end", async (t) => {
  for (const lang of ["en", "pt"]) {
    const repo = setup(t, {});
    fs.writeFileSync(paths(repo).config, `lang: ${lang}\n`);
    const pt = lang === "pt";
    const options = { userSaid: "Add it" };
    assert.throws(() => changeProject(repo, { newSection: "site" }), /user's decision/);
    assert.throws(() => changeProject(repo, { newSection: "other", ...options }), /--title and --when/);
    await run(repo, "project", "--new-section", "site", "--user-said", "Add it");
    const s = readProject(repo).sections[0];
    assert.equal(s.title, "Website");
    assert.equal(s.when, pt ? "trabalhar num cartão desta área" : "working on a card of this area");
    const raw = fs.readFileSync(path.join(repo, s.file), "utf8");
    assert.deepEqual(raw.match(/^## .+$/gm), pt ? ["## Objetivo", "## Escopo", "## Fora do escopo", "## Diretrizes"] : ["## Goal", "## Scope", "## Out of scope", "## Guidelines"]);
    assert.match(raw, pt ? /<!-- .*Termina quando.* -->/ : /<!-- .*Ends when.* -->/);
    assert.equal(readProject(repo).areas[0].defined, false);
    section(repo, "site", raw.replace(/## (Goal|Objetivo)/, "$&\nInform."));
    assert.equal(readProject(repo).areas[0].epic, false);
    section(repo, "app", "Keep this file.");
    changeProject(repo, { newSection: "app", title: "Custom", when: "editing", ...options });
    assert.equal(readProject(repo).sections[1].when, "editing");
    assert.equal(await run(repo, "project", "app"), "Keep this file.\n");
  }
});

test("the brief brings area context and rules in addition to the cited sections", async (t) => {
  const repo = setup(t);
  putCard(repo, "one", { fields: { area: "[app, site, voice, group, old]" }, design: "---\nuses:\n  - voice\n---\n" });
  const before = bytes(repo);
  const b = await run(repo, "brief", "one", "--json");
  assert.equal(b.area, "app");
  const areas = readProject(repo).areas;
  assert.deepEqual(b.areas, [areas[1], areas[0], ...areas.slice(2, 5)]);
  assert.deepEqual(b.project.guidelines.map((g) => g.section), ["", "site", "app", "voice"]);
  assert.deepEqual(b.project.sections.map((s) => s.slug), ["voice"]);
  const text = await run(repo, "brief", "one");
  assert.match(text, /area app, site, voice, group, old/);
  assert.match(text, /Application \(app\)[\s\S]*Goal: Ler\.[\s\S]*Scope: Textos\.[\s\S]*Out of scope: Vídeos\.[\s\S]*Ends when: Houver leitores\.[\s\S]*Website \(site\)/);
  assert.equal(text.match(/Ends when:/g).length, 1);
  assert.match(text, /\[area app\] Usar títulos\./);
  assert.match(text, /\[area site\] Include links\./);
  assert.doesNotMatch(text, /\[area voice\]|kondo project site/);
  assert.match(text, /Project wins.*explicit exception.*two areas disagree.*show both.*user choose/);
  assert.equal(text.match(/is not defined/g).length, 1);
  assert.match(text, /voice.*is not defined.*Propose defining.*user.*grouping.*\.kondo\/areas.md/);
  assert.deepEqual(bytes(repo), before);
});

test("the brief clips each text alone and only explains precedence for area rules", (t) => {
  const repo = setup(t, { site: ["Goal", "Scope", "Out of scope", "Ends when"].map((h) => `## ${h}\n${"x".repeat(700)}tail`).join("\n") });
  putCard(repo, "one", { fields: { area: "site" } });
  const b = brief(repo, "one");
  const text = briefText(b);
  assert.equal(b.areas[0].ends.length, 704);
  assert.equal(text.match(/x{599}…/g).length, 4);
  assert.match(text, /kondo project site/);
  assert.doesNotMatch(text, /tail|exception|disagree/);
  section(repo, "site", site + "## Ends when\n<!-- no condition -->\n");
  assert.match(briefText(brief(repo, "one")), /Ends when: all its cards are done/);
});

test("project separates areas and keeps individual headings readable", async (t) => {
  const repo = setup(t);
  const text = await run(repo, "project");
  assert.match(text, /Areas .*\n.*site.*Website\n.*app.*Application/);
  assert.match(text, /Sections .*\n.*voice — read when/);
  assert.doesNotMatch(text, /(site|app) — read when/);
  assert.equal(await run(repo, "project", "app", "Fora do escopo"), "## Fora do escopo\nVídeos.\n");
});

test("check names undefined areas once, warns for each unknown slug and still succeeds", async (t) => {
  const repo = setup(t);
  putCard(repo, "one", { status: "idea", fields: { area: "[site, group, old]" } });
  // An area with no card yet counts too.
  assert.match(checkAll(repo).warnings.map((w) => w.message).join("|"), /^areas with no goal written: voice, unused\. /);
  putCard(repo, "two", { status: "idea", fields: { area: "[voice, missing, absent]" } });
  putCard(repo, "three", { status: "idea", fields: { area: "[voice, unused]" } });
  const all = await run(repo, "check", "--json");
  const warnings = all.warnings.filter((w) => w.code === "area_undefined");
  assert.equal(warnings.length, 1);
  assert.equal(warnings[0].id, "");
  assert.match(warnings[0].message, /voice, unused/);
  assert.doesNotMatch(warnings[0].message, /site|old|missing|absent|group,|, group/);
  assert.deepEqual(all.warnings.filter((w) => w.code === "area").map((w) => w.id), ["two", "two"]);
  assert.ok(!checkCard(repo, "one").notices.some((n) => n.code === "area_undefined"));
  const two = await run(repo, "check", "two");
  assert.match(two, /voice/);
  assert.match(two, /missing/);
  assert.match(two, /absent/);
  assert.doesNotMatch(two, /unused/);
});

test("an epic needs done cards and no open card in any position, ignoring archives and merges", async (t) => {
  const epic = site + "## Ends when\n";
  const repo = setup(t, { site: epic, app, voice, group: site, old: epic, unused: epic });
  const alerts = () => overview(repo).alerts.filter((a) => a.kind === "epic");
  assert.deepEqual(alerts(), []);
  putCard(repo, "past", { status: "archived", fields: { area: "[app, site, unused]" } });
  assert.deepEqual(alerts(), []);
  const parent = putCard(repo, "one", { status: "done", fields: { area: "[site, app, voice, group, old]" } });
  putCard(repo, "two", { status: "done", fields: { area: "site" } });
  const merged = path.join(parent, "merged");
  fs.mkdirSync(merged);
  for (const [id, status, area] of [["child", "idea", "site"], ["other", "done", "unused"]]) {
    const dir = putCard(repo, id, { status, fields: { area } });
    fs.renameSync(dir, path.join(merged, id));
  }
  const both = alerts();
  assert.deepEqual(both.map((a) => [a.id, a.area]), [["", "site"], ["", "app"]]);
  assert.match(both[0].text, /can be closed.*user's OK/);
  assert.match(both[1].text, /Check whether.*"Houver leitores\."/);
  assert.doesNotMatch(both[1].text, /ended|can be closed/);
  assert.deepEqual(overview(repo, { cards: readCards(repo, { merged: true }) }).alerts.filter((a) => a.kind === "epic"), both);
  assert.match(await run(repo, "status"), /Houver leitores/);
  putCard(repo, "next", { status: "idea", fields: { area: "[group, site]" } });
  assert.deepEqual(alerts().map((a) => a.area), ["app"]);
  putCard(repo, "open", { status: "shaping", fields: { area: "app" } });
  assert.deepEqual(alerts(), []);
});

test("the notice of an epic is one short line, whatever its text has", (t) => {
  const repo = setup(t, { site: `## Goal\nInform.\n## Ends when\nFirst line.\n\nSecond line ${"long ".repeat(100)}\n` });
  putCard(repo, "one", { status: "done", fields: { area: "site" } });
  const [notice] = overview(repo).alerts.filter((a) => a.kind === "epic");
  assert.match(notice.text, /First line\. Second line/);
  assert.ok(!notice.text.includes("\n") && notice.text.length < 400);
});
