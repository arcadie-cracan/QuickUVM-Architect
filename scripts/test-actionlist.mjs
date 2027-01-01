// Node tests for the pure model of the side bar's Actions section
// (src/webview/actionlist.ts): what can be pressed with a selection, what cannot and
// why, and what each row sends. The model and the scene are the regression design's.
//   npm run test:actionlist

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outFile = join(mkdtempSync(join(tmpdir(), "quickuvm-actionlist-")), "a.mjs");
await esbuild.build({
  stdin: {
    contents: `
      export * from "./src/webview/actionlist";
      export { buildSchematicScene, netOfPin } from "./src/webview/scene";
      export { buildTbScene } from "./src/webview/tbscene";
      export { pinIdentities } from "./src/inspector";
      export { setGeneratorVersion } from "./src/quickuvm";`,
    resolveDir: process.cwd(),
    loader: "ts",
  },
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { setGeneratorVersion, actionList, deleteTarget, renamedIds, renameTarget, subjectOf, selectedNet, buildSchematicScene, netOfPin, buildTbScene, pinIdentities } =
  await import(pathToFileURL(outFile));
const model = JSON.parse(readFileSync("examples/model.json", "utf8"));

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`  ok  ${name}`);
  passed++;
}

const overlay = (dut, roles = {}) => ({ dut, roles, agents: [], coverage: {}, orphans: [] });
const SOC = "demo_top.u_soc";
function rtl({ mode = "schematic", viewId = SOC, select = [], config = null, ov = null }) {
  const module = model.instances.find((i) => i.path === viewId)?.module;
  const scene = mode === "schematic" ? buildSchematicScene(model, viewId, new Set(), new Map()) : null;
  return {
    state: { mode, viewId, model, selection: new Set(select), overlay: ov, config },
    tbScene: null,
    scene,
    pins: mode === "symbol" && module ? pinIdentities(model.modules[module]) : [],
    netOfPin: (id) => (scene ? netOfPin(scene, id) : null),
  };
}
/** the scene of a configuration nobody can read is none, as in the two callers */
function scene(config, focus) {
  try {
    return buildTbScene(config, focus, "x", null);
  } catch {
    return null;
  }
}
function tb({ config, focus = "env", select = [], ov = overlay("soc_top") }) {
  return {
    state: { mode: "tb", viewId: "tb:x", model, selection: new Set(select), overlay: ov, config },
    tbScene: scene(config, focus),
    scene: null,
    pins: [],
    netOfPin: () => null,
  };
}
const ids = (rows) => rows.map((r) => r.id);
const find = (list, id) => [...list.available, ...list.unavailable, list.generate].find((r) => r.id === id);

test("nothing selected, no DUT: Set as DUT is the next step, the pin actions say what to select", () => {
  const l = actionList(rtl({ mode: "symbol" }));
  assert.equal(l.about, "module soc_top");
  assert.equal(l.primary, "setDut");
  assert.deepEqual(find(l, "setDut").args, { viewId: SOC });
  assert.match(find(l, "createAgentFromPins").blocked, /select the pins/);
  assert.match(find(l, "ignorePort").blocked, /set the DUT first/);
  assert.match(l.generate.blocked, /set the DUT first/);
});

test("pins selected on the symbol: the agent row counts them, comes first and is the main button", () => {
  const l = actionList(rtl({ mode: "symbol", select: ["<port>.din", "<port>.sum"], ov: overlay("soc_top") }));
  assert.equal(l.about, "2 pins of soc_top");
  assert.equal(l.available[0].id, "createAgentFromPins");
  assert.equal(l.available[0].label, "Agent from selection (2)");
  assert.equal(l.primary, "createAgentFromPins");
  assert.deepEqual(l.available[0].args, { viewId: SOC, pins: ["<port>.din", "<port>.sum"] });
  assert.deepEqual(find(l, "ignorePort").args, { pins: ["<port>.din", "<port>.sum"] });
  assert.equal(l.generate.blocked, null);
});

test("the boundary flags of a schematic are the same pins", () => {
  const l = actionList(rtl({ select: ["<port>.din"], ov: overlay("soc_top") }));
  assert.equal(l.about, "1 pin of soc_top");
  assert.deepEqual(find(l, "createAgentFromPins").args.pins, ["<port>.din"]);
});

test("one interface pin: Agent from interface, and the other row says so", () => {
  const module = model.modules.soc_top;
  const bus = pinIdentities(module).find((p) => p.iface);
  assert.ok(bus, "the fixture has an interface port");
  const l = actionList(rtl({ mode: "symbol", select: [`<port>.${bus.name}`], ov: overlay("soc_top") }));
  assert.equal(l.primary, "createAgentFromIface");
  assert.equal(find(l, "createAgentFromIface").args.port, bus.name);
  assert.match(find(l, "createAgentFromPins").blocked, /Agent from interface/);
});

test("the pins of ONE child block are that block's; pins of two blocks are nobody's", () => {
  const base = rtl({});
  const blocks = base.scene.nodes.filter((n) => n.kind === "instance" && n.instPath);
  const adder = blocks.find((n) => n.pins.some((p) => !p.iface));
  const pin = adder.pins.find((p) => !p.iface);
  const one = actionList(rtl({ select: [pin.id] }));
  const row = find(one, "createAgentFromPins");
  assert.equal(row.blocked, null);
  assert.deepEqual(row.args, { viewId: adder.instPath, pins: [`<port>.${pin.port}`] });
  const module = model.instances.find((i) => i.path === adder.instPath).module;
  assert.equal(one.about, `1 pin of ${module}`);
  // waiving is about the DUT's own pins, never a block's
  assert.ok(find(one, "ignorePort").blocked);

  const top = rtl({ viewId: "demo_top" });
  const all = [...base.scene.nodes, ...top.scene.nodes];
  assert.ok(all.length > 1);
  const two = base.scene.nodes.filter((n) => n.pins.length).slice(0, 2);
  assert.equal(two.length, 2);
  const l2 = actionList(rtl({ select: two.map((n) => n.pins[0].id) }));
  assert.ok(find(l2, "createAgentFromPins").blocked);
});

test("a block selected: subenv for it, and the DUT actions are about THAT block", () => {
  const block = rtl({}).scene.nodes.find((n) => n.kind === "instance" && n.instPath);
  const l = actionList(rtl({ select: [block.id], ov: overlay("soc_top") }));
  assert.equal(l.about, `block ${block.name}`);
  assert.equal(l.primary, "createSubenv");
  assert.deepEqual(find(l, "createSubenv").args, { nodes: [block.id] });
  assert.equal(find(l, "setDut").args.viewId, block.instPath);
  assert.equal(find(l, "newTestbench").args.viewId, block.instPath);
});

test("a net selected: a probe; without a DUT, or on a composition, the row says why not", () => {
  const net = model.views[SOC].nets.find((n) => !["clk"].includes(n.name));
  const with_ = (ov, config = null) => actionList(rtl({ select: [net.name], ov, config }));
  assert.deepEqual(find(with_(overlay("soc_top")), "createProbe").args, { net: net.name });
  assert.equal(find(with_(overlay("soc_top")), "createProbe").blocked, null);
  assert.match(find(with_(null), "createProbe").blocked, /set the DUT first/);
  const composed = { subenvs: [{ name: "a", config: "a" }, { name: "b", config: "b" }] };
  // the reason follows the generator, whose version each webview is told
  const why = (v) => { setGeneratorVersion(v); return find(with_(overlay("soc_top"), composed), "createProbe").blocked; };
  for (const v of [null, "1.13.0"]) {
    assert.match(why(v), /one that no bench composes$/, String(v));
  }
  assert.match(why("1.14.0"), /in the block's own configuration$/);
  setGeneratorVersion(null);
  assert.equal(selectedNet(rtl({ select: [net.name] })).name, net.name);
  assert.equal(selectedNet(rtl({ mode: "symbol", select: [net.name] })), undefined);
});

test("waived pins: the row takes the waiver back", () => {
  const l = actionList(
    rtl({ mode: "symbol", select: ["<port>.sum"], ov: overlay("soc_top", { sum: "ignored" }) })
  );
  assert.equal(find(l, "ignorePort"), undefined);
  assert.deepEqual(find(l, "unignorePort").args, { pins: ["<port>.sum"] });
  const vip = actionList(
    rtl({ mode: "symbol", select: ["<port>.sum"], ov: overlay("soc_top"), config: { kind: "vip" } })
  );
  assert.match(find(vip, "ignorePort").blocked, /VIP/);
});

test("composing: wiring needs blocks and the DUT's own view, the parent gesture a parent", () => {
  const composed = { subenvs: [{ name: "a", config: "a" }, { name: "b", config: "b" }] };
  assert.match(find(actionList(rtl({ ov: overlay("soc_top") })), "wireConnections").blocked, /compose the blocks/);
  assert.match(find(actionList(rtl({ ov: overlay("chan"), config: composed })), "wireConnections").blocked, /subsystem/);
  assert.equal(find(actionList(rtl({ ov: overlay("soc_top"), config: composed })), "wireConnections").blocked, null);
  assert.equal(find(actionList(rtl({})), "composeIntoParent").blocked, null);
  assert.match(find(actionList(rtl({ viewId: "demo_top" })), "composeIntoParent").blocked, /non-top/);
});

const BENCH = {
  project: { name: "demo" },
  dut: { name: "soc_top" },
  agents: [{ name: "cmd" }, { name: "rsp", active: false }],
  analysis: { coverage: [], scoreboards: [] },
};

test("the testbench: what can be added; the selected agent is the source", () => {
  const l = actionList(tb({ config: BENCH }));
  assert.equal(l.about, "environment Env");
  assert.deepEqual(ids(l.available), ["openConfiguration", "addCoverage", "addScoreboard", "addVirtualSequence", "addVipAgent"]);
  assert.deepEqual(find(l, "addScoreboard").args, {});
  const s = actionList(tb({ config: BENCH, select: ["agent:cmd"] }));
  assert.equal(s.about, "agent cmd");
  assert.equal(find(s, "addScoreboard").label, "Add scoreboard from cmd");
  assert.deepEqual(find(s, "addScoreboard").args, { source: "cmd" });
  assert.deepEqual(find(s, "addCoverage").args, { agent: "cmd" });
});

test("the testbench: no agent, only passive agents, a composition — each with its reason", () => {
  const none = actionList(tb({ config: { ...BENCH, agents: [] } }));
  assert.deepEqual(ids(none.available), ["addVipAgent"]);
  assert.match(find(none, "openConfiguration").blocked, /select an agent/, "an empty Env is not drawn");
  assert.match(find(none, "addCoverage").blocked, /create an agent first/);
  const passive = actionList(tb({ config: { ...BENCH, agents: [{ name: "rsp", active: false }] } }));
  assert.match(find(passive, "addVirtualSequence").blocked, /active/);
  assert.equal(find(passive, "addScoreboard").blocked, null);
  const composed = actionList(
    tb({ config: { ...BENCH, subenvs: [{ name: "a", config: "a" }, { name: "b", config: "b" }] } })
  );
  assert.ok(find(composed, "addCoverage").blocked);
  assert.equal(find(composed, "addVirtualSequence").blocked, null);
});

test("Open the configuration: an agent, the Env, a test — and why not elsewhere", () => {
  const row = (config, select, more) => find(actionList(tb({ config, select, ...more })), "openConfiguration");
  const says = (r) => r.blocked ?? [r.label, r.args];
  const open = "Open the configuration";
  assert.deepEqual(says(row(BENCH, ["agent:cmd"])), [open, { id: "agent:cmd", label: "cmd" }]);
  assert.deepEqual(says(row(BENCH, [], { focus: "agent:cmd" })), [open, { id: "agent:cmd", label: "cmd" }], "seen from inside");
  assert.deepEqual(says(row(BENCH, [])), [open, { id: "env", label: "Env" }], "inside the Env");
  const test = { focus: "" };
  assert.deepEqual(says(row({ ...BENCH, tests: [{ name: "slow" }] }, ["test:slow"], test)), [
    "Change the configuration in this test", { id: "test:slow", label: "slow" },
  ]);
  assert.equal(row(BENCH, ["test:test1"], test).blocked, null, "quick-uvm's default test has a file too");
  assert.match(says(row(BENCH, [], test)), /select an agent, the Env or a test/);
  assert.match(says(row(BENCH, ["agent:cmd", "agent:rsp"])), /select an agent/);
  assert.match(says(row({ ...BENCH, agents: [{ name: "io", from_vip: "../vip" }] }, ["agent:io"])), /VIP's own folder/);
  assert.match(says(row({ ...BENCH, kind: "vip" }, [])), /without an environment/);
});

// the header of Properties: the trees that show the selection may be folded away
const says = (i) => {
  const s = subjectOf(i);
  return [s.kind, s.name, s.detail, s.where];
};

test("subject: a component of the bench, with the level it is on", () => {
  const at = (id, more = {}) => {
    const i = tb({ config: BENCH, select: id ? [id] : [], ...more });
    i.state.configPath = "tb/demo.quickuvm.yaml";
    return says(i);
  };
  assert.deepEqual(at("agent:cmd"), ["Agent", "cmd", "active agent", "demo (tb) › Env"]);
  assert.deepEqual(at(null, { focus: "" }), ["Testbench", "demo", undefined, "tb/demo.quickuvm.yaml"]);
  // inside the Env or an agent the panel is about it (the tree's click selects nothing)
  assert.deepEqual(at(null), ["Environment", "Env", undefined, "demo (tb)"]);
  assert.deepEqual(at(null), at("env", { focus: "" }));
  assert.deepEqual(at(null, { focus: "agent:cmd" }), at("agent:cmd"));
  assert.deepEqual(at("u.driver", { focus: "agent:cmd" }), ["Agent component", "driver", undefined, "demo (tb) › Env › cmd"]);
  assert.equal(at("<ap>", { focus: "agent:cmd" })[0], "Boundary port");
  assert.deepEqual(at("env", { focus: "" }).slice(0, 2), ["Environment", "Env"]);
});

test("subject: a module, its pins, a block's pins, a block, a net", () => {
  assert.deepEqual(says(rtl({ mode: "symbol", ov: overlay("soc_top") })), ["Module", "soc_top", "the DUT of the testbench", SOC]);
  assert.deepEqual(says(rtl({ mode: "symbol", select: ["<port>.din"] })), ["Pin", "din", undefined, `of soc_top (${SOC})`]);
  const two = says(rtl({ mode: "symbol", select: ["<port>.din", "<port>.ch_out"] }));
  assert.deepEqual(two.slice(0, 3), ["Pins", "2 pins", "din, ch_out"]);
  const s = rtl({}).scene;
  const block = s.nodes.find((n) => n.kind === "instance");
  assert.deepEqual(says(rtl({ select: [block.id] })), ["Instance", block.name, block.sub, `in ${SOC}`]);
  assert.match(says(rtl({ select: [block.pins[0].id] }))[3], new RegExp(`^of \\w+ \\(${SOC.replace(".", "\\.")}\\.`));
  const u = rtl({ viewId: "demo_top", select: ["u_soc"] });
  assert.equal(subjectOf(u).kind, "Instance");
  assert.equal(selectedNet(u), undefined, "a block is the end of many wires: it names none of them");
  // a wire named like the port it comes from is the wire
  assert.deepEqual(says(rtl({ select: ["din"] })).slice(0, 2), ["Net", "din"]);
  assert.match(find(actionList(rtl({ select: ["din"] })), "createAgentFromPins").blocked, /select the pins/);
  assert.deepEqual(says(rtl({ viewId: null, mode: "symbol" })).slice(0, 2), ["Design", "no module open"]);
});

test("subject: several components are named one by one; the actions' line says the same object", () => {
  const i = tb({ config: BENCH, select: ["agent:cmd"] });
  i.state.selection = new Set(i.tbScene.nodes.map((n) => n.id));
  const s = subjectOf(i);
  assert.equal(s.kind, "Selection");
  assert.equal(s.name, `${i.tbScene.nodes.length} components`);
  assert.equal(actionList(i).about, s.about);
  assert.ok(i.tbScene.nodes.every((n) => s.detail.includes(n.label)));
});

test("nothing open and no configuration: where to start, and nothing to press", () => {
  const l = actionList({ ...tb({ config: BENCH, ov: null }), state: { mode: "tb", selection: new Set(), overlay: null, config: null }, tbScene: undefined });
  assert.match(l.about, /Design Hierarchy/);
  assert.deepEqual(l.available, []);
  assert.ok(l.unavailable.every((r) => r.blocked === "set the DUT first"));
});

test("the selected object's gestures and its removal: one object, never a group", () => {
  const g = (i) => { const l = actionList(i); return { moves: l.gestures.map((x) => x.id), gone: l.remove?.args ?? null }; };
  const cfg = {
    project: { name: "d" }, dut: { name: "soc_top" }, agents: [{ name: "cmd" }, { name: "rsp" }],
    analysis: { scoreboards: [{ name: "sbd", source: "cmd" }, { source: "rsp" }], coverage: ["cmd"] },
  };
  const at = (select, more = {}) => ({ ...tb({ config: cfg, select }), ...more });
  assert.deepEqual(g(at(["agent:cmd"])), { moves: ["open", "collapse", "flip-h", "flip-v"], gone: { kind: "agent", name: "cmd" } });
  assert.deepEqual(actionList(at(["agent:cmd"])).gestures[0].move, { do: "focus", drill: "agent:cmd" });
  assert.equal(actionList(at(["agent:cmd"], { isCollapsed: () => true })).gestures[1].label, "Expand (C)");
  assert.deepEqual(g(at(["cov:cmd"])).gone, { kind: "coverage", name: "cmd" });
  assert.deepEqual(g(at(["sb:sbd"])).gone, { kind: "scoreboard", name: "sbd", id: "sb:sbd" });
  assert.deepEqual(g(at(["agent:cmd", "agent:rsp"])), { moves: [], gone: null });
  assert.deepEqual(g(at([])), { moves: [], gone: null });
  const flag = at([]).tbScene.boundary[0].id;
  assert.deepEqual(g(at([flag])), { moves: ["flip-h"], gone: null }, "one connection: no order to reverse");
  // inside the agent: its actions, and no box on this level to move
  const inside = tb({ config: cfg, focus: "agent:cmd" });
  assert.deepEqual(g(inside), { moves: [], gone: { kind: "agent", name: "cmd" } });
  assert.deepEqual(find(actionList(inside), "addCoverage").args, { agent: "cmd" });
  assert.deepEqual(find(actionList(inside), "addScoreboard").args, { source: "cmd" });
  // a component quick-uvm infers is in no file: it can be moved, not deleted
  const ghost = { ...at(["sb:sbd"]) };
  ghost.tbScene = { ...ghost.tbScene, nodes: ghost.tbScene.nodes.map((n) => ({ ...n, inferred: true })) };
  assert.equal(g(ghost).gone, null);

  assert.deepEqual(g(rtl({ select: ["u_add"] })).moves, ["symbol", "source", "flip-h", "flip-v"], "a leaf has no schematic to open");
  assert.deepEqual(g(rtl({ viewId: "demo_top", select: ["u_soc"] })).moves, ["schematic", "symbol", "source", "flip-h", "flip-v"]);
  assert.deepEqual(g(rtl({ select: ["g_ch[0..2].u_ch"] })).moves, ["expand", "flip-h", "flip-v"]);
  assert.deepEqual(g(rtl({ select: ["u_add", "u_inv"] })).moves, []);
  assert.deepEqual(g(rtl({ mode: "symbol", select: ["<port>.din"] })).moves, []);
  // a net: how it is drawn; through a pin the row says which net
  const net = (select, sidecar) => actionList({ ...rtl({ select }), sidecar }).gestures.map((x) => x.label);
  assert.deepEqual(net(["sum"]), ["Show as label"]);
  assert.deepEqual(net(["<port>.sum"]), ["Show net sum as label"]);
  const edge = rtl({}).scene.edges.find((e) => e.net === "sum").id;
  assert.deepEqual(net(["sum"], { views: { [SOC]: { edges: { [edge]: { route: "source+16" } } } } }), ["Show as label", "Reset route"]);
  assert.deepEqual(net(["sum"], { views: { [SOC]: { nets: { sum: { render: "label" } } } } }), ["Show as wire"]);
  // the way to the testbench: from a design view, once there is one
  assert.equal(actionList(rtl({})).openTb, null);
  assert.deepEqual(actionList(rtl({ config: cfg })).openTb.move, { do: "openTb" });
  assert.equal(actionList(at([])).openTb, null);
});

test("what Delete and Rename address, with no panel rendered (the diagram has none)", () => {
  const cfg = {
    agents: [{ name: "cmd" }, { name: "v", from_vip: "lib.vip" }],
    analysis: { scoreboards: [{ name: "x", source: "cmd" }, { name: "x", source: "v" }, { source: "cmd" }] },
  };
  const n = (id, kind, label, more = {}) => ({ id, kind, label, ...more });
  const both = (node) => [deleteTarget(cfg, node), renameTarget(cfg, node)].map((t) => t && [t.kind, t.name]);
  assert.deepEqual(both(n("agent:cmd", "tbagent", "cmd")), [["agent", "cmd"], ["agent", "cmd"]]);
  assert.deepEqual(both(n("agent:v", "tbagent", "v")), [["agent", "v"], null], "a VIP agent's name is the VIP's");
  assert.deepEqual(both(n("cov:cmd", "tbcov", "cmd_cov")), [["coverage", "cmd"], null], "a derived name");
  assert.deepEqual(both(n("sb:x", "tbsb", "x")), [["scoreboard", "x"], ["scoreboard", "x"]]);
  assert.deepEqual(both(n("sb:sbd", "tbsb", "sbd")), [null, null], "an unnamed scoreboard");
  assert.equal(renameTarget(cfg, n("sb:x#2", "tbsb", "x")).id, "sb:x#2", "a duplicate renames its own entry");
  assert.deepEqual(both(n("sub:u_a", "tbsubenv", "u_a")), [null, ["subenv", "u_a"]]);
  assert.deepEqual(both(n("sub:u_a#2", "tbsubenv", "u_a")), [null, null]);
  for (const id of ["env", "dut", "vsqr", "probes"]) {
    assert.deepEqual(both(n(id, "tb" + id, id)), [null, null], id);
  }
  // a GHOST has no YAML entry: a delete would report success having done nothing
  assert.deepEqual(both(n("sb:x", "tbsb", "x", { inferred: true })), [null, null]);
  assert.deepEqual(both(n("cov:cmd", "tbcov", "cmd_cov", { inferred: true })), [null, null]);
});

test("a cross-block scoreboard is deleted and renamed like the others, by its own entry", () => {
  const cfg = {
    subenvs: [{ name: "u0", config: "a" }, { name: "u1", config: "b" }],
    agents: [{ name: "cmd" }, { name: "rsp" }],
    analysis: { scoreboards: [
      { name: "x", source: "cmd", monitor: "rsp" },
      { name: "x", source: "u0.a", monitor: "u1.b" },
      { name: "x", source: "u1.b", monitor: "u0.a" },
      { name: "e2e", source: "u0.a", monitor: "u1.b" },
    ] },
  };
  const boxes = buildTbScene(cfg, "env", null).nodes.filter((n) => n.kind === "tbsb");
  assert.deepEqual(boxes.map((n) => n.id).sort(), ["sb:x", "xsb:e2e", "xsb:x", "xsb:x#2"]);
  for (const n of boxes) {
    const name = n.id === "xsb:e2e" ? "e2e" : "x";
    assert.deepEqual(deleteTarget(cfg, n), { kind: "scoreboard", name, label: "Delete scoreboard", id: n.id });
    assert.deepEqual(renameTarget(cfg, n), { kind: "scoreboard", name, id: n.id });
  }
  const l = actionList(tb({ config: cfg, select: ["xsb:e2e"] }));
  assert.deepEqual(l.remove.args, { kind: "scoreboard", name: "e2e", id: "xsb:e2e" });
  // what the sidecar keeps goes along: still `xsb:`, and the next of that name moves up
  assert.deepEqual(renamedIds(cfg, "xsb:e2e", "scoreboard", "y"), [["xsb:e2e", "xsb:y"]]);
  assert.deepEqual(renamedIds(cfg, "xsb:x", "scoreboard", "y"), [["xsb:x", "xsb:y"], ["xsb:x#2", "xsb:x"]]);
  assert.deepEqual(renamedIds(cfg, "xsb:x#2", "scoreboard", "y"), [["xsb:x#2", "xsb:y"]]);
  assert.deepEqual(renamedIds(cfg, "sb:x", "scoreboard", "y"), [["sb:x", "sb:y"]]);
  assert.deepEqual(renamedIds(cfg, "sub:u0", "subenv", "y"), [["sub:u0", "sub:y"]]);
  assert.equal(renamedIds(cfg, "agent:cmd", "agent", "y").length, 3);
});

test("Create subenv says what the bench has that a composition's top cannot have", () => {
  const [block] = buildSchematicScene(model, SOC, new Set(), new Map()).nodes.filter((n) => n.kind === "instance");
  const at = (config, ov = overlay("soc_top")) => {
    const l = actionList(rtl({ select: [block.id], ov, config }));
    return [find(l, "createSubenv").blocked, l.primary];
  };
  const covered = { dut: { name: "soc_top" }, agents: [{ name: "cmd" }], analysis: { coverage: ["cmd"] } };
  const [why, primary] = at(covered);
  assert.match(why, /^remove first what a composition's top cannot have: coverage on cmd/);
  assert.notEqual(primary, "createSubenv");
  assert.deepEqual(at({ dut: { name: "soc_top" }, agents: [{ name: "cmd" }] }), [null, "createSubenv"], "nothing written that is in the way");
  // another module's configuration is not the one the blocks go into
  assert.equal(at(covered, overlay("other"))[0], null);
  // already a composition: the host does not refuse there
  assert.equal(at({ ...covered, subenvs: [{ name: "u", config: "u.quickuvm.yaml" }] })[0], null);
  assert.equal(at({ agents: [null], analysis: { scoreboards: [null, 5], coverage: 5 } })[0]?.length !== 0, true, "a half-typed file does not throw");
});

test("every row that cannot be pressed has a reason, in every state; nothing is listed twice", () => {
  const states = [
    rtl({ mode: "symbol" }), rtl({}), rtl({ viewId: undefined }), rtl({ viewId: "gone", mode: "symbol" }),
    tb({ config: BENCH }), tb({ config: { agents: 5 }, ov: null }), tb({ config: { agents: [null] } }),
  ].map(actionList);
  for (const l of states) {
    assert.ok(l.available.every((r) => r.blocked === null));
    assert.ok(l.unavailable.every((r) => r.blocked && r.blocked.length > 8), JSON.stringify(l.unavailable));
    const all = ids([...l.available, ...l.unavailable, l.generate]);
    assert.equal(new Set(all).size, all.length);
  }
});

test("a selected test (D37): the subject, its deletion, nothing to flip", () => {
  const config = { ...BENCH, tests: [{ name: "smoke" }, { name: "long" }] };
  const i = tb({ config, focus: "", select: ["test:long"] });
  const s = subjectOf(i);
  assert.deepEqual([s.kind, s.name, s.about, s.whole], ["Test", "long", "test long", false]);
  assert.match(s.detail, / on /);
  const l = actionList(i);
  assert.deepEqual(l.remove.args, { kind: "test", name: "long" });
  assert.deepEqual(l.gestures, []);
  // a VIP agent's role is in its manifest, which the host sends with the blocks'
  const v = tb({ config: { tests: [{ name: "t" }], agents: [{ name: "io", from_vip: "v.qvip" }] }, focus: "", select: ["test:t"] });
  assert.match(subjectOf(v).detail, /if io sends/);
  v.state.children = { "vip:io": { agents: [{ name: "io", active: false }] } };
  assert.match(subjectOf(v).detail, /starts no sequence/);
  // the default test has no entry to delete
  const d = tb({ config: { ...BENCH, tests: undefined }, focus: "", select: ["test:test1"] });
  assert.equal(actionList(d).remove, null);
  assert.match(subjectOf(d).detail, /default/);
});

console.log(`\ntest-actionlist: ${passed} tests passed.`);
