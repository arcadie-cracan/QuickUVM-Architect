// Node tests for the generated bodies a regeneration leaves behind:
// - src/sections.ts (pure): reading the marked sections of a generated file,
//   and telling a body left from an earlier generation from the user's code;
// - src/sections-check.ts: one check of an output folder against a fresh
//   generation — which generator this is, when to stand down, when not to
//   judge — on real folders, with a stand-in for quick-uvm.
//   npm run test:sections
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-sections-"));
const load = async (entry, name) => {
  await esbuild.build({
    entryPoints: [entry],
    outfile: join(outDir, name),
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "silent",
  });
  return import(pathToFileURL(join(outDir, name)));
};
const {
  SECTIONS_RECORD,
  SECTION_FILE_MAX,
  cleanMemory,
  fingerprint,
  judgeSections,
  refusalAboutSections,
  sectionBodies,
  sectionList,
  sectionPairs,
} = await load("src/sections.ts", "sections.mjs");
const { FRESH_PREFIX, checkSections, sweepFresh } = await load("src/sections-check.ts", "check.mjs");

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

const sv = (sections) =>
  `module tb_top;\n${Object.entries(sections)
    .map(([n, b]) => `  // pragma quickuvm custom ${n} begin\n${b}  // pragma quickuvm custom ${n} end\n`)
    .join("")}endmodule\n`;
const ONE = "  cbox dut_inst (.ax(a_if_inst.ax));\n";
const TWO = "  cbox dut_inst (.ax(a_if_inst.ax), .bx(b_if_inst.bx));\n";
const THREE = "  cbox dut_inst (.ax(a_if_inst.ax), .bx(b_if_inst.bx), .cx(c_if_inst.cx));\n";
const MINE = `${ONE}  // my probe\n`;
const pair = (section, disk, fresh, file = "tb_top.sv") => ({ file, section, disk, fresh });
const names = (refs) => refs.map((r) => `${r.file}:${r.section}`);
const K = "tb_top.sv|dut_connections";
const told = (v) => [names(v.stale), names(v.review)];
const NOTHING = [[], []];
const seedOf = (...pairs) => judgeSections(pairs, undefined).memory;

// ------------------------------------------------------------ reading the files

await test("sectionBodies: every marked section, // and # markers; the body runs up to the end MARKER", () => {
  const got = sectionBodies(`${sv({ a: "  x;\n", b: "" })}# pragma quickuvm custom mk begin\nA = 1\n# pragma quickuvm custom mk end\n`);
  // ... so the end marker's own indentation is the body's last characters
  assert.deepEqual([...got], [["a", "  x;\n  "], ["b", "  "], ["mk", "A = 1\n"]]);
});

await test("sectionBodies: line ends are read as the generator reads them (\\r\\n, a lone \\r, \\r\\r\\n)", () => {
  const lf = sv({ dut_connections: ONE, hook: "" });
  assert.equal(sectionBodies(lf).get("dut_connections"), `${ONE}  `);
  for (const eol of ["\r\n", "\r"]) {
    assert.deepEqual([...sectionBodies(lf.replace(/\n/g, eol))], [...sectionBodies(lf)], JSON.stringify(eol));
  }
  // a file converted twice: every line end is two
  assert.equal(sectionBodies(sv({ a: "x\n" }).replace(/\n/g, "\r\r\n")).get("a"), "\nx\n\n  ");
});

await test("sectionBodies: an end marker of another name does not close a section; no markers, no sections", () => {
  const text = "// pragma quickuvm custom a begin\nx\n// pragma quickuvm custom b end\ny\n// pragma quickuvm custom a end\n";
  assert.deepEqual([...sectionBodies(text)], [["a", "x\n// pragma quickuvm custom b end\ny\n"]]);
  assert.equal(sectionBodies("no markers here\n").size, 0);
});

await test("sectionBodies: of two sections of one name the LAST is the one (the generator's dictionary)", () => {
  const text = "// pragma quickuvm custom a begin\nfirst\n// pragma quickuvm custom a end\n// pragma quickuvm custom a begin\nlast\n// pragma quickuvm custom a end\n";
  assert.deepEqual([...sectionBodies(text)], [["a", "last\n"]]);
});

await test("sectionBodies: a file past the size limit is not read", () => {
  const big = `${sv({ a: "x\n" })}${" ".repeat(SECTION_FILE_MAX)}`;
  assert.equal(sectionBodies(big).size, 0);
  assert.equal(sectionBodies(sv({ a: "x\n" })).size, 1);
});

await test("fingerprint: empty for what Python's strip() calls blank, else exact and stable", () => {
  const c = (n) => String.fromCharCode(n);
  for (const blank of ["", "  \n\t\n", "\r\n", c(0x1c), c(0x1f), c(0x85), c(0xa0), c(0x2003), c(0x2028), c(0x3000)]) {
    assert.equal(fingerprint(blank), "", JSON.stringify(blank));
  }
  // not blank to Python, though JavaScript's trim() removes it
  assert.notEqual(fingerprint(c(0xfeff)), "");
  assert.notEqual(fingerprint("// a comment\n"), "");
  assert.equal(fingerprint(ONE), fingerprint(ONE));
  assert.notEqual(fingerprint(ONE), fingerprint(TWO));
  assert.notEqual(fingerprint(ONE), fingerprint(`${ONE}\n`));
  assert.notEqual(fingerprint(ONE), fingerprint(` ${ONE}`));
  assert.match(fingerprint(ONE), /^[0-9a-f]{16}$/);
});

await test("the record's name is the generator's", () => {
  assert.equal(SECTIONS_RECORD, "quickuvm_sections.json");
});

await test("sectionPairs: sections both sides have, and those only the file on disk has; a file missing on disk says nothing", () => {
  const got = sectionPairs([
    { file: "new_file.sv", disk: null, fresh: sv({ a: "z\n" }) },
    { file: "tb_top.sv", disk: sv({ a: "old\n", gone: "x\n" }), fresh: sv({ a: "new\n", added: "y\n" }) },
  ]);
  assert.deepEqual(got, [
    { file: "tb_top.sv", section: "a", disk: "old\n  ", fresh: "new\n  " },
    // the configuration no longer generates it: quick-uvm calls it code "with no home"
    { file: "tb_top.sv", section: "gone", disk: "x\n  ", fresh: "" },
  ]);
});

// ------------------------------------------------------------ the rule

await test("a fresh folder: nothing to say; the generated bodies are remembered, empty sections are not", () => {
  const v = judgeSections([pair("dut_connections", ONE, ONE), pair("hook", "", "")], undefined);
  assert.deepEqual(told(v), NOTHING);
  assert.deepEqual(v.memory, { gen: { [K]: fingerprint(ONE) }, seen: {} });
});

await test("LEFT BEHIND: the body has the fingerprint it was generated with, and the configuration generates another", () => {
  const seed = seedOf(pair("dut_connections", ONE, ONE));
  const v = judgeSections([pair("dut_connections", ONE, TWO)], seed);
  assert.deepEqual(told(v), [["tb_top.sv:dut_connections"], []]);
  // the memory keeps the OLD fingerprint: it is still left behind at the next generation
  assert.deepEqual(v.memory, seed);
  assert.deepEqual(told(judgeSections([pair("dut_connections", ONE, THREE)], v.memory)), [["tb_top.sv:dut_connections"], []]);
});

await test("a generated body where the configuration now generates NOTHING (or no such section) is left behind", () => {
  const body = "  initial rst = 0;\n";
  const seed = seedOf(pair("reset_generator", body, body));
  assert.deepEqual(told(judgeSections([pair("reset_generator", body, "")], seed)), [["tb_top.sv:reset_generator"], []]);
});

await test("an EDIT of a body the configuration still generates as it did is the user's: nothing to say", () => {
  const seed = seedOf(pair("dut_connections", ONE, ONE));
  for (let i = 0; i < 3; i++) {
    const v = judgeSections([pair("dut_connections", `${MINE}${"//\n".repeat(i)}`, ONE)], seed);
    assert.deepEqual(told(v), NOTHING);
    assert.deepEqual(v.memory, seed);
  }
});

await test("an edited body under which the generated content CHANGED is put to the user — once per generated content", () => {
  // one comment line typed into the DUT instance, then a second agent: the
  // instance still lacks the new ports, and "it is yours" would be no answer
  const seed = seedOf(pair("dut_connections", ONE, ONE));
  const first = judgeSections([pair("dut_connections", MINE, TWO)], seed);
  assert.deepEqual(told(first), [[], ["tb_top.sv:dut_connections"]]);
  assert.deepEqual(first.memory, { gen: seed.gen, seen: { [K]: fingerprint(TWO) } });
  // generated again, edited again: not asked again
  let memory = first.memory;
  for (const disk of [MINE, `${MINE}//\n`, `${MINE}//\n//\n`, MINE]) {
    const v = judgeSections([pair("dut_connections", disk, TWO)], memory);
    assert.deepEqual(told(v), NOTHING, disk);
    memory = v.memory;
  }
  // the configuration generates something else again: asked again
  assert.deepEqual(told(judgeSections([pair("dut_connections", MINE, THREE)], memory)), [[], ["tb_top.sv:dut_connections"]]);
});

await test("NOTHING REMEMBERED (a bench older than the check, another machine): asked once, not after every edit", () => {
  const first = judgeSections([pair("prediction_logic", "  mine();\n", "  stub();\n")], undefined);
  assert.deepEqual(told(first), [[], ["tb_top.sv:prediction_logic"]]);
  assert.deepEqual(first.memory.gen, {});
  let memory = first.memory;
  for (const disk of ["  mine();\n", "  mine(); // v2\n", "  mine(); // v3\n", "  mine(); // v3\n"]) {
    const v = judgeSections([pair("prediction_logic", disk, "  stub();\n")], memory);
    assert.deepEqual(told(v), NOTHING, disk);
    memory = v.memory;
  }
  // only when what is generated there changes
  assert.deepEqual(told(judgeSections([pair("prediction_logic", "  mine();\n", "  stub2();\n")], memory)), [
    [],
    ["tb_top.sv:prediction_logic"],
  ]);
});

await test("a body that changed OUT OF SIGHT (a generation in a terminal, a checkout) is asked about, not taken for an edit", () => {
  // remembered for one agent; regenerated elsewhere for two; now three
  const seed = seedOf(pair("dut_connections", ONE, ONE));
  assert.deepEqual(told(judgeSections([pair("dut_connections", TWO, THREE)], seed)), [[], ["tb_top.sv:dut_connections"]]);
});

await test("code written into an empty hook is the user's; asked once if the configuration starts generating there", () => {
  for (const prev of [seedOf(pair("hook", "", "")), undefined]) {
    assert.deepEqual(told(judgeSections([pair("hook", "  my_task();\n", "")], prev)), NOTHING);
  }
  const v = judgeSections([pair("hook", "  my_task();\n", "  generated();\n")], undefined);
  assert.deepEqual(told(v), [[], ["tb_top.sv:hook"]]);
  assert.deepEqual(told(judgeSections([pair("hook", "  my_task();\n", "  generated();\n")], v.memory)), NOTHING);
});

await test("back in step: the section is remembered and the question forgotten", () => {
  const asked = judgeSections([pair("dut_connections", ONE, TWO)], undefined).memory;
  assert.deepEqual(asked.seen, { [K]: fingerprint(TWO) });
  const v = judgeSections([pair("dut_connections", TWO, TWO)], asked);
  assert.deepEqual(v.memory, { gen: { [K]: fingerprint(TWO) }, seen: {} });
  // and the next change of configuration is a fact, not a question
  assert.deepEqual(told(judgeSections([pair("dut_connections", TWO, THREE)], v.memory)), [["tb_top.sv:dut_connections"], []]);
});

await test("an emptied section is never reported (the generator takes the fresh body) and keeps its memory", () => {
  const seed = seedOf(pair("dut_connections", ONE, ONE));
  for (const disk of ["", "\n", "   \n\t\n"]) {
    const v = judgeSections([pair("dut_connections", disk, TWO)], seed);
    assert.deepEqual(told(v), NOTHING);
    assert.deepEqual(v.memory, seed);
  }
  assert.deepEqual(judgeSections([pair("dut_connections", "", TWO)], undefined), {
    stale: [],
    review: [],
    memory: { gen: {}, seen: {} },
  });
});

await test("a section that became empty on both sides is in step, and no longer remembered", () => {
  const seed = seedOf(pair("dut_connections", ONE, ONE));
  const v = judgeSections([pair("dut_connections", "  \n", "\n")], seed);
  assert.deepEqual(told(v), NOTHING);
  assert.deepEqual(v.memory, { gen: {}, seen: {} });
});

await test("the same section name in two files is two sections", () => {
  const seed = seedOf(pair("body", "a\n", "a\n", "x.sv"), pair("body", "a\n", "a\n", "y.sv"));
  const v = judgeSections([pair("body", "a\n", "b\n", "x.sv"), pair("body", "mine\n", "a\n", "y.sv")], seed);
  assert.deepEqual(told(v), [["x.sv:body"], []]);
});

await test("only the sections given are judged: the rest of the memory stays, and the input is never written", () => {
  const prev = {
    gen: { "y.sv|b": fingerprint("2\n"), "x.sv|a": fingerprint(ONE) },
    seen: { "z.sv|c": fingerprint("9\n") },
  };
  const frozen = JSON.stringify(prev);
  // a --only run over x.sv: its section is back in step with another body
  const v = judgeSections([pair("a", TWO, TWO, "x.sv")], prev);
  assert.deepEqual(v.memory, {
    gen: { "y.sv|b": fingerprint("2\n"), "x.sv|a": fingerprint(TWO) },
    seen: { "z.sv|c": fingerprint("9\n") },
  });
  assert.equal(JSON.stringify(prev), frozen);
  // a question asked in such a run is remembered beside the others, and dropped once in step
  const asked = judgeSections([pair("q", ONE, TWO, "x.sv")], prev);
  assert.deepEqual(Object.keys(asked.memory.seen).sort(), ["x.sv|q", "z.sv|c"]);
  assert.equal(JSON.stringify(prev), frozen);
  assert.deepEqual(Object.keys(judgeSections([pair("q", TWO, TWO, "x.sv")], asked.memory).memory.seen), ["z.sv|c"]);
});

await test("a memory of any shape is read without throwing: what is not a fingerprint is not known", () => {
  for (const junk of [null, undefined, 7, "x", true, [], [1, 2], { gen: null }, { gen: "str" }, { gen: [1] }, { seen: 5 }]) {
    assert.deepEqual(cleanMemory(junk), { gen: {}, seen: {} }, JSON.stringify(junk));
    assert.deepEqual(told(judgeSections([pair("a", ONE, TWO)], junk)), [[], ["tb_top.sv:a"]], JSON.stringify(junk));
  }
  assert.deepEqual(cleanMemory({ gen: { a: 123, b: null, c: "", d: "ff" }, seen: { e: "aa", f: {} } }), {
    gen: { d: "ff" },
    seen: { e: "aa" },
  });
});

await test("sectionList: file and section, four named, the rest counted", () => {
  const refs = ["a", "b", "c", "d", "e"].map((s) => ({ file: "tb_top.sv", section: s }));
  assert.equal(sectionList(refs.slice(0, 1)), "tb_top.sv: a");
  assert.equal(sectionList(refs.slice(0, 4)), "tb_top.sv: a, tb_top.sv: b, tb_top.sv: c, tb_top.sv: d");
  assert.equal(sectionList(refs), "tb_top.sv: a, tb_top.sv: b, tb_top.sv: c, tb_top.sv: d, … (+1)");
  assert.equal(sectionList(refs, 2), "tb_top.sv: a, tb_top.sv: b, … (+3)");
});

await test("refusalAboutSections: the generator's refusals over a kept body, not a configuration error", () => {
  // quick-uvm 1.3.0, verbatim
  assert.ok(refusalAboutSections('Potential loss of hand edits in tb\\tb_top.sv: section "reset_generator" has no home in the regenerated file'));
  assert.ok(refusalAboutSections("clock 'clk2' is not connected to the DUT — there is no .clk2(...) inside the dut_connections pragma"));
  assert.ok(!refusalAboutSections("1 validation error for ProjectConfig\nagents.0.interface\n  Field required"));
  assert.ok(!refusalAboutSections(""));
});

// ------------------------------------------------------------ one check of a folder

const world = () => mkdtempSync(join(tmpdir(), "quickuvm-sections-run-"));
const put = (dir, files) => {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  }
};
/** a stand-in for quick-uvm: writes `files` into the folder it is given */
const generator = (files) => {
  const g = async (dir) => {
    g.calls += 1;
    g.dir = dir;
    put(dir, files);
    return { ok: true };
  };
  g.calls = 0;
  return g;
};
const never = async () => {
  throw new Error("the generator must not run here");
};
const RECORD = { [SECTIONS_RECORD]: '{"version": 1}\n' };
const bench1 = { "tb_top.sv": sv({ dut_connections: ONE, hook: "" }), "sub/a_driver.svh": sv({ body: "  a();\n" }) };
const bench2 = { "tb_top.sv": sv({ dut_connections: TWO, hook: "" }), "sub/a_driver.svh": sv({ body: "  a();\n" }) };

await test("check: a folder that was empty holds what was just generated — no second run, the memory is seeded", async () => {
  const w = world();
  put(join(w, "tb"), bench1);
  const r = await checkSections({ outAbs: join(w, "tb"), existed: false, memory: undefined, writesRecord: undefined, generateFresh: never });
  assert.equal(r.kind, "judged");
  assert.deepEqual(told(r), NOTHING);
  assert.deepEqual(Object.keys(r.memory.gen).sort(), ["sub/a_driver.svh|body", "tb_top.sv|dut_connections"]);
  assert.equal(r.writesRecord, false);
  assert.deepEqual(r.checked.sort(), ["sub/a_driver.svh", "tb_top.sv"]);
});

await test("check: over an existing bench the folder is compared with a fresh generation, which is then removed", async () => {
  const w = world();
  const tmp = join(w, "tmp");
  mkdirSync(tmp);
  put(join(w, "tb"), { ...bench1, "tb_top.sv.bak.0": "old", "out/sim.log": "x" });
  const seed = (await checkSections({ outAbs: join(w, "tb"), existed: false, memory: undefined, writesRecord: undefined, generateFresh: never })).memory;
  const gen = generator(bench2);
  const r = await checkSections({ outAbs: join(w, "tb"), existed: true, memory: seed, writesRecord: undefined, generateFresh: gen, tmpRoot: tmp });
  assert.equal(gen.calls, 1);
  assert.ok(gen.dir.startsWith(join(tmp, FRESH_PREFIX)));
  assert.deepEqual(told(r), [["tb_top.sv:dut_connections"], []]);
  assert.equal(r.writesRecord, false);
  // only the files the configuration generates are looked at
  assert.deepEqual(r.checked.sort(), ["sub/a_driver.svh", "tb_top.sv"]);
  assert.deepEqual(readdirSync(tmp), []);
});

await test("check: with --only files, only those are compared", async () => {
  const w = world();
  put(join(w, "tb"), bench1);
  const seed = (await checkSections({ outAbs: join(w, "tb"), existed: false, memory: undefined, writesRecord: undefined, generateFresh: never })).memory;
  const fresh = { "tb_top.sv": bench2["tb_top.sv"], "sub/a_driver.svh": sv({ body: "  other();\n" }) };
  const r = await checkSections({ outAbs: join(w, "tb"), existed: true, only: ["sub\\a_driver.svh"], memory: seed, writesRecord: false, generateFresh: generator(fresh), tmpRoot: w });
  assert.deepEqual(told(r), [["sub/a_driver.svh:body"], []]);
  assert.deepEqual(r.checked, ["sub/a_driver.svh"]);
  // what is remembered of the other file is untouched
  assert.equal(r.memory.gen["tb_top.sv|dut_connections"], fingerprint(`${ONE}  `));
});

await test("check: a generator that keeps its own record makes the check stand down — when it IS that generator", async () => {
  // the folder was empty: this very run wrote the record
  const a = world();
  put(join(a, "tb"), { ...bench1, ...RECORD });
  const first = await checkSections({ outAbs: join(a, "tb"), existed: false, memory: { gen: { x: "ff" }, seen: {} }, writesRecord: undefined, generateFresh: never });
  assert.deepEqual([first.kind, first.memory, first.writesRecord], ["stood-down", undefined, true]);
  // an existing bench with a record, nothing remembered: one fresh generation says which generator this is
  const gen = generator({ ...bench2, ...RECORD });
  const asked = await checkSections({ outAbs: join(a, "tb"), existed: true, memory: undefined, writesRecord: undefined, generateFresh: gen, tmpRoot: a });
  assert.deepEqual([asked.kind, asked.writesRecord, gen.calls], ["stood-down", true, 1]);
  // ... and once known, no generation at all
  const known = await checkSections({ outAbs: join(a, "tb"), existed: true, memory: undefined, writesRecord: true, generateFresh: never });
  assert.deepEqual([known.kind, known.memory], ["stood-down", undefined]);
  // a memory with no fingerprint in it is no memory; and a refused run of such a generator
  // needs no check either — what it refuses is code it knows to be edited
  for (const more of [{ memory: { gen: {}, seen: { x: "ff" } } }, { refused: true }]) {
    const r = await checkSections({ outAbs: join(a, "tb"), existed: true, memory: undefined, writesRecord: true, generateFresh: never, ...more });
    assert.deepEqual([r.kind, r.memory], ["stood-down", undefined], JSON.stringify(more));
  }
});

await test("check: a REFUSED run that left no record says nothing about the generator; the fresh run does", async () => {
  // the fixed generator refuses over code it knows to be edited, before it writes its record
  const w = world();
  put(join(w, "tb"), bench1);
  const gen = generator({ ...bench2, ...RECORD });
  const r = await checkSections({ outAbs: join(w, "tb"), existed: true, refused: true, memory: undefined, writesRecord: undefined, generateFresh: gen, tmpRoot: w });
  assert.deepEqual([r.kind, r.writesRecord, gen.calls], ["stood-down", true, 1]);
  // with something remembered it is judged, and the memory stays until the record is in place
  const m = { gen: { [K]: fingerprint(`${ONE}  `) }, seen: {} };
  const j = await checkSections({ outAbs: join(w, "tb"), existed: true, refused: true, memory: m, writesRecord: undefined, generateFresh: generator({ ...bench2, ...RECORD }), tmpRoot: w });
  assert.deepEqual([j.kind, j.writesRecord], ["judged", true]);
  assert.deepEqual(told(j), [["tb_top.sv:dut_connections"], []]);
  assert.ok(j.memory);
});

await test("check: a record LEFT in the folder by a newer generator does not switch the check off for an older one", async () => {
  const w = world();
  put(join(w, "tb"), bench1);
  const seed = (await checkSections({ outAbs: join(w, "tb"), existed: false, memory: undefined, writesRecord: undefined, generateFresh: never })).memory;
  put(join(w, "tb"), RECORD);
  for (const [memory, expected] of [
    [seed, [["tb_top.sv:dut_connections"], []]],
    [undefined, [[], ["tb_top.sv:dut_connections"]]],
  ]) {
    // the fresh generation has no record: this quick-uvm does not write one
    const r = await checkSections({ outAbs: join(w, "tb"), existed: true, memory, writesRecord: undefined, generateFresh: generator(bench2), tmpRoot: w });
    assert.deepEqual([r.kind, r.writesRecord], ["judged", false]);
    assert.deepEqual(told(r), expected);
    assert.ok(r.memory, "the memory is kept: the generator has no record of its own");
    assert.deepEqual(r.checked.includes(SECTIONS_RECORD), false);
  }
});

await test("check: the first run of the fixed generator over a remembered bench is judged once, then the memory goes", async () => {
  const w = world();
  put(join(w, "tb"), bench1);
  const seed = (await checkSections({ outAbs: join(w, "tb"), existed: false, memory: undefined, writesRecord: undefined, generateFresh: never })).memory;
  // the fixed generator keeps what it finds in a folder without a record, and starts one
  put(join(w, "tb"), RECORD);
  const r = await checkSections({ outAbs: join(w, "tb"), existed: true, memory: seed, writesRecord: true, generateFresh: generator({ ...bench2, ...RECORD }), tmpRoot: w });
  assert.equal(r.kind, "judged");
  assert.deepEqual(told(r), [["tb_top.sv:dut_connections"], []]);
  assert.deepEqual([r.memory, r.writesRecord], [undefined, true]);
  assert.deepEqual(r.checked.sort(), ["sub/a_driver.svh", "tb_top.sv"]);
});

await test("check: a fresh generation that fails is no judgement — and after a run that changed the folder, the memory is dropped", async () => {
  const w = world();
  put(join(w, "tb"), bench1);
  const memory = { gen: { [K]: "ff" }, seen: {} };
  const failing = async () => ({ ok: false, detail: "quick-uvm exited with 1 (boom)" });
  const r = await checkSections({ outAbs: join(w, "tb"), existed: true, memory, writesRecord: false, generateFresh: failing, tmpRoot: w });
  assert.deepEqual([r.kind, r.why, r.memory], ["skipped", "quick-uvm exited with 1 (boom)", undefined]);
  assert.deepEqual(told(r), NOTHING);
  // after a REFUSED run the configuration itself may be what fails: nothing is known, nothing forgotten
  const refused = await checkSections({ outAbs: join(w, "tb"), existed: true, refused: true, memory, writesRecord: false, generateFresh: failing, tmpRoot: w });
  assert.deepEqual([refused.kind, refused.memory], ["skipped", memory]);
  const unknown = await checkSections({ outAbs: join(w, "tb"), existed: true, refused: true, memory, writesRecord: undefined, generateFresh: failing, tmpRoot: w });
  assert.equal(unknown.writesRecord, undefined);
  assert.deepEqual(readdirSync(w).filter((n) => n.startsWith(FRESH_PREFIX)), []);
});

await test("check: a fresh generation that leaves no file (a wrapper that maps paths) judges nothing and forgets nothing", async () => {
  const w = world();
  put(join(w, "tb"), bench1);
  const memory = { gen: { [K]: "ff" }, seen: {} };
  const r = await checkSections({ outAbs: join(w, "tb"), existed: true, memory, writesRecord: false, generateFresh: generator({}), tmpRoot: w });
  assert.deepEqual([r.kind, r.memory], ["skipped", memory]);
  assert.match(r.why, /no file/);
});

await test("check: a configuration saved between the two runs is no judgement", async () => {
  const w = world();
  put(join(w, "tb"), bench1);
  const seed = (await checkSections({ outAbs: join(w, "tb"), existed: false, memory: undefined, writesRecord: undefined, generateFresh: never })).memory;
  const base = { outAbs: join(w, "tb"), existed: true, memory: seed, writesRecord: false, generateFresh: generator(bench2), tmpRoot: w };
  const changed = await checkSections({ ...base, configChanged: async () => true });
  assert.deepEqual([changed.kind, changed.memory], ["skipped", seed]);
  assert.deepEqual(told(changed), NOTHING);
  const same = await checkSections({ ...base, configChanged: async () => false });
  assert.deepEqual(told(same), [["tb_top.sv:dut_connections"], []]);
});

await test("check: after a REFUSED generation the kept bodies quick-uvm generated itself are named — and only those", async () => {
  const w = world();
  const reset = "  initial rst_n = 0;\n";
  // remembered: the generated reset generator and DUT instance
  put(join(w, "tb"), { "tb_top.sv": sv({ reset_generator: reset, dut_connections: ONE, predict: "  stub();\n" }) });
  const seed = (await checkSections({ outAbs: join(w, "tb"), existed: false, memory: undefined, writesRecord: undefined, generateFresh: never })).memory;
  // the user writes the predictor; the new configuration has NO reset_generator section
  put(join(w, "tb"), { "tb_top.sv": sv({ reset_generator: reset, dut_connections: ONE, predict: "  mine();\n" }) });
  const fresh = { "tb_top.sv": sv({ dut_connections: TWO, predict: "  stub2();\n" }) };
  const r = await checkSections({ outAbs: join(w, "tb"), existed: true, refused: true, memory: seed, writesRecord: false, generateFresh: generator(fresh), tmpRoot: w });
  assert.equal(r.kind, "judged");
  assert.deepEqual(told(r), [["tb_top.sv:dut_connections", "tb_top.sv:reset_generator"], []]);
  // what is merely to look at was not shown, so it is not marked as shown:
  // the next successful generation still puts it to the user
  assert.deepEqual(r.memory.seen, {});
  const next = await checkSections({ outAbs: join(w, "tb"), existed: true, memory: r.memory, writesRecord: false, generateFresh: generator(fresh), tmpRoot: w });
  assert.deepEqual(names(next.review), ["tb_top.sv:predict"]);
});

await test("check: a refusal is judged even where the folder was thought empty, and a file past the size limit is left out", async () => {
  const w = world();
  put(join(w, "tb"), { "tb_top.sv": sv({ dut_connections: ONE }), "big.sv": `${sv({ a: "x\n" })}${" ".repeat(SECTION_FILE_MAX)}` });
  const fresh = { "tb_top.sv": sv({ dut_connections: TWO }), "big.sv": sv({ a: "y\n" }) };
  const gen = generator(fresh);
  const r = await checkSections({ outAbs: join(w, "tb"), existed: false, refused: true, memory: { gen: { [K]: fingerprint(`${ONE}  `) }, seen: {} }, writesRecord: false, generateFresh: gen, tmpRoot: w });
  assert.equal(gen.calls, 1);
  assert.deepEqual(told(r), [["tb_top.sv:dut_connections"], []]);
  assert.deepEqual(r.checked, ["tb_top.sv"]);
});

await test("sweepFresh: the temporary folders of fresh generations older than the age go, nothing else", async () => {
  const w = world();
  for (const name of [`${FRESH_PREFIX}old`, `${FRESH_PREFIX}new`, "something-else"]) {
    put(join(w, name), { "tb_top.sv": "x" });
  }
  const then = new Date(Date.now() - 3 * 3600_000);
  utimesSync(join(w, `${FRESH_PREFIX}old`), then, then);
  utimesSync(join(w, "something-else"), then, then);
  assert.equal(await sweepFresh(3600_000, w), 1);
  assert.deepEqual(readdirSync(w).sort(), [`${FRESH_PREFIX}new`, "something-else"]);
  assert.equal(await sweepFresh(3600_000, join(w, "missing")), 0);
  assert.ok(existsSync(join(w, `${FRESH_PREFIX}new`)));
});

console.log(`sections: ${passed} tests passed`);
