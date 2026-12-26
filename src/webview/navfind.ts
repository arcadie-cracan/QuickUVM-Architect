// Keyboard navigation helpers of the diagram (docs/08 R5) — a PURE module (no
// DOM, no vscode), tested in Node (scripts/test-navfind.mjs): the view history
// behind Ctrl+[ / Ctrl+], the ranking behind Ctrl+F, the "up one level" rules
// behind U / PageUp, and the union of rectangles behind G (fit selection).
//
// Why a module: main.ts is the DOM glue; every rule that can be wrong on its own
// (a history that records a re-render as a new entry, a search that ranks a
// substring above a prefix, a parent path that stops on a generate block) is
// cheaper to pin here than to reproduce in the harness.

/** a view the user was looking at: mode + view id (+ the TB level) */
export interface NavEntry {
  mode: string;
  viewId: string;
  /** the TB level (`""`, `env`, `agent:<name>`); `""` outside the TB view */
  focus: string;
}

export function sameEntry(a: NavEntry | null, b: NavEntry | null): boolean {
  return (
    !!a && !!b && a.mode === b.mode && a.viewId === b.viewId && a.focus === b.focus
  );
}

/**
 * The session's navigation history (Blueprints/Houdini/Simulink Back-Forward).
 * `visit` is idempotent on the current entry — a re-render of the same view
 * (config edit, theme change, drag) records nothing — and, like a browser,
 * a new visit after going back DROPS the forward entries.
 */
export class NavHistory {
  private entries: NavEntry[] = [];
  private idx = -1;

  constructor(private readonly max = 50) {}

  get current(): NavEntry | null {
    return this.entries[this.idx] ?? null;
  }

  get canBack(): boolean {
    return this.idx > 0;
  }

  get canForward(): boolean {
    return this.idx < this.entries.length - 1;
  }

  /** records a view change; no-op when it is the current entry */
  visit(e: NavEntry): void {
    if (sameEntry(this.current, e)) {
      return;
    }
    this.entries.splice(this.idx + 1); // a new branch forgets the forward history
    this.entries.push({ ...e });
    if (this.entries.length > this.max) {
      this.entries.shift();
    }
    this.idx = this.entries.length - 1;
  }

  back(): NavEntry | null {
    if (!this.canBack) {
      return null;
    }
    this.idx -= 1;
    return this.current;
  }

  forward(): NavEntry | null {
    if (!this.canForward) {
      return null;
    }
    this.idx += 1;
    return this.current;
  }
}

/** something the Ctrl+F box can land on: a node, a flag, a pin */
export interface FindItem {
  id: string;
  label: string;
}

/**
 * The matches of a query, best first: exact label, then label prefix, then a
 * word-start inside the label (after `.`, `_`, `[`, a space), then any substring
 * of the label or of the id. Case-insensitive; ties keep the scene order, so
 * the result is stable across re-renders. An empty query matches nothing.
 */
export function findMatches(
  items: readonly FindItem[],
  query: string,
  limit = 20
): FindItem[] {
  const q = query.trim().toLowerCase();
  if (!q) {
    return [];
  }
  const scored: { item: FindItem; score: number; order: number }[] = [];
  items.forEach((item, order) => {
    const label = item.label.toLowerCase();
    const id = item.id.toLowerCase();
    let score: number;
    if (label === q) {
      score = 0;
    } else if (label.startsWith(q)) {
      score = 1;
    } else if (new RegExp(`[._\\[ ]${escapeRe(q)}`).test(label)) {
      score = 2;
    } else if (label.includes(q) || id.includes(q)) {
      score = 3;
    } else {
      return;
    }
    scored.push({ item, score, order });
  });
  scored.sort((a, b) => a.score - b.score || a.order - b.order);
  return scored.slice(0, limit).map((s) => s.item);
}

/**
 * docs/08 R17 — the order of the action palette. With no query, the RECENT
 * actions first (most recent first, only those still offered), then the rest in
 * the order they were offered; with a query, `findMatches`' ranking. Recency is
 * a list of item ids, newest first (`pushRecent`).
 */
export function rankPalette(
  items: readonly FindItem[],
  recent: readonly string[],
  query: string,
  limit = 12
): FindItem[] {
  if (query.trim()) {
    return findMatches(items, query, limit);
  }
  const byId = new Map(items.map((i) => [i.id, i]));
  const out: FindItem[] = [];
  const seen = new Set<string>();
  for (const id of recent) {
    const it = byId.get(id);
    if (it && !seen.has(id)) {
      out.push(it);
      seen.add(id);
    }
  }
  for (const it of items) {
    if (!seen.has(it.id)) {
      out.push(it);
      seen.add(it.id);
    }
  }
  return out.slice(0, limit);
}

/** the recency list after running `id`: moved (or added) to the front, capped */
export function pushRecent(recent: readonly string[], id: string, max = 8): string[] {
  return [id, ...recent.filter((r) => r !== id)].slice(0, max);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** a design view as the verification view remembers it */
export interface DesignView {
  viewId: string;
  mode: "symbol" | "schematic";
}

/**
 * Where "Design" leads from the verification view: the last design view, in
 * the mode it was LEFT in — or, with none remembered (the panel was opened on
 * the verification view), the symbol of the top. Null without a model.
 *
 * The mode is taken as it is. The first cut kept `schematic` only for a view
 * that has a schematic and turned every other one into the symbol — a rule
 * older than the leaf's inside view (`schematic` on a module that instantiates
 * nothing draws its ports as boundary flags, "ports only"). So a user who
 * opened a leaf DUT by its name, went to the verification view and came back
 * landed on a view they had not been on. Which of the two a leaf's `schematic`
 * draws is the renderer's to decide, not the navigation's.
 */
export function designReturn(
  last: DesignView | null,
  top: string | undefined
): DesignView | null {
  if (last) {
    return { viewId: last.viewId, mode: last.mode === "schematic" ? "schematic" : "symbol" };
  }
  return top ? { viewId: top, mode: "symbol" } : null;
}

/**
 * The parent level of a TB focus (D24): `agent:<name>` -> `env`, `env` -> `""`
 * (the testbench root), the root -> null (nothing above).
 */
export function tbParentFocus(focus: string): string | null {
  if (focus === "") {
    return null;
  }
  return focus === "env" ? "" : "env";
}

/**
 * The parent VIEW of an RTL instance path: the longest proper prefix that is an
 * instance. Generate blocks are path segments without an instance of their own
 * (`demo_top.u_soc.g_ch[1].u_ch` -> `demo_top.u_soc`, not `...g_ch[1]`), so the
 * walk skips them. The top (no instance above) -> null.
 */
export function rtlParentPath(
  path: string,
  isInstance: (p: string) => boolean
): string | null {
  const segs = path.split(".");
  for (let n = segs.length - 1; n >= 1; n--) {
    const prefix = segs.slice(0, n).join(".");
    if (isInstance(prefix)) {
      return prefix;
    }
  }
  return null;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** the smallest rectangle enclosing all of `rects`; null when there is none */
export function unionBounds(rects: readonly Rect[]): Rect | null {
  if (!rects.length) {
    return null;
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.w);
    maxY = Math.max(maxY, r.y + r.h);
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** a stored camera (quick mark): translation + zoom */
export interface Camera {
  tx: number;
  ty: number;
  k: number;
}

/**
 * Quick marks (Houdini Ctrl+1..5): five camera slots PER layout key, session
 * state like the camera itself. Shift+<digit> stores, <digit> jumps; a jump to
 * an empty slot is a no-op (never moves the camera somewhere arbitrary).
 */
export class QuickMarks {
  private readonly marks = new Map<string, Camera>();

  set(layoutKey: string, slot: number, cam: Camera): void {
    this.marks.set(`${layoutKey}#${slot}`, { ...cam });
  }

  get(layoutKey: string, slot: number): Camera | null {
    const c = this.marks.get(`${layoutKey}#${slot}`);
    return c ? { ...c } : null;
  }
}

// ------------------------------------------------ level of detail (docs/08 R6)

/** the detail a multi-node view draws at the current zoom: everything, or the
 *  overview (boxes, titles, wires — no pin labels, no compartment text) */
export type Lod = "full" | "low";

/** the band above the threshold in which the level does not change back */
export const LOD_HYSTERESIS = 1.15;

/**
 * The level of detail for zoom `k`, given the level in force. Below
 * `threshold` the view drops to "low"; it returns to "full" only once the
 * zoom is back above `threshold * LOD_HYSTERESIS` — a wheel that hovers around
 * the threshold must not flicker the labels on and off. A threshold of 0 (or
 * anything not a positive number) switches the feature off.
 */
export function lodFor(k: number, prev: Lod, threshold: number): Lod {
  if (!(threshold > 0) || !Number.isFinite(threshold)) {
    return "full";
  }
  if (prev === "low") {
    return k >= threshold * LOD_HYSTERESIS ? "full" : "low";
  }
  return k < threshold ? "low" : "full";
}

/** the largest title upscale at the overview level (Houdini's "Large" badge) */
export const LOD_TITLE_MAX = 3;

/**
 * How a box's title is redrawn at the overview level: scaled up about its own
 * centre until it fills the box (never past `LOD_TITLE_MAX`, never below 1 —
 * a title already wider than its box is left alone), and moved to the box's
 * vertical centre, which the hidden compartments have freed. `title` is the
 * text's bounding box in the box's own coordinates.
 */
export function titleUpscale(
  title: { y: number; w: number; h: number },
  box: { w: number; h: number },
  pad = 8
): { scale: number; dy: number } {
  if (!(title.w > 0) || !(title.h > 0)) {
    return { scale: 1, dy: 0 };
  }
  const fit = Math.min(
    (box.w - 2 * pad) / title.w,
    (box.h - pad) / title.h,
    LOD_TITLE_MAX
  );
  const scale = Math.max(1, Math.floor(fit * 100) / 100);
  if (scale === 1) {
    return { scale: 1, dy: 0 }; // nothing to gain: the title stays where it is drawn
  }
  return { scale, dy: box.h / 2 - (title.y + title.h / 2) };
}

const CARD_GAP = 8;
const CARD_EDGE = 4;
/** narrower than this the card's YAML cannot be read: it goes under or over the box */
const CARD_MIN_W = 240;
const CARD_MIN_H = 140;

/**
 * Where the hover card of a box goes (docs/08 R15): beside it, narrowed when that is
 * what the window leaves, else under or over it, shortened (it scrolls) — but NEVER
 * on the box. A card that covers its box takes the pointer off it: the box reads as
 * left, its "+" buttons go, and the box cannot be reached. `null` = no room at all.
 * `tools` is the "+" strip, which may be wider than the box it stands on.
 */
export function placeCard(
  box: Rect,
  tools: Rect | null,
  size: { w: number; h: number },
  win: { w: number; h: number }
): { left: number; top: number; width: number; maxHeight: number } | null {
  const above = tools && tools.y < box.y ? tools : null;
  const right = win.w - CARD_EDGE - (box.x + box.w + CARD_GAP);
  const left = box.x - CARD_GAP - CARD_EDGE;
  const toRight = right >= size.w || (left < size.w && right >= left);
  const room = toRight ? right : left;
  if (room >= Math.min(size.w, CARD_MIN_W)) {
    const width = Math.min(size.w, room);
    const x = toRight ? box.x + box.w + CARD_GAP : box.x - CARD_GAP - width;
    const under = above && above.x < x + width && above.x + above.w > x;
    const lowest = under ? Math.max(CARD_EDGE, above.y + above.h + CARD_EDGE) : CARD_EDGE;
    const top = Math.max(lowest, Math.min(box.y, win.h - size.h - CARD_EDGE));
    return { left: x, top, width, maxHeight: win.h - CARD_EDGE - top };
  }
  const width = Math.min(size.w, win.w - 2 * CARD_EDGE);
  const x = Math.max(CARD_EDGE, Math.min(box.x, win.w - CARD_EDGE - width));
  const bottom = Math.max(box.y + box.h, tools && !above ? tools.y + tools.h : 0) + CARD_GAP;
  const ceiling = Math.min(box.y, above?.y ?? box.y) - CARD_GAP;
  const below = win.h - CARD_EDGE - bottom;
  const over = ceiling - CARD_EDGE;
  const down = below >= size.h || (over < size.h && below >= over);
  const tall = down ? below : over;
  if (tall < Math.min(size.h, CARD_MIN_H)) {
    return null;
  }
  return { left: x, top: down ? bottom : ceiling - Math.min(size.h, tall), width, maxHeight: tall };
}
