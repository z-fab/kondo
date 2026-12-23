import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readCard, STAGES } from "../lib/store.mjs";
import { decisionsOf } from "../lib/memory.mjs";
import { readPlan } from "../lib/docs.mjs";
import { load, notices, PASSAGES } from "../lib/gates.mjs";
import { answer, ask, createCard, markStep, moveCard, note, setCard } from "../lib/actions.mjs";
import { checkAll, checkCard } from "../lib/check.mjs";
import { bytes, commit, gitIn, putCard, tempRepo } from "./helpers.mjs";

const OK = { userSaid: "pode" };
const DECISION = '## Decisions\n- 2026-01-02: [decision] One. (user, chat "1") ^aaaa #s1';
const DESIGN = "One ^aaaa.\n\n## Overview\nx\n\n## How it works\nx\n\n## Out of scope\nx\n";
const plan = ({ task = " ", proof = "", extra = "", tryIt = "## Try it\n- Open it\n" } = {}) => `---\nplan_seq: 1\n---\n## Goal\nGo\n\n## Tasks\n- [${task}] Do it\n\n## Tests\n- [${proof ? "x" : " "}] It works${proof ? ` — evidence: ${proof}` : ""}\n${extra}\n${tryIt}`;
const READY = { body: DECISION, design: DESIGN, plan: plan() };
const DONE_WORK = { body: DECISION, design: DESIGN, plan: plan({ task: "x", proof: "npm test → 1 ok" }) };
const codes = (fn) => {
  try {
    fn();
  } catch (e) {
    if (!e.missing) throw e;
    return e.missing.map((m) => m.code).sort();
  }
  return [];
};
const status = (repo, id) => readCard(repo, id).status;
const file = (repo, id, name) => path.join(repo, ".kondo/cards", id, name);
function deliver(repo, id = "a", more = {}) {
  putCard(repo, id, { status: "building", ...DONE_WORK, ...more });
  return moveCard(repo, { id, to: "review", ref: `commit:${commit(repo)}` });
}

// One accepted and one refused case for each line of the table.
const CASES = {
  "idea>shaping": [{}, {}, { fields: { summary: "" } }, {}, ["summary"]],
  "shaping>ready": [READY, OK, { body: DECISION }, OK, ["no_design", "no_plan"]],
  "shaping>building": [READY, OK, READY, {}, ["user"]],
  "ready>building": [READY, OK, { ...READY, plan: plan().replace("plan_seq: 1", "plan_seq: 0") }, OK, ["plan_behind"]],
  "ready>shaping": [READY, { note: "rethink" }, READY, {}, ["reason"]],
  "building>shaping": [READY, { note: "it does not work" }, READY, {}, ["reason"]],
  "building>review": [DONE_WORK, { ref: "HEAD" }, READY, { ref: "HEAD" }, ["open_tasks"]],
  "review>review": [DONE_WORK, { ref: "HEAD" }, DONE_WORK, {}, ["delivery_ref"]],
  "review>building": [DONE_WORK, { ...OK, adjust: ["Bigger text"] }, DONE_WORK, OK, ["adjust"]],
  "review>done": [{ ...DONE_WORK, fields: { delivery: "PR#1" } }, { ...OK, delivery: "NOW" }, DONE_WORK, { ...OK, delivery: "NOW" }, ["no_delivery"]],
  "*>archived": [{}, { ...OK, note: "no longer needed" }, {}, { note: "x" }, ["user"]],
  "archived>shaping": [{}, OK, { body: "## Log\n- 2026-01-02: review -> done by=user via=chat \"ok\"" }, OK, ["was_done"]],
};

test("every passage of the table has an accepted and a refused case", (t) => {
  assert.deepEqual(Object.keys(CASES).sort(), PASSAGES.map((p) => `${p.from}>${p.to}`).sort());
  for (const [key, [goodCard, goodInput, badCard, badInput, why]] of Object.entries(CASES)) {
    const repo = tempRepo(t, { git: true });
    const [from, to] = key.replace("*", "idea").split(">");
    const run = (id, card, input) => {
      putCard(repo, id, { status: from, ...card });
      const sha = commit(repo);
      const args = { ...input, id, to };
      if (args.ref === "HEAD") args.ref = `commit:${sha}`;
      if (args.delivery === "NOW") args.delivery = "00000000";
      if (args.delivery && codes(() => moveCard(repo, args)).includes("other_delivery")) {
        try {
          moveCard(repo, args);
        } catch (e) {
          args.delivery = e.message.match(/now has ([0-9a-f]{8})/)[1];
        }
      }
      return () => moveCard(repo, args);
    };
    const refused = run("bad", badCard, badInput);
    const before = bytes(path.join(repo, ".kondo/cards"));
    assert.deepEqual(codes(refused), why, `${key} refused`);
    assert.deepEqual(bytes(path.join(repo, ".kondo/cards")), before, `${key} wrote nothing`);
    run("good", goodCard, goodInput)();
    assert.equal(status(repo, "good"), to, `${key} accepted`);
  }
});

test("a passage outside the table is refused and writes nothing, done included", (t) => {
  const repo = tempRepo(t, { git: true });
  const exists = (from, to) => PASSAGES.some((p) => p.to === to && (p.from === from || (p.from === "*" && from !== to)));
  for (const from of STAGES) {
    putCard(repo, from, { status: from, ...DONE_WORK, fields: { delivery: "PR#1" } });
    for (const to of STAGES.filter((s) => !exists(from, s))) {
      const before = bytes(path.join(repo, ".kondo/cards"));
      const found = codes(() => moveCard(repo, { id: from, to, ...OK, note: "x", ref: "PR#1", adjust: ["y"] }));
      assert.deepEqual(found, [from === to ? "same_stage" : "no_passage"], `${from} > ${to}`);
      assert.deepEqual(bytes(path.join(repo, ".kondo/cards")), before);
    }
  }
});

test("check <id> lists everything at once, with the same rules as move, and is clean once fixed", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a", {
    body: `## Open Questions\n- [ ] Which color? <!-- ^qqqq -->\n\n${DECISION}`,
    design: "No decision here. ![p](refs/p.png)\n\n## Prototype\n[open](refs/p.html)\n", plan: "## Goal\n\n## Tasks\n1. loose\n",
  });
  const found = checkCard(repo, "a");
  const all = ["design_behind", "design_links", "open_questions", "plan_behind", "plan_format", "plan_goal", "plan_screens", "plan_tasks", "plan_tests"];
  assert.deepEqual(found.missing.map((m) => m.code).sort(), all);
  assert.deepEqual(codes(() => moveCard(repo, { id: "a", to: "ready", ...OK })), all);
  assert.equal(found.ok, false);
  answer(repo, { id: "a", answer: "Blue", ...OK });
  const id = decisionsOf(readCard(repo, "a")).at(-1).id;
  fs.mkdirSync(file(repo, "a", "refs"));
  fs.writeFileSync(file(repo, "a", "refs/p.html"), "x");
  fs.writeFileSync(file(repo, "a", "design.md"), `${DESIGN}\nBlue ^${id}\n\n## Prototype\n[open](refs/p.html)\n`);
  fs.writeFileSync(file(repo, "a", "plan.md"), plan({ extra: "\n## Screens\n- [ ] Home\n" }).replace("plan_seq: 1", "plan_seq: 2"));
  const clean = checkCard(repo, "a");
  assert.deepEqual([clean.missing, clean.notices, clean.ok], [[], [], true]);
  moveCard(repo, { id: "a", to: "ready", ...OK });
});

test("work without code says how to check it", (t) => {
  const repo = tempRepo(t);
  const manual = (why) => `---\nplan_seq: 1\n---\n## Goal\nGo\n## Tasks\n- [ ] Write\n## How to check\n${why}\n- [ ] Read it aloud\n## Try it\n- Read\n`;
  putCard(repo, "a", { ...READY, plan: manual("") });
  assert.deepEqual(codes(() => moveCard(repo, { id: "a", to: "ready", ...OK })), ["plan_manual"]);
  putCard(repo, "a", { ...READY, plan: manual("No code: it is a text.") });
  moveCard(repo, { id: "a", to: "ready", ...OK });
});

test("a new decision takes the approval of the Design away; editing the text only gives a notice", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a", READY);
  moveCard(repo, { id: "a", to: "ready", ...OK });
  fs.appendFileSync(file(repo, "a", "design.md"), "\nBetter words.\n");
  assert.deepEqual(checkCard(repo, "a").notices.map((n) => n.code), ["design_edited"]);
  assert.equal(status(repo, "a"), "ready");
  note(repo, { id: "a", text: "Change the label", decision: true, noDesign: "only a label", ...OK });
  assert.equal(status(repo, "a"), "ready");
  const out = note(repo, { id: "a", text: "Something else", decision: true, ...OK });
  assert.match(out.message, /back to shaping/);
  assert.equal(status(repo, "a"), "shaping");
  assert.deepEqual(codes(() => moveCard(repo, { id: "a", to: "building", ...OK })), ["design_behind", "plan_behind"]);
});

test("the limit of work and the order of the queue only warn", (t) => {
  const repo = tempRepo(t);
  for (const id of ["x", "y"]) putCard(repo, id, { status: "building", ...READY });
  for (const id of ["first", "second"]) {
    putCard(repo, id, READY);
    moveCard(repo, { id, to: "ready", ...OK });
  }
  const out = moveCard(repo, { id: "second", to: "building", ...OK });
  assert.match(out.warnings.join("\n"), /3 cards in building.*\n.*ahead of 1 card\(s\) in the queue: first/);
  assert.equal(status(repo, "second"), "building");
  putCard(repo, "third", READY);
  moveCard(repo, { id: "third", to: "ready", ...OK });
  setCard(repo, { id: "third", rank: 1, ...OK });
  assert.ok(readCard(repo, "third").rank < readCard(repo, "first").rank);
});

test("an approval reaches only the delivery the user saw", (t) => {
  const repo = tempRepo(t, { git: true });
  const seen = deliver(repo).delivery;
  assert.deepEqual(codes(() => moveCard(repo, { id: "a", to: "done", ...OK })), ["which_delivery"]);
  const again = moveCard(repo, { id: "a", to: "review", ref: "PR#2" }).delivery;
  assert.notEqual(seen, again);
  assert.deepEqual(codes(() => moveCard(repo, { id: "a", to: "done", delivery: seen, ...OK })), ["other_delivery"]);
  assert.deepEqual(codes(() => moveCard(repo, { id: "a", to: "done", delivery: seen }, { via: "board" })), ["other_delivery", "user"]);
  assert.deepEqual(codes(() => moveCard(repo, { id: "a", to: "done", delivery: seen, via: "board" })), ["other_delivery"]);
  moveCard(repo, { id: "a", to: "done", delivery: again, ...OK });
  assert.equal(readCard(repo, "a").doc.data.approved, again);
});

test("a missing proof is accepted one by one; a failed check never passes; a hand-written 'kept' is no proof", (t) => {
  const repo = tempRepo(t, { git: true });
  const out = deliver(repo, "a", { plan: plan({ task: "x", proof: "npm test → ok", extra: "- [x] Trust me — kept (round 1): really\n- [ ] On the phone\n" }) });
  assert.deepEqual(out.pending, ["Trust me", "On the phone"]);
  const go = (accept) => codes(() => moveCard(repo, { id: "a", to: "done", delivery: out.delivery, accept, ...OK }));
  assert.deepEqual(go([]), ["unaccepted"]);
  assert.deepEqual(go(["Trust me"]), ["unaccepted"]);
  assert.deepEqual(go(["Trust me", "On the phone", "Other"]), ["unknown_accept"]);
  assert.deepEqual(go(["Trust me", "On the phone"]), []);
  assert.match(readCard(repo, "a").log.at(-1).note, /accepted without proof: "Trust me", "On the phone"/);
  putCard(repo, "b", { status: "building", ...DONE_WORK, plan: plan({ task: "x", extra: "- [ ] Bad — failed: 2 broken\n" }) });
  assert.deepEqual(codes(() => moveCard(repo, { id: "b", to: "review", ref: "PR#1" })), ["failed_checks"]);
});

test("changing the delivered files drops the delivery; .kondo/, other files and the commit itself do not", (t) => {
  const repo = tempRepo(t, { git: true });
  putCard(repo, "a", { status: "building", ...DONE_WORK });
  commit(repo);
  assert.throws(() => moveCard(repo, { id: "a", to: "review", ref: "checkout" }), /no change to deliver/);
  fs.writeFileSync(path.join(repo, "app.txt"), "two\n");
  const { delivery } = moveCard(repo, { id: "a", to: "review", ref: "checkout" });
  const done = () => codes(() => moveCard(repo, { id: "a", to: "done", delivery, dryRun: true, ...OK }));
  fs.writeFileSync(path.join(repo, "other.txt"), "another session\n");
  note(repo, { id: "a", text: "Checked by hand" });
  assert.deepEqual(done(), []);
  fs.writeFileSync(path.join(repo, "app.txt"), "three\n");
  assert.deepEqual(done(), ["delivery_changed"]);
  assert.deepEqual(checkCard(repo, "a").notices.map((n) => n.code), ["delivery_changed"]);
  fs.writeFileSync(path.join(repo, "app.txt"), "two\n");
  const sha = commit(repo);
  assert.deepEqual(done(), []);
  moveCard(repo, { id: "a", to: "done", delivery, ...OK });
  setCard(repo, { id: "a", commit: sha });
  assert.equal(readCard(repo, "a").doc.data.delivery_commit, `commit:${sha}`);
  assert.throws(() => setCard(repo, { id: "a", commit: "HEAD~1" }), /must be checkout, commit/);
});

test("adjustments become tasks and every proof waits to be renewed", (t) => {
  const repo = tempRepo(t, { git: true });
  deliver(repo);
  moveCard(repo, { id: "a", to: "building", adjust: ["Bigger text", "Fix the date"], ...OK });
  const now = readPlan(readCard(repo, "a"));
  assert.deepEqual(now.tasks.map((x) => [x.text, x.state]), [["Do it", "done"], ["Bigger text", "todo"], ["Fix the date", "todo"]]);
  assert.deepEqual(now.tests.map((x) => [x.text, x.state, x.previous]), [["It works", "pending", "npm test → 1 ok"]]);
  assert.equal(readCard(repo, "a").delivery, "");
});

test("a finished card changes by no action, and an edit of its Plan is reported", (t) => {
  const repo = tempRepo(t, { git: true });
  const { delivery } = deliver(repo);
  moveCard(repo, { id: "a", to: "done", delivery, ...OK });
  for (const run of [
    () => note(repo, { id: "a", text: "x", decision: true, ...OK }), () => ask(repo, { id: "a", question: "x?" }), () => answer(repo, { id: "a", answer: "x", ...OK }),
    () => setCard(repo, { id: "a", next: "x" }), () => setCard(repo, { id: "a", pause: "x", until: "later", ...OK }), () => setCard(repo, { id: "a", commit: "HEAD" }),
  ]) assert.throws(run, /is done|checkout delivery/);
  assert.deepEqual(checkAll(repo).errors, []);
  fs.writeFileSync(file(repo, "a", "plan.md"), fs.readFileSync(file(repo, "a", "plan.md"), "utf8").replace("- [x] Do it", "- [x] Do it\n- [ ] And this"));
  assert.deepEqual(checkAll(repo).errors.map((e) => e.code), ["done_changed"]);
});

test("a pause needs a way back, blocks the passages and ends with the user's word", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a", READY);
  assert.throws(() => setCard(repo, { id: "a", pause: "later", ...OK }), /date or a condition/);
  assert.throws(() => setCard(repo, { id: "a", pause: "later", until: "2020-01-01", ...OK }), /in the future/);
  assert.throws(() => setCard(repo, { id: "a", pause: "later", until: "cover ready" }), /user's decision/);
  setCard(repo, { id: "a", pause: "later", until: "cover ready", ...OK });
  assert.deepEqual(codes(() => moveCard(repo, { id: "a", to: "ready", ...OK })), ["paused"]);
  setCard(repo, { id: "a", resume: true, ...OK });
  assert.equal(readCard(repo, "a").hold, "");
});

test("links: no unknown card, no circle; replacing a card links the new one", (t) => {
  const repo = tempRepo(t);
  createCard(repo, { id: "a", title: "Dark theme" });
  const out = createCard(repo, { id: "b", title: "Theme picker", follows: ["a"] });
  assert.deepEqual(out.like.map((l) => l.id), ["a"]);
  assert.throws(() => setCard(repo, { id: "a", follows: ["b"] }), /close a circle/);
  assert.throws(() => setCard(repo, { id: "a", related: ["zz"] }), /no card "zz"/);
  createCard(repo, { id: "c", title: "Other" });
  moveCard(repo, { id: "a", to: "archived", supersededBy: "c", ...OK });
  assert.deepEqual(readCard(repo, "c").follows, ["a"]);
});

test("a dry run of each action leaves .kondo/ as it was, byte for byte", (t) => {
  const repo = tempRepo(t, { git: true });
  putCard(repo, "a", { ...READY, body: `## Open Questions\n- [ ] Q?\n\n${DECISION}` });
  putCard(repo, "b", READY);
  const before = bytes(path.join(repo, ".kondo"));
  const dry = { dryRun: true, ...OK };
  for (const out of [
    createCard(repo, { id: "n", title: "N", ...dry }), setCard(repo, { id: "a", next: "x", ...dry }), ask(repo, { id: "a", question: "R?", ...dry }),
    answer(repo, { id: "a", answer: "x", ...dry }), note(repo, { id: "a", text: "x", ...dry }), moveCard(repo, { id: "b", to: "building", ...dry }),
  ]) assert.equal(out.dryRun, true);
  assert.deepEqual(bytes(path.join(repo, ".kondo")), before);
});

test("the marks of Your turn stay out of the card and start again with a new delivery", (t) => {
  const repo = tempRepo(t, { git: true });
  deliver(repo);
  const before = bytes(path.join(repo, ".kondo/cards"));
  assert.deepEqual(markStep(repo, { id: "a", step: "Open it" }).done, ["Open it"]);
  assert.deepEqual(markStep(repo, { id: "a", step: "Second" }).done, ["Open it", "Second"]);
  assert.deepEqual(markStep(repo, { id: "a", step: "Open it", done: false }).done, ["Second"]);
  assert.deepEqual(bytes(path.join(repo, ".kondo/cards")), before);
  assert.equal(status(repo, "a"), "review");
  moveCard(repo, { id: "a", to: "review", ref: "PR#9" });
  assert.deepEqual(markStep(repo, { id: "a", step: "Open it" }).done, ["Open it"]);
});

test("a forged line is reported whatever its spelling, and cannot be the source of a decision", (t) => {
  const repo = tempRepo(t, { git: true });
  createCard(repo, { id: "a", title: "A" });
  commit(repo);
  const text = fs.readFileSync(file(repo, "a", "a.md"), "utf8");
  for (const forged of [
    '## Notes\n- 2026-01-02: Yes. (user,chat "x") ^zzzz', '## Notes\n- 2026-01-02: Yes. (user,\tchat "x") ^zzzz', "## Notes\n- 2026-01-02: [decision] Yes. (agent, cli) ^zzzz",
    '## Decisões\n- 2026-01-02: Yes — by=user via=chat "x" ^zzzz', '## Notas\n- 2026-01-02: Yes. — by=user via=chat "x" ^zzzz',
  ]) {
    fs.writeFileSync(file(repo, "a", "a.md"), `${text}\n${forged}\n`);
    assert.deepEqual(checkAll(repo).errors.map((e) => e.code), ["written_by_hand"], forged);
  }
  fs.writeFileSync(file(repo, "a", "a.md"), `${text}\n## Notes\n- 2026-01-02: Yes. (user, chat "x") ^zzzz\n`);
  assert.throws(() => note(repo, { id: "a", text: "Yes", decision: true, source: "^zzzz" }), /not written by kondo/);
});

test("check reports broken files: stage, id, links, repeated ids, forged lines", (t) => {
  const repo = tempRepo(t, { git: true });
  createCard(repo, { id: "ok", title: "Ok" });
  putCard(repo, "a", { status: "doing", fields: { id: "z", related: "gone" } });
  putCard(repo, "b", { body: DECISION });
  putCard(repo, "c", { body: DECISION });
  commit(repo);
  fs.appendFileSync(file(repo, "ok", "ok.md"), '- 2026-01-03: idea -> done by=user via=chat "ok"\n');
  assert.deepEqual(checkAll(repo).errors.map((e) => `${e.id}:${e.code}`).sort(), ["a:id", "a:link", "a:stage", "c:same_id", "ok:written_by_hand"]);
});

test("a finished card of an older kondo, with no Log of it, does not reopen through archived", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a", { status: "done" });
  moveCard(repo, { id: "a", to: "archived", note: "old", ...OK });
  assert.deepEqual(codes(() => moveCard(repo, { id: "a", to: "shaping", ...OK })), ["was_done"]);
});

test("a failure written after a previous proof is a failure", (t) => {
  const repo = tempRepo(t, { git: true });
  deliver(repo);
  moveCard(repo, { id: "a", to: "building", adjust: ["Fix"], ...OK });
  const at = file(repo, "a", "plan.md");
  fs.writeFileSync(at, fs.readFileSync(at, "utf8").replace("- [ ] Fix", "- [x] Fix").replace(/(— previous: .+)/, "$1 — failed: crash"));
  const check = readPlan(readCard(repo, "a")).tests[0];
  assert.deepEqual([check.state, check.result, check.previous, check.text], ["failed", "crash", "npm test → 1 ok", "It works"]);
  assert.deepEqual(codes(() => moveCard(repo, { id: "a", to: "review", ref: `commit:${commit(repo)}` })), ["failed_checks"]);
  fs.writeFileSync(at, fs.readFileSync(at, "utf8").replace("- [ ] It works — previous: npm test → 1 ok — failed: crash", "- [x] It works — previous: npm test → 1 ok — evidence: npm test → 2 ok"));
  assert.equal(readPlan(readCard(repo, "a")).tests[0].proof.result, "2 ok");
});

test("adjustments asked on an old delivery do not undo a newer one", (t) => {
  const repo = tempRepo(t, { git: true });
  const first = deliver(repo).delivery;
  const second = moveCard(repo, { id: "a", to: "review", ref: `commit:${commit(repo)}` }).delivery;
  assert.notEqual(first, second);
  assert.deepEqual(codes(() => moveCard(repo, { id: "a", to: "building", adjust: ["Fix"], delivery: first, ...OK })), ["other_delivery"]);
  moveCard(repo, { id: "a", to: "building", adjust: ["Fix"], delivery: second, ...OK });
});

test("two missing proofs with the same words cannot be accepted together", (t) => {
  const repo = tempRepo(t);
  putCard(repo, "a", { status: "review", fields: { delivery: "PR#1" }, plan: plan({ task: "x", extra: "- [ ] It works" }) });
  const out = codes(() => moveCard(repo, { id: "a", to: "done", delivery: "x", accept: ["It works"], ...OK }));
  assert.ok(out.includes("plan_format"), out.join());
});

test("a checkout with only a submodule changed is not a delivery; mixed with files, it says what is not covered", (t) => {
  const repo = tempRepo(t, { git: true });
  const other = tempRepo(t, { git: true });
  gitIn(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", other, "lib");
  commit(repo);
  fs.writeFileSync(path.join(repo, "lib/app.txt"), "two\n");
  putCard(repo, "a", { status: "building", ...DONE_WORK });
  assert.throws(() => moveCard(repo, { id: "a", to: "review", ref: "checkout" }), /no change to deliver/);
  fs.writeFileSync(path.join(repo, "app.txt"), "two\n");
  assert.match(moveCard(repo, { id: "a", to: "review", ref: "checkout" }).warnings.join(), /not covered by this delivery: lib/);
});

test("check says a paused card cannot move, and a decision can replace the line it quotes", (t) => {
  const repo = tempRepo(t, { git: true });
  putCard(repo, "a", { ...READY, status: "ready" });
  commit(repo);
  setCard(repo, { id: "a", pause: "later", until: "the cover", ...OK });
  assert.deepEqual(checkCard(repo, "a").missing.map((m) => m.code), ["paused"]);
  note(repo, { id: "a", text: "Two", decision: true, ...OK });
  const last = decisionsOf(readCard(repo, "a")).at(-1).id;
  note(repo, { id: "a", text: "Two, in blue", decision: true, source: last, replaces: last });
  assert.deepEqual(decisionsOf(readCard(repo, "a")).map((d) => d.text), ["One.", "Two, in blue."]);
});

test("a new text of the Design is pointed out only when no decision explains it", (t) => {
  const repo = tempRepo(t);
  const put = (seq) => putCard(repo, "a", { status: "building", fields: { design_ok: "1:0000", seq }, body: `## Decisions\n${Array.from({ length: seq }, (_, i) => `- 2026-01-02: [decision] Choice ${i}. (user, chat "yes") ^aaa${i + 1} #s${i + 1}`).join("\n")}\n`, design: "It does this (^aaa1, ^aaa2).\n" });
  const codes = () => notices(load(repo, readCard(repo, "a"))).map((n) => n.code);
  put(1);
  assert.ok(codes().includes("design_edited"));
  put(2);
  assert.ok(!codes().includes("design_edited"));
});
