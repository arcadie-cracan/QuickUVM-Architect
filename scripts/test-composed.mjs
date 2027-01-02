// Node tests for what the HOST says about a block another bench composes when one
// of the two has probes: the real ConfigService and Actions over a stub of `vscode`
// with files in memory (on disk, and open with unsaved edits). The pure rules are in
// test:yamlops / test:configcheck; what they are asked with is decided here.
//   npm run test:composed

import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";
import { askStub } from "./ask-stub.mjs";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-composed-"));
const G = (globalThis.__composed = {});
const stub = `
  const G = globalThis.__composed, path = require("path").posix;
  class EventEmitter { constructor() { this.l = []; this.event = (f) => { this.l.push(f); return { dispose() {} }; }; } fire(x) { this.l.forEach((f) => f(x)); } dispose() {} }
  const any = () => new Proxy(function () {}, {
    get: (t, k) => (k === "then" || typeof k === "symbol" ? undefined : (t[k] ??= any())),
    apply: () => any(), construct: () => any(), });
  const over = (known) => new Proxy(known, { get: (t, k) => (k in t ? t[k] : typeof k === "symbol" ? undefined : (t[k] = any())) });
  // one spelling on every platform: the service joins with the platform's own separator
  const file = (p) => { p = p.replace(/\\\\/g, "/"); return { fsPath: p, path: p, scheme: "file", toString: () => "file://" + p }; };
  G.file = file; G.changed = new EventEmitter(); G.closed = new EventEmitter();
  const read = (u) => { if (!(u.path in G.disk)) throw new Error("no such file " + u.path); return G.disk[u.path]; };
  // a document is open for the user only when the test opened it (G.open)
  const doc = (u) => G.open[u.path] ?? { uri: u, fileName: u.fsPath, isDirty: false, eol: 1, getText: () => read(u), positionAt: (o) => o, save: async () => true };
  G.type = (p, text) => { const u = file(p); G.open[p] = { uri: u, fileName: p, isDirty: text !== G.disk[p], eol: 1, getText: () => text, positionAt: (o) => o, save: async () => { G.disk[p] = text; return true; } }; G.changed.fire({ document: G.open[p] }); };
  G.close = (p) => { const d = G.open[p]; delete G.open[p]; G.closed.fire(d); };
  const say = (kind) => async (message, ...rest) => { const o = rest.find((r) => r && typeof r === "object") ?? {}; G.said.push({ kind, message, modal: !!o.modal }); return o.modal && G.answer ? rest.filter((r) => typeof r === "string")[0] : undefined; };
  const W = () => module.exports.window;
${askStub}  module.exports = {
    EventEmitter, Range: class { constructor(a, b) { this.a = a; this.b = b; } }, Position: class {}, RelativePattern: class { constructor(b, p) { this.pattern = p; } },
    Diagnostic: class { constructor(range, message, severity) { Object.assign(this, { range, message, severity }); } },
    DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 }, EndOfLine: { LF: 1, CRLF: 2 },
    WorkspaceEdit: class { constructor() { this.ops = []; } replace(u, r, t) { this.ops.push(["replace", u, r, t]); } createFile(u, o) { this.ops.push(["create", u, o]); } },
    Uri: { file, joinPath: (u, ...p) => file(path.join(u.path, ...p)), parse: file },
    l10n: { t: (s, ...a) => String(s).replace(/\\{(\\d+)\\}/g, (_, i) => a[i]) },
    window: over({
      showInformationMessage: say("info"), showWarningMessage: say("warning"), showErrorMessage: say("error"),
      createInputBox, createQuickPick,
      showInputBox: async (o) => { G.boxes.push(o.title); const v = G.typed ?? o.value, bad = o.validateInput?.(v); if (bad) { G.refused.push(bad); return undefined; } return v; },
      showQuickPick: async (items, o) => { G.lists.push({ title: o?.title, hint: o?.placeHolder, items: items.map((i) => (typeof i === "string" ? i : { label: i.label, detail: i.detail, picked: i.picked })) }); return o?.canPickMany ? items.filter((i) => i.picked || G.tickAll) : (G.pick && items.find((i) => G.pick.test(i.label ?? i))) || items[0]; },
      visibleTextEditors: [],
    }),
    workspace: over({
      workspaceFolders: [{ uri: file("/ws"), name: "ws", index: 0 }],
      get textDocuments() { return Object.values(G.open); },
      onDidChangeTextDocument: G.changed.event, onDidCloseTextDocument: G.closed.event,
      onDidChangeConfiguration: () => ({ dispose() {} }),
      getConfiguration: () => ({ get: (k, d) => (k in G.settings ? G.settings[k] : d), inspect: () => undefined, update: async () => undefined }),
      findFiles: async () => Object.keys(G.disk).filter((p) => p.endsWith(".quickuvm.yaml")).map(file),
      openTextDocument: async (u) => { read(u); return doc(u); },
      applyEdit: async (e) => { for (const [op, u, a, t] of e.ops) { if (op === "create") { G.disk[u.path] ??= Buffer.from(a.contents).toString("utf8"); continue; } const s = doc(u).getText(); G.type(u.path, s.slice(0, a.a) + t + s.slice(a.b)); } return true; },
      createFileSystemWatcher: () => { const on = () => ({ dispose() {} }); return { onDidCreate: on, onDidDelete: on, onDidChange: on, dispose() {} }; },
      fs: over({ stat: async (u) => read(u), readFile: async (u) => Buffer.from(read(u), "utf8") }),
    }),
  };
  Object.setPrototypeOf(module.exports, over({}));`;
const out = join(outDir, "host.cjs");
await esbuild.build({
  stdin: {
    contents: 'export { ConfigService } from "./src/config.ts"; export { Actions } from "./src/actions.ts"; export { parseQuvm, setGeneratorVersion } from "./src/yamlops.ts";',
    resolveDir: ".",
    loader: "ts",
  },
  outfile: out,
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
const { ConfigService, Actions, parseQuvm, setGeneratorVersion } = (await import(pathToFileURL(out))).default;
const model = JSON.parse(readFileSync("examples/model.json", "utf8"));

const SOC = `dut: { name: soc_top, clock: clk, reset: rst_n }
reset: { external: true }
agents:
  - name: dp
    interface: dp_if
    sequence_item: dp_item
    ports: { inputs: [ { name: din, width: 8 } ] }
`;
const PROBES = "probes:\n  - { name: pr, path: sum, width: 8 }\n";
const top = (...configs) =>
  `dut: { name: demo_top, combinational: true, reset: '' }\nlayout: packaged\nsubenvs:\n${configs.map((c, i) => `  - { name: b${i}, config: ${c} }\n`).join("")}`;
const S = "/ws/soc_top.quickuvm.yaml";
const T = "/ws/demo_top.quickuvm.yaml";

/** a workspace with these files, `active` chosen through the setting */
async function host(disk, active, settings = {}) {
  Object.assign(G, { disk, open: {}, said: [], boxes: [], lists: [], refused: [], typed: undefined, pick: undefined, answer: false, tickAll: false });
  G.settings = { configFile: active, previewEdits: "never", ...settings };
  let shown = [];
  const log = { appendLine() {} };
  const cfg = new ConfigService(log, {
    clear: () => void (shown = []), delete: () => void (shown = []),
    set: (_, d) => void (shown = d ?? []),
  });
  cfg.setModel(model);
  await cfg.refresh();
  return {
    cfg,
    actions: new Actions(() => model, cfg, log, {}),
    all: (re) => shown.map((d) => d.message).filter((m) => re.test(m)),
    problems: () => shown.map((d) => d.message).filter((m) => /probes/.test(m)),
    settle: () => new Promise((r) => setTimeout(r, 350)), // the refresh is debounced
  };
}
const written = (p) => (G.open[p]?.getText() ?? G.disk[p] ?? "").includes("probes:");

let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.error(`  FAIL ${name}`);
    throw e;
  }
}

await test("Create probe on a composed block asks first; no answer, nothing written", async () => {
  const h = await host({ [S]: SOC, [T]: top("soc_top.quickuvm.yaml", "x.quickuvm.yaml") }, S);
  await h.actions.createProbe("demo_top.u_soc", "sum");
  assert.match(G.said[0]?.message ?? "", /Another bench composes this block/);
  assert.ok(G.said[0].modal);
  assert.deepEqual([G.boxes, written(S)], [[], false]);
  G.answer = true;
  await h.actions.createProbe("demo_top.u_soc", "sum");
  assert.ok(written(S));
  await h.settle();
  assert.equal(h.problems().length, 1, "and the block says it from then on");
});

await test("the parent that composes it is only in its editor (autoSaveConfig is off)", async () => {
  const alone = "dut: { name: demo_top, combinational: true, reset: '' }\n";
  const h = await host({ [S]: SOC + PROBES, [T]: alone }, S);
  assert.deepEqual(h.problems(), []);
  G.type(T, top("soc_top.quickuvm.yaml", "x.quickuvm.yaml"));
  await h.settle();
  assert.equal(h.problems().length, 1, "heard without saving the parent");
  await h.actions.createProbe("demo_top.u_soc", "sum");
  assert.match(G.said[0]?.message ?? "", /Another bench composes this block/);
  G.close(T); // its edits thrown away
  await h.settle();
  assert.deepEqual(h.problems(), []);
});

await test("a half-typed `subenvs:` in some other configuration changes nothing", async () => {
  for (const junk of ["subenvs:\n  -\n", "subenvs: 5\n", "subenvs: { a: 1 }\n"]) {
    const h = await host({ [S]: SOC, "/ws/other.quickuvm.yaml": junk }, S);
    await h.actions.createProbe("demo_top.u_soc", "sum");
    assert.ok(written(S), JSON.stringify(junk));
    assert.deepEqual(G.said.filter((m) => m.modal), []);
  }
});

await test("an active configuration the scan does not list is composed by nobody", async () => {
  const other = "dut: { name: z }\n";
  const h = await host({ "/ws/bench.yaml": SOC + PROBES, [T]: other, "/ws/z.quickuvm.yaml": other }, "/ws/bench.yaml");
  assert.deepEqual(h.problems(), []);
  await h.actions.createProbe("demo_top.u_soc", "sum");
  assert.deepEqual(G.said.filter((m) => m.modal), []);
});

await test("the top hears of its block's probes, whatever the block's file is called", async () => {
  const B = "/ws/blocks/soc.yaml";
  const h = await host({ [B]: SOC + PROBES, [T]: top("blocks/soc.yaml", "x.quickuvm.yaml") }, T);
  assert.equal(h.problems().length, 1);
  G.type(B, SOC);
  await h.settle();
  assert.deepEqual(h.problems(), []);
  G.close(B); // not saved: the file still has them
  await h.settle();
  assert.equal(h.problems().length, 1);
});

await test("Create subenv: a block with probes is in the list, not ticked, and says why", async () => {
  const A = "/ws/adder.quickuvm.yaml";
  const h = await host({ [S]: SOC, [A]: "dut: { name: adder, combinational: true, reset: '' }\n" + PROBES }, S);
  await h.actions.createSubenv("demo_top.u_soc", ["u_add", "u_inv"]);
  const [add, inv] = G.lists[0].items;
  assert.deepEqual([add.picked, inv.picked], [false, true]);
  assert.match(add.detail, /has probes \(pr\)/);
  assert.deepEqual((parseQuvm(G.open[S].getText()).subenvs ?? []).map((s) => s.name), ["u_inv"]);
  // ticked by hand all the same: refused, and nothing is written
  const g = await host({ [S]: SOC, [A]: "dut: { name: adder }\n" + PROBES }, S);
  G.tickAll = true;
  await g.actions.createSubenv("demo_top.u_soc", ["u_add", "u_inv"]);
  assert.match(G.said.at(-1).message, /adder\.quickuvm\.yaml has probes \(pr\)/);
  assert.deepEqual([Object.keys(G.open), Object.keys(G.disk).length], [[], 2]);
});

await test("Compose into parent bench: said before the parent's file exists", async () => {
  const C = "/ws/chan.quickuvm.yaml";
  const h = await host({ [C]: "dut: { name: chan, clock: clk, reset: rst_n }\n" + PROBES }, C);
  G.answer = true;
  await h.actions.composeIntoParent("demo_top.u_soc.g_ch[0].u_ch");
  assert.match(G.said.at(-1).message, /chan\.quickuvm\.yaml has probes \(pr\)/);
  assert.deepEqual(Object.keys(G.disk), [C]);
  assert.equal(h.cfg.configUri.path, C, "and the block's configuration is still the active one");
});

await test("quick-uvm 1.14.0 carries the blocks' probes: nothing is asked, refused or left out", async () => {
  setGeneratorVersion("1.14.0");
  try {
    const h = await host({ [S]: SOC, [T]: top("soc_top.quickuvm.yaml", "x.quickuvm.yaml") }, S);
    await h.actions.createProbe("demo_top.u_soc", "sum");
    assert.deepEqual(G.said.filter((m) => m.modal), []);
    assert.ok(written(S));
    await h.settle();
    assert.deepEqual(h.problems(), []);
    const A = "/ws/adder.quickuvm.yaml";
    const g = await host({ [S]: SOC, [A]: "dut: { name: adder, combinational: true, reset: '' }\n" + PROBES }, S);
    await g.actions.createSubenv("demo_top.u_soc", ["u_add", "u_inv"]);
    assert.deepEqual(G.lists[0].items.map((i) => i.picked), [true, true]);
    assert.doesNotMatch(G.lists[0].items[0].detail ?? "", /probes/);
    assert.deepEqual(parseQuvm(G.open[S].getText()).subenvs.map((s) => s.name), ["u_add", "u_inv"]);
    const C = "/ws/chan.quickuvm.yaml";
    // an instance's parameters can change a width, and the probe's is a number: said
    const p = await host({ [S]: SOC, [C]: "dut: { name: chan, clock: clk, reset: rst_n }\n" + PROBES }, S);
    await p.actions.createSubenv("demo_top.u_soc", ["g_ch[0].u_ch", "u_inv"]);
    const chan = G.lists[0].items.find((i) => /has probes|its probes/.test(i.detail ?? ""));
    assert.match(chan?.detail ?? "(no note)", /params: \{.*\}.* • its probes keep the widths of its configuration: pr/);
    assert.equal(chan.picked, true);
    const c = await host({ [C]: "dut: { name: chan, clock: clk, reset: rst_n }\n" + PROBES }, C);
    G.answer = true;
    await c.actions.composeIntoParent("demo_top.u_soc.g_ch[0].u_ch");
    assert.ok(!G.said.some((m) => /has probes/.test(m.message)), G.said.map((m) => m.message).join("\n"));
    assert.match(G.said.at(-1).message, /belong to its own config/, "on to the parent's configuration");
  } finally {
    setGeneratorVersion(null);
  }
});

await test("composing a bench that declares no `analysis:` says what goes with it, before and after", async () => {
  const h = await host({ [S]: SOC }, S);
  G.settings.previewEdits = "never";
  await h.actions.createSubenv("demo_top.u_soc", ["u_add", "u_inv"]);
  assert.match(G.lists[0].hint, /does not have the scoreboard and coverage quick-uvm adds by itself/);
  assert.match(G.said.at(-1).message, /quick-uvm added by itself to this bench are gone/);
  // nothing is inferred on a bench that says what it has
  const d = await host({ [S]: SOC + "analysis: {}\n" }, S);
  await d.actions.createSubenv("demo_top.u_soc", ["u_add", "u_inv"]);
  assert.match(G.lists[0].hint, /Confirm the subenvs to add/);
  assert.doesNotMatch(G.said.at(-1).message, /by itself/);
});

await test("a wire that leaves a block's reset undriven is a warning, and stays one on the top", async () => {
  const U = "/ws/a.quickuvm.yaml", V = "/ws/b.quickuvm.yaml";
  const block = (name, more = "", own = "") =>
    `dut: { name: ${name}, clock: clk, reset: rst_n }\n${more}agents:\n  - name: ${name}_a\n    ports: { inputs: [ { name: i }${own} ], outputs: [ { name: q } ] }\n`;
  const text = top("a.quickuvm.yaml", "b.quickuvm.yaml");
  const h = await host({ [T]: text, [U]: block("a", "reset: { external: true }\n"), [V]: block("b", "", ", { name: rst_n }") }, T);
  assert.deepEqual(h.all(/never reset/), []);
  await h.actions.addConnection("b0.q", "b1.i");
  assert.equal(parseQuvm(G.open[V].getText()).agents[0].active, false);
  assert.equal(G.said.at(-1).kind, "warning");
  assert.match(G.said.at(-1).message, /The DUT of block "b1" is never reset: its reset "rst_n" is a port of agent "b_a"/);
  assert.equal(h.all(/The DUT of block "b1" is never reset/).length, 1);
  // connected: a message, and no finding
  await h.actions.addConnection("b0.q", "b1.rst_n");
  assert.equal(G.said.at(-1).kind, "info");
  assert.deepEqual(h.all(/never reset/), []);
});

await test("a scoreboard is deleted by its own entry: the box pressed, not the first of its name", async () => {
  const sbs = "analysis:\n  scoreboards:\n    - { name: x, source: cmd, monitor: rsp }\n    - { name: x, source: b0.a, monitor: b1.b }\n    - { name: e2e, source: b0.a, monitor: b1.b }\n";
  const text = top("a.quickuvm.yaml", "b.quickuvm.yaml") + "agents: [ { name: cmd }, { name: rsp } ]\n" + sbs;
  const names = () => parseQuvm(G.open[T].getText()).analysis.scoreboards.map((s) => `${s.name}:${s.source}`);
  for (const [id, name, left] of [
    ["xsb:e2e", "e2e", ["x:cmd", "x:b0.a"]],
    ["xsb:x", "x", ["x:cmd", "e2e:b0.a"]],
    ["sb:x", "x", ["x:b0.a", "e2e:b0.a"]],
  ]) {
    const h = await host({ [T]: text }, T);
    G.answer = true;
    await h.actions.deleteComponent("scoreboard", name, undefined, id);
    assert.deepEqual(names(), left, id);
  }
  const h = await host({ [T]: text }, T);
  await h.actions.renameComponent("scoreboard", "x", "y", undefined, "xsb:x");
  assert.deepEqual(names(), ["x:cmd", "y:b0.a", "e2e:b0.a"]);
  await h.actions.editScoreboard("e2e", "source", "b1.b");
  await h.actions.editScoreboard("e2e", "monitor", "b0.a");
  assert.equal(names()[2], "e2e:b1.b");
});

await test("1.13.0: the name boxes judge what the gesture will write", async () => {
  const agents = "agents:\n  - { name: a, ports: { inputs: [ { name: x } ] } }\n  - { name: b, ports: { inputs: [ { name: y }, { name: copy } ] } }\n";
  const text = `dut: { name: soc_top, reset: '' }\n${agents}tests: [ { name: t0 } ]\nanalysis: { coverage: [ a ] }\n`;
  // the scoreboard compares the item of its monitor: `copy` of the source is free
  const h = await host({ [S]: text }, S);
  G.pick = /^(a|In order)/;
  await h.actions.addScoreboard("b");
  assert.deepEqual(G.refused, []);
  assert.deepEqual(parseQuvm(G.open[S].getText()).analysis.scoreboards, [{ name: "sbd", source: "b", monitor: "a" }]);
  G.typed = "run";
  await h.actions.addTest();
  assert.match(G.refused.at(-1), /^The test "run" has a name that every test has/, "in the words that are translated");
  // a composition's base test has no variable `factory`
  const c = await host({ [T]: top("a.quickuvm.yaml", "b.quickuvm.yaml") + "tests: [ { name: t0 } ]\n" }, T);
  G.typed = "factory";
  await c.actions.addTest();
  assert.deepEqual(G.refused, []);
});

await test("1.13.0: what the messages say of a composed block, and of an older quick-uvm", async () => {
  const B = "/ws/a.quickuvm.yaml";
  const block = "dut: { name: soc_top, reset: '' }\nclock: { period: 2, drive_offset_pct: 80 }\nagents: [ { name: a, ports: { inputs: [ { name: x } ] } } ]\ntests: [ { name: run } ]\n";
  const h = await host({ [B]: block, [T]: top("a.quickuvm.yaml", "a.quickuvm.yaml") }, B);
  const [late] = h.all(/full period/);
  assert.doesNotMatch(late, /write it in ps/, "the other blocks have their unit");
  const [test] = h.all(/The test "run"/);
  assert.match(test, /quick-uvm 1\.13\.0 refuses the configuration; an older one generates it/, "the version is not known here");
  const alone = await host({ [B]: block }, B);
  assert.match(alone.all(/full period/)[0], /or write it in ps/);
});

console.log(`\ntest-composed: ${passed} tests passed.`);
process.exit(0);
