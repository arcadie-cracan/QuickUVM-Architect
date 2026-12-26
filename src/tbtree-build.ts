// The pure construction of the verification tree (no `vscode`), testable in
// Node (scripts/test-tbtree.mjs). Reflects the level hierarchy of the TB
// diagram (D24): Testbench > {DUT, Tests, Env > {agents > {sequencer/driver/monitor},
// scoreboards, coverage, vsqr, subenvs, probes}}. Each node carries `focus`
// (the level that opens on click) + `selectId` (the block to select in that
// level), plus identity ids `<focus>|<blocId>` for reverse reveal
// from the diagram.

import { coveredAgent } from "./coverage";
import { scoreboardNodeIds } from "./quickuvm";
import type { QuvmConfig } from "./quickuvm";
import { testsOf, testStart, testStartLine } from "./teststart";

/** The agents with a coverage collector, from entries in EITHER form (a bare name or
 *  a rich `{agent, coverpoints…}` mapping — docs/07 P3b). */
function coveredAgentNames(config: QuvmConfig): string[] {
  const names = (config.analysis?.coverage ?? [])
    .map((c) => coveredAgent(c))
    .filter((n): n is string => Boolean(n));
  return [...new Set(names)];
}

export interface VNode {
  id: string;
  label: string;
  description?: string;
  icon: string;
  /** the TB level opened on click (the focus from buildTbScene) */
  focus: string;
  /** the block to select in that level; null = just open the level */
  selectId: string | null;
  children: VNode[];
  parent?: VNode;
}

export interface VTree {
  roots: VNode[];
  /** reveal drill: focus -> the level's container node */
  byFocus: Map<string, VNode>;
  /** reveal selection: `<focus>|<blocId>` -> the node in the tree */
  byIdent: Map<string, VNode>;
}

export function buildVTree(
  config: QuvmConfig,
  configPath: string | null,
  /** the composed blocks' configurations, by subenv name: what a test starts there */
  blocks?: Readonly<Record<string, QuvmConfig>>
): VTree {
  void configPath;
  const byFocus = new Map<string, VNode>();
  const byIdent = new Map<string, VNode>();
  const agents = (config.agents ?? []).filter((a) => a.name);
  const subenvs = (config.subenvs ?? []).filter((s) => s.name);
  const dutName = config.dut?.name;
  // the diagram's rule (`buildTbScene`): a subsystem with agents of its own
  // (boundary agents) still verifies its DUT directly, and draws it
  const hasDut = Boolean(dutName) && (subenvs.length === 0 || agents.length > 0);
  if (!dutName && agents.length === 0 && subenvs.length === 0) {
    return { roots: [], byFocus, byIdent };
  }

  const mk = (
    id: string,
    label: string,
    icon: string,
    focus: string,
    selectId: string | null,
    parent: VNode | undefined,
    opts?: { description?: string; identFocus?: string; identId?: string }
  ): VNode => {
    const n: VNode = { id, label, icon, focus, selectId, children: [], parent };
    if (opts?.description) {
      n.description = opts.description;
    }
    // identity in the diagram: containers are identified by their focus at
    // the parent level; both forms are registered for reveal
    if (opts?.identFocus !== undefined && opts?.identId !== undefined) {
      byIdent.set(`${opts.identFocus}|${opts.identId}`, n);
    }
    return n;
  };

  // root: Testbench (the "" level)
  const tb = mk(
    "v:tb",
    config.project?.name ? `${config.project.name} (tb)` : "Testbench",
    "beaker",
    "",
    null,
    undefined,
    { description: "verification environment" }
  );
  byFocus.set("", tb);

  if (hasDut && dutName) {
    tb.children.push(
      mk("v:dut", dutName, "circuit-board", "", "dut", tb, {
        description: "DUT",
        identFocus: "",
        identId: "dut",
      })
    );
  }

  // Env (the "env" level)
  const analysisCount =
    (config.analysis?.scoreboards?.length ?? 0) +
    coveredAgentNames(config).length;
  const hasEnv = agents.length > 0 || subenvs.length > 0 || analysisCount > 0;
  // the tests (D37): a click shows that one around the Env, on the testbench level
  const tests = agents.length || subenvs.length ? testsOf(config) : [];
  if (tests.length) {
    const group = mk("v:tests", "Tests", "run-all", "", null, tb, {
      description: tests.length > 1 ? String(tests.length) : undefined,
    });
    tb.children.push(group);
    for (const [i, t] of tests.entries()) {
      const id = `test:${t.name}`;
      // an entry copied by hand, its name not changed yet: two rows need two ids
      const twin = tests.findIndex((o) => o.name === t.name) < i ? `#${i + 1}` : "";
      const starts = testStartLine(testStart(config, t.test, blocks));
      group.children.push(
        mk(`v:${id}${twin}`, t.name, "play", "", id, group, {
          description: [t.inferred ? "default" : "", starts].filter(Boolean).join(", "),
          identFocus: "",
          identId: id,
        })
      );
    }
  }
  if (hasEnv) {
    const env = mk("v:env", "Env", "symbol-namespace", "env", null, tb, {
      description: "verification environment",
      identFocus: "",
      identId: "env",
    });
    byFocus.set("env", env);
    tb.children.push(env);

    for (const a of agents) {
      const name = a.name as string;
      const active = a.active !== false;
      const focus = `agent:${name}`;
      const agentNode = mk(
        `v:${focus}`,
        name,
        active ? "arrow-both" : "eye",
        focus,
        null,
        env,
        {
          description: active ? "active agent" : "passive agent",
          identFocus: "env",
          identId: focus,
        }
      );
      byFocus.set(focus, agentNode);
      env.children.push(agentNode);
      // the agent internals: leaves that open the agent level + select
      const units = active
        ? [
            ["u.sequencer", "sequencer", "list-ordered"],
            ["u.driver", "driver", "triangle-right"],
            ["u.monitor", "monitor", "eye"],
          ]
        : [["u.monitor", "monitor", "eye"]];
      for (const [uid, ulabel, uicon] of units) {
        agentNode.children.push(
          mk(`v:${focus}:${uid}`, ulabel, uicon, focus, uid, agentNode, {
            identFocus: focus,
            identId: uid,
          })
        );
      }
    }

    // the ONE id scheme (scoreboardNodeIds): a cross-block scoreboard is `xsb:`
    // in the diagram — before, the tree called it `sb:` and the reveal found no
    // such node; an entry the diagram does not draw (no source) has no row
    const sbIds = scoreboardNodeIds(config);
    (config.analysis?.scoreboards ?? []).forEach((sb, i) => {
      const node = sbIds[i];
      if (!node) {
        return;
      }
      env.children.push(
        mk(`v:${node.id}`, sb.name ?? "sbd", "checklist", "env", node.id, env, {
          description: node.cross ? "cross-block scoreboard" : "scoreboard",
          identFocus: "env",
          identId: node.id,
        })
      );
    });
    for (const agent of coveredAgentNames(config)) {
      env.children.push(
        mk(`v:cov:${agent}`, `${agent}_cov`, "graph", "env", `cov:${agent}`, env, {
          description: "coverage",
          identFocus: "env",
          identId: `cov:${agent}`,
        })
      );
    }
    const coordinated = coordinatedCount(config);
    if (coordinated > 0) {
      env.children.push(
        mk("v:vsqr", "virtual sequencer", "list-ordered", "env", "vsqr", env, {
          identFocus: "env",
          identId: "vsqr",
        })
      );
    }
    for (const s of subenvs) {
      const id = `sub:${s.name}`;
      env.children.push(
        mk(`v:${id}`, s.name as string, "package", "env", id, env, {
          description: s.config,
          identFocus: "env",
          identId: id,
        })
      );
    }
    if ((config.probes ?? []).some((p) => p.name)) {
      const probes = mk("v:probes", "probes", "pulse", "env", "probes", env, {
        identFocus: "env",
        identId: "probes",
      });
      env.children.push(probes);
      for (const p of (config.probes ?? []).filter((pp) => pp.name)) {
        probes.children.push(
          mk(`v:probe:${p.name}`, p.name as string, "pulse", "env", "probes", probes, {
            description: p.path,
          })
        );
      }
    }
  }

  return { roots: [tb], byFocus, byIdent };
}

function coordinatedCount(config: QuvmConfig): number {
  const agents = (config.agents ?? []).filter((a) => a.name);
  const names = new Set(agents.map((a) => a.name));
  const vseqs = (config.virtual_sequences ?? []).filter((v) => v.name);
  if (vseqs.length) {
    const set = new Set<string>();
    for (const v of vseqs) {
      for (const s of v.body ?? []) {
        if (s.agent && names.has(s.agent)) set.add(s.agent);
      }
    }
    return set.size;
  }
  const active = agents.filter((a) => a.active !== false);
  return config.auto_virtual_sequences !== false && active.length >= 2
    ? active.length
    : 0;
}

/** the agents consumed by reference (`from_vip`): they own no file in this
 *  bench (the manifest names no `agent:<name>` owner) */
export function referencedAgents(config: QuvmConfig | null | undefined): Set<string> {
  const agents: unknown = config?.agents;
  const out = new Set<string>();
  for (const a of Array.isArray(agents) ? agents : []) {
    if (a !== null && typeof a === "object") {
      const { name, from_vip } = a as { name?: unknown; from_vip?: unknown };
      if (typeof name === "string" && typeof from_vip === "string" && from_vip !== "") {
        out.add(name);
      }
    }
  }
  return out;
}

/**
 * The context value of a Verification Hierarchy row that the per-element
 * generation actions target (docs/07 line 2), or null: agents, scoreboards,
 * probes and vsqr — NOT the agent-internal leaves `agent:<name>:u.driver`
 * (a second colon). It carries the generation STATE, so the inline action
 * matches what is to be done: `new` / `missing` -> Generate, `stale` ->
 * Regenerate, `ok` -> none inline. An agent consumed from a VIP gets none:
 * it owns no file here, and "Regenerate This Item" failed on it with a
 * message that blamed the generator's version (the checklist of Dec 2026,
 * D3.10). Precedence, most urgent first: unsaved > missing > stale.
 */
export function generationContext(
  elementId: string,
  states: {
    unsaved: ReadonlySet<string>;
    missing: ReadonlySet<string>;
    stale: ReadonlySet<string>;
  },
  referenced: ReadonlySet<string> = new Set()
): string | null {
  const kind = /^agent:[^:]+$/.test(elementId)
    ? "agent"
    : /^sb:/.test(elementId)
      ? "sb"
      : /^test:/.test(elementId)
        ? "test"
      : elementId === "probes"
        ? "probes"
        : elementId === "vsqr"
          ? "vsqr"
          : null;
  if (kind === null || (kind === "agent" && referenced.has(elementId.slice("agent:".length)))) {
    return null;
  }
  const state = states.unsaved.has(elementId)
    ? "new"
    : states.missing.has(elementId)
      ? "missing"
      : states.stale.has(elementId)
        ? "stale"
        : "ok";
  return `vgen-${kind}-${state}`;
}
