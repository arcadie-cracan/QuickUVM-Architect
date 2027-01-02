// Rules of quick-uvm that a gesture could walk into without a word (found by the
// walk of Dec 2026) — PURE, one function each, shared by the mutation that
// refuses the edit (src/yamlops.ts), the finding that reports the hand-written
// file (src/configcheck.ts) and the panel that does not offer the choice
// (src/webview/inspector-view.ts). Every rule was asked of quick-uvm 1.12.0 or 1.13.0; a
// value the file does not show (a VIP's agent, a parameter's width) is no problem.

import { isRich } from "./coverage";
import { SV_KEYWORDS } from "./heuristics";
import { knobView } from "./knobs";
import {
  agentBlock,
  blockReset,
  drivesAfterEdge,
  dutClockPorts,
  idleResetPort,
  isComposition,
  lateDrives,
  mappings,
  portWidth,
  resetDriver,
  sameFileName,
  svBlank,
  type QuvmAgent,
  type QuvmConfig,
  type QuvmPort,
  type QuvmScoreboard,
} from "./quickuvm";
import { no, sequencesOf, yes } from "./sequences";
import { vipKey } from "./teststart";

const isText = (v: unknown): v is string => typeof v === "string" && v !== "";

// ------------------------------------------------ the port waiver and the nets

/**
 * The DUT ports the bench itself drives — its clocks and its resets — which
 * `dut.unverified_ports` may not name ("only DUT data ports can be waived").
 * Empty for a composition's top, a VIP and a selftest: they connect no DUT of
 * their own.
 */
export function benchNets(config: QuvmConfig | null | undefined): Map<string, "clock" | "reset"> {
  const out = new Map<string, "clock" | "reset">();
  const dut = config?.dut;
  if (!config || !dut || typeof dut !== "object" || (config.kind ?? "bench") !== "bench" || isComposition(config)) {
    return out;
  }
  for (const port of dutClockPorts(config)) {
    out.set(port, "clock");
  }
  const reset = dut.reset === undefined || dut.reset === null ? "rst_n" : dut.reset;
  const list: unknown = config.reset;
  const names = Array.isArray(list) ? mappings<{ name?: unknown }>(list).map((r) => r.name) : [];
  for (const port of [reset, ...names]) {
    if (isText(port) && !out.has(port)) {
      out.set(port, "reset");
    }
  }
  return out;
}

// ---------------------------------------------- the register model's bus agent

/** each is refused by quick-uvm, `passive` since 1.13.0: until
 *  then the map was given the null sequencer of an agent that builds none, which
 *  UVM reports as an error in EVERY test, whichever door the register test uses */
export type BusAgentWhy = "unknown" | "responder" | "replicated" | "passive";

export const BUS_AGENT_WHY: Record<BusAgentWhy, string> = {
  unknown: "there is no such agent",
  responder: "a responder's sequencer is owned by its responder sequence",
  replicated: "a replicated agent has one sequencer per replica, and the register model one map",
  passive: "a passive agent has no sequencer to send the register accesses through",
};

/** why this agent cannot carry the register accesses, or null (also: a VIP's
 *  agent, whose role is in its manifest) */
export function busAgentWhy(agent: QuvmAgent | undefined): BusAgentWhy | null {
  return busAgentWhys(agent)[0] ?? null;
}

/** ALL the reasons, the one quick-uvm gives first: an edit is judged by what it
 *  adds to them, or the repair of the first would "introduce" the second */
function busAgentWhys(agent: QuvmAgent | undefined): BusAgentWhy[] {
  if (!agent) {
    return ["unknown"];
  }
  if (agent.from_vip !== undefined) {
    return [];
  }
  const out: BusAgentWhy[] = [];
  if (agent.mode === "responder" && !yes(agent.proactive)) {
    out.push("responder");
  }
  if (typeof agent.replicas === "number" && agent.replicas > 1) {
    out.push("replicated");
  }
  if (no(agent.active)) {
    out.push("passive");
  }
  return out;
}

/**
 * What is wrong with `register_model.bus_agent`, or null.
 */
export function busAgentProblem(
  config: QuvmConfig | null | undefined
): { agent: string; why: BusAgentWhy } | null {
  const { agent, whys } = busAgentProblems(config);
  return whys.length ? { agent, why: whys[0] } : null;
}

function busAgentProblems(config: QuvmConfig | null | undefined): { agent: string; whys: BusAgentWhy[] } {
  const rm = config?.register_model;
  if (!config || !rm || typeof rm !== "object" || !isText(rm.bus_agent)) {
    return { agent: "", whys: [] };
  }
  return {
    agent: rm.bus_agent,
    whys: busAgentWhys(mappings<QuvmAgent>(config.agents).find((a) => a.name === rm.bus_agent)),
  };
}

/** what an edit ADDS to the problems of the register model's bus agent, or null */
export function newBusAgentProblem(
  before: QuvmConfig | null | undefined,
  after: QuvmConfig | null | undefined
): { agent: string; why: BusAgentWhy } | null {
  const was = busAgentProblems(before).whys;
  const { agent, whys } = busAgentProblems(after);
  const why = whys.find((w) => !was.includes(w));
  return why === undefined ? null : { agent, why };
}

/** the agents a register model can be given to, in the file's order */
export function busAgentCandidates(config: QuvmConfig | null | undefined): string[] {
  return mappings<QuvmAgent>(config?.agents)
    .filter((a) => isText(a.name) && busAgentWhy(a) === null)
    .map((a) => a.name as string);
}

/** why making `agent` passive / a responder is not offered, or null: it answers
 *  what the mutation refuses, before the choice is made */
export function agentRoleForbids(
  config: QuvmConfig | null | undefined,
  agent: QuvmAgent,
  change: { active?: boolean; mode?: "initiator" | "responder" }
): string | null {
  const next: QuvmAgent = { ...agent, ...change };
  if (next.mode === "responder" && no(next.active)) {
    return PASSIVE_RESPONDER;
  }
  const after = newBusAgentProblem(config, {
    ...config,
    agents: mappings<QuvmAgent>(config?.agents).map((a) => (a.name === agent.name ? next : a)),
  });
  return after ? `it carries the register model: ${BUS_AGENT_WHY[after.why]}` : null;
}

/** a responder drives its responses (`mode: responder` requires `active: true`) */
export const PASSIVE_RESPONDER = "a responder drives its responses, so it cannot be passive";

// ------------------------------------------------ a clock the DUT drives

/** `none-left`: no clock the testbench drives would remain; `own-input`: it is
 *  the DUT's clock input; `reset`: a reset the bench generates is released on it */
export interface DutClockProblem {
  why: "none-left" | "own-input" | "reset";
  reset?: string;
}

/**
 * Why the clock `name` cannot be `source: dut` (an output of the DUT the bench
 * only follows), or null. On a single clock the name is not looked at.
 */
export function dutClockProblem(config: QuvmConfig | null | undefined, name: string): DutClockProblem | null {
  if (!config) {
    return null;
  }
  const clocks = Array.isArray(config.clock) ? mappings<{ name?: unknown; source?: unknown }>(config.clock) : [];
  if (!clocks.some((c) => c.name !== name && c.source !== "dut")) {
    return { why: "none-left" };
  }
  if (name === (config.dut?.clock ?? "clk")) {
    return { why: "own-input" };
  }
  const resets: unknown = config.reset;
  const follows = Array.isArray(resets)
    ? mappings<{ name?: unknown; clock?: unknown }>(resets).find((r) => r.clock === name)?.name
    : resetDriver(config) === "top" && clocks[0]?.name === name
      ? (config.dut?.reset ?? "rst_n")
      : undefined;
  return follows !== undefined ? { why: "reset", reset: String(follows) } : null;
}

/** why a reset cannot be released on this clock domain, or null: the DUT drives
 *  the clock (`source: dut`), and only once it is out of reset */
export function resetOnDutClock(config: QuvmConfig | null | undefined, clock: string): string | null {
  const raw: unknown = config?.clock;
  const driven = mappings<{ name?: unknown; source?: unknown }>(Array.isArray(raw) ? raw : []).some(
    (c) => c.name === clock && c.source === "dut"
  );
  return driven
    ? `clock "${clock}" is an output of the DUT, which drives it only once it is out of reset — a reset released on it would never be released`
    : null;
}

export function dutClockWhy(p: DutClockProblem): string {
  return p.why === "none-left"
    ? "the testbench would drive no clock at all, and a test's length is counted in its clocks — add a clock domain for the DUT's output"
    : p.why === "own-input"
      ? "it is the DUT's own clock input (dut.clock), and a DUT cannot drive the clock it runs on"
      : `the reset "${p.reset ?? ""}" is released on it, and the DUT drives it only once it is out of reset`;
}

/** the clocks written `source: dut` where they cannot be, by index (0 for a
 *  single clock) */
export function dutClockSources(
  config: QuvmConfig | null | undefined
): { index: number; name: string; problem: DutClockProblem }[] {
  const raw: unknown = config?.clock;
  const list = Array.isArray(raw) ? (raw as unknown[]) : [raw];
  return list.flatMap((c, index) => {
    const clock = c as { name?: unknown; source?: unknown } | null | undefined;
    if (!clock || typeof clock !== "object" || clock.source !== "dut") {
      return [];
    }
    const name = isText(clock.name) ? clock.name : "clk";
    const problem = dutClockProblem(config, name);
    return problem ? [{ index, name, problem }] : [];
  });
}

// ------------------------------------------------------------- enumerations

/** an enumeration's value quick-uvm refuses: outside the port's width, or the
 *  value another label already has */
export interface EnumProblem {
  why: "width" | "twice";
  label: string;
  value: number;
  bits: number;
  other?: string;
}

export function enumProblem(port: Pick<QuvmPort, "width" | "type"> & { enum?: unknown }): EnumProblem | null {
  const map = port.enum;
  const bits = portWidth(port);
  if (!map || typeof map !== "object" || Array.isArray(map) || bits === null) {
    return null;
  }
  const seen = new Map<number, string>();
  for (const [label, value] of Object.entries(map as Record<string, unknown>)) {
    if (typeof value !== "number") {
      continue; // half-typed
    }
    if (value < 0 || value >= 2 ** bits) {
      return { why: "width", label, value, bits };
    }
    const other = seen.get(value);
    if (other !== undefined) {
      return { why: "twice", label, value, bits, other };
    }
    seen.set(value, label);
  }
  return null;
}

/**
 * The names a value of this port's enumeration cannot have: the typedef puts it into
 * the package of the port's agent, next to that agent's classes — and
 *  - in the flat layout next to EVERY class of the bench, which is one package;
 *  - with a package per agent (`layout: packaged`, a composed block) next to the
 *    classes the environment's and the tests' packages NAME: they import all the
 *    agents' packages, and the name is ambiguous there. A class they do not name
 *    (another agent's driver) is no clash.
 * Each name was generated and elaborated with quick-uvm 1.12.0 and 1.13.0,
 * which refuses them (`_check_bench_handles`, `_check_imported_names`).
 */
export function enumTakenNames(
  config: QuvmConfig,
  agent: string,
  port: string,
  composedChild = false
): Set<string> {
  const taken = new Set<string>();
  const add = (...names: unknown[]): void => names.forEach((n) => isText(n) && taken.add(n));
  const agents = mappings<QuvmAgent>(config.agents).filter((a) => isText(a.name));
  const classesOf = (a: QuvmAgent | undefined): void => {
    if (a && a.from_vip === undefined) {
      add(...["cfg", "driver", "monitor", "sequencer", "agent", "cov", "seq"].map((s) => `${a.name}_${s}`));
      add(a.sequence_item, ...sequencesOf(a).map((s) => s.name));
    }
  };
  classesOf(agents.find((a) => a.name === agent));
  add(`${port}_e`);

  const dut = isText(config.dut?.name) ? config.dut.name : "";
  const boards = mappings<QuvmScoreboard>(config.analysis?.scoreboards);
  const vseqs = mappings<{ name?: unknown; body?: unknown }>(config.virtual_sequences);
  const tests = mappings<{ name?: unknown; vseq?: unknown; sequence?: unknown }>(config.tests);
  const sends = agents.filter((a) => !no(a.active) && (a.mode !== "responder" || yes(a.proactive)));
  const auto = !vseqs.length && !no(config.auto_virtual_sequences) && sends.length > 1;
  const coordinated = vseqs.length > 0 || auto;
  const ownTests = mappings(config.knobs?.test).length > 0; // (the class of their fields)

  if (!composedChild && config.layout !== "packaged") {
    agents.forEach(classesOf);
    add(...(config.tests === undefined ? ["test1"] : tests.map((t) => t.name)), ...vseqs.map((v) => v.name));
    add(...["env", "env_cfg", "base_test"].map((s) => `${dut}_${s}`));
    add(knobView(config).fields.size ? `${dut}_plusargs` : null, ownTests ? `${dut}_test_cfg` : null);
    if (coordinated) {
      add(`${dut}_virtual_sequencer`, `${dut}_base_vseq`, auto ? `${dut}_vseq` : null);
    }
    // each of several scoreboards, and each replica, has a set of its own
    const several = agents.some((a) => (a.replicas ?? 1) > 1 || (a as { instances?: unknown }).instances !== undefined);
    const sets = boards.length > 1 ? boards.map((sb) => `${dut}_${sb.name ?? ""}`) : several ? [] : [dut];
    sets.forEach((s) => add(`${s}_scoreboard`, `${s}_predictor`, `${s}_comparator`));
    return taken;
  }
  add(`${dut}_env`, `${dut}_env_cfg`, ownTests && !composedChild ? `${dut}_test_cfg` : null);
  const primary = isText(agents[0]?.name) ? [agents[0].name] : [];
  const declared = config.analysis !== undefined && config.analysis !== null;
  const covered = declared && Array.isArray(config.analysis?.coverage)
    ? (config.analysis.coverage as unknown[]).map((c) => (isText(c) ? c : (c as { agent?: unknown } | null)?.agent))
    : declared ? [] : primary;
  const compared: unknown[] = boards.length ? boards.flatMap((sb) => [sb.source, sb.monitor]) : primary;
  const rm = config.register_model as { bus_agent?: unknown; block?: unknown; frontdoor?: unknown } | null | undefined;
  if (rm && typeof rm === "object") {
    compared.push(rm.bus_agent);
    add(rm.block, rm.frontdoor);
  }
  for (const a of agents) {
    add(`${a.name}_agent`, `${a.name}_cfg`);
    if (!no(a.active) && (coordinated || composedChild)) {
      add(`${a.name}_sequencer`);
    }
    if (covered.includes(a.name)) {
      add(`${a.name}_cov`);
    }
    if (compared.includes(a.name)) {
      add(a.sequence_item);
    }
  }
  if (auto || composedChild) {
    sends.forEach((a) => add(`${a.name}_seq`));
  }
  for (const v of vseqs) {
    mappings<{ sequence?: unknown }>(v.body).forEach((s) => add(s.sequence));
  }
  if (!composedChild) {
    for (const t of tests) {
      const own = (t.sequence as { name?: unknown } | null | undefined)?.name;
      add(t.vseq ?? own ?? (auto ? `${dut}_vseq` : sends[0] ? `${sends[0].name}_seq` : null));
    }
  }
  return taken;
}

export function enumWhy(p: EnumProblem): string {
  return p.why === "width"
    ? `${p.label}=${p.value} does not fit ${p.bits} bit${p.bits === 1 ? "" : "s"} (0..${2 ** p.bits - 1})`
    : `${p.other} and ${p.label} are both ${p.value} — each name needs a value of its own`;
}

// ------------------------------------------------ what a scoreboard names

const scalar = (p: QuvmPort): boolean => p.struct === undefined && p.packed_dims === undefined;

/** the ports of the monitor agent that can tag a response (`match_key`): plain
 *  ones of at most 64 bits. null where this file does not show them (a composed
 *  block's agent, a VIP's) */
export function matchKeyPorts(config: QuvmConfig | null | undefined, monitor: string | undefined): string[] | null {
  const agent = mappings<QuvmAgent>(config?.agents).find((a) => a.name === monitor);
  if (!agent || agent.from_vip !== undefined) {
    return null;
  }
  return [...mappings<QuvmPort>(agent.ports?.inputs), ...mappings<QuvmPort>(agent.ports?.outputs)]
    .filter((p) => isText(p.name) && scalar(p) && !((portWidth(p) ?? 1) > 64))
    .map((p) => p.name as string);
}

/** the outputs of the source agent that can close a window: 1-bit strobes;
 *  null as for `matchKeyPorts` */
export function windowPorts(config: QuvmConfig | null | undefined, source: string | undefined): string[] | null {
  const agent = mappings<QuvmAgent>(config?.agents).find((a) => a.name === source);
  if (!agent || agent.from_vip !== undefined) {
    return null;
  }
  return mappings<QuvmPort>(agent.ports?.outputs)
    .filter((p) => isText(p.name) && scalar(p) && (portWidth(p) ?? 1) === 1)
    .map((p) => p.name as string);
}

/** a port this scoreboard names that the agent at that end does not have */
export interface ScoreboardPortProblem {
  field: "match_key" | "window";
  port: string;
  agent: string;
}

export function scoreboardPortProblem(
  config: QuvmConfig | null | undefined,
  sb: QuvmScoreboard | undefined
): ScoreboardPortProblem | null {
  const keys = isText(sb?.monitor) && isText(sb.match_key) ? matchKeyPorts(config, sb.monitor) : null;
  if (keys && !keys.includes(sb?.match_key as string)) {
    return { field: "match_key", port: sb?.match_key as string, agent: sb?.monitor as string };
  }
  const boundary = sb?.window?.boundary;
  const strobes = isText(boundary) ? windowPorts(config, sb?.source) : null;
  return strobes && !strobes.includes(boundary as string)
    ? { field: "window", port: boundary as string, agent: String(sb?.source) }
    : null;
}

export function scoreboardPortWhy(p: ScoreboardPortProblem): string {
  return p.field === "match_key"
    ? `the match key "${p.port}" is no port of the monitor agent "${p.agent}" that can tag a response — choose one of its ports, or set Match to In order before changing the monitor`
    : `the window closes on "${p.port}", which is no 1-bit output of the source agent "${p.agent}" — remove the window before changing the source`;
}

// ------------------------------------------------------- the top's module name

/** why `top_name` cannot be this name, or null: it is a module in a file of its
 *  own, next to the DUT's and the interfaces' */
export function topNameTaken(config: QuvmConfig | null | undefined, name: string): string | null {
  const dut = config?.dut?.name;
  if (isText(dut) && sameFileName(dut, name)) {
    return `"${name}" is the DUT's module — the testbench top needs a name of its own`;
  }
  const agent = mappings<QuvmAgent>(config?.agents).find(
    (a) => isText(a.interface) && sameFileName(a.interface, name)
  );
  return agent ? `"${name}" is the interface of agent "${agent.name}"` : null;
}

// ----------------------------------------------------------- composed blocks

/** the composed blocks whose configuration has no agent yet (what "Create subenv"
 *  writes): quick-uvm refuses the composition. A block that was not read, and one
 *  that is itself a composition, is not judged. */
export function blocksWithoutAgent(
  config: QuvmConfig | null | undefined,
  blocks: Record<string, QuvmConfig | null | undefined> | undefined
): { index: number; block: string; file: string }[] {
  const subenvs: unknown = config?.subenvs;
  return (Array.isArray(subenvs) ? (subenvs as unknown[]) : []).flatMap((raw, index) => {
    const s = raw as { name?: unknown; config?: unknown } | null;
    const block = s && isText(s.name) ? blocks?.[s.name] : undefined;
    if (!s || !block || typeof block !== "object" || isComposition(block)) {
      return [];
    }
    const agents: unknown = block.agents;
    const none = agents === undefined || agents === null || (Array.isArray(agents) && agents.length === 0);
    return none ? [{ index, block: String(s.name), file: isText(s.config) ? s.config : "" }] : [];
  });
}

/** a composed block whose DUT is never reset: its reset is a port of an agent
 *  that does not drive it, and no connection feeds the port */
export interface IdleBlockReset {
  index: number;
  block: string;
  agent: string;
  port: string;
  why: "passive" | "output";
}

/**
 * `idleResetPort` asked of the blocks of a composition: there another block may
 * drive the port, and only a `connections:` entry to it says so. quick-uvm 1.12.0
 * generates the rest, 1.13.0 refuses it. "Wire connections" makes
 * agents passive, so it asks this of its result. A block that was not read, or is
 * a composition itself, says nothing.
 */
export function idleBlockResets(
  config: Pick<QuvmConfig, "subenvs" | "connections"> | null | undefined,
  blocks: Record<string, QuvmConfig | null | undefined> | null | undefined
): IdleBlockReset[] {
  const fed = new Set(
    mappings<{ to?: unknown; dst?: unknown }>(config?.connections).map((c) => String(c.to ?? c.dst ?? ""))
  );
  const subenvs: unknown = config?.subenvs;
  return (Array.isArray(subenvs) ? (subenvs as ({ name?: unknown } | null)[]) : []).flatMap((s, index) => {
    const block = s && isText(s.name) ? s.name : "";
    const idle = block ? idleResetPort(blocks?.[block]) : null;
    return idle && !(idle.why === "passive" && fed.has(`${block}.${idle.port}`))
      ? [{ index, block, agent: idle.agent, port: idle.port, why: idle.why }]
      : [];
  });
}

export function idleBlockResetWhy(p: IdleBlockReset): string {
  return p.why === "passive"
    ? `the DUT of block "${p.block}" is never reset: its reset "${p.port}" is a port of agent "${p.agent}", which is passive, and no connection feeds it — remove the port from the agent in the block's configuration (the testbench top then generates the reset, unless \`external: false\` is written there), or connect ${p.block}.${p.port}`
    : `the DUT of block "${p.block}" is never reset: agent "${p.agent}" has its reset "${p.port}" under \`outputs\`, the pins the bench only samples — remove the port from the agent in the block's configuration (the testbench top then generates the reset), or move it to \`inputs\``;
}

// -------------------------------------- an agent on a composed block's clock

/**
 * Why a composition's own agent cannot run on a block's clock and reset
 * (`block:`), each refused by quick-uvm:
 *   - `no-composition`: the bench composes no block; `unknown`: none of this name;
 *   - `domains`: the agent has a `clock:` / `reset:` too (by hand only: the gesture
 *     takes them away);
 *   - `nested`: the block is a composition; `combinational`: it has no clock;
 *   - `own-reset`: one of its own agents drives its reset, so the top has no net of it;
 *   - `reset-port`: the agent has a port named like the block's reset;
 *   - `late`: on that clock the agent would drive its pins a full period late
 *     (`lateDrives`); `vip-late`: a VIP's agent would, whose delay was fixed when the
 *     VIP was generated. An older quick-uvm than 1.13.0 generates both.
 */
export type AgentBlockWhy =
  | "no-composition"
  | "unknown"
  | "domains"
  | "nested"
  | "combinational"
  | "own-reset"
  | "reset-port"
  | "late"
  | "vip-late";

export interface AgentBlockProblem {
  why: AgentBlockWhy;
  block: string;
  /** `own-reset` / `reset-port`: the block's reset */
  port?: string;
  /** `late`: as `lateDrives` counts them; `vip-late`: the VIP's delay, and the block's
   *  period, in the block's unit */
  pct?: number;
  skew?: number;
  period?: number;
  unit?: string;
}

/** whether a composed block's configuration says anything to these rules: not one that
 *  could not be read, nor an empty file or one whose `dut:` is still being written */
export function blockRead(of: QuvmConfig | null | undefined): of is QuvmConfig {
  return !!of && typeof of === "object" && (isComposition(of) || (!!of.dut && typeof of.dut === "object"));
}

/**
 * What quick-uvm has against `agent` on the clock and reset of `block`: a problem,
 * null for none, and UNDEFINED where this cannot be told — the block's configuration
 * was not read (`blocks`, by subenv name) or is refused for itself, or the agent
 * comes from a VIP (the reset its interface takes is in the manifest; of when it
 * drives its pins, `blocks` has what the host read there, `vipKey`). The agent's own
 * `clock:` / `reset:` are not asked about here.
 */
export function agentBlockProblem(
  config: QuvmConfig | null | undefined,
  agent: QuvmAgent | null | undefined,
  block: string,
  blocks: Record<string, QuvmConfig | null | undefined> | null | undefined
): AgentBlockProblem | null | undefined {
  if (!isComposition(config)) {
    return { why: "no-composition", block };
  }
  if (!mappings<{ name?: unknown }>(config?.subenvs).some((s) => isText(s.name) && s.name === block)) {
    return { why: "unknown", block };
  }
  const of = blocks?.[block];
  if (!blockRead(of)) {
    return undefined;
  }
  if (isComposition(of)) {
    return { why: "nested", block };
  }
  const dut = of.dut as { combinational?: unknown; reset?: unknown };
  if (yes(dut.combinational)) {
    return { why: "combinational", block };
  }
  const driver = resetDriver(of);
  const reset = blockReset(of);
  if (reset === undefined || driver === "undriven" || (Array.isArray(of.clock) && of.clock.length > 1)) {
    return undefined; // the block itself is refused
  }
  if (driver === "agent") {
    return { why: "own-reset", block, port: isText(dut.reset) ? dut.reset : "rst_n" };
  }
  if (!agent) {
    return undefined;
  }
  if (agent.from_vip !== undefined) {
    return vipLate(mappings<QuvmAgent>(blocks?.[vipKey(String(agent.name))]?.agents)[0], of, block);
  }
  const ports = [agent.ports?.inputs, agent.ports?.outputs, agent.ports?.inouts].flatMap((l) => mappings<QuvmPort>(l));
  if (reset !== null && ports.some((p) => p.name === reset)) {
    return { why: "reset-port", block, port: reset };
  }
  const [late] = lateDrives(
    { dut: { name: block }, clock: of.clock, agents: [{ ...agent, clock: undefined, block: undefined }] },
    { composedChild: true }
  );
  return late ? { why: "late", block, pct: late.pct, period: late.period, unit: late.unit } : null;
}

/** `vip-late`, or undefined: the rest of a VIP's answer is in its manifest. `own`: its
 *  agent as the host read it there. The composition runs in its clocked blocks' unit,
 *  where the VIP's number is taken as it is, in whole units. */
function vipLate(own: QuvmAgent | undefined, of: QuvmConfig, block: string): AgentBlockProblem | undefined {
  const skew = own?.ref_drive_skew;
  const first: unknown = Array.isArray(of.clock) ? of.clock[0] : of.clock;
  const clock = (first && typeof first === "object" ? first : {}) as { period?: unknown; unit?: unknown; source?: unknown };
  const period = Number(clock.period ?? 10);
  return own && typeof skew === "number" && drivesAfterEdge(own) && clock.source !== "dut" && period > 0 && Math.floor(skew + 0.5) >= period
    ? { why: "vip-late", block, skew, period, unit: String(clock.unit ?? "ns") }
    : undefined;
}

/** a VIP's agent on a block that has no reset to give: quick-uvm refuses it when the
 *  VIP's interface takes one, which only the manifest says */
export function vipOnResetlessBlock(
  agent: QuvmAgent | null | undefined,
  block: string,
  blocks: Record<string, QuvmConfig | null | undefined> | null | undefined
): boolean {
  const of = blocks?.[block];
  return (
    agent?.from_vip !== undefined &&
    !!of?.dut &&
    !isComposition(of) &&
    !yes((of.dut as { combinational?: unknown }).combinational) &&
    resetDriver(of) !== "agent" &&
    blockReset(of) === null
  );
}

/** a written `block:` with a problem: whose it is, and its repair (`agentBlockProblems`) */
export type WrittenBlockProblem = AgentBlockProblem & { index: number; agent: string; repair?: "clear" | "domains" };

/**
 * The agents whose written `block:` quick-uvm refuses. The port named like the block's
 * reset is `boundaryResetPortClashes`'s, which is about the port. An agent's own
 * `clock:` / `reset:` are the thing to say only where the block could take the agent:
 * with them gone, the file would be refused for the block.
 *
 * `repair`: the one edit after which quick-uvm has nothing more against the key —
 * `clear` (the key goes) or `domains` (the other two do) — where there is one.
 */
export function agentBlockProblems(
  config: QuvmConfig | null | undefined,
  blocks: Record<string, QuvmConfig | null | undefined> | null | undefined
): WrittenBlockProblem[] {
  const agents: unknown = config?.agents;
  return (Array.isArray(agents) ? (agents as (QuvmAgent | null)[]) : []).flatMap((a, index): WrittenBlockProblem[] => {
    const block = a && typeof a === "object" ? agentBlock(a) : null;
    if (!a || block === null) {
      return [];
    }
    const at = { index, agent: String(a.name ?? "") };
    const p = agentBlockProblem(config, a, block, blocks);
    const domains = isComposition(config) && a.from_vip === undefined && (isText(a.clock) || isText(a.reset));
    if (domains && (!p || p.why === "reset-port" || p.why === "late")) {
      return [{ ...at, why: "domains", block, ...(p === null ? { repair: "domains" } : {}) }];
    }
    if (!p || p.why === "reset-port") {
      return [];
    }
    const clear = p.why === "no-composition" || (p.why === "combinational" && !domains);
    return [{ ...at, ...p, ...(clear ? { repair: "clear" } : {}) }];
  });
}

/** that problem in words: why the agent cannot run on the block */
export function agentBlockWhy(p: AgentBlockProblem): string {
  switch (p.why) {
    case "no-composition":
      return "this bench composes no block: every agent runs on its own clocks";
    case "unknown":
      return `there is no composed block "${p.block}"`;
    case "domains":
      return "the block already says which clock and reset the agent runs on, and the agent has a `clock:` / `reset:` of its own";
    case "nested":
      return "it is a composition itself, which has no single clock or reset";
    case "combinational":
      return "it is combinational, with no clock or reset of its own: it runs on the top's clock";
    case "own-reset":
      return `one of its own agents drives its reset "${p.port}", so the testbench top has none to give — remove the port from that agent in the block's configuration, with its \`reset_port:\` and an \`external: false\` under \`reset:\` where they are written (the top then drives the reset)`;
    case "reset-port":
      return `the agent has a port named "${p.port}", the block's reset, which its interface takes as an input — rename or remove the port first`;
    case "late":
      return `on its clock the agent would drive its pins ${p.pct}% of a period after the edge, and in whole ${p.unit} that is the full period of ${p.period}: one clock late — give the block's clock a smaller \`drive_offset_pct\``;
    case "vip-late":
      return `the VIP drives its pins ${p.skew} ${p.unit} after the clock edge, and the block's clock has a period of ${p.period} ${p.unit}: the pins would change a clock late or more — generate the VIP again for a clock like the block's, with the delay inside its period`;
  }
}

// ------------------------------------------------------------- constraints

/** what looks wrong in a constraint: `bracket` — one that has no partner;
 *  `name` — a word that is nothing this file knows */
export interface ConstraintDoubt {
  why: "bracket" | "name";
  what: string;
}

const PARTNER: Record<string, string> = { ")": "(", "]": "[", "}": "{" };

function unpaired(code: string): string | null {
  const open: string[] = [];
  for (const c of code) {
    if ("([{".includes(c)) {
      open.push(c);
    } else if (c in PARTNER && open.pop() !== PARTNER[c]) {
      return c;
    }
  }
  return open.pop() ?? null;
}

/** the names an enumeration or a struct (its members' included) brings: the values,
 *  and the typedefs quick-uvm writes for it — `<port>_e`, `<port>_t`, and
 *  `<port>_<member>_e` / `_t` for the members. False where a user type is among
 *  them — its values are not in this file */
function symbolsOf(port: Record<string, unknown>, names: Set<string>, path = String(port.name ?? "")): boolean {
  if (port.type !== undefined && port.type !== null) {
    return false;
  }
  if (port.enum && typeof port.enum === "object") {
    Object.keys(port.enum).forEach((label) => names.add(label));
    names.add(`${path}_e`);
  }
  const members = mappings<Record<string, unknown>>(port.struct);
  if (members.length) {
    names.add(`${path}_t`);
  }
  return members.every((m) => symbolsOf(m, names, `${path}_${String(m.name ?? "")}`));
}

/**
 * What looks like a slip in the constraint of a port, or null. quick-uvm copies
 * the text into the sequence item, where only the simulator reads it. This is NOT
 * a SystemVerilog parser, and it stays silent wherever a name may come from
 * somewhere else: an imported package, a user type (its values), a macro, a
 * member after `.`, a scoped name, a called function, a loop's own variable. What
 * is left — a word that is no field, value, parameter or keyword — is doubtful,
 * not refused: a marked section of the item may declare it.
 */
export function constraintDoubt(
  config: QuvmConfig | null | undefined,
  agent: QuvmAgent | undefined,
  constraint: unknown
): ConstraintDoubt | null {
  if (typeof constraint !== "string") {
    return null;
  }
  const code = svBlank(constraint);
  if (/[`\\]/.test(code)) {
    return null; // a macro's text, or an escaped identifier
  }
  const bracket = unpaired(code);
  if (bracket) {
    return { why: "bracket", what: bracket };
  }
  const imports: unknown = (config?.project as { imports?: unknown } | undefined)?.imports;
  if (!agent || agent.from_vip !== undefined || (Array.isArray(imports) ? imports.length > 0 : Boolean(imports))) {
    return null;
  }
  const known = new Set<string>(["this", "super", "std", "item"]);
  const own = agent as unknown as Record<string, unknown>;
  for (const a of mappings<QuvmAgent>(config?.agents)) {
    const mine = a === agent || a.name === agent.name;
    for (const side of ["inputs", "outputs", "inouts"] as const) {
      for (const p of mappings<Record<string, unknown>>(a.ports?.[side])) {
        if (!symbolsOf(p, known)) {
          return null;
        }
        if (mine && isText(p.name)) {
          [p.name, `${p.name}_o`, `${p.name}_oe`, `${p.name}_e`].forEach((n) => known.add(n));
        }
      }
    }
  }
  for (const key of ["fields", "parameters"]) {
    for (const f of mappings<Record<string, unknown>>(own[key])) {
      if (isText(f.name)) {
        known.add(f.name);
      }
    }
  }
  // the loop variables of `foreach (a[i, j])`, an iterator's own name
  for (const m of code.matchAll(/\bforeach\s*\(\s*[\w.$]+\s*\[([^\]]*)\]/g)) {
    m[1].split(",").forEach((v) => known.add(v.trim()));
  }
  for (const m of code.matchAll(/\.\s*\w+\s*\(\s*(\w+)\s*\)\s*with\b/g)) {
    known.add(m[1]);
  }
  const words = code
    .replace(/"[^"]*"/g, " ") // a string's text names nothing (`svBlank` leaves `_`)
    .replace(/\d*\s*'\s*[sS]?[bodhBODH]\s*[0-9a-fA-FxXzZ?_]+|'[01xXzZ]\b/g, " ") // 4'hF, '1
    .replace(/(?<![\w$])\d[\w.]*/g, " "); // 10, 1.5e3, 10ns
  for (const m of words.matchAll(/(?<![\w$])[A-Za-z_$][\w$]*/g)) {
    const word = m[0];
    const before = words.slice(0, m.index).trimEnd();
    const after = words.slice(m.index + word.length).trimStart();
    if (
      known.has(word) ||
      SV_KEYWORDS.has(word) ||
      word.startsWith("$") ||
      /^uvm_/i.test(word) ||
      before.endsWith(".") ||
      before.endsWith("::") ||
      after.startsWith("::") ||
      after.startsWith("(")
    ) {
      continue;
    }
    return { why: "name", what: word };
  }
  return null;
}

/** why a probe with `coverage` is refused in a `kind: selftest` */
export const SELFTEST_PROBE =
  "a selftest has no DUT to look into, so the probe's monitor would get no interface and the run would stop at its start";

/**
 * Coverage that nothing would collect, which quick-uvm 1.13.0 refuses (an older one
 * generates the bench without it): coverpoints written for an agent of a VIP, whose
 * collector is the VIP's own class, and a probe with `coverage` in a `kind: selftest`.
 */
export function deadCoverage(
  config: QuvmConfig | null | undefined
): { why: "vip" | "selftest"; name: string; at: (string | number)[] }[] {
  const out: { why: "vip" | "selftest"; name: string; at: (string | number)[] }[] = [];
  const coverage: unknown = config?.analysis?.coverage;
  const vips = new Set(mappings<QuvmAgent>(config?.agents).filter((a) => a.from_vip !== undefined).map((a) => a.name));
  (Array.isArray(coverage) ? coverage : []).forEach((entry, i) => {
    if (isRich(entry) && vips.has(entry.agent)) {
      out.push({ why: "vip", name: String(entry.agent), at: ["analysis", "coverage", i] });
    }
  });
  if (config?.kind === "selftest" && Array.isArray(config.probes)) {
    (config.probes as ({ name?: unknown; coverage?: unknown } | null)[]).forEach((p, i) => {
      if (p && typeof p === "object" && yes(p.coverage)) {
        out.push({ why: "selftest", name: String(p.name ?? ""), at: ["probes", i] });
      }
    });
  }
  return out;
}

/** that problem in words */
export function deadCoverageWhy(p: { why: string; name: string }): string {
  return p.why === "vip"
    ? `the coverpoints of agent "${p.name}" would not be generated: the agent comes from a VIP, and its collector is the VIP's own class — write them in the VIP's configuration, and only the agent's name here`
    : `probe "${p.name}" cannot have coverage: ${SELFTEST_PROBE} — remove \`coverage\`, or probe the bench of the DUT`;
}
