// Rich functional-coverage authoring (docs/07 line 3, P3b): the pure half — the bin
// mini-syntax and the candidate sets the editor offers. No `vscode`, testable in Node
// (scripts/test-coverage.mjs).
//
// `analysis.coverage` entries are either a BARE agent name (pure env routing: connect
// that agent's <agent>_cov) or a RICH mapping {agent, coverpoints[], crosses[], goal}
// that also generates the covergroup content. The editor upgrades one to the other.

import { builtinType, portWidth, type QuvmAgent, type QuvmPort } from "./quickuvm";

/** One bin's value set — exactly one form, as QuickUVM's CoverageBin requires. */
export type BinSpec =
  | { value: number }
  | { range: [number, number] }
  | { values: number[] };

/** A named bin as it appears in the YAML (any of the three value forms). */
export interface NamedBin {
  name?: string;
  value?: number;
  range?: [number, number];
  values?: number[];
}

export interface Coverpoint {
  field?: string;
  bins?: NamedBin[];
  at_least?: number;
  auto_bin_max?: number;
  /** hand-written refinements the editor does not manage — never dropped */
  illegal_bins?: unknown[];
  ignore_bins?: unknown[];
  transitions?: unknown[];
}

export interface CoverageModel {
  agent?: string;
  coverpoints?: Coverpoint[];
  crosses?: (string[] | { fields?: string[]; name?: string })[];
  goal?: number;
}

/** A coverage entry is rich when it is a mapping (a bare string is routing only). */
export function isRich(entry: unknown): entry is CoverageModel {
  return typeof entry === "object" && entry !== null;
}

/** The agent an entry covers, whichever form it takes. */
export function coveredAgent(entry: unknown): string | undefined {
  return typeof entry === "string" ? entry : isRich(entry) ? entry.agent : undefined;
}

/**
 * Parse the editor's one-line bin syntax into a QuickUVM bin:
 *   `5`        -> {value: 5}
 *   `0..7`     -> {range: [0, 7]}   (also `0:7`, inclusive)
 *   `1, 2, 3`  -> {values: [1, 2, 3]}
 * Returns null when it is not a legal set (the caller keeps the old value).
 * Only non-negative integers: coverage bins name sampled values, and QuickUVM
 * range-checks them against the field's width.
 */
export function parseBinSpec(raw: string): BinSpec | null {
  const s = raw.trim();
  if (!s) {
    return null;
  }
  const int = (t: string): number | null =>
    /^\d+$/.test(t.trim()) ? Number(t.trim()) : null;

  const rangeSep = s.includes("..") ? ".." : s.includes(":") ? ":" : null;
  if (rangeSep) {
    const parts = s.split(rangeSep);
    if (parts.length !== 2) {
      return null;
    }
    const lo = int(parts[0]);
    const hi = int(parts[1]);
    // an inverted range would silently cover nothing in SV
    return lo === null || hi === null || lo > hi ? null : { range: [lo, hi] };
  }
  if (s.includes(",")) {
    const vals = s.split(",").map(int);
    return vals.some((v) => v === null) || vals.length === 0
      ? null
      : { values: vals as number[] };
  }
  const v = int(s);
  return v === null ? null : { value: v };
}

/** The inverse of `parseBinSpec`, for the input's displayed value. */
export function formatBinSpec(bin: NamedBin | undefined): string {
  if (bin?.value !== undefined) {
    return String(bin.value);
  }
  if (bin?.range) {
    return `${bin.range[0]}..${bin.range[1]}`;
  }
  return (bin?.values ?? []).join(", ");
}

/** what quick-uvm refuses in a coverpoint, the first of its rules that is broken */
export interface CoverpointProblem {
  /** `needs-bins`: a field wider than one bit, without an `enum:`, has no
   *  automatic bins; `range`: a bin's value does not fit the field; `label`: a
   *  bin of an enumerated field has a value that is none of its labels' */
  why: "needs-bins" | "range" | "label";
  bits: number;
  bin?: string;
  value?: number;
}

/** the width and the enumeration of a port of the agent, or null where this file
 *  does not say (a VIP's agent, a parameter's width, packed dimensions, a struct,
 *  a field that is no input or output of the agent). `bits` alone is null for a
 *  built-in `type:` with no written width (`portWidth`) */
function fieldShape(
  agent: QuvmAgent | undefined,
  field: string
): { bits: number | null; labels: number[] | null } | null {
  if (!agent || agent.from_vip !== undefined) {
    return null;
  }
  const lists: unknown[] = [agent.ports?.inputs, agent.ports?.outputs];
  const port = lists
    .flatMap((l) => (Array.isArray(l) ? (l as (QuvmPort | null)[]) : []))
    .find((p) => p?.name === field);
  if (!port || port.width_param !== undefined || port.packed_dims !== undefined || port.struct !== undefined) {
    return null;
  }
  const bits = portWidth(port);
  if (bits === null && !builtinType(port.type)) {
    return null;
  }
  const map = (port as { enum?: unknown }).enum;
  const values = map && typeof map === "object" ? Object.values(map).map(Number) : [];
  return { bits, labels: values.length ? values : null };
}

/** the values of a bin, whichever form it has (a range: its two ends) */
function binValues(bin: NamedBin | null | undefined): number[] {
  const list = [bin?.value, bin?.range, bin?.values].find((v) => v !== undefined && v !== null);
  return (Array.isArray(list) ? list : [list]).filter((v): v is number => typeof v === "number");
}

/** the first value of `bin` that field cannot hold, or null (also: not known) */
export function binProblem(
  agent: QuvmAgent | undefined,
  field: string,
  bin: NamedBin | null | undefined
): CoverpointProblem | null {
  const shape = fieldShape(agent, field);
  if (!shape) {
    return null;
  }
  const { bits, labels } = shape;
  if (bits === null) {
    return null;
  }
  for (const value of binValues(bin)) {
    const why = labels ? (labels.includes(value) ? null : "label") : value < 0 || value >= 2 ** bits ? "range" : null;
    if (why) {
      return { why, bits, bin: String(bin?.name ?? ""), value };
    }
  }
  return null;
}

/**
 * What quick-uvm refuses in this coverpoint, or null: a field wider than one bit
 * gets no automatic bins (only an enumeration and a single bit do), so it needs
 * `bins`, `transitions` or an `auto_bin_max`; every value of a bin (the
 * `illegal_bins` / `ignore_bins` too) is one the field can hold. Transitions'
 * own values are left to the generator. Junk of a half-typed file is no problem
 * of a coverpoint.
 */
export function coverpointProblem(
  agent: QuvmAgent | undefined,
  cp: Coverpoint | null | undefined
): CoverpointProblem | null {
  const field = cp?.field;
  if (!cp || typeof field !== "string") {
    return null;
  }
  const shape = fieldShape(agent, field);
  if (!shape) {
    return null;
  }
  const some = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null);
  if (
    shape.bits !== null &&
    shape.bits > 1 &&
    !shape.labels &&
    !some(cp.bins) &&
    !some(cp.transitions) &&
    !some(cp.auto_bin_max)
  ) {
    return { why: "needs-bins", bits: shape.bits };
  }
  for (const list of [cp.bins, cp.illegal_bins, cp.ignore_bins]) {
    for (const bin of Array.isArray(list) ? (list as (NamedBin | null)[]) : []) {
      const bad = binProblem(agent, field, bin);
      if (bad) {
        return bad;
      }
    }
  }
  return null;
}

/**
 * Whether a coverpoint without bins on this field is refused by one of the
 * supported generators and not by another: a port with a built-in `type:` of several
 * bits and no written `width:` (one wire up to quick-uvm 1.12.0, the type's size since 1.13.0). No
 * finding is made of it; the panel asks for a bin, which each of them takes.
 */
export function binsAdvised(agent: QuvmAgent | undefined, cp: Coverpoint | null | undefined): boolean {
  const field = cp?.field;
  if (!cp || typeof field !== "string") {
    return false;
  }
  const shape = fieldShape(agent, field);
  const some = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null);
  return shape !== null && shape.bits === null && !some(cp.bins) && !some(cp.transitions) && !some(cp.auto_bin_max);
}

/** that problem in words, for the prompt, the panel and a refused edit */
export function coverpointWhy(field: string, p: CoverpointProblem): string {
  return p.why === "needs-bins"
    ? `"${field}" has ${p.bits} bits and gets no automatic bins (an enumeration or a single bit does): it needs at least one bin`
    : p.why === "range"
      ? `${p.value} does not fit "${field}" (${p.bits} bit${p.bits === 1 ? "" : "s"}: 0..${2 ** p.bits - 1})`
      : `${p.value} is none of the enumeration's values of "${field}"`;
}

/**
 * The fields that may still get a coverpoint on this agent: its ports, minus the
 * ones already covered (QuickUVM: "each field gets one coverpoint"). A coverpoint's
 * `field` must name a port on the covered agent.
 */
export function coverpointCandidates(
  agent: QuvmAgent | undefined,
  model: CoverageModel
): string[] {
  const taken = new Set((model.coverpoints ?? []).map((c) => c.field));
  return [...(agent?.ports?.inputs ?? []), ...(agent?.ports?.outputs ?? [])]
    .map((p) => p.name)
    .filter((n): n is string => Boolean(n) && !taken.has(n));
}

/** The auto-derived covergroup label of a cross, matching QuickUVM's `cross_name`. */
export function crossName(cross: string[] | { fields?: string[]; name?: string }): string {
  if (Array.isArray(cross)) {
    return cross.join("_x_");
  }
  return cross.name || (cross.fields ?? []).join("_x_");
}

/** The fields of a cross, whichever form it takes. */
export function crossFields(
  cross: string[] | { fields?: string[]; name?: string }
): string[] {
  return Array.isArray(cross) ? cross : (cross.fields ?? []);
}

/**
 * Every endpoint a scoreboard may name (docs/07 P3c). On a LEAF bench those are the
 * bench's own agents; on a COMPOSITION they are joined by the composed children's
 * agents, qualified `<subenv>.<agent>` — which is what makes an
 * `analysis.scoreboards` entry a cross-block one. Boundary agents at a subsystem top
 * are the bench's own agents, so they are already covered by the first group.
 *
 * `childAgents` comes from the host (the children live in other files); a subenv
 * whose config is missing or does not parse simply contributes nothing.
 */
export function scoreboardEndpoints(
  ownAgents: readonly (string | undefined)[],
  childAgents: Readonly<Record<string, readonly string[]>>
): string[] {
  const out = ownAgents.filter((n): n is string => Boolean(n));
  for (const sub of Object.keys(childAgents).sort()) {
    for (const agent of childAgents[sub]) {
      out.push(`${sub}.${agent}`);
    }
  }
  return out;
}

/**
 * Why a cross over `fields` cannot be added (empty = it can). Mirrors QuickUVM's
 * own rules: >= 2 fields, each one a DECLARED coverpoint, and a cross name that is
 * not already used (two crosses over the same fields need an explicit `name`,
 * which the editor does not author — it offers distinct field sets instead).
 */
export function crossBlockers(model: CoverageModel, fields: string[]): string[] {
  const out: string[] = [];
  if (fields.length < 2) {
    out.push("a cross needs at least 2 coverpoints");
  }
  const declared = new Set((model.coverpoints ?? []).map((c) => c.field));
  const missing = fields.filter((f) => !declared.has(f));
  if (missing.length) {
    out.push(`not a declared coverpoint: ${missing.join(", ")}`);
  }
  const name = fields.join("_x_");
  if ((model.crosses ?? []).some((c) => crossName(c) === name)) {
    out.push(`a cross named ${name} already exists`);
  }
  return out;
}
