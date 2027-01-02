// The side bar's two webview sections, from one bundle: the page has either `#actions`
// (what can be done now with the selection, `actions-view.ts`) or `#inspector`
// ("Properties"), and both mirror the same state.
//
// "Properties" is the ONE inspector. It used to be the config-editing
// half of a pair, with the diagram's `<aside>` keeping the drawing tools; the split
// cost a whole column of horizontal space and had already drifted (the aside grew
// Set as DUT / Agent from selection / Wire connections — config edits, not canvas
// tools — and duplicated Generate testbench). The aside is gone; everything renders
// here.
//
// The drawing gestures still need a canvas, so they are RELAYED: this view posts
// them, the host forwards them to the panel, and the panel applies them exactly as
// if they had come from its own inspector. If no panel is open they are dropped —
// nothing in this view depends on their effect.
//
// It is a SEPARATE bundle from the diagram: no SVG, no layout, no ELK. That is the
// whole reason the inspector was extracted first — the sidebar view is always open,
// so it must not carry the diagram's weight. The two SCENE builders it does pull in
// (tbscene, scene) are the same pure ones the diagram uses, so the two surfaces
// cannot disagree about what exists.

import { buildSchematicScene, hasSchematic, netOfPin as sceneNetOfPin } from "./scene";
import { buildTbScene } from "./tbscene";
import type { ActionInput, Move } from "./actionlist";
import { renderActions } from "./actions-view";
import { renderInspector } from "./inspector-view";
import { busyPointer, fieldKeys } from "./panelfocus";
import { pinIdentities } from "../inspector";
import { setGeneratorVersion } from "../quickuvm";
import type {
  ActionKind,
  HostMessage,
  SidecarData,
  WebviewMessage,
} from "../protocol";
import type { State } from "./state";

declare function acquireVsCodeApi(): {
  postMessage(message: WebviewMessage): void;
  getState():
    | { viewId?: string; mode?: string; openSections?: string[] }
    | undefined;
  setState(state: Record<string, unknown>): void;
};

const vscode = acquireVsCodeApi();
const actionsRoot = document.getElementById("actions");
const inspectorRoot = document.getElementById("inspector");

const state: State = {
  model: undefined,
  viewId: undefined,
  // the diagram owns the mode; until a view/show arrives there is no RTL view to
  // inspect, and "tb" is the only thing renderable from the config alone
  mode: "tb",
  selection: new Set<string>(),
  overlay: null,
  config: null,
  configPath: null,
  childAgents: {},
  resolved: null,
  statusDecos: [],
  results: null,
  proposals: null,
  tbFocus: "",
  tx: 0,
  ty: 0,
  k: 1,
};

/** the layout sidecar — needed for the per-net render overrides and the fold state,
 *  so the scene built here is the one the diagram is actually showing */
let sidecar: SidecarData = { schema_version: 1, views: {}, orphans: [] };

/** the explicitly expanded folds per view, mirrored from the sidecar exactly as the
 *  diagram does it: a fold changes node/pin IDs, so a disagreement here would make
 *  the relayed selection resolve to nothing */
function expandedFor(viewId: string): Set<string> {
  const out = new Set<string>();
  for (const [nodeId, n] of Object.entries(sidecar.views[viewId]?.nodes ?? {})) {
    if (n.collapsed === false) {
      out.add(nodeId);
    }
  }
  return out;
}

function post(message: WebviewMessage): void {
  vscode.postMessage(message);
}

function postAction(action: ActionKind, args: Record<string, unknown>): void {
  post({ v: 1, type: "action/request", action, args });
}

/** a redraw waits for the end of a press (`panelfocus.ts`); one is enough for all
 *  the messages that arrived meanwhile, since it draws the state */
const busy = busyPointer();
if (inspectorRoot) {
  fieldKeys(inspectorRoot);
}
let waiting = false;

function render(): void {
  if (waiting) {
    return;
  }
  if (busy()) {
    waiting = true;
    const again = (): void => {
      if (busy()) {
        setTimeout(again, 50);
      } else {
        waiting = false;
        render();
      }
    };
    setTimeout(again, 50);
    return;
  }
  // Both scenes come from the same pure builders the diagram uses, so the two
  // surfaces cannot disagree about what exists.
  // a config whose shape the scene builder cannot read (a bare `-` is a null
  // list entry) must not take the whole panel down with it: no TB scene, the
  // diagram's banner says why (docs/08 R8)
  let tbScene: ReturnType<typeof buildTbScene> | undefined;
  try {
    tbScene = state.config
      ? (buildTbScene(state.config, state.tbFocus, state.configPath, state.resolved) ?? undefined)
      : undefined;
  } catch {
    tbScene = undefined;
  }
  const viewId = state.viewId;
  // A LEAF module has no `views` entry, so "Open Schematic View" on one leaves the host
  // reporting mode "schematic" with no schematic scene to build here. The diagram draws
  // the leaf from the INSIDE then (its ports as boundary flags, "ports only"); this view
  // has no canvas and only needs the selectable pins, which for a leaf are the module's
  // own ports either way — the flags' ids are the same `<port>.x` the symbol's pins have.
  // So the mode is read as `symbol` HERE, for the pin list: without it `scene` would be
  // null AND `pins` empty, nothing would resolve the selection and every pin-driven
  // action ("Agent from selection", "Ignore selection") would sit disabled on a
  // perfectly good selection.
  if (
    state.mode === "schematic" &&
    !(state.model && viewId && hasSchematic(state.model, viewId))
  ) {
    state.mode = "symbol";
  }
  const netsOv = viewId ? (sidecar.views[viewId]?.nets ?? {}) : {};
  const scene =
    state.mode === "schematic" && state.model && viewId
      ? buildSchematicScene(
          state.model,
          viewId,
          expandedFor(viewId),
          new Map(Object.entries(netsOv).map(([n, o]) => [n, o.render as "wire" | "label"]))
        )
      : null;
  // in the symbol view the selectable pins are the module's own ports; in the
  // schematic they are the boundary flags, which the inspector reads off the scene
  const def =
    state.mode === "symbol" && state.model && viewId
      ? state.model.modules[
          state.model.instances.find((i) => i.path === viewId)?.module ?? ""
        ]
      : undefined;

  const pins = def ? pinIdentities(def) : [];
  const netOfPin = (id: string): string | null => (scene ? sceneNetOfPin(scene, id) : null);
  // the collapse state is read from this view's copy of the sidecar under the
  // panel's level key (docs/08 R18)
  const level = `tb:${state.configPath ?? ""}|${state.tbFocus}`;
  const input: ActionInput = {
    state, tbScene, scene, pins, netOfPin, sidecar,
    isCollapsed: (id) => sidecar.views[level]?.nodes?.[id]?.collapsed === true,
  };
  if (actionsRoot) {
    renderActions({
      root: actionsRoot,
      ...input,
      postAction: (action, args) => {
        drewLast = false;
        postAction(action, args);
      },
      move: (m) => {
        drewLast = DRAWS.has(m.do);
        relayMove(m);
      },
      vscode,
    });
  }
  if (inspectorRoot) {
    renderProperties(inspectorRoot, tbScene, scene, pins, netOfPin);
  }
}

/** the moves that are steps of the diagram's layout history */
const DRAWS = new Set<Move["do"]>(["flip", "collapse", "fold", "netRender", "resetRoute"]);
/** was the last button pressed in Actions one of them? The press leaves the keyboard
 *  in the side bar, where the diagram does not hear Ctrl+Z: it is relayed. After an
 *  action on the configuration it is not — it would undo an older, unrelated gesture */
let drewLast = false;

window.addEventListener("keydown", (e) => {
  const key = e.key.toLowerCase();
  if (drewLast && (e.ctrlKey || e.metaKey) && !e.altKey && (key === "z" || key === "y")) {
    e.preventDefault();
    post({ v: 1, type: "relay/undo", redo: key === "y" || e.shiftKey });
  }
});

/** The drawing gestures need a canvas this view does not have, so they are relayed:
 *  the host forwards each to the panel, which applies it as if it were its own. With
 *  no panel open they are dropped — nothing here depends on their effect. */
function relayMove(m: Move): void {
  switch (m.do) {
    case "focus":
      if (m.drill.startsWith("config:")) {
        // a composed block: its own file, as a double click on its box opens it
        return postAction("openSubenvConfig", { config: m.drill.slice("config:".length) });
      }
      return post({ v: 1, type: "tb/focus", focus: m.drill });
    case "flip":
      return post({ v: 1, type: "relay/flip", nodeId: m.id, axis: m.axis });
    case "collapse":
      return post({ v: 1, type: "relay/collapse", nodeId: m.id });
    case "fold":
      return post({ v: 1, type: "relay/fold", foldId: m.id });
    case "netRender":
      return post({ v: 1, type: "relay/netRender", net: m.net });
    case "resetRoute":
      return post({ v: 1, type: "relay/resetRoute", net: m.net });
    case "navigate":
      return post({ v: 1, type: "nav/drill", instancePath: m.path, mode: m.mode });
    case "source":
      return postAction("openSource", { viewId: m.path });
    case "openTb":
      return post({ v: 1, type: "relay/openTb" });
  }
}

function renderProperties(
  root: HTMLElement,
  tbScene: ReturnType<typeof buildTbScene> | undefined,
  scene: ReturnType<typeof buildSchematicScene> | null,
  pins: { name: string; iface: boolean }[],
  netOfPin: (id: string) => string | null
): void {
  // docs/08 R8 — the inspector's editors dereference the config's entries
  // too; on a file whose shape cannot be read the panel says so instead of
  // dying half-built (the diagram's banner names the entry and offers the text)
  try {
    renderInspector({
      root,
      state,
      tbScene: tbScene ?? undefined,
      scene,
      pins,
      post,
      postAction,
      vscode,
      onSelectPins: (names) => post({ v: 1, type: "relay/selectPins", names }),
      findInstance: (v) => state.model?.instances.find((i) => i.path === v),
      netOfPin,
      sidecar,
    });
  } catch {
    const note = document.createElement("div");
    note.className = "note";
    note.textContent =
      "The configuration cannot be read as it is. Open it as text to fix it " +
      "— the diagram's banner says where.";
    root.replaceChildren(note);
  }
}

window.addEventListener("message", (event: MessageEvent<HostMessage>) => {
  const m = event.data;
  switch (m.type) {
    case "config/full":
      setGeneratorVersion(m.generator ?? null); // the rules of THIS generator
      state.config = m.config;
      state.configPath = m.configPath;
      state.childAgents = m.childAgents ?? {};
      state.children = m.children;
      state.renames = m.renames;
      state.resolved = m.resolved ?? null;
      break;
    case "overlay/config":
      state.overlay = m;
      break;
    case "status/decorations":
      state.statusDecos = m.decos; // docs/08 R3: the problems list of a selection
      break;
    case "tb/navigate":
      state.tbFocus = m.focus;
      break;
    // the diagram owns the selection; the host relays it here so both surfaces
    // agree on what is being inspected
    case "select/reveal":
      state.selection = new Set(m.ids);
      break;
    case "view/show":
      state.viewId = m.viewId;
      // the mode decides which half of the inspector is meaningful (RTL actions vs
      // the TB component editors); without it the sidebar was pinned to "tb" and
      // could never show Set as DUT / Agent from selection
      if (m.mode) {
        state.mode = m.mode;
      }
      break;
    case "model/full":
      state.model = m.model;
      break;
    case "layout/full":
      sidecar = m.sidecar;
      break;
    default:
      return; // everything else is diagram business
  }
  render();
});

post({ v: 1, type: "ready" });
render();
