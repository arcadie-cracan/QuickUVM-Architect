// Node tests for the minimal text edit (src/textedit.ts — docs/08 R4): the
// smallest replacement between two YAML texts and the span to highlight.
//   npm run test:textedit
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-textedit-"));
const outFile = join(outDir, "textedit.mjs");
await esbuild.build({
  entryPoints: ["src/textedit.ts"],
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { changedSpan, minimalEdit, wholeLines, lineEndOf, withLineEnds, gestureChange } = await import(pathToFileURL(outFile));

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

/** applies an edit to the old text — the round-trip every case must satisfy */
const apply = (old, e) => old.slice(0, e.start) + e.text + old.slice(e.end);

test("identical texts: no edit at all (no WorkspaceEdit, no highlight)", () => {
  assert.equal(minimalEdit("a: 1\n", "a: 1\n"), null);
  assert.equal(minimalEdit("", ""), null);
});

test("an inserted entry in the middle: only that entry is replaced", () => {
  const old = "agents:\n  - name: cmd\n  - name: rsp\nanalysis: {}\n";
  const neu = "agents:\n  - name: cmd\n  - name: mid\n  - name: rsp\nanalysis: {}\n";
  const e = minimalEdit(old, neu);
  assert.equal(apply(old, e), neu, "round-trip");
  assert.equal(e.text, "  - name: mid\n");
  assert.equal(old.slice(e.start, e.end), "", "a pure insertion replaces nothing");
  assert.deepEqual(wholeLines(neu, changedSpan(e)), {
    start: neu.indexOf("  - name: mid"),
    end: neu.indexOf("  - name: mid") + "  - name: mid".length,
  });
});

test("a deleted entry: empty replacement, the highlight collapses to a position", () => {
  const old = "a: 1\nb: 2\nc: 3\n";
  const neu = "a: 1\nc: 3\n";
  const e = minimalEdit(old, neu);
  assert.equal(apply(old, e), neu);
  assert.equal(e.text, "");
  const span = changedSpan(e);
  assert.equal(span.start, span.end);
  const wl = wholeLines(neu, span);
  assert.equal(neu.slice(wl.start, wl.end), "c: 3", "the line where the gap closed");
});

test("a changed value: the replacement is the value, the highlight the whole line", () => {
  const old = "ports:\n  - { name: din, width: 8 }\n";
  const neu = "ports:\n  - { name: din, width: 16 }\n";
  const e = minimalEdit(old, neu);
  assert.equal(apply(old, e), neu);
  assert.equal(e.text, "16");
  const wl = wholeLines(neu, changedSpan(e));
  assert.equal(neu.slice(wl.start, wl.end), "  - { name: din, width: 16 }");
});

test("repeated characters: prefix and suffix never overlap (aa -> aaa, aaa -> aa)", () => {
  for (const [old, neu] of [["aa", "aaa"], ["aaa", "aa"], ["", "x"], ["x", ""], ["ab", "ba"]]) {
    const e = minimalEdit(old, neu);
    assert.equal(apply(old, e), neu, `${JSON.stringify(old)} -> ${JSON.stringify(neu)}`);
    assert.ok(e.start <= e.end && e.end <= old.length);
  }
});

test("CRLF documents: the line widening stops at \\r", () => {
  const old = "a: 1\r\nb: 2\r\n";
  const neu = "a: 1\r\nb: 3\r\n";
  const e = minimalEdit(old, neu);
  assert.equal(e.text, "3");
  const wl = wholeLines(neu, changedSpan(e));
  assert.equal(neu.slice(wl.start, wl.end), "b: 3");
});

test("lineEndOf / withLineEnds: the file's line ends, whatever the mutation wrote", () => {
  assert.equal(lineEndOf("a\r\nb\r\n"), "\r\n");
  assert.equal(lineEndOf("a\nb\n"), "\n");
  assert.equal(lineEndOf(""), "\n", "no line end: LF");
  assert.equal(lineEndOf("one line"), "\n");
  assert.equal(lineEndOf("a\r\nb\r\nc\n"), "\r\n", "mixed: the majority");
  assert.equal(lineEndOf("a\r\nb\nc\n"), "\n");
  assert.equal(withLineEnds("x\r\n", "a\nb\n"), "a\r\nb\r\n");
  assert.equal(withLineEnds("x\r\n", "a\r\nb\n"), "a\r\nb\r\n", "no CR doubled");
  assert.equal(withLineEnds("x\n", "a\r\nb\n"), "a\nb\n");
  assert.equal(withLineEnds("", "a\nb"), "a\nb");
});

test("a gesture on a CRLF file (the validation checklist of Dec 2026): the minimal edit is the change, not the whole file", () => {
  // the mutation's output is LF (the yaml library writes LF); the file is CRLF
  const lf = "project:\n  name: d\ntests:\n  - { name: t1 }\nagents:\n  - name: cmd\n";
  const old = lf.replace(/\n/g, "\r\n");
  const mutated = lf.replace("  - { name: t1 }\n", "  - { name: t1 }\n  - { name: t2 }\n");
  // without the line ends of the file: from the first line end to the end
  const raw = minimalEdit(old, mutated);
  assert.ok(raw.end - raw.start > old.length / 2, "the old behaviour covered most of the file");
  // with them: one line inserted, nothing else touched
  const e = minimalEdit(old, withLineEnds(old, mutated));
  assert.equal(e.start, e.end, "a pure insertion");
  assert.equal(e.text, "  - { name: t2 }\r\n");
  // a mutation that changed nothing but the line ends is no edit at all
  assert.equal(minimalEdit(old, withLineEnds(old, lf)), null);
});

test("gestureChange (review): the highlight is measured on the text that is written", () => {
  const old = "dut:\r\n  name: x\r\nagents:\r\n  - name: cmd\r\n  - name: rsp\r\ncoverage: []\r\n";
  const lf = old.replace(/\r\n/g, "\n");
  const inserted = lf.replace("  - name: rsp\n", "  - name: mid\n  - name: rsp\n");
  const c = gestureChange(old, inserted);
  const after = old.slice(0, c.edit.start) + c.edit.text + old.slice(c.edit.end);
  assert.equal(after.slice(c.span.start, c.span.end), "  - name: mid", "the inserted line, not a drifted span");
  const deleted = lf.replace("  - name: cmd\n", "");
  const d = gestureChange(old, deleted);
  const afterD = old.slice(0, d.edit.start) + d.edit.text + old.slice(d.edit.end);
  // the same lines as the same gesture on the LF file
  const l = gestureChange(lf, deleted);
  const afterL = lf.slice(0, l.edit.start) + l.edit.text + lf.slice(l.edit.end);
  assert.equal(
    afterD.slice(d.span.start, d.span.end).replace(/\r/g, ""),
    afterL.slice(l.span.start, l.span.end),
    "the deletion's highlight is on the same lines as on an LF file"
  );
  assert.equal(
    afterD.slice(0, d.span.start).split("\n").length,
    afterL.slice(0, l.span.start).split("\n").length,
    "... starting on the same line"
  );
  // an empty CRLF buffer (VS Code gives it files.eol): the document's line end decides
  assert.equal(gestureChange("", "a: 1\nb: 2\n", "\r\n").edit.text, "a: 1\r\nb: 2\r\n");
  // a no-op stays one, mixed line ends included
  assert.equal(gestureChange("a: 1\r\nb: 2\r\nc: 3\n", "a: 1\r\nb: 2\r\nc: 3\n"), null);
  assert.equal(withLineEnds("a\r\nb\n", "a\r\nb\n"), "a\r\nb\n");
});

console.log(`\ntest-textedit: ${passed} tests passed.`);
