// The verification view's scene (phase 3b — docs/05): pure function QuvmConfig ->
// FLAT PER LEVEL scene, without DOM, testable in Node
// (scripts/test-tbscene.mjs).
//
// Model (the user's decision, Jul. 2026): detailing by levels, like
// Symbol/Schematic at RTL. Each level shows its blocks as UML BOXES
// (stereotype + text compartments with internal structure), interconnected,
// with boundary flags for the connections that cross the level.
// Double-click on a block with structure (`drill`) descends to its level:
//   ""            (testbench)  -> DUT + Env
//   "env"                      -> agents, scoreboards, coverage, vsqr, subenvs, probes
//   "agent:<name>"             -> sequencer / driver / monitor with interconnections
// The subenvs show UML info; their drill (`config:<name>`) asks the host to
// open the child config with the default editor (docs/05).
//
// Fail-soft construction: the YAML entries that reference nonexistent agents are
// drawn as much as possible; the authoritative validation stays in ConfigService.

import { coveredAgent } from "../coverage";
import {
  compositionForbids,
  isCrossBlockSb,
  scoreboardNodeIds,
} from "../quickuvm";
import type { QuvmAgent, QuvmConfig, QuvmScoreboard } from "../quickuvm";
import { inferredComponents } from "../resolved";
import type { ResolvedConfig } from "../resolved";
import { sequencerOf, shownTest, testsOf, testStart, vipKey } from "../teststart";
import type { TestStart } from "../teststart";

// quick-uvm >= 1.0.0: the cross-block scoreboards NO longer have their own key
// `subenv_scoreboards` — they are `analysis.scoreboards` entries with
// qualified endpoints `<subenv>.<agent>`. The local/cross separation decides what is drawn
// as `sb:` (in Env) and what as `xsb:` (at the testbench level).
/** The agents with a coverage collector. An `analysis.coverage` entry is either a
 *  BARE agent name or a RICH `{agent, coverpoints…}` mapping (docs/07 P3b) — reading
 *  the list as strings would label the node `[object Object]`. */
function coveredAgents(config: QuvmConfig): string[] {
  const names = (config.analysis?.coverage ?? [])
    .map((c) => coveredAgent(c))
    .filter((n): n is string => Boolean(n));
  return [...new Set(names)];
}

function subenvNameSet(config: QuvmConfig): Set<string> {
  return new Set(
    (config.subenvs ?? [])
      .map((s) => s.name)
      .filter((n): n is string => Boolean(n))
  );
}
function localSbs(config: QuvmConfig): QuvmScoreboard[] {
  const names = subenvNameSet(config);
  return (config.analysis?.scoreboards ?? []).filter(
    (s) => s.source && !isCrossBlockSb(s, names)
  );
}
function crossSbs(config: QuvmConfig): QuvmScoreboard[] {
  const names = subenvNameSet(config);
  return (config.analysis?.scoreboards ?? []).filter((s) =>
    isCrossBlockSb(s, names)
  );
}
import type { SceneNodeKind } from "./scene";

/** a UML compartment: optional title + text lines */
export interface TbCompartment {
  title?: string;
  items: string[];
  /** per line: `lit` = the shown test gives it stimulus, `idle` = it does not */
  marks?: ("lit" | "idle" | null)[];
}

/** port on a TB block's boundary */
/**
 * The canonical UVM glyph of a TLM port (UVM 1.2 User's Guide, docs/08 R2):
 * `port` = square on the producer (seq_item_port), `export` = circle on the
 * consumer (seq_item_export, analysis export/imp), `analysis` = diamond on the
 * monitor/agent (analysis port). Verification engineers learned this vocabulary
 * from Accellera, Doulos and Verification Academy; the view speaks it instead of
 * a text suffix. null = not a TLM port (an interface, a sequencer reference).
 */
/** `signal` (docs/08 R11): a composed block's signal-level port (a `connections`
 *  endpoint), drawn as a small filled square — not a TLM glyph, but it gives
 *  the port a hotspot so a wire can start or land on it */
export type PortGlyph = "port" | "export" | "analysis" | "signal";

export interface TbPort {
  id: string;
  port: string;
  side: "WEST" | "EAST";
  label: string;
  iface: boolean;
  note: string | null;
  /** the canonical TLM glyph drawn at the stub's tip (R2); null = none */
  glyph: PortGlyph | null;
  /** docs/08 R3 — the input points at an agent that does not exist: drawn as a
   *  broken stub (dashed, red X), the box keeps its badge and its repairs */
  broken?: boolean;
}

/**
 * docs/08 R13 — an inline widget on a box: the two or three fields a bench is
 * tuned by, ON the canvas (ComfyUI's node widgets, Simulink's on-canvas tuning).
 * `toggle` flips (`active`), `cycle` steps through a short enumeration (`match`),
 * `number` opens a small editor (`max_latency`). A click sends the SAME host
 * action the Properties panel would (`editAgent` / `editScoreboard` with
 * `{name, field, value}`), so the two stay in sync through the YAML. Only on a
 * SELECTED box (the accidental-edit rule of the research), never on a ghost.
 */
export interface TbWidget {
  field: "active" | "match" | "max_latency";
  kind: "toggle" | "cycle" | "number";
  /** the text drawn in the pill, value included (`match: in_order`) */
  label: string;
  /** the current value as the action would send it; "" = unset */
  value: string;
  /** toggle/cycle: the value a click sends */
  next?: string;
  action: "editAgent" | "editScoreboard";
  /** the config entry the action names */
  name: string;
  /** what the click will do beyond the obvious (a tooltip): e.g. the `match`
   *  step to in_order drops the `match_key` (the setScoreboardField cascade) */
  hint?: string;
}

/** docs/08 R18 — a block worth collapsing: one with something below its header.
 *  The ONE predicate behind the C key, the context menu and the inspector. */
export function canCollapse(n: TbNode): boolean {
  return n.compartments.length > 0 || (n.widgets?.length ?? 0) > 0;
}

/** a level's block: UML box with compartments; `drill` = the descent's focus */
export interface TbNode {
  id: string;
  kind: SceneNodeKind;
  label: string;
  stereotype: string | null;
  compartments: TbCompartment[];
  ports: TbPort[];
  /** the level's focus on double-click (block with structure); null = leaf */
  drill: string | null;
  tooltip: string;
  /** docs/08 R13 — the inline widgets drawn under the compartments */
  widgets?: TbWidget[];
  /** the generator supplies this component, the config does not mention it (implicit
   *  mode). Drawn as a GHOST, and not editable/deletable — there is nothing in the
   *  YAML to edit or delete. See `src/resolved.ts`. */
  inferred?: boolean;
}

/** boundary flag: a connection that crosses the level (like `<port>` at RTL) */
export interface TbBoundary {
  id: string;
  label: string;
  side: "WEST" | "EAST";
  iface: boolean;
  note: string | null;
  /** the direction relative to the level, deduced from edges: `in` = only source (the data
   *  ENTERS the diagram), `out` = only target (the data EXITS), `inout` = both
   *  (bidirectional interface). The flag shows it through the tip's orientation. */
  dir?: "in" | "out" | "inout";
  /** the canonical TLM glyph at the flag's anchor (R2); null = none */
  glyph?: PortGlyph | null;
}

export interface TbEdge {
  id: string;
  net: string | null;
  /** the name to show, where `net` is only an id: an interface as the YAML names it */
  name?: string;
  kind: "wire" | "iface" | "ref";
  source: string;
  sourcePort: string | null;
  target: string;
  targetPort: string | null;
  /** wired by the generator, not by the config — drawn as a ghost with its node */
  inferred?: boolean;
}

export interface TbScene {
  viewId: string;
  /** the current level: the focus + the crumbs for the breadcrumb */
  focus: string;
  breadcrumb: { label: string; focus: string }[];
  nodes: TbNode[];
  boundary: TbBoundary[];
  edges: TbEdge[];
  /** the testbench level: the test on screen (null = the bench has none) */
  test?: TbTest | null;
}

/**
 * The test shown at the testbench level: a FRAME around the environment it builds
 * and the sequence it starts (UVM creates it with `run_test`, next to the modules:
 * it holds the Env, not the DUT). One at a time, as one runs per simulation.
 * It is not a node: it has no place of its own, its box is its members' (D26).
 */
export interface TbTest {
  id: string;
  name: string;
  /** quick-uvm's default `test1`: the file declares no test */
  inferred: boolean;
  /** what is around: node ids */
  members: string[];
  /** every test of the bench, for the selector */
  names: string[];
  /** a test that starts no sequence says so in the frame */
  note: string | null;
}

/** the node of the sequence the shown test starts. ONE id for every test, so that
 *  its place (and its wire's) is the user's whichever test is on screen */
export const STIMULUS_ID = "stimulus";
export const testId = (name: string): string => `test:${name}`;

// ------------------------------------------------------------- helpers

function port(
  nodeId: string,
  p: string,
  side: "WEST" | "EAST",
  label: string,
  opts?: { iface?: boolean; note?: string | null; glyph?: PortGlyph; broken?: boolean }
): TbPort {
  return {
    id: `${nodeId}.${p}`,
    port: p,
    side,
    label,
    iface: opts?.iface ?? false,
    note: opts?.note ?? null,
    glyph: opts?.glyph ?? null,
    ...(opts?.broken ? { broken: true } : {}),
  };
}

function boundary(
  id: string,
  label: string,
  side: "WEST" | "EAST",
  iface = false,
  note: string | null = null,
  glyph: PortGlyph | null = null
): TbBoundary {
  return { id, label, side, iface, note, glyph };
}

/**
 * De-duplicates a name shown at BOTH ends of an edge. An interface (`pkt_if`) or
 * a TLM item (`seq_item`) is ONE thing, but the two facing ports each carry its
 * name; when the blocks sit close the two labels reach into the gap and collide
 * ("pkt_ifpkt_if"). We keep the name on the SOURCE port (the data's origin) and
 * blank the target's — the edge's arrow still shows the direction. Boundary
 * flags are untouched (they are not node ports and already name it once,
 * centered), so the Env level's `<if>` hexagon is unaffected.
 *
 * Between the DUT and the Env the DUT's end keeps it: an interface is instantiated in
 * the testbench top, so its name stays outside the test drawn around the Env (D37) —
 * at the Env's end it lay across the test's border.
 */
function dedupeEdgeLabels(nodes: TbNode[], edges: TbEdge[]): void {
  const byId = new Map<string, TbPort>();
  for (const n of nodes) {
    for (const p of n.ports) {
      byId.set(p.id, p);
    }
  }
  for (const e of edges) {
    if (!e.sourcePort || !e.targetPort) {
      continue;
    }
    const s = byId.get(e.sourcePort);
    const t = byId.get(e.targetPort);
    if (s && t && s.label && s.label === t.label) {
      (e.target === "dut" ? s : t).label = "";
    }
  }
}

/**
 * The line under a scoreboard's name. A scoreboard without a monitor is
 * SINGLE-STREAM: what it observes is compared with what its predictor makes
 * of it, and there is no matching ORDER to speak of — `match` is a fact of the
 * two-stream comparison. The box said `in_order` there too, a word no step of
 * a tutorial explained (the student walk, Dec 2026). A `match` WRITTEN on a
 * single-stream entry is shown after it — `in_order`, which quick-uvm accepts
 * there, and `out_of_order`, which it refuses: the diagram hides no key of the
 * file (the first cut hid the legal one — review).
 */
function sbSub(sb: QuvmScoreboard): string {
  const parts: string[] = sb.monitor
    ? [sb.match ?? "in_order"]
    : ["single-stream", ...(typeof sb.match === "string" && sb.match ? [sb.match] : [])];
  if (sb.match_key) {
    parts.push(`key=${sb.match_key}`);
  }
  if (sb.max_latency !== undefined && sb.max_latency !== null) {
    parts.push(`latency≤${sb.max_latency}`);
  }
  return parts.join(" · ");
}

const agentId = (name: string): string => `agent:${name}`;
/** the interface as the YAML names it; the ids keep the agent's name */
const ifaceName = (a: { name?: string; interface?: string }): string =>
  typeof a.interface === "string" && a.interface ? a.interface : `${a.name}_if`;
const subId = (name: string): string => `sub:${name}`;

/** docs/08 R13 — the widgets of a NAMED local scoreboard: match and latency
 *  are two-stream facts (a monitor), so a single-stream entry gets none; an
 *  unnamed entry cannot be edited by name (`setScoreboardField`) — none either */
function sbWidgets(sb: QuvmScoreboard, id: string, composed: boolean): TbWidget[] {
  // a duplicate name (`sb:x#2`) would edit the FIRST entry of that name: none
  if (!sb.name || !sb.monitor || id.includes("#")) {
    return [];
  }
  const match = sb.match ?? "in_order";
  // On a composition a scoreboard is in-order and has no latency bound
  // (`compositionForbids`): a pill whose click the host would refuse is not
  // drawn. One that shows such a value (hand-written) stays — its click is the
  // way back.
  const pills: TbWidget[] = [
    {
      field: "match",
      kind: "cycle",
      // the key is shown WITH the mode: the cascade of setScoreboardField deletes
      // it on the step to in_order, and nothing else on the canvas showed it
      label: `match: ${match}${sb.match_key ? ` (${sb.match_key})` : ""}`,
      value: match,
      next: match === "in_order" ? "out_of_order" : "in_order",
      action: "editScoreboard",
      name: sb.name,
      hint:
        match === "out_of_order" && sb.match_key
          ? `in_order drops match_key: ${sb.match_key}`
          : undefined,
    },
    {
      field: "max_latency",
      kind: "number",
      label: `latency: ${sb.max_latency != null ? sb.max_latency : "—"}`,
      value: sb.max_latency != null ? String(sb.max_latency) : "",
      action: "editScoreboard",
      name: sb.name,
    },
  ];
  return composed
    ? pills.filter((w) => (w.field === "match" ? match !== "in_order" : sb.max_latency != null))
    : pills;
}

/** the names of the agents coordinated by virtual sequences (or auto at >=2 active) */
function coordinatedAgents(config: QuvmConfig): Set<string> {
  const agents = (config.agents ?? []).filter((a) => a.name);
  const names = new Set(agents.map((a) => a.name as string));
  const vseqs = drawnVseqs(config);
  const active = agents.filter((a) => a.active !== false);
  const auto = isComposed(config)
    ? active.length > 0 && topVseqRuns(config)
    : vseqs.length === 0 && config.auto_virtual_sequences !== false && active.length >= 2;
  const out = new Set<string>();
  for (const v of vseqs) {
    for (const step of v.body ?? []) {
      if (step.agent && names.has(step.agent)) {
        out.add(step.agent);
      }
    }
  }
  if (auto) {
    for (const a of active) {
      out.add(a.name as string);
    }
  }
  return out;
}

const isComposed = (config: QuvmConfig): boolean =>
  Array.isArray(config.subenvs) && config.subenvs.length > 0;

/**
 * Whether a composition's tests run its `<top>_vseq` — the sequence that starts
 * every active boundary agent with the blocks, whatever their number and next to
 * any declared virtual sequence (the flat rule — two active agents, none
 * declared — drew no sequencer for one boundary agent, and the declared ones in
 * its place). `auto_virtual_sequences: false` replaces it with the first
 * boundary agent's own sequence.
 */
function topVseqRuns(config: QuvmConfig): boolean {
  return config.auto_virtual_sequences !== false;
}

/** the declared virtual sequences (each is generated, on a composition too) */
function drawnVseqs(config: QuvmConfig): NonNullable<QuvmConfig["virtual_sequences"]> {
  return (config.virtual_sequences ?? []).filter((v) => v.name);
}

function probeNote(p: NonNullable<QuvmConfig["probes"]>[number]): string | null {
  if (p.real) return "real";
  if (p.enum) return "enum";
  if (p.type) return p.type;
  if (p.packed_dims?.length) return `[${p.packed_dims.join("][")}]`;
  if (p.struct) return "struct";
  return p.width && p.width > 1 ? `[${p.width}]` : null;
}

// ----------------------------------------------------------- construction

/**
 * Builds the FLAT scene of the `focus` level from the QuickUVM configuration.
 * `focus`: "" (testbench top), "env", "agent:<name>". Returns null at a
 * nonexistent level or a configuration with nothing drawable.
 */
export function buildTbScene(
  config: QuvmConfig,
  focus: string,
  configPath: string | null,
  resolved?: ResolvedConfig | null,
  /** docs/08 R11/R18 — the composed children's configs by subenv name: their
   *  agents' ports become the `sub:` boxes' ports (the wire's endpoints) */
  children?: Readonly<Record<string, QuvmConfig>>,
  /** the test to show at the testbench level (else the first one) */
  test?: string | null
): TbScene | null {
  const viewId = `tb:${configPath ?? ""}`;
  const agents = (config.agents ?? [])
    .filter((a) => a.name)
    .map((a) => {
      // a VIP's agent: these two names are in the VIP's manifest, not in this file
      const own = a.from_vip ? children?.[vipKey(a.name as string)]?.agents?.[0] : undefined;
      return own ? { interface: own.interface, sequence_item: own.sequence_item, ...a } : a;
    });
  const subenvs = (config.subenvs ?? []).filter((s) => s.name);
  const dutName = config.dut?.name;
  // Draws the DUT when there is a dut.name AND it is verified directly: either a leaf
  // config (without subenvs), or hybrid (has its own agents on top). ATTENTION:
  // the current quick-uvm FORBIDS the hybrid (subenvs + own agents — `generate`
  // refuses it; ConfigService puts a hard diagnostic). The hybrid branch stayed so
  // that we honestly draw an invalid config too (its agents do not silently disappear from
  // the diagram), not because it would be valid. We omit the DUT at PURE subsystems
  // (subenvs without agents), where dut.name is just the packaging container.
  const hasDut =
    Boolean(dutName) && (subenvs.length === 0 || agents.length > 0);
  if (!dutName && agents.length === 0 && subenvs.length === 0) {
    return null;
  }

  let level: Pick<TbScene, "nodes" | "boundary" | "edges" | "test"> | null;
  if (focus === "") {
    level = levelTop(config, hasDut, dutName, agents, subenvs);
    addTest(level, config, children, test);
  } else if (focus === "env") {
    level = levelEnv(config, hasDut, agents, subenvs, resolved, children);
  } else if (focus.startsWith("agent:")) {
    const name = focus.slice("agent:".length);
    const a = agents.find((x) => x.name === name);
    level = a ? levelAgent(config, name, a.active !== false, hasDut) : null;
  } else {
    level = null;
  }
  if (!level) {
    return null;
  }

  // breadcrumb (progressive disclosure): top > env > agent
  const crumb: { label: string; focus: string }[] = [
    { label: config.project?.name ? `${config.project.name} (tb)` : "Testbench", focus: "" },
  ];
  if (focus === "env" || focus.startsWith("agent:")) {
    crumb.push({ label: "Env", focus: "env" });
  }
  if (focus.startsWith("agent:")) {
    crumb.push({ label: focus.slice("agent:".length), focus });
  }

  // the direction of each boundary flag, deduced from edges (source/target):
  // `in` = the data enters the diagram, `out` = it exits, `inout` = bidirectional
  // interface (e.g. `<if>`: the driver drives it, the monitor samples it)
  for (const b of level.boundary) {
    const isSource = level.edges.some((e) => e.source === b.id);
    const isTarget = level.edges.some((e) => e.target === b.id);
    b.dir =
      isSource && isTarget ? "inout" : isTarget ? "out" : "in";
  }

  dedupeEdgeLabels(level.nodes, level.edges);

  return { viewId, focus, breadcrumb: crumb, ...level };
}

/** the testbench level: DUT + Env (Env with drill) */
function levelTop(
  config: QuvmConfig,
  hasDut: boolean,
  dutName: string | undefined,
  agents: NonNullable<QuvmConfig["agents"]>,
  subenvs: NonNullable<QuvmConfig["subenvs"]>
): { nodes: TbNode[]; boundary: TbBoundary[]; edges: TbEdge[] } {
  const nodes: TbNode[] = [];
  const edges: TbEdge[] = [];
  const probes = (config.probes ?? []).filter((p) => p.name);

  // Env: UML box with the listed components + drill
  const analysisItems = [
    ...localSbs(config).map((s) => `${s.name ?? "sbd"} (scoreboard)`),
    ...coveredAgents(config).map((a) => `${a} (coverage)`),
  ];
  const envComp: TbCompartment[] = [];
  if (agents.length) {
    envComp.push({
      title: "agents",
      items: agents.map((a) =>
        `${a.name}${a.active === false ? " (passive)" : ""}`
      ),
    });
  }
  if (subenvs.length) {
    envComp.push({ title: "sub-envs", items: subenvs.map((s) => s.name as string) });
  }
  if (analysisItems.length) {
    envComp.push({ title: "analysis", items: analysisItems });
  }
  const hasEnv =
    agents.length > 0 || subenvs.length > 0 || analysisItems.length > 0;
  const envPorts: TbPort[] = agents.map((a) =>
    port("env", `${a.name}_if`, hasDut ? "WEST" : "EAST", ifaceName(a), { iface: true })
  );
  if (probes.length && hasDut && hasEnv) {
    envPorts.push(port("env", "internals", "EAST", "internals"));
  }
  if (hasEnv) {
    nodes.push({
      id: "env",
      kind: "tbenv",
      label: "Env",
      stereotype: "«uvm_env»",
      compartments: envComp,
      ports: envPorts,
      drill: "env",
      tooltip: "verification environment — double-click to open",
    });
  }

  if (hasDut && dutName) {
    const dutPorts: TbPort[] = agents.map((a) =>
      port("dut", `${a.name}_if`, "EAST", ifaceName(a), { iface: true })
    );
    if (probes.length && hasEnv) {
      dutPorts.push(port("dut", "internals", "WEST", "internals"));
    }
    nodes.push({
      id: "dut",
      kind: "tbdut",
      label: dutName,
      stereotype: "«DUT»",
      compartments: [
        {
          items: [
            config.dut?.combinational
              ? "combinational"
              : `clock: ${config.dut?.clock ?? "clk"}`,
            ...(config.dut?.reset ? [`reset: ${config.dut.reset}`] : []),
          ],
        },
      ],
      ports: dutPorts,
      drill: null,
      tooltip: "DUT — design under test (hardware)",
    });
    // interface: env <-> dut, per agent
    for (const a of agents) {
      edges.push({
        id: `e:if:${a.name}`,
        net: `${a.name}_if`,
        name: ifaceName(a),
        kind: "iface",
        source: "env",
        sourcePort: `env.${a.name}_if`,
        target: "dut",
        targetPort: `dut.${a.name}_if`,
      });
    }
    if (probes.length && hasEnv) {
      edges.push({
        id: "e:internals",
        net: null,
        kind: "ref",
        source: "dut",
        sourcePort: "dut.internals",
        target: "env",
        targetPort: "env.internals",
      });
    }
  }
  return { nodes, boundary: [], edges };
}

/**
 * The test on screen, added to the testbench level: the sequence it starts as a
 * block wired into the Env, and the Env's own lines marked by who gets stimulus.
 */
function addTest(
  level: Pick<TbScene, "nodes" | "edges" | "test">,
  config: QuvmConfig,
  children: Readonly<Record<string, QuvmConfig>> | undefined,
  wanted: string | null | undefined
): void {
  const env = level.nodes.find((n) => n.id === "env");
  const shown = env ? shownTest(config, wanted) : null;
  level.test = null;
  if (!env || !shown) {
    return;
  }
  const s = testStart(config, shown.test, children);
  level.test = {
    id: testId(shown.name),
    name: shown.name,
    inferred: shown.inferred,
    members: s.on ? ["env", STIMULUS_ID] : ["env"],
    names: testsOf(config).map((t) => t.name),
    note: s.waits
      ? `starts no sequence: ${s.waits.why === "passive" ? "the agents only watch" : "the agents only answer"} ` +
        `(${s.waits.periods} clock periods)`
      : null,
  };
  const idle = new Set(s.idle.map((x) => x.name));
  for (const c of env.compartments) {
    const names =
      c.title === "agents" ? config.agents : c.title === "sub-envs" ? config.subenvs : undefined;
    if (names && (s.on || s.waits)) {
      c.marks = names.filter((x) => x.name).map((x) => (idle.has(x.name as string) ? "idle" : "lit"));
    }
  }
  if (!s.on) {
    return;
  }
  env.ports.push(port("env", "start", "EAST", sequencerOf(s) ?? ""));
  level.nodes.push({
    id: STIMULUS_ID,
    kind: "tbseq",
    label: s.sequence ?? "default sequence",
    stereotype: s.on.kind === "vsqr" ? "«virtual sequence»" : "«uvm_sequence»",
    compartments: stimulusLines(s),
    ports: [port(STIMULUS_ID, "start", "WEST", "start")],
    drill: null,
    tooltip: `the sequence ${shown.name} starts`,
  });
  level.edges.push({
    id: "e:stimulus",
    net: STIMULUS_ID,
    kind: "ref",
    source: STIMULUS_ID,
    sourcePort: `${STIMULUS_ID}.start`,
    target: "env",
    targetPort: "env.start",
  });
}

/** the lines of the started sequence: how much, or what reaches whom, and who gets
 *  nothing (said here and not only by the grey line in the Env) */
function stimulusLines(s: TestStart): TbCompartment[] {
  const out: TbCompartment[] = [];
  if (s.unknown) {
    out.push({ items: ["not declared"] });
  }
  if (s.assumes.length) {
    out.push({ items: [`if ${s.assumes.join(", ")} sends`] });
  }
  if (s.items !== null) {
    out.push({ items: [`${s.items} item${s.items === 1 ? "" : "s"}${s.on?.kind === "instances" ? " per instance" : ""}`] });
  }
  if (s.nested.length) {
    out.push({ title: "in order", items: s.nested });
  }
  if (s.on?.kind === "vsqr" && s.steps.length) {
    out.push({
      title: s.steps.length > 1 ? (s.parallel ? "in parallel" : "in order") : "starts",
      items: s.steps.map((x) => `${x.target}: ${x.sequence ?? "its default sequence"}`),
    });
  }
  if (s.idle.length) {
    out.push({
      title: "no stimulus",
      items: s.idle.map((x) => (x.role ? `${x.name} (${x.role})` : x.name)),
      marks: s.idle.map(() => "idle" as const),
    });
  }
  return out;
}

/** the Env level: agents + analysis + vsqr + subenvs + probes; boundary = DUT interface */
function levelEnv(
  config: QuvmConfig,
  hasDut: boolean,
  agents: NonNullable<QuvmConfig["agents"]>,
  subenvs: NonNullable<QuvmConfig["subenvs"]>,
  resolved?: ResolvedConfig | null,
  children?: Readonly<Record<string, QuvmConfig>>
): { nodes: TbNode[]; boundary: TbBoundary[]; edges: TbEdge[] } {
  const nodes: TbNode[] = [];
  const edges: TbEdge[] = [];
  const boundaries: TbBoundary[] = [];
  const agentNames = new Set(agents.map((a) => a.name as string));
  const coordinated = coordinatedAgents(config);
  const probes = (config.probes ?? []).filter((p) => p.name);

  // boundaries: interface toward the DUT (EAST) + internals (WEST) if there are probes
  if (hasDut) {
    for (const a of agents) {
      boundaries.push(boundary(`<if>.${a.name}`, ifaceName(a), "EAST", true));
    }
    if (probes.length) {
      boundaries.push(boundary("<internals>", "internals", "WEST"));
    }
  }

  // the agents: UML boxes with the internal components listed + drill
  for (const a of agents) {
    const name = a.name as string;
    const id = agentId(name);
    const active = a.active !== false;
    const comp: TbCompartment[] = [
      {
        items: [
          `interface: ${ifaceName(a)}`,
          `item: ${a.sequence_item ?? `${name}_seq_item`}`,
        ],
      },
      {
        title: "components",
        items: active
          ? ["sequencer", "driver", "monitor"]
          : ["monitor"],
      },
    ];
    // decision D28 — the agent's sequence library, when it has one (an agent
    // without a library keeps its box as it was)
    const library = librarySequences(a);
    if (library.length) {
      comp.push({ title: "sequences", items: library });
    }
    const ports: TbPort[] = [];
    if (coordinated.has(name) && active) {
      ports.push(port(id, "sqr", "WEST", "sqr"));
    }
    if (hasDut) {
      ports.push(port(id, "if", "EAST", "if", { iface: true }));
      edges.push({
        id: `e:${id}.if`,
        net: `${name}_if`,
        name: ifaceName(a),
        kind: "iface",
        source: id,
        sourcePort: `${id}.if`,
        target: `<if>.${name}`,
        targetPort: null,
      });
    }
    ports.push(port(id, "ap", "EAST", "ap", { glyph: "analysis" }));
    nodes.push({
      id,
      kind: "tbagent",
      label: name,
      stereotype: active ? "«active agent»" : "«passive agent»",
      compartments: comp,
      ports,
      drill: id,
      tooltip: `${name} — double-click to open the agent`,
      // docs/08 R13 — the one agent fact tuned most often, on the box. A VIP
      // reference takes `{name, from_vip}` only (extra keys rejected): no toggle
      widgets: a.from_vip
        ? []
        : [
            {
              field: "active",
              kind: "toggle",
              label: active ? "active" : "passive",
              value: String(active),
              next: String(!active),
              action: "editAgent",
              name,
            },
          ],
    });
  }

  // scoreboards — ids from the ONE scheme (scoreboardNodeIds: the same ids the
  // tree, checkConfig and the YAML map use); the local entries are drawn here
  const sbIds = scoreboardNodeIds(config);
  (config.analysis?.scoreboards ?? []).forEach((sb, sbIndex) => {
    const sbNode = sbIds[sbIndex];
    if (!sbNode || sbNode.cross) {
      return;
    }
    const id = sbNode.id;
    // docs/08 R3 — an endpoint naming no agent is drawn as a BROKEN input: the
    // same fact checkConfig reports (sb-unknown-agent), seen on the wire's end
    const known = (a: string | undefined): boolean => Boolean(a && agentNames.has(a));
    const ports: TbPort[] = [
      port(id, "source", "WEST", "source", {
        glyph: "export",
        broken: !known(sb.source),
      }),
    ];
    if (sb.monitor) {
      ports.push(
        port(id, "monitor", "WEST", "monitor", {
          glyph: "export",
          broken: !known(sb.monitor),
        })
      );
    }
    nodes.push({
      id,
      kind: "tbsb",
      label: sb.name ?? "sbd",
      stereotype: "«scoreboard»",
      compartments: [{ items: [sbSub(sb)] }],
      ports,
      drill: null,
      tooltip: `scoreboard ${sb.name ?? "sbd"}`,
      widgets: sbWidgets(sb, id, compositionForbids(config, "option") !== null),
    });
    const connect = (agent: string | undefined, p: string): void => {
      if (agent && agentNames.has(agent)) {
        edges.push({
          id: `e:${id}.${p}`,
          net: `${id}.${p}`,
          kind: "wire",
          source: agentId(agent),
          sourcePort: `${agentId(agent)}.ap`,
          target: id,
          targetPort: `${id}.${p}`,
        });
      }
    };
    connect(sb.source, "source");
    connect(sb.monitor ?? undefined, "monitor");
  });

  // coverage
  for (const agent of coveredAgents(config)) {
    const id = `cov:${agent}`;
    nodes.push({
      id,
      kind: "tbcov",
      label: `${agent}_cov`,
      stereotype: "«coverage»",
      compartments: [],
      ports: [
        port(id, "ap", "WEST", "ap", {
          glyph: "export",
          broken: !agentNames.has(agent), // docs/08 R3: cov-unknown-agent
        }),
      ],
      drill: null,
      tooltip: `functional coverage for ${agent}`,
    });
    if (agentNames.has(agent)) {
      edges.push({
        id: `e:${id}`,
        net: id,
        kind: "wire",
        source: agentId(agent),
        sourcePort: `${agentId(agent)}.ap`,
        target: id,
        targetPort: `${id}.ap`,
      });
    }
  }

  // GHOSTS — components the generator supplies that the config never mentions.
  // Without an `analysis:` key quick-uvm wires a scoreboard AND a coverage collector
  // onto the primary agent; drawn nowhere, the Env looked like it held a lone agent
  // while the generated env held three things. The provenance comes from
  // `quick-uvm resolve` (src/resolved.ts) — never re-derived here, because the rule
  // is generator policy and a silent drift would draw a bench that does not exist.
  //
  // STALENESS FLOOR: `resolve` reads the file on DISK, so between an edit and its
  // save it describes the previous text. The LIVE config decides the mode — the
  // generator infers only when there is no `analysis:` key at all — so the moment
  // the document grows one, every ghost goes. Without this, typing `analysis:` by
  // hand rendered a declared scoreboard AND the inferred ghosts at once, a bench
  // quick-uvm cannot produce. The guard only ever HIDES ghosts, never invents them.
  const drawn = new Set(nodes.map((n) => n.id));
  const liveMode = config.analysis === undefined || config.analysis === null;
  // ... and the live SHAPE decides whether what `resolve` reports is generated
  // at all (`inferenceIsReal`: a composition, a VIP, a replicated agent are
  // not — `resolve` reads the disk, which may still be another shape)
  for (const inf of liveMode ? inferredComponents(resolved, config) : []) {
    if (drawn.has(inf.id)) {
      // declared wins, never doubled. Defensive: with `liveMode` true the config
      // has no `analysis:` key, hence no declared sb/cov node, so this cannot fire
      // today — it guards a future generator reporting an inferred entry next to a
      // declared one under the same id (no test can reach it; see test-tbscene).
      continue;
    }
    drawn.add(inf.id);
    const cov = inf.kind === "coverage";
    const pin = cov ? "ap" : "source";
    nodes.push({
      id: inf.id,
      kind: cov ? "tbcov" : "tbsb",
      label: cov ? `${inf.name}_cov` : inf.name,
      stereotype: cov ? "«coverage»" : "«scoreboard»",
      compartments: [{ items: ["inferred — not in the config"] }],
      ports: [port(inf.id, pin, "WEST", pin, { glyph: "export" })],
      drill: null,
      inferred: true,
      tooltip:
        `${cov ? "functional coverage for" : "scoreboard on"} ${inf.source} — ` +
        "supplied by quick-uvm because the config has no `analysis:` block. " +
        "Add a scoreboard or a coverage collector to take control of this; " +
        "declaring either one switches to declared mode and drops BOTH inferred " +
        "components, keeping only what you list.",
    });
    if (agentNames.has(inf.source)) {
      edges.push({
        id: `e:${inf.id}`,
        net: inf.id,
        kind: "wire",
        source: agentId(inf.source),
        sourcePort: `${agentId(inf.source)}.ap`,
        target: inf.id,
        targetPort: `${inf.id}.${pin}`,
        inferred: true,
      });
    }
  }

  // virtual sequencer
  const vseqs = drawnVseqs(config);
  // a composition's own sequence, when its tests run it (`auto_vseq_mode` is
  // honoured there)
  const topVseq =
    isComposed(config) && topVseqRuns(config)
      ? `${config.dut?.name ?? "top"}_vseq` +
        (config.auto_vseq_mode === "sequential" ? " (sequential)" : "")
      : null;
  if (coordinated.size) {
    const activeCoord = [...coordinated]
      .filter((a) => agents.find((x) => x.name === a)?.active !== false)
      .sort();
    const ports = activeCoord.map((a) => port("vsqr", a, "WEST", a));
    nodes.push({
      id: "vsqr",
      kind: "tbvsqr",
      label: "virtual sequencer",
      stereotype: "«vsqr»",
      compartments: topVseq
        ? [{ title: "sequences", items: [topVseq, ...vseqs.map((v) => v.name as string)] }]
        : vseqs.length
          ? [{ title: "sequences", items: vseqs.map((v) => v.name as string) }]
          : [{ items: ["auto virtual sequence"] }],
      ports,
      drill: null,
      tooltip: "virtual sequencer",
    });
    const activeSet = new Set(
      agents.filter((a) => a.active !== false).map((a) => a.name)
    );
    for (const a of coordinated) {
      if (!activeSet.has(a)) {
        continue; // coordinated passive agent (invalid config): without sqr
      }
      edges.push({
        id: `e:vsqr.${a}`,
        net: null,
        kind: "ref",
        source: "vsqr",
        sourcePort: `vsqr.${a}`,
        target: agentId(a),
        targetPort: `${agentId(a)}.sqr`,
      });
    }
  }

  // subenvs (H1) — UML boxes with info; drill = opening the child config
  addSubenvs(config, subenvs, nodes, edges, children);

  // probes
  if (probes.length) {
    const ports = probes.map((p) =>
      port("probes", p.name as string, "EAST", p.name as string, {
        note: probeNote(p),
      })
    );
    // the internal port linking to the DUT; id unique relative to the probes' names
    // (a probe named "tap" is valid in QuickUVM)
    const probeNames = new Set(probes.map((p) => p.name as string));
    let tapPort = "tap";
    while (probeNames.has(tapPort)) {
      tapPort = `_${tapPort}`;
    }
    if (hasDut) {
      ports.unshift(port("probes", tapPort, "WEST", "taps"));
    }
    nodes.push({
      id: "probes",
      kind: "tbprobe",
      label: "probes",
      stereotype: "«whitebox»",
      compartments: [
        { items: probes.map((p) => `${p.name}: ${p.path ?? "?"}`) },
      ],
      ports,
      drill: null,
      tooltip: `${probes.length} whitebox probe(s)`,
    });
    if (hasDut) {
      edges.push({
        id: "e:probes",
        net: null,
        kind: "ref",
        source: "<internals>",
        sourcePort: null,
        target: "probes",
        targetPort: `probes.${tapPort}`,
      });
    }
  }

  return { nodes, boundary: boundaries, edges };
}

/** the names of an agent's library sequences (`agents[].sequences`), a nested
 *  one marked as such; defensive — the entries come from a file being typed */
function librarySequences(agent: QuvmAgent | undefined): string[] {
  const list: unknown = agent?.sequences;
  return (Array.isArray(list) ? list : [])
    .filter((s): s is { name: string; kind?: string } =>
      s !== null && typeof s === "object" && typeof (s as { name?: unknown }).name === "string"
    )
    .map((s) => (s.kind === "nested" ? `${s.name} (nested)` : s.name));
}

/** an agent's level: sequencer / driver / monitor with interconnections */
function levelAgent(
  config: QuvmConfig,
  name: string,
  active: boolean,
  hasDut: boolean
): { nodes: TbNode[]; boundary: TbBoundary[]; edges: TbEdge[] } {
  const nodes: TbNode[] = [];
  const edges: TbEdge[] = [];
  const boundaries: TbBoundary[] = [];
  const coordinated = coordinatedAgents(config).has(name);

  // boundaries: sqr (west, from vsqr), if (east, to DUT), ap (east, to analysis)
  if (coordinated && active) {
    boundaries.push(boundary("<sqr>", "sqr", "WEST"));
  }
  if (hasDut) {
    boundaries.push(boundary("<if>", "if", "EAST", true));
  }
  boundaries.push(boundary("<ap>", "ap", "EAST", false, null, "analysis"));

  const unit = (
    id: string,
    label: string,
    ports: TbPort[],
    compartments: TbCompartment[] = []
  ): void => {
    nodes.push({
      id,
      kind: "tbunit",
      label,
      stereotype: null,
      compartments,
      ports,
      drill: null,
      tooltip: label,
    });
  };

  if (active) {
    // sequencer: sqr(west) <- boundary; seq_item_port(east) -> driver
    // decision D28 — what can run on this sequencer: the default sequence and
    // the library, listed only when the agent declares a library
    const library = librarySequences(
      (Array.isArray(config.agents) ? config.agents : []).find((a) => a?.name === name)
    );
    unit(
      "u.sequencer",
      "sequencer",
      [
        ...(coordinated ? [port("u.sequencer", "sqr", "WEST", "sqr")] : []),
        port("u.sequencer", "seq", "EAST", "seq_item", { glyph: "export" }),
      ],
      library.length ? [{ title: "sequences", items: [`${name}_seq`, ...library] }] : []
    );
    // driver: seq(west) <- sequencer; if(east) -> boundary
    unit("u.driver", "driver", [
      port("u.driver", "seq", "WEST", "seq_item", { glyph: "port" }),
      ...(hasDut ? [port("u.driver", "if", "EAST", "if", { iface: true })] : []),
    ]);
    edges.push({
      id: "e:sqr.drv",
      net: null,
      kind: "ref",
      source: "u.sequencer",
      sourcePort: "u.sequencer.seq",
      target: "u.driver",
      targetPort: "u.driver.seq",
    });
    if (coordinated) {
      edges.push({
        id: "e:sqr.bnd",
        net: null,
        kind: "ref",
        source: "<sqr>",
        sourcePort: null,
        target: "u.sequencer",
        targetPort: "u.sequencer.sqr",
      });
    }
    if (hasDut) {
      edges.push({
        id: "e:drv.if",
        net: "if",
        kind: "iface",
        source: "u.driver",
        sourcePort: "u.driver.if",
        target: "<if>",
        targetPort: null,
      });
    }
  }

  // monitor: if(west) <- boundary — `<if>` (inout) is placed by ELK in a
  // middle layer (driver->if->monitor), so it enters the monitor from the
  // LEFT (the wire does not go around the monitor); ap(east) -> boundary
  unit("u.monitor", "monitor", [
    ...(hasDut ? [port("u.monitor", "if", "WEST", "if", { iface: true })] : []),
    port("u.monitor", "ap", "EAST", "ap", { glyph: "analysis" }),
  ]);
  if (hasDut) {
    edges.push({
      id: "e:if.mon",
      net: "if",
      kind: "iface",
      source: "<if>",
      sourcePort: null,
      target: "u.monitor",
      targetPort: "u.monitor.if",
    });
  }
  edges.push({
    id: "e:mon.ap",
    net: null,
    kind: "wire",
    source: "u.monitor",
    sourcePort: "u.monitor.ap",
    target: "<ap>",
    targetPort: null,
  });

  return { nodes, boundary: boundaries, edges };
}

function addSubenvs(
  config: QuvmConfig,
  subenvs: NonNullable<QuvmConfig["subenvs"]>,
  nodes: TbNode[],
  edges: TbEdge[],
  children?: Readonly<Record<string, QuvmConfig>>
): void {
  const subenvNames = new Set(subenvs.map((s) => s.name as string));
  const pinsByBlock = new Map<string, TbPort[]>();
  // the glyph is PROVENANCE: a `signal` glyph means "a port a wire may start or
  // land on" (a hotspot exists only for a glyph, `drawBox`). A connection's
  // endpoint is a port; a cross-block scoreboard's endpoint is an AGENT name
  // drawn as a pin for its edge — no glyph, so no wire can start from it (review
  // finding: it wrote `from: <subenv>.<agent>` on an unreadable child). A real
  // port found later in the child upgrades an endpoint pin to a hotspot.
  const addPin = (
    block: string,
    p: string,
    side: "WEST" | "EAST",
    glyph: PortGlyph | null
  ): void => {
    const id = subId(block);
    const pins = pinsByBlock.get(id) ?? [];
    const existing = pins.find((pp) => pp.port === p);
    if (existing) {
      if (glyph && !existing.glyph) {
        existing.glyph = glyph;
      }
      return;
    }
    pins.push(port(id, p, side, p, glyph ? { glyph } : undefined));
    pinsByBlock.set(id, pins);
  };
  const endpoint = (s: string | undefined): [string, string] | null => {
    if (!s) return null;
    const first = s.split(".")[0];
    if (!subenvNames.has(first) || first.length >= s.length - 1) return null;
    return [first, s.slice(first.length + 1)];
  };
  const connections = (config.connections ?? []).filter((c) => c.from && c.to);
  for (const c of connections) {
    const from = endpoint(c.from);
    const to = endpoint(c.to);
    if (from) addPin(from[0], from[1], "EAST", "signal");
    if (to) addPin(to[0], to[1], "WEST", "signal");
  }
  const xsbs = crossSbs(config).filter((s) => s.name);
  for (const sb of xsbs) {
    const src = endpoint(sb.source);
    const mon = endpoint(sb.monitor ?? undefined);
    if (src) addPin(src[0], src[1], "EAST", null);
    if (mon) addPin(mon[0], mon[1], "EAST", null);
  }
  // docs/08 R11 — the children's agent ports, so a wire can be drawn between
  // blocks: a block's OUTPUTS (what its agents sample) on the east are the
  // sources of `connections`, its INPUTS (what its agents drive) on the west the
  // targets. The connection-derived pins above keep their seat (same name =
  // same pin); a block whose config the host could not read shows only those.
  for (const s of subenvs) {
    const child = children?.[s.name as string];
    for (const a of child?.agents ?? []) {
      for (const p of a.ports?.outputs ?? []) {
        if (p.name) addPin(s.name as string, p.name, "EAST", "signal");
      }
      for (const p of a.ports?.inputs ?? []) {
        if (p.name) addPin(s.name as string, p.name, "WEST", "signal");
      }
    }
  }
  const usedSub = new Set<string>();
  for (const s of subenvs) {
    const name = s.name as string;
    const nameId = subId(name); // the key of the pins/connections (name-based)
    // id dedup like at usedSb/usedXsb: two subenvs with the SAME name (hand-written
    // YAML, invalid for quick-uvm but honestly drawn) receive DISTINCT
    // nodes — otherwise the selection/drag/context menu always found the first
    let id = nameId;
    for (let n = 2; usedSub.has(id); n++) {
      id = `${nameId}#${n}`;
    }
    usedSub.add(id);
    const params = Object.entries(s.params ?? {})
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    nodes.push({
      id,
      kind: "tbsubenv",
      label: name,
      stereotype: "«subenv»",
      compartments: [
        { items: [`config: ${s.config ?? "?"}`, ...(params ? [`params: ${params}`] : [])] },
      ],
      // the pins/connections are name-based: the duplicate nodes share the pins
      // (honest for an invalid config); only the node id is distinguished
      ports: pinsByBlock.get(nameId) ?? [],
      // drill into the composed block: `config:<path>` carries the config's path itself
      // (not the name) — each block opens ITS FILE, without ambiguity at
      // duplicate names; the `config:` prefix distinguishes it from the local focuses
      // (env, agent:X). The host resolves the path and opens it with the default
      // editor (openSubenvConfig, docs/05). A subenv without a config is a leaf
      drill: s.config ? `config:${s.config}` : null,
      tooltip: `composed block env (H1): ${s.config ?? "?"}`,
    });
  }
  // the edge id names the connection, not its place in the list: a
  // hand-placed route is stored by edge id (docs/04 level 3), and with a
  // positional id removing one connection moved its route onto the next one
  // (review finding). A connection written twice gets its ordinal.
  const connSeen = new Map<string, number>();
  connections.forEach((c) => {
    const from = endpoint(c.from);
    const to = endpoint(c.to);
    if (from && to) {
      const connKey = `${c.from}->${c.to}`;
      const nth = connSeen.get(connKey) ?? 0;
      connSeen.set(connKey, nth + 1);
      edges.push({
        id: `e:conn:${connKey}${nth ? `#${nth + 1}` : ""}`,
        net: `${c.from}→${c.to}`,
        kind: "wire",
        source: subId(from[0]),
        sourcePort: `${subId(from[0])}.${from[1]}`,
        target: subId(to[0]),
        targetPort: `${subId(to[0])}.${to[1]}`,
      });
    }
  });
  // the cross-block boxes, with the ids of the ONE scheme (scoreboardNodeIds)
  const xsbIds = scoreboardNodeIds(config);
  (config.analysis?.scoreboards ?? []).forEach((sb, xi) => {
    const xsbNode = xsbIds[xi];
    if (!xsbNode || !xsbNode.cross) {
      return;
    }
    const id = xsbNode.id;
    const ports: TbPort[] = [
      port(id, "source", "WEST", "source", { glyph: "export" }),
    ];
    if (sb.monitor) {
      ports.push(port(id, "monitor", "WEST", "monitor", { glyph: "export" }));
    }
    nodes.push({
      id,
      kind: "tbsb",
      label: sb.name ?? "xsb",
      stereotype: "«x-scoreboard»",
      compartments: [],
      ports,
      drill: null,
      tooltip: "cross-block scoreboard",
    });
    const connect = (ep: string | undefined, p: string): void => {
      const e = endpoint(ep);
      if (e) {
        edges.push({
          id: `e:${id}.${p}`,
          net: `${id}.${p}`,
          kind: "wire",
          source: subId(e[0]),
          sourcePort: `${subId(e[0])}.${e[1]}`,
          target: id,
          targetPort: `${id}.${p}`,
        });
      }
    };
    connect(sb.source, "source");
    connect(sb.monitor ?? undefined, "monitor");
  });
}

/** all the blocks that have a drill (for navigation / tree) */
export function tbDrillTargets(config: QuvmConfig): string[] {
  const out = ["", "env"];
  for (const a of config.agents ?? []) {
    if (a.name) out.push(agentId(a.name));
  }
  return out;
}
