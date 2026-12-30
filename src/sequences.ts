// The rules of an agent's SEQUENCE LIBRARY (`agents[].sequences`, QuickUVM S2,
// decision D28) that both sides need: the host's mutations (src/yamlops.ts) and
// the Properties panel (src/webview/inspector-view.ts). Pure — no `vscode`, no
// `yaml` — so the webview bundle can import it. Each rule is a validator of
// quick_uvm/models.py, probed on quick-uvm 1.3.0 (the messages are quoted in
// docs/quickuvm-schema-reference.md, the sequence-library section).

import type { QuvmAgent, QuvmConfig, QuvmPort } from "./quickuvm";

/** the kinds of a library sequence: `random` and `incrementing` generate a working
 *  body, `directed` / `reset` / `error` a skeleton with a pragma body, `nested`
 *  starts sibling sequences in order (a sequence of sequences) */
export const SEQUENCE_KINDS = [
  "random",
  "incrementing",
  "directed",
  "reset",
  "error",
  "nested",
] as const;
export type SequenceKind = (typeof SEQUENCE_KINDS)[number];

/** QuickUVM's defaults: a key at its default is not written */
export const SEQUENCE_DEFAULT_KIND: SequenceKind = "random";
export const SEQUENCE_DEFAULT_COUNT = 100;

export interface SeqJs {
  name?: string;
  kind?: string;
  count?: number;
  field?: string;
  steps?: unknown;
}

/** the sequences an agent declares, as plain values (aliases resolved) */
export function sequencesOf(agent: unknown): SeqJs[] {
  const list = (agent as { sequences?: unknown } | undefined)?.sequences;
  return Array.isArray(list)
    ? list.filter((s): s is SeqJs => s !== null && typeof s === "object")
    : [];
}

/**
 * The generator loads the file with a YAML 1.1 parser and then tests
 * TRUTHINESS; this extension parses YAML 1.2. So `proactive: yes` is `true` to
 * quick-uvm and the string "yes" here, and `enum:` with no value is "no enum"
 * there and `null` here. The rules below read the values the generator's way —
 * read strictly, they raised errors on configurations that generate.
 *
 * After the loader, pydantic coerces what is left (its lax boolean): `0` / `1`
 * and the strings `0 1 f t false true n y no yes off on`. So `active: 0` is a
 * passive agent and `proactive: 1` a hybrid — read as "not false" / "not true",
 * they made the Tests section state the opposite of what was generated
 * (review finding, each shape generated).
 */
export function yes(v: unknown): boolean {
  return v === true || v === 1 || (typeof v === "string" && /^(1|y|yes|on|t|true)$/i.test(v));
}
export function no(v: unknown): boolean {
  return v === false || v === 0 || (typeof v === "string" && /^(0|n|no|off|f|false)$/i.test(v));
}
/** set to something: not absent, null, "", an empty list or an empty mapping */
function present(v: unknown): boolean {
  if (v === undefined || v === null || v === "" || v === false) {
    return false;
  }
  if (Array.isArray(v)) {
    return v.length > 0;
  }
  return typeof v === "object" ? Object.keys(v as object).length > 0 : true;
}

/** the input ports of an agent an `incrementing` sequence may step: randomizable,
 *  a plain integral field (no enum / type / packed dims / struct) and without a
 *  per-port constraint — the three refusals of QuickUVM's validator */
export function incrementableFields(agent: QuvmAgent | undefined): string[] {
  const inputs = agent?.ports?.inputs;
  return (Array.isArray(inputs) ? inputs : [])
    .filter((p) => {
      const rich = p as QuvmPort & { enum?: unknown; constraint?: unknown };
      return (
        p &&
        typeof p.name === "string" &&
        !no(p.randomize) &&
        !present(rich.enum) &&
        !present(p.type) &&
        !present(p.packed_dims) &&
        !present(p.struct) &&
        !present(rich.constraint)
      );
    })
    .map((p) => p.name as string);
}

/** the sibling sequences a `nested` sequence may start: declared, not nested
 *  themselves, not the sequence itself */
export function nestableSteps(agent: QuvmAgent | undefined, self: string): string[] {
  return sequencesOf(agent)
    .filter((s) => s.name && s.name !== self && (s.kind ?? SEQUENCE_DEFAULT_KIND) !== "nested")
    .map((s) => s.name as string);
}

/**
 * Why a test cannot select a library sequence of `agent`, or null: QuickUVM
 * refuses a selector on a passive agent (no sequencer), on a responder (its
 * sequencer belongs to the forever responder sequence — a `proactive` hybrid is
 * the exception) and on a replicated / multi-instance agent (the per-replica
 * test body would silently ignore it).
 */
export function testSequenceBlocker(agent: QuvmAgent | undefined): string | null {
  if (!agent) {
    return "the agent does not exist";
  }
  if (agent.from_vip !== undefined) {
    return null; // the VIP's library is in its manifest: QuickUVM checks it
  }
  if (no(agent.active)) {
    return "a passive agent builds no sequencer to run a sequence on";
  }
  if (agent.mode === "responder" && !yes(agent.proactive)) {
    return "a responder's sequencer is owned by its responder sequence";
  }
  if ((agent.replicas ?? 1) > 1 || (Array.isArray(agent.instances) && agent.instances.length)) {
    return "a replicated or multi-instance agent runs its default sequence on every instance";
  }
  return null;
}

/** what a test's `num_items` does on this bench, where it is not simply "how
 *  many items each default sequence sends in this test" */
export interface TestItemsNote {
  /** `clocks`: a bench that sends nothing of its own (responders only, or every
   *  agent passive), where it is that test's own length in clock periods;
   *  `library`: a test that starts no default sequence (`itemsUnread`), next to
   *  which quick-uvm refuses the key */
  kind: "clocks" | "library";
  text: string;
}

/**
 * What the Items row of test `index` should say, or null when there is nothing
 * to add (or nothing certain). On every supported quick-uvm `tests[].num_items`
 * is what the default sequences send in THAT test: a test that may start one
 * puts its count in the config DB and `<agent>_seq` reads it — directly, per
 * instance, through the automatic or a declared virtual sequence, and in a
 * bench that consumes a VIP (QuickUVM#132, fixed in 1.7.0; simulated). Up to
 * 1.6.0 every test repeated the FIRST test's count, and this row said so on
 * every later test; with the 1.7.0 minimum (D32) that note went.
 *
 * Three shapes are left where the row means something else:
 *   - a RESPONDER-ONLY bench (active agents, none a test may start a sequence
 *     on) sends nothing of its own: each test waits its own `num_items` clock
 *     PERIODS before it ends — edges of the primary agent's clock, or that many
 *     periods of wall-clock time when the DUT drives that clock (`source: dut`);
 *   - an ALL-PASSIVE bench (since quick-uvm 1.9.0) waits in the same way: its
 *     agents only watch (up to 1.8.0 the tests started a sequence on a
 *     sequencer nobody built);
 *   - a test that starts no default sequence (`itemsUnread`): since 1.9.0
 *     quick-uvm REFUSES a `num_items` there (up to 1.8.0 it was read nowhere).
 *
 * Every sentence must be true on every bench it is shown on, so nothing is said
 * where the file cannot tell — a `from_vip` agent (its mode is in the VIP's
 * manifest; a test's own `sequence:` is certain there too), a composition (`subenvs`: its tests do not reach the blocks'
 * sequences that way, and `generate` names such a test itself), no agents, and
 * a YAML merge key on an agent or a test (this parser does not resolve it).
 * `active` / `proactive` are read as the generator reads them (`yes` / `no`).
 */
export function testItemsNote(config: QuvmConfig, index: number): TestItemsNote | null {
  const tests = Array.isArray(config?.tests) ? config.tests : [];
  const test = tests[index];
  if (!test || typeof test !== "object") {
    return null;
  }
  const agents = (Array.isArray(config?.agents) ? config.agents : []).filter(
    (a): a is QuvmAgent => Boolean(a) && typeof a === "object"
  );
  const subenvs = Array.isArray(config?.subenvs) ? config.subenvs : [];
  const merged = (o: unknown): boolean => Boolean(o) && typeof o === "object" && "<<" in (o as object);
  if (!agents.length || agents.some(merged) || tests.some(merged)) {
    return null;
  }
  // asked first: it holds on a composition and next to a VIP agent too
  const unread = itemsUnread(config, test);
  if (unread) {
    const where =
      unread === "sequence"
        ? "this test runs a library sequence (the Sequence row), not the default one"
        : "this test's virtual sequence (the Vseq row) runs library sequences only, not the default ones";
    const text =
      test.num_items === undefined || test.num_items === null
        ? `not used — ${where}`
        : Number(test.num_items) === 100
          ? `not used — ${where}. Clear it`
          : `quick-uvm refuses a count here — ${where}. Clear it`;
    return { kind: "library", text };
  }
  if (subenvs.length || agents.some((a) => a.from_vip !== undefined)) {
    return null;
  }
  const active = agents.filter((a) => !no(a.active));
  const stimulus = active.filter((a) => a.mode !== "responder" || yes(a.proactive));
  if (!active.length) {
    // (a VIP emits no tests)
    return config.kind === "vip"
      ? null
      : {
          kind: "clocks",
          text: "every agent is passive, so the tests drive nothing: this is how long the test waits before it ends, in clock periods",
        };
  }
  if (!stimulus.length) {
    return {
      kind: "clocks",
      text: "a responder-only bench sends nothing of its own: this is how long the test waits before it ends, in clock periods",
    };
  }
  return null;
}

/**
 * Which key of `test` makes it start no default sequence — the ones a test's
 * `num_items` counts for — or null (also where the file cannot tell):
 * `sequence`, a library sequence run instead; `vseq`, a declared virtual
 * sequence whose every step is a library sequence, a nested one included.
 * quick-uvm 1.9.0 refuses `num_items` there, 100 (the default) apart
 * (`_check_num_items_read`; it asks a composed block's own bench, not the
 * block inside its parent).
 *
 * Not certain, so null: a step on a VIP agent (its default sequence is named in
 * the manifest) or naming a sequence the library does not have, a virtual
 * sequence declared twice, and a replicated or multi-instance agent (its test
 * starts every instance's default sequence, and a virtual sequence is refused
 * next to `replicas`).
 */
export function itemsUnread(config: QuvmConfig, test: unknown): "sequence" | "vseq" | null {
  if (!test || typeof test !== "object") {
    return null;
  }
  const t = test as { sequence?: unknown; vseq?: unknown };
  const agents = (Array.isArray(config?.agents) ? config.agents : []).filter(
    (a): a is QuvmAgent => Boolean(a) && typeof a === "object"
  );
  if (
    agents.some(
      (a) => Number(a.replicas ?? 1) > 1 || (Array.isArray(a.instances) && a.instances.length > 0)
    )
  ) {
    return null;
  }
  const sel = t.sequence;
  if (sel && typeof sel === "object" && !Array.isArray(sel) && Object.keys(sel).length) {
    return "sequence";
  }
  if (typeof t.vseq !== "string" || !t.vseq) {
    return null;
  }
  const all = Array.isArray(config?.virtual_sequences) ? config.virtual_sequences : [];
  const found = all.filter((v) => Boolean(v) && typeof v === "object" && v.name === t.vseq);
  const body = found.length === 1 && Array.isArray(found[0].body) ? found[0].body : [];
  const library = body.every((step) => {
    if (!step || typeof step !== "object" || typeof step.sequence !== "string" || typeof step.agent !== "string") {
      return false;
    }
    const agent = agents.filter((a) => a.name === step.agent);
    return (
      agent.length === 1 &&
      agent[0].from_vip === undefined &&
      step.sequence !== `${step.agent}_seq` &&
      sequencesOf(agent[0]).filter((s) => s?.name === step.sequence).length === 1
    );
  });
  return body.length > 0 && library ? "vseq" : null;
}

/** `itemsUnread` of a test that HAS a count quick-uvm refuses there: 100, the
 *  default, is let through however it is written */
export function refusedItems(config: QuvmConfig, test: unknown): "sequence" | "vseq" | null {
  const count = (test as { num_items?: unknown } | null | undefined)?.num_items;
  return count === undefined || count === null || Number(count) === 100 ? null : itemsUnread(config, test);
}

/**
 * Names a generated sequence, or the test that starts it, uses inside itself. A
 * class of that name is hidden there, and the bench does not elaborate; quick-uvm
 * 1.12.0 generates it, the release after it refuses most of them.
 *   - UVM's own members of a sequence, by kind — the generator's lists
 *     `_UVM_SEQ_VARIABLES` and `_UVM_SEQ_METHODS` (scenario 30 of `test:e2e`
 *     compares them where the generator has them);
 *   - `type_id` (`uvm_object_utils`) and `do_item` (the generated body's task);
 *   - what the TEST has: its `seq`, `e`, `env_cfg`, and `run_phase`'s `phase`.
 * A virtual sequence has a `p_sequencer` as well. A TEST may have these names:
 * nothing names a test's class inside a class.
 */
export const UVM_SEQUENCE_VARIABLES: readonly string[] = ["req", "rsp", "m_sequencer"];
export const UVM_SEQUENCE_METHODS: readonly string[] = `
    accept_tr begin_child_tr begin_tr body clear_response_queue clone compare constraint_mode
    convert2string copy create create_item disable_recording do_accept_tr do_begin_tr do_compare
    do_copy do_end_tr do_kill do_pack do_print do_record do_unpack enable_recording end_tr
    finish_item get_accept_time get_automatic_phase_objection get_begin_time get_current_item
    get_depth get_end_time get_event_pool get_full_name get_initiator get_inst_count get_inst_id
    get_name get_object_type get_parent_sequence get_priority get_randstate get_response
    get_root_sequence get_root_sequence_name get_sequence_id get_sequence_path
    get_sequence_state get_sequencer get_starting_phase get_tr_handle get_transaction_id
    get_type get_type_name get_use_sequence_info grab has_lock is_active is_blocked is_item
    is_recording_enabled is_relevant kill lock mid_do pack pack_bytes pack_ints pack_longints
    post_body post_do post_randomize post_start pre_body pre_do pre_randomize pre_start print
    put_response rand_mode randomize record response_handler send_request
    set_automatic_phase_objection set_depth set_id_info set_initiator set_item_context set_name
    set_parent_sequence set_priority set_randstate set_sequence_id set_sequencer
    set_starting_phase set_transaction_id set_use_sequence_info sprint srandom start start_item
    ungrab unlock unpack unpack_bytes unpack_ints unpack_longints use_response_handler
    wait_for_grant wait_for_item_done wait_for_relevant wait_for_sequence_state
`.trim().split(/\s+/);
const SEQUENCE_MEMBERS: ReadonlySet<string> = new Set([
  ...UVM_SEQUENCE_VARIABLES,
  ...UVM_SEQUENCE_METHODS,
  "type_id", "do_item", "phase", "seq", "e", "env_cfg",
]);

/** why a sequence (`virtual`: a virtual one) cannot have this name, or null */
export function sequenceMemberBlocker(name: string, virtual = false): string | null {
  return SEQUENCE_MEMBERS.has(name) || (virtual && name === "p_sequencer")
    ? `"${name}" is a name the generated sequence, or the test that starts it, uses for something of its own — a class of that name is hidden there, and the bench does not elaborate`
    : null;
}

/** the classes QuickUVM generates for an agent, by name: `<agent>_seq` (the
 *  default sequence), the components, the package — a library sequence cannot
 *  take one of these names, and an agent cannot take a name that makes one of
 *  them collide with an existing library sequence */
export function agentGeneratedNames(agent: string): string[] {
  return [
    "seq", "agent", "cfg", "cov", "driver", "monitor", "sequencer", "responder_seq", "pkg",
    // the interface and the sequence item, as `createAgent` names them
    "if", "seq_item",
  ].map((sfx) => `${agent}_${sfx}`);
}

/**
 * Why an agent cannot be NAMED `name`, as far as the sequence libraries go, or
 * null: a library sequence of the configuration already has one of the names
 * that agent would generate (`<name>_seq`, `<name>_driver`, …). The two classes
 * would be one generated file, which quick-uvm refuses (since 1.6.0,
 * QuickUVM#129; before, exit 0) — the wall of `sequenceNameBlocker`, seen from
 * the other side.
 */
export function agentNameVsSequences(
  agents: readonly unknown[] | undefined,
  name: string
): string | null {
  // file names: letter case apart, as quick-uvm compares them
  const generated = new Set(agentGeneratedNames(name).map((n) => n.toLowerCase()));
  for (const a of Array.isArray(agents) ? agents : []) {
    for (const s of sequencesOf(a)) {
      if (typeof s.name === "string" && generated.has(s.name.toLowerCase())) {
        const owner = (a as { name?: unknown } | null)?.name;
        return `an agent "${name}" would generate a class "${s.name}", which is already a sequence of agent "${typeof owner === "string" ? owner : "?"}"`;
      }
    }
  }
  return null;
}

/** one thing about the sequences of a configuration that QuickUVM refuses at
 *  generate — a test's selector, a virtual-sequence step, a library entry */
export interface SequenceIssue {
  what: "test" | "vseq" | "sequence";
  /** the test, the virtual sequence or the library sequence the issue is on */
  owner: string;
  /** the index of that owner in its list (tests / virtual_sequences / the
   *  agent's sequences), for the position in the text */
  index: number;
  /** the agent involved ("" when the entry names none) */
  agent: string;
  /** the sequence named (a selector's, a step's), or the library sequence */
  sequence: string;
  why:
    | "unknown-agent"
    | "unknown-sequence"
    | "passive"
    | "responder"
    | "multi-instance"
    | "count-on-nested"
    | "field"
    | "step"
    | "no-steps"
    | "nested-count";
  /** `field`: the field; `step`: the step */
  detail?: string;
  /** `what: "vseq"`: the index of the step in the virtual sequence's body */
  step?: number;
}

/**
 * Everything about the sequences of a configuration that QuickUVM would refuse
 * (each a validator of quick-uvm 1.3.0). The editor's own gestures cannot write
 * these — but a gesture ELSEWHERE can: an agent made passive or a responder
 * under a test that runs its sequence, a stepped field given an enum or a
 * constraint, an agent replicated. Reported as findings (the diagram and the
 * Problems panel), so the first sign is not a failed "Generate testbench".
 * Defensive: it runs on every edit of a file being typed.
 */
export function sequenceIssues(config: {
  agents?: unknown;
  tests?: unknown;
  virtual_sequences?: unknown;
}): SequenceIssue[] {
  const out: SequenceIssue[] = [];
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  const obj = (v: unknown): Record<string, unknown> | null =>
    v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  const str = (v: unknown): string => (typeof v === "string" ? v : "");
  const agents = list(config.agents)
    .map(obj)
    .filter((a): a is Record<string, unknown> => a !== null && typeof a.name === "string");
  const byName = new Map(agents.map((a) => [a.name as string, a as QuvmAgent]));

  // the library entries themselves
  for (const a of agents) {
    const agent = a as QuvmAgent;
    if (agent.from_vip !== undefined) {
      continue;
    }
    const steppable = incrementableFields(agent);
    list(a.sequences).forEach((raw, index) => {
      const s = obj(raw);
      const name = str(s?.name);
      if (!s || !name) {
        return;
      }
      const base = { what: "sequence" as const, owner: name, index, agent: str(a.name), sequence: name };
      const kind = str(s.kind) || SEQUENCE_DEFAULT_KIND;
      if (kind === "incrementing" && !steppable.includes(str(s.field))) {
        out.push({ ...base, why: "field", detail: str(s.field) });
      }
      if (kind === "nested") {
        const steps = list(s.steps).map(str);
        if (!steps.length) {
          out.push({ ...base, why: "no-steps" });
        }
        if (s.count !== undefined && s.count !== null && Number(s.count) !== SEQUENCE_DEFAULT_COUNT) {
          out.push({ ...base, why: "nested-count" });
        }
        const plain = nestableSteps(agent, name);
        const bad = steps.find((st) => !plain.includes(st));
        if (bad !== undefined) {
          out.push({ ...base, why: "step", detail: bad });
        }
      }
    });
  }

  /** why `sequence` cannot run on `agent`'s sequencer, or null */
  const runnable = (
    agentName: string,
    sequence: string,
    allowDefault: boolean
  ): SequenceIssue["why"] | null => {
    const agent = byName.get(agentName);
    if (!agent) {
      return "unknown-agent";
    }
    if (no(agent.active)) {
      return "passive";
    }
    if (agent.mode === "responder" && !yes(agent.proactive)) {
      return "responder";
    }
    if (agent.from_vip !== undefined) {
      return null; // the VIP's library is in its manifest
    }
    const known = sequencesOf(agent).some((s) => s.name === sequence);
    return known || (allowDefault && sequence === `${agentName}_seq`) ? null : "unknown-sequence";
  };

  list(config.tests).forEach((raw, index) => {
    const t = obj(raw);
    const sel = obj(t?.sequence);
    if (!t || !sel) {
      return;
    }
    const agentName = str(sel.agent);
    const sequence = str(sel.name);
    const base = { what: "test" as const, owner: str(t.name), index, agent: agentName, sequence };
    const why = runnable(agentName, sequence, false);
    if (why) {
      out.push({ ...base, why });
      return;
    }
    const agent = byName.get(agentName) as QuvmAgent;
    if ((agent.replicas ?? 1) > 1 || (Array.isArray(agent.instances) && agent.instances.length)) {
      out.push({ ...base, why: "multi-instance" });
      return;
    }
    const lib = sequencesOf(agent).find((s) => s.name === sequence);
    if (sel.count !== undefined && sel.count !== null && lib?.kind === "nested") {
      out.push({ ...base, why: "count-on-nested" });
    }
  });

  list(config.virtual_sequences).forEach((raw, index) => {
    const v = obj(raw);
    if (!v) {
      return;
    }
    list(v.body).forEach((rawStep, step) => {
      const st = obj(rawStep);
      if (!st) {
        return;
      }
      const agentName = str(st.agent);
      const sequence = str(st.sequence);
      const why = runnable(agentName, sequence, true);
      if (why) {
        out.push({ what: "vseq", owner: str(v.name), index, agent: agentName, sequence, why, step });
      }
    });
  });
  return out;
}
