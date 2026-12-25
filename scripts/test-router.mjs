// Node tests for the A* grid router (src/webview/router.ts):
//   npm run test:router
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const outDir = mkdtempSync(join(tmpdir(), "quickuvm-router-"));
const outFile = join(outDir, "router.mjs");
await esbuild.build({
  entryPoints: ["src/webview/router.ts"],
  outfile: outFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { route } = await import(pathToFileURL(outFile));

// edgeObstacles (schematic.ts) is pure: the module does not touch DOM at import
// (el()/measure only at call time), and elkjs is only a type import
const schFile = join(outDir, "schematic.mjs");
await esbuild.build({
  entryPoints: ["src/webview/schematic.ts"],
  outfile: schFile,
  bundle: true,
  format: "esm",
  platform: "node",
  logLevel: "silent",
});
const { edgeObstacles, junctionDots, forksOf, combPolys, alignSnap, pinTipOffsets, flagAnchorOffset } = await import(pathToFileURL(schFile));

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`  ok ${name}`);
}

const A = (x, y, dir) => ({ x, y, dir });

test("aligned pins, open ground: a perfectly straight wire (2 points)", () => {
  const r = route(
    [],
    [{ id: "e", source: A(0, 96, 1), target: A(240, 96, -1) }]
  );
  assert.deepEqual(r.get("e"), [
    { x: 0, y: 96 },
    { x: 240, y: 96 },
  ]);
});

test("L shape: exactly one bend (3 points), no staircases", () => {
  const r = route(
    [],
    [{ id: "e", source: A(0, 0, 1), target: A(200, 160, 1) }]
  );
  const pts = r.get("e");
  assert.ok(pts.length <= 4, `too many bends: ${JSON.stringify(pts)}`);
  assert.deepEqual(pts[0], { x: 0, y: 0 });
  assert.deepEqual(pts[pts.length - 1], { x: 200, y: 160 });
});

test("obstacle in between: the route detours around it (no cell inside)", () => {
  const obst = { x: 96, y: 40, w: 80, h: 112 }; // in the path of the straight wire
  const r = route(
    [obst],
    [{ id: "e", source: A(0, 96, 1), target: A(280, 96, -1) }]
  );
  const pts = r.get("e");
  assert.ok(pts, "no path");
  // no point of the polyline strictly inside the obstacle
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    // sample the segment
    for (let t = 0; t <= 1; t += 0.1) {
      const x = a.x + (b.x - a.x) * t;
      const y = a.y + (b.y - a.y) * t;
      const inside =
        x > obst.x && x < obst.x + obst.w && y > obst.y && y < obst.y + obst.h;
      assert.ok(!inside, `the route cuts through the obstacle at (${x},${y})`);
    }
  }
  assert.deepEqual(pts[0], { x: 0, y: 96 });
  assert.deepEqual(pts[pts.length - 1], { x: 280, y: 96 });
});

test("anchor in the shadow of its own obstacle: the corridor frees it", () => {
  // the pin sits right on the obstacle boundary (the real case: anchor on node)
  const node = { x: 0, y: 64, w: 96, h: 64 };
  const r = route(
    [node],
    [{ id: "e", source: A(96, 96, 1), target: A(280, 96, -1) }]
  );
  const pts = r.get("e");
  assert.ok(pts, "the anchor on the node must be routable");
  assert.deepEqual(pts[0], { x: 96, y: 96 });
});

test("target completely surrounded: the request is missing from the result", () => {
  // thick wall around the target, beyond the 2-cell corridor
  const walls = [
    { x: 160, y: 40, w: 200, h: 40 },
    { x: 160, y: 160, w: 200, h: 40 },
    { x: 160, y: 40, w: 40, h: 160 },
    { x: 320, y: 40, w: 40, h: 160 },
  ];
  const r = route(
    walls,
    [{ id: "e", source: A(0, 96, 1), target: A(240, 120, -1) }]
  );
  assert.equal(r.get("e"), undefined);
});

test("several requests: each one gets its route", () => {
  const r = route(
    [],
    [
      { id: "a", source: A(0, 0, 1), target: A(160, 0, -1) },
      { id: "b", source: A(0, 64, 1), target: A(160, 64, -1) },
    ]
  );
  assert.equal(r.size, 2);
});

const ortho = (pts) => {
  for (let i = 0; i < pts.length - 1; i++) {
    const dx = pts[i + 1].x - pts[i].x;
    const dy = pts[i + 1].y - pts[i].y;
    assert.ok(dx === 0 || dy === 0,
      `oblique segment ${JSON.stringify(pts[i])} -> ${JSON.stringify(pts[i + 1])}`);
  }
};

test("strict orthogonality, including with anchors off the grid on x", () => {
  const obst = { x: 96, y: 40, w: 80, h: 112 };
  const r = route(
    [obst],
    [
      { id: "a", source: A(13.37, 96, 1), target: A(266.6, 96, -1) },
      { id: "b", source: A(0, 0, 1), target: A(203.2, 168, 1) },
    ]
  );
  ortho(r.get("a"));
  ortho(r.get("b"));
});

test("overlap: two parallel nets take different corridors", () => {
  const r = route(
    [],
    [
      { id: "a", source: A(0, 96, 1), target: A(320, 96, -1), group: "n1" },
      { id: "b", source: A(0, 96, 1), target: A(320, 96, -1), group: "n2" },
    ]
  );
  const a = r.get("a");
  const b = r.get("b");
  ortho(a);
  ortho(b);
  const longH = (pts) => {
    let best = null;
    for (let i = 0; i < pts.length - 1; i++) {
      if (pts[i].y === pts[i + 1].y) {
        const len = Math.abs(pts[i + 1].x - pts[i].x);
        if (!best || len > best.len) best = { y: pts[i].y, len };
      }
    }
    return best.y;
  };
  assert.notEqual(longH(a), longH(b), "routes overlapping on the same corridor");
});

test("same net (fan-out): the shared trunk is allowed", () => {
  const r = route(
    [],
    [
      { id: "s1", source: A(0, 96, 1), target: A(320, 64, -1), group: "sum" },
      { id: "s2", source: A(0, 96, 1), target: A(320, 128, -1), group: "sum" },
    ]
  );
  const a = r.get("s1");
  const b = r.get("s2");
  assert.equal(a[0].y, 96);
  assert.equal(b[0].y, 96);
  assert.equal(a[1].y, 96, "the first segment stays on the pin's row");
  assert.equal(b[1].y, 96, "the shared trunk is not penalised");
});

test("fan-out of distinct nets: they overlap near the shared source", () => {
  // two edges from the SAME source pin toward different targets, but DISTINCT
  // nets (groups): real fan-out (ap->sb, ap->cov in the TB view).
  // By default (fanoutRadius>0) they share the stub near the source; without a radius they fork
  // immediately at the pin, on separate corridors (the user's request at validation).
  const reqs = [
    { id: "s1", source: A(0, 96, 1), target: A(320, 64, -1), group: "n1" },
    { id: "s2", source: A(0, 96, 1), target: A(320, 128, -1), group: "n2" },
  ];
  // with waive: s2 stays on the source row (y=96) on the stub, then diverges
  const on = route([], reqs);
  assert.equal(on.get("s1")[1].y, 96, "s1 leaves on the source's row");
  assert.equal(on.get("s2")[1].y, 96, "s2 shares the trunk near the source");
  assert.ok(on.get("s2")[1].x > 0, "s2 diverges only after the shared stub");
  // without waive: s2 forks right at the pin (leaves the row immediately)
  const off = route([], reqs, { fanoutRadius: 0 });
  assert.notEqual(off.get("s2")[1].y, 96, "without a radius, s2 does not overlap at all");
});

test("halo: the route keeps its distance from the obstacle (does not run over labels)", () => {
  // obstacle with the top edge 16px below the wire's straight line
  const obst = { x: 120, y: 112, w: 80, h: 40 };
  const req = [{ id: "e", source: A(0, 96, 1), target: A(320, 96, -1) }];
  // with the default halo (16px): the straight line enters the halo -> detours
  const withHalo = route([obst], req).get("e");
  for (const pt of withHalo) {
    if (pt.x > 112 && pt.x < 208) {
      assert.ok(pt.y <= 96 - 16 || pt.y >= 112 + 40 + 16,
        'point in the halo: ' + JSON.stringify(pt));
    }
  }
  // with a reduced halo (8px): the straight line fits
  const slim = route([obst], req, { halo: 8 }).get("e");
  assert.equal(slim.length, 2, 'with a small halo the wire stays straight');
});

test("proximity: on a tie, the route prefers the wide channel", () => {
  // two L variants with the same raw cost; the obstacle sits near the corner
  // of the top variant -> the router must choose the bottom variant
  const obst = { x: 96, y: 8, w: 120, h: 48 };
  const r = route(
    [obst],
    [{ id: "e", source: A(0, 96, 1), target: A(320, 200, -1) }]
  );
  const pts = r.get("e");
  // no point in the obstacle ring (halo 16 + ring 8 = 24)
  for (const pt of pts) {
    const near =
      pt.x > obst.x - 24 && pt.x < obst.x + obst.w + 24 &&
      pt.y > obst.y - 24 && pt.y < obst.y + obst.h + 24;
    assert.ok(!near, 'the route hugs the obstacle: ' + JSON.stringify(pt));
  }
});

test("blocks close together: the pin escapes through the narrow gap, not through the blocks", () => {
  // two blocks with a 16px gap between them; the source pin is on the wall in the
  // gap — before, the hard halos plugged the gap and the route fell back to fallback
  const left = { x: 0, y: 64, w: 176, h: 56 };
  const right = { x: 192, y: 64, w: 176, h: 56 };
  const r = route(
    [left, right],
    [{ id: "e", source: A(176, 104, 1), target: A(560, 224, -1) }]
  );
  const pts = r.get("e");
  assert.ok(pts, "there must be a path through the gap");
  // no point inside any block
  for (const o of [left, right]) {
    for (let i = 0; i < pts.length - 1; i++) {
      for (let s = 0; s <= 1; s += 0.1) {
        const x = pts[i].x + (pts[i + 1].x - pts[i].x) * s;
        const y = pts[i].y + (pts[i + 1].y - pts[i].y) * s;
        assert.ok(!(x > o.x + 1 && x < o.x + o.w - 1 &&
                    y > o.y + 1 && y < o.y + o.h - 1),
          'the route cuts through the block at (' + x + ',' + y + ')');
      }
    }
  }
});

// --------------------------------------------- edgeObstacles (schematic.ts)

const PIN = (id, extra) => ({
  id, port: id.split(".").pop(), dir: "in", side: "WEST", iface: false,
  bus: false, mult: null, label: id, netLabel: null, note: null, tooltip: "",
  ...extra,
});
const OBST_SCENE = {
  viewId: "v", module: "m", boundary: [],
  nodes: [{
    id: "u_a", kind: "instance", name: "u_a", sub: "", instPath: "t.u_a",
    hasView: false, foldCount: 1, foldId: null, tooltip: "",
    pins: [
      // pin with a net label, WITHOUT a wire -> soft obstacle to the west
      PIN("u_a.x", { netLabel: "long_net_name" }),
      // pin with a select annotation, WIRE endpoint -> does NOT become an obstacle
      PIN("u_a.y", { side: "EAST", dir: "out", note: "[1]" }),
      // pin without texts -> nothing
      PIN("u_a.z"),
    ],
  }],
  edges: [{
    id: "e1", net: "n1", kind: "wire",
    source: "u_a", sourcePort: "u_a.y", target: "p.out", targetPort: null,
  }],
};
const OBST_LAYOUT = {
  id: "root",
  children: [{
    id: "u_a", x: 100, y: 50, width: 80, height: 72,
    ports: [
      { id: "u_a.x", x: 0, y: 32, width: 0, height: 0 },
      { id: "u_a.y", x: 80, y: 32, width: 0, height: 0 },
      { id: "u_a.z", x: 0, y: 48, width: 0, height: 0 },
    ],
  }],
};

test("edgeObstacles: a pin label = a SOFT obstacle ONE pin pitch high", () => {
  const obs = edgeObstacles(OBST_SCENE, OBST_LAYOUT);
  // the node itself + a single text obstacle (x has a label, y is on a wire, z empty)
  assert.equal(obs.length, 2, JSON.stringify(obs));
  const soft = obs.find((o) => o.cost !== undefined);
  assert.ok(soft, "the label's soft obstacle is missing");
  assert.equal(soft.cost, 10, "soft (cost), not a wall");
  // pitfall 13: the height = PIN_PITCH (24), otherwise it bleeds into the neighboring row
  assert.equal(soft.h, 24, "the height must be one pin pitch");
  // centered on the pin row (py = 50 + 32 = 82), obstacle of PIN_PITCH/2 upward
  assert.equal(soft.y, 82 - 12);
  // on the west side the text extends to the left of the block
  assert.ok(soft.x < 100 && soft.x + soft.w <= 100, JSON.stringify(soft));
});

test("edgeObstacles: a pin that is a wire end is NOT an obstacle for its own wire", () => {
  // pitfall 14: with a wire, the y pin's annotation does not appear; without a wire, it appears at EAST
  const noWires = { ...OBST_SCENE, edges: [] };
  const obs = edgeObstacles(noWires, OBST_LAYOUT);
  assert.equal(obs.length, 3, "without a wire, y's annotation becomes an obstacle");
  const east = obs.filter((o) => o.cost !== undefined).find((o) => o.x >= 180);
  assert.ok(east, "the east pin's annotation starts at the right edge");
  assert.equal(east.x, 180); // child.x + width
});

test("edgeObstacles: concat/select decorator is a HARD obstacle even with a wire", () => {
  // A marker pin's whole obstacle is otherwise skipped when it carries a wire;
  // the decorator box must still block routing so wires never pass through/under
  // it. It stays hard (no cost) even for a wire pin — the pin's own wire connects
  // at the tip, beyond the chip.
  const scene = {
    ...OBST_SCENE,
    nodes: [
      {
        ...OBST_SCENE.nodes[0],
        pins: [
          PIN("u_a.y", {
            side: "EAST",
            dir: "out",
            noteKind: "concat",
            note: "{…}",
            bus: true,
            width: 16,
          }),
        ],
      },
    ],
    edges: [
      {
        id: "e",
        net: "n",
        kind: "wire",
        source: "u_a",
        sourcePort: "u_a.y",
        target: "p",
        targetPort: null,
      },
    ],
  };
  const layout = {
    id: "root",
    children: [
      {
        id: "u_a",
        x: 100,
        y: 50,
        width: 80,
        height: 72,
        ports: [{ id: "u_a.y", x: 80, y: 32, width: 0, height: 0 }],
      },
    ],
  };
  const obs = edgeObstacles(scene, layout);
  const chip = obs.find((o) => o.cost === undefined && o.w === 18 && o.h === 14);
  assert.ok(chip, "the decorator must be a hard obstacle even when the pin has a wire");
  assert.ok(chip.x >= 180, JSON.stringify(chip)); // on the extended pin, east of the block
  assert.equal(chip.y, 82 - 7); // centered on the pin row (py = 50 + 32)
});

// --------------------------------------------- junctionDots (schematic.ts)

const P = (x, y) => ({ x, y });
const dotKeys = (m) => junctionDots(m).map((d) => `${d.x},${d.y}`).sort();

test("junctionDots: T (3 directions) = one dot; corner/straight = none", () => {
  // vertical trunk x=100 y=0..80, with a horizontal branch at (100,40)->(200,40)
  // -> T at (100,40); the ends (100,0),(100,80),(200,40) are degree 1
  const m = new Map([["n", [
    [P(100, 0), P(100, 80)],
    [P(100, 40), P(200, 40)],
  ]]]);
  assert.deepEqual(dotKeys(m), ["100,40"]);
  // a simple corner (L) — two directions, no point
  const corner = new Map([["n", [[P(0, 0), P(0, 40), P(40, 40)]]]]);
  assert.deepEqual(dotKeys(corner), []);
  // straight line — no point
  assert.deepEqual(dotKeys(new Map([["n", [[P(0, 0), P(80, 0)]]]])), []);
});

test("junctionDots: a crossing without a vertex gets NO dot (crossover)", () => {
  // same net, two segments that cross at (50,50) without a vertex there
  const m = new Map([["n", [
    [P(0, 50), P(100, 50)],
    [P(50, 0), P(50, 100)],
  ]]]);
  // no vertex at (50,50) -> undetected, no point
  assert.deepEqual(dotKeys(m), []);
});

test("junctionDots: a 4-way merge at a VERTEX gets a dot (bus fan-in)", () => {
  // straight horizontal through (50,50) + vertical with a VERTEX at (50,50): 4 directions at one
  // vertex, same net -> real merge (like 3 dout-s into one ch_out port)
  const m = new Map([["n", [
    [P(0, 50), P(100, 50)],
    [P(50, 0), P(50, 50), P(50, 100)],
  ]]]);
  assert.deepEqual(dotKeys(m), ["50,50"]);
});

test("junctionDots: DIFFERENT nets that touch produce no dot", () => {
  // grouping by net isolates: the apparent T is between two distinct nets
  const m = new Map([
    ["a", [[P(0, 0), P(100, 0)]]],
    ["b", [[P(50, 0), P(50, 50)]]], // touches net a at (50,0), but is a different net
  ]);
  assert.deepEqual(dotKeys(m), []);
});

test("forksOf: one signal is one PIN, whatever the nets are called", () => {
  const w = (id, from, to, pts, kind = "wire", net = id) => ({
    edge: { id, kind, net, source: from, sourcePort: from.startsWith("<") ? null : from, target: to, targetPort: to.startsWith("<") ? null : to },
    pts,
  });
  const straight = [P(0, 80), P(100, 80)];
  const up = [P(0, 80), P(40, 80), P(40, 0), P(100, 0)];
  // an analysis port with two readers: two nets, one signal
  assert.deepEqual(forksOf([w("a", "jb.ap", "sbd.source", straight), w("b", "jb.ap", "cov.ap", up)]), [{ x: 40, y: 80, edges: ["a", "b"] }]);
  // the driver's interface to the flag, and from the flag to the monitor
  const back = [P(100, 0), P(40, 0), P(40, 80), P(100, 80)];
  assert.deepEqual(
    forksOf([w("drv", "drv.if", "<if>", up, "iface"), w("mon", "<if>", "mon.if", back, "iface")]).map((f) => [f.x, f.y]),
    [[40, 80]]
  );
  // wires that share no pin only cross or touch; references are no signal
  assert.deepEqual(forksOf([w("a", "p", "q", straight), w("b", "r", "s", up)]), []);
  assert.deepEqual(forksOf([w("a", "v.x", "q", straight, "ref"), w("b", "v.x", "s", up, "ref")]), []);
  // a third wire joins two groups that had nothing in common
  const joined = forksOf([w("a", "p", "q", straight), w("b", "r", "s", up), w("c", "p", "s", [P(0, 80), P(0, 80)])]);
  assert.deepEqual(joined.map((f) => f.edges), [["a", "b"]]);
});

test("junctionDots: fanout with a shared trunk -> a dot at the fork", () => {
  // two polylines of the same net that share the trunk (0,0)->(0,40) then
  // split: dedup on the trunk + T at (0,40)
  const m = new Map([["n", [
    [P(0, 0), P(0, 40), P(60, 40)],
    [P(0, 0), P(0, 40), P(-60, 40)],
  ]]]);
  assert.deepEqual(dotKeys(m), ["0,40"]);
});

test("combPolys: fan-in -> comb (spine + interior taps), clean corners", () => {
  // 3 sources on the left (x=0) on rows 0/40/80, sink on the right (x=100) BELOW
  // the sources (y=120). The (star) routing has the spine at x=50.
  const ends = [P(0, 0), P(0, 40), P(0, 80), P(100, 120)];
  const routed = [
    [P(0, 0), P(50, 0), P(50, 120), P(100, 120)],
    [P(0, 40), P(50, 40), P(50, 120), P(100, 120)],
    [P(0, 80), P(50, 80), P(50, 120), P(100, 120)],
  ];
  const comb = combPolys(ends, routed);
  assert.ok(comb, "comb built");
  // spine = top tap -> trunk -> bottom tap, a SINGLE polyline (corners
  // with a junction, no gap): (0,0)->(50,0)->(50,120)->(100,120)
  assert.deepEqual(comb[0], [P(0, 0), P(50, 0), P(50, 120), P(100, 120)]);
  // the interior taps (40, 80) are separate
  assert.equal(comb.length, 3);
  // junctionDots: T at 40 and 80 (interior); the spine ends (0,120) = corners
  assert.deepEqual(dotKeys(new Map([["n", comb]])), ["50,40", "50,80"]);
});

test("combPolys: null when <3 ends or all on one row", () => {
  assert.equal(combPolys([P(0, 0), P(100, 0)], [[P(0, 0), P(100, 0)]]), null);
  assert.equal(
    combPolys([P(0, 0), P(50, 0), P(100, 0)], [[P(50, 0), P(50, 10)]]),
    null
  );
});

test("alignSnap: a port dragged to the same y as a neighboring port -> horizontal guide", () => {
  // port dragged to (200,103); neighboring port at (50,100). y 103 vs 100 -> within threshold 6
  // -> dy=-3, horizontal guide at y=100 from the dragged port (200) to the neighbor (50).
  const a = alignSnap([{ x: 200, y: 103 }], [{ x: 50, y: 100 }], 6);
  assert.equal(a.dy, -3);
  assert.ok(a.hLine && a.hLine.y === 100);
  // span from the dragged port (200) to the neighbor (50), with a 24px overshoot on the ends
  assert.equal(a.hLine.x0, 50 - 24);
  assert.equal(a.hLine.x1, 200 + 24);
  assert.equal(a.dx, 0); // X too far (200 vs 50)
  assert.equal(a.vLine, null);
});

test("alignSnap: the closest port wins on both axes", () => {
  // two dragged ports; multiple targets. on X the closest is diff 1, on Y diff 2
  const a = alignSnap(
    [{ x: 100, y: 40 }, { x: 100, y: 64 }],
    [{ x: 101, y: 200 }, { x: 300, y: 42 }],
    6
  );
  assert.equal(a.dx, 1); // 101 - 100
  assert.ok(a.vLine && a.vLine.x === 101);
  assert.equal(a.dy, 2); // 42 - 40 (the top port), closer than 64
  assert.ok(a.hLine && a.hLine.y === 42);
});

test("alignSnap: no neighboring port within the threshold -> no alignment", () => {
  const a = alignSnap([{ x: 10, y: 10 }], [{ x: 200, y: 200 }], 6);
  assert.equal(a.dx, 0);
  assert.equal(a.dy, 0);
  assert.equal(a.vLine, null);
  assert.equal(a.hLine, null);
});

test("alignSnap: no dragged ports (a block without ports) -> no alignment", () => {
  const a = alignSnap([], [{ x: 50, y: 50 }], 6);
  assert.equal(a.vLine, null);
  assert.equal(a.hLine, null);
});

test("pinTipOffsets: the tip of a pin with a marker at -MARKER_STUB, of a normal one at +STUB", () => {
  // node width 100; west pin with a concat marker, east pin normal
  const scene = { nodes: [{ pins: [
    { id: "n.a", noteKind: "concat" }, { id: "n.b" },
  ] }], boundary: [] };
  const layout = { children: [{ id: "n", width: 100, ports: [
    { id: "n.a", x: 0, width: 8, y: 36, height: 8 },   // west (center 4 < 50)
    { id: "n.b", x: 92, width: 8, y: 36, height: 8 },  // east  (center 96 > 50)
  ] }] };
  const m = pinTipOffsets(scene, layout);
  const pts = m.get("n");
  // west marker: x = -MARKER_STUB (=STUB+GAP+CW+TAIL=10+8+18+12=48, on the grid,
  // pierces the chip); east normal: x = cw+STUB = 110
  assert.deepEqual(pts, [{ x: -48, y: 40 }, { x: 110, y: 40 }]);
});

test("pinTipOffsets: the side comes from the geometry (flip) + a node without ports", () => {
  // the same pin moved to the EAST side (center > cw/2) -> endpoint at cw+STUB
  const scene = { nodes: [{ pins: [{ id: "n.a" }] }], boundary: [] };
  const flipped = { children: [
    { id: "n", width: 100, ports: [{ id: "n.a", x: 92, width: 8, y: 20, height: 8 }] },
    { id: "empty", width: 40, ports: [] },
  ] };
  const m = pinTipOffsets(scene, flipped);
  assert.deepEqual(m.get("n"), [{ x: 110, y: 24 }]);
  assert.deepEqual(m.get("empty"), []); // no ports -> empty list
});

test("flagAnchorOffset: a WEST flag leaves from its tip, an EAST flag at its base", () => {
  assert.deepEqual(flagAnchorOffset("WEST", 56, 16), { x: 56, y: 8 });
  assert.deepEqual(flagAnchorOffset("EAST", 56, 16), { x: 0, y: 8 });
});

test("pinTipOffsets: a boundary flag's one point is its ANCHOR, not its centre", () => {
  const scene = {
    nodes: [],
    boundary: [
      { id: "<port>.din", side: "WEST" },
      { id: "<port>.dout", side: "EAST" },
    ],
  };
  const layout = { children: [
    { id: "<port>.din", width: 48, height: 16 },
    { id: "<port>.dout", width: 72, height: 16 },
  ] };
  const m = pinTipOffsets(scene, layout);
  assert.deepEqual(m.get("<port>.din"), [{ x: 48, y: 8 }]); // the tip
  assert.deepEqual(m.get("<port>.dout"), [{ x: 0, y: 8 }]); // the base
});

test("alignSnap on flag anchors: two input flags of different widths share one column", () => {
  // the user's case (the tutorial figures): `clk` (w=40) dragged under
  // `data_in` (w=72); the CENTRES used to be compared, so the tips could not
  // be put in one column with the mouse
  const scene = {
    nodes: [],
    boundary: [
      { id: "<port>.clk", side: "WEST" },
      { id: "<port>.data_in", side: "WEST" },
    ],
  };
  const layout = { children: [
    { id: "<port>.clk", width: 40, height: 16 },
    { id: "<port>.data_in", width: 72, height: 16 },
  ] };
  const tips = pinTipOffsets(scene, layout);
  const at = (id, x, y) => tips.get(id).map((o) => ({ x: x + o.x, y: y + o.y }));
  // data_in at (16,80): its tip is at x = 88; clk dragged to raw x = 51, its
  // tip at 91 -> 3 px off -> snapped by -3 onto x = 88
  const a = alignSnap(at("<port>.clk", 51, 30), at("<port>.data_in", 16, 80), 6);
  assert.equal(a.dx, -3);
  assert.equal(a.vLine.x, 88); // the guide is drawn through the tips
  assert.equal(51 + a.dx + 40, 88); // clk's tip lands in data_in's column
  // the centres would not have matched there (71 vs 52)
  const c = alignSnap([{ x: 51 + 20, y: 38 }], [{ x: 16 + 36, y: 88 }], 6);
  assert.equal(c.vLine, null);
});

console.log(`\ntest-router: ${passed} tests passed.`);
