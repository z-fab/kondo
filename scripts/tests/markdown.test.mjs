import assert from "node:assert/strict";
import { test } from "node:test";
import { flowchart, inline, layoutFlow, markdown, parseFlow } from "../ui/markdown.mjs";

const bad = /NaN|undefined|Infinity/;

test("text from a file never becomes HTML or a script link", () => {
  const html = markdown('# <img src=x onerror=alert(1)>\n\n<script>alert(1)</script> [a](javascript:alert(1)) [b](https://a.b/"onx=1)\n\n| <b>x</b> |\n|---|\n| "> |', { link: (t, l) => `<button data-t="${t.replace(/[^\w:.()]/g, "")}">${l}</button>` });
  assert.doesNotMatch(html, /<script|<img|<b>|href="javascript/i);
  assert.match(html, /href="https:\/\/a\.b\/&quot;onx=1"/);
});

test("tables, lists in lists, quotes, code and references", () => {
  const html = markdown("## A\n\n| x | y |\n|---|:-:|\n| `a|b` | c \\| d |\n\n- one\n  - two\n    continues\n- [x] three\n\n3. third\n4. fourth\n\n> said\n\n```js\na < b\n```\n\n**bold** *it* ~~no~~ snake_case_name ^ab12", { ref: (id) => `<ref ${id}>` });
  assert.match(html, /<h3 id="s-a">A<\/h3>/);
  assert.match(html, /<td><code>a\|b<\/code><\/td><td>c \| d<\/td>/);
  assert.match(html, /<li>one<ul><li>two continues<\/li><\/ul><\/li><li class="box on">three<\/li>/);
  assert.match(html, /<ol start="3"><li>third<\/li><li>fourth<\/li><\/ol>/);
  assert.match(html, /<blockquote><p>said<\/p><\/blockquote>/);
  assert.match(html, /a &lt; b/);
  assert.match(html, /<strong>bold<\/strong> <em>it<\/em> <s>no<\/s> snake_case_name <ref ab12>/);
});

test("images and relative links are handed to the page", () => {
  const html = markdown("![Tela](refs/a.png)\n\nVeja [isto](../b.md).", { image: (t, a) => `<IMG ${t} ${a}>`, link: (t, l) => `<LINK ${t} ${l}>` });
  assert.match(html, /<figure><IMG refs\/a\.png Tela><\/figure>/);
  assert.match(html, /<LINK \.\.\/b\.md isto>/);
  assert.equal(inline("[x](a.md)"), "x");
});

test("a flowchart with a return, a jump over a layer and a loop on itself", () => {
  const src = 'flowchart LR\nA[Um] --> B{Falta?}\nB -->|sim| C["Lista (tudo)"]\nC --> B\nB -- não --> D(Fim)\nA -.-> D\nD --> D\nE & F ==> A';
  const g = layoutFlow(parseFlow(src));
  assert.equal(g.nodes.length, 6);
  assert.equal(g.paths.filter((p) => p.back).length, 1);
  assert.ok(g.paths.find((p) => p.a === "A" && p.b === "D").points.length > 2, "the jump goes around");
  assert.equal(g.loops.length, 1);
  for (const [i, a] of g.nodes.entries()) for (const b of g.nodes.slice(i + 1)) assert.ok(Math.abs(a.x - b.x) >= (a.w + b.w) / 2 || Math.abs(a.y - b.y) >= (a.h + b.h) / 2, `${a.id} over ${b.id}`);
  const svg = flowchart(src);
  assert.doesNotMatch(svg, bad);
  assert.match(svg, /Lista \(tudo\)/);
});

test("every direction, a wide chain and only a circle stay finite and inside the drawing", () => {
  const chain = `graph TD\n${Array.from({ length: 14 }, (_, i) => `n${i}[Passo ${i} com um nome comprido] --> n${i + 1}`).join("\n")}`;
  for (const src of [chain, chain.replace("TD", "LR"), chain.replace("TD", "RL"), chain.replace("TD", "BT"), "graph LR\nA-->B\nB-->C\nC-->A", "graph TD\nA"]) {
    const g = layoutFlow(parseFlow(src));
    for (const n of g.nodes) assert.ok(n.x - n.w / 2 >= 0 && n.x + n.w / 2 <= g.W && n.y - n.h / 2 >= 0 && n.y + n.h / 2 <= g.H, JSON.stringify([n.id, n.x, n.y, g.W, g.H]));
    assert.doesNotMatch(flowchart(src), bad);
  }
});

test("what is not a flowchart shows its source", () => {
  assert.equal(flowchart("sequenceDiagram\nA->>B: oi"), "");
  assert.equal(flowchart("flowchart LR\nsubgraph x\nA-->B\nend"), "");
  assert.match(markdown("```mermaid\nsequenceDiagram\nA->>B: oi\n```"), /<pre tabindex="0"><code>sequenceDiagram/);
});
