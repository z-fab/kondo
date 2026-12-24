// Markdown and flowcharts, turned into safe HTML. Pure functions: the page inlines this file and the tests
// import it. Everything that comes from a file is escaped before it becomes HTML.

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const slug = (s) => String(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "");

const INLINE = /(`+)(.+?)\1(?!`)|(!?)\[((?:[^\][]|\[[^\][]*\])*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?])|(\*\*|__)(?=\S)(.+?)(?<=\S)\7|~~(?=\S)(.+?)(?<=\S)~~|(?<![\p{L}\p{N}*_])([*_])(?=\S)(.+?)(?<=\S)\10(?![\p{L}\p{N}])|\^([a-z0-9]{4})(?![a-z0-9])/gu;

// on.link(target, html, text), on.image(target, alt) and on.ref(id) decide what a link, an image and a
// "^id" become; without them the text stays as text.
export function inline(text, on = {}) {
  let out = "";
  let at = 0;
  const src = String(text ?? "");
  for (const m of src.matchAll(INLINE)) {
    out += esc(src.slice(at, m.index));
    at = m.index + m[0].length;
    if (m[1]) out += `<code>${esc(m[2].trim())}</code>`;
    else if (m[5] !== undefined) {
      if (m[3]) out += on.image ? on.image(m[5], m[4]) : esc(m[4]);
      else {
        const label = inline(m[4], { ref: on.ref });
        out += /^(https?:|mailto:)/i.test(m[5]) ? external(m[5], label) : on.link ? on.link(m[5], label, m[4]) : label;
      }
    } else if (m[6]) out += external(m[6], esc(m[6]));
    else if (m[7]) out += `<strong>${inline(m[8], on)}</strong>`;
    else if (m[9]) out += `<s>${inline(m[9], on)}</s>`;
    else if (m[10]) out += `<em>${inline(m[11], on)}</em>`;
    else out += on.ref ? on.ref(m[12]) : esc(m[0]);
  }
  return out + esc(src.slice(at));
}
const external = (url, label) => `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${label}</a>`;

const cells = (line) => {
  const out = [""];
  let code = false;
  const s = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|\s*$/, "");
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === "\\" && s[i + 1] === "|") {
      out[out.length - 1] += "|";
      i += 1;
    } else if (s[i] === "|" && !code) out.push("");
    else {
      if (s[i] === "`") code = !code;
      out[out.length - 1] += s[i];
    }
  }
  return out.map((c) => c.trim());
};
const ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const RULER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const width = (s) => s.replace(/\t/g, "    ").length;

// base: the level of the page's heading above the text, so "##" becomes the next one down.
export function markdown(text, { base = 2, diagram = "Diagram", prefix = "s-", ...on } = {}) {
  const lines = String(text ?? "").replace(/\r\n?/g, "\n").replace(/<!--[\s\S]*?-->/g, "").split("\n");
  const top = Math.min(6, ...lines.map((l) => l.match(/^(#{1,6})\s/)?.[1].length || 6));
  return blocks(lines, { base, diagram, prefix, top, on });
}

function blocks(lines, o) {
  let html = "";
  let i = 0;
  const say = (t) => inline(t, o.on);
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = line.match(/^\s*(`{3,}|~{3,})\s*([\w-]*)/);
    if (fence) {
      const body = [];
      i += 1;
      while (i < lines.length && !(lines[i].trim().startsWith(fence[1]) && !lines[i].trim().slice(fence[1].length).replace(new RegExp(`\\${fence[1][0]}`, "g"), "").trim())) body.push(lines[i++]);
      i += 1;
      const drawn = fence[2].toLowerCase() === "mermaid" ? flowchart(body.join("\n"), o.diagram) : "";
      html += drawn ? `<figure class="flow" tabindex="0">${drawn}</figure>` : `<pre tabindex="0"><code>${esc(body.join("\n"))}</code></pre>`;
      continue;
    }
    const head = line.match(/^(#{1,6})\s+(.+?)\s*#*\s*$/);
    if (head) {
      const level = Math.min(6, o.base + 1 + head[1].length - o.top);
      html += `<h${level} id="${esc(o.prefix + slug(head[2]))}">${say(head[2])}</h${level}>`;
      i += 1;
      continue;
    }
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      html += "<hr>";
      i += 1;
      continue;
    }
    if (line.includes("|") && RULER.test(lines[i + 1] || "") && (lines[i + 1] || "").includes("-")) {
      const names = cells(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) rows.push(cells(lines[i++]));
      html += `<div class="tablew" tabindex="0"><table><thead><tr>${names.map((c) => `<th scope="col">${say(c)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${names.map((_, k) => `<td>${say(r[k] || "")}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
      continue;
    }
    if (/^\s*>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s*>/.test(lines[i])) body.push(lines[i++].replace(/^\s*>\s?/, ""));
      html += `<blockquote>${blocks(body, o)}</blockquote>`;
      continue;
    }
    if (ITEM.test(line)) {
      const [made, next] = list(lines, i, o);
      html += made;
      i = next;
      continue;
    }
    const text = [];
    while (i < lines.length && lines[i].trim() && !/^\s*(#{1,6}\s|`{3,}|~{3,}|>)/.test(lines[i]) && !(ITEM.test(lines[i]) && text.length)) text.push(lines[i++].trim());
    if (!text.length) text.push(lines[i++].trim());
    const alone = text.length === 1 && /^!\[[^\]]*\]\([^)]*\)$/.test(text[0]);
    html += alone ? `<figure>${say(text[0])}</figure>` : `<p>${say(text.join(" "))}</p>`;
  }
  return html;
}

function list(lines, start, o) {
  const first = lines[start].match(ITEM);
  const margin = width(first[1]);
  const ordered = /\d/.test(first[2]);
  const items = [];
  let i = start;
  while (i < lines.length) {
    const m = lines[i].match(ITEM);
    if (!m || width(m[1]) < margin || width(m[1]) > margin + 1 || /\d/.test(m[2]) !== ordered) break;
    const body = [];
    i += 1;
    while (i < lines.length) {
      const blank = !lines[i].trim();
      const deep = width(lines[i].match(/^\s*/)[0]) > margin + 1;
      if (blank ? !(i + 1 < lines.length && width(lines[i + 1].match(/^\s*/)[0]) > margin + 1 && lines[i + 1].trim()) : !deep && (ITEM.test(lines[i]) || /^\s*(#{1,6}\s|`{3,}|>)/.test(lines[i]) || !lines[i - 1].trim())) break;
      body.push(lines[i++]);
    }
    const dent = Math.min(...body.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length), 99);
    const box = m[3].match(/^\[([ xX/])\]\s+(.*)$/);
    const nested = body.findIndex((l) => ITEM.test(l) || /^\s*(`{3,}|\||>)/.test(l) || !l.trim());
    const more = (nested < 0 ? body : body.slice(0, nested)).map((l) => l.trim()).join(" ");
    const rest = nested < 0 ? "" : blocks(body.slice(nested).map((l) => l.slice(Math.min(dent, l.match(/^\s*/)[0].length))), o);
    const words = inline(`${box ? box[2] : m[3]}${more ? ` ${more}` : ""}`, o.on);
    items.push(`<li${box ? ` class="box ${box[1].trim() ? "on" : ""}"` : ""}>${words}${rest}</li>`);
    if (i < lines.length && !lines[i].trim() && ITEM.test(lines[i + 1] || "") && width(lines[i + 1].match(ITEM)[1]) === margin) i += 1;
  }
  const from = ordered ? Number(first[2].slice(0, -1)) : 1;
  return [`<${ordered ? "ol" : "ul"}${from !== 1 ? ` start="${from}"` : ""}>${items.join("")}</${ordered ? "ol" : "ul"}>`, i];
}

// --- Flowcharts ----------------------------------------------------------------------------------
// A small part of Mermaid (flowchart and graph): nodes, arrows, labels, returns and jumps. What it does
// not know (another kind of diagram, a subgraph) gives "", and the page shows the source instead.

const SHAPES = [["((", "))", "round"], ["([", "])", "round"], ["[[", "]]", "box"], ["[(", ")]", "round"], ["{{", "}}", "choice"], ["[/", "/]", "box"], ["[", "]", "box"], ["(", ")", "round"], ["{", "}", "choice"], [">", "]", "box"]];

export function parseFlow(src) {
  const lines = String(src).split(/\n|;/).map((l) => l.trim()).filter((l) => l && !l.startsWith("%%"));
  const head = (lines.shift() || "").match(/^(?:flowchart|graph)(?:\s+(LR|RL|TD|TB|BT))?$/i);
  if (!head) return null;
  const nodes = new Map();
  const edges = [];
  for (const line of lines) {
    if (/^(classDef|class|style|linkStyle|click|direction)\b/.test(line)) continue;
    if (/^(subgraph|end)\b/.test(line)) return null;
    let rest = line;
    const node = () => {
      const m = rest.match(/^\s*([\p{L}\p{N}_](?:[\p{L}\p{N}_.]|-(?![-.>=]))*)/u);
      if (!m) return "";
      rest = rest.slice(m[0].length);
      const shape = SHAPES.find(([a]) => rest.startsWith(a));
      let label = null;
      if (shape) {
        const inner = rest.slice(shape[0].length);
        const quoted = inner.match(/^\s*"([^"]*)"\s*/);
        const end = quoted ? quoted[0].length : inner.indexOf(shape[1]);
        if (end < 0 || !inner.startsWith(shape[1], end)) return "";
        label = quoted ? quoted[1] : inner.slice(0, end);
        rest = inner.slice(end + shape[1].length);
      }
      rest = rest.replace(/^:::[\w-]+/, "");
      const known = nodes.get(m[1]);
      if (!known) nodes.set(m[1], { id: m[1], text: label ?? m[1], shape: shape?.[2] || "box" });
      else if (label !== null) Object.assign(known, { text: label, shape: shape[2] });
      return m[1];
    };
    const group = () => {
      const out = [node()];
      while (out.at(-1) && /^\s*&/.test(rest)) {
        rest = rest.replace(/^\s*&/, "");
        out.push(node());
      }
      return out.at(-1) ? out : null;
    };
    let from = group();
    if (!from) return null;
    while (rest.trim()) {
      const worded = rest.match(/^\s*(--|==|-\.)\s+(.+?)\s*(-{2,}[>xo]?|={2,}>?|\.+->?)\s*/);
      const plain = !worded && rest.match(/^\s*<?(-{2,}[>xo]?|={2,}>?|-\.+->?)\s*(?:\|([^|]*)\|)?\s*/);
      const m = worded || plain;
      if (!m) return null;
      rest = rest.slice(m[0].length);
      const to = group();
      if (!to) return null;
      const mark = worded ? worded[3] : plain[1];
      const label = String(m[2] || "").trim().replace(/^"|"$/g, "");
      for (const a of from) for (const b of to) edges.push({ a, b, label, arrow: />$/.test(mark), dash: mark.includes(".") });
      from = to;
    }
  }
  if (!nodes.size || nodes.size > 60 || edges.length > 120) return null;
  return { dir: (head[1] || "TD").toUpperCase(), nodes: [...nodes.values()], edges };
}

const wrap = (text, max) => String(text).split(/<br\s*\/?>|\\n/i).flatMap((part) => {
  const out = [""];
  for (const word of part.replace(/<[^>]*>/g, "").trim().split(/\s+/)) {
    if (out.at(-1) && `${out.at(-1)} ${word}`.length > max) out.push(word);
    else out[out.length - 1] = out.at(-1) ? `${out.at(-1)} ${word}` : word;
  }
  return out;
});
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;

// Layers from the arrows (a return does not count), a waypoint in each layer an arrow crosses, then
// positions that keep neighbours close. Every number stays finite because no layer is ever empty.
export function layoutFlow({ dir, nodes, edges }) {
  const flat = dir === "LR" || dir === "RL";
  const box = new Map(nodes.map((n) => {
    const lines = wrap(n.text, 24);
    return [n.id, { ...n, lines, w: Math.max(72, Math.max(...lines.map((l) => l.length)) * 7.1 + (n.shape === "choice" ? 48 : 28)), h: lines.length * 17 + 20, rank: 0 }];
  }));
  const out = new Map(nodes.map((n) => [n.id, []]));
  edges.forEach((e) => e.a !== e.b && out.get(e.a).push(e));
  const seen = new Map();
  const back = new Set();
  const visit = (id) => {
    seen.set(id, 1);
    for (const e of out.get(id)) {
      if (seen.get(e.b) === 1) back.add(e);
      else if (!seen.has(e.b)) visit(e.b);
    }
    seen.set(id, 2);
  };
  const entered = new Set(edges.filter((e) => e.a !== e.b).map((e) => e.b));
  nodes.filter((n) => !entered.has(n.id)).forEach((n) => !seen.has(n.id) && visit(n.id));
  nodes.forEach((n) => !seen.has(n.id) && visit(n.id));
  const steps = edges.filter((e) => e.a !== e.b).map((e) => ({ e, from: back.has(e) ? e.b : e.a, to: back.has(e) ? e.a : e.b }));
  for (let pass = 0, moved = true; moved && pass <= nodes.length; pass += 1) {
    moved = false;
    for (const s of steps) {
      if (box.get(s.to).rank > box.get(s.from).rank) continue;
      box.get(s.to).rank = box.get(s.from).rank + 1;
      moved = true;
    }
  }
  const layers = Array.from({ length: Math.max(...[...box.values()].map((b) => b.rank)) + 1 }, () => []);
  for (const b of box.values()) layers[b.rank].push(Object.assign(b, { near: [] }));
  for (const s of steps) {
    s.way = [box.get(s.from)];
    for (let r = box.get(s.from).rank + 1; r < box.get(s.to).rank; r += 1) {
      const dot = { rank: r, w: 8, h: 8, near: [] };
      layers[r].push(dot);
      s.way.push(dot);
    }
    s.way.push(box.get(s.to));
    s.way.slice(1).forEach((n, k) => {
      n.near.push(s.way[k]);
      s.way[k].near.push(n);
    });
  }
  const size = (n) => (flat ? n.h : n.w);
  const gap = flat ? 22 : 28;
  const spread = (layer) => {
    let at = 0;
    layer.forEach((n) => {
      n.c = at + size(n) / 2;
      at += size(n) + gap;
    });
    const half = (at - gap) / 2;
    layer.forEach((n) => (n.c -= half));
  };
  layers.forEach(spread);
  for (let sweep = 0; sweep < 6; sweep += 1) {
    for (const layer of sweep % 2 ? [...layers].reverse() : layers) {
      const side = (n) => n.near.filter((x) => (sweep % 2 ? x.rank > n.rank : x.rank < n.rank));
      layer.forEach((n) => (n.want = side(n).length ? mean(side(n).map((x) => x.c)) : n.c));
      layer.sort((a, b) => a.want - b.want);
      spread(layer);
    }
  }
  for (let turn = 0; turn < 12; turn += 1) {
    for (const layer of turn % 2 ? [...layers].reverse() : layers) {
      layer.forEach((n) => (n.want = n.near.length ? mean(n.near.map((x) => x.c)) : n.c));
      layer.forEach((n, k) => (n.c = k ? Math.max(n.want, layer[k - 1].c + (size(layer[k - 1]) + size(n)) / 2 + gap) : n.want));
      const slip = mean(layer.map((n) => n.want - n.c));
      layer.forEach((n) => (n.c += slip));
    }
  }
  let at = 0;
  layers.forEach((layer, r) => {
    const deep = Math.max(...layer.map((n) => (flat ? n.w : n.h)));
    layer.forEach((n) => (n.m = at + deep / 2));
    const labels = steps.filter((s) => s.e.label && box.get(s.from).rank === r).map((s) => wrap(s.e.label, 22));
    at += deep + Math.max(46, ...labels.map((l) => (flat ? Math.max(...l.map((x) => x.length)) * 6.4 + 34 : l.length * 15 + 40)));
  });
  const all = layers.flat();
  const loops = edges.filter((e) => e.a === e.b);
  const low = Math.min(...all.map((n) => n.c - size(n) / 2));
  const high = Math.max(...all.map((n) => n.c + size(n) / 2)) + (loops.length ? 34 : 0);
  const deepEnd = Math.max(...all.map((n) => n.m + (flat ? n.w : n.h) / 2));
  const W = (flat ? deepEnd : high - low) + 16;
  const H = (flat ? high - low : deepEnd) + 16;
  for (const n of all) {
    const m = n.m + 8;
    const c = n.c - low + 8;
    n.x = flat ? (dir === "RL" ? W - m : m) : c;
    n.y = flat ? c : dir === "BT" ? H - m : m;
  }
  const paths = steps.map(({ e, way }) => {
    const sign = dir === "RL" || dir === "BT" ? -1 : 1;
    const port = (n, end) => (n.id ? (flat ? [n.x + (end * sign * n.w) / 2, n.y] : [n.x, n.y + (end * sign * n.h) / 2]) : [n.x, n.y]);
    const points = way.map((n, k) => (k === 0 ? port(n, 1) : port(n, -1)));
    const mid = points.length > 2 ? points[1] : [(points[0][0] + points[1][0]) / 2, (points[0][1] + points[1][1]) / 2];
    const line = back.has(e) ? [...points].reverse() : points;
    return { ...e, points: line, label: e.label ? { lines: wrap(e.label, 22), x: mid[0], y: mid[1] } : null, back: back.has(e) };
  });
  return { dir, flat, W, H, nodes: [...box.values()], paths, loops: loops.map((e) => ({ ...e, node: box.get(e.a) })) };
}

let drawn = 0;
export function flowchart(src, title = "Diagram") {
  const graph = parseFlow(src);
  if (!graph) return "";
  const g = layoutFlow(graph);
  const id = `arrow${(drawn += 1)}`;
  const f = (n) => Math.round(n * 10) / 10;
  const curve = (pts) => pts.slice(1).reduce((d, [x, y], k) => {
    const [px, py] = pts[k];
    return `${d} C${g.flat ? `${f((px + x) / 2)} ${f(py)} ${f((px + x) / 2)} ${f(y)}` : `${f(px)} ${f((py + y) / 2)} ${f(x)} ${f((py + y) / 2)}`} ${f(x)} ${f(y)}`;
  }, `M${f(pts[0][0])} ${f(pts[0][1])}`);
  const text = (lines, x, y, step, cls) => `<text class="${cls}" text-anchor="middle">${lines.map((l, k) => `<tspan x="${f(x)}" y="${f(y + (k - (lines.length - 1) / 2) * step + 4.5)}">${esc(l)}</tspan>`).join("")}</text>`;
  const edge = (d, e) => `<path class="edge${e.dash ? " dash" : ""}" d="${d}"${e.arrow ? ` marker-end="url(#${id})"` : ""}/>`;
  const label = (l) => {
    const w = Math.max(...l.lines.map((x) => x.length)) * 6.4 + 10;
    const h = l.lines.length * 15 + 4;
    return `<rect class="lbg" x="${f(l.x - w / 2)}" y="${f(l.y - h / 2)}" width="${f(w)}" height="${h}" rx="4"/>${text(l.lines, l.x, l.y, 15, "lbl")}`;
  };
  const shape = (n) => {
    const [x, y, w, h] = [n.x - n.w / 2, n.y - n.h / 2, n.w, n.h];
    if (n.shape === "choice") return `<path class="node choice" d="M${f(x + 14)} ${f(y)}H${f(x + w - 14)}L${f(x + w)} ${f(n.y)}L${f(x + w - 14)} ${f(y + h)}H${f(x + 14)}L${f(x)} ${f(n.y)}Z"/>`;
    return `<rect class="node" x="${f(x)}" y="${f(y)}" width="${f(w)}" height="${f(h)}" rx="${n.shape === "round" ? f(Math.min(h / 2, 20)) : 6}"/>`;
  };
  const words = `${title}: ${graph.edges.map((e) => `${plain(graph, e.a)} → ${plain(graph, e.b)}${e.label ? ` (${e.label})` : ""}`).join("; ") || graph.nodes.map((n) => n.text).join(", ")}`;
  return `<svg viewBox="0 0 ${f(g.W)} ${f(g.H)}" width="${f(g.W)}" style="min-width:${f(Math.min(g.W, g.W * 0.78))}px" role="img" aria-label="${esc(words)}"><defs><marker id="${id}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path class="head" d="M0 0 10 5 0 10z"/></marker></defs>${g.paths.map((e) => edge(curve(e.points), e)).join("")}${g.loops.map((e) => {
    const { x, y, w, h } = e.node;
    const [a, b] = g.flat ? [y + h / 2, y + h / 2 + 26] : [y, y];
    return edge(g.flat ? `M${f(x + 14)} ${f(a)}C${f(x + 26)} ${f(b)} ${f(x - 26)} ${f(b)} ${f(x - 14)} ${f(a)}` : `M${f(x + w / 2)} ${f(y - 8)}C${f(x + w / 2 + 28)} ${f(y - 18)} ${f(x + w / 2 + 28)} ${f(y + 18)} ${f(x + w / 2)} ${f(y + 8)}`, e);
  }).join("")}${g.nodes.map((n) => shape(n) + text(n.lines, n.x, n.y, 17, "ntx")).join("")}${g.paths.filter((e) => e.label).map((e) => label(e.label)).join("")}</svg>`;
}
const plain = (graph, id) => graph.nodes.find((n) => n.id === id).text.replace(/<[^>]*>/g, " ");
