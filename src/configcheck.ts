// The model<->YAML validations (docs/03) as a PURE core (no vscode) — testable
// in Node (scripts/test-configcheck.mjs). The function returns structured
// FINDINGS (kind + span + params + code), and the host (config.ts) maps
// them onto vscode.Diagnostic with the messages localized via l10n.t (D19:
// the visible strings stay in the host). NOTE (quick-uvm >= 1.0.0): the hybrid
// `subenvs` + `agents` is LEGAL now (boundary agents, H2) — the old
// hard "hybrid" diagnostic was REMOVED; do not reintroduce it.

import { Document, isAlias, isMap, isScalar, isSeq, visit, type Pair } from "yaml";
import type { ProjectModel } from "./model";
import { coveredAgent, coverpointProblem, isRich } from "./coverage";
import {
  boundaryResetPortClashes,
  probedBlocks,
  probeNames,
  compositionClockUnitMismatch,
  compositionIdleTests,
  compositionVseqNameClashes,
  replicasRefusal,
  replicasWherePackaged,
  replicatedAgents,
  resetDriver,
  resetPortRefusals,
  enumClashes,
  isCrossBlockSb,
  latencyWithoutMonitor,
  portRefusals,
  portWidth,
  typeWidthClash,
  idleResetPort,
  clocksWithoutHalf,
  lateDrives,
  mappings,
  dutClockPorts,
  composesProbes,
  declaresKnobs,
  generatorAtLeast,
  generatorVersion,
  unlistedDutClock,
  ownNamesBlocker,
  scoreboardNodeIds,
  sharedAgentNames,
} from "./quickuvm";
import type { QuvmConfig, QuvmPort } from "./quickuvm";
import { isClockPort } from "./heuristics";
import {
  agentBlockProblems,
  benchNets,
  blocksWithoutAgent,
  busAgentProblem,
  constraintDoubt,
  deadCoverage,
  dutClockSources,
  enumProblem,
  idleBlockResets,
  scoreboardPortProblem,
} from "./refusals";
import { nameProblems } from "./membernames";
import { firstKnobKey, knobProblems } from "./knobs";
import { readAsBoolean } from "./yamlread";
import { no, refusedItems, sequenceIssues } from "./sequences";

/** the prefix of the diagnostic code that carries the width quick-fix */
export const WIDTH_CODE = "quickuvm.width";
/** the prefix of the diagnostic code that carries the reset quick-fix
 *  (`quickuvm.reset-undriven:<repair>:<port>`, repair = external | clear) */
export const RESET_CODE = "quickuvm.reset-undriven";
/** the prefix of the diagnostic code that carries the clock-port quick-fix
 *  (`quickuvm.clock-no-port:<port>`: the DUT port to connect the clock to) */
export const CLOCK_CODE = "quickuvm.clock-no-port";
/** the prefix of the diagnostic code that carries the shared-name quick-fix
 *  (`quickuvm.agent-name-shared:<agent>`: the agent to give its own names) */
export const AGENT_NAMES_CODE = "quickuvm.agent-name-shared";
/** the prefix of the diagnostic code that carries the quick-fix of an agent's
 *  `block:` (`quickuvm.agent-block:<agent>:<block>`: the block to write again — the
 *  agent's own `clock:` / `reset:` go with it —, or nothing: the key goes) */
export const AGENT_BLOCK_CODE = "quickuvm.agent-block";

export type FindingKind =
  /** dut.name does not exist in the current model — {module} */
  | "dut-missing"
  /** port claimed by two agents — {port, agent} (the first owner) */
  | "port-claimed"
  /** port that disappeared from the module — {port, dut}; also enters `orphans` */
  | "port-orphan"
  /** YAML width != model — {port, declared, expected}; carries `code` */
  | "width-mismatch"
  /** port both waived (dut.unverified_ports) and mapped to an agent — {port, agent};
   *  quick-uvm 1.0 rejects the combination at generate, so the severity is error */
  | "ignored-and-mapped"
  /** analysis.scoreboards[i].{source|monitor} names no agent of this config —
   *  {sb, field, agent}; quick-uvm refuses it only at generate (docs/08 R3) */
  | "sb-unknown-agent"
  /** a scoreboard has `max_latency` and no `monitor` — {sb, named, node?};
   *  quick-uvm 1.9.0 refuses it (`latencyWithoutMonitor`). On the key. The
   *  gestures no longer write it; a file of an older Architect may have it. */
  | "latency-needs-monitor"
  /** a test has `num_items` and starts no default sequence, the ones it counts
   *  for — {test, by}: `sequence` or `vseq` (`itemsUnread`); quick-uvm 1.9.0
   *  refuses it. In a block a parent composes (`opts.composedChild`) a warning:
   *  only the block's own bench is refused. */
  | "items-unread"
  /** `dut.clock` is none of the domains of a `clock:` list — {port, listed}
   *  (`unlistedDutClock`); quick-uvm 1.9.0 refuses it. No repair: the port's
   *  name, or the list's, is wrong, and only the RTL says which. */
  | "dut-clock-unlisted"
  /** a clock is connected to a port the model's DUT does not have — {port, dut,
   *  list?, repair?}: `dut.clock` of a single clock, or a domain's name under a
   *  `clock:` list (`dutClockPorts`). quick-uvm cannot see it (it never reads the
   *  RTL, and its own DUT stub has the port); the real DUT does not elaborate.
   *  `repair` (single clock only) is the one pin of the DUT named like a clock;
   *  with it the finding carries `code`. */
  | "clock-no-port"
  /** a port with something its direction, or the generated interface, does not
   *  allow — {agent, port, key, side} (`portRefusals`); quick-uvm 1.9.0 refuses
   *  it. On the key. The gestures do not write it. */
  | "port-refused"
  /** a written `width:` that the port's own built-in `type:` contradicts — {agent,
   *  port, type, bits, width} (`typeWidthClash`); refused by quick-uvm 1.13.0; an older one
   *  which loses bits. On the width. No repair: either may be the wrong one. */
  | "type-width"
  /** a sequence, test, scoreboard, port, probe, agent or class of the register model
   *  has a name that the generated class it is used in has already — {owner, name, why,
   *  by?, agent?, field?, old?, composed?} (`nameProblems`, src/membernames.ts).
   *  quick-uvm 1.13.0 refuses the configuration; `old: 1` (a warning): the installed
   *  one generates it, and the bench may not compile. `composed: 1` (a warning): only
   *  the tests of this block, which the bench that composes it does not generate. */
  | "name-taken"
  /** an active agent would drive its pins a full period late on this clock — {clock,
   *  agent, pct, period, unit, finer?, old?} (`lateDrives`). quick-uvm 1.13.0 refuses
   *  it; `old: 1` (a warning): an older one generates it. On the clock. */
  | "clock-late"
  /** coverage that nothing would collect — {why: vip|selftest, name, agent?, old?}
   *  (`deadCoverage`); quick-uvm 1.13.0 refuses it, `old: 1`: an older one leaves
   *  it out without a word. On the entry, or on the probe. */
  | "coverage-dead"
  /** a clock whose period is one unit of the timescale — {clock, unit, finer?, shared?}
   *  (`clocksWithoutHalf`): half of it is `#0`, and the simulation hangs at time 0.
   *  quick-uvm 1.12.0 generates it. On the period. */
  | "clock-period"
  /** an analysis.coverage entry names no agent of this config — {agent} */
  | "cov-unknown-agent"
  /** a coverpoint quick-uvm refuses — {agent, field, why, bits, bin?, value?}
   *  (`coverpointProblem`, src/coverage.ts): no bins on a field that gets no
   *  automatic ones, or a bin whose value the field cannot hold. On the
   *  coverpoint. No repair: which values to cover is the user's choice. */
  | "coverpoint-refused"
  /** a waived port (dut.unverified_ports) is a clock or a reset of the bench —
   *  {port, net: clock|reset} (`benchNets`); quick-uvm refuses it: the bench
   *  drives that port. Not said where an agent has the port too
   *  (`ignored-and-mapped`). Its repair stops the waiver. */
  | "waived-bench-net"
  /** an agent has the port on the wrong side for the design — {agent, port,
   *  side, dir}: driven where the DUT drives, sampled where the DUT reads, or a
   *  bidirectional pin as a plain one. quick-uvm does not read the RTL. */
  | "port-direction"
  /** `register_model.bus_agent` cannot carry the register accesses — {agent,
   *  why} (`busAgentProblem`). No repair: which agent is the user's choice. */
  | "bus-agent"
  /** an agent with `mode: responder` is passive — {agent}; quick-uvm refuses it */
  | "passive-responder"
  /** a clock is `source: dut` and cannot be — {clock, why, reset?}
   *  (`dutClockProblem`); quick-uvm refuses it. On the clock's `source`. */
  | "clock-source"
  /** an enumeration holds a value its port cannot, or one value twice — {agent,
   *  port, why, label, value, bits, other?} (`enumProblem`); quick-uvm refuses it */
  | "enum-refused"
  /** a scoreboard's match key / window names a port the agent at that end does
   *  not have — {sb, field, port, agent, node?} (`scoreboardPortProblem`) */
  | "scoreboard-port"
  /** the constraint of a port looks wrong — {agent, port, why, what}
   *  (`constraintDoubt`): a bracket with no partner, or a word that is nothing
   *  this file knows. A WARNING: quick-uvm copies the text into the sequence
   *  item, and only the simulator reads it. */
  | "constraint-suspect"
  /** the DUT's reset port is driven by nobody — {port, repair, why?}: `dut.reset`
   *  names a port, the single-reset mapping is not `external: true` and no agent
   *  declares the port. quick-uvm (1.1.0) accepts it, exits 0 and emits a tb_top
   *  that connects the DUT to `<first agent>_if_inst.<port>`, a signal that
   *  interface does not have — the bench does not elaborate. `repair` is what
   *  fixes it: `external` (the testbench top drives the reset) or `clear`
   *  (`dut.reset: ''`), the latter with `why`: `no-port` (the model's DUT has no
   *  such port) or `reset-port` (an agent drives the reset through `reset_port`,
   *  and quick-uvm refuses `external: true` next to it). Carries `code`.
   *  With `why: passive` ({port, agent}, `repair: none`, no code) an agent
   *  declares the port and every agent of the bench is passive: quick-uvm 1.9.0
   *  refuses it — a passive agent has no driver. */
  | "reset-undriven"
  /** a sequence QuickUVM will refuse at generate (decision D28) — {what, owner,
   *  agent, sequence, why, detail?}, the fields of `SequenceIssue`
   *  (src/sequences.ts): a test's `sequence:` selector or a virtual-sequence
   *  step that cannot run on its agent (the agent is gone, passive, a
   *  responder, replicated; the sequence is not in its library), or a library
   *  entry whose stepped field / nested step is no longer legal. The editor's
   *  own gestures do not write these; a gesture elsewhere can (an agent made
   *  passive, a stepped field given an enum). A YAML-internal rule. */
  | "sequence-unusable"
  /** quick-uvm >= 1.4.0 refuses this composition's top — {what, names}: `idle`
   *  (`auto_virtual_sequences: false` leaves tests with nothing to start; the
   *  names are the tests), `vseq-name` (a declared virtual sequence named like
   *  another generated file; the names are the virtual sequences, blocks
   *  included through `opts.blocks`) or `clock-unit` (the top's `clock:` unit is
   *  not its clocked blocks'; names: `top`, `blocks`), `block-probes` (a
   *  composed block's configuration has probes; names: the probes, `block`:
   *  the subenv — `probedBlocks`, 1.10.0 to 1.13.0), `block-no-agent` (a composed block's
   *  configuration has no agent yet; `block`, names: its file), `block-reset` /
   *  `block-reset-output` (nobody drives the reset of a composed block's DUT —
   *  `idleBlockResets`; `block`, `port`, names: the agent; quick-uvm 1.12.0
   *  generates it). The mutations refuse to
   *  WRITE the first two (`compGuarded`); this reports them where a removal,
   *  a passivation or a hand edit put them (review of #91). No repair. */
  | "composition-refused"
  /** an agent's `block:` that quick-uvm refuses — {agent, block, why, port?, pct?,
   *  skew?, period?, unit?, repair?, old?} (`AgentBlockWhy`, `agentBlockProblems`;
   *  its port named like the block's reset is `composition-refused`'s `reset-port`).
   *  On the key. `repair` where one edit is the only right one: `clear` (no block is
   *  composed, or this one has no clock: the agent is on the top's anyway) or
   *  `domains` (its `clock:` / `reset:` go: the block can take it). `old`: as
   *  `clock-late`'s. */
  | "agent-block-refused"
  /** this block has probes and another bench composes it (`opts.composedChild`)
   *  — {probes}: quick-uvm 1.10.0 to 1.13.0 refuse that composition. A warning: the
   *  block's own bench generates. On `probes:`. No repair: probe it from a
   *  configuration of its own, or do not compose it. */
  | "probes-composed"
  /** `replicas` > 1 / `instances` where the env is packaged — {agent, where}:
   *  `packaged` (this bench's `layout: packaged`) or `composed` (a parent bench
   *  composes this block: every composed block is an env package, whatever its
   *  own layout — needs `opts.composedChild`). quick-uvm 1.4.0 refuses both
   *  (QuickUVM#125); 1.3.0 generated a bench that did not compile. On the agent's
   *  `replicas` / `instances` key. No repair: the way out is a choice. */
  | "replicas-packaged"
  /** an agent with `replicas` > 1 breaks a rule of quick-uvm 1.6.0's
   *  `validate_replicas` other than the packaged layout's — {agent, why}
   *  (`ReplicasWhy`): the bench's only agent, no domain lists, a top-driven
   *  reset, no inouts, no coverage, plain scoreboards (`replicasRefusal`). On
   *  the agent's `replicas` key. No repair: the way out is a choice. Found by
   *  the validation checklist of Dec 2026 (B3.3). */
  | "replicas-refused"
  /** an agent's `reset_port` that quick-uvm 1.6.0 refuses — {agent, why}
   *  (`ResetPortWhy`): not one of its input ports, next to
   *  `reset: {external: true}`, next to domain lists, or a
   *  `reset_port_active_low` without `reset_port` (`resetPortRefusals`). On
   *  that key. No repair. Found by the checklist of Dec 2026 (C3.6). */
  | "reset-port-refused"
  /** two agents name one `interface` or one `sequence_item` — {agent, field,
   *  name, otherAgent, repair? | blocked, otherName?, caseOnly?}, on the LATER
   *  agent. quick-uvm writes one file per name, so the two are one file, and
   *  it refuses the configuration (since 1.6.0; QuickUVM#138). `repair` is the agent
   *  `giveAgentOwnNames` can rename — the later one, or the EARLIER where the
   *  later's conventional names are taken (an entry copied ABOVE the original)
   *  — and travels in `code`; `blocked: 1` where neither can. `caseOnly`: the
   *  two spellings (`name`, `otherName`) differ by letter case — one file
   *  where the file system ignores case, and refused by quick-uvm on every
   *  platform (it was a warning off Windows and macOS while the generator
   *  wrote two files there); `field: "name"` is that for the agents' own
   *  names, with no repair. A YAML-internal rule. */
  | "agent-name-shared"
  /** two enumerations of one package declare the same value name — {agent,
   *  port, otherAgent, otherPort, values} (`values` joined with ", "): the
   *  later port and the earlier one, as a compiler reports a redeclaration.
   *  quick-uvm refuses the configuration (since 1.6.0; `enumClashes` in
   *  src/quickuvm.ts has the shapes; QuickUVM#130). No repair: which side is
   *  renamed is the user's choice. With `composed: 1` it is a WARNING: two
   *  agents of a flat block config that a parent composes — only the block's
   *  standalone bench is flat, and only that one is refused.
   *  A YAML-internal rule. */
  | "enum-clash"
  /** `analysis:` holds something that is not a mapping and not a null — {what}:
   *  `string`, `empty-string`, `list`, `empty-list` or `value`. quick-uvm
   *  refuses the configuration (a model-type error; probed on 1.4.0, Dec
   *  2026): `""` and `[]` too, which read as "nothing" here. A null in any
   *  spelling (`analysis:`, `~`, an anchored one, an alias of one) is implicit
   *  mode and is not this finding. On the value, and on the Env box. No
   *  repair: a mapping (declared, nothing wired) and no key (implicit, the
   *  inferred pair) are different benches — the add gestures make it a
   *  mapping when it is empty. A YAML-internal rule. */
  | "analysis-not-mapping"
  /** a declared configuration field (`knobs:`), or a value a test or a run of the
   *  regression gives to one, that quick-uvm refuses — the `KnobProblem` of
   *  src/knobs.ts without its place (`knobWhy` says it in words). No repair: a field is
   *  its author's to correct, and so is a value. */
  | "knob-refused"
  /** the file has the key `knobs:` (or a `knob.<address>` plusarg) and quick-uvm is older
   *  than 1.14.0 and refuses it — {version} —, or it is not known which one is installed
   *  (a warning, {}). The only finding then: the fields are not judged. */
  | "knobs-version";

export interface Finding {
  kind: FindingKind;
  /** [start, end) in the text; null = the start of the document */
  span: [number, number] | null;
  severity: "error" | "warning";
  params: Record<string, string | number>;
  /** the code carrying the quick-fix (`quickuvm.width:agent:port:latime`) */
  code?: string;
}

export interface CheckResult {
  findings: Finding[];
  /** the agent ports that disappeared from the model (graceful invalidation) */
  orphans: string[];
}

/** The span of a yaml node ([start, valEnd] from range), or null. */
function spanOf(node: unknown): [number, number] | null {
  const r = (node as { range?: [number, number, number] } | null)?.range;
  return r ? [r[0], r[1]] : null;
}

/** The span of what stands at `path` in the configuration as it is READ (through the
 *  aliases, a key of `enum:` by the name it has there), or of its key; of the nearest
 *  thing above it where the file has nothing there. */
function spanAt(ydoc: Document, path: (string | number)[], onKey = false): [number, number] | null {
  let node: unknown = ydoc.contents;
  let found = spanOf(node);
  for (const [i, step] of path.entries()) {
    const at: unknown = isAlias(node) ? node.resolve(ydoc) : node;
    let pair: Pair | undefined;
    if (isMap(at)) {
      pair = at.items.find(
        ({ key }) => isScalar(key) && (String(key.value) === step || (key.source !== undefined && readAsBoolean(key.source) === step))
      );
    }
    node = pair ? pair.value : isSeq(at) ? at.items[Number(step)] : undefined;
    const key = spanOf(pair?.key);
    const span = onKey && i === path.length - 1 && key ? key : spanOf(node);
    // (a key with nothing after it has an empty value: the key is what can be shown)
    found = (span && span[1] > span[0] ? span : (key ?? span)) ?? found;
    if (node === undefined || node === null) {
      break;
    }
  }
  return found;
}

/** The CST node of the agents[ai].ports[side][pi] port, for a precise span. */
function getPortNode(
  agentsNode: unknown,
  ai: number,
  side: "inputs" | "outputs" | "inouts",
  pi: number
): unknown {
  if (!isSeq(agentsNode)) {
    return undefined;
  }
  const agent = agentsNode.items[ai];
  if (!isMap(agent)) {
    return undefined;
  }
  const list = agent.getIn(["ports", side]);
  return isSeq(list) ? list.items[pi] : undefined;
}

/** The model<->YAML validations; findings order = the historical emission order. */
/**
 * `cfg` with its containers in the SHAPE the checks walk: the lists are lists
 * of mappings (a junk entry becomes `{}`, so indices — the spans — are kept),
 * `dut` / `analysis` / an agent's `ports` are mappings. The host calls
 * `checkConfig` on every edit, with whatever the parser returned for a file
 * being typed: `agents: 5`, a bare `-` under `subenvs:` or `scoreboards:`,
 * `unverified_ports: 5` each threw somewhere below and stopped the diagnostics
 * of the whole file (review finding; `shapeError` reports those shapes to the
 * diagram, it does not stop this call).
 */
function shaped(cfg: QuvmConfig): QuvmConfig {
  const isObj = (v: unknown): v is Record<string, unknown> =>
    Boolean(v) && typeof v === "object" && !Array.isArray(v);
  const objs = (v: unknown): Record<string, unknown>[] =>
    Array.isArray(v) ? v.map((e) => (isObj(e) ? e : {})) : [];
  const c = isObj(cfg) ? cfg : {};
  const dut = isObj(c.dut) ? c.dut : undefined;
  const analysis = isObj(c.analysis) ? c.analysis : undefined;
  return {
    ...c,
    dut: dut && {
      ...dut,
      unverified_ports: Array.isArray(dut.unverified_ports)
        ? dut.unverified_ports.filter((p) => typeof p === "string")
        : undefined,
    },
    agents: objs(c.agents).map((a) => {
      const ports = isObj(a.ports) ? a.ports : undefined;
      return {
        ...a,
        ports: ports && {
          ...ports,
          ...Object.fromEntries(
            ["inputs", "outputs", "inouts"].filter((k) => k in ports).map((k) => [k, objs(ports[k])])
          ),
        },
      };
    }),
    subenvs: c.subenvs === undefined ? undefined : objs(c.subenvs),
    analysis: analysis && {
      ...analysis,
      ...("scoreboards" in analysis ? { scoreboards: objs(analysis.scoreboards) } : {}),
      ...("coverage" in analysis
        ? { coverage: Array.isArray(analysis.coverage) ? analysis.coverage : [] }
        : {}),
    },
  } as QuvmConfig;
}

export function checkConfig(
  ydoc: Document,
  rawCfg: QuvmConfig,
  model: ProjectModel | undefined,
  /** `composedChild`: the file is a block config another bench composes
   *  (`subenvs[].config`) — the host knows, the file does not say */
  opts: {
    composedChild?: boolean;
    /** the composed blocks' configurations by subenv name, as far as the host
     *  could read them (`composition-refused`: the clock unit, the names) */
    blocks?: Record<string, QuvmConfig | null | undefined>;
  } = {}
): CheckResult {
  const cfg = shaped(rawCfg);
  const findings: Finding[] = [];
  const orphans: string[] = [];
  const dutName = cfg.dut?.name;
  const def = model && dutName ? model.modules[dutName] : undefined;

  if (model && dutName && !def) {
    findings.push({
      kind: "dut-missing",
      span: spanOf(ydoc.getIn(["dut", "name"], true)),
      severity: "warning",
      params: { module: dutName },
    });
  }

  // YAML merge keys (`<<: *common`) are resolved by the generator's loader and
  // not by this parser: an agent that takes its library through one looks
  // empty here. Judging such a file would raise errors on a configuration
  // that generates — it is not judged (the whole extension reads merge keys
  // this way; a finding with a repair must not be built on that).
  // Read from the NODES — a key `<<`, in a block or a flow mapping. The first
  // cut tested `ydoc.toString()`, which THROWS on a document with a syntax
  // error ("Document with errors cannot be stringified"): the host calls this
  // on every edit, so a half-typed file stopped the diagnostics altogether.
  let usesMerge = false;
  visit(ydoc, {
    Pair(_key, pair) {
      if (isScalar(pair.key) && pair.key.value === "<<") {
        usesMerge = true;
        return visit.BREAK;
      }
      return undefined;
    },
  });
  const modelPorts = new Map((def?.ports ?? []).map((p) => [p.name, p.width]));
  const modelDirs = new Map((def?.ports ?? []).map((p) => [p.name, p.dir]));
  const claimedBy = new Map<string, string>();
  const agentsNode = ydoc.getIn(["agents"]);
  // (a file being typed: `agents: 5`, a bare `-` entry, `inputs: 5`, a null
  // port — the host calls this on every edit, and a throw here stops the
  // diagnostics of the whole file)
  const agents = Array.isArray(cfg.agents) ? cfg.agents : [];

  agents.forEach((agent, ai) => {
    const agentName = agent?.name;
    if (!agentName) {
      return;
    }
    for (const side of ["inputs", "outputs", "inouts"] as const) {
      const ports = agent.ports?.[side];
      const list = Array.isArray(ports) ? ports : [];
      list.forEach((p, pi) => {
        if (!p?.name) {
          return;
        }
        const span = spanOf(getPortNode(agentsNode, ai, side, pi));

        const prev = claimedBy.get(p.name);
        if (prev && prev !== agentName) {
          findings.push({
            kind: "port-claimed",
            span,
            severity: "error",
            params: { port: p.name, agent: prev },
          });
        } else {
          claimedBy.set(p.name, agentName);
        }

        if (def && !modelPorts.has(p.name)) {
          orphans.push(p.name);
          findings.push({
            kind: "port-orphan",
            span,
            severity: "warning",
            // `agent` does not appear in the l10n message, but the status
            // decorations (decosFromFindings, src/status.ts) target the agent block
            params: { port: p.name, dut: dutName ?? "", agent: agentName },
          });
        } else if (def) {
          const expected = modelPorts.get(p.name);
          const declared = portWidth(p); // null: not a number this file says
          if (typeof expected === "number" && declared !== null && expected !== declared) {
            // (a width its own `type:` contradicts is not one click away: `setAgentPortWidth`)
            const typed = !typeWidthClash(p) && typeWidthClash({ ...p, width: expected });
            findings.push({
              kind: "width-mismatch",
              span,
              severity: "warning",
              params: { port: p.name, declared, expected, agent: agentName, ...(typed ? { type: typed.type } : {}) },
              // the quick-fix reads the target from the code (config -> CodeAction)
              ...(typed ? {} : { code: `${WIDTH_CODE}:${agentName}:${p.name}:${expected}` }),
            });
          }
          // `inputs` are the pins the bench drives, `outputs` the ones it samples
          const dir = modelDirs.get(p.name);
          if (
            side === "inputs" ? dir === "out" || dir === "inout" : side === "outputs" && (dir === "in" || dir === "inout")
          ) {
            findings.push({
              kind: "port-direction",
              span,
              severity: "warning",
              params: { port: p.name, agent: agentName, side, dir: String(dir) },
            });
          }
        }
      });
    }
  });

  // quick-uvm >= 1.0.0 REJECTS at generate a waived port that an agent
  // connects ("connected by agent ... Remove it from one side"), so
  // the diagnostic replicates the generator's wall: ERROR severity, not warning.
  const nets = usesMerge ? new Map<string, string>() : benchNets(cfg);
  for (const ignored of cfg.dut?.unverified_ports ?? []) {
    if (!claimedBy.has(ignored) && nets.has(ignored)) {
      findings.push({
        kind: "waived-bench-net",
        span: spanOf(ydoc.getIn(["dut", "unverified_ports"], true)),
        severity: "error",
        params: { port: ignored, net: nets.get(ignored) ?? "" },
      });
    }
    if (claimedBy.has(ignored)) {
      findings.push({
        kind: "ignored-and-mapped",
        span: spanOf(ydoc.getIn(["dut", "unverified_ports"], true)),
        severity: "error",
        params: { port: ignored, agent: claimedBy.get(ignored) ?? "" },
      });
    }
  }
  // docs/08 R3 — analysis endpoints that name no agent of THIS config. quick-uvm
  // refuses them, but only at generate; here the scoreboard / coverage box gets a
  // broken input stub and an error badge, with the repair one click away. The
  // cross-block endpoints (`<subenv>.<agent>`) live in other files — not checked.
  const agentNames = new Set(
    agents.map((a) => a?.name).filter((n): n is string => Boolean(n))
  );
  const subenvNames = new Set(
    (cfg.subenvs ?? []).map((s) => s.name).filter((n): n is string => Boolean(n))
  );
  const sbsNode = ydoc.getIn(["analysis", "scoreboards"]);
  const sbIds = scoreboardNodeIds(cfg);
  (cfg.analysis?.scoreboards ?? []).forEach((sb, i) => {
    if (isCrossBlockSb(sb, subenvNames)) {
      return;
    }
    const node = isSeq(sbsNode) ? sbsNode.items[i] : undefined;
    for (const field of ["source", "monitor"] as const) {
      const agent = sb[field];
      if (agent && !agentNames.has(agent)) {
        const drawn = sbIds[i];
        findings.push({
          kind: "sb-unknown-agent",
          span: spanOf(isMap(node) ? node.get(field, true) : undefined) ?? spanOf(node),
          severity: "error",
          // `sb` names the entry for the message; `node` is the diagram id of the
          // box (the ONE scheme, `#n` on repeated names; absent when the entry is
          // not drawn); `named` says whether a by-name repair can target it
          params: {
            sb: sb.name ?? "sbd",
            field,
            agent,
            named: sb.name ? 1 : 0,
            ...(drawn ? { node: drawn.id.slice("sb:".length) } : {}),
          },
        });
      }
    }
  });
  const covNode = ydoc.getIn(["analysis", "coverage"]);
  (cfg.analysis?.coverage ?? []).forEach((entry, i) => {
    const agent = coveredAgent(entry);
    if (agent && !agentNames.has(agent)) {
      findings.push({
        kind: "cov-unknown-agent",
        span: spanOf(isSeq(covNode) ? covNode.items[i] : undefined),
        severity: "error",
        params: { agent },
      });
    }
    const points = usesMerge || !isRich(entry) ? [] : entry.coverpoints;
    (Array.isArray(points) ? points : []).forEach((cp, k) => {
      const bad = coverpointProblem(agents.find((a) => a?.name === agent), cp);
      if (bad) {
        findings.push({
          kind: "coverpoint-refused",
          span:
            spanOf(ydoc.getIn(["analysis", "coverage", i, "coverpoints", k], true)) ??
            spanOf(isSeq(covNode) ? covNode.items[i] : undefined),
          severity: "error",
          params: {
            agent: agent ?? "",
            field: cp.field ?? "",
            why: bad.why,
            bits: bad.bits,
            ...(bad.value !== undefined ? { value: bad.value, bin: bad.bin ?? "" } : {}),
          },
        });
      }
    });
  });
  // When the model KNOWS the DUT and it has no port of that name (typically the
  // key left to its `rst_n` default on a DUT without a reset, or a typo), the
  // generated top is just as broken — but `external: true` would not repair it
  // (the DUT has no such pin): the repair on offer is `dut.reset: ''`.
  // decision D28 — the sequences a gesture ELSEWHERE left unusable
  const agentIndex = (name: string): number =>
    (Array.isArray(cfg.agents) ? cfg.agents : []).findIndex((a) => a?.name === name);
  for (const i of usesMerge ? [] : latencyWithoutMonitor(cfg)) {
    const sb = cfg.analysis?.scoreboards?.[i];
    const node = isSeq(sbsNode) ? sbsNode.items[i] : undefined;
    const drawn = sbIds[i];
    const twins = (cfg.analysis?.scoreboards ?? []).filter((s) => s?.name === sb?.name).length;
    findings.push({
      kind: "latency-needs-monitor",
      span: spanOf(isMap(node) ? node.get("max_latency", true) : undefined) ?? spanOf(node),
      severity: "error",
      params: {
        sb: sb?.name ?? "sbd",
        named: sb?.name && twins === 1 ? 1 : 0,
        ...(drawn ? { node: drawn.id.slice("sb:".length) } : {}),
      },
    });
  }
  (!usesMerge && Array.isArray(cfg.tests) ? cfg.tests : []).forEach((t, i) => {
    const by = t?.name ? refusedItems(cfg, t) : null;
    if (by) {
      findings.push({
        kind: "items-unread",
        span: spanOf(ydoc.getIn(["tests", i, "num_items"], true)) ?? spanOf(ydoc.getIn(["tests", i], true)),
        severity: opts.composedChild ? "warning" : "error",
        params: { test: String(t.name), by, ...(opts.composedChild ? { composed: 1 } : {}) },
      });
    }
  });
  if (!usesMerge) {
    (cfg.analysis?.scoreboards ?? []).forEach((sb, i) => {
      const bad = scoreboardPortProblem(cfg, sb);
      if (bad) {
        const drawn = sbIds[i];
        const at = ["analysis", "scoreboards", i];
        findings.push({
          kind: "scoreboard-port",
          span: spanOf(ydoc.getIn([...at, bad.field], true)) ?? spanOf(ydoc.getIn(at, true)),
          severity: "error",
          params: {
            sb: sb.name ?? "sbd",
            field: bad.field,
            port: bad.port,
            agent: bad.agent,
            ...(drawn ? { node: drawn.id.slice("sb:".length) } : {}),
          },
        });
      }
    });
    for (const c of dutClockSources(cfg)) {
      const at = Array.isArray(cfg.clock) ? ["clock", c.index, "source"] : ["clock", "source"];
      findings.push({
        kind: "clock-source",
        span: spanOf(ydoc.getIn(at, true)) ?? spanOf(ydoc.getIn(["clock"], true)),
        severity: "error",
        params: {
          clock: c.name,
          why: c.problem.why,
          ...(c.problem.reset !== undefined ? { reset: c.problem.reset } : {}),
        },
      });
    }
    const bus = busAgentProblem(cfg);
    if (bus) {
      findings.push({
        kind: "bus-agent",
        span: spanOf(ydoc.getIn(["register_model", "bus_agent"], true)),
        severity: "error",
        params: { agent: bus.agent, why: bus.why },
      });
    }
    agents.forEach((a, ai) => {
      if (!a?.name || a.from_vip !== undefined) {
        return;
      }
      if (a.mode === "responder" && no(a.active)) {
        findings.push({
          kind: "passive-responder",
          span: spanOf(ydoc.getIn(["agents", ai, "active"], true)),
          severity: "error",
          params: { agent: a.name },
        });
      }
      for (const side of ["inputs", "outputs", "inouts"] as const) {
        (a.ports?.[side] ?? []).forEach((p, pi) => {
          const path = ["agents", ai, "ports", side, pi];
          const at = (key: string): [number, number] | null =>
            spanOf(ydoc.getIn([...path, key], true)) ??
            spanOf(ydoc.getIn(path, true)) ??
            spanOf(ydoc.getIn(["agents", ai], true));
          const about = { agent: String(a.name), port: String(p.name ?? "") };
          const bad = side === "inouts" ? null : enumProblem(p);
          if (bad) {
            findings.push({
              kind: "enum-refused",
              span: at("enum"),
              severity: "error",
              params: {
                ...about,
                why: bad.why,
                label: bad.label,
                value: bad.value,
                bits: bad.bits,
                ...(bad.other !== undefined ? { other: bad.other } : {}),
              },
            });
          }
          const doubt = constraintDoubt(cfg, a, p.constraint);
          if (doubt) {
            findings.push({
              kind: "constraint-suspect",
              span: at("constraint"),
              severity: "warning",
              params: { ...about, why: doubt.why, what: doubt.what },
            });
          }
        });
      }
    });
  }
  for (const [i, a] of usesMerge ? [] : (cfg.agents ?? []).entries()) {
    for (const side of ["inputs", "outputs"] as const) {
      const list: unknown = a?.ports?.[side];
      for (const [j, p] of (Array.isArray(list) ? (list as (QuvmPort | null)[]) : []).entries()) {
        const clash = typeWidthClash(p);
        if (clash) {
          findings.push({
            kind: "type-width",
            span: spanOf(ydoc.getIn(["agents", i, "ports", side, j, "width"], true)),
            severity: generatorAtLeast(1, 13) ? "error" : "warning",
            params: { agent: a.name ?? "", port: p?.name ?? "", ...clash },
          });
        }
      }
    }
  }
  for (const p of usesMerge ? [] : nameProblems(cfg)) {
    const old = !generatorAtLeast(1, 13);
    const composed = opts.composedChild === true && (p.why === "test" || p.why === "started");
    const node = ydoc.getIn(p.at, true);
    findings.push({
      kind: "name-taken",
      span: spanOf(isMap(node) ? (node.get(p.owner === "sequence" && p.why === "handle" && p.at[0] === "virtual_sequences" ? "sequence" : "name", true) ?? node) : node) ?? spanOf(node) ?? spanOf(ydoc.getIn(p.at.slice(0, 2), true)),
      severity: old || composed ? "warning" : "error",
      params: {
        owner: p.owner,
        name: p.name,
        why: p.why,
        ...(p.by ? { by: p.by } : {}),
        ...(p.of ? { of: p.of } : {}),
        ...(p.agent ? { agent: p.agent } : {}),
        ...(p.field ? { field: p.field } : {}),
        // the box of the diagram: two scoreboards may have one name
        ...(p.owner === "scoreboard" ? { node: /^sb:(.*)/.exec(scoreboardNodeIds(cfg)[Number(p.at[2])]?.id ?? "")?.[1] ?? "" } : {}),
        ...(old ? { old: 1 } : {}),
        ...(composed ? { composed: 1 } : {}),
      },
    });
  }
  // the declared configuration fields and their values (the RAW file: `shaped` drops the
  // entries of a wrong shape, which are what quick-uvm refuses)
  const knobKey = usesMerge ? null : firstKnobKey(rawCfg);
  if (knobKey && !declaresKnobs()) {
    const version = generatorVersion();
    findings.push({
      kind: "knobs-version",
      span: spanAt(ydoc, knobKey, true),
      severity: version ? "error" : "warning",
      params: version ? { version } : {},
    });
  } else {
    for (const p of usesMerge ? [] : knobProblems(rawCfg, opts.blocks)) {
      if (p.why === "word" && p.by === "agent" && p.name === "env") {
        continue; // `name-taken` says it, fields or not
      }
      const { at, onKey, ...rest } = p;
      const params: Finding["params"] = {};
      for (const [key, v] of Object.entries(rest)) {
        if (v !== undefined && v !== false) {
          params[key] = v === true ? 1 : v;
        }
      }
      findings.push({ kind: "knob-refused", span: spanAt(ydoc, at, onKey), severity: "error", params });
    }
  }
  for (const p of usesMerge ? [] : portRefusals(cfg)) {
    const path = ["agents", p.agentIndex, "ports", p.side, p.portIndex];
    const key = p.key === "not-random" ? "constraint" : p.key === "reset-held" ? (p.by ?? "randomize") : p.key === "dut-clock" ? "name" : p.key;
    findings.push({
      kind: "port-refused",
      span: spanOf(ydoc.getIn([...path, key], true)) ?? spanOf(ydoc.getIn(path, true)) ?? spanOf(ydoc.getIn(["agents", p.agentIndex], true)),
      severity: "error",
      params: { agent: p.agent, port: p.port, key: p.key, side: p.side, ...(p.by ? { by: p.by } : {}) },
    });
  }
  for (const c of usesMerge ? [] : clocksWithoutHalf(cfg, opts)) {
    const at = Array.isArray(cfg.clock) ? ["clock", c.index] : ["clock"];
    findings.push({
      kind: "clock-period",
      span: spanOf(ydoc.getIn([...at, "period"], true)) ?? spanOf(ydoc.getIn(at, true)),
      severity: "error",
      params: { clock: c.name, unit: c.unit, ...(c.finer ? { finer: c.finer } : {}), ...(c.shared ? { shared: 1 } : {}) },
    });
  }
  const old: Record<string, number> = generatorAtLeast(1, 13) ? {} : { old: 1 };
  for (const c of usesMerge ? [] : lateDrives(cfg, opts)) {
    const at = Array.isArray(cfg.clock) ? ["clock", c.index] : ["clock"];
    findings.push({
      kind: "clock-late",
      span: spanOf(ydoc.getIn([...at, "drive_offset_pct"], true)) ?? spanOf(ydoc.getIn(at, true)),
      severity: old.old ? "warning" : "error",
      params: { clock: c.name, agent: c.agent, pct: c.pct, period: c.period, unit: c.unit, ...(c.finer ? { finer: c.finer } : {}), ...old },
    });
  }
  for (const c of usesMerge ? [] : deadCoverage(cfg)) {
    findings.push({
      kind: "coverage-dead",
      span: spanOf(ydoc.getIn(c.at, true)),
      severity: old.old ? "warning" : "error",
      params: { why: c.why, name: c.name, ...(c.why === "vip" ? { agent: c.name } : {}), ...old },
    });
  }
  const unlisted = usesMerge ? null : unlistedDutClock(cfg);
  if (unlisted) {
    findings.push({
      kind: "dut-clock-unlisted",
      span: spanOf(ydoc.getIn(["dut", "clock"], true)),
      severity: "error",
      params: { port: unlisted.port, listed: unlisted.listed.join(", ") },
    });
  }
  // a clock on a port the DUT does not have: renaming a domain, or typing the
  // name, writes it without a word (the validation of Dec 2026)
  const clockPorts = usesMerge || !def ? [] : dutClockPorts(cfg);
  for (const port of new Set(clockPorts)) {
    if (modelPorts.has(port)) {
      continue;
    }
    const domain = Array.isArray(cfg.clock)
      ? (cfg.clock as ({ name?: unknown } | null)[]).findIndex((c) => c?.name === port)
      : -1;
    const source = (cfg.clock as { source?: unknown } | undefined)?.source === "dut" ? "out" : "in";
    const pins = domain < 0 ? (def?.ports ?? []).filter((p) => isClockPort(p, source)) : [];
    const repair = pins.length === 1 ? pins[0].name : undefined;
    findings.push({
      kind: "clock-no-port",
      span:
        spanOf(ydoc.getIn(domain < 0 ? ["dut", "clock"] : ["clock", domain, "name"], true)) ??
        spanOf(ydoc.getIn(["dut", "name"], true)),
      severity: "error",
      params: { port, dut: dutName ?? "", ...(domain < 0 ? {} : { list: 1 }), ...(repair ? { repair } : {}) },
      ...(repair ? { code: `${CLOCK_CODE}:${repair}` } : {}),
    });
  }
  for (const issue of usesMerge ? [] : sequenceIssues(cfg)) {
    const ai = agentIndex(issue.agent);
    const node =
      issue.what === "test"
        ? (ydoc.getIn(["tests", issue.index, "sequence"], true) ?? ydoc.getIn(["tests", issue.index], true))
        : issue.what === "vseq"
          ? (ydoc.getIn(["virtual_sequences", issue.index, "body", issue.step ?? 0], true) ??
            ydoc.getIn(["virtual_sequences", issue.index], true))
          : // an aliased library has no entry of its own under the agent
            (ydoc.getIn(["agents", ai, "sequences", issue.index], true) ??
            ydoc.getIn(["agents", ai, "sequences"], true) ??
            ydoc.getIn(["agents", ai], true));
    findings.push({
      kind: "sequence-unusable",
      span: spanOf(node),
      severity: "error",
      params: {
        what: issue.what,
        owner: issue.owner,
        agent: issue.agent,
        sequence: issue.sequence,
        why: issue.why,
        ...(issue.detail !== undefined ? { detail: issue.detail } : {}),
      },
    });
  }
  // replicas / instances where the env is packaged (QuickUVM#125): this bench's
  // layout, or a parent that composes it
  if (!usesMerge) {
    const packaged = new Set(replicasWherePackaged(cfg));
    const composed = opts.composedChild ? replicatedAgents(cfg) : [];
    for (const agent of new Set([...packaged, ...composed])) {
      const at = (cfg.agents ?? []).findIndex((a) => a?.name === agent);
      const node = ydoc.getIn(["agents", at, "replicas"], true) ?? ydoc.getIn(["agents", at, "instances"], true);
      findings.push({
        kind: "replicas-packaged",
        span: spanOf(node) ?? spanOf(ydoc.getIn(["agents", at, "name"], true)),
        severity: "error",
        params: { agent, where: composed.includes(agent) ? "composed" : "packaged" },
      });
    }
  }
  // the other rules of quick-uvm's `validate_replicas` (the checklist of Dec
  // 2026, B3.3): `replicas` next to a second agent was written without a word
  if (!usesMerge) {
    const refusal = replicasRefusal(rawCfg);
    // (an agent with no name is refused by the generator for that, first)
    if (refusal && refusal.agent && !replicasWherePackaged(cfg).includes(refusal.agent)) {
      const at = refusal.index;
      findings.push({
        kind: "replicas-refused",
        span:
          spanOf(ydoc.getIn(["agents", at, "replicas"], true)) ??
          spanOf(ydoc.getIn(["agents", at, "name"], true)),
        severity: "error",
        params: { agent: refusal.agent, why: refusal.why },
      });
    }
  }
  // an agent-driven reset quick-uvm refuses (the checklist of Dec 2026, C3.6)
  if (!usesMerge) {
    for (const r of resetPortRefusals(cfg)) {
      const key = r.why === "active-low" ? "reset_port_active_low" : "reset_port";
      findings.push({
        kind: "reset-port-refused",
        span:
          spanOf(ydoc.getIn(["agents", r.index, key], true)) ??
          spanOf(ydoc.getIn(["agents", r.index, "name"], true)),
        severity: "error",
        params: { agent: r.agent, why: r.why },
      });
    }
  }
  // quick-uvm >= 1.4.0 refuses these on a composition's top; the walls of the
  // mutations do not see a removal or a passivation (review of #91)
  if (!usesMerge) {
    const idle = compositionIdleTests(cfg);
    if (idle.length) {
      findings.push({
        kind: "composition-refused",
        span: spanOf(ydoc.getIn(["auto_virtual_sequences"], true)),
        severity: "error",
        params: { what: "idle", names: idle.join(", ") },
      });
    }
    for (const name of compositionVseqNameClashes(cfg, opts.blocks)) {
      const at = (cfg.virtual_sequences ?? []).findIndex((v) => v?.name === name);
      findings.push({
        kind: "composition-refused",
        span: spanOf(ydoc.getIn(["virtual_sequences", at, "name"], true)),
        severity: "error",
        params: { what: "vseq-name", names: name },
      });
    }
    const unit = compositionClockUnitMismatch(cfg, opts.blocks);
    if (unit) {
      findings.push({
        kind: "composition-refused",
        span: spanOf(ydoc.getIn(["clock"], true)),
        severity: "error",
        params: { what: "clock-unit", names: `${unit.top}, ${unit.blocks}` },
      });
    }
    // quick-uvm >= 1.8.0: a boundary agent's port named like the reset its
    // interface takes (QuickUVM#145) — the overlay keeps the top's reset pins
    // out of the gestures; a hand-written port, or blocks given a reset later,
    // land here
    for (const c of boundaryResetPortClashes(cfg, opts.blocks)) {
      findings.push({
        kind: "composition-refused",
        span:
          spanOf(ydoc.getIn(["agents", c.index, "ports", c.list, c.at, "name"], true)) ??
          spanOf(ydoc.getIn(["agents", c.index, "name"], true)),
        severity: "error",
        params: { what: "reset-port", names: c.agent, port: c.port, block: c.block ?? "" },
      });
    }
    const names = mappings<{ name?: unknown }>(cfg.agents).map((a) => a.name);
    for (const { index, agent, block, why, repair: one, ...rest } of agentBlockProblems(cfg, opts.blocks)) {
      // (agents of one name: the edit would take the first)
      const repair = names.filter((n) => n === agent).length === 1 ? one : undefined;
      const before = (why === "late" || why === "vip-late") && !generatorAtLeast(1, 13);
      findings.push({
        kind: "agent-block-refused",
        span: spanOf(ydoc.getIn(["agents", index, "block"], true)) ?? spanOf(ydoc.getIn(["agents", index], true)),
        severity: before ? "warning" : "error",
        params: { agent, block, why, ...rest, ...(repair ? { repair } : {}), ...(before ? { old: 1 } : {}) },
        ...(repair ? { code: `${AGENT_BLOCK_CODE}:${agent}:${repair === "clear" ? "" : block}` } : {}),
      });
    }
  }
  // what "Create subenv" writes is a block with no agent yet: quick-uvm refuses
  // the composition, in words that name neither the block nor its file
  for (const b of usesMerge ? [] : blocksWithoutAgent(cfg, opts.blocks)) {
    findings.push({
      kind: "composition-refused",
      span:
        spanOf(ydoc.getIn(["subenvs", b.index, "config"], true)) ??
        spanOf(ydoc.getIn(["subenvs", b.index], true)),
      severity: "error",
      params: { what: "block-no-agent", names: b.file, block: b.block },
    });
  }
  // (where this composition is a block itself, a connection above may feed the port)
  for (const b of usesMerge || opts.composedChild ? [] : idleBlockResets(cfg, opts.blocks)) {
    findings.push({
      kind: "composition-refused",
      span: spanOf(ydoc.getIn(["subenvs", b.index], true)),
      severity: "error",
      params: { what: b.why === "passive" ? "block-reset" : "block-reset-output", names: b.agent, block: b.block, port: b.port },
    });
  }
  // probes and a composition (quick-uvm 1.10.0 to 1.13.0), said on both files
  if (!usesMerge) {
    for (const b of probedBlocks(cfg, opts.blocks)) {
      findings.push({
        kind: "composition-refused",
        span:
          spanOf(ydoc.getIn(["subenvs", b.index, "config"], true)) ??
          spanOf(ydoc.getIn(["subenvs", b.index], true)),
        severity: "error",
        params: { what: "block-probes", names: b.probes.join(", "), block: b.block },
      });
    }
    const probes = opts.composedChild && !composesProbes() ? probeNames(cfg) : [];
    if (probes.length) {
      findings.push({
        kind: "probes-composed",
        span: spanOf(ydoc.getIn(["probes"], true)),
        severity: "warning",
        params: { probes: probes.join(", ") },
      });
    }
  }
  // two agents that name one interface / one sequence item: one file for the
  // two definitions, which quick-uvm refuses (QuickUVM#138)
  for (const s of usesMerge ? [] : sharedAgentNames(cfg)) {
    const node =
      ydoc.getIn(["agents", s.agentIndex, s.field], true) ?? ydoc.getIn(["agents", s.agentIndex], true);
    // the repair renames ONE agent's shared names: the later one, or the
    // earlier where the later's conventional names are taken
    const repair =
      s.field === "name"
        ? undefined
        : [s.agent, s.otherAgent].find((a) => ownNamesBlocker(cfg, a) === null);
    findings.push({
      kind: "agent-name-shared",
      span: spanOf(node),
      severity: "error",
      params: {
        agent: s.agent,
        field: s.field,
        name: s.name,
        otherAgent: s.otherAgent,
        ...(s.caseOnly ? { otherName: s.otherName, caseOnly: 1 } : {}),
        ...(repair ? { repair } : { blocked: 1 }),
      },
      ...(repair ? { code: `${AGENT_NAMES_CODE}:${repair}` } : {}),
    });
  }
  // `analysis:` that quick-uvm refuses as a whole: read on the RAW value — the
  // shaped copy drops it (it reads as implicit there); an alias is resolved by
  // the parser
  const rawAnalysis: unknown = (rawCfg as { analysis?: unknown } | null | undefined)?.analysis;
  if (
    rawAnalysis !== undefined &&
    rawAnalysis !== null &&
    (typeof rawAnalysis !== "object" || Array.isArray(rawAnalysis))
  ) {
    // (an empty value — `!!str` — has a zero-length range: the key's instead)
    const value = spanOf(ydoc.get("analysis", true));
    const pair = isMap(ydoc.contents)
      ? ydoc.contents.items.find((p) => isScalar(p.key) && p.key.value === "analysis")
      : undefined;
    findings.push({
      kind: "analysis-not-mapping",
      span: value && value[1] > value[0] ? value : (spanOf(pair?.key) ?? value),
      severity: "error",
      params: {
        what: Array.isArray(rawAnalysis)
          ? rawAnalysis.length
            ? "list"
            : "empty-list"
          : rawAnalysis === ""
            ? "empty-string"
            : typeof rawAnalysis === "string" && !/^(y|n|yes|no|on|off|true|false)$/i.test(rawAnalysis)
              ? "string"
              : "value",
      },
    });
  }
  // two enumerations of one package that share a value name (QuickUVM#130)
  for (const c of usesMerge ? [] : enumClashes(cfg)) {
    const portPath = ["agents", c.agentIndex, "ports", c.side, c.portIndex];
    // Two AGENTS of a flat block config that a parent bench composes: built
    // through the parent each agent has its own package and this compiles;
    // only the block's own standalone bench is flat, and only that one
    // quick-uvm refuses. A warning that says so, not an error on a bench that
    // compiles (review finding, generated).
    const viaParent = opts.composedChild === true && c.agentIndex !== c.otherAgentIndex;
    findings.push({
      kind: "enum-clash",
      span:
        spanOf(ydoc.getIn([...portPath, "enum"], true)) ??
        spanOf(ydoc.getIn(portPath, true)) ??
        spanOf(ydoc.getIn(["agents", c.agentIndex], true)),
      severity: viaParent ? "warning" : "error",
      params: {
        agent: c.agent,
        port: c.port,
        otherAgent: c.otherAgent,
        otherPort: c.otherPort,
        values: c.values.join(", "),
        ...(viaParent ? { composed: 1 } : {}),
      },
    });
  }
  const passive = usesMerge || opts.composedChild ? null : passiveResetAgent(cfg);
  if (passive) {
    findings.push({
      kind: "reset-undriven",
      span: spanOf(ydoc.getIn(["dut", "reset"], true)) ?? spanOf(ydoc.getIn(["dut", "name"], true)),
      severity: "error",
      params: { port: passive.port, agent: passive.agent, repair: "none", why: "passive" },
    });
  }
  const idle = usesMerge || passive ? null : idleResetPort(cfg);
  // (another block may feed a passive agent's port: `idleBlockResets`, on the top)
  if (idle && !(opts.composedChild && idle.why === "passive")) {
    findings.push({
      kind: "reset-undriven",
      span:
        spanOf(ydoc.getIn(["agents", idle.agentIndex, "ports", idle.side, idle.portIndex], true)) ??
        spanOf(ydoc.getIn(["dut", "reset"], true)),
      severity: "error",
      params: { port: idle.port, agent: idle.agent, repair: "none", why: idle.why === "passive" ? "beside" : "output" },
    });
  }
  const undriven = undrivenReset(cfg);
  const noPort = Boolean(undriven && def) && !modelPorts.has(undriven?.port ?? "");
  // a reset the top drives (written, or an `external` left unset — inferred
  // since quick-uvm 1.2.0, so by every supported one) is a problem only on a
  // port the DUT does not have: tb_top connects it, and the bench does not
  // elaborate
  if (undriven && (noPort || !undriven.topDriven)) {
    const repair = noPort ? "clear" : undriven.repair;
    findings.push({
      kind: "reset-undriven",
      span:
        spanOf(ydoc.getIn(["dut", "reset"], true)) ??
        spanOf(ydoc.getIn(["dut", "name"], true)),
      severity: "error",
      params: {
        port: undriven.port,
        repair,
        ...(repair === "clear" ? { why: noPort ? "no-port" : "reset-port" } : {}),
      },
      code: `${RESET_CODE}:${repair}:${undriven.port}`,
    });
  }
  return { findings, orphans };
}

/**
 * (Beside an agent that drives: `idleResetPort`, src/quickuvm.ts.)
 * The agent whose port is the DUT's reset on a bench where EVERY agent is
 * passive, or null: nothing drives that reset, and quick-uvm 1.9.0 refuses the
 * bench (`_check_passive_reset`; until then the tests ran on an unreset DUT). A
 * block its parent composes is not asked — "Wire connections" makes such a
 * block's agents passive because another block drives the port — and neither is
 * a bench with a VIP agent (its ports are in the manifest).
 */
export function passiveResetAgent(cfg: QuvmConfig): { port: string; agent: string } | null {
  const agents = (Array.isArray(cfg.agents) ? cfg.agents : []).filter((a) => a && typeof a === "object");
  if (
    (cfg.kind ?? "bench") !== "bench" ||
    (Array.isArray(cfg.subenvs) && cfg.subenvs.length > 0) ||
    !agents.length ||
    agents.some((a) => a.from_vip !== undefined || !no(a.active)) ||
    resetDriver(cfg) !== "agent"
  ) {
    return null;
  }
  const port = String(cfg.dut?.reset ?? "rst_n");
  const owner = agents.find((a) =>
    [a.ports?.inputs, a.ports?.outputs, a.ports?.inouts].some(
      (l) => Array.isArray(l) && l.some((p) => p?.name === port)
    )
  );
  return { port, agent: owner?.name ?? "" };
}

/**
 * The DUT's reset, where it may be a problem — or null. Who drives it is
 * `resetDriver` (src/quickuvm.ts), the generator's own rule (quick-uvm 1.4.0's,
 * re-probed Dec 2026; `test:e2e` asks the installed generator for it):
 *
 *   - `topDriven`: the top drives it — `reset: {external: true}`, or an
 *     `external` left UNSET that nobody else can drive (since 1.2.0,
 *     QuickUVM#119; the generated bench is byte for byte the `external: true`
 *     one, under a clock list too). The caller reports it only where the DUT
 *     has no such port: tb_top connects it, and the bench does not elaborate.
 *     Until 1.4.0 became the minimum every unset `external` was reported here
 *     (1.1.0 referenced a signal nobody declared);
 *   - otherwise nobody drives it, and quick-uvm REFUSES the configuration
 *     ("driven by nobody"): an `external` written false, or a `reset_port`
 *     agent driving another port — `repair` is `clear` next to a `reset_port`
 *     (quick-uvm refuses `external: true` there), `external` otherwise.
 *
 * Silent where the generator neither wires nor refuses a reset, or the YAML
 * alone cannot tell: no reset (`dut.reset: ''`, a combinational DUT), a reset
 * LIST, a port an agent declares; `kind: selftest` / `vip` (no DUT of its own /
 * no top); a subsystem top (it instantiates its leaves' DUTs); a bench with a
 * `from_vip` agent (the agent's ports live in the VIP manifest); and a bench
 * with no agent yet, which the generator does not refuse for its reset.
 */
export function undrivenReset(
  cfg: QuvmConfig
): { port: string; repair: "external" | "clear"; topDriven?: true } | null {
  const dut = cfg.dut;
  if (!dut?.name || cfg.kind === "selftest" || cfg.kind === "vip") {
    return null;
  }
  if (Array.isArray(cfg.subenvs) && cfg.subenvs.length > 0) {
    return null;
  }
  const agents = (Array.isArray(cfg.agents) ? cfg.agents : []).filter((a) => a && typeof a === "object");
  if (agents.some((a) => a.from_vip)) {
    return null;
  }
  const driver = resetDriver(cfg);
  if (driver !== "top" && driver !== "undriven") {
    return null;
  }
  const port = dut.reset === undefined || dut.reset === null ? "rst_n" : String(dut.reset);
  if (driver === "top") {
    return { port, repair: "external", topDriven: true };
  }
  // the generator refuses only a bench with agents (`undriven_reset`)
  if (!agents.length) {
    return null;
  }
  const viaPort = agents.some((a) => typeof a.reset_port === "string" && a.reset_port);
  return { port, repair: viaPort ? "clear" : "external" };
}
