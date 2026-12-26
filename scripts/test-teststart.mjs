// Node tests for what a test starts (src/teststart.ts — D37): the sequence, where it
// runs, who gets stimulus. Scenario 29 of test:e2e holds the same rule against the
// generated tests; here are the shapes no gesture makes and the junk.
//   npm run test:teststart
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outFile = join(mkdtempSync(join(tmpdir(), "quickuvm-teststart-")), "t.mjs");
await esbuild.build({
  entryPoints: ["src/teststart.ts"], outfile: outFile, bundle: true, format: "esm", platform: "node", logLevel: "silent",
});
const { testStart, testStartLine, testsOf, shownTest, nextShown, vipKey } = await import(pathToFileURL(outFile));

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}
const line = (cfg, t = { name: "t" }, blocks) => testStartLine(testStart(cfg, t, blocks));
const steps = (s) => s.steps.map((x) => `${x.target}:${x.sequence}`);
const idle = (s) => s.idle.map((x) => x.name + (x.role ? `/${x.role}` : ""));
const dut = { name: "d" };

test("the default sequence of the first agent that sends, and its count", () => {
  const cfg = { dut, agents: [{ name: "a" }] };
  assert.equal(line(cfg), "a_seq on a.sqr");
  assert.equal(testStart(cfg, { name: "t" }).items, 100);
  assert.equal(testStart(cfg, { name: "t", num_items: 7 }).items, 7);
  const passiveFirst = { dut, agents: [{ name: "a", active: false }, { name: "b" }] };
  assert.equal(line(passiveFirst), "b_seq on b.sqr");
  assert.deepEqual(idle(testStart(passiveFirst, { name: "t" })), ["a/watches"]);
});

test("two agents that send: the automatic virtual sequence; with none, the first agent only", () => {
  const cfg = { dut, agents: [{ name: "a" }, { name: "b" }] };
  const s = testStart(cfg, { name: "t" });
  assert.equal(testStartLine(s), "d_vseq on vsqr");
  assert.deepEqual([steps(s), s.parallel, s.automatic, idle(s)], [["a:a_seq", "b:b_seq"], true, true, []]);
  assert.equal(testStart({ ...cfg, auto_vseq_mode: "sequential" }, { name: "t" }).parallel, false);
  // `no` is the generator's false (YAML 1.1); a declared virtual sequence ends the automatic one
  for (const more of [{ auto_virtual_sequences: false }, { auto_virtual_sequences: "no" }, { virtual_sequences: [{ name: "v", body: [] }] }]) {
    const one = testStart({ ...cfg, ...more }, { name: "t" });
    assert.deepEqual([testStartLine(one), idle(one)], ["a_seq on a.sqr", ["b"]], JSON.stringify(more));
  }
});

test("a declared virtual sequence: its steps in the order written, and who is left out", () => {
  const cfg = {
    dut,
    agents: [{ name: "a" }, { name: "b" }, { name: "c" }],
    virtual_sequences: [{ name: "v", body: [{ agent: "b", sequence: "b_seq" }, { agent: "a", sequence: "x" }] }],
  };
  const s = testStart(cfg, { name: "t", vseq: "v" });
  assert.deepEqual([testStartLine(s), steps(s), s.parallel, idle(s)], ["v on vsqr", ["b:b_seq", "a:x"], false, ["c"]]);
  assert.equal(testStart(cfg, { name: "t", vseq: "gone" }).unknown, true);
});

test("a library sequence: on its agent, nested or counted", () => {
  const cfg = {
    dut,
    agents: [
      { name: "a", sequences: [{ name: "two", count: 2 }, { name: "box", kind: "nested", steps: ["two", "two"] }, { name: "dir", kind: "directed" }] },
      { name: "b" },
    ],
  };
  const on = (name, more = {}) => testStart(cfg, { name: "t", sequence: { agent: "a", name, ...more } });
  assert.equal(testStartLine(on("two")), "two on a.sqr");
  assert.deepEqual([on("two").items, on("two", { count: 9 }).items, on("dir").items], [2, 9, null]);
  assert.deepEqual([on("box").nested, idle(on("box"))], [["two", "two"], ["b"]]);
  assert.equal(on("gone").unknown, true);
});

test("nothing is started: the agents only watch, or only answer", () => {
  const s = testStart({ dut, agents: [{ name: "a", active: false }] }, { name: "t", num_items: 20 });
  assert.deepEqual([s.waits, s.on], [{ why: "passive", periods: 20 }, null]);
  assert.equal(testStartLine(s), "starts no sequence, waits 20 clock periods");
  const r = testStart({ dut, agents: [{ name: "a", mode: "responder" }] }, { name: "t" });
  assert.deepEqual([r.waits.why, idle(r)], ["responder", ["a/answers"]]);
  // a hybrid responder sends
  assert.equal(line({ dut, agents: [{ name: "a", mode: "responder", proactive: "yes" }] }), "a_seq on a.sqr");
});

test("a replicated agent: its sequence on every instance, whatever the test names", () => {
  assert.equal(line({ dut, agents: [{ name: "a", replicas: 3 }] }, { name: "t", vseq: "v" }), "a_seq on a[*].sqr");
  assert.equal(line({ dut, agents: [{ name: "a", instances: [{ name: "x" }] }] }), "a_seq on a[*].sqr");
});

test("a composition: every block's sequences, a nested one's own, a boundary agent's", () => {
  const cfg = { dut, subenvs: [{ name: "u1" }, { name: "u2" }, { name: "u3" }, { name: "u4" }], agents: [{ name: "p", active: false }] };
  const blocks = {
    u1: { dut: { name: "x" }, agents: [{ name: "xa" }, { name: "xr", mode: "responder" }] },
    u2: { dut: { name: "sub" }, subenvs: [{ name: "i" }] },
    u3: { dut: { name: "y" }, agents: [{ name: "ya", active: false }] },
  };
  const s = testStart(cfg, { name: "t" }, blocks);
  assert.equal(testStartLine(s), "d_vseq on vsqr");
  assert.deepEqual(steps(s), ["u1:xa_seq", "u2:sub_vseq", "u4:null"], "u4 was not read: its sequence is not named");
  assert.deepEqual([idle(s), s.items], [["p/watches", "u3"], null]);
  const boundary = { ...cfg, auto_virtual_sequences: false, agents: [{ name: "b" }] };
  assert.equal(line(boundary), "b_seq on b.sqr");
  assert.equal(line(boundary, { name: "t", vseq: "d_vseq" }), "d_vseq on vsqr");
});

test("a VIP agent: its manifest says whether it sends; unread, the line says what it assumes", () => {
  const vip = (own) => (own ? { [vipKey("io")]: { agents: [own] } } : undefined);
  const one = { dut, agents: [{ name: "io", from_vip: "v.qvip" }] };
  const two = { dut, agents: [...one.agents, { name: "b" }] };
  assert.equal(line(one), "io_seq on io.sqr (if io sends)");
  assert.equal(line(two), "d_vseq on vsqr (if io sends)");
  assert.equal(line(one, { name: "t" }, vip({ name: "x" })), "io_seq on io.sqr");
  assert.equal(line(one, { name: "t" }, vip({ active: false })), "starts no sequence, waits 100 clock periods");
  const s = testStart(two, { name: "t" }, vip({ mode: "responder" }));
  assert.deepEqual([testStartLine(s), idle(s)], ["b_seq on b.sqr", ["io/answers"]]);
  // a start somebody selected assumes nothing; its library is known with the manifest
  const lib = { name: "t", sequence: { agent: "io", name: "burst" } };
  assert.equal(line(two, lib), "burst on io.sqr");
  assert.deepEqual([undefined, vip({ sequences: [] }), vip({ sequences: [{ name: "burst" }] })].map((b) => testStart(two, lib, b).unknown), [false, true, false]);
});

test("a block's classes carry its prefix: composed twice, or `namespace:`", () => {
  const p = { dut: { name: "p" }, agents: [{ name: "a" }] };
  const mid = { dut: { name: "mid" }, subenvs: [{ name: "i" }] };
  const of = (subenvs, block = p) =>
    testStart({ dut, subenvs }, { name: "t" }, Object.fromEntries(subenvs.map((s) => [s.name, block]))).steps.map((s) => s.sequence);
  const u = (name, config, namespace) => ({ name, config, ...(namespace === undefined ? {} : { namespace }) });
  assert.deepEqual(of([u("g0", "p.yaml"), u("g1", "./p.yaml")]), ["g0_a_seq", "g1_a_seq"]);
  assert.deepEqual(of([u("g0", "p.yaml"), u("g1", "q.yaml")]), ["a_seq", "a_seq"]);
  assert.deepEqual(of([u("g0", "p.yaml", "lo"), u("g1", "q.yaml", true), u("g2", "r.yaml", false)]), ["lo_a_seq", "g1_a_seq", "a_seq"]);
  assert.deepEqual(of([u("c0", "m.yaml"), u("c1", "m.yaml")], mid), ["c0_mid_vseq", "c1_mid_vseq"]);
});

test("a count in the generator's YAML: 1_000 is a thousand", () => {
  const cfg = { dut, agents: [{ name: "a" }] };
  assert.deepEqual(["1_000", "7", 7, "x", ""].map((n) => testStart(cfg, { name: "t", num_items: n }).items), [1000, 7, 7, 100, 100]);
});

test("the tests of a file, the one shown, and the one shown after an edit", () => {
  const names = (c) => testsOf(c).map((t) => t.name + (t.inferred ? "*" : ""));
  assert.deepEqual(names({}), ["test1*"]);
  assert.deepEqual(names({ tests: null }), ["test1*"]);
  assert.deepEqual([names({ tests: [] }), names({ kind: "vip" }), names(null)], [[], [], []]);
  const c = (...n) => ({ tests: n.map((name) => ({ name })) });
  assert.equal(shownTest(c("a", "b"), "b").name, "b");
  assert.equal(shownTest(c("a", "b"), "gone").name, "a");
  assert.equal(shownTest(c(), "a"), null);
  assert.equal(nextShown(c("a"), c("a", "b"), "a"), "b", "a test just added");
  assert.equal(nextShown({}, c("b"), null), "b", "the first test takes the default's place");
  assert.equal(nextShown(c("a", "b"), c("x", "b"), "a"), "x", "renamed in the text");
  assert.equal(nextShown(c("a", "b"), c("x", "b"), "b"), "b", "another one renamed");
  assert.equal(nextShown(c("a", "b"), c("a"), "b"), "b", "removed: shownTest falls back");
  assert.equal(nextShown(null, c("a", "b"), "b"), "b", "a file just opened");
});

test("a half-typed file never throws", () => {
  const junk = [null, undefined, 5, "x", [null], [5], {}, [{ name: 5 }], [[]]];
  for (const j of junk) {
    for (const key of ["agents", "tests", "subenvs", "virtual_sequences", "dut"]) {
      const cfg = { dut, agents: [{ name: "a" }, { name: "b" }], [key]: j };
      testsOf(cfg).forEach((t) => testStart(cfg, t.test));
      testStart(cfg, { name: "t", vseq: j, sequence: j, num_items: j }, { a: j });
    }
    const a = { name: "a", sequences: j, instances: j, replicas: j, active: j, mode: j };
    testStart({ dut, agents: [a] }, { name: "t", sequence: { agent: "a", name: "s" } });
    testStart({ dut, agents: [a], virtual_sequences: [{ name: "v", body: j }] }, { name: "t", vseq: "v" });
  }
});

console.log(`\ntest-teststart: ${passed} tests passed.`);
