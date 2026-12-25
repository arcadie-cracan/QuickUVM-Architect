// Node tests for the pure generation-state detector (src/genstate.ts): the
// `quick-uvm manifest` element→files map + the files present on disk + the
// per-element "generated from this config hash" records -> the `missing` (absent)
// and `stale` (generated from a different config) element-id sets. No DOM, no vscode.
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
  ownerToNodeId,
  classify,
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
  for (const o of ["aggregate", "test:t1", "register_model", "vip"]) {
    assert.equal(ownerToNodeId(o), null, o);
  }
});

test("classify: a missing file -> `missing`; all present & same hash -> generated", () => {
  const m = manifest([
    el("agent:cmd", ["a", "b"]),
    el("scoreboard:sbd", ["c"]),
  ]);
  const present = new Set(["a", "b"]); // c absent
  const gen = new Map([["agent:cmd", "H1"]]); // generated from the current config
  const { missing, stale } = classify(m, present, gen, "H1");
  assert.deepEqual([...missing], ["sb:sbd"]);
  assert.equal(stale.size, 0); // agent:cmd present & same hash -> generated
});

test("classify: all present but generated from another config hash -> `stale`", () => {
  const m = manifest([el("agent:cmd", ["a", "b"])]);
  const present = new Set(["a", "b"]);
  const { missing, stale } = classify(m, present, new Map([["agent:cmd", "OLD"]]), "H1");
  assert.equal(missing.size, 0);
  assert.deepEqual([...stale], ["agent:cmd"]);
});

test("classify: regenerating clears `stale` even if no file content changed", () => {
  // the bug this design fixes: quick-uvm does not rewrite unchanged files, so an
  // mtime-based check latched `stale` forever. Re-recording the hash clears it.
  const m = manifest([el("agent:cmd", ["a"])]);
  const present = new Set(["a"]);
  assert.deepEqual([...classify(m, present, new Map([["agent:cmd", "OLD"]]), "H1").stale], [
    "agent:cmd",
  ]);
  const after = classify(m, present, new Map([["agent:cmd", "H1"]]), "H1"); // markGenerated
  assert.equal(after.stale.size, 0);
});

test("classify: no record for an element -> never claimed stale", () => {
  // generated outside the extension (CLI): we cannot know, so we do not badge it
  const m = manifest([el("agent:cmd", ["a"])]);
  const { missing, stale } = classify(m, new Set(["a"]), new Map(), "H1");
  assert.equal(missing.size, 0);
  assert.equal(stale.size, 0);
});

test("classify: aggregate/test owners are ignored even if missing", () => {
  const m = manifest([el("aggregate", ["x"]), el("test:t1", ["y"])]);
  const { missing, stale } = classify(m, new Set(), new Map(), "H1"); // both absent
  assert.equal(missing.size, 0);
  assert.equal(stale.size, 0);
});

test("classify: vseqs collapse onto vsqr — missing wins over stale", () => {
  const m = manifest([el("vseq:a", ["a"]), el("vseq:b", ["b"])]);
  // a is stale (old hash), b is missing -> vsqr should be MISSING, not stale
  const gen = new Map([["vsqr", "OLD"]]);
  const { missing, stale } = classify(m, new Set(["a"]), gen, "H1");
  assert.deepEqual([...missing], ["vsqr"]);
  assert.equal(stale.size, 0);
});

test("declaredElements: mirrors the tree's nodes, from the IN-MEMORY config", () => {
  assert.deepEqual(declaredElements({}), []);
  // OWNER ids, the vocabulary the manifest speaks
  assert.deepEqual(
    declaredElements({
      dut: { name: "soc" },
      agents: [{ name: "cmd" }, { name: "rsp" }, {}],
      analysis: { scoreboards: [{ name: "sbd", source: "cmd" }, { source: "rsp" }] },
      probes: [{ name: "p" }],
    }).sort(),
    // the automatic virtual sequence is the manifest's `vseq:<dut>_vseq`
    ["agent:cmd", "agent:rsp", "scoreboard:sbd", "scoreboard:sbd", "probes", "vseq:soc_vseq"].sort()
  );
  // vsqr: an explicit vseq naming a real agent, else the auto vseq at >= 2 active
  const hasVseq = (cfg) => declaredElements(cfg).some((o) => o.startsWith("vseq:"));
  assert.deepEqual(
    declaredElements({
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
      new Map(),
      "H",
      declaredElements(cfg)
    ).unsaved;
  // flat, automatic: the saved, generated bench has no ●
  const flat = { dut: { name: "duo" }, agents: [{ name: "a" }, { name: "b" }] };
  assert.equal(
    vsqrUnsaved(flat, ["agent:a", "agent:b", "vseq:duo_vseq"]).size,
    0,
    "the automatic vseq is `vseq:<dut>_vseq` in the manifest"
  );
  assert.deepEqual(
    declaredElements({ agents: [{ name: "a" }, { name: "b" }] }),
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
      assert.deepEqual(declaredElements(comp), [], `boundary agents are no owner (${ver})`);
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
      assert.deepEqual(declaredElements(withVseq), ["vseq:go"], `a declared vseq is an owner (${ver})`);
    }
    assert.equal(vsqrUnsaved(withVseq, ["vseq:go"]).size, 0);
    assert.deepEqual([...vsqrUnsaved(withVseq, [])], ["vsqr"], "…and ● until it is saved");
  } finally {
    setGeneratorVersion(null);
  }
  // an agent consumed by reference: its files are the VIP's, not this bench's
  assert.deepEqual(
    declaredElements({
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
  const gen = new Map([["agent:cmd", "H1"]]);
  const saved = classify(m, present, gen, "H1");
  assert.equal(saved.unsaved.size, 0);
  assert.equal(saved.missing.size, 0, "the saved state is clean");

  const dirty = classify(m, present, gen, "H1", ["agent:cmd", "vseq:v"]);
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
  const of = (present, hash = new Map(), declared = []) => classify(m, present, hash, "h2", declared);
  assert.deepEqual([...of(new Set()).missing].sort(), ["agent:jb", "agent:vip", "cov:jb"], "nothing generated yet");
  assert.ok(!of(new Set(["jb_cov.svh"])).missing.has("cov:jb"), "its file is there");
  assert.deepEqual([...of(all, new Map([["agent:jb", "h1"]])).stale].sort(), ["agent:jb", "cov:jb"]);
  assert.deepEqual([...of(all, new Map([["agent:jb", "h2"]])).stale], []);
  assert.deepEqual([...of(all, new Map(), ["agent:fresh"]).unsaved].sort(), ["agent:fresh", "cov:fresh"]);
});

test("classify: precedence is unsaved > missing > stale on a shared node", () => {
  // every vseq collapses onto the single `vsqr` node, so one node can qualify for
  // several states at once; the most urgent must win, or the badge understates it.
  const m = manifest([el("vseq:a", ["a"]), el("vseq:b", ["b"])]);
  // `a` is stale (old hash), `b` is missing (absent file), and a THIRD vseq is
  // declared but unsaved -> vsqr is UNSAVED. The node was already known, so this
  // only works because declarations are matched at OWNER level.
  const gen = new Map([["vsqr", "OLD"]]);
  const all = classify(m, new Set(["a"]), gen, "H1", ["vseq:a", "vseq:b", "vseq:c"]);
  assert.deepEqual([...all.unsaved], ["vsqr"]);
  assert.equal(all.missing.size, 0);
  assert.equal(all.stale.size, 0);
  // without the declaration it falls back to missing, still ahead of stale
  const noDecl = classify(m, new Set(["a"]), gen, "H1");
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

// The host's side, against a stub of `vscode`. A notification with a button that
// hides by itself never answers: "Generate testbench" waited for it before it
// recorded what was generated from, so no edit was ever marked M (the validation
// of Dec 2026). `generate` / `manifest` are run by node as files of the workspace.
{
  const ws = mkdtempSync(join(tmpdir(), "quickuvm-genflow-"));
  const yaml = join(ws, "b.quickuvm.yaml");
  mkdirSync(join(ws, "tb"));
  writeFileSync(yaml, "count: 4\n");
  writeFileSync(join(ws, "generate"), 'require("fs").writeFileSync("tb/a_agent.svh", "x");');
  writeFileSync(
    join(ws, "manifest"),
    `console.log(JSON.stringify({ version: "1", layout: "flat", kind: "bench", output_dir: "tb",
      elements: [{ owner: "agent:a", files: [{ file: "a_agent.svh", exists: true }] }] }));`
  );
  globalThis.__genflow = { ws, node: process.execPath, shown: 0 };
  const stub = `
    const G = globalThis.__genflow, fs = require("fs"), path = require("path");
    class EventEmitter { constructor() { this.l = []; this.event = (f) => { this.l.push(f); return { dispose() {} }; }; } fire(x) { this.l.forEach((f) => f(x)); } dispose() {} }
    const file = (p) => ({ fsPath: p, path: p, toString: () => "file:" + p });
    const ev = () => ({ dispose() {} });
    module.exports = {
      EventEmitter, RelativePattern: class {}, Uri: { file },
      l10n: { t: (s) => s },
      window: { showInformationMessage: () => { G.shown++; return new Promise(() => {}); }, showWarningMessage: async () => undefined, showErrorMessage: async () => undefined },
      commands: { executeCommand: async () => undefined },
      workspace: {
        workspaceFolders: [{ uri: file(G.ws) }],
        getConfiguration: () => ({ get: (k, d) => (k === "quickUvm" ? G.node : d) }),
        openTextDocument: async () => ({ isDirty: false }),
        createFileSystemWatcher: () => ({ onDidCreate: ev, onDidDelete: ev, onDidChange: ev, dispose() {} }),
        fs: { stat: async (u) => fs.statSync(u.fsPath), readFile: async (u) => fs.readFileSync(u.fsPath) },
      },
    };`;
  const flowFile = join(outDir, "flow.cjs");
  await esbuild.build({
    stdin: {
      contents:
        'export { Generator } from "./src/generate.ts"; export { GenStateService } from "./src/genstate-service.ts";',
      resolveDir: ".",
      loader: "ts",
    },
    outfile: flowFile,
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
  const { Generator, GenStateService } = (await import(pathToFileURL(flowFile))).default;
  const uri = { fsPath: yaml, toString: () => "file:" + yaml };
  const log = { appendLine() {}, show() {} };
  const store = new Map();
  const memento = { get: (k) => store.get(k), update: async (k, v) => void store.set(k, v) };
  const states = new GenStateService(log, memento);
  const gen = new Generator({ configUri: uri, lastOverlay: null }, log, { clear() {}, set() {} });
  await states.refresh(uri);
  const done = await Promise.race([
    gen.generate(),
    new Promise((r) => setTimeout(() => r("still waiting for the notification"), 8000)),
  ]);
  if (done === true) {
    await states.markGenerated("all"); // what the command does next
  }
  const fresh = [...states.stale];
  writeFileSync(yaml, "count: 5\n");
  await states.refresh(uri);
  const edited = [...states.stale];
  test("the bench counts as generated without an answer to the notification, and an edit marks it M", () => {
    assert.equal(done, true);
    assert.equal(globalThis.__genflow.shown, 1, "the notification is shown");
    assert.ok(readFileSync(join(ws, "tb", "a_agent.svh")), "the generator ran");
    assert.deepEqual(fresh, []);
    assert.deepEqual(edited, ["agent:a"]);
  });
}

console.log(`\ntest-genstate: ${passed} tests passed.`);
process.exit(0); // the unanswered race timer
