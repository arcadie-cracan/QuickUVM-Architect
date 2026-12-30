// The host's flows, on the whole extension over a stub of `vscode`
// (scripts/host-stub.mjs): which files a generation saves, what is said when Python
// or the top module is wrong, the pinned configuration, the commands of the palette
// and of a file's own editor. quick-uvm and the parser are small node programs of
// the workspace, so nothing here needs Python; what the REAL generator does with a
// composed block is `test:e2e`'s.
//   npm run test:host

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { start, until, wait } from "./host-stub.mjs";

let passed = 0;
const only = process.argv[2]; // a part of a test's name: that test alone
async function test(name, fn) {
  if (only && !name.includes(only)) {
    return;
  }
  await fn();
  console.log(`  ok  ${name}`);
  passed++;
}

const MODEL = readFileSync("examples/model.json", "utf8");
const SOC = "demo_top.u_soc"; // the module of the benches below, soc_top

/** a workspace with a parser that prints `model` (or fails with `parser`) and a
 *  quick-uvm that writes what it was given in tb/ */
async function open(files, { settings = {}, answer = {}, parser, folders, scripts = {}, ...rest } = {}) {
  const ws = realpathSync.native(mkdtempSync(join(tmpdir(), "quickuvm-ws-")));
  writeFileSync(join(ws, "soc.sv"), "// read by nobody: the parser is a stub\n");
  for (const [f, text] of Object.entries(files)) {
    mkdirSync(dirname(join(ws, f)), { recursive: true });
    writeFileSync(join(ws, f), text);
  }
  writeFileSync(join(ws, "parser.cjs"), parser ?? `console.log(${JSON.stringify(MODEL)});`);
  const list = `const fs = require("fs"); fs.appendFileSync("runs.txt", require("path").basename(process.argv[1]) + "\\n");`;
  writeFileSync(
    join(ws, "generate"),
    `${list} fs.mkdirSync("tb", { recursive: true });
     for (const f of fs.readdirSync(".")) if (f.endsWith(".yaml")) fs.copyFileSync(f, "tb/" + f);`
  );
  writeFileSync(join(ws, "status"), list);
  writeFileSync(join(ws, "resolve"), `${list} process.exit(2);`);
  writeFileSync(
    join(ws, "manifest"),
    `${list} console.log(JSON.stringify({ version: "1", layout: "flat", kind: "bench", output_dir: "tb",
      elements: [{ owner: "agent:x", files: [{ file: "x_agent.svh", exists: false }] }] }));`
  );
  const G = await start({
    ws,
    folders: folders?.(ws),
    settings: { top: "demo_top", quickUvm: process.execPath, python: process.execPath, previewEdits: "never", openYamlBeside: "never", ...settings },
    answer,
    asset: (p) => (p.includes("svmodel") ? join(ws, "parser.cjs") : join(process.cwd(), p)),
    ...rest,
  });
  G.at = (f) => join(ws, f);
  G.runs = () => (existsSync(join(ws, "runs.txt")) ? readFileSync(join(ws, "runs.txt"), "utf8").trim().split("\n") : []);
  return G;
}
const ready = (G) => until(() => G.posts.some((m) => m.type === "config/full") && G.runs().includes("manifest"), 15000);
const bench = (more = "") => `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n  - { name: x, ports: { inputs: [ { name: other } ] } }\n${more}`;
const composed = (...blocks) =>
  `project: { name: top }\nlayout: packaged\ndut: { name: soc_top, combinational: true, reset: '' }\nsubenvs:\n${blocks.map((b) => `  - { name: ${b}, config: ${b}.quickuvm.yaml }\n`).join("")}`;

await test("Generate saves the blocks the configuration composes, nested ones too, and no other file", async () => {
  const G = await open(
    {
      "top.quickuvm.yaml": composed("a", "mid"),
      "mid.quickuvm.yaml": composed("b", "top"), // a ring must not hang it
      "a.quickuvm.yaml": bench(),
      "b.quickuvm.yaml": bench(),
      "other.quickuvm.yaml": bench(),
    },
    { settings: { configFile: "top.quickuvm.yaml" }, answer: { message: (_, b) => (b.includes("Generate") ? "Generate" : undefined) } }
  );
  await ready(G);
  const edited = bench("# edited\n");
  for (const f of ["a", "b", "other"]) {
    G.doc(G.at(`${f}.quickuvm.yaml`)).set(edited);
  }
  await G.commands["quickuvm.generate"]();
  for (const f of ["a", "b"]) {
    assert.equal(readFileSync(G.at(`tb/${f}.quickuvm.yaml`), "utf8"), edited, `${f}: what the editor shows is what was generated`);
  }
  assert.equal(G.doc(G.at("other.quickuvm.yaml")).isDirty, true, "a file of another bench is the user's");

  // a save that fails: nothing runs, and the file is named
  G.doc(G.at("b.quickuvm.yaml")).set(bench("# again\n"));
  G.doc(G.at("b.quickuvm.yaml")).refuseSave = true;
  const before = G.runs().filter((r) => r === "generate").length;
  assert.equal(await G.commands["quickuvm.generate"](), false);
  assert.match(G.said.at(-1), /^error: .*b\.quickuvm\.yaml could not be saved/);
  assert.equal(G.runs().filter((r) => r === "generate").length, before);

  // the block itself is the active configuration: its bench alone
  G.doc(G.at("b.quickuvm.yaml")).refuseSave = false;
  G.doc(G.at("a.quickuvm.yaml")).set(bench("# mine\n"));
  G.settings.configFile = "a.quickuvm.yaml";
  G.changedCfg.fire({ affectsConfiguration: (s) => s === "quickuvm" || s === "quickuvm.configFile" });
  await wait(600);
  await G.commands["quickuvm.generate"]();
  assert.equal(G.doc(G.at("a.quickuvm.yaml")).isDirty, false);
  assert.equal(G.doc(G.at("b.quickuvm.yaml")).isDirty, true);
});

await test("no Python: one message, about Python; the compilation is not blamed", async () => {
  const none = await open({}, { settings: { python: "no-such-python" } });
  await until(() => none.said.length);
  await wait(400);
  assert.equal(none.said.length, 1, none.said.join("\n"));
  assert.match(none.said[0], /cannot start "no-such-python"/);
  // a Windows without Python has the Store's alias: it starts, and exits with 9009.
  // (Elsewhere an exit code has 8 bits: the case does not exist.)
  if (process.platform === "win32") {
    const alias = await open({}, { parser: 'console.error("Python was not found; run without arguments to install"); process.exit(9009);' });
    await until(() => alias.said.length);
    await wait(400);
    assert.equal(alias.said.length, 1, alias.said.join("\n"));
    assert.match(alias.said[0], /cannot start .*Open Settings/);
  }
});

await test("a top module that does not exist: the reason, not an empty Problems panel", async () => {
  const fail = (text) => `process.stderr.write(${JSON.stringify(text)}); process.exit(1);`;
  const G = await open({}, { parser: fail("error: 'sco' is not a valid top-level module\nerror: the compilation has 1 error(s)\n") });
  await until(() => G.said.length);
  assert.match(G.said[0], /could not be read — 'sco' is not a valid top-level module$/);
  // said once, not after every save
  const run = async () => {
    const ran = G.log.length;
    G.changedCfg.fire({ affectsConfiguration: (s) => s === "quickuvm" });
    await until(() => G.log.slice(ran).some((l) => /exited with code/.test(l)));
    await wait(100);
  };
  await run();
  assert.equal(G.said.length, 1);
  // an error with a place in a source is in Problems, and the message sends there
  writeFileSync(G.at("parser.cjs"), fail("a.sv:3:7: error: expected ')'\n"));
  await run();
  assert.equal(G.said.length, 2);
  assert.match(G.said[1], /compilation failed \(1 error\) - see the Problems panel/);
  assert.equal([...G.diags.quickuvm.values()].flat().length, 1);
  // the design was read in between: the same reason is news again, and the diagram
  // that keeps the last model says it too
  const good = async () => {
    writeFileSync(G.at("parser.cjs"), `console.log(${JSON.stringify(MODEL)});`);
    const ran = G.log.length;
    G.changedCfg.fire({ affectsConfiguration: (s) => s === "quickuvm" });
    await until(() => G.log.slice(ran).some((l) => l.includes("model OK")));
  };
  await good();
  await Promise.race([G.commands["quickuvm.openSymbolView"](SOC), wait(500)]);
  G.panelSend({ v: 1, type: "ready" });
  for (const n of [3, 4]) {
    writeFileSync(G.at("parser.cjs"), fail("error: 'sco' is not a valid top-level module\n"));
    await run();
    assert.equal(G.said.length, n);
    assert.match(G.said.at(-1), /could not be read — 'sco' is not a valid/);
    assert.equal(G.panelPosts.filter((m) => m.type === "model/stale").at(-1).reason, "'sco' is not a valid top-level module");
    await good();
  }
});

await test("a configuration's own editor: Generate runs, or says whose the generation is", async () => {
  const G = await open({ "a.quickuvm.yaml": bench(), "b.quickuvm.yaml": bench() }, { settings: { configFile: "a.quickuvm.yaml" } });
  await ready(G);
  const other = G.openFile(G.at("b.quickuvm.yaml"));
  G.act("generate", {}, other.send);
  await until(() => G.said.length);
  assert.match(G.said.at(-1), /works on the active configuration, and this file is not it\.  \[Choose Active Config\]/);
  assert.ok(!G.runs().includes("generate"));
  const own = G.openFile(G.at("a.quickuvm.yaml"));
  G.answer.message = (_, b) => (b.includes("Generate") ? "Generate" : undefined);
  G.act("generate", {}, own.send);
  await until(() => G.runs().includes("generate"));
  assert.ok(G.runs().includes("generate"));
  const said = G.said.length;
  G.act("createSubenv", {}, own.send);
  await wait(50);
  assert.match(G.said.slice(said).join("\n"), /this editor shows the file only/);
});

await test("Choose Active Config with two folders open: the setting names the file", async () => {
  const G = await open(
    { "a.quickuvm.yaml": bench(), "a2.quickuvm.yaml": bench() },
    {
      folders: (ws) => [ws, mkdtempSync(join(tmpdir(), "quickuvm-second-"))],
      answer: { pick: (items) => items.find((i) => i.label === "a2.quickuvm.yaml") },
    }
  );
  await ready(G);
  await G.commands["quickuvm.chooseConfig"]();
  await wait(500);
  assert.equal(G.settings.configFile, "a2.quickuvm.yaml");
  assert.equal(basename(G.posts.filter((m) => m.type === "config/full").at(-1).configPath), "a2.quickuvm.yaml");
  assert.deepEqual(G.said, []);
});

await test("Choose Active Config with a folder of the first one open too: the setting is read from the first", async () => {
  const G = await open(
    { "a.quickuvm.yaml": bench(), "tb2/b.quickuvm.yaml": bench() },
    { folders: (ws) => [ws, join(ws, "tb2")], answer: { pick: (items) => items.find((i) => i.label === "b.quickuvm.yaml") } }
  );
  await ready(G);
  await G.commands["quickuvm.chooseConfig"]();
  await wait(500);
  assert.equal(G.settings.configFile, "tb2/b.quickuvm.yaml");
  assert.deepEqual(G.said, []);
});

await test("the pinned configuration is renamed: said once, and another one of the folder is used", async () => {
  const G = await open({ "a.quickuvm.yaml": bench(), "z.quickuvm.yaml": bench() }, { settings: { configFile: "z.quickuvm.yaml" } });
  await ready(G);
  assert.deepEqual(G.said, []);
  renameSync(G.at("z.quickuvm.yaml"), G.at("bench.quickuvm.yaml"));
  delete G.docs[G.at("z.quickuvm.yaml")];
  G.fire("delete", G.file(G.at("z.quickuvm.yaml")));
  G.fire("create", G.file(G.at("bench.quickuvm.yaml")));
  await until(() => G.said.length);
  await wait(500);
  assert.equal(G.said.length, 1, G.said.join("\n"));
  assert.match(G.said[0], /quickuvm\.configFile setting names z\.quickuvm\.yaml, which does not exist.*\[Choose Active Config\]/);
  assert.equal(basename(G.posts.filter((m) => m.type === "config/full").at(-1).configPath), "a.quickuvm.yaml");
  // the file is back (a branch changed and changed back): it is the active one again
  renameSync(G.at("bench.quickuvm.yaml"), G.at("z.quickuvm.yaml"));
  G.fire("create", G.file(G.at("z.quickuvm.yaml")));
  await until(() => basename(G.posts.filter((m) => m.type === "config/full").at(-1).configPath) === "z.quickuvm.yaml", 5000);
  assert.equal(basename(G.posts.filter((m) => m.type === "config/full").at(-1).configPath), "z.quickuvm.yaml");
});

await test("Ignore the selected ports: the DUT's own ports, and nothing else that is selected", async () => {
  const G = await open({ "soc.quickuvm.yaml": bench() });
  await ready(G);
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  await Promise.race([G.commands["quickuvm.openSymbolView"](SOC), wait(500)]);
  const press = async (view, ids) => {
    G.said.length = 0;
    G.panelSend({ v: 1, type: "nav/drill", instancePath: view, mode: "symbol" });
    G.panelSend({ v: 1, type: "select/changed", ids });
    await wait(50);
    await Promise.race([G.commands["quickuvm.ignoreSelection"](), wait(300)]);
    await wait(100);
    return G.said.join("\n");
  };
  assert.match(await press(`${SOC}.u_inv`, ["<port>.din"]), /the configured DUT is "soc_top", but the current view shows "inverter"/);
  assert.match(await press(SOC, ["u_inv"]), /select ports of the DUT first/);
  assert.match(await press("tb:soc.quickuvm.yaml", ["agent:x"]), /select ports of the DUT first/);
  assert.equal(doc.getText(), bench(), "nothing was written");
  assert.equal(await press(SOC, ["<port>.din", "u_inv"]), "");
  assert.match(doc.getText(), /unverified_ports:\s*(\[ din \]|- din)/);
});

await test("the output folder changed: the badges watch the new one", async () => {
  const G = await open({ "soc.quickuvm.yaml": bench() });
  await ready(G);
  const watched = () => G.watch.filter((w) => w.g === "**" && !w.gone).map((w) => basename(String(w.base)));
  assert.deepEqual(watched(), ["tb"]);
  G.settings.outputDir = "sim";
  G.changedCfg.fire({ affectsConfiguration: (s) => s === "quickuvm" || s === "quickuvm.outputDir" });
  await until(() => watched().includes("sim"), 5000);
  assert.deepEqual(watched(), ["sim"]);
});

await test("unsaved edits start no manifest: the file on the disk has not moved", async () => {
  const G = await open({ "soc.quickuvm.yaml": bench() });
  await ready(G);
  mkdirSync(G.at("tb"));
  await wait(500);
  const count = () => G.runs().filter((r) => r === "manifest").length;
  const before = count();
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  for (const n of [1, 2, 3]) {
    doc.set(bench(`  - { name: y${n} }\n`));
    await wait(350); // past the debounce
  }
  await wait(500);
  assert.equal(count(), before);
  const badges = G.posts.filter((m) => m.type === "config/full").at(-1);
  assert.equal(badges.config.agents.at(-1).name, "y3", "the edits were seen");
  // the save: what a generation would change is asked before anything else runs
  writeFileSync(G.at("tb/x_agent.svh"), "");
  const asked = G.runs().length;
  await doc.save();
  await until(() => G.runs().length > asked, 5000);
  assert.deepEqual(G.runs().slice(asked), ["status"]);
  G.fire("change", doc.uri); // the file watcher's word, later
  await until(() => count() > before, 5000);
  await wait(500);
  assert.equal(count(), before + 1, "the save asks for the list once");
  assert.equal(G.runs().slice(asked).filter((r) => r === "status").length, 1, "and what would change once");
});

await test("a quick-uvm that is not on the PATH is not looked for again until something changes", async () => {
  const G = await open(
    { "soc.quickuvm.yaml": bench() },
    { settings: { quickUvm: "no-such-quick-uvm" }, answer: { message: (_, b) => (b.includes("Generate") ? "Generate" : undefined) } }
  );
  await until(() => G.log.some((l) => /--version/.test(l)), 15000);
  await wait(1500); // what else the opening runs
  const looked = () => G.spawned.filter((c) => c === "no-such-quick-uvm").length;
  const once = looked();
  assert.ok(once >= 1);
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  const programs = G.spawned.length;
  doc.set(bench("# an edit\n"));
  await doc.save();
  G.fire("change", doc.uri);
  await until(() => G.spawned.length > programs + 1, 5000);
  await wait(300);
  assert.ok(G.spawned.length > programs + 1, "the save ran the generator's commands");
  assert.equal(looked(), once);
  G.said.length = 0;
  await G.commands["quickuvm.generate"]();
  // `node -c …` is no Python: the fallback was tried, and its answer is shown
  assert.ok(G.log.some((l) => l.startsWith("[generate] fallback: ")), G.log.join("\n"));
  assert.match(G.said.at(-1), /quick-uvm failed/);
  // installed meanwhile: a generation looks for the command again
  G.settings.quickUvm = process.execPath;
  await G.commands["quickuvm.generate"]();
  assert.ok(G.runs().includes("generate"));
});

console.log(`\ntest-host: ${passed} tests passed.`);
process.exit(0); // the watchers and timers of the hosts
