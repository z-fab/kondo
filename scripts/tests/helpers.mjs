import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const FIXTURES = path.join(HERE, "fixtures");

export function tempRepo(t, { git = false, legacy = false } = {}) {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "kondo-")));
  t.after(() => fs.rmSync(repo, { recursive: true, force: true }));
  if (legacy) fs.cpSync(path.join(FIXTURES, "legacy", "kondo"), path.join(repo, ".kondo"), { recursive: true });
  else fs.mkdirSync(path.join(repo, ".kondo", "cards"), { recursive: true });
  if (git) {
    gitIn(repo, "init", "-q", "-b", "main");
    gitIn(repo, "config", "user.name", "Test");
    gitIn(repo, "config", "user.email", "test@example.invalid");
    gitIn(repo, "config", "commit.gpgsign", "false");
    fs.writeFileSync(path.join(repo, ".kondo", ".gitignore"), ".cache/\n");
    fs.writeFileSync(path.join(repo, "app.txt"), "one\n");
    commit(repo, "base");
  }
  return repo;
}
export const gitIn = (repo, ...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
export function commit(repo, message = "change") {
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-qm", message);
  return gitIn(repo, "rev-parse", "--short=12", "HEAD");
}

// Every file under a folder with its bytes, to prove that nothing changed.
export function bytes(dir) {
  const out = {};
  for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!e.isFile()) continue;
    const file = path.join(e.parentPath, e.name);
    out[path.relative(dir, file)] = fs.readFileSync(file, "base64");
  }
  return out;
}

export function putCard(repo, id, { status = "shaping", body = "", fields = {}, design, plan } = {}) {
  const dir = path.join(repo, ".kondo", "cards", id);
  fs.mkdirSync(dir, { recursive: true });
  const head = { id, title: `Card ${id}`, summary: "One line", status, created_at: "2026-01-02", updated_at: "2026-01-02", ...fields };
  fs.writeFileSync(path.join(dir, `${id}.md`), `---\n${Object.entries(head).map(([k, v]) => `${k}: ${v}`).join("\n")}\n---\n\n${body}\n`);
  if (design !== undefined) fs.writeFileSync(path.join(dir, "design.md"), design);
  if (plan !== undefined) fs.writeFileSync(path.join(dir, "plan.md"), plan);
  return dir;
}
