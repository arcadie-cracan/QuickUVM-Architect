// The "Actions" view's model: what can be done NOW with what is selected, and —
// for the rest — why not. Pure (no DOM, no `vscode`): the side bar's Actions view
// draws it and the action palette (docs/08 R17) lists it, so the two cannot offer
// different things. `npm run test:actionlist`.
//
// Properties shows what the selection IS and edits its values; whatever is DONE to
// the selected object is here — opening, flipping, deleting it included. Only what
// belongs to one row or one entry of the panel (⟲, "Add sequence…", "Delete <one
// probe of the list>") stays in Properties, next to the thing it changes.

import type { ActionKind } from "../protocol";
import { rtlActionTarget } from "../inspector";
import {
  compositionBlockers,
  compositionForbids,
  scoreboardNodeIds,
  vipForbids,
  vseqForbids,
  type QuvmScoreboard,
} from "../quickuvm";
import { hasSchematic, type SchematicScene } from "./scene";
import type { State } from "./state";
import { testsOf, testStart, testStartLine } from "../teststart";
import { buildTbScene, canCollapse, testId, type TbScene } from "./tbscene";

export interface ActionRow {
  id: string;
  label: string;
  /** null = it can be pressed now; otherwise the reason it cannot, as a hint of
   *  what to do first */
  blocked: string | null;
  /** it acts on the selection: listed before what acts on the module or the bench */
  onSelection: boolean;
  action: ActionKind;
  args: Record<string, unknown>;
}

/** a gesture of the diagram: it moves, opens or redraws and never writes the YAML,
 *  so it is the panel's to carry out (the side bar relays it) */
export type Move =
  | { do: "focus"; drill: string }
  | { do: "flip"; id: string; axis: "h" | "v" }
  | { do: "collapse" | "fold"; id: string }
  | { do: "netRender" | "resetRoute"; net: string }
  | { do: "navigate"; path: string; mode: "schematic" | "symbol" }
  | { do: "source"; path: string }
  | { do: "openTb" };

export interface Gesture {
  id: string;
  label: string;
  move: Move;
}

export interface ActionList {
  /** what the actions are about: "5 pins of soc_top", "module soc_top", "agent cmd" */
  about: string;
  available: ActionRow[];
  unavailable: ActionRow[];
  /** what the diagram can do with the ONE object selected */
  gestures: Gesture[];
  /** takes the selected component out of the configuration */
  remove: ActionRow | null;
  /** the way from a design view to the testbench, once there is one */
  openTb: Gesture | null;
  /** the one row drawn as the main button, if there is an obvious next step */
  primary: string | null;
  /** the whole bench's, whatever is selected: it keeps its own place */
  generate: ActionRow;
}

export interface ActionInput {
  state: Pick<
    State,
    "mode" | "viewId" | "selection" | "model" | "overlay" | "config" | "children"
  >;
  tbScene: TbScene | null | undefined;
  scene: SchematicScene | null | undefined;
  /** the symbol's pins (empty in a schematic: the boundary flags are the scene's) */
  pins: { name: string; iface: boolean }[];
  netOfPin(id: string): string | null;
  /** the layout sidecar: how a net is drawn, by hand or not */
  sidecar?: {
    views?: Record<
      string,
      | {
          nets?: Record<string, { render?: string } | undefined>;
          /** docs/04 level 3 — the hand-placed routes, by edge id */
          edges?: Record<string, { route?: string } | undefined>;
        }
      | undefined
    >;
  } | null;
  /** docs/08 R18 — a TB block drawn as its header */
  isCollapsed?(id: string): boolean;
}

/** how a net of the shown schematic is drawn: as wires or as labels (the user's
 *  choice over the model's suggestion), and how many of its wires go by hand */
export function netDrawing(
  i: Pick<ActionInput, "state" | "scene" | "sidecar">,
  net: { name: string; render: string }
): { render: string; override: boolean; routed: number } {
  const view = i.sidecar?.views?.[i.state.viewId ?? ""];
  const own = view?.nets?.[net.name]?.render;
  const render = own ?? net.render;
  const edges = (i.scene?.edges ?? []).filter((e) => e.net === net.name);
  return {
    render,
    override: own !== undefined,
    routed: render === "wire"
      ? edges.filter((e) => typeof view?.edges?.[e.id]?.route === "string").length
      : 0,
  };
}

/** The `analysis.scoreboards` entry a box draws, a cross-block one (`xsb:`) included:
 *  by its ORDINAL among the boxes, not by its label — duplicates draw as `sb:x#2`,
 *  and a local and a cross-block scoreboard may share a name. */
export function scoreboardOfNode(
  config: State["config"],
  nodeId: string
): QuvmScoreboard | undefined {
  const i = config ? scoreboardNodeIds(config).findIndex((n) => n?.id === nodeId) : -1;
  return i >= 0 ? config?.analysis?.scoreboards?.[i] : undefined;
}

/** what `deleteComponent` is sent for a target (`id`: a scoreboard's own entry) */
export function deleteArgs(t: { kind: string; name: string; id?: string }): Record<string, unknown> {
  return { kind: t.kind, name: t.name, ...(t.id ? { id: t.id } : {}) };
}

/**
 * What "Delete" removes for a component — for the Actions row, the Delete key and
 * the context menu at once. `null` for what no single gesture deletes: `tbvsqr` and
 * the probes (they aggregate entries, deleted one by one in Properties), DUT / Env /
 * unit / subenv, or a scoreboard without a name.
 */
export function deleteTarget(
  config: State["config"],
  node: TbScene["nodes"][number]
): { kind: string; name: string; label: string; id?: string } | null {
  if (node.inferred) {
    // A GHOST (docs/07): quick-uvm supplies it, the YAML does not mention it, so
    // there is nothing to delete — the gesture would silently do nothing. Gated
    // HERE because this one function serves every surface; gating the call sites
    // separately is how one of them gets missed. The way to "remove" an inferred
    // component is to declare an `analysis:` block, which Properties says.
    return null;
  }
  if (node.kind === "tbsb") {
    const sb = scoreboardOfNode(config, node.id);
    return sb?.name
      ? { kind: "scoreboard", name: sb.name, label: "Delete scoreboard", id: node.id }
      : null;
  }
  if (node.kind === "tbcov") {
    const agent = node.id.startsWith("cov:") ? node.id.slice(4) : node.label.replace(/_cov$/, "");
    return { kind: "coverage", name: agent, label: "Delete coverage" };
  }
  if (node.kind === "tbagent") {
    return { kind: "agent", name: node.label, label: "Delete agent…" };
  }
  if (node.kind === "tbtest") {
    return { kind: "test", name: node.label, label: "Delete test" };
  }
  return null;
}

/** docs/08 R14 — the component an in-place rename addresses: agents, named
 *  scoreboards and subenvs. A ghost (nothing in the YAML), an unnamed scoreboard
 *  and the derived names (coverage `<agent>_cov`, the vsqr/probes aggregates) have
 *  nothing to rename. The ONE resolver for F2, the title's double-click and the
 *  context menu — like `deleteTarget` for deletion. */
export function renameTarget(
  config: State["config"],
  node: TbScene["nodes"][number]
): { kind: "agent" | "scoreboard" | "subenv"; name: string; id?: string } | null {
  if (node.inferred) {
    return null;
  }
  if (node.kind === "tbagent") {
    // a VIP reference is resolved by its entry name against the manifest's
    // agents: renaming it breaks the load — its name is the VIP's
    const decl = config?.agents?.find((a) => a.name === node.label);
    return decl?.from_vip ? null : { kind: "agent", name: node.label };
  }
  if (node.kind === "tbsb") {
    const sb = scoreboardOfNode(config, node.id);
    return sb?.name ? { kind: "scoreboard", name: sb.name, id: node.id } : null;
  }
  if (node.id.startsWith("sub:")) {
    const name = node.id.slice("sub:".length);
    // a duplicate subenv name (`sub:u_a#2`) is an invalid config: ambiguous, no rename
    return name.includes("#") ? null : { kind: "subenv", name };
  }
  return null;
}

/**
 * The ids a rename changes, `[old, new]`, the renamed box first: what the sidecar
 * keeps under the old id (its place, its flips, its frame) goes with it. A
 * cross-block scoreboard stays one (`xsb:`), and the later entries of a repeated
 * name move up one ordinal each (`sb:x#2` is `sb:x` once the first `x` has another
 * name) — without that, the second box took the first one's place.
 */
export function renamedIds(
  config: State["config"],
  nodeId: string,
  kind: "agent" | "scoreboard" | "subenv",
  newName: string
): [string, string][] {
  if (kind === "agent") {
    const old = nodeId.slice("agent:".length);
    return [
      [nodeId, `agent:${newName}`],
      [`cov:${old}`, `cov:${newName}`],
      [`<if>.${old}`, `<if>.${newName}`],
    ];
  }
  if (kind === "subenv") {
    return [[nodeId, `sub:${newName}`]];
  }
  const out: [string, string][] = [
    [nodeId, `${nodeId.startsWith("xsb:") ? "xsb" : "sb"}:${newName}`],
  ];
  const base = nodeId.replace(/#\d+$/, "");
  const same = (config ? scoreboardNodeIds(config) : [])
    .map((n) => n?.id)
    .filter((id): id is string => id === base || Boolean(id?.startsWith(`${base}#`)));
  for (let i = same.indexOf(nodeId) + 1; i > 0 && i < same.length; i++) {
    out.push([same[i], same[i - 1]]);
  }
  return out;
}

/**
 * "Open the configuration" of ONE component: the class an agent or the Env takes its
 * settings from, or the place where a test changes them. The one rule for the Actions
 * row, the palette and the context menu.
 */
export function configurationRow(
  config: State["config"],
  node: TbScene["nodes"][number] | undefined
): ActionRow {
  // quick-uvm's own `test1` too: its file is generated like the others
  const kind = node && ["tbagent", "tbenv", "tbtest"].includes(node.kind) ? node.kind : null;
  const vip =
    kind === "tbagent" && config?.agents?.some((a) => a?.name === node?.label && a?.from_vip);
  return {
    id: "openConfiguration",
    label: kind === "tbtest" ? "Write configuration code in this test" : "Open the configuration",
    blocked: !config
      ? "set the DUT first"
      : !kind
        ? "select an agent, the Env or a test"
        : vip
          ? "this agent's configuration class is in its VIP's own folder"
          : kind === "tbenv" && config.kind === "vip"
            ? "a VIP is generated without an environment: select its agent"
            : null,
    onSelection: true,
    action: "openConfiguration",
    args: kind ? { id: node?.id, label: node?.label } : {},
  };
}

const flips = (id: string): Gesture[] => [
  { id: "flip-h", label: "Flip horizontal (H)", move: { do: "flip", id, axis: "h" } },
  { id: "flip-v", label: "Flip vertical (V)", move: { do: "flip", id, axis: "v" } },
];

function tbGestures(i: ActionInput): Gesture[] {
  const picked = (i.tbScene?.nodes ?? []).filter((n) => i.state.selection.has(n.id));
  if (picked.length > 1) {
    return [];
  }
  const n = picked[0];
  if (!n) {
    const flag = i.tbScene?.boundary.find((b) => i.state.selection.has(b.id));
    return flag ? flips(flag.id).slice(0, 1) : []; // one connection: nothing to reorder
  }
  const out: Gesture[] = [];
  if (n.drill) {
    out.push({ id: "open", label: "Open (double-click)", move: { do: "focus", drill: n.drill } });
  }
  if (canCollapse(n)) {
    out.push({
      id: "collapse",
      label: i.isCollapsed?.(n.id) ? "Expand (C)" : "Collapse to header (C)",
      move: { do: "collapse", id: n.id },
    });
  }
  return [...out, ...flips(n.id)];
}

function rtlGestures(i: ActionInput): Gesture[] {
  const { state } = i;
  if (state.mode !== "schematic" || !i.scene) {
    return [];
  }
  const out: Gesture[] = [];
  const net = selectedNet(i);
  if (net) {
    const { render, routed } = netDrawing(i, net);
    // through a pin the net is not what the line above names
    const which = state.selection.has(net.name) ? "" : `net ${net.name} `;
    out.push({
      id: "net-render",
      label: `Show ${which}as ${render === "wire" ? "label" : "wire"}`,
      move: { do: "netRender", net: net.name },
    });
    if (routed) {
      out.push({ id: "reset-route", label: "Reset route", move: { do: "resetRoute", net: net.name } });
    }
  }
  const picked = i.scene.nodes.filter((n) => state.selection.has(n.id));
  if (picked.length !== 1) {
    return out;
  }
  const n = picked[0];
  if (n.kind === "fold") {
    out.push({ id: "expand", label: "Expand group", move: { do: "fold", id: n.id } });
  } else if (n.instPath) {
    const path = n.instPath;
    if (state.model && hasSchematic(state.model, path)) {
      out.push({ id: "schematic", label: "Open schematic", move: { do: "navigate", path, mode: "schematic" } });
    }
    out.push(
      { id: "symbol", label: "Open symbol", move: { do: "navigate", path, mode: "symbol" } },
      { id: "source", label: "Go to source", move: { do: "source", path } }
    );
  }
  return [...out, ...flips(n.id)];
}

interface Pin {
  port: string;
  iface: boolean;
}

/** The net selected in a schematic: through its wire or its label (the id is the
 *  net's name), or through the ONE pin or flag selected on it. */
export function selectedNet(
  i: Pick<ActionInput, "state" | "netOfPin">
): NonNullable<State["model"]>["views"][string]["nets"][number] | undefined {
  const { state } = i;
  if (state.mode !== "schematic" || !state.model || !state.viewId) {
    return undefined;
  }
  const nets = state.model.views[state.viewId]?.nets ?? [];
  const direct = nets.find((n) => state.selection.has(n.name));
  if (direct || state.selection.size !== 1) {
    return direct;
  }
  const name = i.netOfPin([...state.selection][0]);
  return name ? nets.find((n) => n.name === name) : undefined;
}

/** The selected ports of the view's own module: the symbol's pins or the boundary
 *  flags, which have the same `<port>.x` ids. */
function ownPins(i: ActionInput): Pin[] {
  const byName = new Map(i.pins.map((p) => [p.name, p]));
  if (i.state.mode === "schematic") {
    for (const b of i.scene?.boundary ?? []) {
      byName.set(b.name, b);
    }
  }
  return [...i.state.selection].flatMap((id) => {
    // a bare name is a NET's id, also where the net is named like the port
    const p = id.startsWith("<port>.") ? byName.get(id.slice("<port>.".length)) : undefined;
    return p ? [{ port: p.name, iface: p.iface }] : [];
  });
}

/** The selected pins of ONE child block — the ports of that block's module, so the
 *  agent gesture is about the block's configuration (docs/03). Pins of two blocks,
 *  or of a fold (no single instance), are nobody's. */
function childPins(i: ActionInput): { viewId: string; pins: Pin[] } | null {
  const owners = new Set<string>();
  const pins: Pin[] = [];
  for (const id of i.state.selection) {
    for (const n of i.scene?.nodes ?? []) {
      const p = n.pins.find((sp) => sp.id === id);
      if (p) {
        owners.add(n.instPath ?? `fold:${n.id}`);
        if (n.kind === "instance" && n.instPath) {
          pins.push({ port: p.port, iface: p.iface });
        }
      }
    }
  }
  const [owner] = owners;
  return pins.length > 0 && owners.size === 1 && !owner.startsWith("fold:")
    ? { viewId: owner, pins }
    : null;
}

const plural = (n: number, one: string): string => `${n} ${one}${n === 1 ? "" : "s"}`;

/** WHICH object the side bar is about: the header of Properties and the line above
 *  the actions, from one place, so the two sections cannot name two things. */
export interface Subject {
  /** what it is: "Agent", "Module", "Testbench" */
  kind: string;
  name: string;
  /** what tells it apart, or what a group is made of ("active agent", the pins) */
  detail?: string;
  /** where it is: the level, the instance path, the configuration file */
  where?: string;
  /** the same in one line, for the actions */
  about: string;
  /** a bench or a module: what is on screen, with nothing in it selected */
  whole: boolean;
}

const TB_KIND: Partial<Record<TbScene["nodes"][number]["kind"], string>> = {
  tbdut: "DUT",
  tbagent: "Agent",
  tbsb: "Scoreboard",
  tbcov: "Coverage collector",
  tbvsqr: "Virtual sequencer",
  tbprobe: "Whitebox probes",
  tbsubenv: "Composed block",
  tbenv: "Environment",
  tbunit: "Agent component",
  tbseq: "Sequence",
  tbtest: "Test",
};
const FLAG_DIR = {
  in: "input, from the level above",
  out: "output, to the level above",
  inout: "bidirectional interface",
};

/**
 * The components of the testbench the side bar is about: the selected ones, or —
 * INSIDE the Env or an agent, with nothing selected — that Env or agent. A click on
 * it in the Verification Hierarchy opens its inside and selects nothing (there is no
 * box of it on that level), and the panel then described the testbench. `inside`
 * says it has no box here: nothing to flip or collapse.
 *
 * A selected TEST is one too (D37). It is a frame, not a block of the scene, and it
 * is found in the configuration: the side bar need not know which test is drawn.
 */
export function tbTargets(
  i: Pick<ActionInput, "state" | "tbScene">
): { nodes: TbScene["nodes"]; inside: boolean } {
  const { selection, config } = i.state;
  const nodes = (i.tbScene?.nodes ?? []).filter((n) => selection.has(n.id));
  const focus = i.tbScene?.breadcrumb.at(-1)?.focus ?? "";
  if (i.tbScene && focus === "") {
    for (const t of testsOf(config)) {
      if (selection.has(testId(t.name))) {
        nodes.push({
          id: testId(t.name), kind: "tbtest", label: t.name, stereotype: "«uvm_test»",
          compartments: [], ports: [], drill: null, tooltip: "", inferred: t.inferred,
        });
      }
    }
  }
  if (nodes.length || !config || i.tbScene?.boundary.some((b) => selection.has(b.id))) {
    return { nodes, inside: false };
  }
  if (focus === "env") {
    // its box on the level above; an Env with nothing in it has none
    const env = buildTbScene(config, "", null)?.nodes.filter((n) => n.kind === "tbenv") ?? [];
    return { nodes: env, inside: env.length > 0 };
  }
  if (!focus.startsWith("agent:")) {
    return { nodes, inside: false };
  }
  const name = focus.slice("agent:".length);
  const agent = config.agents?.find((a) => a?.name === name);
  if (!agent) {
    return { nodes, inside: false };
  }
  const stereotype = agent.active === false ? "«passive agent»" : "«active agent»";
  return {
    nodes: [{ id: focus, kind: "tbagent", label: name, stereotype, compartments: [], ports: [], drill: null, tooltip: "" }],
    inside: true,
  };
}

/** what the test starts, in one line */
function testLine({ config, children }: ActionInput["state"], name: string): string | undefined {
  const t = config && testsOf(config).find((x) => x.name === name);
  return (t && testStartLine(testStart(config, t.test, children))) || undefined;
}

function tbSubject(i: ActionInput & { state: { configPath?: string | null } }): Subject {
  const { config, selection, configPath } = i.state;
  const { nodes, inside } = tbTargets(i);
  // the Env or an agent seen from inside is still a component of the level above
  const level = i.tbScene?.breadcrumb.slice(0, inside ? -1 : undefined).map((c) => c.label).join(" › ");
  if (nodes.length > 1) {
    const name = plural(nodes.length, "component");
    return {
      kind: "Selection", name, detail: nodes.map((n) => n.label).join(", "), where: level,
      about: name, whole: false,
    };
  }
  if (nodes.length) {
    const n = nodes[0];
    const kind = TB_KIND[n.kind] ?? "Component";
    // the stereotype where it says more than the kind ("active agent")
    const more =
      n.kind === "tbagent"
        ? n.stereotype?.replace(/[«»]/g, "")
        : n.kind === "tbtest"
          ? testLine(i.state, n.label)
          : undefined;
    const same = n.label.toLowerCase() === kind.toLowerCase();
    return {
      kind, name: n.label,
      detail: !n.inferred ? more : n.kind === "tbtest" ? "quick-uvm's default test" : "inferred — not in the configuration",
      where: level, about: same ? n.label : `${kind === "DUT" ? kind : kind.toLowerCase()} ${n.label}`,
      whole: false,
    };
  }
  const flag = i.tbScene?.boundary.find((b) => selection.has(b.id));
  if (flag) {
    return {
      kind: flag.iface ? "Interface" : "Boundary port", name: flag.label,
      detail: FLAG_DIR[flag.dir ?? "in"], where: level, about: flag.label, whole: false,
    };
  }
  const bench = config?.project?.name;
  return {
    kind: "Testbench", name: config ? (bench ?? "unnamed") : "not configured yet",
    where: configPath ?? undefined, whole: true,
    about: !config
      ? "click a module in Design Hierarchy to start"
      : bench ? `testbench ${bench}` : "testbench",
  };
}

function rtlSubject(i: ActionInput): Subject {
  const { state } = i;
  const instance = (path: string | undefined) =>
    state.model?.instances.find((x) => x.path === path);
  const module = instance(state.viewId)?.module;
  const inView = state.viewId ? `in ${state.viewId}` : undefined;
  const schematic = state.mode === "schematic" ? i.scene : null;
  const own = ownPins(i);
  const child = own.length === 0 && schematic ? childPins(i) : null;
  const pins = own.length ? own : (child?.pins ?? []);
  if (pins.length) {
    const path = own.length ? state.viewId : child?.viewId;
    const owner = instance(path)?.module ?? "?";
    const names = pins.map((p) => p.port).join(", ");
    return {
      kind: pins.length === 1 ? (pins[0].iface ? "Interface pin" : "Pin") : "Pins",
      name: pins.length === 1 ? names : plural(pins.length, "pin"),
      detail: pins.length === 1 ? undefined : names,
      where: `of ${owner}${path && path !== owner ? ` (${path})` : ""}`,
      about: `${plural(pins.length, "pin")} of ${owner}`, whole: false,
    };
  }
  const nodes = (schematic?.nodes ?? []).filter((n) => state.selection.has(n.id));
  if (nodes.length > 1) {
    const name = plural(nodes.length, "block");
    return {
      kind: "Selection", name, detail: nodes.map((n) => n.name).join(", "), where: inView,
      about: name, whole: false,
    };
  }
  if (nodes.length) {
    const n = nodes[0];
    return {
      kind: n.kind === "iface" ? "Interface instance" : n.kind === "fold" ? "Instance group" : "Instance",
      name: n.name, detail: n.sub, where: inView, about: `block ${n.name}`, whole: false,
    };
  }
  const net = selectedNet(i);
  if (net) {
    return { kind: "Net", name: net.name, where: inView, about: `net ${net.name}`, whole: false };
  }
  return module
    ? {
        kind: "Module", name: module,
        detail: state.overlay?.dut === module ? "the DUT of the testbench" : undefined,
        where: state.viewId !== module ? state.viewId : undefined,
        about: `module ${module}`, whole: true,
      }
    : { kind: "Design", name: "no module open", about: "", whole: true };
}

export function subjectOf(
  i: ActionInput & { state: { configPath?: string | null } }
): Subject {
  return i.state.mode === "tb" ? tbSubject(i) : rtlSubject(i);
}

function rtlActions(i: ActionInput): { rows: ActionRow[]; primary: string | null } {
  const { state } = i;
  const schematic = state.mode === "schematic" ? i.scene : null;
  const instance = (path: string | undefined) =>
    state.model?.instances.find((x) => x.path === path);
  const module = instance(state.viewId)?.module;
  const dut = state.overlay?.dut ?? null;
  const matches = Boolean(dut && dut === module);

  const own = ownPins(i);
  const child = own.length === 0 && schematic ? childPins(i) : null;
  const pins = own.length ? own : (child?.pins ?? []);
  const wires = pins.filter((p) => !p.iface);
  const iface = pins.length === 1 && pins[0].iface ? pins[0] : undefined;
  const agentView = own.length ? state.viewId : child?.viewId;
  const portIds = (list: Pin[]) => list.map((p) => `<port>.${p.port}`);

  const blocks = (schematic?.nodes ?? []).filter(
    (n) => state.selection.has(n.id) && n.kind !== "iface"
  );
  const net = selectedNet(i);
  const target = rtlActionTarget(state.viewId, state.mode, schematic?.nodes, state.selection);
  const targetOk = Boolean(target && instance(target));
  const roles: Record<string, string | undefined> = matches ? (state.overlay?.roles ?? {}) : {};
  const waived = own.length > 0 && own.every((p) => roles[p.port] === "ignored");
  const noProbe = compositionForbids(state.config, "probe");
  // what the host refuses first on this bench (`compositionRefusal`), said before the
  // click. Not on another module: there the host offers a configuration of its own
  const uncomposable =
    matches && state.config && !(Array.isArray(state.config.subenvs) && state.config.subenvs.length)
      ? compositionBlockers(state.config)
      : [];
  const isTop = Boolean(state.viewId && state.model?.tops.includes(state.viewId));

  const row = (
    id: ActionKind,
    label: string,
    blocked: string | null | undefined | false,
    onSelection: boolean,
    args: Record<string, unknown>
  ): ActionRow => ({ id, label, blocked: blocked || null, onSelection, action: id, args });
  const noModule = "open a module of the design first";

  const rows: ActionRow[] = [
    row(
      "createAgentFromPins",
      `Agent from selection${wires.length ? ` (${wires.length})` : ""}`,
      wires.length === 0 &&
        (iface
          ? "the selected pin is an interface: use Agent from interface"
          : "select the pins in the diagram (Ctrl+click adds one)"),
      true,
      { viewId: agentView, pins: portIds(pins) }
    ),
    row(
      "createAgentFromIface",
      "Agent from interface",
      !iface && "select one interface pin in the diagram",
      true,
      { viewId: agentView, port: iface?.port }
    ),
    row(
      "createSubenv",
      `Create subenv${blocks.length ? ` (${blocks.length})` : ""}`,
      blocks.length === 0
        ? "select one or more blocks in a schematic"
        : uncomposable.length > 0 &&
            `remove first what a composition's top cannot have: ${uncomposable.join("; ")}`,
      true,
      { nodes: blocks.map((n) => n.id) }
    ),
    waived
      ? row("unignorePort", "Un-ignore selection", null, true, { pins: portIds(own) })
      : row(
          "ignorePort",
          "Ignore selection",
          state.config?.kind === "vip"
            ? "a VIP connects no DUT: waive the port in the consuming bench"
            : !matches
              ? dut
                ? `open the DUT's own view (${dut})`
                : "set the DUT first"
              : own.length === 0 && "select the DUT's pins that are not verified on purpose",
          true,
          { pins: portIds(own) }
        ),
    row(
      "createProbe",
      "Create probe",
      noProbe ??
        (!dut
          ? "set the DUT first — a probe path is relative to the DUT instance"
          : !net && "select a net in a schematic"),
      true,
      { net: net?.name }
    ),
    row("setDut", "Set as DUT", !targetOk && noModule, blocks.length > 0, { viewId: target }),
    row("newTestbench", "New testbench…", !targetOk && noModule, blocks.length > 0, { viewId: target }),
    row(
      "wireConnections",
      "Wire connections from design",
      !state.config?.subenvs?.length
        ? "compose the blocks first (Create subenv)"
        : !matches && "open the schematic of the subsystem DUT — connections are derived for the composed blocks",
      false,
      {}
    ),
    row(
      "composeIntoParent",
      "Compose into parent bench",
      !(state.model && state.viewId)
        ? noModule
        : isTop && "open a non-top block — it gets composed into its immediate parent bench",
      false,
      {}
    ),
  ];

  // the obvious next step: what was just selected, else the DUT while there is none
  const next = rows.find(
    (r) =>
      !r.blocked &&
      ["createAgentFromPins", "createAgentFromIface", "createSubenv"].includes(r.id)
  );
  return { rows, primary: next?.id ?? (!dut && targetOk ? "setDut" : null) };
}

function tbActions(i: ActionInput): { rows: ActionRow[]; primary: string | null } {
  const { config } = i.state;
  const { nodes } = tbTargets(i);
  const one = nodes.length === 1 ? nodes[0] : undefined;
  // the selected agent preloads the source of the add gestures (docs/05)
  const agent = one?.kind === "tbagent" ? one.label : undefined;
  const agents = Array.isArray(config?.agents) ? config.agents : [];
  // no configuration: nothing to add to yet, whatever the row
  const noBench = config ? null : "set the DUT first";
  const noAgent = noBench ?? (agents.length === 0 && "create an agent first, from pins of the DUT");
  const noActive = !agents.some((a) => a?.active !== false) && "needs an agent that drives (an active one)";
  const rows: ActionRow[] = [
    {
      id: "addCoverage",
      label: agent ? `Add coverage for ${agent}` : "Add coverage collector",
      blocked: compositionForbids(config, "coverage") ?? (noAgent || null),
      onSelection: Boolean(agent),
      action: "addCoverage",
      args: agent ? { agent } : {},
    },
    {
      id: "addScoreboard",
      label: agent ? `Add scoreboard from ${agent}` : "Add scoreboard",
      blocked: vipForbids(config, "analysis.scoreboards") ?? (noAgent || null),
      onSelection: Boolean(agent),
      action: "addScoreboard",
      args: agent ? { source: agent } : {},
    },
    configurationRow(config, one),
    {
      id: "addVirtualSequence",
      label: "Add virtual sequence",
      blocked:
        vseqForbids(config) ??
        vipForbids(config, "virtual_sequences") ??
        (noAgent || noActive || null),
      onSelection: false,
      action: "addVirtualSequence",
      args: {},
    },
    {
      // docs/07 P5 — an agent BY REFERENCE from a generated VIP
      id: "addVipAgent",
      label: "Add VIP agent (by reference)…",
      blocked: noBench,
      onSelection: false,
      action: "addVipAgent",
      args: {},
    },
  ];
  return { rows, primary: null };
}

export function actionList(i: ActionInput): ActionList {
  const tb = i.state.mode === "tb";
  const { rows, primary } = tb ? tbActions(i) : rtlActions(i);
  const picked = tb ? tbTargets(i).nodes : [];
  const gone = picked.length === 1 ? deleteTarget(i.state.config, picked[0]) : null;
  const free = rows.filter((r) => !r.blocked);
  return {
    about: subjectOf(i).about,
    available: [...free.filter((r) => r.onSelection), ...free.filter((r) => !r.onSelection)],
    unavailable: rows.filter((r) => r.blocked),
    gestures: tb ? tbGestures(i) : rtlGestures(i),
    remove: gone && {
      id: "deleteComponent",
      label: gone.label,
      blocked: null,
      onSelection: true,
      action: "deleteComponent",
      args: deleteArgs(gone),
    },
    openTb:
      // the diagram's own condition for its "Testbench" button (`tbAvailable`)
      !tb && (i.state.config?.dut?.name || i.state.config?.agents?.length || i.state.config?.subenvs?.length)
        ? { id: "open-tb", label: "Open verification view", move: { do: "openTb" } }
        : null,
    primary,
    generate: {
      id: "generate",
      label: "Generate testbench",
      blocked: i.state.overlay?.dut ? null : "set the DUT first",
      onSelection: false,
      action: "generate",
      args: {},
    },
  };
}
