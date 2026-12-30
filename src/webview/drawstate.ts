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

import type { SidecarView, WebviewMessage } from "../protocol";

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

/** [old id, new id] of the blocks a rename touched */
export type IdPairs = readonly (readonly [string, string])[];

/** The id of a wire after its ends were renamed: a wire is named after the block it
 *  belongs to (`e:sb:x.source`, `e:if:cmd`, `e:vsqr.cmd`, `e:conn:a.p->b.q`). */
function renameEdge(id: string, to: ReadonlyMap<string, string>): string {
  const name = (kind: string, old: string): string =>
    to.get(`${kind}:${old}`)?.slice(kind.length + 1) ?? old;
  const conn = /^e:conn:([^.]+)\.(.*?)->([^.]+)\.(.*)$/.exec(id);
  if (conn) {
    return `e:conn:${name("sub", conn[1])}.${conn[2]}->${name("sub", conn[3])}.${conn[4]}`;
  }
  const ofAgent = /^(e:if:|e:vsqr\.)(.*)$/.exec(id);
  if (ofAgent) {
    return ofAgent[1] + name("agent", ofAgent[2]);
  }
  const own = /^e:([^.]+)(.*)$/.exec(id);
  return own ? `e:${to.get(own[1]) ?? own[1]}${own[2]}` : id;
}

/**
 * A rename (docs/08 R14) is a MOVE of all the sidecar keeps about a block: its seat,
 * flips, collapse and colour, its place in a frame, the routes of its wires. Each new
 * id gets what the OLD one had and nothing of what was under the new id before: ids
 * shift (`sb:x#2` is `sb:x` once the first `x` has another name). An old id that is
 * nobody's new one keeps nothing: the next block of that name, `sbd` by default, was
 * drawn exactly on top of the renamed one. Used by the webview on its mirror and by
 * the host on the file, so that the two cannot differ.
 */
export function renameInView(view: SidecarView | undefined, pairs: IdPairs): void {
  if (!view) {
    return;
  }
  const to = new Map(pairs);
  const nodes = view.nodes;
  if (nodes) {
    const had = pairs.map(([o, n]) => [n, nodes[o]] as const);
    pairs.forEach((pair) => pair.forEach((id) => delete nodes[id]));
    had.forEach(([id, n]) => n && (nodes[id] = n));
  }
  if (view.edges) {
    // (a route under a name that is taken now is a dead block's: the moved one wins)
    const all = Object.entries(view.edges).map(([id, e]) => [renameEdge(id, to), e, id] as const);
    view.edges = Object.fromEntries([
      ...all.filter(([id, , was]) => id === was),
      ...all.filter(([id, , was]) => id !== was),
    ].map(([id, e]) => [id, e]));
  }
  for (const f of Object.values(view.frames ?? {})) {
    f.members = [...new Set(f.members.map((m) => to.get(m) ?? m))];
  }
}

/** The inside of a renamed agent is a view of its own, keyed by the agent's name: the
 *  whole view moves, over whatever an earlier agent of the new name left there. */
export function renameView(
  views: Record<string, SidecarView>,
  level: { from: string; to: string }
): void {
  const view = views[level.from];
  delete views[level.from];
  delete views[level.to];
  if (view) {
    views[level.to] = view;
  }
}

/**
 * Has the YAML taken a rename back (its undo; or, with the pairs the other way round,
 * its redo)? The ids drawn are the old ones again. A block of the old name that has a
 * seat of its own is another one, and takes nothing.
 */
export function renameTakenBack(
  drawn: ReadonlySet<string>,
  view: SidecarView | undefined,
  pairs: IdPairs
): boolean {
  const olds = new Set(pairs.map(([o]) => o));
  const news = new Set(pairs.map(([, n]) => n));
  const came = [...news].filter((id) => !olds.has(id));
  const left = [...olds].filter((id) => !news.has(id));
  return (
    left.some((id) => drawn.has(id)) &&
    !came.some((id) => drawn.has(id)) &&
    left.every((id) => view?.nodes?.[id]?.x === undefined)
  );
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
