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
  crossFields,
  crossName,
  formatBinSpec,
  isRich,
  scoreboardEndpoints,
  binsAdvised,
  coverpointProblem,
  coverpointWhy,
} from "../coverage";
import {
  agentRoleForbids,
  busAgentCandidates,
  busAgentProblem,
  BUS_AGENT_WHY,
  dutClockProblem,
  dutClockWhy,
  matchKeyPorts,
  resetOnDutClock,
  windowPorts,
} from "../refusals";
import {
  AGENT_SPEC,
  PORT_SPEC,
  REGISTER_MODEL_SPEC,
  SCOREBOARD_SPEC,
  agentRows,
  blockChoices,
  fieldGroups,
  isBenchScope,
  knobChangedBy,
  knobShown,
  knobSummary,
  knobType,
  knobValueHeld,
  multiGroups,
  portRows,
  portSummary,
  scoreboardRows,
  sequenceSummary,
  testValues,
  type FieldInfo,
  type OtherField,
} from "../inspector";
import {
  KNOBS_NEED,
  mergedWhy,
  knobForm,
  knobRange,
  knobView,
  shown,
  type KnobField,
  type KnobForm,
} from "../knobs";
import { incrementableFields, nestableSteps, testItemsNote, testSequenceBlocker } from "../sequences";
import { isResetPort } from "../heuristics";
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
  builtinType,
  declaresKnobs,
  widthDisputed,
  heldReset,
  resetDriver,
  testChoiceRemovalBlocker,
  replicasForbids,
  compositionStimulusNote,
  compositionForbids,
  cPredictorBlocker,
  constraintBody,
  clockDomainUsers,
  dutClockPorts,
  vipForbids,
  vseqForbids,
  portUsers,
  LATENCY_NEEDS_MONITOR,
} from "../quickuvm";
import type { Instance } from "../model";
import {
  netDrawing,
  selectedNet,
  subjectOf,
  tbTargets,
  type ActionInput,
  type Subject,
  scoreboardOfNode,
} from "./actionlist";
import { clearPanel, holdFocus, restoreFocus, type HeldFocus } from "./panelfocus";
import type { SchematicScene } from "./scene";
import { buildTbScene, type TbScene } from "./tbscene";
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
  /** select pins in the diagram */
  onSelectPins(names: string[]): void;
  findInstance(viewId: string): Instance | undefined;
  /** the net a pin belongs to, and the ctx.sidecar's per-net render overrides */
  netOfPin(id: string): string | null;
  /** the layout sidecar (per-view net render overrides) */
  sidecar: ActionInput["sidecar"];
  /** docs/08 R17 — render EVERY section open (the action palette collects the
   *  enabled buttons from a detached render; a closed section would hide its
   *  actions). Never set for the visible panel. */
  allOpen?: boolean;
}

// assigned by `renderInspector` before any helper runs (they are only reachable
// from it), so the non-null assertion is the honest shape here
let ctx!: InspectorCtx;

// --- the property tree (docs/09) --------------------------------------------
//
// Everything in the panel is a row: name, value, action. A list, and an entry of
// a list, is a row that opens to its own rows. ONE way to add ("+" on the list's
// row: the host asks, in a pick list or a name box) and ONE way to delete ("×" on
// the entry's row). The value column stays aligned at any depth: the label column
// gives up what the indent takes.

/** where rows go: the panel, or the entry being drawn */
let out!: HTMLElement;
/** the ids of the entries around the row being drawn */
let path: string[] = [];
/** the list whose entries are being drawn, as the action palette groups by it */
let listName = "";

function put(...els: (Node | string)[]): void {
  out.append(...els);
}

interface RowAction {
  /** the whole action in words: the tooltip, and the palette's row */
  label: string;
  run: () => void;
  /** why it cannot be done now */
  why?: string | null;
}

interface NodeOpts {
  /** stable across renders: the open state and the keyboard focus are kept by it */
  id: string;
  name: string;
  /** what the entry says about itself while folded */
  text?: string;
  /** a list, not an entry of one; its count is part of the name */
  count?: number;
  open?: boolean;
  add?: RowAction;
  del?: RowAction;
}

/** the entries each list drew last, by the id of the list */
const entries = new Map<string, Set<string>>();
/** a "+" was pressed: the entry that appears in this list is opened */
let added: { list: string; known: Set<string> } | null = null;
/** the entry just added: it goes at the end of its list, often below what is seen */
let toShow: string | null = null;

function addTo(o: NodeOpts, open: boolean): void {
  added = open ? { list: o.id, known: new Set(entries.get(o.id)) } : null;
  if (!open) {
    openSections.delete(`!${o.id}`); // the next redraw shows what was added
    openSections.add(o.id);
    persistSections();
  }
  o.add?.run();
}

function actButton(glyph: string, cls: string, a: RowAction): HTMLButtonElement {
  const b = h("button", `act ${cls}`, glyph);
  b.type = "button";
  b.disabled = Boolean(a.why);
  b.title = a.why ? `${a.label} — ${a.why}` : a.label;
  b.setAttribute("aria-label", a.label);
  b.dataset.group = listName;
  b.addEventListener("click", (e) => {
    e.stopPropagation(); // the row under it opens and closes
    if (e.detail > 1) {
      return; // the second press of a double click: the question would come twice
    }
    a.run();
  });
  return b;
}

/** One entry of the tree; `body` draws its rows and is only called while it is open. */
function node(o: NodeOpts, body?: () => void): void {
  const isList = o.count !== undefined;
  const inside = path[path.length - 1] ?? "";
  if (!ctx.allOpen) {
    if (added?.list === inside && !added.known.has(o.id)) {
      openSections.delete(`!${o.id}`); // just added: open, to be filled in
      openSections.add(o.id);
      added = null;
      toShow = o.id;
      persistSections();
    }
    (entries.get(inside) ?? entries.set(inside, new Set()).get(inside))?.add(o.id);
    entries.set(o.id, new Set());
  }
  const open =
    body !== undefined &&
    (Boolean(ctx.allOpen) || openSections.has(o.id) || (Boolean(o.open) && !openSections.has(`!${o.id}`)));
  const around = listName;
  if (isList || o.add) {
    listName = o.name; // the "+" belongs to this list, not to the one around it
  }
  const head = h("div", `tree-head${isList ? " list" : ""}`);
  head.dataset.path = o.id;
  head.dataset.name = o.name;
  head.tabIndex = 0;
  head.setAttribute("role", "treeitem");
  head.setAttribute("aria-level", String(path.length + 1));
  if (body) {
    head.setAttribute("aria-expanded", String(open));
  }
  const name = h("span", "tree-name", isList ? `${o.name} (${o.count})` : o.name);
  name.title = [o.name, o.text].filter(Boolean).join(" — ");
  const text = h("span", "tree-text", isList && open ? "" : (o.text ?? ""));
  text.title = o.text ?? "";
  head.append(h("span", "sec-twisty", body ? (open ? "▾" : "▸") : ""), name, text);
  const add = o.add && { ...o.add, run: () => addTo(o, open) };
  if (add) {
    head.append(actButton("+", "act-add", add));
  }
  listName = isList ? listName : around;
  if (o.del) {
    head.append(actButton("×", "act-del", o.del));
  }
  // the context of THIS render: a later detached render (the R17 palette)
  // reassigns the module's `ctx`, and a click must still redraw the visible panel
  const mine = ctx;
  const toggle = (): void => {
    if (!body) {
      return;
    }
    // both states are recorded, so a closed default-open entry stays closed
    openSections.delete(open ? o.id : `!${o.id}`);
    openSections.add(open ? `!${o.id}` : o.id);
    persistSections();
    renderInspector(mine);
  };
  head.addEventListener("click", toggle);
  head.addEventListener("keydown", (e) => {
    if (e.target !== head || e.ctrlKey || e.altKey || e.metaKey) {
      return; // a key on one of its buttons is the button's
    }
    if (treeKey(e.key, head, open, body !== undefined, toggle, { add, del: o.del })) {
      e.preventDefault();
      e.stopPropagation();
    }
  });
  put(head);
  if (open && body) {
    const kids = h("div", "tree-kids");
    kids.dataset.path = o.id;
    kids.setAttribute("role", "group");
    const outer = out;
    put(kids);
    out = kids;
    path.push(o.id);
    kids.style.setProperty("--d", String(path.length));
    try {
      body();
    } finally {
      path.pop();
      out = outer;
    }
  }
  listName = around;
}

/** scrolls to the entry just added: all its rows if there is room, and always its title */
function showAdded(root: HTMLElement): void {
  const head = toShow === null ? undefined : [...root.querySelectorAll<HTMLElement>(".tree-head")].find((e) => e.dataset.path === toShow);
  toShow = null;
  if (!head) {
    return;
  }
  const rows = head.nextElementSibling;
  const end = (rows?.classList.contains("tree-kids") ? rows : head).getBoundingClientRect().bottom;
  const top = root.querySelector(".subject")?.getBoundingClientRect().bottom ?? root.getBoundingClientRect().top;
  const below = end - Math.min(root.getBoundingClientRect().bottom, window.innerHeight);
  root.scrollTop += Math.max(0, Math.min(below, head.getBoundingClientRect().top - top));
}

/** the keys of a tree: ↑ ↓ move, → opens, ← closes or goes to the entry around it,
 *  Insert adds, Delete deletes. True = the key was used. */
function treeKey(
  key: string,
  head: HTMLElement,
  open: boolean,
  opens: boolean,
  toggle: () => void,
  o: { add?: RowAction; del?: RowAction }
): boolean {
  const heads = [...ctx.root.querySelectorAll<HTMLElement>(".tree-head")];
  switch (key) {
    case "Enter":
    case " ":
      toggle();
      return true;
    case "ArrowRight":
      if (opens && !open) {
        toggle();
      }
      return true;
    case "ArrowLeft":
      if (open) {
        toggle();
      } else {
        const kids = head.parentElement;
        (kids?.classList.contains("tree-kids") ? (kids.previousElementSibling as HTMLElement) : null)?.focus();
      }
      return true;
    case "ArrowUp":
    case "ArrowDown":
      heads[heads.indexOf(head) + (key === "ArrowUp" ? -1 : 1)]?.focus();
      return true;
    case "Insert":
      if (o.add && !o.add.why) {
        o.add.run();
      }
      return true;
    case "Delete":
    case "Backspace":
      if (o.del && !o.del.why) {
        o.del.run();
      }
      return true; // never the diagram's Delete: the row has the keyboard
    default:
      return false;
  }
}

/** a row of a list whose entries are one value each: the control, then its buttons */
function entryRow(key: string, label: string, controls: HTMLElement[]): void {
  const r = h("div", "prop-row entry");
  r.dataset.key = key;
  if (label) {
    r.append(h("label", "prop-label", label));
  }
  r.append(...controls);
  put(r);
}

/** a text that does something and is neither an addition nor a deletion of one entry */
function link(label: string, onClick: () => void): void {
  const b = h("button", "btn link", label);
  b.type = "button";
  b.addEventListener("click", onClick);
  put(b);
}

/** the properties asked for with "+ add property…" and not written yet; they go when
 *  the panel turns to something else */
const asked = new Set<string>();
let focusNext: string | null = null;

/** what each choice of "+ add property…" does when it is not a row to fill in */
type Direct = Record<string, () => void>;

/**
 * The single properties of one component. In fixed places, so that a row never moves
 * when it is set or reset: the ones that always matter (dimmed while the generator's
 * default applies), the rare ones the YAML sets, the keys without an editor. The rare
 * ones it does not set are behind "+ add property…".
 */
function fields(
  scope: string,
  rows: { basic: string[]; advanced: string[] },
  groups: ReturnType<typeof fieldGroups>,
  row: (f: FieldInfo) => void,
  direct: Direct = {}
): void {
  const all = new Map([...groups.declared, ...groups.common, ...groups.all].map((f) => [f.id, f]));
  const rest: { f: FieldInfo; label: string }[] = [];
  const hidden = groups.declared.map((f) => f.id).filter((id) => !rows.basic.includes(id) && !rows.advanced.includes(id));
  for (const id of [...rows.basic, ...rows.advanced, ...hidden]) {
    const f = all.get(id);
    if (!f) {
      continue;
    }
    const key = `${scope}/${id}`;
    if (f.declared) {
      asked.delete(key);
    }
    // drawn aside first: the row itself knows its name, and whether it is one
    const outer = out;
    const drawn = (out = h("div", ""));
    try {
      row(f);
    } finally {
      out = outer;
    }
    const first = drawn.querySelector<HTMLElement>(".prop-row, .tree-head");
    const label = first?.dataset.name ?? first?.querySelector(".prop-label")?.textContent;
    if (label && !f.declared && !rows.basic.includes(id) && !asked.has(key)) {
      rest.push({ f, label });
      continue;
    }
    if (first) {
      first.dataset.field = key;
    }
    // asked for and still empty: it stands in its fixed place among the others, so it
    // says which one it is and that nothing is written, and it can be taken away
    const fresh = first !== null && !f.declared && asked.has(key) && !ctx.allOpen;
    if (fresh) {
      first.classList.add("asked");
      const mine = ctx;
      first.append(
        actButton("×", "act-del", {
          label: `Take "${label ?? id}" away (nothing is written yet)`,
          run: () => {
            asked.delete(key);
            focusNext = `${scope}/+`;
            renderInspector(mine);
          },
        })
      );
      first.after(h("div", "note asked", "not set yet: the generator's default applies"));
    }
    put(...drawn.childNodes);
  }
  for (const o of groups.other) {
    tbOtherRow(o);
  }
  if (!rest.length || ctx.allOpen) {
    return;
  }
  const mine = ctx;
  const sel = tbSelect(
    [["", "+ add property…"], ...rest.map(({ f, label }) => [f.id, label] as const)],
    "",
    (id) => {
      sel.value = "";
      if (direct[id]) {
        direct[id]();
        return;
      }
      asked.add(`${scope}/${id}`);
      focusNext = `${scope}/${id}`;
      renderInspector(mine);
    }
  );
  sel.className = "add-prop";
  sel.setAttribute("aria-label", "Add property");
  sel.title =
    "Optional settings that are not in the YAML: the generator's default applies. Choose one to set it.";
  const r = h("div", "prop-row");
  r.dataset.key = "+";
  r.dataset.field = `${scope}/+`;
  r.append(sel);
  put(r);
}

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
  lab.title = label; // (a deep row has a narrow label)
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
  put(row);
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

  const model = isRich(entry) ? entry : null;
  const cps = (model?.coverpoints ?? []).filter((c) => c?.field);
  const free = coverpointCandidates(agent, model ?? {});

  if (model) {
    const goalIn = h("input", "prop");
    goalIn.type = "number";
    goalIn.min = "1";
    goalIn.max = "100";
    goalIn.value = model.goal != null ? String(model.goal) : "";
    goalIn.placeholder = "closure %";
    goalIn.addEventListener("change", () => send("goal", { value: goalIn.value }));
    put(tbPropRow("Goal", goalIn));
  }

  node(
    {
      id: "cov.points",
      name: "Coverpoints",
      count: cps.length,
      text: cps.map((c) => c.field).join(", "),
      open: true,
      add: {
        label: "Add coverpoints…",
        run: () => send("pickCoverpoints"),
        why: free.length ? null : model ? "every port of the agent has one" : "this agent has no ports to cover",
      },
    },
    () => {
      if (!model) {
        put(
          h("div", "dim", "routing only — no covergroup content is generated"),
          h("div", "note", free.length ? "add a coverpoint to author bins and crosses" : "this agent has no ports to cover")
        );
        return;
      }
      for (const cp of cps) {
        const field = cp.field as string;
        const bins = (cp.bins ?? []).filter((b) => b?.name);
        const bad = coverpointProblem(agent, cp);
        node(
          {
            id: `cov:${agentName}.${field}`,
            name: field,
            text: bins.length
              ? `${bins.length} bin${bins.length === 1 ? "" : "s"}`
              : bad?.why === "needs-bins" || binsAdvised(agent, cp)
                ? "needs a bin"
                : "automatic bins",
            add: { label: `Add bin to ${field}…`, run: () => send("askBin", { field }) },
            del: {
              label: `Remove coverpoint ${field}`,
              // a model has at least one: without the last, the collector only routes
              // (the host asks first)
              run: () => (cps.length === 1 ? send("downgrade") : send("removeCoverpoint", { field })),
            },
          },
          bins.length
            ? () => {
                for (const bin of bins) {
                  const name = bin.name as string;
                  const inp = h("input", "prop");
                  inp.value = formatBinSpec(bin);
                  inp.title = "one value (5), an inclusive range (0..7) or a list (1, 2, 3)";
                  inp.addEventListener("change", () => {
                    const spec = inp.value;
                    inp.value = formatBinSpec(bin); // the host may refuse it: the YAML's value again
                    send("setBin", { field, bin: name, spec });
                  });
                  const r = tbPropRow(name, inp);
                  r.append(
                    actButton("×", "act-del", {
                      label: `Remove bin ${name}`,
                      run: () => send("removeBin", { field, bin: name }),
                    })
                  );
                  put(r);
                }
              }
            : undefined
        );
        if (bad) {
          put(h("div", "note", `${coverpointWhy(field, bad)} — quick-uvm refuses the configuration`));
        } else if (binsAdvised(agent, cp)) {
          put(h("div", "note", `"${field}" has a \`type:\` and no written width: add a bin, or write the port's width — quick-uvm 1.13.0 takes the type's size, and writes automatic bins only for a single bit`));
        }
      }
      link("back to routing only", () => send("downgrade"));
    }
  );
  if (!model) {
    return;
  }

  const crosses = model.crosses ?? [];
  node(
    {
      id: "cov.crosses",
      name: "Crosses",
      count: crosses.length,
      text: crosses.map((c) => crossFields(c).join(" × ")).join(", "),
      open: true,
      add: {
        label: "Add cross…",
        run: () => send("pickCross"),
        why: cps.length < 2 ? "a cross needs two coverpoints" : null,
      },
    },
    () => {
      for (const cross of crosses) {
        const name = crossName(cross);
        const over = crossFields(cross).join(" × ");
        const plain = name === crossFields(cross).join("_x_");
        node({
          id: `cross:${agentName}.${name}`,
          name: plain ? over : name,
          text: plain ? "" : over,
          del: { label: `Remove cross ${name}`, run: () => send("removeCross", { value: name }) },
        });
      }
    }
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
  const tests = (cfg.tests ?? []).filter((t) => t?.name);
  const noTest = vipForbids(cfg, "tests");
  node(
    {
      id: "bench.tests",
      name: "Tests",
      count: tests.length,
      text: tests.length ? tests.map((t) => t.name).join(", ") : "the default test1",
      open: true,
      add: { label: "Add test…", run: () => ctx.postAction("addTest", {}), why: noTest },
    },
    () => tbTestsEditor(cfg)
  );

  const clocks = Array.isArray(cfg.clock) ? cfg.clock : null;
  // (a list that is already there takes one more domain: nothing new is introduced)
  const noClocks = clocks ? null : compositionForbids(cfg, "clock-list");
  node(
    {
      id: "bench.clocks",
      name: "Clocks",
      count: clocks?.length ?? 1,
      text: (clocks as { name?: string }[] | null)?.map((c) => c?.name).join(", ") ?? (cfg.dut?.clock || "clk"),
      add: { label: "Add clock domain…", run: () => ctx.postAction("editClock", { op: "add" }), why: noClocks },
    },
    () => {
      tbClockDomains(cfg);
      compositionNote("Clock domains", noClocks);
    }
  );

  const resets = Array.isArray(cfg.reset) ? cfg.reset : null;
  const noReset = !cfg.dut || (cfg.dut.reset === "" && !resets) || Boolean(cfg.dut.combinational && !resets);
  const noResets = resets ? null : compositionForbids(cfg, "reset-list");
  node(
    {
      id: "bench.resets",
      name: "Resets",
      count: resets?.length ?? (noReset ? 0 : 1),
      text: (resets as { name?: string }[] | null)?.map((r) => r?.name).join(", ") ?? (noReset ? "none" : (cfg.dut?.reset ?? "rst_n")),
      add: noReset
        ? undefined
        : { label: "Add reset domain…", run: () => ctx.postAction("editReset", { op: "add" }), why: noResets },
    },
    () => {
      tbResetDomains(cfg);
      if (!noReset) {
        compositionNote("Reset domains", noResets);
      }
    }
  );

  tbRegisterModel(cfg);
  tbRegress(cfg);
  node(
    { id: "bench.identity", name: "Identity", text: `${cfg.layout ?? "flat"} · ${cfg.kind ?? "bench"}` },
    () => tbBenchIdentity(cfg)
  );
}

/** The `register_model:` block (docs/07 P2a). */
function tbRegisterModel(cfg: QuvmConfig): void {
  const rm = cfg.register_model;
  const why = rm ? null : compositionForbids(cfg, "register-model");
  node(
    {
      id: "bench.ral",
      name: "Register model",
      text: rm ? `${rm.package ?? "?"}::${rm.block ?? "?"}` : (why ?? "none"),
      add: rm
        ? undefined
        : { label: "Add register model…", run: () => ctx.postAction("addRegisterModel", {}), why },
      del: rm
        ? { label: "Remove register model", run: () => ctx.postAction("removeRegisterModel", {}) }
        : undefined,
    },
    rm ? body : why ? () => compositionNote("Register model", why) : undefined
  );
  function body(): void {
    if (!rm) {
      return;
    }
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
      put(tbPropRow(label, inp));
    };
    textRow("RAL package", "package", rm.package ?? "", "required");
    textRow("Reg block", "block", rm.block ?? "", "required");
    // the agents that can carry the accesses, and the one the file names whatever it is
    const initiators = busAgentCandidates(cfg);
    const bus = rm.bus_agent ?? "";
    put(
      tbPropRow(
        "Bus agent",
        tbSelect(
          (initiators.includes(bus) ? initiators : [bus, ...initiators]).map((a) => [a, a || "— choose —"] as const),
          bus,
          (v) => send("bus_agent", v)
        )
      )
    );
    const carries = busAgentProblem(cfg);
    if (carries) {
      put(h("div", "note", `bus agent “${carries.agent}”: ${BUS_AGENT_WHY[carries.why]}`));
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
    put(tbPropRow("CSR tests", box));

    for (const [label, field, cur] of [
      ["Reg coverage", "coverage", rm.coverage === true],
    ] as const) {
      put(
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
    put(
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
      put(
        h("div", "note", "a backdoor reg test needs a backdoor_root (the HDL path to the DUT)")
      );
    }
    const map = rm as unknown as Record<string, unknown>;
    const rows = { basic: [], advanced: ["adapter", "map", "use_predictor", "reg_test"] };
    fields("bench.ral", rows, fieldGroups(rows, map, REGISTER_MODEL_SPEC), (info) => {
      const yesNo = info.id === "use_predictor" || info.id === "reg_test";
      const label = { adapter: "Adapter", map: "Map", use_predictor: "Use predictor", reg_test: "Reg test" }[info.id];
      let control: HTMLElement;
      if (yesNo) {
        control = tbSelect(
          [
            ["true", "Yes"],
            ["false", "No"],
          ],
          map[info.id] === false ? "false" : "true",
          (v) => send(info.id, v)
        );
      } else {
        const inp = h("input", "prop");
        inp.value = String(map[info.id] ?? "");
        inp.addEventListener("change", () => send(info.id, inp.value));
        control = inp;
      }
      put(tbPropRow(label ?? info.id, control, info, () => send(info.id, yesNo ? "true" : "")));
    });
  }
}

/** The `regress:` block (docs/07 P2a). */
function tbRegress(cfg: QuvmConfig): void {
  const rg = cfg.regress;
  const seeded = (cfg.tests ?? []).filter((t) => t.seeds !== undefined).length;
  const why = rg ? null : compositionForbids(cfg, "regress");
  node(
    {
      id: "bench.regress",
      name: "Regression",
      text: rg ? `${rg.simulator ?? "xcelium"} · ${rg.seeds ?? 1} seed${(rg.seeds ?? 1) === 1 ? "" : "s"}` : (why ?? "none"),
      add: rg
        ? undefined
        : { label: "Add regression", run: () => ctx.postAction("toggleRegress", { value: "true" }), why },
      del: rg
        ? {
            label: seeded ? `Remove regression (${seeded} test seed count(s) go too)` : "Remove regression",
            run: () => ctx.postAction("toggleRegress", { value: "false" }),
          }
        : undefined,
    },
    rg ? body : why ? () => compositionNote("Regression", why) : undefined
  );
  function body(): void {
    if (!rg) {
      return;
    }
    const send = (field: string, value: string): void =>
      ctx.postAction("editRegress", { field, value });
    // quick-uvm's Makefile runs one simulator; another one, written by hand, is shown
    const sim = rg.simulator ?? "xcelium";
    put(
      tbPropRow(
        "Simulator",
        tbSelect([...new Set([sim, "xcelium"])].map((s) => [s, s] as const), sim, (v) => send("simulator", v))
      )
    );
    if (sim !== "xcelium") {
      put(h("div", "note", `quick-uvm refuses “${sim}”: the regression runs with xcelium only`));
    }

    const flIn = h("input", "prop");
    flIn.value = rg.filelist ?? "";
    flIn.placeholder = "../sim/xrun.f";
    flIn.addEventListener("change", () => send("filelist", flIn.value));
    put(tbPropRow("Filelist", flIn));

    const sdIn = h("input", "prop");
    sdIn.type = "number";
    sdIn.min = "1";
    sdIn.value = String(rg.seeds ?? 1);
    sdIn.addEventListener("change", () => send("seeds", sdIn.value));
    put(tbPropRow("Seeds", sdIn));

    put(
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
    put(h("div", "dim", "no reset port on the DUT"));
    if (cfg.dut && single?.active_low === false) {
      // written by hand, or left over: quick-uvm 1.9.0 refuses the polarity of a
      // reset that is not there, and this is the way to take it away
      put(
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
    put(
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
    const send = (field: string, value: string): void =>
      ctx.postAction("editReset", { op: "set", name, field, value });
    const users = (cfg.agents ?? []).filter((a) => a.reset === name).map((a) => a.name);
    const used =
      cfg.dut?.reset === name
        ? "bound to dut.reset"
        : users.length
          ? `in use by ${users.join(", ")}`
          : domains.length === 1
            ? "the only domain"
            : null;
    node(
      {
        id: `reset:${name}`,
        name,
        text: `active ${d.active_low === false ? "high" : "low"}`,
        open: domains.length === 1,
        del: isList
          ? { label: `Remove ${name}`, run: () => ctx.postAction("editReset", { op: "remove", name }), why: used }
          : undefined,
      },
      () => domain(d, name, send, used)
    );
  }
  if (isList && domains.length === 1) {
    link("back to a single reset", () => ctx.postAction("editReset", { op: "collapse" }));
  }

  function domain(
    d: { active_low?: boolean; clock?: string },
    name: string,
    send: (field: string, value: string) => void,
    used: string | null
  ): void {
    put(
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
      put(tbPropRow("Name", nameIn));
      if (clocks.length) {
        // the gate must name a DECLARED clock domain, so only those are offered
        put(
          tbPropRow(
            "Clock gate",
            tbSelect(
              [["", "— none —"], ...clocks.map((c) => [c, c] as const)],
              d.clock ?? "",
              (v) => send("clock", v),
              (v) => (v && v !== d.clock ? resetOnDutClock(cfg, v) : null)
            )
          )
        );
      }
      if (used) {
        put(h("div", "note", `cannot be removed: ${used}`));
      }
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
      put(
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
        put(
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
}

/** the DUT port of the single clock: a choice of the DUT's free 1-bit pins, or a
 *  name to type where the design is not loaded (the file's own diagram) */
function clockPortControl(cfg: QuvmConfig, cur: string, dir: "in" | "out"): HTMLElement {
  const send = (value: string): void => ctx.postAction("editClock", { op: "port", value });
  const ports = ctx.state.model?.modules[cfg.dut?.name ?? ""]?.ports;
  if (!ports) {
    const inp = h("input", "prop");
    inp.value = cur;
    inp.title = "the port of the DUT the clock is connected to (dut.clock)";
    inp.addEventListener("change", () => sendName(inp, cur, (_f, v) => send(v)));
    return inp;
  }
  const taken = new Set(
    (cfg.agents ?? []).flatMap((a) =>
      (["inputs", "outputs", "inouts"] as const).flatMap((side) => (a.ports?.[side] ?? []).map((p) => p.name))
    )
  );
  const free = ports
    .filter((p) => p.dir === dir && p.width === 1 && !taken.has(p.name) && !isResetPort(p) && p.name !== cfg.dut?.reset)
    .map((p) => [p.name, p.name] as const);
  const known = ports.some((p) => p.name === cur);
  const sel = tbSelect(
    free.some(([n]) => n === cur) ? free : [[cur, known ? cur : `${cur} (not a port of the DUT)`], ...free],
    cur,
    send
  );
  sel.title = "the port of the DUT the clock is connected to (dut.clock)";
  return sel;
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
            name: dutClockPorts(cfg)[0] ?? (cfg.dut?.clock || "clk"),
            period: (clock as { period?: number })?.period,
            unit: (clock as { unit?: string })?.unit,
            source: (clock as { source?: string })?.source,
          },
        ];

  for (const d of domains) {
    const name = d.name || "clk";
    const send = (field: string, value: string): void =>
      // a single mapping is addressed by any name; a list domain by its own
      ctx.postAction("editClock", { op: "set", name, field, value });

    // (a domain in use cannot be removed: the agent's own properties reassign it)
    const users = clockDomainUsers(cfg, name);
    const used = users.length ? `in use by ${users.join(", ")}` : domains.length === 1 ? "the only domain" : null;
    node(
      {
        id: `clock:${name}`,
        name,
        text: `${d.period ?? 10} ${d.unit ?? "ns"}${d.source === "dut" ? " · from the DUT" : ""}`,
        open: domains.length === 1,
        del: isList
          ? { label: `Remove ${name}`, run: () => ctx.postAction("editClock", { op: "remove", name }), why: used }
          : undefined,
      },
      () => domain(d, name, send, used)
    );
  }
  if (isList && domains.length === 1) {
    link("back to a single clock", () => ctx.postAction("editClock", { op: "collapse" }));
  }

  function domain(
    d: { period?: number; unit?: string; source?: string },
    name: string,
    send: (field: string, value: string) => void,
    used: string | null
  ): void {
    // a single clock has no name to change: what it is called is the DUT port it is
    // connected to, so the row offers the DUT's ports (under a list: "Name")
    if (!isList && dutClockPorts(cfg).length) {
      put(tbPropRow("DUT port", clockPortControl(cfg, name, d.source === "dut" ? "out" : "in")));
    }
    const perIn = h("input", "prop");
    perIn.type = "number";
    perIn.min = "1";
    perIn.value = d.period != null ? String(d.period) : "";
    perIn.placeholder = "10";
    perIn.addEventListener("change", () => {
      const typed = perIn.value;
      perIn.value = d.period != null ? String(d.period) : ""; // the host may refuse it
      if (!perIn.validity.badInput) {
        send("period", typed);
      }
    });
    put(tbPropRow("Period", perIn));

    const unit = tbSelect(
      ["fs", "ps", "ns", "us", "ms", "s"].map((u) => [u, u] as const),
      d.unit ?? "ns",
      (v) => {
        unit.value = d.unit ?? "ns"; // as above
        send("unit", v);
      }
    );
    put(tbPropRow("Unit", unit));
    const fromDut = dutClockProblem(cfg, name);
    put(
      tbPropRow(
        "Source",
        tbSelect(
          [
            ["tb", "TB drives it"],
            ["dut", "DUT outputs it"],
          ],
          d.source ?? "tb",
          (v) => send("source", v),
          (v) => (v === "dut" && fromDut ? dutClockWhy(fromDut) : null)
        )
      )
    );
    if (fromDut) {
      put(h("div", "note", `DUT outputs it: ${dutClockWhy(fromDut)}`));
    }
    if (isList) {
      const nameIn = h("input", "prop");
      nameIn.value = name;
      nameIn.addEventListener("change", () => sendName(nameIn, name, send));
      put(tbPropRow("Name", nameIn));
      if (used) {
        put(h("div", "note", `cannot be removed: ${used}`));
      }
    }
  }
}

/**
 * The `tests[]` editor (docs/07 P2). Two QuickUVM rules are surfaced rather than
 * discovered at generate time: `seeds` is only legal with a `regress:` block, and
 * removing the LAST test drops the whole key so the bench falls back to the runnable
 * default `test1` (writing `tests: []` instead is accepted and yields a bench with
 * nothing to run — verified against the generator).
 */
/** One test, selected in the tree or by its frame (D37): its own properties, and
 *  what is behind them in the generated code. */
function tbTestPanel(cfg: QuvmConfig, test: TbScene["nodes"][number]): void {
  if (test.inferred) {
    put(
      h(
        "p",
        "prop-explain",
        `The configuration declares no test, so quick-uvm generates ${test.label}. ` +
          "Add a test to choose what runs: it takes the place of this one."
      )
    );
    put(button("Add test…", true, () => ctx.postAction("addTest", {}), true));
  } else {
    tbTestsEditor(cfg, test.label);
  }
  const base = `${cfg.dut?.name ?? cfg.project?.name ?? "dut"}_base_test`;
  put(
    h(
      "div",
      "note",
      `${test.label} extends ${base}, which builds the environment; ${test.label} starts the stimulus. ` +
        `Which test runs is chosen at simulation: +UVM_TESTNAME=${test.label}`
    )
  );
}

/** the tests of the bench, or the rows of one of them (`only`) */
function tbTestsEditor(cfg: QuvmConfig, only?: string): void {
  const tests = cfg.tests ?? [];
  if (!tests.length) {
    put(h("div", "dim", "no tests declared — QuickUVM generates the default test1"));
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
    if (only !== undefined) {
      if (name === only) {
        test(t, index, name, send);
      }
      return;
    }
    const runs = t.sequence?.name ? `${t.sequence.agent ?? "?"}.${t.sequence.name}` : t.vseq;
    node(
      {
        id: `test:${name}`,
        name,
        text: [runs, t.num_items != null && `${t.num_items} items`].filter(Boolean).join(" · "),
        del: { label: `Delete ${name}`, run: () => ctx.postAction("removeTest", { name }) },
      },
      () => test(t, index, name, send)
    );
  });
  if (only === undefined) {
    compositionNote("Tests", vipForbids(cfg, "tests"));
    tbKnobs(cfg, "test");
  }

  function test(
    t: (typeof tests)[number],
    index: number,
    name: string,
    send: (field: string, value: string) => void
  ): void {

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
    put(tbPropRow("Items", itemsIn));
    if (items) {
      put(h("div", "note", items.text));
    }

    // on an idle composition a test must keep its own choice: "none" would
    // leave it nothing to start (the mutation refuses it)
    const keepVseq = t.vseq ? testChoiceRemovalBlocker(cfg, name, "vseq") : null;
    if (vseqs.length) {
      put(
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
        put(h("div", "note", `— none —: ${keepVseq}`));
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
      put(seqRow);
      if (keepSeq) {
        put(h("div", "note", `— the default sequence —: ${keepSeq}`));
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
        put(tbPropRow("Seq items", cntIn));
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
    put(tbPropRow("Seeds", seedsIn));
    tbTestKnobs(cfg, name);
  }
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
    put(tbPropRow(label, sel));
    for (const r of [...new Set(reasons)]) {
      put(h("div", "note", r));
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
    topIn.value = cfg.top_name ?? ""; // the host may refuse it: the YAML's value again
    send("top_name", typed);
  });
  put(tbPropRow("Top name", topIn));
  // a VIP has no bench layer: a value that is there keeps its field (to clear it)
  const noTop = cfg.top_name ? null : vipFieldBlocker(cfg, "top_name", "x");
  if (noTop) {
    topIn.disabled = true;
    put(h("div", "note", noTop));
  }
  const noAutoOff = autoVseqOffBlocker(cfg) ?? vipFieldBlocker(cfg, "auto_virtual_sequences", false);

  put(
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
    put(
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
    put(tbPropRow(label, inp));
  }
  put(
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
    put(h("div", "note", `${what}: ${why}`));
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
  put(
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
    put(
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
  if (agent.from_vip !== undefined) {
    return; // a VIP reference carries no ports: they are the VIP's
  }
  const listed = groups.flatMap(([kind, ps]) =>
    (Array.isArray(ps) ? ps : []).filter((p) => p?.name).map((p) => [kind, p] as const)
  );

  /** one property of one port */
  const renderPort = (p: QuvmPort, info: FieldInfo): void => {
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
    {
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
          const builtin = builtinType(p.type);
          const disputed = builtin && widthDisputed(p.type) && p.width == null;
          if (disputed) {
            wIn.placeholder = "from the type";
          }
          put(prow("Width", wIn));
          if (disputed) {
            put(
              h(
                "div",
                "note",
                `no width next to \`type: ${p.type}\`: one wire up to quick-uvm 1.12.0, the type's ${builtin.bits} bits since 1.13.0 — write the width the DUT's port has`
              )
            );
          }
          break;
        }
        case "randomize":
          put(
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
                  v !== "false" || !groups.some(([k, ps]) => k !== "out" && ps.includes(p))
                    ? null
                    : rich.constraint
                      ? "the port has a constraint, which needs a random field — remove it first"
                      : heldReset(ctx.state.config ?? {}, agent) === port
                        ? "the agent drives this active-low reset: not random, it stays 0 and the DUT never leaves reset"
                        : null
              )
            )
          );
          break;
        case "constraint": {
          // the random fields of an inout are what the bench drives, not the line
          const inout = groups.some(([k, ps]) => k === "inout" && ps.includes(p));
          const cIn = longText(
            rich.constraint ?? "",
            inout ? `e.g. ${port}_oe == 0` : "e.g. op inside {[0:2]}",
            "A constraint expression on this field. No closing semicolon is needed: the generator ends the statement, and the field drops one that adds nothing.",
            // one form in the YAML, without the closing `;` the generator adds itself
            (typed) => send("constraint", constraintBody(typed))
          );
          put(prow("Constraint", cIn));
          break;
        }
        case "enum": {
          // black box by design: QuickUVM generates the TESTBENCH's own enum
          const values = Object.entries(rich.enum ?? {});
          // the host may refuse it (a shared value name, an inout): the fields show
          // the YAML's values until the re-render brings the new ones
          const write = (next: [string, unknown][]): void =>
            send("enum", next.map(([k, v]) => `${k}=${v}`).join(", "));
          node(
            {
              id: `enum:${name}.${port}`,
              name: "Enum",
              count: values.length,
              text: values.map(([k]) => k).join(", "),
              open: true,
              add: { label: `Add enum names to ${port}…`, run: () => send("enum.add", "") },
              del: { label: `Remove the enum of ${port}`, run: () => send("enum", "") },
            },
            () =>
              values.forEach(([k, v], at) => {
                const change = (input: HTMLInputElement, was: string, to: (t: string) => [string, unknown]): void =>
                  input.addEventListener("change", () => {
                    const typed = input.value.trim();
                    const next = to(typed);
                    const bad =
                      input.validity.badInput ||
                      !typed ||
                      values.some(([o], i) => i !== at && o === next[0]);
                    input.value = was;
                    if (!bad && typed !== was) {
                      write(values.map((e, i) => (i === at ? next : e)));
                    }
                  });
                const kIn = h("input", "prop");
                kIn.value = k;
                kIn.setAttribute("aria-label", "Name");
                change(kIn, k, (t) => [t, v]);
                const vIn = h("input", "prop prop-num");
                vIn.type = "number";
                vIn.value = String(v);
                vIn.setAttribute("aria-label", `Value of ${k}`);
                change(vIn, String(v), (t) => [k, t]);
                entryRow(`#${at}`, "", [
                  kIn,
                  vIn,
                  actButton("×", "act-del", {
                    label: `Remove ${k}`,
                    run: () => write(values.filter((_, i) => i !== at)),
                  }),
                ]);
              })
          );
          break;
        }
        case "type_specifier_hint":
          put(
            h("div", "note", "declares packed_dims/struct — the type specifiers are exclusive")
          );
          break;
        case "open_drain":
          put(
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
          put(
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

  node(
    {
      id: "agent.ports",
      name: "Ports",
      count: listed.length,
      text: listed.map(([, p]) => p.name).join(", "),
      open: true,
      add: { label: "Add ports…", run: () => ctx.postAction("pickAgentPorts", { agent: name }) },
    },
    () => {
      for (const [kind, p] of listed) {
        const port = p.name as string;
        const users = portUsers(ctx.state.config ?? undefined, name, port);
        const used = users.length ? `used by ${users.join(", ")}` : null;
        node(
          {
            id: `port:${name}.${port}`,
            name: port,
            text: portSummary(kind, p),
            del: {
              label: `Delete port ${port}`,
              run: () => ctx.postAction("editAgentPort", { agent: name, port, field: "remove", value: "" }),
              why: used,
            },
          },
          () => {
            const rows = portRows(kind, p);
            fields(
              `port:${name}.${port}`,
              rows,
              fieldGroups(rows, p as unknown as Record<string, unknown>, PORT_SPEC),
              (info) => renderPort(p, info),
              { enum: () => ctx.postAction("editAgentPort", { agent: name, port, field: "enum.add", value: "" }) }
            );
            if (used) {
              put(h("div", "note", `cannot be deleted: ${used}`));
            }
          }
        );
      }
    }
  );
}

/** a field whose name was changed in its row: it is another entry after the redraw, and
 *  the user is still in it */
let renamedKnob: { from: string; to: string } | null = null;

/** the key of the control that had the focus, in the entry under its new name */
function afterRename(root: HTMLElement, held: HeldFocus | null): HeldFocus | null {
  const r = renamedKnob;
  const has = (address: string): boolean =>
    [...root.querySelectorAll<HTMLElement>(".tree-head")].some((e) => e.dataset.path === `knob:${address}`);
  if (!r || !has(r.to) || has(r.from)) {
    return held;
  }
  renamedKnob = null;
  return held && { ...held, key: held.key.replace(`:${r.from}"`, `:${r.to}"`) };
}

/** a field of text that grows with what is in it; Enter ends it. What the host may
 *  refuse shows the YAML's again as soon as it is sent */
function longText(shown: string, placeholder: string, title: string, send: (typed: string) => void): HTMLTextAreaElement {
  const at = h("textarea", "prop");
  at.rows = Math.min(6, 1 + Math.floor(shown.length / 28));
  at.value = shown;
  at.placeholder = placeholder;
  at.title = title;
  at.addEventListener("change", () => {
    const typed = at.value.replace(/\s*\n\s*/g, " ");
    at.value = shown;
    send(typed);
  });
  at.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (at.value !== at.defaultValue) {
        at.dispatchEvent(new Event("change", { bubbles: true }));
      }
    }
  });
  return at;
}

/** The value of a configuration field: a choice among its names, or a number as it is
 *  typed (64 bits are more than a number field keeps). `form` null: a field that was not
 *  read, or is refused, so nothing is known of its values. */
function knobValueControl(form: KnobForm | null, value: unknown, label: string, send: (typed: string) => void): HTMLElement {
  const shown = knobShown(form, value);
  if (form?.kind === "enum") {
    const known = form.labels.includes(shown);
    const sel = tbSelect(
      [...(known ? [] : [[shown, shown ? `${shown} (no such value)` : "—"] as const]), ...form.labels.map((l) => [l, l] as const)],
      shown,
      (v) => {
        sel.value = shown;
        send(v);
      }
    );
    sel.setAttribute("aria-label", label);
    return sel;
  }
  const at = h("input", "prop");
  at.value = shown;
  at.setAttribute("aria-label", label);
  if (form) {
    at.inputMode = "numeric";
    at.title = `${knobType(form)}: ${knobRange(form)}`;
  }
  at.addEventListener("change", () => {
    const typed = at.value.trim();
    at.value = shown;
    if (typed && typed !== shown) {
      send(typed);
    }
  });
  return at;
}

/**
 * `knobs:` — the configuration fields declared on an agent, on the environment (`env`) or
 * for all the tests (`test`). What the panel cannot judge the host refuses, and says; what
 * quick-uvm refuses of a field written by hand is under "Problems", as elsewhere.
 */
function tbKnobs(cfg: QuvmConfig, container: string, agent?: QuvmAgent): void {
  const c = knobView(cfg, ctx.state.children).containers.find(
    (k) => k.name === container && k.from === "here" && (k.kind === "agent") === Boolean(agent)
  );
  // an edit names the container: not an agent with the name of another one, nor one
  // whose name begins the addresses of the environment or of the tests
  const word = container === "env" || container === "test";
  if (!c || (agent && word)) {
    if (word && agent?.knobs?.length) {
      put(h("div", "note", `its configuration fields have no address of their own while it is called "${container}": rename the agent (F2)`));
    }
    return;
  }
  const own = c.fields;
  const whose = container === "env" ? "the environment" : container === "test" ? "the tests" : container;
  const seen = ctx.state.renames; // (of these rows: the redraw after a rename may wait)
  const why = !declaresKnobs() ? KNOBS_NEED : (agent ? null : vipForbids(cfg, "knobs")) ?? mergedWhy(cfg, { container });
  node(
    {
      id: `knobs:${container}`,
      name: "Configuration",
      count: own.length,
      text: own.map((f) => f.name).join(", ") || (why ?? ""),
      open: true,
      add: {
        label: `Add configuration field to ${whose}…`,
        run: () => ctx.postAction("editKnob", { op: "add", container }),
        why,
      },
    },
    () => {
      own.forEach((f, i) => {
        const nth = own.slice(0, i).filter((o) => o.name === f.name).length;
        const twin = own.filter((o) => o.name === f.name).length > 1;
        const send = (op: string, value = "", label = ""): void =>
          ctx.postAction("editKnob", { op, container, name: f.name, value, ...(label ? { label } : {}), seen });
        node(
          {
            id: `knob:${f.address}${nth ? `#${nth + 1}` : ""}`,
            name: f.name,
            // (the "×" is on one of two: each says what it is)
            text: twin ? `${knobSummary({ ...f, form: knobForm(f.knob) })} · the name is there twice` : knobSummary(f),
            // (two of one name: which of them, in the order of the file)
            del: {
              label: `Delete configuration field ${f.address}${nth ? ` (${nth + 1})` : ""}`,
              run: () => ctx.postAction("editKnob", { op: "remove", container, name: f.name, ...(nth ? { nth } : {}), seen }),
            },
          },
          () => {
            // (two of one name: the addresses are of neither until one is gone)
            if (!twin) {
              knobRows(cfg, f, send);
            }
            const changed = knobChangedBy(cfg, f);
            if (changed) {
              put(h("div", "note", `changed by: ${changed}`));
            }
          }
        );
      });
      compositionNote("Configuration", why);
      if (container === "test" && !why) {
        put(h("div", "note", "fields for the tests themselves, declared once for all of them; each test may give its own value"));
      }
    }
  );
}

/** the rows of one declared field */
function knobRows(cfg: QuvmConfig, f: KnobField, send: (op: string, value?: string, label?: string) => void): void {
  const container = f.address.slice(0, -f.name.length - 1);
  const nameIn = h("input", "prop");
  nameIn.value = f.name;
  nameIn.title = `its name in the configuration class; the tests' values in this file follow a change, code that uses the name does not`;
  nameIn.addEventListener("change", () => {
    const to = `${container}.${nameIn.value.trim()}`;
    sendName(nameIn, f.name, (_f, v) => {
      if (v.trim()) {
        renamedKnob = { from: f.address, to };
        openSections.add(`knob:${to}`);
        persistSections();
        send("rename", v);
      }
    });
  });
  put(tbPropRow("Name", nameIn));

  const said = (["width", "type", "enum"] as const).filter((k) => f.knob[k] !== undefined && f.knob[k] !== null);
  const kind = said.length !== 1 ? "" : said[0] === "type" ? (f.knob.type === "int" ? "int" : "") : said[0];
  const type = tbSelect(
    [
      ...(kind ? [] : [["", "— choose one —"] as const]),
      ["width", "Unsigned number"],
      ["int", "Signed number (int)"],
      ["enum", "Enumeration"],
    ],
    kind,
    (v) => {
      type.value = kind; // the host asks for what the new type needs, and may be told no
      send("type", v);
    }
  );
  put(tbPropRow("Type", type));

  if (kind === "width") {
    const wIn = hostCheckedCount(String(f.knob.width), (v) => send("width", v), false);
    wIn.max = "64";
    wIn.title = "1 to 64 bits";
    put(tbPropRow("Width", wIn));
  } else if (kind === "enum") {
    const values = f.knob.enum && typeof f.knob.enum === "object" ? Object.entries(f.knob.enum) : [];
    node(
      {
        id: `knob-values:${f.address}`,
        name: "Values",
        count: values.length,
        text: values.map(([k]) => k).join(", "),
        open: true,
        add: { label: `Add values to ${f.address}…`, run: () => send("addValues") },
      },
      () => {
        const held = new Map<string, string[]>();
        values.forEach(([label, n], i) => {
          const kIn = h("input", "prop");
          kIn.value = label;
          kIn.title = label; // (a long one is cut)
          kIn.setAttribute("aria-label", "Name");
          kIn.addEventListener("change", () =>
            sendName(kIn, label, (_f, v) => void (v.trim() && send("renameValue", v, label)))
          );
          const nIn = h("input", "prop prop-num");
          nIn.type = "number";
          nIn.min = "0";
          nIn.value = String(n);
          nIn.setAttribute("aria-label", `Number of ${label}`);
          nIn.addEventListener("change", () => {
            const typed = nIn.validity.badInput ? "" : nIn.value;
            nIn.value = String(n);
            if (typed && typed !== String(n)) {
              send("setValue", typed, label);
            }
          });
          const why = knobValueHeld(cfg, f, label);
          if (why) {
            held.set(why, [...(held.get(why) ?? []), label]);
          }
          entryRow(`#${i}`, "", [
            kIn,
            nIn,
            actButton("×", "act-del", { label: `Remove the value ${label} of ${f.address}`, run: () => send("removeValue", "", label), why }),
          ]);
        });
        for (const [why, labels] of held) {
          put(h("div", "note", `${labels.join(", ")} cannot be removed: ${why}`));
        }
      }
    );
  }
  put(tbPropRow("Default", knobValueControl(f.form ?? knobForm({ ...f.knob, default: 0 }), f.knob.default, "Default", (v) => send("default", v))));
  // (a number, a date or `on` without quotes is no text to quick-uvm: shown, and whatever
  // is typed over it, the same too, is written in quotes)
  const told = f.knob.description as unknown;
  const described = typeof told === "string" ? told : "";
  put(
    tbPropRow(
      "Description",
      longText(described, described || told === undefined || told === null ? "what it is for" : `${shown(told)}: no text to YAML without quotes; type it again`, "a comment next to the field in the generated class; empty: none", (v) => {
        if (v !== described) {
          send("description", v);
        }
      })
    )
  );
}

/** the configuration fields one test gives a value to, by address */
function tbTestKnobs(cfg: QuvmConfig, test: string): void {
  const { given, merged, free, unread } = testValues(cfg, test, ctx.state.children);
  const seen = ctx.state.renames;
  const why = !declaresKnobs()
    ? KNOBS_NEED
    : vipForbids(cfg, "knobs") ??
      mergedWhy(cfg, { test }) ??
      (free.length || unread.length
        ? null
        : given.length
          ? "every configuration field has a value here"
          : "no configuration field is declared: an agent, the Env and the tests have a Configuration list of their own");
  node(
    {
      id: `values:${test}`,
      name: "Configuration",
      count: given.length,
      text: given.map((g) => `${g.address} = ${knobShown(g.field?.form ?? null, g.value)}`).join(", "),
      open: true,
      add: {
        label: `Set a configuration field in ${test}…`,
        run: () => ctx.postAction("editTestKnob", { op: "add", test }),
        why,
      },
    },
    () => {
      for (const g of given) {
        const form = g.field?.form ?? null;
        entryRow(g.address, g.address, [
          knobValueControl(form, g.value, g.address, (value) =>
            ctx.postAction("editTestKnob", { op: "set", test, address: g.address, value, seen })
          ),
          actButton("×", "act-del", {
            label: `Give ${g.address} its default again in ${test}`,
            run: () => ctx.postAction("editTestKnob", { op: "clear", test, address: g.address, seen }),
          }),
        ]);
        (out.lastElementChild as HTMLElement).classList.add("address");
        const note = [
          form && `default ${knobShown(form, g.field?.knob.default)}`,
          g.home,
          g.unread && `the configuration of ${g.unread} was not read, so quick-uvm may still refuse it`,
        ].filter(Boolean);
        if (note.length) {
          put(h("div", "note", note.join(" · ")));
        }
      }
      if (merged.length) {
        const values = merged.map((g) => `${g.address} = ${knobShown(g.field?.form ?? null, g.value)}`).join(", ");
        put(h("div", "note", `through a YAML merge key (<<), to be changed in the file: ${values}`));
      }
      compositionNote("Configuration", why);
      if (given.length || merged.length) {
        put(h("div", "note", "Configured values: code in this test's own section, then +knob.<address>=… on the command line, may still change them."));
      }
    }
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

  node(
    {
      id: "agent.sequences",
      name: "Sequences",
      count: seqs.length,
      text: seqs.map((s) => s.name).join(", "),
      open: true,
      add: { label: "Add sequence…", run: () => send("add") },
    },
    () => {
      node({ id: `seq:${name}.`, name: `${name}_seq`, text: "the default one, always generated" });
      if (agent.active === false) {
        put(
          h("div", "note", "a passive agent builds no sequencer — nothing can run these")
        );
      }
      for (const s of seqs) {
        const seq = s.name as string;
        const kind = s.kind ?? "random";
        const set = (field: string, value: string): void =>
          send("set", { name: seq, field, value });
        node(
          {
            id: `seq:${name}.${seq}`,
            name: seq,
            text: sequenceSummary(s),
            del: { label: `Delete sequence ${seq}`, run: () => send("remove", { name: seq }) },
          },
          () => sequence(s, seq, kind, set)
        );
      }
    }
  );

  function sequence(
    s: (typeof seqs)[number],
    seq: string,
    kind: string,
    set: (field: string, value: string) => void
  ): void {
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
        put(tbPropRow("Kind", kindSel));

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
          put(tbPropRow("Field", tbSelect(options, cur, (v) => set("field", v))));
        }

        if (kind === "nested") {
          const steps = (Array.isArray(s.steps) ? s.steps : []).map(String);
          const plain = nestableSteps(agent, seq);
          const write = (next: string[]): void => set("steps", next.join(", "));
          node(
            {
              id: `steps:${name}.${seq}`,
              name: "Steps",
              count: steps.length,
              text: steps.join(", "),
              open: true,
              add: {
                label: `Add step to ${seq}…`,
                run: () => send("addStep", { name: seq }),
                why: plain.length ? null : "the agent has no plain sequence to start",
              },
            },
            () =>
              steps.forEach((step, at) => {
                const options = plain.map((p) => [p, p] as const);
                const sel = tbSelect(
                  plain.includes(step) ? options : [[step, `${step} (not a plain sequence)`] as const, ...options],
                  step,
                  (v) => write(steps.map((x, k) => (k === at ? v : x)))
                );
                entryRow(`#${at}`, String(at + 1), [
                  sel,
                  actButton("↑", "act-up", {
                    label: `Move step ${at + 1} up`,
                    run: () => write(steps.map((x, k) => (k === at - 1 ? step : k === at ? steps[at - 1] : x))),
                    why: at ? null : "it is the first",
                  }),
                  actButton("×", "act-del", {
                    label: `Remove step ${at + 1}`,
                    run: () => write(steps.filter((_, k) => k !== at)),
                    why: steps.length > 1 ? null : "a nested sequence starts at least one",
                  }),
                ]);
              })
          );
          if (s.count != null) {
            put(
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
          put(tbPropRow("Items", countIn));
        }
        if (kind === "directed" || kind === "reset" || kind === "error") {
          put(
            h("div", "note", `a skeleton — its body is yours to write, in ${seq}.svh (the "body" section)`)
          );
        }
  }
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
  const rows = agentRows(agent, ctx.state.config);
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
  for (const [id, list] of [["clock", clockDomains], ["reset", resetDomains]] as const) {
    if (list.length) {
      rows.basic.push(id);
    }
  }
  // docs/08 R16 — the PROVENANCE rule (src/inspector.ts)
  const groups = fieldGroups(rows, agent as unknown as Record<string, unknown>, AGENT_SPEC);

  const passiveWhy = agent.active === false ? null : agentRoleForbids(ctx.state.config, agent, { active: false });
  const responderWhy =
    compositionForbids(ctx.state.config, "responder") ??
    (agent.mode === "responder" ? null : agentRoleForbids(ctx.state.config, agent, { mode: "responder" }));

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
      case "active": {
        const now = agent.active === false ? "false" : "true";
        const role = tbSelect(
          ROLE_OPTIONS,
          now,
          (v) => {
            role.value = now; // the host may refuse it (the DUT's reset is its port)
            send("active", v);
          },
          (v) => (v === "false" ? passiveWhy : null)
        );
        put(prow("Role", role));
        if (passiveWhy) {
          put(h("div", "note", `Passive: ${passiveWhy}`));
        }
        break;
      }
      case "mode":
        // the discovery point for every responder knob below
        put(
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
              (v) => (v === "responder" ? responderWhy : null)
            )
          )
        );
        if (agent.mode !== "responder") {
          compositionNote("Responder", responderWhy);
        }
        break;
      case "seq_item_style":
        put(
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
        put(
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
        put(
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
          put(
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
        put(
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
        put(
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
          put(
            h("div", "note", "required: the sampled ID field keying the per-ID queues")
          );
        }
        break;
      case "reorder_policy":
        put(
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
        put(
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
        put(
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
          put(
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
          compositionForbids(ctx.state.config, "replicated") ??
          replicasForbids(ctx.state.config, agent.name);
        if (noReplicas) {
          repIn.disabled = (agent.replicas ?? 1) <= 1;
          repIn.title = noReplicas;
        }
        put(prow("Replicas", repIn));
        // (under a count already there too: why quick-uvm refuses THIS bench)
        compositionNote("Replicas", noReplicas);
        break;
      }
      case "block": {
        // a composition's own agent: the clock and reset of the top, or a block's
        const on = blockChoices(ctx.state.config, agent, ctx.state.children);
        const sel = tbSelect(
          on.options,
          on.value,
          (v) => {
            sel.value = on.value; // the host may refuse it (a VIP's reset is in its manifest)
            send("block", v);
          },
          (v) => on.blocked[v] ?? null
        );
        put(prow("Runs on", sel));
        for (const n of on.notes) {
          put(h("div", "note", n));
        }
        break;
      }
      case "clock":
      case "reset": {
        // a per-agent domain: a selector when the bench declares domain lists, else
        // the declared value read-only (a single-domain bench has nothing to pick)
        const list = id === "clock" ? clockDomains : resetDomains;
        const curVal = (id === "clock" ? agent.clock : agent.reset) ?? "";
        put(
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

  fields(`agent:${name}`, rows, groups, (info) => row(info.id, info));

  tbAgentPorts(agent);
  tbAgentSequences(agent);
  if (ctx.state.config) {
    tbKnobs(ctx.state.config, name, agent);
  }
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
  put(h("div", "prop-group", "Inferred component"));
  put(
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
  put(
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
  // the strobes that can close a window (and the one the file names)
  const strobes = windowPorts(ctx.state.config, sb.source) ?? [];
  const boundary = sb.window?.boundary;
  const sampled = boundary && !strobes.includes(boundary) ? [boundary, ...strobes] : strobes;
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
        put(prow("Source", srcSel));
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
        monSel.addEventListener("change", () => {
          const picked = monSel.value;
          monSel.value = sb.monitor ?? ""; // refused where it has no port of the match key
          send("monitor", picked);
        });
        put(prow("Monitor", monSel));
        break;
      }
      case "match":
        put(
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
        // the monitor's ports, where this file has them (a composed block's, a VIP's: typed)
        const ports = matchKeyPorts(ctx.state.config, sb.monitor);
        if (ports) {
          const key = sb.match_key ?? "";
          const options = [...new Set([key, ...ports])].map((p) => [p, p || "— choose —"] as const);
          put(prow("Match key", tbSelect(options, key, (v) => send("match_key", v))));
          break;
        }
        const keyIn = h("input", "prop");
        keyIn.value = sb.match_key ?? "";
        keyIn.placeholder = "key field";
        keyIn.addEventListener("change", () => send("match_key", keyIn.value));
        put(prow("Match key", keyIn));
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
        put(prow("Max latency", latIn));
        if (single && !noOption) {
          put(h("div", "note", single));
        }
        break;
      }
      case "window.boundary":
        // the boundary is a SAMPLED port of the source agent: the DUT strobe that
        // closes a window (single-stream only — a two-stream sb is strictly 1:1)
        put(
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
        put(prow("Samples", lenIn));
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
        put(prow("Predictor", langSel));
        if (whyNotC) {
          put(h("div", "note", `C is not available here: ${whyNotC}`));
        }
        break;
      }
      default:
        break;
    }
  };

  if (noSingle) {
    put(
      h(
        "div",
        "note",
        "On a composition (a bench with subenvs) a scoreboard compares two streams, in order, and predicts in SystemVerilog — the other choices are not offered."
      )
    );
  }
  fields(`sb:${name}`, rows, groups, (info) => row(info.id, info));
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
  if (!groups.length) {
    put(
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
    put(r);
  };
  for (const g of groups) {
    const noun = g.kind === "agent" ? "agents" : "scoreboards";
    put(h("h3", "", `${g.names.length} ${noun}`));
    if (g.names.length !== nodes.length) {
      // part of the selection is not in this group (another kind, a ghost, a
      // VIP reference): say WHICH components the edit reaches
      put(h("div", "dim", g.names.join(", ")));
    }
    const send = (field: string, value: string): void =>
      ctx.postAction(g.kind === "agent" ? "editAgents" : "editScoreboards", {
        names: g.names,
        field,
        value,
      });
    if (!g.fields.length) {
      put(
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

/** The panel's header: WHOSE properties these are. It stays in view while the rest
 *  scrolls — the trees that show the selection may be folded or out of sight. */
function renderSubject(s: Subject): void {
  const head = h("div", "subject");
  head.append(h("div", "subject-name", s.name), h("div", "subject-kind", s.kind));
  for (const line of [s.detail, s.where]) {
    if (line) {
      head.append(h("div", "subject-more", line));
    }
  }
  head.title = [`${s.kind} ${s.name}`, s.detail, s.where].filter(Boolean).join("\n");
  put(head);
}

/** The configuration, the DUT, the agents and the port coverage: about the bench or
 *  the module on screen (and the pins that map to them), not about one component. */
/** What the Env builds: the blocks its level draws, the inferred ones included. Each
 *  has its own properties; the bench's (tests, clocks, resets) are the testbench's. */
function tbEnvParts(config: QuvmConfig): void {
  const parts = buildTbScene(config, "env", null, ctx.state.resolved)?.nodes ?? [];
  node({ id: "env-parts", name: "Components", count: parts.length, open: true }, () => {
    for (const n of parts) {
      node({
        id: `env-part:${n.id}`,
        name: n.label,
        text: `${n.stereotype?.replace(/[«»]/g, "") ?? ""}${n.inferred ? ", inferred" : ""}`,
      });
    }
  });
}

function renderBenchContext(): void {
  const inst = ctx.state.viewId ? ctx.findInstance(ctx.state.viewId) : undefined;
  const ov = ctx.state.overlay;
  const matches = Boolean(ov && inst && ov.dut === inst.module);

  // in the verification view the header names the file already
  if (ctx.state.mode !== "tb" || !ctx.state.config) {
    put(
      h("h3", "", "QuickUVM configuration"),
      h("div", "cfgpath",
        ov?.configPath ?? 'no configuration yet — "Set as DUT" creates one')
    );
  }

  if (ov?.dut) {
    put(h("h3", "", "DUT"), h("div", "", ov.dut));
    if (inst && ov.dut !== inst.module) {
      put(
        h("div", "note",
          `current view shows "${inst.module}" — the overlay only applies ` +
            "to the DUT's views")
      );
    }
  }

  if (ov && ov.agents.length) {
    put(h("h3", "", `Agents (${ov.agents.length})`));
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
    put(ul);
  }

  if (matches && ov) {
    put(
      h("h3", "", "Coverage"),
      h("div", "", `${ov.coverage.mapped}/${ov.coverage.total} ports mapped`)
    );
    if (ov.coverage.unmapped.length) {
      put(h("div", "dim", "unmapped:"));
      const ul = h("ul", "unmapped");
      for (const n of ov.coverage.unmapped) {
        const li = h("li", "", n);
        li.addEventListener("click", () => ctx.onSelectPins([n]));
        ul.append(li);
      }
      put(ul);
    }
    if (ov.orphans.length) {
      put(
        h("h3", "", "Orphans in YAML"),
        h("div", "note", ov.orphans.join(", "))
      );
    }
  }
}

/** The side inspector: configuration, DUT, agents, coverage, the selection's own
 *  editors. What can be DONE with it is the Actions view's (`actionlist.ts`).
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
  const held = keep ? holdFocus(ctx.root) : null;
  lastPanelIdentity = key;
  if (!keep) {
    asked.clear();
    added = null;
    toShow = null;
  }
  const root = ctx.root;
  out = root;
  path = [];
  listName = "";
  queueMicrotask(() => {
    root.scrollTop = scrollTop; // the browser clamps if the content got shorter
    restoreFocus(root, afterRename(root, held));
    showAdded(root);
    if (focusNext !== null) {
      // the property just asked for with "+ add property…"
      const at = [...root.querySelectorAll<HTMLElement>("[data-field]")].find((e) => e.dataset.field === focusNext);
      focusNext = null;
      at?.querySelector<HTMLElement>("input, select, textarea")?.focus();
    }
  });
  clearPanel(root);
  const subject = subjectOf(ctx);
  renderSubject(subject);
  if (subject.whole || /^(Pins?|Interface pin)$/.test(subject.kind)) {
    renderBenchContext();
  }

  if (ctx.state.mode === "tb") {
    // docs/08 R9 — two or more components selected: the multi-selection editor
    // (the properties they share), not the first component's own editor
    const selNodes = tbTargets(ctx).nodes;
    const multi = selNodes.length >= 2;
    const selNode = multi ? undefined : selNodes[0];
    if (multi) {
      tbMultiEditor(selNodes, multiGroups(ctx.state.config, selNodes));
    }
    if (selNode) {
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
      if (selNode.kind === "tbtest" && ctx.state.config) {
        tbTestPanel(ctx.state.config, selNode);
      } else if (selNode.inferred) {
        tbGhostExplainer(selNode);
      } else if (selNode.kind === "tbsb") {
        // a cross-block one (`xsb:`) is edited like the others
        const sb = scoreboardOfNode(ctx.state.config, selNode.id);
        const twins = (ctx.state.config?.analysis?.scoreboards ?? []).filter(
          (s) => s?.name === sb?.name
        );
        if (sb?.name && twins.length === 1) {
          tbScoreboardEditor(sb);
        } else if (sb?.name) {
          // the fields are set by name, and would change the first of that name
          put(h("div", "note", "Another scoreboard has this name: rename one of them first (F2)."));
        }
      } else if (selNode.kind === "tbenv" && ctx.state.config) {
        tbEnvParts(ctx.state.config);
        tbKnobs(ctx.state.config, "env");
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
      // docs/08 R3 — the problems of the selected component and their repairs: the
      // SAME findings as the diagram badge and the tree row (one source,
      // checkConfig); a Fix button sends the host action a palette button would
      const st = statusIdsTb(
        ctx.state.statusDecos ?? [],
        // `selNode` too: the Env or agent whose inside is shown has no box on this level
        new Set([...(ctx.tbScene?.nodes ?? []).map((n) => n.id), selNode.id])
      ).get(selNode.id);
      if (st) {
        put(h("h3", "", "Problems"));
        for (const msg of st.messages) {
          put(h("div", `problem sev-${st.severity}`, msg));
        }
        for (const f of st.fixes) {
          put(
            button(`Fix: ${f.label}`, true, () => ctx.postAction(f.action, f.args), true)
          );
        }
      }
      // vsqr / probes aggregate ALL their entries: deletion is per-entry (the Delete
      // key on them has no single target, so the buttons remain the only way here)
      if (selNode.kind === "tbvsqr") {
        const vseqs = (ctx.state.config?.virtual_sequences ?? []).filter((v) => v?.name);
        node(
          {
            id: "vseqs",
            name: "Virtual sequences",
            count: vseqs.length,
            open: true,
            add: {
              label: "Add virtual sequence…",
              run: () => ctx.postAction("addVirtualSequence", {}),
              why: vseqForbids(ctx.state.config),
            },
          },
          () => {
            for (const v of vseqs) {
              const vn = v.name as string;
              const body = (Array.isArray(v.body) ? v.body : []) as { agent?: string; sequence?: string }[];
              node({
                id: `vseq:${vn}`,
                name: vn,
                text: body.map((b) => [b?.agent, b?.sequence].filter(Boolean).join(".")).join(", "),
                del: { label: `Delete ${vn}`, run: () => del("vseq", vn) },
              });
            }
          }
        );
      } else if (selNode.kind === "tbprobe") {
        const probes = (ctx.state.config?.probes ?? []).filter((p) => p?.name);
        node({ id: "probes", name: "Probes", count: probes.length, open: true }, () => {
          for (const p of probes) {
            const pn = p.name as string;
            node({
              id: `probe:${pn}`,
              name: pn,
              text: (p as { path?: string }).path,
              del: { label: `Delete ${pn}`, run: () => del("probe", pn) },
            });
          }
          put(h("div", "note", "a probe is made from a net: select it in the design's schematic"));
        });
      }
    }
    }
    // The bench-level sections belong to the BENCH, not to a component, so they show
    // only in bench scope — no component selected (nor the inside of one shown), which is exactly what selecting the
    // verification tree's root node produces (its selectId is null). Previously they
    // rendered under every selection, which is what made the inspector a wall.
    if (ctx.state.config && isBenchScope(multi ? "multi" : selNode?.kind)) {
      tbBenchSettings(ctx.state.config);
    }
    return;
  }

  if (ctx.state.mode === "schematic" && ctx.state.model && ctx.state.viewId) {
    // through its wire or label, or through the one pin / flag selected on it
    const selNet = selectedNet(ctx);
    if (selNet) {
      const { render, override, routed } = netDrawing(ctx, selNet);
      if (subject.kind !== "Net") {
        put(h("h3", "", `Net ${selNet.name}`)); // the net of the one pin
      }
      put(
        h("div", "dim", `connects ${selNet.fanout} pins — shown as ${render}` + (override ? " (override)" : ""))
      );
      if (routed) {
        // docs/04 level 3 (D27)
        put(h("div", "dim", `hand-routed (${routed} ${routed === 1 ? "edge" : "edges"})`));
      }
    }
  }

  if (ctx.state.mode === "schematic" && ctx.scene) {
    const picked = ctx.scene.nodes.filter((n) => ctx.state.selection.has(n.id));
    if (picked.length === 1 && picked[0].kind === "fold") {
      put(h("div", "dim", `${picked[0].foldCount} folded instances`));
    }
  }
}
