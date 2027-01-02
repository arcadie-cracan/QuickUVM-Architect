// The host's flows, on the whole extension over a stub of `vscode`
// (scripts/host-stub.mjs): which files a generation saves, what is said when Python
// or the top module is wrong, the pinned configuration, the commands of the palette
// and of a file's own editor. quick-uvm and the parser are small node programs of
// the workspace, so nothing here needs Python; what the REAL generator does with a
// composed block is `test:e2e`'s.
//   npm run test:host

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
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
  // a quick-uvm before `describe` (not in runs.txt: it runs nothing)
  writeFileSync(join(ws, "describe"), `require("fs").appendFileSync("refused.txt", "describe\\n"); console.error("Error: No such command 'describe'."); process.exit(2);`);
  writeFileSync(
    join(ws, "manifest"),
    `${list} console.log(JSON.stringify({ version: "1", layout: "flat", kind: "bench", output_dir: "tb",
      elements: [{ owner: "agent:x", files: [{ file: "x_agent.svh", exists: false }] }] }));`
  );
  for (const [f, text] of Object.entries(scripts)) {
    writeFileSync(join(ws, f), `${list} ${text}`);
  }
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
const ready = (G) => until(() => G.posts.some((m) => m.type === "config/full") && G.runs().some((r) => r === "manifest" || r === "describe"), 15000);
const bench = (more = "") => `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n  - { name: x, ports: { inputs: [ { name: other } ] } }\n${more}`;
const composed = (...blocks) =>
  `project: { name: top }\nlayout: packaged\ndut: { name: soc_top, combinational: true, reset: '' }\nsubenvs:\n${blocks.map((b) => `  - { name: ${b.toLowerCase()}, config: ${b}.quickuvm.yaml }\n`).join("")}`;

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

// a quick-uvm that lists and writes one file per agent of every SAVED configuration,
// and a package that names them all; `--only` as the real one
const PER_AGENT = {
  manifest: `const of = (f) => [...fs.readFileSync(f, "utf8").matchAll(/^  - \\{ name: (\\w+), ports/gm)].map((m) => m[1]);
    const names = fs.readdirSync(".").filter((f) => f.endsWith(".quickuvm.yaml")).flatMap(of);
    const file = (f) => ({ file: f, exists: fs.existsSync("tb/" + f) });
    console.log(JSON.stringify({ version: "1", layout: "flat", kind: "bench", output_dir: "tb", elements: [
      ...names.map((n) => ({ owner: "agent:" + n, files: [file(n + "_agent.svh")] })), { owner: "aggregate", files: [file("env_pkg.sv")] }] }));`,
  generate: `fs.appendFileSync("args.txt", process.argv.slice(2).join(" ") + "\\n"); fs.mkdirSync("tb", { recursive: true });
    const names = fs.readdirSync(".").filter((f) => f.endsWith(".quickuvm.yaml")).flatMap((f) => [...fs.readFileSync(f, "utf8").matchAll(/^  - \\{ name: (\\w+), ports/gm)].map((m) => m[1]));
    const only = process.argv.flatMap((a, i) => (a === "--only" ? [process.argv[i + 1]] : []));
    const put = (f, t) => { if (!only.length || only.includes(f)) fs.writeFileSync("tb/" + f, t); };
    names.forEach((n) => put(n + "_agent.svh", "")); put("env_pkg.sv", names.join(" "));`,
};
const agent = (n) => `  - { name: ${n}, ports: { inputs: [ { name: p_${n} } ] } }\n`;
const yes = { message: (_, b) => (b.includes("Generate") ? "Generate" : undefined) };

await test("a block edited in its editor, then one element generated: no file is named that is not there", async () => {
  const one = (...names) => `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n${names.map(agent).join("")}`;
  const G = await open(
    { "top.quickuvm.yaml": composed("a", "b"), "a.quickuvm.yaml": one("a_a"), "b.quickuvm.yaml": one("b_a") },
    { settings: { configFile: "top.quickuvm.yaml" }, answer: yes, scripts: PER_AGENT }
  );
  await ready(G);
  const args = () => readFileSync(G.at("args.txt"), "utf8").trim().split("\n");
  const whole = () => {
    const named = readFileSync(G.at("tb/env_pkg.sv"), "utf8").split(" ");
    assert.deepEqual(named.filter((n) => !existsSync(G.at(`tb/${n}_agent.svh`))), []);
    return named;
  };
  const item = (n) => G.commands["quickuvm.generateItem"]({ id: `v:agent:${n}`, label: n });
  assert.equal(await G.commands["quickuvm.generate"](), true);
  G.doc(G.at("a.quickuvm.yaml")).set(one("a_a", "a_c"));
  await item("b_a");
  assert.ok(whole().includes("a_c"), "the block was saved");
  assert.ok(!args().at(-1).includes("--only"));
  assert.match(G.said.at(-1), /whole testbench was generated in .*, because the files of b_a need others/);
  // nothing else is short: that element's files and the shared ones, by the saved list
  G.doc(G.at("a.quickuvm.yaml")).set(one("a_a", "a_c", "a_d"));
  await item("a_d"); // new, never saved: its row is there
  assert.ok(whole().includes("a_d"));
  assert.match(args().at(-1), /--only a_d_agent\.svh --only env_pkg\.sv$/);
  assert.match(G.said.at(-1), /generated a_d\./);
  const runs = args().length;
  await item("nobody");
  assert.match(G.said.at(-1), /lists no files of its own for nobody/);
  assert.equal(args().length, runs);
});

// ... and one whose files follow the ports: an agent's file is its line of the YAML, the
// top names every port. `status` compares, as the real one does
const PORTS = (() => {
  const files = `const want = { "tb_top.sv": "" };
    for (const m of fs.readFileSync("soc.quickuvm.yaml", "utf8").matchAll(/^  - \\{ name: (\\w+), ports.*$/gm)) { want[m[1] + "_if.sv"] = m[0]; want["tb_top.sv"] += [...m[0].matchAll(/p_\\w+/g)].join(" ") + " "; }
    const only = process.argv.flatMap((a, i) => (a === "--only" ? [process.argv[i + 1]] : []));
    const has = (f) => fs.existsSync("tb/" + f);`;
  return {
    manifest: `${files} const el = (o, f) => ({ owner: o, files: [{ file: f, exists: has(f) }] });
      console.log(JSON.stringify({ version: "1", layout: "flat", kind: "bench", output_dir: "tb", elements: Object.keys(want).map((f) => el(f === "tb_top.sv" ? "aggregate" : "agent:" + f.slice(0, -6), f)) }));`,
    generate: `${files} fs.mkdirSync("tb", { recursive: true }); for (const f in want) if (!only.length || only.includes(f)) fs.writeFileSync("tb/" + f, want[f]);`,
    status: `${files} for (const f in want) if (has(f) && fs.readFileSync("tb/" + f, "utf8") !== want[f]) console.log("  " + f + "\\n      - differs (regen will overwrite it)");`,
  };
})();

await test("one element generated after an edit of ANOTHER: the top is not left with ports nobody has", async () => {
  const io = (n, ...p) => `  - { name: ${n}, ports: { inputs: [ ${p.map((x) => `{ name: p_${x} }`).join(", ")} ] } }\n`;
  const soc = (...agents) => `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n${agents.join("")}`;
  const G = await open({ "soc.quickuvm.yaml": soc(io("a", "a"), io("b", "b")) }, { scripts: PORTS, answer: yes });
  await ready(G);
  assert.equal(await G.commands["quickuvm.generate"](), true);
  const read = (f) => readFileSync(G.at(`tb/${f}`), "utf8");
  const item = (n) => G.commands["quickuvm.generateItem"]({ id: `v:agent:${n}`, label: n });
  G.doc(G.at("soc.quickuvm.yaml")).set(soc(io("a", "a", "new"), io("b", "b")));
  await item("b");
  assert.match(read("tb_top.sv"), /p_new/);
  assert.match(read("a_if.sv"), /p_new/, "the interface the top connects has the port");
  assert.match(G.said.at(-1), /whole testbench was generated in .*, because the files of b need others .* did not follow the configuration/);
  // its own edit: its own files, and no other
  G.doc(G.at("soc.quickuvm.yaml")).set(soc(io("a", "a", "new"), io("b", "b", "more")));
  await item("b");
  assert.match(G.said.at(-1), /generated b\./);
  assert.match(read("tb_top.sv"), /p_more/);
  // another file edited by hand while the top is as it should be: it is the user's
  writeFileSync(G.at("tb/a_if.sv"), "// mine");
  await item("b");
  assert.match(G.said.at(-1), /generated b\./);
  assert.equal(read("a_if.sv"), "// mine");
});

// the same quick-uvm with `describe`: the three answers in one, the changed files as data
const DESCRIBE = {
  ...PORTS,
  resolve: `throw new Error("not to be asked")`,
  // `locked` names a generated file that cannot be read
  describe: `${PORTS.manifest.replace("console.log(JSON.stringify(", "const manifest = ((").replace(/;\s*$/, ";")}
    const files = Object.keys(want).filter((f) => has(f) && fs.readFileSync("tb/" + f, "utf8") !== want[f]).map((f) => ({ file: f, state: "differs", found: { structure_changed: true, user_modified: ["mine"] } }));
    if (fs.existsSync("locked")) files.push({ file: fs.readFileSync("locked", "utf8"), state: "unreadable", error: "it cannot be read: Permission denied" });
    const first = /name: (\\w+), ports/.exec(fs.readFileSync("soc.quickuvm.yaml", "utf8"))[1];
    console.log(JSON.stringify({ version: "1", manifest, status: { generated: true, files },
      resolved: { version: fs.existsSync("version") ? fs.readFileSync("version", "utf8") : "1", dut: "soc_top", analysis: { mode: "implicit", scoreboards: [{ name: "sbd", source: first, origin: "inferred" }], coverage: [] }, tests: [], virtual_sequences: [], agents: [], guards: [] } }));`,
};

await test("a quick-uvm with `describe`: one process where there were three, and the same picture", async () => {
  const soc = (...agents) => `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n${agents.join("")}`;
  const G = await open({ "soc.quickuvm.yaml": soc(agent("a"), agent("b")) }, { scripts: DESCRIBE, answer: yes });
  await until(() => G.posts.some((m) => m.type === "config/full" && m.resolved), 15000);
  await wait(500);
  assert.deepEqual(G.runs(), ["describe"], "at the start");
  const own = G.openFile(G.at("soc.quickuvm.yaml")); // hears of every change of state
  await until(() => own.posts.some((m) => m.type === "status/decorations"), 3000);
  await wait(300);
  assert.deepEqual(G.runs(), ["describe"], "the file's own editor shares the answer");
  const last = (type) => own.posts.filter((m) => m.type === type).at(-1);
  const state = () => { const s = last("status/decorations"); return [s.genMissing, s.genStale].map((l) => [...l].sort().join()); };
  assert.equal(last("config/full").resolved.analysis.scoreboards[0].source, "a");
  const step = async (why, what, runs, want) => {
    const at = G.runs().length;
    await what();
    await until(() => G.runs().length >= at + runs.length && state().join("|") === want, 5000);
    await wait(700);
    assert.deepEqual(G.runs().slice(at), runs, why);
    assert.equal(state().join("|"), want, why);
  };
  await step("a generation", () => G.commands["quickuvm.generate"](), ["generate", "describe"], "|");
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  const save = async (text) => { doc.set(text); await doc.save(); G.fire("change", doc.uri); };
  // another port: the same files, two of them behind
  await step("a save", () => save(soc(agent("a").replace("p_a", "p_new"), agent("b"))), ["describe"], "|agent:a,env");
  // another agent, first in the list: other files, and another inferred source
  await step("a save with a new agent", () => save(soc(agent("c"), agent("a"), agent("b"))), ["describe"], "agent:c|env");
  assert.equal(last("config/full").resolved.analysis.scoreboards[0].source, "c");
  // a generated file edited by hand: only the folder has moved
  await step("a generated file", () => {
    writeFileSync(G.at("tb/b_if.sv"), "// by hand, outside the sections");
    G.watch.filter((w) => w.g === "**" && !w.gone).forEach((w) => w.change.forEach((h) => h(G.file(G.at("tb/b_if.sv")))));
  }, ["describe"], "agent:c|agent:b,env");
  await step("typing", () => doc.set(`${doc.getText()}# more\n`), [], "agent:c|agent:b,env");
  await doc.save();
  // one element: the list is asked for anew, whatever is known
  await wait(700);
  const at = G.runs().length;
  await G.commands["quickuvm.generateItem"]({ id: "v:agent:b", label: "b" });
  assert.deepEqual(G.runs().slice(at, at + 2), ["describe", "generate"]);
});

await test("a generated file that cannot be read: said, the others keep their badges, and it is asked about again", async () => {
  const soc = (...agents) => `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n${agents.join("")}`;
  const G = await open({ "soc.quickuvm.yaml": soc(agent("a"), agent("b")) }, { scripts: DESCRIBE, answer: yes });
  await ready(G);
  await G.commands["quickuvm.generate"]();
  await wait(700);
  writeFileSync(G.at("locked"), "b_if.sv");
  const own = G.openFile(G.at("soc.quickuvm.yaml"));
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  doc.set(soc(agent("a").replace("p_a", "p_new"), agent("b")));
  await doc.save();
  G.fire("change", doc.uri);
  const stale = () => [...(own.posts.filter((m) => m.type === "status/decorations").at(-1)?.genStale ?? [])].sort().join();
  await until(() => stale() === "agent:a,env", 5000);
  assert.equal(stale(), "agent:a,env");
  await until(() => G.log.some((l) => /it cannot be read: Permission denied/.test(l)), 3000);
  assert.ok(G.log.some((l) => /it cannot be read: Permission denied/.test(l)));
  await wait(700);
  // readable again: the same bytes, size and time
  rmSync(G.at("locked"));
  const at = G.runs().length;
  G.watch.filter((w) => w.g === "**" && !w.gone).forEach((w) => w.change.forEach((h) => h(G.file(G.at("tb/b_if.sv")))));
  await until(() => G.runs().length > at, 3000);
  await wait(700);
  assert.deepEqual(G.runs().slice(at), ["describe"]);
  // and answered in full: not once more
  G.watch.filter((w) => w.g === "**" && !w.gone).forEach((w) => w.change.forEach((h) => h(G.file(G.at("tb/b_if.sv")))));
  await wait(700);
  assert.deepEqual(G.runs().slice(at), ["describe"]);
});

await test("`describe` is asked of a quick-uvm from 1.14.0 on, and of an older one not once it is known", async () => {
  const soc = bench(agent("a"));
  const save = async (G, text) => {
    const at = G.runs().length;
    const doc = G.doc(G.at("soc.quickuvm.yaml"));
    doc.set(text);
    await doc.save();
    G.fire("change", doc.uri);
    await until(() => G.runs().length > at, 5000);
    await wait(900);
    return G.runs().slice(at).sort();
  };
  const N = await open({ "soc.quickuvm.yaml": soc, version: "1.14.0" }, { scripts: DESCRIBE });
  await ready(N);
  await wait(900); // the version is known from the answer
  assert.deepEqual(await save(N, `${soc}# edited\n`), ["describe"]);

  // the version comes from `resolve` here; what is asked before it is known is refused
  const old = `console.log(JSON.stringify({ version: "1.13.0", dut: "soc_top", analysis: { mode: "declared", scoreboards: [], coverage: [] }, tests: [], virtual_sequences: [], agents: [], guards: [] }));`;
  const O = await open({ "soc.quickuvm.yaml": soc }, { scripts: { ...PORTS, resolve: old } });
  await ready(O);
  await until(() => ["manifest", "resolve"].every((c) => O.runs().includes(c)), 10000); // (one after the other)
  await wait(900);
  const refused = () => readFileSync(O.at("refused.txt"), "utf8").trim().split("\n").length;
  assert.equal(refused(), 1);
  assert.deepEqual(await save(O, `${soc}# edited\n`), ["manifest", "resolve"]);
  assert.equal(refused(), 1, "known since: not asked, not even once more");
});

await test("`describe` is about the active configuration and its output folder, and no other", async () => {
  const other = `console.log(JSON.stringify({ version: "1", dut: "soc_top", analysis: { mode: "declared", scoreboards: [], coverage: [] }, tests: [], virtual_sequences: [], agents: [], guards: [] }));`;
  const G = await open(
    { "soc.quickuvm.yaml": bench(agent("a")), "two.quickuvm.yaml": bench(agent("b")) },
    { settings: { configFile: "soc.quickuvm.yaml" }, scripts: { ...DESCRIBE, resolve: other } }
  );
  await ready(G);
  await wait(900);
  assert.deepEqual(G.runs(), ["describe"]);
  G.openFile(G.at("two.quickuvm.yaml"));
  await until(() => G.runs().length > 1, 5000);
  await wait(700);
  assert.deepEqual(G.runs(), ["describe", "resolve"], "another file's bench is not in the output folder");
  G.settings.outputDir = "sim";
  G.changedCfg.fire({ affectsConfiguration: (s) => s === "quickuvm" || s === "quickuvm.outputDir" });
  await until(() => G.runs().length > 2, 5000);
  await wait(700);
  assert.deepEqual(G.runs(), ["describe", "resolve", "describe"], "another folder is another question");
});

await test("a `describe` that is not there, or that crashes: the three commands, as before", async () => {
  const G = await open({ "soc.quickuvm.yaml": bench() }, { scripts: PER_AGENT, answer: yes });
  await ready(G);
  await until(() => G.runs().includes("resolve"), 5000);
  const refused = () => readFileSync(G.at("refused.txt"), "utf8").trim().split("\n").length;
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  doc.set(bench("# edited\n"));
  await doc.save();
  G.fire("change", doc.uri);
  await until(() => G.runs().filter((r) => r === "manifest").length > 1, 5000);
  await wait(500);
  assert.equal(refused(), 1, "not asked for again");
  await G.commands["quickuvm.generate"]();
  await wait(700);
  assert.equal(refused(), 2, "after the user's own run: another quick-uvm may be there");
  await until(() => G.runs().includes("status"), 5000);
  assert.ok(G.runs().includes("status"));

  const crash = `console.error("Traceback (most recent call last):\\n  File x\\nKeyError: 1"); process.exit(1);`;
  const H = await open({ "soc.quickuvm.yaml": bench() }, { scripts: { ...PER_AGENT, describe: crash } });
  await ready(H);
  await until(() => H.runs().includes("resolve"), 5000);
  await wait(500);
  assert.deepEqual(H.runs().sort(), ["describe", "manifest", "resolve"]);
  const own = H.openFile(H.at("soc.quickuvm.yaml"));
  await until(() => own.posts.some((m) => m.type === "status/decorations"), 3000);
  assert.deepEqual(own.posts.filter((m) => m.type === "status/decorations").at(-1).genMissing, ["agent:x"]);
});

await test("a save typed over before its debounce: the badges and the ghosts are of the saved file", async () => {
  const G = await open({ "soc.quickuvm.yaml": bench() }, { scripts: PER_AGENT, answer: yes });
  await ready(G);
  await wait(600);
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  const y = bench(agent("y"));
  doc.set(y);
  await wait(400);
  const own = G.openFile(G.at("soc.quickuvm.yaml")); // hears of every change of state
  const unsaved = () => own.posts.filter((m) => m.type === "status/decorations").at(-1).genUnsaved;
  await until(() => unsaved().includes("agent:y"), 3000);
  assert.ok(unsaved().includes("agent:y"));
  const asked = G.runs().length;
  await doc.save();
  doc.set(`${y}# typing on\n`);
  G.fire("change", doc.uri);
  const since = (c) => G.runs().slice(asked).filter((r) => r === c).length;
  await until(() => since("manifest") && since("resolve"), 5000);
  await wait(400);
  doc.set(`${y}# typing on and on\n`);
  await wait(600);
  assert.deepEqual([since("manifest"), since("resolve")], [1, 1], "asked once, and not for the edits after");
  doc.set(`${y}${agent("z")}`);
  await wait(600);
  assert.ok(unsaved().includes("agent:z") && !unsaved().includes("agent:y"), unsaved().join());
});

await test("a file quick-uvm refuses: asked about once, not after every edit", async () => {
  for (const command of ["manifest", "describe"]) {
    const G = await open({ "soc.quickuvm.yaml": bench() }, { scripts: { [command]: `console.error("Error: refused"); process.exit(1);` } });
    await ready(G);
    await wait(600);
    const asked = G.runs().length;
    const doc = G.doc(G.at("soc.quickuvm.yaml"));
    for (const n of [1, 2, 3]) {
      doc.set(bench(`# ${n}\n`));
      await wait(350);
    }
    await wait(300);
    assert.deepEqual(G.runs().slice(asked), []);
    // one element asked for: quick-uvm's own reason, and nothing about its version
    await G.commands["quickuvm.generateItem"]({ id: "v:agent:x", label: "x" });
    assert.match(G.said.at(-1), /quick-uvm failed \(code 1\)/);
    assert.match(Object.values(G.diags).flatMap((m) => [...m.values()]).flat().map((d) => d.message).join(), /(^|,)refused$/);
    assert.ok(!G.runs().includes("generate"));
  }
});

await test("a quick-uvm that did not run has answered nothing: asked again for the same file", async () => {
  const gone = `console.error("ModuleNotFoundError: No module named 'quick_uvm'"); process.exit(1);`;
  for (const command of ["manifest", "describe"]) {
    const G = await open({ "soc.quickuvm.yaml": bench() }, { scripts: { [command]: gone } });
    await ready(G);
    await wait(600);
    const asked = G.runs().filter((r) => r === command).length;
    G.fire("change", G.file(G.at("soc.quickuvm.yaml")));
    await until(() => G.runs().filter((r) => r === command).length > asked, 3000);
    assert.ok(G.runs().filter((r) => r === command).length > asked);
  }
});

if (process.platform === "win32" || process.platform === "darwin") {
  await test("a block named with other letter case is the same file: saved before the generation", async () => {
    const G = await open(
      { "top.quickuvm.yaml": composed("Chan", "inv"), "chan.quickuvm.yaml": bench(), "inv.quickuvm.yaml": bench() },
      { settings: { configFile: "top.quickuvm.yaml" }, answer: yes }
    );
    await ready(G);
    G.doc(G.at("chan.quickuvm.yaml")).set(bench("# edited\n"));
    assert.equal(await G.commands["quickuvm.generate"](), true);
    assert.equal(G.docs[G.at("chan.quickuvm.yaml")].isDirty, false);
    assert.match(readFileSync(G.at("tb/chan.quickuvm.yaml"), "utf8"), /# edited/);
  });
}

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

await test("Choose Active Config lists every open folder, and one of the second folder can be active", async () => {
  const second = mkdtempSync(join(tmpdir(), "quickuvm-second-"));
  writeFileSync(join(second, "0.quickuvm.yaml"), bench());
  const G = await open(
    { "a.quickuvm.yaml": bench(), "tb2/b.quickuvm.yaml": bench() },
    // the third folder lies inside the first: its file is listed once
    { folders: (ws) => [ws, second, join(ws, "tb2")], answer: { pick: (items) => ((G.items = items), items.find((i) => i.label === "0.quickuvm.yaml")) } }
  );
  await ready(G);
  assert.equal(basename(G.posts.filter((m) => m.type === "config/full").at(-1).configPath), "a.quickuvm.yaml", "nothing is taken from there by itself");
  await G.commands["quickuvm.chooseConfig"]();
  await wait(500);
  assert.deepEqual(G.items.map((i) => i.label), ["a.quickuvm.yaml", "b.quickuvm.yaml", "0.quickuvm.yaml"]);
  assert.deepEqual(G.items.map((i) => Boolean(i.detail)), [false, false, true], "only the other folder's says whose design it is");
  assert.ok(G.items[2].detail.includes(basename(G.ws)), G.items[2].detail);
  assert.equal(resolve(G.ws, G.settings.configFile), join(second, "0.quickuvm.yaml"));
  assert.equal(basename(G.posts.filter((m) => m.type === "config/full").at(-1).configPath), "0.quickuvm.yaml");
  assert.deepEqual(G.said, []);
});

await test("New testbench beside a configuration of the second folder: a bench of that name there is found, and a pinned one stays active", async () => {
  const second = mkdtempSync(join(tmpdir(), "quickuvm-second-"));
  writeFileSync(join(second, "0.quickuvm.yaml"), bench());
  mkdirSync(join(second, "sub"));
  writeFileSync(join(second, "sub", "soc_top.quickuvm.yaml"), bench());
  const answer = { pick: (items) => items.find((i) => i.available !== false) ?? items[0], message: (_, buttons, o) => (o?.modal ? buttons[0] : undefined) };
  const open2 = (configFile) => open({ "a.quickuvm.yaml": bench() }, { folders: (ws) => [ws, second], settings: { configFile }, answer });
  const G = await open2(join(second, "0.quickuvm.yaml"));
  await ready(G);
  await G.commands["quickuvm.newTestbench"]({ inst: { path: SOC } });
  await until(() => G.said.some((m) => /soc_top/.test(m) && !/Create soc_top/.test(m)));
  assert.ok(!existsSync(join(second, "soc_top.quickuvm.yaml")), G.said.join("\n"));
  assert.match(G.said.join("\n"), /sub.soc_top\.quickuvm\.yaml already exists/);
  rmSync(join(second, "sub"), { recursive: true });
  G.said.length = 0;
  await G.commands["quickuvm.newTestbench"]({ inst: { path: SOC } });
  await until(() => G.said.some((m) => /soc_top/.test(m) && !/Create soc_top/.test(m)));
  assert.ok(existsSync(join(second, "soc_top.quickuvm.yaml")), G.said.join("\n"));
  assert.match(G.said.join("\n"), /soc_top\.quickuvm\.yaml created.*Another configuration is pinned as active/);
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

await test("a block renamed on one surface: the file has one seat for it, and the others hear", async () => {
  const seat = "{ x: 640, y: 0, flipH: true }";
  const G = await open({
    "soc.quickuvm.yaml": bench(),
    ".vscode/quickuvm-architect.yaml": `schema_version: 1\nviews:\n  tb:soc.quickuvm.yaml|env: { nodes: { sb:sbd: ${seat} } }\n  tb:soc.quickuvm.yaml|agent:x: { nodes: { u.driver: { x: 8, y: 8 } } }\norphans: []\n`,
  });
  await ready(G);
  await Promise.race([G.commands["quickuvm.openVerificationView"](), wait(500)]);
  G.panelSend({ v: 1, type: "ready" });
  const [own, other] = [G.openFile(G.at("soc.quickuvm.yaml")), G.openFile(G.at("soc.quickuvm.yaml"))];
  await wait(200);
  const full = (posts) => posts.filter((m) => m.type === "layout/full" && m.renamed).at(-1);
  const env = "tb:soc.quickuvm.yaml|env";
  own.send({ v: 1, type: "layout/renamed", viewId: env, pairs: [["sb:sbd", "sb:t"]] });
  for (const posts of [G.panelPosts, other.posts, G.posts.map((m) => (m.type === "layout/full" ? { ...m, renamed: [env] } : m))]) {
    assert.deepEqual(full(posts).renamed, [env]);
    assert.deepEqual(full(posts).sidecar.views[env].nodes, { "sb:t": { x: 640, y: 0, flipH: true } });
  }
  assert.equal(full(own.posts), undefined, "no echo");
  // the other surface had drawn it already, at a place of its own
  other.send({ v: 1, type: "layout/snapshot", viewId: env, nodes: { "sb:t": { x: 0, y: 0 } }, found: true });
  const level = { from: "tb:soc.quickuvm.yaml|agent:x", to: "tb:soc.quickuvm.yaml|agent:y" };
  G.panelSend({ v: 1, type: "layout/renamed", viewId: env, pairs: [["agent:x", "agent:y"]], level });
  assert.deepEqual(full(own.posts).renamed, [env, level.from, level.to, "tb:soc.quickuvm.yaml|"]);
  await wait(500);
  const file = readFileSync(G.at(".vscode/quickuvm-architect.yaml"), "utf8");
  assert.match(file, /sb:t:\s+x: 640/);
  assert.ok(!/sb:sbd|agent:x/.test(file) && /\|agent:y/.test(file), file);
});

await test("an agent renamed to a deleted one's name: the dead one's wire route is not its", async () => {
  const agents = "agents:\n  - { name: x, ports: { inputs: [ { name: other } ] } }\n  - { name: z, ports: { inputs: [ { name: more } ] } }\n";
  const layout = "schema_version: 1\nviews:\n  tb:soc.quickuvm.yaml|: { edges: { e:if:dead: { route: source+16 }, e:if:z: { route: source+8 } } }\n  tb:soc.quickuvm.yaml|agent:dead: { notes: { note:1: { x: 0, y: 0, text: old } } }\norphans: []\n";
  const G = await open({
    "soc.quickuvm.yaml": `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\n${agents}`,
    ".vscode/quickuvm-architect.yaml": layout,
  });
  await ready(G);
  const root = "tb:soc.quickuvm.yaml|";
  const views = (posts) => posts.filter((m) => m.type === "layout/full").at(-1)?.sidecar.views;
  const [own, other] = [G.openFile(G.at("soc.quickuvm.yaml")), G.openFile(G.at("soc.quickuvm.yaml"))];
  await wait(200);
  // VS Code did not make the edit: the routes are back
  G.refuseEdit = true;
  G.act("renameComponent", { kind: "agent", name: "x", newName: "dead" }, own.send);
  await wait(300);
  G.refuseEdit = false;
  assert.equal(views(own.posts)[root].edges["e:if:dead"].route, "source+16");
  assert.deepEqual(other.posts.filter((m) => m.taken).map((m) => m.taken.ids.length), [2, 0], "given, then not");
  // refused (the name is another agent's), or nothing to do: nothing is forgotten
  const rename = (args, send) => G.act("renameComponent", { kind: "agent", ...args }, send);
  rename({ name: "x", newName: "z" }, own.send);
  rename({ name: "nobody", newName: "dead" }, own.send);
  await wait(300);
  assert.ok(views(own.posts)[root].edges["e:if:dead"]);
  const said = own.posts.length;
  rename({ name: "x", newName: "dead" }, own.send);
  assert.ok(await until(() => /name: dead/.test(G.doc(G.at("soc.quickuvm.yaml")).getText()), 5000));
  await wait(300);
  const mine = own.posts.slice(said).map((m) => m.type);
  assert.ok(mine.includes("layout/full") && mine.indexOf("layout/full") < mine.indexOf("config/full"), `the layout first: ${mine}`);
  assert.deepEqual(views(own.posts)[root].edges, { "e:if:z": { route: "source+8" } });
  assert.equal(views(own.posts)[root + "agent:dead"].notes["note:1"].text, "old", "what the user wrote is not thrown away");
  assert.ok(!own.posts.some((m) => m.taken), "its own rename");
  assert.deepEqual(other.posts.findLast((m) => m.taken)?.taken, { config: root.slice(0, -1), ids: ["agent:dead", "cov:dead"] });
  // from the panel too
  rename({ name: "dead", newName: "x" });
  assert.ok(await until(() => /name: x/.test(G.doc(G.at("soc.quickuvm.yaml")).getText()), 5000));
  for (const posts of [own.posts, other.posts]) {
    assert.deepEqual(posts.findLast((m) => m.taken)?.taken.ids, ["agent:x", "cov:x"], "told also when no route was there");
  }
});

await test("a press on a row stuck at the top of a tree opens it, like a press on any row", async () => {
  const G = await open({ "soc.quickuvm.yaml": bench() });
  await ready(G);
  const opened = () => G.ran.filter(([id]) => /revealTbComponent|openSchematicView|openSymbolView/.test(id)).map((r) => JSON.stringify(r));
  const [tb, design] = [G.trees["quickuvm.verification"], G.trees["quickuvm.hierarchy"]];
  await Promise.race([tb.press("v:agent:x"), wait(300)]);
  G.panelSend({ v: 1, type: "ready" });
  await wait(400);
  assert.deepEqual(opened(), [], "its own command did it: once");
  tb.stuck("v:env");
  await wait(400);
  assert.deepEqual(opened(), ['["quickuvm.revealTbComponent","env",null]']);
  assert.equal(G.panelPosts.filter((m) => m.type === "tb/navigate").at(-1).focus, "env");
  // what the diagram shows is selected in the tree, and opens nothing
  G.panelSend({ v: 1, type: "select/changed", ids: ["agent:x"] });
  await wait(400);
  assert.equal(tb.now, "v:agent:x");
  assert.equal(opened().length, 1);
  tb.fold("v:env"); // the arrow of a stuck row
  await wait(400);
  assert.equal(opened().length, 1, "folded, not opened");
  G.settings.openMode = "doubleClick";
  tb.stuck("v:agent:x");
  await wait(400);
  assert.equal(opened().length, 1, "the user's lists open on a double click");
  delete G.settings.openMode;
  design.stuck("demo_top.u_soc");
  await wait(400);
  assert.deepEqual(opened().slice(1), ['["quickuvm.openSchematicView","demo_top.u_soc"]']);
  design.stuck("<top-module>");
  await wait(400);
  assert.deepEqual(opened().slice(2), ['["quickuvm.openSymbolView","demo_top"]']);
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

await test("the output folder or the generator changed while no design is read: the badges follow", async () => {
  // no top module; a design that does not compile
  for (const o of [{ settings: { top: "" } }, { parser: `console.error("a.sv:3:7: error: expected ')'"); process.exit(1);` }]) {
    const G = await open({ "soc.quickuvm.yaml": bench() }, o);
    await ready(G);
    await wait(500);
    const watched = () => G.watch.filter((w) => w.g === "**" && !w.gone).map((w) => basename(String(w.base)));
    const set = (k, v) => {
      G.settings[k] = v;
      G.changedCfg.fire({ affectsConfiguration: (s) => s === "quickuvm" || s === `quickuvm.${k}` });
    };
    set("outputDir", "sim");
    await until(() => watched().includes("sim"), 3000);
    assert.deepEqual(watched(), ["sim"]);
    await wait(500);
    const asked = G.runs().length;
    set("quickUvm", process.execPath);
    await until(() => G.runs().slice(asked).includes("resolve"), 5000);
    assert.ok(G.runs().slice(asked).includes("resolve"), "another quick-uvm: what the last one inferred is asked again");
  }
});

await test("a VIP manifest or a block of another name changes on the disk: asked again", async () => {
  const vip = (level) => `kind: vip\nagents:\n  - { name: io, active: ${level} }\n`;
  const top = (more = "") => `project: { name: top }\nlayout: packaged\ndut: { name: soc_top, combinational: true, reset: '' }\nsubenvs:\n  - { name: a, config: a.quickuvm.yaml }\n  - { name: b, config: blocks/b.yaml }\n${more}`;
  const G = await open(
    { "top.quickuvm.yaml": top(), "a.quickuvm.yaml": bench("  - { name: io, from_vip: gen/io.qvip }\n"), "blocks/b.yaml": bench(), "gen/x": "" },
    { settings: { configFile: "top.quickuvm.yaml" } }
  );
  await ready(G);
  await wait(600);
  const on = () => G.watch.filter((w) => !w.gone && /^(io\.qvip|b\.yaml)$/.test(w.g));
  assert.deepEqual(on().map((w) => `${basename(String(w.base))}/${w.g}`).sort(), ["blocks/b.yaml", "gen/io.qvip"]);
  const count = (c) => G.runs().filter((r) => r === c).length;
  const event = async (f, kind, text) => {
    const was = [count("manifest"), count("resolve")];
    writeFileSync(G.at(f), text);
    on().filter((w) => w.g === basename(f)).forEach((w) => w[kind].forEach((h) => h(G.file(G.at(f)))));
    await until(() => count("manifest") > was[0] && count("resolve") > was[1], 4000);
    assert.deepEqual([count("manifest"), count("resolve")], was.map((n) => n + 1), `${f}: ${kind}`);
    await wait(300);
  };
  await event("gen/io.qvip", "create", vip(true)); // generated in a terminal
  await event("gen/io.qvip", "change", vip(false));
  await event("blocks/b.yaml", "change", bench("# more\n"));
  // no longer named: no longer watched
  G.doc(G.at("top.quickuvm.yaml")).set(top().replace(/ {2}- { name: b.*\n/, ""));
  await until(() => on().length === 1, 3000);
  assert.deepEqual(on().map((w) => w.g), ["io.qvip"]);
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

await test("another quick-uvm, installed while the window is open: what is said about the blocks' probes follows it", async () => {
  const G = await open(
    { "top.quickuvm.yaml": composed("a", "b"), "a.quickuvm.yaml": bench("probes: [ { name: p, path: p } ]\n"), "b.quickuvm.yaml": bench(), version: "1.13.0" },
    {
      settings: { configFile: "top.quickuvm.yaml" },
      // (`--version` is node's own here; `resolve` is the one that says which quick-uvm)
      scripts: { resolve: `console.log(JSON.stringify({ version: fs.readFileSync("version", "utf8"), analysis: { mode: "declared", scoreboards: [], coverage: [] } }));` },
    }
  );
  const now = () => G.posts.filter((m) => m.type === "config/full").at(-1)?.generator;
  const said = () => (G.posts.filter((m) => m.type === "status/decorations").at(-1)?.decos ?? []).filter((d) => /has probes/.test(d.message)).length;
  await until(() => now() === "1.13.0" && said() === 1, 15000);
  assert.deepEqual([now(), said()], ["1.13.0", 1]);
  const doc = G.doc(G.at("top.quickuvm.yaml"));
  for (const [version, findings] of [["1.14.0", 0], ["1.13.0", 1]]) {
    writeFileSync(G.at("version"), version);
    doc.set(`${doc.getText()}# ${version}\n`);
    await doc.save();
    await until(() => now() === version && said() === findings, 5000);
    assert.deepEqual([now(), said()], [version, findings]);
  }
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
  await until(() => G.spawned.length > programs, 5000);
  await wait(300);
  // one is enough: the services share the question, and its answer
  assert.ok(G.spawned.length > programs, "the save asked the generator");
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

await test("an agent of a composition on a block's clock: the side bar's row, the Signals view's drop, the quick-fix", async () => {
  const block = (n, dut) => `project: { name: ${n} }\nlayout: packaged\ndut: { name: ${n}, ${dut} }\nagents:\n  - { name: ${n}_a, ports: { inputs: [ { name: d } ] } }\n`;
  const text = `${composed("a", "b", "c", "d")}agents:\n  - name: h\n    ports: { inputs: [ { name: x } ] }\n  - { name: v, from_vip: v.qvip }\n`;
  const G = await open(
    {
      "top.quickuvm.yaml": text,
      "a.quickuvm.yaml": block("a", "clock: clk, reset: rst_n"),
      "b.quickuvm.yaml": block("b", "combinational: true, reset: ''"),
      "c.quickuvm.yaml": block("c", "clock: clk, reset: ''"),
      "d.quickuvm.yaml": block("d", "clock: clk, reset: rst_n") + "clock: { period: 4, unit: ns }\n",
      "v.qvip": "agents:\n  v: { interface: v_if, reset: rst_n, reset_active_low: true, drive_skew: 4, timescale_unit: ns, config: { ports: { inputs: [ { name: d } ] } } }\n",
    },
    { settings: { configFile: "top.quickuvm.yaml" } }
  );
  await ready(G);
  const doc = G.doc(G.at("top.quickuvm.yaml"));
  const of = (name) => new RegExp(`name: ${name}\\b[^-]*?block: (\\w+)`).exec(doc.getText())?.[1] ?? null;
  const edit = async (name, value, send) => { G.said.length = 0; G.act("editAgent", { name, field: "block", value }, send); await wait(300); };
  // (review) the side bar has its own copies of the configuration, at `ready`, after an
  // edit and after a `resolve`: the row's reasons are in the blocks, which each must carry
  G.side({ v: 1, type: "ready" });
  const blind = () => G.posts.filter((m) => m.type === "config/full" && !["a", "b", "c"].every((b) => m.children?.[b]?.dut)).length;
  assert.equal(blind(), 0);
  await edit("h", "a");
  assert.equal(blind(), 0);
  assert.equal(G.posts.filter((m) => m.type === "config/full").at(-1).children["vip:v"].agents[0].ref_drive_skew, 4);
  assert.equal(doc.getText(), text.replace("{ name: x } ] }\n", "{ name: x } ] }\n    block: a\n"));
  await edit("h", "b");
  assert.match(G.said[0], /^error: .*agent "h" cannot run on block "b": it is combinational/);
  assert.equal(of("h"), "a");
  // what the VIP's interface takes is in its manifest, which only the host reads
  await edit("v", "c");
  assert.match(G.said[0], /^error: .*the VIP agent v takes a reset \(rst_n\), and block c has none/);
  assert.equal(of("v"), null);
  // ... and when it drives its pins
  await edit("v", "d");
  assert.match(G.said[0], /^error: .*agent "v" cannot run on block "d": the VIP drives its pins 4 ns after/);
  assert.equal(of("v"), null);
  await edit("v", "a");
  assert.equal(of("v"), "a");
  await edit("h", "");
  await edit("v", "");
  assert.equal(doc.getText(), text);

  // the tree: several agents at once, one edit; the blocks nobody names are there
  const tree = G.trees["quickuvm.signals"];
  G.said.length = 0;
  await tree.drop(["clock:clk/h", "clock:clk/v"], "reset:block:a");
  assert.deepEqual([of("h"), of("v")], ["a", "a"]);
  assert.match(tree.row("reset:rst_n").description, /generates no rst_n/);
  await tree.drop(["clock:block:a/h"], "clock:block:b");
  assert.match(G.said.at(-1), /^info: .*h cannot run on block b: it is combinational/);
  await tree.drop(["clock:block:a/h", "clock:block:a/v"], "reset:rst_n");
  assert.equal(doc.getText(), text);

  // by hand: Problems says it, and the quick-fix is the same gesture
  doc.set(text.replace("  - name: h\n", "  - name: h\n    block: b\n"));
  const said = () => Object.values(G.diags).flatMap((m) => m.get(doc.uri.fsPath) ?? []).find((d) => d.code === "quickuvm.agent-block:h:");
  await until(said, 5000);
  assert.match(said().message, /Agent "h" cannot run on block "b"/);
  await G.commands["quickuvm.fixAgentBlock"]("h", "");
  assert.equal(doc.getText(), text);

  // a file's own editor does not know the blocks: what this file shows is asked
  const other = G.at("other.quickuvm.yaml");
  writeFileSync(other, text);
  const ed = G.openFile(other);
  await edit("h", "b", ed.send);
  assert.match(G.doc(other).getText(), /block: b/);
  await edit("h", "zz", ed.send);
  assert.match(G.said[0], /there is no composed block "zz"/);
});

await test("configuration fields: the boxes refuse while typing, a rename says where the word is, a removal names the values that go", async () => {
  const agent = (n, more = "") => `  - name: ${n}\n    interface: ${n}_if\n    sequence_item: ${n}_item\n${more}    ports: { inputs: [ { name: ${n}_d, width: 8 } ] }\n`;
  const text = `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n${agent("jb")}tests:\n  - name: soc_test\n  - name: slow_test\n`;
  let boxes = [];
  let picks = [];
  const no = []; // what each box refused, and that it takes what is typed in the end
  const offered = [];
  const answer = {
    box: (o) => {
      const [bad, good] = boxes.shift();
      no.push(...bad.map((v) => o.validateInput(v)));
      assert.equal(o.validateInput?.(good), undefined, `${o.title} <- ${good}`);
      return good;
    },
    pick: (items) => {
      offered.push(items.map((i) => i.label));
      const want = picks.shift();
      return items.find((i) => i.label === want) ?? null;
    },
    message: (m, buttons) => buttons[0],
  };
  const resolve = `console.log(JSON.stringify({ version: fs.readFileSync("version", "utf8"), analysis: { mode: "declared", scoreboards: [], coverage: [] } }));`;
  const G = await open({ "soc.quickuvm.yaml": text, version: "1.14.0" }, { answer, scripts: { resolve }, settings: { configFile: "soc.quickuvm.yaml" } });
  await ready(G);
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  const last = () => G.posts.filter((m) => m.type === "config/full").at(-1);
  await until(() => last()?.generator === "1.14.0", 5000);
  const knob = async (args, send) => {
    G.said.length = 0;
    G.act("editKnob", args, send);
    if (args.op === "remove") {
      await until(() => G.said.length, 10000); // (its question waits for quick-uvm: where the word is in the code)
    }
    await wait(250);
  };
  const value = async (args, send) => { G.said.length = 0; G.act("editTestKnob", args, send); await wait(250); };

  boxes = [[["1x", "copy", "vif"], "idle"], [["0", "65"], "8"], [["256", "fast"], "0x10"]];
  picks = ["Unsigned number"];
  await knob({ op: "add", container: "jb" });
  assert.equal(doc.getText().replace("    knobs:\n      - { name: idle, width: 8, default: 0x10 }\n", ""), text);
  assert.equal(no.filter(Boolean).length, 7, JSON.stringify(no));
  assert.match(no.at(-2), /`?idle`?.* 0 to 255/);
  // a number of 64 bits is the text that was typed
  await knob({ op: "width", container: "jb", name: "idle", value: "64" });
  await knob({ op: "default", container: "jb", name: "idle", value: "18446744073709551615" });
  assert.match(doc.getText(), /width: 64, default: 18446744073709551615 }/);
  await knob({ op: "width", container: "jb", name: "idle", value: "8" });
  assert.match(G.said[0], /^error: .*0 to 255 \(got 18446744073709551615\)/);
  assert.match(doc.getText(), /width: 64,/);

  // one test's value; the next list leaves the address out
  boxes = [[["x", "-1"], "9"]];
  picks = ["jb.idle"];
  await value({ op: "add", test: "slow_test" });
  assert.match(doc.getText(), /name: slow_test\n {4}knobs:\n {6}jb\.idle: 9\n/);
  await value({ op: "add", test: "slow_test" });
  assert.match(G.said[0], /^info: .*no configuration field that slow_test does not give a value yet/);
  await value({ op: "set", test: "slow_test", address: "jb.idle", value: "late" });
  assert.match(G.said[0], /^error: .*`jb\.idle` must be/);

  // what the word is found in: a section the user wrote, in the ACTIVE bench's folder
  await knob({ op: "rename", container: "jb", name: "idle", value: "gap" });
  assert.equal(G.said.length, 1);
  assert.match(G.said[0], /"jb\.idle" renamed to "gap" \(1 reference updated\)\. Code that uses the old name is not changed\.$/, "nothing was generated: nothing is said about the code");
  assert.match(doc.getText(), /jb\.gap: 9/);
  const part = (name, body) => `// pragma quickuvm custom ${name} begin\n${body}// pragma quickuvm custom ${name} end\n`;
  mkdirSync(G.at("tb"), { recursive: true });
  writeFileSync(G.at("tb/x_agent.svh"), part("drive_item", "  repeat (cfg.gap) @(vif.cb);\n") + part("other", "  int gap_x;\n"));
  writeFileSync(G.at("manifest"), readFileSync(G.at("manifest"), "utf8").replace("exists: false", "exists: true"));
  const had = G.runs().length;
  await doc.save();
  await until(() => G.runs().slice(had).includes("manifest"), 5000);
  await wait(400);
  await knob({ op: "rename", container: "jb", name: "gap", value: "idle" });
  // (with a button, or the notification is cut before the place)
  assert.match(G.said[0], /The word "gap" is in the code you wrote in x_agent\.svh \(drive_item\)\. {2}\[Open x_agent\.svh\]$/);

  // the question names what goes with the field; refused, nothing goes
  const before = doc.getText();
  answer.message = () => null;
  await knob({ op: "remove", container: "jb", name: "idle" });
  assert.equal(doc.getText(), before);
  assert.match(G.said[0], /Remove the configuration field jb\.idle\? \| This also removes: the values given to it in "slow_test"\./);
  answer.message = (m, buttons) => buttons[0];
  await knob({ op: "remove", container: "jb", name: "idle" });
  assert.equal(doc.getText(), text);

  // an enumeration: its names in one box, its default and a test's value among them
  boxes = [[[], "mode"], [["a b", "fast, fast", "fast=1, slow=1", "fast=-1"], "fast, slow=4"]];
  picks = ["Enumeration", "slow"];
  offered.length = 0;
  await knob({ op: "add", container: "env" });
  assert.match(doc.getText(), /knobs:\n {2}env:\n {4}- { name: mode, enum: { fast: 0, slow: 4 }, default: slow }\n/);
  assert.deepEqual(offered[1], ["fast", "slow"]);
  await value({ op: "set", test: "soc_test", address: "env.mode", value: "fast" });
  await knob({ op: "renameValue", container: "env", name: "mode", label: "fast", value: "quick" });
  assert.match(doc.getText(), /env\.mode: quick/);
  await knob({ op: "removeValue", container: "env", name: "mode", label: "quick" });
  assert.match(G.said[0], /^error: /, "a test gives it");
  await value({ op: "clear", test: "soc_test", address: "env.mode" });
  // another type: asked for what it needs, the default that does not fit too
  boxes = [[["5x"], "7"]];
  await knob({ op: "type", container: "env", name: "mode", value: "int" });
  assert.match(doc.getText(), /- { name: mode, type: int, default: 7 }\n/);
  await knob({ op: "remove", container: "env", name: "mode" });
  assert.equal(doc.getText(), text);

  // a file's own editor: its document, whatever the active configuration says
  const other = G.at("other.quickuvm.yaml");
  writeFileSync(other, text);
  const ed = G.openFile(other);
  boxes = [[[], "rounds"], [[], "-3"]];
  picks = ["Signed number"];
  await knob({ op: "add", container: "test" }, ed.send);
  assert.match(G.doc(other).getText(), /knobs:\n {2}test:\n {4}- { name: rounds, type: int, default: -3 }\n/);
  await value({ op: "set", test: "soc_test", address: "test.rounds", value: "5" }, ed.send);
  assert.match(G.doc(other).getText(), /test\.rounds: 5/);
  assert.equal(doc.getText(), text);

  // an older quick-uvm: nothing is asked, nothing is added; what is there can go
  doc.set(text.replace("    ports: { inputs: [ { name: jb_d", "    knobs: [ { name: idle, width: 8, default: 3 } ]\n    ports: { inputs: [ { name: jb_d").replace("slow_test\n", "slow_test\n    knobs: { jb.idle: 9 }\n"));
  writeFileSync(G.at("version"), "1.13.0");
  await doc.save();
  await until(() => last().generator === "1.13.0", 5000);
  const old = doc.getText();
  G.picks.length = 0;
  await knob({ op: "add", container: "jb" });
  assert.match(G.said[0], /needs quick-uvm 1\.14/);
  await value({ op: "add", test: "soc_test" });
  assert.match(G.said[0], /needs quick-uvm 1\.14/);
  assert.deepEqual([G.picks, doc.getText()], [[], old]);
  await value({ op: "clear", test: "slow_test", address: "jb.idle" });
  await knob({ op: "remove", container: "jb", name: "idle" });
  assert.equal(doc.getText(), text);
});

await test("configuration fields of a block and of a VIP: given values by the bench that composes them, renamed with a warning", async () => {
  const block = (n, more = "") => `project: { name: ${n} }\nlayout: packaged\ndut: { name: ${n}, combinational: true, reset: '' }\nagents:\n  - name: ${n}_a\n${more}    ports: { inputs: [ { name: d } ] }\n`;
  const text = `${composed("a", "b")}agents:\n  - { name: v, from_vip: v.qvip }\n  - { name: w, from_vip: gone.qvip }\ntests:\n  - name: t1\n`;
  let boxes = [];
  let picks = [];
  const offered = [];
  const no = [];
  const answer = {
    box: (o) => { const [bad, good] = boxes.shift(); no.push(...bad.map((v) => o.validateInput?.(v))); return good; },
    pick: (items) => { offered.push(items.map((i) => `${i.label}: ${i.detail ?? ""}`)); const want = picks.shift(); return items.find((i) => i.label === want) ?? null; },
    message: () => null,
  };
  const resolve = `console.log(JSON.stringify({ version: "1.14.0", analysis: { mode: "declared", scoreboards: [], coverage: [] } }));`;
  const G = await open(
    {
      "top.quickuvm.yaml": text,
      "a.quickuvm.yaml": block("a", "    knobs: [ { name: gap, width: 4, default: 1, description: clocks between items } ]\n"),
      "b.quickuvm.yaml": block("b"),
      "v.qvip": "agents:\n  v: { interface: v_if, config: { ports: { inputs: [ { name: d } ] }, knobs: [ { name: pace, type: int, default: 2 } ] } }\n",
    },
    { answer, scripts: { resolve }, settings: { configFile: "top.quickuvm.yaml" } }
  );
  await ready(G);
  const doc = G.doc(G.at("top.quickuvm.yaml"));
  await until(() => G.posts.filter((m) => m.type === "config/full").at(-1)?.generator === "1.14.0", 5000);
  // the side bar has the blocks, which its rows are about
  assert.equal(G.posts.filter((m) => m.type === "config/full").at(-1).children.a.agents[0].knobs[0].name, "gap");
  const value = async (args) => { G.said.length = 0; G.act("editTestKnob", { test: "t1", ...args }); await wait(250); };
  boxes = [[["16"], "3"]];
  picks = ["a.a_a.gap"];
  await value({ op: "add" });
  assert.match(offered[0].join("\n"), /^v\.pace: declared in the VIP of agent v \(v\.qvip\)\na\.a_a\.gap: declared in block a \(a\.quickuvm\.yaml\) · clocks between items\nAnother address…: the configuration of w was not read/);
  assert.match(no[0], /0 to 15/);
  assert.match(doc.getText(), /a\.a_a\.gap: 3/);
  // what was not read is unknown, which is no refusal; what was read is
  boxes = [[["a.nope", "v.nope", "w"], "w.len"], [[], "5"]];
  picks = ["Another address…"];
  no.length = 0;
  await value({ op: "add" });
  assert.equal(no.filter(Boolean).length, 3, JSON.stringify(no));
  assert.match(doc.getText(), /w\.len: 5/);

  // the block's own file: the addresses in the bench above are in that file
  const ed = G.openFile(G.at("a.quickuvm.yaml"));
  const a = G.doc(G.at("a.quickuvm.yaml"));
  const act = async (action, args) => { G.said.length = 0; G.act(action, args, ed.send); await until(() => args.op !== "remove" || G.said.length, 10000); await wait(400); };
  await act("editKnob", { op: "rename", container: "a_a", name: "gap", value: "wait_n" });
  assert.match(a.getText(), /name: wait_n/);
  assert.match(G.said.join("\n"), /composed as a subenv of another bench .*<subenv>\.a_a\.gap/);
  await act("editKnob", { op: "remove", container: "a_a", name: "wait_n" });
  assert.match(G.said[0], /Another bench composes this configuration/);
  assert.match(a.getText(), /name: wait_n/, "not confirmed");
});

const V114 = { resolve: `console.log(JSON.stringify({ version: "1.14.0", analysis: { mode: "declared", scoreboards: [], coverage: [] } }));` };
const at114 = (G) => until(() => G.posts.filter((m) => m.type === "config/full").at(-1)?.generator === "1.14.0", 5000);
const AGENT = (n, knobs = "") => `  - name: ${n}\n    interface: ${n}_if\n    sequence_item: ${n}_item\n${knobs && `    knobs:\n${knobs}`}    ports: { inputs: [ { name: ${n}_d, width: 8 } ] }\n`;

await test("configuration fields: edits that arrive together, or that still say the old name, are all written", async () => {
  const text = `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n${AGENT("jb", "      - { name: idle, width: 8, default: 1 }\n      - { name: pace, enum: { off: , on: , mid: 7 }, default: mid }\n")}tests:\n  - { name: t1, knobs: { jb.idle: 2 } }\n`;
  const answer = { message: (m, buttons) => buttons[0] };
  const G = await open({ "soc.quickuvm.yaml": text }, { answer, scripts: V114, settings: { configFile: "soc.quickuvm.yaml" } });
  await ready(G);
  await at114(G);
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  const send = async (...all) => { G.said.length = 0; all.forEach(([action, args]) => G.act(action, { container: "jb", ...args })); await until(() => all[0][1].op !== "remove" || G.said.length, 10000); await wait(300); };
  // leaving the width's field with a click on another control sends two
  await send(["editKnob", { op: "width", name: "idle", value: "6" }], ["editKnob", { op: "description", name: "idle", value: "gaps" }], ["editTestKnob", { op: "set", test: "t1", address: "jb.idle", value: "5" }]);
  assert.match(doc.getText(), /\{ name: idle, width: 6, default: 1, description: gaps \}/);
  assert.match(doc.getText(), /jb\.idle: 5/);
  // the panel shows the new name a moment later than the next edit is made
  await send(["editKnob", { op: "rename", name: "idle", value: "gap" }], ["editKnob", { op: "default", name: "idle", value: "3" }], ["editTestKnob", { op: "set", test: "t1", address: "jb.idle", value: "9" }]);
  assert.match(doc.getText(), /\{ name: gap, width: 6, default: 3, description: gaps \}/);
  assert.match(doc.getText(), /jb\.gap: 9/);
  assert.deepEqual(G.said.filter((s) => /^(error|warning)/.test(s)), []);
  // ... and a name that is there is the field of that name, whatever was called so before
  await send(["editKnob", { op: "rename", name: "gap", value: "idle" }]);
  await send(["editKnob", { op: "default", name: "idle", value: "4" }]);
  assert.match(doc.getText(), /\{ name: idle, width: 6, default: 4,/);

  // an enumeration's value under its old name: as the default, and in a test
  const before = doc.getText();
  await send(["editKnob", { op: "renameValue", name: "pace", label: "mid", value: "half" }], ["editKnob", { op: "renameValue", name: "pace", label: "half", value: "calm" }], ["editTestKnob", { op: "set", test: "t1", address: "jb.pace", value: "mid" }], ["editKnob", { op: "default", name: "pace", value: "mid" }]);
  assert.match(doc.getText(), /calm: 7 \}, default: calm \}/);
  assert.match(doc.getText(), /jb\.pace: calm/);
  assert.deepEqual(G.said.filter((s) => /^(error|warning)/.test(s)), []);
  doc.set(before);
  await wait(400);

  // an enumeration with faults, repaired from its rows: each says what it is about
  const no = (w) => `${w} (a YAML boolean)`;
  await send(["editKnob", { op: "renameValue", name: "pace", label: no("off"), value: "off" }], ["editKnob", { op: "renameValue", name: "pace", label: no("on"), value: "fast" }]);
  await send(["editKnob", { op: "setValue", name: "pace", label: "off", value: "0" }], ["editKnob", { op: "setValue", name: "pace", label: "fast", value: "1" }]);
  assert.match(doc.getText(), /enum: \{ "off": 0, fast: 1, mid: 7 \}/);
  assert.deepEqual(G.said.filter((s) => /^(error|warning)/.test(s)), []);
  await send(["editKnob", { op: "setValue", name: "pace", label: "fast", value: "7" }]);
  assert.match(G.said[0], /^error: .*same number/);
  // a value that got another name, in the configuration and in the code
  await send(["editTestKnob", { op: "set", test: "t1", address: "jb.pace", value: "fast" }]);
  mkdirSync(G.at("tb"), { recursive: true });
  writeFileSync(G.at("tb/x_agent.svh"), "// pragma quickuvm custom drive_item begin\n  if (cfg.pace == fast) return;\n// pragma quickuvm custom drive_item end\n");
  writeFileSync(G.at("manifest"), readFileSync(G.at("manifest"), "utf8").replace("exists: false", "exists: true"));
  const had = G.runs().length;
  await doc.save();
  await until(() => G.runs().slice(had).includes("manifest"), 5000);
  await wait(400);
  await send(["editKnob", { op: "renameValue", name: "pace", label: "fast", value: "quick" }]);
  assert.match(G.said[0], /^warning: .*value "fast" of configuration field "jb\.pace" renamed to "quick" \(1 reference updated\)\..* The word "fast" is in the code you wrote in x_agent\.svh \(drive_item\)\. /);
  assert.equal(G.said.length, 1);

  // two fields of one name: the × says which, and the tests' values stay with the other
  const one = text.replace(/ {6}- \{ name: pace.*\n/, "");
  doc.set(one.replace("default: 1 }\n", "default: 1 }\n      - { name: idle, width: 4, default: 2 }\n"));
  await wait(400);
  await send(["editKnob", { op: "remove", name: "idle", nth: 1 }]);
  assert.match(G.said[0], /Remove one of the configuration fields named jb\.idle \(number 2 in the file\)\? \| Another field of this name stays/);
  assert.doesNotMatch(G.said[0], /t1/);
  assert.equal(doc.getText(), one);
  await send(["editKnob", { op: "remove", name: "idle" }]);
  assert.match(G.said[0], /Remove the configuration field jb\.idle\? \| This also removes: the values given to it in "t1"/);
});

await test("configuration fields: a rename is followed for what was on screen before it, and for nothing else", async () => {
  const text = `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n${AGENT("jb", "      - { name: idle, width: 8, default: 1 }\n      - { name: mode, enum: { slow: 0, fast: 7 }, default: fast }\n")}tests:\n  - { name: t1, knobs: { jb.idle: 2 } }\n  - { name: t2 }\n`;
  const G = await open({ "soc.quickuvm.yaml": text }, { scripts: V114, settings: { configFile: "soc.quickuvm.yaml" } });
  await ready(G);
  await at114(G);
  const file = G.at("soc.quickuvm.yaml");
  const doc = G.doc(file);
  const own = G.openFile(file); // the file's own editor shows the same names
  own.send({ v: 1, type: "ready" });
  await wait(300);
  const shown = (posts) => posts.filter((m) => m.type === "config/full").at(-1);
  const edit = async (action, args, send) => { G.said.length = 0; G.act(action, { container: "jb", ...args }, send); await wait(300); };
  const tests = () => doc.getText().match(/tests:\n([\s\S]*)/)[1];
  const seen = shown(G.posts).renames;
  assert.equal(seen, 0);
  await edit("editKnob", { op: "rename", name: "idle", value: "gap", seen });
  await edit("editKnob", { op: "renameValue", name: "mode", label: "slow", value: "calm", seen });
  for (const posts of [G.posts, own.posts]) {
    assert.deepEqual([shown(posts).renames, shown(posts).config.agents[0].knobs[0].name], [2, "gap"]);
  }

  // a list that was open while the names changed, in either surface: the option it had
  await edit("editKnob", { op: "default", name: "mode", value: "slow", seen });
  assert.match(doc.getText(), /calm: 0, fast: 7 \}, default: calm/);
  await edit("editKnob", { op: "default", name: "idle", value: "3", seen }, own.send);
  assert.match(doc.getText(), /name: gap, width: 8, default: 3/);
  // ... and the same words from a panel that has the new names are only what they say
  await edit("editKnob", { op: "default", name: "mode", value: "slow", seen: 2 });
  assert.match(G.said[0], /^error: .*must be calm or fast \(got slow\)/);
  await edit("editKnob", { op: "default", name: "idle", value: "4", seen: 2 });
  assert.match(G.said[0], /^error: .*no configuration field "idle"/);
  assert.match(doc.getText(), /name: gap, width: 8, default: 3/);

  // the old address, typed again by hand: the × and the value are that row's
  const left = doc.getText().replace("jb.gap: 2 }", "jb.gap: 2, jb.idle: 5 }").replace("name: t2 }", "name: t2, knobs: { jb.idle: 7 } }");
  for (const more of [{}, { seen }, { seen: 2 }]) {
    doc.set(left);
    await wait(300);
    await edit("editTestKnob", { op: "clear", test: "t1", address: "jb.idle", ...more });
    await edit("editTestKnob", { op: "clear", test: "t2", address: "jb.idle", ...more });
    assert.equal(tests(), "  - { name: t1, knobs: { jb.gap: 2 } }\n  - { name: t2 }\n", JSON.stringify(more));
  }
  // ... and a value that an edit made before the rename gives goes to the new one
  await edit("editTestKnob", { op: "set", test: "t1", address: "jb.idle", value: "9", seen });
  assert.match(tests(), /t1, knobs: \{ jb\.gap: 9 \}/);

  // a rename that is refused leaves nothing to follow
  await edit("editKnob", { op: "rename", name: "gap", value: "vif" });
  assert.match(G.said[0], /^error: /);
  await edit("editKnob", { op: "default", name: "gap", value: "5", seen: 2 });
  assert.match(doc.getText(), /name: gap, width: 8, default: 5/);
});

await test("the name of a new sequence: the classes that the fields of the blocks bring are taken, where it is typed", async () => {
  const block = (n, knobs) => `project: { name: ${n} }\nlayout: packaged\ndut: { name: ${n}, combinational: true, reset: '' }\nagents:\n${AGENT(`${n}_a`, knobs)}`;
  for (const [knobs, taken] of [["      - { name: gap, width: 4, default: 1 }\n", true], ["", false]]) {
    const said = [];
    const answer = { box: (o) => void said.push(o.validateInput("soc_top_plusargs"), o.validateInput("soc_top_plus")) };
    const G = await open(
      { "top.quickuvm.yaml": `${composed("a", "b")}agents:\n${AGENT("jb")}`, "a.quickuvm.yaml": block("a", knobs), "b.quickuvm.yaml": block("b", "") },
      { answer, scripts: V114, settings: { configFile: "top.quickuvm.yaml" } }
    );
    await ready(G);
    await at114(G);
    G.act("editSequence", { op: "add", agent: "jb" });
    await until(() => said.length, 3000);
    assert.equal(said.length, 2, G.said.join("\n"));
    assert.equal(/generated by QuickUVM/.test(said[0] ?? ""), taken, String(said[0]));
    assert.equal(said[1], undefined);
  }
});

await test("configuration fields: the width's box says nothing while it is empty", async () => {
  const text = `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n${AGENT("jb")}`;
  const said = [];
  const answer = {
    box: (o) => { const width = /bits/.test(o.title); if (width) { said.push(o.validateInput(""), o.validateInput(" "), o.validateInput("65"), o.validateInput("12")); } return width ? "" : "idle"; },
    pick: (items) => items.find((i) => i.label === "Unsigned number"),
  };
  const G = await open({ "soc.quickuvm.yaml": text }, { answer, scripts: V114, settings: { configFile: "soc.quickuvm.yaml" } });
  await ready(G);
  await at114(G);
  G.act("editKnob", { op: "add", container: "jb" });
  await until(() => said.length, 3000);
  assert.deepEqual([said[0], said[1], said[3]], [undefined, undefined, undefined]);
  assert.match(said[2], /1 to 64.*65/);
  assert.equal(G.doc(G.at("soc.quickuvm.yaml")).getText(), text);
});

await test("configuration fields: a type that cannot hold the values the tests give is refused before any question", async () => {
  const text = `project: {name: demo}\nlayout: flat\ndut: {name: soc_top, clock: clk, reset: ''}\nagents:\n  - name: jb\n    interface: jb_if\n    sequence_item: jb_item\n    knobs:\n      - { name: idle, width: 8, default: 0 }\n    ports: { inputs: [ { name: din, width: 8 } ] }\ntests:\n  - { name: t1, knobs: { jb.idle: 7 } }\nregress:\n  runs:\n    - { name: r1, test: t1, plusargs: { knob.jb.idle: 9 } }\n`;
  const answer = {};
  const G = await open({ "soc.quickuvm.yaml": text }, { answer, scripts: V114, settings: { configFile: "soc.quickuvm.yaml" } });
  await ready(G);
  await at114(G);
  G.said.length = G.picks.length = 0;
  G.act("editKnob", { op: "type", container: "jb", name: "idle", value: "enum" });
  await until(() => G.said.length, 10000);
  assert.match(G.said[0], /jb\.idle cannot change its type .*: t1 = 7, run r1 = 9\. Take these values away first\./);
  assert.deepEqual(G.picks, []);
  // the question before a removal tells a run from a test
  G.said.length = 0;
  answer.message = () => null;
  G.act("editKnob", { op: "remove", container: "jb", name: "idle" });
  await until(() => G.said.length, 10000);
  assert.match(G.said[0], /the values given to it in "t1"\.?.*run "r1"/);
});

await test("an alias of a name that nothing has: in Problems at its place, the rest is read, and an edit says why it cannot be made", async () => {
  const good = `project: {name: demo}\nlayout: flat\ndut: {name: soc_top, clock: clk, reset: ''}\nagents:\n  - name: jb\n    interface: jb_if\n    sequence_item: jb_item\n    ports: { inputs: [ { name: din, width: 8 } ] }\n`;
  const G = await open({ "soc.quickuvm.yaml": good, version: "1.14.0" }, { scripts: V114, settings: { configFile: "soc.quickuvm.yaml" } });
  await ready(G);
  await at114(G);
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  const problems = () => [...Object.values(G.diags)].flatMap((m) => [...m.values()].flat());
  doc.set(`${good.replace("name: jb\n", "name: tx\n")}    knobs: [ *nowhere ]\n`);
  await until(() => problems().some((d) => /nowhere/.test(d.message)), 10000);
  const [bad] = problems().filter((d) => /nowhere/.test(d.message));
  assert.match(bad.message, /^`\*nowhere` names nothing/);
  assert.equal(doc.getText().slice(bad.range.start.o, bad.range.end.o), "*nowhere");
  // read as an empty value, it is not accused of being an empty entry too
  await wait(400);
  assert.deepEqual(problems().filter((d) => /entry/.test(d.message)).map((d) => d.message), []);
  G.said.length = 0;
  G.act("editAgent", { name: "tx", field: "active", value: "false" });
  await until(() => G.said.length, 10000);
  assert.match(G.said[0], /^error: .*`\*nowhere` names nothing .* nothing can be changed here until it is repaired/);
});

await test("what a refused generation left in Problems goes when the file is another, and stands on its line", async () => {
  const text = `project: {name: demo}\nlayout: flat\ndut: {name: soc_top, clock: clk, reset: ''}\nbogus: 1\n`;
  const scripts = { generate: `if (/bogus/.test(fs.readFileSync("soc.quickuvm.yaml", "utf8"))) { console.error("Error: Invalid config: line 4, unknown key \`bogus\`"); process.exit(1); }` };
  const G = await open({ "soc.quickuvm.yaml": text }, { scripts, answer: { message: (m, b) => b[0] }, settings: { configFile: "soc.quickuvm.yaml" } });
  await ready(G);
  const left = () => Object.values(G.diags).flatMap((m) => [...m.values()].flat()).filter((d) => d.source === "quickuvm/generate");
  void G.commands["quickuvm.generate"]();
  await until(() => left().length, 10000);
  assert.match(left()[0].message, /^Invalid config: line 4/);
  assert.equal(left()[0].range.start ?? left()[0].range.a, 3);
  // typed and not saved: it is still about the file on the disk
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  doc.set(text.replace("bogus: 1\n", ""));
  await wait(600);
  assert.equal(left().length, 1);
  await doc.save();
  await until(() => !left().length, 10000);
  assert.equal(left().length, 0);
});

await test("a refused generation: a repair saved while quick-uvm runs, and the lines of another file", async () => {
  const text = `project: {name: demo}\nlayout: flat\ndut: {name: soc_top, clock: clk, reset: ''}\nbogus: 1\n`;
  const scripts = { generate: `const was = fs.readFileSync("soc.quickuvm.yaml", "utf8"); fs.writeFileSync("started", "");
    setTimeout(() => { console.error(/bogus/.test(was) ? "Error: Invalid config: line 4, unknown key" : was.includes("block") ? "Error: Invalid config: subenv 'a' (chan.quickuvm.yaml): line 11, x\\n  line 3, y" : "Error: Malformed pragma markers in tb/a.svh:\\n  line 2: z"); process.exit(1); }, 1500);` };
  const G = await open({ "soc.quickuvm.yaml": text }, { scripts, answer: { message: (m, b) => b[0] }, settings: { configFile: "soc.quickuvm.yaml" } });
  await ready(G);
  const left = () => Object.values(G.diags).flatMap((m) => [...m.values()].flat()).filter((d) => d.source === "quickuvm/generate");
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  const over = () => G.said.some((m) => /quick-uvm failed/.test(m));
  void G.commands["quickuvm.generate"]();
  await until(() => existsSync(G.at("started")), 10000);
  doc.set(text.replace("bogus: 1\n", "# block\n"));
  await doc.save();
  await until(over, 10000);
  await until(() => !left().length, 10000);
  assert.equal(left().length, 0);
  for (const next of ["# marker\n", null]) {
    G.said.length = 0;
    void G.commands["quickuvm.generate"]();
    await until(over, 10000);
    assert.equal(left().length, 1);
    assert.equal(left()[0].range.start ?? left()[0].range.a, 0, left()[0].message);
    if (next) {
      doc.set(text.replace("bogus: 1\n", next));
      await doc.save();
    }
  }
});

await test("the questions of one gesture: a box stays until the next one takes its place", async () => {
  // closed first, VS Code gives the focus back to the panel, and then once more: the next
  // box lost it, closed by itself, and nothing was written
  const text = `project: {name: demo}\nlayout: flat\ndut: {name: soc_top, clock: clk, reset: ''}\nagents:\n  - name: jb\n    interface: jb_if\n    sequence_item: jb_item\n    ports: { inputs: [ { name: din, width: 8 } ] }\n`;
  const answer = { box: (o) => (/^New/.test(o.title) ? "gap" : o.value) };
  const G = await open({ "soc.quickuvm.yaml": text }, { answer, scripts: V114, settings: { configFile: "soc.quickuvm.yaml" } });
  await ready(G);
  await at114(G);
  G.order.length = 0;
  G.act("editKnob", { op: "add", container: "jb" });
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  await until(() => /name: gap/.test(doc.getText()), 10000);
  await until(() => G.order.length === 8, 10000);
  const at = (what) => G.order.findIndex((o) => o.startsWith(what));
  const titles = ["New configuration", "Type of", "Width of", "Default of"];
  titles.slice(1).forEach((next, i) => assert.ok(at(`shown: ${next}`) < at(`closed: ${titles[i]}`), G.order.join("\n")));
  // one that is dismissed ends the gesture
  answer.box = () => undefined;
  const had = doc.getText();
  G.order.length = 0;
  G.act("editKnob", { op: "add", container: "jb" });
  await until(() => G.order.length === 2, 10000);
  assert.equal(doc.getText(), had);
  // a box that opens empty shows its prompt, not what is wrong with an empty text
  G.order.length = 0;
  G.act("editCoverage", { op: "askBin", agent: "jb", field: "din" });
  await until(() => G.order.length === 2, 10000);
  assert.deepEqual(G.order, ["shown: New bin of din", "closed: New bin of din"]);
});

await test("configuration fields: where a merge key brings the list, '+' says so before it asks anything", async () => {
  const FIELD = "{ name: idle, width: 8, default: 0 }";
  const text = `base: &b { knobs: [ ${FIELD} ] }\nslow: &s { knobs: { tx.idle: 7 } }\nproject: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n` +
    `${AGENT("jb").replace("  - name: jb\n", "  - <<: *b\n    name: jb\n")}${AGENT("tx", `      - ${FIELD}\n`)}` +
    `knobs:\n  <<: { test: [ ${FIELD} ] }\n  env: [ ${FIELD} ]\ntests:\n  - { <<: *s, name: t1 }\n  - name: t2\n  - &t3 { name: t3, knobs: { tx.idle: 017 } }\n  - { <<: *t3, name: t4 }\n`;
  let asked = 0;
  const answer = { box: () => { asked++; return undefined; }, pick: () => { asked++; return null; }, message: (m, b) => b[0] };
  const G = await open({ "soc.quickuvm.yaml": text }, { answer, scripts: V114, settings: { configFile: "soc.quickuvm.yaml" } });
  await ready(G);
  await at114(G);
  const add = async (kind, args) => { asked = 0; G.said.length = 0; G.act(kind, { op: "add", ...args }); await until(() => asked || G.said.length, 10000); await wait(100); return [asked, G.said.join("\n")]; };
  for (const [kind, args, why] of [
    ["editKnob", { container: "jb" }, /^warning: .*Agent "jb" takes its `knobs:` through a YAML merge key/],
    ["editKnob", { container: "test" }, /^warning: .*The top-level `knobs:`, or the list in it, comes through/],
    ["editTestKnob", { test: "t1" }, /^warning: .*Test "t1" takes its `knobs:` through/],
    ["editTestKnob", { test: "t3" }, /^warning: .*`tests\.t3\.knobs` is shared with another key/],
  ]) {
    const [n, said] = await add(kind, args);
    assert.equal(n, 0, said);
    assert.match(said, why);
  }
  for (const [kind, args] of [["editKnob", { container: "tx" }], ["editKnob", { container: "env" }], ["editTestKnob", { test: "t2" }]]) {
    assert.deepEqual(await add(kind, args), [1, ""], JSON.stringify(args));
  }
  // the box judges what quick-uvm gets, also through a merge key: 017 is 15
  const widths = [];
  answer.pick = (items) => items[0];
  answer.box = (o) => { widths.push(...["4", "3"].map((v) => o.validateInput?.(v))); return undefined; };
  G.act("editKnob", { op: "type", container: "tx", name: "idle", value: "width" });
  await until(() => widths.length, 10000);
  await wait(100);
  assert.equal(widths[0], undefined);
  assert.match(widths[1] ?? "", /0 to 7 \(got 15\)/);
  // the question before a removal names the test whose value comes that way; one undo step, one edit
  const doc = G.doc(G.at("soc.quickuvm.yaml"));
  let question = "";
  answer.message = (m, b, o) => { question = `${m} ${o?.detail ?? ""}`; return undefined; };
  G.act("editKnob", { op: "remove", container: "tx", name: "idle" });
  await until(() => question, 10000);
  await wait(100);
  assert.match(question, /t1/);
  assert.equal(doc.getText(), text);
});

await test("configuration fields: '+' says at once what would refuse every answer", async () => {
  const FIELD = "{ name: idle, width: 8, default: 0 }";
  const head = "project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n";
  const jb = AGENT("jb", `      - ${FIELD}\n`);
  const list = `${head}${jb}tests:\n  - name: t1\n    knobs:\n      - ${FIELD} # mine\n`;
  for (const [text, kind, args, why] of [
    [list, "editTestKnob", { test: "t1" }, /gives values/],
    [`${head}${jb}tests:\n  - name: 't1\n`, "editKnob", { container: "jb" }, /YAML error at line \d+/],
    [`${head}${AGENT("env")}`, "editKnob", { container: "env" }, /cannot be|starts the addresses/],
    [`${head}${AGENT("jb")}tests:\n  - name: soc_top_plusargs\n`, "editKnob", { container: "jb" }, /soc_top_plusargs/],
    [`${head}${AGENT("jb")}tests:\n  - name: soc_top_test_cfg\n`, "editKnob", { container: "jb" }, null],
    [`${head}${AGENT("jb")}analysis: { scoreboards: [ { name: soc_top_plusargs, source: jb } ], coverage: [] }\n`, "editKnob", { container: "env" }, /soc_top_plusargs/],
  ]) {
    let asked = 0;
    const answer = { box: () => { asked++; return undefined; }, pick: () => { asked++; return null; }, message: (m, b) => b[0] };
    const G = await open({ "soc.quickuvm.yaml": text }, { answer, scripts: V114, settings: { configFile: "soc.quickuvm.yaml" } });
    await ready(G);
    await at114(G);
    G.said.length = 0;
    G.act(kind, { op: "add", ...args });
    await until(() => asked || G.said.length, 10000);
    await wait(100);
    assert.equal(asked, why ? 0 : 1, `${text}\n${G.said.join("\n")}`);
    assert.match(G.said.join("\n"), why ?? /^$/);
    assert.equal(G.doc(G.at("soc.quickuvm.yaml")).getText(), text);
  }
});

await test("configuration fields: one that takes its type through a merge key is edited like the others", async () => {
  const text = `project: { name: soc }\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n` +
    AGENT("jb", "      - &f { name: idle, width: 8, default: 0 }\n      - { <<: *f, name: gap }\n");
  const seen = [];
  const answer = { box: (o) => { seen.push(o.value, ...["12", "70"].map((v) => o.validateInput?.(v))); return "12"; }, pick: (items) => items[0], message: (m, b) => b[0] };
  const G = await open({ "soc.quickuvm.yaml": text }, { answer, scripts: V114, settings: { configFile: "soc.quickuvm.yaml" } });
  await ready(G);
  await at114(G);
  G.act("editKnob", { op: "type", container: "jb", name: "gap", value: "width" });
  await until(() => /width: 12/.test(G.doc(G.at("soc.quickuvm.yaml")).getText()), 3000);
  assert.equal(G.doc(G.at("soc.quickuvm.yaml")).getText(), text.replace("{ <<: *f, name: gap }", "{ <<: *f, width: 12, name: gap }"), G.said.join("\n"));
  assert.equal(seen[1], undefined);
  assert.match(seen[2], /1 to 64/);
  // another type would stand next to the one that comes through the merge key: said before the questions
  for (const value of ["int", "enum"]) {
    const asked = seen.length;
    G.said.length = 0;
    G.act("editKnob", { op: "type", container: "jb", name: "gap", value });
    await until(() => G.said.length, 10000);
    assert.match(G.said.join("\n"), /^warning: .*takes its `width` through a YAML merge key/);
    assert.equal(seen.length, asked);
  }
});

await test("the fields of a VIP and of a block that is there already meet the names of the bench that takes them in", async () => {
  const text = (test) => `project: { name: soc }\nlayout: packaged\ndut: { name: soc_top, clock: clk, reset: '' }\nagents:\n${AGENT("jb")}tests:\n  - name: ${test}\n`;
  const qvip = `agents:\n  bus: { interface: bus_if, config: { ports: { inputs: [ { name: d } ] }, knobs: [ { name: gap, width: 4, default: 0 } ] } }\n`;
  const block = `project: { name: chan }\nlayout: packaged\ndut: { name: chan, clock: clk, reset: '' }\nagents:\n${AGENT("ch", "      - { name: gap, width: 4, default: 0 }\n")}`;
  for (const [name, refused] of [["soc_top_plusargs", true], ["soc_top_plus", false]]) {
    const answer = { pick: (items, o) => (o?.canPickMany ? items : items[0]), message: (m, b) => b[0] };
    const G = await open({ "soc.quickuvm.yaml": text(name), "bus.qvip": qvip, "chan.quickuvm.yaml": block }, { answer, scripts: V114, settings: { configFile: "soc.quickuvm.yaml" } });
    answer.open = () => [G.at("bus.qvip")];
    await ready(G);
    await at114(G);
    const doc = G.doc(G.at("soc.quickuvm.yaml"));
    G.act("addVipAgent", {});
    await wait(400);
    assert.equal(/from_vip/.test(doc.getText()), !refused, G.said.join("\n"));
    doc.set(text(name));
    await wait(400);
    G.said.length = 0;
    await Promise.race([G.commands["quickuvm.openSchematicView"](SOC), wait(500)]);
    G.act("createSubenv", { nodes: ["g_ch[0].u_ch", "g_ch[1].u_ch"] });
    await wait(600);
    assert.equal(/subenvs:/.test(doc.getText()), !refused, G.said.join("\n"));
    if (refused) {
      assert.match(G.said.at(-1), /^error: .*soc_top_plusargs/);
    }
  }
});

await test("a field of a composed block takes less than before: the bench that composes it is named", async () => {
  const block = (n, first) => `project: { name: ${n} }\nlayout: packaged\ndut: { name: ${n}, combinational: true, reset: '' }\nagents:\n${first}`;
  const KNOBS = "      - { name: gap, width: 4, default: 1 }\n      - { name: pace, enum: { slow: 0, fast: 1 }, default: slow }\n";
  const text = `${composed("a", "b")}tests:\n  - { name: t1, knobs: { a.a_a.gap: 30, b.b_a.gap: 30 } }\n`;
  const merged = block("a", AGENT("a_a")).replace("agents:\n  - name: a_a\n", "base: &b { knobs: [ { name: gap, width: 4, default: 1 } ] }\nagents:\n  - <<: *b\n    name: a_a\n");
  const answer = { box: (o) => "3", message: (m, b) => b[0] };
  const G = await open(
    { "top.quickuvm.yaml": text, "a.quickuvm.yaml": merged, "b.quickuvm.yaml": block("b", AGENT("b_a", KNOBS)) },
    { answer, scripts: V114, settings: { configFile: "top.quickuvm.yaml" } }
  );
  await ready(G);
  await at114(G);
  // the block with a merge key was not read: nothing is said about its fields, nor refused
  const doc = G.doc(G.at("top.quickuvm.yaml"));
  const found = () => Object.values(G.diags).flatMap((m) => m.get(doc.uri.fsPath) ?? []).filter((d) => /knob|gap/.test(`${d.code} ${d.message}`)).map((d) => d.message);
  await until(() => found().length, 5000);
  assert.equal(found().length, 1, found().join("\n"));
  assert.match(found()[0], /b\.b_a\.gap/);
  G.act("editTestKnob", { op: "set", test: "t1", address: "a.a_a.gap", value: "31" });
  await wait(300);
  assert.match(doc.getText(), /a\.a_a\.gap: 31/);

  const ed = G.openFile(G.at("b.quickuvm.yaml"));
  const b = G.doc(G.at("b.quickuvm.yaml"));
  const act = async (args) => { G.said.length = 0; G.act("editKnob", { container: "b_a", ...args }, ed.send); await wait(400); return G.said.join("\n"); };
  const PARENT = /^warning: .*composed as a subenv of another bench.*b_a\.gap/m;
  assert.match(await act({ op: "width", name: "gap", value: "2" }), PARENT);
  assert.match(b.getText(), /name: gap, width: 2/);
  assert.equal(await act({ op: "width", name: "gap", value: "9" }), "", "what was given before still fits");
  assert.equal(await act({ op: "default", name: "gap", value: "0" }), "");
  assert.match(await act({ op: "renameValue", name: "pace", label: "fast", value: "quick" }), /a test there that gives b_a\.pace the value "fast" is not updated/);
  assert.equal(await act({ op: "setValue", name: "pace", label: "quick", value: "4" }), "", "a test gives the name");
  assert.match(await act({ op: "removeValue", name: "pace", label: "quick" }), /^warning: .*composed as a subenv.*b_a\.pace no longer takes/m);
  assert.match(await act({ op: "type", name: "gap", value: "enum" }), /gap|^$/);
});

await test("a regression's results: each run with the configuration it used; declared fields that no run prints are not known", async () => {
  const fixture = (d, f) => readFileSync(join("scripts/fixtures/results", d, f), "utf8");
  const runs = (of) => Object.fromEntries(of.flatMap(([dir, name, log]) => [
    [`tb/out/runs/${name}.1/status`, "PASS\n"], [`tb/out/runs/${name}.1/test.txt`, "mix_test\n"], [`tb/out/runs/${name}.1/seed.txt`, "1\n"], [`tb/out/runs/${name}.1/sim.log`, fixture(dir, log)],
  ]));
  const KNOBS = "      - { name: gap, width: 4, default: 1 }\n";
  const block = (n, knobs) => `project: { name: ${n} }\nlayout: packaged\ndut: { name: ${n}, combinational: true, reset: '' }\nagents:\n${AGENT(`${n}_a`, knobs)}`;
  const quiet = [["fields/extra/quiet", "quiet", "sim.log"]];
  const all = [["fields/runs/mix_slow.1", "mix_slow", "sim.log"], ["fields/runs/mix_test.1", "mix_test", "sim.log"], ...quiet];
  const shown = async (files, configFile) => {
    const G = await open(files, { settings: { configFile }, scripts: V114 });
    await ready(G);
    await Promise.race([G.commands["quickuvm.openVerificationView"](), wait(1500)]);
    G.panelSend({ v: 1, type: "ready" });
    const last = () => G.panelPosts.filter((m) => m.type === "results/full").at(-1);
    await until(() => last()?.results, 5000);
    await wait(300);
    assert.ok(last()?.results, G.log.join("\n"));
    await G.commands["quickuvm.showResults"]();
    const uri = G.ran.filter(([id]) => id === "markdown.showPreview").at(-1)[1];
    return [last().results, G.virtual["quickuvm-results"].provideTextDocumentContent(uri)];
  };
  const coverage = (t) => t.replaceAll("-covscope regfile", "-covscope soc_top");
  const mine = (files) => Object.fromEntries(Object.entries(files).map(([f, t]) => [f, coverage(t)]));

  const [s, text] = await shown({ "soc.quickuvm.yaml": bench(), ...mine(runs(all)) }, "soc.quickuvm.yaml");
  assert.deepEqual(s.runs.map((r) => [r.run, r.test, r.fields?.values.map((v) => `${v.address}=${v.value}/${v.given}`)]), [
    ["mix_slow", "mix_test", ["host.idle_cycles=3/1", "test.bursts=2/0", "test.sweeps=1/0"]],
    ["mix_test", "mix_test", ["test.bursts=2/0", "test.sweeps=1/0"]],
    ["quiet", "mix_test", undefined],
  ]);
  assert.match(text, /\| `quiet` \(`mix_test`\) \| 1 \| PASS \| not known \|/);

  // no run prints a field: said only where the configuration, or a block of it, has one
  const none = { ...mine(runs(quiet)), "b.quickuvm.yaml": block("b") };
  for (const [a, told] of [[block("a", KNOBS), true], [block("a"), false]]) {
    const [one, report] = await shown({ "top.quickuvm.yaml": composed("a", "b"), "a.quickuvm.yaml": a, ...none }, "top.quickuvm.yaml");
    assert.equal("hasFields" in one, told);
    assert.equal(/onfiguration of the runs/.test(report), told, report);
  }
});

console.log(`\ntest-host: ${passed} tests passed.`);
process.exit(0); // the watchers and timers of the hosts
