// kondo serve — zero-dependency interactive board on 127.0.0.1.
//
// Security model (local single-user tool):
//   - binds to 127.0.0.1 only;
//   - every request must carry Host 127.0.0.1:<port> or localhost:<port> (DNS-rebinding guard);
//   - mutating requests additionally need the per-process X-Kondo-Token (embedded in the served
//     HTML, unreadable cross-origin), a same-origin Origin header when present, and a JSON body
//     under MAX_BODY_BYTES;
//   - all writes go through core.mjs (same proof rules as the CLI, atomic file writes);
//   - every board action is the user clicking: core records it as by=user via=board.
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import {
  kondoPaths,
  isInitialized,
  createItem,
  updateItemFields,
  addOpenQuestion,
  answerOpenQuestion,
  addNote,
  updateStep,
  updateTest,
  moveItem,
  captureMemory,
  fileInboxLine,
  shapeItem,
  linkItems,
  mergeItems,
  focusItem,
  recallMemory,
  MEMORY_TYPES,
} from "./core.mjs";
import { buildUiPayload, renderBoardHtml, contentSecurityPolicy } from "./ui.mjs";
import { boardProjectAction } from "./project.mjs";
import { decideFinding, startCheck, FINDING_DECISIONS } from "./dod.mjs";
import { boardLibraryAction, LIBRARY_ACTIONS, LIBRARY_ID_RE } from "./library.mjs";

export const MAX_BODY_BYTES = 256 * 1024;

const MUTATING = new Set(["POST", "PATCH", "PUT", "DELETE"]);

const SECURITY_HEADERS = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Cache-Control": "no-store",
};

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function send(res, status, headers, body) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

function sendJson(res, status, obj, extraHeaders = {}) {
  send(res, status, { "Content-Type": "application/json; charset=utf-8", ...extraHeaders }, JSON.stringify(obj));
}

function statusForCoreError(message) {
  if (/not found/i.test(message)) return 404;
  if (/changed on disk/i.test(message)) return 409;
  if (/already exists/i.test(message)) return 409;
  return 422; // proof rules, enum/slug validation, missing fields
}

function readJsonBody(req, limit = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > limit) {
      if (typeof req.resume === "function") req.resume();
      reject(new HttpError(413, `Request body exceeds ${limit} bytes.`));
      return;
    }
    const chunks = [];
    let size = 0;
    let rejected = false;
    req.on("data", (chunk) => {
      if (rejected) return; // keep draining so the 413 response can be delivered
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > limit) {
        rejected = true;
        chunks.length = 0;
        reject(new HttpError(413, `Request body exceeds ${limit} bytes.`));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => {
      if (rejected) return;
      const text = Buffer.concat(chunks).toString("utf8");
      if (!text.trim()) {
        resolve({});
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        reject(new HttpError(400, "Invalid JSON body."));
        return;
      }
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        reject(new HttpError(400, "JSON body must be an object."));
        return;
      }
      resolve(parsed);
    });
    req.on("error", (err) => {
      if (!rejected) reject(new HttpError(400, `Could not read request body: ${err.message}`));
    });
  });
}

function tokenMatches(given, expected) {
  if (typeof given !== "string" || !given) return false;
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function allowedOrigins(port) {
  return [`http://127.0.0.1:${port}`, `http://localhost:${port}`];
}

function checkHost(req, port) {
  const host = String(req.headers.host || "").toLowerCase();
  return host === `127.0.0.1:${port}` || host === `localhost:${port}`;
}

function assertMutationAllowed(req, port, csrfToken) {
  const origin = req.headers.origin;
  if (origin !== undefined && !allowedOrigins(port).includes(String(origin).toLowerCase())) {
    throw new HttpError(403, "Cross-origin request rejected.");
  }
  const site = req.headers["sec-fetch-site"];
  if (site !== undefined && site !== "same-origin" && site !== "none") {
    throw new HttpError(403, "Cross-site request rejected.");
  }
  if (!tokenMatches(req.headers["x-kondo-token"], csrfToken)) {
    throw new HttpError(403, "Missing or invalid X-Kondo-Token.");
  }
  const ctype = String(req.headers["content-type"] || "").toLowerCase();
  if (!ctype.startsWith("application/json")) {
    throw new HttpError(415, "Content-Type must be application/json.");
  }
}

// --- Input helpers: accept only the expected primitive types ---

function optString(input, key, max = 20000) {
  const v = input[key];
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string") throw new HttpError(400, `Field "${key}" must be a string.`);
  if (v.length > max) throw new HttpError(400, `Field "${key}" is too long.`);
  return v;
}

function optStringList(input, key, max = 500) {
  const v = input[key];
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== "string" || x.length > max)) throw new HttpError(400, `Field "${key}" must be a list of short strings.`);
  return v;
}

function optBool(input, key) {
  const v = input[key];
  if (v === undefined || v === null) return false;
  if (typeof v !== "boolean") throw new HttpError(400, `Field "${key}" must be a boolean.`);
  return v;
}

// --- Request handler ---

// kondo 2.0: the Project's "Needs you" answers. Body { action, strength?, word? }; reply { ok, project }.
const PROJECT_ROUTE = /^\/api\/project\/(rules|terms|personas)\/([a-z][a-z0-9]{2,7})$/;
const PROJECT_ACTIONS = { rules: ["accept", "reject", "retire"], terms: ["accept", "reject", "synonym", "fix"], personas: ["confirm", "reject"] };

// kondo 2.3: the user's decision on a journey finding (contract 11.2).
const FINDING_ROUTE = /^\/api\/items\/([a-z0-9][a-z0-9-]*)\/findings\/(f[0-9]{1,6})$/;
// kondo 2.2: the Definition of done's primary action "Check for review" / "Check again" ({ action: "start" }).
const DOD_ROUTE = /^\/api\/items\/([a-z0-9][a-z0-9-]*)\/dod$/;
// kondo 2.1: the Library's "Needs you" answers. Body { action, to?, path? }; reply { ok, library, project }.
const LIBRARY_ROUTE = /^\/api\/library\/([a-z0-9][a-z0-9-]{0,39})$/;

const ITEM_ROUTE = /^\/api\/items\/([a-z0-9][a-z0-9-]*)(?:\/(answer|ask|capture|focus|link|merge|move|note|shape|step|test))?$/;

/**
 * Creates the request handler used by startServer(). Exported so tests can drive it without
 * opening a socket. `port` may be a number or a function returning the bound port.
 */
export function createRequestHandler(repo, { csrfToken, port, staleDays = 7 } = {}) {
  if (!/^[0-9a-f]{64}$/.test(String(csrfToken || ""))) throw new Error("createRequestHandler requires a 32-byte hex csrfToken.");
  const repoAbs = path.resolve(repo);
  const getPort = typeof port === "function" ? port : () => port;
  const buildState = () => buildUiPayload(repoAbs, { staleDays });
  const mutationResponse = (result, extra = {}) => ({ ok: true, result, ...extra, state: buildState() });

  async function route(req, res) {
    const method = String(req.method || "GET").toUpperCase();
    const rawUrl = String(req.url || "/");
    const url = new URL(rawUrl, "http://127.0.0.1");
    const pathname = url.pathname;
    const currentPort = getPort();

    if (!checkHost(req, currentPort)) throw new HttpError(403, "Host header must be 127.0.0.1 or localhost on the served port.");

    if (!MUTATING.has(method)) {
      if (method !== "GET" && method !== "HEAD") throw new HttpError(405, "Method not allowed.");
      if (pathname === "/" || pathname === "/index.html") {
        const html = renderBoardHtml(buildState(), { interactive: true, csrfToken });
        send(res, 200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": contentSecurityPolicy({ interactive: true, header: true }) }, html);
        return;
      }
      if (pathname === "/api/state") {
        sendJson(res, 200, { ok: true, state: buildState() });
        return;
      }
      // Memory search for the Memory page: the same search as `kondo recall` (read-only).
      if (pathname === "/api/recall") {
        const q = String(url.searchParams.get("q") || "").slice(0, 300);
        const type = String(url.searchParams.get("type") || "");
        if (type && !MEMORY_TYPES.includes(type)) throw new HttpError(400, "Unknown memory type.");
        const all = url.searchParams.get("all") === "1";
        sendJson(res, 200, { ok: true, result: recallMemory(repoAbs, { query: q, type, all, cards: false }) });
        return;
      }
      if (pathname === "/favicon.ico") {
        send(res, 204, {}, "");
        return;
      }
      throw new HttpError(404, "Not found.");
    }

    // Mutations: security checks first, then body parsing, then core.
    assertMutationAllowed(req, currentPort, csrfToken);
    const input = await readJsonBody(req);

    if (pathname === "/api/items" && method === "POST") {
      const created = createItem(repoAbs, {
        id: optString(input, "id", 80) || "",
        title: optString(input, "title", 300) || "",
        summary: optString(input, "summary", 2000) || "",
        status: optString(input, "status", 32) || "idea",
        milestone: optString(input, "milestone", 120) || "",
        area: optString(input, "area", 80) || "",
        body: optString(input, "body") || "",
        source: "ui",
      });
      sendJson(res, 201, mutationResponse({ id: created.id, file: created.file }, { item: created.item }));
      return;
    }

    // Memory without a card goes to the inbox; filing moves a line to a card.
    if (pathname === "/api/inbox" && method === "POST") {
      const captured = captureMemory(repoAbs, {
        type: optString(input, "type", 32) || "info",
        text: optString(input, "text", 2000) || "",
        replaces: optString(input, "replaces", 16) || "",
        source: "ui",
      });
      sendJson(res, 200, mutationResponse(captured));
      return;
    }
    if (pathname === "/api/inbox/file" && method === "POST") {
      const filed = fileInboxLine(repoAbs, { ref: optString(input, "id", 16) || "", item: optString(input, "item", 80) || "", source: "ui" });
      sendJson(res, 200, mutationResponse(filed));
      return;
    }

    const pm = pathname.match(PROJECT_ROUTE);
    if (pm) {
      if (method !== "POST") throw new HttpError(405, "Method not allowed.");
      const [, kind, pid] = pm;
      const action = optString(input, "action", 16) || "";
      if (!PROJECT_ACTIONS[kind].includes(action)) throw new HttpError(400, `Field "action" must be ${PROJECT_ACTIONS[kind].join(", ")}.`);
      const strength = optString(input, "strength", 16);
      if (strength !== undefined && !["must", "should"].includes(strength)) throw new HttpError(400, 'Field "strength" must be must or should.');
      const word = optString(input, "word", 120);
      // The click is the user's word: core records it as by=user via=board.
      boardProjectAction(repoAbs, kind, pid, { action, strength: strength || "", word: word || "" });
      sendJson(res, 200, { ok: true, project: buildState().project });
      return;
    }

    const fm = pathname.match(FINDING_ROUTE);
    if (fm) {
      if (method !== "POST") throw new HttpError(405, "Method not allowed.");
      const decision = optString(input, "decision", 16) || "";
      if (!FINDING_DECISIONS.includes(decision)) throw new HttpError(400, `Field "decision" must be ${FINDING_DECISIONS.join(", ")}.`);
      // The click is the user's word: by=user via=board.
      const decided = decideFinding(repoAbs, { id: fm[1], fid: fm[2], decision, source: "ui" });
      const state = buildState();
      sendJson(res, 200, { ok: true, result: { id: decided.id, fid: decided.fid, decision: decided.decision, idea: decided.idea }, item: state.items.find((i) => i.id === decided.id) || null, state });
      return;
    }

    const dm = pathname.match(DOD_ROUTE);
    if (dm) {
      if (method !== "POST") throw new HttpError(405, "Method not allowed.");
      if (optString(input, "action", 16) !== "start") throw new HttpError(400, 'Field "action" must be start.');
      const started = startCheck(repoAbs, { id: dm[1], source: "ui" });
      const state = buildState();
      sendJson(res, 200, { ok: true, result: { id: started.id, round: started.round, check: started.check }, item: state.items.find((i) => i.id === started.id) || null, state });
      return;
    }

    const lm = pathname.match(LIBRARY_ROUTE);
    if (pathname.startsWith("/api/library/")) {
      if (method !== "POST") throw new HttpError(405, "Method not allowed.");
      if (!lm) throw new HttpError(400, "Invalid Library id.");
      const action = optString(input, "action", 16) || "";
      if (!LIBRARY_ACTIONS.includes(action)) throw new HttpError(400, `Field "action" must be ${LIBRARY_ACTIONS.join(", ")}.`);
      const to = optString(input, "to", 40);
      if (to !== undefined && to !== "" && !LIBRARY_ID_RE.test(to)) throw new HttpError(400, 'Field "to" must be a valid Library id.');
      const movePath = optString(input, "path", 500);
      const file = optString(input, "file", 500);
      let ids;
      const isBatch = action === "accept-all" || action === "reject-all";
      if (isBatch || (input.ids !== undefined && input.ids !== null)) {
        if (!Array.isArray(input.ids) || !input.ids.length || input.ids.length > 500 || input.ids.some((x) => typeof x !== "string" || !LIBRARY_ID_RE.test(x))) {
          throw new HttpError(400, 'Field "ids" must be a non-empty list of valid Library ids.');
        }
        ids = input.ids;
      }
      // kondo 2.4: accept/reject carry the fingerprint(s) of the proposal as displayed (checked under the lock).
      const fingerprint = optString(input, "fingerprint", 64);
      let fingerprints;
      if (input.fingerprints !== undefined && input.fingerprints !== null) {
        if (!Array.isArray(input.fingerprints) || input.fingerprints.length > 500 || input.fingerprints.some((x) => typeof x !== "string" || x.length > 64)) {
          throw new HttpError(400, 'Field "fingerprints" must be a list of fingerprints.');
        }
        fingerprints = input.fingerprints;
      }
      // The click is the user's word: library.mjs records it as by=user via=board.
      boardLibraryAction(repoAbs, lm[1], { action, to: to || "", path: movePath || "", file: file || "", ids, fingerprint: fingerprint || "", fingerprints });
      const state = buildState();
      sendJson(res, 200, { ok: true, library: state.library, project: state.project });
      return;
    }

    const m = pathname.match(ITEM_ROUTE);
    if (!m) throw new HttpError(404, "Not found.");
    const [, id, action] = m;

    if (!action && method === "PATCH") {
      const fields = {};
      for (const key of ["title", "summary", "milestone", "area", "next", "blocked", "delivery", "rank", "hold", "resumeWhen"]) {
        const v = optString(input, key, key === "summary" ? 2000 : 500);
        if (v !== undefined) fields[key] = v;
      }
      if (optBool(input, "release")) fields.release = true;
      const updated = updateItemFields(repoAbs, { id, ...fields, source: "ui" });
      sendJson(res, 200, mutationResponse({ id, changed: updated.changed }, { item: updated.item }));
      return;
    }

    if (action === "ask" && method === "POST") {
      const question = optString(input, "question", 2000) || "";
      sendJson(res, 200, mutationResponse(addOpenQuestion(repoAbs, { id, question, options: optStringList(input, "options"), source: "ui" })));
      return;
    }

    if (action === "capture" && method === "POST") {
      const captured = captureMemory(repoAbs, {
        id,
        type: optString(input, "type", 32) || "info",
        text: optString(input, "text", 2000) || "",
        replaces: optString(input, "replaces", 16) || "",
        noDesignChange: optString(input, "noDesignChange", 300) || "",
        source: "ui",
      });
      sendJson(res, 200, mutationResponse(captured));
      return;
    }

    if (action === "shape" && method === "POST") {
      sendJson(res, 200, mutationResponse(shapeItem(repoAbs, { id, text: optBool(input, "mark") ? undefined : optString(input, "text", MAX_BODY_BYTES) || "", mark: optBool(input, "mark"), note: optString(input, "note", 2000) || "", source: "ui" })));
      return;
    }

    if (action === "answer" && method === "POST") {
      const answered = answerOpenQuestion(repoAbs, {
        id,
        question: (optString(input, "question", 500) || "").trim(),
        expectedText: optString(input, "expectedText", 2000) || "",
        decision: optString(input, "decision") || "",
        moveTo: optString(input, "moveTo", 32) || "",
        note: optString(input, "note") || "",
        noDesignChange: optString(input, "noDesignChange", 300) || "",
        source: "ui",
      });
      sendJson(res, 200, mutationResponse(answered));
      return;
    }

    if (action === "note" && method === "POST") {
      sendJson(res, 200, mutationResponse(addNote(repoAbs, { id, note: optString(input, "note") || "", source: "ui" })));
      return;
    }

    if (action === "step" && method === "POST") {
      const step = optString(input, "step", 500);
      const done = input.done;
      if (done !== undefined && typeof done !== "boolean") throw new HttpError(400, 'Field "done" must be a boolean.');
      const skip = optBool(input, "skip");
      const doing = optBool(input, "doing");
      const mark = skip ? { skip: step, why: optString(input, "why", 2000) || "" } : doing ? { doing: step } : done === false ? { undo: step } : { done: step };
      const result = updateStep(repoAbs, {
        id,
        add: optString(input, "add", 500) || "",
        ...(step !== undefined ? mark : {}),
        source: "ui",
      });
      sendJson(res, 200, mutationResponse(result));
      return;
    }

    // A test of the Plan: { test, evidence } passes it ("<command> → <result>"); { test, undo: true } reopens it.
    if (action === "test" && method === "POST") {
      const which = optString(input, "test", 500);
      if (which === undefined) throw new HttpError(400, 'Field "test" (index or text) is required.');
      const result = updateTest(repoAbs, optBool(input, "undo")
        ? { id, undo: which, source: "ui" }
        : { id, pass: which, evidence: optString(input, "evidence", 2000) || "", source: "ui" });
      sendJson(res, 200, mutationResponse(result));
      return;
    }

    // The board is the user: a link added here is confirmed, confirm/reject/remove are the user's too.
    if (action === "link" && method === "POST") {
      const mode = optString(input, "action", 16) || "add";
      if (!["add", "confirm", "reject", "remove"].includes(mode)) throw new HttpError(400, 'Field "action" must be add, confirm, reject or remove.');
      const linked = linkItems(repoAbs, {
        id,
        type: optString(input, "type", 16) || "",
        other: optString(input, "other", 80) || "",
        why: optString(input, "why", 2000) || "",
        confirm: mode === "confirm",
        reject: mode === "reject",
        remove: mode === "remove",
        source: "ui",
      });
      sendJson(res, 200, mutationResponse(linked));
      return;
    }

    if (action === "merge" && method === "POST") {
      const merged = mergeItems(repoAbs, { origin: id, into: optString(input, "into", 80) || "", dryRun: optBool(input, "dryRun"), source: "ui" });
      sendJson(res, 200, mutationResponse(merged));
      return;
    }

    if (action === "focus" && method === "POST") {
      sendJson(res, 200, mutationResponse(focusItem(repoAbs, { id, source: "ui" })));
      return;
    }

    // Skips that go with a delivery: [{ task: "<n|text>", text: "<the task's text>", why: "..." }], applied
    // atomically with the move (the text guards against a Plan changed since the board read it).
    const optSkips = (body) => {
      if (body.skips === undefined || body.skips === null) return [];
      if (!Array.isArray(body.skips) || body.skips.length > 100) throw new HttpError(400, "skips must be a list (at most 100).");
      return body.skips.map((sk) => {
        if (!sk || typeof sk !== "object") throw new HttpError(400, "Each skip is { task, why }.");
        const task = typeof sk.task === "number" ? String(sk.task) : sk.task;
        if (typeof task !== "string" || !task.trim() || task.length > 300) throw new HttpError(400, "Each skip needs a task (index or text).");
        if (typeof sk.why !== "string" || sk.why.length > 2000) throw new HttpError(400, "Each skip needs a why.");
        if (sk.text !== undefined && (typeof sk.text !== "string" || sk.text.length > 2000)) throw new HttpError(400, "A skip's text must be a string.");
        return { task: task.trim(), text: sk.text || "", why: sk.why };
      });
    };
    if (action === "move" && method === "POST") {
      const moved = moveItem(repoAbs, {
        id,
        to: optString(input, "to", 32) || "",
        ref: (optString(input, "ref", 300) || "").trim(),
        noRef: optBool(input, "noRef"),
        rework: optBool(input, "rework"),
        note: optString(input, "note") || "",
        force: optBool(input, "force"),
        why: optString(input, "why", 2000) || "",
        supersededBy: optString(input, "supersededBy", 80) || "",
        skips: optSkips(input),
        incomplete: optBool(input, "incomplete"), // kondo 2.2: "Send with incomplete check" (with why)
        source: "ui",
      });
      sendJson(res, 200, mutationResponse({ id: moved.id, from: moved.from, to: moved.to, supersededBy: moved.supersededBy, alert: moved.alert }, { item: moved.item }));
      return;
    }

    throw new HttpError(405, "Method not allowed.");
  }

  return async function handle(req, res) {
    try {
      await route(req, res);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : statusForCoreError(String(err && err.message));
      const extra = status === 413 ? { Connection: "close" } : {};
      if (res.headersSent) {
        res.end();
        return;
      }
      sendJson(res, status, { ok: false, error: String((err && err.message) || err) }, extra);
    }
  };
}

function openInBrowser(url) {
  const [cmd, args] =
    process.platform === "darwin"
      ? ["open", [url]]
      : process.platform === "win32"
      ? ["cmd", ["/c", "start", "", url]]
      : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch {
    /* best effort */
  }
}

/**
 * Starts the interactive board. Resolves to { server, url, port, csrfToken, close }.
 * Always binds 127.0.0.1 (use port 0 for an ephemeral port).
 */
export function startServer(repo, { port = 0, host = "127.0.0.1", staleDays = 7, open = false } = {}) {
  if (host !== "127.0.0.1" && host !== "localhost") {
    return Promise.reject(new Error(`kondo serve only binds to 127.0.0.1 (got host "${host}").`));
  }
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    return Promise.reject(new Error(`Invalid port "${port}".`));
  }
  const p = kondoPaths(repo);
  if (!isInitialized(repo)) {
    return Promise.reject(new Error(`Repository is not initialized (.kondo/cards not found in ${p.repo}). Run "kondo init" first.`));
  }
  const csrfToken = crypto.randomBytes(32).toString("hex");
  let boundPort = 0;
  const handler = createRequestHandler(p.repo, { csrfToken, staleDays, port: () => boundPort });
  const server = http.createServer((req, res) => {
    handler(req, res);
  });
  server.headersTimeout = 15000;
  server.requestTimeout = 30000;

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      server.off("error", reject);
      boundPort = server.address().port;
      const url = `http://127.0.0.1:${boundPort}/`;
      if (open) openInBrowser(url);
      const close = () =>
        new Promise((done) => {
          if (typeof server.closeAllConnections === "function") server.closeAllConnections();
          server.close(() => done());
        });
      resolve({ server, url, port: boundPort, csrfToken, close });
    });
  });
}
