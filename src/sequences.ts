// The rules of an agent's SEQUENCE LIBRARY (`agents[].sequences`, QuickUVM S2,
// decision D28) that both sides need: the host's mutations (src/yamlops.ts) and
// the Properties panel (src/webview/inspector-view.ts). Pure — no `vscode`, no
// `yaml` — so the webview bundle can import it. Each rule is a validator of
// quick_uvm/models.py, probed on quick-uvm 1.3.0 (the messages are quoted in
// docs/quickuvm-schema-reference.md, the sequence-library section).

import type { QuvmAgent, QuvmPort } from "./quickuvm";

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
        p.randomize !== false &&
        rich.enum === undefined &&
        p.type === undefined &&
        p.packed_dims === undefined &&
        p.struct === undefined &&
        !rich.constraint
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
  if (agent.active === false) {
    return "a passive agent builds no sequencer to run a sequence on";
  }
  if (agent.mode === "responder" && agent.proactive !== true) {
    return "a responder's sequencer is owned by its responder sequence";
  }
  if ((agent.replicas ?? 1) > 1 || (Array.isArray(agent.instances) && agent.instances.length)) {
    return "a replicated or multi-instance agent runs its default sequence on every instance";
  }
  return null;
}
