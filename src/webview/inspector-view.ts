// The inspector — every property editor of the verification/schematic views, moved
// out of main.ts so a SECOND webview (the sidebar "Properties" view) can render the
// same UI without pulling in the diagram. Behaviour is unchanged: what used to be
// module globals now arrives in an explicit `InspectorCtx`, so this file has no
// dependency on the diagram's canvas, layout or ELK.
//
// The information architecture it obeys (scope / relevance / rarity) is stated and
// tested in src/inspector.ts — this file only renders what those rules decide.

import { kindBlockers, layoutBlockers, vipFieldBlocker } from "../benchid";
import {
  coveredAgent,
  coverpointCandidates,
  crossBlockers,
  crossFields,
  crossName,
  formatBinSpec,
  isRich,
  scoreboardEndpoints,
} from "../coverage";
import {
  AGENT_SPEC,
  PORT_SPEC,
  SCOREBOARD_SPEC,
  agentRows,
  fieldGroups,
  isBenchScope,
  multiGroups,
  portRows,
  rtlActionTarget,
  scoreboardRows,
  type FieldInfo,
  type OtherField,
} from "../inspector";
import { incrementableFields, nestableSteps, testItemsNote, testSequenceBlocker } from "../sequences";
import { statusIdsTb } from "../status";
import type { ActionKind, WebviewMessage } from "../protocol";
import type {
  QuvmAgent,
  QuvmConfig,
  QuvmPort,
  QuvmScoreboard,
} from "../quickuvm";
import {
  autoVseqOffBlocker,
  resetDriver,
  testChoiceRemovalBlocker,
  replicasForbids,
  compositionStimulusNote,
  compositionForbids,
  cPredictorBlocker,
  constraintBody,
  clockDomainUsers,
  vipForbids,
  LATENCY_NEEDS_MONITOR,
  vseqForbids,
  scoreboardNodeIds,
} from "../quickuvm";
import type { Instance } from "../model";
import type { SchematicScene } from "./scene";
import { canCollapse, type TbScene } from "./tbscene";
import type { State } from "./state";

/** Everything the inspector used to reach through module globals. */
export interface InspectorCtx {
  /** the element the rows are appended to (`#inspector`, in the sidebar view) */
  root: HTMLElement;
  state: State;
  tbScene: TbScene | undefined;
  scene: SchematicScene | null;
  pins: { name: string; iface: boolean }[];
  post(message: WebviewMessage): void;
  postAction(action: ActionKind, args: Record<string, unknown>): void;
  vscode: {
    getState():
      | { viewId?: string; mode?: string; openSections?: string[] }
      | undefined;
    setState(s: Record<string, unknown>): void;
  };
  /** drill into a TB component / flip a node / select pins in the diagram */
  onOpen(drill: string): void;
  onFlip(id: string, axis: "h" | "v"): void;
  /** docs/08 R18 — a TB block collapsed to its header, and its current state */
  onCollapse?(id: string): void;
  isCollapsed?(id: string): boolean;
  onSelectPins(names: string[]): void;
  findInstance(viewId: string): Instance | undefined;
  tbAvailable(): boolean;
  /** switch the diagram to the verification (TB) view */
  openTbView(): void;
  /** the net a pin belongs to, and the ctx.sidecar's per-net render overrides */
  netOfPin(id: string): string | null;
  /** the layout sidecar (per-view net render overrides) */
  sidecar: {
    views?: Record<
      string,
      | {
          nets?: Record<string, { render?: string } | undefined>;
          /** docs/04 level 3 — the hand-placed routes, by edge id */
          edges?: Record<string, { route?: string } | undefined>;
        }
      | undefined
    >;
  } | null;
  toggleNetRender(net: string): void;
  /** docs/04 level 3 — the net's hand-placed routes back to automatic */
  resetNetRoute?(net: string): void;
  toggleFold(id: string): void;
  hasSchematic(model: unknown, viewId: string): boolean;
  navigateTo(viewId: string, mode: "schematic" | "symbol"): void;
  /** docs/08 R17 — render EVERY section open (the action palette collects the
   *  enabled buttons from a detached render; a closed section would hide its
   *  actions). Never set for the visible panel. */
  allOpen?: boolean;
}

// assigned by `renderInspector` before any helper runs (they are only reachable
// from it), so the non-null assertion is the honest shape here
let ctx!: InspectorCtx;

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  cls: string,
  text?: string
): HTMLElementTagNameMap[K] {
  const n = document.createElement(tag);
  if (cls) {
    n.className = cls;
  }
  if (text !== undefined) {
    n.textContent = text;
  }
  return n;
}

export function button(
  label: string,
  enabled: boolean,
  onClick: () => void,
  secondary = false,
  disabledHint?: string
): HTMLButtonElement {
  const b = h("button", `btn${secondary ? " secondary" : ""}`, label);
  b.disabled = !enabled;
  if (!enabled && disabledHint) {
    b.title = disabledHint; // the reason for disabling, visible on hover
  }
  b.addEventListener("click", onClick);
  return b;
}

/** a property row in the inspector: label + control (select/input) */
/**
 * One property row. With a `FieldInfo` (docs/08 R16) the row shows the field's
 * PROVENANCE: a declared key gets a bold label when its value differs from the
 * generator's default and a ⟲ that removes the key (`onReset`); an undeclared
 * one gets its control dimmed and the default as the placeholder — shown, never
 * written.
 */
function tbPropRow(
  label: string,
  control: HTMLElement,
  info?: FieldInfo,
  onReset?: () => void
): HTMLElement {
  const row = h("div", "prop-row");
  const lab = h("label", "prop-label", label);
  if (info) {
    if (info.declared) {
      row.classList.add("declared");
      if (info.modified) {
        lab.classList.add("modified");
      }
      lab.title = info.required
        ? "set in the YAML — required by the generator here"
        : info.modified
          ? "set in the YAML — differs from the generator's default"
          : "set in the YAML — equal to the generator's default";
    } else {
      control.classList.add("prop-dim");
      lab.title =
        info.placeholder !== undefined
          ? `not in the YAML — the generator's default applies: ${info.placeholder}`
          : "not in the YAML — the generator's default applies";
      if (
        control instanceof HTMLInputElement &&
        !control.placeholder &&
        info.placeholder !== undefined
      ) {
        control.placeholder = info.placeholder;
      }
    }
  }
  row.append(lab, control);
  if (info?.resettable && onReset) {
    const reset = h("button", "prop-reset", "⟲");
    reset.type = "button";
    // the mutation may cascade (a select shows that choice, a glyph cannot): say so
    reset.title =
      "Reset to the generator's default (removes the key from the YAML)" +
      (info.resetNote ? ` — ${info.resetNote}` : "");
    reset.addEventListener("click", onReset);
    row.append(reset);
  }
  return row;
}

/** the heading of a provenance group (docs/08 R16): Declared / Common / All */
function tbGroupHead(title: string, count?: number): void {
  ctx.root.append(
    h("div", "prop-grouphead", count !== undefined ? `${title} (${count})` : title)
  );
}

/** a declared key the editor has no control for: read-only, the value summarised */
function tbOtherRow(o: OtherField): void {
  const row = tbPropRow(o.key, h("div", "prop-ro", o.summary), {
    id: o.key,
    declared: true,
    required: o.required,
    modified: o.modified,
    resettable: false,
    placeholder: undefined,
  });
  // the key may be wider than the label column (`sequence_item`): the row says it whole
  row.title = `${o.key}: ${o.summary} — ${o.required ? "required by the generator" : "edit it in the YAML"}`;
  ctx.root.append(row);
}

/**
 * The rich functional-coverage editor (docs/07 line 3, P3b). An `analysis.coverage`
 * entry is either a BARE agent name — pure env routing, connect that agent's
 * `<agent>_cov` — or a RICH model that also generates the covergroup content. This is
 * the gesture that upgrades one to the other and then authors it.
 *
 * QuickUVM's own rules are surfaced, not discovered at generate time: a rich model
 * needs at least one coverpoint (so the upgrade creates the first), each field gets
 * exactly one coverpoint, a cross needs >= 2 DECLARED coverpoints and a unique name,
 * and `goal` is a percent. Everything the editor does not author (illegal_bins,
 * ignore_bins, transitions, cross bin selections) is edited around, never rewritten.
 */
function tbCoverageEditor(agentName: string): void {
  const entries = ctx.state.config?.analysis?.coverage ?? [];
  const entry = entries.find((c) => coveredAgent(c) === agentName);
  if (entry === undefined) {
    return;
  }
  const agent = (ctx.state.config?.agents ?? []).find((a) => a.name === agentName);
  const send = (op: string, args: Record<string, unknown> = {}): void =>
    ctx.postAction("editCoverage", { op, agent: agentName, ...args });

  ctx.root.append(h("h3", "", "Coverage model"));

  if (!isRich(entry)) {
    // bare entry: routing only. The upgrade needs a first coverpoint, so it is
    // offered per candidate field rather than as a bare "make it rich" button.
    const candidates = coverpointCandidates(agent, {});
    ctx.root.append(
      h("div", "dim", "routing only — no covergroup content is generated"),
      h("div", "note", "add a first coverpoint to author bins and crosses")
    );
    if (candidates.length) {
      const sel = tbSelect(
        [["", "— add a coverpoint —"], ...candidates.map((c) => [c, c] as const)],
        "",
        (v) => {
          if (v) {
            send("upgrade", { field: v });
          }
        }
      );
      ctx.root.append(tbPropRow("Coverpoint", sel));
    } else {
      ctx.root.append(h("div", "note", "this agent has no ports to cover"));
    }
    return;
  }

  const model = entry;
  for (const cp of model.coverpoints ?? []) {
    const field = cp.field;
    if (!field) {
      continue;
    }
    ctx.root.append(h("div", "prop-group", field));
    for (const bin of cp.bins ?? []) {
      const binName = bin.name;
      if (!binName) {
        continue;
      }
      const inp = h("input", "prop");
      inp.value = formatBinSpec(bin);
      inp.title = "one value (5), an inclusive range (0..7) or a list (1, 2, 3)";
      inp.addEventListener("change", () =>
        send("setBin", { field, bin: binName, spec: inp.value })
      );
      const row = tbPropRow(binName, inp);
      const del = h("button", "prop-del", "×");
      del.title = `remove bin ${binName}`;
      del.addEventListener("click", () => send("removeBin", { field, bin: binName }));
      row.append(del);
      ctx.root.append(row);
    }
    const addBin = h("input", "prop");
    addBin.placeholder = "new bin: name = 0..7";
    addBin.addEventListener("change", () => {
      // `name = spec` on one line, so adding a bin is a single gesture
      const [rawName, ...rest] = addBin.value.split("=");
      const spec = rest.join("=");
      if (rawName.trim() && spec.trim()) {
        send("setBin", { field, bin: rawName.trim(), spec });
        addBin.value = "";
      }
    });
    ctx.root.append(tbPropRow("Add bin", addBin));
    ctx.root.append(
      button(`Remove coverpoint ${field}`, true, () => send("removeCoverpoint", { field }), true)
    );
  }

  const candidates = coverpointCandidates(agent, model);
  if (candidates.length) {
    ctx.root.append(
      tbPropRow(
        "Coverpoint",
        tbSelect(
          [["", "— add —"], ...candidates.map((c) => [c, c] as const)],
          "",
          (v) => {
            if (v) {
              send("addCoverpoint", { field: v });
            }
          }
        )
      )
    );
  }

  // crosses: a checkbox per declared coverpoint, added when >= 2 are ticked
  const declared = (model.coverpoints ?? [])
    .map((c) => c.field)
    .filter((f): f is string => Boolean(f));
  for (const cross of model.crosses ?? []) {
    const name = crossName(cross);
    const row = tbPropRow(name, h("div", "dim", crossFields(cross).join(" × ")));
    const del = h("button", "prop-del", "×");
    del.title = `remove cross ${name}`;
    del.addEventListener("click", () => send("removeCross", { value: name }));
    row.append(del);
    ctx.root.append(row);
  }
  if (declared.length >= 2) {
    const picked = new Set<string>();
    const box = h("div", "prop-checks");
    const add = h("button", "prop-add", "cross");
    add.disabled = true;
    for (const f of declared) {
      const lbl = h("label", "prop-check");
      const cb = h("input", "");
      cb.type = "checkbox";
      cb.addEventListener("change", () => {
        if (cb.checked) {
          picked.add(f);
        } else {
          picked.delete(f);
        }
        const why = crossBlockers(model, [...picked]);
        add.disabled = why.length > 0;
        add.title = why.join(" · ");
      });
      lbl.append(cb, document.createTextNode(` ${f}`));
      box.append(lbl);
    }
    add.addEventListener("click", () => {
      if (picked.size >= 2) {
        send("addCross", { fields: declared.filter((f) => picked.has(f)) });
      }
    });
    box.append(add);
    ctx.root.append(tbPropRow("New cross", box));
  }

  const goalIn = h("input", "prop");
  goalIn.type = "number";
  goalIn.min = "1";
  goalIn.max = "100";
  goalIn.value = model.goal != null ? String(model.goal) : "";
  goalIn.placeholder = "closure %";
  goalIn.addEventListener("change", () => send("goal", { value: goalIn.value }));
  ctx.root.append(tbPropRow("Goal", goalIn));

  ctx.root.append(
    button("Back to routing only", true, () => send("downgrade"), true)
  );
}

/**
 * The bench-level settings panel (docs/07 line 3, P2): RAL + regression. Both are
 * PRESENCE-switched blocks — `register_model:` switches the bench into RAL mode
 * (adapter + CSR tests + env wiring), `regress:` generates the Makefile and is what
 * makes `tests[].seeds` legal — so each gets an explicit enable/remove, not a field.
 * Shown regardless of selection: these belong to the bench, not to a component.
 */
function tbBenchSettings(cfg: QuvmConfig): void {
  ctx.root.append(h("h3", "", `Bench: ${cfg.project?.name ?? "unnamed"}`));
  tbSection("bench.ral", "Register model", () => tbRegisterModel(cfg), true);
  tbSection("bench.regress", "Regression", () => tbRegress(cfg), true);
  tbSection("bench.clocks", "Clocks", () => tbClockDomains(cfg));
  tbSection("bench.resets", "Resets", () => tbResetDomains(cfg));
  tbSection("bench.tests", "Tests", () => tbTestsEditor(cfg));
  tbSection("bench.identity", "Identity", () => tbBenchIdentity(cfg));
}

/** The `register_model:` block (docs/07 P2a). */
function tbRegisterModel(cfg: QuvmConfig): void {

  const rm = cfg.register_model;
  if (!rm) {
    const why = compositionForbids(cfg, "register-model");
    ctx.root.append(
      h("div", "dim", "no register model (RAL)"),
      button(
        "Add register model…",
        !why,
        () => ctx.postAction("addRegisterModel", {}),
        true,
        why ?? undefined
      )
    );
    compositionNote("Register model", why);
  } else {
    const send = (field: string, value: string): void =>
      ctx.postAction("editRegisterModel", { field, value });
    const textRow = (
      label: string,
      field: string,
      cur: string,
      placeholder: string
    ): void => {
      const inp = h("input", "prop");
      inp.value = cur;
      inp.placeholder = placeholder;
      inp.addEventListener("change", () => send(field, inp.value));
      ctx.root.append(tbPropRow(label, inp));
    };
    textRow("RAL package", "package", rm.package ?? "", "required");
    textRow("Reg block", "block", rm.block ?? "", "required");
    // the bus agent must be an INITIATOR (a responder cannot carry register traffic)
    const initiators = (cfg.agents ?? [])
      .filter((a) => a.mode !== "responder" && a.name)
      .map((a) => a.name as string);
    ctx.root.append(
      tbPropRow(
        "Bus agent",
        tbSelect(
          initiators.map((a) => [a, a] as const),
          rm.bus_agent ?? "",
          (v) => send("bus_agent", v)
        )
      )
    );
    if (rm.bus_agent && !initiators.includes(rm.bus_agent)) {
      ctx.root.append(
        h("div", "note", `bus_agent “${rm.bus_agent}” is not an initiator agent — QuickUVM refuses it`)
      );
    }
    textRow("Backdoor root", "backdoor_root", rm.backdoor_root ?? "", "none (frontdoor only)");

    // csr_tests: a checkbox per suite, sent back as a comma-separated list
    const suites = ["hw_reset", "bit_bash", "rw", "mem_walk", "shared"] as const;
    const chosen = new Set(rm.csr_tests ?? []);
    const box = h("div", "prop-checks");
    for (const s of suites) {
      const lbl = h("label", "prop-check");
      const cb = h("input", "");
      cb.type = "checkbox";
      cb.checked = chosen.has(s);
      cb.addEventListener("change", () => {
        const next = new Set(chosen);
        if (cb.checked) {
          next.add(s);
        } else {
          next.delete(s);
        }
        send("csr_tests", suites.filter((x) => next.has(x)).join(","));
      });
      lbl.append(cb, document.createTextNode(` ${s}`));
      box.append(lbl);
    }
    ctx.root.append(tbPropRow("CSR tests", box));

    for (const [label, field, cur] of [
      ["Reg coverage", "coverage", rm.coverage === true],
    ] as const) {
      ctx.root.append(
        tbPropRow(
          label,
          tbSelect(
            [
              ["true", "Yes"],
              ["false", "No"],
            ],
            cur ? "true" : "false",
            (v) => send(field, v)
          )
        )
      );
    }
    ctx.root.append(
      tbPropRow(
        "Reg test door",
        tbSelect(
          [
            ["frontdoor", "Frontdoor"],
            ["backdoor", "Backdoor"],
          ],
          rm.reg_test_door ?? "frontdoor",
          (v) => send("reg_test_door", v)
        )
      )
    );
    if (rm.reg_test_door === "backdoor" && !rm.backdoor_root) {
      ctx.root.append(
        h("div", "note", "a backdoor reg test needs a backdoor_root (the HDL path to the DUT)")
      );
    }
    tbSection("bench.ral.advanced", "Advanced", () => {
      textRow("Adapter", "adapter", rm.adapter ?? "", "reg_adapter");
      textRow("Map", "map", rm.map ?? "", "default_map");
      for (const [label, field, cur] of [
        ["Use predictor", "use_predictor", rm.use_predictor !== false],
        ["Reg test", "reg_test", rm.reg_test !== false],
      ] as const) {
        ctx.root.append(
          tbPropRow(
            label,
            tbSelect(
              [
                ["true", "Yes"],
                ["false", "No"],
              ],
              cur ? "true" : "false",
              (v) => send(field, v)
            )
          )
        );
      }
    });
    ctx.root.append(
      button("Remove register model", true, () => ctx.postAction("removeRegisterModel", {}), true)
    );
  }

}

/** The `regress:` block (docs/07 P2a). */
function tbRegress(cfg: QuvmConfig): void {
  const rg = cfg.regress;
  const seeded = (cfg.tests ?? []).filter((t) => t.seeds !== undefined).length;
  if (!rg) {
    const why = compositionForbids(cfg, "regress");
    ctx.root.append(
      h("div", "dim", "no regression (Makefile)"),
      button("Add regression", !why,
        () => ctx.postAction("toggleRegress", { value: "true" }), true, why ?? undefined)
    );
    compositionNote("Regression", why);
  } else {
    const send = (field: string, value: string): void =>
      ctx.postAction("editRegress", { field, value });
    const simIn = h("input", "prop");
    simIn.value = rg.simulator ?? "";
    simIn.placeholder = "xcelium";
    simIn.addEventListener("change", () => send("simulator", simIn.value));
    ctx.root.append(tbPropRow("Simulator", simIn));

    const flIn = h("input", "prop");
    flIn.value = rg.filelist ?? "";
    flIn.placeholder = "../sim/xrun.f";
    flIn.addEventListener("change", () => send("filelist", flIn.value));
    ctx.root.append(tbPropRow("Filelist", flIn));

    const sdIn = h("input", "prop");
    sdIn.type = "number";
    sdIn.min = "1";
    sdIn.value = String(rg.seeds ?? 1);
    sdIn.addEventListener("change", () => send("seeds", sdIn.value));
    ctx.root.append(tbPropRow("Seeds", sdIn));

    ctx.root.append(
      tbPropRow(
        "Merge coverage",
        tbSelect(
          [
            ["true", "Yes"],
            ["false", "No"],
          ],
          rg.coverage === false ? "false" : "true",
          (v) => send("coverage", v)
        )
      )
    );
    ctx.root.append(
      button(
        seeded
          ? `Remove regression (${seeded} test seed count(s) go too)`
          : "Remove regression",
        true,
        () => ctx.postAction("toggleRegress", { value: "false" }),
        true
      )
    );
  }

}

/**
 * The reset-domains editor (docs/07 line 3, P4b). Same union shape as the clocks, plus
 * two invariants clocks do not have: under a LIST `dut.reset` names a declared DOMAIN
 * (not a port), and a domain's `clock:` gate must name a declared clock domain. The
 * single mapping also has an `external` flag the list form does not: `true` = the
 * testbench top generates the reset (what a list always does), `false` = an agent
 * drives it and must declare the port — the state Architect's own gestures never
 * produce, and the `reset-undriven` finding when no agent does (probed on
 * quick-uvm 1.1.0; the two labels were the wrong way round until Nov 2026).
 * Left UNSET it is the top when no agent declares the port, the agent when one
 * does (quick-uvm >= 1.2.0, re-probed on 1.4.0) — the row shows that answer.
 */
function tbResetDomains(cfg: QuvmConfig): void {
  const reset = cfg.reset;
  const isList = Array.isArray(reset);
  const single = (isList ? undefined : reset) as
    | { active_low?: boolean; external?: boolean }
    | undefined;
  const domains: { name?: string; active_low?: boolean; clock?: string }[] = isList
    ? (reset as { name?: string }[])
    : [{ name: cfg.dut?.reset ?? "rst_n", active_low: single?.active_low }];
  const clocks = Array.isArray(cfg.clock)
    ? (cfg.clock as { name?: string }[])
        .map((c) => c.name)
        .filter((n): n is string => Boolean(n))
    : [];

  // an ABSENT `dut.reset` is the generator's default `rst_n`, not "no reset" —
  // only the empty string (or no dut at all) means there is none
  // — a LIST is shown whatever `dut.reset` says: on a composition's shell
  // (`reset: ''`) a hand-written list is refused, and its rows, "Remove" and
  // "Back to a single reset" are the way out of it
  if (!cfg.dut || (cfg.dut.reset === "" && !isList)) {
    ctx.root.append(h("div", "dim", "no reset port on the DUT"));
    if (cfg.dut && single?.active_low === false) {
      // written by hand, or left over: quick-uvm 1.9.0 refuses the polarity of a
      // reset that is not there, and this is the way to take it away
      ctx.root.append(
        h("div", "note", "`reset: {active_low: false}` is the polarity of a reset the DUT does not have — quick-uvm refuses it"),
        button("Remove the polarity", true, () =>
          ctx.postAction("editReset", { op: "set", name: "rst_n", field: "active_low", value: "true" }), true)
      );
    }
    return;
  }
  if (cfg.dut.combinational && !isList) {
    // quick-uvm connects no reset on a combinational DUT and refuses
    // `external: true` on it — neither "Driven by" answer applies
    ctx.root.append(
      h(
        "div",
        "note",
        `a combinational DUT has no reset in QuickUVM: "${cfg.dut.reset ?? "rst_n"}" is left unconnected — map the pin to an agent or waive it, and clear dut.reset`
      )
    );
    return;
  }

  for (const d of domains) {
    const name = d.name || "rst_n";
    ctx.root.append(h("div", "prop-group", name));
    const send = (field: string, value: string): void =>
      ctx.postAction("editReset", { op: "set", name, field, value });

    ctx.root.append(
      tbPropRow(
        "Polarity",
        tbSelect(
          [
            ["true", "Active low"],
            ["false", "Active high"],
          ],
          d.active_low === false ? "false" : "true",
          (v) => send("active_low", v)
        )
      )
    );
    if (isList) {
      const nameIn = h("input", "prop");
      nameIn.value = name;
      nameIn.title = "renaming follows through to dut.reset and any agent gated by it";
      nameIn.addEventListener("change", () => sendName(nameIn, name, send));
      ctx.root.append(tbPropRow("Name", nameIn));
      if (clocks.length) {
        // the gate must name a DECLARED clock domain, so only those are offered
        ctx.root.append(
          tbPropRow(
            "Clock gate",
            tbSelect(
              [["", "— none —"], ...clocks.map((c) => [c, c] as const)],
              d.clock ?? "",
              (v) => send("clock", v)
            )
          )
        );
      }
      const users = (cfg.agents ?? []).filter((a) => a.reset === name).map((a) => a.name);
      const boundToDut = cfg.dut?.reset === name;
      ctx.root.append(
        button(
          boundToDut
            ? `Bound to dut.reset`
            : users.length
              ? `In use by ${users.join(", ")}`
              : `Remove ${name}`,
          domains.length > 1 && !boundToDut && users.length === 0,
          () => ctx.postAction("editReset", { op: "remove", name }),
          true
        )
      );
    } else {
      // the agent-driven choice is only real when an agent declares the port;
      // an explicit `external: false` without one is the state the
      // `reset-undriven` finding reports (quick-uvm refuses it)
      const port = cfg.dut?.reset ?? "rst_n";
      const owner = (cfg.agents ?? []).find((a) =>
        (["inputs", "outputs", "inouts"] as const).some((side) =>
          (a.ports?.[side] ?? []).some((p) => p.name === port)
        )
      );
      // the generator's own rule (`resetDriver`): an `external` left unset is the
      // top's reset unless an agent declares the port or drives it by `reset_port`
      const driver = resetDriver(cfg);
      const topDriven = driver === "top";
      const viaPort = (cfg.agents ?? []).find((a) => typeof a.reset_port === "string" && a.reset_port);
      ctx.root.append(
        tbPropRow(
          "Driven by",
          tbSelect(
            [
              ["true", "The testbench top (generated reset)"],
              ["false", "An agent (the port is one of its ports)"],
            ],
            topDriven ? "true" : "false",
            (v) => send("external", v),
            // a choice the YAML cannot keep is not offered (review): "an agent"
            // with no agent declaring the port writes nothing (the unset key
            // already means the top) or a refused file; "the top" next to a
            // `reset_port` is refused by quick-uvm
            (v) =>
              v === "false" && !owner
                ? `no agent declares "${port}" — add it to an agent's ports first`
                : v === "true" && viaPort
                  ? `agent "${viaPort.name ?? ""}" drives the reset through \`reset_port\`, which quick-uvm refuses next to an external reset`
                  : null
          )
        )
      );
      const benchKind = cfg.kind === undefined || cfg.kind === null || cfg.kind === "bench";
      if (!topDriven && (owner || benchKind)) {
        ctx.root.append(
          h(
            "div",
            "note",
            owner
              ? `driven by agent "${owner.name ?? ""}" as a field of its sequence item`
              : viaPort
                ? `agent "${viaPort.name ?? ""}" drives the reset through \`reset_port\` — dut.reset must name that port, or be empty`
                : `no agent declares "${port}" — quick-uvm refuses \`external: false\` here; choose the testbench top`
          )
        );
      }
    }
  }

  // (a list that is already there takes one more domain: nothing new is introduced)
  const noDomains = isList ? null : compositionForbids(cfg, "reset-list");
  ctx.root.append(
    button(
      "Add reset domain…",
      !noDomains,
      () => ctx.postAction("editReset", { op: "add" }),
      true,
      noDomains ?? undefined
    )
  );
  compositionNote("Reset domains", noDomains);
  if (isList && domains.length === 1) {
    ctx.root.append(
      button("Back to a single reset", true, () => ctx.postAction("editReset", { op: "collapse" }), true)
    );
  }
}

/** renames a domain; the host may refuse the name (a reserved word, a duplicate)
 *  and writes nothing then, so the field shows the YAML's until the re-render */
function sendName(input: HTMLInputElement, name: string, send: (field: string, value: string) => void): void {
  const typed = input.value;
  input.value = name;
  if (typed !== name) {
    send("name", typed);
  }
}

/**
 * The clock-domains editor (docs/07 line 3, P4). `clock:` is either a single MAPPING
 * or a LIST of domains — different modes (a list engages per-domain clkgen/nets), so
 * a 1-element list is NOT a mapping. Adding the first domain converts mapping → list;
 * collapsing a 1-element list goes back. Per-agent domain assignment lives in the
 * agent inspector (P1); this authors the domains it chooses from.
 */
function tbClockDomains(cfg: QuvmConfig): void {
  const clock = cfg.clock;
  const isList = Array.isArray(clock);
  const domains: { name?: string; period?: number; unit?: string; source?: string }[] =
    isList
      ? (clock as { name?: string }[])
      : [
          {
            name: cfg.dut?.clock || "clk",
            period: (clock as { period?: number })?.period,
            unit: (clock as { unit?: string })?.unit,
          },
        ];

  for (const d of domains) {
    const name = d.name || "clk";
    ctx.root.append(h("div", "prop-group", name));
    const send = (field: string, value: string): void =>
      // a single mapping is addressed by any name; a list domain by its own
      ctx.postAction("editClock", { op: "set", name, field, value });

    const perIn = h("input", "prop");
    perIn.type = "number";
    perIn.min = "1";
    perIn.value = d.period != null ? String(d.period) : "";
    perIn.placeholder = "10";
    perIn.addEventListener("change", () => send("period", perIn.value));
    ctx.root.append(tbPropRow("Period", perIn));

    ctx.root.append(
      tbPropRow(
        "Unit",
        tbSelect(
          ["fs", "ps", "ns", "us", "ms", "s"].map((u) => [u, u] as const),
          d.unit ?? "ns",
          (v) => send("unit", v)
        )
      )
    );
    ctx.root.append(
      tbPropRow(
        "Source",
        tbSelect(
          [
            ["tb", "TB drives it"],
            ["dut", "DUT outputs it"],
          ],
          d.source ?? "tb",
          (v) => send("source", v)
        )
      )
    );
    if (isList) {
      const nameIn = h("input", "prop");
      nameIn.value = name;
      nameIn.addEventListener("change", () => sendName(nameIn, name, send));
      ctx.root.append(tbPropRow("Name", nameIn));
      // a domain in use by an agent cannot be removed (the agent inspector reassigns)
      // — nor by a reset domain or a probe (the mutation's rule)
      const users = clockDomainUsers(cfg, name);
      const del = button(
        users.length ? `In use by ${users.join(", ")}` : `Remove ${name}`,
        domains.length > 1 && users.length === 0,
        () => ctx.postAction("editClock", { op: "remove", name }),
        true
      );
      ctx.root.append(del);
    }
  }

  // (a list that is already there takes one more domain: nothing new is introduced)
  const noDomains = isList ? null : compositionForbids(cfg, "clock-list");
  ctx.root.append(
    button(
      "Add clock domain…",
      !noDomains,
      () => ctx.postAction("editClock", { op: "add" }),
      true,
      noDomains ?? undefined
    )
  );
  compositionNote("Clock domains", noDomains);
  if (isList && domains.length === 1) {
    ctx.root.append(
      button("Back to a single clock", true, () => ctx.postAction("editClock", { op: "collapse" }), true)
    );
  }
}

/**
 * The `tests[]` editor (docs/07 P2). Two QuickUVM rules are surfaced rather than
 * discovered at generate time: `seeds` is only legal with a `regress:` block, and
 * removing the LAST test drops the whole key so the bench falls back to the runnable
 * default `test1` (writing `tests: []` instead is accepted and yields a bench with
 * nothing to run — verified against the generator).
 */
function tbTestsEditor(cfg: QuvmConfig): void {
  const tests = cfg.tests ?? [];
  if (!tests.length) {
    ctx.root.append(h("div", "dim", "no tests declared — QuickUVM generates the default test1"));
  }
  const vseqs = (cfg.virtual_sequences ?? [])
    .map((v) => v.name)
    .filter((n): n is string => Boolean(n));
  // decision D28 — the library sequences a test may run: `<agent>.<sequence>` of
  // every agent whose sequencer a test can use (`testSequenceBlocker`)
  const library: { value: string; nested: boolean; count: number | undefined }[] = [];
  for (const a of Array.isArray(cfg.agents) ? cfg.agents : []) {
    if (!a?.name || a.from_vip !== undefined || testSequenceBlocker(a) !== null) {
      continue;
    }
    for (const s of Array.isArray(a.sequences) ? a.sequences : []) {
      if (s?.name) {
        library.push({ value: `${a.name}.${s.name}`, nested: s.kind === "nested", count: s.count });
      }
    }
  }
  // a composition's own virtual sequence is always there, a test may name it,
  // and a test that names another runs ONLY that (review of #91)
  const stimulus = compositionStimulusNote(cfg);
  const topVseq = stimulus && cfg.dut?.name ? `${cfg.dut.name}_vseq` : null;
  if (topVseq && !vseqs.includes(topVseq)) {
    vseqs.push(topVseq);
  }
  if (vseqs.length || library.length) {
    compositionNote("Vseq / Sequence", stimulus);
  }
  tests.forEach((t, index) => {
    const name = t.name;
    if (!name) {
      return;
    }
    const send = (field: string, value: string): void =>
      ctx.postAction("editTest", { name, field, value });
    ctx.root.append(h("div", "prop-group", name));

    // what the count does HERE, where it is not this test's number of items
    // (`testItemsNote`: a responder-only bench, a test with a library sequence)
    const items = testItemsNote(cfg, index);
    const itemsIn = h("input", "prop");
    itemsIn.type = "number";
    itemsIn.min = "0";
    itemsIn.value = t.num_items != null ? String(t.num_items) : "";
    // the schema's default is the count that applies only where the key is read
    itemsIn.placeholder = items?.kind === "library" ? "" : "100";
    const shownItems = itemsIn.value;
    if (items?.kind === "library" && t.num_items == null) {
      itemsIn.disabled = true; // (a count that is there keeps its field — to clear it)
      itemsIn.title = items.text;
    }
    itemsIn.addEventListener("change", () => {
      const typed = itemsIn.value;
      const bad = itemsIn.validity.badInput;
      if (bad || items?.kind === "library") {
        itemsIn.value = shownItems; // a typo, or a count the host refuses here
      }
      if (!bad) {
        send("num_items", typed);
      }
    });
    ctx.root.append(tbPropRow("Items", itemsIn));
    if (items) {
      ctx.root.append(h("div", "note", items.text));
    }

    // on an idle composition a test must keep its own choice: "none" would
    // leave it nothing to start (the mutation refuses it)
    const keepVseq = t.vseq ? testChoiceRemovalBlocker(cfg, name, "vseq") : null;
    if (vseqs.length) {
      ctx.root.append(
        tbPropRow(
          "Vseq",
          tbSelect(
            [["", "— none —"], ...vseqs.map((v) => [v, v] as const)],
            t.vseq ?? "",
            (v) => send("vseq", v),
            (v) => (v === "" ? keepVseq : null)
          )
        )
      );
      if (keepVseq) {
        ctx.root.append(h("div", "note", `— none —: ${keepVseq}`));
      }
    }

    const selAgent = t.sequence?.agent;
    const selName = t.sequence?.name;
    const selected = selAgent && selName ? `${selAgent}.${selName}` : "";
    if (library.length || selected) {
      const known = library.find((l) => l.value === selected);
      const options: (readonly [string, string])[] = [
        ["", "— the default sequence —"],
        ...library.map((l) => [l.value, l.value] as const),
      ];
      if (selected && !known) {
        // in the YAML, but not in the lists above: shown, never hidden. A VIP
        // agent's library is in its manifest, not in this file — nothing wrong
        const vip = (Array.isArray(cfg.agents) ? cfg.agents : []).some(
          (a) => a?.name === selAgent && a.from_vip !== undefined
        );
        options.push([selected, vip ? `${selected} (VIP)` : `${selected} (not available)`] as const);
      }
      const keepSeq = selected ? testChoiceRemovalBlocker(cfg, name, "sequence") : null;
      const seqRow = tbPropRow(
        "Sequence",
        tbSelect(options, selected, (v) => send("sequence", v), (v) => (v === "" ? keepSeq : null))
      );
      seqRow.title =
        "one sequence of an agent's library, run instead of the default — a test runs this OR a virtual sequence, and its Items (the default sequences' count) go";
      ctx.root.append(seqRow);
      if (keepSeq) {
        ctx.root.append(h("div", "note", `— the default sequence —: ${keepSeq}`));
      }
      if (selected && known && !known.nested) {
        const cntIn = h("input", "prop");
        cntIn.type = "number";
        cntIn.min = "1";
        cntIn.value = t.sequence?.count != null ? String(t.sequence.count) : "";
        cntIn.placeholder = String(known.count ?? 100);
        cntIn.title = "overrides the sequence's item count for this test only";
        const shownCnt = cntIn.value;
        cntIn.addEventListener("change", () => {
          if (cntIn.validity.badInput || (cntIn.value !== "" && !/^[1-9]\d*$/.test(cntIn.value))) {
            cntIn.value = shownCnt; // a typo or a count below 1: not sent
            return;
          }
          send("sequence.count", cntIn.value);
        });
        ctx.root.append(tbPropRow("Seq items", cntIn));
      }
    }

    const seedsIn = h("input", "prop");
    seedsIn.type = "number";
    seedsIn.min = "1";
    seedsIn.value = t.seeds != null ? String(t.seeds) : "";
    // seeds is the per-test seed count of the regression matrix: QuickUVM rejects it
    // without a `regress:` block, so the row is inert until one exists
    seedsIn.disabled = !cfg.regress;
    seedsIn.placeholder = cfg.regress ? "regress.seeds" : "needs a regression block";
    seedsIn.addEventListener("change", () => send("seeds", seedsIn.value));
    ctx.root.append(tbPropRow("Seeds", seedsIn));

    ctx.root.append(
      button(`Delete ${name}`, true, () => ctx.postAction("removeTest", { name }), true)
    );
  });
  const noTest = vipForbids(cfg, "tests");
  ctx.root.append(button("Add test…", !noTest, () => ctx.postAction("addTest", {}), true, noTest ?? undefined));
  compositionNote("Tests", noTest);
}

/**
 * Bench identity + project metadata (docs/07 P2). `layout` and `kind` options that
 * QuickUVM would refuse are DISABLED with the reason shown — `benchid.ts` computes
 * them (subenvs need packaged, C3 `instances` need flat, a VIP drops every
 * bench-layer section). The host re-checks before writing, so the two cannot drift.
 */
function tbBenchIdentity(cfg: QuvmConfig): void {
  const send = (field: string, value: string): void =>
    ctx.postAction("editBench", { field, value });

  /** a select whose blocked options are disabled; the reasons are listed below it */
  const guarded = (
    label: string,
    field: string,
    options: readonly (readonly [string, string])[],
    cur: string,
    blockersFor: (v: string) => string[]
  ): void => {
    const sel = h("select", "prop");
    const reasons: string[] = [];
    for (const [v, lbl] of options) {
      const why = v === cur ? [] : blockersFor(v);
      const o = h("option", "", lbl);
      o.value = v;
      o.selected = v === cur;
      o.disabled = why.length > 0;
      sel.append(o);
      reasons.push(...why);
    }
    sel.addEventListener("change", () => send(field, sel.value));
    ctx.root.append(tbPropRow(label, sel));
    for (const r of [...new Set(reasons)]) {
      ctx.root.append(h("div", "note", r));
    }
  };

  guarded(
    "Layout",
    "layout",
    [
      ["flat", "Flat (one tb package)"],
      ["packaged", "Packaged (per-agent packages)"],
    ],
    cfg.layout ?? "flat",
    (v) => layoutBlockers(cfg, v as "flat" | "packaged")
  );
  guarded(
    "Kind",
    "kind",
    [
      ["bench", "Bench"],
      ["vip", "VIP (reusable agent packages)"],
      ["selftest", "Self-test (DUT-less loopback)"],
    ],
    cfg.kind ?? "bench",
    (v) => kindBlockers(cfg, v as "bench" | "vip" | "selftest")
  );

  const topIn = h("input", "prop");
  topIn.value = cfg.top_name ?? "";
  topIn.placeholder = "tb_top";
  topIn.addEventListener("change", () => {
    const typed = topIn.value;
    if (cfg.kind === "vip") {
      topIn.value = cfg.top_name ?? ""; // only clearing it is accepted there
    }
    send("top_name", typed);
  });
  ctx.root.append(tbPropRow("Top name", topIn));
  // a VIP has no bench layer: a value that is there keeps its field (to clear it)
  const noTop = cfg.top_name ? null : vipFieldBlocker(cfg, "top_name", "x");
  if (noTop) {
    topIn.disabled = true;
    ctx.root.append(h("div", "note", noTop));
  }
  const noAutoOff = autoVseqOffBlocker(cfg) ?? vipFieldBlocker(cfg, "auto_virtual_sequences", false);

  ctx.root.append(
    tbPropRow(
      "Auto vseq",
      tbSelect(
        [
          ["true", "On"],
          ["false", "Off"],
        ],
        cfg.auto_virtual_sequences === false ? "false" : "true",
        (v) => send("auto_virtual_sequences", v),
        (v) => (v === "false" ? noAutoOff : null)
      )
    )
  );
  if (cfg.auto_virtual_sequences !== false) {
    ctx.root.append(
      tbPropRow(
        "Auto mode",
        tbSelect(
          [
            ["parallel", "Parallel"],
            ["sequential", "Sequential"],
          ],
          cfg.auto_vseq_mode ?? "parallel",
          (v) => send("auto_vseq_mode", v)
        )
      )
    );
  }
  compositionNote(
    "Auto vseq",
    cfg.auto_virtual_sequences !== false ? autoVseqOffBlocker(cfg) : null
  );

  for (const [label, field, cur, placeholder] of [
    ["Project", "project.name", cfg.project?.name ?? "", "required"],
    ["Author", "project.author", cfg.project?.author ?? "", ""],
    ["Version", "project.version", cfg.project?.version ?? "", "0.1.0"],
  ] as const) {
    const inp = h("input", "prop");
    inp.value = cur;
    inp.placeholder = placeholder;
    inp.addEventListener("change", () => send(field, inp.value));
    ctx.root.append(tbPropRow(label, inp));
  }
  ctx.root.append(
    tbPropRow(
      "UVM",
      tbSelect(
        [
          ["1.2", "1.2"],
          ["1.1d", "1.1d"],
        ],
        cfg.project?.uvm_version ?? "1.2",
        (v) => send("project.uvm_version", v)
      )
    )
  );
}

/**
 * The open/closed state of the inspector's disclosures, remembered across renders and
 * reloads (an "Advanced" the user opened must stay open while they work in it).
 * Keyed by a stable section id, NOT by the selected component: the preference is
 * "I want agent advanced fields", not "…for this one agent".
 */
// NOTHING at module scope may touch `ctx` — it is only assigned once `renderInspector`
// runs, so reading it here throws at IMPORT time and takes the whole webview with it
// (the `let ctx!` assertion hides that from the compiler). The persisted disclosures
// are therefore loaded lazily, on the first render.
const openSections = new Set<string>();
let sectionsLoaded = false;

/**
 * What the panel is currently ABOUT. Two renders with the same identity show the same
 * subject, so the scroll offset carries across them; a different identity means
 * different content and the panel starts at the top.
 *
 * Deliberately NOT derived from the config: editing a field changes the config but not
 * the subject, and that is precisely the case the scroll has to survive.
 */
let lastPanelIdentity = "";

function panelIdentity(): string {
  return [
    ctx.state.mode,
    ctx.state.viewId ?? "",
    ctx.state.tbFocus,
    [...ctx.state.selection].sort().join(","),
  ].join("|");
}

function loadSections(): void {
  if (sectionsLoaded) {
    return;
  }
  sectionsLoaded = true;
  for (const id of ctx.vscode.getState()?.openSections ?? []) {
    openSections.add(id);
  }
}

function persistSections(): void {
  // the other keys of the state (the palette's recency, R17) are kept
  ctx.vscode.setState({
    ...(ctx.vscode.getState() ?? {}),
    viewId: ctx.state.viewId,
    mode: ctx.state.mode,
    openSections: [...openSections],
  });
}

/**
 * A collapsible inspector section. `id` is the persistence key; `defaultOpen` decides
 * the first-run state — the "simple by default" half of the UX rule, so everything
 * advanced starts closed. The body is rendered lazily on open, so a closed section
 * costs one row.
 */
function tbSection(
  id: string,
  title: string,
  render: () => void,
  defaultOpen = false
): void {
  const open =
    Boolean(ctx.allOpen) ||
    openSections.has(id) ||
    (defaultOpen && !openSections.has(`!${id}`));
  const head = h("div", "sec-head");
  head.append(h("span", "sec-twisty", open ? "▾" : "▸"), h("span", "", title));
  // the context of THIS render: a later detached render (the R17 palette)
  // reassigns the module's `ctx`, and a click on a visible head must still
  // re-render the visible panel
  const mine = ctx;
  head.addEventListener("click", () => {
    // both states are recorded, so a closed default-open section stays closed
    if (open) {
      openSections.delete(id);
      openSections.add(`!${id}`);
    } else {
      openSections.add(id);
      openSections.delete(`!${id}`);
    }
    persistSections();
    renderInspector(mine);
  });
  ctx.root.append(head);
  if (open) {
    render();
  }
}

/** the option lists the single agent editor and the multi-selection editor
 *  (docs/08 R9) share — one list, so the two cannot name a value differently */
const ROLE_OPTIONS = [
  ["true", "Active (drives + monitors)"],
  ["false", "Passive (monitors only)"],
] as const;
const SEQ_STYLE_OPTIONS = [
  ["manual", "Manual"],
  ["field_macros", "Field macros"],
] as const;

/** A `<select>` bound to one agent field: options `[value, label]`, `cur` preselected.
 *  `blocked` gives the reason a choice is not offered (the host would refuse
 *  it): that option is disabled — never the one the control shows, which must
 *  stay a way back for a hand-written file. */
function tbSelect(
  options: readonly (readonly [string, string])[],
  cur: string,
  onChange: (v: string) => void,
  blocked?: (v: string) => string | null
): HTMLSelectElement {
  const sel = h("select", "prop");
  for (const [v, lbl] of options) {
    const o = h("option", "", lbl);
    o.value = v;
    o.selected = v === cur;
    const why = v === cur ? null : (blocked?.(v) ?? null);
    if (why) {
      o.disabled = true;
      o.title = why;
    }
    sel.append(o);
  }
  sel.addEventListener("change", () => onChange(sel.value));
  return sel;
}

/**
 * docs/03 — the reason a choice is not offered on a composition's top
 * (`compositionForbids`), written under the row that has it: a tooltip is not
 * shown on every disabled control, and a control that is greyed out with no
 * word reads as broken. Nothing is appended on a bench without blocks.
 */
function compositionNote(what: string, why: string | null): void {
  if (why) {
    ctx.root.append(h("div", "note", `${what}: ${why}`));
  }
}

/**
 * A whole-number field (>= 1) whose edit the HOST may refuse: a wall of the
 * generator's that this panel does not check (a field over 64 bits or `replicas`
 * under a C predictor, `replicas` next to a second agent). A refusal sends
 * nothing back — no `config/full` follows it — so a field that kept what was
 * typed went on showing a value the YAML does not have. It shows the YAML's
 * value again as soon as the edit is sent; the re-render that follows a WRITTEN
 * edit shows the new one (the rule of the sequence editor's Kind select).
 *
 * Text the browser cannot parse reads as "" and a value below 1 is refused by
 * QuickUVM: neither is sent. `emptyResets`: an emptied field means "back to the
 * default" and is sent as ""; where the host has no such edit it is not sent.
 */
function hostCheckedCount(
  shown: string,
  send: (value: string) => void,
  emptyResets: boolean
): HTMLInputElement {
  const input = h("input", "prop");
  input.type = "number";
  input.min = "1";
  input.value = shown;
  input.addEventListener("change", () => {
    const typed = input.value;
    const sendable =
      !input.validity.badInput && (typed === "" ? emptyResets : /^[1-9]\d*$/.test(typed));
    input.value = shown;
    if (sendable && typed !== shown) {
      send(typed);
    }
  });
  return input;
}

/**
 * The subenv property editor (docs/07 line 3, P5): per-instance class NAMESPACING.
 *
 * The default (`namespace` absent) is AUTO, and it is the interesting one: QuickUVM
 * prefixes an instance's class names only when the SAME `config` path is composed
 * twice or more, so a block used once stays byte-identical. Forcing it on/off is for
 * the cases auto cannot see — and `false` means a genuine collision fails closed
 * rather than being silently renamed.
 */
function tbSubenvEditor(name: string): void {
  const sub = (ctx.state.config?.subenvs ?? []).find((s) => s.name === name);
  if (!sub) {
    return;
  }
  const shared =
    (ctx.state.config?.subenvs ?? []).filter((s) => s.config === sub.config).length > 1;
  const ns = sub.namespace;
  const cur =
    ns === undefined ? "auto" : ns === true ? "on" : ns === false ? "off" : "custom";
  ctx.root.append(h("h3", "", "Subenv properties"));
  ctx.root.append(
    tbPropRow(
      "Namespace",
      tbSelect(
        [
          ["auto", `Auto (${shared ? "prefixed: config reused" : "no prefix: used once"})`],
          ["on", "Force (prefix = subenv name)"],
          ["custom", typeof ns === "string" ? `Custom: ${ns}` : "Custom prefix…"],
          ["off", "Off (a collision then fails)"],
        ],
        cur,
        (v) => ctx.postAction("editSubenvNamespace", { subenv: name, mode: v })
      )
    )
  );
  if (ns === false) {
    ctx.root.append(
      h("div", "note", "namespacing is off — a genuine class-name collision will fail the generate")
    );
  }
}

/**
 * Per-port depth on the agent inspector (docs/07 line 3, P4c): width, randomize, a
 * constraint expression, a symbolic `enum`, and — on INOUTS — the open-drain pair.
 *
 * Two QuickUVM couplings shape the rows: an open-drain line is 1 bit and needs
 * `pullup: true` (with none it floats to X the moment every driver releases, which
 * the validator calls out as "not a style preference"), and enum/type/packed_dims/
 * struct are exclusive type specifiers. The host op enforces both, so the disabled
 * controls and the op cannot drift apart.
 */
function tbAgentPorts(agent: QuvmAgent): void {
  const name = agent.name;
  if (!name) {
    return;
  }
  const groups: ["in" | "out" | "inout", QuvmPort[]][] = [
    ["in", agent.ports?.inputs ?? []],
    ["out", agent.ports?.outputs ?? []],
    ["inout", (agent.ports as { inouts?: QuvmPort[] })?.inouts ?? []],
  ];
  if (!groups.some(([, ps]) => ps.length)) {
    return;
  }
  const count = groups.reduce((n, [, ps]) => n + ps.length, 0);

  /** one port's rows, by id — `advancedOnly` renders the second half */
  const renderPort = (p: QuvmPort, infos: FieldInfo[]): void => {
    const port = p.name as string;
    const send = (field: string, value: string): void =>
      ctx.postAction("editAgentPort", { agent: name, port, field, value });
    let cur: FieldInfo | undefined;
    const prow = (label: string, control: HTMLElement): HTMLElement => {
      const info = cur;
      // the width resets to 1 (the key is deleted at 1); the rest through "" ⇒ default
      const reset = info?.resettable
        ? (): void => send(info.id, info.id === "width" ? "1" : "")
        : undefined;
      return tbPropRow(label, control, info, reset);
    };
    const rich = p as {
      constraint?: string;
      enum?: Record<string, number>;
      open_drain?: boolean;
      pullup?: boolean;
    };
    for (const info of infos) {
      const id = info.id;
      cur = info;
      switch (id) {
        case "width": {
          // (an emptied width is no edit on the host: the key goes at 1, by ⟲)
          const wIn = hostCheckedCount(
            p.width != null ? String(p.width) : "",
            (v) => send("width", v),
            false
          );
          ctx.root.append(prow("Width", wIn));
          break;
        }
        case "randomize":
          ctx.root.append(
            prow(
              "Randomize",
              tbSelect(
                [
                  ["true", "Yes"],
                  ["false", "No"],
                ],
                p.randomize === false ? "false" : "true",
                (v) => send("randomize", v),
                (v) =>
                  v === "false" && rich.constraint && groups.some(([k, ps]) => k !== "out" && ps.includes(p))
                    ? "the port has a constraint, which needs a random field — remove it first"
                    : null
              )
            )
          );
          break;
        case "constraint": {
          const cIn = h("input", "prop");
          cIn.value = rich.constraint ?? "";
          // the random fields of an inout are what the bench drives, not the line
          const inout = groups.some(([k, ps]) => k === "inout" && ps.includes(p));
          cIn.placeholder = inout ? `e.g. ${port}_oe == 0` : "e.g. op inside {[0:2]}";
          cIn.title =
            "A constraint expression on this field. No closing semicolon is needed: the generator ends the statement, and the field drops one that adds nothing.";
          cIn.addEventListener("change", () => {
            // the field shows what is written: one form, without the closing `;`
            // the generator adds itself (`constraintBody`)
            const typed = constraintBody(cIn.value);
            // (one that names an inout's line, or on a field that is not random, is
            // refused by the host: the YAML's value until the re-render)
            cIn.value = rich.constraint ?? "";
            send("constraint", typed);
          });
          ctx.root.append(prow("Constraint", cIn));
          break;
        }
        case "enum": {
          // black box by design: QuickUVM generates the TESTBENCH's own enum
          const eIn = h("input", "prop");
          eIn.value = Object.entries(rich.enum ?? {})
            .map(([k, v]) => `${k}=${v}`)
            .join(", ");
          eIn.placeholder = "IDLE=0, BUSY=1";
          eIn.addEventListener("change", () => {
            const typed = eIn.value;
            // the host may refuse it (a shared value name, an inout): the field
            // shows the YAML's value until the re-render brings the new one
            eIn.value = Object.entries(rich.enum ?? {})
              .map(([k, v]) => `${k}=${v}`)
              .join(", ");
            send("enum", typed);
          });
          ctx.root.append(prow("Enum", eIn));
          break;
        }
        case "type_specifier_hint":
          ctx.root.append(
            h("div", "note", "declares packed_dims/struct — the type specifiers are exclusive")
          );
          break;
        case "open_drain":
          ctx.root.append(
            prow(
              "Drive",
              tbSelect(
                [
                  ["false", "Tri-state (drives both levels)"],
                  ["true", "Open drain"],
                ],
                rich.open_drain ? "true" : "false",
                (v) => send("open_drain", v)
              )
            )
          );
          break;
        case "pullup":
          // mandatory once open drain is on: it is a statement, not a choice; written
          // by hand elsewhere it is a declared key, removed with its reset
          ctx.root.append(
            prow(
              "Pullup",
              h(
                "div",
                "dim",
                !rich.pullup
                  ? "off"
                  : rich.open_drain
                    ? "on (an open-drain line never drives high)"
                    : groups.some(([k, ps]) => k === "in" && ps.includes(p))
                      ? "on — quick-uvm refuses it on an input, which is always driven"
                      : "on (the line reads 1 when nobody drives it)"
              )
            )
          );
          break;
        default:
          break;
      }
    }
  };

  tbSection(
    "agent.ports",
    `Ports (${count})`,
    () => {
      for (const [kind, ports] of groups) {
        for (const p of ports) {
          if (!p.name) {
            continue;
          }
          const rows = portRows(kind, p);
          // docs/08 R16: declared + common open (the row's rule: ports stay open), the rest under "All"
          const groups = fieldGroups(rows, p as unknown as Record<string, unknown>, PORT_SPEC);
          ctx.root.append(h("div", "prop-group", `${p.name} (${kind})`));
          renderPort(p, [...groups.declared, ...groups.common]);
          for (const o of groups.other) {
            tbOtherRow(o);
          }
          if (groups.all.length) {
            tbSection(`port.advanced.${name}.${p.name}`, "All", () => renderPort(p, groups.all));
          }
        }
      }
    },
    true
  );
}

/** the kinds of a library sequence as the editor names them (decision D28) */
const SEQUENCE_KIND_OPTIONS = [
  ["random", "Random"],
  ["incrementing", "Incrementing (steps one field)"],
  ["directed", "Directed (you write the body)"],
  ["reset", "Reset (you write the body)"],
  ["error", "Error (you write the body)"],
  ["nested", "Nested (starts other sequences)"],
] as const;

/**
 * The agent's sequence library (decision D28; `agents[].sequences`, QuickUVM S2).
 * Every entry generates `<name>.svh`; a test runs one through its "Sequence" row
 * (the Tests section), a virtual sequence through a step.
 *
 * What is edited here is the LIBRARY — which sequences exist, of what kind, how
 * many items, what a nested one starts — never a body: a `directed` / `reset` /
 * `error` sequence is a skeleton whose body is written in the generated file's
 * pragma, and the row says so. The couplings are QuickUVM's validators
 * (`src/sequences.ts`): the field of an incrementing sequence is offered among
 * the ports that can be stepped, a nested one's steps among its plain siblings,
 * and a nested sequence has no item count. The host re-checks and asks for what
 * a new kind needs.
 */
function tbAgentSequences(agent: QuvmAgent): void {
  const name = agent.name;
  if (!name || agent.from_vip !== undefined) {
    return; // a VIP reference carries `name` + `from_vip` only: its library is the VIP's
  }
  const seqs = (Array.isArray(agent.sequences) ? agent.sequences : []).filter(
    (s) => s && typeof s === "object" && s.name
  );
  const send = (op: string, args: Record<string, unknown> = {}): void =>
    ctx.postAction("editSequence", { op, agent: name, ...args });

  tbSection(
    "agent.sequences",
    `Sequences (${seqs.length})`,
    () => {
      ctx.root.append(
        h("div", "dim", `${name}_seq — the default sequence, always generated`)
      );
      if (agent.active === false) {
        ctx.root.append(
          h("div", "note", "a passive agent builds no sequencer — nothing can run these")
        );
      }
      for (const s of seqs) {
        const seq = s.name as string;
        const kind = s.kind ?? "random";
        const set = (field: string, value: string): void =>
          send("set", { name: seq, field, value });
        ctx.root.append(h("div", "prop-group", seq));

        // a kind typed by hand that the generator does not know is shown as it is
        const kindOptions: readonly (readonly [string, string])[] = SEQUENCE_KIND_OPTIONS.some(
          ([v]) => v === kind
        )
          ? SEQUENCE_KIND_OPTIONS
          : [[kind, `${kind} (not a kind)`] as const, ...SEQUENCE_KIND_OPTIONS];
        const kindSel = tbSelect(kindOptions, kind, (v) => {
          set("kind", v);
          // the host may ask for a field / steps first (the user may cancel) or
          // refuse the change: the control shows the YAML's value until the YAML
          // changes, and the re-render that follows shows the new one
          kindSel.value = kind;
        });
        ctx.root.append(tbPropRow("Kind", kindSel));

        if (kind === "incrementing") {
          const fields = incrementableFields(agent);
          const cur = s.field ?? "";
          const options: (readonly [string, string])[] = fields.map((f) => [f, f] as const);
          if (cur && !fields.includes(cur)) {
            options.unshift([cur, `${cur} (cannot be stepped)`] as const);
          } else if (!cur) {
            // no field in the YAML: say so, instead of showing the first as chosen
            options.unshift(["", "— pick the field —"] as const);
          }
          ctx.root.append(tbPropRow("Field", tbSelect(options, cur, (v) => set("field", v))));
        }

        if (kind === "nested") {
          const stepsIn = h("input", "prop");
          stepsIn.value = (Array.isArray(s.steps) ? s.steps : []).join(", ");
          const plain = nestableSteps(agent, seq);
          stepsIn.placeholder = plain.join(", ");
          stepsIn.title = `the sequences it starts, in order, separated by commas — one may repeat. Plain sequences of this agent: ${
            plain.join(", ") || "none"
          }`;
          stepsIn.addEventListener("change", () => set("steps", stepsIn.value));
          ctx.root.append(tbPropRow("Steps", stepsIn));
          if (s.count != null) {
            ctx.root.append(
              h("div", "note", "a nested sequence runs its steps once: it has no item count — set it on its steps"),
              button(`Remove the item count (${s.count})`, true, () => set("count", ""), true)
            );
          }
        } else {
          const countIn = h("input", "prop");
          countIn.type = "number";
          countIn.min = "1";
          countIn.value = s.count != null ? String(s.count) : "";
          countIn.placeholder = "100";
          countIn.title = "the number of items it sends (the generator's default: 100)";
          const shown = countIn.value;
          countIn.addEventListener("change", () => {
            // "" is also what the browser reports for text it cannot parse: that
            // is a typo, not "back to the default"; and a count below 1 is refused
            // by QuickUVM — neither is sent, and the field shows the YAML again
            if (countIn.validity.badInput || (countIn.value !== "" && !/^[1-9]\d*$/.test(countIn.value))) {
              countIn.value = shown;
              return;
            }
            set("count", countIn.value);
          });
          ctx.root.append(tbPropRow("Items", countIn));
        }
        if (kind === "directed" || kind === "reset" || kind === "error") {
          ctx.root.append(
            h("div", "note", `a skeleton — its body is yours to write, in ${seq}.svh (the "body" section)`)
          );
        }
        ctx.root.append(
          button(`Delete sequence ${seq}`, true, () => send("remove", { name: seq }), true)
        );
      }
      ctx.root.append(button("Add sequence…", true, () => send("add"), true));
    },
    seqs.length > 0
  );
}

/**
 * The property editor of an agent (docs/07 line 3, P1). Until now an agent could be
 * CREATED but never EDITED — every reactive/hybrid/replica knob meant hand-editing
 * the YAML.
 *
 * The rows mirror QuickUVM's own coupling rules (schema reference §1.5), which are
 * hard validator walls, not conventions: the responder-only keys are DISABLED on an
 * initiator, `reorder_*` only under `respond: pipelined`, `proactive` only under
 * `on_request`. Editing a field that would orphan another also cascades the deletion
 * host-side (`setAgentField`), so the inspector cannot write a config that
 * quick-uvm then refuses.
 */
function tbAgentEditor(agent: QuvmAgent): void {
  const name = agent.name;
  if (!name) {
    return; // without a name we cannot identify it for editing
  }
  const send = (field: string, value: string): void =>
    ctx.postAction("editAgent", { name, field, value });

  const sampled = agent.ports?.outputs ?? []; // DUT-driven: what the agent samples
  const driven = agent.ports?.inputs ?? []; //   what the agent drives
  const oneBitSampled = sampled.filter((p: QuvmPort) => (p.width ?? 1) === 1 && p.name);
  // which rows are worth showing at all — the tested rule, not an inline condition
  const rows = agentRows(agent);
  // docs/08 R16 — the PROVENANCE rule (src/inspector.ts): the declared keys first,
  // then the common rows with the default dimmed, then "All"
  const groups = fieldGroups(rows, agent as unknown as Record<string, unknown>, AGENT_SPEC);
  // clock/reset domains: only meaningful when they were DECLARED AS LISTS (M1) —
  // a 1-element list is still multi-domain, so the gate is "is it a list?"
  const domains = (v: unknown): string[] =>
    Array.isArray(v)
      ? v
          .map((d) => (d as { name?: string })?.name)
          .filter((n): n is string => Boolean(n))
      : [];
  const clockDomains = domains(ctx.state.config?.clock);
  const resetDomains = domains(ctx.state.config?.reset);

  let cur: FieldInfo | undefined;
  /** a property row of the field being rendered, with its provenance and reset */
  const prow = (label: string, control: HTMLElement): HTMLElement => {
    const info = cur;
    // `active` resets through its own op (true = the key deleted); the rest through "" ⇒ default
    const reset = info?.resettable
      ? (): void => send(info.id, info.id === "active" ? "true" : "")
      : undefined;
    return tbPropRow(label, control, info, reset);
  };

  /** render one property row by id; unknown ids are simply not rendered */
  const row = (id: string, info?: FieldInfo): void => {
    cur = info;
    switch (id) {
      case "active":
        ctx.root.append(
          prow(
            "Role",
            tbSelect(
              ROLE_OPTIONS,
              agent.active === false ? "false" : "true",
              (v) => send("active", v)
            )
          )
        );
        break;
      case "mode":
        // the discovery point for every responder knob below
        ctx.root.append(
          prow(
            "Mode",
            tbSelect(
              [
                ["initiator", "Initiator (drives stimulus)"],
                ["responder", "Responder (answers the DUT)"],
              ],
              agent.mode ?? "initiator",
              (v) => {
                send("mode", v);
                if (
                  v === "responder" &&
                  !agent.request_valid &&
                  oneBitSampled.length === 1
                ) {
                  send("request_valid", oneBitSampled[0].name as string);
                }
              },
              (v) => (v === "responder" ? compositionForbids(ctx.state.config, "responder") : null)
            )
          )
        );
        if (agent.mode !== "responder") {
          compositionNote("Responder", compositionForbids(ctx.state.config, "responder"));
        }
        break;
      case "seq_item_style":
        ctx.root.append(
          prow(
            "Seq item style",
            tbSelect(
              SEQ_STYLE_OPTIONS,
              agent.seq_item_style ?? "manual",
              (v) => send("seq_item_style", v)
            )
          )
        );
        break;
      case "respond":
        ctx.root.append(
          prow(
            "Respond",
            tbSelect(
              [
                ["on_request", "On request (blocking)"],
                ["prefetch", "Prefetch"],
                ["combinational", "Combinational"],
                ["pipelined", "Pipelined (out-of-order)"],
              ],
              agent.respond ?? "on_request",
              (v) => send("respond", v)
            )
          )
        );
        break;
      case "request_valid": {
        // a SAMPLED 1-bit port: the qualifier the DUT asserts
        ctx.root.append(
          prow(
            "Request valid",
            tbSelect(
              [
                ["", "— none —"],
                ...oneBitSampled.map(
                  (p: QuvmPort) => [p.name as string, p.name as string] as const
                ),
              ],
              agent.request_valid ?? "",
              (v) => send("request_valid", v)
            )
          )
        );
        if (!agent.request_valid) {
          ctx.root.append(
            h(
              "div",
              "note",
              oneBitSampled.length
                ? "required: the sampled 1-bit port meaning “the DUT issued a request”"
                : "this agent has no 1-bit sampled (output) port — a responder needs one"
            )
          );
        }
        break;
      }
      case "request_ready":
        // the READY half may be driven (a slave's arready) or sampled
        ctx.root.append(
          prow(
            "Request ready",
            tbSelect(
              [
                ["", "— none —"],
                ...[...sampled, ...driven]
                  .filter((p: QuvmPort) => p.name && p.name !== agent.request_valid)
                  .map((p: QuvmPort) => [p.name as string, p.name as string] as const),
              ],
              agent.request_ready ?? "",
              (v) => send("request_ready", v)
            )
          )
        );
        break;
      case "reorder_by":
        ctx.root.append(
          prow(
            "Reorder by",
            tbSelect(
              [
                ["", "— none —"],
                ...sampled
                  .filter(
                    (p: QuvmPort) =>
                      p.name && p.name !== agent.request_valid && (p.width ?? 1) <= 31
                  )
                  .map((p: QuvmPort) => [p.name as string, p.name as string] as const),
              ],
              agent.reorder_by ?? "",
              (v) => send("reorder_by", v)
            )
          )
        );
        if (!agent.reorder_by) {
          ctx.root.append(
            h("div", "note", "required: the sampled ID field keying the per-ID queues")
          );
        }
        break;
      case "reorder_policy":
        ctx.root.append(
          prow(
            "Reorder policy",
            tbSelect(
              [
                ["priority", "Priority"],
                ["round_robin", "Round robin"],
                ["random", "Random"],
              ],
              agent.reorder_policy ?? "priority",
              (v) => send("reorder_policy", v)
            )
          )
        );
        break;
      case "proactive":
        ctx.root.append(
          prow(
            "Proactive",
            tbSelect(
              [
                ["false", "No"],
                ["true", "Yes (hybrid)"],
              ],
              agent.proactive ? "true" : "false",
              (v) => send("proactive", v)
            )
          )
        );
        break;
      case "emit_when": {
        // A2 — the monitor publishes only on cycles where this port is non-zero.
        // QuickUVM requires it to name a port OF THIS AGENT and to be exactly 1 bit
        // (the generated gate is `if (tr.<emit_when>)`, so a wider field would be a
        // surprising reduction-OR); offering only those is what keeps the panel from
        // writing a config the generator then refuses. Driven ports count too — the
        // monitor samples the whole interface, not just the DUT's outputs.
        const oneBit = [...driven, ...sampled].filter(
          (p: QuvmPort) => p.name && (p.width ?? 1) === 1
        );
        ctx.root.append(
          prow(
            "Emit when",
            tbSelect(
              [
                ["", "— every cycle —"],
                ...oneBit.map((p) => [p.name as string, p.name as string] as const),
              ],
              agent.emit_when ?? "",
              (v) => send("emit_when", v)
            )
          )
        );
        if (!oneBit.length) {
          ctx.root.append(
            h("div", "note", "this agent has no 1-bit port to qualify on")
          );
        }
        break;
      }
      case "replicas": {
        const repIn = hostCheckedCount(
          agent.replicas != null ? String(agent.replicas) : "",
          (v) => send("replicas", v),
          true
        );
        // (a count that is already there keeps its field — to take it back to 1)
        const noReplicas =
          (agent.replicas ?? 1) > 1
            ? null
            : (compositionForbids(ctx.state.config, "replicated") ??
              replicasForbids(ctx.state.config, agent.name));
        if (noReplicas) {
          repIn.disabled = true;
          repIn.title = noReplicas;
        }
        ctx.root.append(prow("Replicas", repIn));
        compositionNote("Replicas", noReplicas);
        if ((agent.replicas ?? 1) > 1) {
          ctx.root.append(
            h("div", "note", "replicas needs reset: {external: true} — a shared vectored DUT binds the top reset")
          );
        }
        break;
      }
      case "clock":
      case "reset": {
        // a per-agent domain: a selector when the bench declares domain lists, else
        // the declared value read-only (a single-domain bench has nothing to pick)
        const list = id === "clock" ? clockDomains : resetDomains;
        const curVal = (id === "clock" ? agent.clock : agent.reset) ?? "";
        ctx.root.append(
          prow(
            id === "clock" ? "Clock domain" : "Reset domain",
            list.length
              ? tbSelect(
                  [["", "— default —"], ...list.map((d) => [d, d] as const)],
                  curVal,
                  (v) => send(id, v)
                )
              : h("div", "prop-ro", curVal || "—")
          )
        );
        break;
      }
      default:
        break;
    }
  };

  ctx.root.append(h("h3", "", "Agent properties"));
  if (groups.declared.length || groups.other.length) {
    tbGroupHead("Declared", groups.declared.length + groups.other.length);
    for (const f of groups.declared) {
      row(f.id, f);
    }
    for (const o of groups.other) {
      tbOtherRow(o);
    }
  }
  if (groups.common.length) {
    tbGroupHead("Common");
    for (const f of groups.common) {
      row(f.id, f);
    }
  }
  // the undeclared domain selectors join "All" (a single-domain bench: noise, skipped)
  const domainRows = (["clock", "reset"] as const).filter(
    (f) =>
      (f === "clock" ? clockDomains : resetDomains).length &&
      !groups.declared.some((d) => d.id === f)
  );
  if (groups.all.length || domainRows.length) {
    tbSection("agent.advanced", "All", () => {
      for (const f of groups.all) {
        row(f.id, f);
      }
      for (const f of domainRows) {
        row(f, { id: f, declared: false, required: false, modified: false, resettable: false, placeholder: undefined });
      }
    });
  }

  tbAgentPorts(agent);
  tbAgentSequences(agent);
}

/**
 * A GHOST component (docs/07): quick-uvm builds it, the YAML never mentions it.
 *
 * There is no editor and no Delete — both would address an entry that does not
 * exist — so this panel does the one thing that is actually useful: name the rule
 * that produced the component, and spell out what changes if the user takes it over.
 *
 * The mode switch is the part nobody guesses from the file. `analysis:` is
 * presence-switched: writing the key at all moves the generator from implicit to
 * declared, and from then on it wires EXACTLY what is listed. So adding the
 * scoreboard the tutorial asks for silently removes the coverage collector that was
 * there for free — the user hit precisely this and asked why the tutorial bothers.
 * quick-uvm then arms UNCOVERED_AGENT at run time, which is the safety net, but a
 * warning during simulation is a poor substitute for seeing it here.
 */
function tbGhostExplainer(node: TbScene["nodes"][number]): void {
  const cov = node.kind === "tbcov";
  ctx.root.append(h("div", "prop-group", "Inferred component"));
  ctx.root.append(
    h(
      "p",
      "prop-explain",
      `quick-uvm generates this ${cov ? "coverage collector" : "scoreboard"} ` +
        "even though the configuration does not mention it: with no `analysis:` " +
        "block, it wires one scoreboard and one coverage collector onto the first " +
        "agent. Nothing here can be edited or deleted — there is no entry in the " +
        "YAML to change."
    )
  );
  ctx.root.append(
    h(
      "p",
      "prop-explain",
      "Adding EITHER an `analysis:` scoreboard or a coverage collector switches " +
        "quick-uvm to declared mode, where it builds exactly what you list — so " +
        `declaring one of them removes the other. If you add ${
          cov ? "a scoreboard" : "coverage"
        } and want to keep this too, declare both.`
    )
  );
}

/**
 * The property editor of a scoreboard (slice 2): source/monitor/match/
 * match_key/max_latency, inline editing in the inspector -> the editScoreboard action
 * (one WorkspaceEdit per change; the diagram re-renders at config/full).
 * Empty field = reset to default (the host deletes the field from the YAML).
 */
function tbScoreboardEditor(sb: QuvmScoreboard): void {
  const name = sb.name;
  if (!name) {
    return; // without a name we cannot identify it for editing
  }
  // docs/07 P3c — on a COMPOSITION the endpoints also include the composed children's
  // agents, qualified `<subenv>.<agent>`; naming one is what makes this a cross-block
  // scoreboard. The child agents come from the host (they live in other files).
  const agents = scoreboardEndpoints(
    (ctx.state.config?.agents ?? []).map((a) => a.name),
    ctx.state.childAgents
  );
  // a hand-written endpoint we do not know about must still be selectable, or opening
  // the inspector would silently rewrite it to the first option
  for (const cur of [sb.source, sb.monitor]) {
    if (cur && !agents.includes(cur)) {
      agents.push(cur);
    }
  }
  const send = (field: string, value: string): void =>
    ctx.postAction("editScoreboard", { name, field, value });
  const src = (ctx.state.config?.agents ?? []).find((a) => a.name === sb.source);
  const sampled = (src?.ports?.outputs ?? [])
    .map((p: QuvmPort) => p.name)
    .filter((n): n is string => Boolean(n));
  const rows = scoreboardRows(sb);
  // a composition's scoreboard compares two streams, in order, in SystemVerilog:
  // the choices the host would refuse are disabled (never the value shown)
  const noSingle = compositionForbids(ctx.state.config, "single-stream");
  const noOption = compositionForbids(ctx.state.config, "option");
  // docs/08 R16 — the PROVENANCE rule: declared / common / all
  const groups = fieldGroups(rows, sb as unknown as Record<string, unknown>, SCOREBOARD_SPEC);
  let cur: FieldInfo | undefined;
  const prow = (label: string, control: HTMLElement): HTMLElement => {
    const info = cur;
    // on a composition the monitor's reset is the one reset INTO a refusal (a
    // single-stream scoreboard): no glyph, as for a key another key requires
    const resets = info?.resettable && !(info.id === "monitor" && noSingle);
    const reset = info && resets ? (): void => send(info.id, "") : undefined;
    return tbPropRow(label, control, info, reset);
  };

  const row = (id: string, info?: FieldInfo): void => {
    cur = info;
    switch (id) {
      case "source": {
        const srcSel = h("select", "prop");
        for (const a of agents) {
          // the source differs from the monitor (A2) — but keep the current source
          // visible even if a hand-written config has source == monitor
          if (a === sb.monitor && a !== sb.source) {
            continue;
          }
          const o = h("option", "", a);
          o.value = a;
          o.selected = a === sb.source;
          srcSel.append(o);
        }
        srcSel.addEventListener("change", () => {
          // the host may refuse it (a C predictor and an agent with a field over
          // 64 bits) and then nothing re-renders: show the YAML's value until it does
          const picked = srcSel.value;
          srcSel.value = sb.source ?? "";
          send("source", picked);
        });
        ctx.root.append(prow("Source", srcSel));
        break;
      }
      case "monitor": {
        // the stream count: the discovery point for match/match_key and for window
        const monSel = h("select", "prop");
        const none = h("option", "", "None (single-stream)");
        none.value = "";
        none.selected = !sb.monitor;
        if (sb.monitor && noSingle) {
          none.disabled = true; // a composition's scoreboard keeps a monitor
          none.title = noSingle;
        }
        monSel.append(none);
        for (const a of agents) {
          if (a === sb.source) {
            continue; // the monitor differs from the source (A2 two-stream)
          }
          const o = h("option", "", a);
          o.value = a;
          o.selected = a === sb.monitor;
          monSel.append(o);
        }
        monSel.addEventListener("change", () => send("monitor", monSel.value));
        ctx.root.append(prow("Monitor", monSel));
        break;
      }
      case "match":
        ctx.root.append(
          prow(
            "Match",
            tbSelect(
              [
                ["in_order", "In order"],
                ["out_of_order", "Out of order"],
              ],
              sb.match ?? "in_order",
              (v) => send("match", v),
              (v) => (v === "out_of_order" ? noOption : null)
            )
          )
        );
        break;
      case "match_key": {
        const keyIn = h("input", "prop");
        keyIn.value = sb.match_key ?? "";
        keyIn.placeholder = "key field";
        keyIn.addEventListener("change", () => send("match_key", keyIn.value));
        ctx.root.append(prow("Match key", keyIn));
        break;
      }
      case "max_latency": {
        const latIn = h("input", "prop");
        latIn.type = "number";
        latIn.min = "1"; // quick-uvm: max_latency >= 1 cycle
        latIn.value = sb.max_latency != null ? String(sb.max_latency) : "";
        latIn.placeholder = "unbounded";
        // without a monitor quick-uvm refuses the key (the row is there only
        // because the file has it: `scoreboardRows`)
        const single = sb.monitor ? null : LATENCY_NEEDS_MONITOR;
        const why = noOption ?? single;
        if (why && sb.max_latency == null) {
          latIn.disabled = true; // (a bound that is there keeps its field — to remove it)
          latIn.title = why;
        }
        const shownLat = latIn.value;
        latIn.addEventListener("change", () => {
          const typed = latIn.value;
          // unparsable text reads as "" — a typo must not RESET (delete) the key
          if (!latIn.validity.badInput) {
            if (single) {
              latIn.value = shownLat; // the host refuses a number here
            }
            send("max_latency", typed);
          }
        });
        ctx.root.append(prow("Max latency", latIn));
        if (single && !noOption) {
          ctx.root.append(h("div", "note", single));
        }
        break;
      }
      case "window.boundary":
        // the boundary is a SAMPLED port of the source agent: the DUT strobe that
        // closes a window (single-stream only — a two-stream sb is strictly 1:1)
        ctx.root.append(
          prow(
            "Window on",
            tbSelect(
              [["", "— none —"], ...sampled.map((p) => [p, p] as const)],
              sb.window?.boundary ?? "",
              (v) => send("window.boundary", v),
              (v) => (v !== "" ? noOption : null)
            )
          )
        );
        break;
      case "window.length": {
        const lenIn = h("input", "prop");
        lenIn.type = "number";
        lenIn.min = "1";
        lenIn.value = sb.window?.length != null ? String(sb.window.length) : "";
        if (noOption && sb.window == null) {
          lenIn.disabled = true;
          lenIn.title = noOption;
        }
        lenIn.addEventListener("change", () => send("window.length", lenIn.value));
        ctx.root.append(prow("Samples", lenIn));
        break;
      }
      case "reference_model.language": {
        const lang = sb.reference_model?.language ?? "sv";
        const langSel = tbSelect(
          [
            ["sv", "SystemVerilog"],
            ["c", "C (DPI bridge)"],
          ],
          lang,
          (v) => send("reference_model.language", v)
        );
        // QuickUVM generates the C bridge on one shape of bench only: where it
        // would refuse the language the choice is not offered, and the reason is
        // (a scoreboard that already says C keeps its control — to go back)
        const whyNotC =
          ctx.state.config && sb.name ? cPredictorBlocker(ctx.state.config, sb.name) : null;
        if (whyNotC && lang !== "c") {
          langSel.disabled = true;
          langSel.title = whyNotC;
        }
        ctx.root.append(prow("Predictor", langSel));
        if (whyNotC) {
          ctx.root.append(h("div", "note", `C is not available here: ${whyNotC}`));
        }
        break;
      }
      default:
        break;
    }
  };

  ctx.root.append(h("h3", "", "Scoreboard properties"));
  if (noSingle) {
    ctx.root.append(
      h(
        "div",
        "note",
        "On a composition (a bench with subenvs) a scoreboard compares two streams, in order, and predicts in SystemVerilog — the other choices are not offered."
      )
    );
  }
  if (groups.declared.length || groups.other.length) {
    tbGroupHead("Declared", groups.declared.length + groups.other.length);
    for (const f of groups.declared) {
      row(f.id, f);
    }
    for (const o of groups.other) {
      tbOtherRow(o);
    }
  }
  if (groups.common.length) {
    tbGroupHead("Common");
    for (const f of groups.common) {
      row(f.id, f);
    }
  }
  if (groups.all.length) {
    tbSection("sb.advanced", "All", () => {
      for (const f of groups.all) {
        row(f.id, f);
      }
    });
  }
}

/**
 * The deletable component of a selected TB node: `{kind, name, label}` or null.
 * The single source of truth for the Delete button in the inspector AND for the
 * Delete key — so that the id→name resolution cannot diverge between them. Returns null
 * for what is NOT deleted through a single gesture: `tbvsqr` (aggregates all
 * the sequences → per-sequence deletion in the inspector), DUT/Env/unit/subenv/probe
 * and the cross-block scoreboards `xsb:` or the ones without a name.
 */
export function tbDeleteTarget(
  node: TbScene["nodes"][number]
): { kind: string; name: string; label: string } | null {
  if (node.inferred) {
    // A GHOST (docs/07): quick-uvm supplies it, the YAML does not mention it, so
    // there is nothing to delete — a delete mutation would find no entry and the
    // gesture would silently do nothing. Gated HERE because this one function
    // resolves the target for the inspector button, the Delete key AND the context
    // menu; gating the three call sites separately is how one of them gets missed.
    // The way to "remove" an inferred component is to declare an `analysis:` block,
    // which is what the inspector tells the user when a ghost is selected.
    return null;
  }
  if (node.kind === "tbsb" && node.id.startsWith("sb:")) {
    const sb = ctx.state.config?.analysis?.scoreboards?.find(
      (s) => (s.name ?? "sbd") === node.label
    );
    return sb?.name
      ? { kind: "scoreboard", name: sb.name, label: "Delete scoreboard" }
      : null;
  }
  if (node.kind === "tbcov") {
    const agent = node.id.startsWith("cov:")
      ? node.id.slice(4)
      : node.label.replace(/_cov$/, "");
    return { kind: "coverage", name: agent, label: "Delete coverage" };
  }
  if (node.kind === "tbagent") {
    return { kind: "agent", name: node.label, label: "Delete agent…" };
  }
  return null;
}

/** docs/08 R14 — the component an in-place rename addresses: agents, named
 *  scoreboards and subenvs. A ghost (nothing in the YAML), an unnamed scoreboard
 *  and the derived names (coverage `<agent>_cov`, the vsqr/probes aggregates) have
 *  nothing to rename. The ONE resolver for F2, the title's double-click and the
 *  context menu — like `tbDeleteTarget` for deletion. */
export function tbRenameTarget(
  node: TbScene["nodes"][number]
): { kind: "agent" | "scoreboard" | "subenv"; name: string; id?: string } | null {
  if (node.inferred) {
    return null;
  }
  const cfg = ctx.state.config;
  if (node.kind === "tbagent") {
    // a VIP reference is resolved by its entry name against the manifest's
    // agents: renaming it breaks the load — its name is the VIP's
    const decl = cfg?.agents?.find((a) => a.name === node.label);
    return decl?.from_vip ? null : { kind: "agent", name: node.label };
  }
  if (node.kind === "tbsb" && node.id.startsWith("sb:")) {
    // by ORDINAL, not by label: duplicates draw as `sb:x#2` and must rename
    // their OWN entry (the id scheme of scoreboardNodeIds)
    const i = cfg ? scoreboardNodeIds(cfg).findIndex((n) => n?.id === node.id) : -1;
    const sb = i >= 0 ? cfg?.analysis?.scoreboards?.[i] : undefined;
    return sb?.name ? { kind: "scoreboard", name: sb.name, id: node.id } : null;
  }
  if (node.id.startsWith("sub:")) {
    const name = node.id.slice("sub:".length);
    // a duplicate subenv name (`sub:u_a#2`) is an invalid config: ambiguous, no rename
    return name.includes("#") ? null : { kind: "subenv", name };
  }
  return null;
}

/**
 * docs/08 R9 — the editor of a MULTI-SELECTION (Qt's property editor): for each
 * kind with two or more editable components selected, the fields they have in
 * common, each showing the shared value or "mixed" when they differ. Choosing a
 * value sets it on ALL of them in one edit (`editAgents` / `editScoreboards`:
 * one WorkspaceEdit, one undo step). Which fields, which components and what
 * "mixed" means are decided by the pure `multiGroups` (src/inspector.ts).
 */
function tbMultiEditor(
  nodes: TbScene["nodes"],
  groups: ReturnType<typeof multiGroups>
): void {
  ctx.root.append(
    h("h3", "", "Selection"),
    h("div", "", `${nodes.length} components`),
    h("div", "dim", nodes.map((n) => n.label).join(", "))
  );
  if (!groups.length) {
    ctx.root.append(
      h(
        "div",
        "note",
        "No property in common. Select two or more agents, or two or more " +
          "scoreboards, to edit them together."
      )
    );
    return;
  }
  /** a select that can show "mixed": a disabled first option, never a value sent */
  const select = (
    options: readonly (readonly [string, string])[],
    value: string | null,
    onChange: (v: string) => void
  ): HTMLSelectElement => {
    const MIXED = "\u0000mixed";
    const sel = tbSelect(
      value === null ? [[MIXED, "— mixed —"], ...options] : options,
      value ?? MIXED,
      (v) => {
        if (v !== MIXED) {
          onChange(v);
        }
      }
    );
    if (value === null) {
      sel.options[0].disabled = true;
      sel.classList.add("prop-mixed");
    }
    return sel;
  };
  const row = (label: string, control: HTMLElement, mixed: boolean): void => {
    const r = tbPropRow(label, control);
    const lab = r.querySelector<HTMLElement>(".prop-label");
    if (lab) {
      lab.title = mixed
        ? "The selected components differ. Choosing a value sets it on all of them."
        : "The same on every selected component. A change applies to all of them.";
    }
    ctx.root.append(r);
  };
  for (const g of groups) {
    const noun = g.kind === "agent" ? "agents" : "scoreboards";
    ctx.root.append(h("h3", "", `${g.names.length} ${noun}`));
    if (g.names.length !== nodes.length) {
      // part of the selection is not in this group (another kind, a ghost, a
      // VIP reference): say WHICH components the edit reaches
      ctx.root.append(h("div", "dim", g.names.join(", ")));
    }
    const send = (field: string, value: string): void =>
      ctx.postAction(g.kind === "agent" ? "editAgents" : "editScoreboards", {
        names: g.names,
        field,
        value,
      });
    if (!g.fields.length) {
      ctx.root.append(
        h("div", "note", "nothing to set on all of them at once — a latency bound needs a monitor on each")
      );
    }
    for (const f of g.fields) {
      const mixed = f.value === null;
      switch (f.id) {
        case "active":
          row(
            "Role",
            select(
              ROLE_OPTIONS,
              f.value,
              (v) => send("active", v)
            ),
            mixed
          );
          break;
        case "seq_item_style":
          row(
            "Seq item style",
            select(
              SEQ_STYLE_OPTIONS,
              f.value,
              (v) => send("seq_item_style", v)
            ),
            mixed
          );
          break;
        case "max_latency": {
          const latIn = h("input", "prop");
          latIn.type = "number";
          latIn.min = "1"; // quick-uvm: max_latency >= 1 cycle
          latIn.value = f.value ?? "";
          latIn.placeholder = mixed ? "mixed" : "unbounded";
          if (mixed) {
            latIn.classList.add("prop-mixed");
          }
          // on a composition no scoreboard takes a bound. All of them having
          // one keeps the field (to change or clear it); SOME having one leaves
          // one thing to do — take it off: a number would put a bound on those
          // that have none (refused), and an empty field cannot be cleared
          const forbidden = compositionForbids(ctx.state.config, "option");
          if (forbidden && mixed) {
            row(
              "Max latency",
              button(
                "Remove the bound",
                true,
                () => send("max_latency", ""),
                true,
                "some of these scoreboards have a latency bound: this takes it off all of them"
              ),
              mixed
            );
            compositionNote("Max latency", forbidden);
            break;
          }
          const noBound = f.value ? null : forbidden;
          if (noBound) {
            latIn.disabled = true;
            latIn.title = noBound;
          }
          latIn.addEventListener("change", () => {
            // text the browser cannot parse reads as "" — which would RESET the
            // key on every selected scoreboard: a typo is not a reset
            if (!latIn.validity.badInput) {
              send("max_latency", latIn.value);
            }
          });
          row("Max latency", latIn, mixed);
          compositionNote("Max latency", noBound);
          break;
        }
        default:
          break; // a field this renderer has no control for is simply not offered
      }
    }
  }
}

/** The side inspector: configuration, DUT, agents, coverage, actions.
 *  Without own state: everything is derived from the model + overlay (invariant 2). */
export function renderInspector(c: InspectorCtx): void {
  ctx = c;
  loadSections();
  if (!ctx.root) {
    return;
  }
  // Every render REBUILDS the panel, and `replaceChildren` resets the container's
  // scroll to the top. Editing a field re-renders — the edit round-trips through the
  // YAML and comes back as config/full — so the panel jumped away from whatever the
  // user was working on, at exactly the moment they were working on it. Same for
  // opening a disclosure, which re-renders too.
  //
  // Restored only when the panel is still showing the SAME thing. On a different
  // selection the content is different and starting at the top is right; carrying a
  // scroll offset across would land the user at an arbitrary place in new content.
  //
  // Via queueMicrotask because this function has several early returns: the restore
  // has to happen whichever one is taken, after the synchronous build. A newer render
  // simply queues a later microtask, so the last one wins.
  const key = panelIdentity();
  const keep = key === lastPanelIdentity;
  const scrollTop = keep ? ctx.root.scrollTop : 0;
  lastPanelIdentity = key;
  const root = ctx.root;
  queueMicrotask(() => {
    root.scrollTop = scrollTop; // the browser clamps if the content got shorter
  });
  ctx.root.replaceChildren();
  const inst = ctx.state.viewId ? ctx.findInstance(ctx.state.viewId) : undefined;
  const ov = ctx.state.overlay;
  const matches = Boolean(ov && inst && ov.dut === inst.module);
  const sel = [...ctx.state.selection];
  const selNames = sel.map((s) => s.replace(/^<port>\./, ""));
  // the selectable pins for the agent gestures: the symbol's pins OR
  // the boundary flags from the schematic view — the ports of the view's module,
  // with the same stable IDs `<port>.x` (the restriction to the symbol was
  // a phase 2 legacy, not a design decision)
  const byName = new Map<string, { name: string; iface: boolean }>(
    ctx.pins.map((p) => [p.name, p])
  );
  if (ctx.state.mode === "schematic" && ctx.scene) {
    for (const b of ctx.scene.boundary) {
      byName.set(b.name, b);
    }
  }
  const selPins = selNames
    .map((n) => byName.get(n))
    .filter((p): p is { name: string; iface: boolean } => Boolean(p));
  // the pins of a CHILD BLOCK from the schematic = the ports of that block's module:
  // the agent gesture targets the block's config (the recursive flow, docs/03).
  // Conditions: no boundary pin in the selection and all pins of the same
  // instance (the folds are excluded — they have no single target instance)
  let childAgent:
    | { viewId: string; pins: { port: string; iface: boolean }[] }
    | null = null;
  if (ctx.state.mode === "schematic" && ctx.scene && selPins.length === 0) {
    const owners = new Set<string>();
    const pins: { port: string; iface: boolean }[] = [];
    for (const id of sel) {
      for (const n of ctx.scene.nodes) {
        const p = n.pins.find((sp) => sp.id === id);
        if (p) {
          owners.add(n.instPath ?? `fold:${n.id}`);
          if (n.kind === "instance" && n.instPath) {
            pins.push({ port: p.port, iface: p.iface });
          }
        }
      }
    }
    const owner = [...owners];
    if (pins.length > 0 && owner.length === 1 && !owner[0].startsWith("fold:")) {
      childAgent = { viewId: owner[0], pins };
    }
  }
  const roles = matches && ov ? ov.roles : {};

  ctx.root.append(
    h("h3", "", "QuickUVM configuration"),
    h("div", "cfgpath",
      ov?.configPath ?? 'no configuration yet — "Set as DUT" creates one')
  );
  if (ctx.state.mode !== "tb" && ctx.tbAvailable()) {
    ctx.root.append(
      button("Open verification view", true, () => ctx.openTbView(), true)
    );
  }

  if (ov?.dut) {
    ctx.root.append(h("h3", "", "DUT"), h("div", "", ov.dut));
    if (inst && ov.dut !== inst.module) {
      ctx.root.append(
        h("div", "note",
          `current view shows "${inst.module}" — the overlay only applies ` +
            "to the DUT's views")
      );
    }
  }

  if (ov && ov.agents.length) {
    ctx.root.append(h("h3", "", `Agents (${ov.agents.length})`));
    const ul = h("ul", "agents");
    for (const a of ov.agents) {
      const li = h("li", "");
      li.append(
        h("span", `swatch agent-c${a.color}`),
        h("span", "", ` ${a.name} `),
        h("span", "dim", `(${a.pins.length} pins)`)
      );
      li.title = a.pins.join(", ");
      li.addEventListener("click", () => ctx.onSelectPins(a.pins));
      ul.append(li);
    }
    ctx.root.append(ul);
  }

  if (matches && ov) {
    ctx.root.append(
      h("h3", "", "Coverage"),
      h("div", "", `${ov.coverage.mapped}/${ov.coverage.total} ports mapped`)
    );
    if (ov.coverage.unmapped.length) {
      ctx.root.append(h("div", "dim", "unmapped:"));
      const ul = h("ul", "unmapped");
      for (const n of ov.coverage.unmapped) {
        const li = h("li", "", n);
        li.addEventListener("click", () => ctx.onSelectPins([n]));
        ul.append(li);
      }
      ctx.root.append(ul);
    }
    if (ov.orphans.length) {
      ctx.root.append(
        h("h3", "", "Orphans in YAML"),
        h("div", "note", ov.orphans.join(", "))
      );
    }
  }

  if (ctx.state.mode === "tb") {
    // docs/08 R9 — two or more components selected: the multi-selection editor
    // (the properties they share), not the first component's own editor
    const selNodes = (ctx.tbScene?.nodes ?? []).filter((n) =>
      ctx.state.selection.has(n.id)
    );
    const multi = selNodes.length >= 2;
    const selNode = multi ? undefined : selNodes[0];
    if (multi) {
      tbMultiEditor(selNodes, multiGroups(ctx.state.config, selNodes));
    }
    // the selected agent preloads the source of the add gestures (docs/05)
    const selAgent = selNode?.kind === "tbagent" ? selNode.label : undefined;
    if (selNode) {
      ctx.root.append(
        h("h3", "", "Component"),
        h("div", "", selNode.label)
      );
      if (selNode.stereotype) {
        ctx.root.append(h("div", "dim", selNode.stereotype));
      }
      if (selNode.drill) {
        const target = selNode.drill;
        ctx.root.append(
          button("Open (double-click)", true, () => ctx.onOpen(target), true)
        );
      }
      // flip (docs/04): H = the west<->east sides of the ports, V = the order.
      // A drawing gesture — relayed to the panel, which owns the canvas.
      ctx.root.append(
        button("Flip horizontal (H)", true, () => ctx.onFlip(selNode.id, "h"), true),
        button("Flip vertical (V)", true, () => ctx.onFlip(selNode.id, "v"), true)
      );
      if (ctx.onCollapse && canCollapse(selNode)) {
        // docs/08 R18 — the header only (title + ports); the wires still connect
        ctx.root.append(
          button(
            ctx.isCollapsed?.(selNode.id) ? "Expand (C)" : "Collapse to header (C)",
            true,
            () => ctx.onCollapse?.(selNode.id),
            true
          )
        );
      }
      // editing + deletion per component type (slice 2). Scoreboard/coverage/
      // vseq are leaves; the agent falls in cascade (host: modal confirmation).
      const del = (kind: string, dname: string): void =>
        ctx.postAction("deleteComponent", { kind, name: dname });
      {
      // A GHOST (docs/07): quick-uvm builds it, the YAML never mentions it. No editor
      // and no Delete — every one of them would edit an entry that does not exist —
      // so the panel says what it is and what changes if you take it over. The mode
      // switch is the part users cannot guess: declaring ONE analysis component makes
      // the generator stop inferring the OTHER, so writing a scoreboard silently
      // costs the coverage collector you were getting for free.
      if (selNode.inferred) {
        tbGhostExplainer(selNode);
      } else if (selNode.kind === "tbsb" && selNode.id.startsWith("sb:")) {
        const sb = ctx.state.config?.analysis?.scoreboards?.find(
          (s) => (s.name ?? "sbd") === selNode.label
        );
        if (sb?.name) {
          tbScoreboardEditor(sb);
        }
      } else if (selNode.kind === "tbsubenv") {
        // docs/07 P5 — per-instance class namespacing (H1 reuse)
        tbSubenvEditor(selNode.label);
      } else if (selNode.kind === "tbcov") {
        // docs/07 P3b — the rich coverage model behind this collector
        const covAgent = selNode.id.startsWith("cov:")
          ? selNode.id.slice(4)
          : selNode.label.replace(/_cov$/, "");
        tbCoverageEditor(covAgent);
      } else if (selNode.kind === "tbagent") {
        // docs/07 line 3 (P1) — an agent can now be EDITED, not only created
        const ag = ctx.state.config?.agents?.find((a) => a.name === selNode.label);
        if (ag?.name) {
          tbAgentEditor(ag);
        }
      }
      // Delete button — the SAME id->name resolution as the Delete key on the diagram
      // (tbDeleteTarget), so they cannot diverge from each other
      const dt = tbDeleteTarget(selNode);
      if (dt) {
        ctx.root.append(button(dt.label, true, () => del(dt.kind, dt.name), true));
      }
      // docs/08 R3 — the problems of the selected component and their repairs: the
      // SAME findings as the diagram badge and the tree row (one source,
      // checkConfig); a Fix button sends the host action a palette button would
      const st = statusIdsTb(
        ctx.state.statusDecos ?? [],
        new Set((ctx.tbScene?.nodes ?? []).map((n) => n.id))
      ).get(selNode.id);
      if (st) {
        ctx.root.append(h("h3", "", "Problems"));
        for (const msg of st.messages) {
          ctx.root.append(h("div", `problem sev-${st.severity}`, msg));
        }
        for (const f of st.fixes) {
          ctx.root.append(
            button(`Fix: ${f.label}`, true, () => ctx.postAction(f.action, f.args), true)
          );
        }
      }
      // vsqr / probes aggregate ALL their entries: deletion is per-entry (the Delete
      // key on them has no single target, so the buttons remain the only way here)
      if (selNode.kind === "tbvsqr") {
        for (const v of ctx.state.config?.virtual_sequences ?? []) {
          const vn = v.name;
          if (vn) {
            ctx.root.append(
              button(`Delete ${vn}`, true, () => del("vseq", vn), true)
            );
          }
        }
      } else if (selNode.kind === "tbprobe") {
        for (const p of ctx.state.config?.probes ?? []) {
          const pn = p.name;
          if (pn) {
            ctx.root.append(
              button(`Delete ${pn}`, true, () => del("probe", pn), true)
            );
          }
        }
      }
    }
    }
    // selected boundary flag: LOCAL horizontal flip (mirrors the
    // shape + moves the anchor to the opposite side of the flag, without changing its
    // ELK position/side). On an inout flag (hexagon) it moves only the anchored tip.
    const selB =
      !selNode && !multi
        ? ctx.tbScene?.boundary.find((b) => ctx.state.selection.has(b.id))
        : undefined;
    if (selB) {
      ctx.root.append(
        h("h3", "", "Boundary"),
        h("div", "", selB.label),
        h("div", "dim",
          selB.dir === "inout"
            ? "bidirectional interface"
            : selB.dir === "out"
              ? "output (to level above)"
              : "input (from level above)"),
        button("Flip horizontal (H)", true, () => ctx.onFlip(selB.id, "h"), true)
      );
    }
    // the add palette (slice 2, docs/05): the connections are not free
    // edges in QuickUVM — source/monitor are fields, so "add" creates the
    // component ALREADY connected (the selected agent preloads the source)
    const hasAgents = Boolean(ctx.state.config?.agents?.length);
    const hasActive = Boolean(
      ctx.state.config?.agents?.some((a) => a.active !== false)
    );
    const noCoverage = compositionForbids(ctx.state.config, "coverage");
    const noVseq = vseqForbids(ctx.state.config) ?? vipForbids(ctx.state.config, "virtual_sequences");
    const noSb = vipForbids(ctx.state.config, "analysis.scoreboards");
    ctx.root.append(h("h3", "", "Add component"));
    ctx.root.append(
      button(
        selAgent ? `Coverage for ${selAgent}` : "Coverage collector",
        hasAgents && !noCoverage,
        () => ctx.postAction("addCoverage", selAgent ? { agent: selAgent } : {}),
        true,
        noCoverage ?? undefined
      ),
      button(
        selAgent ? `Scoreboard from ${selAgent}` : "Scoreboard",
        hasAgents && !noSb,
        () => ctx.postAction("addScoreboard", selAgent ? { source: selAgent } : {}),
        true,
        noSb ?? undefined
      ),
      button("Virtual sequence", hasActive && !noVseq,
        () => ctx.postAction("addVirtualSequence", {}), true, noVseq ?? undefined),
      // docs/07 P5 — consume an agent BY REFERENCE from a generated VIP (F2'):
      // its source is never regenerated, the VIP's filelist is chained instead
      button("VIP agent (by reference)…", true,
        () => ctx.postAction("addVipAgent", {}), true)
    );
    compositionNote("Coverage collector", noCoverage);
    compositionNote("Scoreboard", noSb);
    if (noVseq) {
      ctx.root.append(h("div", "note", `Virtual sequence: ${noVseq}`));
    }
    // The bench-level sections belong to the BENCH, not to a component, so they show
    // only in bench scope — no component selected, which is exactly what selecting the
    // verification tree's root node produces (its selectId is null). Previously they
    // rendered under every selection, which is what made the inspector a wall.
    if (ctx.state.config && isBenchScope(multi ? "multi" : selNode?.kind)) {
      tbBenchSettings(ctx.state.config);
    }
    ctx.root.append(h("h3", "", "Actions"));
    ctx.root.append(
      button("Generate testbench", Boolean(ov?.dut), () =>
        ctx.postAction("generate", {})
      )
    );
    return;
  }

  if (ctx.state.mode === "schematic" && ctx.state.model && ctx.state.viewId) {
    const nets = ctx.state.model.views[ctx.state.viewId]?.nets ?? [];
    // the net is selected through the wire/label (data-id = the net's name), BUT also
    // from a pin/flag: on a selection of ONE pin we derive its net, so that
    // the wire/label toggle is discoverable from any endpoint (observation at
    // validation — B1)
    let selNet = nets.find((n) => ctx.state.selection.has(n.name));
    if (!selNet && ctx.state.selection.size === 1) {
      const nm = ctx.netOfPin([...ctx.state.selection][0]);
      selNet = nm ? nets.find((n) => n.name === nm) : undefined;
    }
    if (selNet) {
      const ov = ctx.sidecar?.views?.[ctx.state.viewId ?? ""]?.nets?.[selNet.name];
      const effective = ov?.render ?? selNet.render;
      ctx.root.append(
        h("h3", "", "Net"),
        h("div", "", selNet.name),
        h("div", "dim",
          `fan-out ${selNet.fanout} — shown as ${effective}` +
            (ov ? " (override)" : ""))
      );
      ctx.root.append(
        button(
          effective === "wire" ? "Show as label" : "Show as wire",
          true,
          () => ctx.toggleNetRender(selNet.name),
          true
        )
      );
      // docs/04 level 3 (D27) — the net's hand-placed routes: how many of its
      // edges carry one, and the way back to the automatic router
      const stored = ctx.sidecar?.views?.[ctx.state.viewId ?? ""]?.edges ?? {};
      const routed = (ctx.scene?.edges ?? []).filter(
        (e) => e.net === selNet.name && typeof stored[e.id]?.route === "string"
      ).length;
      if (routed && effective === "wire" && ctx.resetNetRoute) {
        const reset = ctx.resetNetRoute;
        ctx.root.append(
          h("div", "dim", `hand-routed (${routed} ${routed === 1 ? "edge" : "edges"})`),
          button("Reset route", true, () => reset(selNet.name), true)
        );
      }
      // whitebox probe (K2, slice 3): the XMR path and the width are derived from the model
      // on the host (src/probe.ts) — the webview sends only (viewId, net). The host
      // refuses with a reason if the net is not probeable (unpacked, interface, subsystem
      // bench, port already mapped to an agent).
      // `ov` is shadowed here by the net override: the DUT is taken from the overlay
      const noProbe = compositionForbids(ctx.state.config, "probe");
      ctx.root.append(
        button(
          "Create probe",
          Boolean(ctx.state.overlay?.dut) && !noProbe,
          () => ctx.postAction("createProbe", { net: selNet.name }),
          true,
          noProbe ?? "set the DUT first — a probe path is relative to the DUT instance"
        )
      );
      compositionNote("Probe", noProbe);
    }
  }

  if (ctx.state.mode === "schematic" && ctx.scene) {
    const selNode = ctx.scene.nodes.find((n) => ctx.state.selection.has(n.id));
    if (selNode) {
      ctx.root.append(
        h("h3", "", "Selection"),
        h("div", "", selNode.name),
        h("div", "dim", selNode.sub)
      );
      ctx.root.append(
        button("Flip horizontal (H)", true,
          () => ctx.onFlip(selNode.id, "h"), true),
        button("Flip vertical (V)", true,
          () => ctx.onFlip(selNode.id, "v"), true)
      );
      if (selNode.kind === "fold") {
        ctx.root.append(
          h("div", "dim", `${selNode.foldCount} folded instances`),
          button("Expand group", true, () => ctx.toggleFold(selNode.id), true)
        );
      } else if (selNode.instPath) {
        const p = selNode.instPath;
        if (ctx.hasSchematic(ctx.state.model, p)) {
          ctx.root.append(
            button("Open schematic", true,
              () => ctx.navigateTo(p, "schematic"), true)
          );
        }
        ctx.root.append(
          button("Open symbol", true, () => ctx.navigateTo(p, "symbol"), true),
          button("Go to source", true, () =>
            ctx.post({
              v: 1,
              type: "action/request",
              action: "openSource",
              args: { viewId: p },
            }), true)
        );
      }
    }
  }

  ctx.root.append(h("h3", "", "Actions"));
  // the blocks selected in the schematic view (instances and folds, not interfaces):
  // the target of the "Create subenv" action (docs/03)
  const selBlocks =
    ctx.state.mode === "schematic" && ctx.scene
      ? ctx.scene.nodes.filter(
          (n) => ctx.state.selection.has(n.id) && n.kind !== "iface"
        )
      : [];
  // the agent gesture: the boundary/symbol pins target the view's module;
  // the pins of a child block target the block's module (explicit viewId in
  // args); the DUT mismatch is resolved on the host, in the flow — the buttons no
  // longer sit dead on the non-DUT views
  const agentPins = selPins.length
    ? selPins.map((p) => ({ port: p.name, iface: p.iface }))
    : childAgent?.pins ?? [];
  const agentView = selPins.length ? ctx.state.viewId : childAgent?.viewId;
  const agentArgs = (extra: Record<string, unknown>) => ({
    viewId: agentView,
    ...extra,
  });
  const selectable = agentPins.filter((p) => !p.iface);
  const ifaceSel =
    agentPins.length === 1 && agentPins[0].iface ? agentPins[0] : undefined;
  // the actions on pins receive ONLY the resolved pins — in the schematic, the selection
  // can also contain blocks/folds, which are not ports of the DUT
  const pinIds = agentPins.map((p) => `<port>.${p.port}`);
  const allIgnored =
    selPins.length > 0 && selPins.every((p) => roles[p.name] === "ignored");
  // the module these two are about: the ONE block selected in the schematic,
  // else the view's own (`rtlActionTarget`). It travels in `args.viewId`, like
  // the agent gestures on a child block — the host must not guess it
  const dutTarget = rtlActionTarget(
    ctx.state.viewId, ctx.state.mode, ctx.scene?.nodes, ctx.state.selection
  );
  const dutInst = dutTarget ? ctx.findInstance(dutTarget) : undefined;
  ctx.root.append(
    button("Set as DUT", Boolean(dutInst), () =>
      ctx.postAction("setDut", { viewId: dutTarget })
    ),
    // docs/08 R24 — a whole bench for this module from a template; the host
    // shows what each template would create (and refuses to overwrite a config)
    button("New testbench…", Boolean(dutInst), () =>
      ctx.postAction("newTestbench", { viewId: dutTarget })
    ),
    button(
      `Agent from selection${selectable.length ? ` (${selectable.length})` : ""}`,
      selectable.length > 0,
      () => ctx.postAction("createAgentFromPins", agentArgs({ pins: pinIds }))
    ),
    button("Agent from interface", Boolean(ifaceSel), () =>
      ctx.postAction("createAgentFromIface", agentArgs({ port: ifaceSel?.port }))
    ),
    button(
      `Create subenv${selBlocks.length ? ` (${selBlocks.length})` : ""}`,
      // the DUT mismatch is resolved IN the flow (a config dedicated to the block,
      // docs/03) — the button no longer sits dead on the non-DUT views
      selBlocks.length > 0,
      () => ctx.postAction("createSubenv", { nodes: selBlocks.map((n) => n.id) })
    ),
    // slice 3: composes the CURRENT block + its siblings into the immediate parent bench
    // (createSubenv initiated from the child). Only when the view has a parent (is not
    // a top module); the host computes the parent + the direct child blocks
    button(
      "Compose into parent bench",
      Boolean(
        ctx.state.model && ctx.state.viewId && !ctx.state.model.tops.includes(ctx.state.viewId)
      ),
      () => ctx.postAction("composeIntoParent", {}),
      true,
      "open a non-top block — it gets composed into its immediate parent bench"
    ),
    // the derived composition (slice 3): writes `connections` from the inter-block nets
    // of this subsystem. Only on the DUT's OWN view (`matches`) — on
    // other views it makes no sense; the host also validates that it has subenvs
    button(
      "Wire connections from design",
      matches,
      () => ctx.postAction("wireConnections", {}),
      true,
      "open the schematic of the subsystem DUT — connections are derived for the composed blocks"
    ),
    allIgnored
      ? button("Un-ignore selection", true,
          () => ctx.postAction("unignorePort",
            { pins: selPins.map((p) => `<port>.${p.name}`) }), true)
      : button("Ignore selection", matches && selPins.length > 0 && ctx.state.config?.kind !== "vip",
          () => ctx.postAction("ignorePort",
            { pins: selPins.map((p) => `<port>.${p.name}`) }), true,
          ctx.state.config?.kind === "vip" ? "a VIP connects no DUT: waive the port in the consuming bench" : undefined),
    button("Generate testbench", Boolean(ov?.dut), () =>
      ctx.postAction("generate", {})
    )
  );
}
