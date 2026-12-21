import test from "node:test";
import assert from "node:assert/strict";
import { humanizeToastError } from "./ui/toastHumanize.mjs";

test("error toasts drop the kondo commands embedded in server messages and keep every reason", () => {
  assert.equal(humanizeToastError('"x" is on hold: resume it first (kondo set x --release --user-said "...").'), '"x" is on hold: resume it first.');
  assert.equal(humanizeToastError('2 test(s) without evidence (Keyboard; Open): kondo test x --pass <n> --evidence "<command> → <result>".'), "2 test(s) without evidence (Keyboard; Open).");
  assert.equal(humanizeToastError("Moving to review needs --ref. Use kondo move x review --ref commit:<sha>"), "Moving to review needs --ref.");
  assert.equal(
    humanizeToastError("A delivery needs a note of what was checked: kondo note x --note \"...\". 1 task(s) still open (Build): kondo step x --done <n>."),
    "A delivery needs a note of what was checked. 1 task(s) still open (Build).",
  );
  assert.equal(humanizeToastError("Ready → Done is not a step kondo allows. Deliver first."), "Ready → Done is not a step kondo allows. Deliver first.");
  assert.equal(humanizeToastError('Repository is not initialized. Run "kondo init" first.'), "Repository is not initialized.");
  assert.equal(humanizeToastError("Plain message."), "Plain message.");
});
