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
import { basename, join } from "node:path";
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
async function open(files, { settings = {}, answer = {}, parser, folders, ...rest } = {}) {
  const ws = realpathSync.native(mkdtempSync(join(tmpdir(), "quickuvm-ws-")));
  writeFileSync(join(ws, "soc.sv"), "// read by nobody: the parser is a stub\n");
  for (const [f, text] of Object.entries(files)) {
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

console.log(`\ntest-host: ${passed} tests passed.`);
process.exit(0); // the watchers and timers of the hosts
