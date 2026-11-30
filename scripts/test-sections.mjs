// Node tests for the generated bodies a regeneration leaves behind
// (src/sections.ts): reading the marked sections of a generated file, and
// telling a body generated for an earlier configuration from the user's code.
//   npm run test:sections
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-sections-"));
const outFile = join(outDir, "sections.mjs");
await esbuild.build({
  entryPoints: ["src/sections.ts"],
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { fingerprint, judgeSections, sectionBodies, sectionList, sectionPairs } = await import(
  pathToFileURL(outFile)
);

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

const sv = (sections) =>
  `module tb_top;\n${Object.entries(sections)
    .map(([n, b]) => `  // pragma quickuvm custom ${n} begin\n${b}  // pragma quickuvm custom ${n} end\n`)
    .join("")}endmodule\n`;
const ONE = "  cbox dut_inst (.ax(a_if_inst.ax));\n";
const TWO = "  cbox dut_inst (.ax(a_if_inst.ax), .bx(b_if_inst.bx));\n";
const pair = (section, disk, fresh, file = "tb_top.sv") => ({ file, section, disk, fresh });
const names = (refs) => refs.map((r) => `${r.file}:${r.section}`);

test("sectionBodies: every marked section, // and # markers, bodies exact", () => {
  const got = sectionBodies(`${sv({ a: "  x;\n", b: "" })}# pragma quickuvm custom mk begin\nA = 1\n# pragma quickuvm custom mk end\n`);
  // the body runs up to the end MARKER, as in the generator: the marker's own
  // indentation is the body's last characters
  assert.deepEqual([...got], [["a", "  x;\n  "], ["b", "  "], ["mk", "A = 1\n"]]);
});

test("sectionBodies: a file with \\r\\n on disk reads as the generator reads it", () => {
  const lf = sv({ dut_connections: ONE });
  assert.deepEqual([...sectionBodies(lf.replace(/\n/g, "\r\n"))], [...sectionBodies(lf)]);
  assert.equal(sectionBodies(lf).get("dut_connections"), `${ONE}  `);
});

test("sectionBodies: an end marker of another name does not close a section", () => {
  const text = "// pragma quickuvm custom a begin\nx\n// pragma quickuvm custom b end\ny\n// pragma quickuvm custom a end\n";
  assert.deepEqual([...sectionBodies(text)], [["a", "x\n// pragma quickuvm custom b end\ny\n"]]);
  assert.equal(sectionBodies("no markers here\n").size, 0);
});

test("fingerprint: empty for a body with no code, else stable and body-exact", () => {
  assert.equal(fingerprint(""), "");
  assert.equal(fingerprint("  \n\t\n"), "");
  assert.equal(fingerprint(ONE), fingerprint(ONE));
  assert.notEqual(fingerprint(ONE), fingerprint(TWO));
  assert.notEqual(fingerprint(ONE), fingerprint(`${ONE}\n`));
  assert.match(fingerprint(ONE), /^[0-9a-f]{16}$/);
});

test("sectionPairs: the sections both sides have; a file or section on one side only says nothing", () => {
  const got = sectionPairs([
    { file: "tb_top.sv", disk: sv({ a: "old\n", gone: "x\n" }), fresh: sv({ a: "new\n", added: "y\n" }) },
    { file: "new_file.sv", disk: null, fresh: sv({ a: "z\n" }) },
  ]);
  assert.deepEqual(got, [{ file: "tb_top.sv", section: "a", disk: "old\n  ", fresh: "new\n  " }]);
});

test("a fresh folder: nothing to report, every section remembered (empty ones too)", () => {
  const v = judgeSections([pair("dut_connections", ONE, ONE), pair("hook", "", "")], undefined, true);
  assert.deepEqual([v.stale, v.unknown], [[], []]);
  assert.deepEqual(v.memory.gen, { "tb_top.sv|dut_connections": fingerprint(ONE), "tb_top.sv|hook": "" });
});

test("STALE: the body still has the fingerprint it was generated with, and the configuration generates another", () => {
  const seed = judgeSections([pair("dut_connections", ONE, ONE)], undefined, true).memory;
  const v = judgeSections([pair("dut_connections", ONE, TWO)], seed, true);
  assert.deepEqual(names(v.stale), ["tb_top.sv:dut_connections"]);
  assert.deepEqual(v.unknown, []);
  // the memory keeps the OLD fingerprint: it is still stale at the next generation
  assert.deepEqual(v.memory.gen, seed.gen);
  assert.deepEqual(names(judgeSections([pair("dut_connections", ONE, TWO)], v.memory, true).stale), [
    "tb_top.sv:dut_connections",
  ]);
});

test("an EDITED body is the user's: never reported, whatever the configuration generates", () => {
  const seed = judgeSections([pair("dut_connections", ONE, ONE)], undefined, true).memory;
  const mine = `${ONE}  // my probe\n`;
  for (const fresh of [ONE, TWO]) {
    const v = judgeSections([pair("dut_connections", mine, fresh)], seed, true);
    assert.deepEqual([v.stale, v.unknown], [[], []], fresh);
    assert.deepEqual(v.memory.gen, seed.gen);
  }
});

test("code written into an empty hook is the user's, with or without a memory", () => {
  const seed = judgeSections([pair("hook", "", "")], undefined, true).memory;
  for (const prev of [seed, undefined]) {
    const v = judgeSections([pair("hook", "  my_task();\n", "")], prev, true);
    assert.deepEqual([v.stale, v.unknown], [[], []]);
  }
  // ... and it stays the user's when the configuration starts generating there
  const v = judgeSections([pair("hook", "  my_task();\n", "  generated();\n")], seed, true);
  assert.deepEqual([v.stale, v.unknown], [[], []]);
});

test("a generated body left where the configuration now generates NOTHING is stale", () => {
  const seed = judgeSections([pair("reset_generator", "  initial rst = 0;\n", "  initial rst = 0;\n")], undefined, true).memory;
  const v = judgeSections([pair("reset_generator", "  initial rst = 0;\n", "")], seed, true);
  assert.deepEqual(names(v.stale), ["tb_top.sv:reset_generator"]);
});

test("UNKNOWN: no memory, a body that differs from a generated one — asked once", () => {
  const first = judgeSections([pair("dut_connections", ONE, TWO)], undefined, true);
  assert.deepEqual(names(first.unknown), ["tb_top.sv:dut_connections"]);
  assert.deepEqual(first.stale, []);
  assert.deepEqual(first.memory.gen, {});
  // the same difference again: silent
  const again = judgeSections([pair("dut_connections", ONE, TWO)], first.memory, true);
  assert.deepEqual([again.stale, again.unknown], [[], []]);
  // the configuration generates something else again: asked again
  const three = "  cbox dut_inst (.ax(a_if_inst.ax), .cx(c_if_inst.cx));\n";
  assert.deepEqual(names(judgeSections([pair("dut_connections", ONE, three)], again.memory, true).unknown), [
    "tb_top.sv:dut_connections",
  ]);
  // the body changes (the user edits it): asked again — it is still not known
  assert.deepEqual(names(judgeSections([pair("dut_connections", `${ONE}//x\n`, TWO)], again.memory, true).unknown), [
    "tb_top.sv:dut_connections",
  ]);
});

test("back in step: the section is remembered and the question forgotten", () => {
  const asked = judgeSections([pair("dut_connections", ONE, TWO)], undefined, true).memory;
  const v = judgeSections([pair("dut_connections", TWO, TWO)], asked, true);
  assert.deepEqual(v.memory, { gen: { "tb_top.sv|dut_connections": fingerprint(TWO) }, seen: {} });
  // and the next change of configuration is a certain answer, not a question
  const three = "  cbox dut_inst ();\n";
  const next = judgeSections([pair("dut_connections", TWO, three)], v.memory, true);
  assert.deepEqual([names(next.stale), next.unknown], [["tb_top.sv:dut_connections"], []]);
});

test("an emptied section is not reported (the generator takes the fresh body) and keeps its memory", () => {
  const seed = judgeSections([pair("dut_connections", ONE, ONE)], undefined, true).memory;
  const v = judgeSections([pair("dut_connections", "\n", TWO)], seed, true);
  assert.deepEqual([v.stale, v.unknown], [[], []]);
  assert.deepEqual(v.memory.gen, seed.gen);
  const none = judgeSections([pair("dut_connections", "", TWO)], undefined, true);
  assert.deepEqual([none.stale, none.unknown, none.memory], [[], [], { gen: {}, seen: {} }]);
});

test("the same section name in two files is two sections", () => {
  const seed = judgeSections(
    [pair("body", "a\n", "a\n", "x.sv"), pair("body", "a\n", "a\n", "y.sv")],
    undefined,
    true
  ).memory;
  const v = judgeSections([pair("body", "a\n", "b\n", "x.sv"), pair("body", "mine\n", "b\n", "y.sv")], seed, true);
  assert.deepEqual(names(v.stale), ["x.sv:body"]);
});

test("full: what is no longer generated leaves the memory; --only files keep the rest", () => {
  const seed = judgeSections(
    [pair("a", "1\n", "1\n", "x.sv"), pair("b", "2\n", "2\n", "y.sv")],
    undefined,
    true
  ).memory;
  const only = judgeSections([pair("a", "1\n", "9\n", "x.sv")], seed, false);
  assert.deepEqual(names(only.stale), ["x.sv:a"]);
  assert.deepEqual(Object.keys(only.memory.gen).sort(), ["x.sv|a", "y.sv|b"]);
  const full = judgeSections([pair("a", "1\n", "1\n", "x.sv")], seed, true);
  assert.deepEqual(Object.keys(full.memory.gen), ["x.sv|a"]);
  // the input memory is never modified
  assert.deepEqual(Object.keys(seed.gen).sort(), ["x.sv|a", "y.sv|b"]);
});

test("--only files: a question is forgotten once back in step, and the input memory is never written", () => {
  const prev = { gen: { "y.sv|b": fingerprint("2\n") }, seen: {} };
  const frozen = JSON.stringify(prev);
  const asked = judgeSections([pair("a", ONE, TWO, "x.sv")], prev, false);
  assert.deepEqual(names(asked.unknown), ["x.sv:a"]);
  assert.deepEqual(Object.keys(asked.memory.seen), ["x.sv|a"]);
  assert.equal(JSON.stringify(prev), frozen);
  const kept = JSON.stringify(asked.memory);
  const back = judgeSections([pair("a", TWO, TWO, "x.sv")], asked.memory, false);
  assert.deepEqual(back.memory, { gen: { "y.sv|b": fingerprint("2\n"), "x.sv|a": fingerprint(TWO) }, seen: {} });
  assert.equal(JSON.stringify(asked.memory), kept);
});

test("a memory read back with a key missing (an older shape) is an empty one", () => {
  const v = judgeSections([pair("a", ONE, TWO)], {}, true);
  assert.deepEqual(names(v.unknown), ["tb_top.sv:a"]);
});

test("sectionList: file and section, capped with a count of the rest", () => {
  const refs = ["a", "b", "c"].map((s) => ({ file: "tb_top.sv", section: s }));
  assert.equal(sectionList(refs), "tb_top.sv: a, tb_top.sv: b, tb_top.sv: c");
  assert.equal(sectionList(refs, 2), "tb_top.sv: a, tb_top.sv: b, … (+1)");
});

console.log(`sections: ${passed} tests passed`);
