import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { libraryLint } from "./lint.mjs";

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "kondo-lint-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  };
  git("init", "-qb", "main");
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  const commit = () => {
    git("add", ".");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  };
  return { dir, git, write, commit };
}

const kinds = (result, kind) => result.findings.filter((finding) => finding.kind === kind);

test("diff checks committed, staged, unstaged and untracked additions from the merge-base", (t) => {
  const { dir, git, write, commit } = fixture(t);
  write("same.css", ".legacy { color: #aaa; }\n");
  write("modified.css", ".before {\n  color: #bbb;\n}\n");
  const base = commit();
  git("checkout", "-qb", "feature");
  write("committed.css", ".committed {}\n");
  commit();
  write("staged.less", ".staged {}\n");
  git("add", "staged.less");
  write("modified.css", ".before {\n  color: #ccc;\n}\n.standalone {}\n");
  write("staged.less", ".staged {}\n.also-dirty {}\n");
  write("untracked file.css", ".untracked {}\n");
  write("markup.js", 'const css = ".not-css {}";\n');
  write(".gitignore", "ignored.css\n");
  write("ignored.css", ".ignored {}\n");
  const result = libraryLint(dir, { diff: true });
  assert.equal(result.base, base);
  assert.deepEqual(result.files, ["committed.css", "modified.css", "staged.less", "untracked file.css"]);
  assert.deepEqual(kinds(result, "new-class").map(({ text, line }) => [text, line]),
    [[".committed", 1], [".standalone", 4], [".staged", 1], [".also-dirty", 2], [".untracked", 1]]);
  assert.deepEqual(kinds(result, "loose-color"), []);
  assert.ok(kinds(libraryLint(dir), "new-class").some(({ text }) => text === ".legacy"));
  const head = git("rev-parse", "HEAD");
  assert.ok(!libraryLint(dir, { diff: true, base: head }).files.includes("committed.css"));
  assert.throws(() => libraryLint(dir, { diff: true, base: "--help" }), /Unknown Library lint base/);
});

test("library fields in proposed entries register classes and provide suggestions and forbidden selectors", (t) => {
  const { dir, write, commit } = fixture(t);
  write(".kondo/library.md", [
    "## Foundations",
    "- color-brand · color · active · app.css — --color-brand",
    "- small-gap · space · proposed · app.css — --small-gap",
    "",
    "## Components",
    "- button · component · proposed · app.css — Action Button",
    "  selector: .btn",
    "  variants: muted=.btn.muted · danger=.btn.danger",
    "  states: tooltip=.tooltip[aria-hidden=false] · hover=:hover",
    "  never: .btn.danger:disabled",
    "  never: .btn.muted:disabled",
    "  use for: dialog actions",
  ].join("\n"));
  commit();
  write("app.css", [
    ":root { --color-brand: #123; --small-gap: 1rem; }",
    'html[data-theme="dark"] { --color-brand: #456; }',
    '@media (prefers-color-scheme: light) { :root { --extra: rgb(1 2 3); } }',
    '.dialog-button, .btn.muted, .tooltip { --local: #abcd; color: oklch(40% .1 20); }',
    '.btn.danger:disabled, .btn.muted:disabled { color: hsl(0 0% 0%); }',
    '.btn[value=".string"] { background: url(icon.svg#fade); content: "#333 .quoted /*"; }',
    '/* .comment { color: #f00; } */',
  ].join("\n"));
  const { findings } = libraryLint(dir, { diff: true });
  assert.deepEqual(findings.map(({ kind, line, text, similar }) => [kind, line, text, similar]), [
    ["new-token", 3, "--extra", []],
    ["new-class", 4, ".dialog-button", ["button"]],
    ["loose-color", 4, "#abcd", []],
    ["loose-color", 4, "oklch(40% .1 20)", []],
    ["never", 5, ".btn.danger:disabled", []],
    ["never", 5, ".btn.muted:disabled", []],
    ["loose-color", 5, "hsl(0 0% 0%)", []],
  ]);
});

test("style blocks preserve source lines and Sass indentation scopes declarations", (t) => {
  const { dir, write, commit } = fixture(t);
  write(".kondo/library.md", "## Foundations\n- ink · color · active · app.css — --ink\n");
  commit();
  for (const ext of ["astro", "svelte", "vue", "html"]) {
    write(`app.${ext}`, [
      '<div class="markup"><script>const css = "<style>.fake {}</style>";</script></div>',
      '<!-- <style>.comment {}</style> -->',
      '<style data-test=">" lang="scss">',
      '.card {',
      '  &:hover { color: #aabbcc; } // .ignored {}',
      '}',
      '</style><style>.second {}</style>',
    ].join("\n"));
  }
  write("app.sass", ":root\n  --theme-color: #fff\n  @media (prefers-color-scheme: dark)\n    --theme-dark: #000\n.card\n  color: #123\n");
  const result = libraryLint(dir, { diff: true });
  for (const ext of ["astro", "svelte", "vue", "html"]) {
    assert.deepEqual(result.findings.filter(({ file }) => file === `app.${ext}`).map(({ line, text }) => [line, text]),
      [[4, ".card"], [5, "#aabbcc"], [7, ".second"]]);
  }
  assert.deepEqual(result.findings.filter(({ file }) => file === "app.sass").map(({ line, text }) => [line, text]),
    [[2, "--theme-color"], [4, "--theme-dark"], [5, ".card"], [6, "#123"]]);
});

test("diff avoids worktree Git filters and reports only changed parts of multiline rules", (t) => {
  const { dir, git, write, commit } = fixture(t);
  write(".kondo/library.md", "## Foundations\n- ink · color · active · app.css — --ink\n");
  write("app.css", ".unchanged,\n.old {\n  color: rgb(\n    1 2 3\n  );\n}\n");
  commit();
  write(".gitattributes", "*.css filter=project\n");
  git("config", "filter.project.clean", "touch filter-ran; cat");
  git("config", "filter.project.required", "true");
  write("app.css", ".unchanged,\n.new {\n  color: rgb(\n    4 5 6\n  );\n}\n");
  const { findings } = libraryLint(dir, { diff: true });
  assert.deepEqual(findings.map(({ line, text }) => [line, text]), [[2, ".new"], [4, "rgb( 4 5 6 )"]]);
  assert.equal(fs.existsSync(path.join(dir, "filter-ran")), false);
});

test("diff ignores unchanged lines after a Git rename and deletions in the renamed file", (t) => {
  const { dir, git, write, commit } = fixture(t);
  write("before.css", ".existing {}\n.removed {}\n");
  const base = commit();
  git("mv", "before.css", "after.css");
  write("after.css", ".existing {}\n");
  assert.deepEqual(libraryLint(dir, { diff: true, base }), { base, files: [], findings: [], skipped: [] });
  write("after.css", ".existing {}\n.added {}\n");
  assert.deepEqual(libraryLint(dir, { diff: true, base }).findings,
    [{ kind: "new-class", file: "after.css", line: 2, text: ".added", similar: [] }]);
});

test("diff hashes unchanged blobs without spawning cat-file for them", (t) => {
  const { dir, write, commit } = fixture(t);
  write("same.css", ".legacy { color: #abc; }\r\n");
  write("changed.css", ".old {}\n");
  const base = commit();
  write("changed.css", ".new {}\n");
  const trace = path.join(dir, "git-trace");
  const previous = process.env.GIT_TRACE;
  process.env.GIT_TRACE = trace;
  try {
    assert.deepEqual(libraryLint(dir, { diff: true, base }).files, ["changed.css"]);
  } finally {
    if (previous === undefined) delete process.env.GIT_TRACE;
    else process.env.GIT_TRACE = previous;
  }
  const reads = fs.readFileSync(trace, "utf8").split("\n").filter((line) => line.includes("cat-file blob"));
  assert.equal(reads.length, 1);
  assert.match(reads[0], /:\.\/changed\.css/);
});

test("caps current files and baseline blobs at 2 MB and skips non-regular files", (t) => {
  const { dir, write, commit } = fixture(t);
  const limit = 2 * 1024 * 1024;
  write("old-large.css", " ".repeat(limit + 1));
  write("pipe.css", ".old {}");
  const base = commit();
  write("old-large.css", ".smaller {}");
  write("large.css", " ".repeat(limit + 1));
  write("limit.css", `/*${" ".repeat(limit - 4)}*/`);
  fs.unlinkSync(path.join(dir, "pipe.css"));
  if (process.platform !== "win32") execFileSync("mkfifo", [path.join(dir, "pipe.css")]);
  const diff = libraryLint(dir, { diff: true, base });
  assert.deepEqual(diff.skipped, ["large.css", "old-large.css"]);
  assert.deepEqual(diff.files, ["limit.css"]);
  const full = libraryLint(dir);
  assert.deepEqual(full.skipped, ["large.css"]);
  assert.deepEqual(full.files, ["limit.css", "old-large.css"]);
});

test("diff uses origin/HEAD and relative paths for a ledger below the Git root", (t) => {
  const { dir, git, write, commit } = fixture(t);
  write("web/old.css", ".old {}\n.untouched {}\n");
  const base = commit();
  git("update-ref", "refs/remotes/origin/trunk", base);
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  git("branch", "-m", "feature");
  git("mv", "web/old.css", "web/app.css");
  git("commit", "-qm", "rename");
  write("web/app.css", ".changed {}\n.untouched {}\n");
  write("web/.kondo/library.md", "## Components\n");
  write("root.css", ".outside {}");
  const result = libraryLint(path.join(dir, "web"), { diff: true });
  assert.equal(result.base, base);
  assert.deepEqual(result.files, ["app.css"]);
  assert.deepEqual(result.findings.map(({ text }) => text), [".changed"]);
});

test("inactive entries contribute no lint rules or suggestions and foundations register token scopes", (t) => {
  const { dir, write } = fixture(t);
  write(".kondo/library.md", [
    "## Foundations",
    "- ink · color · active · app.css — --ink",
    "  scope: .palette",
    "- dead · color · rejected · app.css — --dead",
    "  scope: .dead",
    "## Components",
    "- retired · component · retired · app.css — Unlisted",
    "  selector: .unlisted",
    "  variants: alt=.retired-alt",
    "  states: hidden=.retired-hidden",
    "  never: .unlisted.retired-alt",
  ].join("\n"));
  write("app.css", [
    '.palette, html[data-theme="dark"] { --ink: #fff; --dead: #abc; }',
    '.palette, .unlisted { --local: #def; }',
    'html [data-theme="dark"] { --local: #123; }',
    '.dead, .unlisted.retired-alt, .retired-hidden { --local: #456; }',
    ':root { [data-theme="dark"] { --local: #789; } }',
  ].join("\n"));
  assert.deepEqual(libraryLint(dir).findings.map(({ kind, line, text, similar }) => [kind, line, text, similar]), [
    ["new-token", 1, "--dead", []],
    ["new-class", 2, ".unlisted", []],
    // One member that is a token scope makes the declaration a token (the rule shared with library tokens).
    ["new-token", 2, "--local", []],
    ["loose-color", 3, "#123", []],
    ["new-class", 4, ".dead", []],
    ["new-class", 4, ".unlisted", []],
    ["new-class", 4, ".retired-alt", []],
    ["new-class", 4, ".retired-hidden", []],
    ["loose-color", 4, "#456", []],
    ["loose-color", 5, "#789", []],
  ]);
});

test("inline styles after self-closing tags and nested color functions are read once", (t) => {
  const { dir, write } = fixture(t);
  write(".kondo/library.md", "## Foundations\n- ink · color · active · app.css — --ink\n");
  write("app.vue", [
    '<script src="external.js"/>',
    '<style src="external.css" />',
    '<style>',
    '.card { color: rgb(var(--ink, #123)); background: rgba(from #456 r g b / .5) #789; }',
    '</style>',
    '<script>const css = "<style>.fake {}</style>";</script>',
  ].join("\n"));
  assert.deepEqual(libraryLint(dir).findings.map(({ line, text }) => [line, text]), [
    [4, ".card"], [4, "rgba(from #456 r g b / .5)"], [4, "#789"],
  ]);
});

test("diff finds a forbidden nested selector when only the parent changes", (t) => {
  const { dir, write, commit } = fixture(t);
  write(".kondo/library.md", [
    "## Components",
    "- button · component · active · app.scss — Button",
    "  selector: .btn",
    "  never: .btn.sec",
  ].join("\n"));
  write("app.scss", ".old {\n  &:is(.btn) { }\n  &.sec { }\n}\n");
  const base = commit();
  write("app.scss", ".btn {\n  &:is(.btn) { }\n  &.sec { }\n}\n");
  assert.deepEqual(libraryLint(dir, { diff: true, base }).findings, [
    { kind: "never", file: "app.scss", line: 1, text: ".btn.sec", similar: [] },
  ]);
});

test("preprocessor variables, parent selectors, interpolation and escaped classes preserve their scope", (t) => {
  const { dir, write } = fixture(t);
  write(".kondo/library.md", [
    "## Foundations",
    "- ink · color · active · app.css — --ink",
    "## Components",
    "- button · component · active · app.css — Button",
    "  selector: .btn",
    "  never: .btn.sec",
  ].join("\n"));
  write("app.scss", [
    "$top: #abc;",
    ':root { &[data-theme="dark"] { --extra: #123; } }',
    ".btn { &.sec { color: #456; } &.secondary {} }",
    ".btn.secondary {}",
    String.raw`.pre-#{if($x, "#{nested}", ".bogus")}.kept, .sm\:grid {}`,
  ].join("\n"));
  write("app.less", "@top: #abc;\n");
  write("app.sass", [
    "$top: #abc",
    ".btn",
    "  color: rgb(",
    "    1 2 3",
    "  )",
    "  &.sec",
    "    color: #456",
  ].join("\n"));
  const findings = libraryLint(dir).findings;
  const ofFile = (file) => findings.filter((f) => f.file === file).map(({ kind, line, text }) => [kind, line, text]);
  assert.deepEqual(ofFile("app.scss"), [
    ["new-token", 1, "$top"], ["new-token", 2, "--extra"], ["never", 3, ".btn.sec"],
    ["loose-color", 3, "#456"], ["new-class", 3, ".secondary"], ["new-class", 4, ".secondary"],
    ["new-class", 5, ".kept"], ["new-class", 5, String.raw`.sm\:grid`],
  ]);
  assert.deepEqual(ofFile("app.less"), [["new-token", 1, "@top"]]);
  assert.deepEqual(ofFile("app.sass"), [
    ["new-token", 1, "$top"], ["loose-color", 3, "rgb( 1 2 3 )"], ["never", 6, ".btn.sec"],
    ["loose-color", 7, "#456"],
  ]);
});
