// The webview code: the two RTL views (docs/05) — the context of a module
// (rectangle with pins on the sides, ELK with FIXED_ORDER ports) and the schematic
// (instances + interconnect, scene from scene.ts, layout/drawing from schematic.ts).
// SVG generated manually (docs/04), pan/zoom and simple selection. No framework
// (docs/01, decision D5).

import ELK from "elkjs/lib/elk.bundled.js";
import type { ElkNode } from "elkjs/lib/elk.bundled.js";
import type { Instance, ModuleDef, ProjectModel } from "../model";
import type {
  ActionKind,
  HostMessage,
  ViewMode,
  WebviewMessage,
} from "../protocol";
import type { ElementCard, GenerateStatus, Proposal, ProposalApply, ProposalSet, SidecarData, SidecarNode, StatusDeco, UiConfig, XprobeTarget } from "../protocol";
import { compositionForbids, readableConfig, setGeneratorVersion, vipForbids } from "../quickuvm";
import { probeIds, ProbeViewCtx, remapSelection } from "../locmap";
import { boxGenState } from "../genstate";
import { ElementStatus, statusIdsRtl, statusIdsTb } from "../status";
import { alignSnap, AlignPt, AlignSnap, centerChipSigns, drawSchematic, Flip, forksOf, layoutSchematic, pinTipOffsets, portLabelText, routeEdges } from "./schematic";
import { cameraForMinimapPoint, minimapLayout, minimapUseTransform, minimapViewRect, MmLayout } from "./minimap";
import { pruneNcPins, buildLeafScene, buildSchematicScene, coneOf, hasSchematic, netOfPin as sceneNetOfPin, portLabel, SchematicScene } from "./scene";
import {
  h,
  renderInspector as renderInspectorInto,
} from "./inspector-view";
import {
  actionList,
  configurationRow,
  deleteArgs,
  deleteTarget,
  renamedIds,
  renameTarget,
  tbTargets,
  type ActionInput,
  type Move,
} from "./actionlist";
import { renderActions } from "./actions-view";
import { multiGroups } from "../inspector";
import { SV_KEYWORDS } from "../heuristics";
import type { State } from "./state";
import type { TbNode, TbScene } from "./tbscene";
import { buildTbScene, canCollapse, STIMULUS_ID, testId } from "./tbscene";
import { anchor, drawTb, drawTbEdges, drawTestFrame, layoutTb, placeNew, placeStimulus, takenSeats, TbLayout, testFrame, type UserFrame } from "./tbschematic";
import { nextShown, shownTest, testsOf, testStart, testStartLine } from "../teststart";
import {
  dragWire,
  formatRoute,
  grabWire,
  parseRoutes,
  wireGroup,
  wireStateText,
  type WireDragResult,
  type WireDrawn,
  type WireEdge,
  type WireGeom,
  type WireGrab,
  type WireOpts,
} from "./wireroute";
import {
  rtlWireChoices,
  wireChoices,
  wireChoicesOnCanvas,
  wireOriginOf,
  wireTargets,
  type RtlWireOrigin,
  type WireChoice,
  type WireOrigin,
} from "./wiring";
import { el, measurer, SVG_NS } from "./svg";
import {
  addFrame,
  addNote,
  byNumber,
  cloneAnnotations,
  deleteFrame,
  deleteNote,
  dropIntoFrames,
  emptyAnnotations,
  frameOf,
  frameRects,
  isFrameId,
  isNoteId,
  leaveFrame,
  moveNotes,
  NOTE_W,
  sameAnnotations,
  setColor,
  setFrameTitle,
  setNoteText,
} from "./annotations";
import { applyTints, drawAnnotations, redrawFrames, type NoteRects } from "./annotations-view";
import {
  applyFilters,
  edgeEffect,
  emptyFilters,
  FILTER_EFFECTS,
  filterSummary,
  MAX_RULES,
  NAME_MAX,
  sanitizeFilters,
  type FilterItem,
  type FilterResult,
} from "./filters";
import {
  countLabel,
  levelResults,
  messageLine,
  messageRunRows,
  resultsChip,
  resultsTitle,
  worstOfNode,
  type NodeResult,
} from "../results";
import { analysisMatrix, connectionsMatrix, worthOffering, type Matrix } from "./matrix";
import {
  ANNOT_COLORS,
  type AnnotColor,
  type FilterRule,
  type ViewAnnotations,
  type ViewFilters,
} from "../protocol";
import {
  alignItems,
  distributeItems,
  hasLinks,
  lassoHits,
  lassoRule,
  marqueeOp,
  marqueeSelection,
  straightenItems,
  type AlignOp,
  type ArrangeItem,
  type MarqueeOp,
  type PinLink,
} from "./arrange";
import {
  drawMessage,
  readDraw,
  renameInViews,
  holdTaken,
  settleLevels,
  type Rename,
  sameDraw,
  undoableOnSymbol,
  writeDraw,
  type DrawValue,
  type NetSuggestion,
} from "./drawstate";
import {
  findMatches,
  lodFor,
  NavHistory,
  placeCard,
  pushRecent,
  QuickMarks,
  rankPalette,
  rtlParentPath,
  designReturn,
  tbParentFocus,
  titleUpscale,
  unionBounds,
  type FindItem,
  type Lod,
  type Rect,
} from "./navfind";

declare function acquireVsCodeApi(): {
  postMessage(message: unknown): void;
  getState():
    | {
        viewId?: string;
        mode?: ViewMode;
        openSections?: string[];
        paletteRecent?: string[];
        shownTests?: Record<string, string>;
      }
    | undefined;
  setState(state: {
    viewId?: string;
    mode?: ViewMode;
    openSections?: string[];
    paletteRecent?: string[];
    shownTests?: Record<string, string>;
  }): void;
};

const vscode = acquireVsCodeApi();
const elk = new ELK();

const STUB = 14; // the length of the pin line, in px, outside the rectangle

// ----------------------------------------------------------------- state


const state: State = {
  model: undefined,
  viewId: vscode.getState()?.viewId,
  mode: vscode.getState()?.mode ?? "symbol",
  selection: new Set(),
  overlay: null,
  config: null,
  configPath: null,
  childAgents: {},
  resolved: null,
  statusDecos: [],
  results: null,
  tbFocus: "",
  proposals: null,
  tx: 0,
  ty: 0,
  k: 1,
};

/** the pins of the current symbol view (empty in the schematic — disables the actions) */
let currentPins: PinSpec[] = [];

/** the scene of the current schematic view, for the inspector */
let currentScene: SchematicScene | null = null;

/** the scene+layout of the verification (TB) view (hierarchical), for the inspector */
let currentTbScene: TbScene | null = null;
/** the level last drawn and what was on it: a component that is not there is a new one */
let drawnTb: { key?: string; ids: Set<string> } = { ids: new Set() };
let currentTbLayout: TbLayout | null = null;
/** the group of TB edges, re-routed live on drag (like `currentEdgesGroup` in RTL) */
let currentTbEdgesGroup: SVGGElement | null = null;

/** the current ELK layout (the node positions; mutated during the drag) */
let currentLayout: ElkNode | null = null;

/** the SVG group of the edges, re-routed live during the drag */
let currentEdgesGroup: SVGGElement | null = null;

/** the local copy of the layout sidecar (docs/04); our own gestures keep it
 *  up to date — the host does not echo back its own moves (docs/05) */
let sidecar: SidecarData = { schema_version: 1, views: {}, orphans: [] };

function sidecarNode(viewId: string, nodeId: string): SidecarNode {
  const view = (sidecar.views[viewId] ??= {});
  const nodes = (view.nodes ??= {});
  return (nodes[nodeId] ??= {});
}

// ----------------------------------- hand-routed wires (docs/04 level 3, D27)
//
// The rules are in wireroute.ts (pure, test:wireroute); here are only the
// mirror, the drawing options and — further down — the pointer gestures.

/** what the edge drawer last drew, per edge: the wire gestures hit-test on it */
let currentWires: WireDrawn | null = null;
/** the live preview of a wire drag: its skeletons are drawn over the stored ones */
let wirePreview: WireDragResult | null = null;

/** the hand-placed routes of a view, in their file form (edge id -> route) */
function viewRouteText(key = layoutKey()): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [id, e] of Object.entries((key ? sidecar.views[key]?.edges : undefined) ?? {})) {
    if (typeof e?.route === "string") {
      out[id] = e.route;
    }
  }
  return out;
}

/** what the two edge drawers are given on every (re)draw */
function wireOpts(): WireOpts {
  const key = layoutKey();
  const routes = parseRoutes(key ? sidecar.views[key]?.edges : undefined);
  if (wirePreview) {
    Object.assign(routes, wirePreview.routes);
  }
  return {
    routes,
    force: wirePreview ? new Set(wirePreview.moved) : undefined,
    onDrawn: (drawn) => {
      currentWires = drawn;
    },
  };
}

/** writes a patch of routes (null = back to automatic) into the mirror and
 *  sends it to the host (`edge/override`, docs/05) */
function storeRoutes(key: string, patch: Record<string, string | null>): void {
  const view = (sidecar.views[key] ??= {});
  const edges = (view.edges ??= {});
  for (const [id, text] of Object.entries(patch)) {
    if (text === null) {
      delete edges[id];
    } else {
      edges[id] = { ...edges[id], route: text };
    }
  }
  if (!Object.keys(edges).length) {
    delete view.edges;
  }
  post({ v: 1, type: "edge/override", viewId: key, edges: patch });
}

/** what the mirror holds for `ids` now, as a patch (null = no route): the
 *  state an undo step goes back to. Only the edges a gesture touches — a step
 *  that restored the view's WHOLE set would delete a route another surface (or
 *  a restored orphan) added since (review finding) */
function routePatchOf(key: string, ids: readonly string[]): Record<string, string | null> {
  const stored = viewRouteText(key);
  const patch: Record<string, string | null> = {};
  for (const id of ids) {
    patch[id] = stored[id] ?? null;
  }
  return patch;
}

/**
 * The sidecar/camera key of the current view. RTL views use `viewId`;
 * the verification (TB) view has a `focus` (level: ""/env/agent:X) under the same
 * key `tb:<config>`, and the node ids repeat between the agent
 * levels (`u.sequencer` at agent:cmd and agent:rsp) — so the positions are keyed
 * per level: `tb:<config>|<focus>`. The key stays prefixed with `tb:`, so
 * the invalidation of the sidecar against the RTL model does not touch it (docs/04).
 */
function layoutKey(): string | undefined {
  if (!state.viewId) {
    return undefined;
  }
  return state.mode === "tb" ? `${state.viewId}|${state.tbFocus}` : state.viewId;
}

/** the rectangle that encloses the TB boxes+flags (after drags/seeds) */
function tbBounds(layout: TbLayout): { x: number; y: number; w: number; h: number } {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const acc = (x: number, y: number, w: number, h: number): void => {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + w);
    maxY = Math.max(maxY, y + h);
  };
  for (const p of layout.nodes.values()) {
    acc(p.x, p.y, p.w, p.h);
  }
  for (const p of layout.boundary.values()) {
    acc(p.x, p.y, p.w, 16); // BPORT_H
  }
  if (minX === Infinity) {
    return { x: 0, y: 0, w: layout.width, h: layout.height };
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** the explicitly expanded folds, per view; initialized from the sidecar at
 *  layout/full, persisted through fold/toggled */
const expandedFolds = new Map<string, Set<string>>();

function expandedFor(viewId: string): Set<string> {
  let s = expandedFolds.get(viewId);
  if (!s) {
    s = new Set();
    expandedFolds.set(viewId, s);
  }
  return s;
}

/** the last design view visited (viewId + mode) — the target of the
 *  "Design" button from the header of the verification (TB) view (docs/05) */
let lastRtl: { viewId: string; mode: "symbol" | "schematic" } | null = null;

/**
 * Remembers the design view on screen, for the way back. Called at EVERY entry
 * into the verification view — the header button (`openTbView`), a `view/show`
 * from the host (the "Open verification view" command, a click in the
 * Verification Hierarchy) and the history. The first cut remembered only at
 * the header button: from the other ways in, "Design" led to the top's symbol,
 * or to whichever view an earlier visit had left (review finding).
 */
function rememberDesignView(): void {
  if (state.viewId && !state.viewId.startsWith("tb:") && state.mode !== "tb") {
    lastRtl = {
      viewId: state.viewId,
      mode: state.mode === "schematic" ? "schematic" : "symbol",
    };
  }
}

/** does the current configuration have anything drawable in the verification (TB) view? */
function tbAvailable(): boolean {
  const c = state.config;
  return Boolean(
    c && (c.dut?.name || c.agents?.length || c.subenvs?.length)
  );
}

/** the local switch to the verification (TB) view (docs/05): the key comes from
 *  the config path; the host finds out through nav/drill (title + current view) */
function openTbView(): void {
  if (state.mode === "tb" || !tbAvailable()) {
    return;
  }
  rememberDesignView();
  state.viewId = `tb:${state.configPath ?? ""}`;
  state.mode = "tb";
  state.selection.clear();
  postSelection();
  persistState();
  post({ v: 1, type: "nav/drill", instancePath: state.viewId, mode: state.mode });
  void render(true);
}

/** the return from the verification (TB) view to the last design view (RTL) —
 *  returns to the view and mode from before entering TB (D24: there is no longer a
 *  switch, so a single "Design" button, not Symbol/Schematic) */
function leaveTbView(): void {
  // the mode as it was left: a leaf's inside view is `schematic` too (designReturn)
  // a remembered view a recompile has removed is not a place to go back to
  const back = designReturn(
    lastRtl && findInstance(lastRtl.viewId) ? lastRtl : null,
    state.model?.tops[0]
  );
  if (!back) {
    return;
  }
  const target = back.viewId;
  state.viewId = target;
  state.mode = back.mode;
  state.selection.clear();
  postSelection();
  persistState();
  post({ v: 1, type: "nav/drill", instancePath: target, mode: state.mode });
  void render(true);
}

/** docs/08 R8 — why the configuration's YAML does not parse (`config/full`);
 *  the TB view then draws what could be read and says so in its banner */
let configError: { message: string; line: number | null } | null = null;

/** the UI preferences from the extension settings (the ui/config message, docs/05) */
let uiConfig: UiConfig = {
  lasso: "contain",
  decorations: true,
  codeFollow: false,
  lodThreshold: 0.5,
};

/** the cameras per view — SESSION state, not project state (docs/04): the first
 *  opening of a view always fits into the window; the frame is
 *  kept only when switching between views in the same session */
const sessionCameras = new Map<
  string,
  { cx: number; cy: number; zoom: number }
>();

/** the render generation: a render started later cancels the old one */
let renderGen = 0;

/** Select the given PORT pins in the diagram (the inspector's "unmapped ports"
 *  list clicks through to them). Diagram behaviour, so it stays with the diagram
 *  and reaches the inspector as `ctx.onSelectPins`. */
function selectPins(names: string[]): void {
  state.selection = new Set(names.map((n) => `<port>.${n}`));
  applySelectionClasses();
  postSelection();
  renderInspectorHere();
}

/**
 * Retired: the inspector is the sidebar "Properties" view alone, so the panel has
 * no `#inspector` to render into and this returns immediately. The call sites are
 * kept as the points where the inspector WOULD need refreshing — the host already
 * relays selection/view there, so the sidebar refreshes itself.
 *
 * Kept rather than deleted because the diagram's callbacks below are the reference
 * implementation of every relayed gesture: `relay/*` from the sidebar lands on
 * exactly these functions.
 */
function renderInspectorHere(): void {
  renderNodeTools(); // docs/08 R1: a (de)selection changes which node gets the "+" strip
  if (actionsPanel) {
    renderActions({ root: actionsPanel, ...actionInput(), postAction, move: doMove, vscode });
  }
  if (!inspector) {
    return;
  }
  try {
    renderInspectorInto(inspectorCtx(inspector));
  } catch {
    // a config whose shape cannot be read (docs/08 R8): the banner says why;
    // a half-built aside must not take the render down with it
    inspector.replaceChildren();
  }
  // With the config editors on the sidebar, the aside is often empty (a TB view with
  // nothing selected). An empty 250px column is exactly the space the diagram wanted
  // back, so it collapses rather than sitting there blank.
  inspector.hidden = inspector.childElementCount === 0;
}

/** what the Actions list is computed from — the side bar's section, the harness's
 *  copy of it and the action palette ask the same question (`actionlist.ts`) */
function actionInput(): ActionInput {
  return {
    state, tbScene: currentTbScene, scene: currentScene, pins: currentPins, netOfPin,
    sidecar, isCollapsed,
  };
}

/** carries out a gesture of the Actions list: the side bar's arrive one by one as
 *  `relay/*` and land on the same functions */
function doMove(m: Move): void {
  switch (m.do) {
    case "focus":
      return tbOpen(m.drill);
    case "flip":
      return toggleFlip(m.id, m.axis);
    case "collapse":
      return toggleCollapse(m.id);
    case "fold":
      return toggleFold(m.id);
    case "netRender":
      return toggleNetRender(m.net);
    case "resetRoute": {
      const edge = currentScene?.edges.find((e) => e.net === m.net);
      return edge && resetWireRoutes(edge.id);
    }
    case "navigate":
      return navigateTo(m.path, m.mode);
    case "source":
      return post({ v: 1, type: "action/request", action: "openSource", args: { viewId: m.path } });
    case "openTb":
      return openTbView();
  }
}

/** the inspector's render context for `root` — the panel's aside, or a
 *  detached element the action palette collects the buttons from (R17) */
function inspectorCtx(root: HTMLElement, allOpen = false): Parameters<typeof renderInspectorInto>[0] {
  return {
    root,
    allOpen,
    state,
    tbScene: currentTbScene ?? undefined,
    scene: currentScene,
    pins: currentPins,
    post,
    postAction,
    vscode,
    onSelectPins: selectPins,
    findInstance,
    netOfPin,
    sidecar,
  };
}

function persistState(): void {
  vscode.setState({
    viewId: state.viewId,
    mode: state.mode,
    // the inspector's disclosures are persisted by inspector-view.ts, which owns
    // them; re-reading here would clobber them with a stale copy
    openSections: vscode.getState()?.openSections,
    paletteRecent, // docs/08 R17: the recent actions, newest first
    shownTests,
  });
}

/** The test drawn around the environment (D37), by configuration: what is on
 *  SCREEN, like the camera — a bench has all its tests, one runs per simulation,
 *  and the YAML names no current one. The scene falls back on the first. */
const shownTests: Record<string, string> = vscode.getState()?.shownTests ?? {};

/** the configuration as last read whole: what a file broken while it is typed is
 *  compared with once it reads again (no test was "just added") */
let lastReadable: typeof state.config = null;

/** a selected test is the one shown. True = another one than before: redraw */
function followTest(ids: Iterable<string>): boolean {
  const id = [...ids].find((x) => x.startsWith("test:"));
  const key = state.configPath ?? "";
  const name = id?.slice("test:".length);
  if (!name || shownTests[key] === name) {
    return false;
  }
  shownTests[key] = name;
  persistState();
  return currentTbScene?.test?.name !== name;
}

/** another test on screen (the selector on the frame): it is selected too, so the
 *  side bar and the tree say the same */
function showTest(name: string): void {
  state.selection = new Set([testId(name)]);
  followTest(state.selection);
  postSelection();
  void render();
}

/** the block of the selected test that the drawing keys act on: its sequence */
function testSequence(): string[] {
  const t = currentTbScene?.test;
  return t && state.selection.has(t.id) && t.members.includes(STIMULUS_ID) ? [STIMULUS_ID] : [];
}

/** a selected test stands for what is in its frame, for a gesture on blocks */
function blocksOf(ids: Iterable<string>): string[] {
  const t = state.mode === "tb" ? currentTbScene?.test : null;
  return [...new Set([...ids].flatMap((id) => (t && id === t.id ? t.members : [id])))];
}

/** the frames the user drew on this level, for the test's frame to keep clear of */
function userFrames(): UserFrame[] {
  const a = viewAnnots();
  const boxes = frameRects(a, (id) => (id.startsWith("test:") ? null : annotRectOf(id)));
  return [...boxes].map(([id, box]) => ({ box, members: a.frames[id].members }));
}

function drawTestHere(): void {
  if (viewport && currentTbScene && currentTbLayout) {
    drawTestFrame(currentTbScene, currentTbLayout, viewport, annotMeasure(), userFrames());
  }
}

/** the bench's tests, each with what it starts */
function testMenu(): CtxItem[] {
  const config = state.config;
  const shown = currentTbScene?.test;
  if (!config || !shown || shown.names.length < 2) {
    return [];
  }
  return testsOf(config).map((t) => ({
    label: `${t.name === shown.name ? "● " : ""}Show ${t.name}: ${testStartLine(testStart(config, t.test, childConfigs))}`,
    action: () => showTest(t.name),
  }));
}

const canvas = document.getElementById("canvas") as unknown as SVGSVGElement;
const banner = document.getElementById("banner") as HTMLDivElement;
const head = document.getElementById("head") as HTMLElement;
// Every render builds the header again. A button replaced between press and release gets
// no click, so a press right after an edit did nothing: the release is then given to the
// button that took its place.
{
  let pressed: HTMLButtonElement | null = null;
  head.addEventListener("pointerdown", (e) => {
    pressed = e.button === 0 && e.target instanceof Element ? e.target.closest("button") : null;
  });
  window.addEventListener("pointerup", (e) => {
    const was = pressed;
    pressed = null;
    if (was && !was.isConnected) {
      const now = document.elementFromPoint(e.clientX, e.clientY)?.closest("button");
      if (now && head.contains(now) && now.title === was.title && now.textContent === was.textContent) {
        now.click();
      }
    }
  });
}
const empty = document.getElementById("empty") as HTMLDivElement;
let viewport: SVGGElement | undefined;

function post(message: WebviewMessage): void {
  vscode.postMessage(message);
}

// ---------------------------------------------------------------- messages

window.addEventListener("message", (e: MessageEvent) => {
  const m = e.data as HostMessage;
  switch (m.type) {
    case "model/full":
      state.model = m.model;
      hideBanner();
      // the verification (TB) view (tb:...) is not an RTL instance: recompilation does not
      // re-key it onto tops[0] (re-keying would read/pollute the sidecar of the
      // RTL view with the TB nodes — regression caught by the adversarial review)
      if (
        !state.viewId ||
        (!state.viewId.startsWith("tb:") && !findInstance(state.viewId))
      ) {
        // re-key onto top: on the first opening (viewId undefined) the host
        // sends an explicit view/show anyway right after model/full, so
        // a nav/drill from here would race with it and leave the host on top;
        // on recompilation (the current view disappeared) NO view/show comes, so
        // here we resynchronize the hierarchy ourselves (docs/05)
        const wasStaleView = Boolean(state.viewId);
        state.viewId = m.model.tops[0];
        if (state.mode === "tb") {
          state.mode = "symbol";
        }
        if (wasStaleView) {
          post({
            v: 1,
            type: "nav/drill",
            instancePath: state.viewId,
            mode: state.mode,
          });
        }
      }
      void render();
      break;
    case "model/stale":
      showBanner(
        `View out of date (${m.reason || `${m.errors} ${m.errors === 1 ? "error" : "errors"}`}) — ` +
          "showing the last valid model."
      );
      break;
    case "view/show": {
      // the verification view asked for while it is shown (every click in Verification
      // Hierarchy): what is selected is `tb/navigate`'s to say, right after — an
      // empty selection reported in between sent the tree back to the level's row
      const sameTb = state.mode === "tb" && m.mode === "tb" && state.viewId === m.viewId;
      if (m.mode === "tb" || m.viewId.startsWith("tb:")) {
        rememberDesignView(); // the host opens the verification view over a design view
      }
      state.viewId = m.viewId;
      if (m.mode) {
        state.mode = m.mode;
      } else if (m.viewId.startsWith("tb:")) {
        state.mode = "tb";
      } else if (state.mode === "tb") {
        // RTL view requested without a mode (click in the hierarchy) when the
        // verification (TB) view was open: the tb mode is not inherited
        state.mode = "symbol";
      }
      if (!sameTb) {
        state.selection.clear();
        postSelection();
      }
      persistState();
      void render(true);
      break;
    }
    case "select/reveal": {
      state.selection = new Set(m.ids);
      if (followTest(m.ids) && state.mode === "tb") {
        void render();
      }
      // docs/08 R23 — what a rule hides cannot be selected (nothing on screen
      // would say what the selection is): the reveal says WHY nothing lit up
      const hidden = m.ids.filter(hiddenByFilter);
      if (hidden.length) {
        const r = canvas.getBoundingClientRect();
        wireToast(
          `${hidden.length === 1 ? hidden[0] : `${hidden.length} elements`} hidden by a filter of this view — the "Filters" chip lifts it`,
          r.left + 12,
          r.top + 12,
          true
        );
      }
      applySelectionClasses();
      renderInspectorHere();
      // echo to the host: without it, panel.selection stayed empty after a reveal
      // and the palette commands that read it acted on nothing (the
      // adversarial review of the synchronization); the remapping onto folds is done by presentScene
      postSelection();
      break;
    }
    case "probe/highlight":
      // cross-probing editor->diagram: persistent halo, NOT selection —
      // the user's working selection stays untouched (docs/05)
      probeTargets = m.targets;
      applySelectionClasses();
      break;
    case "card/full": {
      // docs/08 R15 — the answer to the hover card's request: cached until the
      // config or the generation state changes; drawn if the card still shows it
      const { v: _v, type: _t, ...c } = m;
      cardCache.set(c.id, c);
      cardRequested.delete(c.id);
      refreshCard(); // the open card, if it is about this subject; timers untouched
      break;
    }
    case "results/full":
      // docs/08 R25 — the last regression's results, read from its files by the
      // host: badges and coverage figures on the blocks, the header's verdicts
      resultsKnown = true; // this surface is told about results (the panel)
      state.results = m.results
        ? {
            snapshot: m.results,
            at: m.at,
            stale: m.stale,
            covStale: m.covStale,
            unparsed: m.unparsed,
          }
        : null;
      applyResultBadges();
      applyFiltersHere(); // a block with a failing result is dimmed, never hidden
      break;
    case "status/decorations":
      // the quick-uvm status decorations (docs/05): badges + generate chip
      cardCache.clear(); // the generation state changed: the cards say so
      cardRequested.clear();
      genStatusKnown = m.genKnown !== false;
      statusDecos = m.decos;
      state.statusDecos = m.decos; // the Properties panel lists them too (R3)
      genStatus = m.generate;
      genUnsaved = new Set(m.genUnsaved);
      genMissing = new Set(m.genMissing);
      genStale = new Set(m.genStale);
      applyStatusBadges();
      applyGenBadges();
      applyResultBadges(); // docs/08 R25
      applyFiltersHere(); // docs/08 R23: what has a finding may not be hidden
      updateGenChip();
      refreshCard(); // a pinned card shows the new ●/U/M state and flags
      break;
    case "overlay/config": {
      const { v: _v, type: _t, ...overlay } = m;
      state.overlay = overlay;
      void render();
      break;
    }
    case "proposals/full": {
      // docs/08 R12 — the host's proposals for the view it shows; the strip
      // decides whether they belong to the view THIS webview displays
      const { v: _v, type: _t, ...set } = m;
      state.proposals = set;
      renderAssist();
      break;
    }
    case "tb/navigate":
      state.tbFocus = m.focus;
      state.selection = new Set(m.select ? [m.select] : []);
      followTest(state.selection);
      // said back, as `select/reveal` does: the last thing the host heard may be
      // `view/show`'s empty selection, and it passes it on to the side bar
      postSelection();
      if (state.mode === "tb") {
        void render(true);
      }
      break;
    case "config/full":
      cardCache.clear(); // docs/08 R15 — the YAML changed: the cards are stale
      cardRequested.clear();
      // the rules of THIS generator, before anything is drawn from the config
      setGeneratorVersion(m.generator ?? null);
      if (state.configPath === m.configPath && !m.parseError) {
        const key = m.configPath ?? "";
        const next = nextShown(lastReadable ?? state.config, m.config, shownTests[key] ?? null);
        if (next && next !== shownTests[key]) {
          shownTests[key] = next;
          persistState();
        }
        // a selected test follows the one on screen (one added, renamed, removed):
        // the side bar would go on describing a test nobody sees
        const selected = [...state.selection].find((id) => id.startsWith("test:"));
        const drawn = shownTest(m.config, shownTests[key] ?? null)?.name;
        if (selected && selected !== testId(drawn ?? "")) {
          state.selection.delete(selected);
          if (next && drawn === next) {
            state.selection.add(testId(next));
          }
          postSelection();
        }
      }
      state.config = m.config;
      if (!m.parseError) {
        lastReadable = m.config;
      } else if (state.configPath !== m.configPath) {
        lastReadable = null;
      }
      configError = m.parseError ?? null; // docs/08 R8
      state.configPath = m.configPath;
      state.childAgents = m.childAgents ?? {};
      state.children = m.children;
      state.renames = m.renames;
      childConfigs = m.children ?? {}; // docs/08 R18: the hover preview of a subenv
      subPreviewCache.clear();
      subPreviewGen++; // a layout still running describes the old children
      closeSubPreview();
      state.resolved = m.resolved ?? null;
      if (state.mode === "tb") {
        // another active config => another view key: the positions are not written
        // under the old config's key
        const key = `tb:${m.configPath ?? ""}`;
        if (state.viewId !== key) {
          state.viewId = key;
          state.selection.clear();
          postSelection();
          persistState();
        }
        void render();
      }
      renderMatrix(); // docs/08 R22: an open matrix follows the YAML
      if (state.mode !== "tb" && !state.model) {
        // the no-model empty state offers the verification view only when a
        // configuration has something to draw: it must follow THIS message
        // (overlay/config, which renders, is posted before it)
        void render();
      }
      break;
    case "export/request":
      exportSvg(); // command from the palette; the ⤓ button does the same thing locally
      break;
    case "theme/changed":
      void render(); // re-measure text with the current theme's font
      break;
    case "ui/config": {
      const { v: _v2, type: _t2, ...ui } = m;
      uiConfig = ui;
      // the drawing vocabulary is hidden through a class on the canvas (CSS), without
      // re-rendering — slash+width, junction dots (docs/04)
      canvas.classList.toggle("decor-off", uiConfig.decorations === false);
      updateLod(); // docs/08 R6: the threshold is a setting
      break;
    }
    case "layout/full":
      // the source of truth for positions/folds/flips: the local state is
      // reconstructed entirely (external edit, invalidation, cleanup)
      {
        // docs/08 R23 — rules being typed here whose (debounced) message has
        // not left yet are NEWER than this set: they stay in the mirror, and
        // the pending post delivers them
        const key = filterPostKey;
        const mine = key !== null ? sidecar.views[key]?.filters : undefined;
        sidecar = m.sidecar;
        m.renamed?.forEach(dropHistory);
        if (m.taken) {
          holdTaken(heldIds, m.taken);
        }
        if (key !== null) {
          const view = (sidecar.views[key] ??= {});
          if (mine) {
            view.filters = mine;
          } else {
            delete view.filters;
          }
        }
      }
      expandedFolds.clear();
      for (const [viewId, view] of Object.entries(sidecar.views)) {
        for (const [nodeId, n] of Object.entries(view.nodes ?? {})) {
          if (n.collapsed === false) {
            expandedFor(viewId).add(nodeId);
          }
        }
      }
      void render(true);
      break;
    // ------------------------------------------------- relayed from the sidebar
    // The inspector has no canvas; these are its drawing gestures, applied against
    // the view THIS panel is showing. Same functions the aside used to call, so the
    // two paths cannot drift.
    case "relay/flip":
      toggleFlip(m.nodeId, m.axis);
      break;
    case "relay/collapse":
      toggleCollapse(m.nodeId); // docs/08 R18: the sidebar's button
      break;
    case "relay/fold":
      toggleFold(m.foldId);
      break;
    case "relay/netRender":
      toggleNetRender(m.net);
      break;
    case "relay/undo":
      undoLayout(m.redo);
      break;
    case "relay/resetRoute": {
      // docs/04 level 3 — the sidebar's "Reset route" on the selected net
      const edge = currentScene?.edges.find((e) => e.net === m.net);
      if (edge && state.mode === "schematic") {
        resetWireRoutes(edge.id);
      }
      break;
    }
    case "relay/selectPins":
      selectPins(m.names);
      break;
    case "relay/openTb":
      openTbView();
      break;
    default:
      break; // messages of the following phases
  }
});

// ------------------------------------------------------------ construction

interface PinSpec {
  id: string; // stable ID relative to the view: `<port>.din` (docs/02)
  name: string;
  label: string;
  side: "WEST" | "EAST";
  iface: boolean;
  bus: boolean;
  mult: string | null;
  /** the pin's section in the symbol view (grouping by role, docs/04) */
  section: "clock/reset" | "signals";
  tooltip: string;
  labelW: number;
}

function findInstance(path: string): Instance | undefined {
  return state.model?.instances.find((i) => i.path === path);
}

function isClockOrReset(name: string, dir: string, width: number | null): boolean {
  // only a placement heuristic (bottom-left grouping); the real roles are
  // established at configuration, in the following phases (docs/02, docs/03)
  return dir === "in" && width === 1 && /clk|clock|rst|reset/i.test(name);
}

function buildPins(def: ModuleDef): PinSpec[] {
  const measure = measurer();
  const west: PinSpec[] = [];
  const east: PinSpec[] = [];
  const clkRst: PinSpec[] = [];

  for (const p of def.ports) {
    const elemW = p.elem_width ?? p.width;
    const bus = elemW !== null && elemW > 1;
    const label = portLabel(p);
    const widthInfo =
      p.width === null
        ? "no fixed size"
        : `${p.width} ${p.width === 1 ? "bit" : "bits"}`;
    const cr = isClockOrReset(p.name, p.dir, p.width);
    const spec: PinSpec = {
      id: `<port>.${p.name}`,
      name: p.name,
      label,
      side: p.dir === "in" ? "WEST" : "EAST",
      iface: false,
      bus,
      mult: p.unpacked_dims ? `×${p.unpacked_dims.join("×")}` : null,
      section: cr ? "clock/reset" : "signals",
      tooltip:
        `${p.name}: ${p.dir} ${p.type} (${widthInfo})` +
        (p.loc ? `\n${p.loc.file}:${p.loc.line}` : ""),
      labelW: measure(label, true),
    };
    if (cr) {
      clkRst.push(spec);
    } else if (p.dir === "in") {
      west.push(spec);
    } else {
      east.push(spec); // out, inout, ref — on the right
    }
  }

  for (const ip of def.iface_ports) {
    const label = `${ip.name} : ${ip.interface}${ip.modport ? "." + ip.modport : ""}`;
    west.push({
      id: `<port>.${ip.name}`,
      name: ip.name,
      label,
      side: "WEST",
      iface: true,
      bus: false,
      mult: null,
      section: "signals",
      tooltip:
        `${ip.name}: interface ${ip.interface}` +
        (ip.modport ? `, modport ${ip.modport}` : "") +
        (ip.loc ? `\n${ip.loc.file}:${ip.loc.line}` : ""),
      labelW: measure(label, true),
    });
  }

  // data inputs, then interfaces, then clock/reset — bottom-left (docs/05)
  return [...west, ...clkRst, ...east];
}

async function layoutSymbol(
  moduleName: string,
  pins: PinSpec[]
): Promise<ElkNode> {
  const measure = measurer();
  const westPins = pins.filter((p) => p.side === "WEST");
  const eastPins = pins.filter((p) => p.side === "EAST");
  // FIXED_ORDER counts clockwise: EAST top->bottom, WEST bottom->top
  const index = new Map<string, number>();
  eastPins.forEach((p, i) => index.set(p.id, i));
  [...westPins].reverse().forEach((p, i) => index.set(p.id, eastPins.length + i));

  const graph: ElkNode = {
    id: "root",
    layoutOptions: { "elk.algorithm": "layered" },
    children: [
      {
        id: "ctx",
        layoutOptions: {
          "elk.portConstraints": "FIXED_ORDER",
          "elk.nodeSize.constraints": "PORTS PORT_LABELS NODE_LABELS MINIMUM_SIZE",
          "elk.nodeSize.minimum": "(200, 100)",
          "elk.portLabels.placement": "INSIDE",
          "elk.spacing.portPort": "12",
          "elk.spacing.portsSurrounding": "[top=32,left=0,bottom=16,right=0]",
          "elk.nodeLabels.placement": "H_CENTER V_TOP INSIDE",
        },
        labels: [
          { text: moduleName, width: measure(moduleName) + 24, height: 26 },
        ],
        ports: pins.map((p) => ({
          id: p.id,
          width: 8,
          height: 8,
          layoutOptions: {
            "elk.port.side": p.side,
            "elk.port.index": String(index.get(p.id) ?? 0),
          },
          labels: [{ text: p.label, width: p.labelW + 16, height: 16 }],
        })),
      },
    ],
  };
  return elk.layout(graph);
}

// ---------------------------------------------------------------- drawing

/**
 * The view header: breadcrumb clickable on the instance segments of the path
 * (the ascent from docs/05), the module with the effective parameters and the
 * Symbol/Schematic switch (only when the instance has a schematic).
 */
/** `leafInside` = the inside view of a module with no child instances: only its
 *  ports are drawable, so the header says the behaviour is not represented rather
 *  than leaving an empty-looking canvas unexplained. */
function renderHeader(inst: Instance, leafInside = false): void {
  head.replaceChildren();
  const crumbs = h("span", "crumbs");
  const segs = inst.path.split(".");
  let prefix = "";
  segs.forEach((s, i) => {
    prefix = i ? `${prefix}.${s}` : s;
    if (i) {
      crumbs.append(h("span", "sep", "."));
    }
    const target = prefix;
    if (target !== inst.path && findInstance(target)) {
      const a = h("span", "seg link", s);
      a.title = target;
      a.addEventListener("click", () =>
        navigateTo(
          target,
          hasSchematic(state.model, target) ? "schematic" : "symbol"
        )
      );
      crumbs.append(a);
    } else {
      // generate segment (g_ch[1]) or current instance: plain text
      crumbs.append(h("span", "seg", s));
    }
  });
  head.append(crumbs, h("span", "module", ` — ${inst.module}`));
  const params = Object.entries(inst.params)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");
  if (params) {
    head.append(h("span", "params", `  #(${params})`));
  }
  if (leafInside) {
    const note = h(
      "span",
      "leafnote",
      "  · ports only — internal functionality is not represented"
    );
    note.title =
      `${inst.module} instantiates no sub-modules, so there is no interconnect to draw. ` +
      "The flags are its ports; select them to build an agent.";
    head.append(note);
  }
  // no Symbol/Schematic switch (D24): the view is derived from the node
  // selected in the hierarchy — the "top module" root -> the top's symbol, the rest
  // of the modules -> internal schematic (a leaf: its inside view, "ports only")
  const tgl = h("span", "mode-toggle");
  if (tbAvailable()) {
    // the third view (docs/05): the diagram of the verification environment of the
    // active config — a visible entry point, not just a command
    const tb = h("button", "mbtn", "Testbench");
    tb.title = "Open the verification view of the active QuickUVM config";
    tb.addEventListener("click", openTbView);
    tgl.append(tb);
  }
  const fitBtn = h("button", "mbtn", "⛶");
  fitBtn.title = "Fit to window (F / Home) — G fits the selection";
  fitBtn.addEventListener("click", fitView);
  tgl.append(fitBtn);
  if (state.mode === "schematic") {
    const rl = h("button", "mbtn", "⟲");
    rl.title = "Re-arrange all (discards node positions)";
    rl.addEventListener("click", relayoutAll);
    tgl.append(rl);
  }
  const ex = h("button", "mbtn", "⤓");
  ex.title = "Export view as SVG";
  ex.addEventListener("click", exportSvg);
  tgl.append(ex);
  // docs/08 R4 — the configuration as TEXT beside the diagram (Android's
  // "Split" view): the lines a gesture changes are highlighted there
  const yml = h("button", "mbtn", "YAML");
  yml.title = "Open the QuickUVM configuration beside the diagram";
  yml.addEventListener("click", () => postAction("openConfigBeside", {}));
  tgl.append(yml);
  // docs/08 R17 — the action palette: the legal actions for the selection
  const act = h("button", "mbtn", "Actions");
  act.title = "Actions for the selection (Ctrl+Space, Ctrl+/)";
  act.addEventListener("click", openPalette);
  tgl.append(act);
  head.append(tgl);
  updateGenChip(); // the generate status chip (docs/05)
}

/** "Re-arrange all" (docs/04): the only path to a full re-layout — deletes
 *  the view's positions (folds/flips remain) and returns to full ELK */
function relayoutAll(): void {
  const key = layoutKey();
  if (!key || state.mode === "symbol") {
    return; // the symbol has no user-owned positions
  }
  // an accidental ⟲ is undone with Ctrl+Z — the hand-placed routes it discards too
  pushPosUndo(capturePositions(), Object.keys(viewRouteText(key)));
  const nodes = sidecar.views[key]?.nodes ?? {};
  for (const n of Object.values(nodes)) {
    delete n.x;
    delete n.y;
  }
  // docs/04 level 3 — the hand-placed routes go with the positions: they
  // describe the arrangement being discarded (the host does the same on
  // `relayout/request`; the undo step above holds them)
  if (sidecar.views[key]) {
    delete sidecar.views[key].edges;
  }
  sessionCameras.delete(key); // fresh fit onto the new layout
  post({ v: 1, type: "relayout/request", viewId: key, scope: "all" });
  void render(true);
}

// -------------------------------------------------------------- navigation

function navigateTo(path: string, mode?: ViewMode): void {
  state.viewId = path;
  if (mode) {
    state.mode = mode;
  }
  state.selection.clear();
  postSelection();
  persistState();
  // the host updates the title, the current view and the hierarchy (docs/05); the mode
  // distinguishes the top's symbol (root) from the schematic (the instance node)
  post({ v: 1, type: "nav/drill", instancePath: path, mode: state.mode });
  void render(true);
}

// The toggles of how a view is DRAWN (drawstate.ts): a flip, a collapsed block, an
// expanded generate group, a net's rendering, the hidden pins. One path for all of
// them: the value before goes into the layout history (one step per gesture,
// whatever the number of blocks), the new one into the mirror and to the host.

const netSuggestion =
  (viewId: string): NetSuggestion =>
  (net) =>
    state.model?.views[viewId]?.nets.find((n) => n.name === net)?.render ?? "wire";

function drawNow(key: string, vals: readonly DrawValue[]): DrawValue[] {
  return vals.map((v) => readDraw(sidecar.views[key], v, netSuggestion(key)));
}

function storeDraw(key: string, vals: readonly DrawValue[]): void {
  const view = (sidecar.views[key] ??= {});
  for (const v of vals) {
    writeDraw(view, v, netSuggestion(key));
    if (v.kind === "fold") {
      if (v.expanded) {
        expandedFor(key).add(v.id);
      } else {
        expandedFor(key).delete(v.id);
      }
    }
    post(drawMessage(key, v));
  }
}

function changeDrawing(key: string, vals: readonly DrawValue[]): void {
  if (!vals.length) {
    return;
  }
  pushStep(null, undefined, drawNow(key, vals));
  storeDraw(key, vals);
  void render();
}

/** a generate group of a design view expanded into its members, or folded back */
function toggleFold(foldId: string): void {
  const viewId = state.viewId;
  if (!viewId) {
    return;
  }
  changeDrawing(viewId, [
    { kind: "fold", id: foldId, expanded: !expandedFor(viewId).has(foldId) },
  ]);
}

/** the net a selected pin/flag belongs to (pure resolution in scene.ts, shared with
 *  the sidebar inspector so both agree on what the Net section is about) */
function netOfPin(id: string): string | null {
  return currentScene ? sceneNetOfPin(currentScene, id) : null;
}

/** level 4 (docs/04): toggles a net between wire and label; a choice
 *  equal to the model's suggestion deletes the override (the host does the same) */
function toggleNetRender(net: string): void {
  const viewId = state.viewId;
  if (!viewId || !state.model) {
    return;
  }
  const now = readDraw(sidecar.views[viewId], { kind: "net", net, render: "wire" }, netSuggestion(viewId));
  const wire = now.kind === "net" && now.render === "wire";
  changeDrawing(viewId, [{ kind: "net", net, render: wire ? "label" : "wire" }]);
}

/** docs/08 R18 — a TB block collapsed to its header (title + ports), persisted
 *  per level in the sidecar like a flip; the wires re-route locally (seeds) */
function isCollapsed(nodeId: string): boolean {
  const key = layoutKey();
  return Boolean(key && sidecar.views[key]?.nodes?.[nodeId]?.collapsed === true);
}

/** has the view positions of its own? (all or none, D21; without them ELK places it) */
function isArranged(key: string): boolean {
  return Object.values(sidecar.views[key]?.nodes ?? {}).some(
    (o) => o.x !== undefined && o.y !== undefined
  );
}

/** docs/08 R18 — a view toggle (collapse, hidden pins) must not re-lay out the
 *  whole view: without seeds the next render is a full ELK pass and every box
 *  jumps (the row's own risk, reproduced at the review). An un-seeded view is
 *  pinned first — the same D21 total snapshot the first drag makes. */
function pinViewIfUnseeded(key: string): void {
  if (isArranged(key)) {
    return;
  }
  const all = capturePositions();
  if (!all) {
    return;
  }
  for (const [id, p] of Object.entries(all)) {
    const n = sidecarNode(key, id);
    n.x = p.x;
    n.y = p.y;
  }
  post({ v: 1, type: "layout/snapshot", viewId: key, nodes: all });
}

/** the given blocks collapsed / expanded, each to its other state: one gesture */
function toggleCollapse(...nodeIds: string[]): void {
  const key = layoutKey();
  if (!key || state.mode !== "tb") {
    return;
  }
  // (a header-only box has nothing to collapse: the menu agrees)
  const ids = nodeIds.filter((id) => {
    const node = currentTbScene?.nodes.find((x) => x.id === id);
    return node && canCollapse(node);
  });
  if (!ids.length) {
    return;
  }
  pinViewIfUnseeded(key);
  changeDrawing(key, ids.map((id) => ({ kind: "collapse", id, on: !isCollapsed(id) })));
}

/** docs/08 R18 — the nc / ignored pins of an RTL view hidden: a view-level
 *  state in the sidecar (`hidePins`); the boxes shrink in place (seeds) */
function hidePinsOn(): boolean {
  const viewId = state.viewId;
  return Boolean(viewId && state.mode !== "tb" && sidecar.views[viewId]?.hidePins);
}

function toggleHidePins(): void {
  const viewId = state.viewId;
  if (!viewId || state.mode === "tb") {
    return;
  }
  pinViewIfUnseeded(viewId);
  changeDrawing(viewId, [{ kind: "pins", hidden: !sidecar.views[viewId]?.hidePins }]);
}

/** flipping a block (docs/04): H = the west<->east sides, V = the order
 *  of the pins on each side; persisted in the sidecar through node/flipped */
function toggleFlip(nodeId: string, axis: "h" | "v"): void {
  const key = layoutKey(); // viewId in RTL, tb:<config>|<focus> in TB
  if (!key || state.mode === "symbol") {
    return;
  }
  const n = sidecar.views[key]?.nodes?.[nodeId];
  const h = Boolean(n?.flipH) !== (axis === "h");
  const v = Boolean(n?.flipV) !== (axis === "v");
  changeDrawing(key, [{ kind: "flip", id: nodeId, h, v }]);
}

/** the decoration of a pin, derived from the overlay (agent, role, ignored) */
interface PinDeco {
  color: number | undefined;
  role: string | undefined;
}

/** shape marker per agent: the color is doubled by the shape (accessibility) */
function agentMarker(color: number, x: number, y: number): SVGElement {
  const hollow = color >= 4;
  const attrs: Record<string, string> = {
    class: "marker",
    ...(hollow ? { fill: "none", "stroke-width": "1.6" } : { stroke: "none" }),
  };
  switch (color % 4) {
    case 0:
      return el("circle", { ...attrs, cx: String(x), cy: String(y), r: "3.6" });
    case 1:
      return el("rect", {
        ...attrs,
        x: String(x - 3.2), y: String(y - 3.2), width: "6.4", height: "6.4",
      });
    case 2: // diamond
      return el("path", {
        ...attrs,
        d: `M ${x} ${y - 4.2} L ${x + 4.2} ${y} L ${x} ${y + 4.2} L ${x - 4.2} ${y} Z`,
      });
    default: // triangle
      return el("path", {
        ...attrs,
        d: `M ${x} ${y - 4} L ${x + 4} ${y + 3.4} L ${x - 4} ${y + 3.4} Z`,
      });
  }
}

function drawPin(
  spec: PinSpec,
  nodeW: number,
  py: number,
  deco?: PinDeco
): SVGGElement {
  const west = spec.side === "WEST";
  const x0 = west ? 0 : nodeW; // the edge of the rectangle
  const xOut = west ? -STUB : nodeW + STUB; // the free end of the pin
  const mx = (x0 + xOut) / 2;

  const g = el("g", { class: `pin${spec.iface ? " iface" : ""}` });
  g.dataset.id = spec.id;
  g.dataset.port = spec.name;
  if (deco?.role) {
    g.classList.add(`role-${deco.role}`);
  }
  if (deco?.color !== undefined) {
    g.classList.add(`agent-c${deco.color}`);
  }

  if (spec.iface) {
    // thick pin: color + hatching (accessibility, docs/05)
    g.append(
      el("line", {
        class: "stub",
        x1: String(xOut), y1: String(py), x2: String(x0), y2: String(py),
      }),
      el("rect", {
        class: "hatch",
        x: String(Math.min(x0, xOut)), y: String(py - 3),
        width: String(STUB), height: "6",
      })
    );
  } else {
    g.append(
      el("line", {
        class: "stub",
        x1: String(xOut), y1: String(py), x2: String(x0), y2: String(py),
      })
    );
    if (spec.bus) {
      // the bus slash line, at the middle of the pin
      g.append(
        el("line", {
          class: "bus-slash",
          x1: String(mx - 3), y1: String(py + 4),
          x2: String(mx + 3), y2: String(py - 4),
        })
      );
    }
  }
  if (spec.mult) {
    // the multiplicity of the unpacked array; anchored on the side (not centered),
    // so it does not cut across the symbol boundary on the short stub (as in the schematic)
    g.append(
      el(
        "text",
        {
          class: "mult",
          x: String(mx),
          y: String(py - 6),
          "text-anchor": west ? "end" : "start",
        },
        spec.mult
      )
    );
  }
  if (deco?.color !== undefined) {
    // the agent marker, beyond the free end of the pin
    g.append(agentMarker(deco.color, west ? xOut - 7 : xOut + 7, py));
  }
  const roleNote =
    deco?.role === "clock"
      ? "\nrole: clock (excluded from agents)"
      : deco?.role === "reset"
        ? "\nrole: reset (excluded from agents)"
        : deco?.role === "ignored"
          ? "\ndeliberately unverified (dut.unverified_ports)"
          : "";
  g.append(
    portLabelText(
      {
        class: "pin-label",
        x: String(west ? 8 : nodeW - 8),
        y: String(py + 4),
        "text-anchor": west ? "start" : "end",
      },
      spec.label,
      spec.name
    ),
    el("title", {}, spec.tooltip + roleNote)
  );
  return g;
}

/**
 * Empties the canvas and repopulates it with the common defs (hatching for
 * interfaces, arrow for edges) and with the pan/zoom viewport group.
 */
function resetCanvas(): SVGGElement {
  canvas.replaceChildren();
  // docs/04 level 3: the drawn wires went with the DOM — and a wire drag in
  // flight with them (its grab holds the geometry of the drawing just replaced)
  currentWires = null;
  cancelWireDrag(false, true);
  lodTitlesDirty = true; // docs/08 R6: new titles, none fitted to its box yet
  const defs = el("defs", {});
  const hatch = el("pattern", {
    id: "hatch",
    width: "5",
    height: "5",
    patternTransform: "rotate(45)",
    patternUnits: "userSpaceOnUse",
  });
  hatch.append(el("line", { x1: "0", y1: "0", x2: "0", y2: "5" }));
  const arrow = el("marker", {
    id: "arrow",
    viewBox: "0 0 8 8",
    refX: "7",
    refY: "4",
    markerWidth: "8",
    markerHeight: "8",
    // FIXED size (not scaled with the wire thickness): otherwise the thick
    // interface wire makes a huge arrow, and on hover (thinner wire)
    // the arrow shrinks
    markerUnits: "userSpaceOnUse",
    orient: "auto-start-reverse",
  });
  arrow.append(el("path", { d: "M 0 0 L 8 4 L 0 8 z" }));
  defs.append(hatch, arrow);
  canvas.append(defs);
  viewport = el("g", { id: "viewport" });
  canvas.append(viewport);
  return viewport;
}

/** the height of the gap between the pin sections in the symbol view (docs/04) */
const SECTION_GAP = 18;
/** from a section's title (its baseline) down to the row of its first pin: the
 *  title is anchored to the group it NAMES, about twice as close to it as to
 *  the pin above */
const SECTION_TITLE_RISE = 13;

function draw(inst: Instance, pins: PinSpec[], layout: ElkNode): void {
  const ctx = layout.children?.[0];
  if (!ctx) {
    return;
  }
  const nodeW = ctx.width ?? 200;
  let nodeH = ctx.height ?? 100;
  const byId = new Map(pins.map((p) => [p.id, p]));

  // pin sections by role (docs/04): clock/reset are already grouped bottom-left
  // (buildPins). We make the grouping VISIBLE — gap + title — by moving the
  // clock/reset group down (ELK FIXED_ORDER does not leave a gap per-group) and
  // enlarging the box. Only in the symbol view and only when both sections exist
  const westPorts = (ctx.ports ?? [])
    .filter((p) => byId.get(p.id)?.side === "WEST")
    .sort((a, b) => (a.y ?? 0) - (b.y ?? 0));
  let sectionY = -1; // the baseline of the section's title
  for (let i = 1; i < westPorts.length; i++) {
    const prev = byId.get(westPorts[i - 1].id)?.section;
    const cur = byId.get(westPorts[i].id)?.section;
    if (prev === "signals" && cur === "clock/reset") {
      for (let j = i; j < westPorts.length; j++) {
        westPorts[j].y = (westPorts[j].y ?? 0) + SECTION_GAP;
      }
      const first = westPorts[i];
      sectionY = (first.y ?? 0) + (first.height ?? 0) / 2 - SECTION_TITLE_RISE;
      nodeH += SECTION_GAP;
      break;
    }
  }

  const vp = resetCanvas();
  const node = el("g", { class: "node" });
  node.dataset.id = inst.path;
  node.append(
    el("rect", {
      class: "module-box",
      x: "0", y: "0", rx: "3",
      width: String(nodeW), height: String(nodeH),
    }),
    el(
      "text",
      { class: "module-name", x: String(nodeW / 2), y: "19" },
      inst.module
    ),
    el(
      "title",
      {},
      `${inst.module} — ${inst.path}\n` +
        (hasSchematic(state.model, inst.path)
          ? "double-click: schematic; Ctrl+double-click: source"
          : "double-click: module source")
    )
  );
  vp.append(node);

  // the title of the pin section (role, docs/04): only when the clock/reset
  // group was separated by a gap (sectionY >= 0). NO rule across the box: the
  // grouping is a WEST-column concept, so a full-width line carries no meaning
  // on the east half and strikes through the right-anchored output labels
  // (`[7:0]out1_data`). The gap plus this caption carry the grouping alone.
  if (sectionY >= 0) {
    node.append(
      el(
        "text",
        { class: "sym-section", x: "10", y: String(sectionY) },
        "clock / reset"
      )
    );
    // the top section (signals) is implicit through contrast with the
    // clock/reset label below the divider — we do not label it separately (it would compete with
    // the module name when the first pin is at the top)
  }

  // the overlay is applied only when the configuration targets the displayed module
  const ov =
    state.overlay && state.overlay.dut === inst.module ? state.overlay : null;
  const pinAgent = new Map<string, number>();
  ov?.agents.forEach((a) => a.pins.forEach((p) => pinAgent.set(p, a.color)));

  for (const port of ctx.ports ?? []) {
    const spec = byId.get(port.id);
    if (!spec) {
      continue;
    }
    const py = (port.y ?? 0) + (port.height ?? 0) / 2;
    const deco: PinDeco | undefined = ov
      ? { color: pinAgent.get(spec.name), role: ov.roles[spec.name] }
      : undefined;
    node.append(drawPin(spec, nodeW, py, deco));
  }
  applySelectionClasses();
  applyStatusBadges();
  applyGenBadges();
  applyResultBadges(); // docs/08 R25
  refreshMinimap(); // the symbol has no minimap (it always fits) — removes it
}

// ------------------------------------------------------------ interaction

// docs/08 R6 — level of detail on zoom. Below `quickuvm.lodZoomThreshold` a
// multi-node view (the RTL schematic, the TB view) draws the overview: boxes,
// titles, wires, flags and badges; the pin labels, the compartment text and
// the inline widgets go (unreadable at that size, and most of the drawing
// cost). It is ONE attribute on the root `<svg>` and CSS rules behind it
// (media/webview.css): no re-layout, no re-render, so the boxes do not move
// when the level changes. The symbol view is exempt: it is nothing BUT its pin
// labels, and it always fits the window.
let lod: Lod = "full";
/** the layout key `lod` was decided for: the hysteresis is PER VIEW */
let lodKey: string | undefined;
/** the titles of the current DOM have not been fitted to their boxes yet */
let lodTitlesDirty = true;

function updateLod(): void {
  // the hysteresis band remembers which side the zoom came from — in THIS
  // view. Carried over from another view, a zoom inside the band drew the
  // overview or full detail depending on where the user had been before
  const key = layoutKey();
  const prev: Lod = key === lodKey ? lod : "full";
  lodKey = key;
  const next: Lod =
    state.mode === "symbol" ? "full" : lodFor(state.k, prev, uiConfig.lodThreshold);
  const flipped = canvas.getAttribute("data-lod") !== next;
  if (next !== lod || flipped) {
    lod = next;
    canvas.setAttribute("data-lod", next);
    lodTitlesDirty = true;
  }
  if (flipped && viewport?.hasChildNodes()) {
    // what is MEASURED from the DOM depends on the level (a hidden label is
    // not in a box's bounds, a hidden glyph measures zero): redo it on a
    // change, or the badges sit beside their boxes and the chip signs stay
    // off-centre until the next render
    applyStatusBadges();
    applyGenBadges();
    applyResultBadges(); // docs/08 R25
    if (state.mode === "schematic") {
      centerChipSigns(canvas);
    }
  }
  if (lod === "low" && lodTitlesDirty) {
    applyLodTitles();
  }
}

/** At the overview level a box's title is enlarged until it fills the box and
 *  moved to its centre (the compartments are hidden, so the room is free) —
 *  Houdini's "Large" badge. Measured once per DOM (a render) and per switch to
 *  the overview, never per pan/zoom frame; the transform itself is applied by
 *  CSS, only under `data-lod="low"`, through a variable on the title. */
function applyLodTitles(): void {
  lodTitlesDirty = false;
  canvas
    .querySelectorAll<SVGTextElement>(".tbnode > .tb-name, .inode > .inode-name")
    .forEach((t) => {
      const id = (t.parentElement as unknown as SVGElement | null)?.dataset.id;
      const box = id ? rectOf(id) : null; // a hover preview's boxes have no id: left alone
      if (!box) {
        return;
      }
      const bb = t.getBBox(); // the text's own box: its CSS transform is not in it
      const { scale, dy } = titleUpscale(
        { y: bb.y, w: bb.width, h: bb.height },
        { w: box.w, h: box.h }
      );
      t.style.setProperty(
        "--lod-title",
        scale === 1 ? "none" : `translate(0px, ${dy}px) scale(${scale})`
      );
    });
}

function applyTransform(): void {
  cancelRename(); // docs/08 R14: a fixed-position editor would detach from its title
  placeAnnotEditor(); // docs/08 R21: the note / title field follows the camera
  viewport?.setAttribute(
    "transform",
    `translate(${state.tx},${state.ty}) scale(${state.k})`
  );
  updateLod(); // docs/08 R6: the level of detail follows the zoom
  updateMinimap();
  positionNodeTools(); // docs/08 R1: the "+" strip rides along with its node
  repositionCard(); // docs/08 R15: a pinned card follows its box — AFTER the new transform
}

interface Bounds {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** the content bounds at the last render (for fit) */
let contentBounds: Bounds = { x: 0, y: 0, w: 200, h: 100 };

/** the rectangle that encloses all the layout's nodes (after drags,
 *  the content can exceed the initial ELK rectangle, including toward negatives) */
function layoutBounds(layout: ElkNode): Bounds {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of layout.children ?? []) {
    const x = c.x ?? 0;
    const y = c.y ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + (c.width ?? 0));
    maxY = Math.max(maxY, y + (c.height ?? 0));
  }
  if (minX === Infinity) {
    return { x: 0, y: 0, w: layout.width ?? 200, h: layout.height ?? 100 };
  }
  return { x: minX, y: minY, w: maxX - minX, h: maxY - minY };
}

/** the last known dimension of the canvas (for keeping the center) */
let lastVW = 0;
let lastVH = 0;

/** the current camera is an automatic fit (recomputed on resize),
 *  not a user one (pan/zoom/persisted camera) */
let autoCam = true;

function fit(b: Bounds): void {
  const vw = canvas.clientWidth || 800;
  const vh = canvas.clientHeight || 600;
  const margin = 2 * STUB + 40;
  state.k = Math.min(vw / (b.w + margin), vh / (b.h + margin), 1.5);
  state.tx = (vw - b.w * state.k) / 2 - b.x * state.k;
  state.ty = (vh - b.h * state.k) / 2 - b.y * state.k;
  lastVW = vw;
  lastVH = vh;
  autoCam = true;
  applyTransform();
}

/** fits the diagram into the window (the F key / the button in the header);
 *  the resulting camera is persisted as with any pan/zoom */
function fitView(): void {
  if (state.mode === "schematic" && currentLayout) {
    contentBounds = withAnnotBounds(layoutBounds(currentLayout)); // the drags moved the world
  } else if (state.mode === "tb" && currentTbLayout) {
    contentBounds = withAnnotBounds(tbBounds(currentTbLayout)); // same: the positions from drag/seeds
  }
  fit(contentBounds);
  scheduleCameraSave();
}

function postSelection(): void {
  post({ v: 1, type: "select/changed", ids: [...state.selection] });
}

// ------------------------------------------------------------------ minimap

// The overview navigator (docs/04): a thumbnail of the scene in a corner + the rectangle
// of the visible area; click/drag on it moves the camera. The thumbnail is a LIVE COPY through
// <use href="#viewport"> — zero re-rendering, any change (drag, selection,
// guides) appears instantly; the transform U = M ∘ V⁻¹ (minimap.ts, pure, tested in
// test:minimap) cancels the copied camera and brings the world to the minimap's scale.
// Only in the schematic views (RTL + TB) — the symbol always fits. Session state
// (like the camera), the M key toggles it.
const MM_W = 180;
const MM_H = 120;
const MM_PAD = 8;
const MM_MARGIN = 12;
let minimapOn = true;
let mmLayout: MmLayout | null = null;
/** the position of the minimap's corner in the canvas (for client->local at the pointer) */
let mmPos = { x: 0, y: 0 };
let mmDragging = false;

/** camera jump/pan from the pointer position on the minimap */
function mmJump(e: PointerEvent): void {
  if (!mmLayout) {
    return;
  }
  const cb = canvas.getBoundingClientRect();
  const cam = cameraForMinimapPoint(
    mmLayout,
    e.clientX - cb.left - mmPos.x,
    e.clientY - cb.top - mmPos.y,
    state.k,
    canvas.clientWidth || 800,
    canvas.clientHeight || 600
  );
  state.tx = cam.tx;
  state.ty = cam.ty;
  autoCam = false; // the camera is now the user's
  applyTransform();
  scheduleCameraSave();
}

/** CHEAP per-frame update (called from applyTransform): the transform
 *  of the <use> copy + the view rectangle; the geometry from minimap.ts (pure) */
function updateMinimap(): void {
  if (!mmLayout) {
    return;
  }
  const g = canvas.querySelector<SVGGElement>("#minimap");
  if (!g) {
    return;
  }
  const vw = canvas.clientWidth || 800;
  const vh = canvas.clientHeight || 600;
  // the auto-correction of the anchoring: refreshMinimap can run with the canvas still
  // hidden (the welcome screen, clientWidth=0 -> fallback); since the camera is
  // applied after the canvas becomes visible, the first pass through here sees
  // the real dimension and moves the minimap into the correct corner
  const px = vw - MM_W - MM_MARGIN;
  const py = vh - MM_H - MM_MARGIN;
  if (px !== mmPos.x || py !== mmPos.y) {
    mmPos = { x: px, y: py };
    g.setAttribute("transform", `translate(${px},${py})`);
  }
  g.querySelector<SVGGElement>(".mm-scale")?.setAttribute(
    "transform",
    minimapUseTransform(mmLayout, state)
  );
  const vr = minimapViewRect(mmLayout, state, vw, vh);
  const r = g.querySelector<SVGRectElement>(".mm-view");
  if (r) {
    r.setAttribute("x", String(vr.x));
    r.setAttribute("y", String(vr.y));
    r.setAttribute("width", String(Math.max(vr.w, 0)));
    r.setAttribute("height", String(Math.max(vr.h, 0)));
  }
}

/** (re)builds the minimap: after each render (resetCanvas empties
 *  the canvas), at drag-end/undo (the world bounds moved), at resize
 *  (repositioning in the corner) and at toggle (the M key). Outside the schematic views
 *  or without content, removes it. */
function refreshMinimap(): void {
  const old = canvas.querySelector<SVGGElement>("#minimap");
  const b = !minimapOn || !viewport
    ? null
    : state.mode === "tb"
      ? currentTbLayout && tbBounds(currentTbLayout)
      : state.mode === "schematic"
        ? currentLayout && layoutBounds(currentLayout)
        : null;
  if (!b || b.w <= 0 || b.h <= 0) {
    mmLayout = null;
    mmDragging = false; // the element that owned the gesture disappears
    old?.remove();
    return;
  }
  mmLayout = minimapLayout(b, MM_W, MM_H, MM_PAD);
  mmPos = {
    x: (canvas.clientWidth || 800) - MM_W - MM_MARGIN,
    y: (canvas.clientHeight || 600) - MM_H - MM_MARGIN,
  };
  let g = old;
  if (!g) {
    // reconstruction from scratch (resetCanvas deleted the minimap): the old hit
    // rect — the only one that reset the flag on pointerup — no longer exists, so
    // a minimap drag interrupted by re-rendering is cancelled here (the
    // adversarial review of the minimap: otherwise the buttonless hover pans the camera)
    mmDragging = false;
    g = el("g", { id: "minimap" });
    const clip = el("clipPath", { id: "mm-clip" });
    clip.append(
      el("rect", {
        x: "0", y: "0", width: String(MM_W), height: String(MM_H), rx: "4",
      })
    );
    const content = el("g", {
      class: "mm-content",
      "clip-path": "url(#mm-clip)",
    });
    const scale = el("g", { class: "mm-scale" });
    scale.append(el("use", { href: "#viewport" }));
    content.append(scale, el("rect", { class: "mm-view" }));
    const hit = el("rect", {
      class: "mm-hit",
      x: "0", y: "0", width: String(MM_W), height: String(MM_H),
    });
    // the gestures on the minimap do NOT reach the canvas (otherwise pointerdown would start
    // the lasso, and the click after it would clear the selection)
    hit.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) {
        return;
      }
      e.stopPropagation();
      e.preventDefault();
      mmDragging = true;
      mmJump(e); // the jump first — the capture can throw (expired pointer)
      try {
        hit.setPointerCapture(e.pointerId);
      } catch {
        // without capture, the pan works as long as the pointer stays on the minimap
      }
    });
    hit.addEventListener("pointermove", (e) => {
      if (mmDragging) {
        e.stopPropagation();
        mmJump(e);
      }
    });
    hit.addEventListener("pointerup", (e) => {
      // stopPropagation ONLY when the gesture is the minimap's: a sub-threshold
      // canvas gesture (lasso/drag < DRAG_MIN, still without capture) released over
      // the minimap must reach the canvas cleanup, otherwise a ghost
      // marquee/drag remains (the adversarial review of the minimap)
      if (mmDragging) {
        mmDragging = false;
        e.stopPropagation();
      }
    });
    // the cancellation paths reset the flag only on their own pointerup: without
    // these, a pointercancel (touch/pen) or the loss of capture left
    // mmDragging stuck true -> buttonless hover pans the camera (the
    // adversarial review of the minimap)
    hit.addEventListener("pointercancel", () => {
      mmDragging = false;
    });
    hit.addEventListener("lostpointercapture", () => {
      mmDragging = false;
    });
    hit.addEventListener("click", (e) => e.stopPropagation());
    hit.addEventListener("dblclick", (e) => e.stopPropagation());
    hit.append(el("title", {}, "Overview — click or drag to move the view (M toggles)"));
    g.append(
      clip,
      el("rect", {
        class: "mm-bg",
        x: "0", y: "0", width: String(MM_W), height: String(MM_H), rx: "4",
      }),
      content,
      hit
    );
  }
  // (re)attach at the end: the render re-creates the viewport under it, and the minimap
  // must stay ABOVE the content
  canvas.append(g);
  g.setAttribute("transform", `translate(${mmPos.x},${mmPos.y})`);
  updateMinimap();
}

// --------------------------------------------------------------- export SVG

/** the properties inlined at export: the webview's CSS is external and
 *  themed through var(--vscode-*) — it does not travel with the file */
const EXPORT_PROPS = [
  "fill", "fill-opacity", "stroke", "stroke-width", "stroke-dasharray",
  "stroke-linecap", "stroke-linejoin", "stroke-opacity", "opacity",
  "font-family", "font-size", "font-weight", "font-style",
  "text-anchor", "dominant-baseline", "letter-spacing", "visibility",
  // pure-CSS markings of the texts: the TB titles (uppercase) and the ignored
  // ports (line-through) — if omitted, the export differs visibly from the screen
  "text-transform", "text-decoration",
] as const;

/**
 * Serializes the current view as a STANDALONE SVG and sends it to the host
 * (export/result, docs/05): the COMPUTED styles are inlined (the current
 * theme's colors are baked into the file), the session camera is replaced with a
 * viewBox on the content, and the theme's background is baked into a rect (a
 * transparent export is illegible on a white/black background). The styles are read on the CLONE
 * attached off-screen, NOT on the original: the clone has no `.selected` (stripped) and
 * is not under the pointer, so `:hover`/`:selected` are not baked into the export.
 */
function exportSvg(): void {
  // the welcome screen stays VISIBLE over a viewport possibly populated
  // by a previous view (render() does not empty it) — the gate is taken by
  // the overlay, not just by the DOM (a real regression caught in manual
  // validation: exporting from welcome opened the save dialog). Under a BANNER,
  // the export stays allowed: underneath is the last valid drawing (invariant 5)
  if (!viewport || !viewport.hasChildNodes() || !empty.hidden) {
    post({ v: 1, type: "export/result", viewId: state.viewId ?? "", svg: "" });
    return;
  }
  const MARGIN = 16;
  // the content's bbox in world space (getBBox ignores the viewport's
  // own transform = exactly the camera we are discarding)
  // docs/08 R6 — the export always carries full detail: the bounds are taken
  // with the overview level lifted (its hidden labels count), and the clone
  // loses the canvas id, so no `#canvas[data-lod]` rule reaches it
  const lodAttr = canvas.getAttribute("data-lod");
  canvas.removeAttribute("data-lod");
  const bb = viewport.getBBox();
  if (lodAttr) {
    canvas.setAttribute("data-lod", lodAttr);
  }
  const clone = canvas.cloneNode(true) as SVGSVGElement;
  clone.removeAttribute("data-lod");
  clone.querySelectorAll(".selected").forEach((n) =>
    n.classList.remove("selected")
  );
  // the cross-probing halo is session state, not content: without it, the yellow
  // would be baked permanently into the file (the adversarial review of the synchronization)
  clone.querySelectorAll(".xprobe").forEach((n) =>
    n.classList.remove("xprobe")
  );
  // the status badges are a session diagnostic, not content (docs/05)
  clone.querySelectorAll(".status-badge").forEach((n) => n.remove());
  // docs/04 level 3 — the wide hit strokes under the wires are interaction, not drawing
  clone.querySelectorAll(".wire-hit").forEach((n) => n.remove());
  clone.querySelectorAll(".test-pick").forEach((n) => n.remove()); // a control
  // docs/08 R25 — nor are the simulation results (they are as old as their files)
  clone.querySelectorAll(".result-badge").forEach((n) => n.remove());
  clone
    .querySelectorAll(".res-fatal, .res-error, .res-warning")
    .forEach((n) => n.classList.remove("res-fatal", "res-error", "res-warning"));
  clone.classList.remove("res-stale");
  // docs/08 R23 — "the export shows what the view shows": a hidden element is
  // `display: none` on screen, and `display` is not an inlined property — left
  // in the clone it was drawn in the file, outside the bounds taken above
  clone.querySelectorAll(".f-hide").forEach((n) => n.remove());
  clone.removeAttribute("id"); // no `#canvas` rules + no duplicate id
  // attach off-screen: the styles resolve from the stylesheet WITHOUT :hover
  // (the pointer is on the real UI, not on the clone) and without :selected (stripped)
  clone.style.position = "absolute";
  clone.style.left = "-100000px";
  clone.style.top = "0";
  document.body.append(clone);
  // the colors from color-mix are computed as `color(srgb r g b / a)` — CSS
  // Color 4 syntax, which external SVG tools (Inkscape, PDF converters) may
  // not parse; they are normalized to classic rgba()
  const legacyColor = (v: string): string =>
    v.replace(
      /color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)(?: \/ ([\d.]+))?\)/g,
      (_m, r, g, b, a) => {
        const c = (x: string): number => Math.round(Number(x) * 255);
        return a === undefined
          ? `rgb(${c(r)}, ${c(g)}, ${c(b)})`
          : `rgba(${c(r)}, ${c(g)}, ${c(b)}, ${a})`;
      }
    );
  const nodes = clone.querySelectorAll<SVGElement>("*");
  const styles: string[] = [];
  for (const n of nodes) {
    const cs = getComputedStyle(n); // read (no mutations between reads)
    let style = "";
    for (const p of EXPORT_PROPS) {
      const v = cs.getPropertyValue(p);
      if (v) {
        style += `${p}:${legacyColor(v)};`;
      }
    }
    styles.push(style);
  }
  nodes.forEach((n, i) => n.setAttribute("style", styles[i])); // write
  clone.remove();
  clone.removeAttribute("style"); // remove the off-screen positioning

  clone.querySelector<SVGGElement>("#viewport")?.removeAttribute("transform");
  // the minimap is UI chrome (navigator), not content — it does not go into the export
  clone.querySelector<SVGGElement>("#minimap")?.remove();
  clone.querySelector<SVGGElement>(".tb-preview")?.remove(); // docs/08 R18: a hover preview is not content
  clone.setAttribute("xmlns", SVG_NS);
  const w = Math.ceil(bb.width + 2 * MARGIN);
  const hh = Math.ceil(bb.height + 2 * MARGIN);
  clone.setAttribute("viewBox", `${bb.x - MARGIN} ${bb.y - MARGIN} ${w} ${hh}`);
  clone.setAttribute("width", String(w));
  clone.setAttribute("height", String(hh));
  const bg = el("rect", {
    x: String(bb.x - MARGIN),
    y: String(bb.y - MARGIN),
    width: String(w),
    height: String(hh),
    fill: getComputedStyle(document.body).backgroundColor,
  });
  clone.insertBefore(bg, clone.firstChild);
  const svg =
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    new XMLSerializer().serializeToString(clone);
  post({ v: 1, type: "export/result", viewId: state.viewId ?? "", svg });
}

// --- the quick-uvm status decorations (docs/05): the model<->YAML validations as
// badges on elements + the result of the last generate as a chip in the header;
// the mapping onto the current view's ids is pure (statusIdsRtl/Tb, src/status.ts)
let statusDecos: StatusDeco[] = [];
// docs/07 line 1 — the generation state of the TB elements, badged on the diagram
// node with the SAME vocabulary as the tree: ● unsaved, U not generated, M stale
let genUnsaved = new Set<string>();
let genMissing = new Set<string>();
let genStale = new Set<string>();
let genStatus: GenerateStatus | null = null;

/** ⚠/✕ badge in the top-right corner of each targeted element, with the messages in
 *  the tooltip; idempotent (removes the old badges), run after each render
 *  and at status/decorations */
/** docs/08 R3 — the current view's element statuses (badge, context menu and
 *  the problems list read the SAME map, so none of them can disagree) */
let statusByElement: Map<string, ElementStatus> = new Map();

/** What a corner badge sits on: the block's own rectangle, not its group, whose
 *  extent includes the port labels drawn outside it. A pin has no rectangle. */
function badgeBox(g: SVGGraphicsElement): DOMRect {
  return (
    g.querySelector<SVGGraphicsElement>(":scope > .tb-box, :scope > .module-box") ?? g
  ).getBBox();
}

/** Every drawn element with an id except the WIRES: a wire carries the id of the
 *  component it leaves from (its net), and would show the component's badge again. */
const BADGED = "[data-id]:not([data-edge])";

function applyStatusBadges(): void {
  renderNodeTools(); // docs/08 R1: every render rebuilds the DOM the strip is anchored to
  canvas.querySelectorAll(".status-badge").forEach((b) => b.remove());
  if (!statusDecos.length) {
    statusByElement = new Map();
    return;
  }
  let map: Map<string, ElementStatus>;
  if (state.mode === "tb") {
    map = statusIdsTb(
      statusDecos,
      new Set([
        ...(currentTbScene?.nodes ?? []).map((n) => n.id),
        ...(currentTbScene?.test ? [currentTbScene.test.id] : []),
      ])
    );
  } else {
    const byPath = instModuleByPath();
    map = statusIdsRtl(statusDecos, {
      viewModule:
        state.mode === "schematic"
          ? currentScene?.module ?? null
          : byPath.get(state.viewId ?? "") ?? null,
      dut: state.overlay?.dut ?? null,
      nodes:
        state.mode === "schematic"
          ? (currentScene?.nodes ?? []).map((n) => ({
              id: n.id,
              module: byPath.get(n.instPath ?? n.memberPaths?.[0] ?? "") ?? "",
            }))
          : [],
    });
  }
  statusByElement = map;
  canvas.querySelectorAll<SVGGraphicsElement>(BADGED).forEach((g) => {
    const st = map.get(g.dataset.id ?? "");
    if (!st) {
      return;
    }
    let bb: DOMRect;
    try {
      bb = badgeBox(g);
    } catch {
      return; // element still unattached/invisible
    }
    const cx = bb.x + bb.width;
    const cy = bb.y;
    const badge = el("g", { class: `status-badge sev-${st.severity}` });
    badge.append(
      // docs/08 R3 — an invisible, larger hit area: a 14px badge is a hard target
      // for a click (Figma's hit-area lesson); the visible circle stays small
      el("circle", { class: "hit", cx: String(cx), cy: String(cy), r: "12" }),
      el("circle", { cx: String(cx), cy: String(cy), r: "7" }),
      el(
        "text",
        { x: String(cx), y: String(cy + 3.5), "text-anchor": "middle" },
        st.severity === "error" ? "✕" : "!"
      ),
      el("title", {}, st.messages.join("\n"))
    );
    // docs/08 R3 — the badge is the wrench: click = the problems + their repairs
    // (Cameo's yellow element with a solver on its toolbar). stopPropagation so the
    // press is not a drag start / selection click on the node underneath.
    const eid = g.dataset.id ?? "";
    badge.addEventListener("pointerdown", (ev) => {
      ev.stopPropagation();
      ev.preventDefault();
      openCtxMenu(ev.clientX, ev.clientY, problemItems(eid));
    });
    g.append(badge);
  });
}

// --- simulation results on the blocks (docs/08 R25) -------------------------
//
// What the last regression left on disk, projected onto the level on screen
// (`levelResults`, pure — src/results.ts): an error count at a block's
// bottom-right corner, with its outline in the severity's colour; a coverage
// figure at the bottom-left of the blocks that have one (a collector, the DUT);
// the runs' verdicts in the header. The extension READS these — it runs no
// simulator — so everything here is as old as the files: `stale` (the
// configuration changed after the runs) dims the badges and is said on the chip.

/** the results of the blocks on screen, by node id (also read by the filters:
 *  a block with a failing result is never hidden) */
let resultByNode: Record<string, NodeResult> = {};
/** what was reported and has no block on this level (the header says it) */
let resultElsewhere: NodeResult | null = null;
/** the host sends `results/full` to this surface (the panel does, the per-file
 *  editor does not): only then are the results commands offered */
let resultsKnown = false;

function resultPill(
  cls: string,
  x: number,
  y: number,
  anchor: "start" | "end",
  text: string,
  title: string
): SVGGElement {
  // 10px monospace: about 6px a character; the signs are a little wider
  const w = Math.round(text.length * 6.1) + 12;
  const x0 = anchor === "end" ? x - w + 8 : x - 8;
  const g = el("g", { class: `result-badge ${cls}` });
  g.append(
    el("rect", { x: String(x0), y: String(y - 8), width: String(w), height: "16", rx: "8" }),
    el("text", { x: String(x0 + w / 2), y: String(y + 3.5), "text-anchor": "middle" }, text),
    el("title", {}, title)
  );
  return g;
}

function applyResultBadges(): void {
  canvas.querySelectorAll(".result-badge").forEach((b) => b.remove());
  canvas
    .querySelectorAll(".res-fatal, .res-error, .res-warning")
    .forEach((g) => g.classList.remove("res-fatal", "res-error", "res-warning"));
  const r = state.results;
  canvas.classList.toggle("res-stale", Boolean(r?.stale));
  resultByNode = {};
  resultElsewhere = null;
  const scene = currentTbScene;
  if (state.mode !== "tb" || !scene || !r) {
    updateResultsChip();
    return;
  }
  const level = levelResults(r.snapshot, scene.focus, scene.nodes.map((n) => n.id));
  resultByNode = level.nodes;
  resultElsewhere = level.elsewhere;
  const staleNote = r.stale ? "\n(stale: the configuration changed after these runs)" : "";
  const covNote = r.covStale
    ? "\n(old coverage: the summary is older than the runs or the configuration)"
    : "";
  canvas.querySelectorAll<SVGGraphicsElement>(".tbnode[data-id]").forEach((g) => {
    const id = g.dataset.id ?? "";
    const res = resultByNode[id];
    if (!res) {
      return;
    }
    let bb: DOMRect;
    try {
      bb = (g.querySelector<SVGGraphicsElement>(".tb-box") ?? g).getBBox();
    } catch {
      return; // not attached / not drawn yet
    }
    const worst = worstOfNode(res);
    if (worst) {
      g.classList.add(`res-${worst}`);
      const badge = resultPill(
        `res-count sev-${worst}`,
        bb.x + bb.width,
        bb.y + bb.height,
        "end",
        countLabel(res), // failures first: errors, not the warnings beside them
        res.messages.map(messageLine).join("\n") + staleNote
      );
      // the badge is the way in (R3's wrench): the messages, each opening the
      // line that raised it, and the report. Not a drag start, not a selection.
      badge.addEventListener("pointerdown", (ev) => {
        ev.stopPropagation();
        ev.preventDefault();
        openCtxMenu(ev.clientX, ev.clientY, resultItems(res));
      });
      // …and the click that follows must not reach the block: it selected it,
      // and the selection's outline then replaced the severity's (review)
      badge.addEventListener("click", (ev) => ev.stopPropagation());
      g.append(badge);
    }
    if (res.coverage.length) {
      // the figures must fit the block they are about: a three-figure pill on
      // a narrow DUT box ran across the gap onto the next block (review). The
      // first wording that fits: full, rounded and short, the lowest alone.
      const pct = (f: { pct: number }): string => `${Math.round(f.pct)}%`;
      const lowest = [...res.coverage].sort((a, b) => a.pct - b.pct)[0];
      const wordings = [
        res.coverage.map((f) => `${f.label} ${pct(f)}`).join(" · "),
        res.coverage.map((f) => `${f.label[0]} ${pct(f)}`).join(" "),
        `${lowest.label} ${pct(lowest)}${res.coverage.length > 1 ? " …" : ""}`,
      ];
      const fits = (t: string): boolean => Math.round(t.length * 6.1) + 12 <= bb.width + 16;
      g.append(
        resultPill(
          `res-cov${r.covStale ? " cov-stale" : ""}`,
          bb.x,
          bb.y + bb.height,
          "start",
          wordings.find(fits) ?? wordings[wordings.length - 1],
          res.coverage
            .map(
              (f) =>
                `${f.label}: ${f.pct}%` +
                (f.covered !== null && f.total !== null ? ` (${f.covered}/${f.total})` : "")
            )
            .join("\n") +
            staleNote +
            covNote
        )
      );
    }
  });
  updateResultsChip();
}

/** the menu of a result badge: its messages (each opens its source line), what their runs
 *  were configured with, the report */
function resultItems(res: NodeResult): CtxItem[] {
  const clip = (t: string): string => (t.length > 96 ? `${t.slice(0, 95)}…` : t);
  const items: CtxItem[] = res.messages.map((m) => {
    const file = m.file;
    return file
      ? {
          label: clip(messageLine(m)),
          action: () => postAction("openResultSource", { file, line: m.line }),
        }
      : { label: clip(messageLine(m)), action: () => undefined, info: true };
  });
  const shown = res.messages.reduce((n, m) => n + m.count, 0);
  const all = res.fatals + res.errors + res.warnings;
  if (all > shown) {
    items.push({ label: `… and ${all - shown} more (see the report)`, action: () => undefined, info: true });
  }
  // the configuration fields those runs were built with, where they are not the defaults
  for (const label of state.results ? messageRunRows(state.results.snapshot, res.messages) : []) {
    items.push({ label, action: () => undefined, info: true });
  }
  items.push({ label: "Open the results report", action: () => postAction("showResults", {}) });
  return items;
}

/** the header's verdicts: present while there are results to show (TB view only) */
function updateResultsChip(): void {
  head.querySelectorAll(".results-chip").forEach((c) => c.remove());
  const tgl = head.querySelector(".mode-toggle");
  const r = state.results;
  if (!tgl || !r || state.mode !== "tb") {
    return;
  }
  const c = resultsChip(r.snapshot, r.stale);
  const chip = h("button", `results-chip tone-${c.tone}${r.stale ? " stale" : ""}`, c.text);
  chip.title = resultsTitle(r.snapshot, {
    when: r.at !== null ? new Date(r.at).toLocaleString() : null,
    stale: r.stale,
    covStale: r.covStale,
    unparsed: r.unparsed,
  });
  chip.addEventListener("click", () => postAction("showResults", {}));
  // what was reported and has no block on THIS level (the env's own reports
  // at the env level, the rest of the bench inside an agent): a level must
  // never look clean because its problems are drawn elsewhere
  const e = resultElsewhere;
  if (e) {
    const worst = worstOfNode(e) ?? "warning";
    const more = h(
      "button",
      `results-chip elsewhere sev-${worst}${r.stale ? " stale" : ""}`,
      `${countLabel(e)} not on this level`
    );
    more.title =
      "Reported by parts of the bench that have no block on this level:\n" +
      e.messages.map(messageLine).join("\n") +
      "\nClick for the report.";
    more.addEventListener("click", () => postAction("showResults", {}));
    tgl.prepend(more);
  }
  tgl.prepend(chip);
}

/** docs/07 line 1 — the generation-state badge on a TB node, in the same vocabulary
 *  as the tree: ● unsaved (green), U not generated (amber), M stale (blue).
 *  Top-LEFT corner, so it never collides with the status badge (top-right).
 *  TB mode only; idempotent; run with applyStatusBadges. */
function applyGenBadges(): void {
  canvas.querySelectorAll(".gen-badge").forEach((b) => b.remove());
  if (
    state.mode !== "tb" ||
    (!genUnsaved.size && !genMissing.size && !genStale.size)
  ) {
    return;
  }
  canvas.querySelectorAll<SVGGraphicsElement>(BADGED).forEach((g) => {
    const id = g.dataset.id ?? "";
    const st = boxGenState(id, state.tbFocus, {
      unsaved: genUnsaved,
      missing: genMissing,
      stale: genStale,
    });
    if (!st) {
      return;
    }
    const { kind, subject } = st;
    let bb: DOMRect;
    try {
      bb = badgeBox(g);
    } catch {
      return;
    }
    const badge = el("g", { class: `gen-badge gen-${kind}` });
    badge.append(
      el("circle", { cx: String(bb.x), cy: String(bb.y), r: "7" }),
      el(
        "text",
        { x: String(bb.x), y: String(bb.y + 3.5), "text-anchor": "middle" },
        kind === "unsaved" ? "●" : kind === "missing" ? "U" : "M"
      ),
      el(
        "title",
        {},
        (subject === "env" ? "In the environment: " : "") +
          (kind === "unsaved"
            ? "New — not saved to the configuration yet"
            : kind === "missing"
              ? "Not generated — run Generate Testbench"
              : "Modified — Generate Testbench would change its files")
      )
    );
    g.append(badge);
  });
}

/** the status chip of the last "Generate testbench" from the header (docs/05);
 *  idempotent, run by both headers and at status/decorations */
function updateGenChip(): void {
  head.querySelector(".gen-chip")?.remove();
  const tgl = head.querySelector(".mode-toggle");
  // the code is behind: said on EVERY level and in the design views, whatever block
  // it is about (docs/07) — unless the last run failed, which comes first
  const behind = genMissing.size ? "U" : genStale.size ? "M" : null;
  if (tgl && behind && genStatus?.ok !== false) {
    const chip = h("span", `gen-chip gen-behind-${behind}`, `${behind} generate`);
    // named: a file no block of this level owns (an agent's interface) has only this
    const what = [...(behind === "U" ? genMissing : genStale)]
      .filter((id) => !id.includes(":u."))
      .map((id) => id.replace(/^(\w+):/, "$1 "));
    chip.title =
      (behind === "U"
        ? "Some of the testbench is not generated yet"
        : "The generated testbench is behind the saved configuration") +
      ` — run Generate Testbench\n${what.join(", ")}`;
    tgl.prepend(chip);
    return;
  }
  if (!tgl || !genStatus) {
    return;
  }
  const s = genStatus;
  const chip = h(
    "span",
    `gen-chip ${s.ok ? "gen-ok" : "gen-fail"}`,
    s.ok ? "✓ generate" : "✕ generate"
  );
  chip.title =
    (s.ok
      ? "quick-uvm generate succeeded"
      : `quick-uvm generate failed (exit ${s.code})` +
        (s.detail ? `\n${s.detail}` : "")) + `\n${s.at}`;
  tgl.prepend(chip);
}

// --- cross-probing editor->diagram (docs/05): the .xprobe halo, DISTINCT from
// selection — the targets come through probe/highlight, the mapping onto the
// current view's ids is pure (probeIds, src/locmap.ts)
let probeTargets: XprobeTarget[] = [];

/** path->module map, memoized on the model reference: probeCtx runs in
 *  applySelectionClasses (and at lasso, per pointermove) — reconstruction per
 *  call would be O(instances) on each mouse move with the halo active */
let instModuleCache: { model: ProjectModel | undefined; map: Map<string, string> } = {
  model: undefined,
  map: new Map(),
};
function instModuleByPath(): Map<string, string> {
  if (instModuleCache.model !== state.model) {
    instModuleCache = {
      model: state.model,
      map: new Map(
        (state.model?.instances ?? []).map((i) => [i.path, i.module])
      ),
    };
  }
  return instModuleCache.map;
}

/** the current view's context for probeIds; the module of the nodes is taken from
 *  the model (SceneNode does not carry it separately from the subtitle) */
function probeCtx(): ProbeViewCtx {
  const byPath = instModuleByPath();
  if (state.mode === "schematic" && currentScene) {
    return {
      mode: "schematic",
      viewId: state.viewId ?? "",
      viewModule: currentScene.module,
      nodes: currentScene.nodes.map((n) => ({
        id: n.id,
        instPath: n.instPath,
        module:
          byPath.get(n.instPath ?? n.memberPaths?.[0] ?? "") ?? "",
        memberPaths: n.memberPaths,
      })),
    };
  }
  return {
    mode: state.mode,
    viewId: state.viewId ?? "",
    viewModule: byPath.get(state.viewId ?? "") ?? null,
    nodes: [],
  };
}

function applySelectionClasses(): void {
  // the sequence a test starts is the test's: selecting the one selects the other
  const test = state.mode === "tb" ? currentTbScene?.test : null;
  if (test && state.selection.size === 1 && state.selection.has(STIMULUS_ID)) {
    state.selection = new Set([test.id]);
  }
  // docs/08 R23 — every selection path ends here (click, lasso, select-all,
  // Ctrl+F, a reveal from the tree): what a filter hides drops out of it
  for (const id of [...state.selection]) {
    if (hiddenByFilter(id)) {
      state.selection.delete(id);
    }
  }
  // the halo is recomputed here (no cached Set is kept): the function runs
  // after each render/navigation, so the mapping always follows the current scene
  // docs/08 R4 — the YAML caret's target (`kind: "tb"`) maps straight onto the
  // TB node id when that node is on the current level; the SV targets go
  // through probeIds as before (they never touch the TB view)
  const tbTargets = probeTargets.filter((t) => t.kind === "tb");
  const svTargets = probeTargets.filter((t) => t.kind !== "tb");
  const probe = new Set(svTargets.length ? probeIds(svTargets, probeCtx()) : []);
  if (state.mode === "tb") {
    for (const t of tbTargets) {
      if (t.kind === "tb") {
        probe.add(t.id);
      }
    }
  }
  canvas.querySelectorAll<SVGElement>("[data-id]").forEach((g) => {
    g.classList.toggle("selected", state.selection.has(g.dataset.id ?? ""));
    g.classList.toggle("xprobe", probe.has(g.dataset.id ?? ""));
  });
  const box = canvas.querySelector(".test-back");
  box?.classList.toggle("selected", test ? state.selection.has(test.id) : false);
}

canvas.addEventListener("click", (e) => {
  if (suppressClick) {
    suppressClick = false;
    return;
  }
  // docs/08 R13 — an inline widget on a SELECTED box: toggle/cycle sends the host
  // action, a number opens a small editor. The CSS already lets the first click
  // through to the box (the widget takes no pointer events until selected), and
  // the second click of a double-click (e.detail > 1) is ignored — otherwise a
  // double-click toggled twice and drilled
  const widget = (e.target as Element).closest<SVGElement>(".tb-widget");
  if (
    widget &&
    state.mode === "tb" &&
    state.selection.has(widget.dataset.node ?? "") &&
    !e.ctrlKey &&
    !e.metaKey &&
    !e.shiftKey // a modifier click edits the SELECTION, never the field
  ) {
    if (e.detail <= 1) {
      activateWidget(widget);
    }
    return;
  }
  if ((e.target as Element).closest(".test-pick") && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
    openCtxMenu(e.clientX, e.clientY, testMenu());
    return;
  }
  const target = (e.target as Element).closest<SVGElement>("[data-id]");
  if (!target) {
    // Shift+click on the background / element without data-id (e.g. iface edge): cone
    // gesture — we do NOT clear the existing selection (otherwise a miss would erase the cone)
    if (!e.shiftKey && state.selection.size) {
      state.selection.clear();
      applySelectionClasses();
      postSelection();
      renderInspectorHere();
    }
    return;
  }
  const picked = target.dataset.id ?? "";
  // the sequence is its test's — but added to a selection of blocks it is a block
  const test = picked === STIMULUS_ID && state.mode === "tb" ? currentTbScene?.test : null;
  const adding = (e.ctrlKey || e.metaKey) && state.selection.size > 0;
  const id = test && !(adding && !state.selection.has(test.id)) ? test.id : picked;
  if (e.shiftKey && state.mode === "schematic" && currentScene) {
    // the connectivity cone (docs/04, phase 4): Shift+click = everything driven
    // by the element (downstream); Shift+Alt+click = everything that drives it (upstream).
    // coneOf classifies the id (node/flag, net name, or pin) — a click on the
    // interior of a pin starts from its nets, not from a nonexistent net
    const cone = coneOf(currentScene, id, e.altKey ? "up" : "down");
    if (cone) {
      state.selection = cone;
      applySelectionClasses();
      postSelection();
      renderInspectorHere();
    }
    return; // Shift is always a cone gesture; an unrecognized id => the selection stays
  }
  if (e.ctrlKey || e.metaKey) {
    if (!state.selection.delete(id)) {
      state.selection.add(id);
    }
  } else {
    state.selection.clear();
    state.selection.add(id);
  }
  applySelectionClasses();
  postSelection();
  renderInspectorHere();
});

// cross-probing on hover (phase 4, docs/05): after a short dwell on a
// pin in the RTL views, the host reveals the port declaration in the
// ALREADY visible editors (non-intrusive: it does not open tabs, does not steal focus; the
// quickuvm.hoverCrossProbe setting turns it off in the host). The full jump = double-click.
let hoverTimer: ReturnType<typeof setTimeout> | undefined;
let hoverKey = "";
canvas.addEventListener("pointerover", (e) => {
  if (state.mode === "tb" || e.buttons !== 0) {
    return; // the TB view has no SV sources; during the drag, nothing
  }
  const pin = (e.target as Element).closest<SVGElement>(".pin, .bport");
  const port = pin?.dataset.port;
  const owner = !pin
    ? undefined
    : state.mode === "schematic"
      ? pin.dataset.inst ?? (pin.dataset.bport ? state.viewId : undefined)
      : state.viewId;
  const key = port && owner ? `${owner}|${port}` : "";
  if (key === hoverKey) {
    return; // the same pin (pointerover on its children): keep the scheduling
  }
  clearTimeout(hoverTimer);
  hoverKey = key;
  if (!key) {
    return; // exited onto the background/another element: cancel the scheduled reveal
  }
  hoverTimer = setTimeout(() => {
    post({
      v: 1,
      type: "action/request",
      action: "openSource",
      args: { viewId: owner, port, peek: true },
    });
  }, 300);
});
canvas.addEventListener("pointerleave", () => {
  // exiting the canvas does NOT trigger pointerover (only leave): without cancellation,
  // a scheduled timer would fire after the pointer has left the diagram
  clearTimeout(hoverTimer);
  hoverKey = "";
});

// double-click, single rule by target (docs/05): on a pin — the port
// declaration; on a fold — expansion; on a block — "enter it": the schematic if it
// exists, at leaves the module source itself. Ctrl+double-click on a block =
// the module source, anywhere.
canvas.addEventListener("dblclick", (e) => {
  // docs/08 R21 — a note's text / a frame's title is edited in place
  const annotEl = (e.target as Element).closest<SVGElement>(".note, .frame");
  if (annotEl?.dataset.id && annotatable()) {
    editAnnotation(annotEl.dataset.id);
    return;
  }
  if (state.mode === "tb") {
    if ((e.target as Element).closest(".tb-widget")) {
      return; // docs/08 R13 — a double-click on a widget is not a drill
    }
    // docs/08 R14 — a double-click on the TITLE renames in place (the title
    // takes pointer events for this); anywhere else on a block with structure
    // drills, as before
    const titleBox = (e.target as Element)
      .closest<SVGElement>(".tb-name")
      ?.closest<SVGElement>(".tbnode[data-id]");
    const titled = titleBox?.dataset.id
      ? currentTbScene?.nodes.find((n) => n.id === titleBox.dataset.id)
      : undefined;
    // not at the overview level: the enlarged title covers most of its box
    // there, and the box's double-click is the drill (F2 still renames)
    if (lod !== "low" && titled && renameTarget(state.config, titled)) {
      startRename(titled.id);
      return;
    }
    // drill on a block with structure (D24): descends to its level;
    // on a subenv (`config:`), opens the config of the composed block
    const box = (e.target as Element).closest<SVGElement>(".tbnode.drill");
    if (box?.dataset.drill) {
      tbOpen(box.dataset.drill);
    }
    return;
  }
  const t = e.target as Element;
  const openSrc = (args: Record<string, unknown>): void =>
    post({ v: 1, type: "action/request", action: "openSource", args });

  const pin = t.closest<SVGElement>(".pin, .bport");
  if (pin) {
    const port = pin.dataset.port;
    // symbol: the pins belong to the view's module; schematic: to the child
    // instance (data-inst) or to the view's module (boundary); the pins of the folds do not have
    // a single source — they are ignored
    const owner =
      state.mode === "schematic"
        ? pin.dataset.inst ?? (pin.dataset.bport ? state.viewId : undefined)
        : state.viewId;
    if (port && owner) {
      openSrc({ viewId: owner, port });
    }
    return;
  }

  let instPath: string | undefined;
  if (state.mode === "schematic") {
    const node = t.closest<SVGElement>(".inode");
    if (!node) {
      return;
    }
    if (!node.dataset.inst) {
      if (node.dataset.id) {
        toggleFold(node.dataset.id); // fold: double-click = expansion
      }
      return;
    }
    instPath = node.dataset.inst;
  } else {
    if (!t.closest(".node")) {
      return;
    }
    instPath = state.viewId; // the context symbol is the current instance's block
  }
  if (!instPath) {
    return;
  }
  if (e.ctrlKey || e.metaKey) {
    openSrc({ viewId: instPath });
  } else if (hasSchematic(state.model, instPath)) {
    navigateTo(instPath, "schematic");
  } else {
    openSrc({ viewId: instPath }); // leaf: the "schematic" is the code itself
  }
});

canvas.addEventListener(
  "wheel",
  (e) => {
    e.preventDefault();
    const factor = Math.exp(-e.deltaY * 0.0012);
    const k2 = Math.min(5, Math.max(0.2, state.k * factor));
    const r = canvas.getBoundingClientRect();
    const cx = e.clientX - r.left;
    const cy = e.clientY - r.top;
    state.tx = cx - ((cx - state.tx) * k2) / state.k;
    state.ty = cy - ((cy - state.ty) * k2) / state.k;
    state.k = k2;
    autoCam = false; // the camera is now the user's
    applyTransform();
    scheduleCameraSave();
  },
  { passive: false }
);

// ---------------------------------------------------------- drag and pan

const GRID = 8; // grid snap on drag (docs/04)
const DRAG_MIN = 5; // screen px below which the gesture stays a click

interface DragItem {
  nodeId: string;
  el: SVGGElement;
  /** the mutable holder of position + dimensions: ElkNode (RTL: width/height) or
   *  TbPlaced/TbBPlaced (TB: w/h) — both have mutable x/y */
  child: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    w?: number;
    h?: number;
  };
  origX: number; // the node, in the diagram coordinates
  origY: number;
}

interface DragState {
  items: DragItem[];
  /** the GRABBED node (under the cursor): it aligns; the group moves with it */
  primary: string;
  startX: number; // pointer, screen px
  startY: number;
  moved: boolean;
  /** the positions of the ENTIRE view at press — the undo entry of the move */
  before: PosMap | null;
}
/** the alignment threshold on drag, in SCREEN px (diagram: divided by zoom) */
const ALIGN_THRESH = 6;
let alignGuideEls: SVGElement[] = [];
let drag: DragState | undefined;
/** a finished drag must not also trigger the selection click */
let suppressClick = false;

// lasso: a selection rectangle started with a left-click on the background (docs/04);
// on the symbol it selects pins (the gesture for "Agent from selection"), on the
// schematic it selects blocks and flags. The modifiers held at the press choose
// what it does to the selection it started from (docs/08 R7): plain = replace,
// Shift = add, Ctrl = toggle, Ctrl+Shift = subtract (never Alt — see marqueeOp)
interface Marquee {
  x0: number; // pointer, screen px
  y0: number;
  /** what the lasso does to `base` (frozen at the press, like the base) */
  op: MarqueeOp;
  /** the selection at the press — what the lasso's result is computed against;
   *  empty for a plain (replace) lasso */
  base: Set<string>;
  /** the SVG rectangle, created only after the DRAG_MIN threshold */
  rect: SVGRectElement | null;
  /** the targets with their rectangles on the screen, cached at the start */
  candidates: { id: string; r: DOMRect }[] | null;
}
let marquee: Marquee | undefined;

function marqueeCandidates(): { id: string; r: DOMRect }[] {
  const sel =
    state.mode === "schematic"
      ? ".inode[data-id], .bport[data-id], .note[data-id]"
      : state.mode === "tb"
        ? ".tbnode[data-id], .tb-bport[data-id], .note[data-id]"
        : ".pin[data-id]";
  return [...canvas.querySelectorAll<SVGGElement>(sel)]
    .filter((g) => !g.classList.contains("f-hide")) // docs/08 R23: not drawn, not picked
    .map((g) => ({
      id: g.dataset.id ?? "",
      r: g.getBoundingClientRect(),
    }));
}

// --- polymorphic drag: the same mechanics for the RTL schematic and the
// verification (TB) view, only the layout structure and the re-routing differ (docs/04)

/** is the current view editable by drag (the positions belong to the user)? */
function draggable(): boolean {
  return state.mode === "schematic" || state.mode === "tb";
}
/** the selector of the movable elements from the DOM, by mode */
function dragSelector(): string {
  return state.mode === "tb"
    ? ".tbnode[data-id], .tb-bport[data-id]"
    : ".inode[data-id], .bport[data-id]";
}
/** the mutable position holder of a node: ElkNode (RTL) or TbPlaced/
 *  TbBPlaced (TB) — both have mutable x/y */
function dragChild(id: string): DragItem["child"] | undefined {
  if (state.mode === "tb") {
    return currentTbLayout?.nodes.get(id) ?? currentTbLayout?.boundary.get(id);
  }
  return currentLayout?.children?.find((c) => c.id === id);
}
/** the alignment points of a node placed at (x,y): the ENDS of its pins
 *  (the tips of the stubs, `tips` from pinTipOffsets — the user's request:
 *  the guides pass through the pin ends, not through the block edges) or, for
 *  a boundary flag, its ANCHOR (the tip / base its wire leaves from — flags of
 *  different widths line up by it, not by their centres). RTL: the boundary
 *  flag is also an ELK node (in children), its anchor is in `tips`
 *  (`flagAnchorOffset`); TB: TbPlaced (ports) / TbBPlaced, whose anchor is the
 *  router's own `anchor()` (it knows the local flip) */
function nodeAlignPts(
  id: string,
  x: number,
  y: number,
  tips: Map<string, AlignPt[]> | null
): AlignPt[] {
  if (state.mode === "tb") {
    const p = currentTbLayout?.nodes.get(id);
    if (p) {
      return [...p.ports.values()].map((pt) => ({ x: x + pt.x, y: y + pt.y }));
    }
    const b = currentTbLayout?.boundary.get(id);
    const a = b && currentTbLayout ? anchor(currentTbLayout, id, null) : null;
    // anchor() reads the flag where it IS; the point moves with (x,y)
    return b && a ? [{ x: x + a.x - b.x, y: y + a.y - b.y }] : [];
  }
  const offs = tips?.get(id);
  if (offs?.length) {
    return offs.map((o) => ({ x: x + o.x, y: y + o.y }));
  }
  const c = currentLayout?.children?.find((ch) => ch.id === id);
  return c ? [{ x: x + (c.width ?? 0) / 2, y: y + (c.height ?? 0) / 2 }] : [];
}
/** all the alignment points (pin ends + flag anchors) of the current
 *  view, EXCLUDING `exclude` — the targets for the alignment guides.
 *  Aligning to the PIN ENDS (not to the block edges) keeps the wires straight
 *  and passes the guide through the tips (docs/04) */
function nodePortPoints(
  exclude: Set<string>,
  tips: Map<string, AlignPt[]> | null
): AlignPt[] {
  const out: AlignPt[] = [];
  if (state.mode === "tb") {
    for (const [id, p] of currentTbLayout?.nodes ?? []) {
      if (!exclude.has(id)) out.push(...nodeAlignPts(id, p.x, p.y, tips));
    }
    for (const [id, p] of currentTbLayout?.boundary ?? []) {
      if (!exclude.has(id)) out.push(...nodeAlignPts(id, p.x, p.y, tips));
    }
    return out;
  }
  for (const c of currentLayout?.children ?? []) {
    const id = c.id ?? "";
    if (!exclude.has(id)) out.push(...nodeAlignPts(id, c.x ?? 0, c.y ?? 0, tips));
  }
  return out;
}
/** draws the alignment guides in the viewport (diagram space); clears them
 *  first. The lines are `non-scaling-stroke` (1px at any zoom) */
function renderAlignGuides(a: AlignSnap): void {
  clearAlignGuides();
  if (!viewport) {
    return;
  }
  if (a.vLine) {
    const l = el("line", {
      class: "align-guide",
      x1: String(a.vLine.x), y1: String(a.vLine.y0),
      x2: String(a.vLine.x), y2: String(a.vLine.y1),
    });
    viewport.append(l);
    alignGuideEls.push(l);
  }
  if (a.hLine) {
    const l = el("line", {
      class: "align-guide",
      x1: String(a.hLine.x0), y1: String(a.hLine.y),
      x2: String(a.hLine.x1), y2: String(a.hLine.y),
    });
    viewport.append(l);
    alignGuideEls.push(l);
  }
}
function clearAlignGuides(): void {
  for (const g of alignGuideEls) {
    g.remove();
  }
  alignGuideEls = [];
}
/** re-routes the edges to the current positions (live drag) */
function dragReroute(): void {
  if (state.mode === "tb") {
    if (currentTbScene && currentTbLayout && currentTbEdgesGroup) {
      drawTbEdges(currentTbScene, currentTbLayout, currentTbEdgesGroup, wireOpts());
      drawTestHere();
    }
    repositionCard(); // docs/08 R15: a pinned card follows its dragged box
  } else if (currentScene && currentLayout && currentEdgesGroup) {
    routeEdges(currentScene, currentLayout, currentEdgesGroup, wireOpts());
  }
  applyFilterEdges(); // docs/08 R23: the redrawn wires keep their filter classes
  // docs/08 R21: a frame's box is its members' bounding box — it follows them
  if (viewport && annotatable()) {
    redrawFrames(viewport, viewAnnots(), rectOf, noteRects, annotMeasure());
  }
}
/** iterates all the positions of the current view (for the total snapshot D21) */
function dragEachPos(cb: (id: string, x: number, y: number) => void): void {
  if (state.mode === "tb") {
    if (currentTbLayout) {
      for (const [id, p] of currentTbLayout.nodes) {
        cb(id, p.x, p.y);
      }
      for (const [id, p] of currentTbLayout.boundary) {
        cb(id, p.x, p.y);
      }
    }
    return;
  }
  for (const c of currentLayout?.children ?? []) {
    cb(c.id ?? "", c.x ?? 0, c.y ?? 0);
  }
}

// ---------------------------------- undo/redo of the layout gestures (docs/04)

/** the session's LAYOUT history, per layout key (RTL: viewId; TB:
 *  `tb:<config>|<focus>`): Ctrl+Z/Ctrl+Y undo/redo every gesture that changes the
 *  drawing and not the YAML — the moves, the ⟲ re-arrangements, the annotations,
 *  the hand-routed wires, the toggles of drawstate.ts. Only session: each applied
 *  step is persisted with the gesture's own message (the sidecar remains the
 *  persisted source) */
type PosMap = Record<string, { x: number; y: number }>;
/** one step of the history: the positions, the secondary notation (docs/08 R21)
 *  and the drawing toggles of the view at that moment — a frame deleted, a note's
 *  text or a flip comes back with the same Ctrl+Z as a move */
interface LayoutSnap {
  /** null = a step that moved nothing: undoing it restores no position (and so
   *  does not PIN an un-arranged view) */
  pos: PosMap | null;
  annot: ViewAnnotations;
  /** docs/04 level 3 — the routes of the edges this step changed, as they
   *  were before it (null = none): a wire drag, a "Reset route" or a ⟲ comes
   *  back with the same Ctrl+Z. null = the step changed no route — a block move
   *  must not carry (and later write back) the routes of its moment */
  routes: Record<string, string | null> | null;
  /** the toggles this step changed (a flip, a collapsed block, …), as they were
   *  before it; null = none. Like the routes: only its own */
  draw: DrawValue[] | null;
  /** where ELK had put the blocks of an un-arranged view before a toggle, which
   *  lays it out anew. Used only if the view has been arranged since (a drag after
   *  the flip pinned the flip's layout): undone on a view still un-arranged, ELK
   *  gives the same positions again, and nothing is pinned */
  elk: PosMap | null;
}
const posHistory = new Map<string, { undo: LayoutSnap[]; redo: LayoutSnap[] }>();
const POS_HISTORY_MAX = 50;

/** The blocks of a view have other ids now: its steps would write to dead ones. On the
 *  testbench level a renamed agent is only its interface wire (`e:if:<agent>`): with no
 *  step about such a wire the history stays. */
function dropHistory(view: string): void {
  const h = posHistory.get(view);
  const wires = [...(h?.undo ?? []), ...(h?.redo ?? [])].flatMap((s) => Object.keys(s.routes ?? {}));
  if (!/^tb:.*\|$/.test(view) || wires.some((id) => id.startsWith("e:if:"))) {
    posHistory.delete(view);
  }
}

/** the current positions of the view (all, D21), or null without a layout */
function capturePositions(): PosMap | null {
  const nodes: PosMap = {};
  let count = 0;
  dragEachPos((id, x, y) => {
    if (id) {
      nodes[id] = { x, y };
      count++;
    }
  });
  return count ? nodes : null;
}

/** pushes the state BEFORE a gesture as one step; a new gesture clears the redo.
 *  `pos`: null when it moves nothing. `routeIds`: the edges whose hand-placed routes
 *  it also changes. `draw`: the toggles it changes, with their values before it */
function pushStep(pos: PosMap | null, routeIds?: readonly string[], draw?: DrawValue[]): void {
  const key = layoutKey();
  if (!key) {
    return;
  }
  const h = posHistory.get(key) ?? { undo: [], redo: [] };
  h.undo.push({
    pos,
    annot: viewAnnots(),
    routes: routeIds?.length ? routePatchOf(key, routeIds) : null,
    draw: draw?.length ? draw : null,
    elk: draw?.length && !isArranged(key) ? capturePositions() : null,
  });
  if (h.undo.length > POS_HISTORY_MAX) {
    h.undo.shift();
  }
  h.redo.length = 0;
  posHistory.set(key, h);
}

/** the step of a position gesture (nothing without a layout) */
function pushPosUndo(before: PosMap | null, routeIds?: readonly string[]): void {
  if (before) {
    pushStep(before, routeIds);
  }
}

/** applies a snapshot: sidecar mirror + persistence + re-render (the total
 *  seeds force the positions exactly; the camera stays in place) */
function applyPositions(key: string, nodes: PosMap): void {
  for (const [id, p] of Object.entries(nodes)) {
    const n = sidecarNode(key, id);
    n.x = p.x;
    n.y = p.y;
  }
  post({ v: 1, type: "layout/snapshot", viewId: key, nodes });
  void render(false);
}

/** the step of an annotation-only gesture (a colour, a frame, a note's text) — or,
 *  with `routeIds`, of a wire gesture (docs/04 level 3): no positions in it */
function pushAnnotUndo(routeIds?: readonly string[]): void {
  pushStep(null, routeIds);
}

function undoLayout(redo: boolean): void {
  const key = layoutKey();
  const h = key ? posHistory.get(key) : undefined;
  const steps = redo ? h?.redo : h?.undo;
  const snap = steps?.[steps.length - 1];
  if (!key || !h || !steps || !snap) {
    return;
  }
  if (state.mode === "symbol" && !undoableOnSymbol(snap)) {
    return; // a step of the schematic, which is not on screen
  }
  steps.pop();
  const elk = isArranged(key) ? snap.elk : null;
  // the step taken back is recorded the way it was taken: with positions only
  // if it had any
  (redo ? h.undo : h.redo).push({
    pos: snap.pos ? capturePositions() : null,
    elk: snap.elk ? capturePositions() : null,
    annot: viewAnnots(),
    // the same edges, as they are now: what the opposite step goes back to
    routes: snap.routes ? routePatchOf(key, Object.keys(snap.routes)) : null,
    draw: snap.draw ? drawNow(key, snap.draw) : null,
  });
  const drawBack = snap.draw ?? [];
  const drawn = drawNow(key, drawBack);
  const drawChanged = drawBack.some((v, i) => !sameDraw(v, drawn[i]));
  if (drawChanged) {
    storeDraw(key, drawBack);
  }
  const annotChanged = !sameAnnotations(viewAnnots(), snap.annot);
  if (annotChanged) {
    storeAnnots(key, snap.annot); // before the render that draws them
  }
  // docs/04 level 3 — the routes of the edges that step changed, before the
  // wires are drawn again
  const back = snap.routes;
  const now = back ? routePatchOf(key, Object.keys(back)) : {};
  const routesChanged = Boolean(back && Object.keys(back).some((id) => back[id] !== now[id]));
  if (back && routesChanged) {
    storeRoutes(key, back);
  }
  const pos = snap.pos ?? elk;
  if (pos) {
    applyPositions(key, pos);
  } else if (drawChanged) {
    void render(); // the box itself changes: the sizes, the pins, the wires
  } else if (annotChanged || routesChanged) {
    if (routesChanged) {
      dragReroute();
    }
    drawAnnotationsHere();
    applyFiltersHere();
    applySelectionClasses();
    refreshMinimap();
  }
}

// ------------------------------- "what will this generate" card (docs/08 R15)
//
// A dwell on a TB box (or `I` on the selected one, which pins it) opens a card
// beside it: the YAML entry the box stands for (the R4 map, from the host), the
// files it owns in the generated bench (the CACHED manifest — never a generator
// run) with their on-disk state, the ●/U/M generation state, and two actions:
// the generated code beside the diagram, the YAML entry beside the diagram.
// Figma's Code panel, MPS's preview of the generated text. The data comes on
// demand (`card/request` -> `card/full`) and is cached until the config or the
// generation state changes.

const cardCache = new Map<string, ElementCard>();
/** the requests in flight (cleared with the cache): one per subject, not per render */
const cardRequested = new Set<string>();
let card: HTMLElement | null = null;
let cardId: string | null = null;
/** the box the pointer rests on — the dwell restarts only when it changes, not
 *  on every compartment crossing inside the same box */
let cardHoverId: string | null = null;
/** pinned (the I key): stays until Escape / I / a render; hover cards leave with the pointer */
let cardPinned = false;
let cardTimer: ReturnType<typeof setTimeout> | undefined;
let cardHideTimer: ReturnType<typeof setTimeout> | undefined;
/** a `status/decorations` snapshot has arrived: the ●/U/M sets mean something.
 *  A per-file editor gets one only while its document is the active configuration —
 *  otherwise its cards show no state line */
let genStatusKnown = false;

/** what a box's card is ABOUT, in the host's terms: the id to request (the YAML
 *  entry + the owned files), the id whose generation state applies (the badges
 *  track agents, scoreboards, probes, vsqr only), and a note for the rest */
function cardSubject(nodeId: string): { request: string | null; stateId: string | null; note?: string } {
  if (nodeId.startsWith("u.") && state.tbFocus.startsWith("agent:")) {
    // an agent's internal (driver/monitor/sequencer): the agent's entry, its file of that part
    return { request: `${state.tbFocus}:${nodeId}`, stateId: state.tbFocus, note: `part of agent ${state.tbFocus.slice("agent:".length)}` };
  }
  if (nodeId.startsWith("cov:")) {
    return { request: nodeId, stateId: nodeId, note: "the collector is emitted with its agent" };
  }
  if (nodeId.startsWith("xsb:")) {
    return { request: nodeId, stateId: `sb:${nodeId.slice("xsb:".length)}` };
  }
  if (nodeId === STIMULUS_ID && currentTbScene?.test) {
    const { id, name } = currentTbScene.test;
    return { request: id, stateId: id, note: `what the test ${name} starts` };
  }
  if (nodeId.startsWith("sub:")) {
    return { request: nodeId, stateId: null, note: "generated in the child bench, from its own configuration" };
  }
  if (nodeId === "env") {
    return { request: null, stateId: null, note: "the env and package files are regenerated with every element" };
  }
  if (nodeId === "dut") {
    return { request: "dut", stateId: null, note: "the DUT is instantiated by tb_top, regenerated with every element" };
  }
  return { request: nodeId, stateId: nodeId };
}

function closeCard(): void {
  clearTimeout(cardTimer);
  clearTimeout(cardHideTimer);
  card?.remove();
  card = null;
  cardId = null;
  cardPinned = false;
  cardHoverId = null; // a new dwell may start on the same box (Escape with the pointer still on it)
}

/** the generation state of an element, as the badges say it (docs/07 line 1);
 *  null when nothing is known — no snapshot (the per-file editor of another configuration), or an
 *  element the badges do not track: no line beats a line that lies */
function genStateOf(id: string | null): { text: string; cls: string } | null {
  if (!genStatusKnown || !id) {
    return null;
  }
  if (genUnsaved.has(id)) {
    return { text: "● new — not saved to the configuration yet", cls: "unsaved" };
  }
  if (genMissing.has(id)) {
    return { text: "U not generated — run Generate Testbench", cls: "missing" };
  }
  if (genStale.has(id)) {
    return { text: "M modified — Generate Testbench would change its files", cls: "stale" };
  }
  return { text: "✓ generated from this configuration", cls: "ok" };
}

function openCard(id: string, pinned: boolean): void {
  const node = currentTbScene?.nodes.find((n) => n.id === id);
  const g = canvas.querySelector<SVGGraphicsElement>(`.tbnode[data-id="${CSS.escape(id)}"]`);
  if (!node || !g || state.mode !== "tb") {
    return;
  }
  clearTimeout(cardTimer);
  clearTimeout(cardHideTimer);
  if (cardId !== id) {
    card?.remove();
    card = null;
  }
  cardId = id;
  cardPinned = pinned;
  if (!card) {
    card = h("div", "gencard");
    card.addEventListener("pointerenter", () => clearTimeout(cardHideTimer));
    card.addEventListener("pointerleave", () => {
      if (!cardPinned) {
        scheduleCardHide();
      }
    });
    document.body.append(card);
  }
  refreshCard();
}

/** (re)draws the open card from the cache and asks the host once for what is
 *  missing — without touching the dwell/hide timers (an answer must not keep a
 *  card the pointer already left; review finding) */
function refreshCard(): void {
  if (!card || !cardId) {
    return;
  }
  const node = currentTbScene?.nodes.find((n) => n.id === cardId);
  const g = canvas.querySelector<SVGGraphicsElement>(`.tbnode[data-id="${CSS.escape(cardId)}"]`);
  if (!node || !g) {
    closeCard();
    return;
  }
  const subject = cardSubject(node.id);
  renderCard(node, subject, subject.request ? cardCache.get(subject.request) ?? null : null);
  positionCard(g);
  if (subject.request && !node.inferred && !cardCache.has(subject.request) && !cardRequested.has(subject.request)) {
    cardRequested.add(subject.request);
    post({ v: 1, type: "card/request", id: subject.request });
  }
}

/** a pinned card follows its box across pan, zoom and drag */
function repositionCard(): void {
  if (!card || !cardId) {
    return;
  }
  const g = canvas.querySelector<SVGGraphicsElement>(`.tbnode[data-id="${CSS.escape(cardId)}"]`);
  if (g) {
    positionCard(g);
  }
}

function renderCard(
  node: TbNode,
  subject: { request: string | null; stateId: string | null; note?: string },
  data: ElementCard | null
): void {
  if (!card) {
    return;
  }
  card.replaceChildren();
  const head = h("div", "gencard-head");
  head.append(h("span", "gencard-name", node.label));
  if (node.stereotype) {
    head.append(h("span", "gencard-stereo", node.stereotype));
  }
  card.append(head);
  if (node.inferred) {
    card.append(
      h("div", "gencard-note", "inferred by quick-uvm (implicit mode) — nothing in the YAML; the generator wires it on its own")
    );
    return;
  }
  if (subject.note) {
    card.append(h("div", "gencard-note", subject.note));
  }
  // a block inside an agent has the state of its own files, not its agent's
  const st = genStateOf(node.id.startsWith("u.") ? subject.request : subject.stateId);
  // "generated" is said of files: an agent of a composition, or one from a VIP, has
  // none of its own here, and no badge speaks about it
  if (st && (st.cls !== "ok" || !subject.request || data?.files.length)) {
    card.append(h("div", `gencard-state ${st.cls}`, st.text));
  }
  if (subject.request) {
    card.append(h("div", "gencard-title", "YAML"));
    card.append(h("pre", "gencard-yaml", data ? (data.yaml ?? "(no entry of its own in the YAML)") : "…"));
  }
  card.append(h("div", "gencard-title", "Generated files"));
  if (!subject.request) {
    card.append(h("div", "gencard-note", "the aggregate files (env, package, tb_top, filelist)"));
  } else if (!data) {
    card.append(h("div", "gencard-note", "…"));
  } else if (data.manifest === "unavailable") {
    card.append(h("div", "gencard-note", "not resolved — needs quick-uvm ≥ 1.1.0 and a valid configuration"));
  } else if (data.manifest === "inactive") {
    card.append(h("div", "gencard-note", "the manifest belongs to the active configuration — this file is not it"));
  } else if (!data.files.length) {
    card.append(h("div", "gencard-note", "no file of its own"));
  } else {
    const ul = h("ul", "gencard-files");
    for (const f of data.files) {
      ul.append(h("li", f.exists ? "ok" : "missing", `${f.exists ? "✓" : "○"} ${f.file}`));
    }
    card.append(ul);
  }
  if (!subject.request) {
    return; // nothing to open for a level box
  }
  const actions = h("div", "gencard-actions");
  const open = h("button", "assist-btn", "Open generated code beside");
  open.disabled = !data || data.manifest !== "ok" || !data.files.length;
  const openId = subject.stateId ?? node.id; // the OWNER's file (an internal opens its agent's)
  open.addEventListener("click", () => {
    postAction("openGeneratedCode", { id: openId, label: node.label });
  });
  const yamlBtn = h("button", "assist-btn secondary", "Show YAML beside");
  yamlBtn.addEventListener("click", () => postAction("openConfigBeside", { id: subject.request }));
  actions.append(open, yamlBtn);
  card.append(actions);
}

/** beside the box, or under / over it: never on it (`placeCard`). A dwell with no
 *  room at all shows nothing; a card asked for with `I` is shown over the box. */
function positionCard(g: SVGGraphicsElement): void {
  if (!card) {
    return;
  }
  const rect = (el: Element): Rect => {
    const r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  };
  card.style.width = card.style.maxHeight = ""; // measured at its own size
  const own = card.offsetWidth;
  const win = { w: window.innerWidth, h: window.innerHeight };
  const at = (): ReturnType<typeof placeCard> =>
    placeCard(rect(g), nodeTools && rect(nodeTools), { w: own, h: card?.offsetHeight ?? 0 }, win);
  let p = at();
  if (p && p.width < own) {
    card.style.width = `${p.width}px`; // narrower is taller
    p = at();
  }
  if (!p) {
    if (!cardPinned) {
      closeCard();
      return;
    }
    const h0 = Math.min(card.offsetHeight, win.h - 8);
    const b = rect(g);
    p = {
      left: Math.max(4, Math.min(b.x, win.w - own - 4)), width: own,
      top: Math.max(4, Math.min(b.y, win.h - h0 - 4)), maxHeight: win.h - 8,
    };
  }
  card.style.left = `${p.left}px`;
  card.style.top = `${p.top}px`;
  card.style.width = `${p.width}px`;
  card.style.maxHeight = `${p.maxHeight}px`;
}

function scheduleCardHide(): void {
  clearTimeout(cardHideTimer);
  cardHideTimer = setTimeout(() => {
    if (!cardPinned) {
      closeCard();
    }
  }, 220);
}

// --------------------------------------------- docs/08 R18: the hover preview of a subenv
//
// A `sub:` box is a composed child whose contents live in ANOTHER file; its
// box shows only the info the parent config holds. A dwell on it draws the
// child's bench (its env level, from `config/full.children`) at small scale
// above the box — Blueprints' collapsed-graph preview. The mini scene is laid
// out once per child and cached until the config changes; it is drawn with
// the TB drawer but stripped of ids and of pointer events, so nothing in it
// is a hit target, a badge owner or a selection.

/** the composed children's configs, by subenv name (config/full.children) */
type ChildScene = NonNullable<ReturnType<typeof buildTbScene>>;
let childConfigs: Record<string, NonNullable<typeof state.config>> = {};
const subPreviewCache = new Map<string, { scene: ChildScene; layout: TbLayout }>();
let subPreviewTimer: ReturnType<typeof setTimeout> | undefined;
let subPreview: { id: string; g: SVGGElement } | null = null;
/** the `sub:` box under the pointer (the dwell's target); null when none */
let subHoverId: string | null = null;
/** bumped on every config/full: a layout that started on the old config is dropped */
let subPreviewGen = 0;
const SUB_PREVIEW_MAX = { w: 360, h: 240 };

function closeSubPreview(): void {
  subPreview?.g.remove();
  subPreview = null;
}

/** the pointer left `id` (or anything): the pending dwell and the open preview go */
function cancelSubPreview(id?: string): void {
  clearTimeout(subPreviewTimer);
  if (!id || subHoverId === id) {
    subHoverId = null;
  }
  if (!id || subPreview?.id === id) {
    closeSubPreview();
  }
}

function scheduleSubPreview(id: string): void {
  if (!id.startsWith("sub:") || id === subHoverId) {
    return; // crossing the box's own elements is not a new dwell (the card's rule)
  }
  subHoverId = id;
  if (subPreview?.id === id) {
    return;
  }
  clearTimeout(subPreviewTimer);
  subPreviewTimer = setTimeout(() => void openSubPreview(id), 450);
}

async function openSubPreview(id: string): Promise<void> {
  const name = id.slice("sub:".length);
  const cfg = childConfigs[name];
  const gen = subPreviewGen;
  if (!cfg || !currentTbLayout?.nodes.get(id)) {
    return;
  }
  let entry = subPreviewCache.get(name);
  if (!entry) {
    const scene =
      buildTbScene(cfg, "env", null, null) ?? buildTbScene(cfg, "", null, null);
    if (!scene) {
      return;
    }
    try {
      entry = { scene, layout: await layoutTb(elk, scene, measurer()) };
    } catch {
      return; // ELK refused the child's scene: no preview, nothing else
    }
    if (gen !== subPreviewGen) {
      return; // the config changed meanwhile: this entry describes the OLD child
    }
    subPreviewCache.set(name, entry);
  }
  // the layout is asynchronous: the pointer may have left (an orphan preview),
  // moved onto another sub (the wrong one on top), the box may be gone (a
  // render) or the mode changed — review findings
  const box = currentTbLayout?.nodes.get(id);
  if (!box || state.mode !== "tb" || subHoverId !== id || gen !== subPreviewGen) {
    return;
  }
  closeSubPreview();
  const { scene, layout } = entry;
  const s = Math.min(
    SUB_PREVIEW_MAX.w / Math.max(layout.width, 1),
    SUB_PREVIEW_MAX.h / Math.max(layout.height, 1),
    0.6
  );
  const w = Math.max(layout.width * s + 16, 120);
  const h = layout.height * s + 28;
  const x = box.x;
  const y = box.y - h - 8 >= 0 ? box.y - h - 8 : box.y + box.h + 8;
  const g = el("g", { class: "tb-preview", transform: `translate(${x},${y})` });
  g.append(
    el("rect", { class: "tb-preview-bg", x: "0", y: "0", width: String(w), height: String(h), rx: "4" }),
    el(
      "text",
      { class: "tb-preview-title", x: "8", y: "13" },
      `${name} — ${scene.nodes.length} block${scene.nodes.length === 1 ? "" : "s"} (${cfg.dut?.name ?? "?"})`
    )
  );
  const inner = el("g", { transform: `translate(8,20) scale(${s})` });
  drawTb(scene, layout, inner);
  // the drawn boxes are not elements of THIS view: no ids, no hit targets
  for (const e of inner.querySelectorAll("[data-id]")) {
    e.removeAttribute("data-id");
  }
  // docs/08 R23 — nor wires a filter of THIS view may hide by their ends' ids
  // (the child's node ids repeat the parent level's: `agent:cmd`)
  for (const e of inner.querySelectorAll("[data-src]")) {
    e.removeAttribute("data-src");
    e.removeAttribute("data-dst");
  }
  g.append(inner);
  if (!viewport) {
    return;
  }
  viewport.append(g);
  subPreview = { id, g };
}

canvas.addEventListener("pointerover", (e) => {
  if (state.mode !== "tb" || e.buttons !== 0 || wire || drag) {
    return; // a press in progress is a drag or a wire, not a dwell
  }
  const id = (e.target as Element).closest<SVGElement>(".tbnode")?.dataset.id;
  if (!id) {
    return;
  }
  scheduleSubPreview(id); // docs/08 R18: a `sub:` box previews its child bench
  clearTimeout(cardHideTimer);
  if (cardPinned || id === cardId || id === cardHoverId) {
    return; // the same box: crossing its compartments is not a new dwell
  }
  cardHoverId = id;
  clearTimeout(cardTimer);
  cardTimer = setTimeout(() => openCard(id, false), 450);
});
canvas.addEventListener("pointerout", (e) => {
  const from = (e.target as Element).closest<SVGElement>(".tbnode")?.dataset.id;
  if (!from) {
    return;
  }
  const to = e.relatedTarget as Element | null;
  const stillOn = to?.closest?.<SVGElement>(".tbnode")?.dataset.id === from;
  if (stillOn || to?.closest?.(".gencard")) {
    return; // onto the card itself: it stays, for its buttons
  }
  cardHoverId = null;
  clearTimeout(cardTimer);
  cancelSubPreview(from); // docs/08 R18
  if (!cardPinned) {
    scheduleCardHide();
  }
});
canvas.addEventListener("pointerdown", () => {
  clearTimeout(cardTimer);
  cancelSubPreview(); // docs/08 R18: a press is not a dwell
  if (!cardPinned) {
    closeCard(); // a press is a gesture (drag, wire, selection), not a dwell
  }
});
canvas.addEventListener(
  "wheel",
  () => {
    if (!cardPinned) {
      closeCard(); // a hover card does not survive a zoom; a pinned one follows its box
    }
  },
  { passive: true }
);

// --------------------------------------------- in-place rename (docs/08 R14)
//
// F2, a double-click on the title or "Rename…" in the context menu opens an
// <input> over the box's title (StarUML's Quick Edit, Blueprints' F2); Enter —
// or leaving the field with a change — sends `renameComponent`, Escape cancels.
// The host validates and renames with the cascade (src/yamlops.ts renameAgent /
// renameScoreboard / renameSubenv); the webview only carries the positions of
// the renamed ids in the sidecar (the box must not jump to an ELK slot) and
// moves the selection and the focus to the new id.

let renameBox: HTMLInputElement | null = null;
/** the editor's "do not commit" hook: `cancelRename` runs it BEFORE removing the
 *  input, so a `blur` fired by the removal cannot commit a half-typed name */
const inlineCancel = new WeakMap<HTMLInputElement, () => void>();
/** docs/08 R14 — a rename sent to the host, applied on the render that shows
 *  the new id: the sidecar positions are carried then (not before — a refused
 *  rename must leave no orphan entries), and the selection moves then */
let pendingRename:
  | {
      key: string;
      pairs: [string, string][];
      level?: { from: string; to: string };
      select: string;
      at: number;
    }
  | undefined;

/** why a name cannot be used, as the host will judge it: an SV identifier, no
 *  keyword, free across agents/scoreboards/subenvs/probes; null = fine */
function renameProblem(oldName: string, value: string): string | null {
  const v = value.trim();
  if (v === oldName) {
    return null;
  }
  if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(v)) {
    return "not a SystemVerilog identifier";
  }
  if (SV_KEYWORDS.has(v)) {
    return "a SystemVerilog keyword";
  }
  const c = state.config;
  const taken = new Set<string | undefined>([
    ...(c?.agents ?? []).map((a) => a.name),
    ...(c?.analysis?.scoreboards ?? []).map((s) => s.name),
    ...(c?.subenvs ?? []).map((s) => s.name),
    ...(c?.probes ?? []).map((p) => p.name),
  ]);
  return taken.has(v) ? "this name is already used" : null;
}

function cancelRename(): void {
  if (renameBox) {
    inlineCancel.get(renameBox)?.();
    renameBox.remove();
    renameBox = null;
  }
}

/** opens the editor over the title of the TB node `nodeId` (a renameable one) */
function startRename(nodeId: string): void {
  cancelRename();
  const node = currentTbScene?.nodes.find((n) => n.id === nodeId);
  const target = node ? renameTarget(state.config, node) : null;
  const title = canvas.querySelector<SVGGraphicsElement>(
    `.tbnode[data-id="${CSS.escape(nodeId)}"] .tb-name`
  );
  if (!node || !target || !title) {
    return;
  }
  const r = title.getBoundingClientRect();
  const box = h("input", "rename");
  box.type = "text";
  box.value = target.name;
  box.spellcheck = false;
  const width = Math.max(r.width + 32, 120);
  box.style.left = `${r.left + r.width / 2 - width / 2}px`;
  box.style.top = `${r.top - 3}px`;
  box.style.width = `${width}px`;
  box.style.fontSize = `${Math.max(10, Math.round(12 * state.k))}px`;
  let done = false;
  const finish = (commit: boolean): void => {
    if (done) {
      return;
    }
    done = true;
    const value = box.value.trim();
    cancelRename();
    if (!commit || value === target.name || renameProblem(target.name, value)) {
      return;
    }
    commitRename(nodeId, target, value);
  };
  box.addEventListener("keydown", (e) => {
    e.stopPropagation(); // the diagram's shortcuts stay out of the field
    if (e.key === "Enter") {
      e.preventDefault();
      if (renameProblem(target.name, box.value)) {
        box.classList.add("invalid"); // Enter on a bad name keeps the editor: fix it or Escape
        return;
      }
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    }
  });
  box.addEventListener("input", () => {
    const p = renameProblem(target.name, box.value);
    box.classList.toggle("invalid", Boolean(p));
    box.title = p ?? "";
  });
  box.addEventListener("blur", () => finish(true));
  inlineCancel.set(box, () => {
    done = true;
  });
  document.body.append(box);
  renameBox = box;
  box.focus();
  box.select();
}

// ------------------------------------ inline widgets on boxes (docs/08 R13)

/** a click on a widget of a selected box: the host action the Properties panel
 *  would send (`editAgent` / `editScoreboard {name, field, value}`) */
function activateWidget(w: SVGElement): void {
  const action: ActionKind = w.dataset.action === "editAgent" ? "editAgent" : "editScoreboard";
  const name = w.dataset.name ?? "";
  const field = w.dataset.field ?? "";
  if (!name || !field) {
    return;
  }
  if (w.dataset.kind === "number") {
    startNumberEdit(w, w.dataset.value ?? "", (value) => postAction(action, { name, field, value }));
    return;
  }
  const next = w.dataset.next;
  if (next !== undefined) {
    postAction(action, { name, field, value: next });
  }
}

/**
 * A small number editor over a widget's pill (the rename editor's mechanics):
 * Enter commits — empty = reset to the default —, Escape cancels, leaving the
 * field commits a VALID change. A bad value is flagged and keeps the editor on
 * Enter, and cancels on blur: a number input reads `""` for text the browser
 * cannot parse (`1e`, `-`), and without `validity.badInput` that `""` meant
 * "reset" and DELETED the key (review finding); `0` is refused too — quick-uvm
 * wants `max_latency >= 1`.
 */
function startNumberEdit(anchor: SVGElement, current: string, commit: (v: string) => void): void {
  cancelRename();
  const pill = anchor.querySelector(".tb-widget-pill") ?? anchor;
  const r = pill.getBoundingClientRect();
  const box = h("input", "rename number");
  box.type = "number";
  box.min = "1";
  box.step = "1";
  box.value = current;
  box.placeholder = "unbounded";
  box.style.left = `${r.left}px`;
  box.style.top = `${r.top}px`;
  box.style.width = `${Math.max(r.width, 72)}px`;
  box.style.height = `${Math.max(r.height, 18)}px`;
  box.style.fontSize = `${Math.max(10, Math.round(10.5 * state.k))}px`;
  const problem = (): string | null => {
    if (box.validity.badInput) {
      return "not a number";
    }
    const v = box.value.trim();
    if (v === "") {
      return null; // unbounded
    }
    if (!/^\d+$/.test(v)) {
      return "an integer number of cycles";
    }
    return Number(v) < 1 ? "at least 1 cycle" : null;
  };
  let done = false;
  const finish = (ok: boolean): void => {
    if (done) {
      return;
    }
    if (ok && problem()) {
      box.classList.add("invalid");
      box.title = problem() ?? "";
      return; // Enter on a bad value keeps the editor: fix it or Escape
    }
    done = true;
    const value = box.value.trim();
    cancelRename();
    if (!ok || value === current) {
      return;
    }
    commit(value);
  };
  box.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter") {
      e.preventDefault();
      finish(true);
    } else if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    }
  });
  box.addEventListener("input", () => {
    const p = problem();
    box.classList.toggle("invalid", Boolean(p));
    box.title = p ?? "";
  });
  box.addEventListener("blur", () => finish(!problem())); // leaving with a bad value cancels
  inlineCancel.set(box, () => {
    done = true;
  });
  document.body.append(box);
  renameBox = box;
  box.focus();
  box.select();
}

function commitRename(
  nodeId: string,
  target: { kind: "agent" | "scoreboard" | "subenv"; name: string; id?: string },
  newName: string
): void {
  const key = layoutKey();
  const pairs = renamedIds(state.config, nodeId, target.kind, newName);
  pendingRename = key
    ? {
        key,
        pairs,
        // an agent's own level is keyed by its name: the arrangement follows too
        level:
          target.kind === "agent" && state.viewId
            ? {
                from: `${state.viewId}|agent:${target.name}`,
                to: `${state.viewId}|agent:${newName}`,
              }
            : undefined,
        select: pairs[0][1],
        at: Date.now(),
      }
    : undefined;
  postAction("renameComponent", {
    kind: target.kind,
    name: target.name,
    newName,
    ...(target.id ? { id: target.id } : {}),
  });
}

/** the renames applied here: the YAML's undo gives the old ids back, and what a block
 *  had must go back with its name */
const renames: Rename[] = [];
/** the ids each level had when it was last asked (`settleLevels`) */
const levelIds = new Map<string, ReadonlySet<string>>();
/** ids another surface has given by a rename, not drawn here yet */
const heldIds = new Set<string>();

/** what the sidecar keeps about renamed blocks moves to the new ids, in the mirror and
 *  in the file (docs/08 R14). The history of the view goes: its steps hold the OLD ids,
 *  and an undo wrote their seats and colours back under a dead name (review finding) */
function moveRenamed(r: Rename): void {
  flushFilterPost(); // rules typed in a view that is about to have another key
  renameInViews(sidecar.views, r).forEach(dropHistory);
  if (drawnTb.key === r.key) {
    // a renamed block is not a new one: its seat stays, also where it covers another
    const to = new Map(r.pairs);
    drawnTb.ids = new Set([...drawnTb.ids].map((id) => to.get(id) ?? id));
  }
  post({ v: 1, type: "layout/renamed", viewId: r.key, pairs: r.pairs.map(([o, n]) => [o, n]), ...(r.level ? { level: r.level } : {}) });
}

/**
 * The render that shows the renamed id finishes the rename: without its seat the
 * renamed box would land wherever interactive ELK puts a new node. Called BEFORE the
 * seeds are read, with the new scene; nothing happens while the host has not applied
 * (or has refused) the rename.
 */
function applyPendingRename(scene: TbScene, build: (focus: string) => TbScene | null): void {
  const key = layoutKey();
  const ids = (s: TbScene | null): Set<string> | null =>
    s && new Set([...s.nodes, ...s.boundary].map((n) => n.id));
  let pr = pendingRename;
  if (pr && (pr.key !== key || Date.now() - pr.at > 60_000)) {
    pr = pendingRename = undefined;
  }
  const arrived = pr && scene.nodes.some((n) => n.id === pr!.select) ? pr : undefined;
  settleLevels({
    key,
    idsAt: (k) => {
      try {
        return ids(k === key ? scene : build(k.slice(k.lastIndexOf("|") + 1)));
      } catch {
        return null; // a half-typed file: that level says nothing now
      }
    },
    known: levelIds,
    held: heldIds,
    views: sidecar.views,
    done: renames,
    arrived: arrived ? { key: arrived.key, pairs: arrived.pairs, ...(arrived.level ? { level: arrived.level } : {}) } : null,
    move: moveRenamed,
  });
  if (!arrived) {
    return;
  }
  pendingRename = undefined;
  state.selection = new Set([arrived.select]);
  postSelection(); // the host's copy of the selection follows (palette commands read it)
}

// ------------------------------------------- designer assistance (docs/08 R12)
//
// The host computes the proposals (src/proposals.ts: an interface without an
// agent, a pin group by prefix, composed blocks wired in the design but not in
// the YAML, the components quick-uvm infers on an implicit-mode bench) and sends
// them as `proposals/full` for the view it shows; this strip only renders them
// and sends back what the user CHECKED (`applyProposals`). Never automatic:
// Apply or Dismiss (per view, until the set changes). What the apply created is
// flashed once on the next render (the new agent's pins, the new TB boxes).

const assist = document.getElementById("assist");
/** dismissed sets per view id: the signature of the set the user waved away */
const dismissedProposals = new Map<string, string>();
/** the ids drawn BEFORE an apply, to flash what it created on the next render;
 *  keyed by mode + layout key: the TB levels share `viewId`, and a root-level
 *  apply must not light every box of the Env level on the next drill */
let pendingFlash: { key: string; before: Set<string>; at: number } | undefined;
/** the set the strip shows (view + signature): kept as is while it stays the
 *  same, so a re-render does not reset the user's checkboxes */
let renderedAssist = "";

function flashKey(): string {
  return `${state.mode}|${layoutKey() ?? ""}`;
}

/** what an apply can create in the current view: claimed pins (RTL), boxes (TB) */
function flashableIds(): Set<string> {
  const ids = new Set<string>();
  if (state.mode === "tb") {
    for (const n of currentTbScene?.nodes ?? []) {
      if (!n.inferred) {
        ids.add(n.id);
      }
    }
  } else {
    canvas.querySelectorAll<SVGElement>(".pin[data-id]").forEach((p) => {
      if (p.dataset.id && CLAIMED_RE.test(p.getAttribute("class") ?? "")) {
        ids.add(p.dataset.id);
      }
    });
  }
  return ids;
}

function applyFlash(): void {
  const pf = pendingFlash;
  if (!pf) {
    return;
  }
  if (pf.key !== flashKey() || Date.now() - pf.at > 60_000) {
    pendingFlash = undefined;
    return;
  }
  const fresh = [...flashableIds()].filter((id) => !pf.before.has(id));
  if (!fresh.length) {
    return; // the host has not applied yet (a question of its own pending)
  }
  pendingFlash = undefined;
  const els = fresh
    .map((id) => canvas.querySelector<SVGElement>(`[data-id="${CSS.escape(id)}"]`))
    .filter((e): e is SVGElement => Boolean(e));
  els.forEach((e) => e.classList.add("flash"));
  setTimeout(() => els.forEach((e) => e.classList.remove("flash")), 1800);
}

/** applies proposals of the set `p`: the strip's Apply and the palette's rows
 *  share it, so both flash what was created and retire the set (docs/08 R12) */
function applyProposalItems(p: ProposalSet, items: ProposalApply[]): void {
  if (!items.length) {
    return;
  }
  pendingFlash = { key: flashKey(), before: flashableIds(), at: Date.now() };
  postAction("applyProposals", { items });
  // this exact set was acted upon: a render before the host's next
  // `proposals/full` (the config/overlay change arrives first) must not
  // re-show it — the next, different set will
  dismissedProposals.set(p.viewId, p.items.map((i) => i.id).join("\u0001"));
  if (assist) {
    assist.hidden = true;
  }
}

function renderAssist(): void {
  if (!assist) {
    return;
  }
  const p = state.proposals;
  const tb = state.mode === "tb";
  if (!p || p.viewId !== state.viewId || (p.mode === "tb") !== tb || !p.items.length) {
    assist.hidden = true;
    assist.replaceChildren();
    renderedAssist = "";
    return;
  }
  const sig = p.items.map((i) => i.id).join("\u0001");
  if (dismissedProposals.get(p.viewId) === sig) {
    assist.hidden = true;
    renderedAssist = "";
    return;
  }
  const shown = `${p.viewId}\u0001${sig}`;
  if (!assist.hidden && renderedAssist === shown) {
    // the same set is on screen: a rebuild would re-check every box, and an
    // unchecked ghost would be written anyway on "Write analysis" (review finding)
    return;
  }
  renderedAssist = shown;
  assist.replaceChildren();
  const ghosts = p.items.every((i) => i.kind === "materialize");
  assist.append(
    h(
      "span",
      "assist-title",
      ghosts
        ? "quick-uvm infers these on this bench (implicit mode) — write them into the YAML?"
        : "Designer assistance — the design suggests:"
    )
  );
  const boxes: { item: Proposal; cb: HTMLInputElement }[] = [];
  for (const it of p.items) {
    const lab = h("label", "assist-item");
    const cb = h("input", "");
    cb.type = "checkbox";
    cb.checked = true;
    lab.append(cb, h("span", "", it.label));
    if (it.detail) {
      lab.title = it.detail;
    }
    assist.append(lab);
    boxes.push({ item: it, cb });
  }
  if (ghosts) {
    assist.append(h("span", "assist-note", "Unchecked components will no longer be generated."));
  }
  const apply = h("button", "assist-btn", ghosts ? "Write analysis" : "Apply");
  apply.addEventListener("click", () => {
    const checked = boxes.filter((b) => b.cb.checked).map((b) => b.item);
    // the ghosts travel as ONE item: the kept ids — the unchecked become absent
    const items: ProposalApply[] = ghosts
      ? [{ kind: "materialize", args: {}, accept: checked.map((i) => i.id) }]
      : checked.map((i) => ({ kind: i.kind, args: i.args }));
    applyProposalItems(p, items);
  });
  const dismiss = h("button", "assist-btn secondary", "Dismiss");
  dismiss.addEventListener("click", () => {
    dismissedProposals.set(p.viewId, sig);
    assist.hidden = true;
  });
  const btns = h("span", "assist-actions");
  btns.append(apply, dismiss);
  assist.append(btns);
  assist.hidden = false;
}

// ------------------------------------------- temporary wire (docs/08 R10/R11)
//
// A press on a port's hotspot starts a dashed orthogonal wire that follows the
// pointer; the DROP decides, and every rule of what a drop means lives in the
// pure module src/webview/wiring.ts (tested in Node): on empty canvas a
// filtered menu at the drop point CREATES (R10 — a scoreboard fed by the agent,
// a coverage collector on it, an agent from a DUT pin), on a legal target it
// CONNECTS (R11 — the scoreboard endpoint, the pins joining an agent), on an
// illegal one it says why. Legality is computed once at the press and shown
// before the drop (.drop-ok / .drop-bad, the reason as a hint under the
// pointer); the nearest legal hotspot within WIRE_SNAP px snaps. Escape cancels.
// In the TB view a plain click on a hotspot arms click-click mode (R11's
// keyboard/touch fallback): the wire follows the pointer until the next press.

/** the snap radius, screen px (docs/08 R11: ~20 px, React Flow's connectionRadius) */
const WIRE_SNAP = 20;
/** a drop point outlives the host's chain of questions (a scoreboard asks up
 *  to four QuickPicks), not a session */
const DROP_TTL = 120_000;
const ROLE_RE = /\brole-(clock|reset|ignored)\b/;
/** the overlay's agent color on a pin = an agent already claims it */
const CLAIMED_RE = /\bagent-c\d\b/;

interface WireState {
  /** the TB origin; null in the RTL views, where `rtl` carries the pin */
  tb: WireOrigin | null;
  rtl: RtlWireOrigin | null;
  /** TB legality per target id (node or `<node>.<port>`); absent = the canvas */
  legal: Map<string, string | null>;
  /** RTL: the agent claiming each legal target pin, by pin id */
  agents: Map<string, string>;
  /** the node (TB) or pin (RTL) the wire starts from: a drop on it is a no-op */
  originId: string;
  /** the wire's start, diagram coordinates */
  x0: number;
  y0: number;
  /** the pointer at press, screen px */
  startX: number;
  startY: number;
  moved: boolean;
  /** click-click mode: the wire follows the pointer until the next press */
  armed: boolean;
  path: SVGElement | null;
  hint: HTMLElement | null;
}
let wire: WireState | undefined;

/** docs/08 R10 — the node a wire's drop is about to create lands at the drop
 *  point: `renderTb` moves the first new node of `kind` there (seeds, D21) */
let pendingDrop:
  | {
      key: string;
      kind: "tbsb" | "tbcov";
      x: number;
      y: number;
      /** the node ids BEFORE the gesture: the new one is the one not here */
      ids: Set<string>;
      at: number;
    }
  | undefined;

function clientToWorld(cx: number, cy: number): { x: number; y: number } {
  const cb = canvas.getBoundingClientRect();
  return {
    x: (cx - cb.left - state.tx) / state.k,
    y: (cy - cb.top - state.ty) / state.k,
  };
}

/** the center of a DOM element in diagram coordinates */
function centerWorld(elm: Element): { x: number; y: number } {
  const r = elm.getBoundingClientRect();
  return clientToWorld(r.left + r.width / 2, r.top + r.height / 2);
}

/** where a wire meets an RTL pin: its stub, not the label */
function pinAnchorEl(pin: Element): Element {
  return pin.querySelector(".stub") ?? pin;
}

/** the wire a press on `e.target` starts, or undefined (not a hotspot) */
function wireStartAt(e: PointerEvent): WireState | undefined {
  const t = e.target as Element;
  const base = {
    startX: e.clientX,
    startY: e.clientY,
    moved: false,
    armed: false,
    path: null,
    hint: null,
  };
  if (state.mode === "tb") {
    // a hotspot under a wire's hit stroke is still the hotspot (docs/04 level 3)
    const hit = (belowWires(e.clientX, e.clientY, t) ?? t).closest<SVGElement>(".tb-porthit");
    if (!hit || !currentTbScene || !currentTbLayout || !state.config) {
      return undefined;
    }
    const portId = hit.dataset.port ?? "";
    const origin = wireOriginOf(currentTbScene, state.config, portId, childConfigs);
    const a = origin ? anchor(currentTbLayout, origin.nodeId, portId) : null;
    if (!origin || !a) {
      return undefined;
    }
    return {
      ...base,
      tb: origin,
      rtl: null,
      legal: wireTargets(currentTbScene, state.config, origin, childConfigs),
      agents: new Map(),
      originId: origin.nodeId,
      x0: a.x,
      y0: a.y,
    };
  }
  if (state.mode !== "symbol" && state.mode !== "schematic") {
    return undefined;
  }
  // RTL: a pin of the symbol (the DUT) or of a child block in the schematic.
  // Boundary flags are NOT origins — a drag on a flag MOVES it (docs/04); the
  // inspector keeps "Agent from selection" for them. Clock/reset/ignored pins
  // belong to no agent, and a fold's pins have no single module behind them.
  const pin = t.closest<SVGElement>(".pin");
  const port = pin?.dataset.port;
  if (!pin || !port || t.closest(".foldbtn")) {
    return undefined;
  }
  const owner = state.mode === "schematic" ? pin.dataset.inst : state.viewId;
  const cls = pin.getAttribute("class") ?? "";
  if (!owner || ROLE_RE.test(cls)) {
    return undefined;
  }
  // a pin an agent already claims starts no wire: it can neither join a second
  // agent (port-claimed is an ERROR in checkConfig) nor seed a new one; the
  // overlay colors it, so the press reads as "taken" (review finding)
  if (CLAIMED_RE.test(cls)) {
    return undefined;
  }
  // in the schematic the pin's label sits INSIDE the block: a press on it keeps
  // dragging the block, as before — the stub outside the edge starts the wire
  if (state.mode === "schematic" && t.closest(".pin-label")) {
    return undefined;
  }
  // the legal targets: the DUT pins an agent already claims (the overlay
  // colors them — on the symbol, where the overlay is drawn): the dragged pins
  // can JOIN that agent
  const agents = new Map<string, string>();
  if (state.mode === "symbol" && state.overlay) {
    const byPort = new Map<string, string>();
    state.overlay.agents.forEach((a) => a.pins.forEach((p) => byPort.set(p, a.name)));
    canvas.querySelectorAll<SVGElement>(".pin[data-id]").forEach((p) => {
      const ag = p.dataset.port ? byPort.get(p.dataset.port) : undefined;
      if (ag && p !== pin && p.dataset.id && CLAIMED_RE.test(p.getAttribute("class") ?? "")) {
        agents.set(p.dataset.id, ag);
      }
    });
  }
  const c = centerWorld(pinAnchorEl(pin));
  return {
    ...base,
    tb: null,
    rtl: { port, owner, iface: pin.classList.contains("iface") },
    legal: new Map(),
    agents,
    originId: pin.dataset.id ?? "",
    x0: c.x,
    y0: c.y,
  };
}

/** draws the wire and shows the legality (once: past DRAG_MIN, or when armed) */
function wireBegin(): void {
  if (!wire || wire.path) {
    return;
  }
  wire.path = el("path", { class: "wire-temp" });
  viewport?.append(wire.path);
  wire.hint = h("div", "wirehint");
  wire.hint.hidden = true;
  document.body.append(wire.hint);
  canvas.classList.add("wiring");
  for (const [id, reason] of wire.legal) {
    const cls = reason === null ? "drop-ok" : "drop-bad";
    const sel = `.tbnode[data-id="${CSS.escape(id)}"], .tb-porthit[data-port="${CSS.escape(id)}"]`;
    canvas.querySelectorAll<SVGElement>(sel).forEach((n) => n.classList.add(cls));
  }
  for (const id of wire.agents.keys()) {
    canvas
      .querySelector<SVGElement>(`.pin[data-id="${CSS.escape(id)}"]`)
      ?.classList.add("drop-ok");
  }
}

interface WireTarget {
  id: string;
  /** null = legal; "" = the origin itself (a no-op); else why it is illegal */
  reason: string | null;
  el: Element;
}

/** the drop target under (cx,cy), snapped to the nearest legal hotspot within WIRE_SNAP */
function wireTargetAt(cx: number, cy: number): WireTarget | null {
  const w = wire;
  if (!w) {
    return null;
  }
  let best: SVGElement | null = null;
  let bestD = WIRE_SNAP;
  for (const p of Array.from(
    canvas.querySelectorAll<SVGElement>(".tb-porthit.drop-ok, .pin.drop-ok")
  )) {
    const r = (p.classList.contains("pin") ? pinAnchorEl(p) : p).getBoundingClientRect();
    const d = Math.hypot(r.left + r.width / 2 - cx, r.top + r.height / 2 - cy);
    if (d <= bestD) {
      best = p;
      bestD = d;
    }
  }
  if (best) {
    // a TB hotspot is keyed by its port id; an RTL pin by its pin id (its
    // `data-port` is the bare NAME — the agents map would miss it)
    const id = best.classList.contains("tb-porthit") ? best.dataset.port : best.dataset.id;
    return { id: id ?? "", reason: null, el: best };
  }
  // a box or a hotspot under a wire's hit stroke is still the target
  const under = belowWires(cx, cy, document.elementFromPoint(cx, cy));
  if (!under) {
    return null;
  }
  if (w.tb) {
    const hit = under.closest<SVGElement>(".tb-porthit");
    const node = under.closest<SVGElement>(".tbnode[data-id]");
    const nodeId = hit?.dataset.node ?? node?.dataset.id;
    if (!nodeId) {
      return null; // the canvas (a boundary flag is no target either)
    }
    const portId = hit?.dataset.port;
    const id = portId && w.legal.has(portId) ? portId : nodeId;
    if (nodeId === w.originId) {
      return { id, reason: "", el: under };
    }
    return w.legal.has(id) ? { id, reason: w.legal.get(id) ?? null, el: under } : null;
  }
  const pin = under.closest<SVGElement>(".pin[data-id]");
  const id = pin?.dataset.id;
  if (!pin || !id) {
    return null;
  }
  if (id === w.originId) {
    return { id, reason: "", el: pin };
  }
  return w.agents.has(id) ? { id, reason: null, el: pin } : null;
}

/** the wire follows the pointer; its end snaps to a legal hotspot; the hint
 *  names why the target under the pointer is illegal */
function wireFollow(cx: number, cy: number): void {
  const w = wire;
  if (!w?.path) {
    return;
  }
  const tgt = wireTargetAt(cx, cy);
  canvas.querySelectorAll(".drop-near").forEach((n) => n.classList.remove("drop-near"));
  let end = clientToWorld(cx, cy);
  if (tgt && tgt.reason === null) {
    const isPin = tgt.el.classList.contains("pin");
    if (isPin || tgt.el.classList.contains("tb-porthit")) {
      end = centerWorld(isPin ? pinAnchorEl(tgt.el) : tgt.el);
      tgt.el.classList.add("drop-near");
    }
  }
  const midX = (w.x0 + end.x) / 2;
  w.path.setAttribute("d", `M${w.x0} ${w.y0} H${midX} V${end.y} H${end.x}`);
  if (w.hint) {
    if (tgt?.reason) {
      w.hint.textContent = tgt.reason;
      w.hint.hidden = false;
      w.hint.style.left = `${cx + 14}px`;
      w.hint.style.top = `${cy + 14}px`;
    } else {
      w.hint.hidden = true;
    }
  }
}

/** removes the wire, the hint and the legality classes */
function wireEnd(): void {
  if (!wire) {
    return;
  }
  wire.path?.remove();
  wire.hint?.remove();
  canvas.classList.remove("wiring");
  canvas
    .querySelectorAll(".drop-ok, .drop-bad, .drop-near")
    .forEach((n) => n.classList.remove("drop-ok", "drop-bad", "drop-near"));
  wire = undefined;
}

/** a transient message at the pointer (an illegal drop's reason) */
function wireToast(text: string, cx: number, cy: number, note = false): void {
  // `note`: information, not a refusal (docs/08 R7 — "already aligned")
  const d = h("div", `wirehint toast${note ? " note" : ""}`, text);
  d.style.left = `${cx + 14}px`;
  d.style.top = `${cy + 14}px`;
  document.body.append(d);
  setTimeout(() => d.remove(), 1800);
}

/** the DUT pins selected alongside the origin (same module, usable for an agent) */
function selectedWirePorts(owner: string): string[] {
  const out: string[] = [];
  for (const id of state.selection) {
    const p = canvas.querySelector<SVGElement>(`.pin[data-id="${CSS.escape(id)}"]`);
    const port = p?.dataset.port;
    const cls = p?.getAttribute("class") ?? "";
    if (!p || !port || p.classList.contains("iface") || ROLE_RE.test(cls) || CLAIMED_RE.test(cls)) {
      continue; // interfaces, clock/reset/ignored and claimed pins do not travel
    }
    const pOwner = state.mode === "schematic" ? p.dataset.inst : state.viewId;
    if (pOwner === owner) {
      out.push(port);
    }
  }
  return out;
}

function runWireChoice(c: WireChoice, drop: { x: number; y: number }): void {
  const key = layoutKey();
  if (c.creates && key && currentTbScene) {
    pendingDrop = {
      key,
      kind: c.creates,
      x: drop.x,
      y: drop.y,
      // ghosts excluded: a declared scoreboard may take a ghost's id (`sb:sbd`)
      // and must still count as NEW (review finding)
      ids: new Set(currentTbScene.nodes.filter((n) => !n.inferred).map((n) => n.id)),
      at: Date.now(),
    };
  }
  postAction(c.action, c.args);
}

/** the drop: a no-op on the origin, the reason on an illegal target, ONE legal
 *  outcome applied directly, several (or a canvas drop) as a menu at the point */
function wireDrop(cx: number, cy: number): void {
  const w = wire;
  if (!w) {
    return;
  }
  const tgt = wireTargetAt(cx, cy);
  const drop = clientToWorld(cx, cy);
  wireEnd();
  if (tgt?.reason === "") {
    return;
  }
  if (tgt?.reason) {
    wireToast(tgt.reason, cx, cy);
    return;
  }
  let choices: WireChoice[];
  if (w.tb) {
    if (!currentTbScene || !state.config) {
      return;
    }
    choices = tgt
      ? wireChoices(currentTbScene, state.config, w.tb, tgt.id, childConfigs)
      : wireChoicesOnCanvas(currentTbScene, state.config, w.tb, childConfigs);
  } else if (w.rtl) {
    const agent = tgt ? w.agents.get(tgt.id) ?? null : null;
    if (tgt && !agent) {
      return; // a target without an agent cannot happen (the map built it)
    }
    choices = rtlWireChoices(w.rtl, selectedWirePorts(w.rtl.owner), agent);
  } else {
    return;
  }
  if (!choices.length) {
    const why = tgt
      ? "Nothing to connect here."
      : w.tb?.kind === "sb-port"
        ? `No other agent can be the ${w.tb.field}.`
        : w.tb?.kind === "sub-port"
          ? w.tb.drivenBy
            ? `${w.tb.subenv}.${w.tb.port} is already driven by ${w.tb.drivenBy} — remove that connection first.`
            : "No free port of the right direction on another block."
          : "Nothing to create here.";
    wireToast(why, cx, cy);
    return;
  }
  if (tgt && choices.length === 1) {
    runWireChoice(choices[0], drop);
    return;
  }
  openCtxMenu(
    cx,
    cy,
    choices.map((c) => ({ label: c.label, action: () => runWireChoice(c, drop) }))
  );
}

// an armed wire (click-click) dies with a press outside the canvas — the
// inspector, the header — like the context menu (capture: before any handler)
window.addEventListener(
  "pointerdown",
  (e) => {
    if (wire?.armed && !canvas.contains(e.target as Node)) {
      wireEnd();
    }
  },
  true
);

// ------------------------------- hand-routed wires: gestures (docs/04 level 3)

/** how near a press must be to a wire's line / corner, in screen px */
const WIRE_TOL = 6;

interface WireSegDrag {
  grab: WireGrab;
  /** the layout key the drag started on */
  key: string;
  startX: number;
  startY: number;
  moved: boolean;
}
let wdrag: WireSegDrag | undefined;

/** the edges of the current multi-node view, as the wire rules see them */
function sceneWireEdges(): readonly WireEdge[] {
  return state.mode === "tb" ? (currentTbScene?.edges ?? []) : (currentScene?.edges ?? []);
}

/** the edge a pointer event is on (a hover preview's wires are not the view's) */
function wireEdgeAt(target: EventTarget | null): string | null {
  const g = (target as Element | null)?.closest?.<SVGElement>(".edge, .tb-edge");
  return g && !g.closest(".tb-preview") ? (g.dataset.edge ?? null) : null;
}

/** what a press at a client point holds, in the wire group of `edgeId` */
function wireGrabAt(edgeId: string, cx: number, cy: number): WireGrab | null {
  const drawn = currentWires;
  if (!drawn) {
    return null;
  }
  const geoms = wireGroup(sceneWireEdges(), edgeId)
    .map((id) => drawn.geoms.get(id))
    .filter((g): g is WireGeom => Boolean(g));
  return grabWire(geoms, clientToWorld(cx, cy), Math.max(WIRE_TOL / state.k, 3), GRID);
}

/** the cursor says what a drag would move: left / right, up / down, both */
function setWireCursor(kind: "" | WireGrab["kind"], dragging: boolean): void {
  canvas.classList.toggle("wire-cur-v", kind === "v");
  canvas.classList.toggle("wire-cur-h", kind === "h");
  canvas.classList.toggle("wire-cur-c", kind === "corner");
  canvas.classList.toggle("wire-dragging", dragging);
}

function hoverWireCursor(e: PointerEvent): void {
  let kind: "" | WireGrab["kind"] = "";
  if (e.buttons === 0 && draggable() && !e.shiftKey && !e.ctrlKey && !e.metaKey && !wire) {
    const edgeId = wireEdgeAt(e.target);
    // over a port hotspot the press starts the temporary wire, not a segment drag
    const hotspot =
      edgeId &&
      state.mode === "tb" &&
      belowWires(e.clientX, e.clientY, e.target as Element)?.closest(".tb-porthit");
    kind = (edgeId && !hotspot && wireGrabAt(edgeId, e.clientX, e.clientY)?.kind) || "";
  }
  setWireCursor(kind, false);
}

/** the end of a wire drag: a drop that is not valid is refused and says why;
 *  a valid one freezes the whole wire group and is one undo step */
function wireDragEnd(w: WireSegDrag, cx: number, cy: number): void {
  const res =
    layoutKey() === w.key
      ? dragWire(w.grab, (cx - w.startX) / state.k, (cy - w.startY) / state.k, GRID)
      : null;
  wirePreview = res;
  dragReroute(); // the final preview: its validity is what `bad` reports
  const bad = res?.moved.map((id) => currentWires?.bad.get(id)).find(Boolean);
  wirePreview = null;
  if (!res || !res.moved.length || bad) {
    redrawWires(); // back to what is stored
    if (bad) {
      wireToast(`A hand-placed wire cannot go there: ${wireStateText(bad)}.`, cx, cy);
    }
    return;
  }
  const patch: Record<string, string | null> = {};
  // (a sibling whose own route is dormant is not in `routes`: it keeps waiting)
  for (const [id, route] of Object.entries(res.routes)) {
    patch[id] = formatRoute(route);
  }
  // a hand-placed route belongs to an arrangement: an un-arranged view is
  // pinned first, like any gesture that fixes a place (D21)
  pinViewIfUnseeded(w.key);
  pushAnnotUndo(Object.keys(patch));
  storeRoutes(w.key, patch);
  redrawWires();
}

/** drops a wire drag in flight (Escape, a lost button, a render under it):
 *  nothing is stored, the wires are drawn again as they are stored. A drag
 *  past the threshold holds the pointer: its release still clicks the canvas,
 *  and that click must not clear the selection (`swallowClick`) */
function cancelWireDrag(redraw = true, swallowClick = false): void {
  const moved = Boolean(wdrag?.moved);
  wdrag = undefined;
  if (wirePreview || moved) {
    wirePreview = null;
    setWireCursor("", false);
    if (moved && swallowClick) {
      suppressClick = true;
    }
    if (redraw) {
      redrawWires();
    }
  }
}

/** docs/08 R10/R11 keep their hotspots: in the verification view the wires
 *  are drawn ABOVE the boxes, and a wire's wide hit stroke reaches over the
 *  port hotspot its own stub ends in — a press there must still start the
 *  temporary wire, not a segment drag (review finding). The element under a
 *  point that is not a wire. */
function belowWires(cx: number, cy: number, top: Element | null): Element | null {
  if (!top?.closest(".tb-edge, .edge")) {
    return top;
  }
  for (const el of document.elementsFromPoint(cx, cy)) {
    if (!el.closest(".tb-edge, .edge")) {
      return el;
    }
  }
  return null;
}

/** redraws the wires from the mirror, with the selection's classes back on them */
function redrawWires(): void {
  dragReroute();
  applySelectionClasses();
  refreshMinimap();
}

/** the edges of `edgeId`'s wire group that have a hand-placed route */
function routedInGroup(edgeId: string): string[] {
  const stored = viewRouteText();
  return wireGroup(sceneWireEdges(), edgeId).filter((id) => id in stored);
}

/** "Reset route": the whole wire group goes back to the automatic router */
function resetWireRoutes(edgeId: string): void {
  const key = layoutKey();
  const ids = routedInGroup(edgeId);
  if (!key || !ids.length) {
    return;
  }
  pushAnnotUndo(ids);
  const patch: Record<string, string | null> = {};
  for (const id of ids) {
    patch[id] = null;
  }
  storeRoutes(key, patch);
  redrawWires();
}

/** every hand-placed route of the view, back to automatic (the palette) */
function resetAllWireRoutes(): void {
  const key = layoutKey();
  const ids = Object.keys(viewRouteText(key));
  if (!key || !ids.length) {
    return;
  }
  pushAnnotUndo(ids);
  const patch: Record<string, string | null> = {};
  for (const id of ids) {
    patch[id] = null;
  }
  storeRoutes(key, patch);
  redrawWires();
}

/** the context-menu / palette entries of a wire: nothing unless its group has
 *  a hand-placed route */
function wireMenuItems(edgeId: string): CtxItem[] {
  const ids = routedInGroup(edgeId);
  if (!ids.length) {
    return [];
  }
  const items: CtxItem[] = [];
  const why = ids.map((id) => currentWires?.dormant.get(id)).find(Boolean);
  if (why) {
    items.push({
      label: `Hand-placed route suspended: ${wireStateText(why)}`,
      info: true,
      action: () => {},
    });
  }
  items.push({ label: "Reset wire route", action: () => resetWireRoutes(edgeId) });
  return items;
}

let pan: { x: number; y: number } | undefined;
canvas.addEventListener("pointerdown", (e) => {
  // any press cancels a scheduled hover peek: otherwise it would fire in the
  // middle of a drag/click just started
  clearTimeout(hoverTimer);
  hoverKey = "";
  // docs/08 R10/R11 — the temporary wire: in click-click mode this press is
  // the drop; otherwise a press on a port's hotspot starts a wire candidate
  // (the pointer is captured only past DRAG_MIN, like the node drag)
  if (wire && e.button !== 0) {
    wireEnd(); // a middle/right press cancels the wire: the pan must not start under it
  }
  if (e.button === 0 && wire?.armed) {
    e.preventDefault();
    // captured, so the release — and the click `suppressClick` swallows —
    // reach the canvas even when the pointer is let go outside it
    canvas.setPointerCapture(e.pointerId);
    wireDrop(e.clientX, e.clientY);
    suppressClick = true;
    return;
  }
  if (e.button === 0) {
    const w = wireStartAt(e);
    if (w) {
      wire = w;
      return;
    }
  }
  // docs/08 R21 — an open note / title editor commits on this press, and it
  // must do so NOW: its blur comes after this handler, and the commit redraws
  // the notes — a drag built first would hold detached elements and stale
  // rectangles (review finding)
  closeAnnotEditor(true);
  // docs/08 R21 — a frame is dragged by its title tab (its members move), a
  // note by its body; a note that is part of a multi-selection moves with it
  if (e.button === 0 && annotatable()) {
    const t0 = e.target as Element;
    const frameEl = t0.closest<SVGElement>(".frame");
    const noteEl = t0.closest<SVGElement>(".note");
    const pressed = (frameEl ?? noteEl)?.dataset.id ?? "";
    if (pressed) {
      const ids = frameEl
        ? viewAnnots().frames[pressed]?.members ?? []
        : state.selection.has(pressed) && state.selection.size > 1
          ? [...state.selection]
          : [pressed];
      const items = dragItemsFor(ids);
      if (items.length) {
        drag = {
          items,
          // a frame is steered by its first block (the alignment guides read
          // the primary's pins); a note has none and snaps to the grid
          primary: (items.find((it) => !isNoteId(it.nodeId)) ?? items[0]).nodeId,
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
          before: capturePositions(),
        };
      }
      return; // a frame with nothing on screen has no tab; a press here is a click
    }
  }
  // the title of the shown test: what is in the test moves with it, like a frame's
  if (e.button === 0 && draggable()) {
    const head = (e.target as Element).closest<SVGElement>(".test-head");
    if (head) {
      const items = (e.target as Element).closest(".test-pick")
        ? []
        : dragItemsFor(currentTbScene?.test?.members ?? []);
      if (items.length) {
        drag = {
          items,
          primary: items[0].nodeId,
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
          before: capturePositions(),
        };
      }
      return;
    }
  }
  // docs/04 level 3 — a press on a wire is a wire-drag candidate (a segment,
  // a corner, a junction). Shift is the cone gesture and Ctrl the selection
  // toggle: with either the press stays a click
  if (e.button === 0 && draggable() && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
    const edgeId = wireEdgeAt(e.target);
    const key = layoutKey();
    const grab = edgeId && key ? wireGrabAt(edgeId, e.clientX, e.clientY) : null;
    if (grab && key) {
      wdrag = { grab, key, startX: e.clientX, startY: e.clientY, moved: false };
      return;
    }
  }
  // drag of a node or of a boundary flag in the schematic, with the left button
  // (docs/04: the positions belong to the user); the fold button keeps its
  // click
  if (e.button === 0 && draggable()) {
    const t = e.target as Element;
    const nodeEl = t.closest<SVGElement>(
      state.mode === "tb" ? ".tbnode, .tb-bport" : ".inode, .bport"
    );
    if (nodeEl && !t.closest(".foldbtn")) {
      const pressedId = nodeEl.dataset.id ?? "";
      // the convention of diagram editors: dragging a member of the selection
      // moves the whole selection; dragging an element outside it moves only
      // the element, without touching the selection
      const ids =
        state.selection.has(pressedId) && state.selection.size > 1
          ? [...state.selection]
          : [pressedId];
      // only nodes/flags and notes; the nets or pins in the selection are ignored
      const items = dragItemsFor(ids);
      if (items.length) {
        // only a drag candidate: the pointer is NOT captured yet — capture
        // re-targets the click to the canvas (Chrome) and would break the selection;
        // the capture is done only when the DRAG_MIN threshold is exceeded (pointermove)
        drag = {
          items,
          primary: pressedId,
          startX: e.clientX,
          startY: e.clientY,
          moved: false,
          before: capturePositions(), // the undo entry (push at drag-end)
        };
        return;
      }
    }
  }
  // left-click on the background: selection lasso; the pan is reserved for
  // the middle button
  const onElement = (e.target as Element).closest("[data-id]");
  if (e.button === 0 && !onElement) {
    const op = marqueeOp({ shift: e.shiftKey, ctrl: e.ctrlKey || e.metaKey });
    marquee = {
      x0: e.clientX,
      y0: e.clientY,
      op,
      base: op === "replace" ? new Set() : new Set(state.selection),
      rect: null,
      candidates: null,
    };
    return;
  }
  if (e.button === 1) {
    e.preventDefault(); // without the default autoscroll of the middle button
    pan = { x: e.clientX - state.tx, y: e.clientY - state.ty };
    canvas.classList.add("panning");
    canvas.setPointerCapture(e.pointerId);
  }
});
canvas.addEventListener("pointermove", (e) => {
  if (wire) {
    if (!wire.moved && !wire.armed) {
      if (
        Math.abs(e.clientX - wire.startX) + Math.abs(e.clientY - wire.startY) <
        DRAG_MIN
      ) {
        return; // still a click
      }
      wire.moved = true;
      canvas.setPointerCapture(e.pointerId);
      wireBegin();
    }
    wireFollow(e.clientX, e.clientY);
    return;
  }
  if (wdrag && !(e.buttons & 1)) {
    // the button was let go where the canvas could not hear it (before the
    // pointer was captured): the candidate must not turn into a drag that
    // follows a pointer with no button down
    cancelWireDrag();
  }
  if (wdrag) {
    // docs/04 level 3 — the live preview: always computed from the grab
    if (!wdrag.moved) {
      if (
        Math.abs(e.clientX - wdrag.startX) + Math.abs(e.clientY - wdrag.startY) <
        DRAG_MIN
      ) {
        return; // still a click: it selects the net
      }
      wdrag.moved = true;
      canvas.setPointerCapture(e.pointerId);
      setWireCursor(wdrag.grab.kind, true);
    }
    wirePreview = dragWire(
      wdrag.grab,
      (e.clientX - wdrag.startX) / state.k,
      (e.clientY - wdrag.startY) / state.k,
      GRID
    );
    dragReroute();
    return;
  }
  if (drag) {
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.moved) {
      if (Math.abs(dx) + Math.abs(dy) < DRAG_MIN) {
        return; // still a click gesture, not a drag
      }
      drag.moved = true;
      canvas.setPointerCapture(e.pointerId);
    }
    // alignment to the neighbors' PORTS (guides) OR grid snap, per axis:
    // the ports of the primary (grabbed) node align to a port of another block;
    // the group moves with the same displacement, so the relative offsets between
    // the selection members are kept exactly
    const primaryId = drag.primary;
    const prim = drag.items.find((it) => it.nodeId === primaryId) ?? drag.items[0];
    const rawX = prim.origX + dx / state.k;
    const rawY = prim.origY + dy / state.k;
    const draggedIds = new Set(drag.items.map((it) => it.nodeId));
    // the RTL pin ends (stub tips, with the markers) are the alignment
    // points — the guides pass through them, not through the block edges; TB has no
    // stubs, it uses the ports directly (tips=null)
    const tips =
      state.mode === "schematic" && currentScene && currentLayout
        ? pinTipOffsets(currentScene, currentLayout)
        : null;
    const a = alignSnap(
      nodeAlignPts(primaryId, rawX, rawY, tips),
      nodePortPoints(draggedIds, tips),
      ALIGN_THRESH / state.k
    );
    // alignment if it exists (can be off-grid), otherwise grid snap
    const finalX = a.vLine ? rawX + a.dx : Math.round(rawX / GRID) * GRID;
    const finalY = a.hLine ? rawY + a.dy : Math.round(rawY / GRID) * GRID;
    const gdx = finalX - prim.origX;
    const gdy = finalY - prim.origY;
    for (const it of drag.items) {
      const nx = it.origX + gdx;
      const ny = it.origY + gdy;
      it.child.x = nx;
      it.child.y = ny;
      it.el.setAttribute("transform", `translate(${nx},${ny})`);
    }
    // the routes follow the current positions (docs/04): live re-routing (RTL or TB)
    dragReroute();
    renderAlignGuides(a); // above the re-routed edges
    return;
  }
  if (marquee) {
    const dx = e.clientX - marquee.x0;
    const dy = e.clientY - marquee.y0;
    if (!marquee.rect) {
      if (Math.abs(dx) + Math.abs(dy) < DRAG_MIN) {
        return; // still a click gesture
      }
      marquee.rect = el("rect", { class: "marquee" });
      canvas.append(marquee.rect);
      marquee.candidates = marqueeCandidates();
      canvas.setPointerCapture(e.pointerId);
    }
    const cb = canvas.getBoundingClientRect();
    const x1 = Math.min(marquee.x0, e.clientX);
    const y1 = Math.min(marquee.y0, e.clientY);
    const x2 = Math.max(marquee.x0, e.clientX);
    const y2 = Math.max(marquee.y0, e.clientY);
    marquee.rect.setAttribute("x", String(x1 - cb.left));
    marquee.rect.setAttribute("y", String(y1 - cb.top));
    marquee.rect.setAttribute("width", String(x2 - x1));
    marquee.rect.setAttribute("height", String(y2 - y1));
    // the live selection (src/webview/arrange.ts, pure — test:arrange): the
    // rectangle's targets, combined with the selection at the press by the
    // lasso's operation. By default only the targets completely enclosed
    // ("window"); with quickuvm.lassoMode=intersect also those merely touched
    // ("crossing"); with =direction the drag chooses — left-to-right a window,
    // right-to-left a crossing (the CAD convention), drawn solid vs. dashed.
    //
    // Ctrl TOGGLES, it does not merely add: an enclosed element already in the base
    // is removed. That is what Ctrl+click already does (`selection.delete(id)` or
    // add), and one modifier must not mean two things. Shift only adds,
    // Ctrl+Shift only subtracts (docs/08 R7).
    //
    // `base` is frozen for the whole drag, so this is stable while the pointer moves:
    // sweeping OVER an already-selected element removes it, sweeping back OFF restores
    // it. Computing against the live selection instead would flip it on every frame.
    const rule = lassoRule(uiConfig.lasso, dx);
    marquee.rect.setAttribute(
      "class",
      `marquee${rule === "intersect" ? " crossing" : ""}${
        marquee.op === "subtract" ? " subtract" : ""
      }`
    );
    state.selection = marqueeSelection(
      marquee.base,
      lassoHits(
        { left: x1, top: y1, right: x2, bottom: y2 },
        marquee.candidates ?? [],
        rule
      ),
      marquee.op
    );
    applySelectionClasses();
    return;
  }
  if (pan) {
    state.tx = e.clientX - pan.x;
    state.ty = e.clientY - pan.y;
    autoCam = false; // the camera is now the user's
    applyTransform();
    return;
  }
  hoverWireCursor(e); // docs/04 level 3: what a press here would hold
});
canvas.addEventListener("pointerup", (e) => {
  if (wdrag) {
    const w = wdrag;
    wdrag = undefined;
    if (!w.moved) {
      return; // a click: the click handler selects the net
    }
    canvas.releasePointerCapture(e.pointerId);
    setWireCursor("", false);
    wireDragEnd(w, e.clientX, e.clientY);
    // the pressed wire was redrawn under the pointer: its click may never come
    // (the frame-tab trap), and must not be the user's next one
    suppressClick = true;
    setTimeout(() => {
      suppressClick = false;
    }, 0);
    return;
  }
  if (wire) {
    if (wire.armed) {
      return; // click-click mode: the drop is the NEXT press
    }
    if (!wire.moved) {
      if (wire.tb) {
        // R11's fallback: a plain click on a TB hotspot arms click-click mode
        // — the wire follows the pointer until the next press
        wire.armed = true;
        wireBegin();
        wireFollow(e.clientX, e.clientY);
        suppressClick = true; // not a selection click on the box
      } else {
        wire = undefined; // RTL: the click selects the pin, as before
      }
      return;
    }
    canvas.releasePointerCapture(e.pointerId);
    wireDrop(e.clientX, e.clientY);
    suppressClick = true;
    return;
  }
  if (drag) {
    const key = layoutKey();
    if (drag.moved && key) {
      pushPosUndo(drag.before); // the move becomes undoable with Ctrl+Z
      // the first position gesture makes the arrangement of the user's ENTIRE
      // view (docs/04): all the current positions are persisted, not
      // just the dragged elements — with partial seeds, interactive ELK would
      // re-place the unpersisted elements (flags, untouched nodes) differently
      // than the layout the user sees now. The key is per level
      // in TB (`tb:<config>|<focus>`), viewId in RTL
      const nodes: Record<string, { x: number; y: number }> = {};
      dragEachPos((id, x, y) => {
        const n = sidecarNode(key, id);
        n.x = x;
        n.y = y;
        nodes[id] = { x, y };
      });
      post({ v: 1, type: "layout/snapshot", viewId: key, nodes });
      suppressClick = true;
      // ...but the click may never come: a frame's tab and a note are REDRAWN
      // during their own drag, the browser dispatches no click for a press
      // whose element is gone, and the flag then swallowed the user's NEXT
      // click (review finding). The drag's own click, if any, is dispatched
      // before this timer runs.
      setTimeout(() => {
        suppressClick = false;
      }, 0);
      // docs/08 R21 — the notes' new places, and the containment test: a moved
      // item that has no frame and was dropped inside one joins it. The undo
      // entry is the drag's own (pushed above, before any of this).
      const notePos: Record<string, { x: number; y: number }> = {};
      const movedRects: { id: string; rect: Rect; from: Rect }[] = [];
      for (const it of drag.items) {
        if (isNoteId(it.nodeId)) {
          notePos[it.nodeId] = { x: it.child.x ?? 0, y: it.child.y ?? 0 };
        }
        const r = annotRectOf(it.nodeId);
        if (r) {
          // `from`: where it was at the press — an item joins a frame by
          // ENTERING its box, not by being nudged inside it
          movedRects.push({ id: it.nodeId, rect: r, from: { ...r, x: it.origX, y: it.origY } });
        }
      }
      const placed = moveNotes(viewAnnots(), notePos);
      commitAnnots(
        dropIntoFrames(placed, frameRects(placed, annotRectOf), movedRects),
        false
      );
    }
    clearAlignGuides();
    drag = undefined;
    canvas.releasePointerCapture(e.pointerId);
    refreshMinimap(); // the world bounds may have moved along with the block
    // and the bounds for fit are updated (as in fitView): otherwise a
    // resize with autoCam would fit onto the PRE-drag bounds, divergent from
    // the minimap (the adversarial review of the minimap)
    if (state.mode === "schematic" && currentLayout) {
      contentBounds = withAnnotBounds(layoutBounds(currentLayout));
    } else if (state.mode === "tb" && currentTbLayout) {
      contentBounds = withAnnotBounds(tbBounds(currentTbLayout));
    }
    return;
  }
  if (marquee) {
    if (marquee.rect) {
      marquee.rect.remove();
      canvas.releasePointerCapture(e.pointerId);
      postSelection();
      renderInspectorHere();
      suppressClick = true; // the click after the lasso does not clear the selection
    }
    // without the threshold exceeded: a simple click — the click handler decides
    marquee = undefined;
    return;
  }
  if (pan) {
    scheduleCameraSave();
  }
  pan = undefined;
  canvas.classList.remove("panning");
  canvas.releasePointerCapture(e.pointerId);
});

// -------------------------------------------------------------- camera

let camTimer: ReturnType<typeof setTimeout> | undefined;

/** retains the view's camera (session state) after the pan/zoom has
 *  stabilized; center-based: the visible center in diagram coordinates + zoom */
function scheduleCameraSave(): void {
  if (camTimer) {
    clearTimeout(camTimer);
  }
  camTimer = setTimeout(() => {
    const viewId = layoutKey();
    if (!viewId) {
      return;
    }
    const vw = canvas.clientWidth || 800;
    const vh = canvas.clientHeight || 600;
    const cx = (vw / 2 - state.tx) / state.k;
    const cy = (vh / 2 - state.ty) / state.k;
    sessionCameras.set(viewId, { cx, cy, zoom: state.k });
  }, 800);
}

/**
 * On panel resize: the automatic fits are recomputed, and the
 * user's cameras keep their center (without content "escaped" outside
 * the window — the first fit can run before the webview
 * has the final dimension).
 */
function onViewportResize(): void {
  const vw = canvas.clientWidth;
  const vh = canvas.clientHeight;
  if (!vw || !vh || (vw === lastVW && vh === lastVH)) {
    return;
  }
  if (autoCam) {
    fit(contentBounds);
    refreshMinimap(); // new anchoring corner after resize
    return;
  }
  if (lastVW && lastVH) {
    const cx = (lastVW / 2 - state.tx) / state.k;
    const cy = (lastVH / 2 - state.ty) / state.k;
    state.tx = vw / 2 - cx * state.k;
    state.ty = vh / 2 - cy * state.k;
    applyTransform();
  }
  lastVW = vw;
  lastVH = vh;
  refreshMinimap(); // new anchoring corner + new view rectangle
}
// both sources, deduplicated through a guard on dimensions: ResizeObserver on
// the #main container (not on the canvas — RO does not fire on SVG elements
// in Chromium) and the window.resize event (RO delivers on render
// frames, which in hidden/throttled documents do not run)
new ResizeObserver(onViewportResize).observe(
  document.getElementById("main") as HTMLElement
);
window.addEventListener("resize", onViewportResize);

// ------------------------------------------ "+" affordances (docs/08 R1)
//
// Creation at the point of attention: hovering (or selecting) an agent shows a
// small strip above its box — "+ scoreboard", "+ coverage" — that runs the SAME
// add actions as the sidebar palette, with this agent already filled in; the Env
// box at the root offers the three bench-level adds. The YAML mutation does not
// move, only the trigger does (Kaoto's hover "+", draw.io's hover arrows, Visual
// Paradigm's resource catalog). A ghost gets no strip: there is nothing in the
// YAML to add to. "+ probe" is not here on purpose — a probe is born from a NET
// in the schematic view (createProbe), the TB view has no net to point at.

let nodeTools: HTMLElement | null = null;
/** the node under the pointer (hover wins over the selection) */
let hoverToolsId: string | null = null;
let toolsHideTimer: ReturnType<typeof setTimeout> | undefined;

interface NodeTool {
  label: string;
  title: string;
  run: () => void;
}

function nodeToolsFor(id: string): NodeTool[] {
  const n = currentTbScene?.nodes.find((x) => x.id === id);
  if (!n || n.inferred) {
    return [];
  }
  // a composition's top wires no collector (the host would refuse it): the
  // tool is not drawn there — the Actions section says why
  const coverage = compositionForbids(state.config, "coverage") === null;
  const scoreboard = vipForbids(state.config, "analysis.scoreboards") === null;
  if (n.kind === "tbagent") {
    const agent = n.label;
    return [
      ...(scoreboard
        ? [
            {
              label: "+ scoreboard",
              title: `Add a scoreboard fed by ${agent}`,
              run: () => postAction("addScoreboard", { source: agent }),
            },
          ]
        : []),
      ...(coverage
        ? [
            {
              label: "+ coverage",
              title: `Add a coverage collector on ${agent}`,
              run: () => postAction("addCoverage", { agent }),
            },
          ]
        : []),
    ];
  }
  if (n.id === "env") {
    return [
      {
        label: "+ scoreboard",
        title: "Add a scoreboard",
        run: () => postAction("addScoreboard", {}),
      },
      ...(coverage
        ? [
            {
              label: "+ coverage",
              title: "Add a coverage collector",
              run: () => postAction("addCoverage", {}),
            },
          ]
        : []),
      {
        label: "+ sequence",
        title: "Add a virtual sequence",
        run: () => postAction("addVirtualSequence", {}),
      },
    ];
  }
  return [];
}

/** the node the strip belongs to: the hovered one, else a lone selected one */
function nodeToolsTarget(): string | null {
  if (state.mode !== "tb" || drag?.moved) {
    return null;
  }
  if (hoverToolsId) {
    return hoverToolsId;
  }
  return state.selection.size === 1 ? [...state.selection][0] : null;
}

function removeNodeTools(): void {
  nodeTools?.remove();
  nodeTools = null;
}

function renderNodeTools(): void {
  const id = nodeToolsTarget();
  const tools = id ? nodeToolsFor(id) : [];
  if (!tools.length) {
    removeNodeTools();
    return;
  }
  if (nodeTools?.dataset.id === id) {
    positionNodeTools();
    return; // same node: keep the strip (and the hover inside it)
  }
  removeNodeTools();
  const strip = h("div", "nodetools");
  strip.dataset.id = id ?? "";
  for (const t of tools) {
    const b = h("button", "ntbtn", t.label);
    b.title = t.title;
    b.addEventListener("pointerdown", (ev) => ev.stopPropagation()); // not a canvas press
    b.addEventListener("click", () => {
      t.run();
      removeNodeTools();
    });
    strip.append(b);
  }
  // moving onto the strip must not count as leaving the node
  strip.addEventListener("pointerenter", () => clearTimeout(toolsHideTimer));
  strip.addEventListener("pointerleave", () => scheduleToolsHide());
  document.body.append(strip);
  nodeTools = strip;
  positionNodeTools();
}

/** above the node's top-right corner, below it when there is no room above or the
 *  selector of the test's title is there (it must stay reachable); whole inside the
 *  canvas (a box near the left edge is narrower than the strip) */
function positionNodeTools(): void {
  if (!nodeTools) {
    return;
  }
  const g = canvas.querySelector<SVGGraphicsElement>(
    `.tbnode[data-id="${CSS.escape(nodeTools.dataset.id ?? "")}"]`
  );
  if (!g) {
    removeNodeTools();
    return;
  }
  const r = g.getBoundingClientRect();
  const cb = canvas.getBoundingClientRect();
  nodeTools.hidden = cb.width === 0; // no diagram on screen (a capture of the panel alone)
  const w = nodeTools.offsetWidth;
  const left = Math.max(cb.left + 4, Math.min(r.right, cb.right - 4) - w);
  const pick = canvas.querySelector(".test-pick")?.getBoundingClientRect();
  const onPick = !!pick && pick.bottom > r.top - 26 && pick.top < r.top && pick.right > left && pick.left < left + w;
  const top = r.top - 26 >= cb.top && !onPick ? r.top - 26 : r.bottom + 4;
  nodeTools.style.left = `${left}px`;
  nodeTools.style.top = `${top}px`;
}

function scheduleToolsHide(): void {
  clearTimeout(toolsHideTimer);
  toolsHideTimer = setTimeout(() => {
    hoverToolsId = null;
    renderNodeTools(); // falls back to the selected node, if any
  }, 180);
}

canvas.addEventListener("pointerover", (e) => {
  if (state.mode !== "tb") {
    return;
  }
  const id =
    (e.target as Element).closest<SVGElement>(".tbnode")?.dataset.id ?? null;
  if (id) {
    clearTimeout(toolsHideTimer);
    if (id !== hoverToolsId) {
      hoverToolsId = id;
      renderNodeTools();
    }
  }
});
canvas.addEventListener("pointerout", (e) => {
  if (!hoverToolsId) {
    return;
  }
  const to = e.relatedTarget as Element | null;
  const stillOnNode =
    to?.closest?.<SVGElement>(".tbnode")?.dataset.id === hoverToolsId;
  if (!stillOnNode && !to?.closest?.(".nodetools")) {
    scheduleToolsHide();
  }
});
canvas.addEventListener("wheel", () => removeNodeTools(), { passive: true });

// ------------------------------------- keyboard navigation (docs/08 R5)
//
// The vocabulary node editors converge on (Houdini, Blueprints, Simulink): fit
// all (Home/F), fit the selection (G), up one level (U/PageUp), back/forward
// through the views visited (Ctrl+[ / Ctrl+]), find in the diagram (Ctrl+F),
// nudge the selection by a grid step (Alt+arrows, ×5 with Shift — the plain
// arrows keep scrolling the viewport, a gesture the user asked for), and five
// camera quick marks per level (Shift+1..5 stores, 1..5 jumps). The rules that
// can be wrong on their own are pure in navfind.ts (test:navfind); this block is
// the DOM glue. F2 renames in place (docs/08 R14 — the rename block above).

const navHistory = new NavHistory();
/** true while a history entry is being applied: its render must not record */
let navApplying = false;
const quickMarks = new QuickMarks();

function recordVisit(): void {
  if (navApplying || !state.viewId) {
    return;
  }
  navHistory.visit({
    mode: state.mode,
    viewId: state.viewId,
    focus: state.mode === "tb" ? state.tbFocus : "",
  });
}

/** Ctrl+[ (back) / Ctrl+] (forward): re-opens a visited view, without recording */
function goHistory(back: boolean): void {
  const entry = back ? navHistory.back() : navHistory.forward();
  if (!entry) {
    return;
  }
  navApplying = true;
  try {
    if (entry.mode === "tb") {
      rememberDesignView();
      state.viewId = entry.viewId;
      state.mode = "tb";
      persistState();
      tbNavigate(entry.focus); // tb/focus keeps the host's level in step
    } else {
      navigateTo(entry.viewId, entry.mode as ViewMode); // nav/drill does the same
    }
  } finally {
    navApplying = false;
  }
}

/** U / PageUp: the level above — TB: agent -> env -> root; RTL: the parent view
 *  (generate blocks skipped), and the top's schematic climbs to its symbol */
function goUp(): void {
  if (state.mode === "tb") {
    const parent = tbParentFocus(state.tbFocus);
    if (parent !== null) {
      tbNavigate(parent);
    }
    return;
  }
  if (!state.viewId) {
    return;
  }
  const parent = rtlParentPath(state.viewId, (p) => Boolean(findInstance(p)));
  if (parent) {
    navigateTo(parent, "schematic");
  } else if (state.mode === "schematic") {
    navigateTo(state.viewId, "symbol");
  }
}

/** the rectangle of a node/flag in diagram coordinates, if it is a draggable thing */
function rectOf(id: string): Rect | null {
  if (state.mode === "tb") {
    const n = currentTbLayout?.nodes.get(id);
    if (n) {
      return { x: n.x, y: n.y, w: n.w, h: n.h };
    }
    if (id === currentTbScene?.test?.id && currentTbLayout) {
      return testFrame(currentTbScene, currentTbLayout, annotMeasure(), userFrames());
    }
    const b = currentTbLayout?.boundary.get(id);
    return b ? { x: b.x, y: b.y, w: b.w, h: 16 } : null;
  }
  const c = currentLayout?.children?.find((k) => k.id === id);
  return c
    ? { x: c.x ?? 0, y: c.y ?? 0, w: c.width ?? 0, h: c.height ?? 0 }
    : null;
}

/** G: fits the selected blocks/flags; with nothing (or only pins) selected, fits all */
function fitSelection(): void {
  const rects: Rect[] = [];
  for (const id of state.selection) {
    const r = annotRectOf(id); // a selected note frames like a block (R21)
    if (r) {
      rects.push(r);
    }
  }
  const b = unionBounds(rects);
  if (!b) {
    fitView();
    return;
  }
  fit(b);
  autoCam = false; // a chosen frame, not the automatic fit (resize keeps it)
  scheduleCameraSave();
}

/** centers the camera on a rectangle, keeping the zoom (find, quick jumps) */
function centerOnRect(r: Rect): void {
  const vw = canvas.clientWidth || 800;
  const vh = canvas.clientHeight || 600;
  state.tx = vw / 2 - (r.x + r.w / 2) * state.k;
  state.ty = vh / 2 - (r.y + r.h / 2) * state.k;
  autoCam = false;
  applyTransform();
  scheduleCameraSave();
}

/** Alt+arrows: moves the selected blocks/flags by (dx, dy) on the grid — the same
 *  path as a drag end (undo entry + total snapshot, D21) */
function nudgeSelection(dx: number, dy: number): void {
  const key = layoutKey();
  const before = capturePositions();
  if (!key || !before) {
    return;
  }
  const next: PosMap = { ...before };
  let moved = 0;
  // docs/08 R21 — the selected notes travel with the selected blocks
  const notePos: Record<string, { x: number; y: number }> = {};
  for (const id of blocksOf(state.selection)) {
    const p = before[id];
    if (p) {
      next[id] = { x: p.x + dx, y: p.y + dy };
      moved++;
    }
    const n = isNoteId(id) ? noteRects.get(id) : undefined;
    if (n) {
      notePos[id] = { x: n.x + dx, y: n.y + dy };
    }
  }
  const notes = moveNotes(viewAnnots(), notePos);
  if (!moved) {
    commitAnnots(notes); // only notes: an annotation step, no layout pass
    return;
  }
  pushPosUndo(before); // captures the notation BEFORE the notes move
  if (!sameAnnotations(viewAnnots(), notes)) {
    storeAnnots(key, notes);
  }
  applyPositions(key, next);
}

// --- secondary notation (docs/08 R21) ---------------------------------------
//
// Frames, sticky notes and node colours: annotations of the VIEW (decision
// D26) — they live in the layout sidecar under the view's layout key, the YAML
// never hears of them. The data and its rules are pure (`annotations.ts`,
// test:annotations), the SVG is `annotations-view.ts`; here are the gestures.
// Every gesture replaces the view's whole set (`view/annotations`) and is one
// entry of the SAME history as the moves, so Ctrl+Z undoes a deleted note.

/** the notes' rectangles as drawn: their position holders during a drag */
let noteRects: NoteRects = new Map();

/** frames, notes and colours exist where positions do: a multi-node view that
 *  is actually DRAWN. On the empty state or under a parse-error banner there is
 *  no layout: `N` there wrote a note nobody could see, with no undo entry */
function annotatable(): boolean {
  return (
    draggable() &&
    empty.hidden &&
    (state.mode === "tb" ? currentTbLayout !== null : currentLayout !== null)
  );
}

let annotMeasureFn: ((s: string) => number) | null = null;
function annotMeasure(): (s: string) => number {
  if (!annotMeasureFn) {
    const m = measurer();
    annotMeasureFn = (t) => m(t);
  }
  return annotMeasureFn;
}

/** the secondary notation of a view (the current one by default), read from
 *  the local sidecar mirror — a detached copy */
function viewAnnots(key = layoutKey()): ViewAnnotations {
  const out = emptyAnnotations();
  const view = key ? sidecar.views[key] : undefined;
  if (!view) {
    return out;
  }
  for (const [id, f] of Object.entries(view.frames ?? {})) {
    out.frames[id] = { ...f, members: [...f.members] };
  }
  for (const [id, n] of Object.entries(view.notes ?? {})) {
    out.notes[id] = { ...n };
  }
  for (const [id, n] of Object.entries(view.nodes ?? {})) {
    if (n.color) {
      out.colors[id] = n.color;
    }
  }
  return out;
}

/** writes a view's secondary notation into the mirror and tells the host */
function storeAnnots(key: string, a: ViewAnnotations): void {
  const view = (sidecar.views[key] ??= {});
  const copy = cloneAnnotations(a);
  if (Object.keys(copy.frames).length) {
    view.frames = copy.frames;
  } else {
    delete view.frames;
  }
  if (Object.keys(copy.notes).length) {
    view.notes = copy.notes;
  } else {
    delete view.notes;
  }
  for (const n of Object.values(view.nodes ?? {})) {
    delete n.color;
  }
  for (const [id, c] of Object.entries(copy.colors)) {
    sidecarNode(key, id).color = c;
  }
  post({ v: 1, type: "view/annotations", viewId: key, ...copy });
}

/** a note's rectangle, or a node's / a flag's */
function annotRectOf(id: string): Rect | null {
  return isNoteId(id) ? noteRects.get(id) ?? null : rectOf(id);
}

function drawAnnotationsHere(): void {
  if (!viewport || !annotatable()) {
    noteRects = new Map();
    return;
  }
  annotMeasureFn = null; // a render may follow a theme/font change
  noteRects = drawAnnotations(canvas, viewport, viewAnnots(), rectOf, annotMeasure());
  if (state.mode === "tb") {
    drawTestHere(); // around the user's frames
  }
}

/**
 * Applies a new set to the current view: mirror + host + redraw (no layout
 * pass — nothing here moves a block). `undo` pushes the state BEFORE as one
 * history entry; a gesture that already pushed its own (a drag end) passes
 * false. Returns false when nothing changed (no message, no entry).
 */
function commitAnnots(next: ViewAnnotations, undo = true): boolean {
  const key = layoutKey();
  if (!key || !annotatable() || sameAnnotations(viewAnnots(), next)) {
    return false;
  }
  if (undo) {
    pushAnnotUndo();
  }
  storeAnnots(key, next);
  drawAnnotationsHere();
  applyFiltersHere(); // docs/08 R23: the redraw re-tinted from the annotations alone
  applySelectionClasses();
  refreshMinimap();
  return true;
}

/** the drag items for a set of ids: nodes and flags through the layout, notes
 *  through their rectangles; anything else (a pin, a net, a dead id) is skipped */
function dragItemsFor(ids: readonly string[]): DragItem[] {
  const items: DragItem[] = [];
  const seen = new Set<string>();
  for (const id of blocksOf(ids)) {
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    if (isNoteId(id)) {
      const r = noteRects.get(id);
      const g = canvas.querySelector<SVGGElement>(`.note[data-id="${CSS.escape(id)}"]`);
      if (r && g) {
        items.push({ nodeId: id, el: g, child: r, origX: r.x, origY: r.y });
      }
      continue;
    }
    const child = dragChild(id);
    const g = child
      ? [...canvas.querySelectorAll<SVGGElement>(dragSelector())].find(
          (n) => n.dataset.id === id
        )
      : undefined;
    if (child && g) {
      items.push({ nodeId: id, el: g, child, origX: child.x ?? 0, origY: child.y ?? 0 });
    }
  }
  return items;
}

/** the selected ids a frame can hold: blocks, flags and notes on screen */
function frameableSelection(): string[] {
  return blocksOf(state.selection).filter((id) => !isFrameId(id) && annotRectOf(id) !== null);
}

/** the selected ids a colour applies to: boxes (not flags), frames and notes */
function colorableSelection(): string[] {
  const boxes = new Set(
    (state.mode === "tb" ? currentTbScene?.nodes : currentScene?.nodes)?.map((n) => n.id) ?? []
  );
  const a = viewAnnots();
  return [...new Set([...state.selection].flatMap((id) => (id.startsWith("test:") ? testSequence() : [id])))].filter(
    (id) => boxes.has(id) || Boolean(a.frames[id]) || Boolean(a.notes[id])
  );
}

function frameSelection(): void {
  const members = frameableSelection();
  if (!members.length) {
    return;
  }
  const r = addFrame(viewAnnots(), members, "");
  if (r.id && commitAnnots(r.annotations)) {
    const id = r.id;
    state.selection = new Set([id]);
    applySelectionClasses();
    postSelection();
    renderInspectorHere(); // the "+" strip of the block that was selected goes
    // name it at once (Escape leaves it untitled); the title typed now is
    // part of the SAME history step as the frame — one Ctrl+Z takes both
    editAnnotation(id, false);
  }
}

function deleteAnnotations(ids: readonly string[]): boolean {
  let a = viewAnnots();
  for (const id of ids) {
    a = isFrameId(id) ? deleteFrame(a, id) : isNoteId(id) ? deleteNote(a, id) : a;
  }
  if (!commitAnnots(a)) {
    return false;
  }
  for (const id of ids) {
    state.selection.delete(id);
  }
  applySelectionClasses();
  postSelection();
  renderInspectorHere();
  return true;
}

// --- the text editor of a note / a frame's title: a DOM field over the SVG ---
//
// It is anchored in WORLD coordinates and repositioned with the camera, and it
// remembers the view it was opened on. So a re-render under it (an async
// `config/full`, a theme change, another surface's edit) leaves it open — the
// first cut closed and COMMITTED it on every render, and the keys typed next
// went to the diagram: Backspace deleted the half-written note, `u` left the
// level (review finding). Only a change of view closes it, and then the text
// goes to the view it was written on.

interface AnnotEditor {
  key: string;
  world: Rect;
  multiline: boolean;
  box: HTMLInputElement | HTMLTextAreaElement;
  finish: (commit: boolean) => void;
}
let annotEditor: AnnotEditor | null = null;

/** closes an open annotation editor; `commit` keeps what was typed */
function closeAnnotEditor(commit: boolean): void {
  annotEditor?.finish(commit);
}

/** puts the field over its world rectangle at the current camera */
function placeAnnotEditor(): void {
  const ed = annotEditor;
  if (!ed) {
    return;
  }
  const cb = canvas.getBoundingClientRect();
  ed.box.style.left = `${cb.left + state.tx + ed.world.x * state.k}px`;
  ed.box.style.top = `${cb.top + state.ty + ed.world.y * state.k}px`;
  ed.box.style.width = `${Math.max(ed.world.w * state.k, 140)}px`;
  if (ed.multiline) {
    ed.box.style.height = `${Math.max(ed.world.h * state.k, 64)}px`;
  }
  ed.box.style.fontSize = `${Math.max(10, Math.round(12 * state.k))}px`;
}

/**
 * Applies `change` to the secondary notation of `key` — the view an editor was
 * opened on. On the view still shown it is an ordinary gesture (history entry,
 * redraw); on another one (the user navigated away with the field open) the
 * text still lands where it was written, with no redraw of what is on screen.
 */
function commitAnnotsFor(
  key: string,
  change: (a: ViewAnnotations) => ViewAnnotations,
  undo = true
): boolean {
  if (key === layoutKey()) {
    return commitAnnots(change(viewAnnots()), undo);
  }
  const cur = viewAnnots(key);
  const next = change(cur);
  if (sameAnnotations(cur, next)) {
    return false;
  }
  storeAnnots(key, next);
  return true;
}

function openAnnotEditor(
  world: Rect,
  value: string,
  multiline: boolean,
  commit: (v: string, key: string) => void
): void {
  const key = layoutKey();
  if (!key) {
    return;
  }
  closeAnnotEditor(true);
  const box = multiline ? h("textarea", "note-edit") : h("input", "rename");
  box.value = value;
  box.spellcheck = false;
  let done = false;
  const finish = (ok: boolean): void => {
    if (done) {
      return;
    }
    done = true; // BEFORE the removal: its blur must not commit a second time
    annotEditor = null;
    const v = box.value;
    box.remove();
    if (ok) {
      commit(v, key);
    }
  };
  box.addEventListener("keydown", (ev) => {
    const e = ev as KeyboardEvent;
    e.stopPropagation(); // the diagram's shortcuts stay out of the field
    if (e.key === "Escape") {
      e.preventDefault();
      finish(false);
    } else if (e.key === "Enter" && (!multiline || e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      finish(true); // Enter in a note is a new line; Ctrl+Enter commits
    }
  });
  box.addEventListener("blur", () => finish(true));
  document.body.append(box);
  annotEditor = { key, world, multiline, box, finish };
  placeAnnotEditor();
  box.focus();
  box.select();
}

/** edits a note's text or a frame's title in place (double-click, F2, the menu) */
function editAnnotation(id: string, undo = true): void {
  const a = viewAnnots();
  if (isFrameId(id) && a.frames[id]) {
    const box = frameRects(a, annotRectOf).get(id);
    if (!box) {
      return; // nothing of it on screen: no tab to edit on
    }
    openAnnotEditor(
      { x: box.x, y: box.y, w: Math.min(box.w, 200), h: 20 },
      a.frames[id].title,
      false,
      (v, key) => void commitAnnotsFor(key, (cur) => setFrameTitle(cur, id, v), undo)
    );
  } else if (a.notes[id]) {
    const r = noteRects.get(id);
    if (!r) {
      return;
    }
    openAnnotEditor({ ...r }, a.notes[id].text, true, (v, key) => {
      const gone = !v.trim();
      if (commitAnnotsFor(key, (cur) => setNoteText(cur, id, v)) && gone && key === layoutKey()) {
        state.selection.delete(id); // emptied: the note is gone
        applySelectionClasses();
        postSelection();
      }
    });
  }
}

/** a new note at a point of the diagram (snapped to the grid): the editor
 *  opens first, the note exists once it has text */
function newNoteAt(world: { x: number; y: number }): void {
  if (!layoutKey() || !annotatable()) {
    return;
  }
  const x = Math.round(world.x / GRID) * GRID;
  const y = Math.round(world.y / GRID) * GRID;
  openAnnotEditor({ x, y, w: NOTE_W, h: 64 }, "", true, (v, key) => {
    let created: string | null = null;
    const here = key === layoutKey();
    if (here) {
      // a note has an absolute place: the view it sits in must be the user's
      // arrangement, or the next full layout would move every block away from
      // it. NOT on a leaf's boundary view: its flag positions are orphaned on
      // every recompile (it has no schematic keys), and each pin would add a
      // batch of orphans nothing restores
      const leaf = state.mode === "schematic" && !hasSchematic(state.model, state.viewId ?? "");
      if (v.trim() && !leaf) {
        pinViewIfUnseeded(key);
      }
    }
    const ok = commitAnnotsFor(key, (cur) => {
      const r = addNote(cur, x, y, v);
      created = r.id;
      return r.annotations;
    });
    if (ok && here && created) {
      state.selection = new Set([created]);
      applySelectionClasses();
      postSelection();
      renderInspectorHere();
    }
  });
}

function newNoteAtCenter(): void {
  const vw = canvas.clientWidth || 800;
  const vh = canvas.clientHeight || 600;
  newNoteAt({
    x: (vw / 2 - state.tx) / state.k - NOTE_W / 2,
    y: (vh / 2 - state.ty) / state.k - 32,
  });
}

/** the frames of the view that have nothing on screen to be drawn around (a
 *  member deleted, a fold expanded): they have no tab, so no pointer route —
 *  the palette lists them, or they could never be removed */
function undrawnFrames(): string[] {
  const a = viewAnnots();
  const drawn = frameRects(a, annotRectOf);
  return byNumber(Object.keys(a.frames)).filter((id) => !drawn.has(id));
}

/** the rectangle of a note, a frame's box, or a node / a flag */
function anyRectOf(id: string): Rect | null {
  return isFrameId(id) ? frameRects(viewAnnots(), annotRectOf).get(id) ?? null : annotRectOf(id);
}

/** `b` grown to hold the notes and the frames: fit, and the camera's safety
 *  net, must see a note dragged away from the blocks */
function withAnnotBounds(b: Bounds): Bounds {
  if (!annotatable()) {
    return b;
  }
  const test = currentTbScene?.test ? rectOf(currentTbScene.test.id) : null;
  return (
    unionBounds([
      b,
      ...noteRects.values(),
      ...frameRects(viewAnnots(), annotRectOf).values(),
      ...(test ? [test] : []),
    ]) ?? b
  );
}

/** the colour row of a menu: the ids it paints and the colour they share */
interface ColorRow {
  ids: string[];
  current: AnnotColor | null;
}

function colorRowFor(ids: string[]): ColorRow | null {
  if (!ids.length) {
    return null;
  }
  const a = viewAnnots();
  const of = (id: string): AnnotColor | null =>
    (isFrameId(id) ? a.frames[id]?.color : isNoteId(id) ? a.notes[id]?.color : a.colors[id]) ??
    null;
  const first = of(ids[0]);
  return { ids, current: ids.every((id) => of(id) === first) ? first : null };
}

function paint(ids: readonly string[], color: AnnotColor | null): void {
  commitAnnots(setColor(viewAnnots(), ids, color));
}

/** the annotation entries of a context menu opened on `id` (a block, a flag, a
 *  note, a frame) or on the background (`id` null, `world` = the click) */
function annotMenu(
  id: string | null,
  world: { x: number; y: number } | null
): { items: CtxItem[]; colors: ColorRow | null } {
  const items: CtxItem[] = [];
  if (!annotatable()) {
    return { items, colors: null };
  }
  const a = viewAnnots();
  if (id && a.frames[id]) {
    items.push(
      { label: "Rename frame… (F2)", action: () => editAnnotation(id) },
      { label: "Delete frame", danger: true, action: () => void deleteAnnotations([id]) }
    );
    return { items, colors: colorRowFor([id]) };
  }
  if (id && a.notes[id]) {
    items.push({ label: "Edit note… (F2)", action: () => editAnnotation(id) });
    if (frameOf(a, id)) {
      items.push({
        label: "Remove from frame",
        action: () => void commitAnnots(leaveFrame(viewAnnots(), id)),
      });
    }
    items.push({
      label: "Delete note",
      danger: true,
      action: () => void deleteAnnotations([id]),
    });
    return { items, colors: colorRowFor(colorableSelection().includes(id) ? colorableSelection() : [id]) };
  }
  if (!id && world) {
    items.push({ label: "Add note here (N)", action: () => newNoteAt(world) });
  }
  if (frameableSelection().length) {
    items.push({ label: "Frame the selection (Shift+G)", action: frameSelection });
  }
  if (id && frameOf(a, id)) {
    items.push({
      label: "Remove from frame",
      action: () => void commitAnnots(leaveFrame(viewAnnots(), id)),
    });
  }
  return { items, colors: id ? colorRowFor(colorableSelection()) : null };
}

// --- the matrix editor (docs/08 R22) ----------------------------------------
//
// Agents x scoreboards / coverage, and block outputs x block inputs on a
// composition, as a TABLE over the canvas: a click on a cell toggles the
// relationship. The model is pure (`matrix.ts`, test:matrix) — every cell
// already holds the host action a click sends, the SAME actions the canvas
// gestures and the Properties panel send, so the table writes nothing a wire
// could not. It is re-derived from the configuration on every `config/full`,
// which is how a click shows its result: the YAML changed, the matrix follows.

type MatrixKind = Matrix["kind"];
let matrixBox: HTMLElement | null = null;
let matrixKind: MatrixKind = "analysis";

function matrixOf(kind: MatrixKind): Matrix | null {
  if (state.mode !== "tb") {
    return null;
  }
  try {
    return kind === "analysis"
      ? analysisMatrix(state.config, state.childAgents)
      : connectionsMatrix(state.config, childConfigs);
  } catch {
    // the header calls this on every render, outside the scene's try/catch: a
    // shape nobody foresaw must cost the Matrix button, not the header
    return null;
  }
}

function closeMatrix(): void {
  matrixBox?.remove();
  matrixBox = null;
}

function openMatrix(kind: MatrixKind): void {
  if (!matrixOf(kind)) {
    return;
  }
  matrixKind = kind;
  if (!matrixBox) {
    matrixBox = h("div", "matrix");
    matrixBox.setAttribute("role", "dialog");
    matrixBox.setAttribute("aria-label", "Matrix editor");
    // its own keys: Escape closes; nothing typed here reaches the diagram
    matrixBox.addEventListener("keydown", (e) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        e.preventDefault();
        closeMatrix();
      }
    });
    document.body.append(matrixBox);
  }
  renderMatrix();
  matrixBox.querySelector<HTMLElement>("button.mcell:not(:disabled), button.mtab")?.focus();
}

/** rebuilds the open matrix from the current configuration, keeping the focus
 *  on the cell it was on (so several cells can be toggled from the keyboard) */
function renderMatrix(): void {
  const box = matrixBox;
  if (!box) {
    return;
  }
  const m = matrixOf(matrixKind) ?? matrixOf(matrixKind === "analysis" ? "connections" : "analysis");
  if (!m) {
    closeMatrix(); // the configuration no longer has anything to tabulate
    return;
  }
  matrixKind = m.kind;
  // where the focus was BEFORE the rebuild: every button below is replaced, and
  // a focus left on <body> sends the next key to the diagram
  const active = document.activeElement as HTMLElement | null;
  const inside = box.contains(active);
  const focused = inside ? active?.dataset.cell ?? null : null;
  const onTab = inside && Boolean(active?.classList.contains("mtab"));
  const scroll = box.querySelector(".mscroll");
  const keep = scroll ? { x: scroll.scrollLeft, y: scroll.scrollTop } : null;
  box.replaceChildren();

  const head = h("div", "mhead");
  for (const kind of ["analysis", "connections"] as const) {
    const other = matrixOf(kind);
    if (!other) {
      continue;
    }
    const tab = h("button", `mtab${kind === m.kind ? " active" : ""}`, other.title);
    tab.addEventListener("click", () => {
      matrixKind = kind;
      renderMatrix();
    });
    head.append(tab);
  }
  const close = h("button", "mclose", "×");
  close.title = "Close (Escape)";
  close.setAttribute("aria-label", "Close");
  close.addEventListener("click", closeMatrix);
  head.append(close);
  box.append(head);
  if (m.note) {
    box.append(h("div", "mnote", m.note));
  }

  const table = h("table", "mtable");
  // two header rows: the groups (a scoreboard, a block), then the columns
  const groups = h("tr", "");
  groups.append(h("th", "mcorner", m.corner));
  for (let i = 0; i < m.cols.length; ) {
    let span = 1;
    while (i + span < m.cols.length && m.cols[i + span].group === m.cols[i].group) {
      span++;
    }
    const th = h("th", "mgroup", m.cols[i].group);
    th.colSpan = span;
    groups.append(th);
    i += span;
  }
  const labels = h("tr", "");
  labels.append(h("th", "", ""));
  for (const c of m.cols) {
    const th = h("th", "mcol", c.label);
    th.title = c.id;
    labels.append(th);
  }
  const thead = h("thead", "");
  thead.append(groups, labels);
  table.append(thead);

  const tbody = h("tbody", "");
  m.rows.forEach((row, r) => {
    const tr = h("tr", "");
    const th = h("th", "mrow", row.group ? `${row.group}.${row.label.split(".").pop()}` : row.label);
    th.title = row.id;
    tr.append(th);
    m.cells[r].forEach((cell, c) => {
      const td = h("td", "");
      const b = h("button", `mcell${cell.on ? " on" : ""}`, cell.on ? cell.mark : "");
      b.dataset.cell = `${row.id}|${m.cols[c].id}`;
      b.title = cell.title;
      // the STATE is said in words too: a mark alone is not an accessible name
      b.setAttribute(
        "aria-label",
        `${row.id} / ${m.cols[c].group} ${m.cols[c].label}: ${cell.on ? "on" : "off"}. ${cell.title}`
      );
      b.setAttribute("aria-pressed", String(cell.on));
      if (cell.warn) {
        b.classList.add("warn");
      }
      if (cell.click) {
        const click = cell.click;
        b.addEventListener("click", () => postAction(click.action, click.args));
      } else {
        b.disabled = true;
      }
      td.append(b);
      tr.append(td);
    });
    tbody.append(tr);
  });
  table.append(tbody);
  const wrap = h("div", "mscroll");
  wrap.append(table);
  box.append(wrap);
  if (keep) {
    wrap.scrollLeft = keep.x;
    wrap.scrollTop = keep.y;
  }
  // The focus comes back only where it WAS, and only while this document has
  // it: the matrix is rebuilt on every `config/full`, and a `.focus()` on a
  // host message would pull the focus out of the YAML editor the user is
  // typing in (the table follows the text, it does not interrupt it).
  if (inside && document.hasFocus()) {
    // a toggled cell keeps the focus; if the toggle disabled it (a source that
    // just moved here cannot be clicked again), or a tab was clicked, the focus
    // must still be IN the matrix, or the next key would go to the diagram
    const again = focused
      ? [...box.querySelectorAll<HTMLButtonElement>("button.mcell")].find(
          (b) => b.dataset.cell === focused
        )
      : undefined;
    const tab = onTab ? box.querySelector<HTMLElement>("button.mtab.active") : null;
    if (again && !again.disabled) {
      again.focus();
    } else {
      (tab ?? close).focus();
    }
  }
}

// --- per-view filter rules (docs/08 R23) ------------------------------------
//
// hide / dim / show / colour x kind x name pattern, per view, in the sidecar.
// PRESENTATION over the same scene: classes on the drawn elements — nothing is
// laid out again, a hidden block keeps its place (and stays an obstacle for the
// wires that are still drawn). The rules and what they match are pure
// (`filters.ts`, test:filters). Three things keep "hidden wires = hidden
// dependencies" honest: rules exist only because the user wrote them, the
// header ALWAYS says what they do to this view while any exists, and an element
// with a finding is never hidden — it is dimmed instead.

let filterResult: FilterResult | null = null;
let filterBox: HTMLElement | null = null;
/** the view + rules the open editor's rows were built from: a row handler
 *  holds an INDEX into that list, so the box is rebuilt whenever either moves
 *  (a navigation, another surface's set) and refuses to write meanwhile */
let filterBoxKey: string | null = null;
let filterBoxSig = "";
/** where the focus goes after the next rebuild (a moved rule takes it along) */
let filterFocusHint: string | null = null;
/** the view whose typed rules have not been sent yet (debounced), or null */
let filterPostKey: string | null = null;
let filterPostTimer: number | undefined;
const FILTER_POST_MS = 350;

const filterSig = (): string => `${layoutKey() ?? ""}\n${JSON.stringify(viewFilters())}`;

/** the element is not drawn because a rule hides it — itself, or the block it
 *  is a part of (a pin of a hidden instance); read from the DOM, which is what
 *  the user sees. An id with no element (a folded member awaiting its remap)
 *  is not "hidden" */
function hiddenByFilter(id: string): boolean {
  const els = canvas.querySelectorAll<SVGElement>(`[data-id="${CSS.escape(id)}"]`);
  return els.length > 0 && [...els].every((e) => e.closest(".f-hide") !== null);
}

const TB_KIND: Readonly<Record<string, string>> = {
  tbagent: "agent",
  tbsb: "scoreboard",
  tbcov: "coverage",
  tbvsqr: "vsqr",
  tbprobe: "probes",
  tbsubenv: "subenv",
  tbunit: "unit",
  tbdut: "dut",
  tbenv: "env",
  tbseq: "sequence",
};

/** the filter rules of a view (the current one by default): a detached copy */
function viewFilters(key = layoutKey()): ViewFilters {
  const f = key ? sidecar.views[key]?.filters : undefined;
  return f ? sanitizeFilters(f) : emptyFilters();
}

/** what a rule can match in the current view: its blocks and its flags */
function filterItems(): FilterItem[] {
  if (state.mode === "tb") {
    const s = currentTbScene;
    return s
      ? [
          ...s.nodes.map((n) => ({
            id: n.id,
            kind: TB_KIND[n.kind] ?? n.kind,
            name: n.label,
            noColor: n.inferred === true, // a ghost takes no tint (R21)
          })),
          ...s.boundary.map((b) => ({ id: b.id, kind: "port", name: b.label, noColor: true })),
        ]
      : [];
  }
  const s = currentScene;
  return s
    ? [
        ...s.nodes.map((n) => ({ id: n.id, kind: n.kind as string, name: n.name })),
        ...s.boundary.map((b) => ({ id: b.id, kind: "port", name: b.name, noColor: true })),
      ]
    : [];
}

function filterKinds(): string[] {
  return [...new Set(filterItems().map((i) => i.kind))].sort();
}

/** the wires' classes: a wire goes with a hidden / dimmed END (redone after
 *  every re-route — a drag redraws the edge elements) */
function applyFilterEdges(): void {
  const res = filterResult;
  canvas.querySelectorAll<SVGElement>(".edge[data-src], .tb-edge[data-src]").forEach((g) => {
    const fx = res ? edgeEffect(res, g.dataset.src ?? "", g.dataset.dst ?? "") : null;
    g.classList.toggle("f-hide", fx === "hide");
    g.classList.toggle("f-dim", fx === "dim");
  });
  // a junction dot stays only while the wires still drawn branch there
  canvas.querySelectorAll<SVGElement>(".junction[data-edges]").forEach((dot) => {
    const wires = (JSON.parse(dot.dataset.edges ?? "[]") as string[])
      .map((id) => currentWires?.geoms.get(id))
      .filter((w) => w !== undefined);
    const fx = wires.map((w) => (res ? edgeEffect(res, w.edge.source, w.edge.target) : null));
    const left = forksOf(wires.filter((_, i) => fx[i] !== "hide"));
    const at = left.some((f) => String(f.x) === dot.getAttribute("cx") && String(f.y) === dot.getAttribute("cy"));
    dot.classList.toggle("f-hide", fx.includes("hide") && !at);
    dot.classList.toggle("f-dim", fx.every((e) => e !== null));
  });
}

/** applies the view's rules to what is drawn, and says so in the header */
function applyFiltersHere(): void {
  if (!annotatable()) {
    filterResult = null;
    updateFilterChip();
    syncFilterBox();
    return;
  }
  const filters = viewFilters();
  const res = applyFilters(filterItems(), filters);
  // the diagram never hides a problem: an element with a finding is dimmed,
  // not hidden (the R18 rule for hidden pins, applied to blocks). In a design
  // view the findings are keyed by PIN (`<node>.<port>`), never by the block:
  // a block is protected by a finding on any of its pins (review — testing the
  // block's own id protected nothing there)
  const flagged = [...statusByElement.keys()];
  const failing = (id: string): boolean => {
    const w = worstOfNode(resultByNode[id]); // docs/08 R25: a failing simulation result
    return w === "error" || w === "fatal";
  };
  for (const id of [...res.hidden]) {
    if (statusByElement.has(id) || failing(id) || flagged.some((k) => k.startsWith(`${id}.`))) {
      res.hidden.delete(id);
      res.dimmed.add(id);
    }
  }
  filterResult = res;
  canvas
    .querySelectorAll<SVGElement>(
      ".inode[data-id], .bport[data-id], .tbnode[data-id], .tb-bport[data-id]"
    )
    .forEach((g) => {
      const id = g.dataset.id ?? "";
      g.classList.toggle("f-hide", res.hidden.has(id));
      g.classList.toggle("f-dim", res.dimmed.has(id));
    });
  // a frame around nothing one can see goes too
  const members = (state.mode === "tb" && currentTbScene?.test?.members) || [];
  const bare = members.length > 0 && members.every((id) => res.hidden.has(id));
  canvas.querySelectorAll(".test-back, .test-head").forEach((g) => g.classList.toggle("f-hide", bare));
  applyFilterEdges();
  applyTints(canvas, viewAnnots(), res.colors);
  // a hidden block cannot stay selected: nothing on screen says what the
  // selection is, and Delete would still reach it (its pins go with it)
  if ([...state.selection].some(hiddenByFilter)) {
    applySelectionClasses(); // drops them
    postSelection();
    renderInspectorHere();
  }
  updateFilterChip();
  syncFilterBox();
}

/** the open editor follows the view: rebuilt when the view or its rules are
 *  no longer the ones its rows were built from, closed where rules cannot be */
function syncFilterBox(): void {
  if (!filterBox) {
    return;
  }
  if (!annotatable()) {
    closeFilterBox();
  } else if (filterBoxSig !== filterSig()) {
    renderFilterBox();
  } else {
    updateFilterCounts();
  }
}

function postFilters(key: string): void {
  const f = viewFilters(key);
  post({
    v: 1,
    type: "view/filters",
    viewId: key,
    rules: f.rules,
    ...(f.off ? { off: true as const } : {}),
  });
}

/** sends the rules typed since the last message, if any */
function flushFilterPost(): void {
  if (filterPostKey === null) {
    return;
  }
  clearTimeout(filterPostTimer);
  const key = filterPostKey;
  filterPostKey = null;
  postFilters(key);
}
window.addEventListener("pagehide", flushFilterPost);

/** the header's indicator: present whenever the view HAS rules, even lifted */
function updateFilterChip(): void {
  head.querySelector(".filter-chip")?.remove();
  const tgl = head.querySelector(".mode-toggle");
  const filters = annotatable() ? viewFilters() : emptyFilters();
  const text = filterResult ? filterSummary(filters, filterResult) : "";
  if (!tgl || !text) {
    return;
  }
  const chip = h("button", `filter-chip${filters.off ? " off" : ""}`, text);
  chip.title = "The filter rules of this view — click to edit, lift or clear them";
  chip.addEventListener("click", openFilterBox);
  tgl.prepend(chip);
}

/**
 * Replaces the view's rules: the mirror, what is drawn, then the host — in
 * that order: a pattern is RUN here before it is persisted, so one that hangs
 * the matcher never reaches the file every later open would read. `typing`
 * (the pattern field, per keystroke) keeps the editor's rows and debounces the
 * message: each one makes the host save and fan `layout/full` out to the other
 * surfaces.
 */
function storeFilters(next: ViewFilters, typing = false): void {
  const key = layoutKey();
  if (!key || !annotatable()) {
    return;
  }
  if (filterPostKey !== null && filterPostKey !== key) {
    flushFilterPost(); // another view's typed rules: sent before anything else
  }
  const clean = sanitizeFilters(next);
  const view = (sidecar.views[key] ??= {});
  if (clean.rules.length) {
    view.filters = clean;
  } else {
    delete view.filters;
  }
  if (typing && filterBoxKey === key) {
    filterBoxSig = filterSig(); // the rows ARE these rules: no rebuild under the caret
  }
  applyFiltersHere(); // rebuilds or recounts the open editor (syncFilterBox)
  refreshMinimap();
  clearTimeout(filterPostTimer);
  if (typing) {
    filterPostKey = key;
    filterPostTimer = window.setTimeout(flushFilterPost, FILTER_POST_MS);
  } else {
    filterPostKey = null;
    postFilters(key);
  }
}

function addFilterRule(rule: FilterRule): void {
  const f = viewFilters();
  if (f.rules.length >= MAX_RULES) {
    return;
  }
  // a new rule goes FIRST: the first matching rule decides, and the rule just
  // written is the one the user means now
  storeFilters({ rules: [rule, ...f.rules] });
}

const escapeRegex = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function closeFilterBox(): void {
  flushFilterPost();
  filterBox?.remove();
  filterBox = null;
  filterBoxKey = null;
  filterBoxSig = "";
  filterFocusHint = null;
}

function openFilterBox(): void {
  if (!annotatable()) {
    return;
  }
  if (!filterBox) {
    filterBox = h("div", "filterbox");
    filterBox.setAttribute("role", "dialog");
    filterBox.setAttribute("aria-label", "Filter rules of this view");
    filterBox.addEventListener("keydown", (e) => {
      e.stopPropagation(); // nothing typed here reaches the diagram
      if (e.key === "Escape") {
        e.preventDefault();
        closeFilterBox();
      }
    });
    document.body.append(filterBox);
  }
  renderFilterBox();
  filterBox.querySelector<HTMLElement>("select, button")?.focus();
}

/** the per-rule match counts and pattern errors, without rebuilding the rows
 *  (a rebuild under a field being typed in would take the caret) */
function updateFilterCounts(): void {
  const res = filterResult;
  filterBox?.querySelectorAll<HTMLElement>(".frule").forEach((row, i) => {
    const out = row.querySelector<HTMLElement>(".fcount");
    const err = res?.errors[i] ?? null;
    if (out) {
      out.textContent = err ? "!" : `${res?.counts[i] ?? 0}×`;
      out.title = err ?? "elements of this view the rule matches";
      out.classList.toggle("err", Boolean(err));
    }
    row.querySelector("input")?.classList.toggle("invalid", Boolean(err));
  });
}

function renderFilterBox(): void {
  const box = filterBox;
  if (!box) {
    return;
  }
  if (!annotatable()) {
    closeFilterBox();
    return;
  }
  const f = viewFilters();
  const kinds = filterKinds();
  // the rows below hold indices into THIS view's list: a handler that fires
  // after the view changed (the next render is asynchronous) writes nothing
  const boxKey = layoutKey();
  const here = (fn: () => void) => (): void => {
    if (layoutKey() === boxKey) {
      fn();
    }
  };
  filterBoxKey = boxKey ?? null;
  filterBoxSig = filterSig();
  // where the focus was: every control is replaced, and a focus left on <body>
  // sends the next key to the diagram (Delete would reach the selection)
  const active = document.activeElement as HTMLElement | null;
  const was = box.contains(active) ? filterFocusHint ?? active?.dataset.f ?? "close" : null;
  filterFocusHint = null;
  box.replaceChildren();
  const top = h("div", "fhead");
  top.append(h("span", "ftitle", "Filters of this view"));
  const close = h("button", "mclose", "×");
  close.title = "Close (Escape)";
  close.setAttribute("aria-label", "Close");
  close.dataset.f = "close";
  close.addEventListener("click", closeFilterBox);
  top.append(close);
  box.append(top);
  box.append(
    h(
      "div",
      "fnote",
      f.rules.length
        ? "The first rule that matches an element decides whether it is shown, hidden or dimmed."
        : "No rules: everything in this view is drawn."
    )
  );
  const set = (i: number, patch: Partial<FilterRule>, typing = false): void => {
    const cur = viewFilters();
    if (layoutKey() !== boxKey || !cur.rules[i]) {
      return;
    }
    const rule = { ...cur.rules[i], ...patch };
    for (const k of ["kind", "name"] as const) {
      if (!rule[k]) {
        delete rule[k];
      }
    }
    cur.rules[i] = rule;
    storeFilters(cur, typing);
  };
  f.rules.forEach((rule, i) => {
    const row = h("div", "frule");
    const effect = h("select", "prop");
    for (const e of FILTER_EFFECTS) {
      const o = h("option", "", e === "hide" || e === "dim" || e === "show" ? e : `colour: ${e}`);
      o.value = e;
      o.selected = e === rule.effect;
      effect.append(o);
    }
    effect.setAttribute("aria-label", `Rule ${i + 1}: effect`);
    effect.dataset.f = `${i}.effect`;
    effect.addEventListener("change", () => set(i, { effect: effect.value as FilterRule["effect"] }));
    const kind = h("select", "prop");
    for (const k of ["", ...new Set([...kinds, ...(rule.kind ? [rule.kind] : [])])]) {
      const o = h("option", "", k || "any kind");
      o.value = k;
      o.selected = k === (rule.kind ?? "");
      kind.append(o);
    }
    kind.setAttribute("aria-label", `Rule ${i + 1}: kind`);
    kind.dataset.f = `${i}.kind`;
    kind.addEventListener("change", () => set(i, { kind: kind.value }));
    const name = h("input", "prop");
    name.type = "text";
    name.spellcheck = false;
    name.value = rule.name ?? "";
    name.placeholder = "any name (regular expression)";
    name.setAttribute("aria-label", `Rule ${i + 1}: name pattern`);
    name.maxLength = NAME_MAX; // a longer pattern would be dropped, not cut
    name.dataset.f = `${i}.name`;
    // live while typing, without rebuilding the row under the caret; the
    // message is debounced and leaves at the latest when the field is left
    name.addEventListener("input", () => set(i, { name: name.value }, true));
    name.addEventListener("change", flushFilterPost);
    const count = h("span", "fcount", "");
    const move = (d: number): void => {
      const cur = viewFilters();
      const j = i + d;
      if (layoutKey() !== boxKey || j < 0 || j >= cur.rules.length) {
        return;
      }
      [cur.rules[i], cur.rules[j]] = [cur.rules[j], cur.rules[i]];
      filterFocusHint = `${j}.${d < 0 ? "up" : "down"}`; // the focus follows the rule
      storeFilters(cur);
    };
    const up = h("button", "fbtn", "↑");
    up.title = "Move up (an earlier rule wins)";
    up.setAttribute("aria-label", `Rule ${i + 1}: move up`);
    up.disabled = i === 0;
    up.dataset.f = `${i}.up`;
    up.addEventListener("click", () => move(-1));
    const down = h("button", "fbtn", "↓");
    down.title = "Move down";
    down.setAttribute("aria-label", `Rule ${i + 1}: move down`);
    down.disabled = i === f.rules.length - 1;
    down.dataset.f = `${i}.down`;
    down.addEventListener("click", () => move(1));
    const del = h("button", "fbtn", "×");
    del.title = "Delete this rule";
    del.setAttribute("aria-label", `Rule ${i + 1}: delete`);
    del.dataset.f = `${i}.del`;
    del.addEventListener(
      "click",
      here(() => {
        const cur = viewFilters();
        cur.rules.splice(i, 1);
        storeFilters(cur);
      })
    );
    row.append(effect, kind, name, count, up, down, del);
    box.append(row);
  });
  const foot = h("div", "ffoot");
  const add = h("button", "nextbtn", "+ Add rule");
  add.disabled = f.rules.length >= MAX_RULES;
  add.dataset.f = "add";
  add.addEventListener(
    "click",
    here(() => {
      // never "everything": a new rule starts on the kind of the selected block,
      // or on the first kind of the view
      const sel = filterItems().find((it) => state.selection.has(it.id));
      filterFocusHint = "0.name"; // the new rule goes first; its pattern is next
      addFilterRule({ effect: "dim", kind: sel?.kind ?? kinds[0] });
    })
  );
  foot.append(add);
  if (f.rules.length) {
    const lift = h("button", "nextbtn", f.off ? "Apply the rules" : "Lift all (keep the rules)");
    lift.dataset.f = "lift";
    lift.addEventListener(
      "click",
      here(() => {
        const cur = viewFilters();
        if (cur.off) {
          delete cur.off;
        } else {
          cur.off = true;
        }
        storeFilters(cur);
      })
    );
    const clear = h("button", "nextbtn", "Delete all rules");
    clear.dataset.f = "clear";
    clear.addEventListener("click", here(() => storeFilters(emptyFilters())));
    foot.append(lift, clear);
  }
  box.append(foot);
  updateFilterCounts();
  // The focus comes back only where it WAS and only while this document has
  // it (the box is rebuilt on host messages too — another surface's rules —
  // and must not pull the focus out of a text editor)
  if (was !== null && document.hasFocus()) {
    const pick = (k: string): HTMLElement | null =>
      box.querySelector<HTMLElement>(`[data-f="${k}"]:not(:disabled)`);
    const [row, part] = was.split(".");
    const n = Number(row);
    const target =
      pick(was) ??
      (part
        ? // a moved rule at the end of the list: its other arrow; a deleted
          // row: the row that took its place, else the one above
          pick(`${row}.${part === "up" ? "down" : part === "down" ? "up" : part}`) ??
          pick(`${n - 1}.${part}`)
        : null) ??
      pick("add") ??
      close;
    target.focus();
  }
}

/** the filter entries of a context menu: on a block, or on the background */
function filterMenu(id: string | null): CtxItem[] {
  if (!annotatable()) {
    return [];
  }
  const items: CtxItem[] = [];
  const it = id ? filterItems().find((x) => x.id === id) : undefined;
  if (it) {
    items.push(
      {
        label: "Filter: hide this block",
        action: () =>
          addFilterRule({ effect: "hide", kind: it.kind, name: `^${escapeRegex(it.name)}$` }),
      },
      {
        label: `Filter: dim every ${it.kind}`,
        action: () => addFilterRule({ effect: "dim", kind: it.kind }),
      }
    );
  }
  const f = viewFilters();
  if (!id || f.rules.length) {
    items.push({ label: "Filters…", action: openFilterBox });
  }
  if (f.rules.length) {
    items.push({
      label: f.off ? "Apply the filters" : "Lift all filters",
      action: () => {
        const cur = viewFilters();
        if (cur.off) {
          delete cur.off;
        } else {
          cur.off = true;
        }
        storeFilters(cur);
      },
    });
  }
  return items;
}

// --- align / distribute / straighten (docs/08 R7) ---------------------------
//
// Pure geometry on the grid (src/webview/arrange.ts, test:arrange) over the
// selected blocks and flags, applied the way a drag end is: one undo entry and
// one TOTAL snapshot (D21), so an un-arranged view becomes the user's in one
// step and Ctrl+Z takes the whole gesture back.

/** the selected blocks/flags with their rectangles (pins and nets have none) */
function arrangeSelection(): ArrangeItem[] {
  const out: ArrangeItem[] = [];
  for (const id of blocksOf(state.selection)) {
    const r = rectOf(id);
    if (r) {
      out.push({ id, ...r });
    }
  }
  return out;
}

/** the y of a pin's centre relative to its node's origin — where a wire meets
 *  the block; null for an end the ROUTER draws no wire to. It must agree with
 *  the routers' own anchors, or "straighten" is offered (and moves a block)
 *  for a link that is not on screen: the TB view asks `anchor` itself; in RTL
 *  an end without a port is a wire only on a boundary flag (`routeEdges`). */
function pinCenterY(nodeId: string, portId: string | null): number | null {
  if (state.mode === "tb") {
    if (!currentTbLayout) {
      return null;
    }
    const a = anchor(currentTbLayout, nodeId, portId);
    const origin =
      currentTbLayout.nodes.get(nodeId) ?? currentTbLayout.boundary.get(nodeId);
    return a && origin ? a.y - origin.y : null;
  }
  const c = currentLayout?.children?.find((k) => k.id === nodeId);
  if (!c) {
    return null;
  }
  if (!portId) {
    return currentScene?.boundary.some((b) => b.id === nodeId)
      ? (c.height ?? 0) / 2
      : null;
  }
  const port = (c.ports ?? []).find((p) => p.id === portId);
  return port ? (port.y ?? 0) + (port.height ?? 0) / 2 : null;
}

/** the wires of the current view as pin-centre pairs, in the scene's edge order */
function pinLinks(): PinLink[] {
  const edges = state.mode === "tb" ? currentTbScene?.edges : currentScene?.edges;
  const out: PinLink[] = [];
  for (const e of edges ?? []) {
    const ay = pinCenterY(e.source, e.sourcePort);
    const by = pinCenterY(e.target, e.targetPort);
    if (ay !== null && by !== null) {
      out.push({ a: e.source, ay, b: e.target, by });
    }
  }
  return out;
}

function applyArrange(
  changes: Record<string, { x: number; y: number }>,
  none: string
): void {
  const key = layoutKey();
  const before = capturePositions();
  if (!key || !before) {
    return;
  }
  if (!Object.keys(changes).length) {
    // nothing to move: no snapshot, no undo entry — but SAY so, a gesture that
    // does nothing without a word reads as a broken button
    const r = canvas.getBoundingClientRect();
    wireToast(none, r.left + r.width / 2 - 90, r.top + 6, true);
    return;
  }
  pushPosUndo(before);
  applyPositions(key, { ...before, ...changes });
}

/** an arrangement gesture offered for the current multi-selection */
interface ArrangeAction {
  label: string;
  /** the 16x16 icon of the context menu's compact row: lines and bars */
  icon: { lines: number[][]; rects: number[][] };
  run: () => void;
}

/**
 * The arrangement gestures legal for the selection — the ONE list behind the
 * context menu's icon row and the action palette's "Arrange" group. Align needs
 * two blocks/flags, distribute three, straighten a wire between two of them.
 * `anchor` is the block the menu was opened on: it stays when the wires are
 * straightened (from the palette, the leftmost of each wired group stays).
 */
function arrangeActions(anchor: string | null = null): ArrangeAction[] {
  if (!draggable()) {
    return [];
  }
  const items = arrangeSelection();
  if (items.length < 2) {
    return [];
  }
  const align = (op: AlignOp) => (): void =>
    applyArrange(alignItems(arrangeSelection(), op, GRID), "Already aligned");
  const out: ArrangeAction[] = [
    {
      label: "Align left",
      icon: { lines: [[2, 1, 2, 15]], rects: [[4, 3, 9, 4], [4, 9, 5, 4]] },
      run: align("left"),
    },
    {
      label: "Align right",
      icon: { lines: [[14, 1, 14, 15]], rects: [[3, 3, 9, 4], [7, 9, 5, 4]] },
      run: align("right"),
    },
    {
      label: "Align top",
      icon: { lines: [[1, 2, 15, 2]], rects: [[3, 4, 4, 9], [9, 4, 4, 5]] },
      run: align("top"),
    },
    {
      label: "Align bottom",
      icon: { lines: [[1, 14, 15, 14]], rects: [[3, 3, 4, 9], [9, 7, 4, 5]] },
      run: align("bottom"),
    },
    {
      label: "Align centers on a vertical line",
      icon: { lines: [[8, 1, 8, 15]], rects: [[3, 3, 10, 4], [5, 9, 6, 4]] },
      run: align("hcenter"),
    },
    {
      label: "Align centers on a horizontal line",
      icon: { lines: [[1, 8, 15, 8]], rects: [[3, 3, 4, 10], [9, 5, 4, 6]] },
      run: align("vcenter"),
    },
  ];
  if (items.length >= 3) {
    out.push(
      {
        label: "Distribute horizontally",
        icon: { lines: [[2, 1, 2, 15], [14, 1, 14, 15]], rects: [[6, 4, 4, 8]] },
        run: () =>
          applyArrange(
            distributeItems(arrangeSelection(), "h", GRID),
            "Nothing moved: already evenly spaced, or the blocks overlap"
          ),
      },
      {
        label: "Distribute vertically",
        icon: { lines: [[1, 2, 15, 2], [1, 14, 15, 14]], rects: [[4, 6, 8, 4]] },
        run: () =>
          applyArrange(
            distributeItems(arrangeSelection(), "v", GRID),
            "Nothing moved: already evenly spaced, or the blocks overlap"
          ),
      }
    );
  }
  if (hasLinks(items, pinLinks())) {
    out.push({
      label: "Straighten the wires",
      icon: { lines: [[5, 8, 11, 8]], rects: [[1, 6, 4, 4], [11, 6, 4, 4]] },
      run: () => {
        // every block and flag of the view: a straightened block never lands on one
        const all: ArrangeItem[] = [];
        dragEachPos((id) => {
          const r = rectOf(id);
          if (r) {
            all.push({ id, ...r });
          }
        });
        applyArrange(
          straightenItems(arrangeSelection(), pinLinks(), anchor, GRID, all),
          "Nothing moved: the wires are straight, or another block is in the way"
        );
      },
    });
  }
  return out;
}

function setQuickMark(slot: number): void {
  const key = layoutKey();
  if (key) {
    quickMarks.set(key, slot, { tx: state.tx, ty: state.ty, k: state.k });
  }
}

function jumpQuickMark(slot: number): void {
  const key = layoutKey();
  const cam = key ? quickMarks.get(key, slot) : null;
  if (!cam) {
    return; // an empty slot never moves the camera
  }
  state.tx = cam.tx;
  state.ty = cam.ty;
  state.k = cam.k;
  autoCam = false;
  applyTransform();
  scheduleCameraSave();
}

// --- Ctrl+F: find in the diagram -----------------------------------------

let findBox: HTMLElement | null = null;

/** what the find box can land on in the current view */
/** docs/08 R21 — the frames (by title) and the notes (by their first line) are
 *  findable: a frame whose tab is off-screen has no other way to be reached */
function annotFindItems(): FindItem[] {
  if (!annotatable()) {
    return [];
  }
  const a = viewAnnots();
  const drawn = frameRects(a, annotRectOf);
  return [
    ...byNumber(Object.keys(a.frames))
      .filter((id) => drawn.has(id))
      .map((id) => ({ id, label: a.frames[id].title || "frame" })),
    ...byNumber(Object.keys(a.notes)).map((id) => ({
      id,
      label: a.notes[id].text.split("\n")[0].slice(0, 60),
    })),
  ];
}

function findItems(): FindItem[] {
  // docs/08 R23 — a block a filter hides is not offered: choosing it would
  // select nothing and centre the camera on an empty spot
  const shown = (it: FindItem): boolean => !filterResult?.hidden.has(it.id);
  if (state.mode === "tb") {
    const s = currentTbScene;
    if (!s) {
      return [];
    }
    return [
      ...s.nodes.map((n) => ({ id: n.id, label: n.label })).filter(shown),
      ...s.boundary.map((b) => ({ id: b.id, label: b.label })).filter(shown),
      ...(s.test ? s.test.names.map((n) => ({ id: testId(n), label: `test ${n}` })) : []),
      ...annotFindItems(),
    ];
  }
  const s = currentScene;
  if (s) {
    return [
      ...s.nodes.map((n) => ({ id: n.id, label: n.name })).filter(shown),
      ...s.boundary.map((b) => ({ id: b.id, label: b.name })).filter(shown),
      ...annotFindItems(),
    ];
  }
  return currentPins.map((p) => ({ id: p.id, label: p.name }));
}

function closeFind(): void {
  findBox?.remove();
  findBox = null;
}

function selectAndCenter(id: string): void {
  if (id.startsWith("test:") && id !== currentTbScene?.test?.id) {
    showTest(id.slice("test:".length));
    return;
  }
  state.selection = new Set([id]);
  applySelectionClasses();
  postSelection();
  renderInspectorHere();
  const r = anyRectOf(id); // a note and a frame have rectangles too (R21)
  if (r) {
    centerOnRect(r);
  }
}

function openFind(): void {
  if (findBox) {
    findBox.querySelector("input")?.focus();
    return;
  }
  const items = findItems();
  const box = h("div", "findbox");
  const input = document.createElement("input");
  input.className = "findinput";
  input.placeholder = "Find in diagram…";
  input.setAttribute("aria-label", "Find in diagram");
  const list = h("div", "findlist");
  box.append(input, list);
  let matches: FindItem[] = [];
  let active = 0;
  const renderList = (): void => {
    list.replaceChildren();
    matches.forEach((m, i) => {
      const row = h("div", `finditem${i === active ? " active" : ""}`, m.label);
      if (m.id !== m.label) {
        row.append(h("span", "dim", ` ${m.id}`));
      }
      row.addEventListener("pointerdown", (ev) => {
        ev.preventDefault(); // keep the input's focus until the selection lands
        selectAndCenter(m.id);
        closeFind();
      });
      list.append(row);
    });
  };
  input.addEventListener("input", () => {
    matches = findMatches(items, input.value, 8);
    active = 0;
    renderList();
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      closeFind();
      canvas.focus();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      const m = matches[active];
      if (m) {
        selectAndCenter(m.id);
        closeFind();
      }
    } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (matches.length) {
        active = (active + (ev.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length;
        renderList();
      }
    }
    ev.stopPropagation(); // the diagram's own keys must not fire while typing
  });
  input.addEventListener("blur", () => {
    // closed when the focus leaves it (click elsewhere); deferred so a click on
    // a row runs first (its pointerdown prevented the blur anyway)
    setTimeout(() => {
      if (findBox === box && document.activeElement !== input) {
        closeFind();
      }
    }, 120);
  });
  const cb = canvas.getBoundingClientRect();
  box.style.left = `${cb.left + cb.width / 2}px`;
  box.style.top = `${cb.top + 8}px`;
  document.body.append(box);
  findBox = box;
  input.focus();
}


// ------------------------------- contextual action palette (docs/08 R17)
//
// Ctrl+Space / Ctrl+/ (or the "Actions" header button) opens a palette of the
// actions that are LEGAL right now, recent ones first (GLSP's command palette,
// Figma's quick actions): the selected element's own actions (the context
// menu's items, the "+" tools, the inline widgets' steps, the generation card),
// the side bar's Actions list, the Properties panel's enabled buttons (rendered into a detached element so
// the enabling rules stay in ONE place — the panel's), the applicable proposals
// of the assistance strip, and the view/config commands. Every row runs exactly
// what its surface would (the same host action, the same confirmations); the
// palette adds nothing of its own. Display names, never ids (the GLSP bug).

interface PaletteItem {
  /** `<group>|<label>`: the recency key, stable across renders */
  key: string;
  label: string;
  group: string;
  danger?: boolean;
  run: () => void;
}

let palette: HTMLElement | null = null;
let paletteRecent: string[] = vscode.getState()?.paletteRecent ?? [];

/** the Properties panel's enabled buttons, as actions: rendered into a detached
 *  element with every section open, grouped by the heading above each button */
function inspectorButtons(): { group: string; label: string; run: () => void }[] {
  const root = h("div", "");
  try {
    renderInspectorInto(inspectorCtx(root, true));
  } catch {
    return [];
  }
  const out: { group: string; label: string; run: () => void }[] = [];
  let group = "Properties";
  root.querySelectorAll<HTMLElement>("h3, button.btn, button.act").forEach((el) => {
    if (el.tagName === "H3") {
      group = el.textContent?.trim() || group;
    } else if (!(el as HTMLButtonElement).disabled) {
      // (a "+" or a "×" of the property tree says in words what it does)
      const label = el.getAttribute("aria-label") ?? el.textContent?.trim();
      if (label) {
        out.push({ group: el.dataset.group || group, label, run: () => el.click() });
      }
    }
  });
  return out;
}

/** every action legal for the current selection and view, grouped; one entry
 *  per label (the first surface that offers it wins) */
function paletteItems(): PaletteItem[] {
  const out: PaletteItem[] = [];
  const seen = new Set<string>();
  const add = (group: string, label: string, run: () => void, danger = false): void => {
    const norm = label.replace(/\s*\((?:[^()]*)\)\s*$/, "").trim().toLowerCase();
    if (seen.has(norm)) {
      return;
    }
    seen.add(norm);
    // the recency key is the NORMALISED label: a count in the label ("Agent from
    // selection (2)") must not make a new key per selection
    out.push({ key: `${group}|${norm}`, label, group, run, danger });
  };
  const selId = state.selection.size === 1 ? [...state.selection][0] : null;
  if (selId) {
    const el = canvas.querySelector<SVGElement>(`[data-id="${CSS.escape(selId)}"]`);
    const items = state.mode === "tb" ? tbMenuItems(selId) : el ? rtlMenuItemsFor(el).items : [];
    for (const it of items) {
      if (!it.info) {
        add("Selection", it.label, it.action, it.danger);
      }
    }
    if (state.mode === "tb") {
      // the "+" tools are NOT added: the Actions rows below carry the
      // same preselected actions ("Scoreboard from cmd") — one row per action
      const node = currentTbScene?.nodes.find((n) => n.id === selId);
      for (const w of node?.widgets ?? []) {
        if (w.next === undefined) {
          continue; // a number editor is not a one-shot action
        }
        const label =
          w.kind === "toggle"
            ? `Set ${node?.label} ${w.next === "true" ? "active" : "passive"}`
            : `Set ${w.field} ${w.next}`;
        const value = w.next;
        add("Selection", label, () => postAction(w.action, { name: w.name, field: w.field, value }));
      }
      if (node && !node.inferred) {
        add("Selection", "What will this generate (I)", () => openCard(selId, true));
      }
    }
  }
  // docs/08 R7 — a multi-selection of blocks: align / distribute / straighten
  // (the same list as the context menu's icon row)
  for (const a of arrangeActions()) {
    add("Arrange", a.label, a.run);
  }
  // docs/08 R23 — the view's filter rules
  for (const it of filterMenu(state.selection.size === 1 ? [...state.selection][0] : null)) {
    add("View", it.label, it.action);
  }
  // docs/04 level 3 — every hand-placed wire of the view back to automatic
  const handRouted = draggable() ? Object.keys(viewRouteText()).length : 0;
  if (handRouted) {
    add("View", `Wires: reset all hand-placed routes (${handRouted})`, resetAllWireRoutes);
  }
  // docs/08 R25 — the simulation results: re-read the files, open the report
  if (state.mode === "tb" && resultsKnown) {
    add("View", "Results: re-read the regression's files", () => postAction("refreshResults", {}));
    if (state.results) {
      add("View", "Results: open the report", () => postAction("showResults", {}));
    }
  }
  // docs/08 R22 — the matrix editor, whatever the size (the header button
  // appears only from about 4x4 upwards)
  for (const kind of ["analysis", "connections"] as const) {
    const m = matrixOf(kind);
    if (m) {
      add("View", `Matrix: ${m.title.toLowerCase()}`, () => openMatrix(kind));
    }
  }
  // docs/08 R21 — the secondary notation, by keyboard: the same entries as the
  // context menus (`annotMenu`), the colours as named rows
  if (annotatable()) {
    const one = state.selection.size === 1 ? [...state.selection][0] : null;
    for (const it of annotMenu(one, null).items) {
      add("Annotate", it.label, it.action, it.danger);
    }
    add("Annotate", "Add note (N)", newNoteAtCenter);
    for (const id of undrawnFrames()) {
      const title = viewAnnots().frames[id]?.title || "untitled";
      add(
        "Annotate",
        `Delete frame "${title}" — none of its members is in this view`,
        () => void commitAnnots(deleteFrame(viewAnnots(), id)),
        true
      );
    }
    const paintable = colorableSelection();
    if (paintable.length) {
      for (const c of ANNOT_COLORS) {
        add("Annotate", `Color: ${c}`, () => paint(paintable, c));
      }
      add("Annotate", "No color", () => paint(paintable, null));
    }
  }
  // docs/08 R9 — several agents selected: their role in one step (the panel's
  // multi-selection editor, as a one-shot action)
  if (state.mode === "tb") {
    const selNodes = (currentTbScene?.nodes ?? []).filter((n) =>
      state.selection.has(n.id)
    );
    for (const g of selNodes.length >= 2 ? multiGroups(state.config, selNodes) : []) {
      const role = g.kind === "agent" ? g.fields.find((f) => f.id === "active") : undefined;
      if (!role) {
        continue;
      }
      for (const [value, word] of [["false", "passive"], ["true", "active"]] as const) {
        if (role.value !== value) {
          add("Selection", `Set ${g.names.length} agents ${word}`, () =>
            postAction("editAgents", { names: g.names, field: "active", value })
          );
        }
      }
    }
  }
  // the side bar's Actions section: the rows that can be pressed now
  const actions = actionList(actionInput());
  for (const g of [...actions.gestures, ...(actions.openTb ? [actions.openTb] : [])]) {
    add("Actions", g.label, () => doMove(g.move));
  }
  for (const r of [...actions.available, actions.remove, actions.generate]) {
    if (r && !r.blocked) {
      add("Actions", r.label, () => postAction(r.action, r.args));
    }
  }
  for (const b of inspectorButtons()) {
    add(b.group, b.label, b.run);
  }
  const p = state.proposals;
  if (p && p.viewId === state.viewId && (p.mode === "tb") === (state.mode === "tb")) {
    for (const it of p.items) {
      if (it.kind !== "materialize") {
        // the ghosts are all-or-nothing in the strip: not one by one here
        // (through the shared apply: the flash of what was created + the set
        // retired - a bare post left the strip offering the applied row)
        add("Proposals", `Apply: ${it.label}`, () =>
          applyProposalItems(p, [{ kind: it.kind, args: it.args }])
        );
      }
    }
  }
  if (state.mode !== "tb" && state.viewId) {
    // docs/08 R18 — the view's nc / ignored pins
    add(
      "View",
      hidePinsOn()
        ? "Show the unconnected / ignored pins (Ctrl+H)"
        : "Hide the unconnected / ignored pins (Ctrl+H)",
      toggleHidePins
    );
  }
  if (state.mode === "tb") {
    // docs/08 R20: the generated code next to the diagram — a host setting the
    // row toggles (its label reads the current value from ui/config), and the
    // traceability report
    add(
      "View",
      uiConfig.codeFollow
        ? "Code view: stop following the selection"
        : "Code view: follow the selection",
      () => postAction("toggleCodeFollow", {})
    );
    add("View", "Traceability report", () => postAction("traceabilityReport", {}));
  }
  add("View", "Fit to window (F)", fitView);
  if (state.selection.size) {
    add("View", "Fit the selection (G)", fitSelection);
  }
  if (state.mode !== "symbol") {
    add("View", "Re-arrange all (⟲)", relayoutAll);
  }
  const hasParent =
    state.mode === "tb"
      ? state.tbFocus !== ""
      : Boolean(state.viewId && rtlParentPath(state.viewId, (p) => Boolean(findInstance(p))));
  if (hasParent) {
    add("View", "Up one level (U)", goUp);
  }
  if (navHistory.canBack) {
    add("View", "Back (Ctrl+[)", () => goHistory(true));
  }
  if (navHistory.canForward) {
    add("View", "Forward (Ctrl+])", () => goHistory(false));
  }
  add("View", "Find in diagram (Ctrl+F)", openFind);
  add("View", "Export view as SVG", exportSvg);
  if (state.mode !== "tb" && tbAvailable()) {
    add("View", "Open verification view", openTbView); // the panel's label, so the two collapse
  }
  if (state.mode === "tb" && state.model) {
    add("View", "Back to the design views", leaveTbView);
  }
  if (state.config) {
    add("Config", "Open the YAML beside", () => postAction("openConfigBeside", {}));
    add("Config", "Generate testbench", () => postAction("generate", {}));
  }
  return out;
}

function closePalette(): void {
  palette?.remove();
  palette = null;
}

function openPalette(): void {
  if (palette) {
    palette.querySelector("input")?.focus();
    return;
  }
  closeFind();
  closeCtxMenu();
  const items = paletteItems();
  const byKey = new Map(items.map((i) => [i.key, i]));
  const findable: FindItem[] = items.map((i) => ({ id: i.key, label: i.label }));
  const box = h("div", "findbox palette");
  const input = document.createElement("input");
  input.className = "findinput";
  input.placeholder = "Action… (recent first; type to filter)";
  input.setAttribute("aria-label", "Actions");
  const list = h("div", "findlist");
  box.append(input, list);
  // the list scrolls: every legal action is reachable without typing (the
  // find box's 8 would cut the Config group behind the panel's buttons)
  const LIMIT = 40;
  let matches = rankPalette(findable, paletteRecent, "", LIMIT);
  let active = 0;
  const run = (key: string): void => {
    const it = byKey.get(key);
    closePalette();
    canvas.focus();
    if (it) {
      paletteRecent = pushRecent(paletteRecent, key);
      persistState();
      it.run();
    }
  };
  const renderList = (): void => {
    list.replaceChildren();
    if (!matches.length) {
      list.append(h("div", "finditem dim", "no action matches"));
    }
    matches.forEach((m, i) => {
      const it = byKey.get(m.id);
      const row = h("div", `finditem${i === active ? " active" : ""}${it?.danger ? " danger" : ""}`);
      row.append(h("span", "grp", it?.group ?? ""), document.createTextNode(m.label));
      row.addEventListener("pointerdown", (ev) => {
        ev.preventDefault(); // keep the input's focus until the action runs
        run(m.id);
      });
      list.append(row);
    });
    // the list scrolls (up to LIMIT rows): the arrows must not walk off-screen
    list.querySelector(".finditem.active")?.scrollIntoView({ block: "nearest" });
  };
  input.addEventListener("input", () => {
    matches = rankPalette(findable, paletteRecent, input.value, LIMIT);
    active = 0;
    renderList();
  });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") {
      ev.preventDefault();
      closePalette();
      canvas.focus();
    } else if (ev.key === "Enter") {
      ev.preventDefault();
      const m = matches[active];
      if (m) {
        run(m.id);
      }
    } else if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      ev.preventDefault();
      if (matches.length) {
        active = (active + (ev.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length;
        renderList();
      }
    }
    ev.stopPropagation(); // the diagram's own keys must not fire while typing
  });
  input.addEventListener("blur", () => {
    setTimeout(() => {
      if (palette === box && document.activeElement !== input) {
        closePalette();
      }
    }, 120);
  });
  const cb = canvas.getBoundingClientRect();
  box.style.left = `${cb.left + cb.width / 2}px`;
  box.style.top = `${cb.top + 8}px`;
  document.body.append(box);
  palette = box;
  renderList();
  input.focus();
}

window.addEventListener("keydown", (e) => {
  // the keys command the diagram only when you are NOT editing a field in the inspector
  // (match_key/max_latency/selects) — otherwise "f"/"h"/"Delete" would trigger
  // gestures instead of reaching the field
  const t = e.target as HTMLElement | null;
  if (
    t &&
    (t.tagName === "INPUT" ||
      t.tagName === "SELECT" ||
      t.tagName === "TEXTAREA" ||
      (t.tagName === "BUTTON" && Boolean(t.closest("#inspector"))) || // a focused panel button (⟲): Delete is not the diagram's; the header buttons keep the shortcuts
      t.isContentEditable)
  ) {
    return;
  }
  if (e.key === "Escape") {
    if (wdrag?.moved) {
      // docs/04 level 3 — a wire segment being dragged goes back where it was.
      // The button is still down and the pointer captured: the release's
      // click lands on the canvas, and must not clear the selection
      suppressClick = true;
      cancelWireDrag();
      return;
    }
    if (wire) {
      // a wire in flight is cancelled first (docs/08 R10); with the button still
      // held, the release's click must not clear the selection
      if (wire.moved && !wire.armed) {
        suppressClick = true;
      }
      wireEnd();
      return;
    }
    if (ctxMenu) {
      closeCtxMenu(); // Escape closes the context menu first, not the selection
      return;
    }
    if (filterBox) {
      // docs/08 R23 — as for the matrix below: the editor's own handler hears
      // a key only while the focus is inside it
      e.preventDefault();
      closeFilterBox();
      return;
    }
    if (matrixBox) {
      // docs/08 R22 — the matrix has its own key handler, but it only hears a
      // key while the focus is inside it; a click on the canvas takes the
      // focus out, and Escape must still close the table before the selection
      e.preventDefault();
      closeMatrix();
      return;
    }
    if (card) {
      const pinned = cardPinned;
      closeCard(); // docs/08 R15 — a PINNED card consumes Escape; a hover card just goes
      if (pinned) {
        return;
      }
    }
    if (state.selection.size) {
      state.selection.clear();
      applySelectionClasses();
      postSelection();
      renderInspectorHere();
      return;
    }
  }
  const key = e.key.toLowerCase();
  // undo/redo of the LAYOUT gestures (docs/04): Ctrl+Z / Ctrl+Shift+Z or Ctrl+Y —
  // before the bail on modifiers
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    if (key === "z" || key === "y") {
      e.preventDefault();
      undoLayout(key === "y" || e.shiftKey);
      return;
    }
  }
  // docs/08 R5: Ctrl+F find, Ctrl+[ / Ctrl+] history (view back/forward);
  // docs/08 R17: Ctrl+Space / Ctrl+/ the action palette
  if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey) {
    if (key === "f") {
      e.preventDefault();
      openFind();
      return;
    }
    if (e.key === " " || e.key === "/") {
      e.preventDefault();
      openPalette();
      return;
    }
    if (key === "h" && state.mode !== "tb") {
      // docs/08 R18 — Ctrl+H: hide/show the nc / ignored pins (plain H is the flip)
      e.preventDefault();
      toggleHidePins();
      return;
    }
    if (e.key === "[" || e.key === "]") {
      e.preventDefault();
      goHistory(e.key === "[");
      return;
    }
  }
  // docs/08 R5: Alt+arrows nudge the selection by a grid step (×5 with Shift);
  // the plain arrows keep scrolling the viewport (below)
  if (e.altKey && !e.ctrlKey && !e.metaKey && key.startsWith("arrow")) {
    e.preventDefault();
    const step = e.shiftKey ? 5 * GRID : GRID;
    nudgeSelection(
      key === "arrowleft" ? -step : key === "arrowright" ? step : 0,
      key === "arrowup" ? -step : key === "arrowdown" ? step : 0
    );
    return;
  }
  if (e.ctrlKey || e.metaKey || e.altKey) {
    return;
  }
  // docs/08 R21 — the secondary notation's keys: N a new note, F2 the text of
  // the selected note / frame, Delete removes the selected notes and frames (a
  // view annotation: no YAML, no confirmation — Ctrl+Z brings it back)
  if (annotatable()) {
    const annotIds = [...state.selection].filter((id) => isFrameId(id) || isNoteId(id));
    if (key === "g" && e.shiftKey) {
      // Shift+G: a frame around the selection (plain G fits it). NOT Ctrl+G: a
      // webview forwards its keydowns to the workbench whatever it does with
      // them, and Ctrl+G is "Go to Line" there with no `when` — the quick
      // input took the focus and committed an empty title (review finding)
      e.preventDefault();
      frameSelection();
      return;
    }
    if (key === "n") {
      e.preventDefault();
      newNoteAtCenter();
      return;
    }
    if (annotIds.length && (key === "delete" || key === "backspace")) {
      e.preventDefault();
      deleteAnnotations(annotIds);
      return;
    }
    if (key === "f2" && state.selection.size === 1 && annotIds.length === 1) {
      e.preventDefault();
      editAnnotation(annotIds[0]);
      return;
    }
  }
  // I: pins the "what will this generate" card of the selected TB box (docs/08
  // R15); again, or Escape, closes it
  if (key === "i" && state.mode === "tb" && !e.ctrlKey && !e.metaKey && !e.altKey) {
    const node =
      state.selection.size === 1
        ? currentTbScene?.nodes.find((n) => state.selection.has(n.id) || testSequence().includes(n.id))
        : undefined;
    if (card && cardPinned) {
      closeCard();
    } else if (node) {
      e.preventDefault();
      openCard(node.id, true);
    }
    return;
  }
  // F2: renames the selected TB component in place (docs/08 R14) — one selected
  // agent / named scoreboard / subenv; RTL names come from the design
  if (key === "f2" && state.mode === "tb") {
    const node =
      state.selection.size === 1
        ? currentTbScene?.nodes.find((n) => state.selection.has(n.id))
        : undefined;
    if (node && renameTarget(state.config, node)) {
      e.preventDefault();
      startRename(node.id);
    }
    return;
  }
  // Delete/Backspace: deletes the selected TB component — the same gesture as the
  // Delete button in the inspector (host: modal confirmation + cascade to the agent). Only in
  // the TB view; RTL has no deletion (the nodes come from the design, not from the config)
  if ((key === "delete" || key === "backspace") && state.mode === "tb") {
    // (inside an agent `tbTargets` answers with the agent, which has no box there)
    const { nodes, inside } = tbTargets({ state, tbScene: currentTbScene });
    const target = nodes.length && !inside ? deleteTarget(state.config, nodes[0]) : null;
    if (target) {
      e.preventDefault();
      postAction("deleteComponent", deleteArgs(target));
    }
    return;
  }
  // F / Home: fits the diagram into the window; G: fits the selection (docs/08 R5)
  if (key === "f" || key === "home") {
    e.preventDefault();
    fitView();
    return;
  }
  if (key === "g") {
    fitSelection();
    return;
  }
  // U / PageUp: up one level — TB: agent -> env -> root; RTL: the parent view
  if (key === "u" || key === "pageup") {
    e.preventDefault();
    goUp();
    return;
  }
  // 1..5 jump to a camera quick mark of this level, Shift+1..5 store one
  if (/^Digit[1-5]$/.test(e.code)) {
    const slot = Number(e.code.slice(5));
    if (e.shiftKey) {
      setQuickMark(slot);
    } else {
      jumpQuickMark(slot);
    }
    return;
  }
  // M: toggles the minimap (the overview navigator, docs/04)
  if (key === "m") {
    minimapOn = !minimapOn;
    refreshMinimap();
    return;
  }
  // arrows: scroll the viewport (keyboard pan, the user's request).
  // Scroll convention: down = you see content below (the content rises).
  // Bigger step with Shift; held down -> continuous scroll (keydown repeats).
  // The camera becomes the user's and is saved as with the mouse pan.
  if (
    key === "arrowup" ||
    key === "arrowdown" ||
    key === "arrowleft" ||
    key === "arrowright"
  ) {
    e.preventDefault();
    const step = e.shiftKey ? 200 : 40;
    if (key === "arrowup") {
      state.ty += step;
    } else if (key === "arrowdown") {
      state.ty -= step;
    } else if (key === "arrowleft") {
      state.tx += step;
    } else {
      state.tx -= step;
    }
    autoCam = false;
    applyTransform();
    scheduleCameraSave();
    return;
  }
  // H/V: flipping the selected BLOCK (docs/04) — in RTL and in the TB view.
  // In the TB view, H also flips a selected boundary FLAG: LOCAL horizontal
  // flip (mirrors the shape + moves the anchor to the opposite side of the
  // flag), without changing its ELK position/side — so it does not violate
  // FIRST/LAST_SEPARATE. V makes no sense on a flag (a single connection).
  // C: the selected TB blocks collapsed to their header / expanded (docs/08 R18)
  if (key === "c" && state.mode === "tb") {
    const picked = (currentTbScene?.nodes ?? []).filter((n) => state.selection.has(n.id));
    toggleCollapse(...picked.map((n) => n.id), ...testSequence());
    return;
  }
  if (key === "h" || key === "v") {
    let nodeId: string | undefined;
    if (state.mode === "schematic") {
      nodeId = currentScene?.nodes.find((n) => state.selection.has(n.id))?.id;
    } else if (state.mode === "tb") {
      nodeId = currentTbScene?.nodes.find((n) => state.selection.has(n.id))?.id ?? testSequence()[0];
      if (!nodeId && key === "h") {
        nodeId = currentTbScene?.boundary.find((b) =>
          state.selection.has(b.id)
        )?.id;
      }
    }
    if (nodeId) {
      toggleFlip(nodeId, key);
    }
  }
});

// --------------------------------------------- context menu (the TB view)

interface CtxItem {
  label: string;
  action: () => void;
  /** destructive action (deletion): it is colored as such */
  danger?: boolean;
  /** docs/08 R3 — a message, not an action (a problem listed above its repairs) */
  info?: boolean;
}

let ctxMenu: HTMLElement | null = null;

function closeCtxMenu(): void {
  ctxMenu?.remove();
  ctxMenu = null;
}

/** opens the menu at (x,y) — `fixed` position, fitted into the window */
/** docs/08 R3 — the problems of an element and their repairs, as menu items: the
 *  messages first (information), then one "Fix: …" per repair, each sending the
 *  host action a palette button would (the host keeps its confirmations) */
function problemItems(id: string): CtxItem[] {
  const st = statusByElement.get(id);
  if (!st) {
    return [];
  }
  const items: CtxItem[] = st.messages.map((m) => ({
    label: m,
    info: true,
    action: () => undefined,
  }));
  for (const f of st.fixes) {
    items.push({
      label: `Fix: ${f.label}`,
      action: () => postAction(f.action, f.args),
    });
  }
  return items;
}

function openCtxMenu(
  x: number,
  y: number,
  items: CtxItem[],
  arrange: ArrangeAction[] = [],
  colors: ColorRow | null = null
): void {
  closeCtxMenu();
  if (!items.length && !arrange.length && !colors) {
    return;
  }
  const m = h("div", "ctxmenu");
  if (colors) {
    // docs/08 R21 — the tint of the selection: one dot per palette colour (the
    // name is the tooltip and the aria-label — never colour alone) + "none"
    const row = h("div", "ctxrow");
    const dot = (label: string, color: AnnotColor | null): void => {
      const b = h("button", `ctxswatch${color ? ` tint-${color}` : " none"}`);
      b.title = label;
      b.setAttribute("aria-label", label);
      b.setAttribute("aria-pressed", String(colors.current === color && color !== null));
      b.addEventListener("click", () => {
        closeCtxMenu();
        paint(colors.ids, color);
      });
      row.append(b);
    };
    for (const c of ANNOT_COLORS) {
      dot(`Color: ${c}`, c);
    }
    dot("No color", null);
    m.append(row);
  }
  if (arrange.length) {
    // docs/08 R7 — the arrangement gestures of a multi-selection as ONE compact
    // row of icons (nine more text rows would bury the element's own actions);
    // the full names are the tooltips, and the palette lists them as text
    const row = h("div", "ctxrow");
    for (const a of arrange) {
      const b = h("button", "ctxicon");
      b.title = a.label;
      b.setAttribute("aria-label", a.label);
      const svg = el("svg", { viewBox: "0 0 16 16", width: "16", height: "16" });
      for (const [x1, y1, x2, y2] of a.icon.lines) {
        svg.append(
          el("line", { x1: String(x1), y1: String(y1), x2: String(x2), y2: String(y2) })
        );
      }
      for (const [rx, ry, rw, rh] of a.icon.rects) {
        svg.append(
          el("rect", { x: String(rx), y: String(ry), width: String(rw), height: String(rh) })
        );
      }
      b.append(svg);
      b.addEventListener("click", () => {
        closeCtxMenu();
        a.run();
      });
      row.append(b);
    }
    m.append(row);
  }
  for (const it of items) {
    if (it.info) {
      m.append(h("div", "ctxitem info", it.label)); // a message, not an action
      continue;
    }
    const b = h("button", `ctxitem${it.danger ? " danger" : ""}`, it.label);
    b.addEventListener("click", () => {
      closeCtxMenu();
      it.action();
    });
    m.append(b);
  }
  document.body.append(m);
  const r = m.getBoundingClientRect();
  m.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`;
  m.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`;
  ctxMenu = m;
}

/**
 * Right-click in the RTL views (symbol/schematic, docs/05): "Go to source" on
 * any target with a known source (the same owner resolution as on
 * double-click), plus navigation/fold/flip on blocks. On the background and on
 * the targets without actions (the pins of the folds) the native menu remains.
 */
function rtlContextMenu(e: MouseEvent): void {
  const { items, selectId } = rtlMenuItemsFor(e.target as Element);
  if (!items.length) {
    closeCtxMenu();
    return; // background / target without actions: the native menu
  }
  e.preventDefault();
  if (selectId && !state.selection.has(selectId)) {
    state.selection = new Set([selectId]);
    applySelectionClasses();
    postSelection();
    renderInspectorHere();
  }
  // docs/08 R7: on a member of a multi-selection, the arrangement row too;
  // docs/08 R21: on a block or a flag, the frame entries and the colour row
  const onBlock = selectId && rectOf(selectId) ? annotMenu(selectId, null) : null;
  openCtxMenu(
    e.clientX,
    e.clientY,
    onBlock ? [...items, ...onBlock.items, ...filterMenu(selectId)] : items,
    arrangeActions(selectId),
    onBlock?.colors ?? null
  );
}

/** the actions of an RTL element under `t` (a pin, a block, a fold, the symbol):
 *  the context menu's items, also the action palette's (docs/08 R17) */
function rtlMenuItemsFor(t: Element): { items: CtxItem[]; selectId: string | null } {
  const openSrc = (args: Record<string, unknown>): void =>
    post({ v: 1, type: "action/request", action: "openSource", args });
  const items: CtxItem[] = [];
  let selectId: string | null = null;

  const pin = t.closest<SVGElement>(".pin, .bport");
  const block = t.closest<SVGElement>(
    state.mode === "schematic" ? ".inode" : ".node"
  );
  const wireEl = t.closest<SVGElement>(".edge");
  if (wireEl?.dataset.edge && state.mode === "schematic") {
    // docs/04 level 3 — a wire with a hand-placed route: back to automatic
    items.push(...wireMenuItems(wireEl.dataset.edge));
    selectId = wireEl.dataset.id ?? null;
  } else if (pin) {
    const port = pin.dataset.port;
    const owner =
      state.mode === "schematic"
        ? pin.dataset.inst ?? (pin.dataset.bport ? state.viewId : undefined)
        : state.viewId;
    if (port && owner) {
      items.push({
        label: "Go to source",
        action: () => openSrc({ viewId: owner, port }),
      });
    }
    selectId = pin.dataset.id ?? null;
  } else if (block && state.mode === "schematic") {
    const id = block.dataset.id ?? "";
    selectId = id || null;
    const inst = block.dataset.inst;
    if (inst) {
      if (hasSchematic(state.model, inst)) {
        items.push({
          label: "Open schematic",
          action: () => navigateTo(inst, "schematic"),
        });
      }
      items.push({
        label: "Go to source",
        action: () => openSrc({ viewId: inst }),
      });
    } else if (id) {
      // fold: expansion is its natural action (like the double-click)
      items.push({ label: "Expand group", action: () => toggleFold(id) });
      // the members of a fold share the SAME module (the folding criterion, docs/05),
      // so the definition is opened through the first member: `g_ch[0..2].u_ch` ->
      // `g_ch[0].u_ch`. Only when the id resolves completely (without `[*]` left over
      // from a multidimensional generate)
      const memberRel = id.replace(/\[(\d+)\.\.\d+\]/, "[$1]");
      if (state.viewId && !memberRel.includes("[*]") && memberRel !== id) {
        const member = `${state.viewId}.${memberRel}`;
        items.push({
          label: "Go to source",
          action: () => openSrc({ viewId: member }),
        });
      }
    }
    const fid = currentScene?.nodes.find((n) => n.id === id)?.foldId;
    if (fid) {
      items.push({ label: "Re-fold group", action: () => toggleFold(fid) });
    }
    if (id) {
      items.push(
        { label: "Flip horizontal (H)", action: () => toggleFlip(id, "h") },
        { label: "Flip vertical (V)", action: () => toggleFlip(id, "v") }
      );
    }
  } else if (block) {
    // the symbol view: the block IS the view's module
    const vid = state.viewId;
    if (vid) {
      items.push({
        label: "Go to source",
        action: () => openSrc({ viewId: vid }),
      });
    }
  }
  return { items, selectId };
}

// Right-click on a component in the verification (TB) view: Open / Flip / Delete.
// The actions are the SAME as in the inspector and on the Delete key — `deleteTarget`
// remains the single source of id->name resolution, and the modal confirmation is the host's.
canvas.addEventListener("contextmenu", (e) => {
  // docs/04 level 3 — a wire with a hand-placed route: back to automatic.
  // FIRST: an interface / reference edge has no `data-id`, and the branch
  // below takes anything without one for the background ("Add note here")
  const wireId = draggable() ? wireEdgeAt(e.target) : null;
  const wireItems = wireId ? wireMenuItems(wireId) : [];
  if (wireItems.length) {
    e.preventDefault();
    const net = (e.target as Element).closest<SVGElement>("[data-id]")?.dataset.id;
    if (net && !state.selection.has(net)) {
      state.selection = new Set([net]);
      applySelectionClasses();
      postSelection();
      renderInspectorHere();
    }
    openCtxMenu(e.clientX, e.clientY, wireItems);
    return;
  }
  // docs/08 R21 — on a note, on a frame's tab, and on the BACKGROUND of a
  // multi-node view ("Add note here"); a block keeps its own menu below
  if (annotatable()) {
    const t = e.target as Element;
    const an = t.closest<SVGElement>(".note, .frame");
    if (an?.dataset.id || !t.closest("[data-id]")) {
      const id = an?.dataset.id ?? null;
      const m = annotMenu(id, clientToWorld(e.clientX, e.clientY));
      if (!id) {
        m.items.push(...filterMenu(null)); // docs/08 R23: on the background
      }
      if (m.items.length || m.colors) {
        e.preventDefault();
        if (id && !state.selection.has(id)) {
          state.selection = new Set([id]);
          applySelectionClasses();
          postSelection();
          renderInspectorHere();
        }
        openCtxMenu(e.clientX, e.clientY, m.items, [], m.colors);
        return;
      }
    }
  }
  if (state.mode !== "tb") {
    rtlContextMenu(e); // RTL views: Go to source / Open / fold / flip
    return;
  }
  const el = (e.target as Element).closest<SVGElement>(".tbnode, .tb-bport, .test-head");
  const id = el?.dataset.id;
  if (!el || !id) {
    closeCtxMenu();
    return; // on the background: the default menu
  }
  e.preventDefault();
  // the editors' convention: right-click on an element OUTSIDE the selection
  // selects it; on one from the selection it keeps the selection
  if (!state.selection.has(id)) {
    state.selection = new Set([id]);
    applySelectionClasses();
    postSelection();
    renderInspectorHere();
  }
  // docs/08 R7: on a member of a multi-selection, the arrangement row too
  // (the clicked block is the one that stays when the wires are straightened)
  // docs/08 R21: the frame entries and the colour row of the block
  const an = annotMenu(id, null);
  openCtxMenu(
    e.clientX,
    e.clientY,
    [...tbMenuItems(id), ...an.items, ...filterMenu(id)],
    arrangeActions(id),
    an.colors
  );
});

/** the actions of a TB element — the context menu's items, also the action
 *  palette's "Selection" group (docs/08 R17): one list, two surfaces */
function configurationItem(node: TbScene["nodes"][number] | undefined): CtxItem[] {
  const row = configurationRow(state.config, node);
  return row.blocked ? [] : [{ label: row.label, action: () => postAction(row.action, row.args) }];
}

function tbMenuItems(id: string): CtxItem[] {
  const items: CtxItem[] = [];
  // docs/04 level 3 — a selected wire (its id is the net's) with a hand-placed route
  const wired = currentTbScene?.edges.find((e) => e.net === id);
  if (wired) {
    items.push(...wireMenuItems(wired.id));
  }
  const test = currentTbScene?.test;
  if (test && (id === test.id || id === STIMULUS_ID)) {
    items.push(...testMenu());
    if (id === test.id) {
      // the sequence's box is selected with its test: its gestures are here
      if (test.members.includes(STIMULUS_ID)) {
        items.push(
          { label: "Flip the sequence horizontally (H)", action: () => toggleFlip(STIMULUS_ID, "h") },
          { label: "Collapse / expand the sequence (C)", action: () => toggleCollapse(STIMULUS_ID) }
        );
      }
      items.push(...problemItems(id));
      const [own] = tbTargets({ state, tbScene: currentTbScene }).nodes;
      items.push(...configurationItem(own));
      const dt = own ? deleteTarget(state.config, own) : null;
      if (dt) {
        items.push({
          label: dt.label,
          danger: true,
          action: () => postAction("deleteComponent", deleteArgs(dt)),
        });
      }
      return items;
    }
  }
  const node = currentTbScene?.nodes.find((n) => n.id === id);
  if (node) {
    const drill = node.drill;
    if (drill) {
      items.push({ label: "Open", action: () => tbOpen(drill) });
    }
    items.push(
      { label: "Flip horizontal (H)", action: () => toggleFlip(id, "h") },
      { label: "Flip vertical (V)", action: () => toggleFlip(id, "v") }
    );
    if (canCollapse(node)) {
      // docs/08 R18 — collapse to the header (title + ports)
      items.push({
        label: isCollapsed(id) ? "Expand (C)" : "Collapse to header (C)",
        action: () => toggleCollapse(id),
      });
    }
    items.push(...problemItems(id)); // docs/08 R3: the problems + repairs
    items.push(...configurationItem(node));
    if (renameTarget(state.config, node)) {
      items.push({ label: "Rename… (F2)", action: () => startRename(id) });
    }
    const dt = deleteTarget(state.config, node);
    if (dt) {
      items.push({
        label: dt.label,
        danger: true,
        action: () =>
          postAction("deleteComponent", deleteArgs(dt)),
      });
    }
    if (node.kind === "tbvsqr") {
      // vsqr aggregates ALL the sequences: one entry per sequence
      for (const v of state.config?.virtual_sequences ?? []) {
        const vn = v.name;
        if (vn) {
          items.push({
            label: `Delete ${vn}`,
            danger: true,
            action: () =>
              postAction("deleteComponent", { kind: "vseq", name: vn }),
          });
        }
      }
    } else if (node.kind === "tbprobe") {
      // same for probes (the node aggregates them all)
      for (const p of state.config?.probes ?? []) {
        const pn = p.name;
        if (pn) {
          items.push({
            label: `Delete ${pn}`,
            danger: true,
            action: () =>
              postAction("deleteComponent", { kind: "probe", name: pn }),
          });
        }
      }
    }
  } else if (currentTbScene?.boundary.some((b) => b.id === id)) {
    // boundary flag: only the LOCAL horizontal flip (V makes no sense); an id
    // the scene has NEITHER as a node nor as a flag gets nothing (a stale
    // selection must not flip a dead id into the sidecar)
    items.push({
      label: "Flip horizontal (H)",
      action: () => toggleFlip(id, "h"),
    });
  }
  return items;
}

// closing the menu: click outside (capture, so it precedes the canvas
// handlers) and zoom; Escape is handled in the key handler
window.addEventListener(
  "pointerdown",
  (e) => {
    if (ctxMenu && !ctxMenu.contains(e.target as Node)) {
      closeCtxMenu();
    }
  },
  true
);
canvas.addEventListener("wheel", () => closeCtxMenu(), { passive: true });
// the focus leaves the webview (click in Design Hierarchy, editor, another panel):
// the pointer events do NOT reach the webview, so `blur` is the only way to
// close the menu (otherwise it stayed open over the new selection)
window.addEventListener("blur", () => {
  closeCtxMenu();
  wireEnd(); // a wire never outlives the webview's focus
});

// ------------------------------------------------------------- inspector

const inspector = document.getElementById("inspector") as HTMLElement;
/** the harness only, like `#inspector`: in VS Code it is a section of the side bar */
const actionsPanel = document.getElementById("actions");

function postAction(action: ActionKind, args: Record<string, unknown>): void {
  post({
    v: 1,
    type: "action/request",
    action,
    args: { viewId: state.viewId, ...args },
  });
}


// ---------------------------------------------------------------- render

/** an action offered next to a message: a banner's or an empty state's button */
interface NextAction {
  label: string;
  title?: string;
  run: () => void;
}

function actionRow(actions: NextAction[], cls: string): HTMLElement {
  const row = h("span", cls);
  for (const a of actions) {
    const b = h("button", "nextbtn", a.label);
    if (a.title) {
      b.title = a.title;
    }
    b.addEventListener("click", a.run);
    row.append(b);
  }
  return row;
}

/** the banner on screen speaks about the verification (TB) view: a design
 *  view must not inherit it (a YAML error is not a statement about the RTL) */
let bannerIsTb = false;

function showBanner(text: string, actions: NextAction[] = [], tb = false): void {
  banner.replaceChildren(h("span", "banner-text", text));
  if (actions.length) {
    banner.append(actionRow(actions, "banner-actions"));
  }
  banner.hidden = false;
  bannerIsTb = tb;
}

/** the no-model empty state waits this long after the webview starts: the
 *  model and the first view arrive within it on a normal open */
const EMPTY_GRACE_MS = 1500;
const bootAt = performance.now();
let emptyTimer: ReturnType<typeof setTimeout> | undefined;

/** docs/08 R8 — the empty state names the NEXT ACTION (and offers it as a
 *  button) instead of only saying that there is nothing here */
function showEmpty(title: string, hint: string, actions: NextAction[] = []): void {
  empty.replaceChildren(h("div", "empty-title", title), h("div", "empty-hint", hint));
  if (actions.length) {
    empty.append(actionRow(actions, "empty-actions"));
  }
  empty.hidden = false;
}

/** docs/08 R8 — the configuration as text: the per-file editor reopens its own
 *  tab with the text editor, the panel opens the active configuration beside */
const OPEN_AS_TEXT: NextAction = {
  label: "Open as text",
  title: "Open the configuration file in the text editor",
  run: () => postAction("openConfigAsText", {}),
};

/** the banner's sentence for a configuration whose YAML does not parse */
function configErrorText(tail: string): string {
  const e = configError;
  if (!e) {
    return "";
  }
  return `The configuration cannot be read${
    e.line ? ` (line ${e.line})` : ""
  }: ${e.message} — ${tail}`;
}

function hideBanner(): void {
  banner.hidden = true;
  bannerIsTb = false;
}

async function render(refit = false): Promise<void> {
  recordVisit(); // docs/08 R5: the view history behind Ctrl+[ / Ctrl+]
  cancelRename(); // docs/08 R14: the DOM is rebuilt — a floating editor would hang over stale boxes
  // docs/08 R21: the note / title editor stays open across a render of the
  // SAME view; on another view its text is committed to the view it was typed on
  if (annotEditor && annotEditor.key !== layoutKey()) {
    closeAnnotEditor(true);
  }
  closeCard(); // docs/08 R15: the card is anchored to a box that is about to be redrawn
  closePalette(); // docs/08 R17: its rows close over the scene that is about to change
  closeSubPreview(); // docs/08 R18: drawn into the viewport that is about to be rebuilt
  renderAssist(); // docs/08 R12: the strip follows the view (hidden on a mismatch)
  if (state.mode === "tb") {
    return renderTb(refit);
  }
  closeMatrix(); // docs/08 R22: the matrix is the verification view's
  if (state.mode === "symbol") {
    closeFilterBox(); // docs/08 R23: the symbol view has no rules
  }
  if (bannerIsTb) {
    hideBanner(); // back in a design view: the TB view's banner does not follow
  }
  if (!state.model || !state.viewId) {
    // docs/08 R8 — no design model: the next action is the top module (or, with
    // a configuration already there, the verification view, which needs no RTL).
    // Not in the first moments: every open passes through here before its
    // model / view arrives, and a "set the top module" flashed on each of them
    // (the host's placeholder stays up until the grace period is over)
    const wait = EMPTY_GRACE_MS - (performance.now() - bootAt);
    if (wait > 0) {
      empty.hidden = false;
      clearTimeout(emptyTimer);
      emptyTimer = setTimeout(() => {
        if (state.mode !== "tb" && (!state.model || !state.viewId)) {
          void render();
        }
      }, wait + 20);
      renderInspectorHere();
      return;
    }
    showEmpty(
      "No design to show yet",
      "The design appears here once it is elaborated. Set the top module if " +
        'it is not set; if it is, the "QuickUVM Architect" output channel says ' +
        "why the elaboration failed.",
      [
        {
          label: "Set top module…",
          run: () => postAction("setTop", {}),
        },
        ...(tbAvailable()
          ? [{ label: "Open verification view", run: openTbView }]
          : []),
      ]
    );
    renderInspectorHere();
    return;
  }
  const inst = findInstance(state.viewId);
  const def = inst ? state.model.modules[inst.module] : undefined;
  if (!inst || !def) {
    showBanner(`Instance "${state.viewId}" no longer exists in the model.`);
    renderInspectorHere();
    return;
  }
  empty.hidden = true;
  // A LEAF asked for its inside view. It has no `views` entry, so there is no
  // interconnect to draw — but falling back to the SYMBOL answers a different
  // question (the module from outside, as one box). Draw the boundary instead: the
  // ports as they cross into the module, interior empty, and say plainly that the
  // behaviour behind them is not represented (renderHeader adds the note).
  const leafInside =
    state.mode === "schematic" && !hasSchematic(state.model, state.viewId);
  renderHeader(inst, leafInside);
  const gen = ++renderGen;
  if (state.mode === "schematic") {
    currentPins = [];
    const netsOv = sidecar.views[state.viewId]?.nets ?? {};
    const scene = leafInside
      ? buildLeafScene(state.model, state.viewId)
      : buildSchematicScene(
          state.model,
          state.viewId,
          expandedFor(state.viewId),
          new Map(Object.entries(netsOv).map(([n, o]) => [n, o.render]))
        );
    if (!scene) {
      return;
    }
    if (!(await presentScene(scene, gen))) {
      return; // a newer render has started in the meantime
    }
  } else {
    currentScene = null;
    currentLayout = null;
    currentEdgesGroup = null;
    // docs/08 R18 — the ignored (waived) ports hidden with the view's `hidePins`
    const roles = state.overlay?.roles ?? {};
    // a waived port an agent still claims is the `ignored-and-mapped` ERROR, and
    // a port with any finding carries a badge: neither may vanish behind a view
    // toggle (the diagram never hides a problem — review finding)
    const claimed = new Set((state.overlay?.agents ?? []).flatMap((a) => a.pins));
    const pins = hidePinsOn()
      ? buildPins(def).filter(
          (p) =>
            roles[p.name] !== "ignored" ||
            claimed.has(p.name) ||
            statusByElement.has(`<port>.${p.name}`)
        )
      : buildPins(def);
    currentPins = pins;
    const layout = await layoutSymbol(inst.module, pins);
    if (gen !== renderGen) {
      return;
    }
    draw(inst, pins, layout);
    const ctx = layout.children?.[0];
    contentBounds = {
      x: 0,
      y: 0,
      w: ctx?.width ?? 200,
      h: ctx?.height ?? 100,
    };
  }
  renderInspectorHere();
  applyCameraAfterRender(refit);
  applyFlash(); // docs/08 R12: what an applied proposal created, lit once
}

/**
 * The common pipeline of the multi-node views (the schematic view and
 * the verification (TB) view): ELK layout with the seeds/flips from the sidecar,
 * forcing the seeds, the grid world, the D21 pinning and the drawing with the own
 * router. Returns false if a newer render has started in the meantime.
 */
interface Boxed {
  x?: number;
  y?: number;
  width?: number;
  height?: number;
}

/**
 * The closest free spot on the grid for `child`, avoiding overlap
 * (with margin `pad`) with the other nodes; `null` if it is already free or is not
 * found within the search radius. Scans on circles of increasing radius,
 * preferring DOWN (the members of a fold naturally settle in a column below the position
 * inserted by ELK). Pure — only arithmetic on boxes.
 */
function freeSpot(
  child: Boxed,
  all: readonly Boxed[],
  pad: number
): { x: number; y: number } | null {
  const w = child.width ?? 0;
  const h = child.height ?? 0;
  const others = all.filter((c) => c !== child);
  const free = (x: number, y: number): boolean =>
    !others.some((o) => {
      const ox = o.x ?? 0;
      const oy = o.y ?? 0;
      const ow = o.width ?? 0;
      const oh = o.height ?? 0;
      return (
        x < ox + ow + pad &&
        x + w + pad > ox &&
        y < oy + oh + pad &&
        y + h + pad > oy
      );
    });
  const x0 = child.x ?? 0;
  const y0 = child.y ?? 0;
  if (free(x0, y0)) {
    return null;
  }
  for (let r = GRID; r <= 60 * GRID; r += GRID) {
    // the order prefers down, then up, then lateral/diagonals
    const cands: [number, number][] = [
      [x0, y0 + r], [x0, y0 - r], [x0 + r, y0], [x0 - r, y0],
      [x0 + r, y0 + r], [x0 - r, y0 + r], [x0 + r, y0 - r], [x0 - r, y0 - r],
    ];
    for (const [x, y] of cands) {
      if (free(x, y)) {
        return { x, y };
      }
    }
  }
  return null;
}

/**
 * Put a LEAF's boundary flags back in DECLARATION order.
 *
 * A leaf inside-view has no edges, so ELK's crossing minimization has nothing to
 * order the flags by and emits an arbitrary sequence (`rst_n, in_valid, in_data,
 * clk, in_addr…`) — useless for the one thing that view exists for, reading the
 * ports. This keeps ELK's geometry (widths, canvas size, the two separated layers)
 * and only PERMUTES the y values it produced, per side.
 *
 * Done as a post-pass rather than by seeding: seeds switch ELK to interactive
 * layering, which throws `UnsupportedConfigurationException` against the
 * `FIRST/LAST_SEPARATE` constraints these flags carry (docs/04) — and the RTL
 * render path, unlike renderTb, does not catch it, so the view silently went blank.
 * No-op on a real schematic, which has nodes.
 */
function orderLeafFlags(scene: SchematicScene, layout: ElkNode): void {
  if (scene.nodes.length > 0) {
    return;
  }
  const byId = new Map((layout.children ?? []).map((c) => [c.id ?? "", c]));
  for (const side of ["WEST", "EAST"] as const) {
    const flags = scene.boundary.filter((b) => b.side === side);
    const slots = flags
      .map((b) => byId.get(b.id)?.y)
      .filter((y): y is number => y !== undefined)
      .sort((a, b) => a - b);
    flags.forEach((b, i) => {
      const child = byId.get(b.id);
      if (child && slots[i] !== undefined) {
        child.y = slots[i];
      }
    });
  }
}

async function presentScene(
  scene: SchematicScene,
  gen: number
): Promise<boolean> {
  const viewId = state.viewId;
  if (!viewId) {
    return false;
  }
  if (sidecar.views[viewId]?.hidePins) {
    scene = pruneNcPins(scene); // docs/08 R18: the view hides its nc pins
  }
  // the flips enter the port geometry at layout (docs/04):
  // ELK routes toward the already-flipped positions, so its routes remain
  // valid even on flipped nodes
  const nodesOv = sidecar.views[viewId]?.nodes ?? {};
  const flips = new Map<string, Flip>(
    Object.entries(nodesOv)
      .filter(([, o]) => o.flipH || o.flipV)
      .map(([id, o]) => [id, { h: Boolean(o.flipH), v: Boolean(o.flipV) }])
  );
  // the user-owned positions become seeds for interactive ELK:
  // the known nodes stay in place, only the new elements receive positions,
  // inserted in the context of the existing ones (docs/04, invariant 3)
  const seeds = new Map<string, { x: number; y: number }>();
  for (const [id, o] of Object.entries(nodesOv)) {
    if (o.x !== undefined && o.y !== undefined) {
      seeds.set(id, { x: o.x, y: o.y });
    }
  }
  const layout = await layoutSchematic(
    elk,
    scene,
    measurer(),
    flips,
    seeds.size ? seeds : undefined
  );
  if (gen !== renderGen) {
    return false;
  }
  orderLeafFlags(scene, layout);
  currentScene = scene;
  currentLayout = layout;
  // the selection requested by the host (select/reveal) can refer to FOLDED generate
  // members (rels that do not exist in the DOM): remapping onto the current scene
  // (rel -> the fold through memberPaths; pure, locmap.ts), with an echo to the host —
  // otherwise "Reveal in Diagram" navigated correctly but selected nothing
  if (state.selection.size) {
    const remapped = remapSelection(
      [...state.selection],
      state.viewId ?? "",
      scene.nodes.map((n) => ({
        id: n.id,
        instPath: n.instPath,
        module: "",
        memberPaths: n.memberPaths,
      }))
    );
    if (
      remapped.length !== state.selection.size ||
      remapped.some((id) => !state.selection.has(id))
    ) {
      state.selection = new Set(remapped);
      postSelection();
      renderInspectorHere();
    }
  }
  // the seeds are forced exactly (interactive ELK can move them slightly);
  // with any position override, the ELK routes are no longer valid ->
  // naive re-routing
  for (const child of layout.children ?? []) {
    const s = seeds.get(child.id);
    if (s) {
      child.x = s.x;
      child.y = s.y;
    }
  }
  // the grid world is universal (docs/04): ALL positions are rounded
  // to the grid, in any view — the anchors fall on grid rows (the router
  // produces fully orthogonal routes) and pin-to-pin alignment is always
  // possible; the ELK positions are fractional, the jump is under half
  // a step
  for (const child of layout.children ?? []) {
    child.x = Math.round((child.x ?? 0) / GRID) * GRID;
    child.y = Math.round((child.y ?? 0) / GRID) * GRID;
  }
  // arranged view (has seeds): the elements WITHOUT a seed — new from
  // recompilation, fold members freshly expanded or left over from a
  // partial sidecar — are pinned now, so that the seeds remain total and
  // no future render can move them again (docs/04); the untouched
  // views (without seeds) stay completely automatic, nothing is persisted
  if (seeds.size) {
    const children = layout.children ?? [];
    // anti-overlap nudge: on an arranged view, D21 pins ALL the neighbors,
    // so interactive ELK cannot push them to make room — the members of a
    // freshly expanded fold (elements WITHOUT a seed) can land on top of pinned
    // nodes. We move them to the closest free spot on the grid, without touching
    // the user's blocks (observation at validation); the fresh view
    // (without seeds) goes through full ELK, so it does not need a nudge
    for (const child of children) {
      if (seeds.has(child.id)) {
        continue; // a user-pinned element: it does not move
      }
      const spot = freeSpot(child, children, 24);
      if (spot) {
        child.x = spot.x;
        child.y = spot.y;
      }
    }
    const fresh: Record<string, { x: number; y: number }> = {};
    for (const child of children) {
      if (!seeds.has(child.id)) {
        const x = child.x ?? 0;
        const y = child.y ?? 0;
        const n = sidecarNode(viewId, child.id);
        n.x = x;
        n.y = y;
        fresh[child.id] = { x, y };
      }
    }
    if (Object.keys(fresh).length) {
      post({
        v: 1, type: "layout/snapshot", viewId, nodes: fresh,
      });
    }
  }
  const vp = resetCanvas();
  currentEdgesGroup = drawSchematic(
    scene, layout, vp, { onToggleFold: toggleFold }, wireOpts()
  );
  // fine centering of the {}/[] signs in the chips: immediately, then re-applied on
  // the next frame and after the editor font loads — in the webview the first
  // getBBox can run before the font is applied, leaving the sign off-center
  centerChipSigns(vp);
  requestAnimationFrame(() => centerChipSigns(canvas));
  if (document.fonts?.ready) {
    void document.fonts.ready.then(() => centerChipSigns(canvas)).catch(() => {});
  }
  drawAnnotationsHere(); // docs/08 R21: frames behind, notes on top, tints
  applySelectionClasses();
  applyStatusBadges();
  applyGenBadges();
  applyResultBadges(); // docs/08 R25
  applyFiltersHere(); // docs/08 R23: after the badges — a finding is never hidden
  contentBounds = withAnnotBounds(layoutBounds(layout));
  refreshMinimap();
  return true;
}

/** the camera after the render: the view's session one or an automatic fit */
function applyCameraAfterRender(refit: boolean): void {
  const camKey = layoutKey();
  if (!camKey) {
    return;
  }
  if (refit || state.k === 1) {
    // the view's session camera has priority; otherwise automatic
    // fit. The camera is center-based: cx/cy = the visible center in
    // the diagram coordinates — robust to panel resize.
    const cam = sessionCameras.get(camKey);
    if (cam) {
      const vw = canvas.clientWidth || 800;
      const vh = canvas.clientHeight || 600;
      const tx = vw / 2 - cam.cx * cam.zoom;
      const ty = vh / 2 - cam.cy * cam.zoom;
      // safety net: a camera that would leave the content completely
      // outside the window (corrupt data, content moved radically) is ignored
      const bx = contentBounds.x * cam.zoom + tx;
      const by = contentBounds.y * cam.zoom + ty;
      const visible =
        bx < vw &&
        bx + contentBounds.w * cam.zoom > 0 &&
        by < vh &&
        by + contentBounds.h * cam.zoom > 0;
      if (visible) {
        state.k = cam.zoom;
        state.tx = tx;
        state.ty = ty;
        lastVW = vw;
        lastVH = vh;
        autoCam = false;
        applyTransform();
      } else {
        fit(contentBounds);
      }
    } else {
      fit(contentBounds);
    }
  } else {
    applyTransform();
  }
}

/**
 * The verification (TB) view (phase 3b slice 1, docs/05): the pure TB scene from
 * the QuickUVM configuration + the same layout/routing/positions pipeline as
 * the schematic view; the view key is `tb:<config-path>`, the positions live in
 * the sidecar under it, with all the D21 mechanics.
 */
async function renderTb(refit: boolean): Promise<void> {
  if (state.viewId && !state.viewId.startsWith("tb:")) {
    // mode/key desynchronization (should not happen): the RTL view
    // has priority, we do not draw the TB scene under its key
    state.mode = "symbol";
    persistState();
    return render(true);
  }
  if (!state.viewId || !state.config) {
    showEmpty(
      "No QuickUVM configuration yet",
      'Select the module to verify in the design view and use "Set as DUT" ' +
        "— it creates the configuration.",
      state.model ? [{ label: "Open the design views", run: leaveTbView }] : []
    );
    renderInspectorHere();
    return;
  }
  empty.hidden = true;
  const gen = ++renderGen;
  currentPins = [];
  // the current level (D24): "" testbench, "env", "agent:X". On a nonexistent
  // focus (config changed), it falls onto the root.
  // docs/08 R8 — the scene builder trusts the config's SHAPE (lists of
  // mappings). Valid YAML can break that — a bare `-` is a null entry, `agents:
  // foo` a string — and a throw here used to leave the previous diagram on
  // screen with no banner, gestures acting on boxes the file no longer has.
  // The host names the entry in `parseError` when it can; this is the wall for
  // any shape it does not check. What CAN be read is still drawn: one broken
  // section used to take the whole diagram away.
  let scene: ReturnType<typeof buildTbScene> = null;
  let unreadable = false;
  let config = state.config;
  const build = (focus: string): ReturnType<typeof buildTbScene> =>
    buildTbScene(
      config, focus, state.configPath, state.resolved, childConfigs,
      shownTests[state.configPath ?? ""]
    );
  try {
    try {
      scene = build(state.tbFocus);
    } catch {
      unreadable = true;
      config = readableConfig(state.config);
      scene = build(state.tbFocus);
    }
    if (!scene && state.tbFocus !== "") {
      // the focus level disappeared (config changed): it falls onto the root and
      // notifies the host, so that the reveal from the tree does not stay on the old level
      state.tbFocus = "";
      post({ v: 1, type: "tb/focus", focus: "", select: null });
      scene = build("");
    }
  } catch {
    scene = null;
    unreadable = true;
  }
  if (!scene) {
    currentScene = null;
    currentLayout = null;
    currentEdgesGroup = null;
    currentTbScene = null;
    currentTbLayout = null;
    renderTbHeader(null);
    resetCanvas();
    applyResultBadges(); // docs/08 R25: nothing is drawn, the runs' verdicts are still the bench's
    if (configError || unreadable) {
      // docs/08 R8 — a file that does not parse is not "empty": say what is
      // wrong and where, and offer the editor that can fix it
      showBanner(
        configError
          ? configErrorText("nothing could be drawn.")
          : "The configuration has an entry the diagram cannot read (an empty " +
              "list item?) — nothing could be drawn.",
        [OPEN_AS_TEXT],
        true
      );
      empty.hidden = true;
    } else {
      hideBanner();
      showEmpty(
        "Nothing to draw yet",
        "This configuration declares no DUT, agent or composed block. " +
          (state.model
            ? 'Select the module to verify in the design view and use "Set as DUT"'
            : 'Use "Set as DUT" on a module in the design view') +
          ", or write the dut: section by hand.",
        [
          ...(state.model
            ? [{ label: "Open the design views", run: leaveTbView }]
            : []),
          OPEN_AS_TEXT,
        ]
      );
    }
    renderInspectorHere();
    return;
  }
  renderTbHeader(scene);
  if (configError || unreadable) {
    // docs/08 R8 — the YAML is broken but part of it reads: the diagram shows
    // that part, and says it is not the whole file
    showBanner(
      configError
        ? configErrorText("the diagram shows only what could be read.")
        : "The configuration has an entry the diagram cannot read (an empty " +
            "list item?) — the diagram shows only what could be read.",
      [OPEN_AS_TEXT],
      true
    );
  } else {
    hideBanner();
  }
  applyPendingRename(scene, build); // docs/08 R14: the carried seeds must exist before they are read
  // the user-owned positions (per level) become seeds for interactive
  // ELK (docs/04, the same D21 mechanics as the RTL schematic view)
  const key = layoutKey();
  const nodesOv = (key && sidecar.views[key]?.nodes) || {};
  const seeds = new Map<string, { x: number; y: number }>();
  for (const [id, o] of Object.entries(nodesOv)) {
    if (o.x !== undefined && o.y !== undefined) {
      seeds.set(id, { x: o.x, y: o.y });
    }
  }
  // the user-owned flips (H = sides, V = order), as in RTL
  const flips = new Map<string, Flip>(
    Object.entries(nodesOv)
      .filter(([, o]) => o.flipH || o.flipV)
      .map(([id, o]) => [id, { h: Boolean(o.flipH), v: Boolean(o.flipV) }])
  );
  // docs/08 R18 — the blocks collapsed to their header (per level, like the flips)
  const collapsedIds = new Set(
    Object.entries(nodesOv)
      .filter(([, o]) => o.collapsed === true)
      .map(([id]) => id)
  );
  // ELK can throw on invalid configurations (e.g. a layerConstraint
  // FIRST/LAST_SEPARATE incompatible with the edge direction): we catch the error so that
  // the render does not fail SILENTLY (the diagram would stay frozen on the old state,
  // without any explanation — a real regression caught at flip on a flag)
  let layout: TbLayout;
  try {
    layout = await layoutTb(
      elk,
      scene,
      measurer(),
      seeds.size ? seeds : undefined,
      flips.size ? flips : undefined,
      collapsedIds.size ? collapsedIds : undefined
    );
  } catch {
    if (gen !== renderGen) {
      return;
    }
    showBanner(
      "Could not lay out the verification view for this configuration.",
      [OPEN_AS_TEXT],
      true
    );
    // docs/08 R23 — the header was rebuilt (the chip went with it) while the
    // previous drawing, hidden elements included, is still on screen
    applyFiltersHere();
    updateResultsChip(); // docs/08 R25: the verdicts are the bench's, not the drawing's
    return;
  }
  if (gen !== renderGen) {
    return; // a newer render has started in the meantime
  }
  const elkX = new Map(
    [...layout.nodes, ...layout.boundary].map(([id, p]) => [id, p.x] as const)
  );
  const taken = drawnTb.key === key ? takenSeats(layout, seeds, drawnTb.ids) : [];
  taken.forEach((id) => seeds.delete(id));
  // the seeds are forced exactly (interactive ELK can move them slightly);
  // the ports are relative, so the anchors follow the forced position
  for (const [id, s] of seeds) {
    const n = layout.nodes.get(id);
    if (n) {
      n.x = s.x;
      n.y = s.y;
    }
    const b = layout.boundary.get(id);
    if (b) {
      b.x = s.x;
      b.y = s.y;
    }
  }
  // the grid world is universal (docs/04): ALL positions are rounded to
  // the grid, in any view (like presentScene) — an external/corrupt off-grid
  // seed does not produce crooked wires, and D21 pins everything on the grid
  for (const p of layout.nodes.values()) {
    p.x = Math.round(p.x / GRID) * GRID;
    p.y = Math.round(p.y / GRID) * GRID;
  }
  for (const p of layout.boundary.values()) {
    p.x = Math.round(p.x / GRID) * GRID;
    p.y = Math.round(p.y / GRID) * GRID;
  }
  // docs/08 R10 — the node a wire's drop just created lands at the drop point:
  // its input port on the wire's end, the box to the right of it. Consumed
  // once; another level or a stale point (a question cancelled) expires it
  let dropped = false;
  let droppedId: string | undefined;
  if (
    pendingDrop &&
    (pendingDrop.key !== key || Date.now() - pendingDrop.at > DROP_TTL)
  ) {
    pendingDrop = undefined;
  }
  const pd = pendingDrop;
  if (pd) {
    const fresh = [...layout.nodes.values()].find(
      (p) => p.node.kind === pd.kind && !pd.ids.has(p.node.id)
    );
    if (fresh) {
      const input = [...fresh.ports.values()].find((a) => a.side === "WEST");
      fresh.x = Math.round((pd.x + GRID) / GRID) * GRID;
      fresh.y = Math.round((pd.y - (input?.y ?? fresh.h / 2)) / GRID) * GRID;
      // a stale seed under the same id (a deleted entry's, a dragged ghost's)
      // must not win: dropped from `seeds`, the D21 loop below persists the
      // drop position instead of skipping it (review finding)
      seeds.delete(fresh.node.id);
      pendingDrop = undefined;
      dropped = true;
      droppedId = fresh.node.id;
    }
  }
  // on an arranged level ELK cannot make room for a new element: every other one
  // is pinned, so it is placed among them here, never over one
  if (seeds.size) {
    if (!seeds.has(STIMULUS_ID)) {
      placeStimulus(layout);
    }
    placeNew(
      layout,
      scene.edges,
      new Set([...seeds.keys(), STIMULUS_ID, ...(droppedId ? [droppedId] : [])]),
      elkX
    );
  }
  // D21: in an arranged view (has seeds), the elements WITHOUT a seed —
  // new from editing the config, left over from a partial sidecar — are
  // pinned now, so that the seeds remain total (docs/04). A dropped node pins
  // the whole view too: its position is the user's first arrangement gesture
  if ((seeds.size || dropped) && key) {
    const fresh: Record<string, { x: number; y: number }> = {};
    const pin = (id: string, x: number, y: number): void => {
      if (!seeds.has(id)) {
        const nn = sidecarNode(key, id);
        nn.x = x;
        nn.y = y;
        fresh[id] = { x, y };
      }
    };
    for (const [id, p] of layout.nodes) {
      pin(id, p.x, p.y);
    }
    for (const [id, p] of layout.boundary) {
      pin(id, p.x, p.y);
    }
    if (Object.keys(fresh).length) {
      // (a drop point, or another place than the taken one, wins over the file's)
      const found = !dropped && !taken.length;
      post({ v: 1, type: "layout/snapshot", viewId: key, nodes: fresh, ...(found ? { found } : {}) });
    }
  }
  currentScene = null;
  currentLayout = null;
  currentEdgesGroup = null;
  currentTbScene = scene;
  drawnTb = { key, ids: new Set(scene.nodes.map((n) => n.id)) };
  currentTbLayout = layout;
  const vp = resetCanvas();
  currentTbEdgesGroup = drawTb(scene, layout, vp, wireOpts());
  drawAnnotationsHere(); // docs/08 R21: frames behind, notes on top, tints
  applySelectionClasses();
  contentBounds = withAnnotBounds(tbBounds(layout));
  applyStatusBadges();
  applyGenBadges();
  applyResultBadges(); // docs/08 R25
  applyFiltersHere(); // docs/08 R23: after the badges — a finding is never hidden
  refreshMinimap();
  renderInspectorHere();
  applyCameraAfterRender(refit);
  applyFlash(); // docs/08 R12: what an applied proposal created, lit once
}

/** navigation by levels in the verification (TB) view (drill / breadcrumb, D24) */
function tbNavigate(focus: string, select: string | null = null): void {
  state.tbFocus = focus;
  state.selection = new Set(select ? [select] : []);
  post({ v: 1, type: "tb/focus", focus, select });
  void render(true);
}

/** opens the target of a TB drill: a LOCAL level (tb/focus) or, with the
 *  `config:<subenv>` prefix, the config of the composed block — the host opens it with
 *  the default editor, that is the per-file TB diagram (slice 4, docs/05) */
function tbOpen(drill: string): void {
  if (drill.startsWith("config:")) {
    // `config:<path>` — the very path of the child config (can contain `:` on
    // Windows: `config:C:/x.yaml`); we cut ONLY the first prefix
    post({
      v: 1,
      type: "action/request",
      action: "openSubenvConfig",
      args: { config: drill.slice("config:".length) },
    });
    return;
  }
  tbNavigate(drill);
}

/** the header of the verification (TB) view: breadcrumb by levels + RTL return */
function renderTbHeader(scene: TbScene | null): void {
  head.replaceChildren();
  const crumbs = h("span", "crumbs");
  const trail = scene?.breadcrumb ?? [
    { label: state.configPath ?? "Testbench", focus: "" },
  ];
  trail.forEach((c, i) => {
    if (i) {
      crumbs.append(h("span", "sep", "›"));
    }
    if (i < trail.length - 1) {
      const a = h("span", "seg link", c.label);
      a.addEventListener("click", () => tbNavigate(c.focus));
      crumbs.append(a);
    } else {
      crumbs.append(h("span", "seg", c.label));
    }
  });
  head.append(crumbs);
  const tgl = h("span", "mode-toggle");
  if (state.model) {
    // a single button to return to the design (D24: without Symbol/Schematic)
    const back = h("button", "mbtn", "Design");
    back.title = "Back to the design views";
    back.addEventListener("click", () => leaveTbView());
    tgl.append(back);
  }
  const tb = h("button", "mbtn active", "Testbench");
  tgl.append(tb);
  const fitBtn = h("button", "mbtn", "⛶");
  fitBtn.title = "Fit to window (F / Home) — G fits the selection";
  fitBtn.addEventListener("click", fitView);
  tgl.append(fitBtn);
  // Re-arrange all (docs/04): deletes the level's positions and returns to ELK
  const rl = h("button", "mbtn", "⟲");
  rl.title = "Re-arrange all (discards node positions)";
  rl.addEventListener("click", relayoutAll);
  tgl.append(rl);
  const ex = h("button", "mbtn", "⤓");
  ex.title = "Export view as SVG";
  ex.addEventListener("click", exportSvg);
  tgl.append(ex);
  // docs/08 R4 — the configuration as TEXT beside the diagram (Android's
  // "Split" view): the lines a gesture changes are highlighted there
  const yml = h("button", "mbtn", "YAML");
  yml.title = "Open the QuickUVM configuration beside the diagram";
  yml.addEventListener("click", () => postAction("openConfigBeside", {}));
  tgl.append(yml);
  // docs/08 R22 — the matrix editor, offered in the header from about 4x4
  // upwards (below that the canvas says it better; the palette always has it)
  const big = (["analysis", "connections"] as const).find((k) => worthOffering(matrixOf(k)));
  if (big) {
    const mx = h("button", "mbtn", "Matrix");
    mx.title = "Edit the relationships as a table";
    mx.addEventListener("click", () => openMatrix(big));
    tgl.append(mx);
  }
  // docs/08 R17 — the action palette: the legal actions for the selection
  const act = h("button", "mbtn", "Actions");
  act.title = "Actions for the selection (Ctrl+Space, Ctrl+/)";
  act.addEventListener("click", openPalette);
  tgl.append(act);
  head.append(tgl);
  updateGenChip(); // the generate status chip (docs/05)
}

post({ v: 1, type: "ready" });
