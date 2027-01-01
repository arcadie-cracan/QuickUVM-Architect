// Node tests for the quick-uvm status decorations (src/status.ts):
//   npm run test:status
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-status-"));
const outFile = join(outDir, "status.mjs");
await esbuild.build({
  entryPoints: ["src/status.ts"],
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { decosFromFindings, statusIdsRtl, statusIdsTb, statusIdsTree } = await import(
  pathToFileURL(outFile)
);

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

const F = (kind, severity, params) => ({ kind, severity, params, span: null });

test("decosFromFindings: each kind finds its semantic target", () => {
  const decos = decosFromFindings([
    F("dut-missing", "warning", { module: "ghost" }),
    F("port-claimed", "error", { port: "clk", agent: "cmd" }),
    F("port-orphan", "warning", { port: "gone", dut: "chan", agent: "cmd" }),
    F("width-mismatch", "warning", {
      port: "din", declared: 8, expected: 16, agent: "cmd",
    }),
    F("ignored-and-mapped", "warning", { port: "x", agent: "rsp" }),
  ]);
  const scopes = decos.map((d) => d.scope);
  // dut-missing -> env; port-claimed -> port+agent; port-orphan ->
  // ONLY agent (the pin no longer exists); width-mismatch -> port+agent;
  // ignored-and-mapped -> port (the "hybrid" kind no longer exists: 1.0
  // accepts boundary agents at a composition)
  assert.deepEqual(scopes, [
    "env", "port", "agent", "agent", "port", "agent", "port",
  ]);
  assert.ok(decos[2].message.includes("clk"));
  assert.ok(decos[3].message.includes("gone"));
  assert.ok(decos[4].message.includes("width 8"));
});

test("statusIdsRtl: the DUT's view -> boundary flag; the DUT instances -> pins", () => {
  const decos = decosFromFindings([
    F("width-mismatch", "warning", {
      port: "din", declared: 8, expected: 16, agent: "cmd",
    }),
  ]);
  // the view ITSELF is the DUT (its symbol or schematic)
  const own = statusIdsRtl(decos, { viewModule: "chan", dut: "chan", nodes: [] });
  assert.deepEqual([...own.keys()], ["<port>.din"]);
  assert.equal(own.get("<port>.din").severity, "warning");
  // parent view with DUT instances (including a fold)
  const parent = statusIdsRtl(decos, {
    viewModule: "soc_top",
    dut: "chan",
    nodes: [
      { id: "u_add", module: "adder" },
      { id: "g_ch[0..2].u_ch", module: "chan" },
    ],
  });
  assert.deepEqual([...parent.keys()], ["g_ch[0..2].u_ch.din"]);
});

test("statusIdsRtl: without a DUT or an unrelated view -> nothing", () => {
  const decos = decosFromFindings([
    F("port-claimed", "error", { port: "clk", agent: "cmd" }),
  ]);
  assert.equal(statusIdsRtl(decos, { viewModule: "x", dut: null, nodes: [] }).size, 0);
  assert.equal(
    statusIdsRtl(decos, { viewModule: "adder", dut: "chan", nodes: [] }).size,
    0
  );
});

test("statusIdsTb: agent present -> its block; env -> the env node", () => {
  const decos = decosFromFindings([
    // fabricated env-scoped ERROR (the former role of the "hybrid"): the test checks
    // the severity PRECEDENCE at aggregation, not the realism of the finding
    F("dut-missing", "error", { module: "ghost" }),
    F("width-mismatch", "warning", {
      port: "din", declared: 8, expected: 16, agent: "cmd",
    }),
  ]);
  // the env level: agents visible, env not
  const envLevel = statusIdsTb(decos, new Set(["agent:cmd", "agent:rsp"]));
  assert.deepEqual([...envLevel.keys()], ["agent:cmd"]);
  // the root level: env visible, agents not -> bubble-up with the agent prefix
  const root = statusIdsTb(decos, new Set(["dut", "env"]));
  assert.deepEqual([...root.keys()], ["env"]);
  const env = root.get("env");
  assert.equal(env.severity, "error"); // the env error beats width (warning)
  assert.equal(env.messages.length, 2);
  assert.ok(env.messages.some((m) => m.startsWith("cmd: ")));
});

test("statusIdsTb: aggregation — two problems on the same agent, one badge", () => {
  const decos = decosFromFindings([
    F("width-mismatch", "warning", {
      port: "din", declared: 8, expected: 16, agent: "cmd",
    }),
    F("port-claimed", "error", { port: "clk", agent: "cmd" }),
  ]);
  const m = statusIdsTb(decos, new Set(["agent:cmd"]));
  assert.equal(m.size, 1);
  const a = m.get("agent:cmd");
  assert.equal(a.severity, "error");
  assert.equal(a.messages.length, 2);
});

test("statusIdsTb: the ports do not decorate the TB; empty decos -> nothing", () => {
  const decos = decosFromFindings([
    F("ignored-and-mapped", "warning", { port: "x", agent: "rsp" }),
  ]);
  // the only target is port -> nothing in TB (the agent is NOT targeted by ignored)
  assert.equal(statusIdsTb(decos, new Set(["agent:rsp", "env"])).size, 0);
  assert.equal(statusIdsTb([], new Set(["env"])).size, 0);
});

// --- docs/08 R3: the new scopes, the repairs, the tree mapping ---------------
test("R3: the unknown-agent findings target the scoreboard/coverage box with a repair", () => {
  const decos = decosFromFindings([
    F("sb-unknown-agent", "error", { sb: "sbd", field: "monitor", agent: "ghost", named: 1, node: "sbd" }),
    F("cov-unknown-agent", "error", { agent: "nobody" }),
  ]);
  const sb = decos.find((d) => d.scope === "scoreboard");
  assert.equal(sb.name, "sbd");
  assert.equal(sb.severity, "error");
  assert.match(sb.message, /monitor names agent "ghost"/);
  assert.deepEqual(sb.fixes.map((f) => [f.action, f.args]), [
    ["deleteComponent", { kind: "scoreboard", name: "sbd" }],
  ]);
  const cov = decos.find((d) => d.scope === "coverage");
  assert.equal(cov.agent, "nobody");
  assert.deepEqual(cov.fixes[0], {
    label: 'Delete coverage for "nobody"',
    action: "deleteComponent",
    args: { kind: "coverage", name: "nobody" },
  });
});

test("latency-needs-monitor: on the scoreboard's box, keyed by its drawn id; the repair is by name", () => {
  const F1 = (named) => decosFromFindings([F("latency-needs-monitor", "error", { sb: "s", node: "s", named })]);
  assert.deepEqual(F1(1).map((d) => [d.scope, d.name, d.key, d.severity]), [["scoreboard", "s", "s", "error"]]);
  assert.match(F1(1)[0].message, /max_latency needs a monitor/);
  assert.deepEqual(F1(1)[0].fixes.map((x) => [x.action, x.args]), [["editScoreboard", { name: "s", field: "max_latency", value: "" }]]);
  assert.deepEqual(F1(0)[0].fixes, [], "unnamed, or a name two entries have: no by-name repair");
  assert.ok(statusIdsTb(F1(1), new Set(["sb:s"])).has("sb:s"));
});

test("items-unread, dut-clock-unlisted, a reset only passive agents declare (quick-uvm 1.9.0)", () => {
  const items = decosFromFindings([F("items-unread", "error", { test: "t", by: "vseq" })]);
  assert.deepEqual(items.map((d) => [d.scope, d.severity]), [["env", "error"]]);
  assert.match(items[0].message, /its virtual sequence runs library sequences only/);
  assert.deepEqual(items[0].fixes.map((x) => [x.action, x.args]), [["editTest", { name: "t", field: "num_items", value: "" }]]);
  const block = decosFromFindings([F("items-unread", "warning", { test: "t", by: "sequence", composed: 1 })]);
  assert.match(block[0].message, /refuses this block as a bench of its own/);
  assert.deepEqual(block[0].fixes, [], "the count may be the one the parent's bench sends");
  const clk = decosFromFindings([F("dut-clock-unlisted", "error", { port: "clk_i", listed: "a, b" })]);
  assert.deepEqual(clk.map((d) => [d.scope, d.fixes.length]), [["port", 0], ["env", 0]]);
  const noPort = (p) => decosFromFindings([F("clock-no-port", "error", { port: "sysclk", dut: "d", ...p })]);
  assert.deepEqual(noPort({ repair: "clk" }).map((d) => [d.scope, d.fixes.map((x) => [x.action, x.args])]), [["env", [["editClock", { op: "port", value: "clk" }]]]]);
  assert.deepEqual(noPort({ list: 1 }).map((d) => d.fixes.length), [0]);
  assert.match(noPort({ list: 1 })[0].message, /rename the domain, or remove it/);
  const rst = decosFromFindings([F("reset-undriven", "error", { port: "rst_n", agent: "cmd", repair: "none", why: "passive" })]);
  assert.deepEqual(rst.map((d) => [d.scope, d.fixes.length]), [["port", 0], ["env", 0]]);
  assert.match(rst[0].message, /every agent is passive/);
});

test("sequence-unusable: a nested sequence's count is dropped by its editor's gesture", () => {
  const [d] = decosFromFindings([F("sequence-unusable", "error", { what: "sequence", owner: "n", agent: "a", sequence: "n", why: "nested-count" })]);
  assert.match(d.message, /set it on its steps/);
  assert.deepEqual(d.fixes.map((x) => [x.action, x.args]), [["editSequence", { op: "set", agent: "a", name: "n", field: "count", value: "" }]]);
});

test("port-refused: on the pin and the agent's box; the key's removal, where the port editor has it", () => {
  const at = (key) => decosFromFindings([F("port-refused", "error", { agent: "a", port: "x", key, side: "inputs" })]);
  assert.deepEqual(at("pullup").map((d) => d.scope), ["port", "agent"]);
  assert.deepEqual(at("pullup")[0].fixes.map((x) => [x.action, x.args]), [["editAgentPort", { agent: "a", port: "x", field: "pullup", value: "" }]]);
  assert.match(at("constraint")[0].message, /constrain x_o or x_oe/);
  assert.deepEqual(at("not-random")[0].fixes[0].args.field, "constraint");
  for (const key of ["name", "struct"]) {
    assert.deepEqual(at(key)[0].fixes, [], key);
  }
});

test("reset-undriven: the reset PIN and the Env box, both with the editReset repair", () => {
  const decos = decosFromFindings([F("reset-undriven", "error", { port: "rst_n", repair: "external" })]);
  assert.deepEqual(decos.map((d) => d.scope), ["port", "env"]);
  assert.equal(decos[0].port, "rst_n");
  for (const d of decos) {
    assert.equal(d.severity, "error");
    assert.match(d.message, /rst_n.*driven by nobody/);
    // the SAME gesture as the inspector's "Driven by: the testbench top" row
    assert.deepEqual(d.fixes.map((f) => [f.action, f.args]), [
      ["editReset", { op: "set", name: "rst_n", field: "external", value: "true" }],
    ]);
  }
  // RTL: the badge lands on the DUT's reset pin (symbol view and parent schematic)
  const rtl = statusIdsRtl(decos, {
    viewModule: "buf", dut: "buf", nodes: [{ id: "u_buf", module: "buf" }],
  });
  assert.equal(rtl.get("<port>.rst_n").severity, "error");
  assert.equal(rtl.get("u_buf.rst_n").severity, "error");
  // (review) ... and the pin's badge OFFERS the repair: the RTL view is where
  // "Set as DUT" leaves the user (the port decos used to drop their fixes there)
  assert.equal(rtl.get("<port>.rst_n").fixes[0].action, "editReset");
  assert.equal(rtl.get("u_buf.rst_n").fixes.length, 1);
  // TB root: on Env, with the repair one click away; the tree mirrors it
  const tb = statusIdsTb(decos, new Set(["dut", "env"]));
  assert.equal(tb.get("env").fixes[0].action, "editReset");
  assert.equal(statusIdsTree(decos).get("env").fixes.length, 1);
});

test("reset-undriven (review): `repair: clear` offers dut.reset: '' — never external", () => {
  for (const why of ["no-port", "reset-port"]) {
    const decos = decosFromFindings([
      F("reset-undriven", "error", { port: "rst_n", repair: "clear", why }),
    ]);
    for (const d of decos) {
      assert.deepEqual(d.fixes.map((f) => [f.action, f.args]), [["editReset", { op: "clear" }]]);
      assert.match(d.fixes[0].label, /no reset port/);
    }
    assert.match(decos[0].message, why === "no-port" ? /not a port of the DUT/ : /reset_port/);
  }
});

test("R3: the width repair rides on both the pin and the agent; ignored gets un-ignore", () => {
  const decos = decosFromFindings([
    F("width-mismatch", "warning", { port: "din", declared: 8, expected: 16, agent: "cmd" }),
    F("ignored-and-mapped", "error", { port: "x", agent: "cmd" }),
  ]);
  const fix = { action: "editAgentPort", args: { agent: "cmd", port: "din", field: "width", value: "16" } };
  for (const d of decos.filter((d) => /din/.test(d.message))) {
    assert.equal(d.fixes.length, 1);
    assert.equal(d.fixes[0].action, fix.action);
    assert.deepEqual(d.fixes[0].args, fix.args);
  }
  const ign = decos.find((d) => d.scope === "port" && d.port === "x");
  assert.deepEqual(ign.fixes[0].args, { pins: ["x"] });
  assert.equal(ign.fixes[0].action, "unignorePort");
});

test("R3: statusIdsTb lands on sb:/cov: when present, bubbles onto Env otherwise, keeps fixes", () => {
  const decos = decosFromFindings([
    F("sb-unknown-agent", "error", { sb: "sbd", field: "source", agent: "ghost", named: 1, node: "sbd" }),
    F("cov-unknown-agent", "error", { agent: "nobody" }),
    F("width-mismatch", "warning", { port: "din", declared: 8, expected: 16, agent: "cmd" }),
  ]);
  const env = statusIdsTb(decos, new Set(["sb:sbd", "cov:nobody", "agent:cmd", "env"]));
  assert.equal(env.get("sb:sbd").severity, "error");
  assert.equal(env.get("sb:sbd").fixes.length, 1);
  assert.equal(env.get("cov:nobody").fixes[0].args.name, "nobody");
  assert.equal(env.get("agent:cmd").fixes[0].action, "editAgentPort");
  assert.ok(!env.has("env"), "nothing bubbles while the boxes are on screen");
  const root = statusIdsTb(decos, new Set(["env"]));
  assert.equal(root.size, 1);
  assert.deepEqual(
    root.get("env").messages.map((m) => m.split(":")[0]),
    ["sbd", "nobody_cov", "cmd"],
    "bubbled onto Env, prefixed with the owner"
  );
  assert.equal(root.get("env").severity, "error");
  assert.equal(root.get("env").fixes.length, 3, "the repairs bubble with the messages");
});

test("R3: statusIdsTree decorates the rows AND Env; ports have no row", () => {
  const decos = decosFromFindings([
    F("sb-unknown-agent", "error", { sb: "sbd", field: "source", agent: "ghost", named: 1, node: "sbd" }),
    F("ignored-and-mapped", "error", { port: "x", agent: "cmd" }),
    F("port-orphan", "warning", { port: "gone", dut: "chan", agent: "cmd" }),
  ]);
  const tree = statusIdsTree(decos);
  assert.deepEqual([...tree.keys()].sort(), ["agent:cmd", "env", "sb:sbd"]);
  assert.equal(tree.get("agent:cmd").severity, "warning");
  assert.equal(tree.get("env").severity, "error", "the error child wins on Env");
  assert.equal(tree.get("env").messages.length, 2);
});

test("R3 (review): no delete repair on an unnamed scoreboard; the `#n` key lands on the right box", () => {
  const decos = decosFromFindings([
    F("sb-unknown-agent", "error", { sb: "sbd", field: "source", agent: "ghost", named: 0, node: "sbd#2" }),
    F("sb-unknown-agent", "error", { sb: "sbd", field: "monitor", agent: "ghost", named: 0 }),
  ]);
  assert.deepEqual(decos.map((d) => d.fixes.length), [0, 0], "a by-name delete would hit nothing or the WRONG entry");
  const m = statusIdsTb(decos, new Set(["sb:sbd", "sb:sbd#2", "env"]));
  assert.ok(m.has("sb:sbd#2"), "the badge sits on the second box, like its broken stub");
  assert.ok(!m.has("sb:sbd"), "the valid first box is untouched");
  assert.ok(m.has("env"), "the undrawn entry bubbles onto Env");
  assert.equal(statusIdsTree(decos).has("sb:sbd#2"), true);
});

test("R3 (review, D19): the message override feeds the tree with localized text", () => {
  const decos = decosFromFindings(
    [F("width-mismatch", "warning", { port: "din", declared: 8, expected: 16, agent: "cmd" })],
    (f) => `LOCALIZED ${f.kind}`
  );
  assert.ok(decos.every((d) => d.message === "LOCALIZED width-mismatch"));
  assert.equal(decos[0].fixes.length, 1, "the repairs are untouched by the override");
});

// --- decision D28: a sequence QuickUVM would refuse, on the agent's box
test("sequence-unusable: on the agent's box, a test's selector with its repair; an unknown agent on the Env", () => {
  const decos = decosFromFindings([
    F("sequence-unusable", "error", { what: "test", owner: "t1", agent: "cmd", sequence: "one", why: "passive" }),
    F("sequence-unusable", "error", { what: "vseq", owner: "v", agent: "ghost", sequence: "s", why: "unknown-agent" }),
    F("sequence-unusable", "error", { what: "sequence", owner: "walk", agent: "cmd", sequence: "walk", why: "field", detail: "mode" }),
  ]);
  assert.deepEqual(decos.map((d) => [d.scope, d.agent]), [["agent", "cmd"], ["env", undefined], ["agent", "cmd"]]);
  assert.match(decos[0].message, /test "t1" runs sequence "one" of agent "cmd": a passive agent builds no sequencer/);
  assert.deepEqual(decos[0].fixes, [
    { label: 'Run the default sequence in "t1"', action: "editTest", args: { name: "t1", field: "sequence", value: "" } },
  ]);
  assert.deepEqual(decos[1].fixes, [], "a step has no one-click repair");
  // a count on a nested sequence: only the count is wrong, only the count goes
  const nested = decosFromFindings([
    F("sequence-unusable", "error", { what: "test", owner: "t2", agent: "cmd", sequence: "box", why: "count-on-nested" }),
  ]);
  assert.deepEqual(nested[0].fixes.map((f) => f.args), [{ name: "t2", field: "sequence.count", value: "" }]);
  assert.match(decos[2].message, /sequence "walk": it steps "mode"/);
  assert.ok(statusIdsTb(decos, new Set(["agent:cmd", "env"])).has("agent:cmd"));
});

// --- two enumerations that share a value name (QuickUVM#130): the pin, both boxes
test("enum-clash: on the later port's pin and on both agents' boxes, no one-click repair", () => {
  const decos = decosFromFindings([
    F("enum-clash", "error", { agent: "b", port: "b_op", otherAgent: "a", otherPort: "a_op", values: "IDLE, GO" }),
  ]);
  assert.deepEqual(decos.map((d) => [d.scope, d.port, d.agent]), [
    ["port", "b_op", undefined], ["agent", undefined, "b"], ["agent", undefined, "a"],
  ]);
  assert.match(decos[0].message, /the enum of port "b_op" declares IDLE, GO, and so does the enum of port "a_op" of agent "a"/);
  assert.ok(decos.every((d) => d.severity === "error" && d.fixes.length === 0));
  // a block a parent composes: a warning, and the message says where it compiles
  const composed = decosFromFindings([
    F("enum-clash", "warning", { agent: "b", port: "b_op", otherAgent: "a", otherPort: "a_op", values: "IDLE", composed: 1 }),
  ]);
  assert.ok(composed.every((d) => d.severity === "warning"));
  assert.match(composed[0].message, /composed into its parent bench each agent has its own package and this compiles/);
  assert.match(composed[0].message, /as a bench of its own, quick-uvm refuses this configuration/);
  assert.match(decos[0].message, /quick-uvm refuses the configuration$/);
  // two ports of ONE agent: one box, and the message does not repeat the agent
  const same = decosFromFindings([
    F("enum-clash", "error", { agent: "a", port: "mode", otherAgent: "a", otherPort: "op", values: "IDLE" }),
  ]);
  assert.deepEqual(same.map((d) => [d.scope, d.agent]), [["port", undefined], ["agent", "a"]]);
  assert.doesNotMatch(same[0].message, /of agent/);
  assert.ok(statusIdsTb(decos, new Set(["agent:a", "agent:b", "env"])).has("agent:a"));
});

test("agent-name-shared: on both agents' boxes, one repair however many names are shared", () => {
  const decos = decosFromFindings([
    F("agent-name-shared", "error", { agent: "b", field: "interface", name: "bus_if", otherAgent: "a", repair: "b" }),
    F("agent-name-shared", "error", { agent: "b", field: "sequence_item", name: "bus_item", otherAgent: "a", repair: "b" }),
  ]);
  assert.deepEqual(decos.map((d) => [d.scope, d.agent]), [["agent", "b"], ["agent", "a"], ["agent", "b"], ["agent", "a"]]);
  assert.match(decos[0].message, /agents "a" and "b" both name the interface "bus_if"/);
  assert.match(decos[2].message, /both name the sequence item "bus_item"/);
  const fix = { label: 'Give "b" an interface and a sequence item of its own', action: "giveAgentOwnNames", args: { agent: "b" } };
  assert.deepEqual(decos[0].fixes, [fix]);
  // two findings, two messages, ONE fix on each box
  const env = statusIdsTb(decos, new Set(["agent:a", "agent:b"]));
  for (const id of ["agent:a", "agent:b"]) {
    assert.equal(env.get(id).severity, "error");
    assert.equal(env.get(id).messages.length, 2);
    assert.deepEqual(env.get(id).fixes, [fix]);
  }
  // at the root the agents are not drawn: Env carries it
  assert.ok(statusIdsTb(decos, new Set(["dut", "env"])).has("env"));
});

test("agent-name-shared: the fix names the agent it renames; no fix where neither can be; letter case", () => {
  // the EARLIER agent is the one that can be renamed: the label and the argument say so, on both boxes
  const earlier = decosFromFindings([
    F("agent-name-shared", "error", { agent: "a", field: "interface", name: "a_if", otherAgent: "b", repair: "b" }),
  ]);
  assert.deepEqual(earlier.map((d) => d.fixes), Array(2).fill([
    { label: 'Give "b" an interface and a sequence item of its own', action: "giveAgentOwnNames", args: { agent: "b" } },
  ]));
  // blocked: no fix, and the text says why there is none
  const blocked = decosFromFindings([
    F("agent-name-shared", "error", { agent: "b", field: "interface", name: "bus_if", otherAgent: "a", blocked: 1 }),
  ]);
  assert.deepEqual(blocked.map((d) => d.fixes), [[], []]);
  assert.match(blocked[0].message, /name them apart in the YAML \(the names a new agent would get are taken too\)/);
  // names that differ by letter case: both spellings, refused on every platform; the repair still offered
  const cased = decosFromFindings([
    F("agent-name-shared", "error", { agent: "b", field: "interface", name: "bus_if", otherAgent: "a", otherName: "Bus_if", caseOnly: 1, repair: "b" }),
  ]);
  assert.match(cased[0].message, /name the interface "Bus_if" and "bus_if", which differ only by letter case .*refuses the configuration on every platform/);
  assert.equal(cased[0].severity, "error");
  assert.equal(cased[0].fixes.length, 1);
  // the agents' own names: no repair (a rename is the user's)
  const names = decosFromFindings([
    F("agent-name-shared", "error", { agent: "A", field: "name", name: "A", otherAgent: "a", otherName: "a", caseOnly: 1, blocked: 1 }),
  ]);
  assert.match(names[0].message, /agents "a" and "A" have names that differ only by letter case/);
  assert.deepEqual(names.map((d) => [d.agent, d.fixes.length]), [["A", 0], ["a", 0]]);
});

test("composition-refused: on the Env box, the generator's reason in words, no repair", () => {
  const decos = decosFromFindings([
    F("composition-refused", "error", { what: "idle", names: "t1, t2" }),
    F("composition-refused", "error", { what: "vseq-name", names: "vseq" }),
    F("composition-refused", "error", { what: "clock-unit", names: "ns, ps" }),
  ]);
  assert.deepEqual(decos.map((d) => [d.scope, d.severity, d.fixes.length]), [
    ["env", "error", 0],
    ["env", "error", 0],
    ["env", "error", 0],
  ]);
  assert.match(decos[0].message, /t1, t2 would have nothing to start/);
  assert.match(decos[1].message, /the virtual sequence "vseq" is named like another generated file/);
  assert.match(decos[2].message, /the top's clock is in ns and its clocked blocks' in ps — give the top its clock in ps/);
});

test("probes and a composition: on the block's box and on the block's own Env, no repair", () => {
  const decos = decosFromFindings([
    F("composition-refused", "error", { what: "block-probes", block: "u_p", names: "st" }),
    F("probes-composed", "warning", { probes: "st" }),
  ]);
  assert.deepEqual(decos.map((d) => [d.scope, d.severity, d.fixes.length]), [["subenv", "error", 0], ["env", "warning", 0]]);
  assert.match(decos[0].message, /block "u_p" has probes \(st\)/);
  assert.match(decos[1].message, /another bench composes it.*own bench is not affected/);
});

test("replicas-packaged: on the agent's box, packaged or composed, no repair", () => {
  const decos = decosFromFindings([
    F("replicas-packaged", "error", { agent: "cmd", where: "packaged" }),
    F("replicas-packaged", "error", { agent: "ch", where: "composed" }),
  ]);
  assert.deepEqual(decos.map((d) => [d.scope, d.agent, d.severity, d.fixes.length]), [
    ["agent", "cmd", "error", 0],
    ["agent", "ch", "error", 0],
  ]);
  assert.match(decos[0].message, /packaged bench.*switch the layout to flat/);
  assert.match(decos[1].message, /a block another bench composes/);
});

test("analysis-not-mapping: on the Env box, no repair, names what the value is", () => {
  const decos = decosFromFindings([
    F("analysis-not-mapping", "error", { what: "empty-string" }),
    F("analysis-not-mapping", "error", { what: "list" }),
  ]);
  assert.deepEqual(decos.map((d) => [d.scope, d.severity, d.fixes.length]), [
    ["env", "error", 0],
    ["env", "error", 0],
  ]);
  assert.match(decos[0].message, /analysis: is an empty string \(""\), not a mapping — quick-uvm refuses/);
  assert.match(decos[1].message, /analysis: is a list,/);
});

test("replicas-refused and reset-port-refused: on the agent's box, no repair, the reason said", () => {
  const decos = decosFromFindings([
    F("replicas-refused", "error", { agent: "a", why: "not-sole" }),
    F("reset-port-refused", "error", { agent: "rsp", why: "external" }),
  ]);
  assert.deepEqual(decos.map((d) => [d.scope, d.agent, d.severity, d.fixes.length]), [
    ["agent", "a", "error", 0],
    ["agent", "rsp", "error", 0],
  ]);
  assert.match(decos[0].message, /agent "a" is replicated: a replicated agent must be the bench's only agent — quick-uvm refuses/);
  assert.match(decos[1].message, /agent "rsp": it drives the reset through reset_port, and reset: \{external: true\} says the testbench top drives it/);
});

test("a finding about a test marks the test too, where it is drawn (D37)", () => {
  const decos = decosFromFindings([
    F("items-unread", "error", { test: "smoke", by: "sequence" }),
    F("sequence-unusable", "error", { what: "test", owner: "long", agent: "a", sequence: "s", why: "passive" }),
  ]);
  const at = (ids) => [...statusIdsTb(decos, new Set(ids)).keys()].sort();
  assert.deepEqual(at(["env", "dut", "test:smoke"]), ["env", "test:smoke"]);
  assert.deepEqual(at(["env", "test:long"]), ["env", "test:long"]);
  assert.deepEqual([...statusIdsTree(decos).keys()].sort(), ["agent:a", "env", "test:long", "test:smoke"]);
  // one finding, several tests: the Env has its message once
  const idle = decosFromFindings([F("composition-refused", "error", { what: "idle", names: "t1, t2" })]);
  const tree = statusIdsTree(idle);
  assert.deepEqual([...tree.keys()].sort(), ["env", "test:t1", "test:t2"]);
  assert.equal(tree.get("env").messages.length, 1);
});

test("the walk of Dec 2026: each finding has a box and a text, and a composed block's is its own", () => {
  const params = {
    "coverpoint-refused": { agent: "a", field: "x", why: "needs-bins", bits: 8 },
    "waived-bench-net": { port: "clk", net: "clock" },
    "port-direction": { port: "o", agent: "a", side: "inputs", dir: "out" },
    "bus-agent": { agent: "a", why: "responder" },
    "passive-responder": { agent: "a" },
    "clock-source": { clock: "sck", why: "reset", reset: "rst_n" },
    "enum-refused": { agent: "a", port: "f", why: "twice", label: "Q", value: 1, bits: 2, other: "P" },
    "scoreboard-port": { sb: "s", node: "s", field: "window", port: "rdy", agent: "a" },
    "constraint-suspect": { agent: "a", port: "x", why: "name", what: "flavour" },
  };
  const scopes = {};
  for (const [kind, p] of Object.entries(params)) {
    const decos = decosFromFindings([F(kind, "error", p)]);
    scopes[kind] = decos.map((d) => d.scope).join("+");
    decos.forEach((d) => assert.doesNotMatch(d.message, /undefined|NaN/, d.message));
  }
  assert.deepEqual(scopes, {
    "coverpoint-refused": "coverage",
    "waived-bench-net": "port+env",
    "port-direction": "port+agent",
    "bus-agent": "agent",
    "passive-responder": "agent",
    "clock-source": "env",
    "enum-refused": "port+agent",
    "scoreboard-port": "scoreboard",
    "constraint-suspect": "port+agent",
  });
  assert.equal(decosFromFindings([F("bus-agent", "error", { agent: "z", why: "unknown" })])[0].scope, "env");
  const [d] = decosFromFindings([F("composition-refused", "error", { what: "block-no-agent", block: "u", names: "u.yaml" })]);
  assert.match(d.message, /block "u" has no agent yet.*open u\.yaml/);
  assert.deepEqual([...statusIdsTb([d], new Set(["env", "sub:u"])).keys()], ["sub:u"]);
  assert.match(statusIdsTb([d], new Set(["env"])).get("env").messages[0], /^u: /);
  assert.deepEqual([...statusIdsTree([d]).keys()].sort(), ["env", "sub:u"]);
  // this one had the clock unit's text
  const [port] = decosFromFindings([F("composition-refused", "error", { what: "reset-port", names: "ap", port: "rst_n", block: "" })]);
  assert.match(port.message, /boundary agent "ap" has a port named "rst_n"/);
});

test("an agent's `block:` is said on the agent, with the repair the panel's row makes", () => {
  const say = (params) => decosFromFindings([F("agent-block-refused", "error", { agent: "h", block: "u", ...params })]);
  const [comb] = say({ why: "combinational", repair: "clear" });
  assert.deepEqual([comb.scope, comb.agent, comb.fixes[0].action], ["agent", "h", "editAgent"]);
  assert.match(comb.message, /agent "h" cannot run on block "u" \(`block:`\): it is combinational/);
  assert.deepEqual(comb.fixes[0].args, { name: "h", field: "block", value: "" });
  assert.deepEqual(say({ why: "domains", repair: "domains" })[0].fixes[0].args, { name: "h", field: "block", value: "u" });
  for (const p of [{ why: "unknown" }, { why: "nested" }, { why: "own-reset", port: "rst_n" }, { why: "late", pct: 95, period: 10, unit: "ns" }, { why: "vip-late", skew: 2, period: 2, unit: "ns" }]) {
    const [d] = say(p);
    assert.deepEqual(d.fixes, []);
    assert.doesNotMatch(d.message, /undefined|NaN/, d.message);
  }
});

test("review: the clock and reset findings say what happens, and where", () => {
  const say = (kind, params) => decosFromFindings([F(kind, "error", params)]);
  const scopes = (ds) => ds.map((d) => d.scope).join("+");
  const beside = say("reset-undriven", { port: "rst_n", agent: "rsp", repair: "none", why: "beside" });
  assert.equal(scopes(beside), "port+agent+env");
  assert.match(beside[0].message, /passive, the agent drives nothing/);
  assert.deepEqual(beside[0].fixes, []);
  assert.match(say("reset-undriven", { port: "rst_n", agent: "rsp", repair: "none", why: "output" })[0].message, /under `outputs`: nobody drives it/);
  const held = say("port-refused", { agent: "a", port: "rst_n", key: "reset-held", by: "randomize", side: "inputs" });
  assert.match(held[0].message, /never leaves reset/);
  assert.deepEqual(held[0].fixes[0].args, { agent: "a", port: "rst_n", field: "randomize", value: "" });
  assert.deepEqual(say("port-refused", { agent: "a", port: "rst_n", key: "reset-held", by: "rand_mode", side: "inputs" })[0].fixes, []);
  const clk = say("port-refused", { agent: "a", port: "ck", key: "dut-clock", side: "inputs" });
  assert.match(clk[0].message, /connect twice/);
  assert.deepEqual(clk[0].fixes, []);
  const block = decosFromFindings([F("composition-refused", "error", { what: "block-reset", block: "v", names: "v_a", port: "rst_n" })]);
  assert.deepEqual(block.map((d) => [d.scope, d.name]), [["subenv", "v"]]);
  assert.match(block[0].message, /DUT of block "v" is never reset: its reset "rst_n" is a port of agent "v_a", which is passive/);
  const typed = say("type-width", { agent: "a", port: "x", type: "logic", bits: 1, width: 8 });
  assert.deepEqual(typed.map((d) => d.scope), ["port", "agent"]);
  assert.match(typed[0].message, /its type `logic` is 1 bit\(s\) and its width is 8/);
  const half = say("clock-period", { clock: "clk", unit: "ns", finer: "ps" });
  assert.equal(scopes(half), "env");
  assert.match(half[0].message, /hang at time 0 — write the same clock as 1000 ps/);
});

test("1.13.0: a taken name is on the element that has it", () => {
  const say = (params, kind = "name-taken") => decosFromFindings([F(kind, "error", params)]);
  const at = (ds) => ds.map((d) => [d.scope, d.port ?? d.agent ?? d.key ?? "", ...(d.tests ?? [])].join(":"));
  assert.deepEqual(at(say({ owner: "port", name: "create", why: "item", agent: "a" })), ["port:create", "agent:a"]);
  assert.deepEqual(at(say({ owner: "sequence", name: "start", why: "sequence", agent: "a" })), ["agent:a"]);
  assert.deepEqual(at(say({ owner: "agent", name: "env", why: "agent" })), ["agent:env"]);
  assert.deepEqual(at(say({ owner: "test", name: "run", why: "test" })), ["env::run"]);
  assert.deepEqual(at(say({ owner: "vseq", name: "status", why: "started", by: "t" })), ["env::t"]);
  assert.deepEqual(at(say({ owner: "scoreboard", name: "vsqr", why: "environment", node: "vsqr#2" })), ["scoreboard:vsqr#2"]);
  assert.match(say({ owner: "test", name: "run", why: "test" })[0].message, /"run" is a name every test has/);
  assert.deepEqual(at(say({ owner: "agent", name: "u1", why: "block" })), ["agent:u1"]);
  const sub = say({ owner: "subenv", name: "a_agnt", why: "environment", by: "a", of: "agent" });
  assert.deepEqual(sub.map((d) => [d.scope, d.name]), [["subenv", "a_agnt"]]);
  assert.match(sub[0].message, /a block cannot be named "a_agnt": .* for agent "a"/);
  const late = say({ clock: "clk", agent: "a", pct: 75, period: 2, unit: "ns", finer: "ps" }, "clock-late");
  assert.deepEqual(at(late), ["agent:a", "env:"]);
  assert.match(late[0].message, /full period of 2/);
  assert.deepEqual(at(say({ why: "vip", name: "v", agent: "v" }, "coverage-dead")), ["coverage:v"]);
  assert.deepEqual(at(say({ why: "selftest", name: "p" }, "coverage-dead")), ["env:"]);
});

console.log(`\ntest-status: ${passed} tests passed.`);
