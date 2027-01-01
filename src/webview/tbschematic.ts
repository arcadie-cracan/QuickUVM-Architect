// Layout + drawing for the verification view, FLAT PER LEVEL (phase 3b,
// docs/05, decision D24): ELK layered (like the RTL schematic view), blocks
// drawn as UML BOXES (stereotype + text compartments), boundary
// flags for the connections that cross the level, edges routed with
// the common A* router. No compound/nesting — a block's internal structure
// is discovered by double-click (drill), at the next level.

import type { ElkNode } from "elkjs/lib/elk.bundled.js";
import { Rect, route, RouteRequest } from "./router";
import { drawForks } from "./schematic";
import { el } from "./svg";
import { wrapText } from "./annotations";
import {
  badWires,
  placeManual,
  wireStateText,
  type Pt,
  type WireDrawn,
  type WireGeom,
  type WireOpts,
  type WireRect,
} from "./wireroute";
import { STIMULUS_ID } from "./tbscene";
import type {
  PortGlyph,
  TbBoundary,
  TbEdge,
  TbNode,
  TbPort,
  TbScene,
} from "./tbscene";

interface ElkLike {
  layout(graph: ElkNode): Promise<ElkNode>;
}

const STUB = 10;
/** the radius of a port's wire hotspot (docs/08 R10/R11): generous, the stub is thin */
const PORT_HIT_R = 9;
const BPORT_H = 16;
const PIN_TOP = 40; // the first port below the title band (multiple of 8)
const PIN_PITCH = 16;
const LINE_H = 13; // the height of a compartment line
/** docs/08 R13 — the height of an inline widget row (a pill + its text) */
const WIDGET_H = 18;

function ceilGrid(v: number): number {
  return Math.ceil(v / 8) * 8;
}

/** the UML box's size: title + stereotype + compartments, and min for ports */
function boxSize(
  n: TbNode,
  measure: (t: string, mono?: boolean) => number,
  collapsed = false
): { w: number; h: number } {
  let textH = 22; // the title band
  if (n.stereotype) {
    textH += 14;
  }
  let maxTextW = Math.max(
    measure(n.label),
    n.stereotype ? measure(n.stereotype) : 0
  );
  // docs/08 R18 — collapsed to its header: the title band (+ stereotype) and the
  // ports; the compartments and the widgets are not drawn, so they do not count
  for (const c of collapsed ? [] : n.compartments) {
    textH += 4; // separator
    if (c.title) {
      textH += 12;
      maxTextW = Math.max(maxTextW, measure(c.title) + 8);
    }
    textH += c.items.length * LINE_H;
    for (const it of c.items) {
      maxTextW = Math.max(maxTextW, measure(it) + 12);
    }
  }
  if (n.widgets?.length && !n.inferred && !collapsed) {
    // docs/08 R13 — one pill row per widget, under the compartments; the pill
    // text is MONOSPACE (the measuring trap of CLAUDE.md), plus glyph + padding
    textH += 4 + n.widgets.length * WIDGET_H;
    for (const w of n.widgets) {
      maxTextW = Math.max(maxTextW, measure(w.label, true) + 36);
    }
  }
  const west = n.ports.filter((p) => p.side === "WEST").length;
  const east = n.ports.filter((p) => p.side === "EAST").length;
  const portH = PIN_TOP + Math.max(west, east, 1) * PIN_PITCH;
  const portW = n.ports.reduce((m, p) => Math.max(m, measure(p.label)), 0);
  const w = Math.max(ceilGrid(maxTextW + 20), ceilGrid(portW * 2 + 24), 96);
  const h = ceilGrid(Math.max(textH + 8, portH));
  return { w, h };
}

/** the ports' geometry on the grid (centers at PIN_TOP + i*PITCH, on each side) */
function portGeometry(
  n: TbNode,
  size: { w: number; h: number }
): { ports: { id: string; x: number; y: number; side: "WEST" | "EAST" }[] } {
  const bySide = { WEST: [] as string[], EAST: [] as string[] };
  for (const p of n.ports) {
    bySide[p.side].push(p.id);
  }
  const out: { id: string; x: number; y: number; side: "WEST" | "EAST" }[] = [];
  for (const side of ["WEST", "EAST"] as const) {
    bySide[side].forEach((id, i) => {
      out.push({
        id,
        x: side === "WEST" ? 0 : size.w,
        y: PIN_TOP + i * PIN_PITCH,
        side,
      });
    });
  }
  return { ports: out };
}

export interface TbPlaced {
  node: TbNode;
  x: number;
  y: number;
  w: number;
  h: number;
  ports: Map<string, { x: number; y: number; side: "WEST" | "EAST" }>;
  /** docs/08 R18 — drawn as its header only (title, stereotype, ports) */
  collapsed?: boolean;
}

export interface TbBPlaced {
  b: TbBoundary;
  x: number;
  y: number;
  w: number;
  /** local horizontal flip (D24): mirrors the shape around its own
   *  center and moves the anchor to the flag's opposite side — does NOT change the ELK side
   *  (the position stays, so FIRST/LAST_SEPARATE is not violated). At an inout flag
   *  (symmetric hexagon) only the anchor jumps from one tip to the other. */
  flipH?: boolean;
}

export interface TbLayout {
  nodes: Map<string, TbPlaced>;
  boundary: Map<string, TbBPlaced>;
  width: number;
  height: number;
}

/** the flip of a TB block/flag (like RTL): H = the west<->east sides, V =
 *  the ports' order on each side (docs/04) */
export interface Flip {
  h: boolean;
  v: boolean;
}

/** a node's ports after flipping: the sides swapped at H, the order
 *  reversed on each side at V (the same logic as `layoutSchematic`) */
function flipPorts(ports: TbPort[], flip: Flip): TbPort[] {
  if (!flip.h && !flip.v) {
    return ports;
  }
  const west = ports.filter((p) => p.side === "WEST");
  const east = ports.filter((p) => p.side === "EAST");
  let effWest = flip.h ? east : west;
  let effEast = flip.h ? west : east;
  if (flip.v) {
    effWest = [...effWest].reverse();
    effEast = [...effEast].reverse();
  }
  return [
    ...effWest.map((p) => ({ ...p, side: "WEST" as const })),
    ...effEast.map((p) => ({ ...p, side: "EAST" as const })),
  ];
}

/** FLAT layout: ELK layered with FIXED_POS ports and FIRST/LAST_SEPARATE flags. */
export async function layoutTb(
  elk: ElkLike,
  scene: TbScene,
  measure: (t: string, mono?: boolean) => number,
  seeds?: ReadonlyMap<string, { x: number; y: number }>,
  flips?: ReadonlyMap<string, Flip>,
  /** docs/08 R18 — the blocks collapsed to their header (sized without compartments) */
  collapsed?: ReadonlySet<string>
): Promise<TbLayout> {
  const children: ElkNode[] = [];
  const sizes = new Map<string, { w: number; h: number }>();
  const geoms = new Map<
    string,
    { id: string; x: number; y: number; side: "WEST" | "EAST" }[]
  >();

  // The flags do NOT flip: their side is dictated by the edge's direction
  // (FIRST_SEPARATE = no incoming edges, LAST_SEPARATE = no outgoing
  // edges — ELK THROWS otherwise, in interactive mode). A `flips` with a flag
  // id (an old seed) is ignored. An INOUT flag (both directions, e.g.
  // `<if>` at the agent level: driver->if->monitor) cannot satisfy EITHER
  // of the constraints, so it does NOT receive a layerConstraint — ELK places it in a
  // middle layer (without throwing, and without the earlier if->monitor detour).
  // NOTE (empirically proven, Jul. 2026): even WITHOUT a layerConstraint, ELK layered
  // places a directional flag on the side required by the edge (source->left,
  // target->right) and IGNORES a seed on the opposite side — so moving a
  // directional flag to the other side is not achievable via seeds.
  for (const b of scene.boundary) {
    children.push({
      id: b.id,
      width: ceilGrid(measure(b.label) + 26),
      height: BPORT_H,
      layoutOptions:
        b.dir === "inout"
          ? {}
          : {
              "elk.layered.layering.layerConstraint":
                b.side === "WEST" ? "FIRST_SEPARATE" : "LAST_SEPARATE",
            },
    });
  }
  const effNode = new Map<string, TbNode>();
  for (const n0 of scene.nodes) {
    const flip = flips?.get(n0.id);
    const n =
      flip && (flip.h || flip.v)
        ? { ...n0, ports: flipPorts(n0.ports, flip) }
        : n0;
    effNode.set(n0.id, n);
    const size = boxSize(n, measure, Boolean(collapsed?.has(n.id)));
    sizes.set(n.id, size);
    const geo = portGeometry(n, size);
    geoms.set(n.id, geo.ports);
    children.push({
      id: n.id,
      width: size.w,
      height: size.h,
      ports: geo.ports.map((p) => ({
        id: p.id,
        x: p.x,
        y: p.y - 4,
        width: 8,
        height: 8,
      })),
      layoutOptions: { "elk.portConstraints": "FIXED_POS" },
    });
  }

  // the positions owned by the user become seeds for interactive ELK
  // (docs/04, like the RTL schematic view): the known nodes stay in place, only
  // the new elements receive positions inserted in context
  if (seeds?.size) {
    for (const c of children) {
      const s = seeds.get(c.id ?? "");
      if (s) {
        c.x = s.x;
        c.y = s.y;
      }
    }
  }
  // the names between the blocks of the testbench level have room: an interface's, at
  // the DUT, before the frame of the test, a sequencer's before the sequence (D37)
  const labelled = (id: string): string[] =>
    scene.test ? (effNode.get(id)?.ports ?? []).map((p) => p.label).filter(Boolean) : [];
  const gaps = [
    ...labelled("dut").map((l) => labelRoom(l) + 8 + TEST_PAD),
    ...labelled("env").map((l) => labelRoom(l) + labelRoom("start") + 8),
  ].map(ceilGrid);
  const graph: ElkNode = {
    id: "root",
    layoutOptions: {
      "elk.algorithm": "layered",
      "elk.direction": "RIGHT",
      "elk.edgeRouting": "ORTHOGONAL",
      "elk.separateConnectedComponents": "false",
      // with seeds: interactive mode (the given positions order the layers/
      // rows); cycleBreaking stays default (INTERACTIVE would come into
      // conflict with LAST_SEPARATE on flags — see layoutSchematic)
      ...(seeds?.size
        ? {
            "elk.interactive": "true",
            "elk.layered.layering.strategy": "INTERACTIVE",
            "elk.layered.crossingMinimization.strategy": "INTERACTIVE",
            "elk.layered.nodePlacement.strategy": "INTERACTIVE",
          }
        : { "elk.layered.layering.strategy": "LONGEST_PATH" }),
      "elk.layered.spacing.nodeNodeBetweenLayers": String(Math.max(88, ...gaps)),
      "elk.spacing.nodeNode": "48",
      "elk.padding": "[top=10,left=10,bottom=10,right=10]",
    },
    children,
    edges: scene.edges.map((e) => ({
      id: e.id,
      sources: [e.sourcePort ?? e.source],
      targets: [e.targetPort ?? e.target],
    })),
  };
  const out = await elk.layout(graph);

  const g8 = (v: number): number => Math.round(v / 8) * 8;
  const nodes = new Map<string, TbPlaced>();
  const boundary = new Map<string, TbBPlaced>();
  const bset = new Set(scene.boundary.map((b) => b.id));
  for (const c of out.children ?? []) {
    const x = g8(c.x ?? 0);
    const y = g8(c.y ?? 0);
    if (bset.has(c.id ?? "")) {
      const b = scene.boundary.find((bb) => bb.id === c.id);
      if (b) {
        // the local flip does not touch ELK (the position stays); it's purely geometric,
        // consumed by drawBoundary/anchor
        boundary.set(b.id, {
          b,
          x,
          y,
          w: c.width ?? 0,
          flipH: Boolean(flips?.get(b.id)?.h),
        });
      }
      continue;
    }
    const n = effNode.get(c.id ?? ""); // the flipped copy (ports re-placed)
    if (!n) {
      continue;
    }
    const geo = geoms.get(n.id) ?? [];
    const ports = new Map<
      string,
      { x: number; y: number; side: "WEST" | "EAST" }
    >();
    for (const p of geo) {
      // offset RELATIVE to the node's origin (like ELK's ports): the anchor is
      // computed from the current n.x/n.y (see `anchor`), so the ports follow
      // the node on drag without re-layout
      ports.set(p.id, { x: p.x, y: p.y, side: p.side });
    }
    nodes.set(n.id, {
      node: n,
      x,
      y,
      w: c.width ?? 0,
      h: c.height ?? 0,
      ports,
      collapsed: collapsed?.has(n.id) || undefined,
    });
  }
  return {
    nodes,
    boundary,
    width: out.width ?? 0,
    height: out.height ?? 0,
  };
}

// ------------------------------------------------------------------ drawing

const CLASS: Record<string, string> = {
  tbdut: "tb-dut",
  tbenv: "tb-env",
  tbagent: "tb-agent",
  tbunit: "tb-unit",
  tbsb: "tb-sb",
  tbcov: "tb-cov",
  tbvsqr: "tb-vsqr",
  tbsubenv: "tb-subenv",
  tbprobe: "tb-probe",
  tbseq: "tb-seq",
};

/** the air kept around an element placed automatically on an arranged level */
const PLACE_PAD = 24;

/**
 * The seats that somebody else has now. A deleted component's seat is kept (the YAML's
 * undo gives the component back); the next one added is put there, and one of the
 * deleted name was then drawn on top of it. `drawn` = the ids of the render before: a
 * component that was not among them and whose seat is on one that was is a new one.
 */
export function takenSeats(
  layout: TbLayout,
  seeds: ReadonlyMap<string, { x: number; y: number }>,
  drawn: ReadonlySet<string>
): string[] {
  const box = (id: string) => {
    const at = seeds.get(id);
    const n = layout.nodes.get(id);
    return at && n ? { x: at.x, y: at.y, w: n.w, h: n.h } : null;
  };
  const there = [...layout.nodes.keys()].filter((id) => drawn.has(id)).map(box);
  return [...layout.nodes.keys()].filter((id) => {
    const p = drawn.has(id) ? null : box(id);
    return p && there.some(
      (q) => q && p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h
    );
  });
}

/**
 * Places the elements an ARRANGED level does not know yet: new from an edit, or
 * left out of a partial sidecar. The others stay exactly where the user has them.
 *
 * Interactive ELK decides the LAYER of a new element, but its coordinates are of
 * no use as they are, for two reasons. ELK starts its own drawing at the padding,
 * while the user's blocks are where they were dragged (the frames differ); and it
 * gives every element without a seed the same row, the top one. Taken as they
 * were, two scoreboards and a collector added one after the other had ONE
 * position, each hiding the one before (found by driving the tutorial, Dec 2026).
 *
 * So: the column is ELK's, moved as the known element nearest to it was moved; the
 * row starts at the element it is wired to; and from there the closest free place
 * in the column is taken — below rather than above. There always is one: under
 * the lowest element.
 */
export function placeNew(
  layout: TbLayout,
  edges: readonly { source: string; target: string }[],
  known: ReadonlySet<string>,
  /** where ELK put the known elements, before the user's positions were forced */
  elkX: ReadonlyMap<string, number>
): void {
  type Item = { x: number; y: number };
  const all = new Map<string, { at: Item; w: number; h: number }>();
  for (const [id, n] of layout.nodes) {
    all.set(id, { at: n, w: n.w, h: n.h });
  }
  for (const [id, b] of layout.boundary) {
    all.set(id, { at: b, w: b.w, h: BPORT_H });
  }
  const placed = new Set([...all.keys()].filter((id) => known.has(id)));
  const anchors = [...placed].filter((id) => elkX.has(id));
  // the blocks first, then the flags: a new agent's flag is placed next to it
  for (const [id, it] of all) {
    if (placed.has(id)) {
      continue;
    }
    const x0 = it.at.x;
    let near: string | undefined;
    for (const a of anchors) {
      if (
        near === undefined ||
        Math.abs((elkX.get(a) ?? 0) - x0) < Math.abs((elkX.get(near) ?? 0) - x0)
      ) {
        near = a;
      }
    }
    if (near !== undefined) {
      it.at.x = snap(x0 + (all.get(near)?.at.x ?? 0) - (elkX.get(near) ?? 0));
    }
    const wired = edges
      .map((e) => (e.source === id ? e.target : e.target === id ? e.source : ""))
      .find((o) => placed.has(o));
    const y0 = snap(wired === undefined ? it.at.y : (all.get(wired)?.at.y ?? it.at.y));
    const inColumn = [...placed]
      .map((o) => all.get(o))
      .filter((o): o is NonNullable<typeof o> => o !== undefined)
      .filter(
        (o) => it.at.x < o.at.x + o.w + PLACE_PAD && it.at.x + it.w + PLACE_PAD > o.at.x
      );
    const free = (y: number): boolean =>
      !inColumn.some(
        (o) => y < o.at.y + o.h + PLACE_PAD && y + it.h + PLACE_PAD > o.at.y
      );
    const rows = [
      y0,
      ...inColumn.map((o) => ceilGrid(o.at.y + o.h + PLACE_PAD)),
      ...inColumn.map((o) => Math.floor((o.at.y - PLACE_PAD - it.h) / 8) * 8),
    ];
    // a place above costs three times the distance of one below
    const cost = (y: number): number => (y >= y0 ? y - y0 : 3 * (y0 - y));
    it.at.y = rows.filter(free).sort((a, b) => cost(a) - cost(b))[0] ?? y0;
    placed.add(id);
  }
}

const snap = (v: number): number => Math.round(v / 8) * 8;

// ------------------------------------------------- the frame of the shown test

/** the frame's margins: the title above, as a block's (the name, the stereotype under
 *  it), a line for the note below */
const TEST_PAD = 16;
const TEST_TITLE_H = 40;
const TEST_NOTE_H = 16;
const TEST_TEXT_PAD = 10;
/** the selector after the name, there when the bench has several tests */
const TEST_PICK_W = 20;
/** the tab of a frame the user drew */
const USER_TAB_H = 24;

/** the frames the user drew (docs/08 R21), which the test's keeps clear of */
export interface UserFrame {
  box: { x: number; y: number; w: number; h: number };
  members: readonly string[];
}

export interface TestFrame {
  x: number;
  y: number;
  w: number;
  h: number;
  /** its texts, as they fit in it */
  name: string;
  note: string[];
  /** where the name ends */
  nameEnd: number;
}

/**
 * The frame around the test's members. Its texts may widen it, but not over the
 * DUT, which the test does not contain: there the note wraps and the name is cut. A
 * frame the user drew around the same blocks stays inside it, and another one whose
 * tab would be under this one's title is left visible.
 */
export function testFrame(
  scene: TbScene,
  layout: TbLayout,
  measure: (t: string) => number,
  frames: readonly UserFrame[] = []
): TestFrame | null {
  const t = scene.test;
  const members = new Set(t?.members ?? []);
  const boxes: UserFrame["box"][] = [...members].flatMap((id) => layout.nodes.get(id) ?? []);
  if (!t || !boxes.length) {
    return null;
  }
  for (const f of frames) {
    if (f.members.every((m) => members.has(m))) {
      boxes.push(f.box);
    }
  }
  const x = Math.min(...boxes.map((b) => b.x)) - TEST_PAD;
  let y = Math.min(...boxes.map((b) => b.y)) - TEST_PAD - TEST_TITLE_H;
  const right = Math.max(...boxes.map((b) => b.x + b.w)) + TEST_PAD;
  const bottom = Math.max(...boxes.map((b) => b.y + b.h)) + TEST_PAD;
  const least = right - x;

  const dut = layout.nodes.get("dut");
  const beside = dut && dut.x >= right - TEST_PAD && dut.y < bottom + 3 * TEST_NOTE_H && dut.y + dut.h > y;
  const most = beside ? Math.max(least, dut.x - 8 - x) : Infinity;
  // the name is centred, so what follows it is kept free on both sides
  const sides = 2 * (TEST_TEXT_PAD + (t.names.length > 1 ? TEST_PICK_W : 0));
  const w = Math.min(
    most,
    Math.max(
      least,
      measure(t.name) + sides,
      0.8 * measure(testKind(t)) + 2 * TEST_TEXT_PAD, // in a block's smaller type
      t.note ? measure(t.note) + 2 * TEST_TEXT_PAD : 0
    )
  );
  let name = t.name;
  for (let n = name.length - 1; n > 3 && measure(name) + sides > w; n--) {
    name = `${t.name.slice(0, n)}…`;
  }
  for (const f of [...frames].sort((a, b) => b.box.y - a.box.y)) {
    const b = f.box;
    if (b.x < x + w && b.x + b.w > x && b.y < y + TEST_TITLE_H && b.y + USER_TAB_H > y) {
      y = b.y - TEST_TITLE_H - 4;
    }
  }
  const note = t.note ? wrapText(t.note, w - 2 * TEST_TEXT_PAD, measure) : [];
  return { x, y, w, h: bottom - y + note.length * TEST_NOTE_H, name, note, nameEnd: (w + measure(name)) / 2 };
}

/** what the title says under the name */
const testKind = (t: NonNullable<TbScene["test"]>): string =>
  t.inferred ? "«uvm_test», the default" : "«uvm_test»";

/**
 * Draws the test on screen: its box behind the blocks (it takes no press, so a
 * lasso can start inside), its title above them. The title selects the test and drags
 * what is in it, like a frame's tab (docs/08 R21); the mark after the name opens the
 * selector.
 * Called again while the blocks move: the same test is only moved, so its badges and
 * its selection stay on it.
 */
export function drawTestFrame(
  scene: TbScene,
  layout: TbLayout,
  viewport: SVGGElement,
  measure: (t: string) => number,
  frames: readonly UserFrame[] = []
): void {
  const oldBack = viewport.querySelector<SVGGElement>(":scope > .test-back");
  let head = viewport.querySelector<SVGGElement>(":scope > .test-head");
  const t = scene.test;
  const f = testFrame(scene, layout, measure, frames);
  oldBack?.remove();
  if (!t || !f) {
    head?.remove();
    return;
  }
  const at = `translate(${f.x},${f.y})`;
  const rect = (cls: string, w: number, h: number): SVGElement =>
    el("rect", { class: cls, x: "0", y: "0", width: String(w), height: String(h), rx: "4" });
  const inferred = t.inferred ? " inferred" : "";
  // no `data-id`: the title is the one element of the test (badges, selection, find)
  const back = el("g", { class: oldBack?.getAttribute("class") ?? "", transform: at });
  back.classList.add("test-back");
  back.classList.toggle("inferred", t.inferred);
  back.append(rect("test-box", f.w, f.h));
  f.note.forEach((line, i) => {
    const y = String(f.h - 8 - (f.note.length - 1 - i) * TEST_NOTE_H);
    back.append(el("text", { class: "test-note", x: String(TEST_TEXT_PAD), y }, line));
  });
  viewport.insertBefore(back, viewport.firstChild);

  if (head?.dataset.id !== t.id) {
    head?.remove();
    head = el("g", { class: `test-head${inferred}` });
    head.dataset.id = t.id;
    head.append(
      rect("tb-box", f.w, TEST_TITLE_H),
      el("line", { class: "test-rule", x1: "0", y1: String(TEST_TITLE_H), y2: String(TEST_TITLE_H) }),
      el("text", { class: "test-title", y: "17" }),
      el("text", { class: "tb-stereotype", y: "32" }, testKind(t)),
      el("title", {}, t.name)
    );
    if (t.names.length > 1) {
      const pick = el("g", { class: "test-pick" });
      pick.append(
        rect("test-pick-hit", TEST_PICK_W, TEST_PICK_W),
        el("text", { class: "test-pick-mark", x: String(TEST_PICK_W / 2), y: "14" }, "▾"),
        el("title", {}, `Show another test (${t.names.length} in this testbench)`)
      );
      head.append(pick);
    }
    viewport.append(head);
  }
  head.setAttribute("transform", at);
  head.querySelector(".tb-box")?.setAttribute("width", String(f.w));
  head.querySelector(".test-rule")?.setAttribute("x2", String(f.w));
  head.querySelectorAll(".test-title, .tb-stereotype").forEach((e) => e.setAttribute("x", String(f.w / 2)));
  head.querySelector(".test-pick")?.setAttribute("transform", `translate(${f.nameEnd + 2},3)`);
  const name = head.querySelector(".test-title");
  if (name) {
    name.textContent = f.name;
  }
}

/** between the Env and the sequence: the labels of both ends of the wire */
const STIMULUS_GAP = 96;
/** what a port's name takes beside its block (10 px, monospaced) */
const labelRoom = (label: string): number => STUB + 2 + 6.2 * label.length;

/**
 * Places the started sequence on an arranged level that has no place for it yet:
 * right of the Env, on its row, else under it, above it or left of it — the first
 * place where the frame around the two does not take the DUT in.
 */
export function placeStimulus(layout: TbLayout): void {
  const [env, seq, dut] = ["env", STIMULUS_ID, "dut"].map((id) => layout.nodes.get(id));
  if (!env || !seq) {
    return;
  }
  const sqr = env.node.ports.find((p) => p.id === "env.start")?.label ?? "";
  const gap = Math.max(STIMULUS_GAP, ceilGrid(labelRoom(sqr) + labelRoom("start") + 8));
  const places = [
    { x: env.x + env.w + gap, y: env.y },
    { x: env.x, y: env.y + env.h + 2 * PLACE_PAD },
    { x: env.x, y: env.y - seq.h - 2 * PLACE_PAD },
    { x: env.x - seq.w - gap, y: env.y },
  ].map((p) => ({ x: snap(p.x), y: snap(p.y) }));
  const clear = ({ x, y }: { x: number; y: number }): boolean =>
    !dut ||
    dut.x >= Math.max(env.x + env.w, x + seq.w) + TEST_PAD ||
    dut.x + dut.w <= Math.min(env.x, x) ||
    dut.y >= Math.max(env.y + env.h, y + seq.h) + TEST_PAD ||
    dut.y + dut.h <= Math.min(env.y, y) - TEST_PAD - TEST_TITLE_H;
  Object.assign(seq, places.find(clear) ?? places[0]);
}

export function drawTb(
  scene: TbScene,
  layout: TbLayout,
  viewport: SVGGElement,
  wires?: WireOpts
): SVGGElement {
  for (const p of layout.nodes.values()) {
    viewport.append(drawBox(p));
  }
  // the edges' group above the nodes, reusable when re-routing from drag
  const edges = el("g", { class: "tb-edges" });
  viewport.append(edges);
  drawTbEdges(scene, layout, edges, wires);
  // the flags above the wires: the wire of a flipped flag runs across the flag
  // to its other end, and its wide hit stroke took every press there — the flag
  // could no longer be dragged, and its name was struck through
  for (const p of layout.boundary.values()) {
    viewport.append(drawBoundary(p));
  }
  return edges;
}

function drawBox(p: TbPlaced): SVGGElement {
  const n = p.node;
  const drill = n.drill !== null;
  const g = el("g", {
    // `ghost` = the generator supplies this component, the config does not mention it
    // (docs/07). Dashed and dimmed, so "quick-uvm will build this" reads differently
    // from "you asked for this" — without it, an implicit bench looked EMPTY next to
    // the three components it actually generates.
    class: `tbnode ${CLASS[n.kind] ?? ""}${drill ? " drill" : ""}${n.inferred ? " ghost" : ""}${p.collapsed ? " collapsed" : ""}`,
    transform: `translate(${p.x},${p.y})`,
  });
  g.dataset.id = n.id;
  if (n.inferred) {
    // a DOM hook for probes and the harness only — the delete gate reads
    // `TbNode.inferred` from the scene (`deleteTarget`), not the DOM
    g.dataset.inferred = "1";
  }
  if (n.drill) {
    g.dataset.drill = n.drill;
  }
  g.append(
    el("rect", {
      class: "tb-box",
      x: "0",
      y: "0",
      rx: "3",
      width: String(p.w),
      height: String(p.h),
    })
  );
  let y = 15;
  g.append(
    el(
      "text",
      { class: "tb-name", x: String(p.w / 2), y: String(y) },
      // docs/08 R18: a collapsed block says so in its title (the compartments are gone)
      (drill ? `${n.label} ⊟` : n.label) + (p.collapsed ? " ⋯" : "")
    )
  );
  y += 4;
  if (n.stereotype) {
    y += 12;
    g.append(
      el(
        "text",
        { class: "tb-stereotype", x: String(p.w / 2), y: String(y) },
        n.stereotype
      )
    );
  }
  y += 6;
  for (const c of p.collapsed ? [] : n.compartments) {
    g.append(
      el("line", {
        class: "tb-sep",
        x1: "0",
        y1: String(y),
        x2: String(p.w),
        y2: String(y),
      })
    );
    y += 3;
    if (c.title) {
      y += 11;
      g.append(
        el("text", { class: "tb-comp-title", x: "6", y: String(y) }, c.title)
      );
    }
    c.items.forEach((it, i) => {
      y += LINE_H;
      const mark = c.marks?.[i];
      g.append(
        el("text", { class: `tb-comp${mark ? ` ${mark}` : ""}`, x: "8", y: String(y) }, it)
      );
    });
    y += 2;
  }
  if (n.widgets?.length && !n.inferred && !p.collapsed) {
    // docs/08 R13 — the inline widgets: a pill per field, data-* for the click
    // handler in main.ts (which acts only while the box is selected)
    g.append(
      el("line", { class: "tb-sep", x1: "0", y1: String(y), x2: String(p.w), y2: String(y) })
    );
    y += 4;
    for (const w of n.widgets) {
      const wg = el("g", { class: `tb-widget ${w.kind}` });
      wg.dataset.node = n.id;
      wg.dataset.field = w.field;
      wg.dataset.kind = w.kind;
      wg.dataset.value = w.value;
      if (w.next !== undefined) {
        wg.dataset.next = w.next;
      }
      wg.dataset.action = w.action;
      wg.dataset.name = w.name;
      wg.append(
        el("rect", {
          class: "tb-widget-pill",
          x: "8",
          y: String(y),
          width: String(p.w - 16),
          height: String(WIDGET_H - 3),
          rx: "7",
        })
      );
      const glyph =
        w.kind === "toggle" ? (w.value === "true" ? "●" : "○") : w.kind === "cycle" ? "⇄" : "✎";
      wg.append(
        el("text", { class: "tb-widget-text", x: "14", y: String(y + 11) }, `${glyph} ${w.label}`)
      );
      if (w.hint) {
        const t = el("title", {});
        t.textContent = w.hint;
        wg.append(t);
      }
      g.append(wg);
      y += WIDGET_H;
    }
  }
  // the ports: short line + label on the side
  for (const port of n.ports) {
    const a = p.ports.get(port.id);
    if (!a) {
      continue;
    }
    const west = port.side === "WEST";
    const py = a.y; // port relative to the node's origin (the group already has translate)
    g.append(
      el("line", {
        class: `tb-stub${port.iface ? " iface" : ""}${port.broken ? " broken" : ""}`,
        x1: String(west ? 0 : p.w),
        y1: String(py),
        x2: String(west ? -STUB : p.w + STUB),
        y2: String(py),
      })
    );
    if (port.broken) {
      // docs/08 R3 — LabVIEW's broken wire: a red X past the tip, where the wire
      // that cannot be drawn would have arrived
      const tip = west ? -STUB : p.w + STUB;
      g.append(
        el(
          "text",
          {
            class: "tb-broken-x",
            x: String(tip + (west ? -8 : 8)),
            y: String(py + 3.5),
            "text-anchor": "middle",
          },
          "✕"
        )
      );
    }
    if (port.glyph) {
      // R2 — the canonical TLM glyph sits ON the stub, its outer edge at the tip:
      // the wire (routed above the nodes) ends exactly where the glyph begins,
      // so a square/circle/diamond reads as the port it is, not as a bead on a line
      const tip = west ? -STUB : p.w + STUB;
      g.append(glyphEl(port.glyph, tip + (west ? GLYPH_R : -GLYPH_R), py));
    }
    // an empty label = the name was de-duplicated onto the opposite port
    // (dedupeEdgeLabels): draw only the stub, no empty <text>.
    if (port.label) {
      g.append(
        el(
          "text",
          {
            class: "tb-pin",
            x: String(west ? -STUB - 2 : p.w + STUB + 2),
            // the label always ABOVE the port (not on the wire's row: the wire exits
            // horizontally at py, so it does not cross the name), on BOTH sides — the vertical
            // alignment is CONSTANT under flipping (H changes the west<->east side,
            // but not top/bottom; the user's request). The anchor (end at west,
            // start at east) keeps the label on the block's outer side, so
            // the ports that face each other stay horizontally separated
            y: String(py - 5),
            "text-anchor": west ? "end" : "start",
          },
          port.note ? `${port.label} ${port.note}` : port.label
        )
      );
    }
    if (port.glyph && !n.inferred) {
      // docs/08 R10/R11 — the wire gesture's hotspot: a transparent disc at
      // the stub's tip, ABOVE the glyph so it takes the press; `data-port` =
      // the port id, `data-node` = the box. Only TLM ports (a glyph) get one:
      // an interface or a sequencer reference starts no wire, and a ghost's
      // ports are not editable (nothing in the YAML to wire)
      const tip = west ? -STUB : p.w + STUB;
      const hit = el("circle", {
        class: "tb-porthit",
        cx: String(tip + (west ? GLYPH_R : -GLYPH_R)),
        cy: String(py),
        r: String(PORT_HIT_R),
      });
      hit.dataset.port = port.id;
      hit.dataset.node = n.id;
      g.append(hit);
    }
  }
  return g;
}

/** half-size of a TLM glyph (R2): 8px shapes, centered GLYPH_R inside the stub tip */
const GLYPH_R = 4;

/**
 * The canonical UVM TLM glyph (R2, docs/08): square = port (producer), circle =
 * export/imp (consumer), diamond = analysis port. Hollow, filled with the editor
 * background so it masks the stub underneath; the shape alone carries the
 * distinction (no color, no text) — the convention the audience already knows.
 */
function glyphEl(kind: PortGlyph, cx: number, cy: number): SVGElement {
  const r = GLYPH_R;
  switch (kind) {
    case "port":
      return el("rect", {
        class: "tb-glyph port",
        x: String(cx - r),
        y: String(cy - r),
        width: String(2 * r),
        height: String(2 * r),
      });
    case "export":
      return el("circle", {
        class: "tb-glyph export",
        cx: String(cx),
        cy: String(cy),
        r: String(r),
      });
    case "signal":
      // a composed block's signal port (docs/08 R11): a small filled square,
      // deliberately unlike the hollow TLM shapes
      return el("rect", {
        class: "tb-glyph signal",
        x: String(cx - r),
        y: String(cy - r),
        width: String(2 * r),
        height: String(2 * r),
      });
    case "analysis":
      return el("path", {
        class: "tb-glyph analysis",
        d: `M ${cx} ${cy - r - 1} L ${cx + r + 1} ${cy} L ${cx} ${cy + r + 1} L ${cx - r - 1} ${cy} Z`,
      });
  }
}

function drawBoundary(p: TbBPlaced): SVGGElement {
  const b = p.b;
  const g = el("g", {
    class: `tb-bport${b.iface ? " iface" : ""}`,
    transform: `translate(${p.x},${p.y})`,
  });
  g.dataset.id = b.id;
  const w = p.w;
  const notch = 6;
  // the local flip (p.flipH) mirrors the shape around the center: the tip and
  // the base swap sides (the inout hexagon is symmetric, so it stays unchanged)
  const west = (b.side === "WEST") !== Boolean(p.flipH);
  const pointRight = `M 0 0 H ${w - notch} L ${w} ${BPORT_H / 2} L ${w - notch} ${BPORT_H} H 0 Z`;
  const pointLeft = `M ${w} 0 H ${notch} L 0 ${BPORT_H / 2} L ${notch} ${BPORT_H} H ${w} Z`;
  // the tip shows the data's direction relative to the level: `in` -> toward the diagram's
  // interior, `out` -> toward the exterior, `inout` -> rectangle (bidirectional,
  // e.g. the `<if>` interface, which does not have a single direction)
  let d: string;
  if (b.dir === "inout") {
    // flattened hexagon: the fusion of the exit tip (right) with the entry tip
    // (left) — the bidirectional port has both directions
    d = `M ${notch} 0 H ${w - notch} L ${w} ${BPORT_H / 2} L ${w - notch} ${BPORT_H} H ${notch} L 0 ${BPORT_H / 2} Z`;
  } else {
    const inward = b.dir !== "out";
    d = (inward ? west : !west) ? pointRight : pointLeft;
  }
  g.append(
    el("path", { class: "tb-bport-shape", d }),
    el(
      "text",
      {
        class: "tb-bport-label",
        x: String(w / 2),
        y: String(BPORT_H / 2 + 3.5),
        "text-anchor": "middle",
      },
      b.label
    )
  );
  if (b.glyph) {
    // R2 — the glyph at the flag's ANCHOR (the side facing the diagram, the same
    // rule as `anchor()`: east for a west flag, and the local flip swaps it),
    // centered GLYPH_R inside the edge so the wire ends at the glyph's outer edge
    const anchorEast = (b.side === "WEST") !== Boolean(p.flipH);
    g.append(
      glyphEl(b.glyph, anchorEast ? w - GLYPH_R : GLYPH_R, BPORT_H / 2)
    );
  }
  return g;
}

interface Anchor {
  x: number;
  y: number;
  dir: 1 | -1;
}

export function anchor(
  layout: TbLayout,
  nodeId: string,
  portId: string | null
): Anchor | null {
  const b = layout.boundary.get(nodeId);
  if (b) {
    // boundary flag: the exit is toward the interior (east for west, and vice versa).
    // The local flip (flipH) moves the anchor to the flag's opposite side —
    // mirrored about its own center, the same as the shape
    const west = (b.b.side === "WEST") !== Boolean(b.flipH);
    return {
      x: west ? b.x + b.w : b.x,
      y: b.y + BPORT_H / 2,
      dir: west ? 1 : -1,
    };
  }
  const n = layout.nodes.get(nodeId);
  if (!n) {
    return null;
  }
  if (portId) {
    const a = n.ports.get(portId);
    if (a) {
      const dir: 1 | -1 = a.side === "WEST" ? -1 : 1;
      // the ports are relative to the node's origin: absolute = n.x/n.y + offset
      return { x: n.x + a.x + dir * STUB, y: n.y + a.y, dir };
    }
  }
  return { x: n.x + n.w + STUB, y: n.y + n.h / 2, dir: 1 };
}

/** (re)routes the TB edges into `group` (reusable on drag, like `routeEdges`
 *  for RTL): empties the group and redraws the routes from the current positions.
 *  docs/04 level 3 (D27): an edge with a valid hand-placed skeleton in
 *  `wires.routes` is drawn from it and takes its cells in the router first; an
 *  invalid one is dormant (routed automatically, reported). Returns what was
 *  drawn, per edge — the wire gestures hit-test on it. */
export function drawTbEdges(
  scene: TbScene,
  layout: TbLayout,
  group: SVGGElement,
  wires?: WireOpts
): WireDrawn {
  group.replaceChildren();
  const obstacles: Rect[] = [];
  // the walls of a hand-placed route: the boxes AND the boundary flags (the
  // router keeps off the flags by their layer; a hand has no layers)
  const walls: WireRect[] = [];
  for (const p of layout.nodes.values()) {
    obstacles.push({ x: p.x, y: p.y, w: p.w, h: p.h, pad: 6 });
    walls.push({ x: p.x, y: p.y, w: p.w, h: p.h, id: p.node.id });
  }
  for (const [id, b] of layout.boundary) {
    // `flag`: the router does not avoid a flag, so an automatic wire may
    // bend right at the one it ends at — that edge may touch it anywhere
    walls.push({ x: b.x, y: b.y, w: b.w, h: BPORT_H, id, flag: true });
  }
  const requests: RouteRequest[] = [];
  const pending: { e: TbEdge; s: Anchor; t: Anchor }[] = [];
  for (const e of scene.edges) {
    const s = anchor(layout, e.source, e.sourcePort);
    const t = anchor(layout, e.target, e.targetPort);
    if (!s || !t) {
      continue;
    }
    requests.push({
      id: e.id,
      source: { x: s.x, y: s.y, dir: s.dir },
      target: { x: t.x, y: t.y, dir: t.dir },
      group: e.net ?? e.id,
    });
    pending.push({ e, s, t });
  }
  const placed = placeManual(
    pending.map(({ e, s, t }) => ({ edge: e, s, t })),
    wires?.routes ?? {},
    walls,
    wires?.force
  );
  const routed = route(
    obstacles,
    requests.filter((r) => !placed.manual.has(r.id)),
    {
      fixed: pending
        .filter(({ e }) => placed.manual.has(e.id))
        .map(({ e }) => ({
          group: e.net ?? e.id,
          points: placed.manual.get(e.id)?.pts ?? [],
        })),
    }
  );
  const geoms = new Map<string, WireGeom>();
  for (const { e, s, t } of pending) {
    const hand = placed.manual.get(e.id);
    const mx = (s.x + t.x) / 2;
    const pts: Pt[] = hand?.pts ??
      routed.get(e.id) ?? [
        { x: s.x, y: s.y }, { x: mx, y: s.y }, { x: mx, y: t.y }, { x: t.x, y: t.y },
      ];
    geoms.set(e.id, {
      edge: e,
      s,
      t,
      pts,
      route: hand?.route ?? null,
      asleep: placed.dormant.has(e.id),
    });
    const d = "M " + pts.map((q) => `${q.x} ${q.y}`).join(" L ");
    const why = placed.dormant.get(e.id);
    const edge = el("g", {
      class:
        `tb-edge ${e.kind}${e.inferred ? " ghost" : ""}${e.source === STIMULUS_ID ? " stimulus" : ""}` +
        (hand ? (hand.state === "ok" ? " manual" : " manual wire-bad") : why ? " dormant" : ""),
    });
    if (e.net) {
      edge.dataset.id = e.net;
    }
    edge.dataset.edge = e.id; // docs/04 level 3: where a wire gesture starts
    // docs/08 R23 — a filter hides or dims a wire WITH one of its ends
    edge.dataset.src = e.source;
    edge.dataset.dst = e.target;
    edge.append(
      // a wide, unpainted stroke under the line: a thin wire is selectable and
      // draggable (docs/04 level 3) without pixel hunting
      el("path", { class: "wire-hit", d }),
      el("path", {
        class: "tb-edge-line",
        d,
        // arrow at the end (target) on ALL edges: shows the data's direction,
        // hence also the ports' direction (source = output, target = input); an
        // interface has two edges — driver->if and if->monitor — so both
        // directions are visible
        "marker-end": "url(#arrow)",
      }),
      el(
        "title",
        {},
        (e.name ?? e.net ?? e.kind) +
          (why ? ` — hand-placed route suspended: ${wireStateText(why)}` : "")
      )
    );
    group.append(edge);
  }
  // where one signal branches: the same mark as in the design views
  drawForks(group, [...geoms.values()]);
  const drawn: WireDrawn = { geoms, dormant: placed.dormant, bad: badWires(placed.manual) };
  wires?.onDrawn?.(drawn);
  return drawn;
}
