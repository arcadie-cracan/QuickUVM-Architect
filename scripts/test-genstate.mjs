// Node tests for the pure generation-state detector (src/genstate.ts): the
// `quick-uvm manifest` element→files map + the files present on disk + what
// `quick-uvm status` says a generation would change -> the `missing` (absent) and
// `stale` (behind the configuration) element-id sets. No DOM, no vscode.
//   npm run test:genstate

import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-genstate-"));
const outFile = join(outDir, "genstate.mjs");
await esbuild.build({
  stdin: {
    contents:
      'export * from "./src/genstate.ts"; export { setGeneratorVersion } from "./src/quickuvm.ts";',
    resolveDir: ".",
    loader: "ts",
  },
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const {
  boxGenState,
  withTestOwners,
  changedFiles,
  changedEntries,
  librarySequenceKeys,
  ownerToNodeId,
  classify,
  configurationFile,
  sectionStart,
  declaredElements,
  scopedFilesFor,
  primaryFile,
  ownedFilesFor,
  setGeneratorVersion,
} = await import(
  pathToFileURL(outFile)
);

let passed = 0;
function test(name, fn) {
  fn();
  console.log(`  ok  ${name}`);
  passed++;
}

// a manifest element owning the given files (the `exists` flag is unused by
// classify — the caller's `present` set drives it — but kept to match the real
// manifest shape)
const el = (owner, files) => ({
  owner,
  files: files.map((f) => ({ file: f, exists: true })),
});
const manifest = (elements) => ({
  version: "1.1.0",
  layout: "flat",
  kind: "bench",
  output_dir: "tb",
  elements,
});

test("ownerToNodeId maps the decoratable owners, null otherwise", () => {
  assert.equal(ownerToNodeId("agent:cmd"), "agent:cmd");
  assert.equal(ownerToNodeId("scoreboard:sbd"), "sb:sbd"); // scoreboard -> sb prefix
  assert.equal(ownerToNodeId("probes"), "probes");
  assert.equal(ownerToNodeId("vseq:smoke"), "vsqr"); // all vseqs -> the vsqr node
  assert.equal(ownerToNodeId("test:t1"), "test:t1");
  for (const o of ["aggregate", "register_model", "vip"]) {
    assert.equal(ownerToNodeId(o), null, o);
  }
});

test("classify: a missing file -> `missing`; all present & same hash -> generated", () => {
  const m = manifest([
    el("agent:cmd", ["a", "b"]),
    el("scoreboard:sbd", ["c"]),
  ]);
  const present = new Set(["a", "b"]); // c absent
  const { missing, stale } = classify(m, present, new Set());
  assert.deepEqual([...missing], ["sb:sbd"]);
  assert.equal(stale.size, 0); // agent:cmd present & unchanged -> generated
});

test("classify: all present, a generation would change one file -> `stale`, that element only", () => {
  const m = manifest([el("agent:cmd", ["a", "b"]), el("agent:rsp", ["c"])]);
  const present = new Set(["a", "b", "c"]);
  const { missing, stale } = classify(m, present, new Set(["b"]));
  assert.equal(missing.size, 0);
  assert.deepEqual([...stale], ["agent:cmd"]);
  assert.equal(classify(m, present, new Set()).stale.size, 0);
});

test("the changed files of `describe`: what a generation writes over, not what it keeps", () => {
  const f = (file, found, state = "differs") => ({ file, state, ...(found ? { found } : {}) });
  const files = [
    f("a", { structure_changed: true }),
    f("b", { wrong_line_ends: true }),
    f("c", { orphaned: ["x"] }),
    f("d", { stale: ["x"], user_modified: ["x"] }),
    f("e", { refreshable: ["x"] }),
    f("f", { emptied: ["x"] }),
    // kept, or no answer about it
    f("mine", { user_modified: ["x"], orphaned: [], stale: [], refreshable: [], emptied: [], structure_changed: false }),
    f("broken", { marker_errors: ["no end"] }),
    f("top.sv", null, "design"),
    f("gone", null, "missing"),
    { ...f("old", null, "leftover"), sections: ["x"] },
    { ...f("latin", null, "unreadable"), error: "not UTF-8" },
  ];
  assert.deepEqual([...changedEntries(files)], ["a", "b", "c", "d", "e", "f"]);
  assert.deepEqual([...changedEntries([])], []);
});

test("changedFiles: what the next run would change, not what the user wrote in a marked section", () => {
  // quick-uvm 1.9.0's own output, one entry per kind of note
  const out = [
    "  same_flavor_run.svh",
    "      - user-modified: body",
    "      - out-of-band edits to generated region (regen will overwrite)",
    "  jelly_bean_taster_reference_model.svh",
    "      - user-modified: prediction_logic",
    "  tb_top.sv",
    "      - generated content, never edited (regen will refresh): dut_connections",
    "  a_driver.svh",
    "      - user-modified: drive_item",
    "      - user-modified, and the generated content has changed since (review): drive_item",
    "  b_cov.svh",
    "      - ORPHANED (will be LOST): old_section",
    "  dut.sv",
    "      - none of QuickUVM's markers: your design, which `generate` leaves as it is",
    "",
  ];
  const want = ["a_driver.svh", "b_cov.svh", "same_flavor_run.svh", "tb_top.sv"];
  assert.deepEqual([...changedFiles(out.join("\n"))].sort(), want);
  assert.deepEqual([...changedFiles(out.join("\r\n"))].sort(), want, "a Windows console");
  assert.equal(changedFiles("  Clean: every file matches the generator (no user edits, no drift).\n").size, 0);
});

test("classify: a file no box owns is the environment's", () => {
  const m = manifest([el("aggregate", ["pkg.sv"]), el("register_model", ["d_reg_test.svh"]), el("agent:cmd", ["a"])]);
  const none = classify(m, new Set(), new Set());
  assert.deepEqual([[...none.missing], [...none.stale]], [["agent:cmd"], []], "nothing generated: said by the elements");
  assert.deepEqual([...classify(m, new Set(["pkg.sv", "d_reg_test.svh", "a"]), new Set(["d_reg_test.svh"])).stale], ["env"]);
  assert.deepEqual([...classify(m, new Set(["pkg.sv", "a"]), new Set()).stale], ["env"], "a register test added since");
});

test("classify: vseqs collapse onto vsqr — missing wins over stale", () => {
  const m = manifest([el("vseq:a", ["a"]), el("vseq:b", ["b"])]);
  // a is stale, b is missing -> vsqr should be MISSING, not stale
  const { missing, stale } = classify(m, new Set(["a"]), new Set(["a"]));
  assert.deepEqual([...missing], ["vsqr"]);
  assert.equal(stale.size, 0);
});

test("a test's state is its own, not the environment's (D37)", () => {
  const m = manifest([el("agent:a", ["a_agent.svh"]), el("test:t1", ["t1.svh"]), el("test:t2", ["t2.svh"])]);
  const s = classify(m, new Set(["a_agent.svh", "t1.svh"]), new Set(["t1.svh"]), ["agent:a", "test:t3"]);
  assert.deepEqual([[...s.unsaved], [...s.missing], [...s.stale]], [["test:t3"], ["test:t2"], ["test:t1"]]);
  assert.equal(boxGenState("env", "", s), null);
  assert.deepEqual(boxGenState("test:t1", "", s), { kind: "stale", subject: "test:t1" });
  assert.ok(declaredElements({ agents: [{ name: "a" }] }).includes("test:test1"), "the default test is a file too");
  assert.ok(!declaredElements({ agents: [{ name: "a" }], kind: "vip" }).some((o) => o.startsWith("test:")));
  // a composition's manifest has them under `aggregate`: each gets its owner here
  const comp = withTestOwners(manifest([el("aggregate", ["pkg.sv", "t1.svh", "t2.svh"])]), ["t1", "t2"]);
  assert.deepEqual(comp.elements.map((e) => [e.owner, e.files.map((x) => x.file)]), [
    ["aggregate", ["pkg.sv"]], ["test:t1", ["t1.svh"]], ["test:t2", ["t2.svh"]],
  ]);
  const declares = declaredElements({ subenvs: [{ name: "u" }], tests: [{ name: "t1" }, { name: "t2" }, { name: "new" }] });
  const c = classify(comp, new Set(["pkg.sv", "t1.svh", "t2.svh"]), new Set(["t2.svh"]), declares);
  assert.deepEqual([[...c.unsaved], [...c.stale]], [["test:new"], ["test:t2"]]);
  const flat = manifest([el("aggregate", ["pkg.sv"]), el("test:t1", ["t1.svh"])]);
  assert.deepEqual(withTestOwners(flat, ["t1"]).elements, flat.elements);
});

/** the tests are asked above: every bench has one */
const declared = (cfg) => declaredElements(cfg).filter((o) => !o.startsWith("test:"));
test("declaredElements: mirrors the tree's nodes, from the IN-MEMORY config", () => {
  assert.deepEqual(declared({}), []);
  // OWNER ids, the vocabulary the manifest speaks
  assert.deepEqual(
    declared({
      dut: { name: "soc" },
      agents: [{ name: "cmd" }, { name: "rsp" }, {}],
      analysis: { scoreboards: [{ name: "sbd", source: "cmd" }, { source: "rsp" }] },
      probes: [{ name: "p" }],
    }).sort(),
    // the automatic virtual sequence is the manifest's `vseq:<dut>_vseq`
    ["agent:cmd", "agent:rsp", "scoreboard:sbd", "scoreboard:sbd", "probes", "vseq:soc_vseq"].sort()
  );
  // vsqr: an explicit vseq naming a real agent, else the auto vseq at >= 2 active
  const hasVseq = (cfg) => declared(cfg).some((o) => o.startsWith("vseq:"));
  assert.deepEqual(
    declared({
      agents: [{ name: "cmd" }],
      virtual_sequences: [{ name: "v", body: [{ agent: "cmd", sequence: "s" }] }],
    }),
    ["agent:cmd", "vseq:v"]
  );
  assert.ok(!hasVseq({
    agents: [{ name: "cmd" }],
    virtual_sequences: [{ name: "v", body: [{ agent: "nope", sequence: "s" }] }],
  }), "a vseq that names no real agent coordinates nothing");
  assert.ok(!hasVseq({ agents: [{ name: "a" }, { name: "b" }], auto_virtual_sequences: false }));
  assert.ok(hasVseq({ dut: { name: "d" }, agents: [{ name: "a" }, { name: "b" }] }));
  assert.ok(!hasVseq({ agents: [{ name: "a" }, { name: "b", active: false }] }),
    "the auto vseq needs >= 2 ACTIVE agents");
});

// Probed on quick-uvm 1.3.0 and 1.4.0 (`quick-uvm manifest`): a flat bench with
// two active agents reports `vseq:<dut>_vseq`; a composition reports NO owner for
// its own (boundary) agents nor for `<top>_vseq` — both under `aggregate` — and a
// declared virtual sequence as `vseq:<name>` on 1.4.0 only. Declared anyway, each
// was ● ("not saved") for ever, on a saved file.
test("declaredElements: only what the manifest can ever own (1.4.0 review)", () => {
  const vsqrUnsaved = (cfg, owners) =>
    classify(
      manifest(owners.map((o) => el(o, [o]))),
      new Set(owners),
      new Set(),
      declared(cfg)
    ).unsaved;
  // flat, automatic: the saved, generated bench has no ●
  const flat = { dut: { name: "duo" }, agents: [{ name: "a" }, { name: "b" }] };
  assert.equal(
    vsqrUnsaved(flat, ["agent:a", "agent:b", "vseq:duo_vseq"]).size,
    0,
    "the automatic vseq is `vseq:<dut>_vseq` in the manifest"
  );
  assert.deepEqual(
    declared({ agents: [{ name: "a" }, { name: "b" }] }),
    ["agent:a", "agent:b"],
    "no DUT name: no owner to name (and no bench to generate)"
  );
  // a composition: the boundary agent and the top's own sequence are aggregate
  const comp = {
    dut: { name: "sys_top" },
    subenvs: [{ name: "p1", config: "p.yaml" }, { name: "c1", config: "c.yaml" }],
    agents: [{ name: "edge" }, { name: "edge2" }],
  };
  try {
    for (const ver of [null, "1.3.0", "1.4.0", "1.5.0", "1.6.0", "1.7.0", "1.8.0"]) {
      setGeneratorVersion(ver);
      assert.deepEqual(declared(comp), [], `boundary agents are no owner (${ver})`);
      assert.equal(
        vsqrUnsaved(comp, ["agent:prod_agent", "agent:cons_agent"]).size,
        0,
        `the saved composition has no ● (${ver})`
      );
    }
    const withVseq = {
      ...comp,
      virtual_sequences: [{ name: "go", body: [{ agent: "edge", sequence: "edge_seq" }] }],
    };
    // the same on every version said, the minimum included (unknown and older are judged as the minimum)
    for (const ver of [null, "1.3.0", "1.4.0", "1.5.0", "1.6.0", "1.7.0", "1.8.0"]) {
      setGeneratorVersion(ver);
      assert.deepEqual(declared(withVseq), ["vseq:go"], `a declared vseq is an owner (${ver})`);
    }
    assert.equal(vsqrUnsaved(withVseq, ["vseq:go"]).size, 0);
    assert.deepEqual([...vsqrUnsaved(withVseq, [])], ["vsqr"], "…and ● until it is saved");
  } finally {
    setGeneratorVersion(null);
  }
  // an agent consumed by reference: its files are the VIP's, not this bench's
  assert.deepEqual(
    declared({
      dut: { name: "d" },
      agents: [{ name: "io", from_vip: "vip/x.qvip" }, { name: "cmd" }],
    }).filter((o) => o.startsWith("agent:")),
    ["agent:cmd"]
  );
});

test("classify: a JUST-ADDED element is UNSAVED, its own state (● green)", () => {
  // the tree is built from the in-memory document, the manifest from the file on
  // DISK. A component added but not saved is absent from the manifest — and that is
  // not merely "ungenerated": the DECLARATION itself would be lost in a crash, so it
  // gets its own badge rather than borrowing the "not generated" one.
  const m = manifest([el("agent:cmd", ["a"])]);
  const present = new Set(["a"]);
  const saved = classify(m, present, new Set());
  assert.equal(saved.unsaved.size, 0);
  assert.equal(saved.missing.size, 0, "the saved state is clean");

  const dirty = classify(m, present, new Set(), ["agent:cmd", "vseq:v"]);
  assert.deepEqual([...dirty.unsaved], ["vsqr"]);
  assert.equal(dirty.missing.size, 0, "an unsaved element is NOT `missing` as well");
  assert.equal(dirty.stale.size, 0);
});

test("classify: a coverage collector has the state of its own file", () => {
  const m = {
    elements: [
      { owner: "agent:jb", files: [{ file: "jb_agent.svh" }, { file: "jb_cov.svh" }] },
      { owner: "agent:vip", files: [{ file: "vip_agent.svh" }] },
    ],
  };
  const all = new Set(["jb_agent.svh", "jb_cov.svh", "vip_agent.svh"]);
  const of = (present, changed = [], declared = []) => classify(m, present, new Set(changed), declared);
  assert.deepEqual([...of(new Set()).missing].sort(), ["agent:jb", "agent:vip", "cov:jb"], "nothing generated yet");
  assert.ok(!of(new Set(["jb_cov.svh"])).missing.has("cov:jb"), "its file is there");
  assert.deepEqual([...of(all, ["jb_cov.svh"]).stale].sort(), ["agent:jb", "cov:jb"]);
  assert.deepEqual([...of(all, ["jb_agent.svh"]).stale], ["agent:jb"], "another file of its agent");
  assert.deepEqual([...of(all, [], ["agent:fresh"]).unsaved].sort(), [
    "agent:fresh", "agent:fresh:u.driver", "agent:fresh:u.monitor", "agent:fresh:u.sequencer", "cov:fresh",
  ]);
});

test("classify: a block inside an agent has the state of its own files", () => {
  const files = ["jb_if.sv", "bean.svh", "jb_agent.svh", "jb_sequencer.svh", "jb_seq.svh", "jb_driver.svh", "jb_monitor.svh", "run.svh"];
  const m = manifest([el("agent:jb", files)]);
  const cfg = { agents: [{ name: "jb", sequence_item: "bean", sequences: [{ name: "run" }] }, null] };
  const lib = librarySequenceKeys(cfg);
  const stale = (...changed) => [...classify(m, new Set(files), new Set(changed), [], lib).stale].sort();
  // the validation's question: a sequence's count changed, and the driver was marked
  assert.deepEqual(stale("run.svh"), ["agent:jb", "agent:jb:u.sequencer"]);
  assert.deepEqual(stale("jb_seq.svh"), ["agent:jb", "agent:jb:u.sequencer"]);
  assert.deepEqual(stale("jb_driver.svh"), ["agent:jb", "agent:jb:u.driver"]);
  assert.deepEqual(stale("jb_monitor.svh"), ["agent:jb", "agent:jb:u.monitor"]);
  assert.deepEqual(stale("bean.svh", "jb_if.sv", "jb_agent.svh"), ["agent:jb"], "the item is no sequence");
  // a sequence just added and saved: its file is not there yet, the driver's is
  const { missing } = classify(m, new Set(files.filter((f) => f !== "run.svh")), new Set(), [], lib);
  assert.deepEqual([...missing].sort(), ["agent:jb", "agent:jb:u.sequencer"]);
  assert.equal(librarySequenceKeys({ agents: 5 }).size, 0);
});

test("classify: precedence is unsaved > missing > stale on a shared node", () => {
  // every vseq collapses onto the single `vsqr` node, so one node can qualify for
  // several states at once; the most urgent must win, or the badge understates it.
  const m = manifest([el("vseq:a", ["a"]), el("vseq:b", ["b"])]);
  // `a` is stale, `b` is missing (absent file), and a THIRD vseq is
  // declared but unsaved -> vsqr is UNSAVED. The node was already known, so this
  // only works because declarations are matched at OWNER level.
  const all = classify(m, new Set(["a"]), new Set(["a"]), ["vseq:a", "vseq:b", "vseq:c"]);
  assert.deepEqual([...all.unsaved], ["vsqr"]);
  assert.equal(all.missing.size, 0);
  assert.equal(all.stale.size, 0);
  // without the declaration it falls back to missing, still ahead of stale
  const noDecl = classify(m, new Set(["a"]), new Set(["a"]));
  assert.deepEqual([...noDecl.missing], ["vsqr"]);
  assert.equal(noDecl.stale.size, 0);
});

test("scopedFilesFor: element's own files + the aggregate co-regen set", () => {
  const m = manifest([
    el("agent:cmd", ["cmd_agent.svh", "cmd_driver.svh"]),
    el("agent:rsp", ["rsp_agent.svh"]),
    el("aggregate", ["d_tb_pkg.sv", "pkg.f"]),
  ]);
  const files = scopedFilesFor(m, "agent:cmd");
  assert.deepEqual(files.sort(), [
    "cmd_agent.svh",
    "cmd_driver.svh",
    "d_tb_pkg.sv",
    "pkg.f",
  ]); // cmd's files + aggregate, NOT rsp's
});

test("scopedFilesFor: vseqs collapse -> all vseq files + aggregate", () => {
  const m = manifest([
    el("vseq:a", ["a.svh"]),
    el("vseq:b", ["b.svh"]),
    el("aggregate", ["run.f"]),
  ]);
  assert.deepEqual(scopedFilesFor(m, "vsqr").sort(), ["a.svh", "b.svh", "run.f"]);
});

test("scopedFilesFor: unknown element -> null", () => {
  const m = manifest([el("agent:cmd", ["x"]), el("aggregate", ["y"])]);
  assert.equal(scopedFilesFor(m, "sb:nope"), null);
});

test("primaryFile: picks the representative file by suffix, ignores aggregate", () => {
  const m = manifest([
    el("agent:cmd", ["cmd_if.sv", "cmd_agent.svh", "cmd_driver.svh"]),
    el("aggregate", ["cmd_agent.svh_decoy", "tb_pkg.sv"]),
  ]);
  assert.equal(primaryFile(m, "agent:cmd"), "cmd_agent.svh"); // _agent.svh, not the if/driver
  const sb = manifest([el("scoreboard:sbd", ["d_predictor.svh", "d_scoreboard.svh"])]);
  assert.equal(primaryFile(sb, "sb:sbd"), "d_scoreboard.svh");
  const pr = manifest([el("probes", ["d_probe_if.sv", "d_probe_monitor.svh"])]);
  assert.equal(primaryFile(pr, "probes"), "d_probe_if.sv");
});

test("primaryFile: no suffix match -> first own file; unknown -> null", () => {
  const m = manifest([el("agent:cmd", ["cmd_if.sv", "cmd_cfg.svh"])]);
  assert.equal(primaryFile(m, "agent:cmd"), "cmd_if.sv"); // no _agent.svh -> first
  assert.equal(primaryFile(m, "sb:nope"), null);
});

test("configurationFile: the agent's class, the bench's own env, the test — by the files there are", () => {
  // a composition: the blocks' environments are beside the bench's
  const m = manifest([
    el("agent:a", ["a_cfg.svh", "a_agent.svh"]),
    el("aggregate", ["acc_env_cfg.svh", "csoc_env_cfg.svh", "csoc_base_test.svh"]),
    el("test:t", ["t.svh"]),
  ]);
  const VAR = "config_var_additional";
  assert.deepEqual(configurationFile(m, "agent:a"), { file: "a_cfg.svh", section: VAR });
  assert.deepEqual(configurationFile(m, "env"), { file: "csoc_env_cfg.svh", section: VAR });
  assert.deepEqual(configurationFile(m, "test:t"), { file: "t.svh", section: "config_additional" });
  for (const id of ["agent:new", "agent:a:u.driver", "sb:sbd", "cov:a", "dut"]) {
    assert.equal(configurationFile(m, id), null, id);
  }
  assert.equal(configurationFile(manifest([el("agent:io", ["io_cfg.svh"])]), "env"), null, "a VIP has no environment");
});

test("sectionStart: the first line of the user's section, and whether it is empty", () => {
  const file = (body) =>
    ["class t;", "  // pragma quickuvm custom config_additional begin", ...body, "  // pragma quickuvm custom config_additional end", "endclass"];
  assert.deepEqual(sectionStart(file([]).join("\n"), "config_additional"), { line: 2, empty: true });
  assert.deepEqual(sectionStart(file(["  "]).join("\r\n"), "config_additional"), { line: 2, empty: true });
  assert.deepEqual(sectionStart(file(["  x = 1;"]).join("\r\n"), "config_additional"), { line: 2, empty: false });
  assert.equal(sectionStart(file([]).join("\n"), "additional"), null, "a section whose name only ends the same");
  assert.equal(sectionStart("", "config_additional"), null);
});

test("docs/08 R15: ownedFilesFor lists an element's own files with their flags, never the aggregates", () => {
  const manifest = {
    version: "1.1.0", layout: "flat", kind: "bench", output_dir: "tb",
    elements: [
      { owner: "agent:cmd", files: [{ file: "cmd_agent.svh", exists: true }, { file: "cmd_driver.svh", exists: false }, { file: "cmd_monitor.svh", exists: true }, { file: "cmd_cov.svh", exists: true }] },
      { owner: "scoreboard:sbd", files: [{ file: "soc_scoreboard.svh", exists: true }] },
      { owner: "aggregate", files: [{ file: "env_pkg.sv", exists: true }] },
    ],
  };
  assert.deepEqual(ownedFilesFor(manifest, "agent:cmd").map((f) => f.file), ["cmd_agent.svh", "cmd_driver.svh", "cmd_monitor.svh", "cmd_cov.svh"]);
  assert.deepEqual(ownedFilesFor(manifest, "sb:sbd"), [{ file: "soc_scoreboard.svh", exists: true }]);
  // the diagram's ids the manifest does not own directly map onto the owner that does
  assert.deepEqual(ownedFilesFor(manifest, "cov:cmd"), [{ file: "cmd_cov.svh", exists: true }], "the collector lives under the agent (docs/07)");
  assert.deepEqual(ownedFilesFor(manifest, "agent:cmd:u.driver"), [{ file: "cmd_driver.svh", exists: false }], "an internal: the agent's file of that part");
  assert.deepEqual(ownedFilesFor(manifest, "agent:cmd:u.sequencer").map((f) => f.file), ["cmd_agent.svh", "cmd_driver.svh", "cmd_monitor.svh", "cmd_cov.svh"], "no file of that part: the agent's files, not nothing");
  assert.deepEqual(ownedFilesFor(manifest, "xsb:sbd"), [{ file: "soc_scoreboard.svh", exists: true }], "cross-block: the same scoreboard owner");
  assert.deepEqual(ownedFilesFor(manifest, "env"), [], "the aggregates belong to no box");
});

test("boxGenState: every level of the diagram shows the state, not only the one that draws the element", () => {
  const states = (o) => ({ unsaved: new Set(o.unsaved), missing: new Set(o.missing), stale: new Set(o.stale) });
  const m = states({ stale: ["agent:jb", "agent:jb:u.driver", "cov:jb", "sb:s"] });
  // the element's own box
  assert.deepEqual(boxGenState("agent:jb", "env", m), { kind: "stale", subject: "agent:jb" });
  // the level above: one box for all of them, the most urgent state
  assert.deepEqual(boxGenState("env", "", m), { kind: "stale", subject: "env" });
  assert.deepEqual(boxGenState("env", "", states({ stale: ["agent:jb"], missing: ["sb:s"] })), { kind: "missing", subject: "env" });
  assert.equal(boxGenState("env", "", states({})), null);
  assert.equal(boxGenState("dut", "", m), null);
  // the level below: the parts of the agent whose inside is shown, and of no other
  assert.deepEqual(boxGenState("u.driver", "agent:jb", m), { kind: "stale", subject: "agent:jb:u.driver" });
  assert.equal(boxGenState("u.monitor", "agent:jb", m), null, "its own files are up to date");
  assert.equal(boxGenState("u.driver", "agent:other", m), null);
  // a cross-block scoreboard is drawn at the root under its own id
  assert.deepEqual(boxGenState("xsb:s", "", m), { kind: "stale", subject: "sb:s" });
});

// The host's side: the whole extension, activated over a stub of `vscode`, driven
// by the message the "Generate testbench" button of the Actions section sends. The
// validation of Dec 2026 found, one after the other: a bench whose generation the
// extension had not seen never got an M; the run waited for the answer to a
// notification that hides by itself; the button (unlike the command) told nobody.
// The generator's commands are run by node, as files of the workspace: a "generated"
// file is a copy of the configuration, and `status` compares the two.
{
  const ws = mkdtempSync(join(tmpdir(), "quickuvm-genflow-"));
  const yaml = join(ws, "b.quickuvm.yaml");
  const text = (n) => `dut: { name: b }\nagents:\n  - { name: a }\ntests:\n  - { name: t, num_items: ${n} }\n`;
  mkdirSync(join(ws, "tb"));
  writeFileSync(yaml, text(4));
  writeFileSync(join(ws, "tb", "a_agent.svh"), text(3)); // generated once, not by this window
  writeFileSync(
    join(ws, "tb", "a_cfg.svh"),
    "class a_cfg;\n  // pragma quickuvm custom config_var_additional begin\n  // pragma quickuvm custom config_var_additional end\nendclass\n"
  );
  const fs = 'const fs = require("fs"); const made = "tb/a_agent.svh", cfg = "b.quickuvm.yaml";';
  writeFileSync(join(ws, "generate"), `${fs} fs.copyFileSync(cfg, made);`);
  writeFileSync(
    join(ws, "status"),
    `${fs} if (fs.readFileSync(made, "utf8") !== fs.readFileSync(cfg, "utf8"))
      console.log("  a_agent.svh\\n      - out-of-band edits to generated region (regen will overwrite)");`
  );
  writeFileSync(join(ws, "resolve"), "process.exit(2);");
  writeFileSync(join(ws, "describe"), `console.error("Error: No such command 'describe'."); process.exit(2);`);
  writeFileSync(
    join(ws, "manifest"),
    `console.log(JSON.stringify({ version: "1", layout: "flat", kind: "bench", output_dir: "tb",
      elements: [{ owner: "agent:a", files: [{ file: "a_agent.svh", exists: true }, { file: "a_cfg.svh", exists: true }] }] }));`
  );
  const G = (globalThis.__genflow = { ws, yaml, node: process.execPath, shown: [], views: {}, watch: [], posts: [] });
  const stub = `
    const G = globalThis.__genflow, fs = require("fs"), path = require("path");
    class EventEmitter { constructor() { this.l = []; this.event = (f) => { this.l.push(f); return { dispose() {} }; }; } fire(x) { this.l.forEach((f) => f(x)); } dispose() {} }
    const file = (p) => ({ fsPath: p, path: p.replace(/\\\\/g, "/"), scheme: "file", toString: () => "file:" + p, with() { return this; } });
    // what the test does not look at: callable, constructible, any property, no promise
    const any = () => new Proxy(function () {}, {
      get: (t, k) => (k === "then" || typeof k === "symbol" ? undefined : (t[k] ??= any())),
      apply: () => any(), construct: () => any(), });
    const over = (known) => new Proxy(known, { get: (t, k) => (k in t ? t[k] : typeof k === "symbol" ? undefined : (t[k] = any())) });
    const later = () => { G.shown.push(1); return new Promise(() => {}); };
    const doc = (u) => { const s = fs.readFileSync(u.fsPath, "utf8"); return { uri: u, fileName: u.fsPath, isDirty: false, version: 1, eol: 1, getText: () => s, lineAt: (n) => ({ range: { end: { line: n } } }), positionAt: () => ({ line: 0, character: 0 }), save: async () => true }; };
    module.exports = {
      EventEmitter,
      TreeItem: class {}, ThemeIcon: class {}, ThemeColor: class {}, Range: class { constructor(start) { this.start = start; } }, Position: class { constructor(line) { this.line = line; } }, Diagnostic: class {}, RelativePattern: class { constructor(base, pattern) { this.pattern = pattern; } },
      Uri: { file, joinPath: (u, ...p) => file(path.join(u.fsPath, ...p)), parse: file },
      l10n: { t: (s) => s },
      commands: over({ registerCommand: (id, f) => { (G.commands ??= {})[id] = f; return { dispose() {} }; }, executeCommand: async (id, ...a) => G.commands[id]?.(...a) }),
      window: over({
        showTextDocument: async (d, o) => { (G.opened ??= []).push([path.basename(d.fileName), o.selection.start.line]); return any(); },
        showInformationMessage: later, showWarningMessage: later, showErrorMessage: later,
        registerWebviewViewProvider: (id, p) => { G.views[id] = p; return { dispose() {} }; },
        registerCustomEditorProvider: (id, p) => { G.editor = p; return { dispose() {} }; },
        visibleTextEditors: [], activeTextEditor: undefined,
      }),
      workspace: over({
        workspaceFolders: [{ uri: file(G.ws), name: "ws", index: 0 }],
        textDocuments: [],
        asRelativePath: (u) => path.basename(u.fsPath ?? u),
        getConfiguration: () => ({ get: (k, d) => (k === "quickUvm" || k === "python" ? G.node : d), inspect: () => undefined, update: async () => undefined }),
        findFiles: async (p) => (String(p.pattern ?? p).includes("quickuvm.yaml") ? [file(G.yaml)] : []),
        openTextDocument: async (u) => doc(u),
        createFileSystemWatcher: () => { const on = (f) => { G.watch.push(f); return { dispose() {} }; }; return { onDidCreate: on, onDidDelete: on, onDidChange: on, dispose() {} }; },
        fs: over({ stat: async (u) => fs.statSync(u.fsPath), readFile: async (u) => fs.readFileSync(u.fsPath) }),
      }),
    };
    // as the prototype: the bundler copies the own properties of a CJS module
    Object.setPrototypeOf(module.exports, over({}));`;
  const hostFile = join(outDir, "host.cjs");
  await esbuild.build({
    entryPoints: ["src/extension.ts"],
    outfile: hostFile,
    bundle: true,
    format: "cjs",
    platform: "node",
    logLevel: "silent",
    plugins: [
      {
        name: "vscode-stub",
        setup(b) {
          b.onResolve({ filter: /^vscode$/ }, () => ({ path: "vscode", namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({ contents: stub, resolveDir: "." }));
        },
      },
    ],
  });
  const host = (await import(pathToFileURL(hostFile))).default;
  const store = new Map();
  const memento = { get: (k, d) => store.get(k) ?? d, update: async (k, v) => void store.set(k, v) };
  const uriOf = (p) => ({ fsPath: p, path: p, toString: () => "file:" + p });
  await host.activate({
    subscriptions: [],
    workspaceState: memento,
    globalState: memento,
    extensionUri: uriOf(process.cwd()),
    extensionPath: process.cwd(),
    storageUri: uriOf(join(ws, ".store")),
    globalStorageUri: uriOf(join(ws, ".store")),
    asAbsolutePath: (p) => join(process.cwd(), p),
  });
  let send;
  G.views["quickuvm.actions"].resolveWebviewView({
    visible: true,
    webview: {
      cspSource: "",
      asWebviewUri: (u) => u,
      onDidReceiveMessage: (f) => void (send = f),
      postMessage: async (m) => void G.posts.push(m),
    },
    onDidChangeVisibility: () => undefined,
  });
  // the file's own editor: the DEFAULT one, which showed no badge at all
  const filePosts = [];
  let sendFile;
  G.editor.resolveCustomTextEditor(
    { uri: uriOf(yaml), getText: () => readFileSync(yaml, "utf8") },
    {
      active: false,
      onDidChangeViewState: () => undefined,
      onDidDispose: () => undefined,
      webview: {
        cspSource: "",
        asWebviewUri: (u) => u,
        onDidReceiveMessage: (f) => void (sendFile = f),
        postMessage: async (m) => void filePosts.push(m),
      },
    }
  );
  const fileStatus = () => filePosts.filter((m) => m.type === "status/decorations").at(-1);
  sendFile({ v: 1, type: "ready" });
  const until = async (ok) => {
    for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 100));
  };
  const generated = () => readFileSync(join(ws, "tb", "a_agent.svh"), "utf8") === text(4);
  G.watch.forEach((f) => f(uriOf(yaml))); // the configuration is found
  // the diagram hears of every change of state; the side bar only of the next check
  await until(() => fileStatus()?.genStale.length);
  const unseen = fileStatus()?.genStale;
  send({ v: 1, type: "action/request", action: "generate", args: {} });
  await until(() => generated() && !fileStatus().genStale.length);
  const before = fileStatus().genStale;
  writeFileSync(yaml, text(5));
  G.watch.forEach((f) => f(uriOf(yaml)));
  await until(() => fileStatus().genStale.length);
  const pushed = fileStatus();
  filePosts.length = 0;
  sendFile({ v: 1, type: "ready" });
  const opened = fileStatus();
  // "Open the configuration" pressed in the side bar, for a file that is there and
  // for an agent the saved bench does not have yet (it asks before generating)
  send({ v: 1, type: "action/request", action: "openConfiguration", args: { id: "agent:a", label: "a" } });
  await until(() => G.opened);
  const asked = G.shown.length;
  send({ v: 1, type: "action/request", action: "openConfiguration", args: { id: "agent:new", label: "new" } });
  await until(() => G.shown.length > asked);
  test("Open the configuration: the file at the user's empty section; asked first when it is not generated", () => {
    assert.deepEqual(G.opened, [["a_cfg.svh", 1]]);
    assert.equal(G.shown.length, asked + 1);
  });
  test("a bench generated outside this window: behind the configuration, so M", () => {
    assert.deepEqual(unseen, ["agent:a"]);
  });
  test("the Generate button, its notification unanswered: the next edit marks the blocks M", () => {
    assert.ok(generated(), "the generator ran");
    assert.ok(G.shown.length > 0, "the notification is shown");
    assert.deepEqual(before, []);
    assert.deepEqual(pushed.genStale, ["agent:a"]);
  });
  test("the diagram opened from the file gets the badges when it opens too", () => {
    assert.deepEqual(opened?.genStale, ["agent:a"]);
  });
}

console.log(`\ntest-genstate: ${passed} tests passed.`);
process.exit(0); // the host's watchers and timers
