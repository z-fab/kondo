import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { boardData } from "../lib/board.mjs";
import { paths } from "../lib/store.mjs";
import { language } from "../ui/words.mjs";
import { S, boardHtml, cardHtml, filterHtml, icon, memoryHits, memoryHtml, projectHtml, search, sheetHtml, summaryHtml, use } from "../ui/screens.mjs";
import { putCard, tempRepo } from "./helpers.mjs";

function setup(t) {
  const repo = tempRepo(t);
  const p = paths(repo);
  fs.writeFileSync(p.areas, `- old | Past | | | | retired
- site | Site | Pages | teal | square
- move | Move "<img>" | Import | amber | triangle
- tags | Tags | | | | grouping
- help | Help
- later | Later
`);
  fs.mkdirSync(p.project);
  const write = (slug, text) => fs.writeFileSync(path.join(p.project, `${slug}.md`), text);
  write("index", `## Guidelines
- General rule
## Sections
- [Site details](site.md)
- [Move details](move.md)
- [Ordinary](help.md)
- [Later details](later.md)
`);
  write("site", "## Goal\nStay available. [Rules](#guidelines)\n");
  write("move", `## Goal
**Import** <script> & keep records.
## Scope
- [Shared card](../cards/shared/shared.md)
## Out of scope
- *History*
## Ends when
The old site is **off**.
## Guidelines
- 2026-01-04: [guideline] Keep <img> safe. (user, chat "never <erase>") ^g123
`);
  write("help", "## Scope\nOrdinary text.");
  write("later", "## Goal\nExpand.\n## Ends when\n");
  return repo;
}

function draw(repo) {
  Object.assign(S, { page: "board", q: "", area: "*", grouped: false, ideas: true, archived: true, section: "", tab: "overview", memory: { kind: "", card: "", old: false, more: 60 } });
  use(boardData(repo));
}
const article = (slug) => {
  S.section = slug;
  return projectHtml().split("<article>")[1];
};
const strip = (slug) => {
  S.area = slug;
  return boardHtml().split('<div class="work">')[0];
};

test("the model keeps ordered areas, the section, its Markdown and its links for Design citations", (t) => {
  const repo = setup(t);
  putCard(repo, "shared", { fields: { area: "[site, move]" }, design: "---\nuses:\n  - move#Scope\n---\n" });
  draw(repo);
  const card = S.by.get("shared");
  assert.deepEqual([card.area, card.areas], ["site", ["site", "move"]]);
  const area = S.model.areas.find((a) => a.slug === "move");
  const section = S.model.project.sections.find((s) => s.slug === "move");
  assert.equal(section.area, true);
  assert.deepEqual([area.color, area.shape, area.purpose, area.defined, area.epic, area.file], ["amber", "triangle", "Import", true, true, ".kondo/project/move.md"]);
  assert.deepEqual([area.goal, area.scope, area.out, area.ends], ["**Import** <script> & keep records.", "- [Shared card](../cards/shared/shared.md)", "- *History*", "The old site is **off**."]);
  assert.deepEqual(area.links, section.links);
  assert.equal(area.links["../cards/shared/shared.md"].card, "shared");
  const sheet = sheetHtml(card);
  assert.match(sheet, /From the Project.*data-act="section" data-v="move#Scope".*Move details/s);
  assert.match(article("move"), /area-title.*Move &quot;&lt;img&gt;&quot;/);
});

test("all memberships count, filter and search, while the main one supplies the icon, name and only lane", (t) => {
  const repo = setup(t);
  putCard(repo, "shared", { fields: { area: "[site, move]" }, body: "## Decisions\n- 2026-01-02: [decision] Include it. ^a123\n" });
  putCard(repo, "single", { fields: { area: "site" }, body: "## Notes\n- 2026-01-03: [note] Different. ^b123\n" });
  putCard(repo, "unknown", { fields: { area: "[missing, unknown]" } });
  putCard(repo, "plain");
  draw(repo);
  assert.match(filterHtml(), /All <b>4.*Site <b>2.*Move &quot;&lt;img&gt;&quot; <b>1.*No area <b>2/);
  const shared = S.by.get("shared");
  const html = cardHtml(shared);
  assert.ok(html.includes(icon("site", "shared", 20)));
  assert.match(html, /title="Site, Move &quot;&lt;img&gt;&quot;".*aria-label="Site, Move &quot;&lt;img&gt;&quot;".*Site<\/span> \+1/);
  assert.match(sheetHtml(shared), /class="crumb".*Site, Move &quot;&lt;img&gt;&quot;<\/b>/);
  S.grouped = true;
  for (const area of ["*", "site", "move"]) {
    S.area = area;
    const board = boardHtml();
    assert.equal(board.match(/data-id="shared"/g).length, 1);
    assert.match(board, /data-act="lane" data-v="site".*data-id="shared"/s);
    assert.doesNotMatch(board, /data-act="lane" data-v="move"/);
  }
  assert.match(summaryHtml(), /wcount"><b>1<.*data-id="shared"/);
  S.q = "Card";
  assert.deepEqual([...search(S.q).keys()], ["shared"]);
  assert.match(boardHtml(), /1 card matches/);
  assert.doesNotMatch(boardHtml(), /Card single/);
  S.page = "memory";
  S.q = "";
  assert.deepEqual(memoryHits("").map(({ c }) => c.id), ["shared"]);
  assert.match(memoryHtml(), /Include it/);
  assert.doesNotMatch(filterHtml() + memoryHtml(), /Different|area-strip/);
  S.area = "";
  assert.deepEqual([...search("Card").keys()].sort(), ["plain", "unknown"]);
  assert.match(summaryHtml(), /wcount"><b>2</);
});

test("a retired chip needs open work, including secondary memberships, and falls back to All on refresh", (t) => {
  const repo = setup(t);
  putCard(repo, "past", { status: "archived", fields: { area: "old" } });
  putCard(repo, "shared", { status: "idea", fields: { area: "[site, tags, old]" } });
  draw(repo);
  assert.match(filterHtml(), /Past <b>2/);
  S.area = "old";
  assert.match(boardHtml(), /title="Site, Tags, Past".*\+2/);
  putCard(repo, "shared", { status: "done", fields: { area: "[site, tags, old]" } });
  use(boardData(repo));
  assert.equal(S.area, "*");
  assert.doesNotMatch(filterHtml(), /Past/);
  assert.match(boardHtml(), /title="Site, Tags, Past".*\+2/);
  assert.match(article("old"), /Closed.*Cards<span>2/s);
});

test("the strip counts all work on an epic except merged and archived cards, independently of the search", (t) => {
  const repo = setup(t);
  const parent = putCard(repo, "shared", { fields: { area: "[site, move]" } });
  putCard(repo, "complete", { status: "done", fields: { area: "move" } });
  putCard(repo, "past", { status: "archived", fields: { area: "move" } });
  fs.mkdirSync(path.join(parent, "merged"));
  fs.renameSync(putCard(repo, "child", { fields: { area: "move" } }), path.join(parent, "merged", "child"));
  draw(repo);
  S.q = "shared";
  const html = strip("move");
  assert.match(html, /<strong>Import<\/strong> &lt;script&gt; &amp; keep records/);
  assert.match(html, /Epic, 1 of 2 cards done\. Ends when: The old site is <strong>off<\/strong>/);
  assert.match(html, /<button type="button"[^>]*data-act="section" data-v="move">See the area/);
  S.q = "";
  assert.match(strip("site"), /Stay available.*data-v="site#guidelines".*Permanent.*See the area/);
  assert.match(strip("later"), /Epic, 0 of 0 cards done\. Ends when all its cards are done/);
  assert.doesNotMatch(article("later"), /<h3[^>]*>(Scope|Out of scope|Ends when)/);
  for (const area of ["tags", "*", ""]) assert.equal(strip(area), "");
  assert.match(strip("help"), /This area has no goal and no rules yet\..*Ask the agent to define the area with you, or say that it only groups cards\./);
  assert.doesNotMatch(strip("help"), /button/);
  language("pt");
  t.after(() => language("en"));
  assert.match(strip("move"), /Épico, 1 de 2 cartões concluídos\. Termina quando:.*Ver a área/);
  assert.match(article("move"), /Diretrizes da área.*Suas palavras.*Cartões.*Shaping/s);
});

test("Project separates sections and areas, keeps both addresses on collision and marks only the current page", (t) => {
  const repo = setup(t);
  putCard(repo, "shared", { fields: { area: "[help, tags]" }, body: "## Decisions\n- 2026-01-01: [decision] Proceed. ^d123" });
  draw(repo);
  const [menu, overview] = projectHtml().split("<article>");
  assert.match(menu, /Overview.*Ordinary.*>Areas<.*Site.*Move.*Tags.*Help.*Later.*Past/s);
  assert.doesNotMatch(menu + overview, /Move details|Site details|Later details|Keep &lt;img/);
  assert.match(overview, /General rule.*Sections<span>1.*Ordinary/s);
  for (const slug of ["help", "area:help", "tags", "move", "area:help", "help"]) {
    const body = article(slug);
    assert.deepEqual([...projectHtml().matchAll(/data-v="([^"]*)" aria-current="page"/g)].map((m) => m[1]), [slug]);
    if (slug === "help") assert.match(body, /Ordinary text/);
    if (slug === "area:help" || slug === "tags") {
      assert.match(body, slug === "tags" ? /Only groups cards/ : /This area has no goal and no rules yet/);
      assert.match(body, /Cards<span>1.*Card shared.*Decisions in the cards.*Proceed/s);
      assert.doesNotMatch(body, /Ordinary text|Guidelines|<h3>Goal/);
    }
  }
});

test("area parts render Markdown, links and escaped guidelines, followed by open, done and archived cards", (t) => {
  const repo = setup(t);
  putCard(repo, "archived", { status: "archived", fields: { area: "move" } });
  putCard(repo, "done", { status: "done", fields: { area: "move" } });
  putCard(repo, "shared", { fields: { area: "[site, move]" } });
  draw(repo);
  const body = article("move");
  assert.doesNotMatch(body, /<script>|<img>|<erase>|General rule/);
  assert.ok(body.includes(icon("move", "", 22)));
  assert.match(body, /Move &quot;&lt;img&gt;&quot;.*Epic.*Goal.*<strong>Import<\/strong> &lt;script&gt; &amp; keep records/s);
  assert.match(body, /id="s-scope">Scope.*data-act="open".*data-id="shared">Shared card.*Out of scope.*<em>History<\/em>.*Ends when.*<strong>off<\/strong>/s);
  assert.match(body, /Guidelines of the area<span>1.*Keep &lt;img&gt; safe.*Your words.*never &lt;erase&gt;/s);
  assert.match(body, /Cards<span>3.*data-act="open" data-id="shared".*Shaping.*Card done.*Done.*Card archived.*Archived/s);
  assert.match(article("site"), /Permanent.*Goal.*Stay available.*data-act="jump" data-v="guidelines".*id="s-guidelines"/s);
  assert.doesNotMatch(article("site"), /Ends when|Keep &lt;img/);
});

test("the latest eight decisions lead to all decisions in Memory for that area", (t) => {
  const repo = setup(t);
  const entries = Array.from({ length: 8 }, (_, i) => `- 2026-01-0${i + 1}: [decision] Choice ${i + 1}. ^d00${i}`);
  putCard(repo, "shared", { fields: { area: "[site, move]" }, body: ["## Decisions", ...entries, "## Notes", "- 2026-01-10: [note] A note. ^n123"].join("\n") });
  putCard(repo, "past", { status: "archived", fields: { area: "move" }, body: "## Decisions\n- 2026-01-09: [decision] Choice 9. ^d009" });
  draw(repo);
  S.area = "site";
  S.q = "unrelated";
  const body = article("move");
  assert.match(body, /Decisions in the cards<span>9.*Choice 9.*Card past.*Choice 8.*Card shared/s);
  assert.deepEqual([...body.matchAll(/Choice (\d)/g)].map((m) => m[1]), [..."98765432"]);
  assert.doesNotMatch(body, /A note/);
  assert.match(body, /data-act="inmemory" data-v="move">Show all 9/);
  assert.doesNotMatch(article("site"), /data-act="inmemory"/);
  Object.assign(S, { area: "move", q: "", page: "memory" });
  S.memory.kind = "decision";
  assert.match(memoryHtml(), /9 entries.*Choice 1/s);
  assert.doesNotMatch(memoryHtml(), /A note/);
});

test("a card with no area keeps the plain board and Project when there is no areas.md", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "plain", { status: "done" });
  draw(repo);
  const c = S.by.get("plain");
  assert.deepEqual([c.area, c.areas, S.model.areas], ["", [], []]);
  assert.equal(cardHtml(c), `<button type="button" class="kcard mini" data-act="open" data-id="plain">${icon("", "plain", 16)}<span class="kt">Card plain</span></button>`);
  assert.match(sheetHtml(c), /class="crumb".*No area<\/b><code>plain/);
  assert.doesNotMatch(filterHtml() + boardHtml() + projectHtml(), /Group by area|area-strip|area-nav|>Areas</);
  const views = () => [filterHtml(), summaryHtml(), boardHtml(), sheetHtml(S.by.get("plain")), memoryHtml(), projectHtml()];
  const plain = views();
  putCard(repo, "plain", { status: "done", fields: { area: "[unknown, missing]" } });
  use(boardData(repo));
  assert.deepEqual(views(), plain);
});
