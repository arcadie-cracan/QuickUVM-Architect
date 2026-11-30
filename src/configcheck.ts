// The model<->YAML validations (docs/03) as a PURE core (no vscode) — testable
// in Node (scripts/test-configcheck.mjs). The function returns structured
// FINDINGS (kind + span + params + code), and the host (config.ts) maps
// them onto vscode.Diagnostic with the messages localized via l10n.t (D19:
// the visible strings stay in the host). NOTE (quick-uvm >= 1.0.0): the hybrid
// `subenvs` + `agents` is LEGAL now (boundary agents, H2) — the old
// hard "hybrid" diagnostic was REMOVED; do not reintroduce it.

import { Document, isMap, isScalar, isSeq, visit } from "yaml";
import type { ProjectModel } from "./model";
import { coveredAgent } from "./coverage";
import {
  agentFirstEffects,
  boundaryClockUndriven,
  compositionClockUnitMismatch,
  compositionIdleTests,
  compositionVseqNameClashes,
  replicasWherePackaged,
  replicatedAgents,
  doubledSemicolon,
  enumClashes,
  isCrossBlockSb,
  ownNamesBlocker,
  scoreboardNodeIds,
  sharedAgentNames,
  soleScoreboardOffFirst,
} from "./quickuvm";
import type { QuvmConfig } from "./quickuvm";
import { no, sequenceIssues } from "./sequences";

/** the prefix of the diagnostic code that carries the width quick-fix */
export const WIDTH_CODE = "quickuvm.width";
/** the prefix of the diagnostic code that carries the reset quick-fix
 *  (`quickuvm.reset-undriven:<repair>:<port>`, repair = external | clear) */
export const RESET_CODE = "quickuvm.reset-undriven";
/** the diagnostic code that carries the constraint quick-fix (no parameters:
 *  the repair strips every closing semicolon of the file in one edit) */
export const CONSTRAINT_CODE = "quickuvm.constraint-semicolon";
/** the prefix of the diagnostic code that carries the scoreboard quick-fix
 *  (`quickuvm.sb-source-not-first:<agent>`: the agent to move first) */
export const SB_FIRST_CODE = "quickuvm.sb-source-not-first";
/** the prefix of the diagnostic code that carries the shared-name quick-fix
 *  (`quickuvm.agent-name-shared:<agent>`: the agent to give its own names) */
export const AGENT_NAMES_CODE = "quickuvm.agent-name-shared";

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
  /** an analysis.coverage entry names no agent of this config — {agent} */
  | "cov-unknown-agent"
  /** the DUT's reset port is driven by nobody — {port, repair, why?}: `dut.reset`
   *  names a port, the single-reset mapping is not `external: true` and no agent
   *  declares the port. quick-uvm (1.1.0) accepts it, exits 0 and emits a tb_top
   *  that connects the DUT to `<first agent>_if_inst.<port>`, a signal that
   *  interface does not have — the bench does not elaborate. `repair` is what
   *  fixes it: `external` (the testbench top drives the reset) or `clear`
   *  (`dut.reset: ''`), the latter with `why`: `no-port` (the model's DUT has no
   *  such port) or `reset-port` (an agent drives the reset through `reset_port`,
   *  and quick-uvm refuses `external: true` next to it). Carries `code`. */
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
  /** the bench's only scoreboard, single-stream, reads an agent that is not the
   *  first — {sb, node?, named, agent, first, blocked?}. quick-uvm generates that
   *  scoreboard for the FIRST agent's transactions and connects the agent
   *  `source` names: exit 0, does not elaborate (QuickUVM#137). The repair moves
   *  the source agent first (`makeAgentFirst`) and travels in `code`; where the
   *  move itself would be refused (`blocked: 1` — a parameterized first agent)
   *  there is no `code` and the message names the other way out. A
   *  YAML-internal rule. */
  | "sb-source-not-first"
  /** the agents of a composition's top get no clock — {agents, blocks}, both
   *  comma-separated, on the first agent's name. quick-uvm 1.3.0 instantiates
   *  their interfaces on `clk` and declares that net only when a composed block
   *  is combinational; with every block clocked it is an undriven implicit
   *  wire: exit 0, a warning at elaboration, a test that never ends
   *  (`boundaryClockUndriven`; simulated). Needs `opts.blocks` — the host reads
   *  the blocks' files — and is silent when any block is unknown. No repair:
   *  the ways out are outside the YAML (a hand-declared `clk` in the generated
   *  top) or change the bench (no agents on the top). */
  | "boundary-clock-undriven"
  /** quick-uvm >= 1.4.0 refuses this composition's top — {what, names}: `idle`
   *  (`auto_virtual_sequences: false` leaves tests with nothing to start; the
   *  names are the tests), `vseq-name` (a declared virtual sequence named like
   *  another generated file; the names are the virtual sequences, blocks
   *  included through `opts.blocks`) or `clock-unit` (the top's `clock:` unit is
   *  not its clocked blocks'; names: `top`, `blocks`). The mutations refuse to
   *  WRITE the first two (`compGuarded`); this reports them where a removal,
   *  a passivation or a hand edit put them (review of #91). No repair. */
  | "composition-refused"
  /** `replicas` > 1 / `instances` where the env is packaged — {agent, where}:
   *  `packaged` (this bench's `layout: packaged`) or `composed` (a parent bench
   *  composes this block: every composed block is an env package, whatever its
   *  own layout — needs `opts.composedChild`). quick-uvm 1.4.0 refuses both
   *  (QuickUVM#125); 1.3.0 generated a bench that did not compile. On the agent's
   *  `replicas` / `instances` key. No repair: the way out is a choice. */
  | "replicas-packaged"
  /** two agents name one `interface` or one `sequence_item` — {agent, field,
   *  name, otherAgent, repair? | blocked, otherName?, caseOnly?}, on the LATER
   *  agent. quick-uvm writes one file per name, the second agent's over the
   *  first's: exit 0, does not compile (QuickUVM#138). `repair` is the agent
   *  `giveAgentOwnNames` can rename — the later one, or the EARLIER where the
   *  later's conventional names are taken (an entry copied ABOVE the original)
   *  — and travels in `code`; `blocked: 1` where neither can. `caseOnly`: the
   *  two spellings (`name`, `otherName`) differ by letter case — one file
   *  only where the file system ignores case, so an error there and a warning
   *  elsewhere (`opts.caseInsensitiveFs`); `field: "name"` is that for the
   *  agents' own names, with no repair. A YAML-internal rule. */
  | "agent-name-shared"
  /** a constraint that ends with `;` — {agent, port} for a port's `constraint:`,
   *  {agent, index} for an entry of the agent's `constraints:` list. quick-uvm
   *  appends the semicolon when it renders the item's constraint block, so the
   *  file's own makes `;;`: the configuration validates, `generate` exits 0 and
   *  the item does not compile (probed on quick-uvm 1.3.0, Xcelium `*E,ILLPRI`;
   *  QuickUVM#131). Only what the generator RENDERS is reported
   *  (`constraintSemicolons`). Carries `code`. A YAML-internal rule. */
  | "constraint-semicolon"
  /** two enumerations of one package declare the same value name — {agent,
   *  port, otherAgent, otherPort, values} (`values` joined with ", "): the
   *  later port and the earlier one, as a compiler reports a redeclaration.
   *  quick-uvm validates it and exits 0; the package does not compile
   *  (`enumClashes` in src/quickuvm.ts has the shapes, each compiled;
   *  QuickUVM#130). No repair: which side is renamed is the user's choice.
   *  With `composed: 1` it is a WARNING: two agents of a flat block config
   *  that a parent composes — only the block's standalone bench is flat.
   *  A YAML-internal rule. */
  | "enum-clash";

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

/** one constraint whose closing `;` quick-uvm would double */
export interface ConstraintSemicolon {
  agent: string;
  agentIndex: number;
  /** a port's `constraint:` — the port and its index in `ports.inputs` */
  port?: string;
  portIndex?: number;
  /** an entry of the agent's `constraints:` list */
  index?: number;
}

/**
 * The constraints of `cfg` whose own `;` the generator's would double
 * (`doubledSemicolon`: judged on the code, a closing comment is not code) AND
 * that quick-uvm renders — each probed on 1.3.0:
 *   - every string entry of an agent's `constraints:` list (rendered for an
 *     active and a passive agent alike);
 *   - the `constraint:` of a port in `ports.inputs` that is randomized. With
 *     `randomize` or `rand_mode` false (as the generator reads it: a YAML 1.1
 *     `no`, pydantic's `0` / `"f"`) the generator REFUSES the configuration
 *     for that reason, and it refuses a constraint on an output; a constraint
 *     on an inout is accepted and rendered nowhere. None of those is this
 *     finding: its message says what the generated class contains.
 * Trailing white space counts (`x != 0; ` is rendered `x != 0; ;`). Defensive:
 * it runs on every edit of a half-typed file.
 */
export function constraintSemicolons(cfg: QuvmConfig): ConstraintSemicolon[] {
  const ends = (v: unknown): boolean => typeof v === "string" && doubledSemicolon(v) >= 0;
  const out: ConstraintSemicolon[] = [];
  const agents: unknown[] = Array.isArray(cfg?.agents) ? cfg.agents : [];
  agents.forEach((raw, agentIndex) => {
    if (!raw || typeof raw !== "object") {
      return;
    }
    const a = raw as { name?: unknown; constraints?: unknown; ports?: { inputs?: unknown } | null };
    const agent = typeof a.name === "string" ? a.name : "";
    const inputs: unknown[] = Array.isArray(a.ports?.inputs) ? (a.ports?.inputs as unknown[]) : [];
    inputs.forEach((p, portIndex) => {
      if (!p || typeof p !== "object") {
        return;
      }
      const port = p as { name?: unknown; constraint?: unknown; randomize?: unknown; rand_mode?: unknown };
      if (ends(port.constraint) && !no(port.randomize) && !no(port.rand_mode)) {
        out.push({ agent, agentIndex, port: typeof port.name === "string" ? port.name : "", portIndex });
      }
    });
    (Array.isArray(a.constraints) ? a.constraints : []).forEach((c: unknown, index: number) => {
      if (ends(c)) {
        out.push({ agent, agentIndex, index });
      }
    });
  });
  return out;
}

/** The span of a yaml node ([start, valEnd] from range), or null. */
function spanOf(node: unknown): [number, number] | null {
  const r = (node as { range?: [number, number, number] } | null)?.range;
  return r ? [r[0], r[1]] : null;
}

/** The CST node of the agents[ai].ports[side][pi] port, for a precise span. */
function getPortNode(
  agentsNode: unknown,
  ai: number,
  side: "inputs" | "outputs",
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
    /** the generator runs where letter case does not tell two files apart
     *  (Windows, macOS): names that differ only by case are an error there */
    caseInsensitiveFs?: boolean;
    /** the composed blocks' configurations by subenv name, as far as the host
     *  could read them (`boundary-clock-undriven`) */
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

  const modelPorts = new Map((def?.ports ?? []).map((p) => [p.name, p.width]));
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
    for (const side of ["inputs", "outputs"] as const) {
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
          const declared = p.width ?? 1;
          if (typeof expected === "number" && expected !== declared) {
            findings.push({
              kind: "width-mismatch",
              span,
              severity: "warning",
              params: { port: p.name, declared, expected, agent: agentName },
              // the quick-fix reads the target from the code (config -> CodeAction)
              code: `${WIDTH_CODE}:${agentName}:${p.name}:${expected}`,
            });
          }
        }
      });
    }
  });

  // quick-uvm >= 1.0.0 REJECTS at generate a waived port that an agent
  // connects ("connected by agent ... Remove it from one side"), so
  // the diagnostic replicates the generator's wall: ERROR severity, not warning.
  for (const ignored of cfg.dut?.unverified_ports ?? []) {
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
  });
  // When the model KNOWS the DUT and it has no port of that name (typically the
  // key left to its `rst_n` default on a DUT without a reset, or a typo), the
  // generated top is just as broken — but `external: true` would not repair it
  // (the DUT has no such pin): the repair on offer is `dut.reset: ''`.
  // decision D28 — the sequences a gesture ELSEWHERE left unusable
  const agentIndex = (name: string): number =>
    (Array.isArray(cfg.agents) ? cfg.agents : []).findIndex((a) => a?.name === name);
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
  // the only scoreboard, single-stream, on an agent that is not the first: typed
  // with the first agent's item, connected to its source (QuickUVM#137)
  const offFirst = usesMerge ? null : soleScoreboardOffFirst(cfg);
  if (offFirst) {
    const entry = ydoc.getIn(["analysis", "scoreboards", offFirst.index], true);
    const drawn = scoreboardNodeIds(cfg)[offFirst.index];
    // the repair is offered only where the move is one quick-uvm accepts
    const blocked = agentFirstEffects(cfg, offFirst.source).blocker !== null;
    findings.push({
      kind: "sb-source-not-first",
      span: spanOf(isMap(entry) ? entry.get("source", true) : undefined) ?? spanOf(entry),
      severity: "error",
      params: {
        sb: offFirst.name ?? "sbd",
        named: offFirst.name ? 1 : 0,
        agent: offFirst.source,
        first: offFirst.first,
        ...(drawn ? { node: drawn.id.slice("sb:".length) } : {}),
        ...(blocked ? { blocked: 1 } : {}),
      },
      ...(blocked ? {} : { code: `${SB_FIRST_CODE}:${offFirst.source}` }),
    });
  }
  // a composition's own agents over blocks that are all clocked: their
  // interfaces sit on a `clk` the generator does not declare
  const noClock = usesMerge ? null : boundaryClockUndriven(cfg, opts.blocks);
  if (noClock) {
    const first = (cfg.agents ?? []).findIndex((a) => a?.name === noClock.agents[0]);
    findings.push({
      kind: "boundary-clock-undriven",
      span:
        spanOf(ydoc.getIn(["agents", first, "name"], true)) ?? spanOf(ydoc.getIn(["agents"], true)),
      severity: "error",
      params: { agents: noClock.agents.join(", "), blocks: noClock.blocks.join(", ") },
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
  }
  // two agents that name one interface / one sequence item: one file for the
  // two definitions (QuickUVM#138)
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
      severity: s.caseOnly && !opts.caseInsensitiveFs ? "warning" : "error",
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
  // a constraint with its own closing `;` — rendered `;;` (QuickUVM#131). Not
  // judged through a merge key either: the port may not be the one read here.
  for (const c of usesMerge ? [] : constraintSemicolons(cfg)) {
    const node =
      c.port !== undefined
        ? (ydoc.getIn(["agents", c.agentIndex, "ports", "inputs", c.portIndex, "constraint"], true) ??
          ydoc.getIn(["agents", c.agentIndex, "ports", "inputs", c.portIndex], true))
        : ydoc.getIn(["agents", c.agentIndex, "constraints", c.index], true);
    findings.push({
      kind: "constraint-semicolon",
      span: spanOf(node) ?? spanOf(ydoc.getIn(["agents", c.agentIndex], true)),
      severity: "error",
      params: {
        agent: c.agent,
        ...(c.port !== undefined ? { port: c.port } : { index: c.index ?? 0 }),
      },
      code: CONSTRAINT_CODE,
    });
  }
  // two enumerations of one package that share a value name (QuickUVM#130)
  for (const c of usesMerge ? [] : enumClashes(cfg)) {
    const portPath = ["agents", c.agentIndex, "ports", c.side, c.portIndex];
    // Two AGENTS of a flat block config that a parent bench composes: built
    // through the parent each agent has its own package and this compiles;
    // only the block's own standalone bench is flat. A warning that says so,
    // not an error on a bench that compiles (review finding, generated).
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
  const undriven = undrivenReset(cfg);
  if (undriven) {
    const noPort = Boolean(def) && !modelPorts.has(undriven.port);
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
 * The reset port nobody drives, or null. A YAML-internal rule (model or not),
 * replicating what quick-uvm 1.1.0 GENERATES rather than what it validates — it
 * validates nothing here (probed, Nov 2026):
 *
 *   - `dut.reset` absent defaults to `rst_n`; `''` means "no reset port";
 *   - a `reset:` LIST is always driven by tb_top (one generator per domain);
 *   - `reset: {external: true}` is driven by tb_top;
 *   - a port an agent declares (inputs / outputs / inouts) is wired to that
 *     agent's interface, which then has the signal.
 *
 * Deliberately silent where the generator wires no reset, or the YAML alone
 * cannot tell:
 *   - a combinational DUT — quick-uvm connects no reset at all and refuses
 *     `external: true` on it, so there is neither a dangling reference nor this
 *     repair (a hand-written `dut: {combinational: true}` with the key absent
 *     would otherwise be flagged for a port it does not have);
 *   - `kind: selftest` (a DUT-less top: no reset reference) and `kind: vip` (no
 *     top at all);
 *   - a PURE subsystem top (subenvs, no agents of its own) — it instantiates
 *     no DUT of its own, its `dut.reset` is ignored;
 *   - a bench with a `from_vip` agent — the referenced agent's ports live in
 *     the VIP manifest, not in this file.
 *
 * `repair` is `clear` when an agent has a `reset_port` (an agent-driven reset:
 * quick-uvm refuses `external: true` next to it, so the answer is
 * `dut.reset: ''`), `external` otherwise.
 */
export function undrivenReset(
  cfg: QuvmConfig
): { port: string; repair: "external" | "clear" } | null {
  const dut = cfg.dut;
  if (!dut?.name || dut.combinational === true) {
    return null;
  }
  if (cfg.kind === "selftest" || cfg.kind === "vip") {
    return null;
  }
  const port = dut.reset === undefined || dut.reset === null ? "rst_n" : dut.reset;
  if (typeof port !== "string" || !port) {
    return null;
  }
  const reset: unknown = cfg.reset;
  if (Array.isArray(reset)) {
    return null;
  }
  // `yes` / `on` are booleans to the generator's YAML 1.1 loader, strings to ours
  const external = (reset as { external?: unknown } | null | undefined)?.external;
  if (external === true || (typeof external === "string" && /^(true|yes|on|y)$/i.test(external))) {
    return null;
  }
  const agents = (Array.isArray(cfg.agents) ? cfg.agents : []).filter((a) => a && typeof a === "object");
  if (!agents.length && (Array.isArray(cfg.subenvs) ? cfg.subenvs : []).length) {
    return null;
  }
  let repair: "external" | "clear" = "external";
  for (const a of agents) {
    if (a.from_vip) {
      return null;
    }
    if (typeof a.reset_port === "string" && a.reset_port) {
      repair = "clear";
    }
    for (const side of ["inputs", "outputs", "inouts"] as const) {
      const list = a.ports?.[side];
      if (Array.isArray(list) && list.some((p) => p && p.name === port)) {
        return null;
      }
    }
  }
  return { port, repair };
}
