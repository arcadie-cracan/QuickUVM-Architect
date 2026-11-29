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
 */
function yes(v: unknown): boolean {
  return v === true || (typeof v === "string" && /^(y|yes|on|true)$/i.test(v));
}
export function no(v: unknown): boolean {
  return v === false || (typeof v === "string" && /^(n|no|off|false)$/i.test(v));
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

/** what a test's `num_items` does on this bench */
export interface TestItemsNote {
  /** `shared`: the first test's count, which every other test's default
   *  sequences repeat too; `unused`: a later test's count, read nowhere;
   *  `clocks`: a responder-only bench, where it is that test's own length */
  kind: "shared" | "unused" | "clocks";
  text: string;
}

/**
 * What the Items row of test `index` should say, or null when there is nothing
 * to add (or nothing certain). `tests[].num_items` reads as "how many items
 * this test sends"; QuickUVM renders an agent's default sequence `<agent>_seq`
 * ONCE, with the FIRST test's count, and every test and virtual sequence that
 * starts it repeats that — a later test's `num_items` appears nowhere in the
 * generated code (QuickUVM#132). Probed on quick-uvm 1.3.0 with 777 on the first
 * test and 333 on the second, on each shape: one agent, two agents (the auto
 * virtual sequence), a library sequence or a virtual sequence on either test,
 * replicas, `layout: packaged`, a passive agent, a responder next to a stimulus
 * agent, a proactive responder. The one exception is a RESPONDER-ONLY bench
 * (active agents, none a test may start a sequence on): there each test waits
 * its own `num_items` clock edges of the primary agent before it ends.
 * Not judged — null: a bench with a `from_vip` agent (its mode is in the VIP's
 * manifest), a composition (`subenvs`), a bench with no agents.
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
  if (!agents.length || subenvs.length || agents.some((a) => a.from_vip !== undefined)) {
    return null;
  }
  const active = agents.filter((a) => !no(a.active));
  const stimulus = active.filter((a) => a.mode !== "responder" || yes(a.proactive));
  if (active.length && !stimulus.length) {
    return {
      kind: "clocks",
      text: "a responder-only bench sends nothing of its own: this is how many clock edges the test waits before it ends",
    };
  }
  const first = tests[0];
  const count = typeof first?.num_items === "number" ? first.num_items : SEQUENCE_DEFAULT_COUNT;
  const firstName = typeof first?.name === "string" ? first.name : "";
  if (index === 0) {
    return tests.length > 1
      ? { kind: "shared", text: "also the length of every default sequence in the other tests" }
      : null;
  }
  const where = `the default sequences repeat the first test's count (${firstName}: ${count})`;
  return {
    kind: "unused",
    text:
      test.num_items != null
        ? `no effect — ${where}. Clear it, or give this test a library sequence with its own count (the Sequence row)`
        : `${where} — a value here would have no effect`,
  };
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
 * that agent would generate (`<name>_seq`, `<name>_driver`, …). quick-uvm 1.3.0
 * accepts it and writes the two classes into one file (exit 0) — the wall of
 * `sequenceNameBlocker`, seen from the other side.
 */
export function agentNameVsSequences(
  agents: readonly unknown[] | undefined,
  name: string
): string | null {
  const generated = new Set(agentGeneratedNames(name));
  for (const a of Array.isArray(agents) ? agents : []) {
    for (const s of sequencesOf(a)) {
      if (typeof s.name === "string" && generated.has(s.name)) {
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
    | "no-steps";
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
