// The types of the QuickUVM config subset that the extension touches.
// Schema reference: the Pydantic models in quick_uvm/models.py (v1.0.0) and
// docs/quickuvm-schema-reference.md (probed empirically on the 1.0.0 build);
// docs/03-mapare-quickuvm.md remains the gesture mapping. Fields are optional —
// the YAML is also written by hand; the authoritative validation stays in QuickUVM
// (Pydantic), the extension only prevents model<->YAML divergences (docs/03).

import type { CoverageModel } from "./coverage";

export interface QuvmPort {
  name?: string;
  /** defaults to 1 in QuickUVM; the extension omits width on 1-bit ports */
  width?: number;
  randomize?: boolean;
  /** the shapes whose effective width is NOT `width` (schema reference §1.5.1):
   *  a width from a declared parameter, packed dimensions, an inline struct, a
   *  user type — a reader must treat the width as unknown, not as 1 */
  width_param?: string;
  packed_dims?: unknown;
  struct?: unknown;
  type?: string;
}

/** one library sequence of an agent (`agents[].sequences[]`) */
export interface QuvmSequence {
  name?: string;
  /** default `random` */
  kind?: "random" | "incrementing" | "directed" | "reset" | "error" | "nested";
  /** the item count, default 100 (not on `nested`) */
  count?: number;
  /** `incrementing`: the plain input port it steps */
  field?: string;
  /** `nested`: the sibling sequences it starts, in order */
  steps?: string[];
}

export interface QuvmAgent {
  name?: string;
  interface?: string;
  sequence_item?: string;
  seq_item_style?: "manual" | "field_macros";
  active?: boolean;
  ports?: { inputs?: QuvmPort[]; outputs?: QuvmPort[]; inouts?: QuvmPort[] };
  /** reactive agents (docs/07 P1). The responder-only keys below are enforced as
   *  such by QuickUVM's validators — see §1.5 of the schema reference. */
  mode?: "initiator" | "responder";
  /** responder: the sampled 1-bit port meaning "the DUT issued a request" (required
   *  by `mode: responder`) */
  request_valid?: string;
  /** responder + `respond: on_request|pipelined`: the READY half of the handshake */
  request_ready?: string;
  respond?: "on_request" | "prefetch" | "combinational" | "pipelined";
  /** `respond: pipelined` only (and required by it): the sampled ID field */
  reorder_by?: string;
  reorder_policy?: "priority" | "round_robin" | "random";
  /** hybrid: a responder that ALSO takes proactive stimulus (`respond: on_request`) */
  proactive?: boolean;
  /** replicate the agent N× onto one vectored DUT; needs `reset: {external: true}` */
  replicas?: number;
  /** A2 — monitor publish qualifier: a 1-bit port OF THIS AGENT; the monitor writes to
   *  its analysis port only on cycles where it is non-zero (absent = every cycle) */
  emit_when?: string;
  /** multi-clock/multi-reset: which declared domain this agent samples/is gated by */
  clock?: string;
  reset?: string;
  /** the agent-side reset OUTPUT port (one of its `inputs`): an AGENT-driven
   *  reset — quick-uvm refuses it next to `reset: {external: true}` */
  reset_port?: string;
  /** C3 per-instance parameter overrides; they pin the bench to `layout: flat` */
  instances?: { name?: string }[];
  /** the sequence LIBRARY (QuickUVM S2): each entry generates `<name>.svh` next to
   *  the default `<agent>_seq`; `nested` starts sibling sequences in order */
  sequences?: QuvmSequence[];
  /** F2' — this agent is CONSUMED BY REFERENCE from a generated VIP: the entry
   *  carries only `name` + `from_vip`, and the bench must be `layout: packaged` */
  from_vip?: string;
}

export interface QuvmDut {
  name?: string;
  clock?: string;
  reset?: string;
  combinational?: boolean;
  /** DUT ports deliberately taken out of the verification scope (waiver, quick-uvm
   *  >= 1.0.0; replaces the old `x_quickuvm_architect.ignored_ports` block
   *  that 1.0 rejects — extra="forbid" everywhere) */
  unverified_ports?: string[];
}

/** the single-reset config — the TOP-LEVEL `reset:` key (quick-uvm >= 1.0.0):
 *  polarity/externality NO longer live on `dut` (dut.reset is only the port
 *  name, like dut.clock); the list form = multi-reset domains */
export interface QuvmReset {
  active_low?: boolean;
  external?: boolean;
}

export interface QuvmTest {
  name?: string;
  num_items?: number;
  /** per-test seed count in the regression matrix; requires a `regress:` block */
  seeds?: number;
  /** the virtual sequence this test runs (instead of the per-agent default) */
  vseq?: string;
  /** the ONE library sequence this test runs on an agent's sequencer instead of
   *  the default `<agent>_seq` (QuickUVM S2); exclusive with `vseq` */
  sequence?: { agent?: string; name?: string; count?: number };
}

/** declarative analysis C1/A2: scoreboard with a source stream (+ monitor at A2) */
export interface QuvmScoreboard {
  name?: string;
  source?: string;
  monitor?: string;
  match?: "in_order" | "out_of_order";
  match_key?: string;
  max_latency?: number;
  /** windowed N:1 statistic check — SINGLE-stream only (a two-stream scoreboard is
   *  strictly 1:1 and cannot fold N samples into one verdict). `boundary` is a
   *  sampled port of the source agent: the DUT strobe that closes a window. */
  window?: { boundary?: string; length?: number };
  /** per-scoreboard predict() language; `c` also generates a DPI-C bridge + stub */
  reference_model?: { language?: "sv" | "c" };
}

export interface QuvmAnalysis {
  /** Coverage entries in EITHER form: a bare agent name (pure env routing) or a
   *  rich `{agent, coverpoints[], crosses[], goal}` model that also generates the
   *  covergroup content (docs/07 P3b). Read them through `coveredAgent`. */
  coverage?: (string | CoverageModel)[];
  scoreboards?: QuvmScoreboard[];
}

export interface QuvmVseqStep {
  agent?: string;
  sequence?: string;
}

/** virtual sequence C2: coordinates per-agent sub-sequences through the vsqr */
export interface QuvmVseq {
  name?: string;
  mode?: "sequential" | "parallel";
  body?: QuvmVseqStep[];
}

/** whitebox probe K2 (observe-only, path relative to the DUT instance) */
export interface QuvmProbe {
  name?: string;
  path?: string;
  width?: number;
  coverage?: boolean;
  real?: boolean;
  clock?: string;
  /** the observed field reuses the PortConfig type machinery (S1) */
  enum?: Record<string, number>;
  type?: string;
  packed_dims?: number[];
  struct?: unknown[];
}

/** wire between composed blocks (H1): `<bloc>.<port>` -> `<bloc>.<port>` */
export interface QuvmConnection {
  from?: string;
  to?: string;
  /** the canonical keys of quick-uvm 1.x (`from`/`to` are still accepted);
   *  `parseQuvm` mirrors them into `from`/`to`, so every reader sees one shape */
  src?: string;
  dst?: string;
}

/** composition H1: a child block referenced through its config path (docs/03) */
export interface QuvmSubenv {
  name?: string;
  config?: string;
  /** the QuickUVM schema requires dict[str, int] */
  params?: Record<string, number>;
  namespace?: boolean | string;
}

export interface QuvmConfig {
  project?: QuvmProject;
  dut?: QuvmDut;
  /** an object (today) or a list of domains (M1 multi-clock) */
  clock?: { period?: number; unit?: string } | unknown[];
  /** mapping (the single reset) or a list of domains — a 1-element list is NOT
   *  collapsed into a mapping: the forms have different semantics (schema-reference) */
  reset?: QuvmReset | unknown[];
  agents?: QuvmAgent[];
  tests?: QuvmTest[];
  analysis?: QuvmAnalysis;
  /** on by default in QuickUVM: vseq synthesized at >=2 active agents */
  auto_virtual_sequences?: boolean;
  virtual_sequences?: QuvmVseq[];
  probes?: QuvmProbe[];
  subenvs?: QuvmSubenv[];
  connections?: QuvmConnection[];
  /** RAL mode (docs/07 P2): PRESENCE switches it on — the block adds the adapter,
   *  the CSR tests and their env wiring. The RAL package itself is user input. */
  register_model?: QuvmRegisterModel;
  /** presence generates the regression `Makefile` and is what makes `tests[].seeds`
   *  legal (QuickUVM rejects seeds without it) */
  regress?: QuvmRegress;
  layout?: "flat" | "packaged";
  kind?: "bench" | "vip" | "selftest";
  top_name?: string;
  auto_vseq_mode?: "parallel" | "sequential";
}

export interface QuvmProject {
  name?: string;
  author?: string;
  year?: number;
  uvm_version?: "1.1d" | "1.2";
  version?: string;
  /** extra package imports for the generated tb package */
  imports?: string[];
}

export interface QuvmRegisterModel {
  package?: string;
  block?: string;
  map?: string;
  /** must name an INITIATOR agent — a responder cannot carry register traffic */
  bus_agent?: string;
  adapter?: string;
  use_predictor?: boolean;
  reg_test?: boolean;
  csr_tests?: string[];
  coverage?: boolean;
  backdoor_root?: string;
  reg_test_door?: "frontdoor" | "backdoor";
  frontdoor?: string;
}

export interface QuvmRegress {
  simulator?: string;
  filelist?: string;
  seeds?: number;
  coverage?: boolean;
}

/** two enumerations that declare the same value name in one package */
export interface EnumClash {
  /** the LATER declaration — where a compiler reports the redeclaration */
  agent: string;
  agentIndex: number;
  side: "inputs" | "outputs";
  port: string;
  portIndex: number;
  /** the earlier one */
  otherAgent: string;
  otherAgentIndex: number;
  otherPort: string;
  /** the value names both declare, in the later map's order */
  values: string[];
}

/**
 * The ports whose `enum:` shares a value name with an enumeration declared
 * before it IN THE SAME PACKAGE. QuickUVM writes a port's enum as `typedef enum
 * { NAME = value, … } <port>_e;` at the top of its agent's sequence-item file,
 * and an enumeration's names belong to the enclosing scope — so two typedefs in
 * one package cannot share a name. The configuration validates, `generate`
 * exits 0 and the package does not compile (QuickUVM#130). Each shape below
 * was generated with quick-uvm 1.3.0 and compiled with Xcelium 25.09:
 *   - the default flat layout puts EVERY agent's item into one package: two
 *     agents clash (`*E,DUPIDN`), an input against an output too;
 *   - one agent with two such ports clashes in either layout (one file);
 *   - `layout: packaged` gives each agent its own package: two agents with the
 *     same names elaborate clean — NOT a clash;
 *   - an `enum` on an inout generates no typedef at all — not read.
 * A `kind: vip` bench is read like the packaged one (only what is certain in
 * any layout). `perAgent` forces that reading for a FLAT block config that is
 * composed as a subenv: built through its parent it gets one package per
 * agent too (generated; only its own standalone bench is flat) — the first
 * cut raised the error, and refused the edit, on a bench that compiles. The order is the generator's: agents as listed, outputs before
 * inputs. NOT read: an enumeration nested in a `struct` (its labels share the
 * package too — a missed clash, generated), a probe's (class-scoped), and a
 * label that equals another generated identifier of the package (`b_item`).
 * Defensive: it runs
 * on every edit of a half-typed file.
 */
export function enumClashes(config: QuvmConfig, opts: { perAgent?: boolean } = {}): EnumClash[] {
  const out: EnumClash[] = [];
  const perAgent = opts.perAgent === true || config?.layout === "packaged" || config?.kind === "vip";
  const agents: unknown[] = Array.isArray(config?.agents) ? config.agents : [];
  /** value name -> its first declaration in the current package */
  let seen = new Map<string, { agent: string; agentIndex: number; port: string }>();
  agents.forEach((raw, agentIndex) => {
    if (!raw || typeof raw !== "object") {
      return;
    }
    if (perAgent) {
      seen = new Map();
    }
    const a = raw as { name?: unknown; ports?: Record<string, unknown> | null };
    const agent = typeof a.name === "string" ? a.name : "";
    for (const side of ["outputs", "inputs"] as const) {
      const list = a.ports?.[side];
      (Array.isArray(list) ? list : []).forEach((p: unknown, portIndex: number) => {
        if (!p || typeof p !== "object") {
          return;
        }
        const { name, enum: map } = p as { name?: unknown; enum?: unknown };
        if (!map || typeof map !== "object" || Array.isArray(map)) {
          return;
        }
        const port = typeof name === "string" ? name : "";
        // grouped by the earlier declaration: one clash per pair of ports
        const shared = new Map<string, EnumClash>();
        for (const value of Object.keys(map)) {
          const first = seen.get(value);
          if (!first) {
            seen.set(value, { agent, agentIndex, port });
            continue;
          }
          const key = `${first.agentIndex}\0${first.port}`;
          const clash = shared.get(key) ?? {
            agent,
            agentIndex,
            side,
            port,
            portIndex,
            otherAgent: first.agent,
            otherAgentIndex: first.agentIndex,
            otherPort: first.port,
            values: [],
          };
          clash.values.push(value);
          shared.set(key, clash);
        }
        out.push(...shared.values());
      });
    }
  });
  return out;
}

/**
 * A constraint as the YAML holds it: the expression WITHOUT its closing `;`.
 * QuickUVM appends the semicolon when it renders the item's constraint block,
 * so `ax != 0;` in the file becomes `ax != 0;;` in the generated class — the
 * configuration validates, `generate` exits 0 and the item does not compile
 * (probed on quick-uvm 1.3.0, Xcelium `*E,ILLPRI`; QuickUVM#131). Only the
 * semicolon that would be DOUBLED goes (`doubledSemicolon`): one between two
 * expressions (`a < 5; b > 2`) is the user's and stays, and so does the one
 * before a closing `//` comment. Returns "" for a text that holds nothing else.
 */
export function constraintBody(text: string): string {
  let s = text;
  for (let at = doubledSemicolon(s); at >= 0; at = doubledSemicolon(s)) {
    s = s.slice(0, at) + s.slice(at + 1);
  }
  const body = s.trim();
  // White space at the ends is not content — except the newline that ends a
  // `//` comment line: without it the generator's own `;` lands inside the comment.
  const swallowed = body !== "" && svBlank(`${body};`)[body.length] !== ";";
  return swallowed && /\n\s*$/.test(s) ? `${body}\n` : body;
}

/**
 * `text` with what is not SystemVerilog CODE blanked, character for character
 * (so an index means the same in both): `//` comments to the end of their
 * line, block comments (slash-star … star-slash), the content of string literals.
 */
function svBlank(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const two = text.slice(i, i + 2);
    let stop = i + 1;
    if (two === "//") {
      const end = text.indexOf("\n", i);
      stop = end < 0 ? text.length : end;
      out += " ".repeat(stop - i);
    } else if (two === "/*") {
      const end = text.indexOf("*/", i + 2);
      stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, " ");
    } else if (text[i] === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"' && text[j] !== "\n") {
        j += text[j] === "\\" ? 2 : 1;
      }
      stop = Math.min(text.length, j + 1);
      out += text.slice(i, stop).replace(/[^"\n]/g, "_");
    } else {
      out += text[i];
    }
    i = stop;
  }
  return out;
}

/**
 * The index in `text` of the semicolon that makes an EMPTY statement (`;;`)
 * once QuickUVM has appended its own `;` to the constraint, or -1.
 *
 * Judged on the code, not on the last character: a comment is not code. So
 * `x != 0; // why` is fine (the generator's `;` lands inside the comment, and
 * the user's is the one that ends the statement), a block scalar `x != 0` +
 * newline + `// x != 3;` is fine (the semicolon is a comment's), and
 * `x != 0;` followed by a block comment is not (the generator's comes after it). The
 * first cut tested `/;\s*$/` on the raw text: an ERROR on files that compile,
 * and a repair that moved the generator's `;` into a comment and broke them
 * (review finding, reproduced with a SystemVerilog front end).
 */
export function doubledSemicolon(text: string): number {
  const code = svBlank(`${text};`);
  const lastCode = (before: number): number => {
    let i = before - 1;
    while (i >= 0 && /\s/.test(code[i])) {
      i--;
    }
    return i;
  };
  const last = lastCode(code.length);
  if (last < 0 || code[last] !== ";") {
    return -1;
  }
  const prev = lastCode(last);
  if (prev < 0 || code[prev] !== ";") {
    return -1;
  }
  // `last` is the generator's own when it survived (it is past the text);
  // swallowed by a comment, both are the user's and the later one goes
  return last < text.length ? last : prev;
}

/**
 * Why the scoreboard `name` cannot have its prediction in C (`reference_model:
 * {language: c}`), or null. QuickUVM generates the DPI-C bridge on ONE shape only
 * — the bench's single, single-stream, unwindowed scoreboard, with plain agents —
 * and refuses the language everywhere else, because the other paths write their
 * `predict()` in SystemVerilog and would ignore it (probed on quick-uvm 1.3.0;
 * each line below is one of its validation errors). `name` is judged as if it
 * were the C one, so the panel can ask before the user picks.
 *
 * What is NOT a wall, probed the same way (each generates with its `.c` file):
 * a port with `type:` or `enum:`, a wide field on any agent but the first, a
 * second agent, a VIP agent (`from_vip`), a passive or responder agent,
 * `layout: packaged`, `kind: selftest`, a probe, a register model, clock and
 * reset domains. `kind: vip` and a single-stream scoreboard on a composition
 * are refused with or without C: they are not this function's.
 */
export function cPredictorBlocker(config: QuvmConfig, name: string): string | null {
  const list = config.analysis?.scoreboards;
  const sbs = (Array.isArray(list) ? list : []).filter((s) => s && typeof s === "object");
  const sb = sbs.find((s) => s.name === name);
  if (!sb) {
    return null;
  }
  if (sbs.length > 1) {
    return "a C predictor needs the bench's only scoreboard — with several, QuickUVM writes one SystemVerilog predict() per scoreboard";
  }
  if (sb.monitor) {
    return "a two-stream scoreboard predicts in SystemVerilog (the C bridge handles one transaction type)";
  }
  if (sb.window) {
    return "a windowed scoreboard predicts in SystemVerilog (its accumulate / verdict code is SystemVerilog)";
  }
  const agents = (Array.isArray(config.agents) ? config.agents : []).filter(
    (a) => a && typeof a === "object"
  );
  if ((Array.isArray(config.subenvs) ? config.subenvs : []).length) {
    return "a composition's scoreboards predict in SystemVerilog";
  }
  if (agents.some((a) => (a.replicas ?? 1) > 1 || (Array.isArray(a.instances) && a.instances.length))) {
    return "a bench with a replicated or multi-instance agent predicts in SystemVerilog, per instance";
  }
  if (agents.some((a) => Array.isArray((a as { parameters?: unknown }).parameters) && ((a as { parameters: unknown[] }).parameters.length > 0))) {
    return "a parameterized agent needs a SystemVerilog predictor (the C bridge needs concrete field widths)";
  }
  // the PRIMARY agent's fields (inputs, outputs, inouts), whichever agent the
  // scoreboard names as its source: with two agents and the scoreboard on the
  // second, a 65-bit field is refused on the first and generated on the second
  const wide = agentPortList(agents[0]).find((p) => portBits(p) > 64);
  if (wide) {
    return `the C bridge passes each field of the bench's first agent ("${agents[0]?.name ?? ""}") as a scalar of at most 64 bits — "${wide.name ?? ""}" is ${portBits(wide)} bits`;
  }
  return null;
}

/**
 * What QuickUVM refuses on the TOP of a composition (a configuration with
 * `subenvs`), each as a phrase that names the element and says why — or `[]`
 * when the bench can be composed. `config` is judged as if it were a
 * composition, so "Create subenv" can ask before it writes.
 *
 * Each line is one of the generator's refusals, probed on quick-uvm 1.3.0 (a
 * combinational top with two boundary agents and two blocks, then the one
 * change): `a `subenvs` top does not wire `analysis.coverage``, `a composition
 * scoreboard is two-stream`, `match/match_key/max_latency/window/
 * reference_model are not supported on a composition scoreboard yet`,
 * `whitebox `probes` are not yet supported on a subsystem bench`, ``regress`
 * is not yet supported on a subsystem bench`, `a `subenvs` top must not set
 * register_model/coverage_models`, `must not declare top-level `clock:`/
 * `resets:` lists`, `boundary agent …: `mode: responder` is not supported at a
 * subsystem top yet`, `parameters/instances/replicas are not supported at a
 * subsystem top yet`, and `kind: vip`, which drops `subenvs`.
 *
 * What is NOT here, probed the same way (each generates): a two-stream
 * scoreboard on two boundary agents, or from a boundary agent to a block's;
 * `match: in_order` and `reference_model: {language: sv}` spelled out; an
 * empty `analysis: {}`; tests, a sequence library, virtual sequences; a
 * passive boundary agent, one with an inout, an enum or a constraint;
 * `dut.unverified_ports`; a `clock:` mapping; `kind: selftest`. A CLOCKED top
 * is refused too (`clock 'clk' is not connected to the DUT`, with or without
 * boundary agents), but that is not a reason to refuse: `createSubenvs` makes
 * the top the combinational shell a composition needs. Fewer than two subenvs
 * is refused as well and is left to the user (the blocks are added one by one).
 */
export function compositionBlockers(config: QuvmConfig): string[] {
  const out: string[] = [];
  const objects = <T>(v: unknown): T[] =>
    Array.isArray(v) ? (v.filter((x) => x !== null && typeof x === "object") as T[]) : [];
  const quoted = (names: string[]): string => names.map((n) => `"${n}"`).join(", ");

  if (config.kind === "vip") {
    out.push("`kind: vip` (a VIP is agent packages only: it has no blocks to compose)");
  }
  if (Array.isArray(config.clock)) {
    out.push("a `clock:` list (each composed block carries its own clock)");
  }
  if (Array.isArray(config.reset)) {
    out.push("a `reset:` list (each composed block carries its own reset)");
  }
  for (const a of objects<QuvmAgent>(config.agents)) {
    const name = a.name ?? "";
    if (a.mode === "responder") {
      out.push(`the responder agent "${name}" (a responder belongs to a block's configuration)`);
    }
    if (typeof a.replicas === "number" && a.replicas > 1) {
      out.push(`the replicated agent "${name}" (no replicas on a composition's top)`);
    }
    const parameters = (a as { parameters?: unknown }).parameters;
    if (
      (Array.isArray(parameters) && parameters.length > 0) ||
      (Array.isArray(a.instances) && a.instances.length > 0)
    ) {
      out.push(`the parameterized agent "${name}" (no parameters on a composition's top)`);
    }
  }
  const analysis: QuvmAnalysis | null | undefined = config.analysis;
  const covered = (Array.isArray(analysis?.coverage) ? (analysis.coverage as unknown[]) : [])
    .map((c) =>
      typeof c === "string"
        ? c
        : c !== null && typeof c === "object"
          ? String((c as { agent?: unknown }).agent ?? "")
          : ""
    )
    .filter((n) => n !== "");
  if (covered.length) {
    out.push(
      `coverage on ${covered.join(", ")} (a composition's top wires no collector: coverage belongs to the blocks)`
    );
  }
  for (const sb of objects<QuvmScoreboard>(analysis?.scoreboards)) {
    const name = sb.name ?? "sbd";
    if (!sb.monitor) {
      out.push(
        `the single-stream scoreboard "${name}" (a composition's scoreboard compares two streams: give it a monitor)`
      );
    }
    const extras = [
      sb.match && sb.match !== "in_order" ? `match: ${sb.match}` : "",
      sb.match_key ? "match_key" : "",
      sb.max_latency ? "max_latency" : "",
      sb.window ? "a window" : "",
      sb.reference_model?.language === "c" ? "a C predictor" : "",
    ].filter((x) => x !== "");
    if (extras.length) {
      out.push(
        `scoreboard "${name}" with ${extras.join(", ")} (a composition's scoreboard is in-order and predicts in SystemVerilog)`
      );
    }
  }
  const probes = objects<QuvmProbe>(config.probes)
    .map((p) => p.name ?? "")
    .filter((n) => n !== "");
  if (probes.length) {
    out.push(
      `the probe${probes.length > 1 ? "s" : ""} ${quoted(probes)} (a probe's path is relative to one DUT, and a composition has one per block: probe the block's own configuration)`
    );
  }
  if (config.regress !== undefined && config.regress !== null) {
    out.push("a `regress:` block (QuickUVM generates no regression for a composition)");
  }
  if (config.register_model !== undefined && config.register_model !== null) {
    out.push("a register model (it belongs to a block's configuration)");
  }
  return out;
}

/** the number of bits of a port as QuickUVM counts them: packed dimensions
 *  multiply, the members of an inline struct add up; a width that is not in
 *  the YAML (a parameter, a user type) counts as its declared `width` */
function portBits(p: QuvmPort | { width?: number; packed_dims?: unknown; struct?: unknown }): number {
  const dims = (p as { packed_dims?: unknown }).packed_dims;
  if (Array.isArray(dims) && dims.length) {
    return dims.reduce<number>((n, d) => n * (typeof d === "number" && d > 0 ? d : 1), 1);
  }
  const members = (p as { struct?: unknown }).struct;
  if (Array.isArray(members) && members.length) {
    return members.reduce<number>(
      (n, m) => n + (m !== null && typeof m === "object" ? portBits(m as { width?: number }) : 0),
      0
    );
  }
  return typeof p.width === "number" ? p.width : 1;
}

/** an agent's ports in one list (inputs, outputs, inouts) */
function agentPortList(agent: QuvmAgent | undefined): QuvmPort[] {
  const p = agent?.ports;
  return [p?.inputs, p?.outputs, p?.inouts].flatMap((l) => (Array.isArray(l) ? l : []));
}

/** A cross-block scoreboard = an `analysis.scoreboards` entry with endpoints
 *  qualified `<subenv>.<agent>` (quick-uvm >= 1.0.0 — the top-level
 *  `subenv_scoreboards` key NO longer exists; 1.0 rejects it with a teaching error). */
export function isCrossBlockSb(
  sb: QuvmScoreboard,
  subenvNames: ReadonlySet<string>
): boolean {
  const dotted = (s: string | undefined): boolean => {
    if (!s) return false;
    const first = s.split(".")[0];
    return subenvNames.has(first) && first.length < s.length - 1;
  };
  return dotted(sb.source) || dotted(sb.monitor);
}

/** An agent's ports, flattened (name -> declared width) — inputs, outputs AND
 *  inouts: an inout the agent declares is a pin it claims (left out, it was
 *  drawn as unmapped in the design view and counted against the coverage). */
export function agentPorts(agent: QuvmAgent): Map<string, number> {
  const out = new Map<string, number>();
  for (const p of [
    ...(agent.ports?.inputs ?? []),
    ...(agent.ports?.outputs ?? []),
    ...(agent.ports?.inouts ?? []),
  ]) {
    if (p.name) {
      out.set(p.name, p.width ?? 1);
    }
  }
  return out;
}

/** the verification-view identity of one `analysis.scoreboards` entry */
export interface ScoreboardNode {
  /** `sb:<name|sbd>` (local, drawn in Env) or `xsb:<name>` (cross-block, drawn at
   *  the testbench level); repeated names get `#2`, `#3`, … in order */
  id: string;
  cross: boolean;
}

/**
 * docs/08 — the node id of EACH `analysis.scoreboards` entry, by index, or null
 * when the entry is not drawn (no `source`; a cross-block one without a name).
 * The single scheme behind buildTbScene, buildTbTree, checkConfig, the status
 * mapping and the YAML map: four places used to re-derive it and disagreed
 * (the badge on one box, the broken stub on another — the merge review of the
 * R1–R5 sprint). Local = has a `source` and is not cross-block.
 */
export function scoreboardNodeIds(config: QuvmConfig): (ScoreboardNode | null)[] {
  const subenvs = new Set(
    (config.subenvs ?? []).map((s) => s.name).filter((n): n is string => Boolean(n))
  );
  const usedSb = new Set<string>();
  const usedXsb = new Set<string>();
  return (config.analysis?.scoreboards ?? []).map((sb) => {
    if (isCrossBlockSb(sb, subenvs)) {
      if (!sb.name) {
        return null;
      }
      let id = `xsb:${sb.name}`;
      for (let n = 2; usedXsb.has(id); n++) {
        id = `xsb:${sb.name}#${n}`;
      }
      usedXsb.add(id);
      return { id, cross: true };
    }
    if (!sb.source) {
      return null;
    }
    const base = `sb:${sb.name ?? "sbd"}`;
    let id = base;
    for (let n = 2; usedSb.has(id); n++) {
      id = `${base}#${n}`;
    }
    usedSb.add(id);
    return { id, cross: false };
  });
}
