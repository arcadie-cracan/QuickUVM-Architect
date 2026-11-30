// The types of the QuickUVM config subset that the extension touches.
// Schema reference: the Pydantic models in quick_uvm/models.py (v1.0.0) and
// docs/quickuvm-schema-reference.md (probed empirically on the 1.0.0 build);
// docs/03-mapare-quickuvm.md remains the gesture mapping. Fields are optional —
// the YAML is also written by hand; the authoritative validation stays in QuickUVM
// (Pydantic), the extension only prevents model<->YAML divergences (docs/03).

import type { CoverageModel } from "./coverage";
import { agentGeneratedNames, no, yes } from "./sequences";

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
 * A second family is NOT refused by the generator: it exits 0 and leaves the
 * thing out (`IGNORED_ON_COMPOSITION`, found by the adversarial review of the
 * first cut, which had listed virtual sequences as "accepted"; each read in
 * the generated files). A composition's test always runs the generated top
 * sequence — every block's and every boundary agent's default sequence, in a
 * `fork … join` — so a declared virtual sequence gets no file, a test's
 * `vseq:` / `sequence:` is not started, `auto_vseq_mode: sequential` and
 * `auto_virtual_sequences: false` change nothing; and a `from_vip` boundary
 * agent is generated again, locally, instead of being referenced. A bench that
 * silently runs other stimulus is worse than a refusal, so these are walls too.
 * One more is refused only AFTER the shell: an agent that names a `reset:`,
 * which the shell no longer declares.
 *
 * What is NOT here, probed the same way (each generates): a two-stream
 * scoreboard on two boundary agents, or from a boundary agent to a block's;
 * `match: in_order` and `reference_model: {language: sv}` spelled out; an
 * empty `analysis: {}`, an empty `clock: []` / `reset: []` / `probes: []`;
 * tests, a sequence library; a passive boundary agent, one with an inout, an
 * enum or a constraint, one with its own `clock:` key; `dut.unverified_ports`;
 * a `clock:` mapping; `kind: selftest`. A CLOCKED top is refused too (`clock
 * 'clk' is not connected to the DUT`, with or without boundary agents), but
 * that is not a reason to refuse: `createSubenvs` makes the top the
 * combinational shell a composition needs. Fewer than two subenvs is refused
 * as well and is left to the user (the blocks are added one by one). What the
 * BLOCKS' own configurations may not have (a register model, more than one
 * clock, …) is not asked here: this reads the top alone.
 */
export function compositionBlockers(config: QuvmConfig): string[] {
  return describeComposition(compositionViolations(config));
}

/**
 * One thing a composition's top cannot have. `key` identifies it, and it is
 * by key that an edit is judged to INTRODUCE a violation: one per covered
 * agent, per scoreboard option, per probe. Judged on the phrases of
 * `compositionBlockers` instead, a repair in steps was refused — on a
 * hand-written composition with coverage on two agents, removing one changes
 * the phrase ("coverage on cmd, rsp" -> "coverage on cmd"), which read as new.
 */
export interface CompositionViolation {
  key: string;
  kind:
    | "vip"
    | "clock-list"
    | "reset-list"
    | "responder"
    | "replicated"
    | "parameterized"
    | "coverage"
    | "single-stream"
    | "option"
    | "probe"
    | "regress"
    | "register-model"
    | "vseq"
    | "test-sequence"
    | "auto-vseq"
    | "vip-agent"
    | "agent-reset"
    | "idle-tests"
    | "vseq-name";
  /** the agent, scoreboard, probe, virtual sequence or test; the setting as
   *  written for `auto-vseq`; "" where the violation is the bench's */
  name: string;
  /** `option`: which one (`match: out_of_order`, `max_latency`, …);
   *  `test-sequence`: the test's key (`vseq` or `sequence`) */
  option?: string;
}

// ------------------------------------------------- the installed generator
//
// A few rules of this module describe a DEFECT of the generator — a thing it
// accepts and does not do. They are right until a release fixes it, and wrong
// from then on: a wall around something that works, an error about a bench
// that runs. So they are limited to the generators before the fix, by the one
// fact that tells them apart: the version `quick-uvm` reports.
//
// The version is not in the YAML, and the rules are pure: the caller that
// knows it says so ONCE (`setGeneratorVersion`) — the host when the generator
// answers (`quick-uvm --version` at activation, the `version` of every
// `resolve`), the webview from `config/full.generator`, a test for the case
// it tests. UNKNOWN is the oldest behaviour: the walls stand. A wall that
// stands on a generator that no longer needs it refuses something legal and
// says why; a wall that is down on a generator that still needs it writes a
// bench that silently does something else.

let generator: { version: string; at: readonly [number, number, number]; pre: boolean } | null =
  null;

/**
 * The version in what quick-uvm says, or null: the bare `1.4.0` of `resolve`'s
 * JSON, or the `--version` line (`quick-uvm, version 1.4.0`; through the python
 * fallback `-c, version 1.4.0`). Strict on purpose (review): the first `x.y.z`
 * anywhere took a Python version, or a number in an executable's name, and a
 * WRONG version is worse than none — unknown is the safe side. A suffix is kept:
 * a pre-release (`1.4.0rc1`, `1.4.0.dev3`, `1.4.0-beta`) comes BEFORE its
 * release, which may not have the fix yet; a local or post build (`1.4.0+g12`,
 * `1.4.0.post1`) does not.
 */
export function parseGeneratorVersion(text: unknown): string | null {
  if (typeof text !== "string") {
    return null;
  }
  const re = (pre: string): RegExp =>
    new RegExp(`${pre}v?(\\d+)\\.(\\d+)\\.(\\d+)([0-9A-Za-z.+-]*)`, "i");
  const m =
    re("\\bversion\\s+").exec(text) ??
    (/^\s*[vV]?\d+\.\d+\.\d+[0-9A-Za-z.+-]*\s*$/.test(text) ? re("").exec(text) : null);
  return m ? `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}${m[4]}` : null;
}

/** is a version's suffix a pre-release (it comes before the release)? */
const preRelease = (suffix: string): boolean => suffix !== "" && !/^(\+|\.?post)/i.test(suffix);

/** Says which generator is installed (null / unreadable: unknown). Returns
 *  whether that CHANGED what is known — the host re-checks the configuration
 *  and posts it again when it did. */
export function setGeneratorVersion(version: string | null | undefined): boolean {
  const parsed = parseGeneratorVersion(version);
  const m = parsed ? /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(parsed) : null;
  const next = m
    ? {
        version: parsed as string,
        at: [Number(m[1]), Number(m[2]), Number(m[3])] as const,
        pre: preRelease(m[4]),
      }
    : null;
  const changed = (generator?.version ?? null) !== (next?.version ?? null);
  generator = next;
  return changed;
}

/** the installed generator's version as it was last said, or null (unknown) */
export function generatorVersion(): string | null {
  return generator ? generator.version : null;
}

/** Is the installed generator KNOWN to be at least this version? Unknown: no.
 *  A pre-release of exactly that version: no (it comes before the release). */
export function generatorAtLeast(major: number, minor: number, patch = 0): boolean {
  if (!generator) {
    return false;
  }
  const [a, b, c] = generator.at;
  if (a !== major) {
    return a > major;
  }
  if (b !== minor) {
    return b > minor;
  }
  return c !== patch ? c > patch : !generator.pre;
}

/** quick-uvm 1.4.0 (QuickUVM#144) renders what a composition's top used to
 *  accept and leave out, and gives its boundary agents their clock */
const compositionTopFixed = (): boolean => generatorAtLeast(1, 4);

/** the kinds QuickUVM does not REFUSE on a composition: BEFORE 1.4.0 it exits
 *  0 and leaves the thing out (see `compositionBlockers`); from 1.4.0 on it
 *  generates them, and they are no violation at all */
const IGNORED_ON_COMPOSITION = new Set<CompositionViolation["kind"]>([
  "vseq",
  "test-sequence",
  "auto-vseq",
  "vip-agent",
]);

/** is this one of the things a composition silently leaves out (true), or one
 *  the generator refuses (false)? */
export function ignoredOnComposition(v: CompositionViolation): boolean {
  return IGNORED_ON_COMPOSITION.has(v.kind);
}

/** `compositionBlockers`, one entry per violation (see `CompositionViolation`) */
export function compositionViolations(config: QuvmConfig): CompositionViolation[] {
  const out: CompositionViolation[] = [];
  // `ref` is what the KEY is made of when the name does not identify the thing
  const add = (
    kind: CompositionViolation["kind"],
    name = "",
    option?: string,
    ref: string = name
  ): void => {
    out.push({
      key: [kind, ref, option === undefined ? "" : option.split(":")[0]].join("\0"),
      kind,
      name,
      ...(option === undefined ? {} : { option }),
    });
  };
  const objects = <T>(v: unknown): T[] =>
    Array.isArray(v) ? (v.filter((x) => x !== null && typeof x === "object") as T[]) : [];
  // a count as the generator reads it: pydantic takes `replicas: "2"` for 2
  const count = (v: unknown): number =>
    typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;

  if (config.kind === "vip") {
    add("vip");
  }
  // an EMPTY list is no list to the generator (it tests truthiness)
  if (Array.isArray(config.clock) && config.clock.length > 0) {
    add("clock-list");
  }
  if (Array.isArray(config.reset) && config.reset.length > 0) {
    add("reset-list");
  }
  for (const a of objects<QuvmAgent>(config.agents)) {
    const name = a.name ?? "";
    if (a.from_vip !== undefined && a.from_vip !== null) {
      add("vip-agent", name);
    }
    if (typeof a.reset === "string" && a.reset !== "") {
      add("agent-reset", name);
    }
    if (a.mode === "responder") {
      add("responder", name);
    }
    if (count(a.replicas) > 1) {
      add("replicated", name);
    }
    const parameters = (a as { parameters?: unknown }).parameters;
    if (
      (Array.isArray(parameters) && parameters.length > 0) ||
      (Array.isArray(a.instances) && a.instances.length > 0)
    ) {
      add("parameterized", name);
    }
  }
  const analysis: QuvmAnalysis | null | undefined = config.analysis;
  for (const c of Array.isArray(analysis?.coverage) ? (analysis.coverage as unknown[]) : []) {
    const agent =
      typeof c === "string"
        ? c
        : c !== null && typeof c === "object"
          ? String((c as { agent?: unknown }).agent ?? "")
          : "";
    if (agent !== "") {
      add("coverage", agent);
    }
  }
  // A scoreboard is keyed by its name AND its place among the entries of that
  // name: an unnamed entry is not the one named `sbd` (the generator's name for
  // it, and the name prompt's default), and of two entries named alike each is
  // its own. Keyed by name alone, a new violation on a second one read as the
  // first one's, already there (review). The place is counted per name, so an
  // entry of another name written in front (the keeping folds write the new
  // one FIRST) moves nothing.
  const seen = new Map<string, number>();
  for (const sb of objects<QuvmScoreboard>(analysis?.scoreboards)) {
    const name = sb.name ?? "sbd";
    const slot = typeof sb.name === "string" ? `n:${sb.name}` : "unnamed";
    const nth = (seen.get(slot) ?? 0) + 1;
    seen.set(slot, nth);
    const ref = nth > 1 ? `${slot}#${nth}` : slot;
    if (!sb.monitor) {
      add("single-stream", name, undefined, ref);
    }
    for (const option of [
      sb.match && sb.match !== "in_order" ? `match: ${sb.match}` : "",
      sb.match_key ? "match_key" : "",
      // a bound of 0 is still a bound written in the file (the panel shows it)
      sb.max_latency !== undefined && sb.max_latency !== null ? "max_latency" : "",
      sb.window ? "a window" : "",
      sb.reference_model?.language === "c" ? "a C predictor" : "",
    ]) {
      if (option !== "") {
        add("option", name, option, ref);
      }
    }
  }
  for (const p of objects<QuvmProbe>(config.probes)) {
    if (p.name) {
      add("probe", p.name);
    }
  }
  if (config.regress !== undefined && config.regress !== null) {
    add("regress");
  }
  if (config.register_model !== undefined && config.register_model !== null) {
    add("register-model");
  }
  // --- what a composition leaves out without a word (`IGNORED_ON_COMPOSITION`)
  for (const v of objects<QuvmVseq>(config.virtual_sequences)) {
    if (typeof v.name === "string" && v.name !== "") {
      add("vseq", v.name);
    }
  }
  for (const t of objects<QuvmTest>(config.tests)) {
    const name = typeof t.name === "string" ? t.name : "";
    if (typeof t.vseq === "string" && t.vseq !== "") {
      add("test-sequence", name, "vseq");
    }
    if (t.sequence !== undefined && t.sequence !== null) {
      add("test-sequence", name, "sequence");
    }
  }
  if (config.auto_vseq_mode === "sequential") {
    add("auto-vseq", "auto_vseq_mode: sequential", undefined, "auto_vseq_mode");
  }
  if (config.auto_virtual_sequences === false) {
    add("auto-vseq", "auto_virtual_sequences: false", undefined, "auto_virtual_sequences");
  }
  // ...on the generators that leave them out. From 1.4.0 on they are generated.
  if (!compositionTopFixed()) {
    return out;
  }
  // From 1.4.0 the left-out things are generated — and the generator REFUSES
  // two shapes they can take (found by the review of #91, each asked of 1.4.0;
  // dropping the walls whole let the gestures walk into them): a test left
  // with nothing to start, and a declared virtual sequence named like another
  // generated file. Keyed per test / per name, like the others.
  const kept = out.filter((v) => !ignoredOnComposition(v));
  out.length = 0;
  out.push(...kept);
  for (const test of compositionIdleTests(config)) {
    add("idle-tests", test);
  }
  for (const name of compositionVseqNameClashes(config)) {
    add("vseq-name", name);
  }
  return out;
}

/** why each kind of thing has no place on a composition's top — one text for
 *  the mutations' refusal and for the panel's disabled choices */
const COMPOSITION_WHY: Record<CompositionViolation["kind"], string> = {
  vip: "a VIP is agent packages only: it has no blocks to compose",
  "clock-list": "each composed block carries its own clock",
  "reset-list": "each composed block carries its own reset",
  responder: "a responder belongs to a block's configuration",
  replicated: "no replicas on a composition's top",
  parameterized: "no parameters on a composition's top",
  coverage: "a composition's top wires no collector: coverage belongs to the blocks",
  "single-stream": "a composition's scoreboard compares two streams: give it a monitor",
  option: "a composition's scoreboard is in-order and predicts in SystemVerilog",
  probe:
    "a probe's path is relative to one DUT, and a composition has one per block: probe the block's own configuration",
  regress: "QuickUVM generates no regression for a composition",
  "register-model": "it belongs to a block's configuration",
  vseq: "a composition's tests run the generated top sequence, every default sequence in parallel: a declared virtual sequence gets no file",
  "test-sequence":
    "a composition's tests run the generated top sequence, every default sequence in parallel: a test's own choice is not started",
  "auto-vseq":
    "a composition's tests run the generated top sequence, every default sequence in parallel: the setting changes nothing",
  "vip-agent":
    "a composition generates a boundary agent again, in the bench: the VIP is not referenced",
  "agent-reset": "a composition's top declares no reset: its blocks carry their own",
  "idle-tests":
    "with `auto_virtual_sequences: false` a test that names no `vseq:` / `sequence:` starts the first boundary agent's default sequence, and this top has no active one: name `vseq: <top>_vseq` on the test, or leave the automatic sequence on",
  "vseq-name":
    "a composition is generated into one folder and compiled into one name space: the virtual sequence needs a name no other generated file has",
};

/**
 * Why the panel does not OFFER a gesture that would put a thing of this kind
 * on the bench's top — the bench is a composition, and the mutation behind the
 * gesture would refuse it (`compGuarded` in `src/yamlops.ts`) — or null on a
 * bench without blocks. The panel asks per CHOICE, and never for the value a
 * control already shows: a hand-written composition that has such a thing must
 * keep the way back (the mutations judge an edit by what it introduces; the
 * panel by what the choice would add).
 */
export function compositionForbids(
  config: QuvmConfig | null | undefined,
  kind: CompositionViolation["kind"]
): string | null {
  const subenvs: unknown = config?.subenvs;
  if (!Array.isArray(subenvs) || subenvs.length === 0) {
    return null;
  }
  if (IGNORED_ON_COMPOSITION.has(kind) && compositionTopFixed()) {
    return null; // quick-uvm >= 1.4.0 generates it: nothing to hold back
  }
  return `not on a composition (a bench with subenvs) — ${COMPOSITION_WHY[kind]}`;
}

/**
 * The agents with `replicas` > 1 on a bench whose env is PACKAGED — refused by
 * quick-uvm 1.4.0 (QuickUVM#125: "`replicas` … is supported on the default
 * `layout: flat` only"), and a bench 1.3.0 generated broken (the packaged env
 * package included per-instance files that were not generated, and left the
 * generated ones included by nothing — exit 0). So on every generator. A
 * `kind: vip` is not refused (it emits agent packages, no env package). A count
 * is read the generator's way (`"2"` is 2).
 */
export function replicasWherePackaged(config: QuvmConfig | null | undefined): string[] {
  if (!config || config.layout !== "packaged" || config.kind === "vip") {
    return [];
  }
  return replicatedAgents(config);
}

/** the agents of a configuration with `replicas` > 1 or with `instances` */
export function replicatedAgents(config: QuvmConfig | null | undefined): string[] {
  const count = (v: unknown): number =>
    typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  return mappings<QuvmAgent>(config?.agents)
    .filter(
      (a) =>
        count(a.replicas) > 1 || (Array.isArray(a.instances) && a.instances.length > 0)
    )
    .map((a) => (typeof a.name === "string" ? a.name : ""));
}

/** Why `replicas` > 1 is not offered on this bench, or null (`replicasWherePackaged`) */
export function replicasForbids(config: QuvmConfig | null | undefined): string | null {
  return config && config.layout === "packaged" && config.kind !== "vip"
    ? "not on a packaged bench — the packaged env does not carry the per-replica components: switch the layout to flat first"
    : null;
}

/** the entries of a list that are mappings (a half-typed file has others) */
function mappings<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v.filter((x) => x !== null && typeof x === "object") as T[]) : [];
}

/** a subsystem top: a configuration that composes blocks */
const isComposition = (config: QuvmConfig | null | undefined): boolean =>
  Array.isArray(config?.subenvs) && (config?.subenvs as unknown[]).length > 0;

/**
 * The tests of a composition's top that quick-uvm >= 1.4.0 leaves with nothing
 * to start, or []: `auto_virtual_sequences: false`, no boundary agent that sends
 * stimulus, and the tests that name neither `vseq:` nor `sequence:` (no `tests:`
 * key is the default `test1`). The generator refuses the configuration
 * (`… leaves test […] with nothing to start`). A `from_vip` agent is counted as
 * one that sends: its `active` is in the VIP's manifest, and an unknown is no
 * reason to refuse.
 */
export function compositionIdleTests(config: QuvmConfig | null | undefined): string[] {
  // before 1.4.0 the setting was ignored on a composition (a wall of its own)
  if (!compositionTopFixed() || !config || !isComposition(config) || !no(config.auto_virtual_sequences)) {
    return [];
  }
  const sends = mappings<QuvmAgent>(config.agents).some((a) =>
    a.from_vip !== undefined && a.from_vip !== null
      ? true
      : !no(a.active) && (a.mode !== "responder" || yes((a as { proactive?: unknown }).proactive))
  );
  if (sends) {
    return [];
  }
  const tests: QuvmTest[] =
    config.tests === undefined || config.tests === null
      ? [{ name: "test1" }]
      : mappings<QuvmTest>(config.tests);
  return tests
    .filter(
      (t) =>
        !(typeof t.vseq === "string" && t.vseq !== "") &&
        (t.sequence === undefined || t.sequence === null)
    )
    .map((t) => (typeof t.name === "string" ? t.name : ""));
}

/**
 * The names quick-uvm >= 1.4.0 generates for a composition, as far as the
 * configurations say them — a declared virtual sequence may take none
 * (`compositionVseqNameClashes`). The top's own classes and files, its tests, its
 * agents' classes and library sequences; with `blocks` (the composed blocks'
 * configurations by subenv name, which only the host can read) the blocks' too —
 * except a block composed under a namespace (a config composed twice, or a
 * `namespace:` key), whose names the generator prefixes. Not exhaustive: the
 * generator's file list is the authority, and refuses what this misses.
 */
export function compositionGeneratedNames(
  config: QuvmConfig,
  blocks?: Record<string, QuvmConfig | null | undefined> | null
): Set<string> {
  const out = new Set<string>();
  const levelNames = (dut: unknown): string[] =>
    typeof dut === "string" && dut !== ""
      ? ["vseq", "base_vseq", "env", "env_cfg", "env_pkg", "virtual_sequencer", "base_test", "test_pkg"].map(
          (s) => `${dut}_${s}`
        )
      : [];
  const agentNames = (cfg: QuvmConfig): void => {
    for (const a of mappings<QuvmAgent>(cfg.agents)) {
      if (typeof a.name === "string" && a.name !== "") {
        for (const n of agentGeneratedNames(a.name)) {
          out.add(n);
        }
      }
      for (const s of mappings<{ name?: unknown }>((a as { sequences?: unknown }).sequences)) {
        if (typeof s.name === "string") {
          out.add(s.name);
        }
      }
    }
  };
  for (const n of levelNames(config.dut?.name)) {
    out.add(n);
  }
  out.add(typeof config.top_name === "string" && config.top_name ? config.top_name : "tb_top");
  out.add("clkgen");
  const tests =
    config.tests === undefined || config.tests === null
      ? [{ name: "test1" }]
      : mappings<QuvmTest>(config.tests);
  for (const t of tests) {
    if (typeof t.name === "string") {
      out.add(t.name);
    }
  }
  agentNames(config);
  const subenvs = mappings<{ name?: unknown; config?: unknown; namespace?: unknown }>(config.subenvs);
  const paths = subenvs.map((s) => s.config);
  for (const s of subenvs) {
    const block = typeof s.name === "string" ? blocks?.[s.name] : undefined;
    const prefixed =
      (s.namespace !== undefined && s.namespace !== null && s.namespace !== false) ||
      paths.filter((p) => p === s.config).length > 1;
    if (!block || typeof block !== "object" || prefixed) {
      continue;
    }
    for (const n of levelNames(block.dut?.name)) {
      out.add(n);
    }
    agentNames(block);
    for (const v of mappings<QuvmVseq>(block.virtual_sequences)) {
      if (typeof v.name === "string") {
        out.add(v.name);
      }
    }
  }
  return out;
}

/** the declared virtual sequences of a composition's top that are named like
 *  another generated file (`compositionGeneratedNames`): quick-uvm >= 1.4.0
 *  refuses them, and generates one file for the two otherwise */
export function compositionVseqNameClashes(
  config: QuvmConfig | null | undefined,
  blocks?: Record<string, QuvmConfig | null | undefined> | null
): string[] {
  // before 1.4.0 a declared virtual sequence got no file at all (a wall of its own)
  if (!compositionTopFixed() || !config || !isComposition(config)) {
    return [];
  }
  const taken = compositionGeneratedNames(config, blocks);
  return mappings<QuvmVseq>(config.virtual_sequences)
    .map((v) => v.name)
    .filter((n): n is string => typeof n === "string" && taken.has(n));
}

/**
 * quick-uvm >= 1.4.0: the composition's top and its clocked blocks give their
 * clocks in different units, while something is on the top's own `clk` (a
 * boundary agent, or a combinational block). The top's `clk` is generated from
 * the TOP's `clock:` under the blocks' -timescale, and the generator refuses the
 * pair ("Give the top its clock in `<unit>`"). The successor of
 * `boundaryClockUndriven`, which 1.4.0 fixed by giving the boundary agents that
 * very clock (found by the review of #91: the old rule was silenced, and this
 * one was not there). Null on older generators (the mixed shape was a silent
 * wrong period there, not reported), and when a block is unknown or nested.
 */
export function compositionClockUnitMismatch(
  config: QuvmConfig | null | undefined,
  blocks: Record<string, QuvmConfig | null | undefined> | null | undefined
): { top: string; blocks: string } | null {
  if (!compositionTopFixed() || !config || !isComposition(config)) {
    return null;
  }
  const unitOf = (cfg: QuvmConfig): string => {
    const c: unknown = cfg.clock;
    const first = Array.isArray(c) ? c[0] : c;
    const u = first !== null && typeof first === "object" ? (first as { unit?: unknown }).unit : undefined;
    return typeof u === "string" && u !== "" ? u : "ns";
  };
  const units = new Set<string>();
  let combinational = false;
  for (const s of mappings<{ name?: unknown }>(config.subenvs)) {
    const block = typeof s.name === "string" ? blocks?.[s.name] : undefined;
    if (!block || typeof block !== "object" || isComposition(block)) {
      return null; // not read, or nested: nothing is claimed
    }
    if (yes((block.dut as { combinational?: unknown } | undefined)?.combinational)) {
      combinational = true;
    } else {
      units.add(unitOf(block));
    }
  }
  if (units.size !== 1) {
    return null; // no clocked block, or blocks that disagree (refused on its own)
  }
  const [leaf] = units;
  const onClk = mappings<QuvmAgent>(config.agents).length > 0 || combinational;
  const top = unitOf(config);
  return onClk && top !== leaf ? { top, blocks: leaf } : null;
}

/** Why "Off" is not offered for `auto_virtual_sequences` on this configuration,
 *  or null: on quick-uvm >= 1.4.0 it would leave a test with nothing to start
 *  (`compositionIdleTests`) */
export function autoVseqOffBlocker(config: QuvmConfig | null | undefined): string | null {
  if (!compositionTopFixed() || !config) {
    return null;
  }
  const idle = compositionIdleTests({ ...config, auto_virtual_sequences: false });
  return idle.length
    ? `not on this composition — ${COMPOSITION_WHY["idle-tests"]}`
    : null;
}

/** On quick-uvm >= 1.4.0, what a test's own sequence MEANS on a composition, or
 *  null: it runs that and nothing else, so the composed blocks get no stimulus.
 *  The panel says it under the rows that choose one (review of #91: with the
 *  wall gone, nothing said it). */
export function compositionStimulusNote(config: QuvmConfig | null | undefined): string | null {
  if (!compositionTopFixed() || !config || !isComposition(config)) {
    return null;
  }
  const top = typeof config.dut?.name === "string" ? config.dut.name : "<top>";
  return `on a composition a test that names its own virtual sequence or sequence runs only that — the composed blocks get no stimulus; \`${top}_vseq\` is what runs them`;
}

/** the violations as phrases, each naming its element and saying why — what
 *  belongs together is said together (the covered agents, a scoreboard's
 *  options, the probes) */
export function describeComposition(violations: CompositionViolation[]): string[] {
  const out: string[] = [];
  const done = new Set<string>();
  const quoted = (names: string[]): string => names.map((n) => `"${n}"`).join(", ");
  for (const v of violations) {
    switch (v.kind) {
      case "vip":
        out.push(`\`kind: vip\` (${COMPOSITION_WHY[v.kind]})`);
        break;
      case "clock-list":
        out.push(`a \`clock:\` list (${COMPOSITION_WHY[v.kind]})`);
        break;
      case "reset-list":
        out.push(`a \`reset:\` list (${COMPOSITION_WHY[v.kind]})`);
        break;
      case "responder":
        out.push(`the responder agent "${v.name}" (${COMPOSITION_WHY[v.kind]})`);
        break;
      case "replicated":
        out.push(`the replicated agent "${v.name}" (${COMPOSITION_WHY[v.kind]})`);
        break;
      case "parameterized":
        out.push(`the parameterized agent "${v.name}" (${COMPOSITION_WHY[v.kind]})`);
        break;
      case "coverage": {
        if (done.has("coverage")) {
          break;
        }
        done.add("coverage");
        const agents = violations.filter((x) => x.kind === "coverage").map((x) => x.name);
        out.push(`coverage on ${agents.join(", ")} (${COMPOSITION_WHY[v.kind]})`);
        break;
      }
      case "single-stream":
        out.push(`the single-stream scoreboard "${v.name}" (${COMPOSITION_WHY[v.kind]})`);
        break;
      case "option": {
        const group = `option\0${v.name}`;
        if (done.has(group)) {
          break;
        }
        done.add(group);
        const options = violations
          .filter((x) => x.kind === "option" && x.name === v.name)
          .map((x) => x.option ?? "");
        out.push(`scoreboard "${v.name}" with ${options.join(", ")} (${COMPOSITION_WHY[v.kind]})`);
        break;
      }
      case "probe": {
        if (done.has("probe")) {
          break;
        }
        done.add("probe");
        const probes = violations.filter((x) => x.kind === "probe").map((x) => x.name);
        out.push(
          `the probe${probes.length > 1 ? "s" : ""} ${quoted(probes)} (${COMPOSITION_WHY[v.kind]})`
        );
        break;
      }
      case "regress":
        out.push(`a \`regress:\` block (${COMPOSITION_WHY[v.kind]})`);
        break;
      case "register-model":
        out.push(`a register model (${COMPOSITION_WHY[v.kind]})`);
        break;
      case "vseq": {
        if (done.has("vseq")) {
          break;
        }
        done.add("vseq");
        const names = violations.filter((x) => x.kind === "vseq").map((x) => x.name);
        out.push(
          `the virtual sequence${names.length > 1 ? "s" : ""} ${quoted(names)} (${COMPOSITION_WHY[v.kind]})`
        );
        break;
      }
      case "test-sequence": {
        if (done.has("test-sequence")) {
          break;
        }
        done.add("test-sequence");
        const tests = [
          ...new Set(violations.filter((x) => x.kind === "test-sequence").map((x) => x.name)),
        ];
        out.push(
          `the sequence chosen for test${tests.length > 1 ? "s" : ""} ${quoted(tests)} (${COMPOSITION_WHY[v.kind]})`
        );
        break;
      }
      case "auto-vseq":
        out.push(`\`${v.name}\` (${COMPOSITION_WHY[v.kind]})`);
        break;
      case "vip-agent":
        out.push(`the VIP agent "${v.name}" (${COMPOSITION_WHY[v.kind]})`);
        break;
      case "idle-tests": {
        if (done.has("idle-tests")) {
          break;
        }
        done.add("idle-tests");
        const tests = violations.filter((x) => x.kind === "idle-tests").map((x) => x.name);
        out.push(
          `test${tests.length > 1 ? "s" : ""} ${quoted(tests)} with nothing to start (${COMPOSITION_WHY[v.kind]})`
        );
        break;
      }
      case "vseq-name": {
        if (done.has("vseq-name")) {
          break;
        }
        done.add("vseq-name");
        const names = violations.filter((x) => x.kind === "vseq-name").map((x) => x.name);
        out.push(
          `the virtual sequence${names.length > 1 ? "s" : ""} ${quoted(names)}, named like another generated file (${COMPOSITION_WHY[v.kind]})`
        );
        break;
      }
      case "agent-reset":
        out.push(`agent "${v.name}" with its own \`reset:\` (${COMPOSITION_WHY[v.kind]})`);
        break;
    }
  }
  return out;
}

/**
 * The agents of a composition's top that get NO CLOCK from the generator, or
 * `[]` (found by the adversarial review of the shell, compiled and simulated
 * on Xcelium 25.09: `*W,CSINFI implicit wire has no fanin (tb_top.clk)`, the
 * net stays `z`, the test has not ended after 5 ms).
 *
 * quick-uvm 1.3.0 instantiates every boundary agent's interface on `clk`
 * (`cmd_if cmd_if_inst (clk);`) and declares and drives that net only when no
 * block is clocked, or when at least one block is combinational — the shared
 * cadence of the combinational leaves (`templates/subenv_top.sv.j2`). With
 * every block clocked each has its own `<block>_clk`, and `clk` is an implicit
 * wire nobody drives: exit 0, elaborates with a warning, never ends. That is
 * the default outcome of "Create subenv" on a bench with agents over
 * sequential blocks — and no shape of the TOP avoids it (a clocked top is
 * refused, `compositionBlockers`).
 *
 * `blocks`: the composed blocks' configurations by subenv name, as far as the
 * host could read them. Silent unless EVERY block is known to be a clocked
 * leaf: an unreadable block, or one that is itself a composition (its leaves
 * are in files this does not have), may bring the shared clock.
 *
 * When the generator declares the net, this becomes a false error: it is to be
 * limited to the generators before the fix, not dropped (QuickUVM#140;
 * docs/upstream-quickuvm-composition-findings.md).
 */
export function boundaryClockUndriven(
  config: QuvmConfig | null | undefined,
  blocks: Record<string, QuvmConfig | null | undefined> | null | undefined
): { agents: string[]; blocks: string[] } | null {
  if (compositionTopFixed()) {
    return null; // quick-uvm >= 1.4.0 declares and drives the net (QuickUVM#140)
  }
  const subenvs: unknown = config?.subenvs;
  if (!config || !Array.isArray(subenvs) || subenvs.length < 2) {
    return null; // fewer than two blocks is no composition the generator takes
  }
  const agents = (Array.isArray(config.agents) ? (config.agents as unknown[]) : [])
    .map((a) => (a !== null && typeof a === "object" ? (a as { name?: unknown }).name : undefined))
    .filter((n): n is string => typeof n === "string" && n !== "");
  if (agents.length === 0) {
    return null;
  }
  const names: string[] = [];
  for (const s of subenvs as unknown[]) {
    const name = s !== null && typeof s === "object" ? (s as { name?: unknown }).name : undefined;
    const block = typeof name === "string" ? blocks?.[name] : undefined;
    if (typeof name !== "string" || !block || typeof block !== "object") {
      return null; // not read: nothing is claimed about it
    }
    if (Array.isArray(block.subenvs) && block.subenvs.length > 0) {
      return null; // a nested composition: its leaves decide, and are elsewhere
    }
    const dut: unknown = block.dut;
    if (dut === null || typeof dut !== "object" || yes((dut as { combinational?: unknown }).combinational)) {
      return null; // a combinational leaf brings the shared `clk`
    }
    names.push(name);
  }
  return { agents, blocks: names };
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

/** what `soleScoreboardOffFirst` found: the entry, its source and the first agent */
export interface OffFirstScoreboard {
  /** the index of the entry in `analysis.scoreboards` (always 0: it is the only one) */
  index: number;
  /** the entry's `name`, or undefined for an unnamed one (generated as `sbd`) */
  name: string | undefined;
  /** the agent the scoreboard reads */
  source: string;
  /** the bench's first agent, whose transaction the scoreboard is generated for */
  first: string;
}

const hasParameters = (a: QuvmAgent | undefined): boolean => {
  const p = (a as { parameters?: unknown } | undefined)?.parameters;
  return Array.isArray(p) && p.length > 0;
};

/**
 * The bench's ONLY scoreboard, single-stream, reading an agent that is not the
 * FIRST one — or null. QuickUVM types the classes of a sole single-stream
 * scoreboard (predictor, scoreboard, comparator, a windowed reference model,
 * the C bridge) with `agents[0]`'s sequence item whatever `source` says, while
 * the environment connects the agent `source` names: `generate` exits 0 and
 * the bench does not elaborate (QuickUVM#137; probed on quick-uvm 1.3.0 and
 * elaborated with Xcelium on thirteen shapes — flat and packaged, a selftest,
 * three agents, a passive or responder first agent, with coverage, unnamed,
 * an agent-driven reset, windowed, in C, a VIP agent as the first one or as
 * the source). What is NOT this shape, compiled the same way: a two-stream
 * scoreboard in either order, two scoreboards (each is typed with its own
 * source), and the same bench with the source agent first.
 *
 * Silent where the generator REFUSES the file, so that the message ("would
 * generate and not elaborate") is never said about a bench that does not
 * generate — each refusal read on 1.3.0: a `monitor` that is there at all,
 * even `""` (the generator tests `is not None`: two-stream, or refused for
 * the value); a replicated or multi-instance agent next to a second agent; a
 * parameterized agent that is not the first (its own message says to reorder);
 * a composition (a single-stream scoreboard is refused there); `kind: vip`; a
 * `source` that names no agent (`sb-unknown-agent` says that). And silent for
 * two agents that name the same `sequence_item`: the types agree (that bench
 * writes one item file for two agents — another problem).
 *
 * A VIP agent is NOT a reason for silence (the first cut had it): its item
 * comes from the VIP's package and the local agent's from its own, so the two
 * can never be one type — compiled, both ways round.
 */
export function soleScoreboardOffFirst(config: QuvmConfig): OffFirstScoreboard | null {
  const list = config.analysis?.scoreboards;
  if (!Array.isArray(list) || list.length !== 1) {
    return null;
  }
  const sb = list[0];
  if (!sb || typeof sb !== "object" || (sb.monitor !== undefined && sb.monitor !== null)) {
    return null;
  }
  if (typeof sb.source !== "string" || !sb.source) {
    return null;
  }
  if ((Array.isArray(config.subenvs) ? config.subenvs : []).length || config.kind === "vip") {
    return null;
  }
  // the generator's first agent is the first ENTRY: a null or nameless one is a
  // file it refuses, not a list to read around
  const all: unknown[] = Array.isArray(config.agents) ? config.agents : [];
  const first = all[0] as QuvmAgent | null | undefined;
  if (!first || typeof first !== "object" || typeof first.name !== "string" || !first.name) {
    return null;
  }
  const agents = all.filter((a): a is QuvmAgent => Boolean(a) && typeof a === "object");
  const source = agents.find((a) => a.name === sb.source);
  if (!source || source === first || first.name === sb.source) {
    return null;
  }
  if (
    agents.some((a) => Number(a.replicas ?? 1) > 1 || (Array.isArray(a.instances) && a.instances.length > 0)) ||
    hasParameters(source)
  ) {
    return null;
  }
  if (first.sequence_item !== undefined && first.sequence_item === source.sequence_item) {
    return null;
  }
  return {
    index: 0,
    name: typeof sb.name === "string" && sb.name ? sb.name : undefined,
    source: sb.source,
    first: first.name,
  };
}

/** what moving an agent to the front of `agents` changes besides the order */
export interface AgentFirstEffects {
  /** why quick-uvm would refuse the bench after the move, or null */
  blocker: string | null;
  /** the tests that run a default sequence and would start it on another agent
   *  (`tests` is empty when the file declares no test: the generator's own) */
  retargeted: { tests: string[]; from: string; to: string } | null;
  /** a responder-only bench whose tests would wait on another clock */
  waitClock: { from: string; to: string } | null;
  /** the auto virtual sequence is sequential: it follows the agents' order */
  vseqOrder: boolean;
  /** a VIP agent's `active` / `mode` are in its own file: `retargeted` may be
   *  incomplete */
  unsure: boolean;
}

/**
 * The first agent is QuickUVM's PRIMARY one, and more than the scoreboard
 * follows it — each of these read in the generator (1.3.0) and held against
 * it by `test:e2e` scenario 19:
 *
 * - a WALL: only the first agent of a flat bench may be parameterized
 *   (`models.py`: the DUT stub and tb_top thread agents[0]'s parameters), so
 *   moving another agent in front of a parameterized one is refused;
 * - a test with neither `vseq:` nor `sequence:` runs the DEFAULT sequence of
 *   the first agent that sends stimulus (active, and not a responder unless
 *   proactive) whenever there is no auto virtual sequence — and there is none
 *   once the file declares a virtual sequence, sets `auto_virtual_sequences:
 *   false` or has fewer than two such agents. Such a test changes agent with
 *   the order, and nothing in the YAML diff says so;
 * - a responder-only bench waits on the first agent's clock;
 * - a SEQUENTIAL auto virtual sequence runs the agents in their order.
 *
 * (The interface a top-driven reset reaches the DUT through changes too, with
 * no effect: every interface takes the same net. An agent-driven reset stays
 * with its agent.) `name` already first, or missing: nothing.
 */
export function agentFirstEffects(config: QuvmConfig, name: string): AgentFirstEffects {
  const none: AgentFirstEffects = {
    blocker: null,
    retargeted: null,
    waitClock: null,
    vseqOrder: false,
    unsure: false,
  };
  const agents = (Array.isArray(config.agents) ? config.agents : []).filter(
    (a) => a && typeof a === "object"
  );
  const at = agents.findIndex((a) => a.name === name);
  if (at <= 0) {
    return none;
  }
  const first = agents[0];
  const moved = agents[at];
  if (hasParameters(first)) {
    return {
      ...none,
      blocker: `agent "${first.name ?? ""}" is parameterized, and quick-uvm lets only the FIRST agent of a flat bench carry parameters`,
    };
  }
  const sends = (list: QuvmAgent[]): QuvmAgent[] =>
    list.filter(
      (a) => !no(a.active) && (a.mode !== "responder" || yes((a as { proactive?: unknown }).proactive))
    );
  const out: AgentFirstEffects = {
    ...none,
    unsure: agents.some((a) => (a as { from_vip?: unknown }).from_vip !== undefined),
  };
  const stimulus = sends(agents);
  if (!stimulus.length && agents.some((a) => !no(a.active))) {
    // responder-only: each test waits N periods of the first agent's clock
    const clocks = Array.isArray(config.clock) ? config.clock : [];
    const fallback = (clocks[0] as { name?: string } | undefined)?.name;
    const clockOf = (a: QuvmAgent): string | undefined => a.clock ?? fallback;
    if (clocks.length > 1 && clockOf(first) !== clockOf(moved)) {
      out.waitClock = { from: first.name ?? "", to: name };
    }
    return out;
  }
  const declaresVseq = Array.isArray(config.virtual_sequences) && config.virtual_sequences.length > 0;
  if (!declaresVseq && !no(config.auto_virtual_sequences) && stimulus.length >= 2) {
    // the auto virtual sequence starts every stimulus agent: no test changes agent
    out.vseqOrder = config.auto_vseq_mode === "sequential";
    return out;
  }
  const primary = (list: QuvmAgent[]): string => (sends(list)[0] ?? list[0]).name ?? "";
  const from = primary(agents);
  const to = primary([moved, ...agents.filter((_, i) => i !== at)]);
  if (from !== to) {
    const declared = Array.isArray(config.tests) ? config.tests.filter((t) => t && typeof t === "object") : [];
    const tests = declared
      .filter((t) => !t.vseq && !t.sequence)
      .map((t) => (typeof t.name === "string" ? t.name : ""))
      .filter(Boolean);
    if (!declared.length || tests.length) {
      out.retargeted = { tests, from, to };
    }
  }
  return out;
}

/** the two names of an agent that become FILES of their own: `<interface>.sv`
 *  and `<sequence_item>.svh` */
export type AgentFileName = "interface" | "sequence_item";
export const AGENT_FILE_NAMES: readonly AgentFileName[] = ["interface", "sequence_item"];

/** the names `createAgent` gives an agent's interface and sequence item */
export const ownAgentNames = (agent: string): Record<AgentFileName, string> => ({
  interface: `${agent}_if`,
  sequence_item: `${agent}_seq_item`,
});

/** Two names that are ONE file where the file system ignores letter case
 *  (Windows, macOS): quick-uvm names its files after them, and `Bus_if.sv`
 *  written after `bus_if.sv` replaces it (generated on Windows: "1 updated",
 *  a `.bak.0`, and a tb_top that instantiates an interface defined nowhere). */
export const sameFileName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

/** a plain word YAML 1.1 reads as a boolean or null: the generator (a 1.1
 *  loader) refuses it as a name, so nothing is said about it here */
const YAML11_WORD = /^(y|n|yes|no|on|off|true|false|null|~)$/i;

interface NamedAgent {
  agent: QuvmAgent;
  name: string;
  index: number;
}

/** the entries of `agents` that are mappings with a name, by index */
function namedAgents(config: QuvmConfig): NamedAgent[] {
  const all: unknown[] = Array.isArray(config.agents) ? config.agents : [];
  const out: NamedAgent[] = [];
  all.forEach((a, index) => {
    const agent = a as QuvmAgent | null;
    if (agent && typeof agent === "object" && typeof agent.name === "string" && agent.name) {
      out.push({ agent, name: agent.name, index });
    }
  });
  return out;
}

/** ... those that name their own files: a VIP reference left out (its
 *  interface and item are in the VIP's manifest, another file) */
const namingAgents = (config: QuvmConfig): NamedAgent[] =>
  namedAgents(config).filter((a) => (a.agent as { from_vip?: unknown }).from_vip === undefined);

/** the usable value of an agent's `interface` / `sequence_item`, or null */
function fileNameOf(agent: QuvmAgent, field: AgentFileName): string | null {
  const v = agent[field];
  return typeof v === "string" && v && !YAML11_WORD.test(v) ? v : null;
}

/** The agent, other than `except`, whose `field` is the same FILE as `name`
 *  (letter case apart) — with its own spelling — or null. */
export function agentNaming(
  config: QuvmConfig,
  field: AgentFileName,
  name: string,
  except?: string
): { agent: string; name: string } | null {
  for (const a of namingAgents(config)) {
    const value = fileNameOf(a.agent, field);
    if (a.name !== except && value !== null && sameFileName(value, name)) {
      return { agent: a.name, name: value };
    }
  }
  return null;
}

/** two agents whose names are one generated file */
export interface SharedAgentName {
  /** the LATER agent — the one whose file replaces the earlier agent's */
  agent: string;
  /** its index in `agents` */
  agentIndex: number;
  /** `name`: the AGENTS' names themselves, which differ only by letter case */
  field: AgentFileName | "name";
  /** the later agent's spelling */
  name: string;
  /** the earlier agent that has it too ... */
  otherAgent: string;
  /** ... in its own spelling */
  otherName: string;
  /** the two spellings differ by letter case only: one file on Windows and
   *  macOS, two files (and legal SystemVerilog) where case matters */
  caseOnly: boolean;
}

/**
 * Agents that name the same `interface` or the same `sequence_item`. QuickUVM
 * writes ONE file per name (`<interface>.sv`, `<sequence_item>.svh`), the
 * second agent's over the first's: `generate` exits 0 — "1 updated" and a
 * `.bak.0` in an empty folder are the only sign — and the bench does not
 * compile (QuickUVM#138; probed on quick-uvm 1.3.0 and elaborated with
 * Xcelium: the item shared in the flat layout `*E,DUPIDN`, packaged
 * `*E,NOTCLM`; the interface shared `*E,DUPIDN` in both). The way into it by
 * hand is an agent entry copied, its name and ports changed, the two names
 * below them forgotten (with the ports left alike the generator refuses the
 * file for the ports, which `port-claimed` reports).
 *
 * Letter case: names that differ only by it are one file where the file
 * system ignores case — generated on Windows — and two elsewhere (`caseOnly`:
 * the caller decides the severity by platform). The same holds for two
 * AGENTS named `Tx` and `tx` (`field: "name"`): nine files of one written
 * over the other's.
 *
 * Read per KIND: an item named like another agent's INTERFACE is two files
 * (`.svh`, `.sv`) and elaborates, as does a name that is the DUT's — compiled
 * too, and not reported. On a composition top two boundary agents with the
 * SAME ports and one item compile (each package includes the one, identical
 * file) and are left alone.
 *
 * Silent where the generator refuses the file before it writes anything, so
 * that "generates and does not compile" is not said of it: agents of one
 * name, a replicated or multi-instance agent beside another agent, a name
 * YAML 1.1 reads as a boolean (`on`). Not read: a VIP agent's names (they are
 * in its manifest — a local agent that takes one of them generates two
 * definitions and nothing here can see it), an item named like another
 * agent's component class (`<agent>_driver`: one file again, compiled).
 * One entry per later agent and field, against the first agent of that name.
 */
export function sharedAgentNames(config: QuvmConfig): SharedAgentName[] {
  const named = namedAgents(config);
  if (new Set(named.map((a) => a.name)).size !== named.length) {
    return [];
  }
  if (
    named.length > 1 &&
    named.some((a) => Number(a.agent.replicas ?? 1) > 1 || (Array.isArray(a.agent.instances) && a.agent.instances.length > 0))
  ) {
    return [];
  }
  const out: SharedAgentName[] = [];
  const byName = new Map<string, string>();
  for (const a of named) {
    const key = a.name.toLowerCase();
    const owner = byName.get(key);
    if (owner === undefined) {
      byName.set(key, a.name);
    } else {
      out.push({
        agent: a.name,
        agentIndex: a.index,
        field: "name",
        name: a.name,
        otherAgent: owner,
        otherName: owner,
        caseOnly: true,
      });
    }
  }
  const composition = Array.isArray(config.subenvs) && config.subenvs.length > 0;
  for (const field of AGENT_FILE_NAMES) {
    const first = new Map<string, { agent: string; value: string; ports: string }>();
    for (const a of namingAgents(config)) {
      const value = fileNameOf(a.agent, field);
      if (value === null) {
        continue;
      }
      const ports = JSON.stringify(a.agent.ports ?? null);
      const owner = first.get(value.toLowerCase());
      if (owner === undefined) {
        first.set(value.toLowerCase(), { agent: a.name, value, ports });
      } else if (!(composition && field === "sequence_item" && value === owner.value && ports === owner.ports)) {
        out.push({
          agent: a.name,
          agentIndex: a.index,
          field,
          name: value,
          otherAgent: owner.agent,
          otherName: owner.value,
          caseOnly: value !== owner.value,
        });
      }
    }
  }
  return out;
}

/**
 * Why `agent` cannot be given `createAgent`'s names (`<agent>_if`,
 * `<agent>_seq_item`) in place of the ones it shares with another agent — or
 * null (also when it shares nothing). The repair of `agent-name-shared` must
 * not trade one clash for another, so the name it would write is checked
 * against what else lands in that FILE namespace, each probed on quick-uvm
 * 1.3.0: for the interface (`.sv`) another agent's interface, the DUT's name,
 * a probe's name (the generator's own refusal); for the item (`.svh`) another
 * agent's item, a library sequence, a test, a virtual sequence (QuickUVM#129:
 * one file for two classes, or the pragma guard's baffling refusal). Not the
 * whole list of generated names — the ones a configuration can plausibly hold.
 */
export function ownNamesBlocker(config: QuvmConfig, agent: string): string | null {
  const mine = namingAgents(config).find((a) => a.name === agent);
  if (!mine) {
    return null;
  }
  const names = (list: unknown): string[] =>
    (Array.isArray(list) ? list : [])
      .map((e) => (e && typeof e === "object" ? (e as { name?: unknown }).name : undefined))
      .filter((n): n is string => typeof n === "string" && n !== "");
  for (const field of AGENT_FILE_NAMES) {
    const value = fileNameOf(mine.agent, field);
    if (value === null || agentNaming(config, field, value, agent) === null) {
      continue;
    }
    const own = ownAgentNames(agent)[field];
    const taken = agentNaming(config, field, own, agent);
    if (taken) {
      return `"${taken.name}" is already the ${field === "interface" ? "interface" : "sequence item"} of agent "${taken.agent}"`;
    }
    const is = (n: string): boolean => sameFileName(n, own);
    if (field === "interface") {
      const dut = (config.dut as { name?: unknown } | undefined)?.name;
      if (typeof dut === "string" && is(dut)) {
        return `"${dut}" is the DUT's name`;
      }
      const probe = names((config as { probes?: unknown }).probes).find(is);
      if (probe) {
        return `"${probe}" is already a probe`;
      }
    } else {
      const test = names(config.tests).find(is);
      if (test) {
        return `"${test}" is already a test`;
      }
      const vseq = names(config.virtual_sequences).find(is);
      if (vseq) {
        return `"${vseq}" is already a virtual sequence`;
      }
      for (const a of namedAgents(config)) {
        const seq = names((a.agent as { sequences?: unknown }).sequences).find(is);
        if (seq) {
          return `"${seq}" is already a sequence of agent "${a.name}"`;
        }
      }
    }
  }
  return null;
}

/** A cross-block scoreboard = an `analysis.scoreboards` entry with endpoints
 *  qualified `<subenv>.<agent>` (quick-uvm >= 1.0.0 — the top-level
 *  `subenv_scoreboards` key NO longer exists; 1.0 rejects it with a teaching error). */
export function isCrossBlockSb(
  sb: QuvmScoreboard,
  subenvNames: ReadonlySet<string>
): boolean {
  const dotted = (s: string | undefined): boolean => {
    // (a hand-typed `source: 7` is a number here: no throw on a file being typed)
    if (typeof s !== "string" || !s) return false;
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
