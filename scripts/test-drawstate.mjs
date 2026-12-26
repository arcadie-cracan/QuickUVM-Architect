// Node tests for the drawing toggles and their undo (src/webview/drawstate.ts): a
// flip, a collapsed block, an expanded generate group, a net's rendering, the hidden
// pins — each read, written and taken back by the diagram's Ctrl+Z.
//   npm run test:drawstate
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-drawstate-"));
const load = async (entry, name) => {
  const outfile = join(outDir, `${name}.mjs`);
  await esbuild.build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "silent",
    // the `yaml` package is CJS
    banner: {
      js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);",
    },
  });
  return import(pathToFileURL(outfile));
};
const { drawMessage, readDraw, sameDraw, undoableOnSymbol, writeDraw } = await load(
  "src/webview/drawstate.ts",
  "drawstate"
);
const host = await load("src/sidecarops.ts", "sidecarops");

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

const suggestion = (net) => (net === "din" ? "label" : "wire");
const EACH = [
  { kind: "flip", id: "<ap>", h: true, v: false },
  { kind: "flip", id: "u_soc", h: true, v: true },
  { kind: "collapse", id: "agent:cmd", on: true },
  { kind: "fold", id: "g_ch[0..2].u_ch", expanded: true },
  { kind: "net", net: "ch_out", render: "label" },
  { kind: "net", net: "din", render: "wire" }, // the model suggests a label
  { kind: "pins", hidden: true },
];

/** what the host does with the message, on its own copy of the file */
function atHost(data, m) {
  switch (m.type) {
    case "node/flipped":
      return host.setFlip(data, m.viewId, m.nodeId, m.flipH, m.flipV);
    case "node/collapsed":
      return host.setCollapsed(data, m.viewId, m.nodeId, m.collapsed);
    case "fold/toggled":
      return host.setFold(data, m.viewId, m.foldId, m.collapsed);
    case "net/render":
      return host.setNetRender(data, m.viewId, m.net, m.render, suggestion(m.net));
    case "view/pins":
      return host.setHidePins(data, m.viewId, m.hidden);
    default:
      throw new Error(`no such message: ${m.type}`);
  }
}

test("a gesture, then its undo and its redo: the value goes there, back and there again", () => {
  for (const next of EACH) {
    const view = { nodes: { "<ap>": { x: 8, y: 16 } } };
    const before = readDraw(view, next, suggestion);
    assert.ok(!sameDraw(before, next), `${next.kind}: the gesture changes something`);
    writeDraw(view, next, suggestion);
    assert.deepEqual(readDraw(view, next, suggestion), next);
    const redo = readDraw(view, before, suggestion);
    writeDraw(view, before, suggestion);
    assert.deepEqual(readDraw(view, next, suggestion), before, `${next.kind}: undone`);
    assert.deepEqual(redo, next, `${next.kind}: the step kept for the redo`);
    assert.deepEqual(view.nodes["<ap>"], { x: 8, y: 16 }, "the position is not the toggle's");
  }
});

test("the webview's mirror and the file say the same after every step", () => {
  const mirror = {};
  let file = host.emptySidecar();
  const same = (what) => {
    // (the host drops what is empty; the mirror may keep an empty entry)
    const m = host.emptySidecar();
    m.views.v = structuredClone(mirror);
    for (const id of Object.keys(m.views.v.nodes ?? {})) {
      if (!Object.keys(m.views.v.nodes[id]).length) {
        delete m.views.v.nodes[id];
      }
    }
    const [a, b] = [m, file].map((d) => ({ ...host.parseSidecar(host.serializeSidecar(d)).views.v }));
    assert.deepEqual(a, b, what);
  };
  const steps = [];
  for (const next of EACH) {
    steps.push(readDraw(mirror, next, suggestion));
    writeDraw(mirror, next, suggestion);
    file = atHost(file, drawMessage("v", next));
    same(`after ${JSON.stringify(next)}`);
  }
  for (const back of steps.reverse()) {
    writeDraw(mirror, back, suggestion);
    file = atHost(file, drawMessage("v", back));
    same(`undone to ${JSON.stringify(back)}`);
  }
  assert.deepEqual(file.views, {}, "all undone: nothing is left in the file");
});

test("the two meanings of `collapsed`: true on a TB block, false on a generate group", () => {
  const view = {};
  writeDraw(view, { kind: "collapse", id: "a", on: true }, suggestion);
  writeDraw(view, { kind: "fold", id: "g", expanded: true }, suggestion);
  assert.equal(view.nodes.a.collapsed, true);
  assert.equal(view.nodes.g.collapsed, false);
  writeDraw(view, { kind: "collapse", id: "a", on: false }, suggestion);
  writeDraw(view, { kind: "fold", id: "g", expanded: false }, suggestion);
  assert.deepEqual(view.nodes, { a: {}, g: {} }, "both defaults are an absent key");
});

test("the symbol takes back the hidden pins only: the rest of the history is the schematic's", () => {
  const step = (o) => ({ pos: null, routes: null, draw: null, ...o });
  assert.ok(undoableOnSymbol(step({ draw: [{ kind: "pins", hidden: false }] })));
  assert.ok(!undoableOnSymbol(step({ draw: [{ kind: "flip", id: "u", h: false, v: false }] })));
  assert.ok(!undoableOnSymbol(step({ pos: { u: { x: 0, y: 0 } } })), "a move");
  assert.ok(!undoableOnSymbol(step({ routes: {} })), "a wire");
  assert.ok(!undoableOnSymbol(step({})), "a note or a colour");
});

console.log(`\n${passed} drawing-toggle tests passed.`);
