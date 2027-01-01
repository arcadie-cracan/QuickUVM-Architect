// What a test STARTS: the sequence, the sequencer it runs on, and which agents
// that gives stimulus to. Pure — the verification tree (host), the diagram and
// the Properties panel (webview) read this one rule; `npm run test:teststart`,
// and scenario 29 of `test:e2e` compares it with the generated tests.
//
// It mirrors quick-uvm's `test.svh.j2` (a flat bench) and `subsystem_test_start`
// (a composition), read on 1.9.0. In that order: a bench whose agents only watch
// or only answer starts nothing and waits; a replicated agent runs its default
// sequence on every instance; the test's `vseq:`; its `sequence:`; the automatic
// virtual sequence; the default sequence of the first agent that sends.
//
// `quick-uvm resolve` says it for a composition only, and reads the file on DISK:
// the diagram and the panel follow the text being edited.

import type { QuvmAgent, QuvmConfig, QuvmTest } from "./quickuvm";
import { no, sequencesOf, yes } from "./sequences";

export interface TestStep {
  /** the agent that gets the sequence, or the composed block */
  target: string;
  block: boolean;
  /** the sequence; null for a block whose configuration was not read */
  sequence: string | null;
}

export interface TestStart {
  /** the class the test starts; null = none (`waits`) */
  sequence: string | null;
  /** where: the virtual sequencer, an agent's own, every instance of an agent */
  on: { kind: "vsqr" } | { kind: "agent" | "instances"; agent: string } | null;
  /** a virtual sequence's steps at the same time, or one after another */
  parallel: boolean;
  /** what reaches each agent, in order */
  steps: TestStep[];
  /** a nested library sequence: the sequences it starts, in order */
  nested: string[];
  /** how many items the one sequence sends, where the file says it for certain */
  items: number | null;
  /** starts nothing: why, and for how many clock periods the test waits */
  waits: { why: "passive" | "responder"; periods: number } | null;
  /** the generator's own virtual sequence, not one the file declares */
  automatic: boolean;
  /** the test names a sequence the file does not declare (quick-uvm refuses it) */
  unknown: boolean;
  /** the VIP agents it counts as sending without having read their manifest: only
   *  the manifest says whether an agent of a VIP sends, watches or answers */
  assumes: string[];
  /** the agents and blocks that get nothing from this test; `role` = by design,
   *  whatever the test: a passive agent watches, a responder answers the DUT */
  idle: { name: string; role: "watches" | "answers" | null }[];
}

export interface ShownTest {
  name: string;
  /** no `tests:` in the file: quick-uvm generates `test1` */
  inferred: boolean;
  test: QuvmTest;
}

const maps = <T>(v: unknown): T[] =>
  Array.isArray(v) ? (v.filter((x) => x !== null && typeof x === "object" && !Array.isArray(x)) as T[]) : [];
const text = (v: unknown): string => (typeof v === "string" ? v : "");
const named = <T extends { name?: unknown }>(v: unknown): (T & { name: string })[] =>
  maps<T>(v).filter((x): x is T & { name: string } => text(x.name) !== "");

/** the tests quick-uvm generates from `tests:` — its default `test1` without the
 *  key, none for a VIP (it is no bench) or an empty list */
export function testsOf(config: QuvmConfig | null | undefined): ShownTest[] {
  if (!config || config.kind === "vip") {
    return [];
  }
  const tests: unknown = config.tests;
  if (tests === undefined || tests === null) {
    return [{ name: "test1", inferred: true, test: { name: "test1" } }];
  }
  return named<QuvmTest>(tests).map((test) => ({ name: test.name, inferred: false, test }));
}

/** the test on screen: the one asked for while it exists, else the first */
export function shownTest(
  config: QuvmConfig | null | undefined,
  wanted: string | null | undefined
): ShownTest | null {
  const tests = testsOf(config);
  return tests.find((t) => t.name === wanted) ?? tests[0] ?? null;
}

/**
 * The test to show after an edit: the one that was on screen while it is there. A
 * test just added is shown (it is what the user is working on), and one renamed in
 * the text is followed.
 */
export function nextShown(
  before: QuvmConfig | null | undefined,
  after: QuvmConfig | null | undefined,
  wanted: string | null
): string | null {
  const was = testsOf(before);
  const now = testsOf(after);
  const shown = shownTest(before, wanted)?.name;
  const added = now.filter((t) => !was.some((w) => w.name === t.name));
  return was.length && added.length === 1 && (now.length > was.length || !now.some((t) => t.name === shown))
    ? added[0].name
    : wanted;
}

const isVip = (a: QuvmAgent): boolean => a.from_vip !== undefined && a.from_vip !== null;
/** where `blocks` holds the configuration a VIP's manifest gives its agent (as a
 *  bench of that one agent; no subenv can have this name) */
export const vipKey = (agent: string): string => `vip:${agent}`;
const sends = (a: QuvmAgent): boolean =>
  !no(a.active) && (a.mode !== "responder" || yes(a.proactive));
const instances = (a: QuvmAgent): boolean =>
  Number(a.replicas ?? 1) > 1 || (Array.isArray(a.instances) && a.instances.length > 0);
const defaultSequence = (a: QuvmAgent): string => `${a.name}_seq`;

type Subenv = { name: string; config?: unknown; namespace?: unknown };
const pathOf = (s: Subenv): string => text(s.config).replace(/\\/g, "/").replace(/^(\.\/)+/, "");

/** what the generator puts before the names of a block's classes
 *  (`SubenvConfig.resolve_prefix`): the subenv's name where its configuration is
 *  composed more than once, unless `namespace:` says otherwise */
export function blockPrefix(s: Subenv, all: readonly Subenv[]): string {
  const ns = s.namespace;
  if (ns === undefined || ns === null) {
    return pathOf(s) && all.filter((o) => pathOf(o) === pathOf(s)).length > 1 ? `${s.name}_` : "";
  }
  return no(ns) ? "" : yes(ns) ? `${s.name}_` : `${String(ns)}_`;
}

/** what a composition's own sequence starts in one block (`subenv_top_vseq`): the
 *  default sequence of each of its agents that sends, or a nested composition's own */
function blockSteps(s: Subenv, all: readonly Subenv[], block: QuvmConfig | undefined): TestStep[] {
  const { name } = s;
  if (!block) {
    return [{ target: name, block: true, sequence: null }];
  }
  const prefix = blockPrefix(s, all);
  if (maps(block.subenvs).length) {
    return [{ target: name, block: true, sequence: `${prefix}${block.dut?.name ?? "top"}_vseq` }];
  }
  return named<QuvmAgent>(block.agents)
    .filter((a) => !no(a.active) && a.mode !== "responder")
    .map((a) => ({ target: name, block: true, sequence: prefix + defaultSequence(a) }));
}

/**
 * What `test` starts on this bench. `blocks` are the composed blocks'
 * configurations by subenv name, and the VIP agents' by `vipKey`, where the caller
 * has read them.
 */
export function testStart(
  config: QuvmConfig,
  test: QuvmTest,
  blocks?: Readonly<Record<string, QuvmConfig>>
): TestStart {
  const unread = new Set<string>();
  const agents = named<QuvmAgent>(config.agents).map((a) => {
    if (!isVip(a)) {
      return a;
    }
    const own = maps<QuvmAgent>(blocks?.[vipKey(a.name)]?.agents)[0];
    if (!own) {
      unread.add(a.name);
    }
    return own ? { ...own, name: a.name, from_vip: a.from_vip } : a;
  });
  const subenvs = named<Partial<Subenv>>(config.subenvs);
  const stimulus = agents.filter(sends);
  const own = `${config.dut?.name ?? config.project?.name ?? "top"}_vseq`;
  const start = (s: Partial<TestStart>): TestStart => {
    const steps = s.steps ?? [];
    const reached = new Set(steps.map((x) => `${x.block}|${x.target}`));
    return {
      sequence: null, on: null, parallel: false, nested: [], items: null, waits: null, automatic: false, unknown: false, assumes: [],
      ...s,
      steps,
      idle: [
        ...agents.filter((a) => !reached.has(`false|${a.name}`)).map((a) => ({
          name: a.name,
          role: no(a.active) ? ("watches" as const) : sends(a) ? null : ("answers" as const),
        })),
        ...subenvs.filter((b) => !reached.has(`true|${b.name}`)).map((b) => ({ name: b.name, role: null })),
      ],
    };
  };
  const step = (a: QuvmAgent & { name: string }): TestStep => ({
    target: a.name,
    block: false,
    sequence: defaultSequence(a),
  });

  /** a start nobody selected: it depends on who sends */
  const byDefault = (s: Partial<TestStart>): TestStart =>
    start({ ...s, assumes: (s.steps ?? []).flatMap((x) => (!x.block && unread.has(x.target) ? [x.target] : [])) });

  // (`1_000` is a thousand to the generator's YAML)
  const count = (v: unknown, otherwise: number): number => {
    const n = typeof v === "string" ? Number(v.replace(/(\d)_(?=\d)/g, "$1") || NaN) : typeof v === "number" ? v : NaN;
    return Number.isFinite(n) ? n : otherwise;
  };
  // what each default sequence sends; a composition's do not follow the test's count
  const items = subenvs.length ? null : count(test.num_items, 100);

  if (!subenvs.length) {
    const active = agents.some((a) => !no(a.active));
    if (!stimulus.length && agents.length) {
      return start({ waits: { why: active ? "responder" : "passive", periods: count(test.num_items, 100) } });
    }
    const many = agents.filter(instances);
    if (many.length) {
      return byDefault({
        sequence: defaultSequence(many[0]),
        on: { kind: "instances", agent: many[0].name },
        parallel: true,
        items,
        steps: many.map(step),
      });
    }
  }

  const declared = named<{ name?: string; mode?: unknown; body?: unknown }>(config.virtual_sequences);
  /** the sequence nobody wrote: `<dut>_vseq` */
  const automatic = (): TestStart =>
    byDefault({
      sequence: own,
      on: { kind: "vsqr" },
      parallel: config.auto_vseq_mode !== "sequential",
      automatic: true,
      steps: subenvs.length
        ? [
            ...subenvs.flatMap((b) => blockSteps(b, subenvs, blocks?.[b.name])),
            ...agents.filter((a) => !no(a.active)).map(step),
          ]
        : stimulus.map(step),
    });
  // a composition always has its own; a flat bench makes one for two agents or more
  // that send, when none is declared
  const hasOwn =
    subenvs.length > 0 ||
    (!maps(config.virtual_sequences).length && !no(config.auto_virtual_sequences) && stimulus.length >= 2);

  const vseq = text(test.vseq);
  if (vseq) {
    const v = declared.find((x) => x.name === vseq);
    if (!v && hasOwn && vseq === own) {
      return automatic();
    }
    return start({
      sequence: vseq,
      on: { kind: "vsqr" },
      parallel: v?.mode === "parallel",
      unknown: !v,
      steps: maps<{ agent?: unknown; sequence?: unknown }>(v?.body)
        .filter((s) => text(s.agent) !== "")
        .map((s) => ({ target: text(s.agent), block: false, sequence: text(s.sequence) || null })),
    });
  }

  const selected = test.sequence;
  if (selected && typeof selected === "object" && text(selected.name)) {
    const agent = agents.find((a) => a.name === selected.agent);
    const entry = sequencesOf(agent).find((s) => s.name === selected.name);
    const kind = entry?.kind ?? "random";
    return start({
      sequence: text(selected.name),
      items:
        entry && (kind === "random" || kind === "incrementing")
          ? count(selected.count, count(entry.count, 100))
          : null,
      on: { kind: "agent", agent: text(selected.agent) || "?" },
      nested:
        entry?.kind === "nested" && Array.isArray(entry.steps)
          ? entry.steps.filter((s): s is string => typeof s === "string")
          : [],
      unknown: !agent || (!entry && !unread.has(agent.name)), // a VIP's library is in its manifest
      steps: agent ? [{ target: agent.name, block: false, sequence: text(selected.name) }] : [],
    });
  }

  if (subenvs.length ? !no(config.auto_virtual_sequences) || !stimulus.length : hasOwn) {
    return automatic();
  }
  const first = stimulus[0];
  return first
    ? byDefault({
        sequence: defaultSequence(first),
        on: { kind: "agent", agent: first.name },
        items,
        steps: [step(first)],
      })
    : start({}); // no agent yet: nothing to say
}

/** the sequencer, as the generated test names it (`e.<this>`) */
export function sequencerOf(s: TestStart): string | null {
  return !s.on ? null : s.on.kind === "vsqr" ? "vsqr" : `${s.on.agent}${s.on.kind === "instances" ? "[*]" : ""}.sqr`;
}

/** one line for a tree row and for the panel */
export function testStartLine(s: TestStart): string {
  if (s.waits) {
    return `starts no sequence, waits ${s.waits.periods} clock periods`;
  }
  const unsure = s.assumes.length ? ` (if ${s.assumes.join(", ")} sends)` : "";
  return s.on ? `${s.sequence} on ${sequencerOf(s)}${unsure}` : "";
}
