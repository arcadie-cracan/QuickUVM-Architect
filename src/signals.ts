// The "Signals" view's model (docs/08 R24) — pure, no vscode.
//
// The bench's clock and reset domains as a tree, with the agents under the
// domain they are on. Under a domain LIST an agent without a `clock:` /
// `reset:` of its own is in an "Unconnected" folder, which says where the
// generator puts it instead of hiding the default (probed on quick-uvm 1.1.0):
//   clock — the FIRST domain of the list (not the one `dut.clock` names);
//   reset — the reset RELEASED ON THE AGENT'S CLOCK (the entry whose `clock:`
//           is that clock), and only without one, the first entry.
// Dragging an agent onto a domain writes that key; onto "Unconnected", removes
// it. With a single clock or reset (a mapping) there is nothing to assign —
// and an agent that names one anyway is refused by the generator, so it is
// flagged. Who drives a single reset is `resetDriver`, the generator's rule:
// the row says "driven by the testbench top" when the top does (written, or an
// `external` left unset — under a clock list too, since quick-uvm 1.2.0; 1.1.0
// generated no reset there and the row said so). A composition has no domains to
// assign: its own agents run on the clock and reset the top generates for them
// (quick-uvm 1.8.0, QuickUVM#145 — `boundaryResetGenerated`), or on a composed
// block's (`block:`). Both groups have a row for the top's and one per block, and
// dragging an agent onto a block writes that key, onto the top's removes it.
//
// Tested in `npm run test:signals`.

import type { QuvmAgent, QuvmConfig } from "./quickuvm";
import { agentBlock, blockReset, BOUNDARY_RESET, boundaryResetGenerated, isComposition, resetDriver } from "./quickuvm";
import { agentBlockProblem, agentBlockWhy, blockRead } from "./refusals";
import { no, yes } from "./sequences";

/** the composed blocks' configurations by subenv name (the host reads them) */
export type BlockConfigs = Record<string, QuvmConfig | null | undefined>;

export type SignalField = "clock" | "reset";
/** the key a drop writes: a domain's, or a composition's `block:` */
export type AssignField = SignalField | "block";

export interface SignalNode {
  id: string;
  kind: "group" | "domain" | "unassigned" | "agent" | "note";
  label: string;
  description?: string;
  /** group / domain / unassigned / agent: which key the subtree is about */
  field?: SignalField;
  /** domain: its name; unassigned: "" */
  domain?: string;
  /** domain, on a composition: the block whose clock and reset it is ("" = the top's
   *  own) — what a drop writes as the agent's `block:` */
  block?: string;
  /** agent: its name */
  agent?: string;
  /** agent: why it cannot be dragged (a VIP reference takes no `clock:`) */
  fixed?: string;
  children: SignalNode[];
}

const list = <T>(v: unknown): T[] => (Array.isArray(v) ? (v as T[]) : []);
const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

interface DomainInfo {
  name: string;
  description: string;
  /** a reset domain: the clock its release is synchronised to */
  clock?: string;
}

interface Domains {
  listed: boolean;
  domains: DomainInfo[];
  /** a mapping: the name an agent's own key may carry ("" = none is accepted) */
  declared?: string;
}

/** a clock's period and who drives it */
const clockText = (d: Record<string, unknown>): string =>
  `${typeof d.period === "number" ? d.period : 10} ${typeof d.unit === "string" ? d.unit : "ns"}` +
  (d.source === "dut" ? " — driven by the DUT" : "");

/** a mapping, or the first entry of a list of one (a composed block's `clock:` / `reset:`) */
const firstOf = (v: unknown): Record<string, unknown> => {
  const d = Array.isArray(v) ? (v as unknown[])[0] : v;
  return isObj(d) ? d : {};
};

/** the declared clock domains; `listed` = a LIST (agents can be assigned) */
function clockDomains(cfg: QuvmConfig): Domains {
  const raw = cfg.clock as unknown;
  if (Array.isArray(raw)) {
    return {
      listed: true,
      domains: raw
        .filter(isObj)
        .filter((d) => typeof d.name === "string" && d.name)
        .map((d) => ({ name: d.name as string, description: clockText(d) })),
    };
  }
  const map = isObj(raw) ? raw : {};
  // the row is labelled with the DUT's clock PORT; the single clock's own name
  // (what an agent's `clock:` would have to say) is `clock.name`, default "clk"
  const declared = (typeof map.name === "string" && map.name) || "clk";
  const name = (typeof cfg.dut?.clock === "string" && cfg.dut.clock) || declared;
  return { listed: false, domains: [{ name, description: clockText(map) }], declared };
}

function resetDomains(cfg: QuvmConfig): Domains {
  const raw = cfg.reset as unknown;
  const polarity = (d: Record<string, unknown>): string =>
    d.active_low === false ? "active high" : "active low";
  if (Array.isArray(raw)) {
    return {
      listed: true,
      domains: raw
        .filter(isObj)
        .filter((d) => typeof d.name === "string" && d.name)
        .map((d) => ({
          name: d.name as string,
          description:
            polarity(d) +
            (typeof d.clock === "string" && d.clock ? `, released on ${d.clock}` : "") +
            (cfg.dut?.reset === d.name ? " — the DUT's reset port" : ""),
          ...(typeof d.clock === "string" && d.clock ? { clock: d.clock } : {}),
        })),
    };
  }
  const name = typeof cfg.dut?.reset === "string" ? cfg.dut.reset : "";
  if (!name) {
    return { listed: false, domains: [] };
  }
  const map = isObj(raw) ? raw : {};
  // `external: true` is external to the AGENTS — the testbench top generates
  // the reset (D25); it does not mean "not driven by the bench". Left unset with
  // no agent declaring the port, it is the same to quick-uvm >= 1.2.0, under a
  // clock list too (re-probed on 1.4.0: 1.1.0 generated NO reset
  // there, and this row said "NOT GENERATED")
  // the generator's own rule (`resetDriver`): not next to a `reset_port`, not on
  // a combinational DUT or a subsystem top (review)
  const topDriven = resetDriver(cfg) === "top";
  return {
    listed: false,
    domains: [
      {
        name,
        description: polarity(map) + (topDriven ? ", driven by the testbench top" : ""),
      },
    ],
    declared: "", // an agent `reset:` under a single reset is refused ("not a declared reset")
  };
}

/** the value of an agent's own `clock:` / `reset:` key ("" = none) */
const ownKey = (a: QuvmAgent, field: SignalField): string => {
  const v = (a as Record<string, unknown>)[field];
  return typeof v === "string" ? v : "";
};

function group(
  field: SignalField,
  label: string,
  info: Domains,
  agents: readonly QuvmAgent[],
  empty: string,
  /** resets only: the clock domain an agent samples (its own, or the first) */
  clockOf?: (a: QuvmAgent) => string
): SignalNode {
  const root: SignalNode = { id: field, kind: "group", label, field, children: [] };
  if (!info.domains.length) {
    root.children.push({ id: `${field}:none`, kind: "note", label: empty, children: [] });
    return root;
  }
  // a TreeItem id must be unique in the tree: two agents (or two entries) with
  // one name — a copy mid-edit — get a `#n` suffix instead of colliding
  const seen = new Map<string, number>();
  const uid = (id: string): string => {
    const n = (seen.get(id) ?? 0) + 1;
    seen.set(id, n);
    return n === 1 ? id : `${id}#${n}`;
  };
  const agentNode = (a: QuvmAgent, parent: string, description?: string): SignalNode => ({
    id: uid(`${parent}/${a.name}`),
    kind: "agent",
    label: a.name ?? "?",
    description,
    field,
    agent: a.name,
    ...(a.from_vip ? { fixed: "a VIP reference: its clocking is the VIP's" } : {}),
    children: [],
  });
  const named = agents.filter((a) => a.name);
  const own = (a: QuvmAgent): string => ownKey(a, field);
  if (!info.listed) {
    // one domain: every agent is on it, by construction — nothing to assign.
    // An agent that names one ANYWAY is refused by the generator unless it is
    // the single clock's own name ("not a declared clock / reset"): flagged
    const d = info.domains[0];
    root.children.push({
      id: `${field}:${d.name}`,
      kind: "domain",
      label: d.name,
      description: d.description,
      field,
      domain: d.name,
      children: named.map((a) =>
        agentNode(
          a,
          `${field}:${d.name}`,
          own(a) && own(a) !== info.declared
            ? `${field}: ${own(a)} — not a declared ${field}: quick-uvm refuses it (remove the key)`
            : undefined
        )
      ),
    });
    return root;
  }
  const declared = new Set(info.domains.map((d) => d.name));
  for (const d of info.domains) {
    const id = uid(`${field}:${d.name}`);
    root.children.push({
      id,
      kind: "domain",
      label: d.name,
      description: d.description,
      field,
      domain: d.name,
      children: named.filter((a) => own(a) === d.name).map((a) => agentNode(a, id)),
    });
  }
  // no key of their own — or one naming a domain that is not declared, which
  // quick-uvm refuses: shown here with what it says, never dropped from the tree
  const loose = named.filter((a) => !declared.has(own(a)));
  const first = info.domains[0].name;
  // where the generator puts an agent with no key: a clock — the first domain;
  // a reset — the one released on the agent's clock, else the first
  const lands = (a: QuvmAgent): string =>
    (clockOf && info.domains.find((d) => d.clock && d.clock === clockOf(a))?.name) || first;
  root.children.push({
    id: `${field}:`,
    kind: "unassigned",
    label: "Unconnected",
    description:
      (loose.length ? "" : "none — ") +
      (clockOf
        ? `quick-uvm gives each the reset released on its clock, else ${first}`
        : `quick-uvm puts these on ${first}, the first domain`),
    field,
    domain: "",
    children: loose.map((a) =>
      agentNode(
        a,
        `${field}:`,
        own(a)
          ? `${field}: ${own(a)} — not a declared domain`
          : a.from_vip
            ? "VIP reference"
            : `→ ${lands(a)}`
      )
    ),
  });
  return root;
}

/**
 * A composition's Clocks or Resets group: a row for what the top generates — its
 * `clk`, or the boundary reset `rst_n` — with the boundary agents that name no
 * `block:`, and a row per composed block with the agents that name it. A drop on
 * one of them writes or removes that key, so every row is there, a block no agent
 * is on included. `blocks` unknown: the top's row says when its net is generated
 * instead of claiming, and a block that cannot take an agent is not told.
 */
function compositionGroup(
  field: SignalField,
  config: QuvmConfig,
  agents: readonly QuvmAgent[],
  blocks?: BlockConfigs
): SignalNode {
  const named = agents.filter((a) => a.name);
  const topName = field === "clock" ? clockDomains(config).declared ?? "clk" : BOUNDARY_RESET;
  const on = (block: string): QuvmAgent[] => named.filter((a) => (agentBlock(a) ?? "") === block);
  const row = (block: string, id: string, label: string, description: string, unknown = false): SignalNode => ({
    id,
    kind: "domain",
    label,
    description,
    field,
    domain: label,
    block,
    children: on(block).map((a, i, all) => {
      const written = agentBlock(a) !== null; // (an empty name is under the top's: no block has it)
      const p = written && !unknown ? agentBlockProblem(config, a, block, blocks) : null;
      const own = block && !a.from_vip && (a.clock || a.reset);
      const key = ownKey(a, field);
      return {
        id: `${id}/${a.name}${all.findIndex((b) => b.name === a.name) === i ? "" : `#${i}`}`,
        kind: "agent" as const,
        label: a.name ?? "?",
        description: own
          ? agentBlockWhy({ why: "domains", block })
          : p && (!block || p.why === "reset-port" || p.why === "late" || p.why === "vip-late")
            ? agentBlockWhy(p)
            : key && !(field === "clock" && key === topName)
              ? `${field}: ${key} — not a declared ${field}: quick-uvm refuses it (remove the key)`
              : field === "reset" && a.from_vip
                ? "VIP reference — takes it if its interface has a reset"
                : undefined,
        field,
        agent: a.name,
        children: [],
      };
    }),
  });
  const subenvs = [
    ...new Set(list<{ name?: unknown }>(config.subenvs).filter(isObj).map((b) => b.name)),
  ].filter((n): n is string => typeof n === "string" && n !== "");
  const unknown = [...new Set(named.map((a) => agentBlock(a)))].filter(
    (b): b is string => b !== null && b !== "" && !subenvs.includes(b)
  );
  return {
    id: field,
    kind: "group",
    label: field === "clock" ? "Clocks" : "Resets",
    field,
    children: [
      row("", `${field}:${topName}`, topName, topRow(field, config, on(""), subenvs, blocks)),
      ...subenvs.map((b) => row(b, `${field}:block:${b}`, b, blockRow(field, config, b, blocks))),
      ...unknown.map((b) =>
        row(b, `${field}:block:${b}`, b, "no composed block has this name: quick-uvm refuses it", true)
      ),
    ],
  };
}

/** what the row of the top's own clock or reset says */
function topRow(
  field: SignalField,
  config: QuvmConfig,
  free: readonly QuvmAgent[],
  subenvs: readonly string[],
  blocks?: BlockConfigs
): string {
  const whose = "the agents without `block:`";
  if (field === "reset") {
    if (!free.length) {
      return `${whose}: none, so the testbench top generates no ${BOUNDARY_RESET}`;
    }
    const generated = boundaryResetGenerated(config, blocks);
    return generated === false
      ? "not generated: no composed block is clocked with a reset the top drives"
      : "active low, generated by the testbench top for its boundary agents — released once the clocked blocks are out of their resets" +
          (generated === null ? " (when a composed block is clocked with a reset, or a VIP agent takes one)" : "");
  }
  const read = subenvs.map((b) => blocks?.[b]);
  // the top's clock runs the combinational blocks too
  const used = free.length > 0 || read.some((b) => isObj(b) && isObj(b.dut) && yes(b.dut.combinational));
  const known = read.every((b) => blockRead(b) && !isComposition(b));
  return used || !known
    ? `${clockText(firstOf(config.clock))}, the top's own: ${whose} and the combinational blocks`
    : `${whose}: none, so the testbench top generates no clock of its own`;
}

/** what a composed block's row says: its clock or reset, or why no agent can run on it */
function blockRow(field: SignalField, config: QuvmConfig, block: string, blocks?: BlockConfigs): string {
  const of = blocks?.[block];
  const p = agentBlockProblem(config, null, block, blocks);
  if (p) {
    return `no agent can run on this block: ${agentBlockWhy(p)}`;
  }
  const what = `the ${field} of block ${block}, for the agents that name it (\`block: ${block}\`)`;
  if (!blockRead(of)) {
    return `${what} — its configuration was not read`;
  }
  if (field === "clock") {
    return `${clockText(firstOf(of.clock))} — ${what}`;
  }
  const reset = blockReset(of);
  return reset === null
    ? "the block has no reset"
    : `${reset ? `${reset}, ${no(firstOf(of.reset).active_low) ? "active high" : "active low"} — ` : ""}${what}`;
}

/** the tree: a "Clocks" and a "Resets" group; [] without a configuration */
export function buildSignalsTree(config: QuvmConfig | null | undefined, blocks?: BlockConfigs): SignalNode[] {
  if (!config || !config.dut?.name) {
    return [];
  }
  const agents = list<QuvmAgent>(config.agents).filter(isObj) as QuvmAgent[];
  const clocks = clockDomains(config);
  // the clock an agent samples: its own when that is a declared domain, else
  // the first (under a mapping there is one)
  const clockNames = new Set(clocks.domains.map((d) => d.name));
  const clockOf = (a: QuvmAgent): string => {
    const own = ownKey(a, "clock");
    return clocks.listed && clockNames.has(own) ? own : clocks.domains[0]?.name ?? "";
  };
  return [
    isComposition(config)
      ? compositionGroup("clock", config, agents, blocks)
      : group("clock", "Clocks", clocks, agents, "no clock"),
    isComposition(config)
      ? compositionGroup("reset", config, agents, blocks)
      : group("reset", "Resets", resetDomains(config), agents, "no reset (dut.reset is empty)", clockOf),
  ];
}

export type DropPlan =
  | { ok: true; field: AssignField; value: string; agents: string[] }
  | { ok: false; reason: string };

/**
 * What dropping agents on a node writes: the node decides the KEY (a clock
 * domain sets `clock:`, a reset domain `reset:`) and the value ("" on
 * "Unconnected": the key goes). Refused where there is nothing to assign — a
 * single clock or reset — and for a VIP reference; an agent already there is
 * left out, and a drop that changes nothing is refused rather than written.
 *
 * On a composition a row is the top's or a block's (`SignalNode.block`), in both
 * groups: the drop writes `block:`, or removes it on the top's. Refused where
 * quick-uvm refuses it (`agentBlockProblem`); a VIP's agent can have the key.
 */
export function dropPlan(
  config: QuvmConfig | null | undefined,
  target: Pick<SignalNode, "kind" | "field" | "domain" | "block"> | undefined,
  agentNames: readonly string[],
  blocks?: BlockConfigs
): DropPlan {
  if (!config || !target || !target.field || (target.kind !== "domain" && target.kind !== "unassigned")) {
    return { ok: false, reason: "drop an agent on a clock or reset domain" };
  }
  const field = target.field;
  const block = target.block;
  if (block !== undefined) {
    const moved = (list<QuvmAgent>(config.agents).filter(isObj) as QuvmAgent[]).filter(
      (a) => a.name && agentNames.includes(a.name) && agentBlock(a) !== (block || null)
    );
    for (const a of block ? moved : []) {
      const p = agentBlockProblem(config, a, block, blocks);
      if (p) {
        return { ok: false, reason: `${a.name} cannot run on block ${block}: ${agentBlockWhy(p)}` };
      }
    }
    return moved.length
      ? { ok: true, field: "block", value: block, agents: [...new Set(moved.map((a) => a.name as string))] }
      : { ok: false, reason: "already there" };
  }
  const info = field === "clock" ? clockDomains(config) : resetDomains(config);
  if (!info.listed) {
    return {
      ok: false,
      reason: `the bench has one ${field}: every agent is on it — add a ${field} domain first`,
    };
  }
  const value = target.kind === "unassigned" ? "" : target.domain ?? "";
  if (value && !info.domains.some((d) => d.name === value)) {
    return { ok: false, reason: `${value} is not a declared ${field} domain` };
  }
  const byName = new Map(
    (list<QuvmAgent>(config.agents).filter(isObj) as QuvmAgent[]).map((a) => [a.name, a])
  );
  const agents: string[] = [];
  for (const n of new Set(agentNames)) {
    const a = byName.get(n);
    if (!a) {
      continue;
    }
    if (a.from_vip) {
      return { ok: false, reason: `${n} is a VIP reference: its ${field} is the VIP's` };
    }
    const cur = (a as Record<string, unknown>)[field];
    if ((typeof cur === "string" ? cur : "") !== value) {
      agents.push(n);
    }
  }
  if (!agents.length) {
    return { ok: false, reason: "already there" };
  }
  return { ok: true, field, value, agents };
}
