// The live board, for the one person at this computer.
//   - it listens on 127.0.0.1 only, and answers only requests addressed to it by that name;
//   - every address starts with a secret made at each start, so a page left open by another program that used
//     this port before cannot find the board; the files have their own, since a page of .kondo/ sees its address;
//   - a change needs the token written in the page (another site cannot read it), the right origin and JSON;
//   - a change is a click of the user, and goes through the same actions and rules as the command line;
//   - files of .kondo/ are read as images, text or pages; a page (a prototype) runs shut in a sandbox, so it
//     cannot reach the board.
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { spawn } from "node:child_process";
import { assertReady, cardFiles, fail, oneLine } from "./store.mjs";
import { answer, createCard, markStep, moveCard, setCard } from "./actions.mjs";
import { TYPES, boardData, boardFile, isImage, page, policy, stampOf } from "./board.mjs";

const BODY = 256 * 1024;
const FILE = 32 * 1024 * 1024;
const HEADERS = { "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Frame-Options": "DENY", "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "no-store" };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function newIdFor(repo, title) {
  const base = title.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 48).replace(/-$/, "") || "idea";
  const name = ["new", "all", "merged", "refs", "design", "plan"].includes(base) ? `${base}-idea` : base;
  for (let n = 1; ; n += 1) {
    const id = n > 1 ? `${name}-${n}` : name;
    if (!cardFiles(repo, id).exists) return id;
  }
}

// What the board can do: the fields each action takes ("!" when required) and the shared action it calls.
const via = "board";
const ACTIONS = {
  answer: [{ id: "text!", question: "text!", answer: "text!" }, (repo, f) => answer(repo, { ...f, via })],
  queue: [{ id: "text!", design: "text!" }, (repo, f) => moveCard(repo, { ...f, to: "ready", expect: "shaping", via })],
  start: [{ id: "text!", design: "text!" }, (repo, f) => moveCard(repo, { ...f, to: "building", expect: "ready", via })],
  approve: [{ id: "text!", delivery: "text!", accept: "list" }, (repo, f) => moveCard(repo, { ...f, to: "done", expect: "review", via })],
  changes: [{ id: "text!", delivery: "text!", adjust: "list!" }, (repo, f) => moveCard(repo, { ...f, to: "building", expect: "review", via })],
  pause: [{ id: "text!", why: "text!", until: "text!" }, (repo, { id, why, until }) => setCard(repo, { id, pause: why, until, via })],
  resume: [{ id: "text!" }, (repo, f) => setCard(repo, { ...f, resume: true, via })],
  archive: [{ id: "text!", why: "text!" }, (repo, { id, why }) => moveCard(repo, { id, to: "archived", note: why, via })],
  back: [{ id: "text!" }, (repo, f) => moveCard(repo, { ...f, to: "shaping", expect: "archived", via })],
  idea: [{ title: "text!", summary: "text", area: "text" }, (repo, f) => createCard(repo, { ...f, id: newIdFor(repo, oneLine(f.title)), via })],
  step: [{ id: "text!", step: "text!", done: "flag!" }, (repo, f) => markStep(repo, f)],
};

function fieldsOf(shape, input) {
  const out = {};
  for (const key of Object.keys(input)) if (key !== "action" && !(key in shape)) throw new HttpError(400, `Unknown field "${key}".`);
  for (const [key, rule] of Object.entries(shape)) {
    const value = input[key];
    const kind = rule.replace("!", "");
    if (value === undefined || value === null || value === "") {
      if (rule.endsWith("!")) throw new HttpError(400, `The field "${key}" is missing.`);
      continue;
    }
    const good = kind === "text" ? typeof value === "string" && value.length <= 4000 : kind === "flag" ? typeof value === "boolean" : Array.isArray(value) && value.length <= 100 && value.every((x) => typeof x === "string" && x.length <= 2000);
    if (!good) throw new HttpError(400, `The field "${key}" is not valid.`);
    out[key] = value;
  }
  return out;
}

const same = (given, expected) => typeof given === "string" && given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given.padEnd(64).slice(0, 64), "latin1"), Buffer.from(expected, "latin1"));

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      // The rest is read and dropped, so the answer can be delivered.
      if (size <= BODY) chunks.push(chunk);
    });
    req.on("end", () => {
      if (size > BODY) return reject(new HttpError(413, `The request has more than ${BODY} bytes.`));
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("not an object");
        return resolve(data);
      } catch {
        return reject(new HttpError(400, "The body must be a JSON object."));
      }
    });
    req.on("error", () => reject(new HttpError(400, "The request was cut.")));
  });
}

export function handler(repo, { token, port, home, files }) {
  const board = () => ({ ...boardData(repo, { live: true }), files });
  const send = (res, status, headers, body) => {
    res.writeHead(status, { ...HEADERS, ...headers });
    res.end(body);
  };
  const sendJson = (res, status, data) => send(res, status, { "Content-Type": "application/json; charset=utf-8" }, JSON.stringify(data));

  function file(res, url) {
    let rel = "";
    try {
      rel = decodeURIComponent(url.pathname.slice(files.length));
    } catch {
      throw new HttpError(400, "Bad address.");
    }
    const found = rel.includes("\0") ? "" : boardFile(repo, rel);
    if (!found) throw new HttpError(404, "There is no such file in .kondo/.");
    if (fs.statSync(found).size > FILE) throw new HttpError(413, "The file is too large to show here.");
    const bytes = fs.readFileSync(found);
    const type = TYPES[path.extname(found).toLowerCase()] || "text/plain; charset=utf-8";
    if (type.startsWith("image/") && type !== "image/svg+xml" && !isImage(bytes, type)) throw new HttpError(415, "The file is not the image its name says.");
    if (type.startsWith("text/plain") && bytes.subarray(0, 8000).includes(0)) throw new HttpError(415, "This kind of file does not open here.");
    send(res, 200, { "Content-Type": type, "Content-Security-Policy": type.startsWith("text/html") ? "sandbox allow-scripts" : "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" }, bytes);
  }

  async function route(req, res) {
    const here = [`127.0.0.1:${port()}`, `localhost:${port()}`];
    if (!here.includes(String(req.headers.host || "").toLowerCase())) throw new HttpError(403, "This address is not the board.");
    const url = new URL(String(req.url || "/"), "http://127.0.0.1");
    if (req.method === "GET" || req.method === "HEAD") {
      if (url.pathname === home) return send(res, 200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": `${policy(true)}; frame-ancestors 'none'` }, page(board(), { token }));
      if (url.pathname === `${home}api/board`) return sendJson(res, 200, url.searchParams.get("stamp") === stampOf(repo) ? { same: true } : { board: board() });
      if (url.pathname.startsWith(files)) return file(res, url);
      if (url.pathname === "/favicon.ico") return send(res, 204, {}, "");
      if (url.pathname === "/") return send(res, 403, { "Content-Type": "text/plain; charset=utf-8" }, "Open the whole address that “kondo board” wrote in the terminal.\n");
      throw new HttpError(404, "Not found.");
    }
    if (req.method === "POST" && url.pathname.endsWith("/api/act") && url.pathname !== `${home}api/act`) throw new HttpError(403, "This page is of a board that stopped. Open it again with “kondo board”.");
    if (req.method !== "POST" || url.pathname !== `${home}api/act`) throw new HttpError(req.method === "POST" ? 404 : 405, "Not found.");
    const { origin } = req.headers;
    const site = req.headers["sec-fetch-site"];
    if ((origin !== undefined && !here.some((h) => origin === `http://${h}`)) || (site !== undefined && site !== "same-origin")) throw new HttpError(403, "The request came from another site.");
    if (!same(req.headers["x-kondo-token"], token)) throw new HttpError(403, "This page is of a board that stopped. Open it again with “kondo board”.");
    if (!/^application\/json\b/i.test(req.headers["content-type"] || "")) throw new HttpError(415, "The body must be JSON.");
    const input = await readBody(req);
    const [shape, run] = (typeof input.action === "string" && Object.hasOwn(ACTIONS, input.action) && ACTIONS[input.action]) || [];
    if (!run) throw new HttpError(400, "Unknown action.");
    const done = run(repo, fieldsOf(shape, input));
    // It is written: a problem while reading the project again is not a refusal.
    let now;
    try {
      now = board();
    } catch {
      /* the page asks for it again */
    }
    return sendJson(res, 200, { ok: true, id: done.id || "", message: done.message, board: now });
  }

  return (req, res) => route(req, res).catch((error) => {
    if (res.headersSent) return res.end();
    const known = error.name === "KondoError" || error.constructor?.name === "KondoError";
    const status = error.status || (error.code === "not_found" ? 404 : (error.missing || []).some((m) => /^other_/.test(m.code)) ? 409 : known ? 422 : 500);
    // The state goes along with a refusal, so the page shows what is there now.
    let now;
    try {
      if (status === 409 || status === 422) now = board();
    } catch {
      /* the message is enough */
    }
    return sendJson(res, status, { ok: false, error: status === 500 ? "Something failed while reading .kondo/." : error.message, missing: error.missing || [], board: now });
  });
}

export function startServer(repo, { port = 0, open = false } = {}) {
  assertReady(repo);
  const token = crypto.randomBytes(32).toString("hex");
  const [home, files] = [`/${crypto.randomBytes(16).toString("hex")}/`, `/${crypto.randomBytes(16).toString("hex")}/`];
  const server = http.createServer();
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;
  server.on("request", handler(repo, { token, port: () => server.address()?.port, home, files }));
  return new Promise((resolve, reject) => {
    server.once("error", (error) => {
      try {
        fail(error.code === "EADDRINUSE" ? `Port ${port} is in use. Choose another one, or leave --port out.` : error.message);
      } catch (e) {
        reject(e);
      }
    });
    server.listen(port, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${server.address().port}${home}`;
      if (open) {
        const [cmd, ...args] = process.platform === "darwin" ? ["open", url] : process.platform === "win32" ? ["cmd", "/c", "start", "", url] : ["xdg-open", url];
        spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => {}).unref();
      }
      resolve({ url, server, token, home, files });
    });
  });
}
