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
const { drawMessage, holdTaken, readDraw, renameInView, renameInViews, renameView, sameDraw, settleLevels, undoableOnSymbol, writeDraw } = await load(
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

const renamed = (view, pairs) => {
  const v = structuredClone(view);
  renameInView(v, pairs);
  return v;
};

test("a rename is a move: the new id has what the old one had, and the old one nothing", () => {
  const seat = { x: 640, y: 0, flipH: true, collapsed: true, color: "red" };
  const v = renamed({ nodes: { "sb:sbd": seat, "agent:a": { x: 0, y: 0 } } }, [["sb:sbd", "sb:taste_sb"]]);
  assert.deepEqual(v.nodes, { "sb:taste_sb": seat, "agent:a": { x: 0, y: 0 } }, "the next sbd is placed like any new block");
  // what a deleted block left under the new name is not the renamed one's
  assert.deepEqual(renamed({ nodes: { "sb:x": { x: 1, y: 1 }, "sb:y": seat } }, [["sb:x", "sb:y"]]).nodes, { "sb:y": { x: 1, y: 1 } });
  assert.deepEqual(renamed({}, [["sb:x", "sb:y"]]), {});
  assert.doesNotThrow(() => renameInView(undefined, [["sb:x", "sb:y"]]));
});

test("ids that shift: two scoreboards named x, the first gets another name", () => {
  const first = { x: 8, y: 16, flipH: true, color: "red" };
  const second = { x: 80, y: 160, flipV: true };
  const pairs = [["sb:x", "sb:y"], ["sb:x#2", "sb:x"]];
  for (const order of [pairs, [...pairs].reverse()]) {
    const v = renamed({ nodes: { "sb:x": first, "sb:x#2": second } }, order);
    assert.deepEqual(v.nodes, { "sb:y": first, "sb:x": second });
  }
});

test("the routes of its wires and its place in a frame move with a renamed block", () => {
  const r = (n) => ({ route: `source+${n}` });
  const v = renamed(
    {
      edges: { "e:agent:cmd.if": r(8), "e:cov:cmd": r(16), "e:if:cmd": r(24), "e:vsqr.cmd": r(32), "e:agent:cmd2.if": r(40), "e:cov:c": r(48) },
      frames: { "frame:1": { members: ["agent:cmd", "agent:cmd2"] } },
    },
    [["agent:cmd", "agent:c"], ["cov:cmd", "cov:c"], ["<if>.cmd", "<if>.c"]]
  );
  assert.deepEqual(v.edges, { "e:agent:c.if": r(8), "e:cov:c": r(16), "e:if:c": r(24), "e:vsqr.c": r(32), "e:agent:cmd2.if": r(40) });
  assert.deepEqual(v.frames["frame:1"].members, ["agent:c", "agent:cmd2"]);
  const sb = renamed({ edges: { "e:sb:x.source": r(8), "e:sb:x#2.source": r(16) } }, [["sb:x", "sb:y"], ["sb:x#2", "sb:x"]]);
  assert.deepEqual(sb.edges, { "e:sb:y.source": r(8), "e:sb:x.source": r(16) });
  const sub = renamed({ edges: { "e:conn:a.p->b.q": r(8), "e:conn:b.q->a.p#2": r(16) } }, [["sub:a", "sub:z"]]);
  assert.deepEqual(sub.edges, { "e:conn:z.p->b.q": r(8), "e:conn:b.q->z.p#2": r(16) });
});

test("the FILE after a rename: an agent, and the level that is its inside", () => {
  const level = { from: "tb:f|agent:a", to: "tb:f|agent:b" };
  const pairs = [["agent:a", "agent:b"], ["cov:a", "cov:b"], ["<if>.a", "<if>.b"]];
  const inside = { nodes: { "u.driver": { x: 8, y: 8, flipV: true } }, notes: { "note:1": { x: 0, y: 0, text: "why" } } };
  const views = {
    "tb:f|env": { nodes: { "agent:a": { x: 0, y: 8 }, "cov:a": { x: 8, y: 8, collapsed: true } } },
    [level.from]: inside,
    [level.to]: { nodes: { "u.monitor": { x: 800, y: 800 } } }, // an agent b deleted long ago
  };
  const file = host.parseSidecar(host.serializeSidecar({ schema_version: 1, views, orphans: [] }));
  host.renameNodes(file, "tb:f|env", pairs, level);
  const now = host.parseSidecar(host.serializeSidecar(file)).views;
  assert.deepEqual(now, {
    "tb:f|env": { nodes: { "agent:b": { x: 0, y: 8 }, "cov:b": { x: 8, y: 8, collapsed: true } } },
    [level.to]: inside,
  });
  // an agent never opened has nothing to move: nothing is deleted for it
  host.renameNodes(file, "tb:f|env", [["agent:b", "agent:c"]], { from: "tb:f|agent:x", to: level.to });
  assert.deepEqual(file.views[level.to].notes, inside.notes);
  host.renameNodes(file, "tb:other", pairs);
  assert.equal(file.views["tb:other"], undefined, "no view is made for nothing");
  // another surface that drew the new id first FOUND it a place: the file's is kept
  host.setPositions(file, "tb:f|env", { "agent:c": { x: 1, y: 1 }, "sb:s": { x: 2, y: 2 } }, true);
  assert.equal(file.views["tb:f|env"].nodes["agent:c"].y, 8);
  assert.equal(file.views["tb:f|env"].nodes["sb:s"].x, 2);
});

/** One webview and its file, over a list of renders: what `applyPendingRename` does
 *  (src/webview/main.ts), with the settling and the moves of the real code. */
function surface(views) {
  const mirror = structuredClone(views);
  const file = { schema_version: 1, views: structuredClone(views), orphans: [] };
  const done = [];
  const known = new Map();
  const held = new Set();
  return {
    mirror,
    file,
    held,
    moves: 0,
    // `others`: what the levels not on screen would draw from the same text
    render(key, ids, arrived = null, others = {}) {
      settleLevels({
        key,
        idsAt: (k) => (k === key ? new Set(ids) : others[k] ? new Set(others[k]) : null),
        known,
        held,
        views: mirror,
        done,
        arrived,
        move: (r) => {
          this.moves += 1;
          renameInViews(mirror, r);
          host.renameNodes(file, r.key, r.pairs, r.level);
        },
      });
      const filled = (v) => Object.fromEntries(Object.entries(v).filter(([, x]) => Object.keys(x).length));
      assert.deepEqual(filled(file.views), filled(mirror), "the file says what the webview draws");
    },
  };
}
const agentRename = (a, b) => ({
  key: "tb:f|env",
  pairs: [[`agent:${a}`, `agent:${b}`], [`cov:${a}`, `cov:${b}`]],
  level: { from: `tb:f|agent:${a}`, to: `tb:f|agent:${b}` },
});
const env = (a) => [`agent:${a}`, `cov:${a}`, "agent:rsp"];
const note = (text) => ({ notes: { "note:1": { x: 0, y: 0, text } } });
const arranged = () => ({
  "tb:f|env": {
    nodes: { "agent:cmd": { x: 8, y: 8, flipH: true, color: "red" }, "cov:cmd": { x: 80, y: 8, color: "blue" }, "agent:rsp": { x: 8, y: 400 } },
  },
  "tb:f|agent:cmd": { nodes: { "u.driver": { x: 8, y: 8 } }, ...note("why") },
});

test("a rename back to the previous name, and one repeated after its undo, lose nothing", () => {
  for (const start of [arranged(), { "tb:f|env": { nodes: { "agent:cmd": { color: "red" } } }, "tb:f|agent:cmd": note("why") }]) {
    const s = surface(start);
    s.render("tb:f|env", env("cmd"));
    s.render("tb:f|env", env("req"), agentRename("cmd", "req"));
    assert.equal(s.mirror["tb:f|agent:cmd"], undefined);
    s.render("tb:f|env", env("cmd"), agentRename("req", "cmd")); // F2 again, not Ctrl+Z
    assert.deepEqual(s.mirror, start);
    s.render("tb:f|env", env("cmd"));
    s.render("tb:f|agent:cmd", ["u.driver"]); // another level and back
    s.render("tb:f|env", env("cmd"));
    assert.deepEqual(s.mirror, start);
    // renamed, the YAML's undo, renamed again, undone again
    s.render("tb:f|env", env("req"), agentRename("cmd", "req"));
    s.render("tb:f|env", env("cmd"));
    assert.deepEqual(s.mirror, start, "the undo gives everything back");
    s.render("tb:f|env", env("req"), agentRename("cmd", "req"));
    s.render("tb:f|env", env("req"));
    assert.deepEqual(s.mirror["tb:f|agent:req"], start["tb:f|agent:cmd"]);
    s.render("tb:f|env", env("cmd"));
    s.render("tb:f|env", env("req")); // the redo
    s.render("tb:f|env", env("cmd"));
    assert.deepEqual(s.mirror, start);
    assert.equal(s.moves, 8, "each step moves once");
  }
});

test("the wire of the interface, drawn at the testbench level only, keeps its route", () => {
  const wires = (...names) => ({ edges: Object.fromEntries(names.map((n, i) => [`e:if:${n}`, { route: `source+${8 * i + 8}` }])) });
  const start = { ...arranged(), "tb:f|": { nodes: { env: { x: 0, y: 0 } }, ...wires("cmd", "rsp") } };
  const s = surface(start);
  s.render("tb:f|env", env("cmd"));
  s.render("tb:f|env", env("req"), agentRename("cmd", "req"));
  assert.deepEqual(s.mirror["tb:f|"], { nodes: { env: { x: 0, y: 0 } }, ...wires("req", "rsp") });
  s.render("tb:f|env", env("cmd")); // the YAML's undo
  assert.deepEqual(s.mirror, start);
  // the views whose history names ids that are gone: the testbench level only then
  const stale = (views, r) => renameInViews(structuredClone(views), r);
  const r = agentRename("cmd", "req");
  assert.deepEqual(stale(start, r), [r.key, r.level.from, r.level.to, "tb:f|"]);
  // (a route that was reset is in the history only)
  assert.deepEqual(stale({ "tb:f|": {} }, r), [r.key, r.level.from, r.level.to, "tb:f|"]);
  assert.deepEqual(stale(start, { key: r.key, pairs: [["sb:x", "sb:y"]] }), [r.key]);
  assert.deepEqual(stale({ "tb:f|": wires("cmd") }, { key: "tb:f|", pairs: r.pairs }), ["tb:f|"], "renamed on that level itself");
  // another configuration's, and a design view, are other files' business
  const other = { "tb:g|": wires("cmd"), "": wires("cmd"), "top.u": wires("cmd") };
  const same = structuredClone(other);
  renameInViews(same, r);
  renameInViews(same, { key: "top", pairs: r.pairs });
  assert.deepEqual(same, other);
});

test("the YAML's undo while ANOTHER level is on screen: the wire has its route at once", () => {
  const root = (n) => ({ edges: { [`e:if:${n}`]: { route: "source+16" } } });
  const start = { ...arranged(), "tb:f|": root("cmd") };
  const s = surface(start);
  const at = (key, ids, a, arrived) => s.render(key, ids, arrived, { "tb:f|env": env(a), "tb:f|": ["dut", "env"], "tb:g|env": env("cmd") });
  at("tb:f|env", env("cmd"), "cmd");
  at("tb:f|env", env("req"), "req", agentRename("cmd", "req"));
  at("tb:f|", ["dut", "env"], "req");
  assert.deepEqual(s.mirror["tb:f|"], root("req"));
  at("tb:g|", ["dut", "env"], "req"); // another configuration says nothing about this one
  assert.deepEqual(s.mirror["tb:f|"], root("req"));
  at("tb:f|", ["dut", "env"], "cmd"); // the undo
  assert.deepEqual(s.mirror, start);
  at("tb:f|", ["dut", "env"], "req"); // the redo
  assert.deepEqual(s.mirror["tb:f|"], root("req"));
  // a route drawn meanwhile under the old name (another surface's) is not written over
  s.mirror["tb:f|"].edges["e:if:cmd"] = { route: "source+80" };
  s.file.views["tb:f|"].edges["e:if:cmd"] = { route: "source+80" };
  at("tb:f|", ["dut", "env"], "cmd");
  assert.deepEqual(s.mirror["tb:f|"].edges["e:if:cmd"], { route: "source+80" });
});

test("a renamed agent deleted next to a NEW agent of the old name: nothing is written over", () => {
  // a level nobody arranged: no block has a seat that tells the two apart
  const s = surface({ "tb:f|env": {}, "tb:f|agent:cmd": note("why") });
  s.render("tb:f|env", env("cmd"));
  s.render("tb:f|env", env("req"), agentRename("cmd", "req"));
  s.render("tb:f|env", [...env("req"), ...env("cmd")]);
  s.mirror["tb:f|agent:cmd"] = note("the new cmd's");
  s.file.views["tb:f|agent:cmd"] = note("the new cmd's");
  const both = structuredClone(s.mirror);
  s.render("tb:f|env", env("cmd"));
  assert.deepEqual(s.mirror, both);
  s.render("tb:f|agent:cmd", ["u.driver"]);
  s.render("tb:f|env", env("cmd"));
  assert.deepEqual(s.mirror, both, "also when another level was drawn in between");
  // on an arranged level its seat tells
  const t = surface(arranged());
  t.render("tb:f|env", env("cmd"));
  t.render("tb:f|env", env("req"), agentRename("cmd", "req"));
  t.mirror["tb:f|env"].nodes["agent:cmd"] = { x: 900, y: 900 };
  t.file.views["tb:f|env"].nodes["agent:cmd"] = { x: 900, y: 900 };
  t.render("tb:f|env", env("cmd"));
  assert.equal(t.moves, 1);
});

test("ids that shift go back with the YAML's undo, and forward with its redo", () => {
  const start = { "tb:f|env": { nodes: { "sb:x": { x: 1, y: 1 }, "sb:x#2": { x: 2, y: 2 } } } };
  const s = surface(start);
  s.render("tb:f|env", ["sb:x", "sb:x#2"]);
  s.render("tb:f|env", ["sb:y", "sb:x"], { key: "tb:f|env", pairs: [["sb:x", "sb:y"], ["sb:x#2", "sb:x"]] });
  const after = structuredClone(s.mirror);
  s.render("tb:f|env", ["sb:x", "sb:x#2"]);
  assert.deepEqual(s.mirror, start);
  s.render("tb:f|env", ["sb:y", "sb:x"]);
  assert.deepEqual(s.mirror, after);
  assert.equal(s.moves, 3);
});

test("the same rename said twice moves once", () => {
  const once = renamed(arranged()["tb:f|env"], agentRename("cmd", "req").pairs);
  assert.deepEqual(renamed(once, agentRename("cmd", "req").pairs), once);
  const views = arranged();
  const { level } = agentRename("cmd", "req");
  renameView(views, level);
  const moved = structuredClone(views);
  renameView(views, level);
  assert.deepEqual(views, moved);
});

test("a name taken again: the wires of a deleted block of that name are routed by nobody's hand", () => {
  const r = (n) => ({ route: `source+${n}` });
  const seat = (x) => ({ x, y: 0 });
  const start = {
    "tb:f|": { edges: { "e:if:old": r(8), "e:if:rsp": r(16), "e:conn:b.p->a.q": r(24) } },
    "tb:f|env": {
      nodes: { "agent:old": seat(1), "agent:rsp": seat(3) },
      edges: { "e:agent:old.ap": r(8), "e:vsqr.old": r(16), "e:cov:old": r(24), "e:agent:older.ap": r(32), "e:sb:x#2.source": r(40), "e:sb:sbd.source": r(48) },
      frames: { "frame:1": { members: ["agent:old", "agent:rsp"] } },
    },
    "tb:f|agent:old": note("it may be this agent's own, from before a change by hand"),
    "tb:g|": { edges: { "e:if:old": r(8) } },
  };
  const file = { schema_version: 1, views: structuredClone(start), orphans: [] };
  const back = host.forgetBlock(file, "tb:f", "agent", "old");
  const left = structuredClone(start);
  delete left["tb:f|"].edges["e:if:old"];
  for (const id of ["e:agent:old.ap", "e:vsqr.old", "e:cov:old"]) {
    delete left["tb:f|env"].edges[id];
  }
  assert.deepEqual(file.views, left, "another configuration, a longer name, and what the user wrote stay");
  assert.equal(host.forgetBlock(file, "tb:f", "agent", "old"), undefined, "nothing more to forget");
  // the rename that follows: an agent without a route of its own gets none
  const then = structuredClone(file);
  delete then.views["tb:f|"].edges["e:if:rsp"];
  host.renameNodes(then, "tb:f|env", agentRename("rsp", "old").pairs, agentRename("rsp", "old").level);
  assert.deepEqual(then.views["tb:f|"].edges, { "e:conn:b.p->a.q": r(24) });
  // the edit was not made after all
  back();
  assert.deepEqual(file.views, start);

  host.forgetBlock(file, "tb:f", "scoreboard", "x");
  assert.equal(host.forgetBlock(file, "tb:f", "scoreboard", "sbd", new Set(["sb:sbd"])), undefined, "an unnamed scoreboard is drawn under that id");
  assert.deepEqual(Object.keys(file.views["tb:f|env"].edges).filter((id) => id.startsWith("e:sb:")), ["e:sb:sbd.source"]);
  // a view left with nothing goes, and comes back
  const wires = { schema_version: 1, orphans: [], views: { "tb:f|": { edges: { "e:conn:b.p->a.q": r(8) } } } };
  const again = host.forgetBlock(wires, "tb:f", "subenv", "b");
  assert.deepEqual(wires.views, {});
  again();
  assert.deepEqual(wires.views, { "tb:f|": { edges: { "e:conn:b.p->a.q": r(8) } } });
});

test("a name taken by ANOTHER surface: no undo is seen in it, and the YAML's undo past it still works", () => {
  // here cmd -> req; elsewhere req is deleted or not, and rsp becomes cmd; then the YAML
  // is undone to the beginning
  const before = [...env("cmd")];
  for (const deleted of [false, true]) {
    for (const told of [true, false]) {
      // a level nobody arranged: no seat says whose a name is
      const start = { "tb:f|env": { nodes: { "agent:cmd": { color: "red" } } }, "tb:f|agent:cmd": note("why") };
      const s = surface(start);
      s.render("tb:f|env", before);
      s.render("tb:f|env", env("req"), agentRename("cmd", "req"));
      const renamedView = structuredClone(s.mirror);
      const gone = ["agent:rsp"];
      if (deleted) {
        s.render("tb:f|env", gone);
      }
      if (told) {
        holdTaken(s.held, { config: "tb:f", ids: ["agent:cmd", "cov:cmd"] });
      }
      s.render("tb:f|env", deleted ? gone : env("req")); // the layout comes first
      const taken = deleted ? ["agent:cmd"] : ["agent:cmd", "agent:req", "cov:req"];
      s.render("tb:f|env", taken);
      if (told || !deleted) {
        assert.deepEqual(s.mirror, renamedView, "nothing of req goes to the new cmd");
      } else {
        assert.equal(s.moves, 2, "not told, it reads as the undo");
        continue;
      }
      assert.deepEqual([...s.held], [], "drawn: none is held any longer, its collector (it has none) neither");
      s.render("tb:f|env", taken);
      if (deleted) {
        s.render("tb:f|env", gone);
      }
      s.render("tb:f|env", env("req"));
      s.render("tb:f|env", before);
      assert.deepEqual(s.mirror, start, "undone to the beginning");
    }
  }
  // each message replaces what was held of its configuration, and of no other
  const held = new Set(["tb:f|agent:a", "tb:g|agent:a"]);
  holdTaken(held, { config: "tb:f", ids: ["agent:b"] });
  assert.deepEqual([...held], ["tb:g|agent:a", "tb:f|agent:b"]);
  holdTaken(held, { config: "tb:f", ids: [] });
  assert.deepEqual([...held], ["tb:g|agent:a"]);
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
