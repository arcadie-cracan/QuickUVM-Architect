// The "Actions" view's model: what can be done NOW with what is selected, and —
// for the rest — why not. Pure (no DOM, no `vscode`): the side bar's Actions view
// draws it and the action palette (docs/08 R17) lists it, so the two cannot offer
// different things. `npm run test:actionlist`.
//
// Properties says what the selection IS; this says what can be done with it. An
// action that belongs to one row or one entry (⟲, "Add sequence…", "Delete agent…")
// stays in Properties, next to the thing it changes.

import type { ActionKind } from "../protocol";
import { rtlActionTarget } from "../inspector";
import { compositionForbids, vipForbids, vseqForbids } from "../quickuvm";
import type { SchematicScene } from "./scene";
import type { State } from "./state";
import type { TbScene } from "./tbscene";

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

export interface ActionList {
  /** what the actions are about: "5 pins of soc_top", "module soc_top", "agent cmd" */
  about: string;
  available: ActionRow[];
  unavailable: ActionRow[];
  /** the one row drawn as the main button, if there is an obvious next step */
  primary: string | null;
  /** the whole bench's, whatever is selected: it keeps its own place */
  generate: ActionRow;
}

export interface ActionInput {
  state: Pick<
    State,
    "mode" | "viewId" | "selection" | "model" | "overlay" | "config"
  >;
  tbScene: TbScene | null | undefined;
  scene: SchematicScene | null | undefined;
  /** the symbol's pins (empty in a schematic: the boundary flags are the scene's) */
  pins: { name: string; iface: boolean }[];
  netOfPin(id: string): string | null;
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
};
const FLAG_DIR = {
  in: "input, from the level above",
  out: "output, to the level above",
  inout: "bidirectional interface",
};

function tbSubject(i: ActionInput & { state: { configPath?: string | null } }): Subject {
  const { config, selection, configPath } = i.state;
  const level = i.tbScene?.breadcrumb.map((c) => c.label).join(" › ");
  const nodes = (i.tbScene?.nodes ?? []).filter((n) => selection.has(n.id));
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
    const more = n.kind === "tbagent" ? n.stereotype?.replace(/[«»]/g, "") : undefined;
    const same = n.label.toLowerCase() === kind.toLowerCase();
    return {
      kind, name: n.label, detail: n.inferred ? "inferred — not in the configuration" : more,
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
      blocks.length === 0 && "select one or more blocks in a schematic",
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
  const { config, selection } = i.state;
  const nodes = (i.tbScene?.nodes ?? []).filter((n) => selection.has(n.id));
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
  const { rows, primary } = i.state.mode === "tb" ? tbActions(i) : rtlActions(i);
  const free = rows.filter((r) => !r.blocked);
  return {
    about: subjectOf(i).about,
    available: [...free.filter((r) => r.onSelection), ...free.filter((r) => !r.onSelection)],
    unavailable: rows.filter((r) => r.blocked),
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
