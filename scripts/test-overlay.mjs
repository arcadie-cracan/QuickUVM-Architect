// Node tests for the configuration overlay of the design views
// (src/overlay.ts): which agent claims which DUT pin, the pin roles, the
// coverage of the DUT's boundary. Pure — the host (ConfigService) and the
// figure-capture script build the same overlay from it.
//   npm run test:overlay
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-overlay-"));
const outFile = join(outDir, "overlay.mjs");
await esbuild.build({
  entryPoints: ["src/overlay.ts"],
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { overlayOf } = await import(pathToFileURL(outFile));

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}
const port = (name, dir = "in", width = 1) => ({ name, dir, type: "logic", width, unpacked_dims: null, elem_width: null, loc: null });
const DEF = {
  ports: [port("clk"), port("rst_n"), port("in_data", "in", 8), port("in_valid"), port("out_data", "out", 8), port("scan_en")],
  iface_ports: [],
  loc: null,
};
const DEF_NO_RST = { ...DEF, ports: DEF.ports.filter((p) => p.name !== "rst_n") };

test("no configuration: no DUT, no agent, nothing mapped", () => {
  assert.deepEqual(overlayOf({}, undefined, null), {
    dut: null, configPath: null, agents: [], roles: {},
    coverage: { total: 0, mapped: 0, unmapped: [] }, orphans: [],
  });
});

test("roles: clock, reset and the waived ports; the rest is unmapped until an agent claims it", () => {
  const cfg = { dut: { name: "buf", clock: "clk", reset: "rst_n", unverified_ports: ["scan_en"] } };
  const o = overlayOf(cfg, DEF, "buf.quickuvm.yaml");
  assert.deepEqual(o.roles, { scan_en: "ignored", clk: "clock", rst_n: "reset" });
  assert.deepEqual(o.coverage, { total: 6, mapped: 3, unmapped: ["in_data", "in_valid", "out_data"] });
  assert.equal(o.dut, "buf");
  assert.equal(o.configPath, "buf.quickuvm.yaml");
});

test("agents: their pins from inputs, outputs and inouts; a colour index per agent, wrapping", () => {
  const agents = Array.from({ length: 9 }, (_, i) => ({ name: `a${i}`, ports: { inputs: [{ name: `p${i}` }] } }));
  agents[0].ports = { inputs: [{ name: "in_data" }, { name: "in_valid" }], outputs: [{ name: "out_data" }], inouts: [{ name: "sda" }] };
  const o = overlayOf({ dut: { name: "buf", clock: "clk", reset: "rst_n" }, agents: [...agents, { ports: {} }] }, DEF, null, ["a0.sda"]);
  assert.deepEqual(o.agents[0], { name: "a0", color: 0, pins: ["in_data", "in_valid", "out_data", "sda"] });
  assert.equal(o.agents.length, 9, "an agent without a name is not an agent");
  assert.equal(o.agents[8].color, 0, "the palette wraps");
  assert.deepEqual(o.coverage, { total: 6, mapped: 5, unmapped: ["scan_en"] });
  assert.deepEqual(o.orphans, ["a0.sda"]);
});

test("a composition's top (quick-uvm 1.8.0): its `rst_n` is the boundary agents' reset — the reset role, out of the gestures, where the top generates it", () => {
  const ports = [...DEF.ports, port("arst_ni"), port("first"), port("burst_i"), port("rst_cnt", "in", 4), port("rst_o", "out")];
  const def = { ...DEF, ports };
  const shell = { dut: { name: "sys", clock: "clk", combinational: true, reset: "" }, subenvs: [{ name: "p1" }, { name: "c1" }] };
  const waits = { dut: { name: "p", clock: "clk", reset: "rst_n" }, reset: { external: true } };
  const comb = { dut: { name: "c", combinational: true } };
  const noReset = { dut: { name: "q", clock: "clk", reset: "" } };
  // a clocked block with a top-driven reset: the top generates `rst_n` for an
  // agent still to be made — only that pin, never a name the regex also
  // matches (`first`, `burst_i`) nor another reset (`arst_ni`), which 1.8.0 accepts
  const o = overlayOf(shell, def, null, [], { p1: waits, c1: comb });
  assert.deepEqual(o.roles, { clk: "clock", rst_n: "reset" });
  assert.deepEqual(o.coverage.unmapped, ["in_data", "in_valid", "out_data", "scan_en", "arst_ni", "first", "burst_i", "rst_cnt", "rst_o"]);
  // the blocks not read: the safe side (a gesture that skips the pin writes nothing refused)
  assert.equal(overlayOf(shell, def, null).roles.rst_n, "reset");
  assert.equal(overlayOf(shell, def, null, [], { p1: waits }).roles.rst_n, "reset");
  // nothing to wait for (combinational blocks, blocks without a reset): 1.8.0 accepts a `rst_n` port
  assert.equal(overlayOf(shell, def, null, [], { p1: comb, c1: comb }).roles.rst_n, undefined);
  assert.equal(overlayOf(shell, def, null, [], { p1: noReset, c1: comb }).roles.rst_n, undefined);
  // agents that all name a `block:` do not change what a new agent gets
  const blockAgent = { name: "k", block: "p1", ports: { inputs: [{ name: "x" }] } };
  assert.equal(overlayOf({ ...shell, agents: [blockAgent] }, def, null, [], { p1: waits, c1: comb }).roles.rst_n, "reset");
  // review: a `dut.reset` written on the composition changes nothing (asked of quick-uvm 1.13.0)
  assert.equal(overlayOf({ ...shell, dut: { ...shell.dut, reset: "por_n" } }, def, null, [], { p1: waits, c1: comb }).roles.rst_n, "reset");
  // a hand-written agent port keeps its claim (checkConfig judges it)
  const claimed = overlayOf({ ...shell, agents: [{ name: "h", ports: { inputs: [{ name: "rst_n" }] } }] }, def, null, [], { p1: waits, c1: comb });
  assert.equal(claimed.roles.rst_n, undefined);
  // a waived pin stays waived
  assert.equal(overlayOf({ ...shell, dut: { ...shell.dut, unverified_ports: ["rst_n"] } }, def, null).roles.rst_n, "ignored");
  // no `rst_n` pin on the top: no role
  assert.deepEqual(overlayOf(shell, DEF_NO_RST, null).roles, { clk: "clock" });
  // not a composition (one block is none yet): unchanged; on one, `dut.reset` has its own role
  assert.deepEqual(overlayOf({ ...shell, subenvs: [] }, def, null).roles, { clk: "clock" });
  assert.deepEqual(overlayOf({ dut: { name: "sys", clock: "clk", reset: "" } }, def, null).roles, { clk: "clock" });
  assert.deepEqual(overlayOf({ ...shell, dut: { name: "sys", clock: "clk", reset: "arst_ni" } }, def, null, [], { p1: noReset, c1: comb }).roles, { clk: "clock", arst_ni: "reset" });
});

test("a clock the file does not name is the DUT's `clk`; a list names its own ports", () => {
  const said = (cfg) => overlayOf({ agents: [], ...cfg }, DEF, null);
  assert.equal(said({ dut: { name: "buf" } }).roles.clk, "clock");
  assert.ok(!said({ dut: { name: "buf" } }).coverage.unmapped.includes("clk"));
  assert.equal(said({ dut: { name: "buf", combinational: true } }).roles.clk, undefined, "no clock is connected there");
  assert.equal(said({ dut: { name: "buf", clock: "scan_en" }, clock: [{ name: "scan_en" }, { name: "in_valid" }] }).roles.in_valid, "clock");
  // a port the DUT does not have gets no role, and an agent's stays its own
  assert.deepEqual(overlayOf({ dut: { name: "buf" } }, { ...DEF, ports: [] }, null).roles, {});
  assert.equal(said({ dut: { name: "buf" }, agents: [{ name: "a", ports: { inputs: [{ name: "clk" }] } }] }).roles.clk, undefined);
});

console.log(`\ntest-overlay: ${passed} tests passed.`);
