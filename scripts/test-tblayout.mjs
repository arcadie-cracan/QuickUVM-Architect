// Node tests for the verification view layout (src/webview/tbschematic.ts
// — layoutTb with real ELK): npm run test:tblayout
//
// Covers the key invariants of the drift from the "drag + TB positions" slice:
//  - the TbPlaced ports are RELATIVE to the node origin (anchor = n.x +
//    offset), not absolute — otherwise the wires don't follow the block on drag;
//  - layoutTb accepts seeds (interactive ELK) without crashing.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import esbuild from "esbuild";

const dir = mkdtempSync(join(tmpdir(), "quickuvm-tblayout-"));
await esbuild.build({
  entryPoints: ["src/webview/tbscene.ts"],
  outfile: join(dir, "scene.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
await esbuild.build({
  entryPoints: ["src/webview/tbschematic.ts"],
  outfile: join(dir, "tb.mjs"),
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
  // `router`/`svg` are clean ESM; elkjs (CJS) is linked via require in the banner
  banner: {
    js: "import { createRequire as _cr } from 'module'; const require=_cr(import.meta.url);",
  },
});
const { buildTbScene } = await import(pathToFileURL(join(dir, "scene.mjs")));
const { layoutTb, anchor, placeNew, placeStimulus, takenSeats, testFrame } = await import(pathToFileURL(join(dir, "tb.mjs")));
const require = createRequire(import.meta.url);
const ELK = require("elkjs/lib/elk.bundled.js");
const elk = new ELK();
const measure = (t) => t.length * 7;

let passed = 0;
async function test(name, fn) {
  await fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

const CFG = {
  project: { name: "demo" },
  dut: { name: "soc_top", clock: "clk", reset: "rst_n" },
  agents: [{ name: "cmd", interface: "cmd_if" }, { name: "rsp", active: false }],
  analysis: { scoreboards: [{ name: "sbd", source: "cmd", monitor: "rsp" }] },
};

await test("docs/08 R13: the widget rows are counted in the box (the pills fit)", async () => {
  const scene = buildTbScene(CFG, "env", "d.yaml");
  const layout = await layoutTb(elk, scene, measure);
  const sb = layout.nodes.get("sb:sbd");
  const noWidgets = { ...scene, nodes: scene.nodes.map((n) => ({ ...n, widgets: [] })) };
  const bare = (await layoutTb(elk, noWidgets, measure)).nodes.get("sb:sbd");
  // two pills (4 + 2*18 = 40px of text height) make the box taller than the
  // port-driven minimum it had without them, on the 8px grid
  assert.ok(sb.h > bare.h, `with widgets ${sb.h} vs without ${bare.h}`);
  assert.equal(sb.h % 8, 0);
  // the mono measurer is asked for the pill text: a wide label widens the box
  const wide = { ...scene, nodes: scene.nodes.map((n) => n.id === "sb:sbd" ? { ...n, widgets: [{ ...n.widgets[0], label: "match: out_of_order (a_very_long_key_name)" }] } : n) };
  const w = (await layoutTb(elk, wide, measure)).nodes.get("sb:sbd");
  assert.ok(w.w > sb.w, `wide label ${w.w} vs ${sb.w}`);
});

await test("docs/08 R18: a block collapsed to its header is shorter, keeps its ports, and is marked", async () => {
  const scene = buildTbScene(CFG, "env", "d.yaml");
  const full = (await layoutTb(elk, scene, measure)).nodes.get("agent:cmd");
  const layout = await layoutTb(elk, scene, measure, undefined, undefined, new Set(["agent:cmd"]));
  const c = layout.nodes.get("agent:cmd");
  assert.equal(c.collapsed, true);
  assert.ok(c.h < full.h, `collapsed ${c.h} < full ${full.h}`);
  assert.equal(c.h % 8, 0, "still on the grid");
  assert.equal(c.ports.size, full.ports.size, "the ports stay: the wires still connect");
  assert.equal(layout.nodes.get("agent:rsp").collapsed, undefined, "only the named block");
});

await test("the ports are RELATIVE to the node origin (0 or w)", async () => {
  const scene = buildTbScene(CFG, "", "d.yaml");
  const layout = await layoutTb(elk, scene, measure);
  let checked = 0;
  for (const p of layout.nodes.values()) {
    for (const port of p.ports.values()) {
      // relative: WEST = 0, EAST = the node width. Absolute would be p.x + offset,
      // i.e. >= p.x (always shifted by the node position on the canvas)
      assert.ok(
        port.x === 0 || port.x === p.w,
        `port ${JSON.stringify(port)} is not relative (w=${p.w}, node.x=${p.x})`
      );
      // the port y is relative (in the port band, < the node height)
      assert.ok(port.y >= 0 && port.y <= p.h, `port.y ${port.y} is not relative`);
      checked += 1;
    }
  }
  assert.ok(checked > 0, "no port to check");
});

await test("layoutTb accepts seeds (interactive ELK) without crashing", async () => {
  const scene = buildTbScene(CFG, "env", "d.yaml");
  const ids = scene.nodes.map((n) => n.id);
  // partial seeds: only a few nodes have positions
  const seeds = new Map([
    [ids[0], { x: 40, y: 40 }],
    [ids[1] ?? ids[0], { x: 40, y: 200 }],
  ]);
  const layout = await layoutTb(elk, scene, measure, seeds);
  // all scene nodes appear in the layout, the ports stay relative
  for (const n of scene.nodes) {
    assert.ok(layout.nodes.has(n.id), `node ${n.id} is missing from the layout`);
  }
  for (const p of layout.nodes.values()) {
    for (const port of p.ports.values()) {
      assert.ok(port.x === 0 || port.x === p.w, "a non-relative port with seeds");
    }
  }
});

await test("flip H on a block: the ports' sides swap west<->east", async () => {
  const scene = buildTbScene(CFG, "agent:cmd", "d.yaml");
  const plain = await layoutTb(elk, scene, measure);
  const flips = new Map([["u.monitor", { h: true, v: false }]]);
  const flipped = await layoutTb(elk, scene, measure, undefined, flips);
  const sideOf = (layout, port) =>
    [...layout.nodes.get("u.monitor").node.ports].find((p) => p.port === port)?.side;
  // the monitor has if(west) + ap(east); flip H swaps their side
  assert.equal(sideOf(plain, "if"), "WEST");
  assert.equal(sideOf(plain, "ap"), "EAST");
  assert.equal(sideOf(flipped, "if"), "EAST");
  assert.equal(sideOf(flipped, "ap"), "WEST");
});

await test("flip on a boundary flag = a LOCAL flip (flipH), without moving the ELK side", async () => {
  // Flip on a flag is a LOCAL horizontal mirror: it mirrors the shape +
  // moves the anchor to the opposite side of the flag, BUT does not change its
  // ELK position/side (FIRST/LAST_SEPARATE stays satisfied, so ELK does NOT throw —
  // a flip on the opposite side would have thrown, see the probes in CLAUDE.md).
  const scene = buildTbScene(CFG, "agent:cmd", "d.yaml");
  const plain = await layoutTb(elk, scene, measure);
  const seeds = new Map(scene.nodes.map((n, i) => [n.id, { x: 40 + i * 180, y: 40 }]));
  scene.boundary.forEach((b, i) => seeds.set(b.id, { x: 600, y: 40 + i * 160 }));
  const flips = new Map([["<ap>", { h: true, v: false }]]);
  const flipped = await layoutTb(elk, scene, measure, seeds, flips); // does not throw
  const ap0 = plain.boundary.get("<ap>");
  const ap1 = flipped.boundary.get("<ap>");
  assert.equal(ap1.b.side, ap0.b.side); // ELK side unchanged (no throw)
  assert.equal(ap1.flipH, true); // but flipped locally (shape+anchor are mirrored)
  assert.ok(!plain.boundary.get("<ap>").flipH); // non-flipped by default
  // the anchor — the drag aligns a flag by it (nodeAlignPts in main.ts), not
  // by its centre — is on the inner side, and on the outer one once flipped
  const rel = (lay) => {
    const b = lay.boundary.get("<ap>");
    const a = anchor(lay, "<ap>", null);
    return { x: a.x - b.x, y: a.y - b.y, w: b.w };
  };
  const r0 = rel(plain);
  const r1 = rel(flipped);
  assert.equal(r0.x, ap0.b.side === "WEST" ? r0.w : 0);
  assert.equal(r1.x, ap1.b.side === "WEST" ? 0 : r1.w);
  assert.equal(r0.y, 8); // BPORT_H / 2: the row centre
  assert.equal(r1.y, 8);
});

// ---- a new element on an ARRANGED level ----------------------------------------
// Found by driving part 2 of the tutorial in a real window (Dec 2026): two
// scoreboards and a collector added one after the other were all pinned at one
// position. ELK gives every element without a seed the same row, in its own frame.
const BENCH = (analysis) => ({
  project: { name: "d" },
  dut: { name: "sub", clock: "clk", reset: "rst_n" },
  agents: [
    { name: "jb1", interface: "jb1_if", sequence_item: "jb1_seq_item" },
    { name: "jb2", interface: "jb2_if", sequence_item: "jb2_seq_item" },
  ],
  analysis,
});
// the positions of that window: the level had been arranged by hand
const ARRANGED = {
  "<if>.jb1": [256, 48], "<if>.jb2": [256, 352], "agent:jb1": [24, 16],
  "agent:jb2": [24, 320], "cov:jb1": [256, 200], vsqr: [-232, 152],
};
const boxesOf = (l) => [
  ...[...l.nodes].map(([id, n]) => ({ id, x: n.x, y: n.y, w: n.w, h: n.h })),
  ...[...l.boundary].map(([id, b]) => ({ id, x: b.x, y: b.y, w: b.w, h: 16 })),
];
const clashes = (l) => {
  const b = boxesOf(l);
  return b.flatMap((p, i) =>
    b.slice(i + 1)
      .filter((q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h)
      .map((q) => `${p.id} over ${q.id}`)
  );
};
/** one render of the level, as renderTb does it: layout, seeds forced, placed, pinned */
async function render(cfg, pos, place = true, drawn) {
  const scene = buildTbScene(cfg, "env", "d.yaml");
  const seeds = new Map(Object.entries(pos).map(([id, [x, y]]) => [id, { x, y }]));
  const l = await layoutTb(elk, scene, measure, seeds);
  const elkX = new Map([...l.nodes, ...l.boundary].map(([id, p]) => [id, p.x]));
  if (drawn) takenSeats(l, seeds, new Set(drawn)).forEach((id) => seeds.delete(id));
  for (const [id, s] of seeds) {
    Object.assign(l.nodes.get(id) ?? l.boundary.get(id) ?? {}, s);
  }
  if (place) placeNew(l, scene.edges, new Set(seeds.keys()), elkX);
  const next = { ...pos };
  for (const b of boxesOf(l)) next[b.id] = [b.x, b.y];
  return { l, pos: next };
}
const SB = (n) => ({ name: `taste${n}_sb`, source: `jb${n}` });
const STEPS = [
  { scoreboards: [SB(1)], coverage: ["jb1"] },
  { scoreboards: [SB(1), SB(2)], coverage: ["jb1"] },
  { scoreboards: [SB(1), SB(2)], coverage: ["jb1", "jb2"] },
];

await test("components added one by one to an arranged level never cover each other", async () => {
  let pos = ARRANGED;
  for (const a of STEPS) {
    const before = pos;
    const r = await render(BENCH(a), pos);
    assert.deepEqual(clashes(r.l), []);
    for (const id of Object.keys(before)) {
      assert.deepEqual(r.pos[id], before[id], `${id} was moved`);
    }
    pos = r.pos;
  }
  // the column of the known collector, not a frame of ELK's own; jb2's next to jb2
  for (const id of ["sb:taste1_sb", "sb:taste2_sb", "cov:jb2"]) {
    assert.equal(pos[id][0], 256, id);
    assert.ok(pos[id][0] % 8 === 0 && pos[id][1] % 8 === 0, `${id} is off the grid`);
  }
  assert.ok(pos["sb:taste2_sb"][1] > pos["<if>.jb2"][1], "taste2_sb is by its agent");
});

await test("the control: without the placement the same steps stack three boxes", async () => {
  let pos = ARRANGED;
  let r;
  for (const a of STEPS) {
    r = await render(BENCH(a), pos, false);
    pos = r.pos;
  }
  assert.ok(clashes(r.l).length >= 3, clashes(r.l).join());
});

await test("a component of a deleted one's name, whose seat another has taken since, is placed beside it", async () => {
  const one = (sb) => BENCH({ scoreboards: [sb], coverage: ["jb1"] });
  const first = await render(one(SB(1)), ARRANGED);
  const other = { ...SB(1), name: "other" };
  // (the seat of the deleted one is kept: its undo has it again)
  const second = await render(one(other), first.pos);
  assert.deepEqual(second.pos["sb:other"], first.pos["sb:taste1_sb"]);
  const both = BENCH({ scoreboards: [other, SB(1)], coverage: ["jb1"] });
  const drawn = [...second.l.nodes.keys()];
  assert.ok(clashes((await render(both, second.pos)).l).length, "the control");
  const r = await render(both, second.pos, true, drawn);
  assert.deepEqual(clashes(r.l), []);
  assert.deepEqual(r.pos["sb:other"], second.pos["sb:other"], "the one that was there stays");
  // nobody on it: the seat is the component's again
  const undone = await render(one(SB(1)), second.pos, true, drawn);
  assert.deepEqual(undone.pos["sb:taste1_sb"], first.pos["sb:taste1_sb"]);
});

await test("several new elements at once, and an agent with its flag, find free places", async () => {
  const all = await render(BENCH(STEPS[2]), ARRANGED);
  assert.deepEqual(clashes(all.l), []);
  const cfg = BENCH(STEPS[2]);
  cfg.agents.push({ name: "jb3", interface: "jb3_if", sequence_item: "jb3_seq_item" });
  const more = await render(cfg, all.pos);
  assert.deepEqual(clashes(more.l), []);
  assert.equal(more.pos["agent:jb3"][0], ARRANGED["agent:jb1"][0], "in the agents' column");
  assert.ok(more.pos["agent:jb3"][1] > ARRANGED["agent:jb2"][1], "below, not above");
  // seeds of elements that are gone say nothing about where the others are
  const gone = await render(BENCH(STEPS[2]), { "sb:old": [5000, 5000] });
  assert.deepEqual(clashes(gone.l), []);
});

await test("the frame of the shown test holds the Env and the sequence, never the DUT (D37)", async () => {
  const cfg = { ...CFG, tests: [{ name: "smoke" }, { name: "other" }] };
  const scene = buildTbScene(cfg, "", "d.yaml");
  const l = await layoutTb(elk, scene, measure);
  const inside = (id) => {
    const f = testFrame(scene, l, measure);
    const n = l.nodes.get(id);
    return n.x < f.x + f.w && n.x + n.w > f.x && n.y < f.y + f.h && n.y + n.h > f.y;
  };
  assert.deepEqual(["dut", "env", "stimulus"].map(inside), [false, true, true], "ELK's own layout");
  // the interfaces' names are the DUT's: outside the test, however long
  const wide = buildTbScene({ dut: { name: "d" }, agents: [{ name: "an_agent_with_a_long_name" }] }, "", "d.yaml");
  const wl = await layoutTb(elk, wide, measure);
  const labels = Object.fromEntries(wide.nodes.map((n) => [n.id, n.ports.map((p) => p.label).filter(Boolean)]));
  assert.deepEqual([labels.dut, labels.env], [["an_agent_with_a_long_name_if"], ["an_agent_with_a_long_name.sqr"]]);
  const wd = wl.nodes.get("dut");
  assert.ok(wd.x + wd.w + 12 + 6 * labels.dut[0].length < testFrame(wide, wl, measure).x);
  // ... and the sequencer's name does not reach the sequence's own, placed by either
  const gapOf = () => wl.nodes.get("stimulus").x - wl.nodes.get("env").x - wl.nodes.get("env").w;
  assert.ok(gapOf() > 24 + 6 * (labels.env[0].length + 5));
  placeStimulus(wl);
  assert.ok(gapOf() > 24 + 6 * (labels.env[0].length + 5));
  // an arranged level from before the tests were drawn, with the DUT on every side
  const [env, dut] = ["env", "dut"].map((id) => l.nodes.get(id));
  Object.assign(env, { x: 400, y: 400 });
  for (const [x, y] of [[40, 400], [400 + env.w + 80, 400], [400 + env.w + 80, 320], [400, 40], [400, 1000]]) {
    Object.assign(dut, { x, y });
    placeStimulus(l);
    assert.deepEqual(["dut", "env", "stimulus"].map(inside), [false, true, true], `DUT at ${x},${y}`);
    const s = l.nodes.get("stimulus");
    assert.ok(s.x % 8 === 0 && s.y % 8 === 0 && (s.x >= env.x + env.w || s.y >= env.y + env.h), "beside the Env, on the grid");
  }
  // a sequence taller than the Env, the DUT under it: not on the DUT either
  for (const [x, y] of [[200, 160], [200, 136], [440, 40], [0, 8]]) {
    Object.assign(env, { x: 200, y: 8, h: 80 });
    Object.assign(dut, { x, y });
    const s = l.nodes.get("stimulus");
    const was = s.h;
    s.h = 168;
    placeStimulus(l);
    const over = s.x < dut.x + dut.w && dut.x < s.x + s.w && s.y < dut.y + dut.h && dut.y < s.y + s.h;
    assert.ok(!over, `the sequence covers the DUT at ${x},${y}`);
    s.h = was;
  }
  // the frame is as wide as its own texts
  const waits = buildTbScene({ dut: { name: "d" }, agents: [{ name: "a", active: false }] }, "", "d.yaml");
  const f = testFrame(waits, await layoutTb(elk, waits, measure), measure);
  assert.ok(f.w >= measure(waits.test.note) && f.nameEnd < f.w);
  assert.equal(f.note.length, 1);
  // ... but not over the DUT: the note wraps, a long name is cut
  const near = await layoutTb(elk, waits, measure);
  Object.assign(near.nodes.get("env"), { x: 8, y: 8 });
  Object.assign(near.nodes.get("dut"), { x: 8 + near.nodes.get("env").w + 48, y: 8 });
  const long = { ...waits, test: { ...waits.test, name: "a_name_of_seventy_characters_".repeat(3) } };
  const n = testFrame(long, near, measure);
  assert.ok(n.x + n.w <= near.nodes.get("dut").x && n.nameEnd < n.w && n.note.length > 1 && n.name.endsWith("…"), JSON.stringify(n));
  assert.ok(n.h > near.nodes.get("env").h + n.note.length * 16);
  // a frame the user drew around the Env stays inside, its tab in view; one around
  // the DUT and the Env has its own tab clear of this one
  const box = { x: env.x - 16, y: env.y - 40, w: env.w + 32, h: env.h + 56 };
  const plain = testFrame(scene, l, measure);
  const holds = testFrame(scene, l, measure, [{ box, members: ["env"] }]);
  assert.ok(holds.x < box.x && holds.y + 40 <= box.y && holds.x + holds.w > box.x + box.w);
  const same = testFrame(scene, l, measure, [{ box: { ...plain }, members: ["env", "dut"] }]);
  assert.ok(same.y + 40 <= plain.y);
});

console.log(`\ntest-tblayout: ${passed} tests passed.`);
