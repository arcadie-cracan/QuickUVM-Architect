// Node tests for the FLAT PER-LEVEL scene of the verification view
// (src/webview/tbscene.ts — QuvmConfig + focus -> TbScene, no DOM):
//   npm run test:tbscene
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-tbscene-"));
const outFile = join(outDir, "tbscene.mjs");
await esbuild.build({
  // one bundle with the version setter: the version is the quickuvm module's state
  stdin: {
    contents:
      'export * from "./src/webview/tbscene.ts"; export { setGeneratorVersion } from "./src/quickuvm.ts";',
    resolveDir: ".",
    loader: "ts",
  },
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { buildTbScene, setGeneratorVersion } = await import(pathToFileURL(outFile));
// the ONE scoreboard id scheme lives in the pure quickuvm module
const outQ = join(outDir, "quickuvm.mjs");
await esbuild.build({
  entryPoints: ["src/quickuvm.ts"],
  outfile: outQ,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { scoreboardNodeIds, readableConfig } = await import(pathToFileURL(outQ));

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}
const nodeById = (s, id) => s.nodes.find((n) => n.id === id);

const CFG = {
  project: { name: "demo" },
  dut: { name: "soc_top", clock: "clk", reset: "rst_n" },
  agents: [
    { name: "cmd", interface: "cmd_if" },
    { name: "rsp", active: false },
  ],
  analysis: {
    coverage: ["cmd"],
    scoreboards: [{ name: "sbd", source: "cmd", monitor: "rsp",
      match: "out_of_order", match_key: "id" }],
  },
  virtual_sequences: [{ name: "smoke", body: [{ agent: "cmd", sequence: "cmd_seq" }] }],
  probes: [{ name: "lvl", path: "u.lvl", width: 3 }],
};

test("testbench level (focus=''): DUT + Env, Env with a drill", () => {
  const s = buildTbScene(CFG, "", "demo.quickuvm.yaml");
  assert.equal(s.viewId, "tb:demo.quickuvm.yaml");
  assert.equal(s.focus, "");
  assert.deepEqual(s.breadcrumb, [{ label: "demo (tb)", focus: "" }]);
  const ids = s.nodes.map((n) => n.id).sort();
  assert.deepEqual(ids, ["dut", "env", "stimulus"]);
  assert.equal(nodeById(s, "env").drill, "env");
  assert.equal(nodeById(s, "dut").drill, null);
  // env <-> dut interface, per agent
  assert.ok(s.edges.some((e) => e.id === "e:if:cmd" && e.kind === "iface"));
  // Env has the components listed as UML text (compartments)
  const env = nodeById(s, "env");
  assert.ok(env.compartments.some((c) => c.items.includes("cmd")));
  assert.ok(env.stereotype.includes("env"));
});

test("Env level (focus='env'): agents + analysis + the interface boundary", () => {
  const s = buildTbScene(CFG, "env", "demo.quickuvm.yaml");
  assert.deepEqual(
    s.breadcrumb.map((c) => c.focus),
    ["", "env"]
  );
  const ids = s.nodes.map((n) => n.id);
  assert.ok(ids.includes("agent:cmd") && ids.includes("agent:rsp"));
  assert.ok(ids.includes("sb:sbd") && ids.includes("cov:cmd") && ids.includes("vsqr"));
  // the agent has drill + components in compartments
  const cmd = nodeById(s, "agent:cmd");
  assert.equal(cmd.drill, "agent:cmd");
  assert.ok(cmd.compartments.some((c) => c.items.includes("sequencer")));
  assert.equal(cmd.stereotype, "«active agent»");
  assert.equal(nodeById(s, "agent:rsp").stereotype, "«passive agent»");
  // boundary flags: interface to the DUT + internals (config has probes)
  const bids = s.boundary.map((b) => b.id).sort();
  assert.deepEqual(bids, ["<if>.cmd", "<if>.rsp", "<internals>"]);
  // agent.if -> boundary; agent.ap -> scoreboard
  assert.ok(s.edges.some((e) => e.source === "agent:cmd" && e.target === "<if>.cmd"));
  assert.ok(s.edges.some((e) => e.id === "e:sb:sbd.source" && e.source === "agent:cmd"));
});

test("agent level (focus='agent:cmd'): sequencer/driver/monitor + boundary", () => {
  const s = buildTbScene(CFG, "agent:cmd", "demo.quickuvm.yaml");
  assert.deepEqual(
    s.breadcrumb.map((c) => c.label),
    ["demo (tb)", "Env", "cmd"]
  );
  const ids = s.nodes.map((n) => n.id).sort();
  assert.deepEqual(ids, ["u.driver", "u.monitor", "u.sequencer"]);
  // boundaries: sqr (vsqr), if (DUT), ap
  const bids = s.boundary.map((b) => b.id).sort();
  assert.deepEqual(bids, ["<ap>", "<if>", "<sqr>"]);
  // sequencer -> driver -> if; if -> monitor -> ap
  assert.ok(s.edges.some((e) => e.source === "u.sequencer" && e.target === "u.driver"));
  assert.ok(s.edges.some((e) => e.source === "u.driver" && e.target === "<if>"));
  assert.ok(s.edges.some((e) => e.source === "<if>" && e.target === "u.monitor"));
  assert.ok(s.edges.some((e) => e.source === "u.monitor" && e.target === "<ap>"));
  // the boundaries' direction, inferred from edges: sqr = input (toward sequencer),
  // if = bidirectional interface (driver drives + monitor samples),
  // ap = output (from monitor)
  const dir = (id) => s.boundary.find((b) => b.id === id).dir;
  assert.equal(dir("<sqr>"), "in");
  assert.equal(dir("<if>"), "inout");
  assert.equal(dir("<ap>"), "out");
});

test("passive agent: monitor only, no sequencer/driver", () => {
  const s = buildTbScene(CFG, "agent:rsp", null);
  assert.deepEqual(s.nodes.map((n) => n.id), ["u.monitor"]);
  assert.ok(!s.edges.some((e) => e.source === "u.sequencer"));
});

test("nonexistent level -> null; empty config -> null", () => {
  assert.equal(buildTbScene(CFG, "agent:xyz", null), null);
  assert.equal(buildTbScene({}, "", null), null);
});

test("docs/08 R11: the children's agent ports become the sub boxes' ports (outputs east, inputs west), with a hotspot glyph", () => {
  const cfg = {
    dut: { name: "top" },
    subenvs: [{ name: "u_a", config: "a.yaml" }, { name: "u_b", config: "b.yaml" }],
    connections: [{ from: "u_a.q", to: "u_b.d" }],
  };
  const children = {
    u_a: { agents: [{ name: "a", ports: { inputs: [{ name: "x" }], outputs: [{ name: "q", width: 8 }] } }] },
    u_b: { agents: [{ name: "b", ports: { inputs: [{ name: "d", width: 8 }, { name: "en" }] } }] },
  };
  const s = buildTbScene(cfg, "env", "t.yaml", null, children);
  const a = nodeById(s, "sub:u_a");
  assert.deepEqual(a.ports.map((p) => [p.port, p.side, p.glyph]), [["q", "EAST", "signal"], ["x", "WEST", "signal"]], "the connection's pin keeps its seat, the rest follow");
  assert.deepEqual(nodeById(s, "sub:u_b").ports.map((p) => [p.port, p.side]), [["d", "WEST"], ["en", "WEST"]]);
  assert.ok(s.edges.some((e) => e.sourcePort === "sub:u_a.q" && e.targetPort === "sub:u_b.d"));
  const bare = buildTbScene(cfg, "env", "t.yaml", null);
  assert.deepEqual(nodeById(bare, "sub:u_a").ports.map((p) => p.port), ["q"], "without children: the connection pins only, as before");
});

test("subsystem bench: the DUT is a class prefix, it is not drawn; Env with subenvs", () => {
  const s = buildTbScene(
    {
      dut: { name: "top" },
      subenvs: [
        { name: "u_a", config: "a.yaml" },
        { name: "u_b", config: "b.yaml", params: { W: 8 } },
      ],
      connections: [{ from: "u_a.dout", to: "u_b.din" }],
    },
    "env",
    null
  );
  assert.equal(nodeById(s, "dut"), undefined);
  assert.ok(nodeById(s, "sub:u_a") && nodeById(s, "sub:u_b"));
  assert.ok(s.edges.some((e) => e.source === "sub:u_a" && e.target === "sub:u_b"));
  // drill into the composed block (docs/05): `config:<PATH>` (the config path, not
  // the name) when the subenv has a config — each block opens ITS file
  assert.equal(nodeById(s, "sub:u_a").drill, "config:a.yaml");
  assert.equal(nodeById(s, "sub:u_b").drill, "config:b.yaml");
  // a subenv WITHOUT a config stays a leaf (nothing to open)
  const noCfg = buildTbScene(
    { dut: { name: "top" }, subenvs: [{ name: "u_x" }, { name: "u_y", config: "y.yaml" }] },
    "env",
    null
  );
  assert.equal(nodeById(noCfg, "sub:u_x").drill, null);
  assert.equal(nodeById(noCfg, "sub:u_y").drill, "config:y.yaml");
});

test("subenvs with the SAME name: distinct nodes, each with its own config", () => {
  // hand-written YAML, invalid for quick-uvm but drawn honestly: the node ids
  // dedup (#n), and the drill carries its own path — the second block does NOT
  // collapse silently into the first (adversarial review loose-ends)
  const s = buildTbScene(
    {
      dut: { name: "top" },
      subenvs: [
        { name: "ch", config: "a.quickuvm.yaml" },
        { name: "ch", config: "b.quickuvm.yaml" },
      ],
    },
    "env",
    null
  );
  const subs = s.nodes.filter((n) => n.kind === "tbsubenv");
  assert.equal(subs.length, 2);
  assert.deepEqual(subs.map((n) => n.id).sort(), ["sub:ch", "sub:ch#2"]);
  // each drill opens ITS FILE (not both on the first)
  assert.deepEqual(subs.map((n) => n.drill).sort(), [
    "config:a.quickuvm.yaml",
    "config:b.quickuvm.yaml",
  ]);
});

test("subenv with an ABSOLUTE config: the drill carries the absolute path as it is", () => {
  const s = buildTbScene(
    { dut: { name: "top" }, subenvs: [{ name: "u", config: "C:/abs/x.quickuvm.yaml" }] },
    "env",
    null
  );
  // the host (openSubenvConfig) resolves it with Uri.file, not joinPath
  assert.equal(nodeById(s, "sub:u").drill, "config:C:/abs/x.quickuvm.yaml");
  // at the top level of a PURE subsystem (subenvs, no agents): only Env
  const topS = buildTbScene(
    { dut: { name: "top" }, subenvs: [{ name: "u_a", config: "a.yaml" }] },
    "",
    null
  );
  assert.deepEqual(topS.nodes.map((n) => n.id), ["env", "stimulus"]);
});

test("hybrid bench (DUT + agents + subenvs): the DUT is drawn + the env<->dut interface", () => {
  // demo_top: soc_top is the DUT verified directly by agent1, and the channels are
  // sub-envs — the DUT MUST appear (D24: TB root = DUT + Env)
  const cfg = {
    dut: { name: "soc_top", clock: "clk", reset: "rst_n" },
    agents: [{ name: "agent1", interface: "reg_bus" }],
    layout: "packaged",
    subenvs: [{ name: "u_ch0", config: "chan.yaml" }, { name: "u_ch1", config: "chan.yaml" }],
  };
  const top = buildTbScene(cfg, "", "demo.quickuvm.yaml");
  assert.deepEqual(top.nodes.map((n) => n.id).sort(), ["dut", "env", "stimulus"]);
  assert.equal(nodeById(top, "dut").label, "soc_top");
  // Env lists both the agents and the sub-envs
  const env = nodeById(top, "env");
  assert.ok(env.compartments.some((c) => c.items.includes("agent1")));
  assert.ok(env.compartments.some((c) => c.items.includes("u_ch0")));
  // env <-> dut interface (the agent drives its DUT directly)
  assert.ok(top.edges.some((e) => e.id === "e:if:agent1" && e.source === "env" && e.target === "dut"));
  // at the env level, the <if> boundary to the DUT appears (hasDut)
  const envLvl = buildTbScene(cfg, "env", "demo.quickuvm.yaml");
  assert.ok(envLvl.boundary.some((b) => b.id === "<if>.agent1"));
});

test("a probe named 'tap' does not collide; the probes in a compartment + the internals boundary", () => {
  const s = buildTbScene(
    {
      dut: { name: "d" },
      agents: [{ name: "a" }],
      probes: [{ name: "tap", path: "u.s", width: 2 }],
    },
    "env",
    null
  );
  const probes = nodeById(s, "probes");
  const ids = probes.ports.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(s.boundary.some((b) => b.id === "<internals>"));
  // the internals edge targets the renamed WEST connector, not the EAST signal
  const e = s.edges.find((x) => x.id === "e:probes");
  assert.equal(e.targetPort, "probes._tap");
  assert.equal(probes.ports.find((pp) => pp.id === "probes._tap").side, "WEST");
});

test("regression: probes without agents (an empty env) produce no dangling edge/port", () => {
  const s = buildTbScene(
    { dut: { name: "fifo" }, probes: [{ name: "lvl", path: "u.p", width: 4 }] },
    "",
    null
  );
  assert.deepEqual(s.nodes.map((n) => n.id), ["dut"]);
  assert.ok(!s.edges.some((e) => e.target === "env"));
  assert.ok(!s.nodes[0].ports.some((pp) => pp.port === "internals"));
});

// --- ghosts: components quick-uvm supplies that the config never mentions ---------
// Implicit mode (no `analysis:` key) wires a scoreboard AND a coverage collector onto
// the primary agent. Drawn from `quick-uvm resolve` provenance, never re-derived here.

/** a config in IMPLICIT mode — note the deliberate absence of `analysis` */
const IMPLICIT = {
  project: { name: "y" },
  dut: { name: "yapp_router", clock: "clk", reset: "rst_n" },
  agents: [{ name: "pkt", interface: "pkt_if" }],
};
const RESOLVED_IMPLICIT = {
  version: "1.1.0",
  dut: "yapp_router",
  analysis: {
    mode: "implicit",
    scoreboards: [{ name: "sbd", source: "pkt", origin: "inferred" }],
    coverage: [{ agent: "pkt", origin: "inferred" }],
  },
  tests: [],
  virtual_sequences: [],
  agents: [],
  guards: [],
};

test("ghost: implicit mode draws the scoreboard and coverage the YAML omits", () => {
  const bare = buildTbScene(IMPLICIT, "env", null);
  assert.ok(!nodeById(bare, "sb:sbd"), "without resolve the Env holds only the agent");
  assert.ok(!nodeById(bare, "cov:pkt"));

  const s = buildTbScene(IMPLICIT, "env", null, RESOLVED_IMPLICIT);
  const sb = nodeById(s, "sb:sbd");
  const cov = nodeById(s, "cov:pkt");
  assert.ok(sb && cov, "both inferred components are drawn");
  assert.equal(sb.inferred, true);
  assert.equal(cov.inferred, true);
  assert.equal(sb.kind, "tbsb");
  assert.equal(cov.kind, "tbcov");
  assert.equal(cov.label, "pkt_cov");
});

test("ghost: none on a VIP, replicas, a composition — even when `resolve` (the disk, another shape) reports some", () => {
  // quick-uvm generates neither sbd nor a collector on these shapes. 1.4.0's
  // `resolve` says so too, but it reads the file on DISK: an implicit bench
  // made a composition, `replicas` typed, `kind: vip` chosen — unsaved — still
  // resolves to the old answer, and a ghost would be a box for a component
  // that does not exist (the review of the 1.4.0 minimum: the live text decides)
  const NOTHING = { ...RESOLVED_IMPLICIT, analysis: { mode: "implicit", scoreboards: [], coverage: [] } };
  const many = {
    ...IMPLICIT,
    agents: IMPLICIT.agents.map((x, i) => (i === 0 ? { ...x, replicas: 3 } : x)),
  };
  const hybrid = { ...IMPLICIT, subenvs: [{ name: "p1", config: "p.quickuvm.yaml" }, { name: "c1", config: "c.quickuvm.yaml" }] };
  for (const cfg of [{ ...IMPLICIT, kind: "vip" }, many, hybrid]) {
    for (const focus of ["", "env"]) {
      for (const disk of [RESOLVED_IMPLICIT, NOTHING]) {
        assert.ok(!buildTbScene(cfg, focus, null, disk).nodes.some((n) => n.inferred), `no ghost at level "${focus}"`);
      }
    }
  }
  // the plain bench still has both
  const plain = buildTbScene(IMPLICIT, "env", null, RESOLVED_IMPLICIT);
  assert.equal(plain.nodes.filter((n) => n.inferred).length, 2);
});

test("ghost: it is wired to its agent, and the wire is ghosted too", () => {
  const s = buildTbScene(IMPLICIT, "env", null, RESOLVED_IMPLICIT);
  const e = s.edges.find((x) => x.target === "sb:sbd");
  assert.ok(e, "the inferred scoreboard hangs off the agent's analysis port");
  assert.equal(e.source, "agent:pkt");
  assert.equal(e.sourcePort, "agent:pkt.ap");
  assert.equal(e.targetPort, "sb:sbd.source");
  assert.equal(e.inferred, true);
  assert.equal(s.edges.find((x) => x.target === "cov:pkt").inferred, true);
});

test("ghost: a ghost carries no drill and says why it is there", () => {
  const s = buildTbScene(IMPLICIT, "env", null, RESOLVED_IMPLICIT);
  const sb = nodeById(s, "sb:sbd");
  assert.equal(sb.drill, null);
  assert.match(sb.tooltip, /analysis:/);
  assert.ok(sb.compartments.some((c) => c.items.some((i) => /inferred/.test(i))));
});

test("ghost: declared components are NOT ghosted or doubled", () => {
  // the same shape, but the config declares them: resolve reports origin=declared
  const declared = {
    ...IMPLICIT,
    analysis: { coverage: ["pkt"], scoreboards: [{ name: "sbd", source: "pkt" }] },
  };
  const s = buildTbScene(declared, "env", null, {
    ...RESOLVED_IMPLICIT,
    analysis: {
      mode: "declared",
      scoreboards: [{ name: "sbd", source: "pkt", origin: "declared" }],
      coverage: [{ agent: "pkt", origin: "declared" }],
    },
  });
  assert.equal(s.nodes.filter((n) => n.id === "sb:sbd").length, 1);
  assert.equal(s.nodes.filter((n) => n.id === "cov:pkt").length, 1);
  assert.ok(!nodeById(s, "sb:sbd").inferred, "a declared scoreboard is solid");
  assert.ok(!nodeById(s, "cov:pkt").inferred);
});

test("ghost: a declared config with a STALE implicit resolve draws its node once, solid", () => {
  // What this proves: the live `analysis:` key wins over a resolve that still
  // reports inferred entries (staleness floor), so no ghost and no duplicate.
  // What it does NOT reach: the `drawn` dedup guard in buildTbScene — with no
  // `analysis:` key there is no declared sb/cov node, so the guard is unreachable
  // by construction (a mutant without it passes; found at the merge review).
  const declared = {
    ...IMPLICIT,
    analysis: { scoreboards: [{ name: "sbd", source: "pkt" }] },
  };
  const s = buildTbScene(declared, "env", null, RESOLVED_IMPLICIT);
  assert.equal(s.nodes.filter((n) => n.id === "sb:sbd").length, 1);
  assert.ok(!nodeById(s, "sb:sbd").inferred, "the config's own node wins");
  assert.equal(new Set(s.nodes.map((n) => n.id)).size, s.nodes.length);
});

test("ghost: an inferred component on an unknown agent draws no dangling edge", () => {
  const s = buildTbScene(IMPLICIT, "env", null, {
    ...RESOLVED_IMPLICIT,
    analysis: {
      mode: "implicit",
      scoreboards: [{ name: "sbd", source: "gone", origin: "inferred" }],
      coverage: [],
    },
  });
  assert.ok(nodeById(s, "sb:sbd"), "still drawn — fail-soft, like the declared path");
  assert.ok(!s.edges.some((e) => e.target === "sb:sbd"));
});

test("ghost: a live `analysis:` key kills the ghosts even if resolve is stale", () => {
  // resolve reads the file on DISK; the diagram reads the OPEN document. The instant
  // the document declares an `analysis:` block the generator leaves implicit mode,
  // so a stale resolve must not keep drawing ghosts next to the declared component.
  const justTyped = { ...IMPLICIT, analysis: {} };
  const s = buildTbScene(justTyped, "env", null, RESOLVED_IMPLICIT);
  assert.ok(!nodeById(s, "sb:sbd"), "an empty `analysis: {}` already switches mode");
  assert.ok(!nodeById(s, "cov:pkt"));
  assert.ok(!s.edges.some((e) => e.inferred));

  // and with a scoreboard already typed in, only the declared one survives
  const withSb = {
    ...IMPLICIT,
    analysis: { scoreboards: [{ name: "mine", source: "pkt" }] },
  };
  const s2 = buildTbScene(withSb, "env", null, RESOLVED_IMPLICIT);
  assert.deepEqual(
    s2.nodes.filter((n) => n.kind === "tbsb" || n.kind === "tbcov").map((n) => n.id),
    ["sb:mine"]
  );
});

test("ghost: ghosts live at the Env level only, not at the testbench root", () => {
  const s = buildTbScene(IMPLICIT, "", null, RESOLVED_IMPLICIT);
  assert.deepEqual(s.nodes.map((n) => n.id).sort(), ["dut", "env", "stimulus"]);
});

// --- R2 (docs/08): the canonical UVM TLM glyphs on the ports ---------------
// square = port (producer), circle = export/imp (consumer), diamond = analysis
// port — the shape carries the distinction, the label no longer has a "◆" suffix.

test("R2: at the Env level the agent's ap is a diamond, sb/cov inputs are circles", () => {
  const s = buildTbScene(CFG, "env", null);
  const ap = nodeById(s, "agent:cmd").ports.find((p) => p.port === "ap");
  assert.equal(ap.glyph, "analysis");
  assert.equal(ap.label, "ap", "no text suffix: the glyph IS the vocabulary");
  const sb = nodeById(s, "sb:sbd");
  assert.equal(sb.ports.find((p) => p.port === "source").glyph, "export");
  assert.equal(sb.ports.find((p) => p.port === "monitor").glyph, "export");
  assert.equal(nodeById(s, "cov:cmd").ports.find((p) => p.port === "ap").glyph, "export");
});

test("R2: inside the agent, sequencer export / driver port / monitor analysis", () => {
  const s = buildTbScene(CFG, "agent:cmd", null);
  assert.equal(nodeById(s, "u.sequencer").ports.find((p) => p.port === "seq").glyph, "export");
  assert.equal(nodeById(s, "u.driver").ports.find((p) => p.port === "seq").glyph, "port");
  assert.equal(nodeById(s, "u.monitor").ports.find((p) => p.port === "ap").glyph, "analysis");
  // interfaces and sequencer references are NOT TLM ports: no glyph
  assert.equal(nodeById(s, "u.driver").ports.find((p) => p.port === "if").glyph, null);
  const ap = s.boundary.find((b) => b.id === "<ap>");
  assert.equal(ap.glyph, "analysis");
  assert.equal(ap.label, "ap");
  assert.equal(s.boundary.find((b) => b.id === "<if>").glyph ?? null, null);
});

test("R2: a ghost's input carries the same export circle as a declared one", () => {
  const s = buildTbScene(IMPLICIT, "env", null, RESOLVED_IMPLICIT);
  assert.equal(nodeById(s, "sb:sbd").ports[0].glyph, "export");
  assert.equal(nodeById(s, "cov:pkt").ports[0].glyph, "export");
});

// --- R3 (docs/08): an endpoint naming no agent is a BROKEN input --------------
test("R3: a scoreboard/coverage endpoint naming an unknown agent gets a broken port", () => {
  const cfg = {
    ...CFG,
    analysis: {
      coverage: ["cmd", "nobody"],
      scoreboards: [{ name: "sbd", source: "cmd", monitor: "ghost" }],
    },
  };
  const s = buildTbScene(cfg, "env", null);
  const sb = nodeById(s, "sb:sbd");
  assert.ok(!sb.ports.find((p) => p.port === "source").broken, "the known source is whole");
  assert.equal(sb.ports.find((p) => p.port === "monitor").broken, true);
  assert.ok(!s.edges.some((e) => e.target === "sb:sbd" && e.targetPort === "sb:sbd.monitor"),
    "no wire can be drawn to a missing agent — the stub says so instead");
  assert.equal(nodeById(s, "cov:nobody").ports[0].broken, true);
  assert.ok(!nodeById(s, "cov:cmd").ports[0].broken);
  // the healthy fixture has no broken port anywhere
  const ok = buildTbScene(CFG, "env", null);
  assert.ok(ok.nodes.every((n) => n.ports.every((p) => !p.broken)));
});

// --- review: ONE scoreboard id scheme, shared with the tree, checkConfig, yamlmap
test("review: the scene's scoreboard ids are exactly scoreboardNodeIds (local + cross, duplicates)", () => {
  const cfg = {
    ...CFG,
    subenvs: [{ name: "blk", config: "blk.quickuvm.yaml" }, { name: "blk2", config: "b2.quickuvm.yaml" }],
    analysis: {
      scoreboards: [
        { source: "cmd" },
        { name: "x", source: "blk.a", monitor: "blk2.b" },
        { source: "rsp" },
        { monitor: "cmd" },
        { name: "x", source: "blk2.b", monitor: "blk.a" },
      ],
    },
  };
  const env = buildTbScene(cfg, "env", null).nodes.filter((n) => n.kind === "tbsb").map((n) => n.id);
  assert.deepEqual(env, ["sb:sbd", "sb:sbd#2", "xsb:x", "xsb:x#2"],
    "local then cross-block, each numbered on repeats; the source-less entry is not drawn");
  const ids = scoreboardNodeIds(cfg).map((n) => n && n.id);
  assert.deepEqual(ids, ["sb:sbd", "xsb:x", "sb:sbd#2", null, "xsb:x#2"]);
});

test("student walk: a single-stream scoreboard's box says so; a two-stream one says its matching order", () => {
  const cfg = {
    ...CFG,
    analysis: {
      scoreboards: [
        { name: "one", source: "cmd" },
        { name: "two", source: "cmd", monitor: "rsp" },
        { name: "ooo", source: "cmd", monitor: "rsp", match: "out_of_order", match_key: "id", max_latency: 4 },
        { name: "said", source: "cmd", match: "in_order" },
        { name: "odd", source: "cmd", match: "out_of_order" },
      ],
    },
  };
  const s = buildTbScene(cfg, "env", "demo.quickuvm.yaml");
  const sub = (id) => nodeById(s, id).compartments.flatMap((c) => c.items);
  // `in_order` under a single-stream scoreboard was a word about a comparison it
  // does not make, and no step of a tutorial explained it
  assert.deepEqual(sub("sb:one"), ["single-stream"]);
  assert.deepEqual(sub("sb:two"), ["in_order"]);
  assert.deepEqual(sub("sb:ooo"), ["out_of_order · key=id · latency≤4"]);
  // a `match` WRITTEN on a single-stream entry is not hidden — the value
  // quick-uvm accepts there (in_order) and the one it refuses
  assert.deepEqual(sub("sb:said"), ["single-stream · in_order"]);
  assert.deepEqual(sub("sb:odd"), ["single-stream · out_of_order"]);
});

test("docs/08 R13: the inline widgets — active on agents, match/latency on a two-stream named scoreboard, none on ghosts or single-stream", () => {
  const s = buildTbScene(CFG, "env", "demo.quickuvm.yaml");
  assert.deepEqual(nodeById(s, "agent:cmd").widgets, [
    { field: "active", kind: "toggle", label: "active", value: "true", next: "false", action: "editAgent", name: "cmd" },
  ]);
  assert.deepEqual(nodeById(s, "agent:rsp").widgets.map((w) => [w.label, w.next]), [["passive", "true"]]);
  assert.deepEqual(nodeById(s, "sb:sbd").widgets, [
    { field: "match", kind: "cycle", label: "match: out_of_order (id)", value: "out_of_order", next: "in_order", action: "editScoreboard", name: "sbd", hint: "in_order drops match_key: id" },
    { field: "max_latency", kind: "number", label: "latency: —", value: "", action: "editScoreboard", name: "sbd" },
  ]);
  // a VIP reference takes {name, from_vip} only: no toggle; a duplicate name
  // (sb:x#2) would edit the first entry: no pills
  // its interface and item are named in the VIP's manifest
  const ref = { dut: { name: "d" }, agents: [{ name: "v", from_vip: "x.qvip" }] };
  const own = { "vip:v": { agents: [{ name: "v", interface: "my_bus_if", sequence_item: "my_item" }] } };
  const at = (focus, kids) => JSON.stringify(buildTbScene(ref, focus, "c", null, kids));
  for (const focus of ["", "env"]) {
    assert.ok(at(focus, own).includes("my_bus_if"), focus);
  }
  assert.equal(buildTbScene(ref, "", "c", null, own).edges.find((e) => e.id === "e:if:v").name, "my_bus_if");
  assert.ok(at("env", own).includes("interface: my_bus_if") && at("env", own).includes("item: my_item"));
  assert.ok(at("env").includes("interface: v_if"), "the manifest was not read");
  const vip = { ...CFG, agents: [...CFG.agents, { name: "io", from_vip: "../vip/io.qvip" }],
    analysis: { scoreboards: [{ name: "x", source: "cmd", monitor: "rsp" }, { name: "x", source: "rsp", monitor: "cmd" }] } };
  const sv = buildTbScene(vip, "env", "demo.quickuvm.yaml");
  assert.deepEqual(nodeById(sv, "agent:io").widgets, []);
  assert.equal(nodeById(sv, "sb:x").widgets.length, 2);
  assert.deepEqual(nodeById(sv, "sb:x#2").widgets, []);
  const single = { ...CFG, analysis: { scoreboards: [{ name: "one", source: "cmd", max_latency: 4 }, { source: "rsp", monitor: "cmd" }] } };
  const s2 = buildTbScene(single, "env", "demo.quickuvm.yaml");
  assert.deepEqual(nodeById(s2, "sb:one").widgets, [], "single-stream: match/latency are two-stream facts");
  assert.deepEqual(nodeById(s2, "sb:sbd").widgets, [], "unnamed: cannot be edited by name");
  const implicit = { project: { name: "y" }, dut: { name: "d" }, agents: [{ name: "pkt", interface: "pkt_if" }] };
  const resolved = { version: "1.1.0", dut: "d", analysis: { mode: "implicit", scoreboards: [{ name: "sbd", source: "pkt", monitor: "pkt", origin: "inferred" }], coverage: [] }, tests: [], virtual_sequences: [], agents: [], guards: [] };
  const s3 = buildTbScene(implicit, "env", null, resolved);
  assert.ok(nodeById(s3, "sb:sbd").inferred);
  assert.ok(!nodeById(s3, "sb:sbd").widgets?.length, "a ghost has nothing to edit");
});

test("D28: an agent's sequence library is listed on its box and on its sequencer — only when it has one", () => {
  // without a library nothing changes (the boxes of every earlier figure and layout)
  const plain = buildTbScene(CFG, "env", null);
  assert.deepEqual(nodeById(plain, "agent:cmd").compartments.map((c) => c.title), [undefined, "components"]);
  assert.deepEqual(nodeById(buildTbScene(CFG, "agent:cmd", null), "u.sequencer").compartments, []);
  const lib = {
    ...CFG,
    agents: [
      { name: "cmd", interface: "cmd_if", sequences: [
        { name: "one", count: 1 },
        { name: "box", kind: "nested", steps: ["one", "one"] },
        null, 7, { kind: "random" }, // a file being typed: entries without a name are skipped
      ] },
      { name: "rsp", active: false, sequences: "oops" },
    ],
  };
  const env = buildTbScene(lib, "env", null);
  assert.deepEqual(nodeById(env, "agent:cmd").compartments.at(-1), { title: "sequences", items: ["one", "box (nested)"] });
  assert.deepEqual(nodeById(env, "agent:rsp").compartments.map((c) => c.title), [undefined, "components"]);
  const agent = buildTbScene(lib, "agent:cmd", null);
  assert.deepEqual(nodeById(agent, "u.sequencer").compartments, [
    { title: "sequences", items: ["cmd_seq", "one", "box (nested)"] },
  ]);
});

test("composition: a scoreboard's pills are drawn only where their click is the way back", () => {
  // on a composition a scoreboard is in order and has no latency bound: a pill
  // that would SET one is not drawn (the host refuses it); one that shows such
  // a value — written by hand — stays, to take it away
  const top = (sb) => ({
    project: { name: "sys" },
    dut: { name: "sys", combinational: true, reset: "" },
    agents: [{ name: "cmd" }, { name: "rsp" }],
    subenvs: [{ name: "p1", config: "p.quickuvm.yaml" }, { name: "c1", config: "c.quickuvm.yaml" }],
    analysis: { scoreboards: [{ name: "sb1", source: "cmd", monitor: "rsp", ...sb }] },
  });
  const pills = (cfg) => nodeById(buildTbScene(cfg, "env", "sys.quickuvm.yaml"), "sb:sb1").widgets.map((w) => w.field);
  assert.deepEqual(pills(top({})), []);
  assert.deepEqual(pills(top({ match: "out_of_order", match_key: "id" })), ["match"]);
  assert.deepEqual(pills(top({ max_latency: 4 })), ["max_latency"]);
  assert.deepEqual(pills(top({ match: "out_of_order", match_key: "id", max_latency: 4 })), ["match", "max_latency"]);
  // without blocks the same scoreboard has both, as before
  assert.deepEqual(pills({ ...top({}), subenvs: [] }), ["match", "max_latency"]);
  // an agent's `active` toggle is not a composition matter: it stays
  assert.equal(nodeById(buildTbScene(top({}), "env", "sys.quickuvm.yaml"), "agent:cmd").widgets.length, 1);
});

test("1.4.0 review: a composition's virtual sequencer is its `<top>_vseq`", () => {
  // the flat rule (>= 2 active agents, none declared) drew NO sequencer for a
  // composition with one boundary agent, and the declared ones in place of the
  // top's own sequence — which every test runs (unless auto is off)
  const comp = (extra = {}) => ({
    dut: { name: "sys_top", combinational: true, reset: "" },
    layout: "packaged",
    subenvs: [{ name: "p1", config: "p.yaml" }, { name: "c1", config: "c.yaml" }],
    agents: [{ name: "edge" }],
    ...extra,
  });
  const vsqr = (cfg) => nodeById(buildTbScene(cfg, "env", "sys.quickuvm.yaml"), "vsqr");
  const items = (cfg) => vsqr(cfg)?.compartments.flatMap((c) => c.items) ?? null;
  const go = { virtual_sequences: [{ name: "go", body: [{ agent: "edge", sequence: "edge_seq" }] }] };
  // the same on every version said, the minimum included (unknown and older are judged as the minimum)
  try {
    for (const ver of [null, "1.3.0", "1.4.0", "1.5.0", "1.6.0", "1.7.0", "1.8.0"]) {
      setGeneratorVersion(ver);
      assert.deepEqual(items(comp()), ["sys_top_vseq"], `one boundary agent (${ver})`);
      assert.deepEqual(vsqr(comp()).ports.map((p) => p.label), ["edge"]);
      assert.equal(vsqr(comp({ agents: [{ name: "edge", active: false }] })), undefined,
        "no active boundary agent: no sequencer at this level");
      assert.deepEqual(items(comp(go)), ["sys_top_vseq", "go"], "a declared one next to the top's own");
      assert.equal(vsqr(comp({ auto_virtual_sequences: false })), undefined,
        "auto off: the test runs the boundary agent's own sequence");
      assert.deepEqual(items(comp({ ...go, auto_virtual_sequences: false })), ["go"]);
      assert.deepEqual(items(comp({ auto_vseq_mode: "sequential" })), ["sys_top_vseq (sequential)"]);
    }
  } finally {
    setGeneratorVersion(null);
  }
  // a flat bench is unchanged: one active agent, no sequencer
  assert.equal(
    nodeById(buildTbScene({ dut: { name: "d" }, agents: [{ name: "a" }] }, "env", null), "vsqr"),
    undefined
  );
});

test("a broken section leaves the rest of the diagram drawn (docs/08 R8)", () => {
  const good = {
    project: { name: "p" },
    dut: { name: "d", clock: "clk" },
    agents: [
      { name: "a", interface: "a_if", ports: { inputs: [{ name: "x" }], outputs: [{ name: "y" }] } },
      { name: "b", interface: "b_if", ports: { inputs: [{ name: "z" }] }, sequences: [{ name: "s" }] },
    ],
    tests: [{ name: "t" }],
    virtual_sequences: [{ name: "v", body: [{ agent: "a", sequence: "a_seq" }] }],
    analysis: { scoreboards: [{ name: "sb", source: "a" }], coverage: ["a", { agent: "b" }] },
  };
  const ids = (cfg, focus) => buildTbScene(readableConfig(cfg), focus, "x.quickuvm.yaml")?.nodes.map((n) => n.id);
  assert.deepEqual(readableConfig(good), good, "a good configuration is itself");
  const whole = ids(good, "env");
  assert.ok(["agent:a", "agent:b", "sb:sb", "cov:a", "cov:b", "vsqr"].every((i) => whole.includes(i)), whole.join());
  // each broken shape, in each section: nothing throws, and the agents are drawn
  let threw = 0;
  for (const junk of [5, "x", true, [null], [7], ["x"], [[]], {}]) {
    for (const key of ["subenvs", "connections", "probes", "tests", "virtual_sequences", "project"]) {
      const cfg = { ...good, [key]: junk };
      try {
        buildTbScene(cfg, "env", null);
      } catch {
        threw += 1;
      }
      for (const focus of ["", "env", "agent:a"]) {
        assert.ok(ids(cfg, focus), `${key}: ${JSON.stringify(junk)} at "${focus}"`);
      }
      assert.ok(["agent:a", "agent:b"].every((i) => ids(cfg, "env").includes(i)), `${key}: ${JSON.stringify(junk)}`);
    }
    // inside `analysis` and inside an agent
    assert.ok(ids({ ...good, analysis: { ...good.analysis, scoreboards: junk } }, "env").includes("cov:a"));
    assert.ok(ids({ ...good, analysis: { ...good.analysis, coverage: junk } }, "env").includes("sb:sb"));
    for (const k of ["ports", "sequences"]) {
      const agents = [{ ...good.agents[0], [k]: junk }, good.agents[1]];
      assert.ok(ids({ ...good, agents }, "env").includes("agent:a"), `agent ${k}: ${JSON.stringify(junk)}`);
      assert.ok(ids({ ...good, agents }, "agent:a"));
    }
    ids({ ...good, agents: junk }, "env");
    ids({ ...good, dut: junk }, "");
    ids(junk, "");
  }
  assert.ok(threw > 0, "the builder itself throws on some of them: the rule is needed");
  // a bare `-` before the first agent, the common one: both agents stay
  assert.deepEqual(ids({ ...good, agents: [null, ...good.agents] }, "env"), whole);
});

test("the test on screen (D37): a frame around the Env, its sequence wired in, who gets nothing", () => {
  const cfg = {
    dut: { name: "d" },
    agents: [{ name: "a" }, { name: "b" }, { name: "p", active: false }],
    virtual_sequences: [{ name: "v", mode: "parallel", body: [{ agent: "a", sequence: "a_seq" }] }],
    tests: [{ name: "t1", num_items: 1 }, { name: "t2", vseq: "v" }],
  };
  const at = (test, c = cfg) => buildTbScene(c, "", "x", null, undefined, test);
  const first = at(null);
  assert.deepEqual([first.test.id, first.test.names, first.test.members], ["test:t1", ["t1", "t2"], ["env", "stimulus"]]);
  const seq = nodeById(first, "stimulus");
  assert.deepEqual([seq.label, seq.stereotype, seq.compartments[0].items], ["a_seq", "«uvm_sequence»", ["1 item"]]);
  assert.deepEqual(first.edges.filter((e) => e.source === "stimulus").map((e) => [e.id, e.targetPort]), [["e:stimulus", "env.start"]]);
  const env = nodeById(first, "env");
  assert.equal(env.ports.find((p) => p.id === "env.start").label, "a.sqr");
  assert.deepEqual(env.compartments[0].marks, ["lit", "idle", "idle"]);
  assert.deepEqual(seq.compartments.at(-1).items, ["b", "p (watches)"]);
  // the other test: the same ids (the user's places hold), another content; the Env's
  // lines keep their text, so its box keeps its size
  const second = at("t2");
  assert.deepEqual(second.nodes.map((n) => n.id), first.nodes.map((n) => n.id));
  assert.deepEqual([nodeById(second, "stimulus").label, nodeById(second, "stimulus").compartments[0].items], ["v", ["a: a_seq"]]);
  assert.deepEqual(nodeById(second, "env").compartments.map((c) => c.items), env.compartments.map((c) => c.items));
  assert.equal(at("gone").test.name, "t1");
  // a test that starts nothing: no block, a note
  const waits = at(null, { dut: { name: "d" }, agents: [{ name: "p", active: false }] });
  assert.deepEqual([waits.test.members, waits.test.inferred, nodeById(waits, "stimulus")], [["env"], true, undefined]);
  assert.match(waits.test.note, /only watch.*100 clock periods/);
  // no test is generated, or not this level: nothing
  assert.equal(at(null, { ...cfg, kind: "vip" }).test, null);
  assert.equal(at(null, { ...cfg, tests: [] }).test, null);
  assert.equal(buildTbScene(cfg, "env", "x", null, undefined, "t1").test, undefined);
});

test("the interface has the name written in the YAML at both levels; the ids keep the agent's", () => {
  const at = (iface, focus) =>
    buildTbScene({ dut: { name: "d" }, agents: [{ name: "a", interface: iface, ports: { inputs: [{ name: "x" }] } }], analysis: {} }, focus);
  const flag = (iface) => at(iface, "env").boundary.find((b) => b.id === "<if>.a").label;
  assert.equal(flag("bus_if"), "bus_if");
  assert.equal(flag(undefined), "a_if");
  assert.equal(flag(7), "a_if");
  const root = at("bus_if", "");
  const ports = root.nodes.flatMap((n) => n.ports).filter((p) => /a_if$/.test(p.id));
  assert.deepEqual(ports.map((p) => p.id).sort(), ["dut.a_if", "env.a_if"]);
  assert.deepEqual(ports.map((p) => p.label).filter(Boolean), ["bus_if"]);
  // the wire: its net is an id, the name it shows is the YAML's
  for (const focus of ["", "env"]) {
    const wires = (iface) => at(iface, focus).edges.filter((e) => e.kind === "iface").map((e) => [e.net, e.name]);
    assert.deepEqual(wires("bus_if"), [["a_if", "bus_if"]]);
    assert.deepEqual(wires(undefined), [["a_if", "a_if"]]);
  }
});

console.log(`\ntest-tbscene: ${passed} tests passed.`);
