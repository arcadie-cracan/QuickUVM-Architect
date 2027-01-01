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

import type { SidecarView, TakenIds, WebviewMessage } from "../protocol";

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
function renameEdge(id: string, to: { get(block: string): string | undefined }): string {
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
    // (nothing under any old id: there is nothing to move, and the same rename said
    // twice must not empty what the first one filled)
    if (had.some(([, n]) => n)) {
      pairs.forEach((pair) => pair.forEach((id) => delete nodes[id]));
      had.forEach(([id, n]) => n && (nodes[id] = n));
    }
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
 *  whole view moves, over whatever an earlier agent of the new name left there. With no
 *  such view there is nothing to move, and nothing is deleted. */
export function renameView(
  views: Record<string, SidecarView>,
  level: { from: string; to: string }
): void {
  const view = views[level.from];
  if (view) {
    delete views[level.from];
    views[level.to] = view;
  }
}

/**
 * A name is about to be given to another block: the hand-placed wire routes the layout
 * still keeps under it are, as a rule, a deleted block's, and the renamed one took them
 * whenever it had no route of its own there. They can also be this block's own, from
 * before a change of its name that no diagram saw (by hand, in the YAML): the file does
 * not tell the two apart. A route is quick to draw again, so routes go; an agent's
 * inside (with its notes) and a frame hold what the user WROTE, so they stay.
 * `config` is `tb:<path>`; `live` = scoreboard ids that exist (an unnamed one is drawn
 * as `sb:sbd`). Returns what was taken out, by view.
 */
export function forgetRoutes(
  views: Record<string, SidecarView>,
  config: string,
  kind: string,
  name: string,
  live: ReadonlySet<string> = new Set()
): Record<string, NonNullable<SidecarView["edges"]>> {
  const own = blockIds(kind, name);
  const dead = {
    get: (id: string) =>
      own.includes(id.replace(/#\d+$/, "")) && !live.has(id) ? `${id}\0` : undefined,
  };
  const out: Record<string, NonNullable<SidecarView["edges"]>> = {};
  for (const [key, view] of Object.entries(views)) {
    if (!view.edges || !key.startsWith(`${config}|`)) {
      continue;
    }
    for (const [id, e] of Object.entries(view.edges)) {
      if (renameEdge(id, dead) !== id) {
        (out[key] ??= {})[id] = e;
        delete view.edges[id];
      }
    }
  }
  return out;
}

/** the ids a component of this name is drawn with */
export const blockIds = (kind: string, name: string): string[] =>
  kind === "agent" ? [`agent:${name}`, `cov:${name}`]
  : kind === "scoreboard" ? [`sb:${name}`, `xsb:${name}`]
  : [`sub:${name}`];

/**
 * ANOTHER surface gives these ids to a block by a rename. Until they are drawn they are
 * held: a block that appears under one of them is that block, and not the YAML's undo
 * of a rename done here away from that name. The rename done here is NOT forgotten: the
 * YAML can be undone past both, and its seat and notes must go back then (review
 * finding). Each message replaces what was held of its configuration (no ids: the
 * rename was not made after all).
 */
export function holdTaken(held: Set<string>, taken: TakenIds): void {
  for (const id of [...held].filter((h) => h.startsWith(`${taken.config}|`))) {
    held.delete(id);
  }
  taken.ids.forEach((id) => held.add(`${taken.config}|${id}`));
}

/** The testbench level of the configuration a level belongs to (`tb:<config>|env` ->
 *  `tb:<config>|`). An agent is renamed inside the Env, and the wire of its interface
 *  is drawn at the testbench level only. Undefined for any other view. */
function testbenchLevel(key: string): string | undefined {
  const root = key.startsWith("tb:") ? key.slice(0, key.lastIndexOf("|") + 1) : "";
  return root && root !== key ? root : undefined;
}

/**
 * The whole move of one rename, over all the views that keep something about the
 * blocks: the one they were renamed in, a renamed agent's own level, and the
 * testbench level, for the route of the agent's interface wire. Returns the views
 * whose undo history names ids that are gone. The ONE function of the webview (its
 * mirror) and of the host (the file).
 */
export function renameInViews(views: Record<string, SidecarView>, r: Rename): string[] {
  renameInView(views[r.key], r.pairs);
  const stale = [r.key];
  if (r.level) {
    renameView(views, r.level);
    stale.push(r.level.from, r.level.to);
  }
  const root = testbenchLevel(r.key);
  if (root !== undefined && r.pairs.some(([o]) => o.startsWith("agent:"))) {
    renameInView(views[root], r.pairs);
    stale.push(root); // also with no route kept now: a "Reset route" can be undone
  }
  return stale;
}

export interface Rename {
  /** the layout key of the view the blocks are in */
  key: string;
  pairs: IdPairs;
  /** a renamed agent's own level */
  level?: { from: string; to: string };
}

/**
 * Has the YAML taken a rename back (its undo; or, with the pairs the other way round,
 * its redo)? The old ids are drawn again, instead of the new ones. NOT when an old id
 * was drawn already before this render (`before`; null = this view was not the last one
 * drawn): then it is another block, and the new one was deleted. Nor when something is
 * kept under an old id or in the old level: that is never written over on a guess (a
 * note of the user's was, by the review of Dec 2026).
 */
export function renameTakenBack(
  drawn: ReadonlySet<string>,
  before: ReadonlySet<string> | null,
  views: Readonly<Record<string, SidecarView>>,
  r: Rename
): boolean {
  const olds = new Set(r.pairs.map(([o]) => o));
  const news = new Set(r.pairs.map(([, n]) => n));
  const came = [...news].filter((id) => !olds.has(id));
  const left = [...olds].filter((id) => !news.has(id));
  const filled = (o: object | undefined): boolean => Object.keys(o ?? {}).length > 0;
  const level = Object.values((r.level && views[r.level.from]) ?? {});
  const wires = views[testbenchLevel(r.key) ?? ""]?.edges;
  return (
    left.some((id) => drawn.has(id)) &&
    !came.some((id) => drawn.has(id)) &&
    !left.some((id) => before?.has(id) || filled(views[r.key]?.nodes?.[id])) &&
    !left.some((id) => wires?.[id.replace(/^agent:/, "e:if:")]) &&
    !level.some((v) => (typeof v === "object" ? filled(v) : v))
  );
}

const DONE_MAX = 50;

/**
 * What a render has to move. `arrived` is the rename the user asked for, once the new id
 * is drawn: it is the only move of that render. A rename BACK to the previous name looks
 * like the undo of the first one, and both were applied: the second found nothing under
 * the old id and emptied the new one. Otherwise the renames done here are asked, the
 * last first, whether the YAML took them back; `done` then holds the way forward again.
 */
export function settleRenames(o: {
  key: string | undefined;
  drawn: ReadonlySet<string>;
  before: ReadonlySet<string> | null;
  views: Readonly<Record<string, SidecarView>>;
  done: Rename[];
  arrived: Rename | null;
  move: (r: Rename) => void;
}): void {
  if (o.arrived) {
    o.done.push(o.arrived);
    if (o.done.length > DONE_MAX) {
      o.done.shift();
    }
    o.move(o.arrived);
    return;
  }
  for (let i = o.done.length - 1; i >= 0; i--) {
    const r = o.done[i];
    if (r.key === o.key && renameTakenBack(o.drawn, o.before, o.views, r)) {
      o.done[i] = {
        key: r.key,
        pairs: r.pairs.map(([a, b]) => [b, a] as const),
        ...(r.level ? { level: { from: r.level.to, to: r.level.from } } : {}),
      };
      o.move(o.done[i]);
    }
  }
}

/**
 * `settleRenames` for the level on screen AND for the others of the configuration where
 * a rename was done. The YAML's undo is a fact about the file, whatever level shows it:
 * taken back while the testbench level was on screen, a rename inside the Env stayed
 * undone in the layout until the Env was opened, and the interface wire had lost its
 * route meanwhile. `idsAt`: the ids a level draws from the live configuration (null =
 * it cannot be drawn); `known`: what each had the last time, kept by the caller.
 */
export function settleLevels(
  o: Omit<Parameters<typeof settleRenames>[0], "drawn" | "before"> & {
    idsAt: (key: string) => ReadonlySet<string> | null;
    known: Map<string, ReadonlySet<string>>;
    /** ids given by another surface, not drawn here yet (`holdTaken`) */
    held?: Set<string>;
  }
): void {
  const root = o.key === undefined ? undefined : (testbenchLevel(o.key) ?? o.key);
  const others = o.done.map((r) => r.key).filter((k) => testbenchLevel(k) === root);
  for (const key of new Set([o.key, ...others])) {
    const drawn = key === undefined ? null : o.idsAt(key);
    if (key === undefined || !drawn) {
      continue;
    }
    const taken = [...(o.held ?? [])].filter((h) => h.startsWith(root!)).map((h) => h.slice(root!.length));
    const was = o.known.get(key);
    settleRenames({
      key,
      drawn,
      before: taken.length ? new Set([...(was ?? []), ...taken]) : (was ?? null),
      views: o.views,
      done: o.done,
      arrived: key === o.key ? o.arrived : null,
      move: o.move,
    });
    o.known.set(key, new Set(drawn));
    // (one rename gives them all: an agent without a collector never draws `cov:<name>`)
    if (taken.some((id) => drawn.has(id))) {
      taken.forEach((id) => o.held?.delete(root + id));
    }
  }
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
