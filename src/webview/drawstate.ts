// How a view is DRAWN, apart from where its blocks stand: a flip, a block collapsed
// to its header, a generate group expanded, a net as a wire or as a label, the
// unconnected pins hidden. Each is a toggle kept in the layout sidecar (docs/04) and
// each is a step of the diagram's Ctrl+Z, like a move: for months it was not, and
// Ctrl+Z after a flip jumped over it and undid the move BEFORE it (the validation of
// Dec 2026).
//
// Pure (`test:drawstate`): what a toggle is, how it is read from and written into the
// webview's mirror of the sidecar, and the message that persists it. A step of the
// history is a list of these values as they were BEFORE the gesture.

import type { SidecarNode, SidecarView, WebviewMessage } from "../protocol";

export type DrawValue =
  /** the sides swapped (h), the order of the pins reversed (v) */
  | { kind: "flip"; id: string; h: boolean; v: boolean }
  /** a TB block collapsed to its header */
  | { kind: "collapse"; id: string; on: boolean }
  /** a generate group of a design view expanded into its members */
  | { kind: "fold"; id: string; expanded: boolean }
  | { kind: "net"; net: string; render: "wire" | "label" }
  /** the nc / ignored pins of a design view hidden */
  | { kind: "pins"; hidden: boolean };

/** what the model suggests for a net (docs/04 level 4) */
export type NetSuggestion = (net: string) => "wire" | "label";

/** the SAME toggle as `of`, with the value the view has now */
export function readDraw(
  view: SidecarView | undefined,
  of: DrawValue,
  suggestion: NetSuggestion
): DrawValue {
  switch (of.kind) {
    case "flip": {
      const n = view?.nodes?.[of.id];
      return { kind: "flip", id: of.id, h: Boolean(n?.flipH), v: Boolean(n?.flipV) };
    }
    case "collapse":
      return { kind: "collapse", id: of.id, on: view?.nodes?.[of.id]?.collapsed === true };
    case "fold":
      return { kind: "fold", id: of.id, expanded: view?.nodes?.[of.id]?.collapsed === false };
    case "net":
      return { kind: "net", net: of.net, render: view?.nets?.[of.net]?.render ?? suggestion(of.net) };
    case "pins":
      return { kind: "pins", hidden: Boolean(view?.hidePins) };
  }
}

/** Writes the value into the mirror; a default is an absent key, as in the file. */
export function writeDraw(view: SidecarView, val: DrawValue, suggestion: NetSuggestion): void {
  const set = <T extends object, K extends keyof T>(o: T, k: K, v: T[K] | undefined): void => {
    if (v === undefined) {
      delete o[k];
    } else {
      o[k] = v;
    }
  };
  const nodeOf = (id: string) => ((view.nodes ??= {})[id] ??= {});
  switch (val.kind) {
    case "flip": {
      const n = nodeOf(val.id);
      set(n, "flipH", val.h || undefined);
      set(n, "flipV", val.v || undefined);
      return;
    }
    // the two meanings of `collapsed`, by view family (docs/08 R18): `true` is the
    // override on a TB block, `false` on a generate group
    case "collapse":
      set(nodeOf(val.id), "collapsed", val.on || undefined);
      return;
    case "fold":
      set(nodeOf(val.id), "collapsed", val.expanded ? false : undefined);
      return;
    case "net":
      if (val.render !== suggestion(val.net)) {
        (view.nets ??= {})[val.net] = { render: val.render };
      } else if (view.nets) {
        delete view.nets[val.net];
      }
      return;
    case "pins":
      set(view, "hidePins", val.hidden || undefined);
      return;
  }
}

/** the message that persists the value (docs/05) */
export function drawMessage(viewId: string, val: DrawValue): WebviewMessage {
  switch (val.kind) {
    case "flip":
      return { v: 1, type: "node/flipped", viewId, nodeId: val.id, flipH: val.h, flipV: val.v };
    case "collapse":
      return { v: 1, type: "node/collapsed", viewId, nodeId: val.id, collapsed: val.on };
    case "fold":
      return { v: 1, type: "fold/toggled", viewId, foldId: val.id, collapsed: !val.expanded };
    case "net":
      return { v: 1, type: "net/render", viewId, net: val.net, render: val.render };
    case "pins":
      return { v: 1, type: "view/pins", viewId, hidden: val.hidden };
  }
}

/**
 * What the sidecar keeps about blocks whose ids changed (a rename, docs/08 R14):
 * `pairs` = [old, new]. Each new id gets what the OLD one had, and nothing of what
 * was under the new id before: ids shift (`sb:x#2` is `sb:x` once the first `x` has
 * another name), and merged into the entry it found there, the second scoreboard
 * came out flipped and collapsed like the first. All are read before any is written.
 *
 * `nodes` = the entries to put in place; `seats` = the positions to persist; `draws` =
 * the toggles to persist, only where the file says something else. The colours are
 * the annotations' (`renameIds`): an entry keeps the one it had.
 */
export function carryNodes(
  from: Record<string, SidecarNode>,
  to: Record<string, SidecarNode>,
  pairs: readonly (readonly [string, string])[]
): {
  nodes: Record<string, SidecarNode>;
  seats: Record<string, { x: number; y: number }>;
  draws: DrawValue[];
} {
  const out: ReturnType<typeof carryNodes> = { nodes: {}, seats: {}, draws: [] };
  for (const [oldId, newId] of pairs) {
    const old = from[oldId];
    const was = to[newId];
    if (!old && !was) {
      continue;
    }
    const next: SidecarNode = { ...old };
    delete next.color;
    if (was?.color) {
      next.color = was.color;
    }
    out.nodes[newId] = next;
    if (next.x !== undefined && next.y !== undefined) {
      out.seats[newId] = { x: next.x, y: next.y };
    }
    if (Boolean(next.flipH) !== Boolean(was?.flipH) || Boolean(next.flipV) !== Boolean(was?.flipV)) {
      out.draws.push({ kind: "flip", id: newId, h: Boolean(next.flipH), v: Boolean(next.flipV) });
    }
    if ((next.collapsed === true) !== (was?.collapsed === true)) {
      out.draws.push({ kind: "collapse", id: newId, on: next.collapsed === true });
    }
  }
  return out;
}

export const sameDraw = (a: DrawValue, b: DrawValue): boolean =>
  JSON.stringify(a) === JSON.stringify(b);

/** Can this step be taken back on the SYMBOL? The symbol shares its history with the
 *  schematic of the same instance (one layout key) and shows only the hidden pins:
 *  undoing anything else there would change a drawing that is not on screen. */
export function undoableOnSymbol(step: {
  pos: object | null;
  routes: object | null;
  draw: readonly DrawValue[] | null;
}): boolean {
  return !step.pos && !step.routes && Boolean(step.draw?.length) && step.draw!.every((d) => d.kind === "pins");
}
