// Which inspector rows are worth showing (docs/07 UX: "simple by default, powerful
// when needed"). PURE (no DOM, no `vscode`), testable in Node
// (scripts/test-inspector.mjs) — the DOM half in webview/main.ts only renders what
// these decide.
//
// Two distinct rules, deliberately not one:
//
//   RELEVANCE — a field whose enabling control sits right next to it is HIDDEN until
//   that control makes it meaningful. Nothing is lost: the enabling control is itself
//   the discovery point (pick `mode: responder` and the responder rows appear). This
//   is what QuickUVM's validators already encode as walls, so a hidden row is one the
//   generator would have rejected anyway.
//
//   RARITY — a field that is always valid but seldom touched goes under `advanced`.
//   It stays one disclosure away, never disabled and never removed, because there is
//   no other control that would reveal it.
//
// A field that is neither irrelevant nor rare is `basic`. Anything blocked by a
// choice made ELSEWHERE (a different section) keeps a visible hint instead — the user
// cannot discover the fix from here.
//
//   PROVENANCE (docs/08 R16) — a third rule, orthogonal to the two above: where a
//   row's VALUE comes from. A key the component's YAML mapping declares is shown
//   FIRST, whatever relevance or rarity say (it is in the file, and a key the
//   generator would refuse is a problem to see, not to hide), in bold when its
//   value differs from the generator's default, with a reset that deletes the key;
//   the relevant rows the YAML does not declare come next ("Common") with the
//   default as a dimmed placeholder, never written; the rare ones last (the panel
//   offers them in "+ add property…", docs/09).
//   Android's Declared / Common / All attributes, Qt's bold-and-reset.

import {
  ENGLISH,
  knobRange,
  knobUses,
  knobValue,
  knobView,
  rangeIn,
  shown,
  type Blocks,
  type KnobContainer,
  type KnobField,
  type KnobForm,
  type Texts,
} from "./knobs";
import type { ModuleDef } from "./model";
import { agentBlock, isComposition, widthDisputed } from "./quickuvm";
import { agentBlockProblem, agentBlockWhy, blockRead, vipOnResetlessBlock } from "./refusals";
import type { QuvmAgent, QuvmConfig, QuvmPort, QuvmScoreboard, QuvmSequence } from "./quickuvm";

/**
 * The pin identities the inspector reasons about: a name and whether it is an
 * INTERFACE port (the two gestures differ — "Agent from selection" takes signal
 * pins, "Agent from interface" takes a single interface pin).
 *
 * The diagram's own `buildPins` produces far more (label, side, bus, measured
 * width) because it also lays the symbol out; the inspector never asks for any of
 * it, and it is looked up through a by-name map, so ORDER is not part of the
 * contract. Extracted so the sidebar can build the same list without the diagram's
 * DOM text measurement.
 */
export function pinIdentities(def: ModuleDef): { name: string; iface: boolean }[] {
  return [
    ...def.ports.map((p) => ({ name: p.name, iface: false })),
    ...def.iface_ports.map((p) => ({ name: p.name, iface: true })),
  ];
}

export interface Rows {
  /** shown immediately */
  basic: string[];
  /** shown under the "Advanced" disclosure */
  advanced: string[];
}

/**
 * The agent property rows. `mode` is the discovery point for every responder knob,
 * so an initiator shows none of them; `respond` is in turn the discovery point for
 * the pipelined/hybrid ones. Each hidden row corresponds to an explicit QuickUVM
 * "only valid with …" error, so hiding it removes a row the generator would refuse.
 * `block` is asked on a composition only, and is the one row a VIP's agent has: its
 * reference takes `name`, `from_vip` and that.
 */
export function agentRows(agent: QuvmAgent, config?: QuvmConfig | null): Rows {
  const top = isComposition(config) ? ["block"] : [];
  if (agent.from_vip) {
    return { basic: top, advanced: [] };
  }
  const basic = ["active", "mode", ...top];
  // `emit_when` gates what the MONITOR publishes (A2): with it, idle and
  // pipeline-fill cycles never reach the scoreboard. Always valid, seldom needed —
  // a stream that carries a transaction every cycle wants nothing here — so by the
  // RARITY rule it is advanced, not hidden: no other control would reveal it.
  const advanced = ["seq_item_style", "emit_when", "replicas"];
  if (agent.mode === "responder") {
    const respond = agent.respond ?? "on_request";
    basic.push("respond", "request_valid");
    // the READY half exists only for the shapes whose monitor publishes the request
    if (respond === "on_request" || respond === "pipelined") {
      basic.push("request_ready");
    }
    if (respond === "pipelined") {
      basic.push("reorder_by"); // required by pipelined
      advanced.push("reorder_policy");
    }
    // a hybrid's liveness is the on_request request-FIFO drain
    if (respond === "on_request") {
      advanced.push("proactive");
    }
  }
  return { basic, advanced };
}

/** the "Runs on" row of a composition's own agent */
export interface BlockChoices {
  /** what the YAML says ("" = the top's clock and reset) */
  value: string;
  options: (readonly [value: string, label: string])[];
  /** the blocks that cannot be chosen, with the reason */
  blocked: Record<string, string>;
  /** under the row: each reason once, with the blocks it is about, and what cannot be
   *  told from here */
  notes: string[];
}

/**
 * The blocks an agent of a composition's top can run on (`block:`): the top's clock
 * first, then every composed block, the ones quick-uvm refuses with the reason
 * (`agentBlockProblem`). A value no block has stays in the list, or the control would
 * show another one than the file. `blocks`: their configurations, where they were read.
 */
export function blockChoices(
  config: QuvmConfig | null | undefined,
  agent: QuvmAgent,
  blocks: Record<string, QuvmConfig | null | undefined> | null | undefined
): BlockChoices {
  const subenvs: unknown = config?.subenvs;
  const names = [
    ...new Set(
      (Array.isArray(subenvs) ? subenvs : [])
        .map((s) => (s as { name?: unknown } | null)?.name)
        .filter((n): n is string => typeof n === "string" && n !== "")
    ),
  ];
  const value = agentBlock(agent) ?? "";
  const blocked: Record<string, string> = {};
  const reasons = new Map<string, string[]>();
  const because = (why: string, name: string): void => void reasons.set(why, [...(reasons.get(why) ?? []), name]);
  for (const n of value && !names.includes(value) ? [...names, value] : names) {
    const p = agentBlockProblem(config, agent, n, blocks);
    if (p) {
      blocked[n] = agentBlockWhy(p);
      because(blocked[n], n);
    } else if (!blockRead(blocks?.[n])) {
      because("its configuration was not read, so quick-uvm may still refuse it", n);
    } else if (vipOnResetlessBlock(agent, n, blocks)) {
      because("it has no reset, so a VIP whose interface takes one cannot run on it", n);
    }
  }
  return {
    value,
    options: [
      ["", "the top's clock"],
      ...names.map((n) => [n, `block ${n}`] as const),
      ...(value && !names.includes(value) ? [[value, `${value} (no such block)`] as const] : []),
    ],
    blocked,
    notes: [...reasons].map(([why, of]) => `${of.join(", ")}: ${why}`),
  };
}

/**
 * The scoreboard property rows. `monitor` decides the stream count, which is the
 * discovery point: `match`/`match_key` need two streams, `window` needs one (a
 * two-stream scoreboard is strictly 1:1 and cannot fold N samples into one verdict).
 * `window.length` appears only once a boundary is chosen — a window with no boundary
 * is not a window.
 */
export function scoreboardRows(sb: QuvmScoreboard): Rows {
  const basic = ["source", "monitor"];
  const advanced: string[] = ["reference_model.language"];
  if (sb.monitor) {
    advanced.unshift("max_latency"); // quick-uvm refuses it on one stream
    basic.push("match");
    if (sb.match === "out_of_order") {
      basic.push("match_key"); // required by out_of_order
    }
  } else {
    advanced.push("window.boundary");
    if (sb.window?.boundary) {
      advanced.push("window.length");
    }
  }
  return { basic, advanced };
}

/**
 * The rows of one agent port. `open_drain` is offered only on a 1-bit INOUT (per-bit
 * open drain on a vector needs a generate loop), and `pullup` only once open drain is
 * on — QuickUVM makes the pullup mandatory there, so it is not a free choice and the
 * renderer shows it as a fixed statement rather than a control.
 */
export function portRows(kind: "in" | "out" | "inout", port: QuvmPort): Rows {
  const basic = ["width"];
  // an output is sampled, never random: no constraint (a declared one is shown)
  const advanced = kind === "out" ? ["randomize"] : ["randomize", "constraint"];
  const rich = port as { packed_dims?: unknown; struct?: unknown };
  // enum is exclusive with the hand-written specifiers; offering it there would only
  // produce a refusal, so it becomes a hint instead. An inout has none: the line can
  // read z or x (quick-uvm 1.9.0 refuses it; a declared one is still shown)
  if (rich.packed_dims || rich.struct) {
    advanced.push("type_specifier_hint");
  } else if (kind !== "inout") {
    advanced.push("enum");
  }
  if (kind === "inout" && (port.width ?? 1) === 1) {
    basic.push("open_drain");
    if ((port as { open_drain?: boolean }).open_drain) {
      basic.push("pullup");
    }
  }
  return { basic, advanced };
}

// ---------------------------------------------------------------- docs/08 R16

/** what the editor knows about a component kind's fields */
export interface FieldSpec {
  /** every row id the editor can render (the relevance rules pick from these) */
  rows: readonly string[];
  /** the generator's default by row id (schema reference §1.5 / §1.6); a row
   *  absent here has no default — "none" */
  defaults: Readonly<Record<string, unknown>>;
  /** keys the generator requires: declared always, never reset */
  required: readonly string[];
  /** keys ANOTHER key makes required (`request_valid` under `mode: responder`):
   *  while the predicate holds, declared but never reset — deleting it alone
   *  leaves a config the generator refuses, and no validation finding says so */
  requiredWhen?: Readonly<Record<string, (mapping: Record<string, unknown>) => boolean>>;
  /** what a reset ALSO removes (the mutation's cascade), for the ⟲ tooltip */
  resetNotes?: Readonly<Record<string, string>>;
  /** top-level keys the panel shows elsewhere (the title, the ports): never "other" */
  elsewhere: readonly string[];
}

export interface FieldInfo {
  id: string;
  /** the key is present in the YAML mapping */
  declared: boolean;
  /** the generator requires it (always, or while another key's value holds) */
  required: boolean;
  /** what the reset also removes, when the mutation cascades */
  resetNote?: string;
  /** declared, not required, and different from the generator's default: bold */
  modified: boolean;
  /** declared and not required: the reset (= delete the key) is offered */
  resettable: boolean;
  /** the generator's default as text, for the dimmed placeholder (undefined = none) */
  placeholder: string | undefined;
}

/** a declared key the editor has no row for: shown read-only, value summarised */
export interface OtherField {
  key: string;
  summary: string;
  required: boolean;
  /** differs from the schema default (unknown default = any value differs) */
  modified: boolean;
}

export interface FieldGroups {
  /** the declared rows, the editor's order first, the ones relevance hides last */
  declared: FieldInfo[];
  /** the relevant (`basic`) rows the YAML does not declare */
  common: FieldInfo[];
  /** the rare (`advanced`) rows the YAML does not declare */
  all: FieldInfo[];
  other: OtherField[];
}

export const AGENT_SPEC: FieldSpec = {
  rows: [
    "active", "mode", "seq_item_style", "respond", "request_valid", "request_ready",
    "reorder_by", "reorder_policy", "proactive", "emit_when", "replicas", "block", "clock", "reset",
  ],
  defaults: {
    active: true,
    mode: "initiator",
    seq_item_style: "manual",
    respond: "on_request",
    reorder_policy: "priority",
    proactive: false,
    replicas: 1,
    // the keys without a row (read-only), so their rows know the default too
    assertions: false,
    idle: {},
    sequences: [],
    fields: [],
    constraints: [],
    parameters: [],
    instances: [],
  },
  required: ["interface", "sequence_item"],
  requiredWhen: {
    request_valid: (m) => m.mode === "responder",
    reorder_by: (m) => m.respond === "pipelined",
  },
  resetNotes: {
    mode: "back to initiator, the responder-only keys go too (respond, request_valid, request_ready, reorder_by, reorder_policy, proactive, idle)",
    respond: "back to on_request, reorder_by and reorder_policy go too",
  },
  // `sequences` (decision D28) and `knobs` have their own lists in the panel
  elsewhere: ["name", "ports", "sequences", "knobs"],
};

export const SCOREBOARD_SPEC: FieldSpec = {
  rows: [
    "source", "monitor", "match", "match_key", "max_latency",
    "window.boundary", "window.length", "reference_model.language",
  ],
  defaults: { match: "in_order", "reference_model.language": "sv" },
  required: ["source"],
  requiredWhen: {
    match_key: (m) => m.match === "out_of_order",
    // a window without a length is invalid: the length is edited, never reset
    "window.length": (m) => valueAt(m, "window.boundary") !== undefined,
  },
  resetNotes: {
    monitor: "single-stream again: match, match_key and max_latency go too",
    match: "back to in_order, match_key goes too",
    "window.boundary": "removes the whole window (boundary and length)",
    "reference_model.language": "removes the reference_model mapping",
  },
  elsewhere: ["name"],
};

export const PORT_SPEC: FieldSpec = {
  rows: ["width", "randomize", "constraint", "enum", "open_drain", "pullup"],
  defaults: { width: 1, randomize: true, rand_mode: true, open_drain: false },
  // the pullup is mandatory once open drain is on (a statement, not a choice): no
  // reset there — written on another port it is a key like any other
  required: [],
  // a width next to a built-in `type:` of several bits is said, not reset: without it the
  // generators do not agree on it (`portWidth`)
  requiredWhen: { pullup: (m) => m.open_drain === true, width: (m) => widthDisputed(m.type) },
  resetNotes: { open_drain: "the pullup goes too" },
  elsewhere: ["name"],
};

/** the value at a dotted row id (`window.boundary`), undefined when absent */
function valueAt(mapping: Record<string, unknown>, id: string): unknown {
  let v: unknown = mapping;
  for (const part of id.split(".")) {
    if (v === null || typeof v !== "object") {
      return undefined;
    }
    v = (v as Record<string, unknown>)[part];
  }
  return v === null ? undefined : v;
}

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** a short rendering of a value the editor has no control for */
export function summarizeValue(v: unknown): string {
  if (Array.isArray(v)) {
    return `${v.length} item${v.length === 1 ? "" : "s"}`;
  }
  if (v !== null && typeof v === "object") {
    const keys = Object.keys(v as object);
    return keys.length ? `{${keys.join(", ")}}` : "{}";
  }
  return String(v);
}

/**
 * The three groups of a component's property rows (the PROVENANCE rule). `rows`
 * are the relevance/rarity verdicts for this component, `mapping` its parsed YAML
 * entry, `spec` the editor's knowledge of the kind. A declared key is ALWAYS in
 * `declared` — the ones relevance hid come after the visible ones; the `other`
 * list holds the declared keys the editor has no row for (lists, nested models),
 * so the panel still shows everything the file says.
 */
export function fieldGroups(
  rows: Rows,
  mapping: Record<string, unknown>,
  spec: FieldSpec
): FieldGroups {
  const isRequired = (id: string): boolean =>
    spec.required.includes(id) || Boolean(spec.requiredWhen?.[id]?.(mapping));
  const info = (id: string): FieldInfo => {
    const v = valueAt(mapping, id);
    const declared = v !== undefined;
    const def = spec.defaults[id];
    const required = isRequired(id);
    return {
      id,
      declared,
      required,
      resetNote: spec.resetNotes?.[id],
      modified: declared && !required && !sameValue(v, def),
      resettable: declared && !required,
      placeholder: def === undefined ? undefined : String(def),
    };
  };
  const visible = [...rows.basic, ...rows.advanced];
  const hidden = spec.rows.filter((r) => !visible.includes(r));
  const declared: FieldInfo[] = [];
  for (const id of [...visible, ...hidden]) {
    const f = info(id);
    if (f.declared && !declared.some((d) => d.id === id)) {
      declared.push(f);
    }
  }
  const common = rows.basic.map(info).filter((f) => !f.declared);
  const all = rows.advanced.map(info).filter((f) => !f.declared);
  const covered = (key: string): boolean =>
    spec.elsewhere.includes(key) || spec.rows.some((r) => r === key || r.startsWith(`${key}.`));
  const other: OtherField[] = [];
  for (const [key, v] of Object.entries(mapping)) {
    if (v !== undefined && v !== null && !covered(key)) {
      const required = isRequired(key);
      other.push({
        key,
        summary: summarizeValue(v),
        required,
        modified: !required && !(key in spec.defaults && sameValue(v, spec.defaults[key])),
      });
    }
  }
  return { declared, common, all, other };
}

// ---------------------------------------------------------------- docs/08 R9

/**
 * The fields a MULTI-SELECTION can edit in one step, per component kind (Qt's
 * property editor: the properties common to the selected objects, a change
 * applied to all of them). Deliberately few: a field belongs here only if a
 * value makes sense on every component at once and needs nothing per component.
 * `mode: responder` needs a `request_valid` port of that agent, `match:
 * out_of_order` a `match_key` of that scoreboard — set in bulk they would leave
 * configurations the generator refuses and no validation finding reports, so
 * they stay single-component edits.
 */
export const MULTI_FIELDS = {
  agent: ["active", "seq_item_style"],
  scoreboard: ["max_latency"],
} as const;

export type MultiKind = keyof typeof MULTI_FIELDS;

export interface MultiField {
  id: string;
  /** the value every selected component has, as the control reads it ("true",
   *  "manual", "3"; "" = unset, no default) — or null when they differ: "mixed" */
  value: string | null;
}

/** the components of one kind in a multi-selection and what they share */
export interface MultiGroup {
  kind: MultiKind;
  /** the YAML names the edit applies to, in the selection's order */
  names: string[];
  fields: MultiField[];
}

/** what the inspector knows about a selected TB node */
export interface SelectedNode {
  id: string;
  kind: string;
  label: string;
  inferred?: boolean;
}

/**
 * The groups a multi-selection can be edited through: the selected agents, the
 * selected scoreboards — each only when at least TWO of that kind are editable
 * (one is the single editor's job). Left out, exactly as the single editor
 * leaves them without an edit: a ghost (no YAML entry), a VIP reference (it
 * takes `{name, from_vip}` only), an unnamed or duplicate-named scoreboard (the
 * by-name mutation would hit the first of that name).
 *
 * A field is offered only when EVERY component of the group has it as a row;
 * its value is the EFFECTIVE one (the generator's default when the key is
 * absent), so "declared default" and "undeclared" agree instead of reading as
 * mixed.
 */
export function multiGroups(
  cfg: QuvmConfig | null | undefined,
  selected: readonly SelectedNode[]
): MultiGroup[] {
  if (!cfg) {
    return [];
  }
  const text = (v: unknown): string => (v === undefined || v === null ? "" : String(v));
  const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
  const shared = (values: string[]): string | null =>
    values.every((v) => v === values[0]) ? values[0] : null;
  const group = (
    kind: MultiKind,
    members: Record<string, unknown>[],
    rowsOf: (m: Record<string, unknown>) => Rows,
    spec: FieldSpec
  ): MultiGroup | null => {
    if (members.length < 2) {
      return null;
    }
    const fields: MultiField[] = [];
    for (const id of MULTI_FIELDS[kind]) {
      const everywhere = members.every((m) => {
        const r = rowsOf(m);
        return r.basic.includes(id) || r.advanced.includes(id);
      });
      if (everywhere) {
        fields.push({
          id,
          value: shared(members.map((m) => text(valueAt(m, id) ?? spec.defaults[id]))),
        });
      }
    }
    return { kind, names: members.map((m) => String(m.name)), fields };
  };

  const agents: Record<string, unknown>[] = [];
  const sbs: Record<string, unknown>[] = [];
  const seen = new Set<string>();
  for (const n of selected) {
    if (n.inferred || seen.has(n.id)) {
      continue;
    }
    seen.add(n.id);
    if (n.kind === "tbagent") {
      // a hand-edited config can hold a null entry (a bare `-`) or a non-list
      const a = list<QuvmAgent>(cfg.agents).find((x) => x?.name === n.label);
      if (a?.name && !a.from_vip && !agents.includes(a as Record<string, unknown>)) {
        agents.push(a as unknown as Record<string, unknown>);
      }
    } else if (n.kind === "tbsb" && n.id.startsWith("sb:") && !n.id.includes("#")) {
      const named = list<QuvmScoreboard>(cfg.analysis?.scoreboards).filter(
        (x) => x?.name === n.label
      );
      if (named.length === 1 && named[0].name) {
        sbs.push(named[0] as unknown as Record<string, unknown>);
      }
    }
  }
  const out: MultiGroup[] = [];
  const ag = group("agent", agents, (m) => agentRows(m as QuvmAgent), AGENT_SPEC);
  if (ag) {
    out.push(ag);
  }
  const sg = group(
    "scoreboard",
    sbs,
    (m) => scoreboardRows(m as QuvmScoreboard),
    SCOREBOARD_SPEC
  );
  if (sg) {
    out.push(sg);
  }
  return out;
}

/**
 * Is the inspector in BENCH scope? The bench-level sections (RAL, regression, tests,
 * clocks, resets, identity) belong to the bench, not to a component, so they render
 * only when no component is selected and the inside of none is shown (`tbTargets`) —
 * which is exactly what selecting the
 * verification tree's root node produces (its `selectId` is null, so it reveals the
 * top level and selects nothing).
 */
export function isBenchScope(selectedNodeKind: string | undefined): boolean {
  return selectedNodeKind === undefined;
}

/**
 * The instance a design-view action about ONE module acts on ("Set as DUT",
 * "New testbench…"): the single instance block selected in a schematic view,
 * else the view's own instance.
 *
 * The selected block wins because that is what the user is looking at — its
 * name is highlighted in the hierarchy tree and heads the Properties panel.
 * Acting on the VIEW there made the parent the DUT while the child was lit
 * (found at the manual validation, Nov 2026). Anything that is not exactly one
 * instance falls back to the view: a fold has no single instance, an interface
 * instance is not a module to verify, and a selection of pins or of several
 * blocks does not name one.
 */
export function rtlActionTarget(
  viewId: string | undefined,
  mode: string | undefined,
  nodes: readonly { id: string; kind: string; instPath: string | null }[] | undefined,
  selection: ReadonlySet<string>
): string | undefined {
  if (mode === "schematic" && nodes && selection.size === 1) {
    const [id] = selection;
    const n = nodes.find((x) => x.id === id);
    if (n && n.kind === "instance" && n.instPath) {
      return n.instPath;
    }
  }
  return viewId;
}

/** what a folded entry of a list says about itself (docs/09): what it IS, then only
 *  what differs from the ordinary */
export function portSummary(kind: "in" | "out" | "inout", p: QuvmPort): string {
  const r = p as { constraint?: unknown; enum?: unknown; open_drain?: unknown; pullup?: unknown };
  const bits = p.packed_dims
    ? "packed"
    : p.struct
      ? "struct"
      : p.type
        ? String(p.type)
        : p.width_param
          ? `${p.width_param} bits`
          : `${p.width ?? 1} bit${(p.width ?? 1) === 1 ? "" : "s"}`;
  return [
    kind,
    bits,
    r.enum && "enum",
    r.constraint && "constraint",
    kind !== "out" && p.randomize === false && "not random",
    r.open_drain && "open drain",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function sequenceSummary(s: QuvmSequence): string {
  const kind = s.kind ?? "random";
  const n = kind === "nested" ? (Array.isArray(s.steps) ? s.steps.length : 0) : (s.count ?? 100);
  const what = kind === "nested" ? "step" : "item";
  return [kind, kind === "incrementing" && s.field, `${n} ${what}${n === 1 ? "" : "s"}`]
    .filter(Boolean)
    .join(" · ");
}

// ------------------------------------------------- `knobs:`, the configuration fields

/** what a field is, in a word: `8 bits`, `int`, `fast or slow` */
export function knobType(form: KnobForm, l10n: Texts = ENGLISH): string {
  return form.kind === "int"
    ? "int"
    : form.kind === "enum"
      ? rangeIn(knobRange(form), l10n)
      : form.width === 1
        ? l10n.t("1 bit")
        : l10n.t("{0} bits", form.width);
}

/** a value as the row shows it: the number, whatever form it was written in; what
 *  quick-uvm refuses, as it is */
export const knobShown = (form: KnobForm | null, v: unknown): string =>
  (form && knobValue(form, v)) ?? (v === undefined || v === null ? "" : shown(v));

/** a declared field on one line, for its folded row and for the pick lists of the host */
export function knobSummary(f: KnobField, l10n: Texts = ENGLISH): string {
  return f.form
    ? l10n.t("{0} · default {1}", knobType(f.form, l10n), knobShown(f.form, f.knob.default))
    : l10n.t("not valid: quick-uvm refuses it");
}

/** who gives a field another value than its default: `slow_test = 3, run pace9 = 9` (a
 *  test may say the default too: that changes nothing) */
export function knobChangedBy(config: QuvmConfig | null | undefined, field: KnobField): string {
  const normal = knobShown(field.form, field.knob.default);
  return knobUses(config)
    .filter((u) => u.address === field.address && knobShown(field.form, u.value) !== normal)
    .map((u) => `${u.run !== undefined ? `run ${u.run}` : u.test} = ${knobShown(field.form, u.value)}`)
    .join(", ");
}

/** where the fields of a container are declared, when it is not this file */
export function knobHome(c: Pick<KnobContainer, "name" | "kind" | "from" | "file">, l10n: Texts = ENGLISH): string | null {
  const block = c.kind === "env" ? c.name : c.name.split(".").slice(0, -1).join(".");
  const file = c.file ? ` (${c.file})` : "";
  return c.from === "block"
    ? l10n.t("declared in block {0}", block) + file
    : c.from === "vip"
      ? l10n.t("declared in the VIP of agent {0}", c.name) + file
      : null;
}

export interface TestValue {
  address: string;
  value: unknown;
  /** absent: no such field, or one that was not read */
  field?: KnobField;
  /** where it is declared, when not in this file */
  home?: string | null;
  /** it may be a field of this, which was not read */
  unread?: string;
}

/** The configuration fields of one test: the values it gives, and the ones it does not
 *  give, which "+" offers. `merged`: the values that come through a YAML merge key, which
 *  a gesture cannot change where they are. `unread`: what was not read, and may have more. */
export function testValues(
  config: QuvmConfig | null | undefined,
  test: string,
  blocks?: Blocks | null,
  l10n: Texts = ENGLISH
): { given: TestValue[]; merged: TestValue[]; free: { field: KnobField; home: string | null }[]; unread: string[] } {
  const view = knobView(config, blocks);
  const all = view.containers.flatMap((c) => c.fields.map((field) => ({ field, home: knobHome(c, l10n) })));
  const uses = knobUses(config).filter((u) => u.test === test);
  const values = (of: typeof uses): TestValue[] =>
    of.map(({ address, value }) => {
      const at = all.find((f) => f.field.address === address);
      return { address, value, ...(at ?? { unread: view.unread.find((p) => address.startsWith(`${p}.`)) }) };
    });
  const given = values(uses.filter((u) => !u.merged));
  const merged = values(uses.filter((u) => u.merged));
  return { given, merged, free: all.filter((f) => !given.some((g) => g.address === f.field.address)), unread: view.unread };
}

/** why a value of an enumeration cannot be taken away */
export function knobValueHeld(config: QuvmConfig | null | undefined, field: KnobField, label: string): string | null {
  if (field.form?.kind === "enum" && field.form.labels.length < 2) {
    return "an enumeration has at least one value";
  }
  const users = knobUses(config).filter((u) => u.address === field.address && u.value === label);
  return field.knob.default === label
    ? "it is the default"
    : users.length
      ? `${users.map((u) => (u.run !== undefined ? `run ${u.run}` : u.test)).join(", ")} ${users.length === 1 ? "gives" : "give"} it`
      : null;
}

/** the rare settings of `register_model:`; the panel has a row of its own for the rest */
export const REGISTER_MODEL_SPEC: FieldSpec = {
  rows: ["adapter", "map", "use_predictor", "reg_test"],
  defaults: { adapter: "reg_adapter", map: "default_map", use_predictor: true, reg_test: true },
  required: [],
  elsewhere: ["package", "block", "bus_agent", "backdoor_root", "csr_tests", "coverage", "reg_test_door"],
};
