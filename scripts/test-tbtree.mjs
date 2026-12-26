// Node tests for the leveled verification tree (src/tbtree-build.ts —
// pure, no vscode): npm run test:tbtree
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-tbtree-"));
const outFile = join(outDir, "tbtree.mjs");
await esbuild.build({
  entryPoints: ["src/tbtree-build.ts"],
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { buildVTree, generationContext, referencedAgents } = await import(pathToFileURL(outFile));

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}
function find(nodes, pred) {
  for (const n of nodes) {
    if (pred(n)) return n;
    const f = find(n.children, pred);
    if (f) return f;
  }
  return null;
}

const CFG = {
  project: { name: "demo" },
  dut: { name: "soc_top", clock: "clk" },
  agents: [{ name: "cmd" }, { name: "rsp", active: false }],
  analysis: {
    coverage: ["cmd"],
    scoreboards: [{ name: "sbd", source: "cmd", monitor: "rsp" }],
  },
  probes: [{ name: "lvl", path: "u.lvl", width: 3 }],
};

const { roots, byFocus, byIdent } = buildVTree(CFG, "demo.quickuvm.yaml");

test("the Testbench root, with DUT + Env; Env with agents", () => {
  assert.equal(roots.length, 1);
  assert.equal(roots[0].label, "demo (tb)");
  assert.equal(roots[0].focus, "");
  const kids = roots[0].children.map((c) => c.label);
  assert.ok(kids.includes("soc_top") && kids.includes("Env"));
  const env = find(roots, (n) => n.focus === "env" && n.selectId === null);
  const agentCmd = env.children.find((c) => c.focus === "agent:cmd");
  assert.ok(agentCmd);
  assert.deepEqual(
    agentCmd.children.map((c) => c.label).sort(),
    ["driver", "monitor", "sequencer"]
  );
});

test("nav: the containers open their own level; the leaves open the parent + select", () => {
  const env = find(roots, (n) => n.label === "Env");
  assert.equal(env.focus, "env");
  assert.equal(env.selectId, null); // click on Env -> opens the env level
  const seq = find(roots, (n) => n.label === "sequencer");
  assert.equal(seq.focus, "agent:cmd"); // opens the agent level
  assert.equal(seq.selectId, "u.sequencer"); // and selects the sequencer
  const sb = find(roots, (n) => n.label === "sbd");
  assert.equal(sb.focus, "env");
  assert.equal(sb.selectId, "sb:sbd");
  const dut = find(roots, (n) => n.label === "soc_top");
  assert.equal(dut.focus, "");
  assert.equal(dut.selectId, "dut");
});

test("reveal indexes: byFocus (drill) + byIdent (selection)", () => {
  assert.ok(byFocus.get("") && byFocus.get("env") && byFocus.get("agent:cmd"));
  // reveal the selected agent:cmd block at the env level
  assert.equal(byIdent.get("env|agent:cmd")?.focus, "agent:cmd");
  // reveal the selected sequencer at the agent level
  assert.equal(byIdent.get("agent:cmd|u.sequencer")?.label, "sequencer");
  // reveal dut at the top level
  assert.equal(byIdent.get("|dut")?.label, "soc_top");
});

test("passive agent: monitor only; empty config -> empty tree", () => {
  const rsp = find(roots, (n) => n.focus === "agent:rsp");
  assert.deepEqual(rsp.children.map((c) => c.label), ["monitor"]);
  assert.deepEqual(buildVTree({}, null).roots, []);
});

test("generationContext: the rows the per-element generation targets, with their state", () => {
  const none = { unsaved: new Set(), missing: new Set(), stale: new Set() };
  assert.equal(generationContext("agent:cmd", none), "vgen-agent-ok");
  assert.equal(generationContext("sb:sbd", none), "vgen-sb-ok");
  assert.equal(generationContext("probes", none), "vgen-probes-ok");
  assert.equal(generationContext("vsqr", none), "vgen-vsqr-ok");
  // an agent's internals, the env, the DUT: no generation actions
  for (const id of ["agent:cmd:u.driver", "env", "dut", "cov:cmd"]) {
    assert.equal(generationContext(id, none), null, id);
  }
  // precedence, most urgent first: unsaved > missing > stale
  const all = { unsaved: new Set(["agent:a"]), missing: new Set(["agent:a", "agent:b"]), stale: new Set(["agent:a", "agent:b", "agent:c"]) };
  assert.equal(generationContext("agent:a", all), "vgen-agent-new");
  assert.equal(generationContext("agent:b", all), "vgen-agent-missing");
  assert.equal(generationContext("agent:c", all), "vgen-agent-stale");
});

test("generationContext (checklist D3.10): an agent consumed from a VIP gets no generation actions", () => {
  // it owns no file in the bench: "Regenerate This Item" failed on it with a
  // message that blamed the generator's version
  const none = { unsaved: new Set(), missing: new Set(), stale: new Set() };
  const cfg = {
    agents: [{ name: "io", from_vip: "vip/gen/iovip.qvip" }, { name: "cmd" }, null, { name: 5, from_vip: "x" }, { name: "e", from_vip: "" }],
  };
  const refs = referencedAgents(cfg);
  assert.deepEqual([...refs], ["io"]);
  assert.equal(generationContext("agent:io", none, refs), null);
  assert.equal(generationContext("agent:cmd", none, refs), "vgen-agent-ok");
  assert.equal(generationContext("agent:e", none, refs), "vgen-agent-ok", "an empty from_vip is no reference");
  for (const junk of [null, undefined, {}, { agents: 5 }]) {
    assert.deepEqual([...referencedAgents(junk)], []);
  }
});

test("the DUT row follows the diagram: a subsystem with agents of its own has one", () => {
  const subenvs = [{ name: "u1", config: "a.yaml" }, { name: "u2", config: "a.yaml" }];
  const rows = (cfg) => buildVTree(cfg, "c.yaml").roots.flatMap((r) => r.children ?? []).map((n) => n.label);
  assert.ok(rows({ dut: { name: "d" }, agents: [{ name: "a" }], subenvs }).includes("d"), "hybrid");
  assert.ok(!rows({ dut: { name: "d" }, subenvs }).includes("d"), "a pure composition: only the Env");
  assert.ok(rows({ dut: { name: "d" }, agents: [{ name: "a" }] }).includes("d"), "an ordinary bench");
});

test("the tests: a group on the testbench level, a row per test with what it starts (D37)", () => {
  const cfg = { ...CFG, tests: [{ name: "smoke" }, { name: "long", num_items: 500 }] };
  const t = buildVTree(cfg, "d.yaml");
  assert.deepEqual(t.roots[0].children.map((c) => c.label), ["soc_top", "Tests", "Env"]);
  const rows = t.roots[0].children[1].children;
  assert.deepEqual(rows.map((r) => [r.label, r.focus, r.selectId]), [
    ["smoke", "", "test:smoke"],
    ["long", "", "test:long"],
  ]);
  assert.equal(rows[0].description, "cmd_seq on cmd.sqr");
  assert.equal(t.byIdent.get("|test:long"), rows[1], "a selection in the diagram finds its row");
  // no `tests:`: the generator's own, said to be the default
  assert.equal(find(roots, (n) => n.id === "v:test:test1").description, "default, cmd_seq on cmd.sqr");
  // an entry copied by hand, its name not changed yet: two rows, two ids
  const twins = buildVTree({ ...CFG, tests: [{ name: "t" }, { name: "t" }] }, null).roots[0].children[1].children;
  assert.equal(new Set(twins.map((r) => r.id)).size, 2);
  // no test is generated: no group
  for (const more of [{ kind: "vip" }, { tests: [] }]) {
    assert.equal(find(buildVTree({ ...CFG, ...more }, null).roots, (n) => n.id === "v:tests"), null);
  }
  assert.equal(generationContext("test:smoke", { unsaved: new Set(), missing: new Set(["test:smoke"]), stale: new Set() }), "vgen-test-missing");
});

console.log(`\ntest-tbtree: ${passed} tests passed.`);
