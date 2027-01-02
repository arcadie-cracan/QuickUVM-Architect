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
  constraint?: string;
  /** the shapes whose effective width is NOT `width` (schema reference §1.5.1):
   *  a width from a declared parameter, packed dimensions, an inline struct, a
   *  user type — a reader must treat the width as unknown, not as 1 */
  width_param?: string;
  packed_dims?: unknown;
  struct?: unknown;
  type?: string;
}

const TYPE_BITS: Readonly<Record<string, number>> = {
  byte: 8,
  shortint: 16,
  int: 32,
  integer: 32,
  longint: 64,
  time: 64,
};

/**
 * The size of a built-in integral type as text — `byte`, `int unsigned`,
 * `logic signed [7:0]`, `[3:0]` — or null for what the YAML cannot size: a type of
 * a package, a range that is not two numbers, `real`. (`_builtin_type` of
 * quick-uvm 1.13.0.) `ranged`: the type says its size itself.
 */
export function builtinType(type: unknown): { bits: number; ranged: boolean } | null {
  if (typeof type !== "string") {
    return null;
  }
  const m = /^([a-z]+)?\s*(\b(?:signed|unsigned)\b)?\s*((?:\[\s*\d+\s*:\s*\d+\s*\]\s*)*)$/.exec(type.trim());
  if (!m) {
    return null;
  }
  const base = m[1] === "signed" || m[1] === "unsigned" ? undefined : m[1];
  const dims = m[3];
  if (base !== undefined && Object.hasOwn(TYPE_BITS, base)) {
    return dims ? null : { bits: TYPE_BITS[base], ranged: false };
  }
  if (base === undefined ? !dims : !["bit", "logic", "reg"].includes(base)) {
    return null;
  }
  const bits = [...dims.matchAll(/(\d+)\s*:\s*(\d+)/g)].reduce(
    (n, [, left, right]) => n * (Math.abs(Number(left) - Number(right)) + 1),
    1
  );
  return { bits, ranged: dims !== "" };
}

/**
 * Whether quick-uvm releases disagree on the width of a port of this `type:` whose
 * `width:` is not written: a built-in type of more than one bit. (A one-bit one —
 * `logic`, `bit`, `reg` — is one wire in all of them.)
 */
export function widthDisputed(type: unknown): boolean {
  const t = builtinType(type);
  return t !== null && t.bits !== 1;
}

/**
 * How many bits a port has, or null where this file does not say: a width from a
 * parameter, packed dimensions, a struct — and a built-in `type:` of several bits
 * with no written `width:` (`widthDisputed`), which quick-uvm 1.12.0 makes ONE wire and 1.13.0 as wide
 * as the type. (A type of a package with no width is one wire in both.) Every rule
 * that looks at a width asks here; on null it says nothing.
 */
export function portWidth(
  port: Pick<QuvmPort, "width" | "width_param" | "packed_dims" | "struct" | "type"> | null | undefined
): number | null {
  const there = (v: unknown): boolean => v !== undefined && v !== null;
  if (!port || there(port.width_param) || there(port.packed_dims) || there(port.struct)) {
    return null;
  }
  if (!there(port.width)) {
    return widthDisputed(port.type) ? null : 1;
  }
  return typeof port.width === "number" && Number.isInteger(port.width) && port.width >= 1 ? port.width : null;
}

/**
 * A written `width:` that the port's own built-in `type:` contradicts, or null: more
 * bits than the type has, or not the bits of its range. (A wider name alone, `int`
 * for 8 wires, holds every value of them.) The interface takes the width and the
 * field the type: quick-uvm 1.12.0 generates that and bits are lost, 1.13.0
 * refuses it.
 */
export function typeWidthClash(
  port: Pick<QuvmPort, "width" | "width_param" | "type"> | null | undefined
): { type: string; bits: number; width: number } | null {
  const size = builtinType(port?.type);
  const width: unknown = port?.width;
  if (!size || (port?.width_param !== undefined && port.width_param !== null) || !Number.isInteger(width)) {
    return null;
  }
  return (width as number) > size.bits || (size.ranged && width !== size.bits)
    ? { type: String(port?.type), bits: size.bits, width: width as number }
    : null;
}

/**
 * One declared field of a configuration class (`knobs:`, quick-uvm 1.14.0). What may be
 * in it, and what its value is: src/knobs.ts. Exactly one of `width`, `type` and `enum`.
 */
export interface QuvmKnob {
  name?: string;
  /** 1 to 64 bits, unsigned */
  width?: number;
  /** 32 bits, signed */
  type?: "int";
  enum?: Record<string, number>;
  /** required: a number, or the name of a value of `enum` */
  default?: unknown;
  /** the comment next to the field in the generated class */
  description?: string;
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
  /** a composition's own agent only: the composed block (`subenvs[].name`) whose
   *  clock and reset it runs on, instead of the top's (QuickUVM#145) */
  block?: string;
  /** never in a file: on a VIP's agent as the host reads it (`vipKey`), how long after
   *  the clock edge its interface drives the pins (the manifest's `drive_skew`) */
  ref_drive_skew?: number;
  /** the agent-side reset OUTPUT port (one of its `inputs`): an AGENT-driven
   *  reset — quick-uvm refuses it next to `reset: {external: true}` */
  reset_port?: string;
  /** C3 per-instance parameter overrides; they pin the bench to `layout: flat` */
  instances?: { name?: string }[];
  /** the sequence LIBRARY (QuickUVM S2): each entry generates `<name>.svh` next to
   *  the default `<agent>_seq`; `nested` starts sibling sequences in order */
  sequences?: QuvmSequence[];
  /** the declared fields of `<agent>_cfg` */
  knobs?: QuvmKnob[];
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
  /** values of declared fields, by address (src/knobs.ts); any other has its default */
  knobs?: Record<string, unknown>;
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
  /** quick-uvm's field names behind the YAML keys `from`/`to` (accepted too,
   *  `populate_by_name`); `parseQuvm` mirrors them into `from`/`to`, so every
   *  reader sees one shape */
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
  /** the declared fields of the environment's configuration, and of every test's */
  knobs?: { env?: QuvmKnob[]; test?: QuvmKnob[] };
  top_name?: string;
  auto_vseq_mode?: "parallel" | "sequential";
  /** never in a file: a composed block the host read from a file with a YAML error, so
   *  more may be in it than is here */
  partial?: boolean;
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

export interface QuvmRun {
  name?: string;
  test?: string;
  /** `knob.<address>`: the value of a declared field for this run (src/knobs.ts) */
  plusargs?: Record<string, unknown>;
}

export interface QuvmRegress {
  /** more runs of the tests, each with plusargs of its own (hand-written) */
  runs?: QuvmRun[];
  simulator?: string;
  filelist?: string;
  seeds?: number;
  coverage?: boolean;
}

/** the regression's own runs (`regress.runs`), of whatever the file holds */
export function regressRuns(config: QuvmConfig | null | undefined): QuvmRun[] {
  const rg: unknown = config?.regress;
  return rg && typeof rg === "object" ? mappings((rg as QuvmRegress).runs) : [];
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
 * one package cannot share a name. quick-uvm refuses such a configuration where
 * it is loaded (since 1.6.0; before, `generate` exited 0 and the package did
 * not compile — QuickUVM#130), and this is the same rule, asked before an edit
 * is written and shown on the diagram. The shapes, each compiled with Xcelium
 * 25.09 when the defect was reported:
 *   - the default flat layout puts EVERY agent's item into one package: two
 *     agents clash (`*E,DUPIDN`), an input against an output too;
 *   - one agent with two such ports clashes in either layout (one file);
 *   - `layout: packaged` gives each agent its own package: two agents with the
 *     same names elaborate clean — NOT a clash;
 *   - an `enum` on an inout generates no typedef at all — not read.
 * A `kind: vip` bench is read like the packaged one (only what is certain in
 * any layout). `perAgent` forces that reading for a FLAT block config that is
 * composed as a subenv: built through its parent it gets one package per
 * agent too (generated; only its own standalone bench is flat, and that one
 * quick-uvm refuses) — the first cut raised the error, and refused the edit, on
 * a bench that compiles. The order is the generator's: agents as listed,
 * outputs before inputs. NOT read here, and refused by quick-uvm all the same:
 * an enumeration nested in a `struct` (its labels share the package too) and
 * the covered enums of two probes (one class, the probe monitor). Not read by
 * either: a label that equals another generated identifier of the package
 * (`b_item`).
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
 * A constraint as the gestures write it: the expression WITHOUT its closing
 * `;`. QuickUVM ends the statement itself when it renders the item's
 * constraint block. Since quick-uvm 1.6.0 it adds the `;` only where the entry
 * does not end the statement, so `ax != 0;` is rendered right as well (up to
 * 1.5.0 it became `ax != 0;;`, which does not compile — QuickUVM#131 — and a
 * hand-written one was an error here). The gestures keep writing one form, so
 * a rule retyped with or without its `;` is no edit; and they drop the one
 * after the `}` of a constraint set (`if (en) { b == 1; };`), which the
 * generator still writes out as an empty statement. Only
 * the closing semicolon goes (`doubledSemicolon`): one between two
 * expressions (`a < 5; b > 2`) is the user's and stays, so does the one
 * before a closing `//` comment, and so does the one the generator would not
 * add back (`endsInBareBraces`). Returns "" for a text that holds nothing else.
 */
export function constraintBody(text: string): string {
  let s = text;
  for (let at = doubledSemicolon(s); at >= 0; at = doubledSemicolon(s)) {
    const without = s.slice(0, at) + s.slice(at + 1);
    if (endsInBareBraces(without)) {
      break;
    }
    s = without;
  }
  const body = s.trim();
  // White space at the ends is not content — except the newline that ends a
  // `//` comment line: without it the generator's own `;` lands inside the comment.
  const swallowed = body !== "" && svBlank(`${body};`)[body.length] !== ";";
  return swallowed && /\n\s*$/.test(s) ? `${body}\n` : body;
}

/**
 * Whether the constraint ends with a `{…}` that is the whole body of an `if`,
 * an `else` or a `->` and holds no statement: a concatenation (`en -> {b, c}`).
 * quick-uvm reads any `{…}` there as a constraint SET, which ends itself, and
 * adds no `;` (its changelog: "parenthesize it, or end the entry yourself") —
 * so the user's own `;` is the only one this rule gets.
 */
function endsInBareBraces(text: string): boolean {
  const code = svBlank(text).trimEnd();
  if (!code.endsWith("}")) {
    return false;
  }
  let depth = 0;
  for (let i = code.length - 1; i >= 0; i--) {
    if (code[i] === "}") {
      depth++;
    } else if (code[i] === "{" && --depth === 0) {
      const inside = code.slice(i + 1, -1);
      return (
        inside.trim() !== "" &&
        !inside.includes(";") &&
        /(?:\)|(?<!<)->|\belse)$/.test(code.slice(0, i).trimEnd())
      );
    }
  }
  return false;
}

/**
 * `text` with what is not SystemVerilog CODE blanked, character for character
 * (so an index means the same in both): `//` comments to the end of their
 * line, block comments (slash-star … star-slash), the content of string literals.
 */
export function svBlank(text: string): string {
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
 * The index in `text` of the semicolon that closes the constraint — the one
 * that would stand next to a `;` appended after the text — or -1.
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
function doubledSemicolon(text: string): number {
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
 * `predict()` in SystemVerilog and would ignore it (each line below is one of
 * its validation errors; probed again on quick-uvm 1.6.0). `name` is judged as if it
 * were the C one, so the panel can ask before the user picks.
 *
 * What is NOT a wall, probed the same way (each generates with its `.c` file):
 * a port with `type:` or `enum:`, a wide field on any agent but the scoreboard's
 * source, a second agent, a VIP agent (`from_vip` — except as the source of a
 * VIP with a field over 64 bits, which only its manifest says), a passive or responder agent,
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
  // the fields (inputs, outputs, inouts) of the agent the scoreboard READS — the
  // bridge marshals that agent's item. A wide field on another agent is not in
  // it. (Up to quick-uvm 1.5.0 the bridge was written for the FIRST agent's item
  // whatever `source` said, QuickUVM#137, and so was this limit.) A source that
  // names no agent is another finding's (`sb-unknown-agent`).
  const source = typeof sb.source === "string" ? agents.find((a) => a.name === sb.source) : undefined;
  const wide = agentPortList(source).find((p) => portBits(p) > 64);
  if (wide) {
    return `the C bridge passes each field of the scoreboard's source agent ("${source?.name ?? ""}") as a scalar of at most 64 bits — "${wide.name ?? ""}" is ${portBits(wide)} bits`;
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
 * `whitebox `probes` are not yet supported on a subsystem bench` (since 1.14.0 `…
 * have no place in the configuration of a subsystem`), ``regress`
 * is not yet supported on a subsystem bench`, `a `subenvs` top must not set
 * register_model/coverage_models`, `must not declare top-level `clock:`/
 * `resets:` lists`, `boundary agent …: `mode: responder` is not supported at a
 * subsystem top yet`, `parameters/instances/replicas are not supported at a
 * subsystem top yet`, and `kind: vip`, which drops `subenvs`.
 *
 * Two more are refused since quick-uvm 1.4.0, which generates what a
 * composition's top used to accept and leave out (QuickUVM#144 — declared
 * virtual sequences, a test's own `vseq:` / `sequence:`, the automatic-sequence
 * settings, `from_vip` boundary agents): a test left with nothing to start
 * (`compositionIdleTests`) and a declared virtual sequence named like another
 * generated file (`compositionVseqNameClashes`).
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
    | "agent-reset"
    | "idle-tests"
    | "vseq-name";
  /** the agent, scoreboard, probe, virtual sequence or test; "" where the
   *  violation is the bench's */
  name: string;
  /** `option`: which one (`match: out_of_order`, `max_latency`, …) */
  option?: string;
}

// ------------------------------------------------- the installed generator
//
// The extension supports quick-uvm 1.10.0 and newer (`MIN_GENERATOR`; D38, 29 Dec
// 2026 — it was 1.9.0 from 23 Dec 2026, D34, 1.8.0 from 22 Dec 2026, D33, 1.7.0 from the same day, D32,
// 1.6.0 from 20 Dec 2026, D31,
// 1.5.0 from 2 Dec 2026, D30, and 1.4.0 from 30 Nov 2026, D29; each time the
// rules for the older generators went). A rule of this module that describes a DEFECT of the generator — a thing it accepts and does
// not do — is right until a release fixes it, and wrong from then on: a wall
// around something that works, an error about a bench that runs. When such a
// fix is released, the rule is limited to the generators before it by the one
// fact that tells them apart: the version `quick-uvm` reports
// (`generatorAtLeast`).
//
// The version is not in the YAML, and the rules are pure: the caller that
// knows it says so ONCE (`setGeneratorVersion`) — the host when the generator
// answers (`quick-uvm --version` at activation, the `version` of every
// `resolve`), the webview from `config/full.generator`, a test for the case
// it tests. UNKNOWN is the minimum: the rules are those of `MIN_GENERATOR`, and
// so are they for a KNOWN older generator, which the host refuses to run
// (`generatorBelowMinimum`).

/** the oldest quick-uvm the extension supports */
export const MIN_GENERATOR = "1.10.0";
const MIN_AT = [1, 10, 0] as const;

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

/** is version `at` (a pre-release when `pre`) at least `want`? A pre-release
 *  of exactly that version: no (it comes before the release). */
function atLeast(
  at: readonly [number, number, number],
  pre: boolean,
  want: readonly [number, number, number]
): boolean {
  for (let i = 0; i < 3; i++) {
    if (at[i] !== want[i]) {
      return at[i] > want[i];
    }
  }
  return !pre;
}

/** The installed generator's version when it is KNOWN to be older than
 *  `MIN_GENERATOR` (a pre-release of the minimum itself included), else null. */
export function generatorBelowMinimum(): string | null {
  return generator && !atLeast(generator.at, generator.pre, MIN_AT) ? generator.version : null;
}

/** Does the installed generator behave as at least this version? It is judged
 *  as `MIN_GENERATOR` when it is unknown or known to be older (the extension
 *  has no rules for those). */
export function generatorAtLeast(major: number, minor: number, patch = 0): boolean {
  const want = [major, minor, patch] as const;
  return generator && !generatorBelowMinimum()
    ? atLeast(generator.at, generator.pre, want)
    : atLeast(MIN_AT, false, want);
}

/** Does a composition carry its blocks' probes? quick-uvm 1.14.0 gives each composed
 *  block an interface for them in the subsystem's top; 1.10.0 to 1.13.0 refuse the
 *  composition, and what the extension says about that (`probedBlocks`,
 *  `probes-composed`, the gestures) holds for those alone. */
export function composesProbes(): boolean {
  return generatorAtLeast(1, 14);
}

/** Does the installed generator have `knobs:`, the declared configuration fields? New in
 *  quick-uvm 1.14.0; an older one refuses a file with the key, whatever is under it. */
export function declaresKnobs(): boolean {
  return generatorAtLeast(1, 14);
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
  // Since 1.4.0 a composition's top generates its virtual sequences, a test's
  // own choice and the automatic-sequence settings — and the generator REFUSES
  // two shapes they can take (found by the review of #91, each asked of 1.4.0):
  // a test left with nothing to start, and a declared virtual sequence named
  // like another generated file. Keyed per test / per name, like the others.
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
  get probe() {
    const where = composesProbes()
      ? "in the block's own configuration"
      : "in a separate configuration of the block, one that no bench composes";
    return `a probe's path is relative to one DUT, and a composition has one per block: put the probe ${where}`;
  },
  regress: "QuickUVM generates no regression for a composition",
  "register-model": "it belongs to a block's configuration",
  "agent-reset": "a composition's top declares no reset: its blocks carry their own",
  "idle-tests":
    "with `auto_virtual_sequences: false` a test that names no `vseq:` / `sequence:` starts the first boundary agent's default sequence, and this top has no active one: name `vseq: <top>_vseq` on the test, or leave the automatic sequence on",
  "vseq-name":
    "a composition is generated into one folder and compiled into one name space: the virtual sequence needs a name no other generated file has",
};

/** the bench-layer key a thing of this kind is written in, which a VIP cannot
 *  have — not coverage: a VIP ships a rich model, which starts as a bare entry */
const VIP_KEY: Partial<Record<CompositionViolation["kind"], string>> = {
  probe: "probes",
  regress: "regress",
  "register-model": "register_model",
};

/**
 * Why a section of the bench layer is not offered on a `kind: vip`, or null: a
 * VIP is agent packages and a manifest, and quick-uvm refuses the sections it
 * would drop (`vipDropped` in `src/benchid.ts`; `compGuarded` in `src/yamlops.ts`
 * is the mutations' side).
 */
export function vipForbids(config: QuvmConfig | null | undefined, key: string): string | null {
  return config?.kind === "vip"
    ? `not on a VIP — it is agent packages and a manifest, and quick-uvm refuses \`${key}\` there: write it in the consuming bench`
    : null;
}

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
  const vip = VIP_KEY[kind];
  const onVip = vip ? vipForbids(config, vip) : null;
  if (onVip) {
    return onVip;
  }
  const subenvs: unknown = config?.subenvs;
  if (!Array.isArray(subenvs) || subenvs.length === 0) {
    return null;
  }
  return `not on a composition (a bench with subenvs) — ${COMPOSITION_WHY[kind]}`;
}

/** where a probe goes when the bench is a composition (`proposeProbe`'s refusal) */
export function probeOnCompositionWhy(): string {
  return COMPOSITION_WHY.probe;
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

/**
 * Why `replicas` > 1 is not offered on this bench, or null: the packaged env
 * (`replicasWherePackaged`), and — given the agent the field belongs to — the
 * first rule of `replicasRefusal` that the count would break.
 */
export function replicasForbids(
  config: QuvmConfig | null | undefined,
  agent?: string
): string | null {
  if (config && config.layout === "packaged" && config.kind !== "vip") {
    return "not on a packaged bench — the packaged env does not carry the per-replica components: switch the layout to flat first";
  }
  if (!config || agent === undefined) {
    return null;
  }
  const agents = Array.isArray(config.agents) ? config.agents : [];
  if (!agents.some((a) => a && typeof a === "object" && a.name === agent)) {
    return null;
  }
  const tried: QuvmConfig = {
    ...config,
    agents: agents.map((a) =>
      a && typeof a === "object" && a.name === agent ? { ...a, replicas: 2 } : a
    ),
  };
  const r = replicasRefusal(tried);
  return r ? `not on this bench — ${REPLICAS_WHY[r.why]}` : null;
}

/** why a virtual sequence cannot be added to this bench, or null: next to a
 *  replicated agent quick-uvm 1.9.0 refuses it (the mutation's wall is
 *  `packagedReplicasGuarded`) */
export function vseqForbids(config: QuvmConfig | null | undefined): string | null {
  if (!config || replicasRefusal(config)) {
    return null;
  }
  const r = replicasRefusal({ ...config, virtual_sequences: [{ name: "v" }] });
  return r?.why === "vseq" ? `not on this bench — ${REPLICAS_WHY.vseq}` : null;
}

/** what quick-uvm refuses about `replicas` > 1 (`validate_replicas`, 1.6.0),
 *  in the order it asks; the packaged layout is `replicasWherePackaged`'s */
export type ReplicasWhy =
  | "several"
  | "not-sole"
  | "domains"
  | "reset"
  | "no-reset"
  | "inouts"
  | "coverage"
  | "vseq"
  | "scoreboard";

/** the reason of each `ReplicasWhy`, as a phrase (the panel's note, the wall) */
export const REPLICAS_WHY: Record<ReplicasWhy, string> = {
  several: "at most one agent of a bench may use `replicas`",
  "not-sole": "the replicated agent must be the bench's only agent (the shared vectored DUT is not composed with other agents yet)",
  domains: "`replicas` is not supported with `clock:` / `reset:` lists — the shared-DUT array has one domain",
  reset: "`replicas` needs the reset driven by the testbench top (`reset: {external: true}`) — a shared vectored DUT binds the top's reset net",
  "no-reset": "`replicas` needs a DUT with a reset port driven by the testbench top — a shared vectored DUT binds the top's reset net, and this DUT has none (or is combinational)",
  inouts: "`replicas` does not support `inouts` yet",
  coverage: "`replicas` does not wire coverage yet — no `analysis.coverage` next to it",
  vseq: "`replicas` does not support a virtual sequence (`virtual_sequences`, a test's `vseq`) — a test starts every replica's default sequence, and the virtual sequencer has one handle per agent",
  scoreboard: "next to `replicas` a scoreboard must be a plain single-stream one (no monitor, window, match, match_key or max_latency)",
};

/**
 * What quick-uvm 1.6.0 refuses about an agent with `replicas` > 1
 * (`ProjectConfig.validate_replicas`), or null — the FIRST rule it breaks, as
 * the generator stops at the first. Mirrored rule by rule: at most one
 * replicated agent; it is the bench's ONLY agent; no clock / reset LISTS; the
 * reset is driven by the testbench top (`resetDriver` = `top`); no `inouts`; no
 * `analysis.coverage`; no virtual sequence, declared or named by a test (since
 * 1.9.0); every scoreboard plain single-stream. The packaged
 * layout is `replicasWherePackaged`'s (its own finding). A composition's top is
 * left to the composition walls. `instances` is not this rule's (the generator
 * reads `replicas` only here). Found by the validation checklist of Dec 2026
 * (B3.3): only the packaged rule was known here, and `replicas` next to a
 * second agent was written without a word, then refused at generate.
 */
export function replicasRefusal(
  config: QuvmConfig | null | undefined
): { agent: string; index: number; why: ReplicasWhy } | null {
  if (!config || isComposition(config)) {
    return null;
  }
  const count = (v: unknown): number =>
    typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
  const all: unknown[] = Array.isArray(config.agents) ? config.agents : [];
  const index = all.findIndex(
    (a) => a !== null && typeof a === "object" && count((a as QuvmAgent).replicas) > 1
  );
  if (index < 0) {
    return null;
  }
  const replicated = mappings<QuvmAgent>(all).filter((a) => count(a.replicas) > 1);
  const agent = typeof replicated[0].name === "string" ? replicated[0].name : "";
  const refuse = (why: ReplicasWhy) => ({ agent, index, why });
  if (replicated.length > 1) {
    return refuse("several");
  }
  if (all.length !== 1) {
    return refuse("not-sole");
  }
  const nonEmptyList = (v: unknown): boolean => Array.isArray(v) && v.length > 0;
  if (nonEmptyList(config.clock) || nonEmptyList(config.reset)) {
    return refuse("domains");
  }
  const driver = resetDriver(config);
  if (driver !== "top") {
    // no reset port, or a combinational DUT: `external: true` is no way out
    // there (quick-uvm refuses it without a `dut.reset`, and next to
    // `combinational`) — the advice differs (review of the checklist fixes)
    return refuse(driver === "none" ? "no-reset" : "reset");
  }
  const inouts = replicated[0].ports?.inouts;
  if (Array.isArray(inouts) && inouts.length > 0) {
    return refuse("inouts");
  }
  const analysis: unknown = config.analysis;
  const an = analysis !== null && typeof analysis === "object" && !Array.isArray(analysis)
    ? (analysis as { coverage?: unknown; scoreboards?: unknown })
    : null;
  const coverageModels: unknown = (config as { coverage_models?: unknown }).coverage_models;
  if ((an && nonEmptyList(an.coverage)) || nonEmptyList(coverageModels)) {
    return refuse("coverage");
  }
  if (
    nonEmptyList(config.virtual_sequences) ||
    mappings<{ vseq?: unknown }>(config.tests).some((t) => t.vseq !== undefined && t.vseq !== null)
  ) {
    return refuse("vseq");
  }
  for (const sb of mappings<{
    monitor?: unknown;
    window?: unknown;
    match?: unknown;
    match_key?: unknown;
    max_latency?: unknown;
  }>(an?.scoreboards)) {
    const match = sb.match === undefined || sb.match === null ? "in_order" : sb.match;
    if (sb.monitor || sb.window || match !== "in_order" || sb.match_key || sb.max_latency) {
      return refuse("scoreboard");
    }
  }
  return null;
}

/** what quick-uvm 1.6.0 refuses about an agent's `reset_port` */
export type ResetPortWhy = "not-input" | "external" | "lists" | "active-low";

/**
 * The agents whose agent-driven reset quick-uvm 1.6.0 refuses (`ProjectConfig`'s
 * per-agent reset-port rules), each with the first rule it breaks: `reset_port`
 * that is not one of the agent's own input ports; `reset_port` next to
 * `reset: {external: true}` (written — an UNSET `external` is not inferred
 * next to a `reset_port`, `resetDriver`); `reset_port` next to `clock:` /
 * `reset:` LISTS; `reset_port_active_low` without `reset_port`. A key is
 * "there" when it is written and not null, as the generator reads it. Found by
 * the validation checklist of Dec 2026 (C3.6): next to `external: true` the
 * bench was refused, and nothing here said so — `resetDriver` answers `top`
 * the moment `external` is truthy.
 */
export function resetPortRefusals(
  config: QuvmConfig | null | undefined
): { agent: string; index: number; why: ResetPortWhy }[] {
  if (!config) {
    return [];
  }
  const reset: unknown = config.reset;
  const external =
    reset !== null &&
    typeof reset === "object" &&
    !Array.isArray(reset) &&
    yes((reset as { external?: unknown }).external);
  const nonEmptyList = (v: unknown): boolean => Array.isArray(v) && v.length > 0;
  const multi = nonEmptyList(config.clock) || nonEmptyList(config.reset);
  const out: { agent: string; index: number; why: ResetPortWhy }[] = [];
  (Array.isArray(config.agents) ? config.agents : []).forEach((raw: unknown, index: number) => {
    if (raw === null || typeof raw !== "object") {
      return;
    }
    const a = raw as QuvmAgent & { reset_port?: unknown; reset_port_active_low?: unknown };
    const agent = typeof a.name === "string" ? a.name : "";
    const port = a.reset_port;
    if (port !== undefined && port !== null) {
      const inputs = Array.isArray(a.ports?.inputs) ? a.ports?.inputs ?? [] : [];
      const names = inputs
        .filter((p) => p !== null && typeof p === "object")
        .map((p) => p.name);
      if (!names.includes(port as string)) {
        out.push({ agent, index, why: "not-input" });
      } else if (external) {
        out.push({ agent, index, why: "external" });
      } else if (multi) {
        out.push({ agent, index, why: "lists" });
      }
      return;
    }
    if (a.reset_port_active_low !== undefined && a.reset_port_active_low !== null) {
      out.push({ agent, index, why: "active-low" });
    }
  });
  return out;
}

/** the entries of a list that are mappings (a half-typed file has others) */
export function mappings<T>(v: unknown): T[] {
  return Array.isArray(v) ? (v.filter((x) => x !== null && typeof x === "object") as T[]) : [];
}

/** a subsystem top: a configuration that composes blocks */
export const isComposition = (config: QuvmConfig | null | undefined): boolean =>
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
  if (!config || !isComposition(config) || !no(config.auto_virtual_sequences)) {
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
    // the probes the composition takes along, with the block's own file names
    const probes = composesProbes() ? mappings<QuvmProbe>(block.probes) : [];
    if (probes.length && typeof block.dut?.name === "string") {
      out.add(`${block.dut.name}_probe_if`);
      if (probes.some((p) => yes(p.coverage))) {
        out.add(`${block.dut.name}_probe_monitor`);
      }
    }
    for (const v of mappings<QuvmVseq>(block.virtual_sequences)) {
      if (typeof v.name === "string") {
        out.add(v.name);
      }
    }
  }
  return out;
}

/** the declared virtual sequences of a composition's top that are named like
 *  another generated file (`compositionGeneratedNames`): the two would be one
 *  file, and quick-uvm refuses them */
export function compositionVseqNameClashes(
  config: QuvmConfig | null | undefined,
  blocks?: Record<string, QuvmConfig | null | undefined> | null
): string[] {
  if (!config || !isComposition(config)) {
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
 * pair ("Give the top its clock in `<unit>`"; found by the review of #91, when
 * 1.4.0 gave the boundary agents that very clock — QuickUVM#140). Null when a
 * block is unknown or nested.
 */
export function compositionClockUnitMismatch(
  config: QuvmConfig | null | undefined,
  blocks: Record<string, QuvmConfig | null | undefined> | null | undefined
): { top: string; blocks: string } | null {
  if (!config || !isComposition(config)) {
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
  // a boundary agent that names a `block` runs on that block's clock, not on
  // the top's `clk` (QuickUVM#145, quick-uvm 1.8.0): only the others count
  const onClk =
    mappings<QuvmAgent>(config.agents).some((a) => !a.block) ||
    combinational;
  const top = unitOf(config);
  return onClk && top !== leaf ? { top, blocks: leaf } : null;
}

/** why a scoreboard without a monitor takes no `max_latency` (the panel's note,
 *  the wall of `setScoreboardField`) */
export const LATENCY_NEEDS_MONITOR =
  "a latency bound needs a two-stream scoreboard (set a monitor): with one stream the expected and the actual value come from the same transaction, so there is no latency to measure";

/**
 * The indices of the scoreboards that have `max_latency` and no `monitor`:
 * quick-uvm 1.9.0 refuses them. (Up to 1.8.0 the key was accepted and dropped
 * on a bench's only scoreboard, and compared a transaction with itself on the
 * others.) An empty `monitor:` text is refused for itself, first.
 */
export function latencyWithoutMonitor(config: QuvmConfig | null | undefined): number[] {
  const list: unknown = (config?.analysis as { scoreboards?: unknown } | null | undefined)?.scoreboards;
  if (!Array.isArray(list)) {
    return [];
  }
  return list.flatMap((sb: { monitor?: unknown; max_latency?: unknown } | null, i) =>
    sb && typeof sb === "object" && (sb.max_latency ?? null) !== null && (sb.monitor ?? null) === null
      ? [i]
      : []
  );
}

/**
 * Whether the constraint of an INOUT port names the line itself: the line is
 * sampled, never random, and quick-uvm 1.9.0 refuses it — `<port>_o` (the value
 * driven) and `<port>_oe` (whether it is driven) are the random fields.
 * Comments, based literals (`1'd0` names no `d0`) and `$bits(…)` are not read,
 * as in the generator.
 */
export function constrainsLine(port: string, constraint: string): boolean {
  const code = constraint.replace(
    /\/\*[\s\S]*?\*\/|\/\/[^\n]*|'s?[bodh]\s*[0-9a-fxz?_]+|\$bits\s*\([^)]*\)/gi,
    " "
  );
  const name = port.replace(/[$]/g, "\\$&");
  return new RegExp(`(?:\\bthis\\s*\\.\\s*|(?<![.\\w$]))${name}(?![\\w$])`).test(code);
}

/** a port quick-uvm 1.9.0 refuses for what it says next to its direction */
export interface PortRefusal {
  agent: string;
  agentIndex: number;
  side: "inputs" | "outputs" | "inouts";
  portIndex: number;
  port: string;
  /** the key at fault; `name` where the generated interface has that name,
   *  `constraint` for one over an inout's line, `not-random` for one on a field
   *  that is not randomized (an output, or `randomize: false`), `dut-clock` for
   *  a port of the DUT the bench's clock is connected to already, `reset-held`
   *  for the active-low reset the agent drives when it is not random */
  key:
    | "name"
    | "open_drain"
    | "pullup"
    | "enum"
    | "type"
    | "struct"
    | "constraint"
    | "not-random"
    | "dut-clock"
    | "reset-held";
  /** `reset-held`: the key that keeps the field from being random */
  by?: "randomize" | "rand_mode";
}

/**
 * The active-low reset `agent`'s own sequences drive, or null: the port
 * `reset_port` names, else `dut.reset`, among its inputs, on a bench whose reset is
 * not the top's (`agent_driven_reset` of the generator). They hold it RELEASED
 * through `randomize() with {tr.<reset> == 1}`.
 */
export function heldReset(config: QuvmConfig, agent: QuvmAgent): string | null {
  const dut = config.dut as { reset?: unknown; combinational?: unknown } | null | undefined;
  const reset: unknown = config.reset;
  const single = reset as { external?: unknown; active_low?: unknown } | null | undefined;
  const declared = dut?.reset === undefined || dut.reset === null ? "rst_n" : dut.reset;
  if (
    !dut ||
    typeof declared !== "string" ||
    !declared ||
    yes(dut.combinational) ||
    Array.isArray(reset) ||
    yes(single?.external) ||
    no(agent.active) ||
    (agent.mode === "responder" && !yes(agent.proactive))
  ) {
    return null;
  }
  const name = typeof agent.reset_port === "string" && agent.reset_port ? agent.reset_port : declared;
  const level = (agent as { reset_port_active_low?: unknown }).reset_port_active_low ?? single?.active_low;
  return no(level) ? null : name;
}

/**
 * The ports written by hand (or by an older Architect) in a shape quick-uvm
 * 1.9.0 refuses, one entry per key: named `clk` / `cb1` (the generated interface
 * declares both), `open_drain` off an inout, `pullup` on an input, a symbolic
 * type on an inout, an inout's constraint over the sampled line. The gestures
 * refuse to write each (`createAgent`, `addAgentPorts`, `setAgentPortField`).
 * Two that quick-uvm 1.12.0 still generates and 1.13.0 refuses — broken
 * in both: `dut-clock` (tb_top connects the DUT's port twice, and does not
 * elaborate) and `reset-held` (the field stays 0, and the first item fails).
 */
export function portRefusals(config: QuvmConfig | null | undefined): PortRefusal[] {
  const out: PortRefusal[] = [];
  const clocks = new Set(dutClockPorts(config));
  (Array.isArray(config?.agents) ? config.agents : []).forEach((a, agentIndex) => {
    if (!a || typeof a !== "object" || a.from_vip !== undefined) {
      return;
    }
    const held = heldReset(config as QuvmConfig, a);
    for (const side of ["inputs", "outputs", "inouts"] as const) {
      const list = a.ports?.[side];
      (Array.isArray(list) ? list : []).forEach((raw, portIndex) => {
        const p = raw as Record<string, unknown> | null;
        if (!p || typeof p !== "object" || typeof p.name !== "string") {
          return;
        }
        const port = p.name;
        const add = (key: PortRefusal["key"], by?: PortRefusal["by"]): void => {
          out.push({ agent: String(a.name ?? ""), agentIndex, side, portIndex, port, key, ...(by ? { by } : {}) });
        };
        if (port === "clk" || port === "cb1") {
          add("name");
        } else if (clocks.has(port)) {
          add("dut-clock");
        }
        if (side === "inputs" && port === held && (no(p.randomize) || no(p.rand_mode))) {
          add("reset-held", no(p.randomize) ? "randomize" : "rand_mode");
        }
        if (side !== "inouts" && yes(p.open_drain)) {
          add("open_drain");
        }
        if (side === "inputs" && yes(p.pullup)) {
          add("pullup");
        }
        if (p.constraint && (side === "outputs" || no(p.randomize))) {
          add("not-random");
        }
        if (side === "inouts") {
          for (const key of ["enum", "type", "struct"] as const) {
            const v = p[key];
            if (v && !(typeof v === "object" && Object.keys(v).length === 0)) {
              add(key);
            }
          }
          if (typeof p.constraint === "string" && constrainsLine(port, p.constraint)) {
            add("constraint");
          }
        }
      });
    }
  });
  return out;
}

/** who names the clock domain `name` — the agents, the reset domains, the probes:
 *  `removeClockDomain` refuses while anyone does, and the panel says who */
export function clockDomainUsers(config: QuvmConfig | null | undefined, name: string): string[] {
  const c = config as Record<string, unknown> | null | undefined;
  return (
    [
      ["agents", "agent"],
      ["reset", "reset domain"],
      ["probes", "probe"],
    ] as const
  ).flatMap(([key, what]) => {
    const list = c?.[key];
    return (Array.isArray(list) ? list : []).flatMap((e: { name?: unknown; clock?: unknown } | null) =>
      e && typeof e === "object" && e.clock === name ? [`${what} ${String(e.name)}`] : []
    );
  });
}

/**
 * `dut.clock` where it names none of the domains of a `clock:` LIST, or null:
 * quick-uvm 1.9.0 refuses it, because under a list every clock is connected to
 * the DUT port of its own name, and this one would be left unconnected. The
 * default (`clk`) is let through, and a combinational DUT, a VIP and a selftest
 * are not asked — as the generator has it (`_check_dut_clock`).
 */
export function unlistedDutClock(
  config: QuvmConfig | null | undefined
): { port: string; listed: string[] } | null {
  const port: unknown = config?.dut?.clock;
  if (
    !config ||
    !Array.isArray(config.clock) ||
    typeof port !== "string" ||
    !port ||
    port === "clk" ||
    config.kind === "vip" ||
    config.kind === "selftest" ||
    yes((config.dut as { combinational?: unknown }).combinational)
  ) {
    return null;
  }
  const listed = mappings<{ name?: unknown }>(config.clock)
    .map((c) => c.name)
    .filter((n): n is string => typeof n === "string" && n !== "");
  return listed.length && !listed.includes(port) ? { port, listed } : null;
}

/**
 * The DUT ports quick-uvm connects the clocks to — its own `dut_clock_ports`
 * (1.9.0): under a LIST a port of each domain's name; for a single clock
 * `dut.clock`, which next to a LIST of resets gives way to the clock's `name`
 * while it is the default. None on a combinational DUT, unless the DUT drives
 * one of the clocks; none where there is no DUT to connect (a VIP, a selftest, a
 * composition's top, whose blocks have their own).
 */
export function dutClockPorts(config: QuvmConfig | null | undefined): string[] {
  const dut = config?.dut as { clock?: unknown; combinational?: unknown } | null | undefined;
  if (!config || !dut || typeof dut !== "object" || (config.kind ?? "bench") !== "bench" || isComposition(config)) {
    return [];
  }
  const list = Array.isArray(config.clock);
  const clocks = mappings<{ name?: unknown; source?: unknown }>(list ? config.clock : [config.clock]);
  if (yes(dut.combinational) && !clocks.some((c) => c.source === "dut")) {
    return [];
  }
  const text = (v: unknown): v is string => typeof v === "string" && v !== "";
  if (list && clocks.length) {
    return clocks.map((c) => c.name).filter(text);
  }
  const port = text(dut.clock) ? dut.clock : "clk";
  const name = clocks[0]?.name;
  return [port === "clk" && Array.isArray(config.reset) && config.reset.length && text(name) ? name : port];
}

/** the reset a subsystem top generates for its boundary agents (quick-uvm
 *  1.8.0, QuickUVM#145: `ProjectConfig.BOUNDARY_RESET`) */
export const BOUNDARY_RESET = "rst_n";

/**
 * The reset a composed block gives a boundary agent that names it with
 * `block:` — its first top-driven reset (quick-uvm's `LeafView.reset`, the
 * block's `effective_resets[0]`): a domain list's first entry, or `dut.reset`
 * where the top drives it (`resetDriver`). Null for a combinational block or
 * one without such a reset; undefined when the block was not read or is itself
 * a composition, and where quick-uvm refuses the block first (two resets, a
 * null `dut.reset`, a list whose first entry is not a named mapping) —
 * nothing is claimed.
 */
export function blockReset(block: QuvmConfig | null | undefined): string | null | undefined {
  if (!block || typeof block !== "object" || isComposition(block)) {
    return undefined;
  }
  const dut = block.dut as { combinational?: unknown; reset?: unknown } | undefined;
  if (yes(dut?.combinational)) {
    return null; // not clocked: no reset to wait for, nor to give
  }
  const list: unknown = block.reset;
  if (Array.isArray(list) && list.length > 0) {
    if (list.length > 1) {
      return undefined; // "at most one reset" for a composed block
    }
    const first = list[0] as { name?: unknown } | null;
    return first && typeof first === "object" && typeof first.name === "string" && first.name !== ""
      ? first.name
      : undefined;
  }
  if (dut && typeof dut === "object" && "reset" in dut && dut.reset === null) {
    return undefined; // refused by the generator
  }
  if (resetDriver(block) !== "top") {
    return null;
  }
  return dut?.reset === undefined || dut?.reset === null ? "rst_n" : String(dut.reset);
}

/** what an agent's `block:` says, or null without the key (a null value is none to
 *  the generator). Any other value is a name to it, an empty text included; a list or
 *  a mapping is refused, and is written here as no block can be called. */
export function agentBlock(agent: QuvmAgent | null | undefined): string | null {
  const block = agent?.block as unknown;
  if (block === undefined || block === null) {
    return null;
  }
  return typeof block === "object" ? `[${String(block)}]` : String(block);
}

/**
 * Whether a subsystem top generates the boundary reset (`BOUNDARY_RESET`) for
 * its boundary agents that name no `block:` — quick-uvm 1.8.0's
 * `boundary_reset` (QuickUVM#145): an agent takes it (a local one without
 * `block:`, or a VIP reference whose interface has a reset) AND there is
 * something to wait for (a clocked block with a top-driven reset) or a VIP that
 * needs it. `blocks` are the composed blocks' configurations by subenv name (the
 * host reads them). Null when that cannot be told: a block not read or nested
 * and none known to have a reset, or a VIP reference (its reset is in its
 * manifest). False on any other bench.
 */
export function boundaryResetGenerated(
  config: QuvmConfig | null | undefined,
  blocks: Record<string, QuvmConfig | null | undefined> | null | undefined
): boolean | null {
  if (!config || !isComposition(config)) {
    return false;
  }
  const free = mappings<QuvmAgent>(config.agents).filter((a) => !a.block);
  const local = free.some((a) => typeof a.from_vip !== "string");
  const vip = free.some((a) => typeof a.from_vip === "string");
  if (!local && !vip) {
    return false; // nobody takes it
  }
  let unknown = false;
  let waits = false;
  for (const s of mappings<{ name?: unknown }>(config.subenvs)) {
    const r = blockReset(typeof s.name === "string" ? blocks?.[s.name] : undefined);
    if (r === undefined) {
      unknown = true;
    } else if (r !== null) {
      waits = true;
    }
  }
  if (waits && local) {
    return true;
  }
  // a VIP reference takes it only if its interface has a reset, which is in
  // its manifest; with no wait, only such a VIP makes the top generate it
  return unknown || vip ? null : false;
}

/** the names of a configuration's probes; `probes: []` and no key are the same */
export function probeNames(config: QuvmConfig | null | undefined): string[] {
  return mappings<{ name?: unknown }>(config?.probes).map((p) => String(p.name ?? "?"));
}

/**
 * The composed blocks whose own configuration declares probes, where quick-uvm
 * does not carry them (`composesProbes`): 1.10.0 to 1.13.0 refuse the composition
 * ("block 'p' declares whitebox `probes` … which a composition does not carry yet"),
 * whatever the probes ask for and the block's
 * layout, because the subsystem top connects no probe interface. The block's
 * own bench generates. Nothing is claimed of a block that was not read, nor of
 * one inside a nested composition (the generator refuses it there too).
 */
export function probedBlocks(
  config: QuvmConfig | null | undefined,
  blocks: Record<string, QuvmConfig | null | undefined> | null | undefined
): { index: number; block: string; probes: string[] }[] {
  if (composesProbes() || !config || !isComposition(config) || !Array.isArray(config.subenvs)) {
    return [];
  }
  return config.subenvs.flatMap((s, index) => {
    const block = s && typeof s === "object" ? s.name : undefined;
    const probes = typeof block === "string" ? probeNames(blocks?.[block]) : [];
    return probes.length ? [{ index, block: block as string, probes }] : [];
  });
}

/** one boundary agent's port named like the reset its interface takes */
export interface BoundaryResetPortClash {
  /** the agent's index in `agents` */
  index: number;
  agent: string;
  /** the port's list and index in it */
  list: "inputs" | "outputs" | "inouts";
  at: number;
  /** the reset's (and the port's) name */
  port: string;
  /** the block whose reset it is, or null: the top's boundary reset */
  block: string | null;
}

/**
 * quick-uvm >= 1.8.0 (QuickUVM#145): a subsystem top's boundary agent whose
 * interface takes a reset must not have a PORT of that name — the interface
 * would declare it twice, and the generator refuses the configuration ("has a
 * port named 'rst_n', the name of the top's boundary reset … rename the port").
 * The reset is its block's (`block:`) or the top's boundary reset
 * (`boundaryResetGenerated`); a VIP reference is the VIP's. Probed on 1.8.0:
 * refused over a clocked block with a top-driven reset, accepted over
 * combinational blocks or blocks without a reset, and a port named like
 * ANOTHER reset (`rst_ni`, or `rst_n` on a block whose reset is `arst_n`) is
 * accepted. Nothing is claimed where the blocks were not read.
 */
export function boundaryResetPortClashes(
  config: QuvmConfig | null | undefined,
  blocks: Record<string, QuvmConfig | null | undefined> | null | undefined
): BoundaryResetPortClash[] {
  if (!config || !isComposition(config) || !Array.isArray(config.agents)) {
    return [];
  }
  // refused first: agents of one name ("Agent names must be unique"), a
  // `block:` that is not a subenv's name ("names no composed block")
  const all = mappings<{ name?: unknown; block?: unknown }>(config.agents);
  const names = all.map((a) => a.name);
  if (
    names.some((n, i) => typeof n === "string" && names.indexOf(n) !== i) ||
    all.some((a) => a.block !== undefined && a.block !== null && (typeof a.block !== "string" || a.block === ""))
  ) {
    return [];
  }
  const boundary = boundaryResetGenerated(config, blocks) === true;
  const out: BoundaryResetPortClash[] = [];
  config.agents.forEach((raw, index) => {
    if (!raw || typeof raw !== "object") {
      return;
    }
    const a = raw as QuvmAgent;
    if (typeof a.from_vip === "string" || typeof a.name !== "string") {
      return;
    }
    let reset: string | null;
    let block: string | null = null;
    if (a.block !== undefined && a.block !== null) {
      if (typeof a.block !== "string" || a.block === "") {
        return; // refused by the generator on its own ("names no composed block")
      }
      block = a.block;
      const named = mappings<{ name?: unknown }>(config.subenvs).some((s) => s.name === block);
      const r = named ? blockReset(blocks?.[block]) : undefined;
      if (typeof r !== "string") {
        return; // unknown, or a block quick-uvm refuses for `block:` anyway
      }
      reset = r;
    } else {
      reset = boundary ? BOUNDARY_RESET : null;
    }
    if (!reset) {
      return;
    }
    for (const list of ["inputs", "outputs", "inouts"] as const) {
      const ports: unknown = a.ports?.[list];
      if (!Array.isArray(ports)) {
        continue;
      }
      ports.forEach((p, at) => {
        if (p !== null && typeof p === "object" && (p as { name?: unknown }).name === reset) {
          out.push({ index, agent: a.name as string, list, at, port: reset as string, block });
        }
      });
    }
  });
  return out;
}

/** Why "Off" is not offered for `auto_virtual_sequences` on this configuration,
 *  or null: on quick-uvm >= 1.4.0 it would leave a test with nothing to start
 *  (`compositionIdleTests`) */
export function autoVseqOffBlocker(config: QuvmConfig | null | undefined): string | null {
  if (!config) {
    return null;
  }
  const idle = compositionIdleTests({ ...config, auto_virtual_sequences: false });
  return idle.length
    ? `not on this composition — ${COMPOSITION_WHY["idle-tests"]}`
    : null;
}

/**
 * Who drives the DUT's single reset, the generator's way — quick-uvm 1.4.0's
 * `_reset_has_no_driver` and `_infer_reset_driver` (quick_uvm/models.py), the
 * one rule behind the `reset-undriven` finding, the Signals view, the
 * inspector's "Driven by" row and the VIP-reset check:
 *
 *   - `none`: no reset is wired — `dut.reset: ''`, a combinational DUT, or no DUT;
 *   - `list`: a `reset:` LIST — the top drives every domain;
 *   - `agent`: an agent declares the port (inputs / outputs / inouts);
 *   - `top`: `external` true, or UNSET and nobody else can drive it (since
 *     1.2.0, QuickUVM#119): not next to a `reset_port`, not on a subsystem top;
 *   - `undriven`: nobody — `external` written false, or a `reset_port` agent
 *     drives another port, or a subsystem top (whose leaves carry their own).
 *
 * A value is read the generator's way (`yes` / `no`: pydantic's lax booleans;
 * `dut.reset` absent is `rst_n`). `external: null` and a bare `reset:` are
 * REFUSED by the generator (a value error); they read as unset here, and the
 * generator says the rest.
 */
export function resetDriver(
  config: QuvmConfig | null | undefined
): "none" | "list" | "agent" | "top" | "undriven" {
  const dut = config?.dut;
  if (!config || !dut || typeof dut !== "object") {
    return "none";
  }
  const port = dut.reset === undefined || dut.reset === null ? "rst_n" : dut.reset;
  if (typeof port !== "string" || port === "" || yes((dut as { combinational?: unknown }).combinational)) {
    return "none";
  }
  const reset: unknown = config.reset;
  if (Array.isArray(reset) && reset.length > 0) {
    return "list";
  }
  const external =
    reset !== null && typeof reset === "object" && !Array.isArray(reset)
      ? (reset as { external?: unknown }).external
      : undefined;
  if (yes(external)) {
    return "top";
  }
  const agents = mappings<QuvmAgent>(config.agents);
  const declared = agents.some((a) =>
    [a.ports?.inputs, a.ports?.outputs, a.ports?.inouts].some(
      (list) => Array.isArray(list) && list.some((p) => p !== null && typeof p === "object" && p.name === port)
    )
  );
  if (declared) {
    return "agent";
  }
  const unset = external === undefined || external === null;
  const viaPort = agents.some((a) => typeof a.reset_port === "string" && a.reset_port !== "");
  return unset && !viaPort && !isComposition(config) ? "top" : "undriven";
}

/**
 * The agent that has the DUT's reset among its ports and does not drive it, next to
 * agents that drive — or null: `passive`, the reset is an input of a passive agent;
 * `output`, it is listed under `outputs`, the ports the DUT drives. The top
 * generates no reset because an agent declares the port, so nobody drives it:
 * quick-uvm 1.12.0 generates that bench, 1.13.0 refuses it. (A bench
 * whose agents are ALL passive is `passiveResetAgent`'s, src/configcheck.ts.) An
 * inout is left alone: a pullup may hold the line. Asked of a bench of its own — in
 * a composition another block may drive the port.
 */
export function idleResetPort(
  config: QuvmConfig | null | undefined
): { agent: string; port: string; why: "passive" | "output"; agentIndex: number; side: "inputs" | "outputs"; portIndex: number } | null {
  if (!config || (config.kind ?? "bench") !== "bench" || isComposition(config) || resetDriver(config) !== "agent") {
    return null;
  }
  const written = config.dut?.reset !== undefined && config.dut?.reset !== null;
  const port = String(config.dut?.reset ?? "rst_n");
  const agents: unknown[] = Array.isArray(config.agents) ? config.agents : [];
  for (const [agentIndex, raw] of agents.entries()) {
    const a = raw as QuvmAgent | null;
    if (!a || typeof a !== "object" || a.from_vip !== undefined) {
      continue;
    }
    const at = (list: unknown): number =>
      Array.isArray(list) ? list.findIndex((p: { name?: unknown } | null) => p?.name === port) : -1;
    const agent = String(a.name ?? "");
    const own = typeof a.reset_port !== "string" || !a.reset_port || a.reset_port === port;
    const input = no(a.active) && own ? at(a.ports?.inputs) : -1;
    if (input >= 0) {
      return { agent, port, why: "passive", agentIndex, side: "inputs", portIndex: input };
    }
    // (the default `rst_n`, which nobody wrote, says nothing about an output of that
    // name: a DUT that MAKES the reset, and both releases generate it)
    const output = written ? at(a.ports?.outputs) : -1;
    if (output >= 0) {
      return { agent, port, why: "output", agentIndex, side: "outputs", portIndex: output };
    }
  }
  return null;
}

/** that problem in words, for a refused edit and the panel */
export function idleResetWhy(p: { agent: string; port: string; why: "passive" | "output" }): string {
  return p.why === "passive"
    ? `"${p.port}" is the DUT's reset and a port of agent "${p.agent}": passive, the agent drives nothing, and the DUT would never be reset — remove the port from the agent first (the testbench top then generates the reset)`
    : `"${p.port}" is the DUT's reset, an input of the DUT, and agent "${p.agent}" has it under \`outputs\`: nobody drives it`;
}

const CLOCK_UNITS = ["s", "ms", "us", "ns", "ps", "fs"];

/**
 * The clocks of a period of ONE unit of the bench's timescale — the finest unit of
 * its clocks: half of it is no time at all, `clkgen` gets `forever #0`, and the
 * simulation hangs at time 0. quick-uvm 1.12.0 generates that, 1.13.0
 * refuses it. Not a clock the DUT drives, nor a VIP's (no top).
 * `finer`: the next smaller unit, in which the same clock has a period of 1000.
 *
 * A composition changes nothing for a CLOCKED block: quick-uvm takes only blocks
 * of one time unit, so its period is one unit there too. A COMBINATIONAL block
 * generates no clock there (`composedChild`), and the top's own `clock:` is one
 * for its boundary agents and its combinational blocks only (`blocks`: the block
 * configurations the host read; one that was not read says nothing).
 * `shared`: the clocks of the other blocks must take the finer unit too.
 */
export function clocksWithoutHalf(
  config: QuvmConfig | null | undefined,
  opts: { composedChild?: boolean; blocks?: Record<string, QuvmConfig | null | undefined> | null } = {}
): { index: number; name: string; unit: string; finer: string | null; shared: boolean }[] {
  if (!config || config.kind === "vip") {
    return [];
  }
  const combinational = (c: QuvmConfig | null | undefined): boolean =>
    !!c && !isComposition(c) && yes((c.dut as { combinational?: unknown } | null | undefined)?.combinational);
  const composition = isComposition(config);
  if (composition) {
    const onTop =
      mappings<{ block?: unknown }>(config.agents).some((a) => !a.block) ||
      mappings<{ name?: unknown }>(config.subenvs).some((s) => combinational(opts.blocks?.[String(s.name)]));
    if (opts.composedChild || !onTop || compositionClockUnitMismatch(config, opts.blocks)) {
      return []; // not generated from here, or refused for its unit
    }
  } else if (opts.composedChild && combinational(config)) {
    return [];
  }
  const shared = composition || opts.composedChild === true;
  const raw: unknown = config.clock;
  const all: unknown[] = Array.isArray(raw) ? raw : [raw];
  const clocks = all.map((c) =>
    c !== null && typeof c === "object" ? (c as { name?: unknown; period?: unknown; unit?: unknown; source?: unknown }) : null
  );
  const unitOf = (c: { unit?: unknown }): number => CLOCK_UNITS.indexOf(String(c.unit ?? "ns"));
  const units = clocks.flatMap((c) => (c ? [unitOf(c)] : []));
  if (units.includes(-1)) {
    return []; // an unknown unit: refused for itself
  }
  const finest = Math.max(...units);
  return clocks.flatMap((c, index) =>
    c && c.period === 1 && c.source !== "dut" && unitOf(c) === finest
      ? [
          {
            index,
            name: typeof c.name === "string" && c.name ? c.name : "clk",
            unit: CLOCK_UNITS[finest],
            finer: CLOCK_UNITS[finest + 1] ?? null,
            shared,
          },
        ]
      : []
  );
}

/** that problem in words */
export function clockHalfWhy(p: { unit: string; finer: string | null; shared?: boolean }): string {
  return `a period of 1 ${p.unit} has no half, the bench runs in whole ${p.unit}: the simulation would hang at time 0 — ${
    p.finer
      ? `write the same clock as 1000 ${p.finer}${p.shared ? `, and the other clocks of the composition in ${p.finer} too (they share one unit)` : ""}`
      : "give it a longer period"
  }`;
}

/** an agent that drives pins after the clock edge: an active one with pins to drive,
 *  which does not answer combinationally */
export function drivesAfterEdge(a: QuvmAgent): boolean {
  const drives = [a.ports?.inputs, a.ports?.inouts].some((l) => Array.isArray(l) && l.length > 0);
  return drives && !no(a.active) && !(a.mode === "responder" && a.respond === "combinational");
}

/**
 * The clocks on which an active agent would drive its pins a full period late:
 * `drive_offset_pct` of the period, rounded to a whole unit of the bench's
 * timescale, IS the period, so the pins change on the next edge. quick-uvm 1.13.0
 * refuses it; an older one generates it, and a right DUT fails in Xcelium.
 *
 * Asked of a clocked DUT only (a combinational one is sampled whole), and not of a
 * clock the DUT drives, an agent that drives nothing or answers combinationally, or a
 * VIP's agent (its delay is in the VIP). `clock`: the entry's index in a list.
 */
export function lateDrives(
  config: QuvmConfig | null | undefined,
  opts: { blocks?: Record<string, QuvmConfig | null | undefined> | null; composedChild?: boolean } = {}
): { index: number; name: string; agent: string; pct: number; period: number; unit: string; finer: string | null }[] {
  if (!config || typeof config !== "object" || config.kind === "vip") {
    return [];
  }
  const combinational = (c: QuvmConfig): boolean =>
    yes((c.dut as { combinational?: unknown } | null | undefined)?.combinational);
  const composition = isComposition(config);
  if (composition) {
    // the top's clock runs its boundary agents, next to blocks with registers
    const clocked = mappings<{ name?: unknown }>(config.subenvs).some((s) => {
      const block = opts.blocks?.[String(s.name)];
      return !!block && !isComposition(block) && !combinational(block);
    });
    if (!clocked || compositionClockUnitMismatch(config, opts.blocks)) {
      return [];
    }
  } else if (combinational(config)) {
    return [];
  }
  const raw: unknown = config.clock;
  const list = Array.isArray(raw);
  type Clock = { name?: unknown; period?: unknown; unit?: unknown; source?: unknown; drive_offset_pct?: unknown };
  const clocks = (list ? (raw as unknown[]) : [raw ?? {}]).map((c) =>
    c !== null && typeof c === "object" ? (c as Clock) : null
  );
  const unitOf = (c: Clock): number => CLOCK_UNITS.indexOf(String(c.unit ?? "ns"));
  const units = clocks.flatMap((c) => (c ? [unitOf(c)] : []));
  if (!units.length || units.includes(-1)) {
    return [];
  }
  const finest = Math.max(...units);
  return clocks.flatMap((c, index) => {
    if (!c || c.source === "dut") {
      return [];
    }
    const period = Number(c.period ?? 10) * 1000 ** (finest - unitOf(c));
    const pct = Number(c.drive_offset_pct ?? 20);
    if (!(period > 0) || !(Math.floor((pct * period) / 100 + 0.5) >= period)) {
      return [];
    }
    const agent = mappings<QuvmAgent>(config.agents).find((a) => {
      const own = typeof a.clock === "string" && a.clock ? a.clock : null;
      const on = !list || (own === null ? index === 0 : own === c.name);
      return on && drivesAfterEdge(a) && a.from_vip === undefined && !(composition && a.block);
    });
    return agent
      ? [
          {
            index,
            name: typeof c.name === "string" && c.name ? c.name : "clk",
            agent: String(agent.name ?? ""),
            pct,
            period,
            unit: CLOCK_UNITS[finest],
            // (the clocked blocks of a composition share one unit: not to be changed in one)
            finer: composition || opts.composedChild ? null : (CLOCK_UNITS[unitOf(c) + 1] ?? null),
          },
        ]
      : [];
  });
}

/** that problem in words */
export function lateDriveWhy(p: { agent: string; pct: number; period: number; unit: string; finer: string | null }): string {
  return `agent "${p.agent}" drives its pins ${p.pct}% of a period after the edge, and in whole ${p.unit} that is the full period of ${p.period}: the pins would change on the next edge, and the DUT would take them one clock late — give the clock a smaller \`drive_offset_pct\`${p.finer ? `, or write it in ${p.finer} (a period of 1000 times as many)` : ""}`;
}

/** Why taking a test's own choice (`vseq:` or `sequence:`) away is not offered
 *  on this configuration, or null: on a composition with
 *  `auto_virtual_sequences: false` and no boundary agent that sends, the test
 *  would have nothing to start (`compositionIdleTests`) — the mutation refuses
 *  it, and the panel offered "— none —" anyway */
export function testChoiceRemovalBlocker(
  config: QuvmConfig | null | undefined,
  test: string,
  field: "vseq" | "sequence"
): string | null {
  if (!config || !Array.isArray(config.tests)) {
    return null;
  }
  const tests = config.tests.map((t) => {
    if (!t || typeof t !== "object" || t.name !== test) {
      return t;
    }
    const rest = { ...t };
    delete rest[field];
    return rest;
  });
  return compositionIdleTests({ ...config, tests }).includes(test)
    ? `not on this composition — ${COMPOSITION_WHY["idle-tests"]}`
    : null;
}

/** On quick-uvm >= 1.4.0, what a test's own sequence MEANS on a composition, or
 *  null: it runs that and nothing else, so the composed blocks get no stimulus.
 *  The panel says it under the rows that choose one (review of #91: with the
 *  wall gone, nothing said it). */
export function compositionStimulusNote(config: QuvmConfig | null | undefined): string | null {
  if (!config || !isComposition(config)) {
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

/** What an agent's sequence item is generated from (the keys the generator's
 *  item template reads), as a text to compare: key order apart, and a
 *  `width: 1` written out or left out being one thing. */
function itemContent(agent: QuvmAgent): string {
  const a = agent as unknown as Record<string, unknown>;
  const item = [a.ports ?? null, a.constraints ?? [], a.fields ?? [], a.parameters ?? [], a.seq_item_style ?? null];
  return JSON.stringify(item, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v)
            // (next to a built-in `type:` of several bits a written 1 is not the unwritten one)
            .filter(([k, x]) => !(k === "width" && x === 1 && !widthDisputed((v as QuvmPort).type)) && !(Array.isArray(x) && x.length === 0))
            .sort(([a], [b]) => (a < b ? -1 : 1))
        )
      : v
  );
}

/** an agent's ports in one list (inputs, outputs, inouts); a bare `-` of a file
 *  being typed is no port */
function agentPortList(agent: QuvmAgent | undefined): QuvmPort[] {
  const p = agent?.ports;
  return [p?.inputs, p?.outputs, p?.inouts].flatMap((l) =>
    (Array.isArray(l) ? l : []).filter((e) => e !== null && typeof e === "object")
  );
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
 *  written after `bus_if.sv` would replace it. quick-uvm compares the names of
 *  its files without letter case too, on every platform (a configuration
 *  travels), and refuses the two. */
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
   *  macOS, and refused by quick-uvm on every platform */
  caseOnly: boolean;
}

/**
 * Agents that name the same `interface` or the same `sequence_item`. QuickUVM
 * writes ONE file per name (`<interface>.sv`, `<sequence_item>.svh`), so the
 * two are one file. quick-uvm refuses the configuration where it is loaded
 * (since 1.6.0; before, the second agent's file was written over the first's,
 * exit 0, and the bench did not compile — QuickUVM#138, elaborated with
 * Xcelium: the item shared in the flat layout `*E,DUPIDN`, packaged
 * `*E,NOTCLM`; the interface shared `*E,DUPIDN` in both). This is the same
 * refusal, asked before a gesture writes and shown on the diagram with its
 * repair. The way into it by
 * hand is an agent entry copied, its name and ports changed, the two names
 * below them forgotten (with the ports left alike the generator refuses the
 * file for the ports, which `port-claimed` reports).
 *
 * Letter case: names that differ only by it are one file where the file
 * system ignores case, and quick-uvm refuses them on every platform
 * (`caseOnly`: the message says why two different spellings are one name). The
 * same holds for two AGENTS named `Tx` and `tx` (`field: "name"`): nine files
 * of one would be the other's.
 *
 * Read per KIND: an item named like another agent's INTERFACE is two files
 * (`.svh`, `.sv`) and elaborates, as does an ITEM named like the DUT — compiled
 * too, and not reported. (An interface named like the DUT is one `.sv` for two
 * modules: quick-uvm refuses it, and it is not read here.) On a composition top
 * two boundary agents whose shared item is the SAME class (`itemContent`) are
 * left alone: each package includes the one, identical file.
 *
 * Silent where the generator refuses the file for ANOTHER reason, which the
 * repair on offer here would not cure: agents of one name, a replicated or
 * multi-instance agent beside another agent, a name YAML 1.1 reads as a
 * boolean (`on`). Not read here, and refused by quick-uvm all the same: a VIP
 * agent's names (they are in its manifest), an item named like another
 * agent's component class (`<agent>_driver`).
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
  // (two VIP references generate nothing under these names here — each VIP has
  // its own files, in its own folder — and quick-uvm generates that bench)
  const byName = new Map<string, NamedAgent>();
  for (const a of named) {
    const key = a.name.toLowerCase();
    const owner = byName.get(key);
    if (owner === undefined) {
      byName.set(key, a);
    } else if (a.agent.from_vip === undefined || owner.agent.from_vip === undefined) {
      out.push({
        agent: a.name,
        agentIndex: a.index,
        field: "name",
        name: a.name,
        otherAgent: owner.name,
        otherName: owner.name,
        caseOnly: true,
      });
    }
  }
  const composition = Array.isArray(config.subenvs) && config.subenvs.length > 0;
  for (const field of AGENT_FILE_NAMES) {
    const first = new Map<string, { agent: string; value: string; content: string }>();
    for (const a of namingAgents(config)) {
      const value = fileNameOf(a.agent, field);
      if (value === null) {
        continue;
      }
      const content = itemContent(a.agent);
      const owner = first.get(value.toLowerCase());
      if (owner === undefined) {
        first.set(value.toLowerCase(), { agent: a.name, value, content });
      } else if (!(composition && field === "sequence_item" && value === owner.value && content === owner.content)) {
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
 * against what else lands in that FILE namespace, each a refusal of the
 * generator's: for the interface (`.sv`) another agent's interface, the DUT's
 * name, a probe's name; for the item (`.svh`) another agent's item, a library
 * sequence, a test, a virtual sequence (QuickUVM#129: one file for two
 * classes). Not the whole list of generated names — the ones a configuration
 * can plausibly hold.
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

/**
 * What in the configuration names the port `port` of `agent`, as the user reads it
 * (docs/09): while there is any, the port cannot be deleted — quick-uvm refuses a
 * key that names a port the agent does not have. Nothing is cascaded: what a
 * constraint or a match key should say without the port is the user's to decide.
 */
export function portUsers(config: QuvmConfig | undefined, agent: string, port: string): string[] {
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const obj = (v: unknown): Record<string, unknown> =>
    v && typeof v === "object" ? (v as Record<string, unknown>) : {};
  const word = new RegExp(`(?<![A-Za-z0-9_$])${port.replace(/\$/g, "\\$&")}(?![A-Za-z0-9_$])`);
  const names = (v: unknown): boolean =>
    typeof v === "string"
      ? word.test(v)
      : v !== null && typeof v === "object"
        ? Object.entries(v).some(([k, x]) => (!Array.isArray(v) && word.test(k)) || names(x))
        : false;
  const users: string[] = [];
  const add = (text: string): void => {
    if (!users.includes(text)) {
      users.push(text);
    }
  };
  const a = obj(list(config?.agents).find((x) => obj(x).name === agent));
  for (const [key, v] of Object.entries(a)) {
    if (["name", "interface", "sequence_item", "from_vip", "clock", "reset"].includes(key)) {
      continue; // names of other things
    }
    if (key === "ports") {
      for (const p of Object.values(obj(v)).flatMap(list).map(obj)) {
        const { name, ...rest } = p;
        if (name !== port && names({ constraint: rest.constraint })) {
          add(`the constraint of ${String(name)}`);
        }
      }
    } else if (key === "sequences") {
      for (const s of list(v).map(obj)) {
        if (s.field === port) {
          add(`the sequence ${String(s.name)}`);
        }
      }
    } else if (names(v)) {
      add(`\`${key}\` of the agent`);
    }
  }
  const analysis = obj(config?.analysis);
  for (const s of list(analysis.scoreboards).map(obj)) {
    if (
      ((s.source === agent || s.monitor === agent) && s.match_key === port) ||
      (s.source === agent && obj(s.window).boundary === port)
    ) {
      add(`the scoreboard ${String(s.name ?? "sbd")}`);
    }
  }
  for (const c of list(analysis.coverage).map(obj)) {
    if (c.agent === agent && list(c.coverpoints).some((p) => obj(p).field === port)) {
      add(`a coverpoint of ${agent}_cov`);
    }
  }
  if (names(list(config?.connections).flatMap((c) => Object.values(obj(c))).filter((e) => e === `${agent}.${port}`))) {
    add("a connection");
  }
  return users;
}

/**
 * What the diagram can draw of a configuration that has a SHAPE no reader can
 * walk (docs/08 R8) — `subenvs: 5`, a bare `-` under `agents:`, `inputs: 5` in
 * an agent: a section that must be a list and is not one is left out, and so is
 * an entry that is not a mapping. Everything else is the configuration's own,
 * untouched. The scene builder throws on the shapes this removes, and one of
 * them in one section used to clear the whole diagram while the banner's other
 * half ("only what could be read") was never reached.
 */
export function readableConfig(config: QuvmConfig): QuvmConfig {
  type Obj = Record<string, unknown>;
  const isObj = (v: unknown): v is Obj => Boolean(v) && typeof v === "object" && !Array.isArray(v);
  const entries = (o: Obj, key: string, each: (e: Obj) => Obj = (e) => e): Obj => {
    if (o[key] === undefined || o[key] === null) {
      return o;
    }
    const { [key]: value, ...rest } = o;
    return Array.isArray(value) ? { ...o, [key]: value.filter(isObj).map(each) } : rest;
  };
  /** a key that must be a mapping: left out when it is something else */
  const mapping = (o: Obj, key: string, each: (e: Obj) => Obj = (e) => e): Obj => {
    if (o[key] === undefined || o[key] === null) {
      return o;
    }
    const { [key]: value, ...rest } = o;
    return isObj(value) ? { ...o, [key]: each(value) } : rest;
  };
  let c: Obj = isObj(config) ? (config as Obj) : {};
  for (const key of ["project", "dut"]) {
    c = mapping(c, key);
  }
  c = entries(c, "agents", (a) =>
    entries(entries(
      mapping(a, "ports", (p) => ["inputs", "outputs", "inouts"].reduce((o, k) => entries(o, k), p)),
      "sequences"
    ), "knobs")
  );
  c = entries(c, "virtual_sequences", (v) => entries(v, "body"));
  for (const key of ["subenvs", "connections", "probes"]) {
    c = entries(c, key);
  }
  c = entries(c, "tests", (t) => mapping(t, "knobs"));
  c = mapping(c, "knobs", (k) => entries(entries(k, "env"), "test"));
  // `analysis` itself is kept whatever it is: absent and present are two
  // different benches (the implicit mode), and the scene reads it by that
  if (isObj(c.analysis)) {
    c = mapping(c, "analysis", (a) => {
      const { coverage, ...rest } = a;
      return entries(coverage === undefined || Array.isArray(coverage) ? a : rest, "scoreboards");
    });
  }
  return c as QuvmConfig;
}
