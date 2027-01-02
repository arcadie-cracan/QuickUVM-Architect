// Node tests for the declared configuration fields (`knobs:`, quick-uvm 1.14.0):
//   npm run test:knobs
// src/knobs.ts (what a field, a name and a value are, and who uses an address),
// src/yamlread.ts (the numbers and words read as quick-uvm reads them), the mutations of
// src/yamlops.ts and the findings. What is refused is the generator's to say: scenario
// 31 of test:e2e asks it about these shapes. Here are the ones that fuzzing both taught.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outFile = join(mkdtempSync(join(tmpdir(), "quickuvm-knobs-")), "knobs.mjs");
await esbuild.build({
  stdin: {
    contents: `
      export * from "./src/knobs";
      export * from "./src/yamlread";
      export * as ops from "./src/yamlops";
      export { nameProblems } from "./src/membernames";
      export { vipKey } from "./src/teststart";
      export { readableConfig, setGeneratorVersion, declaresKnobs } from "./src/quickuvm";
      export { checkConfig } from "./src/configcheck";
      export { decosFromFindings } from "./src/status";
      export { sectionsWithWord, wholeWord } from "./src/handwritten";
      export { parseDocument } from "yaml";`,
    resolveDir: process.cwd(),
    loader: "ts",
  },
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
});
const k = await import(pathToFileURL(outFile));
const { ops } = k;
k.setGeneratorVersion("1.14.0");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

const read = (text) => k.asRead(k.parseDocument(text)) ?? {};
const AGENT = (name, more = "", port = "") => `  - name: ${name}
    interface: ${name}_if
    sequence_item: ${name}_item
${more}    ports:
      inputs: [ { name: ${name}_i, width: 8${port} } ]
`;
const HEAD = "project: { name: duo }\ndut: { name: duo, clock: clk, reset: '' }\n";
/** a bench with two agents; `knobs`: the list of `jb` */
const bench = ({ knobs = "", ab = "", port = "", top = "", tests = "  - name: t1\n", rest = "", jb = "jb" } = {}) =>
  `${HEAD}agents:\n${AGENT(jb, knobs && `    knobs: ${knobs}\n`, port)}${AGENT("ab", ab && `    knobs: ${ab}\n`)}${top && `knobs: ${top}\n`}tests:\n${tests}${rest}`;
const whys = (text, blocks) => k.knobProblems(read(text), blocks).map((p) => p.why);
const IDLE = "{ name: idle, width: 8, default: 0 }";
const MODE = "{ name: mode, enum: { slow: 0, fast: 1 }, default: slow }";
const jb = (...fields) => bench({ knobs: `[ ${fields.join(", ")} ]` });
const given = (values, fields = [IDLE, MODE]) =>
  bench({ knobs: `[ ${fields.join(", ")} ]`, tests: `  - { name: t1, knobs: { ${values} } }\n` });
const run = (plusargs) =>
  bench({ knobs: `[ ${IDLE}, ${MODE} ]`, rest: `regress:\n  runs:\n    - { name: r1, test: t1, plusargs: { ${plusargs} } }\n` });

// ------------------------------------------------ how a value is read

test("plain values are read as YAML 1.1 reads them", () => {
  const all = (...pairs) => pairs.forEach(([source, value]) => assert.deepEqual(k.plainValue(source), value, source));
  all(["on", true], ["No", false], ["y", "y"], ["~", null], ["", null]);
  all(["31", 31], ["0x1F", 31], ["010", 8], ["08", "08"], ["0o17", "0o17"], ["1_000", 1000], ["-4", -4], ["0b11", 3]);
  all(["3.0", 3], ["1e3", "1e3"], ["7:0", "7:0"], ["3.5", 3.5]);
  // 64 bits, exactly
  all(["0xFFFFFFFFFFFFFFFF", "18446744073709551615"], ["18446744073709551615", "18446744073709551615"]);
  assert.equal(k.exactNumber(2n ** 53n), "9007199254740992");
});

test("asRead reads the fields so, leaves the rest of the file and the document as they were", () => {
  const text = `${HEAD}clock: { period: 010 }\nagents:\n${AGENT("jb", "    knobs: [ { name: n, width: 010, default: 0x1F, enum: { on: 1 } } ]\n")}tests: [ { name: t, knobs: { jb.n: 1_0 } } ]\n`;
  const doc = k.parseDocument(text);
  const before = JSON.stringify(doc.toJS());
  const cfg = k.asRead(doc);
  assert.deepEqual(cfg.agents[0].knobs, [{ name: "n", width: 8, default: 31, enum: { "on (a YAML boolean)": 1 } }]);
  assert.deepEqual(cfg.tests[0].knobs, { "jb.n": 10 });
  assert.equal(cfg.clock.period, 10, "the rest is the library's");
  assert.equal(JSON.stringify(doc.toJS()), before);
});

test("asRead goes through an alias, and round a loop of them", () => {
  const cfg = read("agents:\n  - { name: a, knobs: &k [ { name: n, width: 010, default: 0 } ] }\n  - { name: b, knobs: *k }\n");
  assert.equal(cfg.agents[1].knobs[0].width, 8);
  assert.doesNotThrow(() => {
    try {
      read("knobs: &a { env: [ *a ] }\n");
    } catch (e) {
      assert.match(String(e), /alias|Maximum|circular/i); // `toJS`'s own, as before
    }
  });
});

test("the value of a field: text | refused | cannot tell", () => {
  const width = (n) => k.knobForm({ name: "x", width: n, default: 0 });
  const int = k.knobForm({ name: "x", type: "int", default: 0 });
  const modes = k.knobForm({ name: "x", enum: { slow: 0, fast: 1 }, default: "slow" });
  assert.equal(k.knobRange(width(8)), "0 to 255");
  assert.equal(k.knobRange(int), "-2147483648 to 2147483647");
  assert.equal(k.knobRange(modes), "slow or fast");
  const v = (form, ...pairs) => pairs.forEach(([got, want]) => assert.equal(k.knobValue(form, got), want, String(got)));
  v(width(8), [255, "255"], [256, null], [-1, null], ["0x1f", "31"], ["31", "31"], ["1_0", "10"], [true, "1"], [2.5, null], ["abc", null], [null, null]);
  v(width(64), ["18446744073709551615", "18446744073709551615"], ["18446744073709551616", null]);
  v(int, ["-0x2", "-2"], ["+0x2", null], [" -7 ", "-7"], [2 ** 31, null]);
  v(modes, ["fast", "fast"], ["Fast", null], [1, null], [true, null]);
  assert.equal(k.knobValue(width(64), 2 ** 60), undefined, "a number JavaScript did not keep");
});

// ------------------------------------------------ what a file declares

const LEFT = read(`dut: { name: blk }\nagents:\n${AGENT("rx", "    knobs: [ { name: gap, width: 4, default: 1 } ]\n")}knobs: { env: [ { name: deep, type: int, default: 2 } ], test: [ { name: own, width: 1, default: 0 } ] }\n`);
const COMPOSED = `${HEAD}layout: packaged\nagents:\n${AGENT("jb", `    knobs: [ ${IDLE} ]\n`)}subenvs:\n  - { name: left, config: blk.yaml }\n  - { name: right, config: nested.yaml }\n`;

test("the addresses: the environment's, the agents', the tests', the blocks'; not the blocks' tests", () => {
  const view = k.knobView(read(bench({ knobs: `[ ${IDLE} ]`, top: `{ env: [ ${MODE} ], test: [ { name: n, type: int, default: 0 } ] }` })));
  assert.deepEqual([...view.fields.keys()], ["env.mode", "jb.idle", "test.n"]);
  assert.deepEqual(view.containers.map((c) => [c.name, c.kind, c.cls]), [
    ["env", "env", "duo_env_cfg"], ["jb", "agent", "jb_cfg"], ["ab", "agent", "ab_cfg"], ["test", "test", "duo_test_cfg"],
  ]);
  const comp = k.knobView(read(COMPOSED), { left: LEFT });
  assert.deepEqual([...comp.fields.keys()], ["jb.idle", "left.deep", "left.rx.gap"]);
  assert.deepEqual(comp.unread, ["right"]);
  assert.deepEqual(comp.containers.filter((c) => c.from === "block").map((c) => [c.name, c.file]), [["left", "blk.yaml"], ["left.rx", "blk.yaml"]]);
  // the same block twice: its classes have the name of the subenv before them
  const twice = k.knobView(read(COMPOSED.replace("nested.yaml", "blk.yaml")), { left: LEFT, right: LEFT });
  assert.equal(twice.containers.find((c) => c.name === "right.rx").cls, "right_rx_cfg");
  assert.equal(k.knobView(null).fields.size, 0);
});

test("a VIP agent's fields are its manifest's; without one they are unknown", () => {
  const text = `${HEAD}layout: packaged\nagents:\n  - { name: bus, from_vip: ../vip/bus.qvip }\ntests:\n  - { name: t1, knobs: { bus.gap: 9 } }\n`;
  assert.deepEqual(k.knobView(read(text)).unread, ["bus"]);
  assert.deepEqual(whys(text), []);
  const manifest = ops.vipAgentConfig("agents:\n  bus:\n    config:\n      name: bus\n      knobs: [ { name: gap, width: 010, default: 1 } ]\n", "bus");
  const blocks = { [k.vipKey("bus")]: { agents: [manifest] } };
  assert.equal(k.knobView(read(text), blocks).fields.get("bus.gap").form.width, 8, "read as YAML 1.1 too");
  assert.deepEqual(whys(text, blocks), []);
  assert.deepEqual(whys(text.replace(": 9", ": 256"), blocks), ["value"]);
  assert.deepEqual(whys(text.replace("bus.gap", "bus.gop"), blocks), ["no-field"]);
  assert.deepEqual(whys(text.replace("bus.qvip }", "bus.qvip, knobs: [ { name: gap, width: 1, default: 0 } ] }")), ["vip"]);
});

test("where an address is used, and what goes with it", () => {
  const cfg = read(
    bench({
      knobs: `[ ${IDLE}, ${MODE} ]`,
      tests: "  - { name: t1, knobs: { jb.idle: 3 } }\n  - { name: t2, knobs: { jb.mode: fast } }\n",
      rest: "regress:\n  runs:\n    - { name: r1, test: t1, plusargs: { knob.jb.idle: 1, knob.jb.mode: fast } }\n    - { name: r2, test: t1, plusargs: { knob.jb.idle: 2, FAST: 1 } }\n    - { name: r3, test: t1, plusargs: { knob.jb.idlers: 2 } }\n",
    })
  );
  assert.deepEqual(k.knobUses(cfg).map((u) => [u.test ?? u.run, u.address, u.value]), [
    ["t1", "jb.idle", 3], ["t2", "jb.mode", "fast"], ["r1", "jb.idle", 1], ["r1", "jb.mode", "fast"], ["r2", "jb.idle", 2], ["r3", "jb.idlers", 2],
  ]);
  assert.deepEqual(k.knobCascade(cfg, "jb.idle"), { tests: ["t1"], runs: ["r1", "r2"], removedRuns: [] });
  assert.deepEqual(k.knobCascade(cfg, k.addressesOf(cfg, "jb")), { tests: ["t1", "t2"], runs: ["r2"], removedRuns: ["r1", "r3"] });
});

// ------------------------------------------------ what quick-uvm refuses

test("a declaration: one of width, type and enum, and a default that fits", () => {
  const one = (fields, want) => assert.deepEqual(whys(jb(`{ name: x, ${fields} }`)), want, fields);
  one("width: 8, default: 255", []);
  one("width: '8', default: '0x1f'", []);
  one("width: 64, default: 0xFFFFFFFFFFFFFFFF", []);
  one("width: 64, default: 18446744073709551616", ["default"]);
  one("width: 65, default: 0", ["width"]);
  one("width: 0, default: 0", ["width"]);
  one("width: 3.0, default: 7", []);
  one("width: 1e1, default: 7", ["width"]); // a text to YAML 1.1
  one("width: 010, default: 255", []);
  one("width: 8", ["default"]);
  one("width: 8, type: int, default: 0", ["one-of"]);
  one("default: 0", ["one-of"]);
  one("type: bit, default: 0", ["type"]);
  one("type: int, default: -5", []);
  one("width: 8, default: 0, min: 3", ["key"]);
  one("enum: { slow: 0, fast: 1 }, default: fast", []);
  one("enum: { slow: 0, fast: 1 }, default: 1", ["default"]);
  one("enum: { slow: 1, fast: 1 }, default: fast", ["label-again"]);
  one("enum: { slow: 2147483648 }, default: slow", ["label-number"]);
  one("enum: { slow: -1 }, default: slow", ["label-number"]);
  one("enum: {}, default: slow", ["enum"]);
  one("enum: { 'on': 1, x1: 0 }, default: 'on'", []);
  one("enum: { on: 1 }, default: 'on'", ["label"]); // `True` to quick-uvm
});

test("the shapes of the key: what is empty is no list of fields, and what is not one is said", () => {
  assert.deepEqual(whys(bench({ knobs: "[]" })), []);
  assert.deepEqual(whys(bench({ knobs: "{}" })), []);
  assert.deepEqual(whys(bench({ knobs: "{ idle: 3 }" })), ["list"]);
  assert.deepEqual(whys(bench({ knobs: "~" })), ["list"]);
  assert.deepEqual(whys(bench({ knobs: "[ ~ ]" })), ["entry"]);
  assert.deepEqual(whys(bench({ top: "[]" })), []);
  assert.deepEqual(whys(bench({ top: `[ ${IDLE} ]` })), ["top"]);
  assert.deepEqual(whys(bench({ top: "{ agent: [] }" })), ["top"]);
  assert.deepEqual(whys(bench({ top: "5" })), ["top"]);
});

test("the names of a class: UVM's, the field's typedef, another field, its values", () => {
  const named = (name, ...more) => whys(jb(`{ name: ${name}, width: 8, default: 0 }`, ...more));
  assert.deepEqual(named("copy"), ["taken"]);
  assert.deepEqual(named("is_active"), ["taken"]);
  assert.deepEqual(named("vif"), ["taken"]);
  assert.deepEqual(named("jb_cfg"), ["taken"]);
  assert.deepEqual(named("ab_cfg"), [], "another agent's class is not named there");
  assert.deepEqual(named("uvm_x"), ["uvm"]);
  assert.deepEqual(named("class"), ["name"]);
  assert.deepEqual(named("mode_e", MODE), ["taken"]);
  assert.deepEqual(named("mode", MODE), ["twice"]);
  assert.deepEqual(named("fast", MODE), ["label-field"]);
  assert.deepEqual(named("BODY"), [], "UVM's values are no names of fields");
  assert.deepEqual(whys(jb("{ name: p, enum: { BODY: 0 }, default: BODY }")), ["uvm-value"]);
  assert.deepEqual(whys(jb(MODE, "{ name: kind, enum: { fast: 1 }, default: fast }")), ["label-two"]);
  // the environment's class has a handle for each agent's
  assert.deepEqual(whys(bench({ top: "{ env: [ { name: jb_cfg, width: 1, default: 0 } ] }" })), ["taken"]);
  assert.deepEqual(whys(bench({ top: "{ test: [ { name: jb_cfg, width: 1, default: 0 } ] }" })), []);
});

test("a value named like a port's must have its number", () => {
  const at = (n) => whys(bench({ knobs: `[ ${MODE} ]`, port: `, enum: { fast: ${n}, z: 7 }` }));
  assert.deepEqual(at(1), []);
  assert.deepEqual(at(2), ["port-value"]);
  const struct = bench({ knobs: `[ ${MODE} ]` }).replace("width: 8 } ]", "struct: [ { name: m, width: 2, enum: { fast: 3 } } ] } ]");
  assert.deepEqual(whys(struct), ["port-value"]);
});

test("a description that reads like the marker of a section", () => {
  const at = (d) => whys(jb(`{ name: x, width: 8, default: 0, description: ${d} }`));
  assert.deepEqual(at("'clocks: between items # really'"), []);
  assert.deepEqual(at("'the pragma quickuvm custom begin'"), []);
  assert.deepEqual(at("'pragma quickuvm custom x begin'"), ["description"]);
  assert.deepEqual(at("5"), ["description"]);
});

test("env and test are no names of an agent or a block, once there is an address", () => {
  assert.deepEqual(whys(bench({ jb: "test", knobs: `[ ${IDLE} ]` })), ["word"]);
  assert.deepEqual(whys(bench({ jb: "test" })), []);
  // the fields may be in the block's file alone
  const comp = `${HEAD}layout: packaged\nsubenvs:\n  - { name: env, config: blk.yaml }\n  - { name: right, config: b.yaml }\n`;
  assert.deepEqual(whys(comp, { env: LEFT }), ["word"]);
  assert.deepEqual(whys(comp), []);
});

test("a class the fields bring has a generated file", () => {
  const at = (name, more) => whys(bench({ tests: `  - name: ${name}\n`, ...more }));
  assert.deepEqual(at("duo_plusargs", {}), []);
  assert.deepEqual(at("duo_plusargs", { knobs: `[ ${IDLE} ]` }), ["file"]);
  assert.deepEqual(at("Duo_Plusargs", { knobs: `[ ${IDLE} ]` }), ["file"], "one file where letter case is ignored");
  assert.deepEqual(at("duo_test_cfg", { knobs: `[ ${IDLE} ]` }), []);
  assert.deepEqual(at("duo_test_cfg", { top: `{ test: [ ${IDLE} ] }` }), ["file"]);
  // ... and the environment names the class: a scoreboard of that name hides it
  const sb = { rest: "analysis: { scoreboards: [ { name: duo_plusargs, source: jb } ] }\n" };
  assert.deepEqual(k.nameProblems(read(bench(sb))), []);
  assert.deepEqual(k.nameProblems(read(bench({ ...sb, knobs: `[ ${IDLE} ]` }))).map((p) => [p.owner, p.why]), [["scoreboard", "environment"]]);
});

test("the values of a test", () => {
  assert.deepEqual(whys(given("jb.idle: 0x1F, jb.mode: fast")), []);
  assert.deepEqual(whys(given("jb.idle: 256")), ["value"]);
  assert.deepEqual(whys(given("jb.idle: ")), ["value"]);
  assert.deepEqual(whys(given("jb.mode: 1")), ["value"]);
  assert.deepEqual(whys(given("jb.nope: 1")), ["no-field"]);
  assert.deepEqual(whys(given("idle: 1")), ["no-field"]);
  assert.deepEqual(whys(given("jb: { idle: 3 }")), ["nested"]);
  assert.deepEqual(k.knobProblems(read(given("knob.jb.idle: 1"))).map((p) => [p.hint, p.name]), [["knob", "jb.idle"]]);
  // of a field whose declaration is refused, no value is judged
  assert.deepEqual(whys(given("jb.x: 999", ["{ name: x, width: 99, default: 0 }"])), ["width"]);
  for (const [v, want] of [["~", ["values"]], ["[]", []], ["{}", []], ["[ a ]", ["values"]]]) {
    assert.deepEqual(whys(bench({ knobs: `[ ${IDLE} ]`, tests: `  - { name: t1, knobs: ${v} }\n` })), want, v);
  }
});

test("the plusargs of a run: `knob.<address>`, and nothing that only looks like one", () => {
  assert.deepEqual(whys(run("knob.jb.idle: 7, FAST: 1")), []);
  assert.deepEqual(whys(run("knob.jb.idle: 700")), ["value"]);
  assert.deepEqual(whys(run("knob.jb.nope: 1")), ["no-field"]);
  assert.deepEqual(whys(run("knob.knob.jb.idle: 1")), ["no-field"]);
  assert.deepEqual(whys(run("knob: 1")), ["run-key"]);
  assert.deepEqual(whys(run("jb.idle: 1")), ["run-key"]);
  // as on the command line: the key is the name alone
  assert.deepEqual(k.knobProblems(read(run('"+knob.jb.idle": 1'))).map((p) => [p.why, p.address]), [["run-key", "jb.idle"]]);
  assert.deepEqual(whys(run("Knob.jb.mode: fast")), ["run-key"]);
  // without a field `+knob` is a plusarg as any other
  assert.deepEqual(whys(bench({ rest: "regress:\n  runs:\n    - { name: r1, test: t1, plusargs: { knob: 1 } }\n" })), []);
});

test("the runs of a composition are not judged: it has no regression", () => {
  const t = `${COMPOSED}tests: [ { name: t1 } ]\nregress: { runs: [ { name: r, test: t1, plusargs: { knob.jb.nope: 1, jb.idle: 1 } } ] }\n`;
  assert.deepEqual(whys(t, { left: LEFT }), []);
});

test("a block's fields: its own file says which; its tests' are not here", () => {
  const at = (values) => whys(`${COMPOSED}tests:\n  - { name: t1, knobs: { ${values} } }\n`, { left: LEFT });
  assert.deepEqual(at("left.rx.gap: 15, left.deep: -1, right.any.thing: 9"), []);
  assert.deepEqual(at("left.rx.gap: 16"), ["value"]);
  const hint = (values) => k.knobProblems(read(`${COMPOSED}tests:\n  - { name: t1, knobs: { ${values} } }\n`), { left: LEFT }).map((p) => [p.why, p.hint, p.name]);
  assert.deepEqual(hint("left.env.deep: 1"), [["no-field", "env", "left.deep"]]);
  assert.deepEqual(hint("left.test.own: 1"), [["no-field", "test", "left"]]);
  // a block whose file is being typed is not read
  assert.deepEqual(whys(`${COMPOSED}tests:\n  - { name: t1, knobs: { left.rx.more: 1 } }\n`, { left: { ...LEFT, partial: true } }), []);
});

test("a VIP declares on its agents, and has no environment and no tests", () => {
  const vip = (top) => `project: { name: v }\nkind: vip\nlayout: packaged\nagents:\n${AGENT("jb", `    knobs: [ ${IDLE} ]\n`)}${top}`;
  assert.deepEqual(whys(vip("")), []);
  assert.deepEqual(whys(vip("knobs: { env: [], test: [] }\n")), []);
  assert.deepEqual(whys(vip(`knobs: { env: [ ${MODE} ] }\n`)), ["vip"]);
});

test("a half-typed file: nothing throws, in any shape", () => {
  const junk = ["", "5", "text", "~", "[ ~ ]", "[ 5 ]", "[ [ ] ]", "{ a: 1 }", "[ { name: 5 } ]", "[ { name: x, enum: 5 } ]", "[ { name: x, enum: [ 1 ] } ]", "[ { name: x, width: { } , default: [ ] } ]"];
  for (const j of junk) {
    for (const text of [
      `agents: ${j}\n`, `knobs: ${j}\n`, `knobs: { env: ${j}, test: ${j} }\n`, `tests: ${j}\nsubenvs: ${j}\n`, `regress: ${j}\n`,
      `regress: { runs: ${j} }\nknobs: { env: ${j} }\n`, `regress: { runs: [ { name: r, plusargs: ${j} } ] }\n`,
      `tests: [ { name: t, knobs: ${j} } ]\n`, `agents: [ { name: a, knobs: ${j}, ports: ${j} } ]\nregister_model: ${j}\n`, `subenvs: [ { name: ${j || "a"} } ]\n`,
    ]) {
      const doc = k.parseDocument(text);
      const cfg = ops.parseQuvm(text);
      for (const blocks of [undefined, { a: cfg, x: null }]) {
        k.knobProblems(cfg, blocks).forEach((p) => assert.ok(k.knobWhy(p).length > 10));
        k.knobView(k.readableConfig(cfg), blocks);
        k.decosFromFindings(k.checkConfig(doc, cfg, undefined, { blocks }).findings);
      }
      k.knobCascade(cfg, "a");
    }
  }
});

// ------------------------------------------------ the mutations

const throws = (fn, re) => assert.throws(fn, re);
const line = (text, re) => text.split("\n").find((l) => re.test(l))?.trim();

test("a field is declared: on an agent, for the environment, for the tests", () => {
  let t = ops.addKnob(bench(), "jb", { name: "idle", width: 8, default: "0x1F", description: " clocks between items " });
  assert.equal(line(t, /name: idle/), "- { name: idle, width: 8, default: 0x1F, description: clocks between items }");
  assert.ok(t.indexOf("knobs:") < t.indexOf("ports:"));
  t = ops.addKnob(t, "jb", { name: "mode", enum: { slow: 0, on: "1" }, default: "on" });
  assert.equal(line(t, /name: mode/), '- { name: mode, enum: { slow: 0, "on": 1 }, default: "on" }');
  t = ops.addKnob(t, "env", { name: "big", width: 64, default: "18446744073709551615" });
  assert.equal(line(t, /name: big/), "- { name: big, width: 64, default: 18446744073709551615 }");
  t = ops.addKnob(t, "test", { name: "n", type: "int", default: " -5 " });
  assert.deepEqual(read(t).knobs.test, [{ name: "n", type: "int", default: -5 }]);
  assert.deepEqual(whys(t), []);
  assert.deepEqual([...k.knobView(read(t)).fields.keys()], ["env.big", "jb.idle", "jb.mode", "test.n"]);
});

test("... and refused with the reason quick-uvm has", () => {
  const t = jb(IDLE);
  const add = (container, spec) => () => ops.addKnob(t, container, spec);
  throws(add("jb", { name: "idle", width: 1, default: 0 }), /"jb" has a configuration field named "idle" already/);
  throws(add("jb", { name: "x", width: 2, default: 4 }), /must be 0 to 3 \(got 4\)/);
  throws(add("jb", { name: "x", width: 2, default: "" }), /default/);
  throws(add("jb", { name: "x", width: "", default: 0 }), /width/);
  throws(add("jb", { name: "x", default: 0 }), /no type/);
  throws(add("jb", { name: "copy", width: 1, default: 0 }), /"copy" already/);
  throws(add("env", { name: "x", enum: { a: 0, b: "0" }, default: "a" }), /same number/);
  throws(add("nobody", { name: "x", width: 1, default: 0 }), /does not exist/);
  // the two words: with the first field an agent `test` is refused, from this side
  throws(() => ops.addKnob(bench({ jb: "test" }), "ab", { name: "x", width: 1, default: 0 }), /cannot be named "test"/);
  // a test that has the name of the reader's file
  throws(() => ops.addKnob(bench({ tests: "  - name: duo_plusargs\n" }), "jb", { name: "x", width: 1, default: 0 }), /one generated file/);
  const vip = `${HEAD}layout: packaged\nagents:\n  - { name: bus, from_vip: bus.qvip }\n`;
  throws(() => ops.addKnob(vip, "bus", { name: "x", width: 1, default: 0 }), /declared in its VIP/);
  throws(() => ops.addKnob("kind: vip\nlayout: packaged\nagents: []\n", "env", { name: "x", width: 1, default: 0 }), /VIP/);
});

test("from the other side: a name that meets a field", () => {
  const t = jb(IDLE);
  throws(() => ops.renameAgent(t, "ab", "test"), /cannot be named "test"/);
  throws(() => ops.renameAgent(t, "ab", "env"), /cannot be named "env"/);
  throws(() => ops.createAgent(t, { name: "test", inputs: [{ name: "q", width: 1 }], outputs: [] }), /cannot be named "test"/);
  throws(() => ops.addTest(t, "duo_plusargs"), /duo_plusargs/);
  assert.match(ops.addTest(bench(), "duo_plusargs"), /duo_plusargs/);
  throws(() => ops.addAgentSequence(t, "jb", { name: "Duo_plusargs", kind: "random" }), /plusargs/);
  throws(() => ops.setAgentPortField(jb(MODE), "ab", "ab_i", "enum", { fast: 0 }), /"fast" is 1, and "fast" of port "ab_i"/);
  // the fields of the blocks alone are enough, where the host read them
  const comp = `${HEAD.replace("clock: clk", "combinational: true")}layout: packaged\nsubenvs:\n  - { name: left, config: blk.yaml }\n  - { name: right, config: b.yaml }\n`;
  throws(() => ops.renameSubenv(comp, "left", "env", { blocks: { left: LEFT } }), /block cannot be named "env"/);
  assert.match(ops.renameSubenv(comp, "left", "env"), /name: env/); // not read: not refused
});

test("the value of a test: written as it was typed, refused with its range, taken away", () => {
  const t = bench({ knobs: `[ ${IDLE}, ${MODE} ]`, tests: "  - name: t1 # first\n  - { name: t2 }\n" });
  const one = ops.setTestKnob(t, "t1", "jb.idle", "0x1F");
  assert.match(one, /name: t1 # first\n {4}knobs:\n {6}jb\.idle: 0x1F\n/);
  assert.equal(ops.setTestKnob(one, "t1", "jb.idle", 31), one, "the same value is no edit");
  assert.match(ops.setTestKnob(one, "t2", "jb.mode", "fast"), /\{ name: t2, knobs: \{ jb\.mode: fast \} \}/);
  throws(() => ops.setTestKnob(t, "t1", "jb.idle", "300"), /`jb\.idle` must be 0 to 255 \(got 300\)/);
  throws(() => ops.setTestKnob(t, "t1", "jb.idle", "18446744073709551616"), /0 to 255 \(got 18446744073709551616\)/);
  throws(() => ops.setTestKnob(t, "t1", "jb.mode", "Fast"), /slow or fast/);
  throws(() => ops.setTestKnob(t, "t1", "jb.none", "1"), /no configuration field of this bench/);
  throws(() => ops.setTestKnob(t, "t9", "jb.idle", "1"), /does not exist/);
  // replacing one bad value by another is refused too: what is written is good
  const bad = given("jb.idle: 300");
  throws(() => ops.setTestKnob(bad, "t1", "jb.idle", "301"), /0 to 255/);
  assert.match(ops.setTestKnob(bad, "t1", "jb.idle", "30"), /jb\.idle: 30 /);
  // the emptied mapping goes: no `knobs:` and an empty one are the same test
  assert.equal(read(ops.setTestKnob(one, "t1", "jb.idle", null)).tests[0].knobs, undefined);
  assert.equal(ops.setTestKnob(t, "t1", "jb.idle", null), t);
  // what was not read is not refused
  assert.match(ops.setTestKnob(`${COMPOSED}tests:\n  - name: t1\n`, "t1", "right.x.y", "7"), /right\.x\.y: 7/);
});

const USED = bench({
  knobs: `[ ${IDLE}, ${MODE} ]`,
  tests: "  - name: t1\n    knobs:\n      jb.idle: 0x1F # long\n      jb.mode: slow\n",
  rest: "regress:\n  runs:\n    - { name: r1, test: t1, plusargs: { knob.jb.idle: 7 } }\n    - { name: r2, test: t1, plusargs: { knob.jb.idle: 7, FAST: 1 } }\n",
});

test("a field's type: refused where a value of a test or a run would not fit", () => {
  throws(() => ops.editKnob(USED, "jb", "idle", { form: { width: 4 } }), /Test "t1": `jb\.idle` must be 0 to 15 \(got 31\)/);
  throws(() => ops.editKnob(USED, "jb", "idle", { form: { width: 2 }, default: 9 }), /default must be 0 to 3/);
  throws(() => ops.editKnob(ops.setTestKnob(USED, "t1", "jb.idle", 1), "jb", "idle", { form: { width: 2 } }), /Run "r1"/);
  assert.equal(line(ops.editKnob(USED, "jb", "idle", { form: { width: 5 } }), /name: idle/), "knobs: [ { name: idle, width: 5, default: 0 }, { name: mode, enum: { slow: 0, fast: 1 }, default: slow } ]");
  const int = ops.editKnob(USED, "jb", "idle", { form: { type: "int" }, default: -1, description: "x: y" });
  assert.match(int, /\{ name: idle, type: int, default: -1, description: "x: y" \}/);
  assert.doesNotMatch(ops.editKnob(int, "jb", "idle", { description: "" }), /description/);
  // no-ops: the original text, however a number is spelled
  for (const patch of [{}, { form: { width: "8" } }, { default: "0x0" }, { description: "" }]) {
    assert.equal(ops.editKnob(USED, "jb", "idle", patch), USED);
  }
  assert.equal(ops.editKnob(USED, "jb", "mode", { form: { enum: { slow: 0, fast: "1" } }, default: "slow" }), USED);
});

test("an enumeration: a value used is not dropped, its new name goes everywhere", () => {
  throws(() => ops.editKnob(USED, "jb", "mode", { form: { enum: { fast: 1 } }, default: "fast" }), /Test "t1": `jb\.mode` must be fast/);
  assert.match(ops.editKnob(USED, "jb", "mode", { form: { enum: { slow: 0, fast: 1, max: 9 } } }), /enum: \{ slow: 0, fast: 1, max: 9 \}/);
  const renamed = ops.renameKnobValue(USED, "jb", "mode", "slow", "off");
  assert.match(renamed, /enum: \{ "off": 0, fast: 1 \}, default: "off"/);
  assert.match(renamed, /jb\.mode: "off"/);
  assert.deepEqual(whys(renamed), []);
  throws(() => ops.renameKnobValue(USED, "jb", "mode", "slow", "fast"), /already/);
  throws(() => ops.renameKnobValue(USED, "jb", "mode", "slow", "idle"), /name of a field/);
  throws(() => ops.renameKnobValue(USED, "jb", "mode", "nope", "x"), /no value/);
  // an unquoted `on`, which quick-uvm reads as true: this is its repair
  const on = jb("{ name: mode, enum: { on: 1, x: 0 }, default: on }");
  const label = Object.keys(read(on).agents[0].knobs[0].enum)[0];
  assert.deepEqual(whys(ops.renameKnobValue(on, "jb", "mode", label, "on")), []);
});

test("a rename carries the addresses, in the tests and in the runs", () => {
  const t = ops.renameKnob(USED, "jb", "idle", "gap");
  assert.match(t, /jb\.gap: 0x1F # long/);
  assert.match(t, /\{ knob\.jb\.gap: 7, FAST: 1 \}/);
  assert.doesNotMatch(t, /idle/);
  throws(() => ops.renameKnob(USED, "jb", "idle", "mode"), /configuration field named "mode" already/);
  assert.equal(ops.renameKnob(USED, "jb", "idle", "idle"), USED);
  const a = ops.renameAgent(USED, "jb", "taster");
  assert.match(a, /taster\.idle: 0x1F/);
  assert.match(a, /knob\.taster\.idle: 7/);
  assert.deepEqual(whys(a), []);
  const s = ops.renameSubenv(`${COMPOSED.replace("clock: clk", "combinational: true")}tests:\n  - { name: t1, knobs: { left.rx.gap: 3, left.deep: 1, jb.idle: 2 } }\n`, "left", "west", { blocks: { left: LEFT } });
  assert.match(s, /\{ west\.rx\.gap: 3, west\.deep: 1, jb\.idle: 2 \}/);
});

test("a removal drops them, and what that leaves empty", () => {
  const t = ops.removeKnob(USED, "jb", "idle");
  assert.doesNotMatch(t, /idle/);
  assert.deepEqual(read(t).tests[0].knobs, { "jb.mode": "slow" });
  assert.deepEqual(read(t).regress.runs.map((r) => r.name), ["r2"], "a run with no plusarg is refused");
  const none = ops.removeKnob(t, "jb", "mode");
  assert.equal(read(none).agents[0].knobs, undefined);
  assert.equal(read(none).tests[0].knobs, undefined);
  assert.equal(ops.removeKnob(USED, "jb", "nope"), USED);
  const both = bench({ top: `{ env: [ ${IDLE} ], test: [ ${MODE} ] }` });
  assert.deepEqual(Object.keys(read(ops.removeKnob(both, "env", "idle")).knobs), ["test"]);
  assert.equal(read(ops.removeKnob(ops.removeKnob(both, "env", "idle"), "test", "mode")).knobs, undefined);
  const gone = ops.removeAgent(USED, "jb");
  assert.doesNotMatch(gone, /jb|knob/);
  assert.deepEqual(whys(gone), []);
  // `env.x` is the environment's, also in a file with an agent called so by hand
  const env = bench({ jb: "env", top: `{ env: [ ${IDLE} ] }`, tests: "  - { name: t1, knobs: { env.idle: 3 } }\n" });
  assert.match(ops.removeAgent(env, "env"), /env\.idle: 3/);
});

test("a file with a fault elsewhere stays editable, and the repair is not refused", () => {
  const t = jb("{ name: copy, width: 8, default: 0 }", "{ name: x, width: 99, default: 0 }", IDLE);
  assert.match(ops.renameKnob(t, "jb", "idle", "gap"), /name: gap/);
  assert.match(ops.renameKnob(t, "jb", "copy", "dup"), /name: dup/);
  assert.match(ops.editKnob(t, "jb", "x", { form: { width: 9 } }), /name: x, width: 9/);
  throws(() => ops.editKnob(t, "jb", "x", { form: { width: 98 } }), /1 to 64/);
  // what is wrong with a field goes along with its new name, and is not new
  assert.match(ops.renameKnob(t, "jb", "x", "y"), /name: "?y"?, width: 99/);
  assert.match(ops.renameKnob(given("jb.idle: 300"), "jb", "idle", "gap"), /jb\.gap: 300/);
  const far = jb("{ name: m, enum: { a: 9999999999, b: 0 }, default: b }");
  assert.match(ops.renameKnobValue(far, "jb", "m", "a", "c"), /c: 9999999999/);
  throws(() => ops.renameKnob(t, "jb", "x", "copy"), /two configuration fields|already/);
});

test("what a list stands in place of is not written over", () => {
  const field = { name: "x", width: 1, default: 0 };
  for (const [container, text] of [
    ["jb", bench({ knobs: "{ idle: 3 }" })], ["jb", bench({ knobs: "soon" })],
    ["env", bench({ top: "{ env: { strict: 1 } }" })], ["test", bench({ top: "{ test: soon }" })], ["env", bench({ top: "[ 7 ]" })], ["env", bench({ top: "later" })],
  ]) {
    throws(() => ops.addKnob(text, container, field), /a dash before it|two lists/);
  }
  // nothing was written there
  for (const [container, text] of [["jb", bench({ knobs: "{}" })], ["jb", bench({ knobs: "~" })], ["env", bench({ top: "{ env: }" })], ["test", bench({ top: "[]" })]]) {
    const now = read(ops.addKnob(text, container, field));
    assert.deepEqual(container === "jb" ? now.agents[0].knobs : now.knobs[container], [field]);
  }
});

test("what an input box asks the rule about: the configuration with the field in it", () => {
  const c = read(bench({ knobs: `[ ${IDLE} ]`, top: "{ env: soon }" }));
  const more = (list) => [...list, { name: "x" }];
  assert.deepEqual(k.withFields(c, "jb", more).agents[0].knobs.map((f) => f.name), ["idle", "x"]);
  assert.deepEqual(k.withFields(c, "env", more).knobs, { env: [{ name: "x" }] });
  assert.deepEqual(k.withFields({}, "test", more), { knobs: { test: [{ name: "x" }] } });
  assert.equal(c.agents[0].knobs.length, 1, "not the one that was given");
});

test("the values of an enumeration, as they are typed", () => {
  const all = (typed, have) => k.parseKnobValues(typed, have);
  assert.deepEqual(all("fast, slow"), { fast: 0, slow: 1 });
  assert.deepEqual(all(" a=4,b , c = 0x10, d, "), { a: 4, b: 5, c: "0x10", d: 17 });
  assert.deepEqual(all("c", { a: 7, b: 2 }), { c: 8 });
  assert.equal(all("a, b, a"), "a");
  assert.equal(all("b", { a: 0, b: 1 }), "b");
  for (const bad of ["a b", "a,,b", "=1", "a="]) {
    assert.equal(all(bad), null, bad);
  }
});

test("where a word stands in the code the user wrote", () => {
  const part = (name, body, mark = "//") => `${mark} pragma quickuvm custom ${name} begin\n${body}${mark} pragma quickuvm custom ${name} end\n`;
  const made = "  repeat (cfg.idle) tick();\n";
  const files = [
    { file: "a.svh", text: `int idle;\n${part("one", "  x = cfg.idle;\n")}${part("two", "  idle_x = $idle + myidle;\n")}` },
    { file: "b.svh", text: (part("made", made) + part("edited", `${made}  // mine\n`)).replace(/\n/g, "\r\n") },
    { file: "run.f", text: part("more", "+define+idle\n", "#") },
  ];
  const print = (body) => createHash("sha256").update(body).digest("hex").slice(0, 16);
  const record = JSON.stringify({ files: { "b.svh": { made: print(made), edited: print(made) } } });
  const at = (rec) => k.sectionsWithWord(files, "idle", rec).map((s) => `${s.file} ${s.section}`);
  assert.deepEqual(at(record), ["a.svh one", "b.svh edited", "run.f more"]);
  for (const none of [null, "", "5", "{}", '{"files": 5}']) {
    assert.deepEqual(at(none), ["a.svh one", "b.svh made", "b.svh edited", "run.f more"], String(none));
  }
});

test("a word in the user's code is not a part of a longer name", () => {
  assert.equal("int gap_left = 3; repeat (cfg.gap)".search(k.wholeWord("gap")), 30);
  assert.equal("$gap gap$ xgap".search(k.wholeWord("gap")), -1);
});

test("anchors: what another key shares is not changed under it", () => {
  const shared = `${HEAD}agents:\n${AGENT("jb", `    knobs: &k [ ${IDLE} ]\n`)}${AGENT("ab", "    knobs: *k\n")}tests:\n  - { name: t1, knobs: &v { jb.idle: 3 } }\n  - { name: t2, knobs: *v }\n`;
  for (const fn of [
    () => ops.addKnob(shared, "jb", { name: "x", width: 1, default: 0 }), () => ops.renameKnob(shared, "ab", "idle", "x"), () => ops.removeKnob(shared, "jb", "idle"),
    () => ops.setTestKnob(shared, "t1", "jb.idle", 4), () => ops.setTestKnob(shared, "t2", "jb.idle", null),
  ]) {
    throws(fn, /anchor|alias|share/i);
  }
  // the addresses are one mapping here, so they move once, for both
  assert.deepEqual(read(ops.renameAgent(shared, "jb", "zed")).tests.map((t) => t.knobs), [{ "zed.idle": 3 }, { "zed.idle": 3 }]);
  const anchored = given("jb.idle: &n 3, jb.mode: fast").replace("name: t1,", "name: t1, num_items: 5,") + "regress: { seeds: *n }\n";
  assert.equal(read(ops.setTestKnob(anchored, "t1", "jb.idle", null)).regress.seeds, 3);
});

test("a gesture elsewhere leaves the numbers as they were written", () => {
  const t = given("jb.idle: 0x0F, jb.big: 18446744073709551615, jb.o: 010", [IDLE, "{ name: big, width: 64, default: 0xFFFFFFFFFFFFFFFF }", "{ name: o, width: 010, default: 0 }"]);
  const u = ops.addTest(t, "t2");
  for (const word of ["0x0F", "18446744073709551615", "0xFFFFFFFFFFFFFFFF", "jb.o: 010", "width: 010"]) {
    assert.ok(u.includes(word), word);
  }
});

// ------------------------------------------------ what three reviewers of the first version found

const pair = (left, right = left, more = "") =>
  `${HEAD.replace("clock: clk", "combinational: true")}layout: packaged\nsubenvs:\n  - { name: left, config: ${left}.yaml }\n  - { name: right, config: ${right}.yaml }\n${more}`;
const BLK = (knobs) => `project: { name: b }\nlayout: packaged\ndut: { name: b, clock: clk, reset: '' }\nagents:\n${AGENT("rx", knobs && `    knobs: [ ${knobs} ]\n`)}`;

test("a block that takes its fields through a merge key was not read, which is no refusal", () => {
  const merged = ops.blockConfig(`base: &b { knobs: [ { name: gap, width: 4, default: 0 } ] }\n${BLK("").replace("  - name: rx", "  - <<: *b\n    name: rx")}`);
  const own = ops.blockConfig(BLK("{ name: gap, width: 4, default: 0 }"));
  const t = pair("a", "b", "tests:\n  - { name: t1, knobs: { left.rx.gap: 30 } }\n");
  assert.deepEqual(whys(t, { left: merged }), []);
  assert.match(ops.setTestKnob(t, "t1", "left.rx.gap", 31, { blocks: { left: merged } }), /gap: 31/);
  assert.deepEqual(whys(t, { left: own }), ["value"]);
  throws(() => ops.setTestKnob(t, "t1", "left.rx.gap", 31, { blocks: { left: own } }), /0 to 15/);
  assert.equal(ops.blockConfig("agents: [").partial, true, "a file with an error in it");
});

test("a name or a description that is no text to quick-uvm: the word is the one that was written", () => {
  const why = (fields) => k.knobProblems(read(jb(`{ ${fields} }`))).map((p) => k.knobWhy(p));
  for (const word of ["off", "on", "yes"]) {
    assert.match(why(`name: ${word}, width: 4, default: 0`)[0], new RegExp(`^"${word} .*write such a name in quotes`), word);
  }
  assert.deepEqual(why("name: 'off', width: 4, default: 0"), []);
  assert.deepEqual(why("name: y, width: 4, default: 0"), [], "a text to PyYAML");
  const said = (d) => why(`name: x, width: 4, default: 0, description: ${d}`);
  for (const d of ["2026-12-31", "99999999999999999999", "on", "3.5"]) {
    assert.equal(said(d).length, 1, d);
    assert.match(said(d)[0], /quot/, d);
  }
  assert.deepEqual([...said("'2026-12-31'"), ...said("since 2026-12-31")], []);
  for (const label of [".inf", ".nan", "on"]) {
    assert.deepEqual(whys(jb(`{ name: m, enum: { ${label}: 1, z: 0 }, default: z }`)), ["label"], label);
  }
  assert.deepEqual(whys(jb("{ name: m, enum: { inf: 1, nan: 0 }, default: nan }")), []);
});

test("an explicit tag is read as quick-uvm reads it; an alias inside its own anchor does not throw", () => {
  const value = (v) => read(jb(`{ name: x, width: 8, default: ${v} }`)).agents[0].knobs[0].default;
  for (const [v, want] of [["!!bool yes", true], ["!!int 010", 8], ["!!int '010'", 8], ["!!str 7", "7"], ["!!str yes", "yes"], ["!!int 0x1F", 31], ["! 7", "7"]]) {
    assert.equal(value(v), want, v);
  }
  assert.deepEqual(whys(jb("{ name: x, width: 2, default: !!int 010 }")), ["default"]);
  const loop = jb("&k { name: x, width: 8, default: *k }");
  const doc = k.parseDocument(loop);
  const found = k.checkConfig(doc, ops.parseQuvm(loop)).findings.filter((f) => f.kind === "knob-refused");
  assert.deepEqual(found.map((f) => f.params.why), ["default"]);
  assert.ok(k.knobWhy(found[0].params).length < 300);
});

test("a run's `jb.idle=3`: an address to be written with `knob.` only where quick-uvm knows it", () => {
  const why = (key) => k.knobProblems(read(run(`${key}: 1`))).map((p) => k.knobWhy(p))[0];
  assert.match(why("jb.idle"), /knob\.jb\.idle/);
  for (const version of ["1.13.0", null]) {
    k.setGeneratorVersion(version);
    assert.doesNotMatch(why("jb.idle"), /knob\.jb\.idle/, "refused too");
  }
  k.setGeneratorVersion("1.14.0");
});

test("the classes that only blocks bring, and those of a block that is there twice", () => {
  const own = ops.blockConfig(BLK("{ name: gap, width: 4, default: 0 }"));
  throws(() => ops.renameSubenv(pair("a", "b"), "left", "duo_plusargs", { blocks: { left: own } }), /duo_plusargs/);
  assert.match(ops.renameSubenv(pair("a", "b"), "left", "duo_plus", { blocks: { left: own } }), /name: duo_plus,/);
  const twice = (name, files = ["b", "b"]) => {
    const b = ops.blockConfig(BLK(`{ name: ${name}, width: 4, default: 0 }`));
    return k.knobProblems(read(pair(...files)), { left: b, right: b }).map((p) => [p.why, p.at]);
  };
  assert.deepEqual(twice("left_rx_cfg"), [["taken", ["subenvs", 0]]]);
  assert.deepEqual(twice("right_rx_if"), [["taken", ["subenvs", 1]]]);
  assert.deepEqual(twice("left_rx_driver"), []);
  assert.deepEqual(twice("left_rx_cfg", ["a", "b"]), [], "once each: no name before its classes");
  const env = ops.blockConfig(`${BLK("")}knobs: { env: [ { name: left_rx_if, width: 1, default: 0 } ] }\n`);
  assert.deepEqual(whys(pair("b"), { left: env, right: env }), [], "the environment has no such handle");
});

test("an instance of an agent named `test`, and a port's value named like a class of the fields", () => {
  const inst = (name, top) => whys(bench({ top }).replace("    interface: jb_if\n", `    interface: jb_if\n    instances: [ { name: ${name} }, { name: b } ]\n`));
  const TEST = `{ test: [ ${IDLE} ] }`;
  assert.deepEqual(inst("test", TEST), ["word"]);
  assert.deepEqual(inst("tests", TEST), []);
  assert.deepEqual(inst("test", `{ env: [ ${IDLE} ] }`), []);
  const port = (label, top, layout = "") => whys(bench({ top, port: `, enum: { ${label}: 0, z: 1 }`, rest: layout }));
  const ENV = `{ env: [ ${IDLE} ] }`;
  const PACKED = "layout: packaged\n";
  assert.deepEqual(port("duo_plusargs", ENV), ["port-class"]);
  assert.deepEqual(port("duo_plusargs", ""), []);
  assert.deepEqual(port("duo_plusargs", ENV, PACKED), [], "another package");
  assert.deepEqual(port("duo_test_cfg", ENV), []);
  assert.deepEqual(port("duo_test_cfg", TEST), ["port-class"]);
  assert.deepEqual(port("duo_test_cfg", TEST, PACKED), ["port-class"]);
  // a composition has that class in another package
  const comp = `${PACKED}subenvs: [ { name: left, config: a }, { name: right, config: b } ]\n`;
  assert.deepEqual(port("duo_test_cfg", TEST, comp), []);
  assert.deepEqual(port("duo_plusargs", TEST, comp), []);
});

test("a merge key elsewhere, or on the agent, hides no fault from a gesture: judged as quick-uvm gets the file", () => {
  const AB = "  - name: ab\n";
  const texts = {
    "on another agent": (t) => t.replace(AB, "  - <<: { active: true }\n    name: ab\n"),
    "on the agent itself": (t) => t.replace("  - name: jb\n", "  - <<: { active: true }\n    name: jb\n"),
    "none": (t) => t,
  };
  for (const [where, merge] of Object.entries(texts)) {
    const t = merge(given("jb.mode: fast, jb.idle: 200"));
    throws(() => ops.editKnob(t, "jb", "mode", { drop: ["fast"] }), /`jb\.mode` must be slow \(got fast\)/, where);
    throws(() => ops.editKnob(t, "jb", "idle", { form: { width: 4 } }), /0 to 15 \(got 200\)/);
    throws(() => ops.renameKnob(t, "jb", "idle", "jb_cfg"), /class `jb_cfg` has the name/);
    throws(() => ops.addKnob(t, "jb", { name: "vif", width: 1, default: 0 }), /class `jb_cfg` has the name/);
    throws(() => ops.renameAgent(t, "jb", "test"), /cannot be named "test"/);
    // the legal neighbours
    assert.match(ops.editKnob(t, "jb", "idle", { form: { width: 9 } }), /width: 9/, where);
    assert.match(ops.addKnob(t, "jb", { name: "gap", width: 1, default: 0 }), /name: gap/);
    assert.match(ops.renameAgent(t, "jb", "tx"), /tx\.idle: 200/);
  }
});

test("what comes through a merge key counts where it comes from: a value, a field, one of its keys", () => {
  const t = (more) => `base: &b { knobs: [ ${IDLE} ] }\nlate: &l { knobs: { jb.idle: 200 } }\n${more}`;
  // a test's values: the width is refused for them, and for no other width
  const values = t(jb(IDLE)).replace("  - name: t1\n", "  - <<: *l\n    name: t1\n");
  throws(() => ops.editKnob(values, "jb", "idle", { form: { width: 4 } }), /0 to 15 \(got 200\)/);
  assert.match(ops.editKnob(values, "jb", "idle", { form: { width: 12 } }), /width: 12/);
  // the agent's fields: not read where they are edited, but a value for one is judged
  const fields = t(bench()).replace("  - name: jb\n", "  - <<: *b\n    name: jb\n");
  assert.deepEqual(k.knobView(read(fields)).unread, ["jb"]);
  assert.match(ops.setTestKnob(fields, "t1", "jb.idle", 255), /jb\.idle: 255/);
  throws(() => ops.setTestKnob(fields, "t1", "jb.idle", 256), /0 to 255/);
  throws(() => ops.setTestKnob(fields, "t1", "jb.nope", 1), /no configuration field/);
  // a field with its own merge key, one inside another; what is written here wins
  const own = `w: &w { width: 2, default: 1 }\n${jb("{ <<: [ { <<: *w }, { width: 5 } ], name: gap }", "{ <<: *w, width: 8, name: idle }")}`;
  assert.match(ops.setTestKnob(own, "t1", "jb.gap", 3), /jb\.gap: 3/);
  throws(() => ops.setTestKnob(own, "t1", "jb.gap", 4), /0 to 3/);
  assert.match(ops.setTestKnob(own, "t1", "jb.idle", 255), /jb\.idle: 255/);
  // in quotes it is a key like another
  assert.equal(k.usesMergeKey(k.parseDocument('{ "<<": { a: 1 } }')), false);
  // an alias of what it stands in, a source that is no mapping: read past
  for (const odd of ["&o { <<: *o, a: 1 }", "{ <<: [ 1, ~ ] }"]) {
    assert.match(ops.setTestKnob(`odd: ${odd}\n${jb(IDLE)}`, "t1", "jb.idle", 3), /jb\.idle: 3/, odd);
  }
});

test("a list is not written over one that a merge key brings, and only then", () => {
  const on = (base) => `k: &k { knobs: [ ${IDLE} ] }\nn: &n { <<: *k }\n${bench().replace("  - name: jb\n", `  - <<: ${base}\n    name: jb\n`)}`;
  const add = (base) => ops.addKnob(on(base), "jb", { name: "gap", width: 8, default: 0 });
  for (const base of ["*k", "*n", "{ <<: *k }", "[ { active: true }, *n ]"]) {
    throws(() => add(base), /^Error: Agent "jb" takes its `knobs:` through a YAML merge key/, base);
  }
  for (const base of ["{ active: true }", "{ <<: { active: true } }", "[ { active: true }, { <<: { mode: initiator } } ]"]) {
    assert.match(add(base), /- <<: .*\n {4}name: jb\n[\s\S]*name: gap, width: 8, default: 0/, base);
    assert.deepEqual(k.knobView(read(on(base))).unread, [], base);
  }
  const test = (base) => `k: &k { knobs: { jb.idle: 2 } }\n${jb(IDLE, MODE)}`.replace("  - name: t1\n", `  - <<: ${base}\n    name: t1\n`);
  throws(() => ops.setTestKnob(test("{ <<: *k }"), "t1", "jb.mode", "fast"), /Test "t1" takes its `knobs:`/);
  assert.match(ops.setTestKnob(test("{ <<: { num_items: 2 } }"), "t1", "jb.mode", "fast"), /jb\.mode: fast/);
});

/** a bench whose tests are `tests`, one to a line, over the fields of `jb` */
const tests = (...list) => bench({ knobs: `[ ${IDLE}, ${MODE} ]`, tests: list.map((t) => `  - ${t}\n`).join("") });
/** what quick-uvm gets: the values by test */
const got = (text) => Object.fromEntries(k.asRead(k.foldMerges(k.parseDocument(text))).tests.map((t) => [t.name, t.knobs]));

test("the last value, or field, taken away: what a merge key brings does not come in its place", () => {
  const t = tests("&t0 { name: slow_test, knobs: { jb.idle: 7, jb.mode: fast } }", "{ <<: *t0, name: own_test, knobs: { jb.mode: slow } }", "{ name: t3, knobs: { jb.mode: fast } }");
  const cleared = ops.setTestKnob(t, "own_test", "jb.mode", null);
  assert.deepEqual(got(cleared), { slow_test: { "jb.idle": 7, "jb.mode": "fast" }, own_test: {}, t3: { "jb.mode": "fast" } });
  assert.match(ops.setTestKnob(t, "t3", "jb.mode", null), /- \{ name: t3 \}/, "where none would come the key goes");
  const without = ops.removeKnob(t, "jb", "mode");
  assert.deepEqual([got(without), k.knobCascade(read(t), "jb.mode").tests], [{ slow_test: { "jb.idle": 7 }, own_test: {}, t3: undefined }, ["slow_test", "own_test", "t3"]]);
  // an entry that merges this one, and another with a `knobs:` of its own
  const below = tests("&t0 { name: t0, knobs: { jb.mode: fast } }", "{ <<: [ *t0, { knobs: { jb.idle: 7 } } ], name: t1 }");
  assert.deepEqual(got(ops.removeKnob(below, "jb", "mode")), { t0: {}, t1: {} });
  // the fields of an agent, and the two lists at the top
  const agent = (base) => bench({ knobs: `[ ${IDLE} ]` }).replace("  - name: jb\n", `  - <<: ${base}\n    name: jb\n`);
  const gap = "[ { name: gap, width: 4, default: 0 } ]";
  const fields = (text) => k.asRead(k.foldMerges(k.parseDocument(text))).agents[0].knobs;
  assert.deepEqual(fields(ops.removeKnob(agent(`{ knobs: ${gap} }`), "jb", "idle")), []);
  assert.equal(fields(ops.removeKnob(agent("{ active: true }"), "jb", "idle")), undefined);
  const top = (text) => k.asRead(k.foldMerges(k.parseDocument(text))).knobs;
  assert.deepEqual(top(ops.removeKnob(bench({ top: `{ <<: { env: ${gap} }, env: [ ${IDLE} ] }` }), "env", "idle")), { env: [] });
  assert.deepEqual(top(ops.removeKnob(`<<: { knobs: { env: ${gap} } }\n${bench({ top: `{ env: [ ${IDLE} ] }` })}`, "env", "idle")), {});
  assert.equal(top(ops.removeKnob(bench({ top: `{ env: [ ${IDLE} ] }` }), "env", "idle")), undefined);
  // under the one address, or key, another: which is meant is the user's to say
  const under = tests("{ name: t1, knobs: { <<: { jb.mode: fast }, jb.mode: slow, jb.idle: 2 } }");
  throws(() => ops.setTestKnob(under, "t1", "jb.mode", null), /test "t1" takes `jb\.mode` through a YAML merge key/);
  assert.deepEqual(got(ops.setTestKnob(under, "t1", "jb.idle", null)), { t1: { "jb.mode": "slow" } });
  const said = jb("{ <<: { description: old }, name: idle, width: 8, default: 0, description: new }");
  throws(() => ops.editKnob(said, "jb", "idle", { description: "" }), /`description` through a YAML merge key/);
});

test("a removal and a rename reach the values that come through a merge key", () => {
  const t = (values) => tests(`{ <<: { knobs: ${values} }, name: t1 }`);
  for (const text of [ops.removeKnob(t("{ jb.idle: 7 }"), "jb", "idle"), ops.removeAgent(t("{ jb.idle: 7, jb.mode: fast }"), "jb")]) {
    assert.deepEqual(got(text).t1 ?? {}, {});
  }
  assert.deepEqual(got(ops.removeKnob(t("{ <<: { jb.idle: 7 }, jb.mode: fast }"), "jb", "idle")), { t1: { "jb.mode": "fast" } });
  assert.deepEqual(got(ops.renameKnob(t("{ <<: { jb.idle: 7 }, jb.mode: fast }"), "jb", "idle", "gap")), { t1: { "jb.gap": 7, "jb.mode": "fast" } });
  assert.deepEqual(got(ops.renameAgent(t("{ jb.idle: 7 }"), "jb", "tx")), { t1: { "tx.idle": 7 } });
  assert.deepEqual(got(ops.renameKnobValue(t("{ jb.mode: fast }"), "jb", "mode", "fast", "turbo")), { t1: { "jb.mode": "turbo" } });
  throws(() => ops.renameKnob(t("{ <<: { jb.gap: 1 }, jb.idle: 7 }"), "jb", "idle", "gap"), /test "t1" gives a value to `jb\.gap` already/);
  // a run that only had this one goes, also where it took it from another run
  const runs = (...list) => `${jb(IDLE, MODE)}regress:\n  runs:\n${list.map((r) => `    - ${r}\n`).join("")}`;
  const r = runs("{ <<: { plusargs: { knob.jb.idle: 7 } }, name: r1, test: t1 }", "{ <<: { plusargs: { knob.jb.idle: 7, FAST: 1 } }, name: r2, test: t1 }");
  assert.deepEqual(read(ops.removeKnob(r, "jb", "idle")).regress.runs.map((x) => x.name), ["r2"]);
  assert.deepEqual(k.knobCascade(read(r), "jb.idle"), { tests: [], runs: ["r2"], removedRuns: ["r1"] });
});

test("the fields of the environment and of the tests are not written over a merged list either", () => {
  const add = (text, container) => ops.addKnob(text, container, { name: "more", width: 1, default: 0 });
  const inside = bench({ top: `{ <<: { test: [ ${IDLE} ] }, env: [ ${MODE} ] }` });
  const above = `<<: { knobs: { test: [ ${IDLE} ] } }\n${bench({ tests: "  - { name: t1, knobs: { test.idle: 3 } }\n" })}`;
  const list = /The top-level `knobs:`, or the list in it, comes through a YAML merge key/;
  throws(() => add(inside, "test"), list);
  throws(() => add(above, "test"), list);
  throws(() => add(above, "env"), list);
  assert.match(add(inside, "env"), /name: more/, "the list that is written here");
  assert.match(add(bench({ top: `{ <<: { env: [ ${MODE} ] }, env: [ ${IDLE} ] }` }), "test"), /test: \[ \{ name: more/);
  // ... and the reason is there before anything is asked
  const why = (text, of) => k.mergedWhy(read(text), of);
  assert.match(why(inside, { container: "test" }), list);
  assert.match(why(above, { container: "env" }), list);
  assert.deepEqual([why(inside, { container: "env" }), why(jb(IDLE), { container: "jb" }), why(tests("{ name: t1, knobs: { <<: { jb.idle: 1 } } }"), { test: "t1" })], [null, null, null]);
  assert.match(why(tests("{ <<: { knobs: { jb.idle: 1 } }, name: t1 }"), { test: "t1" }), /^Test "t1"/);
  assert.match(why(bench().replace("  - name: jb\n", `  - <<: { knobs: [ ${IDLE} ] }\n    name: jb\n`), { container: "jb" }), /^Agent "jb"/);
  // what was not read is unknown, also here
  assert.deepEqual(k.knobView(read(inside)).unread, ["test"]);
  assert.match(ops.setTestKnob(inside, "t1", "test.idle", 3), /test\.idle: 3/);
});

test("what comes through a merge key is read as quick-uvm reads it, like the rest", () => {
  const WIDE = "{ name: big, width: 64, default: 0 }";
  const t = jb(`{ name: idle, type: int, default: 0 }, ${WIDE}`).replace(
    /tests:[\s\S]*$/,
    "tests:\n  - { <<: { knobs: { jb.idle: 017, jb.big: 18446744073709551615 } }, name: t1 }\n" +
      "  - { name: t2, knobs: { <<: { jb.idle: 010 } } }\n" +
      "regress: { runs: [ { <<: { plusargs: { knob.jb.idle: 0b11 } }, name: r1, tests: [ t1 ] } ] }\n"
  );
  const uses = (text) => k.knobUses(read(text)).map((u) => [u.test ?? u.run, u.address, u.value]);
  assert.deepEqual(uses(t), [["t1", "jb.idle", 15], ["t1", "jb.big", "18446744073709551615"], ["t2", "jb.idle", 8], ["r1", "jb.idle", 3]]);
  // ... so a width that holds 15 is not refused, and a smaller one is
  const fits = ops.editKnob(t, "jb", "idle", { form: { width: 4 } });
  assert.match(fits, /name: idle, width: 4/);
  assert.deepEqual([whys(fits), whys(t)], [[], []]);
  throws(() => ops.editKnob(t, "jb", "idle", { form: { width: 3 } }), /`jb\.idle` must be 0 to 7 \(got 15\)/);
});

test("why nothing can be added is known before anything is asked, also where another key shares the list", () => {
  const no = (text, of) => ops.knobAddBlocker(text, of);
  const shared = tests("&t0 { name: t0, knobs: { jb.idle: 7 } }", "{ <<: *t0, name: t1 }", "{ name: t2 }", "{ name: t3, knobs: }");
  assert.match(no(shared, { test: "t0" }), /`tests\.t0\.knobs` is shared with another key/);
  assert.match(no(shared, { test: "t1" }), /^Test "t1" takes its `knobs:` through/);
  for (const test of ["t2", "t3"]) {
    assert.equal(no(shared, { test }), null);
    assert.match(ops.setTestKnob(shared, test, "jb.idle", 1), /jb\.idle: 1/);
  }
  const agent = jb("{ name: idle, width: 8, default: 0 }").replace("  - name: jb\n", "  - &jb\n    name: jb\n") + "x: *jb\n";
  assert.match(no(agent, { container: "jb" }), /`agents\.jb\.knobs` is shared with another key/);
  for (const container of ["jb", "env", "test"]) {
    assert.equal(no(jb(), { container }), null, container);
  }
});

test("an anchor inside a merge key, taken by an alias elsewhere, hides no fault from a gesture", () => {
  const shapes = {
    "on the value of the merge key": tests("{ name: t1, knobs: { <<: &v { jb.idle: 200 }, jb.mode: slow } }", "{ name: t2, knobs: *v }"),
    "in a key that the entry overrides": tests("{ <<: { knobs: &v { jb.idle: 200 } }, name: t1, knobs: { jb.mode: slow } }", "{ name: t2, knobs: *v }"),
    "beside the merge key": tests("{ name: t1, knobs: { <<: { jb.idle: &n 200 }, jb.mode: slow } }", "{ name: t2, knobs: { jb.idle: *n } }"),
    "in a source of several": tests("{ name: t1, knobs: { <<: [ &v { jb.idle: 200 }, { jb.mode: slow } ], jb.mode: slow } }", "{ name: t2, knobs: *v }"),
  };
  for (const [where, t] of Object.entries(shapes)) {
    assert.equal(got(t).t2["jb.idle"], 200, where);
    assert.deepEqual(whys(t), [], where);
    throws(() => ops.editKnob(t, "jb", "idle", { form: { width: 4 } }), /0 to 15/, where);
    throws(() => ops.addKnob(t, "jb", { name: "vif", width: 1, default: 0 }), /vif/, where);
    throws(() => ops.editKnob(t, "jb", "mode", { drop: ["slow"] }), /slow/, where);
    throws(() => ops.renameAgent(t, "jb", "test"), /cannot be named|starts the addresses/, where);
    // what is legal is written, with its anchors and aliases
    const wide = ops.editKnob(t, "jb", "idle", { form: { width: 9 } });
    assert.equal(wide, t.replace("name: idle, width: 8", "name: idle, width: 9"), where);
    assert.match(ops.addKnob(t, "jb", { name: "gap", width: 1, default: 0 }), /name: gap/, where);
  }
  // an alias inside what it names ends; a quoted "<<" is a key like another
  const loop = k.parseDocument('a: &o { <<: *o, b: 1 }\nc: { "<<": { d: 1 } }\ne: *o\n');
  assert.deepEqual(Object.keys(k.asRead(k.foldMerges(loop)) ?? {}), ["a", "c", "e"]);
  // a file that cannot be read is left as it is
  const none = k.parseDocument("a: *none\nb: { <<: { c: 1 } }\n");
  assert.equal(k.foldMerges(none), none);
  assert.deepEqual(none.get("b").items.map((p) => String(p.key)), ["<<"]);
});

test("a value for a field nobody has read still says what is wrong with the names around it", () => {
  const top = (sub, value) => `project: { name: p }\ndut: { name: d, combinational: true, reset: "" }\nlayout: packaged\nsubenvs:\n  - { name: ${sub}, config: lane.quickuvm.yaml }\n  - { name: right, config: lane.quickuvm.yaml }\ntests:\n  - { name: t1, knobs: { ${value} } }\n`;
  const found = (t) => k.knobProblems(read(t)).map((p) => [p.why, p.hint ?? p.name, p.name]);
  // the block's file was not read: of its fields nothing is known, and nothing is said
  assert.deepEqual(found(top("left", "left.src.increment: 1")), []);
  // `.env` and `.test` after a block never are in an address
  assert.deepEqual(found(top("left", "left.src.env.increment: 1")), [["no-field", undefined, undefined]]);
  assert.deepEqual(found(top("left", "left.src.test.n: 1")), [["no-field", undefined, undefined]]);
  // (after the block itself the right address is known)
  assert.deepEqual(found(top("left", "left.env.increment: 1")), [["no-field", "env", "left.increment"]]);
  // an agent of a block that WAS read is no block: nothing is advised
  const read1 = { left: read(jb("{ name: idle, width: 8, default: 0 }")) };
  for (const a of ["left.jb.env.idle", "left.jb.test.idle", "left.nosuch.env.gap"]) {
    assert.deepEqual(k.knobProblems(read(top("left", `${a}: 1`)), read1).map((p) => [p.why, p.hint]), [["no-field", undefined]]);
  }
  // a value below a block called `test`: there is a field there, and then the name is taken
  assert.deepEqual(found(top("test", "test.src.sa.idle: 1")), [["word", "test", "test"]]);
  throws(() => ops.renameSubenv(top("left", "left.src.sa.idle: 1"), "left", "test"), /cannot be named "test" here.*Choose another name/);
  // with no value there, nobody can tell
  assert.deepEqual(found(top("test", "")), []);
});

test("the values that no field of another type could take", () => {
  const t = `${tests("{ name: t1, knobs: { jb.idle: 7, jb.mode: fast } }", "{ name: t2, knobs: { jb.idle: -1 } }")}regress:\n  runs:\n    - { name: r1, test: t1, plusargs: { knob.jb.mode: slow } }\n`;
  const of = (address, kind) => k.knobMisfits(read(t), address, kind).map((u) => u.run ?? u.test);
  // (-1 is refused already on an unsigned field: it does not stand in the way)
  assert.deepEqual(of("jb.idle", "enum"), ["t1"]);
  assert.deepEqual(of("jb.idle", "int"), []);
  assert.deepEqual(of("jb.idle", "width"), []);
  assert.deepEqual(of("jb.mode", "width"), ["t1", "r1"]);
  assert.deepEqual(of("jb.mode", "enum"), []);
  // nor does any value of a field whose declaration is refused: a new type is its repair
  const broken = read(t.replace(/\{ name: idle,[^}]*\}/, "{ name: idle, type: logic, default: 0 }"));
  assert.ok(k.knobProblems(broken).some((p) => p.why !== "value"), "the fixture is not refused");
  assert.deepEqual(k.knobMisfits(broken, "jb.idle", "enum"), []);
});

test("a description that YAML reads as something else is repaired by typing it again", () => {
  for (const [said, shows] of [["2026-01-02", "2026-01-02"], ["on", "true"], ["12", "12"]]) {
    const t = jb(`{ name: x, width: 8, default: 0, description: ${said} }`);
    const [bad] = k.knobProblems(read(t));
    assert.deepEqual([bad.why, bad.got], ["description", shows]);
    const fixed = ops.editKnob(t, "jb", "x", { description: said });
    assert.match(fixed, new RegExp(`description: "${said}"`));
    assert.deepEqual(whys(fixed), []);
    assert.equal(ops.editKnob(fixed, "jb", "x", { description: said }), fixed);
  }
});

test("an entry of `knobs:` that holds a word is not called empty", () => {
  const said = (entry) => k.knobWhy(k.knobProblems(read(jb(entry)))[0]);
  assert.match(said("gap"), /an entry of `knobs:` is `gap`, and not a configuration field/);
  assert.match(said("~"), /an entry of `knobs:` is empty/);
});

test("a value is not written over something else that stands in a test's `knobs:`", () => {
  const list = "\n      - { name: gap, width: 8, default: 3 } # mine";
  const at = (v, rest = "") => bench({ knobs: `[ ${IDLE} ]`, tests: `  - name: t1\n    knobs: ${v}\n  - name: t2\n`, rest });
  for (const t of [at(list), at("[ jb.idle ]"), at("5"), at("hello"), at("*l", "").replace("project:", "x: &l [ jb.idle ]\nproject:")]) {
    assert.match(ops.knobAddBlocker(t, { test: "t1" }) ?? "", /gives values/, t);
    throws(() => ops.setTestKnob(t, "t1", "jb.idle", 3), /gives values/);
    assert.equal(ops.setTestKnob(t, "t1", "jb.idle", null), t, "nothing to take away");
    assert.equal(ops.knobAddBlocker(t, { test: "t2" }), null);
    assert.match(ops.setTestKnob(t, "t2", "jb.idle", 3), /jb\.idle: 3/);
    // the field is still renamed, changed and removed
    assert.match(ops.renameKnob(t, "jb", "idle", "pause"), /name: pause/);
    assert.ok(!/name: idle/.test(ops.removeKnob(t, "jb", "idle")));
  }
  const empty = [at(""), at("# later"), at("~"), at("''"), at("[]"), at("{}"), at("*n").replace("project:", "x: &n\nproject:"), at("*n").replace("project:", "x: &n []\nproject:")];
  for (const t of empty) {
    assert.equal(ops.knobAddBlocker(t, { test: "t1" }), null, t);
    assert.equal(read(ops.setTestKnob(t, "t1", "jb.idle", 3)).tests[0].knobs["jb.idle"], 3, t);
  }
});

test("nothing can be added to a file with a YAML error, and that is said first, with its line", () => {
  const good = tests("{ name: t1 }");
  for (const bad of [good + "x: 'open\n", good + "x: [ 1\n", good + "project: { name: again }\n"]) {
    for (const of of [{ container: "jb" }, { container: "env" }, { test: "t1" }]) {
      assert.match(ops.knobAddBlocker(bad, of) ?? "", /^the file has a YAML error at line \d+, and nothing can be changed here until it is repaired: /);
    }
    // ... and so is every other gesture, not in the library's words
    throws(() => ops.removeAgent(bad, "jb"), /^Error: the file has a YAML error at line \d+/);
  }
  for (const of of [{ container: "jb" }, { test: "t1" }]) {
    assert.match(ops.knobAddBlocker(good + "x: *nope\n", of) ?? "", /^`\*nope` names nothing/);
  }
  // an alias that had no anchor before the edit is not the edit's doing
  throws(() => ops.removeAgent(good + "x: *nope\n", "jb"), /^Error: `\*nope` names nothing \(no `&nope` stands above it\), and nothing can be changed here/);
  for (const fine of [good + "virtual_sequences:\n  -\n", good + "x: !mine 1\n", good + "x: &a 1\ny: *a\n"]) {
    assert.deepEqual([{ container: "jb" }, { container: "env" }, { test: "t1" }].map((of) => ops.knobAddBlocker(fine, of)), [null, null, null], fine);
  }
  assert.equal(ops.knobAddBlocker("", { container: "env" }), null);
});

test("a field that takes its type, or its name, through a merge key is read whole", () => {
  const view = (...fields) => k.knobView(read(jb(...fields)));
  const gap = view(`&f ${IDLE}`, "{ <<: *f, name: gap }").fields.get("jb.gap");
  assert.deepEqual([gap.form?.kind, gap.form?.width, gap.knob.default, gap.index], ["width", 8, 0, 1]);
  const named = view("{ <<: { name: pace, enum: { <<: { slow: 0 }, fast: 1 } }, default: slow }");
  assert.deepEqual(named.fields.get("jb.pace").form.labels.toSorted(), ["fast", "slow"]);
  assert.deepEqual(named.unread, []);
  // its own key wins; so does the first source
  assert.equal(view(`&f ${IDLE}`, "{ <<: *f, name: gap, width: 3 }").fields.get("jb.gap").form.width, 3);
  assert.equal(view("{ <<: [ { width: 5 }, { width: 6 } ], name: gap, default: 0 }").fields.get("jb.gap").form.width, 5);
  // what is not valid stays so, and two of one name are two
  assert.equal(view("{ <<: { width: 5 }, type: int, name: gap, default: 0 }").fields.get("jb.gap").form, null);
  assert.equal(view(IDLE, `{ <<: ${IDLE} }`).fields.get("jb.idle").form, null);
  // edited like the others: judged whole, written where it stands
  const t = jb(`&f ${IDLE}`, "{ <<: *f, name: gap }");
  assert.match(ops.editKnob(t, "jb", "gap", { default: 7 }), /\{ <<: \*f, name: gap, default: 7 \}/);
  throws(() => ops.editKnob(t, "jb", "gap", { default: 300 }), /0 to 255/);
  const after = k.withFields(read(t), "jb", (list) => [...list, { name: "last", width: 1, default: 0 }]);
  assert.deepEqual(k.knobProblems(after), [], "`<<` is no key of a field");
});

test("... and edited, renamed and removed as the one that is seen", () => {
  const raw = (text) => read(text).agents[0].knobs;
  // the name comes through the merge: nth is the row of the panel
  const two = jb("{ <<: { name: idle }, width: 4, default: 1 }", "{ name: idle, width: 8, default: 0 }");
  assert.deepEqual(k.knobView(read(two)).containers.find((c) => c.name === "jb").fields.map((f) => f.knob.width), [4, 8]);
  assert.deepEqual([0, 1].map((nth) => raw(ops.removeKnob(two, "jb", "idle", { nth }))[0].width), [8, 4]);
  const named = bench({ knobs: "[ { <<: { name: pace }, width: 4, default: 1 } ]", tests: "  - { name: t1, knobs: { jb.pace: 2 } }\n" });
  const renamed = ops.renameKnob(named, "jb", "pace", "tempo");
  assert.match(renamed, /\{ <<: \{ name: pace \}, width: 4, default: 1, name: tempo \}/);
  assert.match(renamed, /jb\.tempo: 2/);
  assert.match(ops.editKnob(named, "jb", "pace", { default: 3 }), /default: 3/);
  assert.ok(!/pace/.test(ops.removeKnob(named, "jb", "pace")));
  // the values: of an enumeration that comes whole, and of one that takes some
  const label = (text) => k.knobView(read(text)).fields.get("jb.pace").form.labels.toSorted();
  for (const field of [
    "{ <<: { enum: { slow: 0, fast: 1 }, default: slow }, name: pace }",
    "{ name: pace, enum: { <<: { slow: 0 }, fast: 1 }, default: slow }",
    "{ <<: { enum: { <<: { slow: 0 }, fast: 1 } }, name: pace, default: slow }",
  ]) {
    const t = bench({ knobs: `[ ${field} ]`, tests: "  - { name: t1, knobs: { jb.pace: slow } }\n" });
    assert.deepEqual(k.knobProblems(k.asRead(k.foldMerges(k.parseDocument(t)))), [], field);
    const more = ops.editKnob(t, "jb", "pace", { add: { mid: 3 } });
    assert.deepEqual(label(more), ["fast", "mid", "slow"], field);
    const set = ops.editKnob(t, "jb", "pace", { set: { slow: 4 } });
    assert.equal(k.knobView(read(set)).fields.get("jb.pace").knob.enum.slow, 4, field);
    assert.equal(ops.editKnob(t, "jb", "pace", { set: { slow: "0" } }), t, "the same number");
    assert.deepEqual(label(ops.editKnob(t, "jb", "pace", { drop: ["fast"] })), ["slow"], field);
    throws(() => ops.editKnob(t, "jb", "pace", { drop: ["slow"] }), /slow/);
    throws(() => ops.editKnob(t, "jb", "pace", { add: { slow: 9 } }), /already/);
    throws(() => ops.editKnob(t, "jb", "pace", { set: { none: 9 } }), /no value "none"/);
    const quick = ops.renameKnobValue(t, "jb", "pace", "slow", "calm");
    assert.deepEqual([label(quick), k.knobView(read(quick)).fields.get("jb.pace").knob.default], [["calm", "fast"], "calm"], field);
    assert.match(quick, /jb\.pace: calm/);
  }
  // another type beside the one that comes through the merge: the reason is that
  for (const field of ["{ <<: *f, name: gap }", "{ <<: *f, name: gap, width: 12 }"]) {
    const t = jb(`&f ${IDLE}`, field);
    for (const form of [{ type: "int" }, { enum: { a: 0, b: 1 } }]) {
      throws(() => ops.editKnob(t, "jb", "gap", { form }), /"jb\.gap" takes its `width` through a YAML merge key/);
    }
    assert.match(ops.editKnob(t, "jb", "gap", { form: { width: 9 } }), /width: 9/);
  }
  assert.equal(k.mergedType({ "<<": { default: 0 }, name: "a", width: 8 }, "enum", "jb.a"), null);
  // what was wrong before is not the new field's
  for (const fields of [["{ <<: { width: 8 }, name: gap, default: 300 }"], ["{ <<: { enum: { a: 0, b: 1 } }, name: gap, default: a }", "{ name: g2, enum: { a: 0, c: 1 }, default: a }"]]) {
    assert.equal(k.noKnobAt(read(jb(...fields)), "jb"), null);
    assert.match(ops.addKnob(jb(...fields), "jb", { name: "nw", width: 1, default: 0 }), /name: nw/);
  }
});

test("an edit of an enumeration's own value leaves the merge key that brings others where it is", () => {
  const form = (values) => `\n      - name: pace\n        enum:\n${values.map((v) => `          ${v}\n`).join("")}        default: slow`;
  const A = bench({ knobs: form(["<<: &c { slow: 0, mid: 3 } # common", "fast: 1"]), ab: "[ { name: kind, enum: *c, default: slow } ]" });
  const B = bench({ knobs: "[ { name: kind, enum: &c { slow: 0, mid: 3 }, default: slow } ]", ab: form(["<<: *c # the common ones", "# the quick one", "fast: 1 # mine"]) });
  for (const [t, of] of [[A, "jb"], [B, "ab"]]) {
    const clean = t.replace("knobs: \n", "knobs:\n");
    assert.equal(ops.editKnob(t, of, "pace", { set: { fast: 2 } }), clean.replace("fast: 1", "fast: 2"));
    assert.equal(ops.editKnob(t, of, "pace", { add: { top: 9 } }), clean.replace(/( *)(fast: 1.*\n)/, "$1$2$1top: 9\n"));
    assert.equal(ops.editKnob(t, of, "pace", { set: { mid: 7 } }), clean.replace(/( *)(fast: 1.*\n)/, "$1$2$1mid: 7\n"));
    assert.match(ops.renameKnobValue(t, of, "pace", "fast", "quick"), /<<: .*\n(.*# the quick one\n)? *quick: 1/);
    assert.match(ops.editKnob(t, of, "pace", { drop: ["fast"] }), /<<: /);
    // one that another name has, also through the merge
    throws(() => ops.editKnob(t, of, "pace", { add: { mid: 9 } }), /"mid" already/);
    throws(() => ops.renameKnobValue(t, of, "pace", "fast", "mid"), /"mid" already/);
    // a value that comes through it goes: the others are written out, and who else takes them keeps them
    const gone = ops.editKnob(t, of, "pace", { drop: ["mid"] });
    const fields = k.knobView(k.asRead(k.foldMerges(k.parseDocument(gone)))).fields;
    assert.deepEqual(fields.get(`${of}.pace`).form.labels.toSorted(), ["fast", "slow"]);
    assert.deepEqual(fields.get(`${of === "jb" ? "ab" : "jb"}.kind`).form.labels, ["slow", "mid"]);
    // an own value that the merge has too does not come back
    const both = ops.editKnob(t, of, "pace", { set: { mid: 7 } });
    assert.deepEqual(k.knobView(read(ops.editKnob(both, of, "pace", { drop: ["mid"] }))).fields.get(`${of}.pace`).form.labels.toSorted(), ["fast", "slow"]);
  }
});

test("more aliases than the library reads: the merge keys are still judged", () => {
  const many = tests("&b { name: t0, knobs: { jb.idle: 200 } }", ...Array.from({ length: 110 }, (_, i) => `{ <<: *b, name: t${i + 1} }`));
  throws(() => ops.editKnob(many, "jb", "idle", { form: { width: 4 } }), /0 to 15/);
  throws(() => ops.addKnob(many, "jb", { name: "vif", width: 1, default: 0 }), /vif/);
  throws(() => ops.renameAgent(many, "jb", "test"), /cannot be named|starts the addresses/);
  assert.match(ops.editKnob(many, "jb", "idle", { form: { width: 9 } }), /name: idle, width: 9/);
  assert.equal(ops.knobAddBlocker(many, { container: "jb" }), null);
  // plain aliases too, as many as a person writes; ones that multiply without end are still not read
  const plain = tests("{ name: t0, knobs: &v { jb.idle: 200 } }", ...Array.from({ length: 110 }, (_, i) => `{ name: t${i + 1}, knobs: *v }`));
  throws(() => ops.editKnob(plain, "jb", "idle", { form: { width: 4 } }), /0 to 15/);
  assert.match(ops.editKnob(plain, "jb", "idle", { form: { width: 9 } }), /name: idle, width: 9/);
  const bomb = `a0: &a0 [ x, x, x, x, x, x, x, x, x ]\n${Array.from({ length: 9 }, (_, i) => `a${i + 1}: &a${i + 1} [ ${Array(9).fill(`*a${i}`).join(", ")} ]\n`).join("")}`;
  throws(() => k.asRead(k.parseDocument(bomb)), /alias/i);
});

test("where no field can be added, whatever its name, that is known without one", () => {
  const no = (text, container, blocks) => k.noKnobAt(read(text), container, blocks)?.why ?? null;
  for (const word of ["test", "env"]) {
    assert.equal(no(bench({ jb: word }), word), "word");
    assert.equal(no(bench({ jb: word }), "ab"), "word");
  }
  assert.equal(no(bench({ tests: "  - name: duo_plusargs\n" }), "jb"), "file");
  // a class that only the fields of the tests bring
  const cfg = bench({ tests: "  - name: duo_test_cfg\n" });
  assert.deepEqual([no(cfg, "test"), no(cfg, "jb"), no(cfg, "env")], ["file", null, null]);
  // one that has a field is refused already: the next one adds nothing to that
  assert.equal(no(bench({ jb: "env", knobs: `[ ${IDLE} ]` }), "ab"), null);
  for (const container of ["jb", "env", "test"]) {
    assert.equal(no(bench(), container), null);
    assert.equal(no(jb(IDLE, MODE), container), null);
  }
  const comp = `${HEAD}layout: packaged\nsubenvs:\n  - { name: b0, config: b.yaml }\n  - { name: b1, config: b.yaml }\n`;
  assert.equal(no(comp, "env", null), null, "blocks that were not read are no refusal");
});

test("an enumeration with two faults is repaired a value at a time", () => {
  const label = (w) => k.readAsBoolean(w);
  let t = jb("{ name: pace, enum: { off: 0, on: 1 }, default: 'off' }");
  t = ops.renameKnobValue(t, "jb", "pace", label("off"), "off");
  assert.deepEqual(whys(t), ["label"]);
  t = ops.renameKnobValue(t, "jb", "pace", label("on"), "on");
  assert.deepEqual(whys(t), []);
  // numbers that are missing, or the same
  const gaps = jb("{ name: pace, enum: { fast: , slow: , mid: 7 }, default: fast }");
  const one = ops.editKnob(gaps, "jb", "pace", { set: { fast: "0" } });
  assert.match(one, /enum: \{ fast: 0, slow: *, mid: 7 \}/);
  assert.deepEqual(whys(ops.editKnob(one, "jb", "pace", { set: { slow: 1 } })), []);
  const same = jb("{ name: pace, enum: { fast: 0, slow: 0, mid: 0 }, default: fast }");
  assert.deepEqual(whys(ops.editKnob(ops.editKnob(same, "jb", "pace", { drop: ["mid"] }), "jb", "pace", { set: { slow: 2 } })), []);
  // what the edit writes itself is good, whatever was wrong before
  throws(() => ops.editKnob(gaps, "jb", "pace", { set: { fast: 7 } }), /same number/);
  throws(() => ops.editKnob(gaps, "jb", "pace", { add: { "no good": 3 } }), /no good/);
  throws(() => ops.editKnob(same, "jb", "pace", { set: { mid: "x" } }), /number/);
  throws(() => ops.editKnob(same, "jb", "pace", { set: { none: 1 } }), /none/);
});

test("values are added, changed and removed in the list that is there, comments and all", () => {
  const t = bench({ knobs: "\n      - name: pace\n        enum:\n          slow: 0 # by far\n          fast: 1\n        default: slow" });
  const more = ops.editKnob(t, "jb", "pace", { add: { mid: 5 } });
  assert.equal(more, t.replace("knobs: \n", "knobs:\n").replace("fast: 1\n", "fast: 1\n          mid: 5\n"));
  // two edits, each of what its surface saw: both are there
  assert.deepEqual(read(ops.editKnob(more, "jb", "pace", { drop: ["fast"] })).agents[0].knobs[0].enum, { slow: 0, mid: 5 });
  assert.match(ops.editKnob(more, "jb", "pace", { drop: ["fast"] }), /slow: 0 # by far/);
  assert.equal(ops.editKnob(t, "jb", "pace", { set: { fast: "0x1" } }), t, "the same number");
  throws(() => ops.editKnob(t, "jb", "pace", { add: { fast: 4 } }), /fast/);
  // an alias of another field's list: this field gets its own
  const shared = jb("{ name: a, enum: &e { s: 0, f: 1 }, default: s }", "{ name: b, enum: *e, default: s }");
  throws(() => ops.editKnob(shared, "jb", "a", { add: { m: 2 } }), /anchor|alias|share/i);
});

test("the repair of an agent called `test` or `env`, with the values that the tests give it", () => {
  for (const word of ["test", "env"]) {
    const t = bench({ jb: word, knobs: `[ ${IDLE} ]`, tests: `  - { name: t1, knobs: { ${word}.idle: 3 } }\n` });
    const ok = ops.renameAgent(t, word, "taster");
    assert.match(ok, /taster\.idle: 3/);
    assert.deepEqual(whys(ok), []);
    throws(() => ops.renameAgent(t, word, word === "env" ? "test" : "env"), /cannot be named/);
  }
});

test("a rename is judged by what it writes, not by what another agent's field of that name has", () => {
  const two = (values, port) => bench({ knobs: `[ ${IDLE}, ${MODE} ]`, ab: `[ ${IDLE}, ${MODE} ]`, port, tests: `  - { name: t1, knobs: { ${values} } }\n` });
  assert.match(ops.renameKnob(two("ab.idle: 300, jb.idle: 1"), "jb", "idle", "gap"), /ab\.idle: 300, jb\.gap: 1/);
  assert.match(ops.renameKnob(two("jx.idle: 3"), "jb", "idle", "gap"), /name: gap/);
  // a port's value of the same name and another number: each of the two modes is renamed
  const clash = two("jb.mode: slow", ", enum: { slow: 3, z: 7 }");
  const one = ops.renameKnobValue(clash, "jb", "mode", "slow", "calm");
  assert.match(one, /jb\.mode: calm/);
  assert.deepEqual(whys(ops.renameKnobValue(one, "ab", "mode", "slow", "calm")), []);
  throws(() => ops.renameKnobValue(one, "jb", "mode", "calm", "z"), /"z"/);
});

test("the fields of a block and of a VIP that were read meet the names of this bench", () => {
  const withMode = ops.blockConfig(BLK(MODE));
  const blocks = { left: withMode, right: { agents: [] } };
  const flat = `${bench({ jb: "jb" })}`;
  const vip = { [k.vipKey("bus")]: { agents: [{ name: "bus", knobs: [{ name: "gap", width: 4, default: 0 }] }] } };
  const plain = { [k.vipKey("bus")]: { agents: [{ name: "bus" }] } };
  const named = flat.replace("name: t1", "name: duo_plusargs");
  throws(() => ops.addVipAgent(named, "bus", "v.qvip", { blocks: vip }), /duo_plusargs/);
  assert.match(ops.addVipAgent(named, "bus", "v.qvip", { blocks: plain }), /from_vip/);
  assert.match(ops.addVipAgent(named, "bus", "v.qvip"), /from_vip/, "not read");
  const specs = ["left", "right"].map((name) => ({ name, config: `${name}.yaml`, params: {} }));
  throws(() => ops.createSubenvs(named, specs, { blocks }), /duo_plusargs/);
  assert.match(ops.createSubenvs(named, specs, { blocks: { left: { agents: [] }, right: { agents: [] } } }), /subenvs/);
  // what the host read is known to every mutation it runs
  const comp = pair("a", "b", "tests:\n  - name: t1\n");
  throws(() => ops.withBlocks(blocks, () => ops.addTest(comp, "duo_plusargs")), /duo_plusargs/);
  assert.match(ops.addTest(comp, "duo_plusargs"), /duo_plusargs/, "and to none after");
});

test("a rename onto an address that a test has already; an address under an anchor", () => {
  const both = given("jb.gap: 3, jb.idle: 2");
  throws(() => ops.renameKnob(both, "jb", "idle", "gap"), /jb\.gap/);
  assert.match(ops.renameKnob(both, "jb", "idle", "gaps"), /jb\.gap: 3, jb\.gaps: 2/);
  const t = bench({ knobs: `[ ${IDLE} ]`, tests: "  - { name: t1, knobs: { &a jb.idle : 3 } }\n  - { name: t2, knobs: { *a : 3 } }\n" });
  const set = ops.setTestKnob(t, "t2", "jb.idle", 9);
  assert.deepEqual(read(set).tests.map((x) => x.knobs), [{ "jb.idle": 3 }, { "jb.idle": 9 }]);
  assert.equal(set.match(/idle/g).length, 2, "no second key");
  assert.deepEqual(read(ops.setTestKnob(t, "t1", "jb.idle", null)).tests.map((x) => x.knobs), [undefined, { "jb.idle": 3 }]);
});

test("two fields of one name: the one that was pressed, and the values stay with the other", () => {
  const t = bench({ knobs: "[ { name: idle, width: 8, default: 1 }, { name: idle, width: 4, default: 2 } ]", tests: "  - { name: t1, knobs: { jb.idle: 3 } }\n" });
  const fields = (x) => read(x).agents[0].knobs.map((f) => `${f.name}:${f.width}`);
  const second = ops.removeKnob(t, "jb", "idle", { nth: 1 });
  assert.deepEqual([fields(second), read(second).tests[0].knobs], [["idle:8"], { "jb.idle": 3 }]);
  assert.deepEqual(fields(ops.removeKnob(t, "jb", "idle", { nth: 0 })), ["idle:4"]);
  const gone = ops.removeKnob(second, "jb", "idle");
  assert.equal(read(gone).tests[0].knobs, undefined, "the only one takes them along");
  const named = ops.renameKnob(t, "jb", "idle", "gap", { nth: 1 });
  assert.deepEqual([fields(named), read(named).tests[0].knobs], [["idle:8", "gap:4"], { "jb.idle": 3 }]);
  assert.deepEqual(fields(ops.editKnob(t, "jb", "idle", { form: { width: 5 } }, { nth: 1 })), ["idle:8", "idle:5"]);
  assert.equal(ops.removeKnob(t, "jb", "idle", { nth: 2 }), t);
});

test("what a field no longer takes, for the tests of a bench that is another file", () => {
  const w = (width) => ({ name: "x", width, default: 0 });
  const int = { name: "x", type: "int", default: 0 };
  const e = (...labels) => ({ name: "x", enum: Object.fromEntries(labels.map((l, i) => [l, i])), default: labels[0] });
  for (const [a, b, want] of [
    [w(8), w(4), true], [w(4), w(8), false], [w(8), { ...w(8), default: 3 }, false], [w(8), int, false], [int, w(8), true], [w(40), int, true],
    [e("a", "b"), e("a"), true], [e("a"), e("a", "b"), false], [e("a"), w(8), true], [w(8), e("a"), true], [w(99), w(4), false],
  ]) {
    assert.equal(k.knobNarrowed(a, b), want, JSON.stringify([a, b]));
  }
});

// ------------------------------------------------ the version, and the findings

const check = (text, opts) => {
  const doc = k.parseDocument(text);
  return k.checkConfig(doc, read(text), undefined, opts).findings.filter((f) => /^knob/.test(f.kind)).map((f) => ({ ...f, text: f.span && text.slice(...f.span) }));
};

test("the findings stand on what they are about", () => {
  const at = (text, opts) => check(text, opts).map((f) => [f.kind, f.severity, f.text]);
  assert.deepEqual(at(given("jb.idle: 256, jb.nope: 1")), [["knob-refused", "error", "256"], ["knob-refused", "error", "jb.nope"]]);
  assert.deepEqual(at(given("jb.idle: ")), [["knob-refused", "error", "jb.idle"]]);
  assert.deepEqual(at(jb("{ name: mode, enum: { on: 1 }, default: 'on' }")), [["knob-refused", "error", "on"]]);
  assert.deepEqual(at(jb("{ name: x, width: 99, default: 0 }")), [["knob-refused", "error", "99"]]);
  assert.deepEqual(at(jb("~")), [["knob-refused", "error", "~"]]);
  // an agent `env` has a finding already
  assert.deepEqual(at(bench({ jb: "env", knobs: `[ ${IDLE} ]` })), []);
  assert.deepEqual(at(`${COMPOSED}tests: [ { name: t, knobs: { left.rx.gap: 16 } } ]\n`, { blocks: { left: LEFT } }), [["knob-refused", "error", "16"]]);
  // a merge key is not resolved here, so such a file is not judged
  assert.deepEqual(at(`base: &b { a: 1 }\nextra: { <<: *b }\n${given("jb.nope: 1")}`), []);
});

test("... and light the block they are about", () => {
  const on = (text, blocks) => k.decosFromFindings(k.checkConfig(k.parseDocument(text), read(text), undefined, { blocks }).findings.filter((f) => /^knob/.test(f.kind))).map((d) => [d.scope, d.agent ?? d.name ?? d.tests?.[0] ?? ""]);
  assert.deepEqual(on(jb("{ name: x, width: 99, default: 0 }")), [["agent", "jb"]]);
  assert.deepEqual(on(bench({ top: "{ env: [ { name: x, width: 99, default: 0 } ] }" })), [["env", ""]]);
  assert.deepEqual(on(given("jb.idle: 256")), [["env", "t1"]]);
  assert.deepEqual(on(bench({ jb: "test", knobs: `[ ${IDLE} ]` })), [["agent", "test"]]);
  assert.deepEqual(on(`${HEAD}subenvs:\n  - { name: env, config: b }\n  - { name: r, config: c }\n`, { env: LEFT }), [["subenv", "env"]]);
});

test("an older quick-uvm: one finding, nothing is added, what is there can be changed and taken away", () => {
  for (const version of ["1.13.0", null]) {
    k.setGeneratorVersion(version);
    assert.equal(k.declaresKnobs(), false);
    throws(() => ops.addKnob(bench(), "jb", { name: "x", width: 1, default: 0 }), /needs quick-uvm 1\.14/);
    throws(() => ops.setTestKnob(jb(IDLE), "t1", "jb.idle", 3), /needs quick-uvm 1\.14/);
    const old = given("jb.idle: 256");
    const found = check(old);
    assert.deepEqual(found.map((f) => [f.kind, f.severity, f.text, f.params.version]), [["knobs-version", version ? "error" : "warning", "knobs", version ?? undefined]]);
    assert.deepEqual(k.decosFromFindings(found).map((d) => d.scope), ["env"]);
    assert.doesNotMatch(ops.removeKnob(old, "jb", "idle"), /idle/);
    assert.match(ops.setTestKnob(old, "t1", "jb.idle", 25), /jb\.idle: 25/);
    assert.doesNotMatch(ops.setTestKnob(old, "t1", "jb.idle", null), /jb\.idle/);
    assert.deepEqual(check(bench()), []);
    assert.deepEqual(check(bench({ rest: "regress:\n  runs: [ { name: r, test: t1, plusargs: { knob: 1 } } ]\n" })), [], "a plusarg of the user's own");
  }
  k.setGeneratorVersion("1.14.0");
  assert.equal(k.declaresKnobs(), true);
});

test("every reason has a sentence, in whole words", () => {
  const seen = new Set();
  const say = (text, blocks) => k.knobProblems(read(text), blocks).forEach((p) => {
    seen.add(p.why);
    const s = k.knobWhy(p);
    assert.doesNotMatch(s, /undefined|\{\d\}|null/, s);
  });
  say(given("jb.idle: 256, jb.nope: 1, knob.jb.idle: 1, jb: { idle: 1 }"));
  say(jb("{ name: on, width: 8, default: 0 }", "{ width: 99 }", "{ name: q, enum: { on: 1, a: 1, b: 9999999999 }, default: on }"));
  assert.match(k.knobWhy(k.knobProblems(read(jb("{ name: q, enum: { a: 1, b: 2, c: 3 }, default: on }")))[0]), /must be a, b or c \(got true\)\. \(YAML reads on/);
  assert.equal(k.knobWhy({ why: "default", at: [], container: "jb", field: "x", range: "0 to 255" }), 'Configuration field "jb.x" has no default: give it one, 0 to 255.');
  assert.ok(seen.size >= 8);
});

console.log(`\ntest-knobs: ${passed} tests passed.`);
