// Node tests for the pure YAML mutations (src/yamlops.ts).
// yamlops does not import `vscode`, so it is bundled with esbuild and run directly:
//   npm run test:yamlops
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";
import YAML from "yaml";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-yamlops-"));
const outFile = join(outDir, "yamlops.mjs");
await esbuild.build({
  entryPoints: ["src/yamlops.ts"],
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
  // the CJS package `yaml` requires builtins: the standard esbuild shim
  banner: {
    js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);",
  },
});
const ops = await import(pathToFileURL(outFile));

const DUT = {
  module: "soc_top",
  clock: "clk",
  reset: "rst_n",
  resetActiveLow: true,
  combinational: false,
};

let failures = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ok    ${name}`);
  } catch (e) {
    failures++;
    console.error(`  FAIL  ${name}\n        ${e.message}`);
  }
}

test("new skeleton: valid YAML with project/clock/tests", () => {
  const text = ops.newConfigText("demo");
  const cfg = ops.parseQuvm(text);
  assert.equal(cfg.project.name, "demo");
  assert.equal(cfg.clock.period, 10);
  assert.equal(cfg.tests[0].name, "demo_test");
});

test("setDut: writes the dut and keeps the rest", () => {
  const text = ops.setDut(ops.newConfigText("demo"), DUT);
  const cfg = ops.parseQuvm(text);
  assert.equal(cfg.dut.name, "soc_top");
  assert.equal(cfg.dut.clock, "clk");
  assert.equal(cfg.dut.reset, "rst_n");
  // a reset port no agent declares is driven by the testbench top — ALWAYS
  // written: without it quick-uvm wires the DUT to `<first agent>_if_inst.rst_n`,
  // a signal that interface does not have (exit 0, elaboration fails)
  assert.deepEqual(cfg.reset, { external: true });
  assert.equal(cfg.project.name, "demo");
});

test("setDut: the reset deviations go into the TOP-LEVEL `reset:` key (1.0)", () => {
  let text = ops.setDut(ops.newConfigText("demo"), {
    ...DUT, resetActiveLow: false,
  });
  assert.deepEqual(ops.parseQuvm(text).reset,
    { active_low: false, external: true });
  // the old keys on dut are NO longer written (1.0 rejects them with a guide-error)
  assert.ok(!/reset_active_low|external_reset/.test(text));
  // returning to the default polarity drops `active_low`; `external` stays
  text = ops.setDut(text, DUT);
  assert.deepEqual(ops.parseQuvm(text).reset, { external: true });
  // a DUT without a reset port: the whole block disappears
  text = ops.setDut(text, { ...DUT, reset: null });
  assert.equal(ops.parseQuvm(text).reset, undefined);
  assert.equal(ops.parseQuvm(text).dut.reset, "");
});

test("setDut: `external` is DERIVED — an agent that declares the reset port drives it", () => {
  // the agent-driven shape (quick-uvm's own `init` scaffold): the reset is a
  // field of that agent's sequence item. `external: true` next to it is a hard
  // generator error ("An external reset must not also be an agent port").
  let text = ops.setDut(ops.newConfigText("demo"), DUT);
  text = ops.createAgent(text, {
    name: "cmd",
    inputs: [{ name: "rst_n", width: 1 }, { name: "din", width: 8 }],
    outputs: [],
  });
  text = ops.setDut(text, DUT);
  assert.equal(ops.parseQuvm(text).reset, undefined, "external next to an agent-declared reset");
  // on any side: a sampled/bidirectional declaration also puts the signal on the interface
  for (const side of ["outputs", "inouts"]) {
    let t = ops.setDut(ops.newConfigText("demo"), DUT);
    t = ops.createAgent(t, { name: "a", inputs: [], outputs: [], [side]: [{ name: "rst_n", width: 1 }] });
    assert.equal(ops.parseQuvm(ops.setDut(t, DUT)).reset, undefined, side);
  }
  // an agent that declares OTHER ports changes nothing
  let other = ops.setDut(ops.newConfigText("demo"), DUT);
  other = ops.createAgent(other, { name: "a", inputs: [{ name: "din", width: 8 }], outputs: [] });
  assert.deepEqual(ops.parseQuvm(ops.setDut(other, DUT)).reset, { external: true });
});

test("setDut (review): a null `reset:`, aliased ports, `reset_port`, `kind: selftest`", () => {
  // `reset:` with no value used to throw "Expected YAML collection at reset" —
  // on EVERY DUT with a reset, now that `external` is always written
  for (const empty of ["reset:\n", "reset: ~\n", "reset: 5\n"]) {
    const t = ops.setDut(ops.newConfigText("demo") + empty, DUT);
    assert.deepEqual(ops.parseQuvm(t).reset, { external: true }, JSON.stringify(empty));
  }
  // ... and stays absent when there is nothing to write
  assert.equal(
    ops.parseQuvm(ops.setDut(ops.newConfigText("demo") + "reset:\n", { ...DUT, reset: null })).reset,
    undefined
  );
  // an ALIASED mapping is not rewritten (the anchor has other users)
  const aliased = "common: &r { active_low: false }\nreset: *r\n";
  const kept = ops.setDut(ops.newConfigText("demo") + aliased, DUT);
  assert.ok(kept.includes("reset: *r"), kept);

  // ports through an anchor: read the way the generator reads them
  const anchored = [
    "ports_a: &p",
    "  inputs: [ { name: rst_n }, { name: din, width: 8 } ]",
    "agents:",
    "  - { name: a, interface: a_if, sequence_item: a_item, ports: *p }",
    "",
  ].join("\n");
  assert.equal(ops.parseQuvm(ops.setDut(anchored, DUT)).reset, undefined,
    "external next to an agent-declared reset (aliased ports)");

  // `reset_port`: an agent-driven reset — quick-uvm refuses `external: true` next to it
  let rp = ops.createAgent(ops.newConfigText("demo"), {
    name: "a", inputs: [{ name: "arst", width: 1 }], outputs: [],
  });
  rp = ops.setAgentField(rp, "a", "reset_port", "arst");
  assert.equal(ops.parseQuvm(rp).agents[0].reset_port, "arst");
  assert.equal(ops.parseQuvm(ops.setDut(rp, DUT)).reset, undefined);

  // `kind: selftest`: a DUT-less top that never connects the reset its drivers
  // would wait on
  const st = ops.setDut(ops.newConfigText("demo") + "kind: selftest\nlayout: packaged\n", DUT);
  assert.equal(ops.parseQuvm(st).reset, undefined);
  // a VIP keeps it (it decides whether the VIP's interfaces take the reset)
  const vip = ops.setDut(ops.newConfigText("demo") + "kind: vip\nlayout: packaged\n", DUT);
  assert.deepEqual(ops.parseQuvm(vip).reset, { external: true });
});

test("setBenchField kind (review): the reset driver follows the kind", () => {
  let t = ops.setDut(ops.newConfigText("demo"), { ...DUT, resetActiveLow: false });
  t = ops.setBenchField(t, "layout", "packaged");
  assert.deepEqual(ops.parseQuvm(t).reset, { active_low: false, external: true });
  // bench -> selftest drops `external` (the polarity stays)
  const st = ops.setBenchField(t, "kind", "selftest");
  assert.deepEqual(ops.parseQuvm(st).reset, { active_low: false });
  // selftest -> vip / back to bench restores it
  assert.deepEqual(ops.parseQuvm(ops.setBenchField(st, "kind", "vip")).reset,
    { active_low: false, external: true });
  assert.deepEqual(ops.parseQuvm(ops.setBenchField(st, "kind", "bench")).reset,
    { active_low: false, external: true });
  // an emptied mapping disappears; a reset LIST is never touched
  const plain = ops.setBenchField(ops.setDut(ops.newConfigText("demo"), DUT), "kind", "selftest");
  assert.equal(ops.parseQuvm(plain).reset, undefined);
  const list = ops.addResetDomain(ops.setDut(ops.newConfigText("demo"), DUT), "srst_n");
  assert.deepEqual(ops.parseQuvm(ops.setBenchField(list, "kind", "selftest")).reset,
    ops.parseQuvm(list).reset);
  // the other bench fields do not touch the reset
  assert.equal(ops.parseQuvm(ops.setBenchField(plain, "top_name", "my_top")).reset, undefined);
});

test("resetDriver: who drives the DUT's reset, the generator's way (quick-uvm 1.4.0's _infer_reset_driver)", () => {
  const d = (extra = {}, dut = {}) =>
    ops.resetDriver({ dut: { name: "buf", clock: "clk", reset: "rst_n", ...dut }, agents: [{ name: "cmd", ports: { inputs: [{ name: "din" }] } }], ...extra });
  // unset and nobody else can: the top (since 1.2.0, QuickUVM#119)
  assert.equal(d(), "top");
  assert.equal(d({ reset: { active_low: false } }), "top");
  assert.equal(d({}, { reset: undefined }), "top", "an absent dut.reset is rst_n");
  // written: true / YAML 1.1 truthy -> top; false / falsy -> nobody
  for (const v of [true, "yes", "on", 1]) assert.equal(d({ reset: { external: v } }), "top", String(v));
  for (const v of [false, "no", "off", 0]) assert.equal(d({ reset: { external: v } }), "undriven", String(v));
  // never inferred next to a reset_port, on a subsystem top
  assert.equal(ops.resetDriver({ dut: { name: "b", reset: "rst_n" }, agents: [{ name: "a", reset_port: "arst" }] }), "undriven");
  assert.equal(d({ subenvs: [{ name: "p1" }] }), "undriven");
  assert.equal(d({ subenvs: [{ name: "p1" }], reset: { external: true } }), "top");
  // no reset at all; a list; an agent declaring the port (any side)
  assert.equal(d({}, { reset: "" }), "none");
  assert.equal(d({}, { combinational: true }), "none");
  assert.equal(d({}, { combinational: "yes" }), "none");
  assert.equal(ops.resetDriver({ agents: [] }), "none");
  assert.equal(d({ reset: [{ name: "rst_n" }] }), "list");
  for (const side of ["inputs", "outputs", "inouts"]) {
    assert.equal(
      ops.resetDriver({ dut: { name: "b", reset: "rst_n" }, agents: [{ name: "a" }, { name: "r", ports: { [side]: [{ name: "rst_n" }] } }] }),
      "agent",
      side
    );
  }
  // junk does not throw
  for (const junk of [null, undefined, {}, { dut: 5 }, { dut: { name: "b" }, agents: 5 }, { dut: { name: "b" }, agents: [null, { ports: { inputs: [null, "x"] } }] }, { dut: { name: "b" }, reset: "x" }]) {
    assert.doesNotThrow(() => ops.resetDriver(junk), JSON.stringify(junk));
  }
});

test("setResetDomainField (review): `external: true` is refused where quick-uvm refuses it", () => {
  const comb = ops.setDut(ops.newConfigText("demo"), { ...DUT, clock: null, combinational: true });
  assert.throws(() => ops.setResetDomainField(comb, "rst_n", "external", true), /combinational/);
  // a selftest is no wall: quick-uvm 1.4.0 generates the same bench with the
  // flag as without it (1.1.0 hung it)
  const st = ops.setDut(ops.newConfigText("demo") + "kind: selftest\n", DUT);
  assert.deepEqual(ops.parseQuvm(ops.setResetDomainField(st, "rst_n", "external", true)).reset, { external: true });
  let owned = ops.setDut(ops.newConfigText("demo"), { ...DUT, reset: null });
  owned = ops.createAgent(owned, { name: "a", inputs: [{ name: "rst_n", width: 1 }], outputs: [] });
  owned = ops.setDut(owned, DUT);
  assert.throws(() => ops.setResetDomainField(owned, "rst_n", "external", true), /agent's ports/);
  const rp = ops.setAgentField(
    ops.createAgent(ops.setDut(ops.newConfigText("demo"), { ...DUT, reset: null }), {
      name: "a", inputs: [{ name: "arst", width: 1 }], outputs: [],
    }), "a", "reset_port", "arst");
  assert.throws(() => ops.setResetDomainField(ops.setDut(rp, DUT), "rst_n", "external", true), /reset_port/);
  // turning it OFF is never refused (it is how one gets out of a refused state)
  const on = ops.setDut(ops.newConfigText("demo"), DUT);
  assert.equal(ops.parseQuvm(ops.setResetDomainField(on, "rst_n", "external", false)).reset, undefined);
});

test("clearDutReset (review): dut.reset '' and the dead single mapping; no-op = same text", () => {
  const t = ops.setDut(ops.newConfigText("demo"), { ...DUT, resetActiveLow: false });
  const cleared = ops.clearDutReset(t);
  assert.equal(ops.parseQuvm(cleared).dut.reset, "");
  assert.equal(ops.parseQuvm(cleared).reset, undefined);
  assert.equal(ops.clearDutReset(cleared), cleared, "no-op: byte-identical");
  // the generator's default made explicit: an ABSENT key becomes ''
  const absent = "project: {name: demo}\ndut:   {name: demo, clock: clk}\n";
  assert.equal(ops.parseQuvm(ops.clearDutReset(absent)).dut.reset, "");
  // under a domain list dut.reset must name a domain — refused, not half-applied
  const list = ops.addResetDomain(ops.setDut(ops.newConfigText("demo"), DUT), "srst_n");
  assert.throws(() => ops.clearDutReset(list), /domain list/);
});

test("setDut: a combinational DUT never gets `external` (quick-uvm refuses the pair)", () => {
  // "dut.combinational and `reset: {external: true}` are mutually exclusive"
  const text = ops.setDut(ops.newConfigText("demo"), { ...DUT, clock: null, combinational: true });
  assert.equal(ops.parseQuvm(text).reset, undefined);
  // ... and switching a clocked DUT to combinational takes it away
  const back = ops.setDut(ops.setDut(ops.newConfigText("demo"), DUT),
    { ...DUT, clock: null, reset: null, combinational: true });
  assert.equal(ops.parseQuvm(back).reset, undefined);
});

test("setDut: a hand-written `reset:` LIST is not touched", () => {
  // (the base has no reset port, so no `reset:` mapping is there to collide with)
  const withList = ops.setDut(ops.newConfigText("demo"), { ...DUT, reset: null }) +
    "reset:\n  - {name: rst_n}\n  - {name: wrst_n, clock: wclk}\n";
  const text = ops.setDut(withList, { ...DUT, resetActiveLow: false });
  const cfg = ops.parseQuvm(text);
  assert.ok(Array.isArray(cfg.reset));
  // no `external`, no `active_low` smuggled into the list or next to it
  assert.deepEqual(cfg.reset, [{ name: "rst_n" }, { name: "wrst_n", clock: "wclk" }]);
});

test("setDut combinational: empty reset + combinational true", () => {
  const text = ops.setDut(ops.newConfigText("demo"), {
    ...DUT,
    module: "adder",
    clock: null,
    reset: null,
    combinational: true,
  });
  const cfg = ops.parseQuvm(text);
  assert.equal(cfg.dut.reset, "");
  assert.equal(cfg.dut.combinational, true);
});

test("setDut keeps the comments and the unknown fields", () => {
  const src = [
    "# my important comment",
    "project: {name: x}",
    "analysis:",
    "  coverage: [a]   # to be kept",
    "unknown_field: {k: v}",
    "",
  ].join("\n");
  const text = ops.setDut(src, DUT);
  assert.match(text, /my important comment/);
  assert.match(text, /to be kept/);
  assert.match(text, /unknown_field/);
  assert.equal(ops.parseQuvm(text).dut.name, "soc_top");
});

test("createAgent: the shape from docs/03, flow style on the ports", () => {
  const text = ops.createAgent(ops.newConfigText("demo"), {
    name: "drv",
    inputs: [
      { name: "din", width: 8 },
      { name: "en", width: 1 },
    ],
    outputs: [{ name: "sum", width: 8 }],
  });
  const cfg = ops.parseQuvm(text);
  const a = cfg.agents[0];
  assert.equal(a.interface, "drv_if");
  assert.equal(a.sequence_item, "drv_seq_item");
  assert.deepEqual(a.ports.inputs[0], { name: "din", width: 8 });
  assert.deepEqual(a.ports.inputs[1], { name: "en" }); // width 1 omitted
  assert.deepEqual(a.ports.outputs[0], {
    name: "sum",
    width: 8,
    randomize: false,
  });
  assert.match(text, /\{ name: din, width: 8 \}/); // flow style, one line
});

test("createAgent: duplicate name => error", () => {
  const text = ops.createAgent(ops.newConfigText("demo"), {
    name: "drv",
    inputs: [],
    outputs: [],
  });
  assert.throws(() => ops.createAgent(text, { name: "drv", inputs: [], outputs: [] }),
    /already exists/);
});

test("createAgent: an inout port goes into ports.inouts (schema §1.5)", () => {
  const text = ops.createAgent(ops.newConfigText("demo"), {
    name: "sda",
    inputs: [{ name: "scl_i", width: 1 }],
    outputs: [],
    inouts: [
      { name: "sda", width: 1 },
      { name: "bus", width: 4 },
    ],
  });
  const cfg = ops.parseQuvm(text);
  const a = cfg.agents[0];
  assert.deepEqual(a.ports.inouts[0], { name: "sda" }); // width 1 omitted
  assert.deepEqual(a.ports.inouts[1], { name: "bus", width: 4 });
  // an inout is NOT a read-only observation, so no randomize:false is added
  assert.equal(a.ports.inouts[0].randomize, undefined);
  assert.ok(/inouts:/.test(text), `inouts was not written:\n${text}`);
  assert.ok(/\{ name: bus, width: 4 \}/.test(text), "the inout is not flow style");
});

test("createAgent: without inouts the key is not emitted (byte-identical to the old shape)", () => {
  const spec = { name: "drv", inputs: [{ name: "din", width: 8 }], outputs: [] };
  const withUndef = ops.createAgent(ops.newConfigText("demo"), spec);
  const withEmpty = ops.createAgent(ops.newConfigText("demo"), { ...spec, inouts: [] });
  assert.ok(!/inouts:/.test(withUndef), "inouts must not be emitted without ports");
  assert.equal(withEmpty, withUndef); // [] and undefined produce identical YAML
});

test("ignorePorts: sorted union, no duplicates; unignore cleans the block", () => {
  let text = ops.ignorePorts(ops.newConfigText("demo"), ["scan_en", "dbg"]);
  text = ops.ignorePorts(text, ["dbg", "test_mode"]);
  assert.deepEqual(ops.parseQuvm(text).dut.unverified_ports, [
    "dbg",
    "scan_en",
    "test_mode",
  ]);
  text = ops.unignorePorts(text, ["dbg", "scan_en", "test_mode"]);
  // the key disappears; the `dut` block (mandatory configuration) stays
  assert.equal(ops.parseQuvm(text).dut?.unverified_ports, undefined);
});

test("setAgentPortWidth: an inout port is found too (docs/08 R16: the reset on an inout threw)", () => {
  const text = "agents:\n  - name: cmd\n    ports:\n      inouts:\n        - { name: io, width: 8 }\n";
  const out = ops.setAgentPortWidth(text, "cmd", "io", 1);
  assert.ok(!/width/.test(out), "width 1 is the default: the key goes");
  assert.ok(/width: 4/.test(ops.setAgentPortWidth(out, "cmd", "io", 4)));
});

test("setAgentPortWidth: updates, and knows to omit width=1", () => {
  let text = ops.createAgent(ops.newConfigText("demo"), {
    name: "drv",
    inputs: [{ name: "din", width: 8 }],
    outputs: [],
  });
  text = ops.setAgentPortWidth(text, "drv", "din", 16);
  assert.equal(ops.parseQuvm(text).agents[0].ports.inputs[0].width, 16);
  text = ops.setAgentPortWidth(text, "drv", "din", 1);
  assert.equal(ops.parseQuvm(text).agents[0].ports.inputs[0].width, undefined);
  assert.throws(() => ops.setAgentPortWidth(text, "drv", "no_such_port", 4),
    /does not exist/);
});

test("createSubenvs: flow params only when there are values, comments kept, duplicates refused", () => {
  let text = ops.setDut(ops.newConfigText("soc"), DUT);
  text = ops.createSubenvs(text, [
    { name: "u_add", config: "adder.quickuvm.yaml", params: { W: 8 } },
    { name: "g_ch_0_u_ch", config: "chan.quickuvm.yaml", params: {} },
  ]);
  const cfg = ops.parseQuvm(text);
  assert.equal(cfg.subenvs.length, 2);
  assert.deepEqual(cfg.subenvs[0], {
    name: "u_add",
    config: "adder.quickuvm.yaml",
    params: { W: 8 },
  });
  // empty params is omitted entirely
  assert.deepEqual(cfg.subenvs[1], {
    name: "g_ch_0_u_ch",
    config: "chan.quickuvm.yaml",
  });
  // params on a single line (flow map) and the skeleton comments intact
  assert.ok(/params: \{ ?W: 8 ?\}/.test(text), `params is not flow style:\n${text}`);
  assert.ok(text.includes("# QuickUVM configuration — created by QuickUVM Architect"));
  // composition requires layout: packaged (validated by QuickUVM) — ensured by the mutation
  assert.equal(cfg.layout, "packaged");
  // incremental addition to the existing list
  text = ops.createSubenvs(text, [
    { name: "u_inv", config: "inverter.quickuvm.yaml", params: {} },
  ]);
  assert.equal(ops.parseQuvm(text).subenvs.length, 3);
  // duplicate: refused with a clear message
  assert.throws(
    () => ops.createSubenvs(text, [
      { name: "u_add", config: "x.yaml", params: {} },
    ]),
    /already exists/
  );
});

test("topConfigPaths: the children's scaffolds do not become the active config", () => {
  // the real regression scenario: chan.quickuvm.yaml (createSubenv scaffold)
  // wins alphabetically, but is referenced by demo_top -> the top stays demo_top
  let top = ops.setDut(ops.newConfigText("demo_top"), DUT);
  top = ops.createSubenvs(top, [
    { name: "g_ch_0_u_ch", config: "chan.quickuvm.yaml", params: { W: 16 } },
  ]);
  const chan = ops.setDut(ops.newConfigText("chan"), {
    module: "chan", clock: null, reset: null,
    resetActiveLow: true, combinational: true,
  });
  const tops = ops.topConfigPaths([
    { path: "C:\\ws\\examples\\chan.quickuvm.yaml", text: chan },
    { path: "C:\\ws\\examples\\demo_top.quickuvm.yaml", text: top },
  ]);
  assert.deepEqual(tops, ["C:\\ws\\examples\\demo_top.quickuvm.yaml"]);
  // relative paths with ../ and different case (Windows) resolve to the same file
  const tops2 = ops.topConfigPaths([
    { path: "C:\\ws\\blocks\\Chan.quickuvm.yaml", text: chan },
    {
      path: "C:\\ws\\top\\demo.quickuvm.yaml",
      text: ops.createSubenvs(ops.newConfigText("d"), [
        { name: "u", config: "../blocks/chan.quickuvm.yaml", params: {} },
      ]),
    },
  ]);
  assert.deepEqual(tops2, ["C:\\ws\\top\\demo.quickuvm.yaml"]);
  // without references: all are candidates (the alphabetical choice remains with the host)
  const tops3 = ops.topConfigPaths([
    { path: "a.quickuvm.yaml", text: chan },
    { path: "b.quickuvm.yaml", text: chan },
  ]);
  assert.equal(tops3.length, 2);
});

test("isComposedChild: the composed child is detected (the K2 #2 warning)", () => {
  let top = ops.setDut(ops.newConfigText("demo_top"), DUT);
  top = ops.createSubenvs(top, [
    { name: "g_ch_0_u_ch", config: "chan.quickuvm.yaml", params: { W: 16 } },
  ]);
  const chan = ops.setDut(ops.newConfigText("chan"), {
    module: "chan", clock: null, reset: null,
    resetActiveLow: true, combinational: true,
  });
  const files = [
    { path: "C:\\ws\\examples\\chan.quickuvm.yaml", text: chan },
    { path: "C:\\ws\\examples\\demo_top.quickuvm.yaml", text: top },
  ];
  // the child referenced as subenvs[].config -> composed; the top -> not
  assert.equal(ops.isComposedChild(files, "C:\\ws\\examples\\chan.quickuvm.yaml"), true);
  assert.equal(ops.isComposedChild(files, "C:\\ws\\examples\\demo_top.quickuvm.yaml"), false);
  // normalized comparison (case + separators — fsPath on Windows may
  // differ in case from the path found by findFiles; a raw includes() misses it)
  assert.equal(ops.isComposedChild(files, "c:/WS/Examples/DEMO_TOP.quickuvm.yaml"), false);
  assert.equal(ops.isComposedChild(files, "c:/ws/examples/CHAN.quickuvm.yaml"), true);
  // a single file: there is no one to compose it
  assert.equal(ops.isComposedChild([files[0]], files[0].path), false);
  // a file the scan does not list (`quickuvm.configFile: bench.yaml`): composed only
  // if one of the others names it
  assert.equal(ops.isComposedChild(files, "C:/ws/examples/bench.yaml"), false);
  const own = { path: "C:/ws/t.quickuvm.yaml", text: "subenvs:\n  -\n  - { name: b, config: examples/bench.yaml }\n  - 5\n" };
  assert.equal(ops.isComposedChild([own], "C:/ws/examples/bench.yaml"), true, "the junk entries next to it name nothing");
  for (const text of ["subenvs:\n  -\n", "subenvs: 5\n", "subenvs: { a: 1 }\n", "subenvs:\n"]) {
    assert.deepEqual(ops.topConfigPaths([{ path: "a.yaml", text }, files[0]]), ["a.yaml", files[0].path], text);
  }
});

test("addScoreboard: two-stream OOO, flow map, duplicate name refused", () => {
  let text = ops.setDut(ops.newConfigText("soc"), DUT);
  text = ops.addScoreboard(text, {
    name: "sbd",
    source: "cmd",
    monitor: "rsp",
    match: "out_of_order",
    matchKey: "id",
  });
  const cfg = ops.parseQuvm(text);
  assert.deepEqual(cfg.analysis.scoreboards[0], {
    name: "sbd",
    source: "cmd",
    monitor: "rsp",
    match: "out_of_order",
    match_key: "id",
  });
  assert.ok(/- \{ ?name: sbd/.test(text), `the scoreboard is not flow style:\n${text}`);
  // single-stream: monitor/match omitted
  text = ops.addScoreboard(text, { name: "sb2", source: "cmd", match: "in_order" });
  assert.deepEqual(ops.parseQuvm(text).analysis.scoreboards[1], {
    name: "sb2",
    source: "cmd",
  });
  assert.throws(
    () => ops.addScoreboard(text, { name: "sbd", source: "x" }),
    /already exists/
  );
});

test("addCoverage: idempotent, keeps the scoreboards", () => {
  let text = ops.addScoreboard(ops.setDut(ops.newConfigText("s"), DUT), {
    name: "sbd",
    source: "cmd",
  });
  text = ops.addCoverage(text, "cmd");
  text = ops.addCoverage(text, "cmd"); // idempotent
  text = ops.addCoverage(text, "rsp");
  const cfg = ops.parseQuvm(text);
  assert.deepEqual(cfg.analysis.coverage, ["cmd", "rsp"]);
  assert.equal(cfg.analysis.scoreboards.length, 1);
});

test("addVirtualSequence: mode parallel, flow steps, sequential omits mode", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.addVirtualSequence(text, {
    name: "smoke",
    mode: "parallel",
    steps: [
      { agent: "cmd", sequence: "cmd_seq" },
      { agent: "rsp", sequence: "rsp_seq" },
    ],
  });
  const v = ops.parseQuvm(text).virtual_sequences[0];
  assert.equal(v.name, "smoke");
  assert.equal(v.mode, "parallel");
  assert.deepEqual(v.body, [
    { agent: "cmd", sequence: "cmd_seq" },
    { agent: "rsp", sequence: "rsp_seq" },
  ]);
  assert.ok(/- \{ ?agent: cmd/.test(text), `the steps are not flow style:\n${text}`);
  // sequential: mode omitted (byte-identical with the default)
  text = ops.addVirtualSequence(text, {
    name: "seq2",
    mode: "sequential",
    steps: [{ agent: "cmd", sequence: "cmd_seq" }],
  });
  assert.equal(ops.parseQuvm(text).virtual_sequences[1].mode, undefined);
  assert.throws(
    () => ops.addVirtualSequence(text, { name: "smoke", mode: "sequential", steps: [] }),
    /already exists/
  );
});

test("round-trip: the generated YAML goes through parseQuvm semantically unaltered", () => {
  let text = ops.newConfigText("demo");
  text = ops.setDut(text, DUT);
  text = ops.createAgent(text, {
    name: "bus",
    inputs: [{ name: "addr", width: 6 }],
    outputs: [{ name: "rdata", width: 8 }],
  });
  text = ops.ignorePorts(text, ["scan_en"]);
  const again = ops.parseQuvm(text);
  assert.equal(again.dut.name, "soc_top");
  assert.equal(again.agents.length, 1);
  assert.deepEqual(again.dut.unverified_ports, ["scan_en"]);
});

test("removeScoreboard: deletes by name, KEEPS the empty analysis block, idempotent", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.addScoreboard(text, { name: "sbd", source: "cmd" });
  text = ops.addScoreboard(text, { name: "sb2", source: "rsp" });
  text = ops.removeScoreboard(text, "sbd");
  assert.deepEqual(
    ops.parseQuvm(text).analysis.scoreboards.map((s) => s.name),
    ["sb2"]
  );
  // delete the last one too -> the list disappears, BUT the `analysis` block stays (empty):
  // without the `analysis` key, QuickUVM falls into DEFAULT mode and revives a
  // scoreboard + auto-wired coverage (proven in test:e2e — see keepAnalysis)
  text = ops.removeScoreboard(text, "sb2");
  assert.deepEqual(ops.parseQuvm(text).analysis, {});
  assert.ok(!/scoreboards:/.test(text), `the empty list was not cleaned up:\n${text}`);
  assert.ok(/analysis:/.test(text), `the analysis block was deleted:\n${text}`);
  // idempotent: nonexistent name -> unchanged text (apply becomes a no-op)
  const fix = ops.setDut(ops.newConfigText("s"), DUT);
  assert.equal(ops.removeScoreboard(fix, "nope"), fix);
});

test("removeCoverage: deletes one agent, keeps the rest and the empty analysis block", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.addCoverage(text, "cmd");
  text = ops.addCoverage(text, "rsp");
  text = ops.removeCoverage(text, "cmd");
  assert.deepEqual(ops.parseQuvm(text).analysis.coverage, ["rsp"]);
  text = ops.removeCoverage(text, "rsp");
  // the `analysis` block stays empty (otherwise QuickUVM revives the defaults)
  assert.deepEqual(ops.parseQuvm(text).analysis, {});
  assert.ok(/analysis:/.test(text), `the analysis block was deleted:\n${text}`);
});

test("removeVirtualSequence: deletes by name, cleans up the empty key", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.addVirtualSequence(text, {
    name: "smoke", mode: "sequential", steps: [{ agent: "cmd", sequence: "cmd_seq" }],
  });
  text = ops.addVirtualSequence(text, {
    name: "stress", mode: "sequential", steps: [{ agent: "rsp", sequence: "rsp_seq" }],
  });
  text = ops.removeVirtualSequence(text, "smoke");
  assert.deepEqual(
    ops.parseQuvm(text).virtual_sequences.map((v) => v.name),
    ["stress"]
  );
  text = ops.removeVirtualSequence(text, "stress");
  assert.equal(ops.parseQuvm(text).virtual_sequences, undefined);
});

test("removeAgent: cascade over coverage, scoreboards (source+monitor) and vseq", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, { name: "cmd", inputs: [{ name: "din", width: 8 }], outputs: [] });
  text = ops.createAgent(text, { name: "rsp", inputs: [], outputs: [{ name: "dout", width: 8 }] });
  text = ops.addCoverage(text, "cmd");
  text = ops.addCoverage(text, "rsp");
  text = ops.addScoreboard(text, { name: "sbd", source: "cmd", monitor: "rsp" });
  text = ops.addScoreboard(text, { name: "sb3", source: "rsp", monitor: "cmd" });
  text = ops.addScoreboard(text, { name: "sb2", source: "rsp" });
  text = ops.addVirtualSequence(text, {
    name: "smoke", mode: "parallel",
    steps: [{ agent: "cmd", sequence: "cmd_seq" }, { agent: "rsp", sequence: "rsp_seq" }],
  });
  text = ops.addVirtualSequence(text, {
    name: "only_cmd", mode: "sequential", steps: [{ agent: "cmd", sequence: "cmd_seq" }],
  });
  text = ops.removeAgent(text, "cmd");
  const cfg = ops.parseQuvm(text);
  assert.deepEqual(cfg.agents.map((a) => a.name), ["rsp"]);
  assert.deepEqual(cfg.analysis.coverage, ["rsp"]);
  // sbd (source=cmd) and sb3 (monitor=cmd) disappear; sb2 (source=rsp) stays
  assert.deepEqual(cfg.analysis.scoreboards.map((s) => s.name), ["sb2"]);
  // only_cmd (only cmd) disappears; smoke stays without the cmd step
  assert.deepEqual(cfg.virtual_sequences.map((v) => v.name), ["smoke"]);
  assert.deepEqual(cfg.virtual_sequences[0].body, [{ agent: "rsp", sequence: "rsp_seq" }]);
});

test("addVipAgent / setSubenvNamespace: consumption by reference + H1 prefixing", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.addVipAgent(text, "io", "../vip/gen/f2_iovip.qvip");
  // an entry by REFERENCE carries ONLY name + from_vip (the rest comes from the manifest)
  assert.deepEqual(ops.parseQuvm(text).agents[0], {
    name: "io", from_vip: "../vip/gen/f2_iovip.qvip",
  });
  assert.ok(/\{ name: io, from_vip: /.test(text), `the entry is not flow style:\n${text}`);
  // consumption by reference requires `layout: packaged` (the VIP IS an external package) —
  // the op sets it, like `createSubenvs`, instead of failing only at generation
  assert.equal(ops.parseQuvm(text).layout, "packaged");
  assert.throws(() => ops.addVipAgent(text, "io", "x.qvip"), /already exists/);
  // it coexists with the normally declared agents
  text = ops.createAgent(text, { name: "cmd", inputs: [{ name: "din", width: 8 }], outputs: [] });
  assert.deepEqual(ops.parseQuvm(text).agents.map((a) => a.name), ["io", "cmd"]);

  // namespace: absent = auto (prefixes only when the same config is composed >=2 times)
  let top = ops.setDut(ops.newConfigText("sys"), { ...DUT, combinational: true });
  top = ops.createSubenvs(top, [
    { name: "u_a", config: "blk.quickuvm.yaml", params: {} },
    { name: "u_b", config: "blk.quickuvm.yaml", params: {} },
  ]);
  assert.equal("namespace" in ops.parseQuvm(top).subenvs[0], false, "auto = the key is absent");
  top = ops.setSubenvNamespace(top, "u_a", true);
  assert.equal(ops.parseQuvm(top).subenvs[0].namespace, true);
  top = ops.setSubenvNamespace(top, "u_a", "blkA");
  assert.equal(ops.parseQuvm(top).subenvs[0].namespace, "blkA");
  top = ops.setSubenvNamespace(top, "u_a", false);
  assert.equal(ops.parseQuvm(top).subenvs[0].namespace, false);
  top = ops.setSubenvNamespace(top, "u_a", undefined); // back to auto
  assert.equal("namespace" in ops.parseQuvm(top).subenvs[0], false);
  assert.throws(() => ops.setSubenvNamespace(top, "nope", true), /does not exist/);
});

test("setAgentPortField: open_drain pulls the pullup along and does not let it be removed", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, {
    name: "i2c", inputs: [], outputs: [], inouts: [{ name: "sda", width: 1 }, { name: "bus", width: 4 }],
  });
  // open_drain: true turns the pullup on TOO — an open-drain line without a pullup floats
  // to X when everyone releases it (the QuickUVM validator: "not a style preference")
  text = ops.setAgentPortField(text, "i2c", "sda", "open_drain", true);
  let p = ops.parseQuvm(text).agents[0].ports.inouts[0];
  assert.equal(p.open_drain, true);
  assert.equal(p.pullup, true, "the pullup must come with open_drain");
  // removing the pullup from an open-drain port is REFUSED
  assert.throws(() => ops.setAgentPortField(text, "i2c", "sda", "pullup", false), /floats to X/);
  // open_drain on 1 bit only
  assert.throws(
    () => ops.setAgentPortField(text, "i2c", "bus", "open_drain", true),
    /1-bit only/
  );
  // turning open_drain off takes the pullup too
  text = ops.setAgentPortField(text, "i2c", "sda", "open_drain", false);
  p = ops.parseQuvm(text).agents[0].ports.inouts[0];
  assert.equal("open_drain" in p, false);
  assert.equal("pullup" in p, false);
  assert.throws(() => ops.setAgentPortField(text, "i2c", "nope", "pullup", true), /does not exist/);
});

test("setAgentPortField: enum/type are EXCLUSIVE; randomize/constraint", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, {
    name: "cmd", inputs: [{ name: "op", width: 2 }], outputs: [{ name: "dout", width: 8 }],
  });
  text = ops.setAgentPortField(text, "cmd", "op", "enum", { IDLE: 0, BUSY: 1 });
  assert.deepEqual(ops.parseQuvm(text).agents[0].ports.inputs[0].enum, { IDLE: 0, BUSY: 1 });
  assert.ok(/enum: \{ IDLE: 0, BUSY: 1 \}/.test(text), `the enum is not flow style:\n${text}`);
  // setting `type` removes `enum` (exclusive specifiers)
  text = ops.setAgentPortField(text, "cmd", "op", "type", "pkg::op_e");
  let p = ops.parseQuvm(text).agents[0].ports.inputs[0];
  assert.equal(p.type, "pkg::op_e");
  assert.equal("enum" in p, false, "enum should have been removed by type");
  text = ops.setAgentPortField(text, "cmd", "op", "type", "");
  assert.equal("type" in ops.parseQuvm(text).agents[0].ports.inputs[0], false);

  // a hand-written `packed_dims` is not lost silently: setting enum is REFUSED
  const hand = text.replace(/\{ name: op, width: 2 \}/, "{ name: op, width: 2, packed_dims: [2, 4] }");
  assert.notEqual(hand, text, "the packed_dims fixture was not applied");
  assert.throws(() => ops.setAgentPortField(hand, "cmd", "op", "enum", { A: 0 }), /exclusive/);

  // randomize: true is the default -> the key disappears; constraint is written verbatim
  text = ops.setAgentPortField(text, "cmd", "op", "randomize", false);
  assert.equal(ops.parseQuvm(text).agents[0].ports.inputs[0].randomize, false);
  text = ops.setAgentPortField(text, "cmd", "op", "randomize", true);
  assert.equal("randomize" in ops.parseQuvm(text).agents[0].ports.inputs[0], false);
  text = ops.setAgentPortField(text, "cmd", "op", "constraint", "op inside {[0:2]}");
  assert.equal(ops.parseQuvm(text).agents[0].ports.inputs[0].constraint, "op inside {[0:2]}");
});

test("setAgentPortField: a constraint is written without its closing semicolon", () => {
  // quick-uvm adds the `;` itself, so the file has one form. (Up to 1.5.0 a typed
  // one was rendered `op != 0;;`, which does not compile — QuickUVM#131.)
  const base = ops.createAgent(ops.setDut(ops.newConfigText("s"), DUT), {
    name: "cmd",
    inputs: [{ name: "op", width: 2 }],
    outputs: [],
  });
  const constraintOf = (t) => ops.parseQuvm(t).agents[0].ports.inputs[0].constraint;
  const plain = ops.setAgentPortField(base, "cmd", "op", "constraint", "op != 0");
  assert.equal(constraintOf(plain), "op != 0");
  for (const typed of ["op != 0;", "op != 0 ;", "  op != 0;;  ", "op != 0; ;"]) {
    assert.equal(
      ops.setAgentPortField(base, "cmd", "op", "constraint", typed),
      plain,
      `${JSON.stringify(typed)} must write what "op != 0" writes`
    );
  }
  // only the END is stripped: a semicolon between two expressions is the user's
  assert.equal(
    constraintOf(ops.setAgentPortField(base, "cmd", "op", "constraint", "op != 0; op != 3;")),
    "op != 0; op != 3"
  );
  // the same rule typed again, with or without the semicolon, is no edit: the
  // ORIGINAL text comes back, hand formatting included
  const hand = plain.replace("constraint: op != 0", "constraint:   'op != 0'");
  assert.notEqual(hand, plain, "the hand-formatted fixture was not applied");
  assert.equal(constraintOf(hand), "op != 0");
  assert.equal(ops.setAgentPortField(hand, "cmd", "op", "constraint", "op != 0;"), hand);
  assert.equal(ops.setAgentPortField(hand, "cmd", "op", "constraint", "op != 0"), hand);
  // a semicolon alone is nothing: it removes the key, and on a port without one it is no edit
  assert.equal("constraint" in ops.parseQuvm(ops.setAgentPortField(plain, "cmd", "op", "constraint", ";")).agents[0].ports.inputs[0], false);
  assert.equal(ops.setAgentPortField(base, "cmd", "op", "constraint", " ; "), base);
  assert.equal(ops.setAgentPortField(base, "cmd", "op", "constraint", undefined), base);
  // a `;` the generator's would NOT double stays: before a closing `//` comment the
  // generator's own lands inside the comment (review: the first cut stripped by the
  // last character and moved the statement's only semicolon into a comment)
  assert.equal(constraintOf(ops.setAgentPortField(base, "cmd", "op", "constraint", "op != 0; // not idle")), "op != 0; // not idle");
  assert.equal(constraintOf(ops.setAgentPortField(base, "cmd", "op", "constraint", "op != 0; /* why */")), "op != 0 /* why */");
  // ... and a `;` INSIDE the comment is the comment's
  assert.equal(constraintOf(ops.setAgentPortField(base, "cmd", "op", "constraint", "op != 0 // was: op != 3;")), "op != 0 // was: op != 3;");
  assert.equal(constraintOf(ops.setAgentPortField(base, "cmd", "op", "constraint", 'op != ";" ;')), 'op != ";"');
  // a constraint SET ends itself: its `;` would be an empty statement, and goes
  for (const set of ["if (op == 1) { op != 2; }", "op == 1 -> { op != 2; }", "foreach (op[i]) { op[i] != 0; }"]) {
    assert.equal(constraintOf(ops.setAgentPortField(base, "cmd", "op", "constraint", `${set};`)), set);
  }
  // ... but a bare concatenation in that place reads as a set to the generator,
  // which adds no `;`: the user's is the only one there is (review, D31)
  for (const bare of ["en -> {b, c};", "if (en) {b, c};", "if (en) { b == 1; } else {b, c};"]) {
    assert.equal(constraintOf(ops.setAgentPortField(base, "cmd", "op", "constraint", bare)), bare);
    assert.equal(constraintOf(ops.setAgentPortField(base, "cmd", "op", "constraint", `${bare};`)), bare, "one is enough");
  }
  // a `}` that closes an expression gets the generator's `;` like any other
  for (const expr of ["op inside {0, 1}", "op dist {0 := 1, 1 := 2}", "unique {b, c}", "a <-> {b, c}"]) {
    assert.equal(constraintOf(ops.setAgentPortField(base, "cmd", "op", "constraint", `${expr};`)), expr);
  }
  // a body the generator's YAML 1.1 loader would read as a boolean is written quoted
  const bool = ops.setAgentPortField(base, "cmd", "op", "constraint", "on;");
  assert.match(bool, /constraint: "on"/);
  assert.equal(constraintOf(bool), "on");
  // a constraint the file already holds WITH a semicolon loses it when it is retyped
  const old = plain.replace("constraint: op != 0", "constraint: op != 0;");
  assert.equal(constraintOf(old), "op != 0;");
  assert.equal(constraintOf(ops.setAgentPortField(old, "cmd", "op", "constraint", "op != 0;")), "op != 0");
});

test("testItemsNote: each test's own count — the row says something only where it means another thing", () => {
  // since quick-uvm 1.7.0 (D32; every supported quick-uvm) each test puts its `num_items` in the
  // config DB and the default sequences read it (QuickUVM#132; test:e2e asks the
  // generator): there is nothing to add to an ordinary Items row any more
  const agent = (extra = {}) => ({ name: "a", interface: "a_if", ports: { inputs: [{ name: "x" }], outputs: [] }, ...extra });
  const note = (cfg, i) => ops.testItemsNote(cfg, i);
  const two = { agents: [agent()], tests: [{ name: "t1", num_items: 500 }, { name: "t2", num_items: 3 }] };
  assert.equal(note(two, 0), null);
  assert.equal(note(two, 1), null);
  assert.equal(note({ agents: [agent()], tests: [{ name: "t1" }, { name: "t2" }] }, 1), null);
  assert.equal(note({ agents: [agent()], tests: [{ name: "t1", num_items: 5 }] }, 0), null);
  // ...through a virtual sequence too, and with two agents
  assert.equal(note({ agents: [agent(), agent({ name: "b" })], tests: [{ name: "t1" }, { name: "t2", num_items: 9, vseq: "v" }] }, 1), null);
  // a test that runs a library sequence sets no count: its own is read nowhere —
  // first test or not, whatever the library entry is (a nested one included)
  const lib = (extra = {}) => ({
    agents: [agent({ sequences: [{ name: "burst", count: 5 }, { name: "box", kind: "nested", steps: ["burst"] }] })],
    tests: [{ name: "t1", sequence: { agent: "a", name: "burst" }, num_items: 7, ...extra }, { name: "t2", num_items: 3 }],
  });
  assert.equal(note(lib(), 0).kind, "library");
  assert.equal(note(lib(), 0).text, "quick-uvm refuses a count here — this test runs a library sequence (the Sequence row), not the default one. Clear it");
  assert.equal(note(lib({ sequence: { agent: "a", name: "box" } }), 0).kind, "library");
  assert.equal(note(lib({ sequence: { agent: "a", name: "burst", count: 2 } }), 0).kind, "library");
  assert.equal(note(lib(), 1), null, "the other test sends its own count");
  // ...and before a value is typed (the key is absent or null), as a warning
  for (const num_items of [undefined, null]) {
    assert.equal(note(lib({ num_items }), 0).text,
      "not used — this test runs a library sequence (the Sequence row), not the default one");
  }
  // the default written out is let through (quick-uvm 1.9.0)
  assert.equal(note(lib({ num_items: 100 }), 0).text, "not used — this test runs a library sequence (the Sequence row), not the default one. Clear it");
  // a test whose declared virtual sequence starts plain library sequences only:
  // no default sequence runs in it, so its count is read nowhere either
  const vlib = (body, extra = {}) => ({
    agents: [
      agent({ sequences: [{ name: "burst", count: 5 }, { name: "box", kind: "nested", steps: ["burst"] }] }),
      agent({ name: "b", sequences: [{ name: "pair", count: 2 }] }),
    ],
    virtual_sequences: [{ name: "v", mode: "parallel", body }],
    tests: [{ name: "t1" }, { name: "t2", vseq: "v", num_items: 4, ...extra }],
  });
  const plain = [{ agent: "a", sequence: "burst" }, { agent: "b", sequence: "pair" }];
  assert.equal(note(vlib(plain), 1).text,
    "quick-uvm refuses a count here — this test's virtual sequence (the Vseq row) runs library sequences only, not the default ones. Clear it");
  assert.match(note(vlib(plain, { num_items: undefined }), 1).text, /^not used — .*runs library sequences only, not the default ones$/);
  // a nested one is a library sequence too (refused by 1.9.0 as well)
  assert.equal(note(vlib([{ agent: "a", sequence: "box" }]), 1).kind, "library");
  assert.equal(note(vlib(plain), 0), null, "a test without the vseq");
  // not certain, so nothing said: a default sequence among the steps, a name the library does not have, an agent that does not exist, a
  // malformed step, an empty body, a vseq that is not declared or declared twice
  for (const body of [
    [...plain, { agent: "a", sequence: "a_seq" }],
    [{ agent: "a", sequence: "nope" }],
    [{ agent: "zz", sequence: "burst" }],
    [{ agent: "a" }],
    [null],
    [],
    5,
  ]) {
    assert.equal(note(vlib(body), 1), null, JSON.stringify(body));
  }
  assert.equal(note(vlib(plain, { vseq: "other" }), 1), null);
  // a step without an agent does not match an agent without a name (review)
  assert.equal(note({ ...vlib([{ sequence: "burst" }]), agents: [{ sequences: [{ name: "burst" }] }] }, 1), null);
  // next to a replicated or multi-instance agent the test forks every instance's
  // DEFAULT sequence whatever its vseq says: its count is what it sends (review
  // of D32, generated on 1.7.0)
  for (const extra of [{ replicas: 2 }, { replicas: "2" }, { instances: [{ name: "i0" }, { name: "i1" }] }]) {
    const cfg = vlib(plain);
    cfg.agents[0] = { ...cfg.agents[0], ...extra };
    assert.equal(note(cfg, 1), null, JSON.stringify(extra));
  }
  // ...and on a second agent too; `replicas: 1` changes nothing
  const rep2 = vlib(plain);
  rep2.agents[1] = { ...rep2.agents[1], replicas: 3 };
  assert.equal(note(rep2, 1), null);
  const one = vlib(plain);
  one.agents[0] = { ...one.agents[0], replicas: 1 };
  assert.equal(note(one, 1).kind, "library");
  const twice = vlib(plain);
  twice.virtual_sequences.push({ name: "v", body: [{ agent: "a", sequence: "a_seq" }] });
  assert.equal(note(twice, 1), null, "declared twice");
  assert.equal(note({ ...vlib(plain), virtual_sequences: 5 }, 1), null);
  // a selector that is not a mapping is not a library sequence (junk, half-typed)
  for (const sequence of ["burst", 5, null, true, [], {}]) {
    assert.equal(note(lib({ sequence }), 0), null, JSON.stringify(sequence));
  }
  // a responder-only bench: each test's own length, in clock periods — on every test
  const resp = { agents: [agent({ mode: "responder" })], tests: [{ name: "t1" }, { name: "t2", num_items: 3 }] };
  assert.deepEqual([note(resp, 0).kind, note(resp, 1).kind], ["clocks", "clocks"]);
  // "clock periods", not "clock edges": with a DUT-driven clock the generator
  // waits wall-clock time (`#(N * period)`), and counts no edge (review)
  assert.match(note(resp, 0).text, /in clock periods$/);
  // the generator's reading of the flags: `active: 0` / "0" is a passive agent (so the
  // responder beside it makes the bench responder-only), `proactive: 1` a hybrid
  for (const off of [0, "0", "off", "f", "no"]) {
    const cfg = { agents: [agent({ active: off }), agent({ name: "r", mode: "responder" })], tests: two.tests };
    assert.equal(note(cfg, 1).kind, "clocks", `active: ${JSON.stringify(off)}`);
  }
  for (const on of [1, "1", "t", "on"]) {
    const cfg = { agents: [agent({ mode: "responder", proactive: on })], tests: two.tests };
    assert.equal(note(cfg, 1), null, `proactive: ${JSON.stringify(on)}`);
  }
  // … so does a bench whose agents are all passive, since 1.9.0 (a VIP has no tests)
  const passive = { agents: [agent({ active: false }), agent({ name: "b", active: "no" })], tests: two.tests };
  assert.deepEqual([note(passive, 0), note(passive, 1)].map((n) => [n.kind, /^every agent is passive.*in clock periods$/.test(n.text)]), [["clocks", true], ["clocks", true]]);
  assert.equal(note({ ...passive, kind: "vip" }, 1), null);
  // … but not a proactive responder, or a responder next to a stimulus agent
  for (const agents of [
    [agent({ mode: "responder", proactive: true })],
    [agent({ mode: "responder", proactive: "yes" })],
    [agent({ mode: "responder" }), agent({ name: "b" })],
    [agent({ replicas: 2 })],
  ]) {
    assert.equal(note({ agents, tests: two.tests }, 1), null, JSON.stringify(agents));
  }
  // not judged: a VIP agent (its mode is in the manifest), a composition, no agents; junk
  for (const cfg of [
    { agents: [{ name: "v", from_vip: "x.yaml" }], tests: two.tests },
    { agents: [agent()], subenvs: [{ name: "s" }], tests: resp.tests },
    // a YAML merge key is not resolved by this parser: a `mode` or a count taken
    // through one is invisible here, so nothing is said (review, generated)
    { agents: [agent({ mode: "responder" }), { "<<": { mode: "responder" }, name: "s" }], tests: two.tests },
    { agents: [agent({ mode: "responder" })], tests: [{ "<<": { num_items: 9 }, name: "t1" }, { name: "t2", num_items: 3 }] },
    { tests: two.tests },
    { agents: 5, tests: two.tests },
    { agents: [null], tests: two.tests },
    { agents: [agent()], tests: 5 },
    { agents: [agent()], tests: [null, null] },
    {},
  ]) {
    assert.equal(note(cfg, 1), null, JSON.stringify(cfg));
  }
});

test("setAgentPortField: an enum that would share a value name inside one package is refused", () => {
  // quick-uvm refuses the configuration since 1.6.0 (QuickUVM#130; up to 1.5.0 the
  // package did not compile); flat = the whole bench, packaged = each agent
  let base = ops.setDut(ops.newConfigText("s"), DUT);
  base = ops.createAgent(base, { name: "a", inputs: [{ name: "a_op", width: 2 }, { name: "a_mode", width: 2 }], outputs: [] });
  base = ops.createAgent(base, { name: "b", inputs: [{ name: "b_op", width: 2 }], outputs: [] });
  const first = ops.setAgentPortField(base, "a", "a_op", "enum", { IDLE: 0, GO: 1 });
  // another agent of a flat bench, and another port of the same agent
  assert.throws(() => ops.setAgentPortField(first, "b", "b_op", "enum", { IDLE: 0, RUN: 1 }),
    /enum value "IDLE" is already a value of port "a_op" of agent "a".*for example B_IDLE/s);
  assert.throws(() => ops.setAgentPortField(first, "a", "a_mode", "enum", { FAST: 0, GO: 1 }), /enum value "GO"/);
  // the EARLIER port given a name a later one has is refused too
  const later = ops.setAgentPortField(base, "b", "b_op", "enum", { IDLE: 0, RUN: 1 });
  assert.throws(() => ops.setAgentPortField(later, "a", "a_op", "enum", { IDLE: 0 }), /already a value of port "b_op" of agent "b"/);
  // distinct names are written; so is the same enum typed again (no new clash)
  const ok = ops.setAgentPortField(first, "b", "b_op", "enum", { B_IDLE: 0, B_GO: 1 });
  assert.deepEqual(ops.parseQuvm(ok).agents[1].ports.inputs[0].enum, { B_IDLE: 0, B_GO: 1 });
  assert.doesNotThrow(() => ops.setAgentPortField(ok, "a", "a_op", "enum", { IDLE: 0, GO: 1 }));
  // a packaged bench: each agent has its own package — the same names are legal
  // across agents, and still refused inside one
  const packaged = first.replace(/^dut:/m, "layout: packaged\ndut:");
  assert.notEqual(packaged, first);
  assert.doesNotThrow(() => ops.setAgentPortField(packaged, "b", "b_op", "enum", { IDLE: 0, GO: 1 }));
  assert.throws(() => ops.setAgentPortField(packaged, "a", "a_mode", "enum", { GO: 0 }), /enum value "GO"/);
  // a clash the file ALREADY has is repaired one name at a time: an edit that
  // leaves an old shared name is not refused for it, a new one still is
  const clash = first.replace("{ name: b_op, width: 2 }", "{ name: b_op, width: 2, enum: { IDLE: 0, GO: 1 } }");
  assert.notEqual(clash, first, "the hand-written clash was not applied");
  const half = ops.setAgentPortField(clash, "b", "b_op", "enum", { B_IDLE: 0, GO: 1 });
  assert.deepEqual(ops.parseQuvm(half).agents[1].ports.inputs[0].enum, { B_IDLE: 0, GO: 1 });
  assert.throws(() => ops.setAgentPortField(half, "a", "a_mode", "enum", { B_IDLE: 0 }), /enum value "B_IDLE"/);
  // A BLOCK A PARENT COMPOSES (`composedChild`, the host's knowledge): through the
  // parent each agent has its own package, so the names of two AGENTS do not meet
  // — written; inside one agent they still do (review, generated)
  assert.doesNotThrow(() => ops.setAgentPortField(first, "b", "b_op", "enum", { IDLE: 0, RUN: 1 }, { composedChild: true }));
  assert.throws(() => ops.setAgentPortField(first, "a", "a_mode", "enum", { GO: 0 }, { composedChild: true }), /enum value "GO"/);
  // labels that are YAML 1.1 booleans are written QUOTED: bare, `ON` is a boolean
  // key to the generator's loader, which refuses the file (review, generated)
  const onOff = ops.setAgentPortField(base, "a", "a_op", "enum", { OFF: 0, ON: 1, IDLE: 2, Yes: 3 });
  assert.match(onOff, /enum: \{ "OFF": 0, "ON": 1, IDLE: 2, "Yes": 3 \}/);
  assert.deepEqual(ops.parseQuvm(onOff).agents[0].ports.inputs[0].enum, { OFF: 0, ON: 1, IDLE: 2, Yes: 3 });
  // removing an enum is never refused
  assert.equal("enum" in ops.parseQuvm(ops.setAgentPortField(clash, "b", "b_op", "enum", {})).agents[1].ports.inputs[0], false);
});

// ---- a bench with two agents, `a` and `b`
const TWO_AGENTS = (() => {
  const dut = { module: "cbox", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false };
  let t = ops.setDut(ops.newConfigText("cbox"), dut);
  t = ops.createAgent(t, { name: "a", inputs: [{ name: "ax", width: 4 }], outputs: [{ name: "ay", width: 4 }] });
  return ops.createAgent(t, { name: "b", inputs: [{ name: "bx", width: 12 }], outputs: [{ name: "by", width: 12 }] });
})();
// ---- two agents that name one interface / one sequence item (QuickUVM#138)
/** agents from `name: interface / item` triples, ports distinct per agent */
const agentsOf3 = (...rows) =>
  "dut: { name: cbox, clock: clk, reset: rst_n }\nagents:\n" +
  rows
    .map(([name, iface, item, extra = ""]) =>
      `  - name: ${name}\n    interface: ${iface}\n    sequence_item: ${item}\n    ports: { inputs: [ { name: ${name}x } ] }\n${extra}`)
    .join("");
const SHARED = [
  "dut: { name: cbox, clock: clk, reset: rst_n }",
  "agents:",
  "  - name: a",
  "    interface: bus_if   # the bus",
  "    sequence_item: bus_item",
  "    ports: { inputs: [ { name: ax } ] }",
  "  - name: b",
  "    interface: bus_if",
  "    sequence_item: bus_item",
  "    ports: { inputs: [ { name: bx } ] }",
  "",
].join("\n");
const shared = (text) => ops.sharedAgentNames(ops.parseQuvm(text));
const sharedKeys = (text) => shared(text).map((s) => `${s.agent}.${s.field}=${s.name}~${s.otherAgent}`);

test("sharedAgentNames: the later agent, per name, against the first that has it", () => {
  assert.deepEqual(shared(SHARED), [
    { agent: "b", agentIndex: 1, field: "interface", name: "bus_if", otherAgent: "a", otherName: "bus_if", caseOnly: false },
    { agent: "b", agentIndex: 1, field: "sequence_item", name: "bus_item", otherAgent: "a", otherName: "bus_item", caseOnly: false },
  ]);
  // one name shared, the other not
  assert.deepEqual(sharedKeys(agentsOf3(["a", "bus_if", "a_item"], ["b", "bus_if", "b_item"])), ["b.interface=bus_if~a"]);
  // three agents: each later one against the FIRST
  assert.deepEqual(shared(agentsOf3(["a", "bus_if", "a_item"], ["b", "bus_if", "b_item"], ["c", "bus_if", "c_item"]))
    .map((s) => [s.agent, s.agentIndex, s.otherAgent]), [["b", 1, "a"], ["c", 2, "a"]]);
  // what the gestures write never shares
  assert.deepEqual(shared(TWO_AGENTS), []);
});

test("sharedAgentNames: read per kind — a class and an interface of one name are two files", () => {
  // a's ITEM named like b's INTERFACE, and b's interface named like a's item: compiled, not reported
  assert.deepEqual(shared(agentsOf3(["a", "a_if", "b_if"], ["b", "b_if", "b_item"])), []);
  assert.deepEqual(shared(agentsOf3(["a", "a_if", "a_item"], ["b", "a_item", "b_item"])), []);
  // an agent whose interface is its OWN item's name
  assert.deepEqual(shared(agentsOf3(["a", "x", "x"], ["b", "b_if", "b_item"])), []);
});

test("sharedAgentNames: silent where the generator refuses the file, or the file cannot tell", () => {
  // agents of ONE name ("Agent names must be unique"): nothing at all, whatever else they share
  assert.deepEqual(shared(agentsOf3(["a", "x_if", "a_item"], ["a", "x_if", "b_item"])), []);
  assert.deepEqual(shared(agentsOf3(["y", "bar_if", "y_item"], ["x", "foo_if", "x_item"], ["y", "foo_if", "z_item"])), []);
  // a replicated or multi-instance agent beside another agent
  assert.deepEqual(shared(agentsOf3(["a", "bus_if", "a_item", "    replicas: 2\n"], ["b", "bus_if", "b_item"])), []);
  assert.deepEqual(shared(agentsOf3(["a", "bus_if", "a_item"], ["b", "bus_if", "b_item", "    instances: [ { name: b0 } ]\n"])), []);
  assert.deepEqual(sharedKeys(agentsOf3(["a", "bus_if", "a_item", "    replicas: 1\n"], ["b", "bus_if", "b_item"])), ["b.interface=bus_if~a"]);
  // a name YAML 1.1 reads as a boolean is not a string to the generator
  assert.deepEqual(shared(agentsOf3(["a", "on", "yes"], ["b", "on", "yes"])), []);
  // empty names, a nameless agent
  assert.deepEqual(shared(agentsOf3(["a", '""', '""'], ["b", '""', '""'])), []);
  assert.deepEqual(shared(agentsOf3(['""', "bus_if", "bus_item"], ["b", "bus_if", "bus_item"])), []);
  // a VIP reference has no names of its own here (one that carries any is a
  // file the generator refuses: a reference entry carries only name + from_vip)
  assert.deepEqual(shared("agents:\n  - { name: a, interface: x_if, sequence_item: x_item }\n  - { name: io, from_vip: v.qvip, interface: x_if }\n"), []);
  // the index is the entry's, a null in front included (the span is taken by it)
  assert.deepEqual(shared("agents:\n  -\n  - { name: a, interface: x_if }\n  - { name: b, interface: x_if }\n").map((s) => s.agentIndex), [2]);
  // junk never throws
  for (const junk of ["agents: 5\n", "agents:\n  - 5\n  - { name: a, interface: 7 }\n  - { name: b, interface: 7 }\n", "agents:\n  - { name: a, interface: [ x ] }\n", ""]) {
    assert.doesNotThrow(() => shared(junk), junk);
    assert.deepEqual(shared(junk), [], junk);
  }
});

test("sharedAgentNames: names that differ by letter case only are one file on Windows and macOS", () => {
  assert.deepEqual(shared(agentsOf3(["a", "Bus_if", "Pkt_item"], ["b", "bus_if", "b_item"])), [
    { agent: "b", agentIndex: 1, field: "interface", name: "bus_if", otherAgent: "a", otherName: "Bus_if", caseOnly: true },
  ]);
  assert.deepEqual(shared(agentsOf3(["a", "a_if", "Pkt_item"], ["b", "b_if", "pkt_item"])).map((s) => [s.field, s.caseOnly]), [["sequence_item", true]]);
  // ... whichever of the two has the capital
  assert.deepEqual(shared(agentsOf3(["a", "bus_if", "a_item"], ["b", "Bus_If", "b_item"])).map((s) => [s.name, s.otherName, s.caseOnly]),
    [["Bus_If", "bus_if", true]]);
  assert.deepEqual(shared(agentsOf3(["a", "a_if", "pkt_item"], ["b", "b_if", "PKT_ITEM"])).map((s) => [s.name, s.otherName]), [["PKT_ITEM", "pkt_item"]]);
  // the AGENTS' names themselves: every file of one is the other's
  assert.deepEqual(shared(TWO_AGENTS.replace("- name: b\n", "- name: A\n")).filter((s) => s.field === "name"), [
    { agent: "A", agentIndex: 1, field: "name", name: "A", otherAgent: "a", otherName: "a", caseOnly: true },
  ]);
});

test("sharedAgentNames: a composition's boundary agents with the SAME ports and one item are left alone", () => {
  const same = (subenvs, portB, iface = "tb_if") => `${subenvs}agents:
  - name: ta
    interface: ta_if
    sequence_item: t_item
    ports: { inputs: [ { name: z, width: 8 } ] }
  - name: tb
    interface: ${iface}
    sequence_item: t_item
    ports: { inputs: [ { name: ${portB}, width: 8 } ] }
`;
  const subenvs = "subenvs:\n  - { name: p1, config: p.yaml }\n  - { name: c1, config: c.yaml }\n";
  // each package includes the one, identical file: compiled
  assert.deepEqual(shared(same(subenvs, "z")), []);
  // different ports: one file for two different classes
  assert.deepEqual(sharedKeys(same(subenvs, "w")), ["tb.sequence_item=t_item~ta"]);
  // the CLASS decides, not the spelling: keys in another order, a width of 1 written out
  const respelt = same(subenvs, "z").replace("{ name: z, width: 8 } ] }\n  - name: tb", "{ width: 8, name: z } ], outputs: [ { name: y } ] }\n  - name: tb")
    .replace(/\{ name: z, width: 8 \} \] \}\n$/, "{ name: z, width: 8 } ], outputs: [ { name: y, width: 1 } ] }\n");
  assert.equal((respelt.match(/outputs/g) ?? []).length, 2, "the fixture was not applied");
  assert.deepEqual(shared(respelt), []);
  // ... and equal ports with a constraint on one agent only are two classes
  assert.deepEqual(sharedKeys(`${same(subenvs, "z")}    constraints: [ 'z != 0' ]\n`), ["tb.sequence_item=t_item~ta"]);
  // not a composition: reported (there the generator refuses the equal ports anyway)
  assert.deepEqual(sharedKeys(same("", "z")), ["tb.sequence_item=t_item~ta"]);
  // the interface shared is two instances of one name in tb_top, composition or not
  assert.deepEqual(sharedKeys(same(subenvs, "z", "ta_if")), ["tb.interface=ta_if~ta"]);
});

test("giveAgentOwnNames: only the shared names change, to createAgent's", () => {
  const out = ops.giveAgentOwnNames(SHARED, "b");
  const [a, b] = ops.parseQuvm(out).agents;
  assert.deepEqual([a.interface, a.sequence_item], ["bus_if", "bus_item"]);
  assert.deepEqual([b.interface, b.sequence_item], ["b_if", "b_seq_item"]);
  assert.deepEqual(shared(out), []);
  assert.match(out, /interface: bus_if +# the bus/);
  // the EARLIER agent can be the one that changes (the finding offers it where the later cannot)
  const first = ops.parseQuvm(ops.giveAgentOwnNames(SHARED, "a")).agents;
  assert.deepEqual([first[0].interface, first[1].interface], ["a_if", "bus_if"]);
  // ... and its trailing comment stays on the line
  assert.match(ops.giveAgentOwnNames(SHARED, "a"), /interface: a_if +# the bus/);
  // a hand-written name that is the agent's alone stays
  const kept = ops.parseQuvm(ops.giveAgentOwnNames(agentsOf3(["a", "bus_if", "a_item"], ["b", "bus_if", "my_b_item"]), "b")).agents[1];
  assert.deepEqual([kept.interface, kept.sequence_item], ["b_if", "my_b_item"]);
  // nothing shared: the ORIGINAL text; a missing agent throws
  assert.equal(ops.giveAgentOwnNames(TWO_AGENTS, "b"), TWO_AGENTS);
  const odd = "agents:\n  - name:   a\n    interface: a_if\n";
  assert.equal(ops.giveAgentOwnNames(odd, "a"), odd);
  assert.throws(() => ops.giveAgentOwnNames(SHARED, "nobody"), /does not exist/);
  // names that differ by case only are shared too: the repair writes its own
  const cased = ops.parseQuvm(ops.giveAgentOwnNames(agentsOf3(["a", "Bus_if", "a_item"], ["b", "bus_if", "b_item"]), "b")).agents[1];
  assert.equal(cased.interface, "b_if");
});

test("ownNamesBlocker: the name the repair would write must be free in its file namespace", () => {
  const blocker = (text, agent = "b") => ops.ownNamesBlocker(ops.parseQuvm(text), agent);
  // another agent's interface / ITEM — each kind against its own
  const ifaceTaken = agentsOf3(["a", "bus_if", "a_item"], ["b", "bus_if", "b_item"], ["c", "b_if", "c_item"]);
  assert.match(blocker(ifaceTaken), /"b_if" is already the interface of agent "c"/);
  assert.throws(() => ops.giveAgentOwnNames(ifaceTaken, "b"), /cannot be given names of its own.*"b_if" is already the interface of agent "c"/);
  assert.equal(blocker(ifaceTaken, "a"), null, "the other agent can still be the one that changes");
  const itemTaken = agentsOf3(["a", "a_if", "bus_item"], ["b", "b_if", "bus_item"], ["c", "c_if", "b_seq_item"]);
  assert.match(blocker(itemTaken), /"b_seq_item" is already the sequence item of agent "c"/);
  // per kind: c's INTERFACE named b_seq_item is another file and blocks nothing
  assert.equal(blocker(agentsOf3(["a", "a_if", "bus_item"], ["b", "b_if", "bus_item"], ["c", "b_seq_item", "c_item"])), null);
  // only what the agent SHARES is judged: its item is its own, so a taken `b_seq_item` is nobody's problem
  assert.equal(blocker(agentsOf3(["a", "bus_if", "a_item"], ["b", "bus_if", "my_item"], ["c", "c_if", "b_seq_item"])), null);
  // letter case apart
  assert.match(blocker(agentsOf3(["a", "bus_if", "a_item"], ["b", "bus_if", "b_item"], ["c", "B_If", "c_item"])), /"B_If" is already the interface of agent "c"/);
  // a library sequence blocks the ITEM (one .svh for two classes, QuickUVM#129) — in any agent's library, its own included
  const lib = (owner) => agentsOf3(["a", "a_if", "bus_item", owner === "a" ? "    sequences: [ { name: b_seq_item, kind: directed } ]\n" : ""],
    ["b", "b_if", "bus_item", owner === "b" ? "    sequences: [ { name: b_seq_item, kind: directed } ]\n" : ""]);
  assert.match(blocker(lib("a")), /"b_seq_item" is already a sequence of agent "a"/);
  assert.match(blocker(lib("b")), /"b_seq_item" is already a sequence of agent "b"/);
  assert.throws(() => ops.giveAgentOwnNames(lib("a"), "b"), /already a sequence/);
  // ... and not the interface (a sequence `b_if` is a .svh, the interface a .sv)
  assert.equal(blocker(agentsOf3(["a", "bus_if", "a_item", "    sequences: [ { name: b_if, kind: directed } ]\n"], ["b", "bus_if", "b_item"])), null);
  // the other names that land in those files: a test, a virtual sequence (the item); a probe, the DUT (the interface)
  const sharedItem = agentsOf3(["a", "a_if", "bus_item"], ["b", "b_if", "bus_item"]);
  const sharedIface = agentsOf3(["a", "bus_if", "a_item"], ["b", "bus_if", "b_item"]);
  assert.match(blocker(`${sharedItem}tests:\n  - { name: b_seq_item }\n`), /"b_seq_item" is already a test/);
  assert.match(blocker(`${sharedItem}virtual_sequences:\n  - { name: b_seq_item, body: [] }\n`), /already a virtual sequence/);
  assert.match(blocker(`${sharedIface}probes:\n  - { name: b_if, path: u.x, width: 1 }\n`), /"b_if" is already a probe/);
  assert.match(blocker(sharedIface.replace("name: cbox", "name: b_if")), /"b_if" is the DUT's name/);
  // ... each against its own kind only
  assert.equal(blocker(`${sharedIface}tests:\n  - { name: b_if }\n`), null);
  assert.equal(blocker(`${sharedItem}probes:\n  - { name: b_seq_item, path: u.x, width: 1 }\n`), null);
  // an agent that shares nothing has no blocker, whatever its names
  assert.equal(blocker(TWO_AGENTS), null);
  assert.equal(blocker(SHARED, "nobody"), null);
});

test("giveAgentOwnNames: names shared THROUGH a YAML anchor", () => {
  const anchors = /shared through YAML anchors/;
  // b takes a's names through aliases: b gets scalars of its own, a keeps its anchors
  const alias = "agents:\n  - name: a\n    interface: &bus bus_if\n    sequence_item: &it bus_item\n  - name: b\n    interface: *bus\n    sequence_item: *it\n";
  assert.deepEqual(sharedKeys(alias), ["b.interface=bus_if~a", "b.sequence_item=bus_item~a"]);
  const out = ops.giveAgentOwnNames(alias, "b");
  assert.notEqual(out, alias, "a click that does nothing was the first cut");
  assert.deepEqual(ops.parseQuvm(out).agents.map((a) => [a.interface, a.sequence_item]), [["bus_if", "bus_item"], ["b_if", "b_seq_item"]]);
  assert.match(out, /interface: &bus bus_if/);
  // the anchor is on the agent being repaired and a THIRD agent aliases it:
  // renaming in place renamed c too and moved the clash — refused instead
  const anchored = "agents:\n  - name: a\n    interface: bus_if\n  - name: b\n    interface: &bus bus_if\n  - name: c\n    interface: *bus\n";
  assert.throws(() => ops.giveAgentOwnNames(anchored, "b"), anchors);
  // ... while c, which only aliases, can be given its own
  assert.deepEqual(ops.parseQuvm(ops.giveAgentOwnNames(anchored, "c")).agents.map((a) => a.interface), ["bus_if", "bus_if", "c_if"]);
  // an anchor nobody aliases is no obstacle
  const lonely = "agents:\n  - name: a\n    interface: bus_if\n  - name: b\n    interface: &bus bus_if\n";
  assert.deepEqual(ops.parseQuvm(ops.giveAgentOwnNames(lonely, "b")).agents.map((a) => a.interface), ["bus_if", "b_if"]);
  // the agent ENTRY is an alias of a mapping kept elsewhere: editing it would edit that too
  const entry = "defs:\n  e: &e { name: b, interface: bus_if }\nagents:\n  - { name: a, interface: bus_if }\n  - *e\n";
  assert.deepEqual(sharedKeys(entry), ["b.interface=bus_if~a"]);
  assert.throws(() => ops.giveAgentOwnNames(entry, "b"), anchors);
});

test("createAgent / renameAgent: refuse the conventional names another agent already has", () => {
  // a hand-written agent `x` that names `a_if`: a new agent `a` would name it too
  const hand = "dut: { name: cbox, clock: clk, reset: rst_n }\nagents:\n  - name: x\n    interface: a_if\n    sequence_item: x_item\n";
  const spec = { name: "a", inputs: [{ name: "ax", width: 4 }], outputs: [] };
  assert.throws(() => ops.createAgent(hand, spec), /agent "x" already names the interface "a_if"/);
  assert.throws(() => ops.createAgent(hand.replace("a_if", "x_if").replace("x_item", "a_seq_item"), spec),
    /agent "x" already names the sequence item "a_seq_item"/);
  // letter case apart, with the spelling that is in the file
  assert.throws(() => ops.createAgent(hand.replace("a_if", "A_If"), spec),
    /agent "x" already names the interface "A_If".*"a_if": the same file where letter case is ignored/);
  // per kind: x's ITEM named a_if is another file
  assert.equal(ops.parseQuvm(ops.createAgent(hand.replace("interface: a_if", "interface: x_if").replace("x_item", "a_if"), spec)).agents.length, 2);
  // free names: written
  assert.equal(ops.parseQuvm(ops.createAgent(hand, { ...spec, name: "c" })).agents.length, 2);
  // a rename CARRIES the conventional names: refused when the new ones are taken
  const two = ops.createAgent(hand, { ...spec, name: "c" });
  assert.throws(() => ops.renameAgent(two, "c", "a"), /agent "x" already names the interface "a_if"/);
  // ... and not when the renamed agent's names are hand-written (they do not move)
  const own = two.replace("interface: c_if", "interface: my_if");
  assert.notEqual(own, two);
  const renamed = ops.parseQuvm(ops.renameAgent(own, "c", "a")).agents[1];
  assert.deepEqual([renamed.name, renamed.interface, renamed.sequence_item], ["a", "my_if", "a_seq_item"]);
  // a file that ALREADY shares names stays editable: a new agent, a rename of either
  assert.equal(ops.parseQuvm(ops.createAgent(SHARED, { ...spec, name: "c" })).agents.length, 3);
  assert.equal(ops.parseQuvm(ops.renameAgent(SHARED, "b", "d")).agents[1].name, "d");
});

test("createAgent / renameAgent: an agent name that differs from another's by letter case only", () => {
  const spec = { name: "A", inputs: [{ name: "zx", width: 4 }], outputs: [] };
  assert.throws(() => ops.createAgent(TWO_AGENTS, spec), /agent "a" exists, and "A" differs from it only by letter case/);
  assert.throws(() => ops.renameAgent(TWO_AGENTS, "b", "A"), /agent "a" exists, and "A" differs from it only by letter case/);
  // an agent may change the case of its OWN name
  const up = ops.parseQuvm(ops.renameAgent(TWO_AGENTS, "b", "B")).agents[1];
  assert.deepEqual([up.name, up.interface, up.sequence_item], ["B", "B_if", "B_seq_item"]);
});

test("a clock field on a file without a `clock:` block makes the block, and a default makes none", () => {
  for (const head of ["", "clock:\n", "clock: # the default one\n"]) {
    const t = `${head}dut: { name: d, clock: clk, reset: '' }\nagents: [ { name: a, ports: { inputs: [ { name: x } ] } } ]\n`;
    const set = (f, v) => ops.setClockDomainField(t, "clk", f, v);
    assert.deepEqual(ops.parseQuvm(set("period", 4)).clock, { period: 4 }, head);
    assert.deepEqual(ops.parseQuvm(set("unit", "ps")).clock, { unit: "ps" }, head);
    assert.equal(set("period", 10), t);
    assert.equal(set("unit", undefined), t);
    // the walls hold on the new block too
    assert.throws(() => ops.setClockDomainField(set("period", 2), "clk", "drive_offset_pct", 80), /full period of 2/);
    assert.throws(() => set("period", 1), /./);
  }
  assert.throws(() => ops.setClockDomainField("clock: []\ndut: { name: d }\n", "clk", "period", 4), /does not exist/);
});

test("clock domains: mapping <-> list, add/edit/remove, cascade onto the agents", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  // newConfigText writes clock: {period, unit} (a MAPPING)
  assert.equal(Array.isArray(ops.parseQuvm(text).clock), false);

  // the first add converts the mapping into a LIST, carrying the current clock as the first domain
  text = ops.addClockDomain(text, "sck");
  let clk = ops.parseQuvm(text).clock;
  assert.ok(Array.isArray(clk), "clock should have become a list");
  assert.deepEqual(clk.map((d) => d.name), ["clk", "sck"]);
  assert.equal(clk[0].period, 10); // the mapping's fields were kept
  assert.equal(clk[0].unit, "ns");
  assert.throws(() => ops.addClockDomain(text, "sck"), /already exists/);

  text = ops.setClockDomainField(text, "sck", "period", 20);
  text = ops.setClockDomainField(text, "sck", "source", "dut");
  clk = ops.parseQuvm(text).clock;
  assert.equal(clk[1].period, 20);
  assert.equal(clk[1].source, "dut");
  text = ops.setClockDomainField(text, "sck", "source", "tb"); // default -> deleted
  assert.equal("source" in ops.parseQuvm(text).clock[1], false);
  // rename: unique, required
  assert.throws(() => ops.setClockDomainField(text, "sck", "name", "clk"), /already exists/);
  assert.throws(() => ops.setClockDomainField(text, "sck", "name", ""), /is required/);

  // an agent that uses the domain blocks the deletion (QuickUVM refuses an unknown clock)
  let used = text.replace(/(\n\s+)interface: cmd_if/, "$1clock: sck$1interface: cmd_if");
  // the DUT has no "cmd" agent here; we build one with clock: sck by direct editing
  used = ops.createAgent(text, { name: "spi", inputs: [{ name: "din", width: 8 }], outputs: [] });
  used = ops.setAgentField(used, "spi", "clock", "sck");
  assert.throws(() => ops.removeClockDomain(used, "sck"), /is used by/);

  // remove is fine when nobody uses it
  text = ops.removeClockDomain(text, "sck");
  assert.deepEqual(ops.parseQuvm(text).clock.map((d) => d.name), ["clk"]);
  // the last domain: it is not deleted, it is collapsed
  assert.throws(() => ops.removeClockDomain(text, "clk"), /is the only (?:clock|reset) domain/);
  assert.equal(ops.removeClockDomain(text, "nope"), text); // byte-identical no-op

  // collapse: a list of 1 -> mapping, the redundant name disappears
  text = ops.collapseClocks(text);
  assert.equal(Array.isArray(ops.parseQuvm(text).clock), false);
  assert.equal("name" in ops.parseQuvm(text).clock, false);
  const twoAgain = ops.addClockDomain(text, "sck");
  assert.throws(() => ops.collapseClocks(twoAgain), /exactly one clock domain/);
  // the sole domain's name is the DUT's clock PORT, so it is `dut.clock` that keeps
  // it and the mapping carries none (its `name` is the clock's net, since 1.9.0;
  // 1.8.0 refused one other than `clk` at generate)
  const renamed = ops.removeClockDomain(ops.setClockDomainField(twoAgain, "sck", "name", "sysclk"), "clk");
  assert.deepEqual(ops.parseQuvm(renamed).clock.map((d) => d.name), ["sysclk"]);
  const single = ops.parseQuvm(ops.collapseClocks(renamed));
  assert.equal("name" in single.clock, false);
  assert.equal(single.dut.clock, "sysclk");
  // a domain named `clk` under a DUT clock of another name: the list's port was `clk`
  const clkOnly = renamed.replace("name: sysclk", "name: clk").replace(/^(  clock: )sysclk$/m, "$1core_clk");
  assert.equal(ops.parseQuvm(clkOnly).dut.clock, "core_clk");
  assert.equal(ops.parseQuvm(ops.collapseClocks(clkOnly)).dut.clock, "clk");
  // (review) every `clock:` that named the domain goes: under a mapping the one
  // declared clock is `clk`, and quick-uvm refuses "names clock 'x', which is
  // not a declared clock (clk)" — an agent's, a reset entry's, a probe's
  let assigned = ops.createAgent(renamed, { name: "spi", inputs: [{ name: "din", width: 8 }], outputs: [] });
  assigned = ops.setAgentField(assigned, "spi", "clock", "sysclk");
  assigned = assigned + "probes:\n  - { name: pr, path: u.x, width: 1, clock: sysclk }\n  - { name: po, path: u.y, width: 1, clock: other }\n";
  const after = ops.parseQuvm(ops.collapseClocks(assigned));
  assert.equal(after.agents.find((a) => a.name === "spi").clock, undefined);
  assert.equal(after.probes[0].clock, undefined);
  assert.equal(after.probes[1].clock, "other", "a clock: naming something else is left for the generator to refuse");
  const resetList = ops.collapseClocks(
    renamed.replace(/^reset:[^\n]*\n(?:  [^\n]*\n)*/m, "reset:\n  - { name: rst_n, clock: sysclk }\n")
  );
  assert.equal(ops.parseQuvm(resetList).reset[0].clock, undefined);
  // `dut.clock` absent and the domain named `clk`: nothing is written (the default port)
  const noDutClock = ops.parseQuvm(ops.collapseClocks("dut: { name: d }\nclock:\n  - { name: clk, period: 4 }\n"));
  assert.equal(noDutClock.dut.clock, undefined);
  assert.deepEqual(noDutClock.clock, { period: 4 });
});

test("reset domains: conversion, the dut.reset invariant, cascading rename", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, { name: "a", inputs: [{ name: "din", width: 8 }], outputs: [] });

  // the first add converts into a list; the first domain carries the NAME of the dut.reset port,
  // so that `dut.reset` (which under a list names a DOMAIN) stays valid
  text = ops.addResetDomain(text, "srst_n");
  let cfg = ops.parseQuvm(text);
  assert.deepEqual(cfg.reset.map((d) => d.name), ["rst_n", "srst_n"]);
  assert.equal(cfg.dut.reset, "rst_n");
  assert.throws(() => ops.addResetDomain(text, "srst_n"), /already exists/);

  // cascading RENAME: dut.reset and the agents bound to the domain follow it
  const bound = ops.setAgentField(text, "a", "reset", "srst_n");
  const renamed = ops.setResetDomainField(bound, "srst_n", "name", "sync_rst_n");
  cfg = ops.parseQuvm(renamed);
  assert.deepEqual(cfg.reset.map((d) => d.name), ["rst_n", "sync_rst_n"]);
  assert.equal(cfg.agents[0].reset, "sync_rst_n", "the agent did not follow the rename");
  const renamedDut = ops.setResetDomainField(bound, "rst_n", "name", "por_n");
  assert.equal(ops.parseQuvm(renamedDut).dut.reset, "por_n", "dut.reset did not follow the rename");

  // THE DEFAULT IS PER FIELD: active_low defaults to TRUE, external defaults to FALSE. A
  // single "falsy value => default" test would delete exactly `active_low: false`,
  // that is, the deviation the user asked for.
  text = ops.setResetDomainField(text, "srst_n", "active_low", false);
  assert.equal(ops.parseQuvm(text).reset[1].active_low, false,
    "active_low: false is a DEVIATION, not a default — it must be written");
  text = ops.setResetDomainField(text, "srst_n", "active_low", true);
  assert.equal("active_low" in ops.parseQuvm(text).reset[1], false);
  // on the plain mapping, external: false is the default and disappears
  let single = ops.setDut(ops.newConfigText("s"), DUT);
  single = ops.setResetDomainField(single, "rst_n", "external", true);
  assert.equal(ops.parseQuvm(single).reset.external, true);
  single = ops.setResetDomainField(single, "rst_n", "external", false);
  assert.equal(ops.parseQuvm(single).reset, undefined, "the emptied mapping should have been deleted");

  // deletion: blocked by dut.reset, by an agent, and on the last domain
  assert.throws(() => ops.removeResetDomain(text, "rst_n"), /dut\.reset/);
  assert.throws(() => ops.removeResetDomain(bound, "srst_n"), /is used by/);
  text = ops.removeResetDomain(text, "srst_n");
  assert.deepEqual(ops.parseQuvm(text).reset.map((d) => d.name), ["rst_n"]);
  assert.throws(() => ops.removeResetDomain(text, "rst_n"), /is the only (?:clock|reset) domain/);

  // collapse: the name becomes the dut.reset PORT again, and `reset:` on the agents disappears
  const collapsed = ops.collapseResets(ops.setAgentField(text, "a", "reset", "rst_n"));
  assert.equal(Array.isArray(ops.parseQuvm(collapsed).reset), false);
  assert.equal(ops.parseQuvm(collapsed).dut.reset, "rst_n");
  assert.equal("reset" in ops.parseQuvm(collapsed).agents[0], false,
    "`reset:` on an agent makes no sense without the domain list");
});

test("reset domains: `external: true` converts (a list is always testbench-driven)", () => {
  // The list entry schema is {name, active_low, clock} — no `external`, because
  // under a list tb_top drives EVERY domain (probed on quick-uvm 1.1.0). So the
  // conversion drops the key and loses nothing. (Until Nov 2026 it was refused,
  // on the misreading that external meant "the TB does not drive the reset" —
  // which would have blocked every Architect bench now that setDut writes it.)
  let text = ops.setDut(ops.newConfigText("s"), { ...DUT, resetActiveLow: false });
  assert.deepEqual(ops.parseQuvm(text).reset, { active_low: false, external: true });
  const list = ops.addResetDomain(text, "srst_n");
  assert.deepEqual(ops.parseQuvm(list).reset,
    [{ name: "rst_n", active_low: false }, { name: "srst_n" }]);

  // the conversion quick-uvm DOES refuse: an agent-driven reset. Under a list the
  // domain is a tb_top net of that name and the agent port collides with it.
  let driven = ops.setDut(ops.newConfigText("s"), DUT);
  driven = ops.createAgent(driven, { name: "a", inputs: [{ name: "rst_n", width: 1 }], outputs: [] });
  driven = ops.setDut(driven, DUT);
  assert.throws(() => ops.addResetDomain(driven, "srst_n"), /driven by an agent/);
});

test("reset domains: collapsing a list restores `external: true`", () => {
  // list -> mapping: tb_top drove the reset under the list; a bare mapping would
  // hand it to an agent that does not declare the port (the undriven state)
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.removeResetDomain(ops.addResetDomain(text, "srst_n"), "srst_n");
  assert.deepEqual(ops.parseQuvm(text).reset, [{ name: "rst_n" }]);
  const collapsed = ops.collapseResets(text);
  assert.deepEqual(ops.parseQuvm(collapsed).reset, { external: true });
  assert.equal(ops.parseQuvm(collapsed).dut.reset, "rst_n");
  // the polarity deviation survives next to it
  let high = ops.setResetDomainField(text, "rst_n", "active_low", false);
  high = ops.collapseResets(high);
  assert.deepEqual(ops.parseQuvm(high).reset, { active_low: false, external: true });
});

test("setDutClock: the DUT port of the single clock", () => {
  const t = (clock, more = "") => `${more}dut:\n  name: d\n${clock}  reset: ''   # none\n`;
  assert.match(ops.setDutClock(t("  clock: sysclk # c\n"), "clk"), /\n  clock: clk # c\n/, "the comment stays");
  for (const same of [t("  clock: clk\n"), t("")]) {
    assert.equal(ops.setDutClock(same, "clk"), same, "already that port: the original text");
  }
  // next to a reset list the default port follows the clock's name: the name goes
  const list = "clock: { name: core, period: 5 }\nreset: [ { name: rst_n } ]\n";
  const back = YAML.parse(ops.setDutClock(t("  clock: clk\n", list), "clk"));
  assert.deepEqual([back.clock, back.dut.clock], [{ period: 5 }, "clk"]);
  assert.throws(() => ops.setDutClock(t("", "clock: [ { name: a } ]\n"), "clk"), /rename the domain/);
  assert.throws(() => ops.setDutClock(t(""), "small"), /reserved word/);
});

test("setResetDomainField: a no-op returns the ORIGINAL text (the reset-undriven repair)", () => {
  // the repair of an OLD-shape config (dut.reset set, no `reset:` block, no agent port)
  const old = [
    "# hand-kept comment",
    "project: {name: demo}",
    "dut:   {name: soc_top, clock: clk, reset: rst_n}",
    "agents: []",
    "",
  ].join("\n");
  const fixed = ops.setResetDomainField(old, "rst_n", "external", true);
  assert.deepEqual(ops.parseQuvm(fixed).reset, { external: true });
  assert.ok(fixed.includes("# hand-kept comment"));
  // applying it again changes nothing — byte-identical, no phantom WorkspaceEdit
  assert.equal(ops.setResetDomainField(fixed, "rst_n", "external", true), fixed);
  // a default written onto a bench with no `reset:` block is a no-op too (it used
  // to re-serialise the document — here the flow maps' spacing would have changed)
  assert.equal(ops.setResetDomainField(old, "rst_n", "external", false), old);
  assert.equal(ops.setResetDomainField(old, "rst_n", "active_low", true), old);
  // a real change still lands
  assert.equal(
    ops.parseQuvm(ops.setResetDomainField(old, "rst_n", "active_low", false)).reset.active_low,
    false
  );
});

test("rich coverage model: upgrade/downgrade, coverpoints, bins, crosses, goal", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, {
    name: "cmd",
    inputs: [{ name: "din", width: 8 }, { name: "wr", width: 1 }],
    outputs: [{ name: "dout", width: 8 }],
  });
  text = ops.addCoverage(text, "cmd");
  assert.deepEqual(ops.parseQuvm(text).analysis.coverage, ["cmd"]); // the simple form

  // upgrade: the rich model REQUIRES at least one coverpoint, so the first one comes with it
  text = ops.upgradeCoverage(text, "cmd", "din");
  assert.deepEqual(ops.parseQuvm(text).analysis.coverage[0], {
    agent: "cmd", coverpoints: [{ field: "din", bins: [] }],
  });
  assert.throws(() => ops.upgradeCoverage(text, "cmd", "wr"), /already/);

  text = ops.addCoverpoint(text, "cmd", "wr");
  assert.throws(() => ops.addCoverpoint(text, "cmd", "wr"), /already has a coverpoint/);
  // bins: exactly one of the three forms survives
  text = ops.setCoverageBin(text, "cmd", "din", "low", { range: [0, 7] });
  text = ops.setCoverageBin(text, "cmd", "din", "hi", { value: 255 });
  text = ops.setCoverageBin(text, "cmd", "wr", "both", { values: [0, 1] });
  let cp = ops.parseQuvm(text).analysis.coverage[0].coverpoints[0];
  assert.deepEqual(cp.bins, [
    { name: "low", range: [0, 7] },
    { name: "hi", value: 255 },
  ]);
  // setting the same name again REPLACES (does not duplicate) and changes the form
  text = ops.setCoverageBin(text, "cmd", "din", "low", { values: [1, 2] });
  cp = ops.parseQuvm(text).analysis.coverage[0].coverpoints[0];
  assert.equal(cp.bins.length, 2);
  assert.deepEqual(cp.bins[0], { name: "low", values: [1, 2] });
  text = ops.removeCoverageBin(text, "cmd", "din", "low");
  assert.deepEqual(
    ops.parseQuvm(text).analysis.coverage[0].coverpoints[0].bins,
    [{ name: "hi", value: 255 }]
  );

  text = ops.addCross(text, "cmd", ["din", "wr"]);
  assert.deepEqual(ops.parseQuvm(text).analysis.coverage[0].crosses, [["din", "wr"]]);
  text = ops.setCoverageGoal(text, "cmd", 90);
  assert.equal(ops.parseQuvm(text).analysis.coverage[0].goal, 90);
  assert.throws(() => ops.setCoverageGoal(text, "cmd", 0), /percentage/);
  assert.throws(() => ops.setCoverageGoal(text, "cmd", 101), /percentage/);

  // deleting a coverpoint takes with it the crosses that referenced it (QuickUVM refuses
  // a cross to an undeclared field)
  const pruned = ops.removeCoverpoint(text, "cmd", "wr");
  assert.equal("crosses" in ops.parseQuvm(pruned).analysis.coverage[0], false,
    "the cross survived the deletion of the coverpoint");
  // the last coverpoint cannot be deleted: the rich model requires >= 1
  assert.throws(() => ops.removeCoverpoint(pruned, "cmd", "din"), /is the only coverpoint/);

  text = ops.downgradeCoverage(text, "cmd");
  assert.deepEqual(ops.parseQuvm(text).analysis.coverage, ["cmd"]);
  assert.equal(ops.downgradeCoverage(text, "cmd"), text, "a repeated downgrade is not byte-identical");
  assert.throws(() => ops.addCoverpoint(text, "cmd", "din"), /has no rich coverage model/);
});

test("rich coverage model: the edits do NOT rewrite the hand-written keys", () => {
  // illegal_bins / transitions / cross-bins are not authored by the extension; an edit
  // would lose them if it rewrote the entry instead of modifying it in place
  const hand = [
    "project: { name: s }",
    "analysis:",
    "  coverage:",
    "    - agent: cmd",
    "      coverpoints:",
    "        - field: din",
    "          bins: []",
    "          illegal_bins: [{ name: bad, value: 9 }]",
    "          transitions: [{ name: t, seq: 0 => 1 }]",
    "      crosses:",
    "        - fields: [din, wr]",
    "          bins: [{ name: sel, select: binsof(din) }]",
    "",
  ].join("\n");
  const out = ops.setCoverageBin(hand, "cmd", "din", "low", { range: [0, 7] });
  const cp = ops.parseQuvm(out).analysis.coverage[0].coverpoints[0];
  assert.deepEqual(cp.bins, [{ name: "low", range: [0, 7] }]);
  assert.deepEqual(cp.illegal_bins, [{ name: "bad", value: 9 }]);
  assert.equal(cp.transitions.length, 1);
  const cross = ops.parseQuvm(out).analysis.coverage[0].crosses[0];
  assert.deepEqual(cross.fields, ["din", "wr"]);
  assert.equal(cross.bins.length, 1, "the cross's hand-written bins were lost");
});

test("tests[]: add/remove/edit; deleting the LAST test removes the `tests` key", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  const dflt = ops.parseQuvm(text).tests[0].name;
  text = ops.addTest(text, "smoke_test");
  assert.deepEqual(ops.parseQuvm(text).tests.map((t) => t.name), [dflt, "smoke_test"]);
  assert.throws(() => ops.addTest(text, "smoke_test"), /already/);
  text = ops.setTestField(text, "smoke_test", "num_items", 20);
  text = ops.setTestField(text, "smoke_test", "vseq", "smoke_vseq");
  let t = ops.parseQuvm(text).tests[1];
  assert.equal(t.num_items, 20);
  assert.equal(t.vseq, "smoke_vseq");
  text = ops.setTestField(text, "smoke_test", "num_items", 100); // default -> deleted
  assert.equal("num_items" in ops.parseQuvm(text).tests[1], false);
  assert.throws(() => ops.setTestField(text, "nope", "num_items", 5), /does not exist/);

  // `seeds` without `regress:` is REFUSED by QuickUVM -> we refuse it at the source
  assert.throws(() => ops.setTestField(text, "smoke_test", "seeds", 4), /regress/);
  const withRegress = ops.setTestField(ops.addRegress(text), "smoke_test", "seeds", 4);
  assert.equal(ops.parseQuvm(withRegress).tests[1].seeds, 4);

  // deletion: a byte-identical no-op on a nonexistent test
  assert.equal(ops.removeTest(text, "nope"), text);
  text = ops.removeTest(text, "smoke_test");
  assert.deepEqual(ops.parseQuvm(text).tests.map((t) => t.name), [dflt]);
  // the LAST test: the KEY is deleted, `tests: []` is not written — the absence falls back to
  // `test1` (runnable), whereas the empty list is accepted and gives ZERO tests
  text = ops.removeTest(text, dflt);
  assert.equal(ops.parseQuvm(text).tests, undefined);
  assert.equal(/tests:/.test(text), false, `the tests key remained:\n${text}`);
});

test("setBenchField / setProjectField: the bench's identity, default => the key disappears", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.setBenchField(text, "layout", "packaged");
  // a VIP has no bench layer: quick-uvm 1.9.0 refuses these two next to it
  const vip = ops.setBenchField(text, "kind", "vip");
  assert.throws(() => ops.setBenchField(vip, "top_name", "my_top"), /`top_name` is not on a VIP/);
  assert.throws(() => ops.setBenchField(vip, "auto_virtual_sequences", false), /`auto_virtual_sequences` is not on a VIP/);
  assert.equal(ops.parseQuvm(ops.setBenchField(vip, "top_name", "tb_top")).top_name, undefined, "the default is no key");
  text = ops.setBenchField(text, "top_name", "my_top");
  text = ops.setBenchField(text, "auto_virtual_sequences", false);
  text = ops.setBenchField(text, "kind", "vip"); // (the panel and the host ask `kindBlockers` first)
  let cfg = ops.parseQuvm(text);
  assert.equal(cfg.layout, "packaged");
  assert.equal(cfg.kind, "vip");
  assert.equal(cfg.top_name, "my_top");
  assert.equal(cfg.auto_virtual_sequences, false);
  for (const [f, v] of [
    ["layout", "flat"], ["kind", "bench"], ["top_name", "tb_top"],
    ["auto_virtual_sequences", true],
  ]) {
    text = ops.setBenchField(text, f, v);
  }
  cfg = ops.parseQuvm(text);
  for (const k of ["layout", "kind", "top_name", "auto_virtual_sequences"]) {
    assert.equal(k in cfg, false, `${k} at its default should have been deleted`);
  }
  text = ops.setProjectField(text, "author", "Ada");
  text = ops.setProjectField(text, "year", 2026);
  assert.equal(ops.parseQuvm(text).project.author, "Ada");
  assert.equal(ops.parseQuvm(text).project.year, 2026);
  text = ops.setProjectField(text, "author", "");
  assert.equal("author" in ops.parseQuvm(text).project, false);
  assert.throws(() => ops.setProjectField(text, "name", ""), /is required/);
});

test("register_model: add/edit/remove, the required fields cannot be emptied", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, {
    name: "host", inputs: [{ name: "addr", width: 8 }], outputs: [{ name: "rdata", width: 8 }],
  });
  text = ops.addRegisterModel(text, { package: "s_ral_pkg", block: "s_reg_block", bus_agent: "host" });
  assert.deepEqual(ops.parseQuvm(text).register_model, {
    package: "s_ral_pkg", block: "s_reg_block", bus_agent: "host",
  });
  assert.throws(
    () => ops.addRegisterModel(text, { package: "x", block: "y", bus_agent: "host" }),
    /already/
  );
  text = ops.setRegisterModelField(text, "csr_tests", ["hw_reset", "rw"]);
  text = ops.setRegisterModelField(text, "coverage", true);
  text = ops.setRegisterModelField(text, "backdoor_root", "tb_top.dut_inst");
  let rm = ops.parseQuvm(text).register_model;
  assert.deepEqual(rm.csr_tests, ["hw_reset", "rw"]);
  assert.equal(rm.coverage, true);
  assert.equal(rm.backdoor_root, "tb_top.dut_inst");
  assert.ok(/csr_tests: \[/.test(text), `csr_tests is not flow style:\n${text}`);
  // default => the key disappears (canonical YAML)
  text = ops.setRegisterModelField(text, "coverage", false);
  text = ops.setRegisterModelField(text, "csr_tests", []);
  text = ops.setRegisterModelField(text, "map", "default_map");
  rm = ops.parseQuvm(text).register_model;
  for (const k of ["coverage", "csr_tests", "map"]) {
    assert.equal(k in rm, false, `${k} at its default should have been deleted`);
  }
  // the three required fields: emptying is refused, not silently written
  for (const f of ["package", "block", "bus_agent"]) {
    assert.throws(() => ops.setRegisterModelField(text, f, ""), /is required/, f);
  }
  text = ops.removeRegisterModel(text);
  assert.equal(ops.parseQuvm(text).register_model, undefined);
  assert.equal(ops.removeRegisterModel(text), text, "remove on an absent block is not byte-identical");
  assert.throws(() => ops.setRegisterModelField(text, "adapter", "a"), /has no/);
});

test("regress: add is idempotent, remove CASCADES over tests[].seeds", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.addRegress(text);
  assert.deepEqual(ops.parseQuvm(text).regress, {});
  assert.equal(ops.addRegress(text), text, "the second addRegress is not byte-identical");
  text = ops.setRegressField(text, "seeds", 8);
  // quick-uvm's Makefile runs one simulator (`simulator: Literal["xcelium"]`)
  assert.throws(() => ops.setRegressField(text, "simulator", "questa"), /xcelium only/);
  assert.equal(ops.setRegressField(text, "simulator", "xcelium"), text);
  assert.equal(ops.parseQuvm(text).regress.seeds, 8);
  const byHandSim = text.replace(/^( *)seeds: 8$|seeds: 8/m, (m, pad) => (pad === undefined ? `${m}, simulator: questa` : `${m}\n${pad}simulator: questa`));
  assert.equal(ops.parseQuvm(byHandSim).regress.simulator, "questa");
  assert.equal("simulator" in ops.parseQuvm(ops.setRegressField(byHandSim, "simulator", "xcelium")).regress, false);
  text = ops.setRegressField(text, "seeds", 1); // default -> deleted
  assert.equal("seeds" in ops.parseQuvm(text).regress, false);

  // QuickUVM REFUSES `tests[].seeds` without a `regress:` block, so deleting the
  // block must take the seeds with it too (otherwise the config no longer generates)
  const withSeeds = text.replace(/(\n\s+)- \{ name: ([\w]+) \}/, "$1- { name: $2, seeds: 4 }");
  assert.notEqual(withSeeds, text, "the seeds fixture was not applied");
  assert.equal(ops.parseQuvm(withSeeds).tests[0].seeds, 4);
  const removed = ops.removeRegress(withSeeds);
  assert.equal(ops.parseQuvm(removed).regress, undefined);
  assert.equal("seeds" in ops.parseQuvm(removed).tests[0], false, "seeds survived");
  assert.equal(ops.removeRegress(removed), removed, "remove on an absent block is not byte-identical");
});

test("setAgentField: sets/resets fields, throws on a nonexistent agent", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, {
    name: "cmd",
    inputs: [{ name: "din", width: 8 }],
    outputs: [{ name: "req", width: 1 }],
  });
  text = ops.setAgentField(text, "cmd", "mode", "responder");
  text = ops.setAgentField(text, "cmd", "request_valid", "req");
  text = ops.setAgentField(text, "cmd", "respond", "pipelined");
  text = ops.setAgentField(text, "cmd", "reorder_by", "rid");
  text = ops.setAgentField(text, "cmd", "reorder_policy", "round_robin");
  let a = ops.parseQuvm(text).agents[0];
  assert.equal(a.mode, "responder");
  assert.equal(a.request_valid, "req");
  assert.equal(a.respond, "pipelined");
  assert.equal(a.reorder_by, "rid");
  assert.equal(a.reorder_policy, "round_robin");
  // numeric + boolean fields
  text = ops.setAgentField(text, "cmd", "replicas", 4);
  assert.equal(ops.parseQuvm(text).agents[0].replicas, 4);
  // resetting to the QuickUVM default DELETES the key (canonical YAML)
  text = ops.setAgentField(text, "cmd", "replicas", 1);
  text = ops.setAgentField(text, "cmd", "reorder_policy", "priority");
  a = ops.parseQuvm(text).agents[0];
  assert.equal("replicas" in a, false, "replicas: 1 should have been deleted");
  assert.equal("reorder_policy" in a, false, "reorder_policy: priority should have been deleted");
  assert.throws(() => ops.setAgentField(text, "nope", "mode", "responder"), /does not exist/);
});

test("setAgentField: the mode -> initiator cascade deletes the responder-only keys", () => {
  // QuickUVM REFUSES each of these keys on an initiator ("only valid with
  // `mode: responder`"), so the inspector must not leave them behind
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, {
    name: "cmd", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "req", width: 1 }],
  });
  for (const [f, v] of [
    ["mode", "responder"], ["request_valid", "req"], ["request_ready", "rdy"],
    ["respond", "pipelined"], ["reorder_by", "rid"], ["reorder_policy", "random"],
  ]) {
    text = ops.setAgentField(text, "cmd", f, v);
  }
  text = ops.setAgentField(text, "cmd", "mode", "initiator");
  const a = ops.parseQuvm(text).agents[0];
  for (const k of [
    "mode", "respond", "request_valid", "request_ready", "reorder_by",
    "reorder_policy", "proactive", "idle",
  ]) {
    assert.equal(k in a, false, `${k} survived the switch to initiator`);
  }
  assert.equal(a.name, "cmd"); // the rest of the agent is intact
});

test("setAgentField: the respond cascade cleans up reorder_*/request_ready/proactive", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, {
    name: "cmd", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "req", width: 1 }],
  });
  text = ops.setAgentField(text, "cmd", "mode", "responder");
  text = ops.setAgentField(text, "cmd", "request_valid", "req");
  text = ops.setAgentField(text, "cmd", "request_ready", "rdy");
  text = ops.setAgentField(text, "cmd", "respond", "pipelined");
  text = ops.setAgentField(text, "cmd", "reorder_by", "rid");
  // pipelined -> on_request: reorder_* is dropped ("only valid with respond: pipelined"),
  // request_ready STAYS (on_request publishes the request)
  let t = ops.setAgentField(text, "cmd", "respond", "on_request");
  let a = ops.parseQuvm(t).agents[0];
  assert.equal("reorder_by" in a, false);
  assert.equal("respond" in a, false, "on_request is the default -> the key is deleted");
  assert.equal(a.request_ready, "rdy");
  // ... -> combinational: request_ready is dropped too (the driver reads the request, it does not publish it)
  t = ops.setAgentField(text, "cmd", "respond", "combinational");
  a = ops.parseQuvm(t).agents[0];
  assert.equal(a.respond, "combinational");
  assert.equal("request_ready" in a, false);
  assert.equal("reorder_by" in a, false);
  // proactive requires on_request: moving to prefetch deletes it
  t = ops.setAgentField(text, "cmd", "proactive", true);
  assert.equal(ops.parseQuvm(t).agents[0].proactive, true);
  t = ops.setAgentField(t, "cmd", "respond", "prefetch");
  assert.equal("proactive" in ops.parseQuvm(t).agents[0], false);
});

test("setScoreboardField: sets/resets fields, throws on a nonexistent scoreboard", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.addScoreboard(text, { name: "sbd", source: "cmd" });
  text = ops.setScoreboardField(text, "sbd", "monitor", "rsp");
  text = ops.setScoreboardField(text, "sbd", "match", "out_of_order");
  text = ops.setScoreboardField(text, "sbd", "match_key", "id");
  assert.deepEqual(ops.parseQuvm(text).analysis.scoreboards[0], {
    name: "sbd", source: "cmd", monitor: "rsp", match: "out_of_order", match_key: "id",
  });
  assert.ok(/- \{ ?name: sbd/.test(text), `the scoreboard is no longer flow style:\n${text}`);
  text = ops.setScoreboardField(text, "sbd", "source", "drv");
  assert.equal(ops.parseQuvm(text).analysis.scoreboards[0].source, "drv");
  // reset to default deletes the field: match=in_order, match_key empty, monitor empty
  text = ops.setScoreboardField(text, "sbd", "match", "in_order");
  text = ops.setScoreboardField(text, "sbd", "match_key", "");
  text = ops.setScoreboardField(text, "sbd", "monitor", undefined);
  assert.deepEqual(ops.parseQuvm(text).analysis.scoreboards[0], { name: "sbd", source: "drv" });
  // numeric max_latency: on two streams only (quick-uvm 1.9.0 refuses it on one),
  // so it goes with the monitor; clearing one that is there by hand still works
  assert.throws(() => ops.setScoreboardField(text, "sbd", "max_latency", 16), /needs a two-stream scoreboard/);
  const timed = ops.setScoreboardField(ops.setScoreboardField(text, "sbd", "monitor", "rsp"), "sbd", "max_latency", 16);
  assert.equal(ops.parseQuvm(timed).analysis.scoreboards[0].max_latency, 16);
  assert.deepEqual(ops.parseQuvm(ops.setScoreboardField(timed, "sbd", "monitor", "")).analysis.scoreboards[0], { name: "sbd", source: "drv" });
  const byHand = timed.replace("monitor: rsp, ", "");
  assert.notEqual(byHand, timed);
  assert.deepEqual(ops.parseQuvm(ops.setScoreboardField(byHand, "sbd", "max_latency", "")).analysis.scoreboards[0], { name: "sbd", source: "drv" });
  assert.throws(
    () => ops.setScoreboardField(text, "nope", "match", "out_of_order"),
    /does not exist/
  );
  // source is mandatory: emptying it is refused (does not corrupt the scoreboard)
  assert.throws(() => ops.setScoreboardField(text, "sbd", "source", ""), /is required/);
  assert.throws(
    () => ops.setScoreboardField(text, "sbd", "source", undefined),
    /is required/
  );
});

test("remove*: a no-op keeps the hand-written empty containers byte-identical", () => {
  // hand-written file with empty blocks: a deletion with no target must NOT
  // touch them (empty WorkspaceEdit; regression caught in the adversarial review)
  const hand = [
    "project: { name: s }",
    "agents:",
    "  - { name: cmd }",
    "analysis:",
    "  scoreboards: []",
    "  coverage: []",
    "virtual_sequences: []",
    "",
  ].join("\n");
  assert.equal(ops.removeScoreboard(hand, "nope"), hand);
  assert.equal(ops.removeCoverage(hand, "nope"), hand);
  assert.equal(ops.removeVirtualSequence(hand, "nope"), hand);
  assert.equal(ops.removeAgent(hand, "nope"), hand);
});

test("removeAgent: keeps a hand-written vseq with an empty body", () => {
  const text = [
    "agents:",
    "  - { name: cmd }",
    "  - { name: rsp }",
    "virtual_sequences:",
    "  - { name: placeholder, body: [] }",
    "  - { name: uses_cmd, body: [{ agent: cmd, sequence: cmd_seq }] }",
    "",
  ].join("\n");
  const cfg = ops.parseQuvm(ops.removeAgent(text, "cmd"));
  // uses_cmd (emptied of cmd) disappears; placeholder (pre-existing empty body) stays
  assert.deepEqual(cfg.virtual_sequences.map((v) => v.name), ["placeholder"]);
  assert.deepEqual(cfg.agents.map((a) => a.name), ["rsp"]);
});

test("setScoreboardField: window + reference_model (nested fields, P3)", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, {
    name: "cmd", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "done", width: 1 }],
  });
  text = ops.addScoreboard(text, { name: "sbd", source: "cmd" });

  // reference_model: `sv` is the default -> the mapping is not written at all
  text = ops.setScoreboardField(text, "sbd", "reference_model.language", "c");
  assert.deepEqual(ops.parseQuvm(text).analysis.scoreboards[0].reference_model, { language: "c" });
  text = ops.setScoreboardField(text, "sbd", "reference_model.language", "sv");
  assert.equal("reference_model" in ops.parseQuvm(text).analysis.scoreboards[0], false);

  // window: setting the boundary creates the mapping with the minimum legal length
  text = ops.setScoreboardField(text, "sbd", "window.boundary", "done");
  assert.deepEqual(ops.parseQuvm(text).analysis.scoreboards[0].window, {
    boundary: "done", length: 1,
  });
  text = ops.setScoreboardField(text, "sbd", "window.length", 512);
  assert.deepEqual(ops.parseQuvm(text).analysis.scoreboards[0].window, {
    boundary: "done", length: 512,
  });
  // emptying the length would leave an invalid window -> a byte-identical no-op
  assert.equal(ops.setScoreboardField(text, "sbd", "window.length", ""), text);

  // COUPLING: a window requires A SINGLE stream. Adding a monitor deletes it...
  const twoStream = ops.setScoreboardField(text, "sbd", "monitor", "cmd2");
  assert.equal("window" in ops.parseQuvm(twoStream).analysis.scoreboards[0], false,
    "the window survived the addition of the monitor");
  // ... and conversely, a window cannot be added to a two-stream scoreboard
  assert.throws(
    () => ops.setScoreboardField(twoStream, "sbd", "window.boundary", "done"),
    /SINGLE-stream/
  );
  assert.throws(
    () => ops.setScoreboardField(text, "nope", "window.boundary", "done"),
    /does not exist/
  );
  // empty boundary => the window disappears altogether
  text = ops.setScoreboardField(text, "sbd", "window.boundary", "");
  assert.equal("window" in ops.parseQuvm(text).analysis.scoreboards[0], false);
  assert.throws(() => ops.setScoreboardField(text, "sbd", "window.length", 4), /has no/);
});

test("setScoreboardField: cascade — empty monitor / match in_order cleans up match_key", () => {
  let text = ops.addScoreboard(ops.setDut(ops.newConfigText("s"), DUT), {
    name: "sbd", source: "cmd", monitor: "rsp", match: "out_of_order", matchKey: "id",
  });
  // match -> in_order also deletes match_key (schema: key only at out_of_order)
  let t2 = ops.setScoreboardField(text, "sbd", "match", "in_order");
  assert.deepEqual(ops.parseQuvm(t2).analysis.scoreboards[0], {
    name: "sbd", source: "cmd", monitor: "rsp",
  });
  // empty monitor (single-stream) deletes match + match_key at once
  let t3 = ops.setScoreboardField(text, "sbd", "monitor", undefined);
  assert.deepEqual(ops.parseQuvm(t3).analysis.scoreboards[0], {
    name: "sbd", source: "cmd",
  });
});

test("addProbe: flow map, width=1 omitted, coverage only when requested, duplicate refused", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.addProbe(text, { name: "lvl", path: "u_fifo.level", width: 3 });
  assert.deepEqual(ops.parseQuvm(text).probes[0], {
    name: "lvl", path: "u_fifo.level", width: 3,
  });
  assert.ok(/- \{ ?name: lvl/.test(text), `the probe is not flow style:\n${text}`);
  // width 1 = the QuickUVM default -> omitted; coverage only when requested
  text = ops.addProbe(text, { name: "busy", path: "u_ctl.busy", width: 1, coverage: true });
  assert.deepEqual(ops.parseQuvm(text).probes[1], {
    name: "busy", path: "u_ctl.busy", coverage: true,
  });
  assert.throws(
    () => ops.addProbe(text, { name: "lvl", path: "x" }),
    /already exists/
  );
});

test("addProbe: the modelled fields (enum/type/packed_dims/struct/real/clock) round-trip (§1.8)", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.addProbe(text, {
    name: "state",
    path: "u_core.state_q",
    width: 3,
    enum: { IDLE: 0, RUN: 1 },
    type: "state_e",
    packed_dims: [2, 4],
    struct: [{ name: "a", width: 8 }],
    real: true,
    clock: "fast",
    coverage: true,
  });
  assert.deepEqual(ops.parseQuvm(text).probes[0], {
    name: "state",
    path: "u_core.state_q",
    width: 3,
    enum: { IDLE: 0, RUN: 1 },
    type: "state_e",
    packed_dims: [2, 4],
    struct: [{ name: "a", width: 8 }],
    real: true,
    clock: "fast",
    coverage: true,
  });
  // absent/false fields stay absent: a plain probe is byte-identical to before the fix
  text = ops.addProbe(text, { name: "busy", path: "u.busy", real: false, clock: undefined });
  assert.deepEqual(ops.parseQuvm(text).probes[1], { name: "busy", path: "u.busy" });
});

test("removeProbe: deletes by name, cleans up the empty list, idempotent", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.addProbe(text, { name: "lvl", path: "u.lvl", width: 3 });
  text = ops.addProbe(text, { name: "busy", path: "u.busy" });
  text = ops.removeProbe(text, "lvl");
  assert.deepEqual(ops.parseQuvm(text).probes.map((p) => p.name), ["busy"]);
  // the last one -> the `probes` key disappears (unlike `analysis`, the absence
  // of the `probes` list is byte-identical for the generator — see keepAnalysis)
  text = ops.removeProbe(text, "busy");
  assert.equal(ops.parseQuvm(text).probes, undefined);
  assert.ok(!/probes:/.test(text), `the empty list was not cleaned up:\n${text}`);
  // idempotent: missing target -> original byte-identical text
  const fix = ops.setDut(ops.newConfigText("s"), DUT);
  assert.equal(ops.removeProbe(fix, "nope"), fix);
});

test("addConnections: flow, dedup on (from,to), byte-identical no-op", () => {
  let text = "project: {name: sys}\nlayout: packaged\nsubenvs:\n  - {name: p1, config: p.yaml}\n  - {name: c1, config: c.yaml}\n";
  text = ops.addConnections(text, [{ from: "p1.dout", to: "c1.din" }]);
  assert.deepEqual(ops.parseQuvm(text).connections, [{ from: "p1.dout", to: "c1.din" }]);
  assert.ok(/- \{ ?from: p1.dout/.test(text), `the connection is not flow style:\n${text}`);
  // idempotent per pair: the same (from,to) is not duplicated -> unchanged text
  assert.equal(ops.addConnections(text, [{ from: "p1.dout", to: "c1.din" }]), text);
  // a new pair is added
  text = ops.addConnections(text, [{ from: "p1.dout", to: "c1.din" }, { from: "c1.dout", to: "p1.din" }]);
  assert.deepEqual(ops.parseQuvm(text).connections.length, 2);
});

test("removeConnection: deletes the pair, cleans up the empty list, idempotent", () => {
  let text = ops.addConnections(
    "project: {name: sys}\nlayout: packaged\nsubenvs: [{name: p1, config: p.yaml}, {name: c1, config: c.yaml}]\n",
    [{ from: "p1.dout", to: "c1.din" }]
  );
  const before = text;
  text = ops.removeConnection(text, "p1.dout", "c1.din");
  assert.equal(ops.parseQuvm(text).connections, undefined); // the last one -> the key disappears
  // idempotent: missing pair -> original byte-identical text
  assert.equal(ops.removeConnection(text, "nope", "nope"), text);
  // no-op when the pair does not match
  assert.equal(ops.removeConnection(before, "x.a", "y.b"), before);
});

test("docs/08 R11 review: parseQuvm mirrors the canonical src/dst keys into from/to; the text mutations read both", () => {
  const text = "subenvs:\n  - { name: p, config: p.yaml }\n  - { name: c, config: c.yaml }\nconnections:\n  - { src: p.q, dst: c.d }\n";
  const cfg = ops.parseQuvm(text);
  assert.deepEqual(cfg.connections, [{ src: "p.q", dst: "c.d", from: "p.q", to: "c.d" }]);
  assert.equal(ops.addConnections(text, [{ from: "p.q", to: "c.d" }]), text, "already there under src/dst: a no-op");
  const out = ops.removeConnection(text, "p.q", "c.d");
  assert.ok(!/p\.q/.test(out), "removed by the mirrored pair");
});

test("setAgentActive: a hand-written `active: true` is deleted by the reset (docs/08 R16)", () => {
  const text = "agents:\n  - name: cmd\n    active: true\n    ports: {}\n";
  const out = ops.setAgentActive(text, "cmd", true);
  assert.ok(!/active:/.test(out), "the key is gone: the idempotence is on the key, not the value");
  assert.equal(ops.setAgentActive(out, "cmd", true), out, "idempotent once canonical");
  assert.equal(ops.setAgentActive(text, "cmd", false).includes("active: false"), true);
});

test("setAgentActive: passive writes active:false, active deletes the key, idempotent no-op", () => {
  let text = ops.createAgent(ops.setDut(ops.newConfigText("s"), DUT), {
    name: "cons", inputs: [{ name: "din", width: 8 }], outputs: [],
  });
  // -> passive
  text = ops.setAgentActive(text, "cons", false);
  assert.equal(ops.parseQuvm(text).agents[0].active, false);
  // byte-identical no-op when already passive
  assert.equal(ops.setAgentActive(text, "cons", false), text);
  // -> active deletes the key (the QuickUVM default)
  text = ops.setAgentActive(text, "cons", true);
  assert.equal(ops.parseQuvm(text).agents[0].active, undefined);
  assert.ok(!/active:/.test(text), `active was not deleted:\n${text}`);
  // nonexistent agent -> throws
  assert.throws(() => ops.setAgentActive(text, "nope", false), /does not exist/);
});

// file for manual inspection, useful for debugging
writeFileSync(join(outDir, "sample.yaml"),
  ops.ignorePorts(
    ops.createAgent(ops.setDut(ops.newConfigText("demo"), DUT), {
      name: "drv",
      inputs: [{ name: "din", width: 8 }],
      outputs: [{ name: "sum", width: 8 }],
    }),
    ["scan_en"]
  ));
console.log(`\n(generated sample:${join(outDir, "sample.yaml")})`);

// --- the host's agent-field gate must cover EVERY AgentField -------------------
// `emit_when` shipped in the type, the defaults and the inspector while the host's
// hand-written allow-list still lacked it: the edit was dropped without a word and
// the control looked like it reset itself. AGENT_FIELDS is now derived from
// AGENT_DEFAULTS, and this pins BOTH halves: the list is complete, and a write
// through it actually lands.
test("AGENT_FIELDS covers every writable agent field, emit_when included", () => {
  assert.ok(ops.AGENT_FIELDS.includes("emit_when"), "emit_when missing from the gate");
  for (const f of ["mode", "respond", "request_valid", "replicas", "clock", "reset"]) {
    assert.ok(ops.AGENT_FIELDS.includes(f), `${f} missing from the gate`);
  }
  // no stray entries: `active` goes through setAgentActive, not setAgentField
  assert.ok(!ops.AGENT_FIELDS.includes("active"), "active must not be an AgentField");
});

test("setAgentField writes emit_when, and the default deletes it", () => {
  let t = ops.newConfigText("d");
  t = ops.setDut(t, {
    module: "d", clock: "clk", reset: "rst_n",
    resetActiveLow: true, combinational: false,
  });
  t = ops.createAgent(t, {
    name: "pkt",
    inputs: [{ name: "in_valid", width: 1 }],
    outputs: [{ name: "out0_valid", width: 1 }],
  });
  const set = ops.setAgentField(t, "pkt", "emit_when", "in_valid");
  assert.match(set, /emit_when: in_valid/, "emit_when was not written");
  // "— every cycle —" is the empty value: it must REMOVE the key, not write ""
  const cleared = ops.setAgentField(set, "pkt", "emit_when", "");
  assert.ok(!cleared.includes("emit_when"), "clearing must delete the key");
});
test("addAgentPorts: appends on each side, skips what the agent has, no-op stays byte-identical", () => {
  const t = ops.createAgent(ops.newConfigText("demo"), {
    name: "drv",
    inputs: [{ name: "din", width: 8 }],
    outputs: [],
  });
  const t2 = ops.addAgentPorts(t, "drv", {
    inputs: [{ name: "din", width: 8 }, { name: "en", width: 1 }],
    outputs: [{ name: "sum", width: 8 }],
    inouts: [{ name: "sda", width: 1 }],
  });
  const a = ops.parseQuvm(t2).agents[0];
  assert.deepEqual(a.ports.inputs, [{ name: "din", width: 8 }, { name: "en" }], "din kept once, en appended");
  assert.deepEqual(a.ports.outputs, [{ name: "sum", width: 8, randomize: false }]);
  assert.deepEqual(a.ports.inouts, [{ name: "sda" }], "inouts created on demand, no randomize");
  assert.match(t2, /\{ name: en \}/, "flow style, like createAgent");
  // nothing to add: the ORIGINAL text, not a re-serialization
  assert.equal(ops.addAgentPorts(t2, "drv", { inputs: [{ name: "en", width: 1 }], outputs: [] }), t2);
  assert.throws(() => ops.addAgentPorts(t2, "nope", { inputs: [{ name: "x", width: 1 }], outputs: [] }), /nope/);
});
test("materializeAnalysis: writes the kept inferred set, {} when nothing is kept, no-op on a declared bench", () => {
  const t = ops.createAgent(ops.newConfigText("demo"), {
    name: "pkt", inputs: [{ name: "din", width: 8 }], outputs: [],
  });
  const both = ops.materializeAnalysis(t, { scoreboards: [{ name: "sbd", source: "pkt" }], coverage: ["pkt"] });
  const cfg = ops.parseQuvm(both);
  assert.deepEqual(cfg.analysis.scoreboards, [{ name: "sbd", source: "pkt" }]);
  assert.deepEqual(cfg.analysis.coverage, ["pkt"]);
  assert.match(both, /- \{ name: sbd, source: pkt \}/, "flow style, like addScoreboard");
  assert.match(both, /coverage: \[ pkt \]/, "flow style, like addCoverage");
  // the sharp edge of docs/07: nothing kept = declared mode with nothing wired
  const none = ops.materializeAnalysis(t, { scoreboards: [], coverage: [] });
  assert.match(none, /analysis: \{\}/);
  assert.deepEqual(ops.parseQuvm(none).analysis, {});
  // the other member of a pair stays absent (it is no longer generated)
  const sbOnly = ops.parseQuvm(ops.materializeAnalysis(t, { scoreboards: [{ name: "sbd", source: "pkt", monitor: "rsp", match: "out_of_order" }], coverage: [] }));
  assert.deepEqual(sbOnly.analysis, { scoreboards: [{ name: "sbd", source: "pkt", monitor: "rsp", match: "out_of_order" }] });
  // declared already: byte-identical, no phantom edit
  assert.equal(ops.materializeAnalysis(both, { scoreboards: [], coverage: [] }), both);
  // `analysis:` with no value is implicit (the scene draws ghosts): it is written
  const nullKey = ops.materializeAnalysis(t + "analysis:\n", { scoreboards: [], coverage: ["pkt"] });
  assert.deepEqual(ops.parseQuvm(nullKey).analysis, { coverage: ["pkt"] });
});
test("renameAgent: the name, its conventional interface/seq_item and every reference follow; cross-block endpoints, hand-written names and a missing agent do not", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, { name: "cmd", inputs: [{ name: "din", width: 8 }], outputs: [] });
  text = ops.createAgent(text, { name: "rsp", inputs: [], outputs: [{ name: "dout", width: 8 }] });
  text = ops.addCoverage(text, "cmd");
  text = ops.addScoreboard(text, { name: "sbd", source: "cmd", monitor: "rsp" });
  text = ops.addScoreboard(text, { name: "x", source: "u_a.cmd" }); // a CHILD's agent (cross-block)
  text = ops.addVirtualSequence(text, {
    name: "smoke", mode: "parallel",
    steps: [{ agent: "cmd", sequence: "cmd_seq" }, { agent: "rsp", sequence: "rsp_seq" }],
  });
  const out = ops.renameAgent(text, "cmd", "req");
  const cfg = ops.parseQuvm(out);
  assert.deepEqual(cfg.agents.map((a) => a.name), ["req", "rsp"]);
  assert.equal(cfg.agents[0].interface, "req_if", "the conventional interface name follows");
  assert.equal(cfg.agents[0].sequence_item, "req_seq_item");
  assert.deepEqual(cfg.analysis.coverage, ["req"]);
  assert.deepEqual(cfg.analysis.scoreboards.map((s) => [s.source, s.monitor]), [["req", "rsp"], ["u_a.cmd", undefined]]);
  assert.deepEqual(cfg.virtual_sequences[0].body.map((s) => s.agent), ["req", "rsp"]);
  // the DEFAULT sequence's name is derived from the agent's (`<agent>_seq`), so it
  // follows the rename: left as `cmd_seq`, quick-uvm refuses the step ("not a
  // library sequence of agent 'req' (nor its default)" — second review, D28).
  // This line used to assert the opposite ("sequence names are the user's"),
  // which holds for a LIBRARY sequence — see the review test below.
  assert.deepEqual(cfg.virtual_sequences[0].body.map((s) => s.sequence), ["req_seq", "rsp_seq"]);
  // a rich coverage entry and the RAL bus agent follow too
  const rich = text.replace("coverage: [ cmd ]", "coverage:\n    - { agent: cmd, coverpoints: [] }") + "register_model:\n  package: p\n  block: b\n  bus_agent: cmd\n";
  const rcfg = ops.parseQuvm(ops.renameAgent(rich, "cmd", "req"));
  assert.equal(rcfg.analysis.coverage[0].agent, "req");
  assert.equal(rcfg.register_model.bus_agent, "req");
  // a hand-written interface name is not the convention: left alone
  const custom = text.replace("interface: cmd_if", "interface: my_if");
  assert.equal(ops.parseQuvm(ops.renameAgent(custom, "cmd", "req")).agents[0].interface, "my_if");
  assert.equal(ops.renameAgent(text, "nope", "x"), text, "missing agent: byte-identical");
  assert.equal(ops.renameAgent(text, "cmd", "cmd"), text, "same name: byte-identical");
  assert.throws(() => ops.renameAgent(text, "cmd", "rsp"), /already exists/);
  // the review's gaps: tests[].sequence.agent, a boundary agent's `<agent>.<port>`
  // endpoints in connections and cross-block scoreboards, and a VIP reference
  const hybrid = text.replace("tests:\n  - { name: s_test }", "tests:\n  - { name: t1, sequence: { agent: cmd, name: cmd_burst } }") +
    "subenvs:\n  - { name: u_b, config: b.yaml }\n" +
    "connections:\n  - { from: cmd.dout, to: u_b.din }\n  - { from: u_b.q, to: cmd.din }\n";
  const hcfg = ops.parseQuvm(ops.renameAgent(hybrid, "cmd", "req"));
  assert.equal(hcfg.tests[0].sequence.agent, "req");
  assert.deepEqual(hcfg.connections, [{ from: "req.dout", to: "u_b.din" }, { from: "u_b.q", to: "req.din" }]);
  const boundary = text.replace("source: u_a.cmd", "source: cmd.pkt");
  assert.equal(ops.parseQuvm(ops.renameAgent(boundary, "cmd", "req")).analysis.scoreboards[1].source, "req.pkt");
  const vip = ops.addVipAgent(ops.setDut(ops.newConfigText("s"), DUT), "io", "../vip/io.qvip");
  assert.throws(() => ops.renameAgent(vip, "io", "io2"), /VIP reference/);
});

test("renameScoreboardAt: duplicates are renamed by ordinal, not by the first of that name", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, { name: "cmd", inputs: [{ name: "din", width: 8 }], outputs: [] });
  const dup = text + "analysis:\n  scoreboards:\n    - { name: x, source: cmd }\n    - { name: x, source: cmd, monitor: cmd }\n    - { name: z, source: cmd }\n";
  const second = ops.parseQuvm(ops.renameScoreboardAt(dup, 1, "y")).analysis.scoreboards;
  assert.deepEqual(second.map((s) => s.name), ["x", "y", "z"], "the SECOND entry (sb:x#2) is the one renamed");
  assert.equal(second[1].monitor, "cmd", "and it keeps its own fields");
  assert.equal(ops.renameScoreboardAt(dup, 5, "y"), dup, "out of range: byte-identical");
  assert.equal(ops.renameScoreboardAt(dup, 0, "x"), dup, "same name: byte-identical");
  assert.throws(() => ops.renameScoreboardAt(dup, 2, "x"), /already exists/, "another entry's name is taken");
});

test("renameScoreboard / renameSubenv: the key, and for a subenv the endpoints that carry its name", () => {
  let text = ops.setDut(ops.newConfigText("s"), DUT);
  text = ops.createAgent(text, { name: "cmd", inputs: [{ name: "din", width: 8 }], outputs: [] });
  text = ops.addScoreboard(text, { name: "sbd", source: "cmd" });
  text = ops.addScoreboard(text, { name: "sb2", source: "cmd" });
  assert.deepEqual(ops.parseQuvm(ops.renameScoreboard(text, "sbd", "main")).analysis.scoreboards.map((s) => s.name), ["main", "sb2"]);
  assert.equal(ops.renameScoreboard(text, "zz", "q"), text);
  assert.throws(() => ops.renameScoreboard(text, "sbd", "sb2"), /already exists/);
  const y = ops.newConfigText("s") +
    "layout: packaged\nsubenvs:\n  - { name: u_a, config: a.yaml }\n  - { name: u_b, config: b.yaml }\n" +
    "connections:\n  - { from: u_a.dout, to: u_b.din }\n" +
    "analysis:\n  scoreboards:\n    - { name: x, source: u_a.cmd, monitor: u_b.cmd }\n";
  const r = ops.parseQuvm(ops.renameSubenv(y, "u_a", "prod"));
  assert.deepEqual(r.subenvs.map((s) => s.name), ["prod", "u_b"]);
  assert.deepEqual(r.connections, [{ from: "prod.dout", to: "u_b.din" }]);
  assert.deepEqual([r.analysis.scoreboards[0].source, r.analysis.scoreboards[0].monitor], ["prod.cmd", "u_b.cmd"]);
  assert.equal(ops.renameSubenv(y, "u_zz", "q"), y);
  assert.throws(() => ops.renameSubenv(y, "u_a", "u_b"), /already exists/);
  // a boundary agent in the block's domain (`block:`, quick-uvm 1.8.0) follows
  // it — left behind, quick-uvm refuses it (review of D33)
  const yb = y + "agents:\n  - { name: h, interface: h_if, sequence_item: h_item, block: u_a }\n" +
    "  - { name: g, interface: g_if, sequence_item: g_item, block: u_b }\n";
  assert.deepEqual(ops.parseQuvm(ops.renameSubenv(yb, "u_a", "prod")).agents.map((a) => a.block), ["prod", "u_b"]);
});
test("docs/08 R8: quvmParseError — null on a valid config, the FIRST syntax error with its line otherwise", () => {
  assert.equal(ops.quvmParseError("dut:\n  name: adder\nagents:\n  - name: cmd\n"), null);
  assert.equal(ops.quvmParseError(""), null, "an empty file is empty, not invalid");
  assert.equal(ops.quvmParseError("# only a comment\n"), null);
  // a tab used for indentation, on line 2
  const tab = ops.quvmParseError("dut:\n\tname: adder\n");
  assert.ok(tab, "a tab indent is a YAML error");
  assert.equal(tab.line, 2);
  assert.ok(!/at line \d+, column/.test(tab.message), "the parser's own position tail is cut: " + tab.message);
  assert.ok(!tab.message.includes("\n"), "one line");
  assert.ok(tab.message.length > 0);
  // an unclosed flow sequence further down
  const flow = ops.quvmParseError("dut:\n  name: adder\nagents:\n  - {name: cmd\ntests: []\n");
  assert.ok(flow && flow.line >= 4, "reported at or after the line that opens it: " + JSON.stringify(flow));
  // two errors: only the first is reported (the later ones are usually its echoes)
  const two = ops.quvmParseError("a: [1\nb: }\n");
  assert.ok(two && two.line === 1 || two.line === 2);
});

test("docs/08 R8: quvmParseError — a top level that is not a mapping is not a configuration", () => {
  assert.deepEqual(ops.quvmParseError("- a\n- b\n"), {
    message: "the top level must be a mapping (key: value)",
    line: 1,
  });
  assert.ok(ops.quvmParseError("just a sentence\n"));
  assert.ok(ops.quvmParseError("42\n"));
  // parseQuvm still answers with what it could read — the view draws that,
  // the error says it is partial
  const broken = "dut:\n  name: adder\nagents:\n  - {name: cmd\n";
  assert.equal(ops.parseQuvm(broken).dut?.name, "adder", "the readable part survives");
  assert.ok(ops.quvmParseError(broken));
});

test("docs/08 R8: quvmParseError — valid YAML whose shape no reader can walk (a bare dash, a non-list)", () => {
  // a bare "-" typed as the start of a new entry parses — to null
  const bare = "dut:\n  name: adder\nagents:\n  - name: cmd\n  -\n";
  assert.deepEqual(ops.quvmParseError(bare), { message: "agents: entry 2 is empty", line: 5 });
  assert.deepEqual(ops.quvmParseError("agents: foo\n"), { message: "agents must be a list", line: 1 });
  assert.deepEqual(ops.quvmParseError("agents:\n  name: a\n"), { message: "agents must be a list", line: 2 });
  assert.deepEqual(
    ops.quvmParseError("agents:\n  - name: a\nanalysis:\n  scoreboards:\n    - name: s\n      source: a\n    - just text\n"),
    { message: "analysis.scoreboards: entry 2 is not a mapping (key: value)", line: 7 }
  );
  for (const key of ["subenvs", "connections", "probes", "virtual_sequences", "tests"]) {
    assert.ok(ops.quvmParseError(key + ":\n  -\n"), key + ": a null entry is reported");
    assert.equal(ops.quvmParseError(key + ": []\n"), null, key + ": an empty list is fine");
    assert.equal(ops.quvmParseError(key + ":\n"), null, key + ": a key with no value is fine");
  }
  // what the generator accepts is NOT reported: a list of names, a mapping section
  assert.equal(ops.quvmParseError("analysis:\n  coverage: [cmd, rsp]\n"), null);
  assert.equal(ops.quvmParseError("analysis: {}\n"), null);
  assert.equal(ops.quvmParseError("analysis:\n"), null);
  // parseQuvm no longer answers {} for a non-list "connections" (its own catch
  // swallowed the iteration error and the DUT and agents went with it)
  const c = ops.parseQuvm("dut:\n  name: adder\nagents:\n  - name: cmd\nconnections: 5\n");
  assert.equal(c.dut?.name, "adder");
  assert.equal(c.agents?.length, 1);
});

test("docs/08 R9: one field folded over several agents is ONE text change, comments kept, no-op byte-identical", () => {
  const y = [
    "# bench",
    "agents:",
    "  - name: cmd   # drives",
    "    interface: cmd_if",
    "  - name: rsp",
    "    active: false",
    "  - name: aux",
    "    active: true   # hand-written default",
    "",
  ].join("\n");
  // the host's fold: targets.reduce((acc, n) => op(acc, n), text)
  const fold = (text, names, op) => names.reduce((acc, n) => op(acc, n), text);
  const passive = fold(y, ["cmd", "rsp", "aux"], (t, n) => ops.setAgentActive(t, n, false));
  assert.deepEqual(ops.parseQuvm(passive).agents.map((a) => a.active), [false, false, false]);
  assert.ok(passive.includes("# drives") && passive.includes("# bench"), "comments survive the fold");
  // back to active: every `active` key goes (true is the default, written nowhere)
  const active = fold(passive, ["cmd", "rsp", "aux"], (t, n) => ops.setAgentActive(t, n, true));
  assert.deepEqual(ops.parseQuvm(active).agents.map((a) => "active" in a), [false, false, false]);
  // already what was asked: the fold returns the SAME text (no WorkspaceEdit at all)
  assert.equal(fold(passive, ["cmd", "rsp", "aux"], (t, n) => ops.setAgentActive(t, n, false)), passive);
  // another bulk field, and its reset
  const macros = fold(y, ["cmd", "rsp"], (t, n) => ops.setAgentField(t, n, "seq_item_style", "field_macros"));
  assert.deepEqual(ops.parseQuvm(macros).agents.map((a) => a.seq_item_style), ["field_macros", "field_macros", undefined]);
  assert.equal(
    ops.parseQuvm(fold(macros, ["cmd", "rsp"], (t, n) => ops.setAgentField(t, n, "seq_item_style", undefined))).agents[0].seq_item_style,
    undefined
  );
});

test("R24 resetAsList: the single reset as a ONE-entry list, named after dut.reset, polarity kept", () => {
  const base = ops.setDut(ops.newConfigText("d"), {
    module: "d", clock: "clk", reset: "rst", resetActiveLow: false, combinational: false,
  });
  // what setDut writes (D25): the testbench top drives the reset
  assert.deepEqual(ops.parseQuvm(base).reset, { active_low: false, external: true });
  const listed = ops.resetAsList(base);
  assert.deepEqual(ops.parseQuvm(listed).reset, [{ name: "rst", active_low: false }]);
  assert.equal(ops.parseQuvm(listed).dut.reset, "rst", "dut.reset now names the entry");
  assert.equal(ops.resetAsList(listed), listed, "already a list: the same text");
  // an active-low reset: `external: true` is DROPPED by the conversion (a list
  // is always top-driven), so the entry is just the name
  const low = ops.setDut(ops.newConfigText("d"), {
    module: "d", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false,
  });
  assert.deepEqual(ops.parseQuvm(low).reset, { external: true });
  assert.deepEqual(ops.parseQuvm(ops.resetAsList(low)).reset, [{ name: "rst_n" }]);
  // ... and the old shape (no `reset:` block at all) converts the same way
  const bare = ops.setResetDomainField(low, "rst_n", "external", false);
  assert.equal(ops.parseQuvm(bare).reset, undefined);
  assert.deepEqual(ops.parseQuvm(ops.resetAsList(bare)).reset, [{ name: "rst_n" }]);
  // the round trip: collapsing the one-entry list gives the top-driven mapping back
  assert.deepEqual(ops.parseQuvm(ops.collapseResets(ops.resetAsList(low))).reset, { external: true });
  // the list composes with the domain mutations (the template's fold)
  const two = ops.setResetDomainField(ops.addResetDomain(ops.resetAsList(low), "b_rst_n"), "b_rst_n", "clock", "b_clk");
  assert.deepEqual(ops.parseQuvm(two).reset, [{ name: "rst_n" }, { name: "b_rst_n", clock: "b_clk" }]);
  // no reset: nothing to declare
  const none = ops.setDut(ops.newConfigText("d"), {
    module: "d", clock: "clk", reset: null, resetActiveLow: true, combinational: false,
  });
  assert.equal(ops.resetAsList(none), none);
  // an AGENT-driven reset (the port is one of an agent's ports) cannot become a
  // list entry: the domain would be a tb_top net of the same name, which
  // quick-uvm refuses — the same wall as addResetDomain
  const driven = ops.setDut(
    ops.createAgent(ops.newConfigText("d"), {
      name: "a", inputs: [{ name: "din", width: 8 }, { name: "rst_n", width: 1 }], outputs: [],
    }),
    { module: "d", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false }
  );
  assert.equal(ops.parseQuvm(driven).reset, undefined, "an agent drives it: no external");
  assert.throws(() => ops.resetAsList(driven), /driven by an agent/);
});

test('docs/07 "Interim": the first analysis entry with what inference provided is a FOLD of the gestures', () => {
  let base = ops.createAgent(ops.newConfigText("buf"), {
    name: "cmd", inputs: [{ name: "d", width: 8 }], outputs: [{ name: "q", width: 8 }],
  });
  base = ops.createAgent(base, { name: "rsp", inputs: [{ name: "r" }], outputs: [{ name: "v" }] });
  const sb = { name: "pkt_sb", source: "cmd", monitor: "rsp", match: "out_of_order", matchKey: "v" };

  // the tutorial's case: the inferred scoreboard (same source) is replaced, its
  // coverage kept — byte for byte what "add scoreboard" then "add coverage" write
  const kept = ops.addScoreboardKeeping(base, sb, { scoreboards: [], coverage: ["cmd"] });
  assert.equal(kept, ops.addCoverage(ops.addScoreboard(base, sb), "cmd"));
  assert.deepEqual(ops.parseQuvm(kept).analysis.coverage, ["cmd"]);

  // another source: the inferred scoreboard stays beside the new one. The NEW
  // entry is FIRST — a drop gesture gives its drop point to the first node of the
  // kind that was not there before, and that must be the one the user created —
  // and the resolved entry's default `match: in_order` is not written
  const other = ops.addScoreboardKeeping(
    base,
    { name: "rsp_sb", source: "rsp" },
    { scoreboards: [{ name: "sbd", source: "cmd", match: "in_order" }], coverage: ["cmd"] }
  );
  assert.deepEqual(ops.parseQuvm(other).analysis, {
    scoreboards: [{ name: "rsp_sb", source: "rsp" }, { name: "sbd", source: "cmd" }],
    coverage: ["cmd"],
  });
  assert.equal(
    other,
    ops.addCoverage(
      ops.addScoreboard(ops.addScoreboard(base, { name: "rsp_sb", source: "rsp" }), { name: "sbd", source: "cmd" }),
      "cmd"
    )
  );

  // coverage as the first entry: the new collector first, then the inferred one
  // and the scoreboard
  const cov = ops.addCoverageKeeping(base, "rsp", {
    scoreboards: [{ name: "sbd", source: "cmd" }], coverage: ["cmd"],
  });
  assert.deepEqual(ops.parseQuvm(cov).analysis, {
    coverage: ["rsp", "cmd"],
    scoreboards: [{ name: "sbd", source: "cmd" }],
  });
  assert.equal(cov, ops.addScoreboard(ops.addCoverage(ops.addCoverage(base, "rsp"), "cmd"), { name: "sbd", source: "cmd" }));
  // the agent the gesture names may be in the kept list too: once
  assert.deepEqual(
    ops.parseQuvm(ops.addCoverageKeeping(base, "cmd", { scoreboards: [], coverage: ["cmd"] })).analysis.coverage,
    ["cmd"]
  );

  // nothing kept: exactly the plain mutations
  const none = { scoreboards: [], coverage: [] };
  assert.equal(ops.addScoreboardKeeping(base, sb, none), ops.addScoreboard(base, sb));
  assert.equal(ops.addCoverageKeeping(base, "rsp", none), ops.addCoverage(base, "rsp"));

  // `analysis:` with no value is implicit too (the scene and materializeAnalysis agree)
  const empty = base.replace(/\n*$/, "\nanalysis:\n");
  assert.equal(ops.parseQuvm(empty).analysis, null);
  assert.deepEqual(
    ops.parseQuvm(ops.addScoreboardKeeping(empty, { name: "s", source: "rsp" }, {
      scoreboards: [{ name: "sbd", source: "cmd" }], coverage: ["cmd"],
    })).analysis,
    { scoreboards: [{ name: "s", source: "rsp" }, { name: "sbd", source: "cmd" }], coverage: ["cmd"] }
  );

  // ... and the plain mutations no longer THROW on it ("Expected YAML collection
  // at analysis" — setIn cannot descend into a null scalar). The key keeps its
  // place and its comment.
  const placed = "analysis: # to fill in\n" + base;
  for (const out of [ops.addCoverage(placed, "cmd"), ops.addScoreboard(placed, { name: "s", source: "cmd" })]) {
    assert.match(out, /^analysis:/, "the key stays where the user put it");
    assert.match(out, /^analysis: # to fill in\n/, "its comment stays on the key's line");
    assert.equal(ops.parseQuvm(out).agents.length, 2);
  }
  assert.deepEqual(ops.parseQuvm(ops.addCoverage(placed, "cmd")).analysis, { coverage: ["cmd"] });

  // the caller keeps the names apart: a new scoreboard named like a kept one is refused
  assert.throws(
    () => ops.addScoreboardKeeping(base, { name: "sbd", source: "rsp" }, {
      scoreboards: [{ name: "sbd", source: "cmd" }], coverage: [],
    }),
    /already exists/
  );
  // comments and unknown keys survive the fold
  const noted = base.replace("agents:", "# my agents\nagents:");
  assert.match(ops.addCoverageKeeping(noted, "rsp", { scoreboards: [{ name: "sbd", source: "cmd" }], coverage: [] }), /# my agents/);
});

test("analysis: short forms (Dec 2026): each is read the generator's way, and the add gestures no longer throw the library's sentence", () => {
  let base = ops.createAgent(ops.newConfigText("buf"), { name: "cmd", inputs: [{ name: "d", width: 8 }], outputs: [] });
  base = ops.createAgent(base, { name: "rsp", inputs: [{ name: "r" }], outputs: [] });
  const tail = (t) => base.replace(/\n*$/, "\n") + t;
  const sb = { name: "s", source: "cmd" };
  const keep = { scoreboards: [{ name: "sbd", source: "cmd" }], coverage: ["cmd"] };
  const keptAll = { scoreboards: [{ name: "s", source: "cmd" }, { name: "sbd", source: "cmd" }], coverage: ["cmd"] };
  // (the alias's anchor on a key the generator accepts as null: a test's vseq)
  const aliased = (t) => tail(t).replace("- { name: buf_test }", "- { name: buf_test, vseq: &n ~ }");
  assert.match(aliased(""), /vseq: &n ~/, "the base bench's test line changed: re-anchor the alias case");

  // a null in any spelling is IMPLICIT mode (quick-uvm 1.4.0 resolves each as
  // implicit; e2e scenario 17): the keeping fold keeps, materialize writes
  for (const [what, text] of [
    ["~", tail("analysis: ~\n")],
    ["an anchored null", tail("analysis: &a\n")],
    ["an alias of a null", aliased("analysis: *n\n")],
  ]) {
    assert.deepEqual(ops.parseQuvm(ops.addScoreboardKeeping(text, sb, keep)).analysis, keptAll, what);
    assert.deepEqual(ops.parseQuvm(ops.addCoverage(text, "rsp")).analysis, { coverage: ["rsp"] }, what);
    assert.deepEqual(
      ops.parseQuvm(ops.materializeAnalysis(text, keep)).analysis,
      { scoreboards: [{ name: "sbd", source: "cmd" }], coverage: ["cmd"] },
      what
    );
  }
  // the alias's anchor is left where it was: replacing the ALIAS changes no other key
  assert.equal(ops.parseQuvm(ops.addCoverage(aliased("analysis: *n\n"), "rsp")).tests[0].vseq, null);

  // `""` and `[]` are REFUSED by quick-uvm, and hold nothing: the gesture
  // declares its entry in a mapping (a file that generates, in declared mode —
  // nothing was inferred from a refused file, so nothing is kept)
  for (const [what, text] of [
    ["an empty string", tail('analysis: "" # later\n')],
    ["an empty list", tail("analysis: []\n")],
    ["an alias of an empty string", aliased("analysis: *n\n").replace("vseq: &n ~", "vseq: &n ''")],
  ]) {
    assert.deepEqual(ops.parseQuvm(ops.addScoreboard(text, sb)).analysis, { scoreboards: [sb] }, what);
    assert.deepEqual(ops.parseQuvm(ops.addCoverage(text, "rsp")).analysis, { coverage: ["rsp"] }, what);
    assert.deepEqual(ops.parseQuvm(ops.addScoreboardKeeping(text, sb, keep)).analysis, { scoreboards: [sb] }, what);
    assert.equal(ops.materializeAnalysis(text, keep), text, `${what}: no inferred set to write`);
  }
  // the placeholder's comment stays on the key's line — on the new mapping it
  // was printed after the mapping's last entry (the validation checklist of Dec 2026)
  assert.match(ops.addCoverage(tail('analysis: "" # later\n'), "rsp"), /\nanalysis: # later\n  coverage:/, "the comment survives, on its line");
  assert.match(ops.addCoverage(tail("analysis: [] # later\n"), "rsp"), /\nanalysis: # later\n  coverage:/);
  // ... and a second gesture leaves it there
  const twice = ops.addScoreboard(ops.addCoverage(tail('analysis: "" # later\n'), "rsp"), sb);
  assert.match(twice, /\nanalysis: # later\n  /, "a second gesture keeps it on the key's line");
  assert.equal(twice.match(/# later/g).length, 1);
  // a placeholder on a line of its own keeps its comment AFTER the ones above
  // it (review: the two swapped)
  for (const [text, re] of [
    [tail('analysis: # k\n  "" # v\n'), /\nanalysis: # k\n  # v\n  coverage:/],
    [tail('analysis:\n  # b\n  "" # v\n'), /\nanalysis:\n  # b\n  # v\n  coverage:/],
  ]) {
    assert.match(ops.addCoverage(text, "rsp"), re, JSON.stringify(text));
  }

  // a value with something in it is REFUSED, not overwritten
  for (const [text, re] of [
    [tail("analysis: [cmd]\n"), /analysis is a list, not a mapping — quick-uvm refuses/],
    [tail("analysis: cmd\n"), /analysis is the text "cmd", not a mapping/],
    [tail("analysis: 5\n"), /analysis is the value 5, not a mapping/],
  ]) {
    assert.throws(() => ops.addCoverage(text, "rsp"), re);
    assert.throws(() => ops.addScoreboard(text, sb), re);
    assert.equal(ops.materializeAnalysis(text, keep), text);
  }
  // a value another key shares through an anchor: refused with a sentence,
  // never the library's "Unresolved alias" (an anchored null aliased elsewhere),
  // never a write into the other key (an alias of a mapping)
  const sharedNull = tail("analysis: &a\n").replace("- { name: buf_test }", "- { name: buf_test, vseq: *a }");
  const moved = sharedNull.replace(/\nanalysis: &a\n$/, "\n").replace("tests:", "analysis: &a\ntests:");
  for (const text of [moved, aliased("analysis: *n\n").replace("vseq: &n ~", "x: &n { coverage: [cmd] }")]) {
    for (const f of [() => ops.addCoverage(text, "rsp"), () => ops.addScoreboard(text, sb)]) {
      assert.throws(f, /shared with another key through a YAML anchor/);
    }
  }
  assert.throws(() => ops.materializeAnalysis(moved, keep), /shared with another key through a YAML anchor/);
  // (review) an alias of the same NAME that points at an EARLIER anchor is no
  // user of analysis's: the anchor name re-used, the gesture goes through
  const reused = aliased("analysis: &n\n").replace("vseq: &n ~ }", "vseq: &n ~ }\n  - { name: t2, vseq: *n }");
  assert.match(reused, /vseq: \*n/);
  assert.deepEqual(ops.parseQuvm(ops.addCoverage(reused, "rsp")).analysis, { coverage: ["rsp"] });
  // (review) "already covered" writes nothing — not even on a shared mapping
  const sharedMap = tail("analysis: &m { coverage: [rsp] }\n").replace("- { name: buf_test }", "- { name: buf_test }\n  - { name: t2, vseq: *m }");
  const movedMap = sharedMap.replace(/\nanalysis: &m \{ coverage: \[rsp\] \}\n$/, "\n").replace("tests:", "analysis: &m { coverage: [rsp] }\ntests:");
  assert.equal(ops.addCoverage(movedMap, "rsp"), movedMap);
  assert.throws(() => ops.addCoverage(movedMap, "cmd"), /shared with another key/);
  // (review) a YAML 1.1 boolean is a value to the generator, not a text
  assert.throws(() => ops.addCoverage(tail("analysis: no\n"), "rsp"), /analysis is the value no, not a mapping/);
});

test('docs/07 "Interim": a plan made for an implicit text is NOT applied to one that declares analysis', () => {
  // the plan is computed, then a question waits (the name box, the modal) or a
  // Python process runs — and the text may have left implicit mode meanwhile
  let base = ops.createAgent(ops.newConfigText("buf"), {
    name: "cmd", inputs: [{ name: "d", width: 8 }], outputs: [],
  });
  base = ops.createAgent(base, { name: "rsp", inputs: [{ name: "r" }], outputs: [] });
  const keep = { scoreboards: [{ name: "sbd", source: "cmd" }], coverage: ["cmd"] };

  // the same gesture twice (two quick clicks): the second finds its own first
  // write — the plain mutation, whose "already there" is a no-op
  const once = ops.addCoverageKeeping(base, "rsp", keep);
  assert.equal(ops.addCoverageKeeping(once, "rsp", keep), once, "byte-identical: no second sbd, no throw");

  // the user declared an EMPTY list by hand meanwhile: nothing inferred is put back into it
  const declared = base.replace(/\n*$/, "\nanalysis:\n  scoreboards: []\n");
  assert.deepEqual(ops.parseQuvm(ops.addCoverageKeeping(declared, "rsp", keep)).analysis, {
    scoreboards: [], coverage: ["rsp"],
  });
  assert.deepEqual(
    ops.parseQuvm(ops.addScoreboardKeeping(declared, { name: "x", source: "rsp" }, keep)).analysis,
    { scoreboards: [{ name: "x", source: "rsp" }] }
  );
  // `analysis: {}` is declared mode with nothing wired — not implicit
  const braces = base.replace(/\n*$/, "\nanalysis: {}\n");
  assert.deepEqual(ops.parseQuvm(ops.addCoverageKeeping(braces, "rsp", keep)).analysis, { coverage: ["rsp"] });
});

test("addCoverage: an agent already covered returns the ORIGINAL text (the no-op invariant)", () => {
  // it returned the re-serialised document: on a hand-formatted file that is a
  // phantom edit — the spacing changes, a WorkspaceEdit is made, undo gains a step
  const hand = [
    "project: {name: x}",
    "agents:",
    "  - {name: cmd, interface: cmd_if, sequence_item: cmd_item, ports: {inputs: [{name: d}], outputs: []}}",
    "analysis:",
    "  coverage: [cmd,rsp]   # mine",
    "",
  ].join("\n");
  assert.equal(ops.addCoverage(hand, "cmd"), hand);
  assert.equal(ops.addCoverage(hand, "rsp"), hand);
  // a rich entry covers its agent too
  const rich = hand.replace("[cmd,rsp]   # mine", "[{agent: cmd, coverpoints: []}]");
  assert.equal(ops.addCoverage(rich, "cmd"), rich);
  assert.notEqual(ops.addCoverage(hand, "other"), hand, "a new agent is still added");
});

// ------------------------------------------- the sequence library (QuickUVM S2)

/** a bench with two agents: `a` (a plain, an enum and a constrained input) and `b` */
function seqBench() {
  let t = ops.setDut(ops.newConfigText("s"), DUT);
  t = ops.createAgent(t, {
    name: "a",
    inputs: [{ name: "x", width: 4 }, { name: "f", width: 2 }, { name: "c", width: 4 }],
    outputs: [{ name: "y", width: 4 }],
  });
  t = ops.setAgentPortField(t, "a", "f", "enum", { P: 0, Q: 1 });
  t = ops.setAgentPortField(t, "a", "c", "constraint", "c < 5");
  return ops.createAgent(t, { name: "b", inputs: [{ name: "bx", width: 4 }], outputs: [] });
}
const seqsOf = (text, agent) => ops.parseQuvm(text).agents.find((a) => a.name === agent).sequences;

test("addAgentSequence: flow entries, the defaults left out, one list per agent", () => {
  let t = seqBench();
  t = ops.addAgentSequence(t, "a", { name: "one", kind: "random", count: 1 });
  t = ops.addAgentSequence(t, "a", { name: "many", kind: "random", count: 100 });
  t = ops.addAgentSequence(t, "a", { name: "walk", kind: "incrementing", field: "x" });
  t = ops.addAgentSequence(t, "a", { name: "box", kind: "nested", steps: ["one", "many", "one"] });
  assert.deepEqual(seqsOf(t, "a"), [
    { name: "one", count: 1 },
    { name: "many" },
    { name: "walk", kind: "incrementing", field: "x" },
    { name: "box", kind: "nested", steps: ["one", "many", "one"] },
  ]);
  assert.match(t, /^ {6}- \{ name: one, count: 1 \}$/m, `not a one-line flow entry:\n${t}`);
  assert.match(t, /^ {6}- \{ name: box, kind: nested, steps: \[ one, many, one \] \}$/m);
  assert.equal(seqsOf(t, "b"), undefined, "the other agent got a library");
  assert.throws(() => ops.addAgentSequence(t, "nope", { name: "z", kind: "random" }), /does not exist/);
});

test("addAgentSequence: the shapes QuickUVM refuses are refused first", () => {
  const t = ops.addAgentSequence(seqBench(), "a", { name: "one", kind: "random" });
  const add = (spec) => () => ops.addAgentSequence(t, "a", spec);
  assert.throws(add({ name: "s", kind: "random", count: 0 }), />= 1/);
  assert.throws(add({ name: "s", kind: "incrementing" }), /needs the field/);
  assert.throws(add({ name: "s", kind: "incrementing", field: "f" }), /cannot be stepped/); // enum
  assert.throws(add({ name: "s", kind: "incrementing", field: "c" }), /cannot be stepped/); // constrained
  assert.throws(add({ name: "s", kind: "incrementing", field: "y" }), /cannot be stepped/); // sampled
  assert.throws(add({ name: "s", kind: "random", field: "x" }), /incrementing sequence only/);
  assert.throws(add({ name: "s", kind: "nested" }), /at least one step/);
  assert.throws(add({ name: "s", kind: "nested", steps: ["s"] }), /itself/);
  assert.throws(add({ name: "s", kind: "nested", steps: ["nope"] }), /not a plain sequence/);
  assert.throws(add({ name: "s", kind: "nested", steps: ["one"], count: 3 }), /no item count/);
  assert.throws(add({ name: "s", kind: "random", steps: ["one"] }), /nested sequence only/);
  assert.throws(add({ name: "s", kind: "sideways" }), /unknown kind/);
  // a nested sequence is not a step of another one (no cycles)
  const nested = ops.addAgentSequence(t, "a", { name: "n", kind: "nested", steps: ["one"] });
  assert.throws(
    () => ops.addAgentSequence(nested, "a", { name: "m", kind: "nested", steps: ["n"] }),
    /not a plain sequence/
  );
  assert.deepEqual(ops.incrementableFields(ops.parseQuvm(t).agents[0]), ["x"]);
  assert.deepEqual(ops.nestableSteps(ops.parseQuvm(nested).agents[0], "n"), ["one"]);
});

test("sequenceNameBlocker: the generated namespace, across agents (refused by quick-uvm too, since 1.6.0)", () => {
  let t = ops.addAgentSequence(seqBench(), "a", { name: "smoke", kind: "random" });
  t = ops.addTest(t, "nightly");
  t = ops.addVirtualSequence(t, { name: "both", mode: "parallel",
    steps: [{ agent: "a", sequence: "a_seq" }, { agent: "b", sequence: "b_seq" }] });
  t = ops.addScoreboard(t, { name: "chk", source: "a" });
  const no = (name, re) => assert.match(ops.sequenceNameBlocker(t, name) ?? "(accepted)", re, name);
  no("smoke", /agent "a" already has/); // the same name on ANOTHER agent is one file written twice
  assert.throws(() => ops.addAgentSequence(t, "b", { name: "smoke", kind: "random" }), /already has/);
  no("a_seq", /default sequence/);
  no("b_seq", /default sequence/);
  no("b_driver", /generates for agent "b"/);
  no("a_seq_item", /generates for agent "a"/);
  no("a_if", /generates for agent "a"/);
  no("nightly", /is a test/);
  no("s_test", /is a test/);
  no("both", /virtual sequence/);
  no("chk", /scoreboard/);
  no("soc_top_env", /for the DUT/);
  no("soc_top", /for the DUT/);
  no("begin", /keyword/);
  no("2fast", /not a SystemVerilog identifier/);
  assert.equal(ops.sequenceNameBlocker(t, "burst"), null);
  // with no `tests:` key QuickUVM generates `test1`
  const bare = ops.removeTest(ops.removeTest(t, "nightly"), "s_test");
  assert.equal(ops.parseQuvm(bare).tests, undefined);
  assert.match(ops.sequenceNameBlocker(bare, "test1"), /is a test/);
  // a VIP reference has no library of its own
  const vip = ops.addVipAgent(t, "io", "../vip/io.qvip");
  assert.throws(() => ops.addAgentSequence(vip, "io", { name: "z", kind: "random" }), /VIP reference/);
});

test("setAgentSequenceField: kind / count / field / steps with their cascades; a no-op is the ORIGINAL text", () => {
  let t = ops.addAgentSequence(seqBench(), "a", { name: "one", kind: "random", count: 3 });
  t = ops.addAgentSequence(t, "a", { name: "two", kind: "directed" });
  const get = (text, name) => seqsOf(text, "a").find((s) => s.name === name);
  // no-ops
  assert.equal(ops.setAgentSequenceField(t, "a", "one", "count", 3), t);
  assert.equal(ops.setAgentSequenceField(t, "a", "one", "kind", "random"), t);
  assert.equal(ops.setAgentSequenceField(t, "a", "one", "kind", ""), t, "empty = the default kind");
  // count: the default deletes the key
  assert.deepEqual(get(ops.setAgentSequenceField(t, "a", "one", "count", 100), "one"), { name: "one" });
  assert.deepEqual(get(ops.setAgentSequenceField(t, "a", "one", "count", ""), "one"), { name: "one" });
  assert.throws(() => ops.setAgentSequenceField(t, "a", "one", "count", 0), />= 1/);
  assert.throws(() => ops.setAgentSequenceField(t, "a", "one", "count", 1.5), />= 1/);
  // -> incrementing needs its field; leaving it drops the field
  assert.throws(() => ops.setAgentSequenceField(t, "a", "one", "kind", "incrementing"), /needs the field/);
  let inc = ops.setAgentSequenceField(t, "a", "one", "kind", "incrementing", { field: "x" });
  assert.deepEqual(get(inc, "one"), { name: "one", kind: "incrementing", count: 3, field: "x" });
  assert.throws(() => ops.setAgentSequenceField(inc, "a", "one", "field", "f"), /cannot be stepped/);
  inc = ops.setAgentSequenceField(inc, "a", "one", "kind", "directed");
  assert.deepEqual(get(inc, "one"), { name: "one", kind: "directed", count: 3 });
  // -> nested needs steps, loses its count; leaving it drops the steps
  assert.throws(() => ops.setAgentSequenceField(t, "a", "two", "kind", "nested"), /at least one step/);
  const nest = ops.setAgentSequenceField(t, "a", "two", "kind", "nested", { steps: ["one", "one"] });
  assert.deepEqual(get(nest, "two"), { name: "two", kind: "nested", steps: ["one", "one"] });
  assert.throws(() => ops.setAgentSequenceField(nest, "a", "two", "count", 5), /no item count/);
  assert.throws(() => ops.setAgentSequenceField(nest, "a", "two", "steps", []), /at least one step/);
  assert.throws(() => ops.setAgentSequenceField(nest, "a", "two", "steps", ["two"]), /itself/);
  // a STEP of a nested sequence cannot become nested
  assert.throws(
    () => ops.setAgentSequenceField(nest, "a", "one", "kind", "nested", { steps: ["two"] }),
    /is a step of two/
  );
  assert.deepEqual(
    get(ops.setAgentSequenceField(nest, "a", "two", "kind", "error"), "two"),
    { name: "two", kind: "error" }
  );
  assert.throws(() => ops.setAgentSequenceField(t, "a", "nope", "count", 5), /does not exist/);
  // a test's count override goes when the sequence it selects becomes nested
  let sel = ops.addTest(t, "t1");
  sel = ops.setTestSequence(sel, "t1", { agent: "a", name: "two", count: 7 });
  sel = ops.setAgentSequenceField(sel, "a", "two", "kind", "nested", { steps: ["one"] });
  assert.deepEqual(ops.parseQuvm(sel).tests.find((x) => x.name === "t1").sequence, { agent: "a", name: "two" });
  // a hand-written comment and an unknown key on the entry survive an edit
  const hand = t.replace("- { name: one, count: 3 }", "- { name: one, count: 3, mine: 1 } # keep");
  assert.notEqual(hand, t);
  const edited = ops.setAgentSequenceField(hand, "a", "one", "count", 9);
  assert.match(edited, /- \{ name: one, count: 9, mine: 1 \} # keep/, edited);
});

test("removeAgentSequence: the cascade (nested steps, vseq steps, test selectors); missing = ORIGINAL text", () => {
  let t = ops.addAgentSequence(seqBench(), "a", { name: "one", kind: "random" });
  t = ops.addAgentSequence(t, "a", { name: "two", kind: "random" });
  t = ops.addAgentSequence(t, "a", { name: "only_one", kind: "nested", steps: ["one", "one"] });
  t = ops.addAgentSequence(t, "a", { name: "mixed", kind: "nested", steps: ["one", "two", "one"] });
  t = ops.addAgentSequence(t, "b", { name: "bseq", kind: "random" });
  t = ops.addVirtualSequence(t, { name: "v_one", mode: "sequential", steps: [{ agent: "a", sequence: "one" }] });
  t = ops.addVirtualSequence(t, { name: "v_nested", mode: "sequential", steps: [{ agent: "a", sequence: "only_one" }] });
  t = ops.addVirtualSequence(t, { name: "v_mixed", mode: "parallel",
    steps: [{ agent: "a", sequence: "one" }, { agent: "b", sequence: "bseq" }] });
  for (const [name, f] of [
    ["t_one", (x) => ops.setTestSequence(x, "t_one", { agent: "a", name: "one", count: 4 })],
    ["t_nested", (x) => ops.setTestSequence(x, "t_nested", { agent: "a", name: "only_one" })],
    ["t_two", (x) => ops.setTestSequence(x, "t_two", { agent: "a", name: "two" })],
    ["t_vseq", (x) => ops.setTestField(x, "t_vseq", "vseq", "v_one")],
    ["t_vmixed", (x) => ops.setTestField(x, "t_vmixed", "vseq", "v_mixed")],
  ]) {
    t = f(ops.addTest(t, name));
  }
  assert.equal(ops.removeAgentSequence(t, "a", "nope"), t);
  assert.equal(ops.removeAgentSequence(t, "nope", "one"), t);
  assert.equal(ops.sequenceCascade(t, "a", "nope"), null);
  assert.deepEqual(ops.sequenceCascade(t, "a", "one"), {
    nestedEdited: ["mixed"],
    nestedRemoved: ["only_one"],
    tests: ["t_one", "t_nested"],
    vseqsEdited: ["v_mixed"],
    vseqsRemoved: ["v_one", "v_nested"],
    vseqTests: ["t_vseq"],
  });
  const out = ops.parseQuvm(ops.removeAgentSequence(t, "a", "one"));
  assert.deepEqual(out.agents[0].sequences, [{ name: "two" }, { name: "mixed", kind: "nested", steps: ["two"] }]);
  assert.deepEqual(out.virtual_sequences, [
    { name: "v_mixed", mode: "parallel", body: [{ agent: "b", sequence: "bseq" }] },
  ]);
  const byName = Object.fromEntries(out.tests.map((x) => [x.name, x]));
  assert.equal(byName.t_one.sequence, undefined);
  assert.equal(byName.t_nested.sequence, undefined);
  assert.deepEqual(byName.t_two.sequence, { agent: "a", name: "two" });
  assert.equal(byName.t_vseq.vseq, undefined);
  assert.equal(byName.t_vmixed.vseq, "v_mixed");
  // the last sequence takes the `sequences` key with it (absent == empty for the generator)
  const last = ops.removeAgentSequence(t, "b", "bseq");
  assert.equal("sequences" in ops.parseQuvm(last).agents[1], false);
  assert.equal(ops.parseQuvm(last).virtual_sequences.find((v) => v.name === "v_mixed").body.length, 1);
});

/** `replicas: 2` written BY HAND on an agent: on a bench with a second agent
 *  the gesture refuses it (quick-uvm 1.6.0 does, `replicasRefusal`), and the
 *  tests below need the shape to ask the OTHER walls about it */
function byHandReplicas(text, agent) {
  const doc = YAML.parseDocument(text);
  const list = doc.get("agents");
  const entry = list.items.find((a) => a.get("name") === agent);
  entry.set("replicas", 2);
  return doc.toString();
}

test("setTestSequence: exclusive with vseq, the walls of the selector, the no-op invariant", () => {
  let t = ops.addAgentSequence(seqBench(), "a", { name: "one", kind: "random" });
  t = ops.addAgentSequence(t, "a", { name: "box", kind: "nested", steps: ["one"] });
  t = ops.addVirtualSequence(t, { name: "v", mode: "sequential", steps: [{ agent: "a", sequence: "one" }] });
  t = ops.addTest(t, "t1");
  const test1 = (text) => ops.parseQuvm(text).tests.find((x) => x.name === "t1");
  const sel = ops.setTestSequence(t, "t1", { agent: "a", name: "one" });
  assert.match(sel, /- \{ name: t1, sequence: \{ agent: a, name: one \} \}/, sel);
  assert.equal(ops.setTestSequence(sel, "t1", { agent: "a", name: "one" }), sel, "a no-op re-serialised");
  assert.deepEqual(test1(ops.setTestSequence(sel, "t1", { agent: "a", name: "one", count: 9 })).sequence,
    { agent: "a", name: "one", count: 9 });
  // sequence <-> vseq: QuickUVM refuses both on one test
  const v = ops.setTestField(sel, "t1", "vseq", "v");
  assert.deepEqual(test1(v), { name: "t1", vseq: "v" });
  assert.deepEqual(test1(ops.setTestSequence(v, "t1", { agent: "a", name: "box" })),
    { name: "t1", sequence: { agent: "a", name: "box" } });
  // removal
  assert.deepEqual(test1(ops.setTestSequence(sel, "t1", undefined)), { name: "t1" });
  assert.equal(ops.setTestSequence(t, "t1", undefined), t);
  // the walls
  assert.throws(() => ops.setTestSequence(t, "nope", { agent: "a", name: "one" }), /does not exist/);
  assert.throws(() => ops.setTestSequence(t, "t1", { agent: "zz", name: "one" }), /does not exist/);
  assert.throws(() => ops.setTestSequence(t, "t1", { agent: "a", name: "zz" }), /not a sequence of agent/);
  assert.throws(() => ops.setTestSequence(t, "t1", { agent: "a", name: "box", count: 2 }), /no item count/);
  assert.throws(() => ops.setTestSequence(t, "t1", { agent: "a", name: "one", count: 0 }), />= 1/);
  const passive = ops.setAgentActive(t, "a", false);
  assert.throws(() => ops.setTestSequence(passive, "t1", { agent: "a", name: "one" }), /passive agent/);
  const replicated = byHandReplicas(t, "a");
  assert.throws(() => ops.setTestSequence(replicated, "t1", { agent: "a", name: "one" }), /replicated/);
  const responder = ops.setAgentField(t, "a", "mode", "responder");
  assert.throws(() => ops.setTestSequence(responder, "t1", { agent: "a", name: "one" }), /responder/);
});

test("removeAgent / renameAgent: a test's sequence selector follows the agent", () => {
  let t = ops.addAgentSequence(seqBench(), "a", { name: "one", kind: "random" });
  t = ops.setTestSequence(ops.addTest(t, "t1"), "t1", { agent: "a", name: "one" });
  const renamed = ops.parseQuvm(ops.renameAgent(t, "a", "front"));
  assert.deepEqual(renamed.tests.find((x) => x.name === "t1").sequence, { agent: "front", name: "one" });
  const removed = ops.parseQuvm(ops.removeAgent(t, "a"));
  assert.deepEqual(removed.tests.find((x) => x.name === "t1"), { name: "t1" });
});

test("C predictor: legal on the bench's only single-stream scoreboard — every other edit is refused first", () => {
  let t = ops.setDut(ops.newConfigText("s"), DUT);
  t = ops.createAgent(t, { name: "a", inputs: [{ name: "x", width: 4 }], outputs: [{ name: "y", width: 4 }] });
  t = ops.createAgent(t, { name: "b", inputs: [{ name: "bx", width: 4 }], outputs: [{ name: "by", width: 4 }] });
  const one = ops.addScoreboard(t, { name: "sb1", source: "a" });
  const blocker = (text, name) => ops.cPredictorBlocker(ops.parseQuvm(text), name);
  assert.equal(blocker(one, "sb1"), null);
  assert.equal(blocker(one, "nope"), null, "an unknown scoreboard has nothing to refuse");
  const c = ops.setScoreboardField(one, "sb1", "reference_model.language", "c");
  assert.deepEqual(ops.parseQuvm(c).analysis.scoreboards[0].reference_model, { language: "c" });
  // a second scoreboard next to a C one, a monitor or a window on it
  assert.throws(() => ops.addScoreboard(c, { name: "sb2", source: "b" }), /predicts in C.*only scoreboard/);
  assert.throws(() => ops.setScoreboardField(c, "sb1", "monitor", "b"), /two-stream/);
  assert.throws(() => ops.setScoreboardField(c, "sb1", "window.boundary", "y"), /windowed/);
  // ... and back to SystemVerilog frees all three
  const sv = ops.setScoreboardField(c, "sb1", "reference_model.language", "sv");
  assert.equal(ops.parseQuvm(sv).analysis.scoreboards[0].reference_model, undefined);
  const two = ops.addScoreboard(sv, { name: "sb2", source: "b" });
  // with two scoreboards the language cannot be set on either
  assert.match(blocker(two, "sb1"), /only scoreboard/);
  assert.throws(() => ops.setScoreboardField(two, "sb2", "reference_model.language", "c"), /only scoreboard/);
  // the other shapes QuickUVM refuses
  assert.match(blocker(ops.setScoreboardField(one, "sb1", "monitor", "b"), "sb1"), /two-stream/);
  assert.match(blocker(byHandReplicas(one, "b"), "sb1"), /replicated/);
  const wide = ops.setAgentPortWidth(one, "a", "x", 65);
  assert.match(blocker(wide, "sb1"), /at most 64 bits/);
  assert.equal(blocker(ops.setAgentPortWidth(one, "a", "x", 64), "sb1"), null);
  // an edit that is not about the predictor still works next to a legal C one
  assert.equal(ops.parseQuvm(ops.setAgentPortField(c, "a", "x", "randomize", false)).agents[0].ports.inputs[0].randomize, false);
});

// ---- review of the sequence library (D28): each case was a reproduced defect

test("sequence names are compared without letter case, as quick-uvm compares its files", () => {
  const t = ops.addAgentSequence(ops.addTest(seqBench(), "nightly"), "a", { name: "smoke", kind: "random" });
  for (const taken of ["Smoke", "Nightly", "A_seq", "B_Driver", "TB_top"]) {
    assert.ok(ops.sequenceNameBlocker(t, taken), `${taken} should be refused`);
    assert.throws(() => ops.addAgentSequence(t, "a", { name: taken, kind: "random" }), undefined, taken);
  }
  assert.equal(ops.sequenceNameBlocker(t, "smoke2"), null);
  const front = ops.addAgentSequence(seqBench(), "a", { name: "Front_seq", kind: "random" });
  assert.throws(() => ops.renameAgent(front, "b", "front"), /already a sequence of agent "a"/);
});

test("review: an agent cannot be created or renamed onto a name its classes would share with a library sequence", () => {
  // one `front_seq.svh` for two classes: quick-uvm refuses it since 1.6.0 (QuickUVM#129)
  const t = ops.addAgentSequence(seqBench(), "a", { name: "front_seq", kind: "random" });
  assert.throws(() => ops.renameAgent(t, "b", "front"), /would generate a class "front_seq".*sequence of agent "a"/);
  assert.throws(
    () => ops.createAgent(t, { name: "front", inputs: [{ name: "q", width: 1 }], outputs: [] }),
    /would generate a class "front_seq"/
  );
  const drv = ops.addAgentSequence(seqBench(), "a", { name: "front_driver", kind: "random" });
  assert.throws(() => ops.renameAgent(drv, "b", "front"), /front_driver/);
  // an unrelated name still works, and so does the agent's own rename
  assert.equal(ops.parseQuvm(ops.renameAgent(t, "b", "back")).agents[1].name, "back");
  assert.equal(ops.parseQuvm(ops.renameAgent(t, "a", "first")).agents[0].name, "first");
  // a test / a virtual sequence named like a library sequence: refused by the mutation too
  assert.throws(() => ops.addTest(t, "front_seq"), /is a sequence of agent "a"/);
  assert.throws(
    () => ops.addVirtualSequence(t, { name: "front_seq", mode: "sequential", steps: [{ agent: "a", sequence: "a_seq" }] }),
    /is a sequence of agent "a"/
  );
});

test("review: sequenceNameBlocker knows the per-scoreboard files and the bench-wide names; survives a half-typed file", () => {
  let t = ops.addScoreboard(seqBench(), { name: "chk", source: "a" });
  t = ops.addScoreboard(t, { name: "chk2", source: "b" });
  for (const n of ["soc_top_chk_scoreboard", "soc_top_chk2_reference_model", "tb_top", "clkgen", "env_vseq_base"]) {
    assert.notEqual(ops.sequenceNameBlocker(t, n), null, n);
  }
  assert.match(ops.sequenceNameBlocker(t.replace(/^project:/m, "top_name: my_top\nproject:"), "my_top"), /every bench/);
  // shapes a file being typed can have: no throw
  for (const junk of [
    "analysis: { scoreboards: 5 }\n",
    "tests: [ null, 7, { name: t } ]\nvirtual_sequences: 3\n",
    "agents: [ null, { name: a, sequences: 5 }, { name: b, sequences: [ null, x, {} ] } ]\n",
  ]) {
    assert.equal(ops.sequenceNameBlocker(junk, "fresh"), null, junk);
  }
});

test("review: a no-op is judged on effective values — a hand-written default is not a change", () => {
  const hand = seqBench().replace(
    "  - name: b\n",
    "    sequences:\n      - name: one\n        kind: random\n        count: 100   # mine\n  - name: b\n"
  );
  assert.deepEqual(seqsOf(hand, "a"), [{ name: "one", kind: "random", count: 100 }]);
  assert.equal(ops.setAgentSequenceField(hand, "a", "one", "count", 100), hand);
  assert.equal(ops.setAgentSequenceField(hand, "a", "one", "kind", "random"), hand);
  assert.equal(ops.setAgentSequenceField(hand, "a", "one", "count", ""), hand);
  assert.equal(seqsOf(ops.setAgentSequenceField(hand, "a", "one", "count", 5), "a")[0].count, 5);
});

test("review: setTestSequence edits a hand-written selector in place (key order, comments, block style)", () => {
  let t = ops.addAgentSequence(seqBench(), "a", { name: "one", kind: "random" });
  t = ops.addTest(t, "t1");
  const flow = t.replace("- { name: t1 }", "- { name: t1, sequence: { name: one, agent: a } }");
  assert.notEqual(flow, t);
  assert.equal(ops.setTestSequence(flow, "t1", { agent: "a", name: "one" }), flow, "key order is not a change");
  const block = t.replace(
    "- { name: t1 }",
    "- name: t1\n    sequence:\n      agent: a   # which agent\n      name: one\n      count: 7"
  );
  const out = ops.setTestSequence(block, "t1", { agent: "a", name: "one", count: 8 });
  assert.match(out, /agent: a +# which agent/, out);
  assert.match(out, /count: 8/);
  assert.match(ops.setTestSequence(block, "t1", { agent: "a", name: "one" }), /name: one\n(?! {6}count)/);
});

test("review: a virtual sequence that goes takes the tests' vseq with it (removeVirtualSequence, removeAgent)", () => {
  let t = ops.addVirtualSequence(seqBench(), { name: "only_a", mode: "sequential", steps: [{ agent: "a", sequence: "a_seq" }] });
  t = ops.addVirtualSequence(t, { name: "both", mode: "parallel",
    steps: [{ agent: "a", sequence: "a_seq" }, { agent: "b", sequence: "b_seq" }] });
  t = ops.setTestField(ops.addTest(t, "t_a"), "t_a", "vseq", "only_a");
  t = ops.setTestField(ops.addTest(t, "t_both"), "t_both", "vseq", "both");
  const tests = (text) => Object.fromEntries(ops.parseQuvm(text).tests.map((x) => [x.name, x.vseq]));
  assert.deepEqual(tests(ops.removeVirtualSequence(t, "only_a")), { s_test: undefined, t_a: undefined, t_both: "both" });
  // removing agent a: `only_a` goes whole (its test with it), `both` keeps a step
  assert.deepEqual(tests(ops.removeAgent(t, "a")), { s_test: undefined, t_a: undefined, t_both: "both" });
});

test("review: removeAgentSequence leaves a hand-written empty virtual_sequences alone; an aliased library is not edited", () => {
  const t = ops.addAgentSequence(seqBench(), "a", { name: "one", kind: "random" }) + "virtual_sequences: []\n";
  assert.match(ops.removeAgentSequence(t, "a", "one"), /^virtual_sequences: \[\]$/m);
  const aliased = [
    "project: { name: s }",
    "lib: &lib",
    "  - { name: one }",
    "agents:",
    "  - { name: a, interface: a_if, sequence_item: a_item, ports: { inputs: [ { name: x } ] }, sequences: *lib }",
    "",
  ].join("\n");
  assert.throws(() => ops.addAgentSequence(aliased, "a", { name: "fresh", kind: "random" }), /alias/);
  assert.equal(ops.removeAgentSequence(aliased, "a", "one"), aliased);
  assert.equal(ops.sequenceCascade(aliased, "a", "one"), null);
});

test("review: the C predictor's walls stop only the edit that breaks one — a file with two C scoreboards can be repaired", () => {
  let t = ops.addScoreboard(seqBench(), { name: "sb1", source: "a" });
  t = ops.addScoreboard(t, { name: "sb2", source: "b" });
  const twoC = t
    .replace("{ name: sb1, source: a }", "{ name: sb1, source: a, reference_model: { language: c } }")
    .replace("{ name: sb2, source: b }", "{ name: sb2, source: b, reference_model: { language: c } }");
  assert.equal(ops.parseQuvm(twoC).analysis.scoreboards.filter((s) => s.reference_model).length, 2);
  // the repair, one scoreboard at a time (it used to throw about the OTHER one)
  let fixed = ops.setScoreboardField(twoC, "sb1", "reference_model.language", "sv");
  fixed = ops.setScoreboardField(fixed, "sb2", "reference_model.language", "sv");
  assert.equal(ops.parseQuvm(fixed).analysis.scoreboards.some((s) => s.reference_model), false);
  // an unrelated edit on the broken file goes through
  assert.equal(ops.parseQuvm(ops.setScoreboardField(twoC, "sb1", "source", "b")).analysis.scoreboards[0].source, "b");
  // (on the single-C bench the same edit is new, and refused — the test above)
  // the 64-bit wall counts packed dimensions and struct members, as the generator does
  const one = ops.addScoreboard(seqBench(), { name: "sb1", source: "a" });
  const blocker = (text) => ops.cPredictorBlocker(ops.parseQuvm(text), "sb1");
  assert.match(blocker(one.replace("{ name: x, width: 4 }", "{ name: x, packed_dims: [ 4, 32 ] }")), /128 bits/);
  assert.match(
    blocker(one.replace("{ name: x, width: 4 }", "{ name: x, struct: [ { name: p, width: 40 }, { name: q, width: 40 } ] }")),
    /80 bits/
  );
  assert.equal(blocker(one.replace("{ name: x, width: 4 }", "{ name: x, packed_dims: [ 4, 8 ] }")), null);
});

// ---- second review (D28): each case was a reproduced defect

test("review 2: a rename carries the agent's DEFAULT sequence in virtual-sequence steps; a library sequence keeps its name", () => {
  let t = ops.addAgentSequence(seqBench(), "a", { name: "burst", kind: "random" });
  t = ops.addVirtualSequence(t, { name: "v", mode: "sequential",
    steps: [{ agent: "a", sequence: "a_seq" }, { agent: "a", sequence: "burst" }, { agent: "b", sequence: "b_seq" }] });
  const body = ops.parseQuvm(ops.renameAgent(t, "a", "front")).virtual_sequences[0].body;
  assert.deepEqual(body, [
    { agent: "front", sequence: "front_seq" },
    { agent: "front", sequence: "burst" },
    { agent: "b", sequence: "b_seq" },
  ]);
});

test("review 2: the names createAgent itself writes, and the register model's classes, are in the wall", () => {
  // `<agent>_if` / `<agent>_seq_item` from the agent's side
  const t = ops.addAgentSequence(seqBench(), "a", { name: "late_if", kind: "random" });
  assert.throws(() => ops.createAgent(t, { name: "late", inputs: [{ name: "q", width: 1 }], outputs: [] }), /late_if/);
  const u = ops.addAgentSequence(seqBench(), "a", { name: "late_seq_item", kind: "random" });
  assert.throws(() => ops.renameAgent(u, "b", "late"), /late_seq_item/);
  // the generated register test is `class reg_test` (its file is <dut>_reg_test.svh)
  const ral = ops.addRegisterModel(seqBench(), { package: "my_reg_pkg", block: "my_reg_block", bus_agent: "a" });
  for (const n of ["reg_test", "reg_adapter", "my_reg_pkg", "my_reg_block"]) {
    assert.match(ops.sequenceNameBlocker(ral, n) ?? "(accepted)", /register model/, n);
  }
  assert.throws(() => ops.addTest(ral, "reg_test"), /register model/);
  assert.equal(ops.sequenceNameBlocker(seqBench(), "reg_test"), null, "without a register model the name is free");
  const off = ops.setRegisterModelField(ral, "reg_test", false);
  assert.equal(ops.sequenceNameBlocker(off, "reg_test"), null, "with the generated test switched off too");
  assert.match(ops.sequenceNameBlocker(ops.setRegisterModelField(ral, "csr_tests", ["rw"]), "soc_top_csr_rw_test"), /register model/);
});

test("review 2: the generator's YAML is 1.1 and it tests truthiness — the rules read values its way", () => {
  // `enum:` with no value and `type: null` are "not typed"; `randomize: no` is false
  const t = seqBench()
    .replace("{ name: x, width: 4 }", "{ name: x, width: 4, enum: , type: null }")
    .replace("{ name: bx, width: 4 }", "{ name: bx, width: 4, randomize: no }");
  const cfg = ops.parseQuvm(t);
  assert.deepEqual(ops.incrementableFields(cfg.agents[0]), ["x"]);
  assert.deepEqual(ops.incrementableFields(cfg.agents[1]), []);
  // `proactive: yes` is a hybrid; `active: no` is passive
  assert.equal(ops.testSequenceBlocker({ name: "r", mode: "responder", proactive: "yes" }), null);
  assert.match(ops.testSequenceBlocker({ name: "r", mode: "responder", proactive: "no" }), /responder/);
  assert.match(ops.testSequenceBlocker({ name: "p", active: "no" }), /passive/);
  assert.equal(ops.testSequenceBlocker({ name: "p", active: "yes" }), null);
});

test("review 2: a C scoreboard already in violation can be repaired one wall at a time; an aliased library says so on an edit", () => {
  // two-stream AND a replicated agent: clearing the monitor uncovers the next reason
  let t = ops.addScoreboard(seqBench(), { name: "sb1", source: "a", monitor: "b" });
  t = t.replace("{ name: sb1, source: a, monitor: b }", "{ name: sb1, source: a, monitor: b, reference_model: { language: c } }");
  t = byHandReplicas(t, "b");
  const cleared = ops.setScoreboardField(t, "sb1", "monitor", "");
  assert.equal(ops.parseQuvm(cleared).analysis.scoreboards[0].monitor, undefined);
  const aliased = [
    "project: { name: s }",
    "lib: &lib",
    "  - { name: one }",
    "agents:",
    "  - { name: a, interface: a_if, sequence_item: a_item, ports: { inputs: [ { name: x } ] }, sequences: *lib }",
    "",
  ].join("\n");
  assert.throws(() => ops.setAgentSequenceField(aliased, "a", "one", "count", 5), /alias/);
});

// ---- the C predictor's walls, reached from OUTSIDE the scoreboard. Each refusal
// below is quick-uvm 1.3.0's (scenario 18 of test:e2e asks it); each "written"
// is a shape it generates.

/** a bench with agent `a` (x in, y out), optionally `b` (bx in, by out), and the
 *  scoreboard `sb1` on `on` — predicting in C unless `c` is false */
function cBench({ second = false, on = "a", c = true } = {}) {
  let t = ops.setDut(ops.newConfigText("s"), DUT);
  t = ops.createAgent(t, { name: "a", inputs: [{ name: "x", width: 8 }], outputs: [{ name: "y", width: 8 }] });
  if (second) {
    t = ops.createAgent(t, { name: "b", inputs: [{ name: "bx", width: 8 }], outputs: [{ name: "by", width: 8 }] });
  }
  t = ops.addScoreboard(t, { name: "sb1", source: on });
  return c ? ops.setScoreboardField(t, "sb1", "reference_model.language", "c") : t;
}
/** a hand edit that must apply (a test that edits nothing proves nothing) */
function byHand(text, from, to) {
  const out = text.replace(from, to);
  assert.notEqual(out, text, `the hand edit did not apply: ${from}`);
  return out;
}
const cBlocker = (text) => ops.cPredictorBlocker(ops.parseQuvm(text), "sb1");
const C_ON_A = "{ name: sb1, source: a, reference_model: { language: c } }";

test("C predictor: setAgentPortWidth refuses a field of the scoreboard's source agent made wider than 64 bits", () => {
  const c = cBench();
  assert.equal(cBlocker(c), null);
  assert.throws(() => ops.setAgentPortWidth(c, "a", "x", 65), /predicts in C.*source agent \("a"\).*"x" is 65 bits/);
  assert.throws(() => ops.setAgentPortWidth(c, "a", "y", 65), /"y" is 65 bits/, "an output is a field too");
  assert.equal(ops.parseQuvm(ops.setAgentPortWidth(c, "a", "x", 64)).agents[0].ports.inputs[0].width, 64);
  // without a C predictor the same edit is written
  assert.equal(ops.parseQuvm(ops.setAgentPortWidth(cBench({ c: false }), "a", "x", 65)).agents[0].ports.inputs[0].width, 65);
  // only the fields of the agent the scoreboard READS go through the bridge:
  // the first agent's when it is the source, the second's when that one is
  // (quick-uvm 1.6.0; up to 1.5.0 the bridge followed the first agent)
  for (const [on, field, other, free] of [["a", "x", "b", "bx"], ["b", "bx", "a", "x"]]) {
    const two = cBench({ second: true, on });
    assert.throws(() => ops.setAgentPortWidth(two, on, field, 65), /at most 64 bits/, on);
    const wide = ops.parseQuvm(ops.setAgentPortWidth(two, other, free, 65));
    assert.equal(wide.agents.find((a) => a.name === other).ports.inputs[0].width, 65, on);
  }
  // a file already in violation: every edit goes through, the repair included
  const broken = byHand(c, "{ name: x, width: 8 }", "{ name: x, width: 80 }");
  assert.match(cBlocker(broken), /"x" is 80 bits/);
  assert.equal(ops.parseQuvm(ops.setAgentPortWidth(broken, "a", "y", 72)).agents[0].ports.outputs[0].width, 72);
  const repaired = ops.setAgentPortWidth(broken, "a", "x", 32);
  assert.equal(cBlocker(repaired), null);
  // a width the port already has is no edit: the ORIGINAL text, hand formatting kept
  const hand = byHand(c, "{ name: x, width: 8 }", "{name: x,   width: 8}   # mine");
  assert.equal(ops.setAgentPortWidth(hand, "a", "x", 8), hand);
  assert.equal(ops.setAgentPortWidth(hand, "a", "y", 8), hand);
  assert.match(ops.setAgentPortWidth(hand, "a", "x", 16), /width: 16/);
});

test("C predictor: the source moved to an agent with a too-wide field is refused, by scoreboard name or without one", () => {
  // agent `a` is 65 bits wide and the C scoreboard reads `b`: legal, until it reads `a`
  const wide = ops.addScoreboard(ops.setAgentPortWidth(TWO_AGENTS, "a", "ax", 65), { name: "sb1", source: "b" });
  const inC = ops.setScoreboardField(wide, "sb1", "reference_model.language", "c");
  assert.match(inC, /language: c/);
  assert.throws(() => ops.setScoreboardField(inC, "sb1", "source", "a"), /"sb1" predicts in C.*source agent \("a"\).*65 bits/);
  // the same move with the prediction in SystemVerilog is an edit like any other
  assert.equal(ops.parseQuvm(ops.setScoreboardField(wide, "sb1", "source", "a")).analysis.scoreboards[0].source, "a");
  // an UNNAMED scoreboard (generated as `sbd`) has the same walls
  const unnamed = inC.replace("name: sb1, ", "");
  assert.equal(ops.parseQuvm(unnamed).analysis.scoreboards[0].name, undefined);
  assert.throws(() => ops.setAgentPortWidth(unnamed, "b", "bx", 65), /"sbd" predicts in C.*65 bits/);
  // a scoreboard whose source names nobody is caught when an agent takes the name
  const dangling = inC.replace("source: b", "source: w");
  assert.equal(ops.parseQuvm(dangling).analysis.scoreboards[0].source, "w");
  assert.throws(() => ops.renameAgent(dangling, "a", "w"), /"sb1" predicts in C.*65 bits/);
  assert.equal(ops.parseQuvm(ops.renameAgent(dangling, "b", "w")).agents[1].name, "w");
});

test("cPredictorBlocker: a file being typed never throws", () => {
  const sb = (source) => ({ analysis: { scoreboards: [{ name: "sb1", ...(source === undefined ? {} : { source }) }] } });
  for (const agents of [
    [{ name: "b", ports: { inputs: [{ name: "q" }, null, 5] } }],
    [{ ports: { inputs: [{ name: "x", width: 65 }] } }],
    [null, 5], 5, undefined, [{ name: "b", ports: 5 }], [{ name: "b", from_vip: "v.qvip" }],
  ]) {
    for (const source of ["b", "nope", "u0.b", 7, null, undefined, { a: 1 }]) {
      assert.equal(ops.cPredictorBlocker({ agents, ...sb(source) }, "sb1"), null, JSON.stringify({ agents, source }));
    }
  }
});

test("C predictor: addAgentPorts refuses a too-wide pin on the scoreboard's source agent", () => {
  const c = cBench();
  const wideIn = { inputs: [{ name: "w", width: 65 }], outputs: [] };
  assert.throws(() => ops.addAgentPorts(c, "a", wideIn), /predicts in C.*"w" is 65 bits/);
  assert.throws(
    () => ops.addAgentPorts(c, "a", { inputs: [], outputs: [], inouts: [{ name: "io", width: 65 }] }),
    /"io" is 65 bits/,
    "an inout is a field too"
  );
  assert.deepEqual(
    ops.parseQuvm(ops.addAgentPorts(c, "a", { inputs: [{ name: "w", width: 64 }], outputs: [] })).agents[0].ports.inputs.map((p) => p.name),
    ["x", "w"]
  );
  // no C predictor, or not the source agent: written
  assert.equal(ops.parseQuvm(ops.addAgentPorts(cBench({ c: false }), "a", wideIn)).agents[0].ports.inputs[1].width, 65);
  assert.equal(ops.parseQuvm(ops.addAgentPorts(cBench({ second: true }), "b", wideIn)).agents[1].ports.inputs[1].width, 65);
  // the source is the SECOND agent: its pin is refused, the first agent's is written
  const onB = cBench({ second: true, on: "b" });
  assert.throws(() => ops.addAgentPorts(onB, "b", wideIn), /source agent \("b"\).*"w" is 65 bits/);
  assert.equal(ops.parseQuvm(ops.addAgentPorts(onB, "a", wideIn)).agents[0].ports.inputs[1].width, 65);
  // already in violation: another wide pin is not what broke it
  const broken = byHand(c, "{ name: x, width: 8 }", "{ name: x, width: 80 }");
  assert.equal(ops.parseQuvm(ops.addAgentPorts(broken, "a", wideIn)).agents[0].ports.inputs[1].width, 65);
  // nothing to add: the original text
  const hand = byHand(c, "{ name: x, width: 8 }", "{name: x,   width: 8}");
  assert.equal(ops.addAgentPorts(hand, "a", { inputs: [{ name: "x", width: 65 }], outputs: [] }), hand);
});

test("C predictor: createAgent refuses a too-wide agent the C scoreboard already names; any other agent may be as wide as it likes", () => {
  // a C scoreboard written before its agent exists (by hand): the agent created
  // now is the one it reads, whose fields the bridge marshals
  const empty = `${ops.setDut(ops.newConfigText("s"), DUT)}analysis:\n  scoreboards:\n    - ${C_ON_A}\n`;
  assert.equal(ops.parseQuvm(empty).analysis.scoreboards[0].reference_model.language, "c");
  assert.equal(cBlocker(empty), null);
  const wide = { name: "a", inputs: [{ name: "x", width: 65 }], outputs: [] };
  assert.throws(() => ops.createAgent(empty, wide), /predicts in C.*"x" is 65 bits/);
  assert.equal(ops.parseQuvm(ops.createAgent(empty, { ...wide, inputs: [{ name: "x", width: 64 }] })).agents[0].name, "a");
  // an agent the scoreboard does not read is not the bridge's: written, C or not
  const second = { name: "b", inputs: [{ name: "bx", width: 65 }], outputs: [] };
  assert.equal(ops.parseQuvm(ops.createAgent(cBench(), second)).agents[1].ports.inputs[0].width, 65);
  assert.equal(ops.parseQuvm(ops.createAgent(cBench({ c: false }), second)).agents[1].ports.inputs[0].width, 65);
  // ...and the agent it reads is, wherever it lands in the list: `b` created
  // SECOND under a scoreboard that names it
  const awaitsB = byHand(cBench(), "source: a", "source: b");
  assert.equal(cBlocker(awaitsB), null);
  assert.throws(() => ops.createAgent(awaitsB, second), /predicts in C.*source agent \("b"\).*"bx" is 65 bits/);
  assert.equal(ops.parseQuvm(ops.createAgent(awaitsB, { ...second, inputs: [{ name: "bx", width: 64 }] })).agents[1].name, "b");
  // without a C predictor the wide agent is written
  assert.equal(ops.parseQuvm(ops.createAgent(ops.setDut(ops.newConfigText("s"), DUT), wide)).agents[0].ports.inputs[0].width, 65);
  // a file already in violation (a C scoreboard with a monitor): not this edit's
  const broken = byHand(empty, "source: a,", "source: a, monitor: b,");
  assert.match(cBlocker(broken), /two-stream/);
  assert.equal(ops.parseQuvm(ops.createAgent(broken, wide)).agents[0].ports.inputs[0].width, 65);
  // (createAgent has no no-op: a name that exists throws)
  assert.throws(() => ops.createAgent(cBench(), { name: "a", inputs: [], outputs: [] }), /already exists/);
});

test("C predictor: removeAgent cannot widen the bridge — the source agent takes its scoreboard with it", () => {
  // C on b, and `a` (the first agent) has a 65-bit field: legal, `a` is not in
  // the bridge. (Up to quick-uvm 1.5.0 the bridge followed the FIRST agent, and
  // removing the agent in front of a wide one walked into the wall.)
  const two = ops.setAgentPortWidth(cBench({ second: true, on: "b" }), "a", "x", 65);
  assert.equal(cBlocker(two), null);
  assert.deepEqual(ops.parseQuvm(ops.removeAgent(two, "a")).agents.map((a) => a.name), ["b"]);
  assert.equal(cBlocker(ops.removeAgent(two, "a")), null);
  // removing the scoreboard's own agent takes the scoreboard with it: nothing to refuse
  assert.equal(ops.parseQuvm(ops.removeAgent(two, "b")).analysis.scoreboards, undefined);
  // a file already in violation (the source is wide, by hand): the other agent
  // still goes, and the repair is the width
  const broken = byHand(cBench({ second: true, on: "b" }), "{ name: bx, width: 8 }", "{ name: bx, width: 80 }");
  assert.match(cBlocker(broken), /source agent \("b"\).*"bx" is 80 bits/);
  assert.deepEqual(ops.parseQuvm(ops.removeAgent(broken, "a")).agents.map((a) => a.name), ["b"]);
  assert.equal(cBlocker(ops.setAgentPortWidth(broken, "b", "bx", 16)), null);
  // an agent the file does not have: the original text
  assert.equal(ops.removeAgent(two, "nope"), two);
});

test("C predictor: setAgentField refuses `replicas` under a C predictor, and nothing else", () => {
  const c = cBench();
  assert.throws(() => ops.setAgentField(c, "a", "replicas", 2), /predicts in C.*replicated/);
  assert.equal(ops.parseQuvm(ops.setAgentField(cBench({ c: false }), "a", "replicas", 2)).agents[0].replicas, 2);
  // the other fields are not walls (each generates next to a C predictor)
  assert.equal(ops.parseQuvm(ops.setAgentField(c, "a", "seq_item_style", "field_macros")).agents[0].seq_item_style, "field_macros");
  assert.equal(ops.parseQuvm(ops.setAgentField(c, "a", "emit_when", "y")).agents[0].emit_when, "y");
  // already in violation (replicas written by hand): 3 goes through, 1 repairs
  const broken = byHand(c, "    interface: a_if\n", "    interface: a_if\n    replicas: 2   # mine\n");
  assert.match(cBlocker(broken), /replicated/);
  assert.equal(ops.parseQuvm(ops.setAgentField(broken, "a", "replicas", 3)).agents[0].replicas, 3);
  const repaired = ops.setAgentField(broken, "a", "replicas", 1);
  assert.equal(ops.parseQuvm(repaired).agents[0].replicas, undefined);
  assert.equal(cBlocker(repaired), null);
  // the value the key already has is no edit: the original text, comment and all
  assert.equal(ops.setAgentField(broken, "a", "replicas", 2), broken);
  const hand = byHand(c, "{ name: x, width: 8 }", "{name: x,   width: 8}");
  assert.equal(ops.setAgentField(hand, "a", "replicas", 1), hand);
  assert.equal(ops.setAgentField(hand, "a", "mode", "initiator"), hand);
});

test("C predictor: createSubenvs refuses to make a composition of a bench that predicts in C", () => {
  const subs = [
    { name: "p1", config: "producer.quickuvm.yaml", params: {} },
    { name: "c1", config: "consumer.quickuvm.yaml", params: {} },
  ];
  // a C scoreboard is single-stream by its own wall, and a composition's is
  // two-stream: the composition's refusal names both (the tests further down)
  assert.throws(
    () => ops.createSubenvs(cBench(), subs),
    /single-stream scoreboard "sb1".*scoreboard "sb1" with a C predictor \(.*predicts in SystemVerilog\)/
  );
  // without a scoreboard the bench is composed
  const plain = ops.createAgent(ops.setDut(ops.newConfigText("s"), DUT), {
    name: "a", inputs: [{ name: "x", width: 8 }], outputs: [{ name: "y", width: 8 }],
  });
  const composed = ops.createSubenvs(plain, subs);
  assert.deepEqual(ops.parseQuvm(composed).subenvs.map((s) => s.name), ["p1", "c1"]);
  // a composition that already has a C scoreboard (by hand): one more block is not what broke it
  const broken = `${composed}analysis:\n  scoreboards:\n    - ${C_ON_A}\n`;
  assert.match(cBlocker(broken), /composition/);
  assert.equal(
    ops.parseQuvm(ops.createSubenvs(broken, [{ name: "c2", config: "consumer.quickuvm.yaml", params: {} }])).subenvs.length,
    3
  );
  // (createSubenvs has no no-op: a name that exists throws)
  assert.throws(() => ops.createSubenvs(broken, [subs[0]]), /already exists/);
});

test("C predictor: what quick-uvm generates is not refused — type, enum, a VIP agent, a selftest, a second scoreboard's absence", () => {
  const c = cBench();
  assert.equal(ops.parseQuvm(ops.setAgentPortField(c, "a", "x", "type", "my_t")).agents[0].ports.inputs[0].type, "my_t");
  assert.deepEqual(ops.parseQuvm(ops.setAgentPortField(c, "a", "x", "enum", { P: 0, Q: 1 })).agents[0].ports.inputs[0].enum, { P: 0, Q: 1 });
  assert.equal(ops.parseQuvm(ops.addVipAgent(c, "io", "vip/io.qvip")).agents[1].from_vip, "vip/io.qvip");
  const selftest = ops.setBenchField(ops.setBenchField(c, "layout", "packaged"), "kind", "selftest");
  assert.equal(ops.parseQuvm(selftest).kind, "selftest");
  assert.equal(ops.parseQuvm(ops.setAgentActive(c, "a", false)).agents[0].active, false);
  assert.equal(cBlocker(selftest), null);
});

// ------------------------------------------------ the top of a composition
// "Create subenv" on a bench that is more than an empty shell. Each wall below
// is a refusal of quick-uvm 1.3.0 (`compositionBlockers`, src/quickuvm.ts);
// scenario 21 of `test:e2e` asks the generator for each of them.

const COMP_SUBS = [
  { name: "p1", config: "producer.quickuvm.yaml", params: {} },
  { name: "c1", config: "consumer.quickuvm.yaml", params: {} },
];
/** the usual bench: a clocked DUT with its reset, two agents */
function benchWithAgents() {
  let t = ops.setDut(ops.newConfigText("sys"), DUT);
  t = ops.createAgent(t, { name: "cmd", inputs: [{ name: "x", width: 8 }], outputs: [] });
  return ops.createAgent(t, { name: "rsp", inputs: [], outputs: [{ name: "y", width: 8 }] });
}

test("composition: createSubenvs makes the top a combinational shell, with boundary agents too", () => {
  const bench = benchWithAgents();
  const before = ops.parseQuvm(bench);
  assert.equal(before.dut.reset, "rst_n");
  assert.equal(before.reset.external, true, "the bench the gestures write drives its reset from the top");
  assert.notEqual(before.dut.combinational, true);

  const cfg = ops.parseQuvm(ops.createSubenvs(bench, COMP_SUBS));
  // quick-uvm refuses a clocked top on a composition, agents or not
  assert.equal(cfg.dut.combinational, true);
  assert.equal(cfg.dut.reset, "");
  assert.equal(cfg.reset, undefined, "`external: true` without a reset port is refused");
  assert.equal(cfg.dut.clock, "clk", "the pacing clock stays");
  assert.equal(cfg.layout, "packaged");
  // the agents are the composition's boundary agents now: nothing of theirs goes
  assert.deepEqual(cfg.agents, before.agents);
  assert.deepEqual(cfg.subenvs.map((s) => s.name), ["p1", "c1"]);

  // a composition whose top still has its clock (written by the gesture before
  // this rule, or by hand) is repaired by the next block
  const old = byHand(
    byHand(ops.createSubenvs(bench, COMP_SUBS), "combinational: true", "combinational: false"),
    'reset: ""', "reset: rst_n"
  );
  assert.equal(ops.parseQuvm(old).dut.combinational, false);
  const repaired = ops.parseQuvm(
    ops.createSubenvs(old, [{ name: "c2", config: "consumer.quickuvm.yaml", params: {} }])
  );
  assert.equal(repaired.dut.combinational, true);
  assert.equal(repaired.dut.reset, "");
  assert.equal(repaired.subenvs.length, 3);
});

test("composition: createSubenvs refuses what a composition's top cannot have, and names all of it", () => {
  const bench = benchWithAgents();
  const refused = (text, re) => assert.throws(() => ops.createSubenvs(text, COMP_SUBS), re);

  // the bench every tutorial ends with: coverage, a single-stream scoreboard
  const covered = ops.addCoverage(bench, "cmd");
  refused(covered, /no composition \(subenvs\) on a bench with coverage on cmd \(/);
  refused(ops.addCoverage(covered, "rsp"), /coverage on cmd, rsp/);
  const single = ops.addScoreboard(bench, { name: "sb1", source: "cmd" });
  refused(single, /the single-stream scoreboard "sb1" \(.*give it a monitor\)/);
  // a rich coverage entry is coverage too
  refused(
    `${bench}analysis:\n  coverage:\n    - agent: rsp\n      coverpoints:\n        - { field: y }\n`,
    /coverage on rsp/
  );

  // a two-stream scoreboard is what a composition has — but in order, unwindowed, in SystemVerilog
  const two = ops.addScoreboard(bench, { name: "sb1", source: "cmd", monitor: "rsp" });
  const keyed = ops.setScoreboardField(ops.setScoreboardField(two, "sb1", "match", "out_of_order"), "sb1", "match_key", "y");
  refused(keyed, /scoreboard "sb1" with match: out_of_order, match_key \(/);
  refused(ops.setScoreboardField(two, "sb1", "max_latency", 4), /scoreboard "sb1" with max_latency \(/);
  // a windowed C scoreboard: single-stream AND customised — both are said
  refused(
    byHand(single, "{ name: sb1, source: cmd }", "{ name: sb1, source: cmd, window: { boundary: x, length: 4 }, reference_model: { language: c } }"),
    /single-stream scoreboard "sb1".*scoreboard "sb1" with a window, a C predictor/
  );

  // a probe, a regression, a register model
  const probed = ops.addProbe(bench, { name: "pr", path: "u.x", width: 4 });
  refused(probed, /the probe "pr" \(/);
  refused(ops.addProbe(probed, { name: "qr", path: "u.y" }), /the probes "pr", "qr" \(/);
  refused(`${bench}regress: { seeds: 2 }\n`, /a `regress:` block/);
  refused(`${bench}register_model: { package: ral_pkg, block: blk, bus_agent: cmd }\n`, /a register model/);

  // everything in the way is named at once, not one refusal per attempt
  let all = ops.addCoverage(ops.addProbe(single, { name: "pr", path: "u.x" }), "cmd");
  assert.throws(
    () => ops.createSubenvs(all, COMP_SUBS),
    (e) => /coverage on cmd/.test(e.message) && /single-stream scoreboard "sb1"/.test(e.message) && /the probe "pr"/.test(e.message)
  );
  // ... and taking them away, one gesture at a time, opens the way
  all = ops.removeProbe(ops.removeCoverage(ops.setScoreboardField(all, "sb1", "monitor", "rsp"), "cmd"), "pr");
  const done = ops.parseQuvm(ops.createSubenvs(all, COMP_SUBS));
  assert.equal(done.subenvs.length, 2);
  assert.deepEqual(done.analysis.scoreboards, [{ name: "sb1", source: "cmd", monitor: "rsp" }]);
});

test("composition: the walls that only a hand-written top has — domains, a responder, replicas, parameters, a VIP", () => {
  const b = (cfg) => ops.compositionBlockers(cfg);
  assert.match(b({ clock: [{ name: "clk" }, { name: "clk2" }] })[0], /a `clock:` list/);
  assert.match(b({ reset: [{ name: "rst_n" }] })[0], /a `reset:` list/);
  assert.match(b({ agents: [{ name: "r", mode: "responder" }] })[0], /the responder agent "r"/);
  assert.match(b({ agents: [{ name: "r", replicas: 2 }] })[0], /the replicated agent "r"/);
  assert.match(b({ agents: [{ name: "r", parameters: [{ name: "W", default: 8 }] }] })[0], /the parameterized agent "r"/);
  assert.match(b({ kind: "vip" })[0], /`kind: vip`/);
  // through the mutation: a reset list is refused, not shelled away
  const listed = byHand(benchWithAgents(), "reset:\n  external: true\n", "reset:\n  - { name: rst_n, active_low: true }\n");
  assert.throws(() => ops.createSubenvs(listed, COMP_SUBS), /a `reset:` list/);

  // what is NOT a wall (each generates on a composition's top)
  for (const legal of [
    {},
    { clock: { period: 20 }, reset: { active_low: true } },
    { agents: [{ name: "a", active: false }, { name: "b", mode: "initiator", replicas: 1, parameters: [], instances: [] }] },
    { analysis: {} },
    { analysis: { scoreboards: [], coverage: [] } },
    { analysis: { scoreboards: [{ name: "s", source: "a", monitor: "b", match: "in_order", reference_model: { language: "sv" } }] } },
    { analysis: { scoreboards: [{ name: "s", source: "a", monitor: "p1.x" }, { source: "p1.x", monitor: "c1.y" }] } },
    { probes: [], regress: null, register_model: null, kind: "selftest" },
    { dut: { name: "d", unverified_ports: ["dbg"] }, tests: [{ name: "t", num_items: 5 }], virtual_sequences: [] },
    // an EMPTY list is no list to the generator
    { clock: [], reset: [] },
    { auto_vseq_mode: "parallel", auto_virtual_sequences: true, agents: [{ name: "a", clock: "clk", replicas: "1" }] },
  ]) {
    assert.deepEqual(b(legal), [], JSON.stringify(legal));
  }
  // a half-typed file is judged without a throw (the host asks on every gesture)
  for (const junk of [
    { agents: 5, analysis: null, probes: "x" },
    { agents: [null, 7, {}], analysis: { scoreboards: [null, 5], coverage: 5 } },
    { analysis: { scoreboards: "sb", coverage: [null, {}, 3] }, probes: [null, {}] },
  ]) {
    assert.doesNotThrow(() => b(junk), JSON.stringify(junk));
  }
});

test("composition: only what the edit introduces is refused, and the host can ask first", () => {
  const bench = benchWithAgents();
  const covered = ops.addCoverage(bench, "cmd");
  // the host's early answer is the mutation's
  assert.equal(ops.compositionRefusal(bench), null);
  const why = ops.compositionRefusal(covered);
  assert.match(why, /coverage on cmd/);
  assert.throws(() => ops.createSubenvs(covered, COMP_SUBS), (e) => e.message === why);
  // a composition that already has coverage on its top (by hand): one more
  // block is not what broke it, and nothing is refused "first"
  const broken = `${ops.createSubenvs(bench, COMP_SUBS)}analysis:\n  coverage: [cmd]\n`;
  assert.match(ops.compositionBlockers(ops.parseQuvm(broken))[0], /coverage on cmd/);
  assert.equal(ops.compositionRefusal(broken), null);
  assert.equal(
    ops.parseQuvm(ops.createSubenvs(broken, [{ name: "c2", config: "consumer.quickuvm.yaml", params: {} }])).subenvs.length,
    3
  );
  // `subenvs: []` is not a composition yet: the first block is what makes one
  assert.throws(() => ops.createSubenvs(`${covered}subenvs: []\n`, COMP_SUBS), /coverage on cmd/);
  // an unreadable text refuses nothing here (the parser's own error is shown elsewhere)
  assert.equal(ops.compositionRefusal("agents: [\n"), null);
});

test("composition: a gesture that adds such a thing to a bench that already is a composition is refused", () => {
  const bench = benchWithAgents();
  const composed = ops.createSubenvs(bench, COMP_SUBS);
  const refused = (fn, re) => assert.throws(() => fn(composed), re);
  const NO = /no composition \(subenvs\) on a bench with /;

  // coverage — by the plain gesture, by the one that keeps what was inferred, by "materialise"
  refused((t) => ops.addCoverage(t, "cmd"), /coverage on cmd \(/);
  const kept = { scoreboards: [{ name: "sbd", source: "cmd" }], coverage: ["cmd"] };
  refused((t) => ops.addCoverageKeeping(t, "rsp", kept), NO);
  refused((t) => ops.addScoreboardKeeping(t, { name: "x", source: "cmd", monitor: "rsp" }, kept), NO);
  refused((t) => ops.materializeAnalysis(t, kept), NO);
  // a scoreboard: single-stream is refused, two-stream and cross-block are what a composition has
  refused((t) => ops.addScoreboard(t, { name: "sb1", source: "cmd" }), /single-stream scoreboard "sb1"/);
  refused((t) => ops.addScoreboard(t, { name: "sb1", source: "cmd", monitor: "rsp", match: "out_of_order", matchKey: "x" }),
    /scoreboard "sb1" with match: out_of_order, match_key/);
  const two = ops.addScoreboard(composed, { name: "sb1", source: "cmd", monitor: "rsp" });
  assert.deepEqual(ops.parseQuvm(two).analysis.scoreboards, [{ name: "sb1", source: "cmd", monitor: "rsp" }]);
  assert.equal(
    ops.parseQuvm(ops.addScoreboard(two, { name: "x", source: "p1.prod_agent", monitor: "c1.cons_agent" })).analysis.scoreboards.length,
    2
  );
  // ... and its options, one edit each
  assert.throws(() => ops.setScoreboardField(two, "sb1", "monitor", ""), /single-stream scoreboard "sb1"/);
  assert.throws(() => ops.setScoreboardField(two, "sb1", "match", "out_of_order"), /scoreboard "sb1" with match: out_of_order/);
  assert.throws(() => ops.setScoreboardField(two, "sb1", "max_latency", 4), /scoreboard "sb1" with max_latency/);
  assert.throws(() => ops.setScoreboardField(two, "sb1", "reference_model.language", "c"), /scoreboard "sb1" with a C predictor/);
  assert.throws(() => ops.setScoreboardField(two, "sb1", "window.boundary", "x"), /scoreboard "sb1"/);
  // the values a composition's scoreboard may have are written, the no-op is the original text
  assert.equal(ops.setScoreboardField(two, "sb1", "match", "in_order"), two);
  assert.equal(ops.parseQuvm(ops.setScoreboardField(two, "sb1", "monitor", "c1.cons_agent")).analysis.scoreboards[0].monitor, "c1.cons_agent");

  // the rest of the bench
  refused((t) => ops.addProbe(t, { name: "pr", path: "u.x", width: 4 }), /the probe "pr"/);
  refused((t) => ops.addRegress(t), /a `regress:` block/);
  refused((t) => ops.addRegisterModel(t, { package: "ral_pkg", block: "blk", bus_agent: "cmd" }), /a register model/);
  refused((t) => ops.addClockDomain(t, "clk2"), /a `clock:` list/);
  refused((t) => ops.setAgentField(t, "rsp", "mode", "responder"), /the responder agent "rsp"/);
  refused((t) => ops.setAgentField(t, "cmd", "replicas", 2), /the replicated agent "cmd"/);
  refused((t) => ops.setBenchField(t, "kind", "vip"), /`kind: vip`/);
  assert.equal(ops.parseQuvm(ops.setBenchField(composed, "kind", "selftest")).kind, "selftest");
  // a reset list: on a top that kept its reset port by hand (a combinational top may)
  const withReset = byHand(composed, 'reset: ""', "reset: rst_n");
  assert.throws(() => ops.addResetDomain(withReset, "rst2_n"), /a `reset:` list/);
  assert.throws(() => ops.resetAsList(withReset), /a `reset:` list/);
  assert.equal(ops.resetAsList(composed), composed, "no reset port: nothing to list");

  // on a bench that is NOT a composition every one of these is written
  for (const edit of [
    (t) => ops.addCoverage(t, "cmd"),
    (t) => ops.addScoreboard(t, { name: "sb1", source: "cmd" }),
    (t) => ops.materializeAnalysis(t, kept),
    (t) => ops.addProbe(t, { name: "pr", path: "u.x", width: 4 }),
    (t) => ops.addRegress(t),
    (t) => ops.addClockDomain(t, "clk2"),
    (t) => ops.addResetDomain(t, "rst2_n"),
  ]) {
    assert.notEqual(edit(bench), bench);
  }
  // replicas next to a second agent is refused on any bench — by another rule
  // (quick-uvm 1.6.0: "must be the SOLE agent", `replicasRefusal`)
  assert.throws(() => ops.setAgentField(bench, "cmd", "replicas", 2), /must be the bench's only agent/);
});

test("composition: a top that already has such things is edited and repaired one step at a time", () => {
  // written by hand (or by the gestures before these walls): coverage on both
  // agents, a single-stream scoreboard with three options, a probe
  const broken =
    `${ops.createSubenvs(benchWithAgents(), COMP_SUBS)}` +
    "analysis:\n  coverage: [cmd, rsp]\n  scoreboards:\n" +
    "    - { name: sb1, source: cmd, match: out_of_order, match_key: y, max_latency: 4 }\n" +
    "probes:\n  - { name: pr, path: u.x }\n";
  const said = (text) => ops.compositionBlockers(ops.parseQuvm(text)).join(" | ");
  assert.match(said(broken), /coverage on cmd, rsp.*single-stream scoreboard "sb1".*with match: out_of_order, match_key, max_latency.*the probe "pr"/);

  // each step takes ONE thing away and changes the phrase of what is left — the
  // rest was there before, so no step is refused for it
  let t = ops.setScoreboardField(broken, "sb1", "max_latency", "");
  assert.match(said(t), /with match: out_of_order, match_key \(/);
  t = ops.setScoreboardField(t, "sb1", "monitor", "rsp");
  assert.doesNotMatch(said(t), /single-stream/);
  t = ops.setScoreboardField(t, "sb1", "match", "in_order"); // takes match_key with it
  assert.doesNotMatch(said(t), /scoreboard "sb1"/);
  t = ops.removeCoverage(t, "rsp");
  assert.match(said(t), /coverage on cmd \(/);
  // what is already there is not "introduced" by an edit of it ...
  assert.equal(ops.addCoverage(t, "cmd"), t);
  assert.notEqual(ops.upgradeCoverage(t, "cmd", "x"), t);
  assert.equal(ops.parseQuvm(ops.renameAgent(t, "cmd", "req")).analysis.coverage[0], "req");
  // ... but one MORE of the same kind is
  assert.throws(() => ops.addCoverage(t, "rsp"), /coverage on rsp \(/);
  assert.throws(() => ops.addProbe(t, { name: "qr", path: "u.y" }), /the probe "qr" \(/);
  t = ops.removeProbe(ops.removeCoverage(t, "cmd"), "pr");
  assert.deepEqual(ops.compositionBlockers(ops.parseQuvm(t)), []);
  assert.deepEqual(ops.parseQuvm(t).analysis.scoreboards, [{ name: "sb1", source: "cmd", monitor: "rsp" }]);

  // one violation per element: the keys tell them apart, the phrases group them
  const vs = ops.compositionViolations(ops.parseQuvm(broken));
  assert.deepEqual(vs.map((v) => v.kind), ["coverage", "coverage", "single-stream", "option", "option", "option", "probe"]);
  assert.equal(new Set(vs.map((v) => v.key)).size, vs.length);
  assert.equal(ops.describeComposition(vs).length, 4);
});

test("composition: what the panel does not offer is what the mutation refuses, with the same reason", () => {
  const bench = benchWithAgents();
  const composed = ops.createSubenvs(bench, COMP_SUBS);
  const forbids = (text, kind) => ops.compositionForbids(ops.parseQuvm(text), kind);
  // a bench without blocks forbids nothing — also with `subenvs: []`, or no config yet
  for (const kind of ["coverage", "single-stream", "option", "probe", "regress", "register-model", "clock-list", "reset-list", "responder", "replicated", "parameterized", "vip"]) {
    assert.equal(forbids(bench, kind), null, kind);
    assert.match(forbids(composed, kind), /^not on a composition \(a bench with subenvs\) — \S/, kind);
  }
  assert.equal(forbids(`${bench}subenvs: []\n`, "coverage"), null);
  assert.equal(ops.compositionForbids(null, "coverage"), null);
  assert.equal(ops.compositionForbids(undefined, "coverage"), null);
  assert.equal(ops.compositionForbids({ subenvs: 5 }, "coverage"), null);
  // the reason is the one the mutation's refusal gives for the same thing
  const why = (kind) => forbids(composed, kind).replace(/^.* — /, "");
  const refusal = (fn) => {
    try {
      fn();
    } catch (e) {
      return e.message;
    }
    return "";
  };
  assert.ok(refusal(() => ops.addCoverage(composed, "cmd")).includes(why("coverage")));
  assert.ok(refusal(() => ops.addScoreboard(composed, { name: "s", source: "cmd" })).includes(why("single-stream")));
  assert.ok(refusal(() => ops.addProbe(composed, { name: "pr", path: "u.x" })).includes(why("probe")));
  assert.ok(refusal(() => ops.addRegress(composed)).includes(why("regress")));
  assert.ok(refusal(() => ops.addClockDomain(composed, "clk2")).includes(why("clock-list")));
  assert.ok(refusal(() => ops.setAgentField(composed, "rsp", "mode", "responder")).includes(why("responder")));
  assert.ok(refusal(() => ops.setAgentField(composed, "cmd", "replicas", 2)).includes(why("replicated")));
});

// ------------------------------------------------- the adversarial review of #90

test("composition: what a composition's top takes since quick-uvm 1.4.0 is no wall; what the generator refuses still is", () => {
  // up to 1.3.0 a composition left these out without a word, and they were walls
  // of their own; quick-uvm 1.4.0 (QuickUVM#144) and later generate them
  const b = (cfg) => ops.compositionBlockers(cfg);
  assert.deepEqual(b({ virtual_sequences: [{ name: "v", body: [] }, { name: "w" }] }), []);
  assert.deepEqual(b({ tests: [{ name: "t", vseq: "v" }, { name: "u", sequence: { agent: "a", name: "s" } }] }), []);
  assert.deepEqual(b({ auto_vseq_mode: "sequential" }), []);
  assert.deepEqual(b({ agents: [{ name: "io", from_vip: "vip/io.qvip" }] }), []);
  // refused only once the shell has taken the reset away
  assert.match(b({ agents: [{ name: "a", reset: "rst_n" }] })[0], /^agent "a" with its own `reset:` \(/);
  // a string count is the generator's count
  assert.match(b({ agents: [{ name: "a", replicas: "2" }] })[0], /the replicated agent "a"/);
  // a bound of 0 is a bound written in the file
  assert.match(b({ analysis: { scoreboards: [{ name: "s", source: "a", monitor: "b", max_latency: 0 }] } })[0], /with max_latency/);

  const bench = benchWithAgents();
  const vseq = { name: "both", mode: "parallel", steps: [{ agent: "cmd", sequence: "cmd_seq" }] };
  const ran = ops.setTestField(ops.addVirtualSequence(bench, vseq), "sys_test", "vseq", "both");
  const composed = ops.createSubenvs(bench, COMP_SUBS);
  const REFUSED = ["coverage", "single-stream", "option", "probe", "regress", "register-model", "clock-list", "reset-list", "responder", "replicated", "parameterized", "vip", "agent-reset"];
  const forbids = (kind) => ops.compositionForbids(ops.parseQuvm(composed), kind);

  // making a composition of a bench that has them
  assert.equal(ops.compositionRefusal(ran), null);
  const made = ops.parseQuvm(ops.createSubenvs(ran, COMP_SUBS));
  assert.deepEqual(made.virtual_sequences.map((v) => v.name), ["both"]);
  assert.equal(made.tests[0].vseq, "both");
  assert.equal(made.dut.combinational, true);
  // adding them to one
  let t = ops.addVirtualSequence(composed, vseq);
  t = ops.setTestField(t, "sys_test", "vseq", "both");
  assert.equal(ops.parseQuvm(t).tests[0].vseq, "both");
  const lib = ops.addAgentSequence(composed, "cmd", { name: "burst", kind: "random", count: 4 });
  assert.deepEqual(ops.parseQuvm(ops.setTestSequence(lib, "sys_test", { agent: "cmd", name: "burst" })).tests[0].sequence, { agent: "cmd", name: "burst" });
  assert.ok(ops.addVipAgent(composed, "io", "vip/io.qvip").includes("from_vip"));
  assert.equal(ops.parseQuvm(ops.setBenchField(composed, "auto_vseq_mode", "sequential")).auto_vseq_mode, "sequential");
  assert.equal(ops.parseQuvm(ops.setBenchField(composed, "auto_virtual_sequences", false)).auto_virtual_sequences, false);
  assert.deepEqual(ops.compositionBlockers(ops.parseQuvm(t)), []);
  // ...on every version said: unknown and older are judged as the minimum
  for (const ver of [null, "1.4.0", "1.3.0", "1.2.0"]) {
    withGenerator(ver, () => {
      assert.equal(ops.compositionRefusal(ran), null, String(ver));
      assert.ok(ops.addVirtualSequence(composed, vseq).includes("both"), String(ver));
    });
  }

  // what the generator REFUSES is still refused, by the mutations and the panel
  for (const kind of REFUSED) {
    assert.match(forbids(kind), /^not on a composition/, kind);
  }
  assert.throws(() => ops.addCoverage(composed, "cmd"), /coverage on cmd/);
  assert.throws(() => ops.addScoreboard(composed, { name: "s", source: "cmd" }), /single-stream scoreboard "s"/);
  assert.throws(() => ops.addProbe(composed, { name: "pr", path: "u.x" }), /the probe "pr"/);
  assert.throws(() => ops.setAgentField(composed, "rsp", "mode", "responder"), /the responder agent "rsp"/);
  // a refusal names what is refused, and only that
  const both = ops.compositionRefusal(ops.addCoverage(ran, "cmd"));
  assert.match(both, /^QuickUVM generates no composition \(subenvs\) on a bench with coverage on cmd/);
  assert.doesNotMatch(both, /leaves out|virtual sequence/);
  assert.throws(() => ops.createSubenvs(ops.addCoverage(ran, "cmd"), COMP_SUBS), (e) => e.message === both);
  // what is not such a thing is still written
  assert.ok(ops.setTestField(composed, "sys_test", "num_items", 7) !== composed);
  assert.ok(ops.addTest(composed, "second_test") !== composed);
});

test("composition (review): the top stays a shell — Set as DUT does not write the clock and the reset back", () => {
  const composed = ops.createSubenvs(benchWithAgents(), COMP_SUBS);
  const again = ops.parseQuvm(ops.setDut(composed, DUT));
  assert.deepEqual(again.dut, { name: "soc_top", clock: "clk", reset: "", combinational: true });
  assert.equal(again.reset, undefined, "no `external: true` for a reset the shell does not have");
  assert.deepEqual(ops.compositionBlockers(again), []);
  // the name is still set (the gesture renames the container), and a hand-written
  // reset mapping on the shell goes, as it does at "Create subenv"
  const renamed = ops.parseQuvm(ops.setDut(`${composed}reset:\n  external: true\n`, { ...DUT, module: "other_top" }));
  assert.equal(renamed.dut.name, "other_top");
  assert.equal(renamed.dut.combinational, true);
  assert.equal(renamed.reset, undefined);
  // one block is no composition yet: the gesture is the ordinary one
  const one = ops.createSubenvs(benchWithAgents(), [COMP_SUBS[0]]);
  assert.equal(ops.parseQuvm(ops.setDut(one, DUT)).dut.combinational, undefined);
  // flat is refused on a composition (the generator's rule), and only as an edit
  assert.throws(() => ops.setBenchField(composed, "layout", "flat"), /needs `layout: packaged`/);
  assert.throws(() => ops.setBenchField(composed, "layout", ""), /needs `layout: packaged`/);
  const flat = byHand(composed, "layout: packaged\n", "");
  assert.equal(ops.setBenchField(flat, "layout", "flat"), flat, "already flat by hand: nothing to refuse, nothing to write");
  assert.ok(ops.setBenchField(benchWithAgents(), "layout", "packaged").includes("layout: packaged"));
});

test("composition (review): the shell comes with the second block, on a dut that is one", () => {
  const bench = benchWithAgents();
  // no block: the original text, whatever the bench has
  assert.equal(ops.createSubenvs(bench, []), bench);
  const loaded = ops.addCoverage(bench, "cmd");
  assert.equal(ops.createSubenvs(loaded, []), loaded);
  // one block: an entry, and the clock and the reset as they were
  const one = ops.createSubenvs(bench, [COMP_SUBS[0]]);
  const c1 = ops.parseQuvm(one);
  assert.equal(c1.subenvs.length, 1);
  assert.equal(c1.dut.combinational, undefined);
  assert.equal(c1.dut.reset, "rst_n");
  assert.deepEqual(c1.reset, { external: true });
  assert.equal(c1.layout, "packaged");
  // the second block makes it one
  const two = ops.parseQuvm(ops.createSubenvs(one, [COMP_SUBS[1]]));
  assert.deepEqual([two.dut.combinational, two.dut.reset, two.reset], [true, "", undefined]);
  // what a composition cannot have is refused from the first block on
  assert.throws(() => ops.createSubenvs(loaded, [COMP_SUBS[0]]), /coverage on cmd/);
  // a selftest without a DUT composes as it is: no nameless `dut:` is invented
  const selftest = "project:\n  name: st\nkind: selftest\nlayout: packaged\nagents:\n  - { name: a, interface: a_if, sequence_item: a_item }\n";
  const st = ops.parseQuvm(ops.createSubenvs(selftest, COMP_SUBS));
  assert.equal(st.dut, undefined);
  assert.equal(st.subenvs.length, 2);
  // a `dut` that is not a mapping is not this mutation's to rewrite — and no library sentence
  for (const junk of ["dut:\n", "dut: 5\n", "x: &d { name: d }\ndut: *d\n"]) {
    assert.doesNotThrow(() => ops.createSubenvs(`project:\n  name: p\n${junk}`, COMP_SUBS), junk);
  }
});

test("composition (review): a scoreboard is keyed by its name and its place, not by `sbd`", () => {
  const composed = ops.createSubenvs(benchWithAgents(), COMP_SUBS);
  // an unnamed single-stream scoreboard (by hand) is not the one NAMED sbd
  const unnamed = `${composed}analysis:\n  scoreboards:\n    - { source: cmd }\n`;
  assert.throws(() => ops.addScoreboard(unnamed, { name: "sbd", source: "rsp" }), /single-stream scoreboard "sbd"/);
  assert.throws(() => ops.addScoreboard(unnamed, { name: "other", source: "rsp" }), /single-stream scoreboard "other"/);
  const pair = `${composed}analysis:\n  scoreboards:\n    - { source: cmd }\n    - { name: sbd, source: cmd, monitor: rsp }\n`;
  assert.throws(() => ops.setScoreboardField(pair, "sbd", "monitor", ""), /single-stream scoreboard "sbd"/);
  // two entries of one name: each is its own
  const twins = `${composed}analysis:\n  scoreboards:\n    - { name: x, source: cmd, monitor: rsp }\n    - { name: x, source: cmd }\n`;
  assert.throws(() => ops.setScoreboardField(twins, "x", "monitor", ""), /single-stream scoreboard "x"/);
  // an entry of another name written in FRONT moves no key (the keeping folds write the new one first)
  const single = `${composed}analysis:\n  scoreboards:\n    - { name: old, source: cmd }\n`;
  const fronted = byHand(single, "    - { name: old, source: cmd }", "    - { name: fresh, source: cmd, monitor: rsp }\n    - { name: old, source: cmd }");
  const keys = (text) => ops.compositionViolations(ops.parseQuvm(text)).map((v) => v.key);
  assert.deepEqual(keys(fronted), keys(single));
  // the repair of the unnamed one is not refused
  assert.ok(ops.addScoreboard(unnamed, { name: "two", source: "cmd", monitor: "rsp" }) !== unnamed);
});

test("composition (review): a scoreboard or bench edit that changes nothing returns the original text", () => {
  const composed = ops.createSubenvs(benchWithAgents(), COMP_SUBS);
  // hand formatting the serialiser would rewrite: `{name: …}` -> `{ name: … }`
  const hand = `${composed}analysis:\n  scoreboards:\n    - {name: s1, source: cmd, monitor: rsp}\n`;
  assert.equal(ops.setScoreboardField(hand, "s1", "monitor", "rsp"), hand);
  assert.equal(ops.setScoreboardField(hand, "s1", "match", "in_order"), hand);
  assert.equal(ops.setScoreboardField(hand, "s1", "max_latency", ""), hand);
  assert.equal(ops.setBenchField(hand, "layout", "packaged"), hand);
  assert.equal(ops.setBenchField(hand, "kind", "bench"), hand);
  assert.ok(ops.setScoreboardField(hand, "s1", "source", "rsp") !== hand, "a real edit is still one");
  // the refusal of a window on a two-stream scoreboard gives the composition's reason, not a dead end
  assert.throws(
    () => ops.setScoreboardField(hand, "s1", "window.boundary", "last"),
    (e) => /scoreboard "s1" with a window \(a composition's scoreboard is in-order/.test(e.message) && !/SINGLE-stream/.test(e.message)
  );
  const flat = hand.replace(/layout: packaged\nsubenvs:[\s\S]*?(?=analysis:)/, "");
  assert.throws(() => ops.setScoreboardField(flat, "s1", "window.boundary", "last"), /needs a SINGLE-stream scoreboard/);
  // a window with a length and no boundary (by hand): resetting the length takes the key away
  const lone = `${composed}analysis:\n  scoreboards:\n    - { name: s1, source: cmd, window: { length: 4 } }\n`;
  assert.equal(ops.parseQuvm(ops.setScoreboardField(lone, "s1", "window.length", "")).analysis.scoreboards[0].window, undefined);
  // a whole window keeps its length when only the length is cleared (it would be invalid)
  const whole = `${composed}analysis:\n  scoreboards:\n    - { name: s1, source: cmd, window: { boundary: last, length: 4 } }\n`;
  assert.equal(ops.setScoreboardField(whole, "s1", "window.length", ""), whole);
});

// --------------------------------------- the rules follow the installed generator

/** runs `fn` with the generator said to be `version`, and says "unknown" again
 *  afterwards — the suite's other tests are written for an unknown version,
 *  which is judged as the minimum */
function withGenerator(version, fn) {
  ops.setGeneratorVersion(version);
  try {
    return fn();
  } finally {
    ops.setGeneratorVersion(null);
  }
}

test("generator version: read from what quick-uvm prints, compared as numbers; unknown and older are judged as the minimum", () => {
  assert.equal(ops.MIN_GENERATOR, "1.10.0");
  assert.equal(ops.parseGeneratorVersion("quick-uvm, version 1.4.0"), "1.4.0");
  assert.equal(ops.parseGeneratorVersion("-c, version 1.10.2\r\n"), "1.10.2");
  assert.equal(ops.parseGeneratorVersion("1.3.0"), "1.3.0");
  for (const junk of ["", "version", "1.4", null, undefined, 14, {}]) {
    assert.equal(ops.parseGeneratorVersion(junk), null, String(junk));
  }
  // unknown: the minimum's rules, and nothing to refuse
  assert.equal(ops.generatorVersion(), null);
  assert.equal(ops.generatorBelowMinimum(), null);
  assert.ok(ops.generatorAtLeast(1, 0) && ops.generatorAtLeast(1, 7) && ops.generatorAtLeast(1, 10), "unknown is judged as 1.10.0");
  assert.ok(!ops.generatorAtLeast(1, 10, 1) && !ops.generatorAtLeast(1, 11), "...and as nothing newer");
  withGenerator("1.10.0", () => {
    assert.equal(ops.generatorVersion(), "1.10.0");
    assert.equal(ops.generatorBelowMinimum(), null);
    assert.ok(ops.generatorAtLeast(1, 10) && ops.generatorAtLeast(1, 7, 9) && ops.generatorAtLeast(0, 9));
    assert.ok(!ops.generatorAtLeast(1, 10, 1) && !ops.generatorAtLeast(1, 11) && !ops.generatorAtLeast(2, 0));
  });
  // older — the previous minimum included: said (the host refuses to run it),
  // and judged as the minimum
  for (const old of ["1.9.0", "1.9.12", "1.8.0", "1.7.0", "1.6.0", "1.5.0", "1.4.0", "1.3.0", "1.2.0", "0.9.2"]) {
    withGenerator(old, () => {
      assert.equal(ops.generatorBelowMinimum(), old);
      assert.ok(ops.generatorAtLeast(1, 10), old);
      assert.ok(!ops.generatorAtLeast(1, 11), old);
    });
  }
  // 1.11 is after 1.9 and 1.10: numbers, not text
  withGenerator("1.11.0", () => assert.ok(ops.generatorAtLeast(1, 11) && !ops.generatorBelowMinimum()));
  withGenerator("2.0.0", () => assert.ok(ops.generatorAtLeast(1, 11)));
  // it says whether what is KNOWN changed — the host re-checks only then
  assert.equal(ops.setGeneratorVersion("1.10.0"), true);
  assert.equal(ops.setGeneratorVersion("quick-uvm, version 1.10.0"), false);
  assert.equal(ops.setGeneratorVersion("garbage"), true, "unreadable is unknown");
  assert.equal(ops.setGeneratorVersion(null), false);
});

test("generator version (review): strict reading — the word `version`, or the bare number; a pre-release is before its release", () => {
  // what the review found the first cut taking: a Python version, a number in a name
  assert.equal(ops.parseGeneratorVersion("Python 3.11.2"), null);
  assert.equal(ops.parseGeneratorVersion("Python 3.11.2 (venv activated)\nquick-uvm, version 1.3.0"), "1.3.0");
  assert.equal(ops.parseGeneratorVersion("quick-uvm-1.3.0.exe, version 1.4.0"), "1.4.0");
  assert.equal(ops.parseGeneratorVersion("C:/tools/quick-uvm-1.3.0/bin"), null);
  assert.equal(ops.parseGeneratorVersion("  1.4.0\r\n"), "1.4.0"); // resolve's JSON field
  assert.equal(ops.parseGeneratorVersion("v1.4.0"), "1.4.0");
  // pre-releases come BEFORE their release: they may not have the fix — one of
  // the minimum is below the minimum, one of a later release is before it
  for (const pre of ["1.10.0rc1", "1.10.0.dev3", "1.10.0-beta", "1.10.0a1", "quick-uvm, version 1.10.0rc2"]) {
    withGenerator(pre, () => {
      assert.ok(ops.generatorVersion().startsWith("1.10.0"), pre);
      assert.equal(ops.generatorBelowMinimum(), ops.generatorVersion(), pre);
    });
  }
  for (const pre of ["1.11.0rc1", "1.11.0.dev3", "1.11.0-beta"]) {
    withGenerator(pre, () => {
      assert.equal(ops.generatorBelowMinimum(), null, pre);
      assert.equal(ops.generatorAtLeast(1, 11), false, pre);
      assert.equal(ops.generatorAtLeast(1, 10, 9), true, pre);
    });
  }
  // local and post builds are the release
  for (const rel of ["1.10.0+g12ab", "1.10.0.post1", "1.10.0"]) {
    withGenerator(rel, () => assert.equal(ops.generatorBelowMinimum(), null, rel));
  }
  // ...of an older release too: still below the minimum
  for (const rel of ["1.7.0+g12ab", "1.7.0.post1"]) {
    withGenerator(rel, () => assert.equal(ops.generatorBelowMinimum(), rel, rel));
  }
  for (const rel of ["1.11.0+g12ab", "1.11.0.post1", "1.11.0"]) {
    withGenerator(rel, () => assert.equal(ops.generatorAtLeast(1, 11), true, rel));
  }
  // the patch number counts, both ways
  withGenerator("1.10.2", () => {
    assert.ok(ops.generatorAtLeast(1, 10, 2) && ops.generatorAtLeast(1, 10, 1));
    assert.ok(!ops.generatorAtLeast(1, 10, 3));
  });
  // a changed suffix is a changed version
  ops.setGeneratorVersion("1.10.0rc1");
  assert.equal(ops.setGeneratorVersion("1.10.0"), true);
  ops.setGeneratorVersion(null);
});

test("composition (review of #91): the walls that are left are the generator's own refusals", () => {
  const bench = benchWithAgents();
  const composed = ops.createSubenvs(bench, COMP_SUBS);
  const pure = ops.createSubenvs(ops.setDut(ops.newConfigText("sys"), DUT), COMP_SUBS); // no agent of its own
  const vseq = (name) => ({ name, mode: "parallel", steps: [{ agent: "cmd", sequence: "cmd_seq" }] });
  withGenerator("1.8.0", () => {
    // `auto_virtual_sequences: false` and no agent that sends: tests with nothing to start
    assert.throws(() => ops.setBenchField(pure, "auto_virtual_sequences", false), /test "sys_test" with nothing to start/);
    assert.match(ops.autoVseqOffBlocker(ops.parseQuvm(pure)), /^not on this composition — /);
    const passive = ops.setAgentActive(ops.setAgentActive(composed, "cmd", false), "rsp", false);
    assert.throws(() => ops.setBenchField(passive, "auto_virtual_sequences", false), /nothing to start/);
    // ...with an agent that sends, it is what it means on a flat bench
    assert.equal(ops.autoVseqOffBlocker(ops.parseQuvm(composed)), null);
    const off = ops.setBenchField(composed, "auto_virtual_sequences", false);
    assert.equal(ops.parseQuvm(off).auto_virtual_sequences, false);
    // ...and a test that names its own sequence is not idle
    const named = ops.setTestField(pure, "sys_test", "vseq", "soc_top_vseq");
    assert.equal(ops.compositionIdleTests(ops.parseQuvm(ops.setBenchField(named, "auto_virtual_sequences", false))).length, 0);
    // a new test on an idle top is one more test with nothing to start
    const idle = `${pure}auto_virtual_sequences: false\n`;
    assert.throws(() => ops.addTest(idle, "t2"), /test "t2" with nothing to start/);

    // a declared virtual sequence named like another generated file
    // (the DUT of `benchWithAgents` is `soc_top`; its test, `sys_test`)
    for (const name of ["sys_test", "soc_top_env", "soc_top_vseq", "soc_top_base_vseq", "cmd_seq", "cmd_driver", "tb_top"]) {
      assert.throws(() => ops.addVirtualSequence(composed, vseq(name)), /named like another generated file/, name);
    }
    assert.ok(ops.addVirtualSequence(composed, vseq("smoke")).includes("smoke"));
    // the other way round: a test named like a declared virtual sequence
    const withSmoke = ops.addVirtualSequence(composed, vseq("smoke"));
    assert.throws(() => ops.addTest(withSmoke, "smoke"), /"smoke", named like another generated file/);
    // the blocks' names, which only the host knows
    const blocks = {
      p1: { dut: { name: "producer" }, agents: [{ name: "prod_agent" }], virtual_sequences: [{ name: "vseq" }] },
      c1: { dut: { name: "consumer" }, agents: [{ name: "cons_agent" }] },
    };
    const names = ops.compositionGeneratedNames(ops.parseQuvm(composed), blocks);
    for (const n of ["vseq", "producer_env", "prod_agent_seq", "cons_agent_driver", "soc_top_vseq", "sys_test"]) {
      assert.ok(names.has(n), n);
    }
    assert.deepEqual(ops.compositionVseqNameClashes(ops.parseQuvm(ops.addVirtualSequence(composed, vseq("vseq"))), blocks), ["vseq"]);
    // a block composed under a namespace has prefixed names: not claimed
    const twice = { ...ops.parseQuvm(composed), subenvs: [{ name: "p1", config: "a.yaml" }, { name: "c1", config: "a.yaml" }] };
    assert.ok(!ops.compositionGeneratedNames(twice, blocks).has("producer_env"));
    // the files of a block's probes, where the composition takes them along (1.14.0)
    const probed = { p1: { ...blocks.p1, probes: [{ name: "a", path: "a" }] }, c1: { ...blocks.c1, probes: [{ name: "b", path: "b", coverage: true }] } };
    const files = (cfg = ops.parseQuvm(composed)) =>
      [...ops.compositionGeneratedNames(cfg, probed)].filter((n) => /_probe_/.test(n)).sort();
    assert.deepEqual(files(), []);
    withGenerator("1.14.0", () => {
      assert.deepEqual(files(), ["consumer_probe_if", "consumer_probe_monitor", "producer_probe_if"]);
      assert.deepEqual(files(twice), []);
      const clash = ops.parseQuvm(ops.addVirtualSequence(composed, vseq("consumer_probe_monitor")));
      assert.deepEqual(ops.compositionVseqNameClashes(clash, probed), ["consumer_probe_monitor"]);
    });

    // what a test's own sequence MEANS on a composition, said
    assert.match(ops.compositionStimulusNote(ops.parseQuvm(composed)), /runs only that — the composed blocks get no stimulus; `soc_top_vseq`/);
    assert.equal(ops.compositionStimulusNote(ops.parseQuvm(bench)), null);
  });
  // unknown and older are judged as the minimum
  for (const ver of [null, "1.4.0", "1.3.0"]) {
    withGenerator(ver, () => {
      assert.match(ops.autoVseqOffBlocker(ops.parseQuvm(pure)), /^not on this composition — /, String(ver));
      assert.ok(ops.compositionStimulusNote(ops.parseQuvm(composed)), String(ver));
    });
  }
});

test("composition: the panel does not offer taking a test's own choice away where the mutation refuses it", () => {
  // an idle composition (`auto_virtual_sequences: false`, no boundary agent that
  // sends): a test that names its own sequence must keep it — the Vseq row
  // offered "— none —" and the mutation refused it (idle-tests)
  const pure = ops.createSubenvs(ops.setDut(ops.newConfigText("sys"), DUT), COMP_SUBS);
  const named = ops.setTestField(pure, "sys_test", "vseq", "soc_top_vseq");
  const idle = ops.setBenchField(named, "auto_virtual_sequences", false);
  const cfg = ops.parseQuvm(idle);
  assert.match(ops.testChoiceRemovalBlocker(cfg, "sys_test", "vseq"), /^not on this composition — with `auto_virtual_sequences: false`/);
  assert.throws(() => ops.setTestField(idle, "sys_test", "vseq", ""), /nothing to start/);
  // the same for a library sequence chosen instead
  const lib = `${idle.replace("tests:\n  - { name: sys_test, vseq: soc_top_vseq }", "tests:\n  - { name: sys_test, sequence: { agent: x, name: y } }")}`;
  assert.notEqual(lib, idle, "the fixture did not apply");
  assert.match(ops.testChoiceRemovalBlocker(ops.parseQuvm(lib), "sys_test", "sequence"), /^not on this composition — /);
  // where the mutation writes it, the panel offers it: an agent that sends, the
  // automatic sequence on, a flat bench, another test
  const composed = ops.setBenchField(
    ops.setTestField(ops.createSubenvs(benchWithAgents(), COMP_SUBS), "sys_test", "vseq", "soc_top_vseq"),
    "auto_virtual_sequences",
    false
  );
  assert.equal(ops.testChoiceRemovalBlocker(ops.parseQuvm(composed), "sys_test", "vseq"), null);
  assert.ok(ops.setTestField(composed, "sys_test", "vseq", "") !== composed);
  assert.equal(ops.testChoiceRemovalBlocker(ops.parseQuvm(named), "sys_test", "vseq"), null);
  assert.equal(ops.testChoiceRemovalBlocker(cfg, "other", "vseq"), null);
  assert.equal(ops.testChoiceRemovalBlocker({ tests: [{ name: "t", vseq: "v" }] }, "t", "vseq"), null);
  for (const junk of [null, {}, { tests: 5 }, { tests: [null, 7] }]) {
    assert.doesNotThrow(() => ops.testChoiceRemovalBlocker(junk, "t", "vseq"));
  }
});

test("composition (review of #91): the clock units of a composition's top and its clocked blocks", () => {
  const top = ops.parseQuvm(ops.createSubenvs(benchWithAgents(), COMP_SUBS)); // clock 10 ns
  const ps = { dut: { name: "blk", clock: "clk", reset: "rst_n" }, clock: { period: 4000, unit: "ps" }, agents: [{ name: "a" }] };
  const ns = { ...ps, clock: { period: 10, unit: "ns" } };
  const comb = { dut: { name: "c", combinational: true }, agents: [{ name: "b" }] };
  withGenerator("1.8.0", () => {
    assert.deepEqual(ops.compositionClockUnitMismatch(top, { p1: ps, c1: ps }), { top: "ns", blocks: "ps" });
    assert.equal(ops.compositionClockUnitMismatch(top, { p1: ns, c1: ns }), null);
    // a block with no `clock:` is in ns (the default)
    assert.equal(ops.compositionClockUnitMismatch(top, { p1: { ...ps, clock: undefined }, c1: ns }), null);
    // nothing on the top's clk (no agent, every block clocked): its unit is not used
    assert.equal(ops.compositionClockUnitMismatch({ ...top, agents: [] }, { p1: ps, c1: ps }), null);
    // ...but a combinational block is on it
    assert.deepEqual(ops.compositionClockUnitMismatch({ ...top, agents: [] }, { p1: ps, c1: comb }), { top: "ns", blocks: "ps" });
    // an agent on a block's clock (`block:`, QuickUVM#145) is not on the top's
    // clk: with every agent there, nothing is; one free agent is enough
    assert.ok(top.agents.length > 1);
    const onBlock = top.agents.map((a) => ({ ...a, block: "p1" }));
    assert.equal(ops.compositionClockUnitMismatch({ ...top, agents: onBlock }, { p1: ps, c1: ps }), null);
    const oneFree = onBlock.map((a, i) => (i === 0 ? { ...a, block: undefined } : a));
    assert.deepEqual(ops.compositionClockUnitMismatch({ ...top, agents: oneFree }, { p1: ps, c1: ps }), { top: "ns", blocks: "ps" });
    assert.deepEqual(ops.compositionClockUnitMismatch({ ...top, agents: onBlock }, { p1: ps, c1: comb }), { top: "ns", blocks: "ps" });
    // unknown or nested blocks: nothing is claimed
    assert.equal(ops.compositionClockUnitMismatch(top, { p1: ps }), null);
    assert.equal(ops.compositionClockUnitMismatch(top, { p1: ps, c1: { ...ps, subenvs: [{ name: "x" }] } }), null);
  });
});

test("vipAgentReset: from the manifest of a 1.4.0 VIP, from the interface of an older one, nothing claimed otherwise", () => {
  const manifest = (reset) => `qvip_version: 1\nagents:\n  io:\n    package: io_pkg\n    filelist: io_pkg.f\n    interface: io_if\n${reset ? `    reset: ${reset}\n` : ""}    config: {name: io}\n`;
  assert.equal(ops.vipAgentInterface(manifest(), "io"), "io_if");
  assert.equal(ops.vipAgentInterface(manifest(), "nope"), null);
  // 1.4.0 writes the key
  assert.equal(ops.vipAgentReset(manifest("rst_n"), "io", null), "rst_n");
  // an older manifest says nothing: the generated interface does
  const iface = (ports) => `// header\n// interface io_if (input clk, input fake);\ninterface io_if ${ports};\n  logic x;\nendinterface\n`;
  assert.equal(ops.vipAgentReset(manifest(), "io", iface("(input clk, input rst_n)")), "rst_n");
  assert.equal(ops.vipAgentReset(manifest(), "io", iface("(input clk)")), null, "no reset");
  assert.equal(ops.vipAgentReset(manifest(), "io", iface("#(parameter W = 8) (input clk, input arst_ni)")), "arst_ni");
  assert.equal(ops.vipAgentReset(manifest(), "io", null), undefined, "neither says");
  assert.equal(ops.vipAgentReset(manifest(), "io", "not an interface"), undefined);
  assert.equal(ops.vipAgentReset("agents: [", "io", null), undefined, "an unreadable manifest");
  // a parameter list that nests parentheses, a block comment (the generator's
  // own reading, QuickUVM: `_interface_header_ports`)
  assert.equal(
    ops.vipAgentReset(manifest(), "io", "interface io_if #(parameter int W = $clog2(8)) /* c */ (input clk, input logic [0:0] arst_ni);"),
    "arst_ni"
  );
  assert.equal(ops.vipAgentReset(manifest(), "io", "/* interface io_if (input clk, input x); */\ninterface io_if #(parameter N = (2)) (input clk);"), null);
  // (review) a header that does not start with clk is not the generator's: unknown
  assert.equal(ops.vipAgentReset(manifest(), "io", "interface io_if (input clock);"), undefined);
});

test("vipResetConflict: a VIP and its consumer agree on the reset, both ways and by name (the refusals of quick-uvm 1.5.0)", () => {
  const bench = (extra = {}, dut = {}) => ({
    dut: { name: "buf", clock: "clk", reset: "rst_n", ...dut },
    agents: [{ name: "io", from_vip: "vip/gen/iovip.qvip" }],
    ...extra,
  });
  const io = { name: "io", interface: "io_if", ports: { inputs: [{ name: "din" }] } };
  const kind = (cfg, reset, vip = io) => ops.vipResetConflict(cfg, reset, vip)?.kind ?? null;
  const drives = { "external: true": bench({ reset: { external: true } }), unset: bench(), list: bench({ reset: [{ name: "rst_n", clock: "clk" }] }) };
  const none = { "dut.reset ''": bench({}, { reset: "" }), combinational: bench({}, { combinational: true, reset: "" }), "external: false": bench({ reset: { external: false } }) };
  for (const [what, cfg] of Object.entries(drives)) {
    assert.equal(kind(cfg, "rst_n"), null, what);
    // the reverse: the VIP's interface takes NO reset, the top drives one (1.4.0 exited 0)
    assert.deepEqual(ops.vipResetConflict(cfg, null, io), { kind: "takes-none", bench: "rst_n" }, what);
    // by name: the VIP's `rst_n` against the bench's `arst_n` (1.4.0 exited 0 too)
    const renamed = JSON.parse(JSON.stringify(cfg).replaceAll('"rst_n"', '"arst_n"'));
    assert.deepEqual(ops.vipResetConflict(renamed, "rst_n", io), { kind: "name-differs", bench: "arst_n" }, what);
  }
  for (const [what, cfg] of Object.entries(none)) {
    assert.equal(kind(cfg, "rst_n"), "needs-reset", what);
    assert.equal(kind(cfg, null), null, what);
  }
  // (review) the VIP agent drives the DUT's reset itself (an input port of that
  // name): an unset `external` infers no top reset — the interface gets none,
  // and a VIP without a reset agrees. Seen only with the manifest's agent.
  const drivesItself = { ...io, ports: { inputs: [{ name: "din" }, { name: "rst_n" }] } };
  assert.equal(kind(drives.unset, null, drivesItself), null);
  assert.equal(kind(drives.unset, null, null), "takes-none", "without the manifest's agent the rule cannot see it");
  // the VIP agent being ADDED (not yet in the bench) is seen too
  assert.equal(kind({ ...drives.unset, agents: [] }, null, drivesItself), null);
  // a reset list: the agent's entry, by its own `reset:`, else by its clock, else the first
  const two = bench({ clock: [{ name: "clk" }, { name: "clk2" }], reset: [{ name: "rst_n", clock: "clk" }, { name: "rst2_n", clock: "clk2" }] });
  assert.equal(kind(two, "rst_n"), null);
  assert.deepEqual(ops.vipResetConflict(two, "rst_n", { ...io, clock: "clk2" }), { kind: "name-differs", bench: "rst2_n" });
  assert.equal(kind(two, "rst2_n", { ...io, clock: "clk2" }), null);
  assert.equal(kind(two, "rst2_n", { ...io, reset: "rst2_n" }), null);
  // (review) a selftest connects no reset LIST to an interface (its top has no
  // multi-domain path): a VIP without a reset agrees, one with a reset floats
  const st = { ...drives.list, kind: "selftest" };
  assert.equal(kind(st, null), null);
  assert.equal(kind(st, "rst_n"), "needs-reset");
  assert.equal(kind({ ...drives["external: true"], kind: "selftest" }, null), "takes-none");
  // (review of D30) a reset LIST reaches the interfaces whatever `dut.reset`
  // says: `resetDriver` answers `none` for `dut.reset: ''` and a combinational
  // DUT, which is about the DUT's port. Judged by it, a VIP with a reset was
  // refused (it generates) and a VIP without one was let through (refused by
  // the generator) — probed on 1.5.0, both ways
  for (const dut of [{ reset: "" }, { combinational: true, reset: "" }]) {
    const listed = bench({ reset: [{ name: "rst_n", clock: "clk" }] }, dut);
    assert.equal(kind(listed, "rst_n"), null, JSON.stringify(dut));
    assert.deepEqual(ops.vipResetConflict(listed, null, io), { kind: "takes-none", bench: "rst_n" }, JSON.stringify(dut));
    assert.deepEqual(ops.vipResetConflict(listed, "arst_n", io), { kind: "name-differs", bench: "rst_n" }, JSON.stringify(dut));
    // ...except on a selftest, whose top connects no list
    assert.equal(kind({ ...listed, kind: "selftest" }, null), null, JSON.stringify(dut));
    assert.equal(kind({ ...listed, kind: "selftest" }, "rst_n"), "needs-reset", JSON.stringify(dut));
  }
  // a composition's top drives a boundary reset at the level the VIP waits
  // for (QuickUVM#145, since 1.8.0): only a manifest that does not say the
  // level (written before 1.8.0) is refused
  const composed = bench({ reset: { external: true }, subenvs: [{ name: "p1", config: "p.yaml" }, { name: "c1", config: "c.yaml" }] });
  assert.equal(kind(composed, "rst_n"), "composition");
  assert.equal(kind(composed, null), null);
  for (const low of [true, false]) {
    assert.equal(ops.vipResetConflict(composed, "rst_n", io, low), null, String(low));
    assert.equal(ops.vipResetConflict(composed, "arst", io, low), null, String(low));
    assert.equal(ops.vipResetConflict(composed, null, io, low), null, String(low));
  }
  assert.deepEqual(ops.vipResetConflict(composed, "rst_n", io, null), { kind: "composition" });
  // ...and the level does not change the answers of a flat bench
  for (const [cfg, reset] of [[drives["external: true"], "arst_n"], [drives["external: true"], null]]) {
    assert.deepEqual(
      ops.vipResetConflict(cfg, reset, io, true),
      ops.vipResetConflict(cfg, reset, io),
      String(reset)
    );
  }
  // the level, read from the manifest: a boolean or nothing
  const lowMan = (v) => `agents:\n  io:\n    interface: io_if\n    reset: rst_n\n${v === undefined ? "" : `    reset_active_low: ${v}\n`}`;
  assert.equal(ops.vipAgentResetActiveLow(lowMan(true), "io"), true);
  assert.equal(ops.vipAgentResetActiveLow(lowMan(false), "io"), false);
  assert.equal(ops.vipAgentResetActiveLow(lowMan(undefined), "io"), null);
  // read as the generator loads it (YAML 1.1): a plain `yes` / `off` is a
  // level, a quoted one is text (review of D33)
  assert.equal(ops.vipAgentResetActiveLow(lowMan('"yes"'), "io"), null);
  assert.equal(ops.vipAgentResetActiveLow(lowMan("yes"), "io"), true);
  assert.equal(ops.vipAgentResetActiveLow(lowMan("Off"), "io"), false);
  assert.equal(ops.vipAgentResetActiveLow(lowMan("1"), "io"), null);
  assert.equal(ops.vipAgentResetActiveLow(lowMan(true), "other"), null);
  for (const junk of ["", "agents: 5\n", "- a\n", "agents: {io: 5}\n", "agents:\n  io: [\n"]) {
    assert.equal(ops.vipAgentResetActiveLow(junk, "io"), null, junk);
  }
  // unknown: nothing is claimed
  for (const cfg of [...Object.values(drives), ...Object.values(none), composed]) {
    assert.equal(kind(cfg, undefined), null);
  }
  for (const junk of [null, {}, { subenvs: 5 }, { dut: 5 }, { reset: [null, 5], agents: 5 }]) {
    assert.doesNotThrow(() => ops.vipResetConflict(junk, null, io), JSON.stringify(junk));
    assert.doesNotThrow(() => ops.vipResetConflict(junk, "rst_n", null), JSON.stringify(junk));
  }
  // the manifest's agent, under the consumer's name
  const man = "agents:\n  io:\n    interface: io_if\n    config: {name: other, ports: {inputs: [{name: rst_n}]}}\n";
  assert.deepEqual(ops.vipAgentConfig(man, "io"), { name: "io", ports: { inputs: [{ name: "rst_n" }] } });
  assert.equal(ops.vipAgentConfig(man, "nope"), null);
  assert.equal(ops.vipAgentConfig("agents: [", "io"), null);
});


// the shapes of the validation checklist of Dec 2026, each asked of quick-uvm
// 1.6.0 (scenario 25 of test:e2e holds the generator's side)
const qBench = (dut = "dut: {name: pipe, clock: clk, reset: rst_n}\nreset: {external: true}\n") =>
  `project: {name: pipe}\nclock: {period: 10, unit: ns}\ntests: [{name: t1}]\n${dut}`;
const qAgent = (name, extra = "", ports = null) =>
  `  - name: ${name}\n    interface: ${name}_if\n    sequence_item: ${name}_item\n${extra}    ports:\n      ${
    ports ?? `inputs: [{name: d_${name}, width: 8}]\n      outputs: [{name: q_${name}, width: 8, randomize: false}]`
  }\n`;

test("replicasRefusal (checklist B3.3): quick-uvm 1.6.0's validate_replicas, rule by rule, the first one", () => {
  const r = (text) => ops.replicasRefusal(ops.parseQuvm(text));
  const rep = (n) => qAgent(n, "    replicas: 2\n");
  assert.equal(r(qBench() + "agents:\n" + rep("a")), null, "alone, top-driven reset: generates");
  assert.equal(r(qBench("dut: {name: pipe, clock: clk, reset: rst_n}\n") + "agents:\n" + rep("a")), null, "an unset external is the top's reset");
  assert.equal(r(qBench() + "agents:\n" + rep("a") + "analysis: {scoreboards: [{name: s, source: a}]}\n"), null, "a plain scoreboard");
  assert.deepEqual(r(qBench() + "agents:\n" + rep("a") + qAgent("b")), { agent: "a", index: 0, why: "not-sole" });
  assert.deepEqual(r(qBench() + "agents:\n" + rep("a") + rep("b")), { agent: "a", index: 0, why: "several" });
  assert.deepEqual(r(qBench("dut: {name: pipe, clock: clk, reset: ''}\n") + "agents:\n" + rep("a")), { agent: "a", index: 0, why: "no-reset" });
  // a reset port the top does not drive: `external: true` is the way out
  assert.deepEqual(r(qBench("dut: {name: pipe, clock: clk, reset: rst_n}\nreset: {external: false}\n") + "agents:\n" + rep("a")), { agent: "a", index: 0, why: "reset" });
  assert.deepEqual(r(qBench("dut: {name: pipe, combinational: true, reset: ''}\n") + "agents:\n" + rep("a")), { agent: "a", index: 0, why: "no-reset" });
  assert.deepEqual(r(qBench() + "agents:\n" + rep("a") + "analysis: {coverage: [a]}\n"), { agent: "a", index: 0, why: "coverage" });
  assert.deepEqual(r(qBench() + "agents:\n" + rep("a") + "analysis: {scoreboards: [{name: s, source: a, max_latency: 4}]}\n"), { agent: "a", index: 0, why: "scoreboard" });
  assert.deepEqual(
    r(qBench() + "agents:\n" + qAgent("a", "    replicas: 2\n", "inputs: [{name: d_a, width: 8}]\n      inouts: [{name: io_a, width: 1}]")),
    { agent: "a", index: 0, why: "inouts" }
  );
  assert.deepEqual(
    r(qBench("dut: {name: pipe, clock: clk, reset: rst_n}\n") + "clock: [{name: clk, period: 10}]\nreset: [{name: rst_n, clock: clk}]\nagents:\n" + rep("a")),
    { agent: "a", index: 0, why: "domains" }
  );
  // read the generator's way: "2" is 2; replicas 1 is no replica
  assert.deepEqual(r(qBench() + "agents:\n" + qAgent("a", "    replicas: \"2\"\n") + qAgent("b")), { agent: "a", index: 0, why: "not-sole" });
  assert.equal(r(qBench() + "agents:\n" + qAgent("a", "    replicas: 1\n") + qAgent("b")), null);
  for (const junk of [null, {}, { agents: 5 }, { agents: [null, { replicas: 2 }] }, { agents: [{ replicas: 2, ports: 5 }], analysis: 5 }]) {
    assert.doesNotThrow(() => ops.replicasRefusal(junk), JSON.stringify(junk));
  }
});

test("replicas (checklist B3.3): the wall refuses what it introduces, the repair goes through, and the panel says why", () => {
  const two = qBench() + "agents:\n" + qAgent("a") + qAgent("b");
  assert.throws(() => ops.setAgentField(two, "a", "replicas", 2), /must be the bench's only agent/);
  const alone = ops.setAgentField(qBench() + "agents:\n" + qAgent("a"), "a", "replicas", 2);
  assert.equal(ops.parseQuvm(alone).agents[0].replicas, 2);
  // a second agent next to the replicated one: refused where it is created
  assert.throws(() => ops.createAgent(alone, { name: "b", inputs: [{ name: "d_b", width: 8 }], outputs: [] }), /must be the bench's only agent/);
  // the repair, from a file written by hand
  const byHand = qBench() + "agents:\n" + qAgent("a", "    replicas: 2\n") + qAgent("b");
  assert.equal(ops.parseQuvm(ops.setAgentField(byHand, "a", "replicas", 1)).agents[0].replicas, undefined);
  assert.equal(ops.removeAgent(byHand, "b").includes("name: b"), false);
  // an edit elsewhere on a file already in violation is not refused
  assert.doesNotThrow(() => ops.addTest(byHand, "t2"));
  // (review) the repair of TWO replicated agents, one step at a time: each step
  // moves the file from one refusal to another, and adds nothing
  const several = qBench() + "agents:\n" + qAgent("a", "    replicas: 2\n") + qAgent("b", "    replicas: 2\n");
  assert.equal(ops.replicasRefusal(ops.parseQuvm(several)).why, "several");
  const stepB = ops.setAgentField(several, "b", "replicas", 1);
  assert.equal(ops.replicasRefusal(ops.parseQuvm(stepB)).why, "not-sole");
  assert.doesNotThrow(() => ops.setAgentField(several, "a", "replicas", 1));
  assert.equal(ops.replicasRefusal(ops.parseQuvm(ops.removeAgent(stepB, "b"))), null);
  // ... while an edit that ADDS a replicated agent or an agent is refused
  assert.throws(() => ops.setAgentField(stepB, "b", "replicas", 3), /must be the bench's only agent|at most one agent/);
  assert.throws(() => ops.createAgent(stepB, { name: "c", inputs: [{ name: "d_c", width: 8 }], outputs: [] }), /must be the bench's only agent/);
  // the panel: the Replicas field's reason, for the agent it belongs to
  assert.match(ops.replicasForbids(ops.parseQuvm(two), "a"), /^not on this bench — the replicated agent must be the bench's only agent/);
  assert.equal(ops.replicasForbids(ops.parseQuvm(qBench() + "agents:\n" + qAgent("a")), "a"), null);
  assert.equal(ops.replicasForbids(ops.parseQuvm(two)), null, "no agent named: the layout's rule only");
  assert.match(ops.replicasForbids(ops.parseQuvm("layout: packaged\n" + two), "a"), /^not on a packaged bench/);
});

test("resetPortRefusals (checklist C3.6): an agent-driven reset quick-uvm 1.6.0 refuses", () => {
  const rp = (text) => ops.resetPortRefusals(ops.parseQuvm(text)).map((x) => [x.agent, x.why]);
  const withPort = (port) => qAgent("a", `    reset_port: ${port}\n`, "inputs: [{name: d_a, width: 8}, {name: arst_n, width: 1}]");
  const unset = qBench("dut: {name: pipe, clock: clk, reset: rst_n}\n");
  assert.deepEqual(rp(unset + "agents:\n" + withPort("arst_n")), [], "an input port, no external: not this rule's (here `reset-undriven` reports that nobody drives dut.reset)");
  assert.deepEqual(rp(qBench() + "agents:\n" + withPort("arst_n")), [["a", "external"]]);
  assert.deepEqual(rp(qBench().replace("external: true", "external: yes") + "agents:\n" + withPort("arst_n")), [["a", "external"]], "YAML 1.1 truthy");
  assert.deepEqual(rp(unset + "agents:\n" + withPort("nope")), [["a", "not-input"]]);
  assert.deepEqual(rp(unset + "clock: [{name: clk, period: 10}]\nagents:\n" + withPort("arst_n")), [["a", "lists"]]);
  assert.deepEqual(rp(unset + "agents:\n" + qAgent("a", "    reset_port_active_low: true\n")), [["a", "active-low"]]);
  assert.deepEqual(rp(unset + "agents:\n" + qAgent("a", "    reset_port: null\n")), [], "null is not there");
  for (const junk of [null, {}, { agents: 5 }, { agents: [null, { reset_port: "x", ports: 5 }] }, { reset: [], agents: [{ reset_port: 7 }] }]) {
    assert.doesNotThrow(() => ops.resetPortRefusals(junk), JSON.stringify(junk));
  }
});

test("addTest / addVirtualSequence (checklist A1.13): names are compared without letter case, as quick-uvm 1.6.0 does", () => {
  const base = qBench() + "agents:\n" + qAgent("a", "    sequences:\n      - {name: one_bean, kind: random}\n") + "virtual_sequences:\n  - {name: two_beans, body: [{agent: a, sequence: one_bean}]}\n";
  assert.throws(() => ops.addTest(base, "One_Bean"), /is a sequence of agent "a"/);
  assert.throws(() => ops.addTest(base, "T1"), /test "t1" already exists — "T1" differs from it only by letter case/);
  assert.throws(() => ops.addTest(base, "t1"), /test "t1" already exists in the configuration/);
  assert.throws(() => ops.addVirtualSequence(base, { name: "One_Bean", mode: "sequential", steps: [{ agent: "a", sequence: "one_bean" }] }), /is a sequence of agent "a"/);
  assert.throws(() => ops.addVirtualSequence(base, { name: "Two_Beans", mode: "sequential", steps: [{ agent: "a", sequence: "one_bean" }] }), /differs from it only by letter case/);
  assert.doesNotThrow(() => ops.addTest(base, "other_test"));
});

test("replicas need the flat layout: the wall, both ways in, and the repair (QuickUVM#125)", () => {
  // quick-uvm 1.4.0: "`replicas` (agent 'cmd') is supported on the default
  // `layout: flat` only"; 1.3.0 generated a packaged env that did not compile
  const flat = benchWithAgents();
  const packaged = ops.setBenchField(flat, "layout", "packaged");
  assert.throws(() => ops.setAgentField(packaged, "cmd", "replicas", 2), /"cmd" needs the flat layout/);
  assert.throws(() => ops.setAgentField(packaged, "cmd", "replicas", "2"), /needs the flat layout/, "a count is read as the generator reads it");
  // (a replicated agent must also be the bench's only agent — `replicasRefusal`:
  // the legal shapes below are built on the bench without `rsp`)
  const solo = ops.removeAgent(flat, "rsp");
  const replicated = ops.setAgentField(solo, "cmd", "replicas", 2);
  assert.throws(() => ops.setBenchField(replicated, "layout", "packaged"), /needs the flat layout/);
  // a VIP emits agent packages, no env package: not refused
  const vip = ops.setBenchField(ops.setBenchField(solo, "kind", "vip"), "layout", "packaged");
  assert.equal(ops.parseQuvm(ops.setAgentField(vip, "cmd", "replicas", 2)).agents[0].replicas, 2);
  // by hand: another edit goes through, and so does each way out
  const hand = byHand(packaged, "    interface: cmd_if\n", "    interface: cmd_if\n    replicas: 3   # mine\n");
  assert.equal(ops.parseQuvm(ops.setAgentField(hand, "rsp", "active", false)).agents[1].active, false);
  assert.equal(ops.parseQuvm(ops.setAgentField(hand, "cmd", "replicas", 4)).agents[0].replicas, 4, "the agent was already replicated");
  assert.equal(ops.parseQuvm(ops.setAgentField(hand, "cmd", "replicas", 1)).agents[0].replicas, undefined);
  assert.equal(ops.parseQuvm(ops.setBenchField(hand, "layout", "flat")).layout, undefined);
  assert.equal(ops.setAgentField(hand, "cmd", "replicas", 3), hand, "the value it has: the original text");
  assert.throws(() => ops.setAgentField(hand, "rsp", "replicas", 2), /"rsp" needs the flat layout/, "a SECOND agent is new");
  // the panel's reason, and what the finding reads
  assert.match(ops.replicasForbids(ops.parseQuvm(packaged)), /switch the layout to flat/);
  assert.equal(ops.replicasForbids(ops.parseQuvm(flat)), null);
  assert.equal(ops.replicasForbids(ops.parseQuvm(vip)), null);
  assert.deepEqual(ops.replicasWherePackaged(ops.parseQuvm(hand)), ["cmd"]);
  assert.deepEqual(ops.replicatedAgents({ agents: [{ name: "a", replicas: "2" }, { name: "b", instances: [{ name: "b0" }] }, { name: "c", replicas: 1 }, null, 5] }), ["a", "b"]);
});

test("a comment on a key's own line stays there across a gesture (the validation checklist of Dec 2026)", () => {
  // the library reads it into the collection's commentBefore and printed it on
  // the next line: every gesture moved it under its key
  let base = ops.createAgent(ops.newConfigText("buf"), { name: "cmd", inputs: [{ name: "d", width: 8 }], outputs: [] });
  base = ops.createAgent(base, { name: "rsp", inputs: [{ name: "r" }], outputs: [] });
  const noted = base.replace(/^agents:\n/m, "agents: # the two streams\n  # cmd first\n");
  assert.notEqual(noted, base, "the base bench has no block `agents:` line: rewrite the case");
  const out = ops.setAgentField(noted, "rsp", "active", false);
  assert.match(out, /^agents: # the two streams\n  # cmd first\n  - /m, "the key-line comment on its line, the next one under it");
  assert.equal(ops.parseQuvm(out).agents[1].active, false);
  // a nested key too, and a comment written UNDER the key stays under it
  const nested = noted.replace(/^    ports:\n/m, "    ports: # the pins\n");
  assert.notEqual(nested, noted, "the base bench has no block `ports:` line: rewrite the case");
  assert.match(ops.setAgentField(nested, "rsp", "active", false), /^    ports: # the pins\n      inputs:/m);
  const under = base.replace(/^agents:\n/m, "agents:\n  # under\n");
  assert.match(ops.setAgentField(under, "rsp", "active", false), /^agents:\n  # under\n  - /m);
  // a scalar on the line under its key: the same field, the same rule
  const scalar = base.replace(/^  name: buf$/m, "  name: # the bench\n    buf");
  assert.notEqual(scalar, base, "the base bench has no `  name: buf` line: rewrite the case");
  assert.match(ops.setAgentField(scalar, "rsp", "active", false), /^  name: # the bench\n    buf$/m);
});

test("setDut over `reset: \"\"` writes a plain name (the validation checklist of Dec 2026, D4.1)", () => {
  // the empty value's quotes were kept on the node: `reset: "rst_n"`
  const emptied = 'dut:\n  name: soc_top\n  clock: clk\n  reset: "" # none yet\n';
  const out = ops.setDut(emptied, DUT);
  assert.match(out, /^  reset: rst_n # none yet$/m, "a plain name, the comment kept");
  assert.equal(ops.parseQuvm(out).dut.reset, "rst_n");
  for (const q of ["''", '""']) {
    assert.match(ops.setDut(emptied.replace('""', q), DUT), /^  reset: rst_n /m, `over ${q}`);
  }
  // a name the user quoted is the user's style: it stays quoted
  assert.match(ops.setDut(emptied.replace('""', '"arst_n"'), DUT), /^  reset: "rst_n" /m);
  // and the way back: an empty reset is written quoted, as YAML needs
  assert.match(ops.setDut(ops.setDut(emptied, DUT), { ...DUT, reset: undefined, combinational: true }), /^  reset: ""/m);
  // collapseResets writes the one domain's name back over an emptied dut.reset
  const listed = 'dut:\n  name: soc_top\n  clock: clk\n  reset: ""\nreset:\n  - { name: rst_n, active_low: true }\n';
  assert.match(ops.collapseResets(listed), /^  reset: rst_n$/m);
  // the same for the other names written over an emptied value (review)
  assert.match(ops.setDut(emptied.replace("name: soc_top", 'name: ""'), DUT), /^  name: soc_top$/m);
  assert.match(ops.setProjectField('project:\n  name: ""\n', "name", "zz"), /^  name: zz$/m);
  const sbEmpty = "analysis:\n  scoreboards:\n    - name: s\n      source: cmd\n      monitor: \"\"\n";
  assert.match(ops.setScoreboardField(sbEmpty, "s", "monitor", "rsp"), /^      monitor: rsp$/m);
});

test("analysis: a list shared through an anchor is refused, not written over (left open by the review of the short forms)", () => {
  let base = ops.createAgent(ops.newConfigText("buf"), { name: "cmd", inputs: [{ name: "d", width: 8 }], outputs: [] });
  base = ops.createAgent(base, { name: "rsp", inputs: [{ name: "r" }], outputs: [] });
  base = base.replace(/\n*$/, "\n");
  // the anchor sits on a key the generator does not read as analysis: the test's vseq is any value there
  const anchored = (list) => base.replace("- { name: buf_test }", `- { name: buf_test, vseq: &c ${list} }`);
  assert.notEqual(anchored("[]"), base, "the base bench's test line changed: re-anchor the case");
  const sb = { name: "s", source: "cmd" };
  // an alias: it used to be read as "no list yet" and replaced, dropping its entries
  const covAlias = anchored("[cmd]") + "analysis:\n  coverage: *c\n";
  assert.throws(() => ops.addCoverage(covAlias, "rsp"), /`analysis.coverage` is shared with another key through a YAML anchor/);
  // ... though an agent it already covers is no edit at all
  assert.equal(ops.addCoverage(covAlias, "cmd"), covAlias, "covered through the alias: the original text");
  const sbAlias = anchored("[{ name: x, source: rsp }]") + "analysis:\n  scoreboards: *c\n";
  assert.throws(() => ops.addScoreboard(sbAlias, sb), /`analysis.scoreboards` is shared/);
  // the anchor on the list itself, aliased elsewhere: adding to it would add to the other key too
  const covAnchor = base + "analysis:\n  coverage: &k [cmd]\nx_other: *k\n";
  assert.throws(() => ops.addCoverage(covAnchor, "rsp"), /`analysis.coverage` is shared/);
  // an anchor nobody aliases is no sharing; an alias elsewhere in the file to ANOTHER node either
  const lone = base + "analysis:\n  coverage: &k [cmd]\n";
  assert.deepEqual(ops.parseQuvm(ops.addCoverage(lone, "rsp")).analysis.coverage, ["cmd", "rsp"]);
  assert.deepEqual(ops.parseQuvm(ops.addScoreboard(covAlias, sb)).analysis.scoreboards, [sb], "the other list is free");
  // an alias of something that is no list holds no entry: replacing it
  // changes no other key (review: refused as "shared"); a dangling one either
  for (const other of ["x_n: &n\n", 'x_n: &n ""\n']) {
    const text = base + other + "analysis:\n  coverage: *n\n";
    const out = ops.addCoverage(text, "rsp");
    assert.deepEqual(ops.parseQuvm(out).analysis.coverage, ["rsp"], other);
    assert.match(out, /^x_n: &n/m, "the anchored key is untouched");
  }
  // an entry through an alias is an entry (review: covered twice, a duplicate name)
  const aliasItem = base + "x_a: &a cmd\nanalysis:\n  coverage: [ *a ]\n";
  assert.equal(ops.addCoverage(aliasItem, "cmd"), aliasItem, "covered through an aliased entry");
  const aliasSb = base + "x_s: &s { name: s, source: rsp }\nanalysis:\n  scoreboards:\n    - *s\n";
  assert.throws(() => ops.addScoreboard(aliasSb, sb), /scoreboard "s" already exists/);
  // the keeping folds run the plain mutation on a declared text: refused the same way
  assert.throws(
    () => ops.addCoverageKeeping(covAlias, "rsp", { scoreboards: [], coverage: [] }),
    /`analysis.coverage` is shared/
  );
});

test("a list shared through an anchor: every list mutation refuses to change it (the review of the analysis fix, Dec 2026)", () => {
  // read as "no list yet" an alias was written over (its entries dropped), or
  // as "nothing to remove" (a silent no-op); a list another key aliases was
  // changed under that key too, or emptied into the library's "Unresolved alias"
  let base = ops.createAgent(ops.newConfigText("buf"), { name: "cmd", inputs: [{ name: "d", width: 8 }], outputs: [] });
  base = ops.createAgent(base, { name: "rsp", inputs: [{ name: "r" }], outputs: [] });
  base = base.replace(/\n*$/, "\n");
  const shared = /is shared with another key through a YAML anchor/;
  const probesAlias = base + "x_o: &p [{ name: p0, path: a.b }]\nprobes: *p\n";
  const probesAnchor = base + "probes: &p [{ name: p0, path: a.b }]\nx_o: *p\n";
  const testsAnchor = base.replace("tests:\n  - { name: buf_test }", "tests: &t\n  - { name: buf_test }") + "x_o: *t\n";
  assert.notEqual(testsAnchor, base + "x_o: *t\n", "the base bench's tests block changed: re-anchor the case");
  const covAlias = base + "x_o: &c [cmd, rsp]\nanalysis:\n  coverage: *c\n";
  const covAnchor = base + "analysis:\n  coverage: &c [cmd, rsp]\nx_o: *c\n";
  const sbAnchor = base + "analysis:\n  scoreboards: &s [{ name: s, source: cmd }]\nx_o: *s\n";
  const vsAnchor = base + "virtual_sequences: &v [{ name: v, body: [{ agent: cmd, sequence: cmd_seq }] }]\nx_o: *v\n";
  const connAnchor = base + "connections: &k [{ from: a.x, to: b.y }]\nx_o: *k\n";
  for (const [what, f] of [
    ["addProbe over an alias", () => ops.addProbe(probesAlias, { name: "p1", path: "c.d" })],
    ["addProbe on an anchored list", () => ops.addProbe(probesAnchor, { name: "p1", path: "c.d" })],
    ["removeProbe through an alias", () => ops.removeProbe(probesAlias, "p0")],
    ["removeProbe from an anchored list", () => ops.removeProbe(probesAnchor, "p0")],
    ["addTest", () => ops.addTest(testsAnchor, "t2")],
    ["removeTest", () => ops.removeTest(testsAnchor, "buf_test")],
    ["removeCoverage through an alias", () => ops.removeCoverage(covAlias, "cmd")],
    ["removeCoverage from an anchored list", () => ops.removeCoverage(covAnchor, "cmd")],
    ["removeScoreboard", () => ops.removeScoreboard(sbAnchor, "s")],
    ["addVirtualSequence", () => ops.addVirtualSequence(vsAnchor, { name: "w", mode: "sequential", steps: [{ agent: "rsp", sequence: "rsp_seq" }] })],
    ["removeVirtualSequence", () => ops.removeVirtualSequence(vsAnchor, "v")],
    ["addConnections", () => ops.addConnections(connAnchor, [{ from: "a.z", to: "b.w" }])],
    ["removeConnection", () => ops.removeConnection(connAnchor, "a.x", "b.y")],
  ]) {
    assert.throws(f, shared, what);
  }
  // removeAgent's cascade: through an alias it was skipped (coverage of a removed agent stayed)
  for (const text of [covAlias, covAnchor, sbAnchor, vsAnchor]) {
    assert.throws(() => ops.removeAgent(text, "cmd"), /agent "cmd" cannot be removed: `[\w.]+` is shared/);
  }
  // nothing to do is no refusal: the original text
  assert.equal(ops.removeProbe(probesAlias, "zz"), probesAlias);
  assert.equal(ops.removeCoverage(covAlias, "zz"), covAlias);
  assert.equal(ops.addConnections(connAnchor, [{ from: "a.x", to: "b.y" }]), connAnchor);
  // a cascade that does not reach the shared list goes through, the list untouched
  const out = ops.removeAgent(sbAnchor, "rsp");
  assert.deepEqual(ops.parseQuvm(out).x_o, [{ name: "s", source: "cmd" }]);
  assert.equal(ops.parseQuvm(out).agents.length, 1);
  // an anchor nobody aliases is the list's own
  assert.equal(ops.parseQuvm(ops.addProbe(base + "probes: &p [{ name: p0, path: a.b }]\n", { name: "p1", path: "c.d" })).probes.length, 2);
});

test("anchors around the lists: parents, nested values, alias entries (the review of the list guard, Dec 2026)", () => {
  let base = ops.createAgent(ops.newConfigText("buf"), { name: "cmd", inputs: [{ name: "d", width: 8 }], outputs: [] });
  base = ops.createAgent(base, { name: "rsp", inputs: [{ name: "r" }], outputs: [] });
  base = base.replace(/\n*$/, "\n");
  const shared = /is shared with another key through a YAML anchor/;
  // (1) a removal that takes away a node another key aliases: the file's words,
  // not the library's "Unresolved alias"
  const portsAnchor = base.replace("      inputs:\n        - { name: d, width: 8 }", "      inputs: &pp\n        - { name: d, width: 8 }") + "x_o: *pp\n";
  assert.notEqual(portsAnchor, base + "x_o: *pp\n", "the agent's inputs block moved: re-anchor the case");
  assert.throws(() => ops.removeAgent(portsAnchor, "cmd"), /removes the value `&pp`, which another key takes through `\*pp`/);
  // (2) an aliased or anchored PARENT: the removal read "nothing there" or changed the other key
  const parentAlias = base + "x_o: &a { coverage: [cmd, rsp] }\nanalysis: *a\n";
  const parentAnchor = base + "analysis: &a { coverage: [cmd, rsp] }\nx_o: *a\n";
  for (const text of [parentAlias, parentAnchor]) {
    assert.throws(() => ops.removeCoverage(text, "cmd"), shared);
    assert.throws(() => ops.removeAgent(text, "cmd"), /agent "cmd" cannot be removed: `analysis.coverage` is shared/);
  }
  // (3) nested values of an entry: a vseq body and a test's selector
  const bodyAlias =
    base +
    "virtual_sequences:\n  - { name: v1, body: &b [{ agent: cmd, sequence: cmd_seq }] }\n  - { name: v2, body: *b }\n";
  assert.throws(() => ops.removeAgent(bodyAlias, "cmd"), /the body of virtual sequence "v\d" is shared/);
  const stepElsewhere = base + "virtual_sequences:\n  - { name: v1, body: [&st { agent: cmd, sequence: cmd_seq }, { agent: rsp, sequence: rsp_seq }] }\nx_o: *st\n";
  assert.throws(() => ops.removeAgent(stepElsewhere, "cmd"), /removes the value `&st`/);
  // (5) an entry through an alias is one: found by the removal and by the duplicate checks
  const probeEntry = base + "x_o: &p0 { name: p0, path: a.b }\nprobes:\n  - *p0\n";
  assert.throws(() => ops.addProbe(probeEntry, { name: "p0", path: "c.d" }), /probe "p0" already exists/);
  assert.equal(ops.parseQuvm(ops.removeProbe(probeEntry, "p0")).probes, undefined);
  assert.equal(ops.parseQuvm(ops.removeProbe(probeEntry, "p0")).x_o.name, "p0", "the anchored value stays where it was written");
  const testEntry = base.replace("tests:\n  - { name: buf_test }", "x_t: &t1 { name: buf_test }\ntests:\n  - *t1");
  assert.notEqual(testEntry, base, "the base bench's tests block changed: re-anchor the case");
  assert.throws(() => ops.addTest(testEntry, "Buf_Test"), /already exists/);
  // (7) an alias of an EMPTY list holds no entry: replaced, the anchor left alone
  const emptyAlias = base + "x_o: &e []\nprobes: *e\n";
  const added = ops.parseQuvm(ops.addProbe(emptyAlias, { name: "p1", path: "c.d" }));
  assert.equal(added.probes.length, 1);
  assert.deepEqual(added.x_o, []);
  // an EMPTY anchored list another key aliases is still that key's
  assert.throws(() => ops.addProbe(base + "probes: &e []\nx_o: *e\n", { name: "p1", path: "c.d" }), shared);
  // ordinary files are untouched by all of it
  assert.equal(ops.parseQuvm(ops.removeAgent(base, "cmd")).agents.length, 1);
});

// ------------------------------------------- quick-uvm 1.9.0 (D34, Dec 2026)

const b190 = (dut = {}) =>
  ops.createAgent(
    ops.createAgent(ops.setDut(ops.newConfigText("d"), { module: "d", clock: "clk_i", reset: "rst_n", resetActiveLow: true, combinational: false, ...dut }), {
      name: "cmd", inputs: [{ name: "din", width: 8 }], outputs: [{ name: "q", width: 8 }], inouts: [{ name: "sd", width: 8 }],
    }),
    { name: "rsp", inputs: [{ name: "rd", width: 8 }], outputs: [{ name: "rq", width: 8 }] }
  );

test("num_items: refused next to a library sequence, dropped by the gesture that selects one; the default is a no-op", () => {
  let t = ops.addAgentSequence(b190(), "cmd", { name: "burst", kind: "random", count: 4 });
  t = ops.addTest(t, "t1");
  const counted = ops.setTestField(t, "t1", "num_items", 50);
  const picked = ops.setTestSequence(counted, "t1", { agent: "cmd", name: "burst" });
  const of = (text) => ops.parseQuvm(text).tests.find((x) => x.name === "t1");
  assert.deepEqual([of(picked).num_items, of(picked).sequence], [undefined, { agent: "cmd", name: "burst" }]);
  assert.throws(() => ops.setTestField(picked, "t1", "num_items", 50), /starts no default sequence \(it has `sequence`\)/);
  assert.equal(ops.setTestField(picked, "t1", "num_items", 100), picked, "the default: nothing to write");
  // clearing one written by hand is always possible
  const hand = picked.replace("sequence:", "num_items: 7, sequence:");
  if (hand !== picked && of(hand).num_items === 7) {
    assert.equal(of(ops.setTestField(hand, "t1", "num_items", "")).num_items, undefined);
  }
  // through a virtual sequence: only where every step is a library sequence
  const v = (text, sequence) => ops.addVirtualSequence(text, { name: "v", mode: "sequential", steps: [{ agent: "cmd", sequence }] });
  const lib = ops.setTestField(v(counted, "burst"), "t1", "vseq", "v");
  assert.deepEqual([of(lib).num_items, of(lib).vseq], [undefined, "v"]);
  assert.throws(() => ops.setTestField(lib, "t1", "num_items", 50), /it has `vseq`/);
  const dflt = ops.setTestField(v(counted, "cmd_seq"), "t1", "vseq", "v");
  assert.equal(of(dflt).num_items, 50, "a default sequence reads the count");
  // (review) the agent of the only default step removed: the count goes with it
  const mixed = ops.setTestField(
    ops.addVirtualSequence(counted, { name: "v", mode: "sequential", steps: [{ agent: "cmd", sequence: "burst" }, { agent: "rsp", sequence: "rsp_seq" }] }),
    "t1", "vseq", "v");
  assert.equal(of(mixed).num_items, 50);
  const lost = ops.removeAgent(mixed, "rsp");
  assert.deepEqual([of(lost).num_items, of(lost).vseq], [undefined, "v"]);
  assert.equal(of(ops.removeAgent(dflt, "rsp")).num_items, 50, "a count that is still read stays");
});

test("clock domains: a rename carries every `clock:` that named it, and dut.clock; a removal is refused while one does", () => {
  let t = ops.addClockDomain(b190(), "sck");
  assert.deepEqual(ops.parseQuvm(t).clock.map((d) => d.name), ["clk_i", "sck"], "the first domain is the DUT's clock port");
  t = ops.setAgentField(t, "rsp", "clock", "sck");
  t = ops.resetAsList(t);
  t = ops.setResetDomainField(t, "rst_n", "clock", "sck");
  t = ops.addProbe(t, { name: "p", path: "u.x", width: 1 });
  t = t.replace(/(name: p\b[^\n}]*?)( ?\})/, "$1, clock: sck$2");
  const users = (text) => {
    const c = ops.parseQuvm(text);
    return [c.dut.clock, c.agents[1].clock, c.reset[0].clock, c.probes[0].clock];
  };
  assert.deepEqual(users(t), ["clk_i", "sck", "sck", "sck"]);
  assert.throws(() => ops.removeClockDomain(t, "sck"), /is used by/);
  assert.deepEqual(ops.clockDomainUsers(ops.parseQuvm(t), "sck"), ["agent rsp", "reset domain rst_n", "probe p"], "what the panel's button says");
  assert.deepEqual(ops.clockDomainUsers({ agents: 5, reset: { clock: "sck" }, probes: [null] }, "sck"), []);
  assert.deepEqual(users(ops.setClockDomainField(t, "sck", "name", "sck2")), ["clk_i", "sck2", "sck2", "sck2"]);
  assert.deepEqual(users(ops.setClockDomainField(t, "clk_i", "name", "clk_a")), ["clk_a", "sck", "sck", "sck"]);
  // the domain of dut.clock removed: dut.clock moves to one that is left
  assert.equal(ops.parseQuvm(ops.removeClockDomain(ops.addClockDomain(b190(), "sck"), "clk_i")).dut.clock, "sck");
  for (const bad of ["checker", "9x", "a-b"]) {
    assert.throws(() => ops.addClockDomain(b190(), bad), undefined, bad);
    assert.throws(() => ops.addResetDomain(b190(), bad), undefined, bad);
  }
});

test("ports: `clk` and `cb1` belong to the interface; what an inout and an input cannot have", () => {
  for (const name of ["clk", "cb1"]) {
    assert.throws(() => ops.createAgent(b190(), { name: "x", inputs: [{ name, width: 1 }], outputs: [] }), /cannot have a port named/);
    assert.throws(() => ops.addAgentPorts(b190(), "rsp", { inputs: [{ name, width: 1 }], outputs: [], inouts: [] }), /cannot have a port named/);
  }
  const set = (port, field, value) => ops.setAgentPortField(b190(), "cmd", port, field, value);
  assert.throws(() => set("sd", "enum", { A: 0, B: 1 }), /no symbolic type/);
  assert.throws(() => set("sd", "constraint", "sd == 0"), /never random/);
  assert.throws(() => set("sd", "constraint", "sd_o != 0 && sd[0]"), /never random/);
  assert.match(set("sd", "constraint", "sd_o != 0"), /sd_o != 0/);
  assert.match(set("din", "constraint", "din != 0"), /din != 0/);
  assert.throws(() => set("din", "pullup", true), /no effect on an input/);
  assert.throws(() => set("din", "open_drain", true), /only an inout/);
  assert.equal(ops.parseQuvm(set("q", "pullup", true)).agents[0].ports.outputs[0].pullup, true);
  // a wall never blocks taking the key away
  const hand = b190().replace("name: sd, width: 8", "name: sd, width: 8, enum: { A: 0 }");
  if (hand !== b190()) {
    assert.equal(ops.parseQuvm(ops.setAgentPortField(hand, "cmd", "sd", "enum", undefined)).agents[0].ports.inouts[0].enum, undefined);
  }
});

test("an agent is not named `uvm`: its classes would be UVM's own", () => {
  assert.throws(() => ops.createAgent(b190(), { name: "uvm", inputs: [{ name: "z", width: 1 }], outputs: [] }), /cannot be named `uvm`/);
  assert.throws(() => ops.renameAgent(b190(), "rsp", "uvm"), /cannot be named `uvm`/);
});

test("constrainsLine: the port's own name as a whole word, not sd_o, a member or a longer name", () => {
  for (const c of ["sd == 0", "sd[3:0] != 1", "sd_o == 1 -> sd == 0", "!sd"]) {
    assert.ok(ops.constrainsLine("sd", c), c);
  }
  for (const c of ["sd_o == 0", "sd_oe", "asd == 1", "sdx == 1", ""]) {
    assert.ok(!ops.constrainsLine("sd", c), c);
  }
});

test("replicas and a virtual sequence are refused together, from both sides", () => {
  const solo = ops.createAgent(ops.setDut(ops.newConfigText("d"), { module: "d", clock: "clk", reset: "rst_n", resetActiveLow: true, combinational: false }), {
    name: "cmd", inputs: [{ name: "din", width: 8 }], outputs: [],
  });
  const vs = (t) => ops.addVirtualSequence(t, { name: "v", mode: "sequential", steps: [{ agent: "cmd", sequence: "cmd_seq" }] });
  assert.throws(() => ops.setAgentField(vs(solo), "cmd", "replicas", "2"), /does not support a virtual sequence/);
  const rep = ops.setAgentField(solo, "cmd", "replicas", "2");
  assert.throws(() => vs(rep), /does not support a virtual sequence/);
  assert.match(ops.vseqForbids(ops.parseQuvm(rep)), /virtual sequence/);
  assert.equal(ops.vseqForbids(ops.parseQuvm(solo)), null);
  assert.equal(ops.vseqForbids(null), null);
});

/** `b190` with its `clock:` (and `tests:`) written by hand instead */
const b190with = (dut, extra) => {
  const doc = YAML.parse(b190(dut));
  delete doc.clock;
  delete doc.tests;
  return YAML.stringify(doc) + extra;
};

test("review of D34: a composed block keeps the count its parent sends", () => {
  let t = ops.addAgentSequence(b190(), "cmd", { name: "burst", kind: "random", count: 4 });
  t = ops.setTestField(ops.addTest(t, "t1"), "t1", "num_items", 20);
  const of = (text) => ops.parseQuvm(text).tests.find((x) => x.name === "t1");
  const composed = { composedChild: true };
  const sel = ops.setTestSequence(t, "t1", { agent: "cmd", name: "burst" }, composed);
  assert.equal(of(sel).num_items, 20);
  assert.equal(of(ops.setTestField(sel, "t1", "num_items", 30, composed)).num_items, 30, "read by the parent's bench");
  const v = ops.addVirtualSequence(t, { name: "v", mode: "sequential", steps: [{ agent: "cmd", sequence: "burst" }, { agent: "rsp", sequence: "rsp_seq" }] });
  const viaV = ops.setTestField(v, "t1", "vseq", "v", composed);
  assert.equal(of(ops.removeAgent(viaV, "rsp", composed)).num_items, 20);
  assert.equal(of(ops.removeAgent(viaV, "rsp")).num_items, undefined);
});

test("review of D34: the DUT's clock port survives a change of the reset's shape", () => {
  const of = (text) => { const c = ops.parseQuvm(text); return [c.dut.clock, c.clock]; };
  const core = b190with({ clock: "clk" }, "clock: { name: core, period: 5 } # sys\n");
  for (const listed of [ops.addResetDomain(core, "por_n"), ops.resetAsList(core)]) {
    assert.deepEqual(of(listed), ["clk", { period: 5 }], "a port `clk` cannot be said next to a list: the name goes");
  }
  const port = b190with({ clock: "clk_i" }, "clock: { name: core }\n");
  assert.deepEqual(of(ops.addResetDomain(port, "por_n")), ["clk_i", { name: "core" }], "a written port stands");
  const byName = ops.resetAsList(b190with({ clock: "clk" }, "")) + "clock: { name: sysclk }\n";
  assert.deepEqual(of(ops.collapseResets(byName)), ["sysclk", { name: "sysclk" }]);
});

test("review of D34: removeClockDomain leaves a clock the bench drives", () => {
  const three = b190with({}, "clock:\n  - { name: clk_i }\n  - { name: sck, source: dut }\n  - { name: clk_b }\n");
  const c = ops.parseQuvm(ops.removeClockDomain(three, "clk_i"));
  assert.equal(c.dut.clock, "clk_b");
  assert.deepEqual(c.clock.map((x) => x.name), ["clk_b", "sck"], "the single reset is released on the first one");
  const two = b190with({}, "clock:\n  - { name: clk_i }\n  - { name: sck, source: dut }\n");
  assert.throws(() => ops.removeClockDomain(two, "clk_i"), /only clock the bench drives/);
});

test("review of D34: a constraint needs a random field; an output keeps its pullup; combinational in YAML 1.1", () => {
  const con = ops.setAgentPortField(b190(), "cmd", "din", "constraint", "din != 0");
  assert.throws(() => ops.setAgentPortField(con, "cmd", "din", "randomize", false), /remove the constraint first/);
  const fixed = ops.setAgentPortField(b190(), "cmd", "din", "randomize", false);
  assert.throws(() => ops.setAgentPortField(fixed, "cmd", "din", "constraint", "din != 0"), /randomize it first/);
  assert.throws(() => ops.setAgentPortField(b190(), "cmd", "q", "constraint", "q != 0"), /an output is sampled/);
  const hand = YAML.parse(b190());
  Object.assign(hand.agents[0].ports.outputs[0], { open_drain: true, pullup: true });
  const out = YAML.stringify(hand);
  const q = (text) => ops.parseQuvm(text).agents[0].ports.outputs[0];
  assert.equal(q(out).open_drain, true);
  assert.deepEqual([q(ops.setAgentPortField(out, "cmd", "q", "open_drain", false))].map((p) => [p.open_drain, p.pullup]), [[undefined, true]]);
  assert.equal(q(ops.setAgentPortField(out, "cmd", "q", "pullup", false)).pullup, undefined, "not open drain's on an output");
  const yes = ops.resetAsList(b190()).replace("clock: clk_i", "clock: clk_i\n  combinational: yes");
  assert.equal(ops.parseQuvm(yes).dut.combinational, "yes");
  assert.equal(ops.parseQuvm(ops.collapseResets(yes)).reset?.external, undefined);
});

test("review of D34: the bench's sections are not added to a VIP; a nested count is taken away; no phantom edits", () => {
  const vip = "kind: vip\nlayout: packaged\n" + b190().replace(/\ntests:[\s\S]*?(?=\n\S|$)/, "");
  assert.throws(() => ops.addTest(vip, "smoke"), /not on a VIP.*`tests`/);
  assert.throws(() => ops.addProbe(vip, { name: "p", path: "u.x", width: 1 }), /not on a VIP.*`probes`/);
  assert.throws(() => ops.addRegress(vip), /not on a VIP/);
  // the bare collector is the step the rich model starts from, and a VIP ships that
  assert.deepEqual(ops.parseQuvm(ops.addCoverage(vip, "cmd")).analysis.coverage, ["cmd"]);
  assert.equal(ops.compositionForbids(ops.parseQuvm(vip), "coverage"), null);
  assert.match(ops.compositionForbids(ops.parseQuvm(vip), "probe"), /not on a VIP/);
  const had = vip + "probes:\n  - { name: a, path: u.a }\n";
  assert.equal(ops.parseQuvm(ops.addProbe(had, { name: "b", path: "u.b", width: 1 })).probes.length, 2, "judged by what an edit introduces");
  let n = ops.addAgentSequence(b190(), "cmd", { name: "s1", kind: "random" });
  n = ops.addAgentSequence(n, "cmd", { name: "nst", kind: "nested", steps: ["s1"] }).replace("name: nst,", "name: nst, count: 5,");
  const nst = (text) => ops.parseQuvm(text).agents[0].sequences[1];
  assert.equal(nst(n).count, 5);
  assert.equal(nst(ops.setAgentSequenceField(n, "cmd", "nst", "count", "")).count, undefined);
  assert.throws(() => ops.setAgentSequenceField(n, "cmd", "nst", "count", 6), /has no item count/);
  // hand-spaced text: a value the key already has writes nothing
  const hand = b190with({ clock: "ca" }, "clock:\n  - {name: ca,   period: 5}\n  - {name: cb}\ntests:\n  - {name: t9,   num_items: 7}\n");
  assert.equal(ops.setTestField(hand, "t9", "num_items", 7), hand);
  assert.equal(ops.setClockDomainField(hand, "ca", "name", "ca"), hand);
  assert.equal(ops.setClockDomainField(hand, "ca", "period", 5), hand);
});

test("a VIP takes no port waiver; un-ignoring one written by hand works", () => {
  const vip = "kind: vip\nlayout: packaged\n" + b190();
  assert.throws(() => ops.ignorePorts(vip, ["scan"]), /a VIP has no port waiver/);
  const hand = ops.ignorePorts(b190(), ["scan"]) + "kind: vip\n";
  assert.equal(ops.parseQuvm(ops.unignorePorts(hand, ["scan"])).dut.unverified_ports, undefined);
});

test("a polarity is not set on a reset the DUT does not have", () => {
  const none = b190({ reset: null });
  // one written by hand is taken away by its default (the panel's button)
  const hand = none + "reset: { active_low: false }\n";
  assert.equal(ops.parseQuvm(hand).reset.active_low, false);
  assert.notEqual(ops.parseQuvm(ops.setResetDomainField(hand, "rst_n", "active_low", true)).reset?.active_low, false);
  assert.equal(ops.parseQuvm(none).dut.reset, "");
  assert.throws(() => ops.setResetDomainField(none, "rst_n", "active_low", false), /there is no polarity to set/);
  assert.equal(ops.parseQuvm(ops.setResetDomainField(b190(), "rst_n", "active_low", false)).reset.active_low, false);
});

// docs/09 — × on a port
const PORTS = `# the taster
agents:
  - name: jb
    interface: jb_if
    sequence_item: jb_seq_item
    ports:
      inputs:
        - { name: flavor, width: 3 } # kept
        - { name: color, width: 2, constraint: flavor != 1 || color == 2 }
        - { name: colored }
        - { name: step }
      outputs:
        - { name: taste, width: 2 }
        - { name: done }
    emit_when: done
    sequences:
      - { name: walk, kind: incrementing, field: step }
analysis:
  scoreboards: [ { name: sb, source: jb, window: { boundary: taste } } ]
  coverage: [ { agent: jb, coverpoints: [ { field: color, bins: [] } ] } ]
`;
test("removeAgentPort: refuses a port something names, and says what", () => {
  const why = (port) => {
    try {
      ops.removeAgentPort(PORTS, "jb", port);
      return "";
    } catch (e) {
      return e.message;
    }
  };
  assert.match(why("flavor"), /"flavor" is used by the constraint of color — change that first/);
  assert.match(why("color"), /used by a coverpoint of jb_cov —/, "its own constraint is no user");
  assert.match(why("step"), /used by the sequence walk/);
  assert.match(why("taste"), /used by the scoreboard sb/);
  assert.match(why("done"), /used by `emit_when` of the agent/);
});

test("removeAgentPort: deletes one entry and nothing else; unknown = the same text", () => {
  assert.equal(ops.removeAgentPort(PORTS, "jb", "colored"), PORTS.replace("        - { name: colored }\n", ""));
  assert.equal(ops.removeAgentPort(PORTS, "jb", "nope"), PORTS);
  assert.equal(ops.removeAgentPort(PORTS, "other", "color"), PORTS);
  const shared = PORTS.replace("inputs:\n", "inputs: &in\n") + "x: *in\n";
  assert.throws(() => ops.removeAgentPort(shared, "jb", "colored"), /shared with another key/);
});

// ------------------------------------------------------------------------
// what the walk of Dec 2026 found: gestures that wrote a file quick-uvm refuses
// (each shape was asked of quick-uvm 1.12.0 and of 1.13.0)

test("walk: names the generated classes use inside themselves are no sequence names, nor a test's", () => {
  const t = seqBench();
  for (const name of ["req", "rsp", "m_sequencer", "body", "start", "print", "randomize", "phase", "seq", "e", "env_cfg"]) {
    assert.match(ops.sequenceNameBlocker(t, name) ?? "", /something of its own/, name);
    assert.throws(() => ops.addVirtualSequence(t, { name, mode: "sequential", agents: ["a", "b"] }), /something of its own/, name);
  }
  assert.equal(ops.sequenceNameBlocker(t, "p_sequencer"), null, "a plain sequence of that name elaborates");
  assert.throws(() => ops.addVirtualSequence(t, { name: "p_sequencer", mode: "sequential", agents: ["a", "b"] }), /something of its own/);
  for (const name of ["cmd", "item", "status", "env", "tr", "Req"]) {
    assert.equal(ops.sequenceNameBlocker(t, name), null, name);
  }
  for (const name of ["e", "env_cfg", "factory", "run", "status", "type_id"]) {
    assert.throws(() => ops.addTest(t, name), /a name every test has/, name);
  }
  for (const name of ["seq", "phase", "body", "start", "Run", "a_agnt"]) {
    assert.doesNotThrow(() => ops.addTest(t, name), name);
  }
});

test("walk: a clock or a reset is not waived, and a waived pin that becomes one is no longer waived", () => {
  const t = seqBench(); // clk, rst_n
  assert.equal(ops.ignorePorts(t, ["clk"]), t);
  assert.equal(ops.ignorePorts(t, ["rst_n"]), t);
  const waived = (text) => ops.parseQuvm(text).dut.unverified_ports;
  const some = ops.ignorePorts(t, ["clk", "scan", "aclk", "por_n"]);
  assert.deepEqual(waived(some), ["aclk", "por_n", "scan"]);
  assert.deepEqual(waived(ops.setDut(some, { ...DUT, clock: "aclk", reset: "por_n" })), ["scan"]);
  assert.deepEqual(waived(ops.setDutClock(some, "aclk")), ["por_n", "scan"]);
  assert.deepEqual(waived(ops.addClockDomain(some, "aclk")), ["por_n", "scan"]);
  // a waiver of a bench net that was there already is not this edit's
  const byHand = t.replace("reset: rst_n", "reset: rst_n\n  unverified_ports: [ clk ]");
  assert.deepEqual(waived(byHand), ["clk"]);
  assert.deepEqual(waived(ops.addTest(byHand, "more")), ["clk"]);
  assert.equal(waived(ops.unignorePorts(byHand, ["clk"])), undefined);
  // an agent made on a waived pin takes it into use
  assert.deepEqual(waived(ops.createAgent(some, { name: "n", inputs: [{ name: "scan" }], outputs: [] })), ["aclk", "por_n"]);
  assert.deepEqual(waived(ops.addAgentPorts(some, "a", { inputs: [], outputs: [], inouts: [{ name: "scan" }] })), ["aclk", "por_n"]);
  // a composition's top connects no DUT of its own
  const top = "dut: { name: d, clock: clk, reset: '', combinational: true }\nsubenvs: [ { name: u, config: u.yaml } ]\n";
  assert.deepEqual(waived(ops.ignorePorts(top, ["clk"])), ["clk"]);
});

test("walk: the register model's bus agent is not deleted, made passive, a responder or replicated from under it", () => {
  const t = seqBench();
  const rm = (agent, text = t) => ops.addRegisterModel(text, { package: "p", block: "b", bus_agent: agent });
  const ral = rm("b");
  assert.throws(() => ops.removeAgent(ral, "b"), /carries the register model/);
  assert.throws(() => ops.setAgentActive(ral, "b", false), /passive agent has no sequencer/);
  assert.throws(() => ops.setAgentField(ral, "b", "mode", "responder"), /responder's sequencer/);
  assert.throws(() => rm("nobody"), /no such agent/);
  assert.throws(() => rm("b", ops.setAgentActive(t, "b", false)), /passive/);
  assert.throws(() => ops.setRegisterModelField(ral, "bus_agent", "nobody"), /no such agent/);
  // the other agent, and the same edits without a model, are not asked
  assert.doesNotThrow(() => ops.setAgentActive(ral, "a", false));
  assert.doesNotThrow(() => ops.removeAgent(ral, "a"));
  assert.doesNotThrow(() => ops.setAgentActive(t, "b", false));
  // a model without the register test is given the agent's sequencer all the same
  const quiet = ops.setRegisterModelField(ral, "reg_test", false);
  assert.throws(() => ops.setAgentActive(quiet, "b", false), /passive agent has no sequencer/);
  // a file that is wrong already is repaired, and edited elsewhere
  const wrong = ral.replace("bus_agent: b", "bus_agent: gone");
  assert.doesNotThrow(() => ops.setAgentActive(wrong, "a", false));
  assert.equal(ops.parseQuvm(ops.setRegisterModelField(wrong, "bus_agent", "b")).register_model.bus_agent, "b");
});

test("walk: the DUT is the source of a clock only next to one the testbench drives", () => {
  const src = (t, n) => ops.setClockDomainField(t, n, "source", "dut");
  const one = ops.setDut(ops.newConfigText("s"), DUT);
  assert.throws(() => src(one, "clk"), /no clock at all/);
  const two = ops.addClockDomain(one, "sck");
  assert.throws(() => src(two, "clk"), /own clock input/);
  const ok = src(two, "sck");
  assert.equal(ops.parseQuvm(ok).clock.find((c) => c.name === "sck").source, "dut");
  const list = "dut: { name: d, clock: clk, reset: rst_n }\nclock: [ { name: clk }, { name: sck } ]\nreset: [ { name: rst_n, clock: sck } ]\n";
  assert.throws(() => src(list, "sck"), /the reset "rst_n" is released on it/);
  // written by hand it can be taken back
  const byHand = "dut: { name: d, clock: clk, reset: '' }\nclock: { period: 10, source: dut }\n";
  assert.equal(ops.parseQuvm(ops.setClockDomainField(byHand, "clk", "source", "tb")).clock.source, undefined);
});

test("walk: an enumeration fits its port and gives each name its own value", () => {
  const t = seqBench();
  const set = (map, text = t) => ops.setAgentPortField(text, "a", "f", "enum", map);
  assert.throws(() => set({ P: 0, Q: 4 }), /Q=4 does not fit 2 bits/);
  assert.throws(() => set({ P: 1, Q: 1 }), /P and Q are both 1/);
  assert.doesNotThrow(() => set({ P: 0, Q: 3 }));
  assert.throws(() => ops.setAgentPortWidth(set({ P: 0, Q: 3 }), "a", "f", 1), /needs more bits/);
  assert.doesNotThrow(() => ops.setAgentPortWidth(t, "a", "f", 1), "P=0, Q=1 fit one bit");
  // one that was refused already is repaired a name at a time
  const wrong = t.replace(/enum: .*Q: 1.*/, (m) => m.replace("P: 0", "P: 8").replace("Q: 1", "Q: 9"));
  assert.notEqual(wrong, t);
  assert.doesNotThrow(() => set({ P: 0, Q: 9 }, wrong));
  assert.doesNotThrow(() => ops.setAgentPortWidth(wrong, "a", "f", 3));
});

test("walk: a scoreboard names ports its agents have; a responder is not passive; the top has a name of its own", () => {
  let t = ops.createAgent(ops.setDut(ops.newConfigText("s"), DUT), {
    name: "cmd", inputs: [{ name: "a", width: 4 }], outputs: [{ name: "rdy" }, { name: "id", width: 4 }],
  });
  t = ops.createAgent(t, { name: "rsp", inputs: [], outputs: [{ name: "tag", width: 4 }] });
  t = ops.createAgent(t, { name: "io", inputs: [{ name: "z" }], outputs: [] });
  const win = ops.setScoreboardField(ops.addScoreboard(t, { name: "s", source: "cmd" }), "s", "window.boundary", "rdy");
  assert.throws(() => ops.setScoreboardField(win, "s", "source", "rsp"), /closes on "rdy"/);
  assert.throws(() => ops.setScoreboardField(ops.addScoreboard(t, { name: "s", source: "cmd" }), "s", "window.boundary", "id"), /no 1-bit output/);
  const ooo = ops.setScoreboardField(
    ops.setScoreboardField(ops.addScoreboard(t, { name: "s", source: "cmd", monitor: "rsp" }), "s", "match", "out_of_order"),
    "s", "match_key", "tag"
  );
  assert.throws(() => ops.setScoreboardField(ooo, "s", "monitor", "io"), /the match key "tag" is no port/);
  assert.throws(() => ops.setScoreboardField(ooo, "s", "match_key", "id"), /the match key "id" is no port/);
  assert.doesNotThrow(() => ops.setScoreboardField(ooo, "s", "match", "in_order"));
  assert.doesNotThrow(() => ops.setScoreboardField(ooo.replace("match_key: tag", "match_key: id"), "s", "max_latency", 4));
  const resp = ops.setAgentField(t, "rsp", "mode", "responder");
  assert.throws(() => ops.setAgentActive(resp, "rsp", false), /cannot be passive/);
  assert.throws(() => ops.setAgentField(ops.setAgentActive(t, "rsp", false), "rsp", "mode", "responder"), /cannot be passive/);
  for (const [name, re] of [["my top", /identifier/], ["module", /identifier/], ["soc_top", /DUT's module/], ["cmd_if", /interface of agent "cmd"/]]) {
    assert.throws(() => ops.setBenchField(t, "top_name", name), re, name);
  }
  assert.equal(ops.parseQuvm(ops.setBenchField(t, "top_name", "my_top")).top_name, "my_top");
  assert.doesNotThrow(() => ops.setBenchField(t, "top_name", ""));
});

test("walk: a test and the regression's own runs", () => {
  const t = `dut: { name: d, clock: clk, reset: '' }
tests:
  - { name: base_t }
  - { name: smoke }
regress:
  coverage: false
  runs:
    - { name: slow, test: smoke, plusargs: { GAP: 9 } } # why
    - { name: other, test: base_t }
`;
  assert.throws(() => ops.addTest(t, "slow"), /run of the regression/);
  assert.throws(() => ops.addTest(t, "SLOW"), /run of the regression/);
  assert.doesNotThrow(() => ops.addTest(t, "fast"));
  const one = ops.parseQuvm(ops.removeTest(t, "smoke"));
  assert.deepEqual(one.regress.runs.map((r) => r.name), ["other"]);
  const none = ops.parseQuvm(ops.removeTest(ops.removeTest(t, "smoke"), "base_t"));
  assert.deepEqual(none.regress, { coverage: false }, "an emptied list goes, the block stays");
  assert.equal(ops.removeTest(t, "nobody"), t);
});

test("walk: a coverage bin outside its field is refused", () => {
  let t = ops.upgradeCoverage(ops.addCoverage(seqBench(), "a"), "a", "y");
  t = ops.addCoverpoint(t, "a", "x");
  assert.throws(() => ops.setCoverageBin(t, "a", "x", "big", { range: [0, 16] }), /16 does not fit "x" \(4 bits/);
  assert.doesNotThrow(() => ops.setCoverageBin(t, "a", "x", "all", { range: [0, 15] }));
});

// ---- the independent review of Dec 2026 (30 Dec)

test("review: the width next to a `type:` is said, not left out", () => {
  const port = (t, n = "x") => ops.parseQuvm(t).agents[0].ports.inputs.find((p) => p.name === n);
  const t = ops.createAgent(ops.setDut(ops.newConfigText("s"), DUT), { name: "a", inputs: [{ name: "x", width: 8 }, { name: "b", width: 1 }], outputs: [] });
  const type = (text, p, v) => ops.setAgentPortField(text, "a", p, "type", v);
  // a type of no size of its own takes the port's; one with a range, the range's
  assert.deepEqual(port(type(t, "b", "int"), "b"), { name: "b", type: "int", width: 1 });
  assert.deepEqual(port(type(t, "b", "logic [7:0]"), "b"), { name: "b", type: "logic [7:0]", width: 8 });
  assert.deepEqual(port(type(t, "b", "bit signed [3:0][1:0]"), "b").width, 8);
  assert.equal(port(type(t, "x", "byte")).width, 8, "a written width stays");
  assert.equal(port(type(t, "x", "int")).width, 8, "a wider name holds the lines");
  // a type that contradicts the written width: the design decides, else it is refused
  assert.throws(() => type(t, "x", "logic"), /`logic` is 1 bit and the port's width is 8 — write a type of 8 bits, for example `logic \[7:0\]`/);
  assert.throws(() => type(t, "x", "logic [3:0]"), /is 4 bits and the port's width is 8/);
  assert.throws(() => type(t, "x", "logic [15:0]"), /is 16 bits/);
  const rtl = (text, v, rtlWidth) => port(ops.setAgentPortField(text, "a", "x", "type", v, { rtlWidth })).width;
  assert.equal(rtl(t, "logic [3:0]", 4), 4);
  assert.throws(() => rtl(t, "logic [3:0]", 8), /is 4 bits/);
  assert.equal(rtl(t, "logic [7:0]", 8), 8);
  assert.equal(port(type(type(t, "x", "byte"), "x", "logic [15:0]")).width, 16, "the width was the old type's");
  assert.equal(port(type(type(t, "x", "logic [7:0]"), "x", "logic")).width, 1);
  const typed = type(t, "x", "logic [7:0]");
  assert.throws(() => ops.setAgentPortWidth(typed, "a", "x", 4), /its type `logic \[7:0\]` is 8 bits, so the width cannot be 4/);
  assert.throws(() => ops.setAgentPortWidth(type(t, "x", "byte"), "a", "x", 9), /8 bits/);
  assert.equal(port(ops.setAgentPortWidth(type(t, "x", "byte"), "a", "x", 4)).width, 4);
  // a file that has it is repaired from either side, and its other keys are edited
  const clash = typed.replace("width: 8", "width: 4");
  assert.notEqual(clash, typed);
  assert.equal(port(ops.setAgentPortWidth(clash, "a", "x", 8)).width, 8);
  assert.equal(port(type(clash, "x", "logic [3:0]")).width, 4);
  assert.deepEqual(port(type(clash, "x", "")), { name: "x", width: 4 });
  assert.doesNotThrow(() => ops.setAgentPortField(clash, "a", "x", "randomize", false));
  assert.deepEqual(port(type(t, "b", "my_pkg::op_t"), "b"), { name: "b", type: "my_pkg::op_t" }, "a package's type has no size here");
  // 1 is a width to write there, and to keep
  const byHand = type(t, "b", "int").replace(", width: 1", "").replace("width: 1, ", "");
  assert.equal(port(byHand, "b").width, undefined);
  assert.equal(type(byHand, "b", "int"), byHand, "the same type again is no edit");
  assert.equal(port(type(byHand, "b", "byte"), "b").width, undefined, "an unwritten width is not guessed");
  assert.equal(port(ops.setAgentPortWidth(byHand, "a", "b", 1), "b").width, 1);
  assert.equal(port(ops.setAgentPortWidth(type(t, "x", "byte"), "a", "x", 1)).width, 1);
  assert.equal(port(ops.setAgentPortWidth(t, "a", "x", 1)).width, undefined, "without a type 1 is the default");
  // a new range moves the width that was the old one's, and only that
  assert.equal(port(type(type(t, "b", "logic [7:0]"), "b", "logic [3:0]"), "b").width, 4);
  // the type goes: so does the width of 1
  assert.deepEqual(port(type(type(t, "b", "int"), "b", ""), "b"), { name: "b" });
  assert.deepEqual(port(ops.setAgentPortField(type(t, "b", "int"), "a", "b", "enum", { P: 0, Q: 1 }), "b"), { name: "b", enum: { P: 0, Q: 1 } });
  assert.throws(() => ops.setAgentPortField(type(t, "b", "int"), "a", "b", "enum", { P: 0, Q: 2 }), /does not fit 1 bit/);
});

test("review: a sequence takes no name of UVM's sequence members; a test takes those that are only a sequence's", () => {
  const t = seqBench();
  for (const name of ["do_print", "get_name", "start_item", "finish_item", "pre_body", "lock", "type_id", "do_item", "copy"]) {
    assert.throws(() => ops.addAgentSequence(t, "a", { name, kind: "random", count: 1 }), /something of its own/, name);
    assert.throws(() => ops.addVirtualSequence(t, { name, mode: "sequential", agents: ["a", "b"] }), /something of its own/, name);
  }
  for (const name of ["start_item", "pre_body", "lock", "do_item"]) {
    assert.doesNotThrow(() => ops.addTest(t, name), name);
  }
  assert.doesNotThrow(() => ops.addAgentSequence(t, "a", { name: "get_ready", kind: "random", count: 1 }));
});

test("1.13.0: a sequence named like a component's member starts from a sequence, not from a test", () => {
  const add = (t, name, more = {}) => ops.addAgentSequence(t, "a", { name, kind: "random", count: 1, ...more });
  const t = add(seqBench(), "status");
  assert.throws(() => ops.setTestSequence(t, "s_test", { agent: "a", name: "status" }), /test "s_test" cannot start "status"/);
  const v = ops.addVirtualSequence(t, { name: "report", mode: "sequential", steps: [{ agent: "a", sequence: "status" }] });
  assert.throws(() => ops.setTestField(v, "s_test", "vseq", "report"), /cannot start "report"/);
  assert.doesNotThrow(() => ops.setTestField(v, "s_test", "vseq", "soc_top_vseq"));
  // the handles of a virtual sequence and of a nested one
  const h = add(add(seqBench(), "a_seq2"), "step_0");
  const two = (second) => ops.addVirtualSequence(h, { name: "v", mode: "sequential", steps: [{ agent: "a", sequence: "a_seq" }, { agent: "a", sequence: second }] });
  assert.throws(() => two("a_seq2"), /"v" cannot start "a_seq2"/);
  assert.doesNotThrow(() => two("step_0"));
  assert.throws(() => add(h, "n", { kind: "nested", count: undefined, steps: ["step_0"] }), /"n" cannot start "step_0"/);
  assert.doesNotThrow(() => add(h, "n", { kind: "nested", count: undefined, steps: ["a_seq2"] }));
});

test("1.13.0: the names of a scoreboard, an agent, a port, a probe and the register model's classes", () => {
  const t = seqBench();
  const sb = (name, more = {}) => ops.addScoreboard(t, { name, source: "a", ...more });
  for (const name of ["env_cfg", "phase", "vsqr", "a_agnt", "b_cfg", "soc_top_scoreboard"]) {
    assert.throws(() => sb(name), /the generated environment has that name/, name);
    assert.throws(() => ops.renameScoreboard(sb("ok"), "ok", name), /the generated environment/, name);
  }
  for (const name of ["sbd", "a", "a_cov", "e", "run", "agnt"]) {
    assert.doesNotThrow(() => sb(name), name);
  }
  assert.throws(() => ops.addCoverage(sb("a_cov"), "a"), /cannot be named "a_cov": .* for agent "a"/, "from the other side");
  const agent = (name, port = "zz") => ops.createAgent(t, { name, inputs: [{ name: port, width: 1 }], outputs: [] });
  assert.throws(() => agent("env"), /`env_cfg`/);
  assert.throws(() => ops.renameAgent(t, "a", "env"), /`env_cfg`/);
  assert.doesNotThrow(() => agent("envs"));
  for (const name of ["create", "type_id", "do_copy", "randomize", "convert2string"]) {
    assert.throws(() => agent("n", name), /cannot have a port/, name);
    assert.throws(() => ops.addAgentPorts(t, "a", { inputs: [], outputs: [{ name, width: 1 }] }), /cannot have a port/, name);
  }
  for (const name of ["compare", "copy", "print", "clone", "pack", "tr"]) {
    assert.doesNotThrow(() => agent("n", name), name);
  }
  // `compare` is called on the item a scoreboard compares
  assert.throws(() => ops.addScoreboard(agent("n", "compare"), { name: "s", source: "a", monitor: "n" }), /port "compare"/);
  assert.doesNotThrow(() => ops.addScoreboard(agent("n", "copy"), { name: "s", source: "a", monitor: "n" }));
  assert.throws(() => ops.addScoreboard(agent("n", "copy"), { name: "s", source: "n" }), /port "copy"/);
  assert.throws(() => ops.addProbe(t, { name: "mon_cb", path: "u.x" }), /clocking block/);
  const rm = (block) => ops.addRegisterModel(t, { package: "p", block, bus_agent: "a" });
  assert.throws(() => rm("status"), /register_model\.block: "status"/);
  assert.throws(() => ops.setRegisterModelField(rm("regs"), "adapter", "reg2bus"), /register_model\.adapter/);
  assert.throws(() => ops.setRegisterModelField(rm("regs"), "frontdoor", "start"), /register_model\.frontdoor/);
  assert.doesNotThrow(() => ops.setRegisterModelField(rm("regs"), "adapter", "start"));
});

test("1.13.0: a name that was in the file before stays editable, and one more of it is refused", () => {
  const t = seqBench().replace(/^tests:\n/m, "tests:\n  - { name: run }\n");
  assert.ok(ops.parseQuvm(t).tests.some((x) => x.name === "run"));
  assert.doesNotThrow(() => ops.addTest(t, "more"));
  assert.doesNotThrow(() => ops.setTestField(t, "run", "num_items", 5));
  assert.doesNotThrow(() => ops.removeTest(t, "run"));
  assert.throws(() => ops.addTest(t, "check"), /a name every test has/);
});

test("1.13.0: the pins of an active agent are not driven a full period late", () => {
  const t = seqBench();
  const fast = ops.setClockDomainField(t, "clk", "period", 2);
  assert.throws(() => ops.setClockDomainField(fast, "clk", "drive_offset_pct", 75), /full period of 2/);
  assert.doesNotThrow(() => ops.setClockDomainField(fast, "clk", "drive_offset_pct", 74));
  assert.doesNotThrow(() => ops.setClockDomainField(t, "clk", "drive_offset_pct", 94));
  assert.throws(() => ops.setClockDomainField(t, "clk", "drive_offset_pct", 95), /full period of 10/);
  const wide = ops.setClockDomainField(t, "clk", "drive_offset_pct", 90);
  assert.throws(() => ops.setClockDomainField(wide, "clk", "period", 5), /clock "clk"/);
});

test("1.13.0 (review): every edit that leaves an agent on a late clock is refused", () => {
  const t = (clock, agent, dut = "") => `dut: { name: d, clock: p, reset: ''${dut} }\nclock: ${clock}\nagents: [ { name: a, ports: { inputs: [ { name: x } ] }${agent} } ]\n`;
  const late = "{ name: q, period: 2, drive_offset_pct: 80 }", two = `[ { name: p }, ${late} ]`;
  assert.throws(() => ops.setAgentField(t(two, ""), "a", "clock", "q"), /full period of 2/);
  assert.throws(() => ops.removeClockDomain(t(two, ""), "p"), /full period of 2/);
  const one = "{ period: 2, drive_offset_pct: 80 }", answers = ", mode: responder, request_valid: x, respond: combinational";
  assert.throws(() => ops.setAgentField(t(one, answers), "a", "respond", ""), /full period/);
  assert.throws(() => ops.setAgentField(t(one, answers), "a", "mode", "initiator"), /full period/);
  const dut = { module: "d", clock: "p", reset: null, resetActiveLow: true };
  assert.throws(() => ops.setDut(t(one, "", ", combinational: true"), { ...dut, combinational: false }), /full period/);
  // what was late before does not stop another edit
  assert.doesNotThrow(() => ops.setAgentField(t(one, ""), "a", "seq_item_style", "field_macros"));
});

test("1.13.0 (review): the first scoreboard is judged as it is written, not in steps", () => {
  const base = "dut: { name: m, reset: '' }\nagents:\n  - { name: a, ports: { inputs: [ { name: x }, { name: copy } ] } }\n  - { name: b, ports: { inputs: [ { name: y } ] } }\n";
  const keep = { scoreboards: [{ name: "sbd", source: "a" }], coverage: ["a"] };
  assert.deepEqual(ops.parseQuvm(ops.addScoreboardKeeping(base, { name: "sb2", source: "b" }, keep)).analysis.scoreboards.map((s) => s.name), ["sb2", "sbd"]);
  const clean = base.replace("name: copy", "name: z");
  assert.doesNotThrow(() => ops.addScoreboardKeeping(clean, { name: "m_scoreboard", source: "b" }, keep));
  assert.throws(() => ops.addScoreboardKeeping(clean, { name: "a_cov", source: "b" }, keep), /for agent "a"/);
  assert.doesNotThrow(() => ops.addCoverageKeeping(base, "b", keep));
});

test("1.13.0 (review): the names of a composition's blocks, and the edits that change whose names count", () => {
  const t = "layout: packaged\ndut: { name: m, combinational: true, reset: '' }\nsubenvs: [ { name: u1, config: a.yaml }, { name: u2, config: b.yaml } ]\nagents: [ { name: a, ports: { inputs: [ { name: x } ] } } ]\ntests: [ { name: t0 } ]\n";
  assert.throws(() => ops.createAgent(t, { name: "u1", inputs: [{ name: "y", width: 1 }], outputs: [] }), /a block of the composition has that name/);
  assert.throws(() => ops.addScoreboard(t, { name: "u2", source: "u1.g", monitor: "u2.g" }), /for block "u2"/);
  for (const name of ["vsqr", "env_cfg", "a_agnt"]) {
    assert.throws(() => ops.renameSubenv(t, "u1", name), /a block cannot be named/, name);
  }
  assert.doesNotThrow(() => ops.renameSubenv(t, "u1", "v1"));
  assert.doesNotThrow(() => ops.addTest(t, "factory"), "the base test of a composition has no such variable");
  const sb = (name) => `dut: { name: m, reset: '' }\nagents: [ { name: a, ports: { inputs: [ { name: x } ] } } ]\nanalysis: { scoreboards: [ { name: ${name}, source: a } ], coverage: [] }\n`;
  assert.throws(() => ops.setDut(sb("n_env_cfg"), { module: "n", clock: "clk", reset: null, resetActiveLow: true, combinational: false }), /cannot be named "n_env_cfg"/);
  const vip = "layout: packaged\nanalysis: { coverage: [ v ] }\nagents: [ { name: v, from_vip: v.qvip } ]\n";
  assert.throws(() => ops.upgradeCoverage(vip, "v", "x"), /comes from a VIP/);
  const probe = "layout: packaged\ndut: { name: m }\nprobes: [ { name: p, path: u.x, coverage: true } ]\n";
  assert.throws(() => ops.setBenchField(probe, "kind", "selftest"), /no DUT to look into|probe/);
});

test("1.13.0: a probe has no coverage in a selftest", () => {
  const t = seqBench().replace(/^/, "kind: selftest\nlayout: packaged\n");
  assert.throws(() => ops.addProbe(t, { name: "p", path: "u.x", coverage: true }), /no DUT to look into/);
  assert.doesNotThrow(() => ops.addProbe(t, { name: "p", path: "u.x" }));
});

test("review: an enumeration's value is not named like a generated class", () => {
  const t = ops.addAgentSequence(seqBench(), "a", { name: "smoke", kind: "random", count: 1 });
  const en = (name, text = t, opts) => ops.setAgentPortField(text, "a", "f", "enum", { P: 0, [name]: 1 }, opts);
  for (const name of ["a_driver", "a_cfg", "a_seq", "a_seq_item", "smoke", "f_e", "b_driver", "b_seq_item", "s_test", "soc_top_env"]) {
    assert.throws(() => en(name), new RegExp(`"${name}" is a class or a type`), name);
  }
  for (const name of ["a_if", "a_pkg", "b_if", "A_DRIVER", "x_e"]) {
    assert.doesNotThrow(() => en(name), name);
  }
  // the environment's classes, as this bench has them
  const flat = ["env_cfg", "base_test", "base_vseq", "virtual_sequencer", "vseq", "scoreboard", "predictor", "comparator"].map((s) => `soc_top_${s}`);
  for (const name of flat) {
    assert.throws(() => en(name), /a class or a type/, name);
  }
  const more = ops.addVirtualSequence(ops.addScoreboard(ops.addScoreboard(t, { name: "s1", source: "a" }), { name: "s2", source: "b" }), { name: "both", mode: "sequential", steps: ["a", "b"].map((agent) => ({ agent, sequence: `${agent}_seq` })) });
  for (const name of ["both", "soc_top_s1_scoreboard", "soc_top_s2_predictor", "soc_top_virtual_sequencer"]) {
    assert.throws(() => en(name, more), /a class or a type/, name);
  }
  for (const name of ["soc_top_vseq", "soc_top_scoreboard"]) {
    assert.doesNotThrow(() => en(name, more), `${name}: not generated there`);
  }
  // a package per agent: what the environment names of agent b there
  const split = ops.addCoverage(ops.setBenchField(more, "layout", "packaged"), "b");
  for (const name of ["b_cov", "b_seq_item", "b_seq"]) {
    assert.throws(() => en(name, split), /a class or a type/, name);
  }
  for (const name of ["both", "soc_top_s1_scoreboard", "b_driver"]) {
    assert.doesNotThrow(() => en(name, split), name);
  }
  // a package per agent: only the agent's own
  const packaged = ops.setBenchField(t, "layout", "packaged");
  for (const text of [[packaged], [t, { composedChild: true }]]) {
    assert.throws(() => en("a_driver", ...text), /a class or a type/);
    // … and the classes the environment and the tests name, which import every agent's
    for (const name of ["b_cfg", "b_agent", "b_sequencer", "b_seq", "soc_top_env", "soc_top_env_cfg"]) {
      assert.throws(() => en(name, ...text), /a class or a type/, name);
    }
    for (const name of ["b_monitor", "b_cov", "soc_top_base_test", "soc_top_scoreboard", "soc_top_virtual_sequencer"]) {
      assert.doesNotThrow(() => en(name, ...text), name);
    }
    assert.doesNotThrow(() => en("b_driver", ...text));
    assert.doesNotThrow(() => en("s_test", ...text));
  }
  // one written by hand is repaired a name at a time
  const byHand = t.replace("Q: 1", "a_driver: 1");
  assert.notEqual(byHand, t);
  assert.doesNotThrow(() => ops.setAgentPortField(byHand, "a", "f", "enum", { P: 0, a_driver: 1, R: 2 }));
});

test("review: the bus agent's problems are judged one by one — a repair is not a new one", () => {
  // two at once, by hand: a passive responder. Each step of the repair is taken
  const ral = ops.addRegisterModel(seqBench(), { package: "p", block: "b", bus_agent: "b" });
  const both = ral.replace("  - name: b\n", "  - name: b\n    active: false\n    mode: responder\n    request_valid: bx\n");
  assert.notEqual(both, ral);
  assert.doesNotThrow(() => ops.setAgentField(both, "b", "mode", "initiator"));
  assert.doesNotThrow(() => ops.setAgentActive(both, "b", true));
  // and a second one is still refused on a file that has the first
  const passive = ral.replace("  - name: b\n", "  - name: b\n    active: false\n");
  assert.throws(() => ops.setAgentField(passive, "b", "replicas", 2), /carries the register model|only agent|one agent/);
});

test("review: a reset is not moved onto a clock the DUT drives", () => {
  const t = b190with({}, "clock:\n  - { name: clk_i }\n  - { name: sck, source: dut }\n").replace(/^reset:.*\n(?: .*\n)*/m, "") + "reset:\n  - { name: rst_n, clock: clk_i }\n";
  assert.throws(() => ops.setResetDomainField(t, "rst_n", "clock", "sck"), /"sck" is an output of the DUT/);
  const wrong = t.replace("rst_n, clock: clk_i", "rst_n, clock: sck");
  assert.notEqual(wrong, t);
  assert.equal(ops.setResetDomainField(wrong, "rst_n", "clock", "sck"), wrong);
  assert.equal(ops.parseQuvm(ops.setResetDomainField(wrong, "rst_n", "clock", "clk_i")).reset[0].clock, "clk_i");
  assert.doesNotThrow(() => ops.setResetDomainField(t, "rst_n", "clock", ""));
});

test("review: vipResetConflict compares the reset's level with the manifest's", () => {
  const io = { name: "io", interface: "io_if", ports: { inputs: [{ name: "din" }] } };
  const bench = (reset, extra = {}) => ({ dut: { name: "buf", reset: "rst_n" }, agents: [{ name: "io", from_vip: "v" }], ...(reset === undefined ? {} : { reset }), ...extra });
  const c = (cfg, low, vip = io, name = "rst_n") => ops.vipResetConflict(cfg, name, vip, low);
  assert.deepEqual(c(bench(), false), { kind: "level-differs", bench: "rst_n", benchActiveLow: true });
  assert.deepEqual(c(bench({ active_low: false }), true), { kind: "level-differs", bench: "rst_n", benchActiveLow: false });
  assert.equal(c(bench({ active_low: "no" }), false), null);
  assert.equal(c(bench(), true), null);
  assert.equal(c(bench({ active_low: false }), null), null, "a manifest that does not say");
  assert.equal(c(bench({ active_low: false }, { kind: "selftest" }), true)?.kind, "level-differs");
  // a list: the agent's own entry
  const list = bench([{ name: "rst_n", clock: "clk" }, { name: "por", clock: "clk2", active_low: false }], { clock: [{ name: "clk" }, { name: "clk2" }] });
  assert.equal(c(list, false, { ...io, clock: "clk2" }, "por"), null);
  assert.deepEqual(c(list, true, { ...io, clock: "clk2" }, "por"), { kind: "level-differs", bench: "por", benchActiveLow: false });
});

test("review: the gestures do not leave the DUT without a clock or a reset", () => {
  const base = ops.setDut(ops.newConfigText("s"), { ...DUT, clock: "ck" });
  const two = ops.createAgent(ops.createAgent(base, { name: "a", inputs: [{ name: "x", width: 1 }], outputs: [] }), { name: "b", inputs: [{ name: "ck2", width: 1 }], outputs: [] });
  // the DUT's clock port, from both sides
  assert.throws(() => ops.addAgentPorts(two, "a", { inputs: [{ name: "ck", width: 1 }], outputs: [] }), /"ck" is the DUT's clock port and a port of agent "a"/);
  assert.throws(() => ops.setDutClock(two, "ck2"), /"ck2" is the DUT's clock port and a port of agent "b"/);
  // an agent that has the DUT's reset
  const own = two.replace(/^reset:.*\n(?: .*\n)*/m, "").replace("- { name: ck2 }", "- { name: ck2 }\n        - { name: rst_n }");
  assert.equal(ops.resetDriver(ops.parseQuvm(own)), "agent");
  assert.throws(() => ops.setAgentActive(own, "b", false), /passive, the agent drives nothing/);
  assert.doesNotThrow(() => ops.setAgentActive(own, "b", false, { composedChild: true }), "another block may drive it");
  assert.doesNotThrow(() => ops.setAgentActive(own, "a", false));
  assert.throws(() => ops.setAgentPortField(own, "b", "rst_n", "randomize", false), /never leaves reset/);
  assert.doesNotThrow(() => ops.setAgentPortField(own, "b", "ck2", "randomize", false));
  const high = `${own}reset: { active_low: false }\n`;
  assert.doesNotThrow(() => ops.setAgentPortField(high, "b", "rst_n", "randomize", false), "0 releases an active-high reset");
  // what is wrong already is edited, and repaired
  const wrong = own.replace("{ name: rst_n }", "{ name: rst_n, randomize: false }");
  assert.doesNotThrow(() => ops.setAgentPortField(wrong, "b", "ck2", "randomize", false));
  assert.equal(ops.setAgentPortField(wrong, "b", "rst_n", "randomize", undefined), own);
  // a period of one unit has no half
  const period = (t, v, o) => ops.setClockDomainField(t, "ck", "period", v, o);
  assert.throws(() => period(two, 1), /a period of 1 ns has no half.*1000 ps/);
  assert.throws(() => period(two, 1, { composedChild: true }), /no half.*and the other clocks of the composition in ps too/);
  const comb = two.replace("dut:\n", "dut:\n  combinational: true\n");
  assert.notEqual(comb, two);
  assert.doesNotThrow(() => period(comb, 1, { composedChild: true }), "a combinational block generates no clock there");
  // a clock that has it already is renamed, moved, and joined by another
  const half = two.replace(/^clock:.*\n(?: .*\n)*/m, "") + "clock: [ { name: ck, period: 1 }, { name: b, period: 4 } ]\n";
  assert.doesNotThrow(() => ops.setClockDomainField(half, "ck", "name", "sys"));
  assert.throws(() => ops.setClockDomainField(half, "b", "period", 1), /clock "b": a period of 1 ns has no half/);
  assert.doesNotThrow(() => ops.removeClockDomain(half.replace("period: 1 }, { name: b, period: 4", "period: 4 }, { name: b, period: 1"), "ck"));
  const one = half.replace("[ { name: ck, period: 1 }, { name: b, period: 4 } ]", "{ period: 1 }");
  assert.deepEqual(ops.parseQuvm(ops.addClockDomain(one, "b")).clock.map((c) => [c.name, c.period]), [["ck", 1], ["b", undefined]]);
  assert.doesNotThrow(() => period(two, 2));
  const ps = ops.setClockDomainField(period(two, 1000), "ck", "unit", "ps");
  assert.equal(ops.parseQuvm(ps).clock.unit, "ps");
});

test("setAgentBlock: a composition's agent on a composed block's clock and reset, and back on the top's", () => {
  const top = `project: { name: t }
dut: { name: t, combinational: true, reset: '' }
subenvs:
  - { name: p1, config: p.yaml }
  - { name: "on", config: c.yaml }
agents:
  - name: h # the host side
    interface: h_if
    sequence_item: h_item
    ports: { inputs: [ { name: x } ] }
  - { name: v, from_vip: v.qvip }
`;
  const clocked = ops.parseQuvm("dut: { name: p, clock: clk, reset: rst_n }\nreset: { external: true }\nagents: [ { name: p_a } ]\n");
  const comb = ops.parseQuvm("dut: { name: p, combinational: true, reset: '' }\n");
  const blocks = { p1: clocked, on: comb };
  const set = ops.setAgentBlock(top, "h", "p1", blocks);
  assert.equal(set, top.replace("{ name: x } ] }\n", "{ name: x } ] }\n    block: p1\n"), "one line more, nothing else moves");
  // a no-op is the text as it is, whatever its formatting
  assert.equal(ops.setAgentBlock(set, "h", "p1", blocks), set);
  const odd = set.replace("- { name: v, from_vip: v.qvip }", "- {name: v,   from_vip: v.qvip}");
  assert.equal(ops.setAgentBlock(odd, "h", "p1", blocks), odd);
  assert.equal(ops.setAgentBlock(odd.replace("    block: p1\n", ""), "h", "", blocks), odd.replace("    block: p1\n", ""));
  assert.equal(ops.setAgentBlock(set, "h", "", blocks), top, "and back");
  // the key's comment stays when the block changes; a name YAML 1.1 reads as a boolean is quoted
  const noted = set.replace("block: p1", "block: p1 # slow side");
  assert.ok(ops.setAgentBlock(noted, "h", "on").includes('block: "on" # slow side'));
  // a VIP's agent has the key too
  assert.deepEqual(ops.parseQuvm(ops.setAgentBlock(top, "v", "p1", blocks)).agents[1], { name: "v", from_vip: "v.qvip", block: "p1" });
  // refused: what quick-uvm refuses, and the agent stays where it was
  const no = (text, name, block, re, of = blocks) => assert.throws(() => ops.setAgentBlock(text, name, block, of), re);
  no(top, "h", "on", /agent "h" cannot run on block "on": it is combinational/);
  no(top, "h", "zz", /there is no composed block "zz"/);
  no(top, "zz", "p1", /does not exist/);
  no(top.replace("{ name: x }", "{ name: x }, { name: rst_n }"), "h", "p1", /has a port named "rst_n", the block's reset/);
  no("dut: { name: d }\nagents: [ { name: h } ]\n", "h", "p1", /composes no block/);
  no(top, "h", "p1", /is a composition itself/, { p1: ops.parseQuvm(top) });
  const own = ops.parseQuvm("dut: { name: p, reset: rst_n }\nagents: [ { name: a, ports: { inputs: [ { name: rst_n } ] } } ]\n");
  no(top, "h", "p1", /drives its reset "rst_n"/, { p1: own });
  const late = { ...clocked, clock: { period: 10, drive_offset_pct: 95 } };
  no(top, "h", "p1", /one clock late/, { p1: late });
  assert.doesNotThrow(() => ops.setAgentBlock(top, "h", "p1", { p1: { ...clocked, clock: { period: 10, drive_offset_pct: 90 } } }));
  assert.doesNotThrow(() => ops.setAgentBlock(ops.setAgentActive(top, "h", false), "h", "p1", { p1: late }), "a passive agent drives nothing");
  // what was not read is not held against the edit
  assert.doesNotThrow(() => ops.setAgentBlock(top, "h", "on"));
  assert.doesNotThrow(() => ops.setAgentBlock(top, "h", "p1", { p1: ops.parseQuvm("dut: ") }));
  // a refused value that is in the file is no reason to refuse: taking it away is the repair
  const wrong = top.replace("    interface: h_if\n", "    interface: h_if\n    block: zz\n");
  assert.equal(ops.setAgentBlock(wrong, "h", "", blocks), top);
  assert.equal(ops.setAgentBlock(wrong, "h", "zz", blocks), wrong);
  assert.equal(ops.parseQuvm(ops.setAgentBlock(wrong, "h", "p1", blocks)).agents[0].block, "p1");
  // the agent's own domains go with a block: quick-uvm refuses the two together
  const both = top.replace("    interface: h_if\n", "    interface: h_if\n    block: p1\n    clock: clk\n    reset: rst_n\n");
  assert.equal(ops.setAgentBlock(both, "h", "p1", blocks), top.replace("    interface: h_if\n", "    interface: h_if\n    block: p1\n"));
  // a value under an anchor is another agent's too: this agent gets its own, and the
  // other keeps what it had (review: taking the key away was refused there)
  const shared = top.replace("    interface: h_if\n", "    interface: h_if\n    block: &b p1 # slow\n").replace("v.qvip }", "v.qvip, block: *b }\n  - { name: w, from_vip: w.qvip, block: *b }");
  const on = (text, name, block) => ops.parseQuvm(ops.setAgentBlock(text, name, block)).agents.map((a) => a.block);
  assert.deepEqual(on(shared, "h", ""), [undefined, "p1", "p1"]);
  assert.equal(ops.setAgentBlock(shared, "h", ""), shared.replace("    block: &b p1 # slow\n", "").replace("block: *b }", "block: &b p1 }"));
  assert.deepEqual(on(shared, "h", "on"), ["on", "p1", "p1"]);
  assert.deepEqual(on(shared, "v", "on"), ["p1", "on", "p1"]);
  const clock = both.replace("clock: clk\n", "clock: &c clk\n").replace("v.qvip }", "v.qvip, note: *c }");
  assert.deepEqual(ops.parseQuvm(ops.setAgentBlock(clock, "h", "p1")).agents[1].note, "clk");
  const within = top.replace("    interface: h_if\n", "    interface: h_if\n    block: &b p1\n    clock: *b\n");
  assert.deepEqual(ops.parseQuvm(ops.setAgentBlock(within, "h", "")).agents[0].clock, "p1");
  assert.deepEqual(ops.parseQuvm(ops.setAgentBlock(within, "h", "on")).agents[0].clock, undefined);
  // review: a list with the name in it is no name — choosing the block writes it
  const listed = top.replace("    interface: h_if\n", "    interface: h_if\n    block: [ p1 ]\n");
  assert.equal(ops.parseQuvm(ops.setAgentBlock(listed, "h", "p1", blocks)).agents[0].block, "p1");
});

test("a file with an alias that names nothing: it is read, and every refused edit says so in its own words", () => {
  const bench = "dut: { name: d, clock: clk, reset: '' }\nagents:\n  - name: a\n    interface: a_if\n    sequence_item: a_item\n    ports: { inputs: [ { name: x, width: 8 }, { name: y } ] }\n";
  // also next to a YAML error, which hides the alias from the library
  for (const more of ["extra: *nope\n", "extra: *nope\nlist: [ 1\n"]) {
    assert.equal(ops.parseQuvm(bench + more).agents?.length, 1, more);
  }
  const text = `${bench}extra: *nope\n`;
  const edits = {
    addTest: (t) => ops.addTest(t, { name: "t1" }),
    removeAgentPort: (t) => ops.removeAgentPort(t, "a", "x"),
    enum: (t) => ops.setAgentPortField(t, "a", "x", "enum", { ON_A: 1 }),
    addAgentSequence: (t) => ops.addAgentSequence(t, "a", { name: "s", kind: "random" }),
    setAgentActive: (t) => ops.setAgentActive(t, "a", false),
  };
  for (const [name, edit] of Object.entries(edits)) {
    assert.doesNotThrow(() => ops.runMutation(null, bench, edit), name);
    assert.throws(() => ops.runMutation(null, text, edit), /^Error: `\*nope` names nothing .*until it is repaired$/, name);
  }
  assert.throws(() => ops.runMutation(null, text.replace(/^dut:.*$/m, "dut: *nope"), (t) => ops.clearDutReset(t)), /names nothing/);
  // a refusal of a sound file is said as it is
  assert.throws(() => ops.runMutation(null, bench, (t) => ops.addAgentSequence(t, "zz", { name: "s", kind: "random" })), /agent "zz" does not exist/);
});

if (failures) {
  console.error(`\n${failures} tests failed`);
  process.exit(1);
}
console.log("all yamlops tests passed");
