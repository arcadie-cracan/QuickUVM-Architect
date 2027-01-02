// The QuickUVM YAML mutations: pure text -> text functions, on the Document of
// the `yaml` library (decision D14) — comments, formatting and unknown fields
// stay intact ("surgical edits", docs/03). The file does NOT
// import `vscode`: the host (config.ts) applies the result as a WorkspaceEdit,
// and the tests run it directly in Node (scripts/test-yamlops.mjs).

import {
  Document,
  isAlias,
  isCollection,
  isMap,
  isNode,
  isPair,
  isScalar,
  isSeq,
  parseDocument,
  Scalar,
  visit,
  YAMLMap,
  YAMLSeq,
} from "yaml";
import { vipDropped, vipFieldBlocker } from "./benchid";
import { isSvName, SV_IDENT_RE, SV_KEYWORDS } from "./heuristics";
import { binProblem, coverpointWhy } from "./coverage";
import {
  agentBlockProblem,
  agentBlockWhy,
  benchNets,
  BUS_AGENT_WHY,
  newBusAgentProblem,
  resetOnDutClock,
  dutClockProblem,
  dutClockWhy,
  enumProblem,
  enumTakenNames,
  enumWhy,
  PASSIVE_RESPONDER,
  scoreboardPortProblem,
  scoreboardPortWhy,
  SELFTEST_PROBE,
  deadCoverage,
  deadCoverageWhy,
  topNameTaken,
  type ScoreboardPortProblem,
} from "./refusals";
import {
  AGENT_FILE_NAMES,
  agentBlock,
  agentNaming,
  compositionViolations,
  cPredictorBlocker,
  constraintBody,
  describeComposition,
  enumClashes,
  resetDriver as resetDriverOf,
  ownAgentNames,
  ownNamesBlocker,
  REPLICAS_WHY,
  replicasRefusal,
  replicasWherePackaged,
  sameFileName,
  type AgentFileName,
  constrainsLine,
  LATENCY_NEEDS_MONITOR,
  vipForbids,
  portUsers,
  dutClockPorts,
  mappings,
  regressRuns,
  builtinType,
  typeWidthClash,
  widthDisputed,
  clockHalfWhy,
  clocksWithoutHalf,
  lateDrives,
  lateDriveWhy,
  portRefusals,
  idleResetPort,
  idleResetWhy,
  declaresKnobs,
  generatorVersion,
} from "./quickuvm";
// the rule is quickuvm.ts's (the panel uses it too); re-exported for the host and the tests
export {
  compositionBlockers,
  compositionForbids,
  compositionViolations,
  autoVseqOffBlocker,
  replicasForbids,
  replicasRefusal,
  replicasWherePackaged,
  replicatedAgents,
  resetPortRefusals,
  boundaryResetPortClashes,
  clockDomainUsers,
  constrainsLine,
  latencyWithoutMonitor,
  portRefusals,
  probedBlocks,
  probeNames,
  vseqForbids,
  LATENCY_NEEDS_MONITOR,
  dutClockPorts,
  unlistedDutClock,
  compositionClockUnitMismatch,
  compositionGeneratedNames,
  compositionIdleTests,
  compositionStimulusNote,
  compositionVseqNameClashes,
  composesProbes,
  declaresKnobs,
  cPredictorBlocker,
  describeComposition,
  generatorAtLeast,
  generatorBelowMinimum,
  generatorVersion,
  MIN_GENERATOR,
  ownNamesBlocker,
  parseGeneratorVersion,
  setGeneratorVersion,
  sharedAgentNames,
  resetDriver,
  testChoiceRemovalBlocker,
} from "./quickuvm";
import type { CompositionViolation, QuvmAgent, QuvmConfig, QuvmKnob, QuvmPort, QuvmScoreboard } from "./quickuvm";
import {
  SEQUENCE_DEFAULT_COUNT,
  SEQUENCE_DEFAULT_KIND,
  SEQUENCE_KINDS,
  agentGeneratedNames,
  agentNameVsSequences,
  incrementableFields,
  itemsUnread,
  no,
  yes,
  nestableSteps,
  sequencesOf,
  testSequenceBlocker,
  type SequenceKind,
} from "./sequences";
import { nameWhyText, newNameProblem, sequenceMemberBlocker } from "./membernames";
import {
  addressesOf,
  knobForm,
  knobProblemAt,
  knobProblems,
  knobsNeedWhy,
  knobValue,
  knobView,
  knobWhy,
  flatKnob,
  mergedText,
  mergedType,
  newKnobProblem,
  RUN_PREFIX,
  type Blocks,
  type KnobRename,
  type KnobWhy,
  type MergedOf,
} from "./knobs";
import { asRead, exactNumber, foldMerges, isMergeKey, KEEP_NUMBERS, mergedInto, nameOf, plainValue, scalarValue, usesMergeKey } from "./yamlread";

// the rules of the sequence library live in the pure `sequences.ts` (the webview
// uses them too, and must not bundle the `yaml` package): re-exported, so the
// mutations and their rules are one import for the host and the tests
export { agentBlockProblem, agentBlockProblems, vipOnResetlessBlock } from "./refusals";
export {
  SEQUENCE_KINDS,
  incrementableFields,
  itemsUnread,
  nestableSteps,
  testItemsNote,
  testSequenceBlocker,
  type SequenceKind,
} from "./sequences";
export {
  UVM_COMPONENT_MEMBERS,
  UVM_ITEM_CALLS,
  UVM_SEQUENCE_METHODS,
  UVM_SEQUENCE_VARIABLES,
} from "./membernames";

/** The serialization options: a larger width so the flow ports don't break. */
const TO_STRING = { lineWidth: 100 } as const;

/**
 * The document as text. An edit that removes or replaces a node carrying an
 * anchor another key still takes through an alias (`ports: &p` under an agent
 * that is removed, `body: &b` emptied with its sequence) leaves that alias
 * with nothing to name, and the library throws its own sentence ("Unresolved
 * alias (the anchor must be set before the alias): p") — the review of the
 * list guard, Dec 2026. Said here once, for every mutation, in the words of
 * the file.
 */
function serialize(doc: Document): string {
  try {
    return doc.toString(TO_STRING);
  } catch (e) {
    const broken = brokenFile(sources.get(doc) ?? "");
    if (broken) {
      throw new Error(broken); // (as the user left it: not the edit's doing)
    }
    const m = /Unresolved alias[^:]*:\s*(\S+)/.exec(String((e as Error)?.message ?? e));
    if (m) {
      throw new Error(
        `the edit removes the value \`&${m[1]}\`, which another key takes through \`*${m[1]}\` — write that key out in place first`
      );
    }
    throw e;
  }
}

/** the text each document of `parse` was read from */
const sources = new WeakMap<Document, string>();

/** Why nothing can be written in a file as it stands, or null: a YAML error, or an alias
 *  of a name that nothing has. */
function brokenFile(text: string): string | null {
  const doc = parseDocument(text);
  const [error] = doc.errors;
  if (error) {
    const at = docParseError(doc);
    return `the file has a YAML error${at?.line ? ` at line ${at.line}` : ""}, and nothing can be changed here until it is repaired: ${at?.message ?? error.message}`;
  }
  const nothing = unresolvedAlias(doc);
  return nothing && `${nothingNamed(nothing)}, and nothing can be changed here until it is repaired`;
}

const nothingNamed = (name: string): string => `\`*${name}\` names nothing (no \`&${name}\` stands above it)`;

/** the alias of a file, as it is, that has no anchor */
function unresolvedAlias(doc: Document): string | null {
  try {
    doc.toString(TO_STRING);
    return null;
  } catch (e) {
    return /Unresolved alias[^:]*:\s*(\S+)/.exec(String((e as Error)?.message ?? e))?.[1] ?? null;
  }
}

export interface DutSpec {
  module: string;
  /** the clock port name; null => combinational DUT (the cadence remains clk) */
  clock: string | null;
  /** the reset port name; null => no reset ('' in YAML, as in the examples) */
  reset: string | null;
  resetActiveLow: boolean;
  combinational: boolean;
}

/** the agents of the document as plain values — through `toJS`, so anchors /
 *  aliases (`ports: *common`) read the way the generator's YAML loader reads them */
function agentsOf(doc: Document): QuvmConfig["agents"] {
  try {
    const agents = (asRead(doc) as QuvmConfig | null)?.agents;
    return Array.isArray(agents) ? agents.filter((a) => a && typeof a === "object") : [];
  } catch {
    return [];
  }
}

/** true when an agent of the document declares a port named `port` (on any side) */
function agentDeclaresPort(doc: Document, port: string): boolean {
  return (agentsOf(doc) ?? []).some((a) =>
    (["inputs", "outputs", "inouts"] as const).some((side) => {
      const list = a.ports?.[side];
      return Array.isArray(list) && list.some((p) => p && p.name === port);
    })
  );
}

/** the name of an agent with a `reset_port` (the agent-side reset output: an
 *  AGENT-driven reset, which quick-uvm refuses next to `external: true`), or null */
function resetPortAgent(doc: Document): string | null {
  const a = (agentsOf(doc) ?? []).find((x) => typeof x.reset_port === "string" && x.reset_port);
  return a ? (a.name ?? "") : null;
}

/**
 * Who drives the DUT's reset port (probed on quick-uvm 1.1.0, Nov 2026). The
 * single-reset mapping has exactly two WORKING shapes:
 *
 *   - `reset: {external: true}` — tb_top declares the net, drives it from a
 *     generated `initial` block (assert, 5 clocks, deassert; polarity honoured)
 *     and passes it into every interface; drivers and monitors wait for it;
 *   - `external` false AND an agent declares the port — the reset is a field of
 *     that agent's sequence item, driven like any other stimulus.
 *
 * The third shape — not external, no agent declares the port — is what quick-uvm
 * silently accepts and what every Architect bench used to be: tb_top connects the
 * DUT to `<first agent>_if_inst.<reset>`, a signal that interface does not have
 * (exit 0, elaboration fails). Architect keeps reset pins OUT of agents (the
 * reset role, docs/03), so the testbench top is the driver whenever no agent
 * claims the port. The exceptions, each a generator fact (probed):
 *   - a combinational DUT: `combinational` + `external: true` is refused, and
 *     the port is left unconnected;
 *   - an agent with `reset_port`: an agent-driven reset, refused next to
 *     `external: true`;
 *   - `kind: selftest`: the top has no DUT, and with `external: true` its
 *     interfaces take a `rst_n` input the top never connects while the drivers
 *     wait on it — exit 0 and a bench that hangs. (A `kind: vip` KEEPS the
 *     flag: it decides whether the VIP's interfaces take the reset, and the
 *     benches Architect builds around it pass one.)
 */
function resetNeedsExternal(doc: Document): boolean {
  const reset = doc.getIn(["dut", "reset"]);
  return (
    typeof reset === "string" &&
    reset !== "" &&
    !yes(doc.getIn(["dut", "combinational"])) &&
    doc.getIn(["kind"]) !== "selftest" &&
    resetPortAgent(doc) === null &&
    !agentDeclaresPort(doc, reset)
  );
}

/** why `reset: {external: true}` cannot be written on this document, or null —
 *  the generator's walls, said before the edit instead of at the next generate */
function externalBlocker(doc: Document): string | null {
  const reset = doc.getIn(["dut", "reset"]);
  if (yes(doc.getIn(["dut", "combinational"]))) {
    return "a combinational DUT has no reset in QuickUVM (`combinational` and `reset: {external: true}` are mutually exclusive)";
  }
  const viaPort = resetPortAgent(doc);
  if (viaPort !== null) {
    return `agent "${viaPort}" drives the reset through \`reset_port\`, which QuickUVM refuses next to \`reset: {external: true}\``;
  }
  if (typeof reset === "string" && reset && agentDeclaresPort(doc, reset)) {
    return `"${reset}" is one of an agent's ports — an external reset must not also be an agent port; remove it from the agent first`;
  }
  return null;
}

export interface AgentPortSpec {
  name: string;
  width: number;
}

export interface AgentSpec {
  name: string;
  /** the DUT inputs the agent drives (DUT perspective, docs/03) */
  inputs: AgentPortSpec[];
  /** the DUT outputs the agent observes: they get randomize: false */
  outputs: AgentPortSpec[];
  /** the DUT bidirectional ports (schema §1.5: `ports.inouts[]`); a minimal
   *  declaration is just {name, width} — open_drain/pullup are NOT invented here */
  inouts?: AgentPortSpec[];
  seqItemStyle?: "manual" | "field_macros";
}

function parse(text: string): Document {
  const doc = parseDocument(text || "{}\n", KEEP_NUMBERS);
  if (!isMap(doc.contents)) {
    // empty or scalar document: start from an empty map
    doc.contents = doc.createNode({}) as unknown as typeof doc.contents;
  }
  keepKeyLineComments(doc, text);
  sources.set(doc, text);
  return doc;
}

/**
 * The `yaml` library reads a comment written on a key's own line above a
 * block collection (`agents: # the agents`), or above a scalar on the next
 * line, into the value's `commentBefore`, the field of a comment written on
 * the NEXT line, and prints it there: every gesture moved such a comment under
 * its key (the validation checklist of Dec 2026). Only the source text tells
 * the two apart, so the first line of that comment is handed back to the KEY,
 * which prints it on its own line. A key followed by an anchor or a tag
 * (`k: &a # c`) is left as the library prints it.
 */
function keepKeyLineComments(doc: Document, text: string): void {
  visit(doc, {
    Pair(_, pair) {
      const value = pair.value;
      const key = pair.key as { range?: [number, number, number]; comment?: string | null } | null;
      if (!(isCollection(value) || isScalar(value)) || !value.commentBefore || !key?.range) {
        return;
      }
      const eol = text.indexOf("\n", key.range[1]);
      if (!/^[ \t]*:[ \t]*#/.test(text.slice(key.range[1], eol < 0 ? text.length : eol))) {
        return;
      }
      const [first, ...more] = value.commentBefore.split("\n");
      key.comment = key.comment ? `${key.comment}\n${first}` : first;
      value.commentBefore = more.length ? more.join("\n") : null;
    },
  });
}

/** `asRead` of a file being typed: an alias of a name that nothing has reads as no value
 *  (`docParseError` reports it; asked as it is, the library throws and nothing is read).
 *  Changes the document. */
export function readable(doc: ReturnType<typeof parseDocument>): unknown {
  // (a file with a YAML error cannot be asked: it may have such an alias as well)
  if (doc.errors.length || unresolvedAlias(doc) !== null) {
    visit(doc, {
      Alias: (_, a) => (a.resolve(doc) ? undefined : Object.assign(new Scalar(null), { range: a.range })),
    });
  }
  return asRead(doc);
}

export function parseQuvm(text: string): QuvmConfig {
  try {
    const cfg = (readable(parseDocument(text)) as QuvmConfig) ?? {};
    // quick-uvm's connection keys are `from`/`to`; its field names `src`/`dst`
    // are accepted too: mirrored here, so the scene, the wire's "one driver per
    // input" rule and the composition planner read ONE shape (review finding —
    // a hand-written `src/dst` entry was invisible to all three)
    // only a LIST is walked: `connections: 5` is valid YAML, and iterating it
    // threw into the catch below, which answered `{}` — a file that declares a
    // DUT and agents then read as an empty bench (review finding)
    for (const c of Array.isArray(cfg.connections) ? cfg.connections : []) {
      if (c && typeof c === "object") {
        if (c.from === undefined && typeof c.src === "string") {
          c.from = c.src;
        }
        if (c.to === undefined && typeof c.dst === "string") {
          c.to = c.dst;
        }
      }
    }
    return cfg;
  } catch {
    return {};
  }
}

/** A configuration another one names (a composed block's, next to the bench's own): what
 *  is not all there — the file does not parse, or takes keys through a YAML merge key,
 *  which this parser does not resolve — is `partial`: what it does not say is unknown. */
export function blockConfig(text: string): QuvmConfig {
  const cfg = parseQuvm(text);
  if (quvmParseError(text) || usesMergeKey(parseDocument(text))) {
    cfg.partial = true;
  }
  return cfg;
}

/** docs/08 R8 — why a configuration text cannot be read as a QuickUVM config */
export interface QuvmParseError {
  /** one line, without the parser's own "at line N, column M" tail */
  message: string;
  /** 1-based line of the problem, when the parser knows it */
  line: number | null;
  /** ... and its place, for what is not among the parser's own errors */
  span?: [number, number];
}

/**
 * The first reason `text` is not a readable QuickUVM configuration, or null:
 * a YAML syntax error (the parser's first one — the later ones are usually its
 * echoes), or a top level that is not a mapping. `parseQuvm` still returns
 * whatever could be read; this is what tells the diagram to SAY that what it
 * draws is partial, and to offer the text editor (docs/08 R8).
 */
export function quvmParseError(text: string): QuvmParseError | null {
  let doc: ReturnType<typeof parseDocument>;
  try {
    doc = parseDocument(text);
  } catch (e) {
    return { message: e instanceof Error ? e.message : String(e), line: null };
  }
  return docParseError(doc, text);
}

/** `quvmParseError` on an already parsed document (ConfigService parses once);
 *  `text` is the source it was parsed from, for the line of a shape error */
export function docParseError(
  doc: ReturnType<typeof parseDocument>,
  text = ""
): QuvmParseError | null {
  const err = doc.errors[0];
  if (err) {
    return {
      message: err.message
        .split("\n")[0]
        .replace(/\s+at line \d+, column \d+:?\s*$/, "")
        .trim(),
      line: err.linePos?.[0]?.line ?? null,
    };
  }
  let js: unknown;
  try {
    js = doc.toJS();
  } catch (e) {
    const name = unresolvedAlias(doc);
    const at = name === null ? null : aliasSpan(doc, name);
    return {
      message: name === null ? (e instanceof Error ? e.message : String(e)) : nothingNamed(name),
      line: at && text ? text.slice(0, at[0]).split("\n").length : null,
      ...(at ? { span: at } : {}),
    };
  }
  if (js !== null && js !== undefined && (typeof js !== "object" || Array.isArray(js))) {
    return { message: "the top level must be a mapping (key: value)", line: 1 };
  }
  return shapeError(doc, js as Record<string, unknown> | null | undefined, text);
}

/** where the first alias of a name stands that no anchor above it has */
function aliasSpan(doc: ReturnType<typeof parseDocument>, name: string): [number, number] | null {
  let at: [number, number] | null = null;
  visit(doc, {
    Alias(_, a) {
      if (a.source === name && a.range && !a.resolve(doc)) {
        at = [a.range[0], a.range[1]];
        return visit.BREAK;
      }
      return undefined;
    },
  });
  return at;
}

/** the sections every reader of a config walks as LISTS OF MAPPINGS */
const MAPPING_LISTS: readonly (readonly string[])[] = [
  ["agents"],
  ["subenvs"],
  ["connections"],
  ["probes"],
  ["virtual_sequences"],
  ["tests"],
  ["analysis", "scoreboards"],
];

/**
 * Valid YAML whose SHAPE no reader of a config can walk: a section that is not
 * a list, or a list entry that is not a mapping. The common one is a bare `-`
 * typed as the start of a new entry — it parses, to `null`. The diagram's scene
 * builder, the inspector and the validations all dereference these entries, so
 * the file is reported as unreadable (with the section and the entry) rather
 * than left to throw somewhere downstream.
 */
function shapeError(
  doc: ReturnType<typeof parseDocument>,
  js: Record<string, unknown> | null | undefined,
  text: string
): QuvmParseError | null {
  if (!js) {
    return null;
  }
  for (const path of MAPPING_LISTS) {
    let v: unknown = js;
    for (const key of path) {
      v = v !== null && typeof v === "object" ? (v as Record<string, unknown>)[key] : undefined;
    }
    if (v === undefined || v === null) {
      continue;
    }
    const name = path.join(".");
    const lineOf = (p: readonly (string | number)[]): number | null => {
      const node = doc.getIn(p, true) as { range?: [number, number, number] } | undefined;
      const start = node?.range?.[0];
      return typeof start === "number" ? lineAt(text, start) : null;
    };
    if (!Array.isArray(v)) {
      return { message: `${name} must be a list`, line: lineOf(path) };
    }
    const bad = v.findIndex((e) => e === null || typeof e !== "object" || Array.isArray(e));
    if (bad >= 0) {
      return {
        message: `${name}: entry ${bad + 1} is ${
          v[bad] === null ? "empty" : "not a mapping (key: value)"
        }`,
        line: lineOf([...path, bad]) ?? lineOf(path),
      };
    }
  }
  return null;
}

/** the 1-based line of a character offset in `text` */
function lineAt(text: string, offset: number): number | null {
  if (!text) {
    return null;
  }
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
    }
  }
  return line;
}

/** The skeleton of a new configuration; dut/agents come from the dedicated operations. */
export function newConfigText(projectName: string): string {
  return [
    "# QuickUVM configuration — created by QuickUVM Architect, editable by hand too.",
    "# The extension keeps the comments and the fields it does not know.",
    "project:",
    `  name: ${projectName}`,
    "",
    "clock:",
    "  period: 10",
    "  unit: ns",
    "",
    "tests:",
    `  - {name: ${projectName}_test}`,
    "",
  ].join("\n");
}

/** Sets the dut section (and project.name if missing). */
export function setDut(text: string, spec: DutSpec): string {
  const doc = parse(text);
  if (!doc.hasIn(["project", "name"])) {
    doc.setIn(["project", "name"], spec.module);
  }
  setNameIn(doc, ["dut", "name"], spec.module);
  // the clock cadence exists even for a combinational DUT (QuickUVM docs / examples)
  setNameIn(doc, ["dut", "clock"], spec.clock ?? "clk");
  if (subenvCount(doc) >= 2) {
    // The top of a composition stays the combinational shell `createSubenvs`
    // made it, whatever the module's pins say: its tb_top instantiates the
    // blocks' DUTs, and a clocked top is refused at generate (the phantom-clock
    // guard). "Set as DUT" on a composed top used to write the clock and the
    // reset back — the bench "Create subenv" had just repaired (review).
    shellTop(doc);
    return namesGuarded(text, lateGuarded(text, takenIntoUse(text, serialize(doc))));
  }
  setNameIn(doc, ["dut", "reset"], spec.reset ?? "");
  setOrDelete(doc, ["dut", "combinational"],
    spec.combinational ? true : undefined);
  // quick-uvm >= 1.0.0: the polarity/externality live in the TOP-LEVEL key
  // `reset:` (dut.reset is only the port name); the old keys on `dut` are
  // REJECTED by the generator with a teaching error. `active_low` is written only
  // on a deviation from the default; `external: true` is written whenever the DUT
  // has a reset port no agent declares (see `resetNeedsExternal` — it is DERIVED
  // from the document, not asked: the other answer generates a bench that does
  // not elaborate). A hand-written
  // `reset:` LIST (multi-reset domains, with their own active_low per domain) is NOT
  // touched; deleteIn guards against a missing intermediate (yaml throws otherwise).
  // An ALIAS (`reset: *common`) is left alone like the list — rewriting it would
  // edit the anchor's other users; the `reset-undriven` finding covers it.
  const resetNode = doc.getIn(["reset"], true);
  if (resetNode !== undefined && !isMap(resetNode) && !isSeq(resetNode) && !isAlias(resetNode)) {
    // `reset:` with no value (null) or a stray scalar: setIn below would throw
    // "Expected YAML collection" (quick-uvm refuses a bare `reset:` itself —
    // "Extra inputs are not permitted"); the gesture writes a mapping in its place
    doc.deleteIn(["reset"]);
  }
  if (!isSeq(doc.getIn(["reset"])) && !isAlias(resetNode)) {
    const setOrDrop = (key: string, value: boolean | undefined): void => {
      if (value !== undefined) {
        doc.setIn(["reset", key], value);
      } else if (isMap(doc.getIn(["reset"]))) {
        doc.deleteIn(["reset", key]);
      }
    };
    setOrDrop("active_low",
      spec.reset !== null && !spec.resetActiveLow ? false : undefined);
    setOrDrop("external", resetNeedsExternal(doc) ? true : undefined);
    const resetBlock = doc.getIn(["reset"]);
    if (isMap(resetBlock) && resetBlock.items.length === 0) {
      doc.deleteIn(["reset"]);
    }
  }
  return namesGuarded(text, lateGuarded(text, takenIntoUse(text, serialize(doc))));
}

/** Adds a new agent; throws Error on a duplicate name. */
export function createAgent(text: string, spec: AgentSpec, opts: { blocks?: Blocks | null } = {}): string {
  const doc = parse(text);
  // a library sequence may already have a name this agent would generate
  // (`<name>_seq`, `<name>_driver`, …): one file for two classes, which
  // quick-uvm refuses
  assertAgentName(spec.name);
  const clash = agentNameVsSequences(agentsOf(doc), spec.name);
  if (clash) {
    throw new Error(clash);
  }
  const existing = ownList(doc, ["agents"]);
  if (isSeq(existing)) {
    for (const item of existing.items) {
      if (isMap(item) && item.get("name") === spec.name) {
        throw new Error(`agent "${spec.name}" already exists in the configuration`);
      }
      assertNotSameByCase(isMap(item) ? item.get("name") : undefined, spec.name);
    }
  }
  assertPortNames([...spec.inputs, ...spec.outputs, ...(spec.inouts ?? [])].map((p) => p.name));
  // the names this agent's FILES take may already be another agent's, written
  // by hand: one file for two definitions, which quick-uvm refuses (QuickUVM#138)
  assertAgentNamesFree(text, spec.name, AGENT_FILE_NAMES);

  const port = (p: AgentPortSpec, out: boolean) => ({
    name: p.name,
    ...(p.width > 1 ? { width: p.width } : {}),
    ...(out ? { randomize: false } : {}),
  });
  const agent: Record<string, unknown> = {
    name: spec.name,
    interface: `${spec.name}_if`,
    sequence_item: `${spec.name}_seq_item`,
    ...(spec.seqItemStyle && spec.seqItemStyle !== "manual"
      ? { seq_item_style: spec.seqItemStyle }
      : {}),
    ports: {
      inputs: spec.inputs.map((p) => port(p, false)),
      outputs: spec.outputs.map((p) => port(p, true)),
      // inouts get no `randomize: false` (they are not read-only observations);
      // the key is emitted only when there is at least one, so agents without a
      // bidirectional port stay byte-identical to the pre-inout output
      ...(spec.inouts && spec.inouts.length
        ? { inouts: spec.inouts.map((p) => port(p, false)) }
        : {}),
    },
  };
  const node = doc.createNode(agent) as YAMLMap;
  flowPortMaps(node);

  if (isSeq(existing)) {
    existing.add(node);
  } else {
    const seq = doc.createNode([]) as YAMLSeq;
    seq.add(node);
    doc.setIn(["agents"], seq);
  }
  // a C scoreboard may already name this agent as its source: the bridge
  // carries that agent's fields; a replicated agent must stay the only one
  return namesGuarded(text, takenIntoUse(
    text,
    netsGuarded(text, packagedReplicasGuarded(text, cGuarded(text, serialize(doc)))),
    [...spec.inputs, ...spec.outputs, ...(spec.inouts ?? [])].map((p) => p.name)
  ), opts.blocks);
}

/**
 * Deletes one port of an agent (docs/09). Refused while anything names it
 * (`portUsers`), and on a list another key shares; an unknown port is a no-op.
 */
export function removeAgentPort(text: string, agent: string, port: string): string {
  const doc = parse(text);
  const users = portUsers(doc.toJS() as QuvmConfig, agent, port);
  const agents = doc.getIn(["agents"]);
  const a = isSeq(agents)
    ? agents.items.map((x) => resolvedItem(doc, x)).find((x) => isMap(x) && x.get("name") === agent)
    : undefined;
  if (!isMap(a)) {
    return text;
  }
  const raw = a.get("ports", true);
  const ports = resolvedItem(doc, raw);
  if (!isMap(ports)) {
    return text;
  }
  for (const side of ["inputs", "outputs", "inouts"] as const) {
    const node = ports.get(side, true);
    const list = resolvedItem(doc, node);
    if (!isSeq(list)) {
      continue;
    }
    const at = list.items.findIndex((x) => {
      const p = resolvedItem(doc, x);
      return isMap(p) && p.get("name") === port;
    });
    if (at < 0) {
      continue;
    }
    if (users.length) {
      throw new Error(`"${port}" is used by ${users.join(", ")} — change that first`);
    }
    if ([a, raw, node].some((n) => nodeShared(doc, n))) {
      throw new Error(listShared(["agents", agent, "ports", side]));
    }
    list.delete(at);
    return serialize(doc);
  }
  return text;
}

/**
 * Adds ports to an EXISTING agent (docs/08 R10, "Add pins to this agent"): the
 * shape of `createAgent` — `{name, width>1, randomize: false}` on outputs, flow
 * maps — appended to `ports.inputs/outputs/inouts`. A port the agent already
 * declares (on any side) is skipped, so the gesture is idempotent; when nothing
 * is added the ORIGINAL text comes back byte-identical (no phantom
 * WorkspaceEdit — the invariant of the delete mutations). Throws when the agent
 * does not exist.
 */
export function addAgentPorts(
  text: string,
  agent: string,
  spec: {
    inputs: AgentPortSpec[];
    outputs: AgentPortSpec[];
    inouts?: AgentPortSpec[];
  }
): string {
  const doc = parse(text);
  const agents = doc.getIn(["agents"]);
  const idx = isSeq(agents)
    ? agents.items.findIndex((a) => isMap(a) && a.get("name") === agent)
    : -1;
  if (idx < 0) {
    throw new Error(`agent "${agent}" does not exist in the configuration`);
  }
  const existing = new Set<string>();
  for (const side of ["inputs", "outputs", "inouts"] as const) {
    const list = doc.getIn(["agents", idx, "ports", side]);
    if (isSeq(list)) {
      for (const p of list.items) {
        if (isMap(p) && typeof p.get("name") === "string") {
          existing.add(p.get("name") as string);
        }
      }
    }
  }
  assertPortNames(
    [...spec.inputs, ...spec.outputs, ...(spec.inouts ?? [])]
      .map((p) => p.name)
      .filter((n) => !existing.has(n))
  );
  let added = 0;
  const append = (
    side: "inputs" | "outputs" | "inouts",
    ports: AgentPortSpec[],
    out: boolean
  ): void => {
    for (const p of ports) {
      if (existing.has(p.name)) {
        continue;
      }
      const node = doc.createNode({
        name: p.name,
        ...(p.width > 1 ? { width: p.width } : {}),
        ...(out ? { randomize: false } : {}),
      }) as YAMLMap;
      node.flow = true;
      const list = doc.getIn(["agents", idx, "ports", side]);
      if (isSeq(list)) {
        list.add(node);
      } else {
        const seq = doc.createNode([]) as YAMLSeq;
        seq.add(node);
        doc.setIn(["agents", idx, "ports", side], seq);
      }
      existing.add(p.name);
      added += 1;
    }
  };
  append("inputs", spec.inputs, false);
  append("outputs", spec.outputs, true);
  append("inouts", spec.inouts ?? [], false);
  return namesGuarded(text, added
    ? takenIntoUse(
        text,
        netsGuarded(text, cGuarded(text, serialize(doc))),
        [...spec.inputs, ...spec.outputs, ...(spec.inouts ?? [])].map((p) => p.name)
      )
    : text);
}

export interface SubenvSpec {
  /** SV identifier (the sanitized relative path, docs/03) */
  name: string;
  /** the block's config path, relative to the top config */
  config: string;
  /** integer values only: the QuickUVM schema requires dict[str, int] */
  params: Record<string, number>;
}

/** Adds subenvs (H1 composition, docs/03); throws on a duplicate name, and on a
 *  bench that has something QuickUVM refuses on a composition's top
 *  (`compositionBlockers`) when THIS edit is what makes it a composition.
 *  The composition requires `layout: packaged` (validated by QuickUVM: each child
 *  block is a reusable env package) — the mutation ensures it on the top. */
export function createSubenvs(text: string, specs: SubenvSpec[], opts: { blocks?: Blocks | null } = {}): string {
  if (specs.length === 0) {
    return text; // no block: nothing to compose (and nothing to make a shell of)
  }
  const doc = parse(text);
  if (doc.getIn(["layout"]) !== "packaged") {
    doc.setIn(["layout"], "packaged");
  }
  const existing = doc.getIn(["subenvs"]);
  const names = new Set<string>();
  if (isSeq(existing)) {
    for (const item of existing.items) {
      if (isMap(item) && typeof item.get("name") === "string") {
        names.add(String(item.get("name")));
      }
    }
  }
  const seq = isSeq(existing) ? existing : (doc.createNode([]) as YAMLSeq);
  for (const spec of specs) {
    if (names.has(spec.name)) {
      throw new Error(`subenv "${spec.name}" already exists in the configuration`);
    }
    names.add(spec.name);
    const entry: Record<string, unknown> = {
      name: spec.name,
      config: spec.config,
      ...(Object.keys(spec.params).length ? { params: spec.params } : {}),
    };
    const node = doc.createNode(entry) as YAMLMap;
    const params = node.get("params", true);
    if (isMap(params)) {
      params.flow = true; // params on one line: `params: {W: 16}`
    }
    seq.add(node);
  }
  if (!isSeq(existing)) {
    doc.setIn(["subenvs"], seq);
  }
  // The shell comes with the SECOND block: one block is no composition yet
  // (QuickUVM refuses fewer than two), and making the top combinational for it
  // threw the reset and its polarity away for a bench that does not generate
  // either way, with no gesture back (review).
  if (seq.items.length >= 2) {
    shellTop(doc);
  }
  // what a composition's top cannot have (coverage, a single-stream scoreboard,
  // a probe, …), then the C predictor's own walls
  return namesGuarded(text, cGuarded(text, compGuarded(text, serialize(doc))), opts.blocks);
}

/** the number of blocks a document composes */
function subenvCount(doc: Document): number {
  const subenvs = doc.getIn(["subenvs"]);
  return isSeq(subenvs) ? subenvs.items.length : 0;
}

/**
 * Makes the top of a composition the combinational SHELL (the QuickUVM corpus
 * convention: `dut: {combinational: true, reset: ''}`): its tb_top instantiates
 * the BLOCKS' DUTs, never the top's own, and quick-uvm REJECTS at generate a
 * top clock that nothing connects to a DUT (the phantom-clock guard, `clock
 * 'clk' is not connected to the DUT`) — with boundary agents too (H2), probed
 * on quick-uvm 1.3.0 in eight shapes. The first cut kept a hybrid top's clock
 * ("the agents wire it"), and "Create subenv" on any clocked bench with an
 * agent wrote a bench that does not generate.
 *
 * A `dut` that is not a mapping is left alone: a selftest without a DUT
 * composes as it is (a `dut:` invented here had no name, and the generator
 * refused it), and `dut: 5` / an alias is not this mutation's to rewrite.
 */
function shellTop(doc: Document): void {
  if (!isMap(doc.getIn(["dut"]))) {
    return;
  }
  doc.setIn(["dut", "combinational"], true);
  doc.setIn(["dut", "reset"], "");
  // the reset config of a port that no longer exists is dead decoration — and
  // `external: true` without a reset port is refused
  if (isMap(doc.getIn(["reset"]))) {
    doc.deleteIn(["reset"]);
  }
}

export interface ConnSpec {
  /** `<subenv>.<port>` — the source block's output port */
  from: string;
  /** `<subenv>.<port>` — the destination block's input port */
  to: string;
}

/**
 * Adds inter-block H1 connections to `connections` (slice 3, docs/03); idempotent
 * on (from, to). `connections` is a top-level list that does NOT switch modes
 * (its absence is byte-identical — probed on 0.9.2), unlike `analysis`.
 * Returns the original text byte-identical if it has nothing new to add.
 */
export function addConnections(text: string, conns: ConnSpec[]): string {
  const doc = parse(text);
  const { list: existing, shared } = listAt(doc, ["connections"]);
  const seen = new Set<string>();
  if (existing) {
    for (const item of existing.items) {
      if (isMap(item)) {
        // the `src`/`dst` spelling counts too (one shape, see parseQuvm)
        seen.add(`${item.get("from") ?? item.get("src")}\0${item.get("to") ?? item.get("dst")}`);
      }
    }
  }
  const fresh = conns.filter((c) => !seen.has(`${c.from}\0${c.to}`));
  if (fresh.length === 0) {
    return text; // nothing new -> text unchanged (apply becomes a no-op)
  }
  if (shared) {
    throw new Error(listShared(["connections"]));
  }
  const seq = isSeq(existing) ? existing : (doc.createNode([]) as YAMLSeq);
  for (const c of fresh) {
    const node = doc.createNode({ from: c.from, to: c.to }) as YAMLMap;
    node.flow = true; // connection on one line: `- {from: p1.dout, to: c1.din}`
    seq.add(node);
  }
  if (!isSeq(existing)) {
    doc.setIn(["connections"], seq);
  }
  return serialize(doc);
}

/**
 * Sets `active` on an agent (slice 3: the DESTINATION block of an H1 connection
 * must be passive — an input port driven by a wire cannot also be driven by
 * its own agent). `active=false` writes `active: false`; `active=true` deletes
 * the key (the QuickUVM default is active). Throws if the agent is missing; byte-identical
 * no-op if it is already at the requested value. `composedChild`: the file is a
 * block another bench composes, where another block may drive this one's reset —
 * a bench of its own is refused a passive agent that has it (`idleResetPort`).
 */
export function setAgentActive(
  text: string,
  agentName: string,
  active: boolean,
  opts: { composedChild?: boolean } = {}
): string {
  const doc = parse(text);
  const agents = doc.getIn(["agents"]);
  if (isSeq(agents)) {
    for (const item of agents.items) {
      if (isMap(item) && item.get("name") === agentName) {
        const cur = item.get("active");
        // idempotent on the KEY, not on the effective value: a hand-written
        // `active: true` is the default, and the inspector's reset (docs/08 R16)
        // must still delete it — a value-based short-circuit made that reset a
        // silent no-op (review finding). The H1 wiring's idempotence is kept.
        if (active ? cur === undefined : cur === false) {
          return text; // already canonical -> text unchanged
        }
        if (active) {
          item.delete("active");
        } else {
          if (item.get("mode") === "responder") {
            throw new Error(`agent "${agentName}": ${PASSIVE_RESPONDER} — make it an initiator first`);
          }
          item.set("active", false);
        }
        return namesGuarded(text, netsGuarded(text, busAgentGuarded(text, serialize(doc)), opts));
      }
    }
  }
  throw new Error(`agent "${agentName}" does not exist in the configuration`);
}

/**
 * `after`, unless this edit makes one of the shapes where the bench's own clock or
 * reset is broken: a reset no agent drives (`idleResetPort`), an active-low reset
 * held at 0 by its own agent and a DUT clock port that is an agent's too
 * (`portRefusals`), a clock period with no half (`clocksWithoutHalf`), pins driven a
 * full period late (`lateDrives`). quick-uvm
 * 1.12.0 generates each and the simulation is lost; 1.13.0 refuses
 * them. What the file had before stays editable.
 */
function netsGuarded(before: string, after: string, opts: { composedChild?: boolean } = {}): string {
  if (after === before) {
    return after;
  }
  const problems = (text: string): Map<string, string> => {
    const cfg = configOf(parse(text));
    const out = new Map<string, string>();
    const idle = idleResetPort(cfg);
    if (idle && !(opts.composedChild && idle.why === "passive")) {
      out.set(`idle ${idle.agent} ${idle.port}`, idleResetWhy(idle));
    }
    for (const p of portRefusals(cfg)) {
      if (p.key === "dut-clock") {
        out.set(
          `clock ${p.agentIndex} ${p.port}`,
          `"${p.port}" is the DUT's clock port and a port of agent "${p.agent}": the testbench top would connect it twice, and the bench would not elaborate — take it out of the agent first`
        );
      } else if (p.key === "reset-held") {
        out.set(
          `held ${p.agentIndex} ${p.port}`,
          `agent "${p.agent}" drives the active-low reset "${p.port}": not random, the field stays 0 and the DUT never leaves reset`
        );
      }
    }
    return out;
  };
  const now = problems(after);
  if (now.size) {
    const was = problems(before);
    for (const [key, why] of now) {
      if (!was.has(key)) {
        throw new Error(why);
      }
    }
  }
  // the same clock under another name, or in another place of the list, is not new
  const halves = clocksWithoutHalf(configOf(parse(after)), opts);
  if (halves.length) {
    const had = clocksWithoutHalf(configOf(parse(before)), opts);
    const fresh = halves.find((c) => !had.some((h) => h.index === c.index || h.name === c.name));
    if (fresh) {
      throw new Error(`clock "${fresh.name}": ${clockHalfWhy(fresh)}`);
    }
  }
  return lateGuarded(before, after, opts);
}

/** refuses an edit that makes an agent drive its pins a full clock period late */
function lateGuarded(before: string, after: string, opts: { composedChild?: boolean } = {}): string {
  if (after === before) {
    return after;
  }
  const late = lateDrives(configOf(parse(after)), opts);
  if (late.length) {
    const had = lateDrives(configOf(parse(before)), opts);
    const fresh = late.find((c) => !had.some((h) => h.index === c.index || h.name === c.name));
    if (fresh) {
      throw new Error(`clock "${fresh.name}": ${lateDriveWhy(fresh)}`);
    }
  }
  return after;
}

/** refuses coverage that quick-uvm cannot generate (`deadCoverage`), where the edit adds it */
function coverageGuarded(before: string, after: string): string {
  const now = after === before ? [] : deadCoverage(configOf(parse(after)));
  if (now.length) {
    const had = deadCoverage(configOf(parse(before)));
    const fresh = now.find((c) => !had.some((h) => h.why === c.why && h.name === c.name));
    if (fresh) {
      throw new Error(deadCoverageWhy(fresh));
    }
  }
  return after;
}

/** the configurations of the other files, as the host read them (`withBlocks`) */
let blocksRead: Blocks | null | undefined;

/**
 * Runs a mutation with the configurations of the composed blocks (by subenv name) and
 * of the VIP agents (`vipKey`) at hand: what an edit can meet THERE — a field of a VIP
 * and the value of a port, a class of a block — is in no text a mutation is given. The
 * host's `apply` runs every gesture so; `opts.blocks` of a mutation says it for one.
 */
export function withBlocks<T>(blocks: Blocks | null | undefined, run: () => T): T {
  const before = blocksRead;
  blocksRead = blocks;
  try {
    return run();
  } finally {
    blocksRead = before;
  }
}

/** A gesture's mutation, as the three places that show its refusal run it (`apply` of the
 *  two editing targets, the question before a removal). Whatever stopped it, a file that
 *  cannot be written is said first: an edit that reads the whole file met the library's
 *  words, or "agent x does not exist" about an agent the diagram draws. */
export function runMutation(blocks: Blocks | null | undefined, text: string, mutate: (text: string) => string): string {
  try {
    return withBlocks(blocks, () => mutate(text));
  } catch (e) {
    const broken = brokenFile(text);
    throw broken ? new Error(broken) : e;
  }
}

/**
 * `after`, unless this edit makes a name mean two things in a generated class: a
 * sequence, test, scoreboard, port, probe or class of the register model that is
 * named like something the class it is used in has already (`nameProblems`).
 * quick-uvm 1.13.0 refuses the configuration; the releases before it generated most
 * of these, and the bench did not compile in every simulator.
 */
function namesGuarded(before: string, after: string, blocks?: Blocks | null, renamed?: KnobRename): string {
  if (after === before) {
    return after;
  }
  const others = blocks ?? blocksRead;
  const docs = [parse(before), parse(after)];
  const [was, now] = docs.map(configOf);
  const bad = newNameProblem(was, now, others);
  if (bad) {
    throw new Error(nameWhyText(bad));
  }
  // the names of the declared configuration fields, and the values given to them: an
  // agent renamed, a port's enumeration or the register model can meet one of them too.
  // (A field, or a value, may come through a merge key: asked of what quick-uvm gets.)
  const merged = docs.some(usesMergeKey);
  const [had, has] = merged ? docs.map((doc) => configOf(foldMerges(doc))) : [was, now];
  const knob = newKnobProblem(had, has, others, renamed);
  if (knob) {
    throw new Error(knobWhy(knob));
  }
  return after;
}

/**
 * `after`, unless this edit is what leaves the register model without an agent
 * that can carry its accesses (`busAgentProblem`): deleted, made passive or a
 * responder, replicated. Nothing is cascaded — the model is the user's input.
 */
function busAgentGuarded(before: string, after: string): string {
  if (after === before) {
    return after;
  }
  const now = newBusAgentProblem(configOf(parse(before)), configOf(parse(after)));
  if (now) {
    throw new Error(
      `agent "${now.agent}" carries the register model: ${BUS_AGENT_WHY[now.why]} — choose another bus agent, or remove the register model, first`
    );
  }
  return after;
}

/** Throws when `existing` (an agent of the file) and `name` (a new or renamed
 *  one) differ by letter case only: every file of one would be the other's
 *  where the file system ignores case (generated on Windows: nine files
 *  written twice). Refused everywhere — a configuration travels. */
function assertNotSameByCase(existing: unknown, name: string): void {
  if (typeof existing === "string" && existing !== name && sameFileName(existing, name)) {
    throw new Error(
      `agent "${existing}" exists, and "${name}" differs from it only by letter case — where the file system ignores case (Windows, macOS) their generated files are the same files`
    );
  }
}

/** quick-uvm 1.9.0 names the agent's classes after it: `class uvm_agent extends uvm_agent` */
function assertAgentName(name: string): void {
  if (name === "uvm") {
    throw new Error("an agent cannot be named `uvm`: its generated classes would have the names of UVM's own");
  }
}

/**
 * Two port names an agent cannot have, because its generated interface already
 * uses them: `clk` (the interface takes its clock there) and `cb1` (its clocking
 * block). quick-uvm 1.9.0 refuses them; before, the interface declared the name
 * twice. A DUT whose clock has another name may well have a data pin `clk`.
 */
function assertPortNames(names: readonly string[]): void {
  const hit = names.find((n) => n === "clk" || n === "cb1");
  if (hit) {
    throw new Error(
      hit === "clk"
        ? "an agent cannot have a port named `clk`: its interface already takes the agent's clock as `clk` (leave the port out)"
        : "an agent cannot have a port named `cb1`: its interface names its clocking block `cb1` (leave the port out)"
    );
  }
}

/**
 * Throws when another agent already names the interface / sequence item that
 * an agent `agent` gets by `createAgent`'s convention (`<agent>_if`,
 * `<agent>_seq_item`): the two definitions would be one generated file, and
 * quick-uvm refuses the configuration (since 1.6.0; QuickUVM#138). The wall of
 * the gestures that WRITE those names — a new agent, a rename that carries
 * them. Letter case apart: one file on Windows and macOS, and refused by
 * quick-uvm on every platform. `except` is the agent being renamed.
 */
function assertAgentNamesFree(
  text: string,
  agent: string,
  fields: readonly AgentFileName[],
  except?: string
): void {
  const cfg = parseQuvm(text);
  for (const field of fields) {
    const own = ownAgentNames(agent)[field];
    const by = agentNaming(cfg, field, own, except);
    if (by && by.agent !== agent) {
      throw new Error(
        `agent "${by.agent}" already names the ${field === "interface" ? "interface" : "sequence item"} "${by.name}", which an agent "${agent}" would name too${
          by.name === own ? "" : ` ("${own}": the same file where letter case is ignored)`
        } — the two would be one generated file, which quick-uvm refuses; rename it in the YAML first`
      );
    }
  }
}

/**
 * Gives an agent `createAgent`'s names for the interface / sequence item it
 * SHARES with another agent (`<agent>_if`, `<agent>_seq_item`) — the repair of
 * the `agent-name-shared` finding. Only a shared name changes: a hand-written
 * name that is the agent's alone stays. Nothing else in the configuration
 * refers to either name. Refused where the new name would be a clash of its
 * own (`ownNamesBlocker`); an agent that shares nothing returns the ORIGINAL
 * text; a missing one throws.
 *
 * Anchors: a shared name is often shared THROUGH one (`interface: &bus
 * bus_if` … `interface: *bus`). An alias is replaced by the agent's own
 * scalar. A value that carries the anchor cannot be: renamed, every agent
 * that aliases it is renamed with it and the clash only moves. What decides
 * is the RESULT — its data must be the input's with THIS agent's shared keys
 * changed and nothing else, or the repair is refused (so an anchor nobody
 * aliases is no obstacle, and one that others use is).
 */
export function giveAgentOwnNames(text: string, agent: string): string {
  const cfg = parseQuvm(text);
  const blocker = ownNamesBlocker(cfg, agent);
  if (blocker) {
    throw new Error(
      `agent "${agent}" cannot be given names of its own by this gesture: ${blocker} — name them apart in the YAML`
    );
  }
  const doc = parse(text);
  const agents = doc.getIn(["agents"]);
  const at = isSeq(agents)
    ? agents.items.findIndex((item) => {
        const node = isAlias(item) ? item.resolve(doc) : item;
        return isMap(node) && node.get("name") === agent;
      })
    : -1;
  const found = isSeq(agents) && at >= 0 ? agents.items[at] : undefined;
  const entry = isAlias(found) ? found.resolve(doc) : found;
  if (!isMap(entry)) {
    throw new Error(`agent "${agent}" does not exist in the configuration`);
  }
  const mine = (cfg.agents ?? [])[at] as QuvmAgent | undefined;
  const wanted: Partial<Record<AgentFileName, string>> = {};
  for (const field of AGENT_FILE_NAMES) {
    const cur = mine?.[field];
    const own = ownAgentNames(agent)[field];
    if (typeof cur === "string" && cur !== own && agentNaming(cfg, field, cur, agent) !== null) {
      wanted[field] = own;
      const node = entry.get(field, true);
      if (isScalar(node)) {
        node.value = own; // in place: its comment, quoting and anchor stay
      } else {
        entry.set(field, new Scalar(own)); // an alias: this agent's OWN scalar
      }
    }
  }
  if (!Object.keys(wanted).length) {
    return text;
  }
  const shared = new Error(
    `agent "${agent}" cannot be given names of its own by this gesture: the names are shared through YAML anchors (&name / *name) that other entries use too — name them apart in the YAML`
  );
  let out: string;
  try {
    out = serialize(doc);
  } catch (e) {
    if (/alias|anchor/i.test(String((e as Error).message))) {
      throw shared;
    }
    throw e;
  }
  // the data of the result: the input's, this agent's shared keys changed
  const data = (t: string): Record<string, unknown> | null => {
    try {
      return (parse(t).toJS() ?? {}) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  const before = data(text);
  const after = data(out);
  const expected =
    before && Array.isArray(before.agents)
      ? {
          ...before,
          agents: before.agents.map((a, i) =>
            i === at && a && typeof a === "object" ? { ...(a as object), ...wanted } : a
          ),
        }
      : null;
  if (!expected || !after || JSON.stringify(expected) !== JSON.stringify(after)) {
    throw shared;
  }
  return out;
}

/** Deletes a connection (by the from/to pair) from `connections`. Idempotent. */
export function removeConnection(text: string, from: string, to: string): string {
  const doc = parse(text);
  const { list: seq, shared } = listAt(doc, ["connections"]);
  if (!seq) {
    return text;
  }
  const idx = seq.items.findIndex(
    (i) =>
      isMap(i) &&
      (i.get("from") ?? i.get("src")) === from &&
      (i.get("to") ?? i.get("dst")) === to
  );
  if (idx < 0) {
    return text;
  }
  if (shared) {
    throw new Error(listShared(["connections"]));
  }
  seq.delete(idx);
  pruneEmptySeq(doc, ["connections"]);
  return serialize(doc);
}

// ---------------------------------------------- the verification view (3b)

export interface ScoreboardSpec {
  name: string;
  /** the source-stream agent (stimulus) → predictor (docs/03, A2) */
  source: string;
  /** the response-stream agent (two-stream); absent = single-stream */
  monitor?: string;
  match?: "in_order" | "out_of_order";
  /** the match key, required for out_of_order */
  matchKey?: string;
}

/**
 * What a file has under `analysis:`, read the generator's way (quick-uvm 1.4.0,
 * probed Dec 2026 with `resolve` on each shape):
 *   - `absent`, `null` — implicit mode: no key, `analysis:` with no value, `~`,
 *     `null`, an anchored null (`analysis: &a`), an alias of a null;
 *   - `map` — declared mode;
 *   - `empty` — `""` or `[]`: REFUSED by quick-uvm (a model-type error), and an
 *     empty placeholder, so there is nothing in it to lose;
 *   - `other` — a string, a number, a list with entries: refused, and it holds
 *     something the user wrote.
 * `shared`: the value is another key's too, through a YAML anchor — an alias
 * of a mapping (writing into it writes into the anchor), or an anchored value
 * that an alias elsewhere RESOLVES to (replacing it leaves the alias dangling:
 * the library throws "Unresolved alias" on the whole document). An alias of
 * the same NAME that resolves to an earlier anchor is not a user of this one.
 * A string the generator's YAML 1.1 loader reads as a boolean (`no`, `on`) is
 * named as a value, not as a text.
 * The JavaScript readers (the scene, the matrix, the proposals) read the
 * parsed value, where an alias is already resolved: `== null` is implicit
 * there, and this agrees with them.
 */
function analysisValue(doc: Document): {
  kind: "absent" | "null" | "map" | "empty" | "other";
  node: unknown;
  shared: boolean;
  what: string;
} {
  const node: unknown = doc.get("analysis", true);
  if (node === undefined) {
    return { kind: "absent", node, shared: false, what: "" };
  }
  let target: unknown = node;
  let shared: boolean;
  if (isAlias(node)) {
    target = node.resolve(doc);
    shared = isMap(target) || isSeq(target);
  } else {
    const anchor = (node as { anchor?: unknown }).anchor;
    shared = typeof anchor === "string" && anchor !== "" && aliasedElsewhere(doc, node);
  }
  if (isMap(target)) {
    return { kind: "map", node, shared, what: "a mapping" };
  }
  if (isSeq(target)) {
    return { kind: target.items.length ? "other" : "empty", node, shared, what: "a list" };
  }
  const value = isScalar(target) ? target.value : target;
  if (value === null || value === undefined) {
    return { kind: "null", node, shared, what: "empty" };
  }
  if (value === "") {
    return { kind: "empty", node, shared, what: "an empty string" };
  }
  return {
    kind: "other",
    node,
    shared,
    what:
      typeof value === "string" && !YAML11_BOOL.test(value)
        ? `the text "${value}"`
        : `the value ${String(value)}`,
  };
}

/** the words quick-uvm's YAML 1.1 loader reads as booleans */
const YAML11_BOOL = /^(y|n|yes|no|on|off|true|false)$/i;

/** does an alias anywhere in the document RESOLVE to `node` (an alias of the
 *  same name may point at an earlier anchor of that name)? */
function aliasedElsewhere(doc: Document, node: unknown): boolean {
  let found = false;
  visit(doc, {
    Alias(_, n) {
      let target: unknown;
      try {
        target = n.resolve(doc);
      } catch {
        target = undefined;
      }
      if (target === node) {
        found = true;
        return visit.BREAK;
      }
      return undefined;
    },
  });
  return found;
}

const ANALYSIS_SHARED =
  "the `analysis:` value is shared with another key through a YAML anchor (&name / *name) — write it out in place first";

/**
 * A list of the configuration (`tests`, `probes`, `analysis.coverage`, …) as
 * the list mutations read it: `list` is the list the key RESOLVES to, `shared`
 * says it is an alias of a list (`probes: *p`) or a list another key aliases
 * (`probes: &p [...]`). The mutations read an alias as "no list yet" and wrote
 * a new one over it, dropping the aliased entries, or as "nothing to remove";
 * adding to or removing from a list another key aliases changed that key too,
 * and emptying it left the alias dangling (the library's "Unresolved alias")
 * — the review of the short forms of `analysis:` and of its fix, Dec 2026.
 * An alias of anything else (a null, a text, nothing) holds no entry:
 * replacing it changes no other key, so it is no sharing. The parent must be
 * the document's own mapping (an aliased parent is the parent's rule).
 */
function listAt(doc: Document, path: string[]): { list?: YAMLSeq; shared: boolean } {
  // the parents too: a list under an aliased mapping (`analysis: *a`) is the
  // anchor's, and one under an anchored mapping another key aliases is that
  // key's as well — a removal read "nothing there", or changed the other key
  let node: unknown = doc.contents;
  let shared = false;
  for (const key of path) {
    if (isAlias(node)) {
      node = resolvedItem(doc, node);
      shared = true;
    }
    if (!isMap(node)) {
      return { shared: false };
    }
    if (anchoredAndAliased(doc, node)) {
      shared = true;
    }
    node = node.get(key, true);
  }
  if (isAlias(node)) {
    const target = resolvedItem(doc, node);
    if (!isSeq(target)) {
      return { shared: false };
    }
    // an alias of an EMPTY list holds no entry: replacing it changes no other
    // key (under a shared parent it does)
    return target.items.length === 0 && !shared ? { shared: false } : { list: target, shared: true };
  }
  if (!isSeq(node)) {
    return { shared: false };
  }
  return { list: node, shared: shared || anchoredAndAliased(doc, node) };
}

/** a node another key shares: an alias, or an anchor an alias resolves to */
function nodeShared(doc: Document, node: unknown): boolean {
  return isAlias(node) || anchoredAndAliased(doc, node);
}

/** gives an anchored value that is about to leave the document to the first key that
 *  takes it through an alias (`block: &b p1` … `block: *b`): the anchor is then there,
 *  and the other aliases, which come after it, name the same value as before. Called
 *  while the value is still in its place */
function handAnchorOver(doc: Document, node: unknown): void {
  if (!isNode(node) || isAlias(node) || !anchoredAndAliased(doc, node)) {
    return;
  }
  visit(doc, {
    Alias(key, alias, path) {
      if (resolvedItem(doc, alias) !== node) {
        return undefined;
      }
      const value = node.clone() as Scalar;
      value.comment = alias.comment; // (the comments stay with their keys)
      value.commentBefore = alias.commentBefore;
      const parent = path[path.length - 1];
      if (isCollection(parent)) {
        parent.items[key as number] = value;
      } else if (isPair(parent)) {
        parent[key as "key" | "value"] = value;
      }
      return visit.BREAK;
    },
  });
}

/** a node with an anchor that an alias somewhere resolves to */
function anchoredAndAliased(doc: Document, node: unknown): boolean {
  const anchor = (node as { anchor?: unknown } | null)?.anchor;
  return typeof anchor === "string" && anchor !== "" && aliasedElsewhere(doc, node);
}

/** a list entry, through an alias (`- *a`); an alias that resolves to nothing is itself */
function resolvedItem(doc: Document, item: unknown): unknown {
  if (!isAlias(item)) {
    return item;
  }
  try {
    return item.resolve(doc) ?? item;
  } catch {
    return item;
  }
}

function listShared(path: string[]): string {
  return `\`${path.join(".")}\` is shared with another key through a YAML anchor (&name / *name) — write it out in place first`;
}

/** the list a mutation is about to CHANGE (`listAt`), refused when shared */
function ownList(doc: Document, path: string[]): YAMLSeq | undefined {
  const { list, shared } = listAt(doc, path);
  if (shared) {
    throw new Error(listShared(path));
  }
  return list;
}

/** a fresh mapping for `analysis:`, with the comments of the value it replaces —
 *  the placeholder's line comment (`analysis: "" # to fill in`) stays on the
 *  KEY's line: on the mapping it was printed after its last entry */
function analysisMap(doc: Document, old: unknown): YAMLMap {
  const map = doc.createNode({}) as YAMLMap;
  const o = old as { comment?: string | null; commentBefore?: string | null } | undefined;
  // (a null's comment may run on over the comment lines that follow it: only
  // the first line was on the key's). A placeholder with a comment above it,
  // or under a key that has its own (`parse` gave it back to the key), was on
  // a line of its own: its comment stays after those (review — they swapped).
  const [first, ...more] = o?.comment ? o.comment.split("\n") : [];
  const pair = (doc.contents as YAMLMap).items.find(
    (p) => (isScalar(p.key) ? p.key.value : p.key) === "analysis"
  );
  const key = pair?.key as { comment?: string | null } | undefined;
  if (first !== undefined && key && typeof key === "object" && !key.comment && !o?.commentBefore) {
    key.comment = first;
  } else if (first !== undefined) {
    more.unshift(first);
  }
  const before = [o?.commentBefore, ...more].filter((c) => c);
  if (before.length) {
    map.commentBefore = before.join("\n");
  }
  return map;
}

/**
 * Makes `analysis:` a mapping the add gestures can write into. `setIn` cannot
 * descend into a scalar, a list or an alias ("Expected YAML collection at
 * analysis") — the gestures threw the library's sentence:
 *   - a null (implicit mode) gets an empty mapping IN PLACE: the key keeps its
 *     position and its comment;
 *   - `""` / `[]`, which quick-uvm refuses, too: the gesture declares an entry,
 *     and there is nothing in the placeholder to lose (the file did not
 *     generate before, it does after);
 *   - a value with something in it, or one shared through an anchor, is
 *     REFUSED with a sentence that says why — replacing it would lose what the
 *     user wrote, or change another key.
 */
function openAnalysis(doc: Document): void {
  const v = analysisValue(doc);
  if (v.kind === "absent" || (v.kind === "map" && !v.shared)) {
    return;
  }
  if (v.shared) {
    throw new Error(ANALYSIS_SHARED);
  }
  if (v.kind === "other") {
    throw new Error(
      `analysis is ${v.what}, not a mapping — quick-uvm refuses the configuration. Make it a mapping (\`analysis: {}\`), or remove the key, first`
    );
  }
  doc.set("analysis", analysisMap(doc, v.node));
}

/** Adds a scoreboard to `analysis.scoreboards` (C1/A2); throws on a duplicate name. */
export function addScoreboard(text: string, spec: ScoreboardSpec): string {
  return namesGuarded(text, addScoreboardRaw(text, spec));
}

/** the edit alone: the folds below ask about names once, of what they wrote */
function addScoreboardRaw(text: string, spec: ScoreboardSpec): string {
  const doc = parse(text);
  openAnalysis(doc);
  if (listAt(doc, ["analysis", "scoreboards"]).shared) {
    throw new Error(listShared(["analysis", "scoreboards"]));
  }
  const existing = doc.getIn(["analysis", "scoreboards"]);
  if (isSeq(existing)) {
    for (const entry of existing.items) {
      const item = resolvedItem(doc, entry); // `- *sb`: an entry through an alias is one too
      if (isMap(item) && item.get("name") === spec.name) {
        throw new Error(`scoreboard "${spec.name}" already exists in the configuration`);
      }
    }
  }
  const entry: Record<string, unknown> = {
    name: spec.name,
    source: spec.source,
    ...(spec.monitor ? { monitor: spec.monitor } : {}),
    ...(spec.match && spec.match !== "in_order" ? { match: spec.match } : {}),
    ...(spec.matchKey ? { match_key: spec.matchKey } : {}),
  };
  const node = doc.createNode(entry) as YAMLMap;
  node.flow = true; // scoreboard on one line: `- {name: sbd, source: cmd}`
  const seq = isSeq(existing) ? existing : (doc.createNode([]) as YAMLSeq);
  seq.add(node);
  if (!isSeq(existing)) {
    doc.setIn(["analysis", "scoreboards"], seq);
  }
  assertCPredictors(parse(text), doc);
  return compGuarded(text, serialize(doc));
}

/** the C predictors of a document that sit where QuickUVM refuses them, as
 *  `[scoreboard, reason]` */
function cPredictorViolations(doc: Document): [string, string][] {
  let cfg: QuvmConfig;
  try {
    cfg = (doc.toJS() as QuvmConfig | null) ?? {};
  } catch {
    return [];
  }
  const out: [string, string][] = [];
  const list = cfg.analysis?.scoreboards;
  for (const sb of Array.isArray(list) ? list : []) {
    if (sb && typeof sb === "object" && sb.reference_model?.language === "c") {
      // an unnamed entry is a scoreboard too (generated as `sbd`): the blocker
      // looks it up by the name it does not have
      const named = typeof sb.name === "string" && sb.name ? sb.name : undefined;
      const why = cPredictorBlocker(cfg, named as string);
      if (why) {
        out.push([named ?? "sbd", why]);
      }
    }
  }
  return out;
}

/**
 * A scoreboard whose prediction is in C (`reference_model: {language: c}`) is
 * legal on one shape of bench only (`cPredictorBlocker`): an edit that PUTS
 * such a scoreboard on another shape — a second scoreboard next to it, a
 * monitor or a window on it, the language set where it cannot be — is refused
 * here with the reason, instead of written and refused at the next generate.
 * Only a violation the edit introduces stops it: on a file that already has
 * one (hand-written), every edit goes through — the repair included, which
 * with two C scoreboards has to be made one scoreboard at a time.
 */
function assertCPredictors(before: Document, after: Document): void {
  // by scoreboard, not by reason: the blocker names the first wall it meets,
  // and a repair that takes one down may uncover the next
  const had = new Set(cPredictorViolations(before).map(([sb]) => sb));
  for (const [sb, why] of cPredictorViolations(after)) {
    if (!had.has(sb)) {
      throw new Error(
        `scoreboard "${sb}" predicts in C: ${why} — set its predictor back to SystemVerilog first`
      );
    }
  }
}

/**
 * The result of an edit OUTSIDE the scoreboard, once it is known to put no C
 * predictor where QuickUVM refuses it. The walls of `cPredictorBlocker` are
 * about the whole bench, so the scoreboard's own edits are not the only way
 * into them (each held against the generator by scenario 18 of `test:e2e`): a
 * field of the scoreboard's SOURCE agent made wider than 64 bits
 * (`setAgentPortWidth`, `addAgentPorts`, the agent itself created wide by
 * `createAgent` under a scoreboard that already names it), `replicas`
 * (`setAgentField`), a composition (`createSubenvs`). (Up to quick-uvm 1.5.0
 * the bridge followed the FIRST agent, QuickUVM#137, so `removeAgent` could
 * walk into the wall by making another agent the first; it stays guarded, and
 * can no longer introduce it.) Same rule as the scoreboard edits: only a
 * violation THIS edit introduces stops it.
 */
function cGuarded(text: string, out: string): string {
  // without the key there is no C predictor to protect (the cheap way out:
  // every agent and port edit passes through here)
  if (out !== text && out.includes("reference_model")) {
    assertCPredictors(parse(text), parse(out));
  }
  return out;
}

/**
 * The result of an edit, once it puts no NEW replicated agent on a packaged
 * bench (`replicasWherePackaged`; QuickUVM#125, refused by 1.4.0) and breaks no
 * NEW rule of `replicasRefusal` (quick-uvm 1.6.0's `validate_replicas`: the
 * only agent, no domain lists, a top-driven reset, …; the checklist of Dec
 * 2026, B3.3). Same rule as the other walls: what was already there (by hand)
 * does not stop an edit — judged by agent and reason — and the repair
 * (`replicas` back to 1, `layout` back to flat, the second agent removed) is
 * never refused.
 */
function packagedReplicasGuarded(text: string, out: string): string {
  if (out === text || !out.includes("replicas")) {
    return out;
  }
  const before = configOf(parse(text));
  const after = configOf(parse(out));
  const had = new Set(replicasWherePackaged(before));
  const fresh = replicasWherePackaged(after).filter((a) => !had.has(a));
  if (fresh.length) {
    throw new Error(
      `\`replicas\` on agent${fresh.length > 1 ? "s" : ""} ${fresh.map((a) => `"${a}"`).join(", ")} needs the flat layout — the packaged env does not carry the per-replica components (quick-uvm refuses it)`
    );
  }
  // A refusal is "introduced" when the file had none, or when the edit ADDS a
  // replicated agent or an agent. Compared reason against reason, the repair of
  // two replicated agents — one taken back to 1 — moved the file from
  // "several" to "not-sole" and was refused (review of the checklist fixes; the
  // C predictor's lesson, item (15) of the sequence-library pitfall).
  const now = replicasRefusal(after);
  if (now) {
    const was = replicasRefusal(before);
    const count = (v: unknown): number =>
      typeof v === "number" ? v : typeof v === "string" && v.trim() !== "" ? Number(v) : NaN;
    const replicated = (c: QuvmConfig): Set<string> =>
      new Set(
        (Array.isArray(c.agents) ? c.agents : [])
          .filter((a) => a && typeof a === "object" && count(a.replicas) > 1)
          .map((a) => String(a.name))
      );
    const size = (c: QuvmConfig): number => (Array.isArray(c.agents) ? c.agents.length : 0);
    const had = replicated(before);
    const adds = [...replicated(after)].some((a) => !had.has(a)) || size(after) > size(before);
    if (was === null || adds) {
      throw new Error(
        `\`replicas\` on agent "${now.agent}": ${REPLICAS_WHY[now.why]} (quick-uvm refuses it)`
      );
    }
  }
  return out;
}

/** the configuration a document holds, or `{}` when it cannot be read */
function configOf(doc: Document): QuvmConfig {
  try {
    const js: unknown = asRead(doc);
    return js !== null && typeof js === "object" && !Array.isArray(js) ? (js as QuvmConfig) : {};
  } catch {
    return {};
  }
}

/** the violations of a composition's top on `cfg`, when it IS one (it has
 *  subenvs) — or nothing for a bench without blocks */
function composedViolations(cfg: QuvmConfig): CompositionViolation[] {
  return Array.isArray(cfg.subenvs) && cfg.subenvs.length > 0 ? compositionViolations(cfg) : [];
}

/** the refusal, naming every violation */
function compositionMessage(violations: CompositionViolation[]): string {
  return violations.length
    ? `QuickUVM generates no composition (subenvs) on a bench with ${describeComposition(violations).join("; ")}`
    : "";
}

/**
 * The result of an edit, once it is known to put nothing on the top of a
 * composition that QuickUVM refuses there (`compositionViolations`, each
 * probed on quick-uvm 1.3.0 and held against the generator by scenario 21 of
 * `test:e2e`). Both ways into it pass through here: the edit that MAKES the
 * bench a composition (`createSubenvs`), and the edit that adds such a thing
 * to a bench that already is one — coverage, a single-stream scoreboard or an
 * option on one, a probe, a regression, a register model, a clock or reset
 * list, a responder or replicated agent, `kind: vip`, and the shapes quick-uvm
 * 1.4.0 refuses on a composition's top: a test left with nothing to start, a
 * virtual sequence named like another generated file.
 *
 * Same rule as the C predictor's guard: only what THIS edit introduces stops
 * it, judged per violation (`CompositionViolation.key`) — a composition that
 * already has one (written by hand, or by an older version of a gesture) can
 * still be edited, and repaired one step at a time.
 */
function compGuarded(text: string, out: string): string {
  return vipGuarded(text, compositionGuarded(text, out));
}

/**
 * A VIP has no bench layer: a section this edit adds to one is refused (only
 * what the edit introduces; the kind itself is `kindBlockers`'). NOT a bare
 * coverage entry, although quick-uvm refuses one there: it is the step the rich
 * model starts from (`upgradeCoverage`), and a VIP ships that one.
 */
function vipGuarded(text: string, out: string): string {
  if (out === text || !/\bvip\b/.test(out)) {
    return out;
  }
  const [was, now] = [configOf(parse(text)), configOf(parse(out))];
  if (was.kind === "vip" && now.kind === "vip") {
    const had = new Set(vipDropped(was));
    const added = vipDropped(now).find((k) => !had.has(k) && !k.startsWith("analysis.coverage"));
    if (added) {
      throw new Error(vipForbids(now, added) ?? added);
    }
  }
  return out;
}

function compositionGuarded(text: string, out: string): string {
  // the cheap way out: every analysis, agent and bench edit passes through here
  if (out === text || !out.includes("subenvs")) {
    return out;
  }
  const after = composedViolations(configOf(parse(out)));
  if (after.length === 0) {
    return out;
  }
  const had = new Set(composedViolations(configOf(parse(text))).map((v) => v.key));
  const fresh = after.filter((v) => !had.has(v.key));
  if (fresh.length) {
    throw new Error(compositionMessage(fresh));
  }
  return out;
}

/**
 * Why "Create subenv" would refuse this configuration, or null — for the host,
 * which asks BEFORE it shows the block list and creates block configs. A
 * configuration that is already a composition is never refused here: what it
 * has was not introduced by one more block.
 */
export function compositionRefusal(text: string): string | null {
  const cfg = configOf(parse(text));
  if (Array.isArray(cfg.subenvs) && cfg.subenvs.length > 0) {
    return null;
  }
  const violations = compositionViolations(cfg);
  return violations.length ? compositionMessage(violations) : null;
}

/**
 * `doc` as text — or the ORIGINAL text when the edit changed nothing (a value
 * the key already had): serialising again would reformat a hand-written file,
 * a phantom edit. Judged on what the parser read, not on the bytes.
 */
function textOrOriginal(text: string, doc: Document): string {
  return unchangedAsOriginal(text, serialize(doc));
}

/** `textOrOriginal` for a text that is already serialised */
function unchangedAsOriginal(text: string, out: string): string {
  return out === text || out === parse(text).toString(TO_STRING) ? text : out;
}

/** Does an `analysis.coverage` entry cover `agent`? Entries come in TWO forms — a
 *  bare scalar name (pure env routing) or a rich `{agent, coverpoints…}` mapping
 *  (docs/07 P3b) — and every consumer must accept both. */
function coversAgent(item: unknown, agent: string): boolean {
  if (isMap(item)) {
    return item.get("agent") === agent;
  }
  return (item as { value?: unknown })?.value === agent;
}

/** Adds a coverage collector for an agent (`analysis.coverage`); idempotent. */
export function addCoverage(text: string, agent: string): string {
  return namesGuarded(text, addCoverageRaw(text, agent));
}

/** the edit alone: the folds below ask about names once, of what they wrote */
function addCoverageRaw(text: string, agent: string): string {
  const doc = parse(text);
  // already present, in either form: the ORIGINAL text, byte for byte —
  // re-serialising a hand-formatted file is a phantom edit (the no-op invariant
  // every other mutation here keeps). Asked BEFORE `openAnalysis`, which
  // refuses a shared mapping: a gesture that writes nothing changes no key.
  const before = listAt(doc, ["analysis", "coverage"]);
  if (before.list?.items.some((item) => coversAgent(resolvedItem(doc, item), agent))) {
    return text;
  }
  openAnalysis(doc);
  if (before.shared) {
    throw new Error(listShared(["analysis", "coverage"]));
  }
  const existing = doc.getIn(["analysis", "coverage"]);
  if (isSeq(existing)) {
    existing.add(agent);
    existing.flow = true;
    return compGuarded(text, serialize(doc));
  }
  const seq = doc.createNode([agent]) as YAMLSeq;
  seq.flow = true;
  doc.setIn(["analysis", "coverage"], seq);
  return compGuarded(text, serialize(doc));
}

/** what a gesture declares next to its own first `analysis:` entry: the
 *  inferred components it keeps (`keepOnFirstAnalysis` in src/resolved.ts) */
export interface KeptAnalysis {
  scoreboards: { name: string; source: string; monitor?: string; match?: string }[];
  coverage: string[];
}

function keptSpec(sb: KeptAnalysis["scoreboards"][number]): ScoreboardSpec {
  return {
    name: sb.name,
    source: sb.source,
    ...(sb.monitor ? { monitor: sb.monitor } : {}),
    ...(sb.match === "out_of_order" ? { match: "out_of_order" as const } : {}),
  };
}

/** is the text still in implicit mode — `analysis` absent, or a null
 *  (`analysisValue`: an anchored null and an alias of a null included)? */
function analysisIsImplicit(text: string): boolean {
  const kind = analysisValue(parse(text)).kind;
  return kind === "absent" || kind === "null";
}

/**
 * `addScoreboard` for the FIRST `analysis:` entry of a bench (docs/07,
 * "Interim"): the new scoreboard, then the kept inferred ones, then the kept
 * coverage. A FOLD of the two existing mutations, on purpose — the text is
 * what the same gestures made one by one would write, byte for byte, so the
 * tutorial's listing and a hand-made bench do not differ by the path taken.
 * With nothing kept it IS `addScoreboard`.
 *
 * The NEW entry comes first: a drop gesture gives its drop point to the first
 * node of the kind that was not there before (`renderTb`), and with the kept
 * entry first that was the former ghost — which jumped, losing its seat, while
 * the scoreboard the user had just created landed wherever the layout put it.
 *
 * The plan was made for a text in implicit mode. If the text declares
 * `analysis:` by the time it is applied (a second click, a hand edit while the
 * question waited), nothing is inferred any more and the plain mutation runs:
 * the kept entries would be additions nobody asked for.
 */
export function addScoreboardKeeping(
  text: string,
  spec: ScoreboardSpec,
  keep: KeptAnalysis
): string {
  let t = addScoreboardRaw(text, spec);
  if (!analysisIsImplicit(text)) {
    return namesGuarded(text, t);
  }
  for (const sb of keep.scoreboards) {
    t = addScoreboardRaw(t, keptSpec(sb));
  }
  for (const a of keep.coverage) {
    t = addCoverageRaw(t, a);
  }
  return namesGuarded(text, t);
}

/** `addCoverage` for the first `analysis:` entry: the new collector, then the
 *  kept inferred collectors and scoreboards (see above — the new one first,
 *  and the plain mutation on a text that is no longer implicit). */
export function addCoverageKeeping(text: string, agent: string, keep: KeptAnalysis): string {
  let t = addCoverageRaw(text, agent);
  if (!analysisIsImplicit(text)) {
    return namesGuarded(text, t);
  }
  for (const a of keep.coverage) {
    t = addCoverageRaw(t, a);
  }
  for (const sb of keep.scoreboards) {
    t = addScoreboardRaw(t, keptSpec(sb));
  }
  return namesGuarded(text, t);
}

/** the inferred components to write (docs/08 R12): the resolved entries, verbatim */
export interface MaterializeSpec {
  scoreboards: { name: string; source: string; monitor?: string; match?: string }[];
  coverage: string[];
}

/**
 * Writes the `analysis:` block of an implicit-mode bench from what quick-uvm
 * inferred (docs/07's two sharp edges): the WHOLE kept set at once, and the
 * unchecked members absent — `analysis: {}` when nothing is kept, which is
 * declared mode with nothing wired (`keepAnalysis`). A config that already has
 * an `analysis:` key has nothing inferred: the ORIGINAL text comes back
 * byte-identical (no phantom edit).
 */
export function materializeAnalysis(text: string, spec: MaterializeSpec): string {
  const doc = parse(text);
  const current = analysisValue(doc);
  if (current.kind !== "absent" && current.kind !== "null") {
    // declared already, or a shape quick-uvm refuses (it infers nothing there);
    // a null counts as implicit, an anchored one and an alias of one too (the
    // scene agrees: it reads the resolved value)
    return text;
  }
  if (current.shared) {
    throw new Error(ANALYSIS_SHARED);
  }
  const analysis = analysisMap(doc, current.node);
  if (spec.scoreboards.length) {
    const seq = doc.createNode([]) as YAMLSeq;
    for (const sb of spec.scoreboards) {
      const node = doc.createNode({
        name: sb.name,
        source: sb.source,
        ...(sb.monitor ? { monitor: sb.monitor } : {}),
        ...(sb.match && sb.match !== "in_order" ? { match: sb.match } : {}),
      }) as YAMLMap;
      node.flow = true; // like addScoreboard: `- {name: sbd, source: cmd}`
      seq.add(node);
    }
    analysis.set("scoreboards", seq);
  }
  if (spec.coverage.length) {
    const seq = doc.createNode(spec.coverage) as YAMLSeq;
    seq.flow = true; // like addCoverage: `coverage: [cmd]`
    analysis.set("coverage", seq);
  }
  if (!spec.scoreboards.length && !spec.coverage.length) {
    analysis.flow = true; // `analysis: {}`
  }
  doc.setIn(["analysis"], analysis);
  return namesGuarded(text, compGuarded(text, serialize(doc)));
}

export interface VseqSpec {
  name: string;
  mode: "sequential" | "parallel";
  /** the steps: each starts a sub-sequence on an agent's sequencer (C2) */
  steps: { agent: string; sequence: string }[];
}

/** Adds a virtual sequence to `virtual_sequences` (C2); throws on a duplicate name. */
export function addVirtualSequence(text: string, spec: VseqSpec): string {
  const member = sequenceMemberBlocker(spec.name, true);
  if (member) {
    throw new Error(member);
  }
  const doc = parse(text);
  if (librarySequenceOwner(doc, spec.name) !== null) {
    throw new Error(
      `"${spec.name}" is a sequence of agent "${librarySequenceOwner(doc, spec.name)}" — a virtual sequence and a sequence are both classes of that name`
    );
  }
  const existing = ownList(doc, ["virtual_sequences"]);
  const twin = sameFileEntry(doc, existing, spec.name);
  if (twin === spec.name) {
    throw new Error(`virtual sequence "${spec.name}" already exists in the configuration`);
  }
  if (twin !== null) {
    throw new Error(
      `virtual sequence "${twin}" already exists — "${spec.name}" differs from it only by letter case, and the two are one file on Windows and macOS`
    );
  }
  const entry: Record<string, unknown> = {
    name: spec.name,
    ...(spec.mode !== "sequential" ? { mode: spec.mode } : {}),
    body: spec.steps.map((s) => ({ agent: s.agent, sequence: s.sequence })),
  };
  const node = doc.createNode(entry) as YAMLMap;
  const body = node.get("body", true);
  if (isSeq(body)) {
    for (const item of body.items) {
      if (isMap(item)) {
        item.flow = true; // steps on one line: `- {agent: cmd, sequence: cmd_seq}`
      }
    }
  }
  const seq = isSeq(existing) ? existing : (doc.createNode([]) as YAMLSeq);
  seq.add(node);
  if (!isSeq(existing)) {
    doc.setIn(["virtual_sequences"], seq);
  }
  return namesGuarded(text, packagedReplicasGuarded(text, compGuarded(text, serialize(doc))));
}

/** Deletes a scoreboard by name from `analysis.scoreboards` (slice 2); cleans up
 *  the block left empty. Idempotent: if it does not exist, returns the ORIGINAL
 *  byte-identical text (apply becomes a no-op; it does not re-serialize, so it does not touch other
 *  hand-written empty blocks). */
export function removeScoreboard(text: string, name: string, index?: number): string {
  const doc = parse(text);
  if (!removeNamedFromSeq(doc, ["analysis", "scoreboards"], name, index)) {
    return text; // nothing to delete -> text unchanged
  }
  pruneEmptySeq(doc, ["analysis", "scoreboards"]);
  // ATTENTION: the `analysis` block is NOT deleted even if it stays empty — see
  // `keepAnalysis` below (the presence of the key switches QuickUVM implicit->explicit)
  return serialize(doc);
}

/** Deletes an agent's coverage collector from `analysis.coverage`, in either form
 *  (bare name or rich model); cleans up the empty block. Idempotent (no-op = original
 *  byte-identical text). */
export function removeCoverage(text: string, agent: string): string {
  const doc = parse(text);
  const { list: seq, shared } = listAt(doc, ["analysis", "coverage"]);
  let removed = false;
  if (seq) {
    for (let i = seq.items.length - 1; i >= 0; i--) {
      if (coversAgent(resolvedItem(doc, seq.items[i]), agent)) {
        if (shared) {
          throw new Error(listShared(["analysis", "coverage"]));
        }
        seq.delete(i);
        removed = true;
      }
    }
  }
  if (!removed) {
    return text;
  }
  pruneEmptySeq(doc, ["analysis", "coverage"]);
  // the `analysis` block stays even when empty — see `keepAnalysis`
  return serialize(doc);
}

/** Deletes a virtual sequence by name from `virtual_sequences`. Idempotent
 *  (no-op = original byte-identical text). */
export function removeVirtualSequence(text: string, name: string): string {
  const doc = parse(text);
  if (!removeNamedFromSeq(doc, ["virtual_sequences"], name)) {
    return text;
  }
  pruneEmptySeq(doc, ["virtual_sequences"]);
  dropTestVseqs(doc, new Set([name]));
  return serialize(doc);
}

/** the tests that ran one of the removed virtual sequences go back to the
 *  default stimulus: QuickUVM refuses a `vseq:` that names no declared one.
 *  Returns their names. */
function dropTestVseqs(doc: Document, removed: ReadonlySet<string>, refusal = ""): string[] {
  const out: string[] = [];
  const { list: tests, shared } = listAt(doc, ["tests"]);
  if (removed.size && tests) {
    for (const rawT of tests.items) {
      const t = resolvedItem(doc, rawT);
      if (isMap(t) && removed.has(String(t.get("vseq")))) {
        if (shared || nodeShared(doc, rawT)) {
          throw new Error(refusal + listShared(["tests"]));
        }
        t.delete("vseq");
        out.push(String(t.get("name") ?? ""));
      }
    }
  }
  return out;
}

/** Deletes an agent (by name) and ALL its references, in cascade (C1):
 *  its coverage entry, the scoreboards whose `source` OR `monitor`
 *  is the agent (a vanished stream makes the scoreboard meaningless — it is deleted
 *  whole, not degraded) and the vseq steps that use it (the sequence disappears
 *  if ALL its steps belonged to the agent). the cross-block scoreboards (`analysis.scoreboards` entries) use
 *  `bloc.port` keys, not agent names, so it is not touched. Idempotent if the agent does not
 *  exist (original byte-identical text). Only the blocks that THIS
 *  operation emptied are cleaned up — a hand-written `virtual_sequences: [{body: []}]`
 *  stays intact (an empty vseq that did not reference the agent is not deleted). */
export function removeAgent(
  text: string,
  name: string,
  /** `composedChild`: a parent bench composes this block, whose default sequence
   *  sends the count of the block's first test that starts one (or its first
   *  test's): it is read there, so it is neither dropped nor refused */
  opts: { composedChild?: boolean } = {}
): string {
  const doc = parse(text);
  if (!removeNamedFromSeq(doc, ["agents"], name)) {
    return text; // the agent does not exist -> nothing to do (no cascade)
  }
  pruneEmptySeq(doc, ["agents"]);
  // every list the cascade changes is its own (`listAt`): through an alias the
  // cascade was skipped, and a removal from a shared list changed another key
  const cascade = (path: string[]) => {
    const at = listAt(doc, path);
    return {
      list: at.list,
      changing: () => {
        if (at.shared) {
          throw new Error(`agent "${name}" cannot be removed: ${listShared(path)}`);
        }
      },
    };
  };
  // coverage: bare names AND rich models
  const covAt = cascade(["analysis", "coverage"]);
  const cov = covAt.list;
  let covChanged = false;
  if (cov) {
    for (let i = cov.items.length - 1; i >= 0; i--) {
      if (coversAgent(resolvedItem(doc, cov.items[i]), name)) {
        covAt.changing();
        cov.delete(i);
        covChanged = true;
      }
    }
  }
  // scoreboards: source or monitor == agent
  const sbAt = cascade(["analysis", "scoreboards"]);
  const sbs = sbAt.list;
  let sbChanged = false;
  if (sbs) {
    for (let i = sbs.items.length - 1; i >= 0; i--) {
      const it = resolvedItem(doc, sbs.items[i]);
      if (isMap(it) && (it.get("source") === name || it.get("monitor") === name)) {
        sbAt.changing();
        sbs.delete(i);
        sbChanged = true;
      }
    }
  }
  // clean up only the containers that THIS operation emptied; the
  // `analysis` block stays even if it was left empty (see `keepAnalysis`)
  if (covChanged) {
    pruneEmptySeq(doc, ["analysis", "coverage"]);
  }
  if (sbChanged) {
    pruneEmptySeq(doc, ["analysis", "scoreboards"]);
  }
  // vseq: remove the steps that use the agent; the sequence disappears only if steps
  // were removed AND the body was left empty (a pre-existing `body: []` stays)
  const vsAt = cascade(["virtual_sequences"]);
  const vseqs = vsAt.list;
  let vseqChanged = false;
  const removedVseqs = new Set<string>();
  if (vseqs) {
    for (let i = vseqs.items.length - 1; i >= 0; i--) {
      const rawVs = vseqs.items[i];
      const vs = resolvedItem(doc, rawVs);
      if (!isMap(vs)) {
        continue;
      }
      // a sequence or a body another key shares (`- *v`, `body: *b`, `body: &b`
      // aliased elsewhere): its steps were skipped through an alias, and a
      // removal changed the other key too
      const rawBody = vs.get("body", true);
      const body = resolvedItem(doc, rawBody);
      const shared = nodeShared(doc, rawVs) || nodeShared(doc, rawBody);
      if (isSeq(body)) {
        let stepsRemoved = 0;
        for (let j = body.items.length - 1; j >= 0; j--) {
          const st = resolvedItem(doc, body.items[j]);
          if (isMap(st) && st.get("agent") === name) {
            vsAt.changing();
            if (shared) {
              throw new Error(
                `agent "${name}" cannot be removed: the body of virtual sequence "${String(vs.get("name") ?? "")}" is shared with another key through a YAML anchor (&name / *name) — write it out in place first`
              );
            }
            body.delete(j);
            stepsRemoved += 1;
          }
        }
        if (stepsRemoved > 0) {
          vseqChanged = true;
          if (body.items.length === 0) {
            removedVseqs.add(String(vs.get("name")));
            vseqs.delete(i);
          }
        }
      }
    }
  }
  if (vseqChanged) {
    pruneEmptySeq(doc, ["virtual_sequences"]);
  }
  // ... and the tests that ran a virtual sequence which went with the agent
  dropTestVseqs(doc, removedVseqs, `agent "${name}" cannot be removed: `);
  // tests: a `sequence:` selector of the agent's library (it went with the agent) —
  // QuickUVM refuses a selector that "references unknown agent"; the test runs the
  // default sequence again
  const testsAt = cascade(["tests"]);
  const tests = testsAt.list;
  if (tests) {
    for (const rawT of tests.items) {
      const t = resolvedItem(doc, rawT);
      const rawSel = isMap(t) ? t.get("sequence", true) : undefined;
      const sel = resolvedItem(doc, rawSel);
      if (isMap(t) && isMap(sel) && sel.get("agent") === name) {
        testsAt.changing();
        if (nodeShared(doc, rawT)) {
          throw new Error(
            `agent "${name}" cannot be removed: test "${String(t.get("name") ?? "")}" is shared with another key through a YAML anchor (&name / *name) — write it out in place first`
          );
        }
        // the selector itself may be an alias or an anchor: deleting the KEY
        // drops only this test's copy (an anchor aliased elsewhere is the
        // serializer's sentence)
        t.delete("sequence");
      }
    }
  }
  // a virtual sequence that lost its default-sequence steps leaves its tests with
  // no use for a count, and quick-uvm refuses one there — but only a count this
  // removal took the use of (one that had none before is `items-unread`'s)
  if (vseqChanged && tests && !opts.composedChild) {
    const was = configOf(parse(text));
    for (const rawT of tests.items) {
      const t = resolvedItem(doc, rawT);
      if (isMap(t) && t.has("num_items") && !itemsUnread(was, t.toJS(doc)) && itemsUnread(configOf(doc), t.toJS(doc))) {
        testsAt.changing();
        if (nodeShared(doc, rawT)) {
          throw new Error(
            `agent "${name}" cannot be removed: test "${String(t.get("name") ?? "")}" is shared with another key through a YAML anchor (&name / *name) — write it out in place first`
          );
        }
        t.delete("num_items");
      }
    }
  }
  // the values the tests and the regression's runs give to its configuration fields
  moveContainer(doc, text, name, null);
  // guarded like every mutation that touches agents (the bridge carries the
  // SOURCE agent's fields, so a removal alone does not introduce a violation)
  return removalGuarded(text, busAgentGuarded(text, cGuarded(text, serialize(doc))));
}

// ------------------------------------------------ in-place rename (docs/08 R14)

/**
 * Renames an agent and every reference to it in THIS config: `analysis.coverage`
 * (bare or rich), `analysis.scoreboards[].source/monitor` (bare names — a
 * cross-block `<subenv>.<agent>` names a CHILD's agent and is left alone),
 * `virtual_sequences[].body[].agent`, `register_model.bus_agent`, and the agent's
 * own `interface` / `sequence_item` when they follow createAgent's `<name>_if` /
 * `<name>_seq_item` convention (a hand-written name is the user's). The symmetric
 * of `removeAgent`. A missing agent returns the ORIGINAL text; a taken name
 * throws (the host validates first). References in a PARENT bench
 * (`<subenv>.<old>`) live in another file and are not touched — the host warns
 * when the config is composed.
 */
/** `<old>.<rest>` -> `<new>.<rest>` on one field: a prefixed endpoint
 *  (`connections[].from/to`, a cross-block or boundary-agent scoreboard endpoint) */
function retargetPrefix(m: YAMLMap, field: string, oldName: string, newName: string): void {
  const v = m.get(field);
  const prefix = `${oldName}.`;
  if (typeof v === "string" && v.startsWith(prefix)) {
    m.set(field, `${newName}.${v.slice(prefix.length)}`);
  }
}

export function renameAgent(text: string, oldName: string, newName: string, opts: { blocks?: Blocks | null } = {}): string {
  if (oldName === newName) {
    return text;
  }
  const doc = parse(text);
  const agents = doc.getIn(["agents"]);
  if (!isSeq(agents)) {
    return text;
  }
  let target: YAMLMap | null = null;
  for (const a of agents.items) {
    if (!isMap(a)) {
      continue;
    }
    if (a.get("name") === newName) {
      throw new Error(`agent "${newName}" already exists in the configuration`);
    }
    if (a.get("name") !== oldName) {
      assertNotSameByCase(a.get("name"), newName);
    }
    if (a.get("name") === oldName && !target) {
      target = a;
    }
  }
  if (!target) {
    return text;
  }
  assertAgentName(newName);
  const clash = agentNameVsSequences(agentsOf(doc), newName);
  if (clash) {
    throw new Error(clash);
  }
  if (target.get("from_vip") !== undefined) {
    // a VIP reference is resolved by its ENTRY name against the manifest's agents
    // (`agent 'x': no agent 'x' in manifest`): its name is the VIP's, not ours
    throw new Error(
      `agent "${oldName}" is a VIP reference (from_vip): its name is the manifest's — rename it in the VIP`
    );
  }
  // the conventional names move with the agent: they must be free under the
  // new name (another agent's hand-written `<new>_if` is one file for two)
  assertAgentNamesFree(
    text,
    newName,
    AGENT_FILE_NAMES.filter((f) => target.get(f) === ownAgentNames(oldName)[f]),
    oldName
  );
  target.set("name", newName);
  if (target.get("interface") === `${oldName}_if`) {
    target.set("interface", `${newName}_if`);
  }
  if (target.get("sequence_item") === `${oldName}_seq_item`) {
    target.set("sequence_item", `${newName}_seq_item`);
  }
  const cov = doc.getIn(["analysis", "coverage"]);
  if (isSeq(cov)) {
    cov.items.forEach((it, i) => {
      if (isMap(it)) {
        if (it.get("agent") === oldName) {
          it.set("agent", newName);
        }
      } else if ((it as { value?: unknown })?.value === oldName) {
        cov.set(i, newName);
      }
    });
  }
  const sbs = doc.getIn(["analysis", "scoreboards"]);
  if (isSeq(sbs)) {
    for (const it of sbs.items) {
      if (isMap(it)) {
        for (const f of ["source", "monitor"]) {
          if (it.get(f) === oldName) {
            it.set(f, newName);
          } else {
            // a BOUNDARY agent of a hybrid bench (quick-uvm >= 1.0) is addressed
            // as `<agent>.<port>` in cross-block endpoints, like a subenv
            retargetPrefix(it, f, oldName, newName);
          }
        }
      }
    }
  }
  const vseqs = doc.getIn(["virtual_sequences"]);
  if (isSeq(vseqs)) {
    for (const vs of vseqs.items) {
      if (!isMap(vs)) {
        continue;
      }
      const body = vs.get("body", true);
      if (isSeq(body)) {
        for (const st of body.items) {
          if (isMap(st) && st.get("agent") === oldName) {
            st.set("agent", newName);
            // the step "Virtual sequence" writes by default is the agent's
            // `<agent>_seq`: its name is derived from the agent's
            if (st.get("sequence") === `${oldName}_seq`) {
              st.set("sequence", `${newName}_seq`);
            }
          }
        }
      }
    }
  }
  // tests[].sequence.agent (quick-uvm's TestSeqSel) names an agent too
  const tests = doc.getIn(["tests"]);
  if (isSeq(tests)) {
    for (const t of tests.items) {
      if (isMap(t)) {
        const sel = t.get("sequence", true);
        if (isMap(sel) && sel.get("agent") === oldName) {
          sel.set("agent", newName);
        }
      }
    }
  }
  // the boundary agent's ports as `connections` endpoints (`<agent>.<port>`)
  const conns = doc.getIn(["connections"]);
  if (isSeq(conns)) {
    for (const c of conns.items) {
      if (isMap(c)) {
        retargetPrefix(c, "from", oldName, newName);
        retargetPrefix(c, "to", oldName, newName);
        retargetPrefix(c, "src", oldName, newName);
        retargetPrefix(c, "dst", oldName, newName);
      }
    }
  }
  if (doc.getIn(["register_model", "bus_agent"]) === oldName) {
    doc.setIn(["register_model", "bus_agent"], newName);
  }
  moveContainer(doc, text, oldName, newName, opts.blocks);
  // a C scoreboard may name `newName` already (a source that named no agent)
  return namesGuarded(text, cGuarded(text, serialize(doc)), opts.blocks, { from: oldName, to: newName });
}

/**
 * Renames the scoreboard at `index` in `analysis.scoreboards`: a simple key,
 * nothing else refers to it. By INDEX because the diagram addresses duplicate
 * names by ordinal (`sb:x#2` is the second entry named `x`, and the one the
 * user clicked). Out of range or the same name = the original text; a taken
 * name throws.
 */
export function renameScoreboardAt(text: string, index: number, newName: string): string {
  const doc = parse(text);
  const sbs = doc.getIn(["analysis", "scoreboards"]);
  if (!isSeq(sbs)) {
    return text;
  }
  const target = sbs.items[index];
  if (!isMap(target) || target.get("name") === newName) {
    return text;
  }
  for (const it of sbs.items) {
    if (isMap(it) && it.get("name") === newName) {
      throw new Error(`scoreboard "${newName}" already exists in the configuration`);
    }
  }
  target.set("name", newName);
  return namesGuarded(text, serialize(doc));
}

/** Renames the FIRST scoreboard named `oldName` (see `renameScoreboardAt`). */
export function renameScoreboard(text: string, oldName: string, newName: string): string {
  if (oldName === newName) {
    return text;
  }
  const index = (parseQuvm(text).analysis?.scoreboards ?? []).findIndex(
    (s) => s.name === oldName
  );
  return index < 0 ? text : renameScoreboardAt(text, index, newName);
}

/**
 * Renames a subenv and the endpoints that carry its name as their first token:
 * `connections[].from/to` (`<subenv>.<port>`) and the cross-block scoreboard
 * endpoints (`<subenv>.<agent>`). The child's config file is untouched (its
 * path, not its name, is the link). Missing = the original text; a taken name throws.
 */
export function renameSubenv(text: string, oldName: string, newName: string, opts: { blocks?: Blocks | null } = {}): string {
  if (oldName === newName) {
    return text;
  }
  const doc = parse(text);
  const subs = doc.getIn(["subenvs"]);
  if (!isSeq(subs)) {
    return text;
  }
  let target: YAMLMap | null = null;
  for (const s of subs.items) {
    if (!isMap(s)) {
      continue;
    }
    if (s.get("name") === newName) {
      throw new Error(`subenv "${newName}" already exists in the configuration`);
    }
    if (s.get("name") === oldName && !target) {
      target = s;
    }
  }
  if (!target) {
    return text;
  }
  target.set("name", newName);
  // a boundary agent in that block's clock and reset domain (`block:`, quick-uvm
  // 1.8.0) — left behind, quick-uvm refuses it ("names no composed block")
  const agents = doc.getIn(["agents"]);
  if (isSeq(agents)) {
    for (const a of agents.items) {
      if (isMap(a) && a.get("block") === oldName) {
        a.set("block", newName);
      }
    }
  }
  const conns = doc.getIn(["connections"]);
  if (isSeq(conns)) {
    for (const c of conns.items) {
      if (isMap(c)) {
        retargetPrefix(c, "from", oldName, newName);
        retargetPrefix(c, "to", oldName, newName);
        retargetPrefix(c, "src", oldName, newName);
        retargetPrefix(c, "dst", oldName, newName);
      }
    }
  }
  const sbs = doc.getIn(["analysis", "scoreboards"]);
  if (isSeq(sbs)) {
    for (const it of sbs.items) {
      if (isMap(it)) {
        retargetPrefix(it, "source", oldName, newName);
        retargetPrefix(it, "monitor", oldName, newName);
      }
    }
  }
  const blocks = opts.blocks ?? blocksRead;
  moveContainer(doc, text, oldName, newName, blocks);
  return namesGuarded(text, serialize(doc), { ...blocks, [newName]: blocks?.[oldName] }, { from: oldName, to: newName });
}

/** docs/07 line 3 (P1) — the agent fields the inspector edits. `active` is NOT here:
 *  it keeps its own op (`setAgentActive`), which the connection wiring also uses. */
export type AgentField =
  | "seq_item_style"
  | "mode"
  | "respond"
  | "request_valid"
  | "request_ready"
  | "reorder_by"
  | "reorder_policy"
  | "proactive"
  | "replicas"
  | "emit_when"
  | "clock"
  | "reset";

/** The value that means "the QuickUVM default" for each field: writing it deletes the
 *  key, so an untouched agent stays byte-identical to what `createAgent` emitted. */
const AGENT_DEFAULTS: Record<AgentField, string | number | boolean> = {
  seq_item_style: "manual",
  mode: "initiator",
  respond: "on_request",
  request_valid: "",
  request_ready: "",
  reorder_by: "",
  reorder_policy: "priority",
  proactive: false,
  replicas: 1,
  // A2 monitor publish qualifier: absent = publish every sampled cycle
  emit_when: "",
  clock: "",
  reset: "",
};

/**
 * Every agent field the host may write — DERIVED from `AGENT_DEFAULTS`, never listed
 * by hand.
 *
 * The host checks an incoming field name against this before applying it. That check
 * used to be a hand-written array in actions.ts, and it DRIFTED: `emit_when` was added
 * to `AgentField`, to the defaults and to the inspector, but not to the array — so the
 * edit was silently dropped and the control appeared to reset itself on the next
 * render (reported from a real run). `AGENT_DEFAULTS` is a `Record<AgentField, …>`, so
 * the compiler already forces it to cover every field; deriving the gate from it means
 * the gate cannot fall behind the type again.
 */
export const AGENT_FIELDS = Object.keys(AGENT_DEFAULTS) as AgentField[];

/**
 * Edits one field of an agent (identified by name); throws if the agent is missing
 * (`setScoreboardField` is the precedent). A default value DELETES the key, so the
 * YAML stays canonical.
 *
 * It also cascades the deletions that QuickUVM's own validators demand, so the
 * inspector cannot leave behind a key that the generator would then reject:
 *   - back to `mode: initiator` → drop every responder-only key (`respond`,
 *     `request_valid`, `request_ready`, `reorder_by`, `reorder_policy`, `proactive`,
 *     `idle`) — each of those is an explicit "only valid with `mode: responder`" error;
 *   - `respond` away from `pipelined` → drop `reorder_by`/`reorder_policy`
 *     ("only valid with `respond: pipelined`");
 *   - `respond` away from `on_request`/`pipelined` → drop `request_ready` (only those
 *     two shapes publish the request); away from `on_request` → drop `proactive`
 *     (a hybrid's liveness is the on_request request-FIFO drain).
 */
export function setAgentField(
  text: string,
  name: string,
  field: AgentField,
  value: string | number | boolean | undefined
): string {
  const doc = parse(text);
  const agents = doc.getIn(["agents"]);
  if (isSeq(agents)) {
    for (const item of agents.items) {
      if (!isMap(item) || item.get("name") !== name) {
        continue;
      }
      if (field === "mode" && value === "responder" && no(item.get("active")) && item.get("mode") !== "responder") {
        throw new Error(`agent "${name}": ${PASSIVE_RESPONDER} — make it active first`);
      }
      const isDefault =
        value === undefined || value === "" || value === AGENT_DEFAULTS[field];
      if (isDefault) {
        item.delete(field);
      } else {
        item.set(field, value);
      }
      const now = (f: string): unknown => item.get(f);
      if (field === "mode" && now("mode") !== "responder") {
        for (const k of [
          "respond",
          "request_valid",
          "request_ready",
          "reorder_by",
          "reorder_policy",
          "proactive",
          "idle",
        ]) {
          item.delete(k);
        }
      } else if (field === "respond") {
        const respond = now("respond") ?? "on_request";
        if (respond !== "pipelined") {
          item.delete("reorder_by");
          item.delete("reorder_policy");
        }
        if (respond !== "on_request" && respond !== "pipelined") {
          item.delete("request_ready");
        }
        if (respond !== "on_request") {
          item.delete("proactive");
        }
      }
      // `replicas` is one of the C predictor's walls
      return namesGuarded(text, lateGuarded(text, busAgentGuarded(
        text,
        packagedReplicasGuarded(text, cGuarded(text, compGuarded(text, textOrOriginal(text, doc))))
      )));
    }
  }
  throw new Error(`agent "${name}" does not exist in the configuration`);
}

/**
 * Puts a composition's own agent on the clock and reset of a composed block
 * (`block: <subenv>`, QuickUVM#145), or back on the top's (an empty `block`: the
 * key goes). The agent's `clock:` / `reset:` go with it: quick-uvm refuses them
 * next to `block:`, which says both.
 *
 * `blocks` are the blocks' configurations by subenv name, where the caller has them;
 * without them only what this file shows is asked (`agentBlockProblem`). A block the
 * agent names already is not refused — the file had it — and taking the key away is
 * never refused: it is the way out of each of those refusals. What the top's clock
 * then means for the agent (its unit, `rst_n` among its ports) is reported by
 * `checkConfig`, as for an agent that never had the key. A value under an anchor that
 * other keys take goes to the first of them (`handAnchorOver`).
 */
export function setAgentBlock(
  text: string,
  name: string,
  block: string,
  blocks?: Record<string, QuvmConfig | null | undefined> | null
): string {
  const doc = parse(text);
  const agents = doc.getIn(["agents"]);
  const at = isSeq(agents) ? agents.items.findIndex((i) => isMap(i) && i.get("name") === name) : -1;
  if (at < 0) {
    throw new Error(`agent "${name}" does not exist in the configuration`);
  }
  const item = (agents as YAMLSeq).items[at] as YAMLMap;
  const config = configOf(doc);
  const agent = (config.agents as QuvmAgent[] | undefined)?.[at];
  const had = agentBlock(agent);
  const drop = (key: string): void => {
    handAnchorOver(doc, item.get(key, true));
    item.delete(key);
  };
  if (!block) {
    if (!item.has("block")) {
      return text;
    }
    drop("block");
  } else {
    if (had !== block) {
      const problem = agentBlockProblem(config, agent, block, blocks);
      if (problem) {
        throw new Error(`agent "${name}" cannot run on block "${block}": ${agentBlockWhy(problem)}`);
      }
      const node = item.get("block", true) as unknown;
      const next = stringNode(block);
      if (isScalar(node) && !node.anchor) {
        node.value = block; // in place: its comment stays
        node.type = next.type;
      } else {
        handAnchorOver(doc, node); // (an anchored value is others' too)
        item.set("block", next);
      }
    }
    for (const key of agent?.from_vip === undefined ? (["clock", "reset"] as const) : []) {
      if (agent?.[key]) {
        drop(key);
      }
    }
  }
  return textOrOriginal(text, doc);
}

// ------------------------------------ the agent's sequence library (QuickUVM S2)

export interface SequenceSpec {
  name: string;
  kind: SequenceKind;
  /** the item count (>= 1; 100 is the default and is not written); not on `nested` */
  count?: number;
  /** `incrementing` only: the plain, randomizable input port it steps */
  field?: string;
  /** `nested` only: the sibling sequences to start, in order (repeats allowed) */
  steps?: string[];
}

export type SequenceField = "kind" | "count" | "field" | "steps";

/**
 * Why `name` cannot be a library sequence of this configuration, or null.
 *
 * A library sequence becomes `class <name>` in `<name>.svh`, in the package every
 * other generated class lives in, so a name another definition has is one file
 * for two classes: two agents with a sequence `smoke`, a sequence named like a
 * test, like another agent's default sequence, like a virtual sequence.
 * quick-uvm refuses them all since 1.6.0 (QuickUVM#129; before, only a
 * duplicate INSIDE the agent and the agent's own `<agent>_seq` — the rest
 * exited 0 with `smoke.svh` included twice or the test's file overwritten).
 * The namespace is checked here too, before the edit is written — letter case
 * apart, as quick-uvm compares the names of its files on every platform.
 * `except` = the sequence being renamed / re-validated, as `{agent, name}`.
 */
export function sequenceNameBlocker(text: string, name: string): string | null {
  if (!SV_IDENT_RE.test(name)) {
    return `"${name}" is not a SystemVerilog identifier`;
  }
  if (SV_KEYWORDS.has(name)) {
    return `"${name}" is a SystemVerilog keyword`;
  }
  const member = sequenceMemberBlocker(name);
  if (member) {
    return member;
  }
  let cfg: QuvmConfig;
  try {
    cfg = (asRead(parse(text)) as QuvmConfig | null) ?? {};
  } catch {
    return null; // an unreadable file: the edit itself will say so
  }
  const same = (other: unknown): boolean => typeof other === "string" && sameFileName(other, name);
  const agents = Array.isArray(cfg.agents) ? cfg.agents.filter((a) => a && typeof a === "object") : [];
  for (const a of agents) {
    const an = a.name ?? "";
    for (const s of sequencesOf(a)) {
      if (same(s.name)) {
        return `agent "${an}" already has a sequence "${s.name}" — every sequence is a class of its own, whatever agent runs it`;
      }
    }
    if (!an) {
      continue;
    }
    if (same(`${an}_seq`)) {
      return `"${name}" is the default sequence QuickUVM generates for agent "${an}"`;
    }
    if (agentGeneratedNames(an).some(same) || same(a.sequence_item) || same(a.interface)) {
      return `"${name}" is a class QuickUVM generates for agent "${an}"`;
    }
  }
  // the lists below come from a file being typed: anything may be in them
  const named = (v: unknown): string[] =>
    (Array.isArray(v) ? v : [])
      .map((e) => (e !== null && typeof e === "object" ? (e as { name?: unknown }).name : undefined))
      .filter((n): n is string => typeof n === "string");
  const testNames = Array.isArray(cfg.tests) ? named(cfg.tests) : ["test1"]; // absent = the default test1
  if (testNames.some(same)) {
    return `"${name}" is a test — the test and the sequence would be the same class`;
  }
  if (named(cfg.virtual_sequences).some(same)) {
    return `"${name}" is a virtual sequence`;
  }
  const scoreboards = named(cfg.analysis?.scoreboards);
  if (scoreboards.some(same)) {
    return `"${name}" is a scoreboard`;
  }
  const dut = cfg.dut?.name;
  const top = typeof (cfg as { top_name?: unknown }).top_name === "string"
    ? ((cfg as { top_name: string }).top_name)
    : "tb_top";
  if (same(top) || same("clkgen") || same("env_vseq_base")) {
    return `"${name}" is a name QuickUVM generates in every bench`;
  }
  const taken = registerModelNames(cfg);
  if (taken.some(same)) {
    return `"${name}" is a class of the register model's wiring (the generated register test, the adapter, the model's own classes)`;
  }
  if (dut) {
    const parts = ["scoreboard", "predictor", "comparator", "reference_model"];
    const generated = [
      "", "_env", "_env_cfg", "_base_test", "_base_vseq", "_vseq", "_virtual_sequencer",
      // the reader of the command line, and the fields every test has (`knobs:`)
      ...(knobView(cfg, blocksRead).fields.size ? ["_plusargs"] : []),
      ...(Array.isArray(cfg.knobs?.test) && cfg.knobs.test.length ? ["_test_cfg"] : []),
      "_tb_pkg", "_env_pkg", "_test_pkg", "_reg_test", "_probe_if", "_probe_monitor",
      ...parts.map((x) => `_${x}`),
      // with several scoreboards each one's files carry its name
      ...scoreboards.flatMap((sb) => parts.map((x) => `_${sb}_${x}`)),
    ].map((sfx) => `${dut}${sfx}`);
    if (generated.some(same)) {
      return `"${name}" is generated by QuickUVM for the DUT "${dut}"`;
    }
  }
  return null;
}

/** the class names a `register_model:` block brings into the bench: the
 *  generated register test (`reg_test` — its FILE is `<dut>_reg_test.svh`),
 *  the adapter, the per-kind CSR tests, and the package and block it names */
function registerModelNames(cfg: QuvmConfig): string[] {
  const rm = cfg.register_model as Record<string, unknown> | undefined | null;
  if (!rm || typeof rm !== "object") {
    return [];
  }
  const s = (v: unknown, dflt: string): string => (typeof v === "string" && v ? v : dflt);
  const out = [s(rm.adapter, "reg_adapter"), s(rm.package, ""), s(rm.block, ""), s(rm.frontdoor, "")];
  if (rm.reg_test !== false) {
    out.push("reg_test");
  }
  const dut = cfg.dut?.name;
  for (const kind of Array.isArray(rm.csr_tests) ? rm.csr_tests : []) {
    if (dut && typeof kind === "string") {
      out.push(`${dut}_csr_${kind}_test`);
    }
  }
  return out.filter(Boolean);
}

/** the agent whose library has a sequence `name`, or null */
/**
 * The agent whose library has a sequence of this name, or null. Compared
 * without letter case (`sameFileName`): every class is written to the file
 * named after it, and quick-uvm 1.6.0 refuses two names that are one file on
 * Windows and macOS, on every platform (QuickUVM#129). "Add test" accepted
 * `One_Bean` next to the sequence `one_bean`, and the generation was refused
 * (the checklist of Dec 2026, A1.13).
 */
function librarySequenceOwner(doc: Document, name: string): string | null {
  for (const a of agentsOf(doc) ?? []) {
    if (sequencesOf(a).some((s) => typeof s.name === "string" && sameFileName(s.name, name))) {
      return a.name ?? "?";
    }
  }
  return null;
}

/** the name in a list of `{name}` entries that is this one's file, letter case
 *  apart (`sameFileName`), or null */
function sameFileEntry(doc: Document, list: unknown, name: string): string | null {
  if (!isSeq(list)) {
    return null;
  }
  for (const entry of list.items) {
    const item = resolvedItem(doc, entry);
    const n = isMap(item) ? item.get("name") : undefined;
    if (typeof n === "string" && sameFileName(n, name)) {
      return n;
    }
  }
  return null;
}

/** throws the reason a sequence of this shape would be refused by QuickUVM */
function checkSequenceShape(agent: QuvmAgent, spec: SequenceSpec): void {
  const who = `sequence "${spec.name}"`;
  if (!(SEQUENCE_KINDS as readonly string[]).includes(spec.kind)) {
    throw new Error(`${who}: unknown kind "${spec.kind}"`);
  }
  if (spec.count !== undefined && (!Number.isInteger(spec.count) || spec.count < 1)) {
    throw new Error(`${who}: the item count must be an integer >= 1`);
  }
  if (spec.kind === "incrementing") {
    if (!spec.field) {
      throw new Error(`${who}: an incrementing sequence needs the field it steps`);
    }
    if (!incrementableFields(agent).includes(spec.field)) {
      throw new Error(
        `${who}: "${spec.field}" cannot be stepped — an incrementing sequence needs a plain, randomizable input port with no enum and no constraint`
      );
    }
  } else if (spec.field) {
    throw new Error(`${who}: a field applies to an incrementing sequence only`);
  }
  if (spec.kind === "nested") {
    const steps = spec.steps ?? [];
    if (steps.length === 0) {
      throw new Error(`${who}: a nested sequence needs at least one step`);
    }
    const allowed = nestableSteps(agent, spec.name);
    for (const st of steps) {
      if (st === spec.name) {
        throw new Error(`${who}: a nested sequence cannot list itself as a step`);
      }
      if (!allowed.includes(st)) {
        throw new Error(
          `${who}: step "${st}" is not a plain sequence of this agent (a step is a declared, non-nested sequence)`
        );
      }
    }
    if (spec.count !== undefined) {
      throw new Error(`${who}: a nested sequence has no item count — set it on its steps`);
    }
  } else if (spec.steps && spec.steps.length) {
    throw new Error(`${who}: steps apply to a nested sequence only`);
  }
}

/** the entry as it is written: `- { name: s, kind: nested, steps: [ a, b ] }`,
 *  the defaults (`kind: random`, `count: 100`) left out */
function sequenceNode(doc: Document, spec: SequenceSpec): YAMLMap {
  const node = doc.createNode({
    name: spec.name,
    ...(spec.kind !== SEQUENCE_DEFAULT_KIND ? { kind: spec.kind } : {}),
    ...(spec.count !== undefined && spec.count !== SEQUENCE_DEFAULT_COUNT
      ? { count: spec.count }
      : {}),
    ...(spec.kind === "incrementing" ? { field: spec.field } : {}),
    ...(spec.kind === "nested" ? { steps: spec.steps } : {}),
  }) as YAMLMap;
  node.flow = true;
  return node;
}

/** the agent's mapping and its plain value, or throw */
function agentNode(doc: Document, agent: string): { map: YAMLMap; js: QuvmAgent } {
  const agents = doc.getIn(["agents"]);
  const js = (agentsOf(doc) ?? []).find((a) => a.name === agent);
  if (isSeq(agents) && js) {
    for (const item of agents.items) {
      if (isMap(item) && item.get("name") === agent) {
        return { map: item, js };
      }
    }
  }
  throw new Error(`agent "${agent}" does not exist in the configuration`);
}

/**
 * Adds a sequence to an agent's library (`agents[].sequences`). Each entry
 * generates `<name>.svh`; a test runs one through `tests[].sequence`
 * (`setTestSequence`), a virtual sequence through a step. Throws on a name the
 * generated namespace already holds (`sequenceNameBlocker`), on a shape QuickUVM
 * refuses (`checkSequenceShape`) and on a VIP reference (its entry carries
 * `name` + `from_vip` only).
 */
export function addAgentSequence(text: string, agent: string, spec: SequenceSpec): string {
  const doc = parse(text);
  const { map, js } = agentNode(doc, agent);
  if (js.from_vip !== undefined) {
    throw new Error(
      `agent "${agent}" is a VIP reference (from_vip): its sequences are the VIP's — add them in the VIP's configuration`
    );
  }
  const blocker = sequenceNameBlocker(text, spec.name);
  if (blocker) {
    throw new Error(blocker);
  }
  checkSequenceShape(js, spec);
  const node = sequenceNode(doc, spec);
  const existing = map.get("sequences", true);
  if (isAlias(existing)) {
    throw new Error(
      `the sequences of agent "${agent}" are an alias (a library shared in the YAML) — edit the shared list in the text`
    );
  }
  if (isSeq(existing)) {
    existing.add(node);
  } else {
    const seq = doc.createNode([]) as YAMLSeq;
    seq.add(node);
    map.set("sequences", seq);
  }
  return namesGuarded(text, serialize(doc));
}

/** what removing a library sequence takes with it (the confirmation's detail) */
export interface SequenceCascade {
  /** nested siblings that lose a step and keep others */
  nestedEdited: string[];
  /** nested siblings left without a step: removed too */
  nestedRemoved: string[];
  /** tests whose `sequence:` selected a removed sequence: back to the default */
  tests: string[];
  /** virtual sequences that lose a step and keep others */
  vseqsEdited: string[];
  /** virtual sequences left without a step: removed too */
  vseqsRemoved: string[];
  /** tests whose `vseq:` named a removed virtual sequence: back to the default */
  vseqTests: string[];
}

function removeSequenceIn(doc: Document, agent: string, name: string): SequenceCascade | null {
  const cascade: SequenceCascade = {
    nestedEdited: [], nestedRemoved: [], tests: [], vseqsEdited: [], vseqsRemoved: [], vseqTests: [],
  };
  let map: YAMLMap;
  try {
    map = agentNode(doc, agent).map;
  } catch {
    return null;
  }
  const seqs = map.get("sequences", true);
  if (!isSeq(seqs)) {
    return null;
  }
  const idx = seqs.items.findIndex((s) => isMap(s) && s.get("name") === name);
  if (idx < 0) {
    return null;
  }
  seqs.delete(idx);
  // every sequence that goes: the one asked for, then the nested ones it empties
  const gone = new Set<string>([name]);
  for (let i = seqs.items.length - 1; i >= 0; i--) {
    const s = seqs.items[i];
    if (!isMap(s)) {
      continue;
    }
    const steps = s.get("steps", true);
    if (!isSeq(steps)) {
      continue;
    }
    const before = steps.items.length;
    for (let j = steps.items.length - 1; j >= 0; j--) {
      const v = steps.items[j];
      if ((isScalar(v) ? v.value : v) === name) {
        steps.delete(j);
      }
    }
    if (steps.items.length === before) {
      continue;
    }
    const sname = String(s.get("name") ?? "");
    if (steps.items.length === 0) {
      seqs.delete(i); // a nested sequence without a step is refused by QuickUVM
      gone.add(sname);
      cascade.nestedRemoved.unshift(sname);
    } else {
      cascade.nestedEdited.unshift(sname);
    }
  }
  if (seqs.items.length === 0) {
    map.delete("sequences"); // absent == empty, byte-identical generation
  }
  // virtual sequences: the steps that start a removed sequence on this agent
  const removedVseqs = new Set<string>();
  const vseqs = doc.getIn(["virtual_sequences"]);
  if (isSeq(vseqs)) {
    for (let i = vseqs.items.length - 1; i >= 0; i--) {
      const vs = vseqs.items[i];
      const body = isMap(vs) ? vs.get("body", true) : undefined;
      if (!isMap(vs) || !isSeq(body)) {
        continue;
      }
      const before = body.items.length;
      for (let j = body.items.length - 1; j >= 0; j--) {
        const st = body.items[j];
        if (isMap(st) && st.get("agent") === agent && gone.has(String(st.get("sequence")))) {
          body.delete(j);
        }
      }
      if (body.items.length === before) {
        continue;
      }
      const vname = String(vs.get("name") ?? "");
      if (body.items.length === 0) {
        vseqs.delete(i);
        removedVseqs.add(vname);
        cascade.vseqsRemoved.unshift(vname);
      } else {
        cascade.vseqsEdited.unshift(vname);
      }
    }
    if (removedVseqs.size) {
      pruneEmptySeq(doc, ["virtual_sequences"]); // a hand-written `[]` stays
    }
  }
  // tests: a selector of a removed sequence, a `vseq:` of a removed virtual sequence
  const tests = doc.getIn(["tests"]);
  if (isSeq(tests)) {
    for (const t of tests.items) {
      if (!isMap(t)) {
        continue;
      }
      const tname = String(t.get("name") ?? "");
      const sel = t.get("sequence", true);
      if (isMap(sel) && sel.get("agent") === agent && gone.has(String(sel.get("name")))) {
        t.delete("sequence");
        cascade.tests.push(tname);
      }
      if (removedVseqs.has(String(t.get("vseq")))) {
        t.delete("vseq");
        cascade.vseqTests.push(tname);
      }
    }
  }
  return cascade;
}

/** what `removeAgentSequence` would take with the sequence; null = no such sequence */
export function sequenceCascade(text: string, agent: string, name: string): SequenceCascade | null {
  return removeSequenceIn(parse(text), agent, name);
}

/**
 * Removes a library sequence and what cannot stay without it: the steps of
 * nested siblings that start it (a nested sequence left without a step goes
 * too), the virtual-sequence steps that start it on this agent (an emptied
 * virtual sequence goes too) and the test selectors that named any of them —
 * such a test runs the agent's default sequence again. Each is a QuickUVM wall
 * at generate. A missing sequence returns the ORIGINAL text.
 */
export function removeAgentSequence(text: string, agent: string, name: string): string {
  const doc = parse(text);
  return removeSequenceIn(doc, agent, name) === null ? text : serialize(doc);
}

/**
 * Edits one field of a library sequence. The cascades are QuickUVM's own
 * couplings: `field` exists only on `incrementing`, `steps` only on `nested`, a
 * nested sequence has no `count` (a test's `count` override of it goes too),
 * and a sequence other nested sequences start cannot become nested itself.
 * `extra` carries what the new kind requires (`field` for incrementing, `steps`
 * for nested). A value that changes nothing returns the ORIGINAL text.
 */
export function setAgentSequenceField(
  text: string,
  agent: string,
  name: string,
  field: SequenceField,
  value: string | number | string[] | undefined,
  extra: { field?: string; steps?: string[] } = {}
): string {
  const doc = parse(text);
  const { map, js } = agentNode(doc, agent);
  const seqs = map.get("sequences", true);
  const node = isSeq(seqs)
    ? seqs.items.find((s): s is YAMLMap => isMap(s) && s.get("name") === name)
    : undefined;
  const cur = sequencesOf(js).find((s) => s.name === name);
  if (isAlias(seqs)) {
    throw new Error(
      `the sequences of agent "${agent}" are an alias (a library shared in the YAML) — edit the shared list in the text`
    );
  }
  if (!node || !cur) {
    throw new Error(`sequence "${name}" does not exist on agent "${agent}"`);
  }
  const curKind = (cur.kind ?? SEQUENCE_DEFAULT_KIND) as SequenceKind;
  const next: SequenceSpec = {
    name,
    kind: curKind,
    count: curKind === "nested" ? undefined : cur.count,
    field: curKind === "incrementing" ? cur.field : undefined,
    steps: curKind === "nested" && Array.isArray(cur.steps) ? cur.steps.map(String) : undefined,
  };
  switch (field) {
    case "kind": {
      const kind = (value === undefined || value === "" ? SEQUENCE_DEFAULT_KIND : value) as SequenceKind;
      next.kind = kind;
      next.field = kind === "incrementing" ? (extra.field ?? next.field) : undefined;
      next.steps = kind === "nested" ? (extra.steps ?? next.steps) : undefined;
      if (kind === "nested") {
        next.count = undefined;
        const users = sequencesOf(js)
          .filter((s) => s.name !== name && Array.isArray(s.steps) && s.steps.includes(name))
          .map((s) => s.name);
        if (users.length) {
          throw new Error(
            `sequence "${name}" is a step of ${users.join(", ")} — a step cannot be a nested sequence itself`
          );
        }
      }
      break;
    }
    case "count":
      if (curKind === "nested" && (value === undefined || value === "") && node.has("count")) {
        node.delete("count"); // one written by hand, which quick-uvm refuses
        return namesGuarded(text, serialize(doc));
      }
      if (curKind === "nested") {
        throw new Error(`sequence "${name}" is nested: it has no item count — set it on its steps`);
      }
      next.count = value === undefined || value === "" ? undefined : Number(value);
      break;
    case "field":
      next.field = value === undefined || value === "" ? undefined : String(value);
      break;
    case "steps":
      next.steps = Array.isArray(value) ? value : [];
      break;
  }
  checkSequenceShape(js, next);
  const fresh = sequenceNode(doc, next);
  const authored = ["kind", "count", "field", "steps"] as const;
  // judged on EFFECTIVE values: an entry that spells a default (`kind: random`,
  // `count: 100`) and one that leaves it out are the same sequence
  const effective = (m: Record<string, unknown>): string =>
    JSON.stringify([
      m.kind ?? SEQUENCE_DEFAULT_KIND,
      (m.kind ?? SEQUENCE_DEFAULT_KIND) === "nested" ? null : (m.count ?? SEQUENCE_DEFAULT_COUNT),
      m.field ?? null,
      m.steps ?? null,
    ]);
  if (
    effective(fresh.toJS(doc) as Record<string, unknown>) ===
    effective(node.toJS(doc) as Record<string, unknown>)
  ) {
    return text; // nothing to change: no phantom edit
  }
  // in place, key by key: a comment on the entry and the keys this editor does
  // not author stay where they are
  for (const key of authored) {
    const v = fresh.get(key, true);
    if (v === undefined) {
      node.delete(key);
    } else {
      node.set(key, v);
    }
  }
  if (next.kind === "nested") {
    // a test's `count` override of a sequence that is nested now is refused
    const tests = doc.getIn(["tests"]);
    if (isSeq(tests)) {
      for (const t of tests.items) {
        const sel = isMap(t) ? t.get("sequence", true) : undefined;
        if (isMap(sel) && sel.get("agent") === agent && sel.get("name") === name) {
          sel.delete("count");
        }
      }
    }
  }
  return namesGuarded(text, serialize(doc));
}

/** a test's selection of ONE library sequence (QuickUVM's `tests[].sequence`) */
export interface TestSequenceSel {
  agent: string;
  name: string;
  /** overrides the sequence's item count for this test (>= 1; not on `nested`) */
  count?: number;
}

/**
 * Sets (or, with `undefined`, removes) the library sequence a test runs instead
 * of the agent's default. `sequence` and `vseq` are exclusive in QuickUVM, so
 * selecting a sequence drops the test's `vseq`. Throws when the selector would
 * be refused at generate (`testSequenceBlocker`, an undeclared sequence, a
 * `count` on a nested one). A selection that changes nothing returns the
 * ORIGINAL text.
 */
export function setTestSequence(
  text: string,
  test: string,
  sel: TestSequenceSel | undefined,
  /** `composedChild`: a parent bench composes this block, whose default sequence
   *  sends the count of the block's first test that starts one (or its first
   *  test's): it is read there, so it is neither dropped nor refused */
  opts: { composedChild?: boolean } = {}
): string {
  const doc = parse(text);
  const tests = doc.getIn(["tests"]);
  const node = isSeq(tests)
    ? tests.items.find((t): t is YAMLMap => isMap(t) && t.get("name") === test)
    : undefined;
  if (!node) {
    throw new Error(`test "${test}" does not exist in the configuration`);
  }
  if (sel === undefined) {
    if (node.get("sequence", true) === undefined) {
      return text;
    }
    node.delete("sequence");
    return namesGuarded(text, serialize(doc));
  }
  const agent = (agentsOf(doc) ?? []).find((a) => a.name === sel.agent);
  const why = testSequenceBlocker(agent);
  if (why) {
    throw new Error(`test "${test}" cannot run a sequence of agent "${sel.agent}": ${why}`);
  }
  const seq = sequencesOf(agent).find((s) => s.name === sel.name);
  if (!seq && agent?.from_vip === undefined) {
    throw new Error(`"${sel.name}" is not a sequence of agent "${sel.agent}"`);
  }
  if (sel.count !== undefined) {
    if (!Number.isInteger(sel.count) || sel.count < 1) {
      throw new Error(`test "${test}": the item count must be an integer >= 1`);
    }
    if (seq && (seq.kind ?? SEQUENCE_DEFAULT_KIND) === "nested") {
      throw new Error(
        `sequence "${sel.name}" is nested: it has no item count to override — set it on its steps`
      );
    }
  }
  const want = { agent: sel.agent, name: sel.name, ...(sel.count !== undefined ? { count: sel.count } : {}) };
  const have = node.get("sequence", true);
  if (isMap(have)) {
    const cur = have.toJS(doc) as Record<string, unknown>;
    const same =
      cur.agent === want.agent && cur.name === want.name && (cur.count ?? undefined) === sel.count;
    if (same && node.get("vseq", true) === undefined) {
      return text; // whatever the order of its keys
    }
    // in place, key by key: the entry's own style and comments stay
    have.set("agent", want.agent);
    have.set("name", want.name);
    if (sel.count !== undefined) {
      have.set("count", sel.count);
    } else {
      have.delete("count");
    }
  } else {
    const fresh = doc.createNode(want) as YAMLMap;
    fresh.flow = true;
    node.set("sequence", fresh);
  }
  node.delete("vseq"); // QuickUVM: "set either 'sequence' or 'vseq', not both"
  if (!opts.composedChild) {
    dropUnreadItems(doc, node);
  }
  // on a composition, taking a test's choice away may leave it nothing to start
  return namesGuarded(text, compGuarded(text, serialize(doc)));
}

// -------------------------------------- bench-level config (docs/07 line 3, P2)

export interface RegisterModelSpec {
  /** the external RAL package name (user-provided input, not generated) */
  package: string;
  /** the `uvm_reg_block` class inside that package */
  block: string;
  /** the agent whose driver the adapter talks through — must be an INITIATOR */
  bus_agent: string;
}

/** docs/07 P2 — the `register_model:` fields the settings panel edits. `package`,
 *  `block` and `bus_agent` are required by QuickUVM, so they are set at creation. */
export type RegisterModelField =
  | "package"
  | "block"
  | "map"
  | "bus_agent"
  | "adapter"
  | "use_predictor"
  | "reg_test"
  | "csr_tests"
  | "coverage"
  | "backdoor_root"
  | "reg_test_door"
  | "frontdoor";

const REGISTER_MODEL_DEFAULTS: Record<RegisterModelField, unknown> = {
  package: "",
  block: "",
  map: "default_map",
  bus_agent: "",
  adapter: "reg_adapter",
  use_predictor: true,
  reg_test: true,
  csr_tests: [],
  coverage: false,
  backdoor_root: "",
  reg_test_door: "frontdoor",
  frontdoor: "",
};

/** The three fields QuickUVM requires: emptying one would make the block invalid. */
const REGISTER_MODEL_REQUIRED: readonly RegisterModelField[] = [
  "package",
  "block",
  "bus_agent",
];

/**
 * Creates the `register_model:` block (RAL mode). Its PRESENCE is what switches
 * the mode — it adds `reg_adapter.svh` + `<dut>_reg_test.svh` and the env/test
 * wiring — so creation and deletion are separate ops from field editing.
 * Throws if one already exists (the caller edits it instead).
 */
export function addRegisterModel(text: string, spec: RegisterModelSpec): string {
  const doc = parse(text);
  if (doc.getIn(["register_model"]) !== undefined) {
    throw new Error("the configuration already has a `register_model`");
  }
  doc.setIn(["register_model"], doc.createNode({
    package: spec.package,
    block: spec.block,
    bus_agent: spec.bus_agent,
  }));
  return namesGuarded(text, busAgentGuarded(text, compGuarded(text, serialize(doc))));
}

/** Deletes the whole `register_model:` block (leaves RAL mode). Idempotent. */
export function removeRegisterModel(text: string): string {
  const doc = parse(text);
  if (doc.getIn(["register_model"]) === undefined) {
    return text; // byte-identical no-op
  }
  doc.deleteIn(["register_model"]);
  return serialize(doc);
}

/**
 * Edits one field of `register_model:`; a default value deletes the key. Throws if
 * there is no block, or if a REQUIRED field (package/block/bus_agent) is emptied —
 * QuickUVM refuses such a block, so we refuse rather than corrupt it
 * (`setScoreboardField`'s treatment of `source` is the precedent).
 */
export function setRegisterModelField(
  text: string,
  field: RegisterModelField,
  value: string | boolean | string[] | undefined
): string {
  const empty =
    value === undefined ||
    value === "" ||
    (Array.isArray(value) && value.length === 0);
  if (REGISTER_MODEL_REQUIRED.includes(field) && empty) {
    throw new Error(`register_model's field "${field}" is required`);
  }
  const doc = parse(text);
  const rm = doc.getIn(["register_model"]);
  if (!isMap(rm)) {
    throw new Error("the configuration has no `register_model`");
  }
  const def = REGISTER_MODEL_DEFAULTS[field];
  const isDefault =
    empty ||
    value === def ||
    (Array.isArray(value) && Array.isArray(def) && def.length === 0 && value.length === 0);
  if (isDefault) {
    rm.delete(field);
  } else if (Array.isArray(value)) {
    const node = doc.createNode(value) as YAMLSeq;
    node.flow = true; // `csr_tests: [hw_reset, rw]`
    rm.set(field, node);
  } else {
    rm.set(field, value);
  }
  return namesGuarded(text, busAgentGuarded(text, serialize(doc)));
}

export type RegressField = "simulator" | "filelist" | "seeds" | "coverage";

const REGRESS_DEFAULTS: Record<RegressField, string | number | boolean> = {
  simulator: "xcelium",
  filelist: "../sim/xrun.f",
  seeds: 1,
  coverage: true,
};

/** Creates the `regress:` block (its presence generates the `Makefile`). Idempotent:
 *  an existing block is left untouched, byte-identical. */
export function addRegress(text: string): string {
  const doc = parse(text);
  if (doc.getIn(["regress"]) !== undefined) {
    return text;
  }
  // written empty: every field has a default, so the block carries no noise
  doc.setIn(["regress"], doc.createNode({}));
  return compGuarded(text, serialize(doc));
}

/**
 * Deletes the `regress:` block AND every `tests[].seeds` it made legal. QuickUVM
 * rejects a config whose tests set `seeds` with no `regress:` block ("seeds is the
 * per-test seed count in the regression matrix and renders nothing without one"),
 * so leaving them behind would produce a config that no longer generates — the
 * same cascade rule as the agent's responder keys. Idempotent.
 */
export function removeRegress(text: string): string {
  const doc = parse(text);
  if (doc.getIn(["regress"]) === undefined) {
    return text; // byte-identical no-op
  }
  doc.deleteIn(["regress"]);
  const tests = doc.getIn(["tests"]);
  if (isSeq(tests)) {
    for (const t of tests.items) {
      if (isMap(t)) {
        t.delete("seeds");
      }
    }
  }
  return serialize(doc);
}

/** Edits one field of `regress:`; a default value deletes the key. */
export function setRegressField(
  text: string,
  field: RegressField,
  value: string | number | boolean | undefined
): string {
  if (field === "simulator" && value !== undefined && value !== "" && value !== REGRESS_DEFAULTS.simulator) {
    throw new Error(`the regression runs with ${String(REGRESS_DEFAULTS.simulator)} only — quick-uvm knows no other simulator there`);
  }
  const doc = parse(text);
  const rg = doc.getIn(["regress"]);
  if (!isMap(rg)) {
    throw new Error("the configuration has no `regress`");
  }
  if (value === undefined || value === "" || value === REGRESS_DEFAULTS[field]) {
    rg.delete(field);
  } else {
    rg.set(field, value);
  }
  return serialize(doc);
}

/** docs/07 P2 — bench identity + project metadata (plain top-level scalars). */
export type BenchField =
  | "layout"
  | "kind"
  | "top_name"
  | "auto_vseq_mode"
  | "auto_virtual_sequences";

const BENCH_DEFAULTS: Record<BenchField, string | boolean> = {
  layout: "flat",
  kind: "bench",
  top_name: "tb_top",
  auto_vseq_mode: "parallel",
  auto_virtual_sequences: true,
};

/** Sets a top-level bench field; a default value deletes the key. */
export function setBenchField(
  text: string,
  field: BenchField,
  value: string | boolean | undefined
): string {
  const doc = parse(text);
  const toDefault = value === undefined || value === "" || value === BENCH_DEFAULTS[field];
  if (field === "layout" && toDefault && doc.getIn(["layout"]) === "packaged" && subenvCount(doc) > 0) {
    // the generator's own words; the panel disables the choice (`layoutBlockers`)
    throw new Error(
      "a composition (subenvs) needs `layout: packaged`: each block is an env package the top composes"
    );
  }
  const onVip = toDefault ? null : vipFieldBlocker(configOf(doc), field, value);
  if (onVip) {
    throw new Error(`\`${field}\` is ${onVip}`);
  }
  if (field === "top_name" && !toDefault) {
    const why = !isSvName(String(value))
      ? `"${String(value)}" cannot name the testbench top: not a SystemVerilog identifier, or a reserved word`
      : topNameTaken(configOf(doc), String(value));
    if (why) {
      throw new Error(why);
    }
  }
  if (toDefault) {
    doc.deleteIn([field]);
  } else {
    doc.setIn([field], value);
  }
  if (field === "kind") {
    // who drives the reset depends on the kind (see `resetNeedsExternal`): a
    // bench / vip with a reset port nobody declares carries `external: true`; a
    // selftest does not (quick-uvm 1.1.0 hung it — its top never connected the
    // reset its drivers waited on; quick-uvm since 1.4.0 generates the same bench
    // with the flag or without, so it is only dropped, never refused). Only the
    // single mapping is touched.
    const resetNode = doc.getIn(["reset"], true);
    if (resetNode === undefined || isMap(resetNode)) {
      if (resetNeedsExternal(doc)) {
        doc.setIn(["reset", "external"], true);
      } else if (
        isMap(resetNode) &&
        resetNode.get("external") === true &&
        (externalBlocker(doc) || doc.getIn(["kind"]) === "selftest")
      ) {
        resetNode.delete("external");
        if (resetNode.items.length === 0) {
          doc.deleteIn(["reset"]);
        }
      }
    }
  }
  return namesGuarded(text, coverageGuarded(text, packagedReplicasGuarded(text, compGuarded(text, textOrOriginal(text, doc)))));
}

export type ProjectField = "name" | "author" | "year" | "uvm_version" | "version";

/** Sets a `project:` metadata field. `name` is required by QuickUVM, so emptying it
 *  is refused; the others delete on empty. */
export function setProjectField(
  text: string,
  field: ProjectField,
  value: string | number | undefined
): string {
  if (field === "name" && (value === undefined || value === "")) {
    throw new Error("`project.name` is required");
  }
  const doc = parse(text);
  if (value === undefined || value === "") {
    doc.deleteIn(["project", field]);
  } else {
    unquoteEmpty(doc.getIn(["project", field], true), value);
    doc.setIn(["project", field], value);
  }
  return serialize(doc);
}

/** `sequence` (the library sequence a test runs) has its own op, `setTestSequence` */
export type TestField = "num_items" | "seeds" | "vseq";

const TEST_DEFAULTS: Record<TestField, string | number> = {
  num_items: 100,
  seeds: 0, // no default: any value is explicit (0 is not legal, so it never matches)
  vseq: "",
};

/** Adds a test. Throws if the name is taken — QuickUVM refuses duplicate test names
 *  (and a declared test colliding with a generated one). */
export function addTest(text: string, name: string, opts: { blocks?: Blocks | null } = {}): string {
  const doc = parse(text);
  if (registerModelNames((doc.toJS() as QuvmConfig | null) ?? {}).some((n) => sameFileName(n, name))) {
    // e.g. `reg_test`: the generated register test is a class of that name
    throw new Error(`"${name}" is a class the register model brings into the bench — choose another test name`);
  }
  if (librarySequenceOwner(doc, name) !== null) {
    throw new Error(
      `"${name}" is a sequence of agent "${librarySequenceOwner(doc, name)}" — a test and a sequence are both classes of that name`
    );
  }
  const run = regressRuns(configOf(doc)).find((r) => sameFileName(String(r.name ?? ""), name));
  if (run) {
    throw new Error(
      `"${run.name}" is a run of the regression (\`regress.runs\`) — a run and a test each have a results folder of their name, so quick-uvm refuses the two`
    );
  }
  const existing = ownList(doc, ["tests"]);
  const twin = sameFileEntry(doc, existing, name);
  if (twin === name) {
    throw new Error(`test "${name}" already exists in the configuration`);
  }
  if (twin !== null) {
    throw new Error(
      `test "${twin}" already exists — "${name}" differs from it only by letter case, and the two are one file on Windows and macOS`
    );
  }
  const node = doc.createNode({ name }) as YAMLMap;
  node.flow = true; // one line: `- { name: smoke_test }`
  const seq = isSeq(existing) ? existing : (doc.createNode([]) as YAMLSeq);
  seq.add(node);
  if (!isSeq(existing)) {
    doc.setIn(["tests"], seq);
  }
  // on a composition a test named like a declared virtual sequence is that
  // name taken twice, and a new test may be one with nothing to start
  // (quick-uvm >= 1.4.0, `compositionViolations`)
  return namesGuarded(text, compGuarded(text, serialize(doc)), opts.blocks);
}

/**
 * Removes a test. Removing the LAST one deletes the whole `tests:` key rather than
 * leaving `tests: []`: absence falls back to the runnable default `test1`, while an
 * empty list is accepted and yields ZERO tests — a bench that generates only
 * `<dut>_base_test.svh` and has nothing to run (verified against the generator).
 * The caller surfaces which of the two happened. Idempotent.
 */
export function removeTest(text: string, name: string): string {
  const doc = parse(text);
  const { list: seq, shared } = listAt(doc, ["tests"]);
  if (!seq) {
    return text;
  }
  const idx = seq.items.findIndex((i) => isMap(i) && i.get("name") === name);
  if (idx < 0) {
    return text; // byte-identical no-op
  }
  if (shared) {
    throw new Error(listShared(["tests"]));
  }
  seq.delete(idx);
  if (seq.items.length === 0) {
    doc.deleteIn(["tests"]); // NOT `tests: []` — that would be a bench with no test
  }
  // the regression's own runs of that test (`regress.runs`): quick-uvm refuses a
  // run of a test that is not there
  const runs = listAt(doc, ["regress", "runs"]);
  if (runs.list) {
    const of = (r: unknown): boolean => {
      const run = resolvedItem(doc, r);
      return isMap(run) && run.get("test") === name;
    };
    if (runs.list.items.some(of)) {
      if (runs.shared) {
        throw new Error(listShared(["regress", "runs"]));
      }
      runs.list.items = runs.list.items.filter((r) => !of(r));
      if (runs.list.items.length === 0) {
        doc.deleteIn(["regress", "runs"]);
      }
    }
  }
  return serialize(doc);
}

/** the test's `num_items` goes when the test starts no default sequence any more
 *  (`itemsUnread`): it is their count, and quick-uvm 1.9.0 refuses it there */
function dropUnreadItems(doc: Document, test: YAMLMap): void {
  if (test.has("num_items") && itemsUnread(configOf(doc), test.toJS(doc))) {
    test.delete("num_items");
  }
}

/**
 * Edits one field of a test; a default value deletes the key. `seeds` is only legal
 * with a `regress:` block (QuickUVM rejects it otherwise), so setting it without one
 * is refused here rather than written and rejected at generate time.
 */
export function setTestField(
  text: string,
  name: string,
  field: TestField,
  value: string | number | undefined,
  /** `composedChild`: a parent bench composes this block, whose default sequence
   *  sends the count of the block's first test that starts one (or its first
   *  test's): it is read there, so it is neither dropped nor refused */
  opts: { composedChild?: boolean } = {}
): string {
  const doc = parse(text);
  if (field === "seeds" && value !== undefined && value !== "") {
    if (doc.getIn(["regress"]) === undefined) {
      throw new Error(
        "`seeds` needs a `regress:` block — it is the number of seeds per test in the regression matrix"
      );
    }
  }
  const seq = doc.getIn(["tests"]);
  if (isSeq(seq)) {
    for (const item of seq.items) {
      if (isMap(item) && item.get("name") === name) {
        if (value === undefined || value === "" || value === TEST_DEFAULTS[field]) {
          item.delete(field);
        } else {
          const unread = field === "num_items" && !opts.composedChild ? itemsUnread(configOf(doc), item.toJS(doc)) : null;
          if (unread) {
            throw new Error(
              `test "${name}" starts no default sequence (it has \`${unread}\`), so quick-uvm refuses \`num_items\` there — ${
                unread === "sequence" ? "set the count on that sequence (of a nested one, on its steps)" : "set the count on the sequences it starts"
              }`
            );
          }
          item.set(field, value);
          if (field === "vseq") {
            // QuickUVM: "set either 'sequence' (single-agent) or 'vseq', not both"
            item.delete("sequence");
            if (!opts.composedChild) {
              dropUnreadItems(doc, item);
            }
          }
        }
        // on a composition, taking a test's choice away may leave it nothing to
        // start; next to `replicas` no virtual sequence is started
        return namesGuarded(text, packagedReplicasGuarded(text, compGuarded(text, textOrOriginal(text, doc))));
      }
    }
  }
  throw new Error(`test "${name}" does not exist in the configuration`);
}

// ------------------------------------- composition & VIP (docs/07 line 3, P5)

/**
 * Adds an agent CONSUMED BY REFERENCE from a separately generated VIP (F2'):
 * `{name, from_vip: <path to the .qvip manifest>}`. QuickUVM resolves the manifest
 * relative to the consuming config, reconstructs the agent, and chains the VIP's
 * package filelist with `-F` instead of regenerating its source.
 *
 * A reference entry carries ONLY those two keys — the agent's configuration comes
 * from the manifest, so anything else is rejected. Consuming one also requires
 * `layout: packaged`, which this sets. Throws on a duplicate agent name, and where a
 * configuration field of the VIP meets something of this bench (`opts.blocks`, with the
 * agent's configuration under `vipKey(name)`).
 */
export function addVipAgent(text: string, name: string, manifest: string, opts: { blocks?: Blocks | null } = {}): string {
  const doc = parse(text);
  // Consuming by reference needs the packaged layout — the referenced VIP IS an
  // external package, and flat folds everything into one tb_pkg with nothing to
  // chain. `createSubenvs` sets it the same way rather than failing at generate.
  if (doc.getIn(["layout"]) !== "packaged") {
    doc.setIn(["layout"], "packaged");
  }
  const existing = doc.getIn(["agents"]);
  if (isSeq(existing)) {
    for (const item of existing.items) {
      if (isMap(item) && item.get("name") === name) {
        throw new Error(`agent "${name}" already exists in the configuration`);
      }
    }
  }
  const node = doc.createNode({ name, from_vip: manifest }) as YAMLMap;
  node.flow = true; // one line: `- { name: io, from_vip: ../vip/io.qvip }`
  const seq = isSeq(existing) ? existing : (doc.createNode([]) as YAMLSeq);
  seq.add(node);
  if (!isSeq(existing)) {
    doc.setIn(["agents"], seq);
  }
  // a composition generates a boundary agent again instead of referencing it;
  // the packaged layout it sets carries no replicated agent
  return namesGuarded(text, packagedReplicasGuarded(text, compGuarded(text, serialize(doc))), opts.blocks);
}

/**
 * Sets a subenv's `namespace` (H1 per-instance class prefixing).
 *
 * The default (the key ABSENT) is auto: QuickUVM prefixes an instance's classes only
 * when the same `config` path is composed twice or more, so a block used once stays
 * byte-identical. `true` forces the subenv name as prefix, a string forces a custom
 * one, and `false` disables it — after which a genuine collision fails closed. Passing
 * `undefined` restores the auto default by deleting the key.
 */
export function setSubenvNamespace(
  text: string,
  subenv: string,
  value: boolean | string | undefined
): string {
  const doc = parse(text);
  const seq = doc.getIn(["subenvs"]);
  if (isSeq(seq)) {
    for (const item of seq.items) {
      if (isMap(item) && item.get("name") === subenv) {
        if (value === undefined || value === "") {
          item.delete("namespace");
        } else {
          item.set("namespace", value);
        }
        // (the prefix is before the names of the block's classes: a field may meet one)
        return namesGuarded(text, serialize(doc));
      }
    }
  }
  throw new Error(`subenv "${subenv}" does not exist in the configuration`);
}

// ------------------------------------- declared configuration fields (`knobs:`)
//
// The rules are src/knobs.ts's. A container is `env`, `test` or the name of an agent of
// this file; an address is `<container>.<field>` (`left.jb.x` for a composed block's
// agent). `blocks` are the configurations the host read beside this one: without them
// an address of a block is not judged.

interface ValueHolder {
  prefix: string;
  who: string;
  /** every `knobs:` (`plusargs:`) the entry has or takes through a merge key, the one that
   *  counts first: the mapping it is a key of, and the mappings its values are in (its
   *  own, then those merged into it) */
  from: { item: YAMLMap; maps: YAMLMap[] }[];
  /** `changed`: the mappings that lost something */
  clean: (changed: ReadonlySet<YAMLMap>) => void;
}

/** what gives values by address: each test (`knobs:`), each run of the regression
 *  (`plusargs:`). What comes through a merge key is a value like another to quick-uvm */
function valueHolders(doc: Document): ValueHolder[] {
  const out: ValueHolder[] = [];
  const each = (path: string[], key: string, add: (item: YAMLMap, from: ValueHolder["from"], list: YAMLSeq) => void): void => {
    const { list } = listAt(doc, path);
    for (const i of list?.items ?? []) {
      const item = resolvedItem(doc, i);
      if (list && isMap(item)) {
        const from = [item, ...mergedInto(doc, item)].flatMap((m) => {
          const map = resolvedItem(doc, m.get(key, true));
          return isMap(map) ? [{ item: m, maps: [map, ...mergedInto(doc, map)] }] : [];
        });
        add(item, from, list);
      }
    }
  };
  each(["tests"], "knobs", (test, from) => {
    const clean = (changed: ReadonlySet<YAMLMap>): void =>
      from.filter((f) => changed.has(f.maps[0]) && !f.maps[0].items.length).forEach((f) => dropKey(doc, f.item, "knobs"));
    out.push({ prefix: "", who: `test "${String(test.get("name"))}"`, from, clean });
  });
  each(["regress", "runs"], "plusargs", (run, from, list) => {
    // quick-uvm refuses a run with no plusarg: it would repeat its test
    const clean = (changed: ReadonlySet<YAMLMap>): void => {
      const maps = from[0]?.maps ?? [];
      if (maps.some((m) => changed.has(m)) && !maps.some((m) => keysOf(doc, m).length)) {
        list.items = list.items.filter((i) => resolvedItem(doc, i) !== run);
        if (!list.items.length) {
          doc.deleteIn(["regress", "runs"]);
        }
      }
    };
    out.push({ prefix: RUN_PREFIX, who: `run "${String(run.get("name"))}" of the regression`, from, clean });
  });
  return out;
}

/** the keys of a mapping that are its own */
const keysOf = (doc: Document, map: YAMLMap): string[] =>
  map.items.filter((p) => !isMergeKey(p.key)).map((p) => keyText(p.key, doc));

/** Takes an emptied list or mapping away with its key, but where a merge key would then
 *  bring another one in its place, here or in an entry that merges this one: there the
 *  key stays, with nothing in it. */
function dropKey(doc: Document, map: YAMLMap, key: string): void {
  const at = map.items.findIndex((p) => keyText(p.key, doc) === key);
  if (at < 0) {
    return;
  }
  const [pair] = map.items.splice(at, 1);
  let back = false;
  visit(doc, {
    Map(_, m) {
      const from = m.has(key) ? [] : mergedInto(doc, m);
      back ||= (m === map || from.includes(map)) && from.some((s) => s.has(key));
      return back ? visit.BREAK : undefined;
    },
  });
  if (back) {
    map.items.splice(at, 0, pair);
  }
}

/** what a key says, also one that is an alias (`*a : 3`) */
function keyText(key: unknown, doc?: Document): string {
  const node = doc ? resolvedItem(doc, key) : key;
  return String(isScalar(node) ? node.value : node);
}

/** the entry of a mapping under `key` (`map.get` does not know an alias for a key) */
const pairOf = (doc: Document, map: YAMLMap, key: string): YAMLMap["items"][number] | undefined =>
  map.items.find((p) => keyText(p.key, doc) === key);

/**
 * Carries the addresses that `which` takes — one field's, or an agent's — from the name
 * they begin with to a new one, or drops them with their values (`to`: null), in every
 * test and in every run of the regression, also where they come through a merge key. What
 * this leaves empty goes: a test's `knobs:`, and a run that had no other plusarg. Throws
 * where the new address has a value already: which of the two is meant is the user's to say.
 */
function moveAddresses(doc: Document, from: string, to: string | null, which: (address: string) => boolean): void {
  const holders = valueHolders(doc);
  const its = (key: string, prefix: string): boolean => key.startsWith(prefix) && which(key.slice(prefix.length));
  const moved = (key: string, prefix: string): string => `${to}${key.slice(prefix.length + from.length)}`;
  for (const { prefix, who, from: all } of to === null ? [] : holders) {
    for (const { maps } of all) {
      const keys = maps.flatMap((m) => keysOf(doc, m));
      const twice = keys.find((key) => its(key, prefix) && keys.includes(prefix + moved(key, prefix)));
      if (twice !== undefined) {
        throw new Error(`${who} gives a value to \`${moved(twice, prefix)}\` already, and would have two: remove one of them first`);
      }
    }
  }
  const done = new Set<YAMLMap>();
  const changed = new Set<YAMLMap>();
  for (const { prefix, from: all } of holders) {
    for (const map of all.flatMap((f) => f.maps)) {
      if (done.has(map)) {
        continue;
      }
      done.add(map);
      const kept: typeof map.items = [];
      for (const pair of map.items) {
        const key = keyText(pair.key, doc);
        if (!its(key, prefix)) {
          kept.push(pair);
        } else if (to !== null) {
          const old = pair.key;
          const name = new Scalar(prefix + moved(key, prefix));
          name.comment = (old as Scalar | null)?.comment;
          name.commentBefore = (old as Scalar | null)?.commentBefore;
          name.spaceBefore = (old as Scalar | null)?.spaceBefore;
          handAnchorOver(doc, old);
          pair.key = name;
          kept.push(pair);
        } else {
          handAnchorOver(doc, pair.key);
          handAnchorOver(doc, pair.value);
          changed.add(map);
        }
      }
      map.items = kept;
    }
  }
  holders.forEach((h) => h.clean(changed));
}

/** The same for an agent or a block by its name, as `text` has it. */
function moveContainer(doc: Document, text: string, from: string, to: string | null, blocks?: Blocks | null): void {
  moveAddresses(doc, from, to, addressesOf(configOf(parse(text)), from, blocks ?? blocksRead));
}

/** whether a merge key brings `key` to a mapping that has none of its own */
const mergedKey = (doc: Document, map: YAMLMap, key: string): boolean =>
  !map.has(key) && mergedInto(doc, map).some((m) => m.has(key));

/** Throws where a `knobs:` is about to be written over one that a merge key brings: the
 *  new one alone would count, and the fields or values there would be gone without a word. */
function assertNotMerged(doc: Document, map: YAMLMap, whose: MergedOf, key = "knobs"): void {
  if (mergedKey(doc, map, key)) {
    throw new Error(mergedText(whose));
  }
}

/** Throws where something is about to be taken away and a merge key would bring another
 *  one in its place: what goes there then is the user's to say. */
function assertNotBelow(doc: Document, map: YAMLMap, key: string, whose: string): void {
  if (mergedInto(doc, map).some((m) => pairOf(doc, m, key))) {
    throw new Error(`${whose} takes \`${key}\` through a YAML merge key (<<) too, and would have that one — write it out in place first`);
  }
}

/** A removal in a file with merge keys, judged on what quick-uvm gets, like every other
 *  gesture (`namesGuarded`). Without one a removal takes away what it breaks. */
function removalGuarded(before: string, after: string, blocks?: Blocks | null): string {
  const docs = after === before ? [] : [parse(before), parse(after)];
  if (docs.some(usesMergeKey)) {
    const [had, has] = docs.map((doc) => configOf(foldMerges(doc)));
    const bad = newKnobProblem(had, has, blocks ?? blocksRead);
    if (bad) {
      throw new Error(knobWhy(bad));
    }
  }
  return after;
}

/** something the user wrote where a list belongs: a field added there would replace it */
const notList = (node: unknown): boolean =>
  isMap(node) ? node.items.length > 0 : isScalar(node) && node.value !== null && node.value !== "";

/** the list of a container's fields, and how to write one there; refused where another
 *  key shares it or where something else stands, and for an agent whose fields are its
 *  VIP's */
function knobList(doc: Document, container: string): { list: YAMLSeq | undefined; create: () => YAMLSeq; prune: () => void } {
  if (container === "env" || container === "test") {
    const path = ["knobs", container];
    const list = ownList(doc, path);
    const top = resolvedItem(doc, doc.get("knobs", true));
    if (isSeq(top) ? top.items.length > 0 : !isMap(top) && notList(top)) {
      throw new Error(knobWhy({ why: "top", at: [] }));
    }
    if (isMap(top) && notList(resolvedItem(doc, top.get(container, true)))) {
      throw new Error(knobWhy({ why: "list", container, at: [] }));
    }
    return {
      list,
      create: () => {
        assertNotMerged(doc, doc.contents as YAMLMap, { container });
        if (isMap(top)) {
          assertNotMerged(doc, top, { container }, container);
        }
        const seq = doc.createNode([]) as YAMLSeq;
        // (`knobs: []` is an empty one: its two lists are to be in a mapping)
        if (!isMap(doc.get("knobs", true))) {
          doc.set("knobs", doc.createNode({}));
        }
        doc.setIn(path, seq);
        return seq;
      },
      prune: () => {
        dropKey(doc, top as YAMLMap, container);
        if (!(top as YAMLMap).items.length) {
          dropKey(doc, doc.contents as YAMLMap, "knobs");
        }
      },
    };
  }
  const agents = listAt(doc, ["agents"]);
  const entry = agents.list?.items.find((i) => {
    const a = resolvedItem(doc, i);
    return isMap(a) && a.get("name") === container;
  });
  const agent = resolvedItem(doc, entry);
  if (!isMap(agent)) {
    throw new Error(`agent "${container}" does not exist in the configuration`);
  }
  if (agent.get("from_vip") !== undefined && agent.get("from_vip") !== null) {
    throw new Error(knobWhy({ why: "vip", container, at: [] }));
  }
  const node = agent.get("knobs", true);
  const target = resolvedItem(doc, node);
  if (agents.shared || nodeShared(doc, entry) || (isSeq(target) && nodeShared(doc, node))) {
    throw new Error(listShared(["agents", container, "knobs"]));
  }
  if (notList(target)) {
    throw new Error(knobWhy({ why: "list", container, at: [] }));
  }
  return {
    list: isSeq(target) ? target : undefined,
    create: () => {
      assertNotMerged(doc, agent, { container });
      const seq = doc.createNode([]) as YAMLSeq;
      if (agent.has("knobs")) {
        agent.set("knobs", seq);
      } else {
        // before the ports: the list of those is the long one
        const at = agent.items.findIndex((i) => keyText(i.key) === "ports");
        agent.items.splice(at < 0 ? agent.items.length : at, 0, doc.createPair("knobs", seq));
      }
      return seq;
    },
    prune: () => dropKey(doc, agent, "knobs"),
  };
}

/** the number `typed` says (`31`, `0x1F`, ` -2 `) as a scalar of the YAML, in the form
 *  it was typed in; what is no such number is the text itself, for the rule to refuse */
function numberNode(typed: string | number): Scalar {
  const t = String(typed).trim();
  const m = /^(-?)(0x[0-9a-fA-F]+|[0-9]+)$/.exec(t);
  if (!m) {
    return stringNode(t);
  }
  const n = BigInt(m[2]) * (m[1] ? -1n : 1n);
  const node = new Scalar(Number(n));
  node.type = Scalar.PLAIN; // (with `source`, what `asRead` takes the exact number from)
  node.source = m[2].startsWith("0x") && !m[1] ? t : String(n); // (`010` is 8 to quick-uvm)
  return node;
}

/** what a user types for a field as a scalar: a number, or the name of a value */
function valueNode(form: KnobSpec, typed: string | number): Scalar {
  return form.enum ? stringNode(String(typed)) : numberNode(typed);
}

/** a field as a gesture says it: exactly one of `width`, `type`, `enum`. Numbers may be
 *  the typed text (`0x1F`), which also says one of 64 bits exactly */
export interface KnobSpec {
  name: string;
  width?: number | string;
  type?: "int";
  enum?: Record<string, number | string>;
  default: number | string;
  description?: string;
}

function enumNode(doc: Document, values: Record<string, number | string>): YAMLMap {
  const map = doc.createNode({}) as YAMLMap;
  map.flow = true; // `enum: { fast: 0, slow: 1 }`
  for (const [label, n] of Object.entries(values)) {
    map.items.push(doc.createPair(stringNode(label), numberNode(n)) as (typeof map.items)[number]);
  }
  return map;
}

/** the other configurations, and which of several fields of one name is meant (from 0):
 *  a file can have such, and each is to be edited, renamed or removed by itself */
export interface KnobOpts {
  blocks?: Blocks | null;
  nth?: number;
}

/** throws what quick-uvm refuses of the given kinds in a field as it is now, `index` of
 *  its list: an edit that writes a value writes a good one, also where it replaces a bad
 *  one. `labels`: of an enumeration, only what is wrong with these */
function assertKnob(
  text: string,
  container: string,
  index: number,
  whys: readonly KnobWhy[],
  blocks?: Blocks | null,
  labels?: readonly string[]
): void {
  const doc = parse(text);
  const bad = knobProblemAt(configOf(usesMergeKey(doc) ? foldMerges(doc) : doc), blocks ?? blocksRead, container, index, whys, labels);
  if (bad) {
    throw new Error(knobWhy(bad));
  }
}

const FORM_WHYS: readonly KnobWhy[] = ["one-of", "width", "type", "enum", "label", "label-number", "label-again"];

/** Declares a configuration field on an agent, or in the top-level list of the
 *  environment (`env`) or of the tests (`test`). Throws the reason quick-uvm would refuse
 *  it for; an older quick-uvm has no such key (`declaresKnobs`). */
export function addKnob(text: string, container: string, spec: KnobSpec, opts: { blocks?: Blocks | null } = {}): string {
  if (!declaresKnobs()) {
    throw new Error(knobsNeedWhy(generatorVersion()));
  }
  const doc = parse(text);
  const { list, create } = knobList(doc, container);
  const node = doc.createNode({}) as YAMLMap;
  node.flow = true; // one line: `- { name: idle_cycles, width: 8, default: 0 }`
  node.set("name", stringNode(spec.name));
  for (const key of ["width", "type", "enum"] as const) {
    if (spec[key] !== undefined) {
      node.set(key, key === "enum" ? enumNode(doc, spec.enum ?? {}) : key === "width" ? numberNode(spec.width ?? "") : spec.type);
    }
  }
  node.set("default", valueNode(spec, spec.default));
  if (spec.description?.trim()) {
    node.set("description", stringNode(spec.description.trim()));
  }
  const at = list?.items.length ?? 0;
  (list ?? create()).add(node);
  const out = serialize(doc);
  assertKnob(out, container, at, [...FORM_WHYS, "name", "default", "description", "twice"], opts.blocks);
  return namesGuarded(text, vipGuarded(text, out), opts.blocks);
}

/** who has `key` of a mapping: itself, or the first one that it takes it from through a
 *  merge key */
const holderOf = (doc: Document, map: YAMLMap, key: string): YAMLMap | undefined =>
  [map, ...mergedInto(doc, map)].find((m) => m.has(key));

/** the name a field has, as the configuration has it (`asRead`) */
function knobName(doc: Document, item: unknown): string | undefined {
  const k = resolvedItem(doc, item);
  const name = isMap(k) ? resolvedItem(doc, holderOf(doc, k, "name")?.get("name", true)) : undefined;
  return isScalar(name) && name.value !== null ? String(nameOf(name)) : undefined;
}

/** the entry of a field in its container's list; `names`: of all the fields there */
function knobEntry(
  doc: Document,
  container: string,
  name: string,
  nth = 0
): { entry: YAMLMap; index: number; names: (string | undefined)[] } {
  const { list } = knobList(doc, container);
  const names = (list?.items ?? []).map((i) => knobName(doc, i));
  const index = names.flatMap((n, at) => (n === name ? [at] : []))[nth];
  const entry = resolvedItem(doc, list?.items[index]);
  if (!list || !isMap(entry)) {
    throw new Error(`"${container}" has no configuration field "${name}"`);
  }
  if (nodeShared(doc, list.items[index])) {
    throw new Error(listShared([container, name]));
  }
  return { entry, index, names };
}

/** what an edit changes of a field: the type, whole (with the default, where the old one
 *  does not fit), or single values of its enumeration; the default; the description (""
 *  takes it away) */
export interface KnobPatch {
  form?: Pick<KnobSpec, "width" | "type" | "enum">;
  /** values that are new, that get another number, that go. Of the values that the file
   *  has at that moment: two edits that arrive together are both there after */
  add?: Record<string, number | string>;
  set?: Record<string, number | string>;
  drop?: readonly string[];
  default?: number | string;
  description?: string;
}

/** The values of an enumeration, for an edit of some of them: where they are an alias, or
 *  come whole through a merge key of the field, the field gets a copy. A merge key inside
 *  them stays, unless one of its values is `going`: it would come back. */
function ownEnum(doc: Document, entry: YAMLMap, field: string, going: readonly string[]): YAMLMap {
  const holder = holderOf(doc, entry, "enum");
  const node = holder?.get("enum", true);
  const map = resolvedItem(doc, node);
  if (!isMap(map)) {
    throw new Error(`configuration field "${field}" has no list of values`);
  }
  const bare = (n: unknown): void => void (isNode(n) && !isAlias(n) && delete (n as Scalar).anchor);
  const merged = mergedInto(doc, map).flatMap((m) => m.items);
  let own = map;
  if (holder !== entry || isAlias(node)) {
    own = map.clone() as YAMLMap;
    visit(own, { Node: (_, n) => bare(n) });
    entry.set("enum", own);
  } else if (nodeShared(doc, map)) {
    throw new Error(listShared([field, "enum"]));
  }
  if (merged.some((p) => !isMergeKey(p.key) && going.includes(labelText(doc, p.key)))) {
    for (const { value } of own.items.filter((p) => isMergeKey(p.key))) {
      (isSeq(value) ? [value, ...value.items] : [value]).forEach((n) => handAnchorOver(doc, n));
    }
    own.items = own.items.filter((p) => !isMergeKey(p.key));
    for (const pair of merged) {
      if (!isMergeKey(pair.key) && !own.items.some((p) => labelText(doc, p.key) === labelText(doc, pair.key))) {
        const copy = pair.clone(doc.schema);
        [copy.key, copy.value].forEach(bare);
        own.items.push(copy as (typeof own.items)[number]);
      }
    }
  }
  return own;
}

/** the names of the values an edit is about, after changing them in the document */
function editValues(doc: Document, entry: YAMLMap, field: string, patch: KnobPatch, now: QuvmKnob | undefined): string[] {
  const { add = {}, set = {}, drop = [] } = patch;
  const touched = [...Object.keys(add), ...Object.keys(set)];
  if (!touched.length && !drop.length) {
    return [];
  }
  const have = Object.assign(Object.create(null), now?.enum) as Record<string, unknown>;
  if (touched.length === Object.keys(set).length && !drop.length && touched.every((l) => l in have && String(have[l]) === String(numberNode(set[l]).value))) {
    return []; // (nothing changes: no copy either)
  }
  const map = ownEnum(doc, entry, field, drop);
  const of = (label: string): YAMLMap["items"][number] | undefined => map.items.find((p) => labelText(doc, p.key) === label);
  const there = (label: string): YAMLMap["items"][number] => {
    const pair = of(label);
    if (!pair) {
      throw new Error(`configuration field "${field}" has no value "${label}"`);
    }
    return pair;
  };
  for (const label of drop) {
    const pair = there(label);
    handAnchorOver(doc, pair.key);
    handAnchorOver(doc, pair.value);
    map.items = map.items.filter((p) => p !== pair);
  }
  for (const [label, n] of Object.entries(set)) {
    if (!of(label) && label in have) {
      // (it comes through a merge key: one of its own wins)
      map.items.push(doc.createPair(stringNode(label), numberNode(n)) as (typeof map.items)[number]);
      continue;
    }
    const pair = there(label);
    const node = numberNode(n);
    if (String(node.value) !== String(readNumber(doc, pair.value))) {
      const old = pair.value;
      node.comment = (old as Scalar | null)?.comment;
      handAnchorOver(doc, old);
      pair.value = node;
    }
  }
  for (const [label, n] of Object.entries(add)) {
    if (of(label) || (label in have && !drop.includes(label))) {
      throw new Error(`configuration field "${field}" has a value "${label}" already`);
    }
    map.items.push(doc.createPair(stringNode(label), numberNode(n)) as (typeof map.items)[number]);
  }
  return touched;
}

/**
 * Changes a declared field. Refused, with the test or the run named, where a value given
 * to it would no longer fit: which value is meant then is the user's to say. What was
 * wrong with the field before does not stand in the way: it can be put right one step
 * at a time. The name has its own gesture (`renameKnob`), and so has the name of a value
 * (`renameKnobValue`), which carry what names them.
 */
export function editKnob(text: string, container: string, name: string, patch: KnobPatch, opts: KnobOpts = {}): string {
  const doc = parse(text);
  const field = `${container}.${name}`;
  const { entry, index } = knobEntry(doc, container, name, opts.nth);
  const { form } = patch;
  if (form) {
    const key = form.enum ? "enum" : form.type ? "type" : "width";
    const no = mergedType(readKnob(doc, container, index), key, field);
    if (no) {
      throw new Error(no);
    }
    const old = entry.items.filter((p) => ["width", "type", "enum"].includes(keyText(p.key)));
    const was = old.length === 1 && keyText(old[0].key) === key ? old[0].value : undefined;
    const same =
      key === "width"
        ? was !== undefined && String(readNumber(doc, was)) === String(numberNode(form.width ?? "").value)
        : key === "type" && isScalar(was) && was.value === form.type;
    if (!same) {
      const value = key === "enum" ? enumNode(doc, form.enum ?? {}) : key === "type" ? form.type : numberNode(form.width ?? "");
      const at = old.length ? entry.items.indexOf(old[0]) : 1;
      entry.items.splice(at, 0, doc.createPair(key, value) as (typeof entry.items)[number]);
      entry.items = entry.items.filter((p) => !old.includes(p));
    }
  }
  const labels = editValues(doc, entry, field, patch, flatOf(readKnob(doc, container, index)));
  if (patch.default !== undefined) {
    const now = flatOf(readKnob(doc, container, index));
    const is = knobForm(now);
    const node = valueNode({ name, default: "", ...(now?.enum ? { enum: {} } : {}) }, patch.default);
    if (!is || knobValue(is, now?.default) !== knobValue(is, exactOf(node)) || knobValue(is, exactOf(node)) === null) {
      setScalar(doc, entry, "default", node);
    }
  }
  if (patch.description !== undefined) {
    const said = patch.description.trim();
    if (!said) {
      assertNotBelow(doc, entry, "description", `configuration field "${field}"`);
      entry.delete("description");
    } else if (flatOf(readKnob(doc, container, index))?.description !== said) {
      setScalar(doc, entry, "description", stringNode(said));
    }
  }
  const out = textOrOriginal(text, doc);
  if (out === text) {
    return text;
  }
  assertKnob(out, container, index, form ? FORM_WHYS : [], opts.blocks);
  assertKnob(out, container, index, ["enum", "label", "label-number", "label-again"], opts.blocks, labels);
  assertKnob(
    out, container, index,
    [...(patch.default !== undefined ? ["default" as const] : []), ...(patch.description ? ["description" as const] : [])],
    opts.blocks
  );
  return namesGuarded(text, out, opts.blocks);
}

const flatOf = (knob: QuvmKnob | undefined): QuvmKnob | undefined => (knob && typeof knob === "object" ? flatKnob(knob) : undefined);

/** a field of this file as it is read, by its place in the list */
function readKnob(doc: Document, container: string, index: number): QuvmKnob | undefined {
  const cfg = configOf(doc);
  const list: unknown =
    container === "env" || container === "test" ? cfg.knobs?.[container] : cfg.agents?.find((a) => a?.name === container)?.knobs;
  return Array.isArray(list) ? (list[index] as QuvmKnob) : undefined;
}

/** a value under `key`, in the place and with the comments of the one it replaces */
function setScalar(doc: Document, map: YAMLMap, key: string, node: Scalar): void {
  const pair = pairOf(doc, map, key);
  const old = pair?.value as Scalar | undefined;
  node.comment = old?.comment;
  node.commentBefore = old?.commentBefore;
  if (pair) {
    handAnchorOver(doc, old);
    pair.value = node;
  } else {
    map.set(key, node);
  }
}

/** the name a key of `enum:` has in a configuration (`asRead`) */
function labelText(doc: Document, key: unknown): string {
  const node = resolvedItem(doc, key);
  return isScalar(node) ? String(nameOf(node)) : keyText(node);
}

/** the whole number a scalar holds, exactly */
function exactOf(node: Scalar): unknown {
  return typeof node.value === "number" && typeof node.source === "string" ? exactNumber(BigInt(node.source)) : node.value;
}
function readNumber(doc: Document, node: unknown): unknown {
  const scalar = resolvedItem(doc, node);
  return isScalar(scalar) ? scalarValue(scalar) : undefined;
}

/** Renames a declared field, with its address in every test and run of this file (a
 *  bench that composes this one has its own: the host says so). Of two fields of one
 *  name the other one keeps the address, and the values with it. */
export function renameKnob(text: string, container: string, name: string, to: string, opts: KnobOpts = {}): string {
  if (name === to) {
    return text;
  }
  const doc = parse(text);
  const { entry, index, names } = knobEntry(doc, container, name, opts.nth);
  if (names.includes(to)) {
    throw new Error(knobWhy({ why: "twice", container, name: to, at: [] }));
  }
  const only = names.filter((n) => n === name).length === 1;
  setScalar(doc, entry, "name", stringNode(to));
  assertKnob(serialize(doc), container, index, ["name"], opts.blocks);
  const from = `${container}.${name}`;
  if (only) {
    moveAddresses(doc, from, `${container}.${to}`, (address) => address === from);
  }
  return namesGuarded(text, serialize(doc), opts.blocks, { from, to: `${container}.${to}` });
}

/** Renames a value of a field's enumeration, where it is the default and where a test or
 *  a run gives it. A name YAML read as a boolean (`on:`, `readAsBoolean`) is repaired so. */
export function renameKnobValue(
  text: string,
  container: string,
  name: string,
  value: string,
  to: string,
  opts: KnobOpts = {}
): string {
  if (value === to) {
    return text;
  }
  const doc = parse(text);
  const field = `${container}.${name}`;
  const { entry, index, names } = knobEntry(doc, container, name, opts.nth);
  const only = names.filter((n) => n === name).length === 1;
  const have = Object.keys(flatOf(readKnob(doc, container, index))?.enum ?? {});
  const values = ownEnum(doc, entry, field, [value]);
  const pair = values.items.find((p) => labelText(doc, p.key) === value);
  if (!pair) {
    throw new Error(`configuration field "${field}" has no value "${value}"`);
  }
  if (have.includes(to)) {
    throw new Error(`configuration field "${field}" has a value "${to}" already`);
  }
  const old = pair.key as Scalar;
  const key = stringNode(to);
  key.comment = old.comment;
  key.commentBefore = old.commentBefore;
  handAnchorOver(doc, old);
  pair.key = key as typeof pair.key;
  const is = (node: unknown): boolean => isScalar(resolvedItem(doc, node)) && labelText(doc, node) === value;
  if (is(holderOf(doc, entry, "default")?.get("default", true))) {
    setScalar(doc, entry, "default", stringNode(to));
  }
  for (const { prefix, from } of only ? valueHolders(doc) : []) {
    for (const map of from.flatMap((f) => f.maps)) {
      const given = pairOf(doc, map, prefix + field);
      if (given && is(given.value)) {
        setScalar(doc, map, prefix + field, stringNode(to));
      }
    }
  }
  const out = serialize(doc);
  assertKnob(out, container, index, ["label"], opts.blocks, [to]);
  return namesGuarded(text, out, opts.blocks, { of: field, from: value, to });
}

/** Removes a declared field with the values the tests and runs give it (`knobCascade`);
 *  of two fields of one name, only the one that is meant. A field that is not there is
 *  the original text. */
export function removeKnob(text: string, container: string, name: string, opts: KnobOpts = {}): string {
  const doc = parse(text);
  const { list, prune } = knobList(doc, container);
  const all = (list?.items ?? []).flatMap((i, at) => (knobName(doc, i) === name ? [at] : []));
  const at = all[opts.nth ?? 0];
  if (!list || at === undefined) {
    return text;
  }
  handAnchorOver(doc, list.items[at]);
  list.items.splice(at, 1);
  if (!list.items.length) {
    prune();
  }
  // (one of two fields of a name leaves the other, and the addresses are its)
  if (all.length === 1) {
    const address = `${container}.${name}`;
    moveAddresses(doc, address, null, (a) => a === address);
  }
  return removalGuarded(text, serialize(doc), opts.blocks);
}

/** the entry of a test, and whether a change in it would reach another key too */
function testEntry(doc: Document, test: string): { entry: YAMLMap; shared: boolean } {
  const { list, shared } = listAt(doc, ["tests"]);
  const raw = list?.items.find((i) => {
    const t = resolvedItem(doc, i);
    return isMap(t) && t.get("name") === test;
  });
  const entry = resolvedItem(doc, raw);
  if (!isMap(entry)) {
    throw new Error(`test "${test}" does not exist in the configuration`);
  }
  const node = entry.get("knobs", true);
  return { entry, shared: shared || nodeShared(doc, raw) || (isMap(resolvedItem(doc, node)) && nodeShared(doc, node)) };
}

/** Throws where something else than values stands in a test's `knobs:` (the declaration
 *  of a field, which belongs to an agent): a value given there would replace it. */
function assertTestValues(doc: Document, entry: YAMLMap, test: string): void {
  const node = resolvedItem(doc, entry.get("knobs", true));
  if (isSeq(node) ? node.items.length > 0 : !isMap(node) && notList(node)) {
    throw new Error(knobWhy({ why: "values", test, at: [] }));
  }
}

/** Why nothing can be added to the `knobs:` of an agent, the environment, the tests or
 *  one test, whatever it is: another key shares it, a merge key brings it, something
 *  else stands there, or nothing can be written in the file at all. Null: it can. Asked
 *  before the user is asked anything. */
export function knobAddBlocker(text: string, of: MergedOf): string | null {
  try {
    const broken = brokenFile(text);
    if (broken) {
      return broken;
    }
    const doc = parse(text);
    if ("container" in of) {
      const { list, create } = knobList(doc, of.container);
      if (!list) {
        create();
      }
      return null;
    }
    const { entry, shared } = testEntry(doc, of.test);
    if (!isMap(resolvedItem(doc, entry.get("knobs", true)))) {
      assertNotMerged(doc, entry, of);
    }
    if (!shared) {
      assertTestValues(doc, entry, of.test);
    }
    return shared ? listShared(["tests", of.test, "knobs"]) : null;
  } catch (e) {
    return (e as Error).message;
  }
}

/**
 * Gives a field the value it has in one test, by address; null takes the value away (the
 * field has its default again). `value` is what was typed: a number (`0x1F` is kept as
 * it is), or the name of a value. Throws the reason quick-uvm would refuse it for; of a
 * field that was not read (`blocks`, a merge key) nothing is known, and the value is
 * written.
 */
export function setTestKnob(
  text: string,
  test: string,
  address: string,
  value: string | number | null,
  opts: { blocks?: Blocks | null } = {}
): string {
  const doc = parse(text);
  const blocks = opts.blocks ?? blocksRead;
  const { entry, shared } = testEntry(doc, test);
  const map = resolvedItem(doc, entry.get("knobs", true));
  const pair = isMap(map) ? pairOf(doc, map, address) : undefined;
  const whose = `test "${test}"`;
  if (value === null && !pair) {
    if (isMap(map)) {
      assertNotBelow(doc, map, address, whose);
    }
    assertNotMerged(doc, entry, { test });
    return text;
  }
  if (shared) {
    throw new Error(listShared(["tests", test, "knobs"]));
  }
  if (value === null) {
    assertNotBelow(doc, map as YAMLMap, address, whose);
    handAnchorOver(doc, pair?.key);
    handAnchorOver(doc, pair?.value);
    (map as YAMLMap).items = (map as YAMLMap).items.filter((p) => p !== pair);
    if (!(map as YAMLMap).items.length) {
      dropKey(doc, entry, "knobs");
    }
    return serialize(doc);
  }
  if (!declaresKnobs() && !pair) {
    throw new Error(knobsNeedWhy(generatorVersion()));
  }
  assertTestValues(doc, entry, test);
  const field = knobView(configOf(doc), blocks).fields.get(address);
  const fresh = field?.knob.enum ? stringNode(String(value).trim()) : numberNode(value);
  if (field?.form) {
    const held = knobValue(field.form, exactOf(fresh));
    const was = pair && configOf(doc).tests?.find((t) => t?.name === test)?.knobs?.[address];
    if (held === null) {
      const probe = setTestKnobNode(doc, entry, address, fresh);
      const bad = knobProblems(configOf(probe), blocks).find((p) => p.test === test && p.address === address);
      throw new Error(bad ? knobWhy(bad) : `\`${address}\` cannot be ${String(value)}`);
    }
    if (pair && held === knobValue(field.form, was)) {
      return text;
    }
  }
  setTestKnobNode(doc, entry, address, fresh);
  return namesGuarded(text, compGuarded(text, serialize(doc)), blocks);
}

function setTestKnobNode(doc: Document, test: YAMLMap, address: string, node: Scalar): Document {
  let map = resolvedItem(doc, test.get("knobs", true));
  if (!isMap(map)) {
    assertNotMerged(doc, test, { test: String(test.get("name")) });
    map = doc.createNode({}) as YAMLMap;
    (map as YAMLMap).flow = test.flow;
    test.set("knobs", map);
  }
  setScalar(doc, map as YAMLMap, address, node);
  return doc;
}

// ---------------------------------------- agent port depth (docs/07 line 3, P4c)

/** The port fields the inspector edits. `width` keeps its own op
 *  (`setAgentPortWidth`), which the diagram's pin gesture also uses. */
export type PortField =
  | "randomize"
  | "constraint"
  | "open_drain"
  | "pullup"
  | "enum"
  | "type";

/**
 * Why a port of this direction cannot take the value, or null — quick-uvm 1.9.0
 * refuses each: `open_drain` anywhere but on an inout (it says how the BENCH
 * drives a shared line), a `pullup` on an input (it is driven at all times; on
 * an output it is a weak 1 on the net), a symbolic type on an inout (the line
 * can read z or x), and a constraint of an inout that names the line — or a
 * constraint on a field that is not random, from either side.
 */
function portFieldRefusal(
  kind: "inputs" | "outputs" | "inouts",
  port: string,
  field: PortField,
  value: string | boolean | Record<string, number> | undefined,
  has: YAMLMap
): string | null {
  if (field === "constraint" && value !== undefined && (kind === "outputs" || no(has.get("randomize")))) {
    return kind === "outputs"
      ? `port "${port}": an output is sampled, never random — it has no constraint`
      : `port "${port}" is not randomized (\`randomize: false\`): a constraint has nothing to constrain — randomize it first`;
  }
  if (field === "randomize" && value === false && kind !== "outputs" && has.get("constraint")) {
    return `port "${port}" has a constraint, which needs a random field — remove the constraint first`;
  }
  if (field === "open_drain" && value === true && kind !== "inouts") {
    return `port "${port}": open drain is how the bench drives a shared line — only an inout port has one`;
  }
  if (field === "pullup" && value === true && kind === "inputs") {
    return `port "${port}": a pullup has no effect on an input — the bench drives it at all times`;
  }
  if ((field === "enum" || field === "type") && value !== undefined && kind === "inouts") {
    return `port "${port}": an inout line has no symbolic type — it can read z or x`;
  }
  if (field === "constraint" && typeof value === "string" && kind === "inouts" && constrainsLine(port, value)) {
    return `port "${port}": the line itself is sampled, never random — constrain \`${port}_o\` (the value driven) or \`${port}_oe\` (whether it is driven)`;
  }
  return null;
}

/** Locate a port on an agent, in whichever list it lives. */
function findPort(
  doc: Document,
  agent: string,
  port: string
): { map: YAMLMap; kind: "inputs" | "outputs" | "inouts" } | null {
  const agents = doc.getIn(["agents"]);
  if (!isSeq(agents)) {
    return null;
  }
  for (const a of agents.items) {
    if (!isMap(a) || a.get("name") !== agent) {
      continue;
    }
    for (const kind of ["inputs", "outputs", "inouts"] as const) {
      const list = doc.getIn(["agents", agents.items.indexOf(a), "ports", kind]);
      if (!isSeq(list)) {
        continue;
      }
      for (const p of list.items) {
        if (isMap(p) && p.get("name") === port) {
          return { map: p, kind };
        }
      }
    }
  }
  return null;
}

/**
 * Would a YAML 1.1 loader — the generator's — read the PLAIN scalar `s` as
 * something other than this string? This library writes YAML 1.2 and quotes
 * what 1.2 would misread (`true`, `null`, `12`); the words and number forms
 * only 1.1 knows it leaves bare: `on` / `off` / `yes` / `no` / `y` / `n` are
 * booleans there, `7_77` and `1:30` integers. An enum label `ON` written bare
 * is a boolean KEY to quick-uvm, which refuses it ("Input should be a valid
 * string"); a constraint `on` likewise (review finding, generated).
 */
function yaml11Misread(s: string): boolean {
  return (
    /^(y|n|yes|no|on|off)$/i.test(s) ||
    /^[-+]?\d[\d_]*(_|:)[\d_:.]*$/.test(s) ||
    typeof plainValue(s) !== "string" ||
    /^\d{4}-\d\d?-\d\d?(?:$|[Tt \t])/.test(s) // a date
  );
}

/** a string as a scalar node the generator reads as that string */
function stringNode(value: string): Scalar {
  const node = new Scalar(value);
  if (yaml11Misread(value)) {
    node.type = Scalar.QUOTE_DOUBLE;
  }
  return node;
}

/**
 * Throws when a value name an edit gives an enumeration is a name the generated
 * bench has already where the value would stand (`enumTakenNames`).
 */
function assertEnumNoClass(
  config: QuvmConfig,
  agent: string,
  port: string,
  names: readonly string[],
  composedChild: boolean
): void {
  const taken = enumTakenNames(config, agent, port, composedChild);
  const hit = names.find((n) => taken.has(n));
  if (hit !== undefined) {
    throw new Error(
      `port "${port}": the value name "${hit}" is a class or a type of the generated bench, where one name cannot stand for both — give the value another name, for example ${port.toUpperCase()}_${hit.toUpperCase()}`
    );
  }
}

/**
 * Refuses an `enum` edit that makes two enumerations of one package share a
 * value name (`enumClashes`: both typedefs would declare it in one package, and
 * quick-uvm refuses the configuration). Only what THIS edit introduces stops it — a name
 * the port already shared before is the file's state, which the
 * `enum-clash` finding reports, and an edit that leaves it must still be
 * possible (a clash is repaired one port at a time).
 */
function assertNoNewEnumClash(
  before: string,
  after: Document,
  agent: string,
  port: string,
  perAgent: boolean
): void {
  const involving = (cfg: QuvmConfig): Map<string, string> => {
    const names = new Map<string, string>();
    for (const c of enumClashes(cfg, { perAgent })) {
      const mine = c.agent === agent && c.port === port;
      const theirs = c.otherAgent === agent && c.otherPort === port;
      if (!mine && !theirs) {
        continue;
      }
      for (const v of c.values) {
        names.set(v, mine ? `port "${c.otherPort}" of agent "${c.otherAgent}"` : `port "${c.port}" of agent "${c.agent}"`);
      }
    }
    return names;
  };
  const was = involving((parse(before).toJS() ?? {}) as QuvmConfig);
  for (const [value, where] of involving((after.toJS() ?? {}) as QuvmConfig)) {
    if (!was.has(value)) {
      throw new Error(
        `enum value "${value}" is already a value of ${where} — both enumerations are generated into one package, where a value name can exist once (quick-uvm refuses the configuration). Give it another name, for example ${agent.toUpperCase()}_${value}`
      );
    }
  }
}

/**
 * Edits one field of an agent port; a default value deletes the key.
 *
 * Two QuickUVM couplings are enforced here rather than at generate time:
 *   - an OPEN-DRAIN line needs `pullup: true`. With no pullup it floats to X the
 *     moment every driver releases, and every downstream sample is poisoned — the
 *     validator calls this out as "not a style preference". So enabling open_drain
 *     turns the pullup on with it, and taking the pullup off an open-drain port is
 *     refused.
 *   - `enum` / `type` / `packed_dims` / `struct` are EXCLUSIVE type specifiers, so
 *     setting one clears the others the editor authors (enum/type). packed_dims and
 *     struct are hand-written and are refused rather than silently dropped.
 *
 * A `constraint` is written WITHOUT its closing `;` (`constraintBody`): the
 * generator ends the statement itself, and one form in the file keeps a rule
 * retyped with or without the semicolon from being an edit. A value that is the
 * one the port already has is no edit at all — the
 * ORIGINAL text comes back, so retyping the same rule with a semicolon does not
 * re-serialise a hand-formatted file.
 */
export function setAgentPortField(
  text: string,
  agent: string,
  port: string,
  field: PortField,
  value: string | boolean | Record<string, number> | undefined,
  /** `composedChild`: the file is a block config composed into a parent bench,
   *  where each agent has its own package whatever this file's `layout` says
   *  — the enum wall then looks inside one agent only (the host knows; a
   *  mutation is text -> text). `rtlWidth`: the bits of the DUT's port, where the
   *  model knows them */
  opts: { composedChild?: boolean; rtlWidth?: number | null } = {}
): string {
  if (field === "constraint" && typeof value === "string") {
    value = constraintBody(value);
  }
  const doc = parse(text);
  const found = findPort(doc, agent, port);
  if (!found) {
    throw new Error(`port "${port}" does not exist on agent "${agent}"`);
  }
  const p = found.map;
  const empty =
    value === undefined ||
    value === "" ||
    (typeof value === "object" && Object.keys(value).length === 0);
  const refused = portFieldRefusal(found.kind, port, field, empty ? undefined : value, p);
  if (refused) {
    throw new Error(refused);
  }

  if (field === "open_drain") {
    if (value === true) {
      if ((p.get("width") ?? 1) !== 1) {
        throw new Error(
          `port "${port}": open drain is 1-bit only — per-bit on a vector needs a generate loop; declare one port per line`
        );
      }
      p.set("open_drain", true);
      p.set("pullup", true); // an open-drain line with no pullup floats to X
    } else {
      p.delete("open_drain");
      if (found.kind === "inouts") {
        p.delete("pullup"); // came with it; an output's says what the line reads released
      }
    }
    return namesGuarded(text, textOrOriginal(text, doc));
  }
  if (field === "pullup") {
    if (value !== true && found.kind === "inouts" && p.get("open_drain") === true) {
      throw new Error(
        `port "${port}" is open-drain: without a pullup the line floats to X when every driver releases — the pullup is not optional here`
      );
    }
    if (value === true) {
      p.set("pullup", true);
    } else {
      p.delete("pullup");
    }
    return namesGuarded(text, textOrOriginal(text, doc));
  }
  if (field === "enum" || field === "type") {
    for (const hand of ["packed_dims", "struct"] as const) {
      if (p.get(hand) !== undefined && !empty) {
        throw new Error(
          `port "${port}" already has \`${hand}\` — enum/type/packed_dims/struct are mutually exclusive; remove it from the YAML first`
        );
      }
    }
    // `width: 1` is written next to a `type:` only (`setAgentPortWidth`): without
    // it the generators do not agree on how wide the port is
    const untype = (): void => {
      if (p.delete("type") && p.get("width") === 1) {
        p.delete("width");
      }
    };
    if (empty) {
      if (field === "type") {
        untype();
      } else {
        p.delete(field);
      }
    } else {
      if (field === "enum") {
        const was = p.toJS(doc) as QuvmPort & { enum?: unknown };
        const bad = enumProblem({ width: was.width, enum: value });
        // (one that was refused already is repaired a name at a time)
        if (bad && !enumProblem(was)) {
          throw new Error(`port "${port}": ${enumWhy(bad)}`);
        }
        untype(); // exclusive specifiers
        const node = doc.createNode(value) as YAMLMap;
        node.flow = true; // `enum: { IDLE: 0, BUSY: 1 }`
        for (const pair of node.items) {
          // `ON` / `OFF` / `YES` / `NO` are legal labels and YAML 1.1 booleans
          if (isScalar(pair.key) && typeof pair.key.value === "string" && yaml11Misread(pair.key.value)) {
            pair.key.type = Scalar.QUOTE_DOUBLE;
          }
        }
        p.set("enum", node);
        const had = new Set(Object.keys((was.enum as object | null | undefined) ?? {}));
        assertEnumNoClass(
          configOf(doc),
          agent,
          port,
          Object.keys(value as object).filter((n) => !had.has(n)),
          opts.composedChild === true
        );
        assertNoNewEnumClash(text, doc, agent, port, opts.composedChild === true);
      } else {
        const was = p.get("type");
        if (was === value) {
          return text; // the same type again: its width is the user's
        }
        p.delete("enum");
        p.set("type", value);
        const old = builtinType(was);
        const now = builtinType(value);
        const width = p.get("width");
        if (now && p.get("width_param") === undefined) {
          const clash = typeWidthClash({ type: value as string, width: width as number });
          if (width === undefined) {
            if (now.ranged) {
              p.set("width", now.bits);
            } else if (!old && widthDisputed(value)) {
              p.set("width", 1); // the port's own until now
            }
          } else if (now.ranged ? width === 1 || (old?.ranged && width === old.bits) : false) {
            p.set("width", now.bits); // 1 is the default, the old range's was the type's
          } else if (clash && (width === old?.bits || opts.rtlWidth === now.bits)) {
            p.set("width", now.bits);
          } else if (clash && !typeWidthClash({ type: was as string, width: width as number })) {
            throw new Error(
              `port "${port}": \`${String(value)}\` is ${now.bits} bit${now.bits === 1 ? "" : "s"} and the port's width is ${clash.width} — write a type of ${clash.width} bits, for example \`logic [${clash.width - 1}:0]\`, or correct the width first`
            );
          }
        }
      }
    }
    return namesGuarded(text, textOrOriginal(text, doc));
  }
  if (field === "constraint" && (empty ? !p.has("constraint") : p.get("constraint") === value)) {
    return text;
  }
  // randomize defaults to true; constraint has no default
  if (empty || (field === "randomize" && value === true)) {
    p.delete(field);
  } else {
    p.set(field, field === "constraint" && typeof value === "string" ? stringNode(value) : value);
  }
  return namesGuarded(text, netsGuarded(text, textOrOriginal(text, doc), opts));
}

// -------------------------------------- multi-clock domains (docs/07 line 3, P4)

/** the lists whose entries may name a clock domain (`clock: <name>`) */
const CLOCK_USERS = [
  ["agents", "agent"],
  ["reset", "reset domain"],
  ["probes", "probe"],
] as const;

/** `clock: <from>` of the agents, the reset domains and the probes becomes
 *  `clock: <to>` */
function retargetClock(doc: Document, from: string, to: string): void {
  for (const [key] of CLOCK_USERS) {
    const list = doc.getIn([key]);
    if (isSeq(list)) {
      for (const entry of list.items) {
        if (isMap(entry) && entry.get("clock") === from) {
          entry.set("clock", to);
        }
      }
    }
  }
}

function assertDomainName(what: string, name: unknown): void {
  if (typeof name !== "string" || !isSvName(name)) {
    throw new Error(`"${String(name)}" cannot name a ${what}: not a SystemVerilog identifier, or a reserved word`);
  }
}

/**
 * The name of the first domain when the single clock becomes a list: under a
 * list every clock is connected to the DUT port of its own name, so it is the
 * PORT the mapping connects — `dut.clock` — and not the mapping's `name`, which
 * since quick-uvm 1.9.0 names the clock's net only. Next to a reset LIST and
 * with `dut.clock` left at the default the generator connects the port named
 * like the clock; a combinational DUT connects none.
 */
function firstDomainName(doc: Document): string {
  const port = doc.getIn(["dut", "clock"]);
  if (yes(configOf(doc).dut?.combinational)) {
    return singleClockName(doc);
  }
  if (typeof port === "string" && port && port !== "clk") {
    return port;
  }
  return isSeq(doc.getIn(["reset"])) ? singleClockName(doc) : "clk";
}

/**
 * Keeps the DUT port the SINGLE clock is connected to over an edit that turns the
 * reset into a list, or back: next to a reset list and with `dut.clock` at its
 * default the port follows the clock's NAME, next to a mapping it is `dut.clock`
 * — so the edit moved a named clock to another port of the DUT, without a word
 * (`.clk(core)` became `.core(core)`; quick-uvm's `dut_clock_ports`). `was` is
 * `firstDomainName` before the edit. A port `clk` next to a reset list is the
 * default, which no `dut.clock` can say: there the clock gives its name up.
 */
function keepClockPort(doc: Document, was: string): void {
  const clock = doc.getIn(["clock"]);
  if (isSeq(clock) || !isMap(doc.getIn(["dut"])) || firstDomainName(doc) === was) {
    return;
  }
  if (was !== "clk") {
    doc.setIn(["dut", "clock"], was);
  } else if (isMap(clock)) {
    retargetClock(doc, singleClockName(doc), "clk");
    clock.delete("name");
    if (clock.items.length === 0) {
      doc.deleteIn(["clock"]);
    }
  }
}

function singleClockName(doc: Document): string {
  const clock = doc.getIn(["clock"]);
  if (isMap(clock) && typeof clock.get("name") === "string") {
    return String(clock.get("name"));
  }
  const dutClock = doc.getIn(["dut", "clock"]);
  return typeof dutClock === "string" && dutClock ? dutClock : "clk";
}

export type ClockField = "name" | "period" | "unit" | "source" | "drive_offset_pct";

/**
 * Adds a clock DOMAIN (docs/07 P4). The first add converts the `clock:` mapping into
 * a LIST — a deliberate mode switch (a list engages per-domain nets/clkgen, and a
 * 1-element list is NOT a mapping) — carrying the mapping's fields into the first
 * domain named after the current single clock. A later add appends. Throws on a
 * duplicate domain name (QuickUVM keys domains by name).
 */
export function addClockDomain(text: string, name: string): string {
  assertDomainName("clock domain", name);
  const doc = parse(text);
  const clock = doc.getIn(["clock"]);
  if (isSeq(clock)) {
    for (const d of clock.items) {
      if (isMap(d) && d.get("name") === name) {
        throw new Error(`clock domain "${name}" already exists`);
      }
    }
    const node = doc.createNode({ name }) as YAMLMap;
    node.flow = true;
    clock.add(node);
    return takenIntoUse(text, netsGuarded(text, compGuarded(text, serialize(doc))));
  }
  // mapping (or absent) -> a two-domain list: the existing single clock + the new one
  const first: Record<string, unknown> = { name: firstDomainName(doc) };
  // under a mapping an agent (a probe, …) may name the clock's own name
  const net = isMap(clock) ? clock.get("name") : undefined;
  retargetClock(doc, typeof net === "string" && net ? net : "clk", String(first.name));
  if (isMap(clock)) {
    for (const key of ["period", "unit", "source", "drive_offset_pct"]) {
      const v = clock.get(key);
      if (v !== undefined) {
        first[key] = v;
      }
    }
  }
  if (first.name === name) {
    throw new Error(`clock domain "${name}" already exists`);
  }
  const seq = doc.createNode([first, { name }]) as YAMLSeq;
  for (const item of seq.items) {
    (item as YAMLMap).flow = true;
  }
  doc.setIn(["clock"], seq);
  return takenIntoUse(text, netsGuarded(text, compGuarded(text, serialize(doc))));
}

/**
 * Removes a clock domain from the list. Removing the domain an agent SAMPLES is
 * refused — QuickUVM rejects an agent `clock:` naming an undeclared domain, so the
 * op would produce a config that no longer generates (the same cascade rule as the
 * responder/coverage slices). Removing the last domain is refused too: collapse to a
 * single clock instead. No-op (byte-identical) on an unknown domain or a mapping.
 */
export function removeClockDomain(text: string, name: string): string {
  const doc = parse(text);
  const clock = doc.getIn(["clock"]);
  if (!isSeq(clock)) {
    return text;
  }
  const idx = clock.items.findIndex((d) => isMap(d) && d.get("name") === name);
  if (idx < 0) {
    return text;
  }
  if (clock.items.length <= 1) {
    throw new Error(
      `"${name}" is the only clock domain — collapse to a single clock instead of removing it`
    );
  }
  const users = CLOCK_USERS.flatMap(([key, what]) => {
    const list = doc.getIn([key]);
    return isSeq(list)
      ? list.items.flatMap((a) => (isMap(a) && a.get("clock") === name ? [`${what} ${String(a.get("name"))}`] : []))
      : [];
  });
  if (users.length) {
    throw new Error(`clock domain "${name}" is used by ${users.join(", ")} — reassign first`);
  }
  clock.delete(idx);
  // a clock the bench drives must be left: a `source: dut` one is an OUTPUT of
  // the DUT, and quick-uvm refuses it as `dut.clock`, and as the clock the
  // single reset is released on — the first of the list
  const at = clock.items.findIndex((d) => isMap(d) && typeof d.get("name") === "string" && d.get("source") !== "dut");
  if (at < 0) {
    throw new Error(`"${name}" is the only clock the bench drives — the ones left are the DUT's outputs`);
  }
  const driven = clock.items[at] as YAMLMap;
  if (at > 0 && idx === 0 && !isSeq(doc.getIn(["reset"]))) {
    clock.items.splice(at, 1);
    clock.items.unshift(driven);
  }
  // `dut.clock` must name one of the listed clocks (quick-uvm 1.9.0)
  if (doc.getIn(["dut", "clock"]) === name) {
    doc.setIn(["dut", "clock"], driven.get("name"));
  }
  return lateGuarded(text, serialize(doc));
}

/** Edits a clock domain's field. Works on a LIST domain (by name) or the single
 *  MAPPING (any name matches it). A default value deletes the key. */
export function setClockDomainField(
  text: string,
  name: string,
  field: ClockField,
  value: string | number | undefined,
  /** `composedChild`: a block another bench composes — a combinational one
   *  generates no clock there (`clocksWithoutHalf`) */
  opts: { composedChild?: boolean } = {}
): string {
  const doc = parse(text);
  let clock = doc.getIn(["clock"]);
  // a file without a `clock:` block has the default clock, and the panel shows
  // it with its fields: the block is made for the first value that is not a default
  const made = clock === undefined || clock === null;
  if (made) {
    doc.setIn(["clock"], doc.createNode({}));
    clock = doc.getIn(["clock"]);
  }
  const target = isSeq(clock)
    ? clock.items.find((d) => isMap(d) && d.get("name") === name)
    : isMap(clock)
      ? clock
      : undefined;
  if (!isMap(target)) {
    throw new Error(`clock domain "${name}" does not exist`);
  }
  // `name` is required on a list domain (QuickUVM keys by it); refuse emptying it
  if (field === "name") {
    if (value === undefined || value === "") {
      throw new Error("the clock domain's name is required");
    }
    assertDomainName("clock domain", value);
    if (isSeq(clock)) {
      for (const d of clock.items) {
        if (d !== target && isMap(d) && d.get("name") === value) {
          throw new Error(`clock domain "${value}" already exists`);
        }
      }
    }
  }
  if (field === "source" && value === "dut" && target.get("source") !== "dut") {
    const problem = dutClockProblem(configOf(doc), name);
    if (problem) {
      throw new Error(`the DUT cannot be the source of the clock "${name}": ${dutClockWhy(problem)}`);
    }
  }
  const defaults: Record<ClockField, string | number> = {
    name: "",
    period: 10,
    unit: "ns",
    source: "tb",
    drive_offset_pct: 20,
  };
  if (field !== "name" && (value === undefined || value === "" || value === defaults[field])) {
    target.delete(field);
  } else {
    const was = target.get("name");
    target.set(field, value);
    if (field === "name") {
      // what names the clock follows it, or quick-uvm refuses the file: the
      // agents, the reset domains, the probes — and `dut.clock`, which under a
      // list must be one of the listed names (under a mapping it is the port)
      retargetClock(doc, typeof was === "string" && was ? was : "clk", String(value));
      if (isSeq(clock) && doc.getIn(["dut", "clock"]) === was) {
        doc.setIn(["dut", "clock"], value);
      }
    }
  }
  if (made && target.items.length === 0) {
    return text;
  }
  return takenIntoUse(text, netsGuarded(text, textOrOriginal(text, doc), opts));
}

/**
 * The DUT port the SINGLE clock is connected to (`dut.clock`). Under a list each
 * clock is connected to the port of its own name: there the domain is renamed.
 */
export function setDutClock(text: string, port: string): string {
  const doc = parse(text);
  if (isSeq(doc.getIn(["clock"]))) {
    throw new Error("under a list of clock domains each clock is connected to the DUT port of its own name — rename the domain");
  }
  if (!isMap(doc.getIn(["dut"]))) {
    throw new Error("the configuration names no DUT");
  }
  assertDomainName("clock port", port);
  if (dutClockPorts(configOf(doc))[0] === port) {
    return text;
  }
  setNameIn(doc, ["dut", "clock"], port);
  keepClockPort(doc, port);
  return takenIntoUse(text, netsGuarded(text, textOrOriginal(text, doc)));
}

/**
 * Collapses a ONE-element clock list back into a mapping (the single-clock mode).
 * Refused with >1 domain — that would drop domains — and a byte-identical no-op on a
 * mapping. The mapping carries no `name` (there it would be the clock's NET in
 * tb_top, since quick-uvm 1.9.0): under a list the domain's name is the DUT's
 * clock PORT, so it goes to `dut.clock` when that says otherwise. Under a mapping
 * without a name the one declared clock is `clk`, so every `clock:` that named the domain — an
 * agent's, a reset-list entry's, a probe's — goes too (each would be refused:
 * "names clock 'x', which is not a declared clock (clk)"; review finding).
 */
export function collapseClocks(text: string): string {
  const doc = parse(text);
  const clock = doc.getIn(["clock"]);
  if (!isSeq(clock)) {
    return text;
  }
  if (clock.items.length !== 1) {
    throw new Error("collapsing needs exactly one clock domain");
  }
  const only = clock.items[0];
  if (!isMap(only)) {
    return text;
  }
  const map: Record<string, unknown> = {};
  const dutClock = doc.getIn(["dut", "clock"]) ?? "clk"; // quick-uvm's default port
  let portName: string | null = null;
  let domain: string | null = null;
  for (const item of only.items) {
    const key = String(item.key);
    if (key === "name") {
      const v = String(isScalar(item.value) ? item.value.value : item.value);
      domain = v;
      if (v !== "" && v !== dutClock && isMap(doc.get("dut"))) {
        portName = v;
      }
      continue;
    }
    map[key] = item.value;
  }
  doc.setIn(["clock"], doc.createNode(map));
  if (portName) {
    doc.setIn(["dut", "clock"], portName);
  }
  if (domain) {
    const dropClockOf = (path: string[]): void => {
      const list = doc.getIn(path);
      if (!isSeq(list)) {
        return;
      }
      for (const entry of list.items) {
        if (isMap(entry) && entry.get("clock") === domain) {
          entry.delete("clock");
        }
      }
    };
    dropClockOf(["agents"]);
    dropClockOf(["reset"]); // a reset LIST's entries
    dropClockOf(["probes"]);
  }
  return serialize(doc);
}

// -------------------------------------- multi-reset domains (docs/07 line 3, P4b)

export type ResetField = "name" | "active_low" | "clock" | "external";

/**
 * Adds a reset DOMAIN. Like the clock union, the first add converts the `reset:`
 * mapping into a LIST — but resets carry an extra invariant clocks do not: under a
 * list `dut.reset` names a declared DOMAIN (not a port), so the first domain is named
 * after the current `dut.reset` to keep that binding valid.
 *
 * `external: true` on the single mapping is DROPPED by the conversion, and that is
 * lossless: under a list quick-uvm's tb_top declares and drives every domain's
 * reset net itself (one generated `initial` block per domain — probed on 1.1.0),
 * which is exactly what `external: true` means on the mapping. The list entry
 * schema has no `external` key because it is always the case there.
 *
 * Refused when an AGENT declares the `dut.reset` port (the agent-driven reset):
 * under a list the domain is a tb_top net of that name, and quick-uvm rejects
 * the agent port that collides with it ("collides with a clock/reset net of the
 * same name"). The user takes the port out of the agent first, deliberately.
 */
export function addResetDomain(text: string, name: string): string {
  assertDomainName("reset domain", name);
  const doc = parse(text);
  const reset = doc.getIn(["reset"]);
  if (isSeq(reset)) {
    for (const d of reset.items) {
      if (isMap(d) && d.get("name") === name) {
        throw new Error(`reset domain "${name}" already exists`);
      }
    }
    const node = doc.createNode({ name }) as YAMLMap;
    node.flow = true;
    reset.add(node);
    return takenIntoUse(text, compGuarded(text, serialize(doc)));
  }
  const dutReset = doc.getIn(["dut", "reset"]);
  const firstName =
    typeof dutReset === "string" && dutReset ? dutReset : "rst_n";
  if (firstName === name) {
    throw new Error(`reset domain "${name}" already exists`);
  }
  if (agentDeclaresPort(doc, firstName)) {
    throw new Error(
      `the reset "${firstName}" is driven by an agent (it is one of its ports); a reset domain list makes it a testbench-top net of the same name, which quick-uvm refuses — remove the port from the agent first`
    );
  }
  const first: Record<string, unknown> = { name: firstName };
  if (isMap(reset) && reset.get("active_low") !== undefined) {
    first.active_low = reset.get("active_low");
  }
  const seq = doc.createNode([first, { name }]) as YAMLSeq;
  for (const item of seq.items) {
    (item as YAMLMap).flow = true;
  }
  const port = firstDomainName(doc);
  doc.setIn(["reset"], seq);
  keepClockPort(doc, port);
  // `dut.reset` now selects a DOMAIN; it already reads `firstName`, so the binding
  // survives the mode switch unchanged
  return takenIntoUse(text, compGuarded(text, serialize(doc)));
}

/**
 * Declares the single reset as a ONE-entry domain list (docs/08 R24): under a
 * clock LIST only a list entry says which clock the reset's release follows.
 * (quick-uvm 1.1.0's multi-domain path also read only a reset list or
 * `external: true`, and generated NO reset for the plain mapping, exit 0; every
 * supported quick-uvm infers it.) The entry is named after
 * `dut.reset` and carries the mapping's polarity. No-op (the same text) on a
 * list, and without a `dut.reset`. Like `addResetDomain`: `external: true` on
 * the mapping is DROPPED, losslessly (under a list tb_top declares and drives
 * every domain's reset — the entry schema has no such key because it is always
 * the case), and an AGENT-driven reset (the port is one of an agent's ports)
 * is refused — the domain would be a tb_top net of the same name.
 */
export function resetAsList(text: string): string {
  const doc = parse(text);
  const reset = doc.getIn(["reset"]);
  const dutReset = doc.getIn(["dut", "reset"]);
  if (isSeq(reset) || typeof dutReset !== "string" || !dutReset) {
    return text;
  }
  if (agentDeclaresPort(doc, dutReset)) {
    throw new Error(
      `the reset "${dutReset}" is driven by an agent (it is one of its ports); a reset domain list makes it a testbench-top net of the same name, which quick-uvm refuses — remove the port from the agent first`
    );
  }
  const first: Record<string, unknown> = { name: dutReset };
  if (isMap(reset) && reset.get("active_low") !== undefined) {
    first.active_low = reset.get("active_low");
  }
  const seq = doc.createNode([first]) as YAMLSeq;
  (seq.items[0] as YAMLMap).flow = true;
  const port = firstDomainName(doc);
  doc.setIn(["reset"], seq);
  keepClockPort(doc, port);
  return compGuarded(text, serialize(doc));
}

/**
 * Removes a reset domain. Refused when an agent is gated by it, when it is the one
 * `dut.reset` binds (that would leave the DUT's reset port pointing at nothing), or
 * when it is the last one — QuickUVM rejects each of those.
 */
export function removeResetDomain(text: string, name: string): string {
  const doc = parse(text);
  const reset = doc.getIn(["reset"]);
  if (!isSeq(reset)) {
    return text;
  }
  const idx = reset.items.findIndex((d) => isMap(d) && d.get("name") === name);
  if (idx < 0) {
    return text;
  }
  if (reset.items.length <= 1) {
    throw new Error(
      `"${name}" is the only reset domain — collapse to a single reset instead of removing it`
    );
  }
  if (doc.getIn(["dut", "reset"]) === name) {
    throw new Error(
      `"${name}" is the domain bound to the DUT's reset port (dut.reset) — bind another one first`
    );
  }
  const users = (doc.getIn(["agents"]) as YAMLSeq | undefined)?.items?.filter(
    (a) => isMap(a) && a.get("reset") === name
  );
  if (users && users.length) {
    const who = users.map((a) => (a as YAMLMap).get("name")).join(", ");
    throw new Error(
      `reset domain "${name}" is used by agent(s) ${who} — reassign them first`
    );
  }
  reset.delete(idx);
  return serialize(doc);
}

/**
 * Edits a reset domain's field (list domain by name, or the single mapping). A
 * RENAME cascades: `dut.reset` and every agent gated by the domain follow it, because
 * both must name a declared domain. A domain's `clock:` must name a declared clock
 * domain — the caller offers only those.
 */
export function setResetDomainField(
  text: string,
  name: string,
  field: ResetField,
  value: string | boolean | undefined
): string {
  const doc = parse(text);
  let reset: unknown = doc.getIn(["reset"]);
  const isList = isSeq(reset);
  const domains = isList ? (reset as YAMLSeq) : undefined;
  if (!isList && !isMap(reset)) {
    // An ALL-DEFAULT single reset writes no `reset:` block at all (setDut deletes it),
    // so the mapping has to be created before the first deviation can be recorded —
    // otherwise the panel's polarity/external rows would throw on a fresh bench.
    doc.setIn(["reset"], doc.createNode({}));
    reset = doc.getIn(["reset"]);
  }
  const target = domains
    ? domains.items.find((d) => isMap(d) && d.get("name") === name)
    : isMap(reset)
      ? reset
      : undefined;
  if (!isMap(target)) {
    throw new Error(`reset domain "${name}" does not exist`);
  }
  if (field === "name") {
    if (typeof value !== "string" || !value) {
      throw new Error("the reset domain's name is required");
    }
    assertDomainName("reset domain", value);
    if (domains) {
      for (const d of domains.items) {
        if (d !== target && isMap(d) && d.get("name") === value) {
          throw new Error(`reset domain "${value}" already exists`);
        }
      }
    }
    target.set("name", value);
    // the two references that MUST name a declared domain follow the rename
    if (doc.getIn(["dut", "reset"]) === name) {
      doc.setIn(["dut", "reset"], value);
    }
    const agents = doc.getIn(["agents"]);
    if (isSeq(agents)) {
      for (const a of agents.items) {
        if (isMap(a) && a.get("reset") === name) {
          a.set("reset", value);
        }
      }
    }
    return takenIntoUse(text, serialize(doc));
  }
  if (field === "external" && isList) {
    // the LIST entry schema is {name, active_low, clock} — QuickUVM rejects `external`
    throw new Error(
      "`external` exists only on the SINGLE reset (the mapping); the entries of a domain list do not have the key"
    );
  }
  // the default is PER FIELD: active_low defaults to TRUE, external to FALSE — one
  // shared "falsy means default" test would delete `active_low: false`, the very
  // deviation the user asked for
  const isDefault =
    value === undefined ||
    value === "" ||
    (field === "active_low" ? value === true : value === false);
  if (field === "active_low" && value === false && !domains && doc.getIn(["dut", "reset"]) === "") {
    // quick-uvm 1.9.0 refuses the polarity of a reset the DUT does not have
    throw new Error("the DUT has no reset (`dut.reset` is empty), so there is no polarity to set");
  }
  if (field === "external" && value === true) {
    const why = externalBlocker(doc);
    if (why) {
      throw new Error(`the testbench top cannot drive this reset: ${why}`);
    }
  }
  if (field === "clock" && typeof value === "string" && value && target.get("clock") !== value) {
    const why = resetOnDutClock(configOf(doc), value);
    if (why) {
      throw new Error(`reset domain "${name}": ${why}`);
    }
  }
  // the no-op invariant: nothing to change => the ORIGINAL text, byte-identical
  // (no re-serialisation, no phantom WorkspaceEdit — and the `{}` created above
  // for a fresh bench is never written)
  const cur = target.get(field);
  if (isDefault ? cur === undefined : cur === value) {
    return text;
  }
  if (isDefault) {
    target.delete(field);
  } else {
    target.set(field, value);
  }
  // an emptied single mapping is dead decoration
  if (!isList && isMap(reset) && reset.items.length === 0) {
    doc.deleteIn(["reset"]);
  }
  return serialize(doc);
}

/**
 * Declares that the DUT has NO reset port: `dut.reset: ''`, and the single-reset
 * mapping (polarity / externality of a port that is no longer there) goes with
 * it. The repair of `reset-undriven` where the testbench top cannot be the
 * answer — `dut.reset` (often just the generator's `rst_n` default) names a
 * port the DUT does not have, or an agent drives the reset through `reset_port`.
 * Refused under a reset domain LIST (`dut.reset` must name a domain there).
 * A no-op returns the original text.
 */
export function clearDutReset(text: string): string {
  const doc = parse(text);
  const resetNode = doc.getIn(["reset"], true);
  if (isSeq(resetNode)) {
    throw new Error(
      "under a reset domain list `dut.reset` must name one of the domains — collapse the list to a single reset first"
    );
  }
  const dropMapping = resetNode !== undefined && !isAlias(resetNode);
  if (doc.getIn(["dut", "reset"]) === "" && !dropMapping) {
    return text;
  }
  doc.setIn(["dut", "reset"], "");
  if (dropMapping) {
    doc.deleteIn(["reset"]);
  }
  return serialize(doc);
}

/** Collapses a ONE-element reset list back into the single mapping. The domain's
 *  name becomes `dut.reset` (a port name again), and a `clock:` gate is dropped —
 *  the single mapping has no such key. The mapping gets `external: true`: under
 *  the list tb_top drove the reset, and a mapping without it would hand the reset
 *  to an agent that does not declare the port (see `resetNeedsExternal`). */
export function collapseResets(text: string): string {
  const doc = parse(text);
  const reset = doc.getIn(["reset"]);
  if (!isSeq(reset)) {
    return text;
  }
  if (reset.items.length !== 1) {
    throw new Error("collapsing needs exactly one reset domain");
  }
  const only = reset.items[0];
  if (!isMap(only)) {
    return text;
  }
  const name = only.get("name");
  const map: Record<string, unknown> = {};
  if (only.get("active_low") !== undefined) {
    map.active_low = only.get("active_low");
  }
  if (typeof name === "string" && name) {
    setNameIn(doc, ["dut", "reset"], name); // back to a PORT name
  }
  // an agent's `reset:` selects a domain — meaningless without a list
  const agents = doc.getIn(["agents"]);
  if (isSeq(agents)) {
    for (const a of agents.items) {
      if (isMap(a)) {
        a.delete("reset");
      }
    }
  }
  if (resetNeedsExternal(doc)) {
    map.external = true;
  }
  const port = firstDomainName(doc);
  if (Object.keys(map).length) {
    doc.setIn(["reset"], doc.createNode(map));
  } else {
    doc.deleteIn(["reset"]);
  }
  keepClockPort(doc, port);
  return serialize(doc);
}

// ----------------------------- rich functional coverage (docs/07 line 3, P3b)

/**
 * Locate an `analysis.coverage` entry for `agent`, in either form (a bare string or
 * a rich mapping). Returns the sequence and the index, or null.
 */
function findCoverageEntry(
  doc: Document,
  agent: string
): { seq: YAMLSeq; idx: number } | null {
  const seq = doc.getIn(["analysis", "coverage"]);
  if (!isSeq(seq)) {
    return null;
  }
  const idx = seq.items.findIndex((i) =>
    isMap(i) ? i.get("agent") === agent : String(i) === agent
  );
  return idx < 0 ? null : { seq, idx };
}

/** The rich mapping for `agent`, or throw — every op below edits in place, so the
 *  hand-written keys it does not manage (illegal_bins, transitions, cross bins…)
 *  are never rewritten away. */
function richCoverage(doc: Document, agent: string): YAMLMap {
  const found = findCoverageEntry(doc, agent);
  const entry = found && found.seq.get(found.idx);
  if (!isMap(entry)) {
    throw new Error(`agent "${agent}" has no rich coverage model`);
  }
  return entry;
}

/**
 * Turns a BARE coverage entry (`coverage: [cmd]`, pure env routing) into a RICH one
 * (`{agent: cmd, coverpoints: [{field, bins: []}]}`, which also generates covergroup
 * content). QuickUVM requires at least one coverpoint in a rich model, so the first
 * one is created with the entry — an empty rich model would not validate.
 */
export function upgradeCoverage(text: string, agent: string, field: string): string {
  const doc = parse(text);
  const found = findCoverageEntry(doc, agent);
  if (!found) {
    throw new Error(`agent "${agent}" has no coverage entry`);
  }
  if (isMap(found.seq.get(found.idx))) {
    throw new Error(`agent "${agent}" already has a rich coverage model`);
  }
  const node = doc.createNode({
    agent,
    coverpoints: [{ field, bins: [] }],
  }) as YAMLMap;
  found.seq.set(found.idx, node);
  return namesGuarded(text, coverageGuarded(text, serialize(doc)));
}

/** Turns a rich model back into a bare agent name (keeps the routing, drops the
 *  covergroup content). Idempotent on an already-bare entry. */
export function downgradeCoverage(text: string, agent: string): string {
  const doc = parse(text);
  const found = findCoverageEntry(doc, agent);
  if (!found || !isMap(found.seq.get(found.idx))) {
    return text; // byte-identical no-op
  }
  found.seq.set(found.idx, doc.createNode(agent));
  return serialize(doc);
}

/** Adds a coverpoint on `field`. Throws on a duplicate — QuickUVM gives each field
 *  exactly one coverpoint. */
export function addCoverpoint(text: string, agent: string, field: string): string {
  const doc = parse(text);
  const entry = richCoverage(doc, agent);
  const cps = entry.get("coverpoints");
  const seq = isSeq(cps) ? cps : (doc.createNode([]) as YAMLSeq);
  for (const cp of seq.items) {
    if (isMap(cp) && cp.get("field") === field) {
      throw new Error(`field "${field}" already has a coverpoint`);
    }
  }
  seq.add(doc.createNode({ field, bins: [] }));
  if (!isSeq(cps)) {
    entry.set("coverpoints", seq);
  }
  return serialize(doc);
}

/**
 * Removes a coverpoint AND every cross that referenced it — QuickUVM refuses a cross
 * naming a field that is not a declared coverpoint, so leaving them would produce a
 * config that no longer generates. Removing the LAST coverpoint is refused: a rich
 * model needs at least one (downgrade to a bare entry instead).
 */
export function removeCoverpoint(text: string, agent: string, field: string): string {
  const doc = parse(text);
  const entry = richCoverage(doc, agent);
  const cps = entry.get("coverpoints");
  if (!isSeq(cps)) {
    return text;
  }
  const idx = cps.items.findIndex((c) => isMap(c) && c.get("field") === field);
  if (idx < 0) {
    return text; // byte-identical no-op
  }
  if (cps.items.length === 1) {
    throw new Error(
      `"${field}" is the only coverpoint — a rich model needs at least one (switch the entry to the simple form)`
    );
  }
  cps.delete(idx);
  const crosses = entry.get("crosses");
  if (isSeq(crosses)) {
    for (let i = crosses.items.length - 1; i >= 0; i--) {
      const c = crosses.items[i];
      const fields = isSeq(c)
        ? c.items.map((x) => String(x))
        : isMap(c) && isSeq(c.get("fields"))
          ? (c.get("fields") as YAMLSeq).items.map((x) => String(x))
          : [];
      if (fields.includes(field)) {
        crosses.delete(i);
      }
    }
    if (crosses.items.length === 0) {
      entry.delete("crosses");
    }
  }
  return serialize(doc);
}

/** Adds/replaces a named bin on a coverpoint. `spec` is one of the three legal
 *  value forms; the other two are deleted so exactly one survives. */
export function setCoverageBin(
  text: string,
  agent: string,
  field: string,
  binName: string,
  spec: { value?: number; range?: [number, number]; values?: number[] }
): string {
  const doc = parse(text);
  const entry = richCoverage(doc, agent);
  const config = configOf(doc);
  const bad = binProblem(
    (Array.isArray(config.agents) ? config.agents : []).find((a) => a?.name === agent),
    field,
    { name: binName, ...spec }
  );
  if (bad) {
    throw new Error(`bin "${binName}": ${coverpointWhy(field, bad)}`);
  }
  const cps = entry.get("coverpoints");
  if (!isSeq(cps)) {
    throw new Error(`agent "${agent}" has no coverpoints`);
  }
  const cp = cps.items.find((c) => isMap(c) && c.get("field") === field);
  if (!isMap(cp)) {
    throw new Error(`field "${field}" has no coverpoint`);
  }
  const bins = cp.get("bins");
  const seq = isSeq(bins) ? bins : (doc.createNode([]) as YAMLSeq);
  const payload: Record<string, unknown> = { name: binName };
  if (spec.value !== undefined) {
    payload.value = spec.value;
  } else if (spec.range) {
    payload.range = spec.range;
  } else {
    payload.values = spec.values ?? [];
  }
  const node = doc.createNode(payload) as YAMLMap;
  node.flow = true; // one line: `- { name: low, range: [0, 7] }`
  const idx = seq.items.findIndex((b) => isMap(b) && b.get("name") === binName);
  if (idx >= 0) {
    seq.set(idx, node);
  } else {
    seq.add(node);
  }
  if (!isSeq(bins)) {
    cp.set("bins", seq);
  }
  return serialize(doc);
}

/** Removes a named bin from a coverpoint. Idempotent. */
export function removeCoverageBin(
  text: string,
  agent: string,
  field: string,
  binName: string
): string {
  const doc = parse(text);
  const entry = richCoverage(doc, agent);
  const cps = entry.get("coverpoints");
  if (!isSeq(cps)) {
    return text;
  }
  const cp = cps.items.find((c) => isMap(c) && c.get("field") === field);
  if (!isMap(cp)) {
    return text;
  }
  const bins = cp.get("bins");
  if (!isSeq(bins)) {
    return text;
  }
  const idx = bins.items.findIndex((b) => isMap(b) && b.get("name") === binName);
  if (idx < 0) {
    return text; // byte-identical no-op
  }
  bins.delete(idx);
  return serialize(doc);
}

/** Adds a cross over >= 2 declared coverpoints (the plain field-list form). */
export function addCross(text: string, agent: string, fields: string[]): string {
  const doc = parse(text);
  const entry = richCoverage(doc, agent);
  const crosses = entry.get("crosses");
  const seq = isSeq(crosses) ? crosses : (doc.createNode([]) as YAMLSeq);
  const node = doc.createNode(fields) as YAMLSeq;
  node.flow = true; // one line: `- [wr, din]`
  seq.add(node);
  if (!isSeq(crosses)) {
    entry.set("crosses", seq);
  }
  return serialize(doc);
}

/** Removes a cross by its covergroup name (`<f1>_x_<f2>` or an explicit `name`). */
export function removeCross(text: string, agent: string, name: string): string {
  const doc = parse(text);
  const entry = richCoverage(doc, agent);
  const crosses = entry.get("crosses");
  if (!isSeq(crosses)) {
    return text;
  }
  const idx = crosses.items.findIndex((c) => {
    if (isSeq(c)) {
      return c.items.map((x) => String(x)).join("_x_") === name;
    }
    if (isMap(c)) {
      const explicit = c.get("name");
      if (explicit) {
        return String(explicit) === name;
      }
      const f = c.get("fields");
      return isSeq(f) && f.items.map((x) => String(x)).join("_x_") === name;
    }
    return false;
  });
  if (idx < 0) {
    return text; // byte-identical no-op
  }
  crosses.delete(idx);
  if (crosses.items.length === 0) {
    entry.delete("crosses");
  }
  return serialize(doc);
}

/** Sets the covergroup closure target (`option.goal`, a percent 1..100); empty
 *  deletes it. */
export function setCoverageGoal(
  text: string,
  agent: string,
  goal: number | undefined
): string {
  const doc = parse(text);
  const entry = richCoverage(doc, agent);
  if (goal === undefined) {
    entry.delete("goal");
  } else {
    if (!Number.isInteger(goal) || goal < 1 || goal > 100) {
      throw new Error("`goal` is a percentage between 1 and 100");
    }
    entry.set("goal", goal);
  }
  return serialize(doc);
}

export type ScoreboardField =
  | "source"
  | "monitor"
  | "match"
  | "match_key"
  | "max_latency"
  // docs/07 P3 — nested: the windowed N:1 check and the predictor language
  | "window.boundary"
  | "window.length"
  | "reference_model.language";

/** Edits a field of a scoreboard (identified by name); throws if
 *  the scoreboard is missing (`setAgentPortWidth` is the precedent). The default
 *  value is deleted — `match=in_order` or an empty/undefined field — so that the YAML
 *  stays canonical, exactly like the omissions in `addScoreboard`. It does not force
 *  flow: the entry's existing style (flow or a hand-written block) stays. */
export function setScoreboardField(
  text: string,
  name: string,
  field: ScoreboardField,
  value: string | number | undefined
): string {
  let raw: string;
  try {
    // a value the key already has is no edit (serialising again would reformat
    // a hand-written file)
    raw = unchangedAsOriginal(text, setScoreboardFieldRaw(text, name, field, value));
  } catch (e) {
    // A window on a two-stream scoreboard is refused with "needs a SINGLE-stream
    // scoreboard" — on a composition a dead end, where single-stream is itself
    // refused: say the composition's reason instead.
    if (
      field.startsWith("window.") &&
      value !== undefined &&
      value !== "" &&
      /SINGLE-stream/.test(e instanceof Error ? e.message : "") &&
      subenvCount(parse(text)) > 0
    ) {
      throw new Error(compositionMessage([{ key: "", kind: "option", name, option: "a window" }]));
    }
    throw e;
  }
  // a composition's own walls first (a monitor taken away, an option set), then
  // the C predictor's — both on the RESULT
  const out = compGuarded(text, raw);
  if (out !== text) {
    assertCPredictors(parse(text), parse(out));
    // a port the other end of the comparison does not have (a match key, a
    // window's strobe): only what this edit brings
    const problem = (t: string): ScoreboardPortProblem | null => {
      const cfg = configOf(parse(t));
      const list: unknown = cfg.analysis?.scoreboards;
      return scoreboardPortProblem(cfg, mappings<QuvmScoreboard>(list).find((s) => s.name === name));
    };
    const now = problem(out);
    const was = problem(text);
    if (now && !(was && was.field === now.field && was.port === now.port)) {
      throw new Error(`scoreboard "${name}": ${scoreboardPortWhy(now)}`);
    }
  }
  return namesGuarded(text, out);
}

function setScoreboardFieldRaw(
  text: string,
  name: string,
  field: ScoreboardField,
  value: string | number | undefined
): string {
  // `source` is mandatory (A2): emptying it would produce an invalid scoreboard —
  // it is refused, as with the other configuration errors (the YAML is not corrupted)
  if (field === "source" && (value === undefined || value === "")) {
    throw new Error(`the source of scoreboard "${name}" is required`);
  }
  const doc = parse(text);
  const seq = doc.getIn(["analysis", "scoreboards"]);
  if (isSeq(seq)) {
    for (const item of seq.items) {
      if (!isMap(item) || item.get("name") !== name) {
        continue;
      }
      const empty = value === undefined || value === "";
      // --- nested fields (docs/07 P3): `window:` and `reference_model:` are
      // mappings, so an empty value removes the whole child rather than a key
      if (field === "reference_model.language") {
        // `sv` is the default: the mapping carries nothing and is dropped
        if (empty || value === "sv") {
          item.delete("reference_model");
        } else {
          const node = doc.createNode({ language: value }) as YAMLMap;
          node.flow = true;
          item.set("reference_model", node);
        }
        return serialize(doc);
      }
      if (field === "window.boundary" || field === "window.length") {
        const win = item.get("window");
        if (field === "window.boundary" && empty) {
          item.delete("window"); // no boundary, no window
          return serialize(doc);
        }
        // a window folds N samples into ONE verdict, which only a single-stream
        // scoreboard can absorb — QuickUVM refuses it with a monitor present
        if (item.get("monitor")) {
          throw new Error(
            `scoreboard "${name}": \`window\` needs a SINGLE-stream scoreboard (no \`monitor\`)`
          );
        }
        if (field === "window.length" && !isMap(win)) {
          throw new Error(`scoreboard "${name}" has no \`window\` to configure`);
        }
        if (isMap(win)) {
          if (empty) {
            if (!win.get("boundary")) {
              // a window with no boundary is no window (hand-written): its
              // length is all there is to reset, and the key goes with it
              item.delete("window");
              return serialize(doc);
            }
            return text; // clearing the length alone would leave an invalid window
          }
          win.set(field === "window.boundary" ? "boundary" : "length", value);
        } else {
          // creating it: BOTH fields are required by QuickUVM, so a new window gets
          // the minimum legal length until the user sets a real one
          const node = doc.createNode({ boundary: value, length: 1 }) as YAMLMap;
          node.flow = true;
          item.set("window", node);
        }
        return serialize(doc);
      }
      const isDefault = empty || (field === "match" && value === "in_order");
      if (isDefault) {
        item.delete(field);
        // cascade cleanup: without a monitor, a scoreboard is single-stream,
        // so match/match_key make no sense; at match=in_order, match_key makes no
        // sense (the QuickUVM schema requires match_key only for out_of_order)
        // (nor does a latency bound: quick-uvm 1.9.0 refuses it there)
        if (field === "monitor") {
          item.delete("match");
          item.delete("match_key");
          item.delete("max_latency");
        } else if (field === "match") {
          item.delete("match_key");
        }
      } else {
        if (field === "max_latency" && (item.get("monitor") ?? null) === null) {
          throw new Error(`scoreboard "${name}": ${LATENCY_NEEDS_MONITOR}`);
        }
        unquoteEmpty(item.get(field, true), value);
        item.set(field, value);
        // adding a monitor makes the scoreboard two-stream, which a window cannot
        // be (1:1 vs N:1) — QuickUVM refuses the pair, so the window goes with it
        if (field === "monitor") {
          item.delete("window");
        }
      }
      return serialize(doc);
    }
  }
  throw new Error(`scoreboard "${name}" does not exist in the configuration`);
}

export interface ProbeSpec {
  /** SV identifier (sanitized from the net name, see src/probe.ts) */
  name: string;
  /** the XMR path relative to the DUT instance (quick-uvm appends it after `dut_inst.`) */
  path: string;
  /** omitted at 1 — the QuickUVM default (ProbeConfig.width = 1) */
  width?: number;
  /** symbolic values (also drives symbolic coverage bins) — schema §1.8 */
  enum?: Record<string, number>;
  /** user SV type name for the observed field — schema §1.8 */
  type?: string;
  /** packed dimensions of the observed field — schema §1.8 */
  packed_dims?: number[];
  /** inline struct members (recursive `{name, width, ...}`) — schema §1.8 */
  struct?: unknown[];
  /** real-valued probe (SVA-only, no coverage) — schema §1.8 */
  real?: boolean;
  /** multi-clock benches: selects the sampling domain — schema §1.8 */
  clock?: string;
  /** functional coverage on the probe: creates `<dut>_probe_monitor` in the env */
  coverage?: boolean;
}

/**
 * Adds a whitebox probe to `probes` (K2, docs/03); throws on a duplicate name.
 * `probes` is a TOP-LEVEL list (like `virtual_sequences`), not a map that
 * switches modes: its absence is byte-identical for the generator (probed on 0.9.2),
 * unlike `analysis` — see `keepAnalysis`. So the empty list IS
 * cleaned up safely (`removeProbe`).
 */
export function addProbe(text: string, spec: ProbeSpec): string {
  const doc = parse(text);
  if (spec.coverage && doc.getIn(["kind"]) === "selftest") {
    throw new Error(`probe "${spec.name}" cannot have coverage here: ${SELFTEST_PROBE}`);
  }
  const existing = ownList(doc, ["probes"]);
  if (isSeq(existing)) {
    for (const entry of existing.items) {
      const item = resolvedItem(doc, entry);
      if (isMap(item) && item.get("name") === spec.name) {
        throw new Error(`probe "${spec.name}" already exists in the configuration`);
      }
    }
  }
  // Field order follows the schema §1.8 table (name, path, width, the rich
  // field-type keys, real, clock, coverage). Each is emitted only when present,
  // so a plain name/path/width probe stays byte-identical to the pre-fix output.
  const entry: Record<string, unknown> = {
    name: spec.name,
    path: spec.path,
    ...(spec.width && spec.width !== 1 ? { width: spec.width } : {}),
    ...(spec.enum ? { enum: spec.enum } : {}),
    ...(spec.type ? { type: spec.type } : {}),
    ...(spec.packed_dims && spec.packed_dims.length
      ? { packed_dims: spec.packed_dims }
      : {}),
    ...(spec.struct && spec.struct.length ? { struct: spec.struct } : {}),
    ...(spec.real ? { real: true } : {}),
    ...(spec.clock ? { clock: spec.clock } : {}),
    ...(spec.coverage ? { coverage: true } : {}),
  };
  const node = doc.createNode(entry) as YAMLMap;
  node.flow = true; // probe on one line: `- {name: lvl, path: u.lvl, width: 3}`
  const seq = isSeq(existing) ? existing : (doc.createNode([]) as YAMLSeq);
  seq.add(node);
  if (!isSeq(existing)) {
    doc.setIn(["probes"], seq);
  }
  return namesGuarded(text, compGuarded(text, serialize(doc)));
}

/** Deletes a probe by name from `probes`. Idempotent (no-op = original text). */
export function removeProbe(text: string, name: string): string {
  const doc = parse(text);
  if (!removeNamedFromSeq(doc, ["probes"], name)) {
    return text;
  }
  pruneEmptySeq(doc, ["probes"]);
  return serialize(doc);
}

/** path normalization for comparisons: single separators + ./ and ../ */
function normPath(p: string): string {
  const parts = p.replace(/\\/g, "/").split("/");
  const out: string[] = [];
  for (const seg of parts) {
    if (seg === "." || seg === "") {
      continue;
    }
    if (seg === ".." && out.length && out[out.length - 1] !== "..") {
      out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join("/").toLowerCase();
}

/**
 * The "top" configs from a set of *.quickuvm.yaml files: those that are NOT
 * referenced as `subenvs[].config` by another file in the set (docs/03 —
 * the child-block scaffolds must not become the active config).
 * The comparison is case-insensitive (Windows); relative paths resolve against
 * the referencing file.
 */
/** The configurations the others compose (`subenvs[].config`), as normalized
 *  paths. The files are read as they are, half-typed ones included: a bare `-`
 *  or a `subenvs: 5` in one of them names nothing, and must not throw — the
 *  gestures ask this before they write. */
function referencedConfigs(files: { path: string; text: string }[]): Set<string> {
  const referenced = new Set<string>();
  for (const f of files) {
    const dir = f.path.replace(/\\/g, "/").split("/").slice(0, -1).join("/");
    const subenvs: unknown = parseQuvm(f.text).subenvs;
    for (const s of Array.isArray(subenvs) ? subenvs : []) {
      if (typeof s?.config === "string" && s.config) {
        referenced.add(normPath(`${dir}/${s.config}`));
      }
    }
  }
  return referenced;
}

export function topConfigPaths(
  files: { path: string; text: string }[]
): string[] {
  const referenced = referencedConfigs(files);
  return files.map((f) => f.path).filter((p) => !referenced.has(normPath(p)));
}

/**
 * Is the config at `activePath` COMPOSED as a subenv of another bench in the set?
 * Some rules of quick-uvm are different for a composed block: its probes make
 * the composition refused (`probes-composed`), its `num_items` is the one the
 * parent sends, its env is always a package.
 */
export function isComposedChild(
  files: { path: string; text: string }[],
  activePath: string
): boolean {
  // asked of the REFERENCES, not of "is it no top": the active configuration may
  // be a file the scan does not list (`quickuvm.configFile: bench.yaml`)
  return referencedConfigs(files).has(normPath(activePath));
}

/** Adds ports to the `dut.unverified_ports` waiver (D15; quick-uvm >= 1.0.0 —
 *  a first-class schema key, the former `x_quickuvm_architect` block is rejected). */
export function ignorePorts(text: string, ports: string[]): string {
  const doc = parse(text);
  if (doc.getIn(["kind"]) === "vip") {
    // quick-uvm 1.9.0 refuses the key on a VIP, which connects no DUT
    throw new Error("a VIP has no port waiver: it connects no DUT — waive the port in the consuming bench");
  }
  // the clocks and the resets are not to be waived: the bench drives them, and
  // quick-uvm refuses the key ("only DUT data ports can be waived")
  const nets = benchNets(configOf(doc));
  const wanted = ports.filter((p) => !nets.has(p));
  const current = readIgnored(doc);
  if (wanted.every((p) => current.includes(p))) {
    return text;
  }
  const merged = [...new Set([...current, ...wanted])].sort();
  writeIgnored(doc, merged);
  return serialize(doc);
}

/**
 * `after`, without the waiver of the ports this edit takes into use: the ones it
 * made a clock or a reset of the bench, and `ports` (an agent's new ones).
 * quick-uvm refuses a port that is both, and the gesture says which is meant now.
 */
function takenIntoUse(before: string, after: string, ports: readonly string[] = []): string {
  if (after === before) {
    return after;
  }
  const doc = parse(after);
  const waived = readIgnored(doc);
  if (!waived.length) {
    return after;
  }
  const was = benchNets(configOf(parse(before)));
  const now = benchNets(configOf(doc));
  const drop = waived.filter((p) => ports.includes(p) || (now.has(p) && !was.has(p)));
  return drop.length ? unignorePorts(after, drop) : after;
}

/** Removes ports from the ignored list; the block disappears when it stays empty. */
export function unignorePorts(text: string, ports: string[]): string {
  const doc = parse(text);
  const drop = new Set(ports);
  writeIgnored(doc, readIgnored(doc).filter((p) => !drop.has(p)));
  return serialize(doc);
}

/** Updates the width of an agent port (the quick-fix from docs/03). */
export function setAgentPortWidth(
  text: string,
  agentName: string,
  portName: string,
  width: number
): string {
  const doc = parse(text);
  const agents = doc.getIn(["agents"]);
  if (!isSeq(agents)) {
    throw new Error("the configuration has no agents");
  }
  for (const item of agents.items) {
    if (!isMap(item) || item.get("name") !== agentName) {
      continue;
    }
    for (const side of ["inputs", "outputs", "inouts"]) {
      const list = item.getIn(["ports", side]);
      if (!isSeq(list)) {
        continue;
      }
      for (const p of list.items) {
        if (isMap(p) && p.get("name") === portName) {
          const was = p.toJS(doc) as QuvmPort & { enum?: unknown };
          const bad = enumProblem({ ...was, width });
          if (bad?.why === "width" && enumProblem(was)?.why !== "width") {
            throw new Error(`port "${portName}": its enumeration needs more bits — ${enumWhy(bad)}`);
          }
          const clash = typeWidthClash({ ...was, width });
          if (clash && !typeWidthClash(was)) {
            throw new Error(
              `port "${portName}": its type \`${clash.type}\` is ${clash.bits} bit${clash.bits === 1 ? "" : "s"}, so the width cannot be ${width} — change the type or remove it first`
            );
          }
          // next to a `type:` a width of 1 is said, not left out: quick-uvm 1.12.0
          // makes the unwritten width one wire, 1.13.0 the type's
          if (width > 1 || p.get("type") !== undefined) {
            p.set("width", width);
          } else {
            p.delete("width");
          }
          // the C bridge carries the scoreboard's source agent's fields: 64 bits at most
          return cGuarded(text, textOrOriginal(text, doc));
        }
      }
    }
  }
  throw new Error(
    `port "${portName}" of agent "${agentName}" does not exist in the YAML`
  );
}

// ------------------------------------------------------------------ internal

/**
 * Sets a NAME over whatever the key holds. `setIn` keeps an existing scalar
 * node and its style, and an empty string is always written quoted: "Set as
 * DUT" over `dut.reset: ""` wrote `reset: "rst_n"` (the validation checklist
 * of Dec 2026). The quotes of an empty value are the emptiness's, not the
 * user's style, so they go with it; a name the user quoted stays quoted.
 */
function setNameIn(doc: Document, path: string[], value: string): void {
  unquoteEmpty(doc.getIn(path, true), value);
  doc.setIn(path, value);
}

/** drops the quote style of an empty scalar a text is about to be written
 *  into (`setNameIn`; a mapping's own `set` keeps the node the same way) */
function unquoteEmpty(node: unknown, value: unknown): void {
  if (isScalar(node) && node.value === "" && typeof value === "string" && value !== "") {
    node.type = undefined;
  }
}

function setOrDelete(
  doc: Document,
  path: (string | number)[],
  value: unknown
): void {
  if (value === undefined) {
    doc.deleteIn(path);
  } else {
    doc.setIn(path, value);
  }
}

/** Deletes from the seq at `path` the first map-entry with the given `name` (with
 *  `index`, the entry at that place, if it has the name); returns
 *  `true` if it deleted something (no-op + `false` if the seq is missing or the name
 *  is not found — the caller can short-circuit to unchanged text). */
function removeNamedFromSeq(doc: Document, path: string[], name: string, index?: number): boolean {
  const { list: seq, shared } = listAt(doc, path);
  if (!seq) {
    return false;
  }
  const idx = seq.items.findIndex((entry, at) => {
    const i = resolvedItem(doc, entry); // `- *a`: an entry through an alias is one too
    return isMap(i) && i.get("name") === name && (index === undefined || at === index);
  });
  if (idx < 0) {
    return false;
  }
  if (shared) {
    // nothing to remove is no refusal; removing from a shared list changes
    // the other key (or reads as "nothing there" through an alias)
    throw new Error(listShared(path));
  }
  seq.delete(idx);
  return true;
}

/** Deletes the seq at `path` if it was left empty (block cleanup, as in
 *  `writeIgnored`) — the YAML does not keep an orphan `scoreboards: []`. */
function pruneEmptySeq(doc: Document, path: (string | number)[]): void {
  const seq = doc.getIn(path);
  if (isSeq(seq) && seq.items.length === 0) {
    doc.deleteIn(path);
  }
}

/**
 * `keepAnalysis` — WHY the `analysis` block is NEVER deleted, not even empty
 * (proved against quick-uvm 0.9.2, `test:e2e` scenario 4):
 *
 *   - WITHOUT the `analysis:` key QuickUVM enters IMPLICIT mode and auto-wires
 *     a scoreboard AND a coverage collector to the "primary agent"
 *     (`// Scoreboard (wired to primary agent: cmd)` in the env);
 *   - WITH `analysis:` (even empty `{}`) it enters DECLARED mode and wires exactly
 *     what is listed — empty => NOTHING.
 *
 * So cleaning up the emptied block would switch explicit->implicit and would REVIVE a
 * scoreboard + coverage that the user just deleted from the diagram
 * (you delete something, you get back more). Only the child lists are cleaned up
 * (`scoreboards: []` / `coverage: []`), never the `analysis` map.
 */


function readIgnored(doc: Document): string[] {
  const node = doc.getIn(["dut", "unverified_ports"]);
  if (!isSeq(node)) {
    return [];
  }
  return node.items
    .map((i) => (typeof (i as { value?: unknown }).value === "string"
      ? String((i as { value: unknown }).value)
      : null))
    .filter((s): s is string => s !== null);
}

function writeIgnored(doc: Document, ports: string[]): void {
  if (ports.length === 0) {
    // only the key disappears — the `dut` block stays (it is mandatory configuration)
    doc.deleteIn(["dut", "unverified_ports"]);
    return;
  }
  const seq = doc.createNode(ports) as YAMLSeq;
  seq.flow = true;
  doc.setIn(["dut", "unverified_ports"], seq);
}

/** The agent's ports as flow maps on one line: `- {name: din, width: 8}`. */
function flowPortMaps(agent: YAMLMap): void {
  for (const side of ["inputs", "outputs", "inouts"]) {
    const list = agent.getIn(["ports", side]);
    if (isSeq(list)) {
      for (const item of list.items) {
        if (isMap(item)) {
          item.flow = true;
        }
      }
    }
  }
}

/**
 * The reset port a VIP agent's interface takes, or null — for a consumer that
 * must agree with it (`vipResetConflict`: a flat bench, or a composition's top,
 * which since quick-uvm 1.8.0 drives the port at the level the manifest says —
 * `vipAgentResetActiveLow`). From the
 * manifest's `reset:` (quick-uvm >= 1.4.0 writes it), else from the header of
 * the generated `<interface>.sv` next to the manifest (`interfaceText`): an
 * OLDER manifest says nothing, and a VIP it describes may still take a reset.
 * quick-uvm reads it the same way since 1.5.0 (QuickUVM#147; 1.4.0 let such a
 * VIP through, the port floated, and every sequence on the agent waited for it
 * forever — review of #91). Undefined when neither says: nothing is claimed.
 */
export function vipAgentReset(
  manifestText: string,
  agent: string,
  interfaceText: string | null
): string | null | undefined {
  let entry: { reset?: unknown; interface?: unknown } | undefined;
  try {
    const m = parse(manifestText).toJS() as { agents?: Record<string, typeof entry> } | null;
    entry = m?.agents?.[agent] ?? undefined;
  } catch {
    entry = undefined;
  }
  if (entry && typeof entry.reset === "string" && entry.reset !== "") {
    return entry.reset;
  }
  if (interfaceText === null) {
    return undefined;
  }
  // `interface <name> [#(…)] (input clk[, input rst_n]);` — the parameter list
  // may nest parentheses (`$clog2(N)`): skipped balanced, as the generator does
  const code = interfaceText.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/.*$/gm, "");
  const m = /\binterface\s+\w+/.exec(code);
  if (!m) {
    return undefined;
  }
  const balanced = (j: number): number => {
    let depth = 0;
    for (let k = j; k < code.length; k++) {
      if (code[k] === "(") {
        depth++;
      } else if (code[k] === ")" && --depth === 0) {
        return k + 1;
      }
    }
    return -1;
  };
  const ws = (j: number): number => {
    while (j < code.length && /\s/.test(code[j])) {
      j++;
    }
    return j;
  };
  let i = ws(m.index + m[0].length);
  if (code[i] === "#") {
    i = ws(i + 1);
    if (code[i] !== "(" || (i = balanced(i)) < 0) {
      return undefined;
    }
    i = ws(i);
  }
  const end = code[i] === "(" ? balanced(i) : -1;
  if (end < 0) {
    return undefined;
  }
  const ports = code
    .slice(i + 1, end - 1)
    .split(",")
    .map((p) => /(\w+)\s*(?:\[[^\]]*\]\s*)*$/.exec(p.trim())?.[1])
    .filter((p): p is string => Boolean(p));
  // the generator's template: `(input clk[, input <reset>])` — anything else is
  // not a header this reading knows (as QuickUVM's `_vip_interface_reset`)
  if (ports[0] !== "clk") {
    return undefined;
  }
  return ports[1] ?? null;
}

/**
 * Whether the VIP's manifest says that `agent`'s interface reset is active low
 * (`reset_active_low`, written next to `reset:` since quick-uvm 1.8.0), or null
 * when it does not say (an older manifest, an agent without a reset, a file
 * that does not parse). A composition's top drives the port from a reset of its
 * own, so it must know the level (QuickUVM#145). Read the generator's way: it
 * loads the manifest as YAML 1.1 and takes a boolean, so a hand-written `yes` /
 * `off` is a level there (the generator itself writes `true` / `false`).
 */
export function vipAgentResetActiveLow(manifestText: string, agent: string): boolean | null {
  try {
    // YAML 1.1, as the generator loads it: a plain `yes` is a boolean there, a
    // quoted one is text
    const doc = parseDocument(manifestText, { version: "1.1" });
    if (doc.errors.length > 0) {
      return null;
    }
    const m = doc.toJS() as {
      agents?: Record<string, { reset_active_low?: unknown }>;
    } | null;
    const low = m?.agents?.[agent]?.reset_active_low;
    return typeof low === "boolean" ? low : null;
  } catch {
    return null;
  }
}

/** what `vipResetConflict` found: the kind, and the reset the bench connects */
export interface VipResetConflict {
  kind: "composition" | "needs-reset" | "takes-none" | "name-differs" | "level-differs";
  /** the reset the generated top connects on the agent's interface, if any */
  bench?: string;
  /** `level-differs`: whether the bench's reset is active low (the VIP's is not,
   *  or the other way round) */
  benchActiveLow?: boolean;
}

/**
 * Why a VIP agent whose interface takes `reset` (`vipAgentReset`: a port, null
 * for none, undefined when unknown) cannot sit on `config`, or null. `vipAgent`
 * is the agent's configuration from the VIP's manifest (`vipAgentConfig`): it
 * joins the bench (replacing its `from_vip` entry, or added) so that what it
 * declares is seen — an agent with the DUT's reset among its own ports drives
 * the reset, and the top then drives none. A VIP and its consumer must agree:
 *   - `composition` — the interface takes a reset and the VIP's manifest does
 *     not say its level (`resetActiveLow` null: generated before quick-uvm
 *     1.8.0): a composition's top drives that port from a reset of its own
 *     (QuickUVM#145) and must know the level. With the level said, a
 *     composition takes the VIP — on the top's boundary reset, or on the reset
 *     of the block its entry names (`block:`, `setAgentBlock`);
 *   - `needs-reset` — the interface takes a reset, the bench connects none: the
 *     port floats, every sequence on the agent waits for it;
 *   - `takes-none` — the interface takes NO reset, the bench connects one:
 *     `.<reset>(<reset>)` on a port the VIP's `(input clk)` does not have;
 *   - `name-differs` — both have a reset, by different names: the same;
 *   - `level-differs` — one reset, two levels: the VIP's code, compiled for its
 *     own, waits for a release the bench never makes (or drives through its reset).
 *     quick-uvm 1.12.0 generates that, 1.13.0 refuses it. Nothing is
 *     said when the manifest gives no level.
 * quick-uvm refuses the first four since 1.5.0 (QuickUVM#147; 1.4.0 refused the first
 * two for a VIP whose manifest says so, and generated the last two, exit 0 —
 * `takes-none` compiled: it does not elaborate; `name-differs` read in tb_top
 * only); up to 1.7.0 it refused `composition` for every VIP with a reset. The rule stays, to refuse BEFORE the agent is written; `test:e2e`
 * scenario 24 asks the generator for each shape. What the bench connects mirrors
 * the generator's templates: `top.sv.j2`
 * the single top-driven reset or the agent's entry of a reset list (by its
 * `reset:`, else by its clock, else the first), `selftest_top.sv.j2` the
 * top-driven `dut.reset` only — it has no multi-domain path.
 */
export function vipResetConflict(
  config: QuvmConfig,
  reset: string | null | undefined,
  vipAgent?: QuvmAgent | null,
  resetActiveLow?: boolean | null
): VipResetConflict | null {
  if (reset === undefined) {
    return null; // nothing is known: nothing is claimed
  }
  const composed = Array.isArray(config?.subenvs) && config.subenvs.length > 0;
  if (composed) {
    return reset === null || typeof resetActiveLow === "boolean"
      ? null
      : { kind: "composition" };
  }
  const agents: unknown[] = Array.isArray(config?.agents) ? [...config.agents] : [];
  const agent: QuvmAgent | null = vipAgent ?? null;
  if (vipAgent && typeof vipAgent.name === "string") {
    const at = agents.findIndex(
      (x) => x !== null && typeof x === "object" && (x as { name?: unknown }).name === vipAgent.name
    );
    if (at >= 0) {
      agents[at] = vipAgent;
    } else {
      agents.push(vipAgent);
    }
  }
  const cfg = { ...(config ?? {}), agents } as QuvmConfig;
  const net = benchInterfaceReset(cfg, agent);
  const bench = net?.name ?? null;
  if (reset === null) {
    return bench === null ? null : { kind: "takes-none", bench };
  }
  if (net === null || bench === null) {
    return { kind: "needs-reset" };
  }
  if (bench !== reset) {
    return { kind: "name-differs", bench };
  }
  return typeof resetActiveLow === "boolean" && resetActiveLow !== net.activeLow
    ? { kind: "level-differs", bench, benchActiveLow: net.activeLow }
    : null;
}

/** the reset the generated top connects on `agent`'s interface and its level, or
 *  null (see `vipResetConflict`; QuickUVM's `ProjectConfig._interface_reset`) */
function benchInterfaceReset(
  cfg: QuvmConfig,
  agent: QuvmAgent | null
): { name: string; activeLow: boolean } | null {
  const net = (name: string, of: unknown): { name: string; activeLow: boolean } => ({
    name,
    activeLow: !no((of as { active_low?: unknown } | null | undefined)?.active_low),
  });
  const driver = resetDriverOf(cfg);
  const dut = (cfg?.dut ?? {}) as { reset?: unknown };
  const dutReset = typeof dut.reset === "string" && dut.reset !== "" ? dut.reset : "rst_n";
  if ((cfg as { kind?: unknown }).kind === "selftest") {
    return driver === "top" ? net(dutReset, Array.isArray(cfg.reset) ? null : cfg.reset) : null;
  }
  // A reset LIST is asked first: the generator connects the agent's entry to
  // its interface whatever `dut.reset` says (`effective_resets`). `resetDriver`
  // answers `none` for `dut.reset: ''` and for a combinational DUT — that is
  // about the DUT's port, not about the interfaces (review of D30, probed on
  // 1.5.0: a VIP with `rst_n` generates there, a VIP without a reset is refused).
  const list = (Array.isArray(cfg.reset) ? cfg.reset : []).filter(
    (r): r is { name: string; clock?: unknown } =>
      r !== null && typeof r === "object" && typeof (r as { name?: unknown }).name === "string"
  );
  if (!list.length) {
    return driver === "top" ? net(dutReset, cfg.reset) : null;
  }
  const entry = (r: { name: string }): { name: string; activeLow: boolean } => net(r.name, r);
  const own = agent && typeof agent.reset === "string" ? agent.reset : undefined;
  if (own) {
    return entry(list.find((r) => r.name === own) ?? list[0]);
  }
  const clocks = Array.isArray(cfg.clock) ? cfg.clock : [];
  const firstClock =
    clocks.length > 0
      ? String((clocks[0] as { name?: unknown } | null)?.name ?? "")
      : String(((cfg.clock ?? {}) as { name?: unknown }).name ?? "clk");
  const named = agent && typeof agent.clock === "string" ? agent.clock : undefined;
  const clock =
    named && clocks.some((c) => (c as { name?: unknown } | null)?.name === named) ? named : firstClock;
  return entry(list.find((r) => r.clock === clock) ?? list[0]);
}

/** the configuration a VIP manifest records for an agent, under the name the
 *  consumer gives it (the manifest's `config`), or null */
export function vipAgentConfig(manifestText: string, agent: string): QuvmAgent | null {
  try {
    const m = asRead(parse(manifestText)) as { agents?: Record<string, { config?: unknown }> } | null;
    const c = m?.agents?.[agent]?.config;
    return c !== null && typeof c === "object" && !Array.isArray(c)
      ? ({ ...(c as object), name: agent } as QuvmAgent)
      : null;
  } catch {
    return null;
  }
}

/** how long after the clock edge the interface of a VIP's agent drives its pins: the
 *  manifest's `drive_skew` (written since quick-uvm 1.13.0), which the consumer's bench
 *  takes in its own unit */
export function vipAgentDriveSkew(manifestText: string, agent: string): number | undefined {
  try {
    const m = parse(manifestText).toJS() as { agents?: Record<string, { drive_skew?: unknown; timescale_unit?: unknown }> } | null;
    const { drive_skew: skew, timescale_unit: unit } = m?.agents?.[agent] ?? {};
    return typeof skew === "number" && typeof unit === "string" ? skew : undefined;
  } catch {
    return undefined;
  }
}

/** the `interface:` a VIP manifest gives an agent, or null */
export function vipAgentInterface(manifestText: string, agent: string): string | null {
  try {
    const m = parse(manifestText).toJS() as { agents?: Record<string, { interface?: unknown }> } | null;
    const i = m?.agents?.[agent]?.interface;
    return typeof i === "string" && i !== "" ? i : null;
  } catch {
    return null;
  }
}
