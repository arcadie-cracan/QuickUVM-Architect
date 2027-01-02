// The extension entry point: orchestrates the backend, the tree view,
// the diagram panel, the QuickUVM configuration service and the commands.
// The rule (docs/01): everything that can be native VSCode UI is native; the webview
// gets only the diagram and the inspector.

import * as path from "path";
import * as vscode from "vscode";
import { Actions } from "./actions";
import { askInput, askPick } from "./ask";
import { PreviewProvider } from "./previewdiff";
import { proposalsFor } from "./proposals";
import type { ProposalApply } from "./protocol";
import { Backend } from "./backend";
import { ConfigFixProvider, ConfigService, onGestureApplied } from "./config";
import { postToConfigEditors } from "./customeditor";
import { YamlLink } from "./yamllink";
import { elementAtOffset, elementRange, entryText } from "./yamlmap";
import { DirtyConfigStatus } from "./dirtystatus";
import { QuvmConfigEditor, reopenConfigAs } from "./customeditor";

/** who sent a `view/annotations`: the diagram panel (a per-file editor passes
 *  its own webview) — the sender skips the echo of its own write */
const PANEL_ORIGIN = "panel";
import { codeFollowSetting, TraceService } from "./trace-service";
import { Generator } from "./generate";
import { resolveLocPath } from "./filelistops";
import { buildLocIndex, LocEntry, resolveLoc } from "./locmap";
import { ProjectModel } from "./model";
import { DiagramPanel, openLoc, PanelDeps, runActiveExport } from "./panel";
import {
  ActionKind,
  HostMessage,
  ViewMode,
  WebviewMessage,
  XprobeTarget,
} from "./protocol";
import { ACTIONS_VIEW, PROPERTIES_VIEW, SidebarViewProvider } from "./propertiesview";
import { RowOpener } from "./rowopener";
import { LayoutStore } from "./sidecar";
import { SignalsProvider } from "./signals-view";
import { VerificationProvider } from "./tbtree";
import { DescribeService } from "./describe-service";
import { GenStateService } from "./genstate-service";
import { ResolveService } from "./resolve-service";
import { MIN_GENERATOR, generatorBelowMinimum, readableConfig, setGeneratorVersion } from "./quickuvm";
import { inferredComponents } from "./resolved";
import { knobView } from "./knobs";
import { benchNames } from "./results";
import { ResultsService, type ResultsState } from "./results-service";
import { ownerToNodeId, sectionStart } from "./genstate";
import { ownerOfFile } from "./trace";
import { FindingDecorationProvider, GenDecorationProvider } from "./tbdecorations";
import { HierarchyProvider, InstanceNode, TOP_ROOT_ID } from "./tree";

let model: ProjectModel | undefined;

export function activate(context: vscode.ExtensionContext): void {
  const log = vscode.window.createOutputChannel("QuickUVM Architect");
  const slangDiags = vscode.languages.createDiagnosticCollection("quickuvm");
  const configDiags =
    vscode.languages.createDiagnosticCollection("quickuvm-config");
  const generateDiags =
    vscode.languages.createDiagnosticCollection("quickuvm-generate");
  const tree = new HierarchyProvider();
  // the generation state feeds the row actions (Generate / Regenerate / none)
  const vtree = new VerificationProvider(
    () => genState.unsaved,
    () => genState.missing,
    () => genState.stale
  );
  const backend = new Backend(context, log, slangDiags);
  const config = new ConfigService(log, configDiags);
  // docs/08 R19: the diff tabs of a previewed gesture (the virtual "after" texts)
  const preview = new PreviewProvider();
  context.subscriptions.push(preview);
  // `resolve` is created further down: the callback binds late (docs/07
  // "Interim" — a first `analysis:` entry asks what the LIVE text resolves to)
  const actions = new Actions(() => model, config, log, preview, (text, uri) =>
    resolve.resolveText(text, uri),
    (word) => genState.writtenWhere(word)
  );
  // `resolve` and `genState` are created further down: the callbacks bind late
  const generator = new Generator(
    config,
    log,
    generateDiags,
    () => resolve.probeGenerator(),
    async (ids) => {
      if (ids === "all") {
        genState.forget();
        resolve.forget();
      }
      await genState.generated(ids);
    },
    async (id) => {
      await genState.refresh(config.configUri, readableConfig(config.current), true);
      return genState.plan(id);
    }
  );
  context.subscriptions.push(generator);
  const layout = new LayoutStore(log);
  // docs/07 line 1 — the "not generated" star on the verification tree, driven by
  // `quick-uvm manifest` (which elements have no generated code behind them yet).
  const describe = new DescribeService(log);
  const genState = new GenStateService(log, describe);
  const genDeco = new GenDecorationProvider(
    () => genState.unsaved,
    () => genState.missing,
    () => genState.stale
  );
  // docs/07 — the GHOST components in the verification view, driven by
  // `quick-uvm resolve` (what the generator supplies that the config never mentions).
  const resolve = new ResolveService(log, describe);
  // docs/08 R3 — the validation findings on the verification tree (✕ / !), the
  // same findings the diagram badges show, bubbled up onto Env
  const findDeco = new FindingDecorationProvider(() => config.treeStatus);
  // docs/08 R4 — the diagram <-> YAML link: a gesture flashes the lines it
  // changed in the visible text editors (or opens the file beside, per the
  // `openYamlBeside` setting), a selected box reveals its entry, and the caret
  // in the YAML lights the matching box
  const yamlLink = new YamlLink();
  // docs/08 R20 — the generated code next to the diagram: the selection lights
  // the element's lines in the visible generated editors (and opens its primary
  // file beside, when the setting says so), the CodeLenses lead back to the
  // verification view, the report lists what traces where. Constructed BEFORE
  // the genState listener below references it (review finding: a TDZ otherwise)
  const trace = new TraceService({
    manifest: () => genState.currentManifest,
    outDir: () => genState.outDir,
    present: () => genState.presentFiles,
    primaryFile: (id) => genState.primaryFilePath(id),
    ownedFiles: (id) => genState.filesFor(id),
    resolved: () => resolve.current,
    config: () => config.current,
    configPath: () => config.configUri?.fsPath,
  });
  context.subscriptions.push(resolve.onDidChange(() => trace.refresh()));
  // docs/08 R25 — the results of the last regression, read from the files the
  // generated Makefile leaves under `<outputDir>/out` (never run from here)
  const results = new ResultsService({
    outDir: () => genState.outDir,
    // pure and defensive (src/results.ts): this runs on every edit, on a live
    // configuration that may be half typed. The inferred components matter:
    // in implicit mode the scoreboard is the instance `sbd` and the collector
    // `cov`, and without them every report of such a bench lands on the env
    names: () => ({
      ...benchNames(config.current, inferredComponents(resolve.current, config.current)),
      hasFields: knobView(config.current, config.childConfigs).fields.size > 0,
    }),
    ownerOfFile: (file) => {
      const m = genState.currentManifest;
      const owner = m ? ownerOfFile(m, file) : null;
      return owner ? ownerToNodeId(owner) : null;
    },
    log,
  });
  let resultsMessage: HostMessage | null = null;
  let resultsGen = 0;
  /**
   * How old the results are against the bench — ONE function for the message
   * and for the report, so they cannot disagree. `stale`: the configuration has
   * unsaved edits, or was saved after the OLDEST verdict shown (one fresh run
   * must not vouch for the old ones). `covStale`: the coverage summary is
   * older than the newest verdict (a later run did not rewrite it: `COV=0`, a
   * single `make run`) or than the configuration.
   */
  const ageOf = async (st: ResultsState | null): Promise<{ stale: boolean; covStale: boolean }> => {
    const uri = config.configUri;
    if (!st || !uri) {
      return { stale: false, covStale: false };
    }
    const dirty = vscode.workspace.textDocuments.some(
      (d) => d.uri.toString() === uri.toString() && d.isDirty
    );
    let saved: number | null = null;
    try {
      saved = (await vscode.workspace.fs.stat(uri)).mtime;
    } catch {
      // the file is gone: nothing to compare with
    }
    const newer = (t: number | null): boolean => t !== null && saved !== null && saved > t;
    return {
      stale: dirty || newer(st.oldest),
      covStale:
        st.covAt !== null && (dirty || newer(st.covAt) || (st.at !== null && st.covAt < st.at)),
    };
  };
  /** rebuilds `results/full` and sends it to the diagram panel */
  const pushResults = async (): Promise<void> => {
    const gen = ++resultsGen;
    const st = results.shown;
    const age = await ageOf(st);
    if (gen !== resultsGen) {
      return; // a newer build is on its way
    }
    resultsMessage = {
      v: 1,
      type: "results/full",
      results: st?.snapshot ?? null,
      at: st?.at ?? null,
      stale: age.stale,
      covStale: age.covStale,
      unparsed: st?.unparsed ?? 0,
    };
    DiagramPanel.current?.postResults();
  };
  /** the results follow the bench: re-fold (re-read if the output dir moved),
   *  then tell the panel — never an unhandled rejection on an edit */
  const followResults = (): void => {
    results
      .update()
      .then(() => pushResults())
      .catch((e) => log.appendLine(`[results] update failed: ${String(e)}`));
  };
  context.subscriptions.push(
    results,
    results.onDidChange(() => void pushResults()),
    // the inferred scoreboard / collector names come from `resolve`, which
    // races the manifest: a resolve that finishes later must re-attribute
    resolve.onDidChange(() => followResults())
  );
  context.subscriptions.push(results, results.onDidChange(() => void pushResults()));
  /** the status payload shared by the panel (getStatus), the sidebar replay and
   *  the live pushes — one shape, so the surfaces cannot disagree */
  const statusSnapshot = () => ({
    decos: config.decorations,
    generate: generator.status,
    genUnsaved: [...genState.unsaved],
    genMissing: [...genState.missing],
    genStale: [...genState.stale],
  });
  const statusMessage = () => ({
    v: 1 as const,
    type: "status/decorations" as const,
    ...statusSnapshot(),
  });
  /** the active configuration the per-file editors were last told about */
  let statusUri: vscode.Uri | undefined;
  /** the status to both kinds of diagram: the panel, and the per-file editors that
   *  hold the active configuration (another one's know nothing any more) */
  const pushStatus = (): void => {
    DiagramPanel.current?.postStatus();
    const uri = config.configUri;
    if (statusUri && statusUri.toString() !== uri?.toString()) {
      postToConfigEditors(statusUri, {
        v: 1, type: "status/decorations", decos: [], generate: null,
        genUnsaved: [], genMissing: [], genStale: [], genKnown: false,
      });
    }
    statusUri = uri;
    if (uri) {
      postToConfigEditors(uri, statusMessage());
    }
  };
  // the tree star (FileDecoration), the row actions (Generate/Regenerate) and the
  // diagram badges all refresh when the generation state changes
  genState.onDidChange(() => {
    genDeco.refresh();
    vtree.refresh(); // re-render rows: contextValue carries the state
    trace.refresh(); // docs/08 R20: the lenses and the lit lines follow the manifest
    pushStatus();
  });
  context.subscriptions.push(
    log, slangDiags, configDiags, generateDiags, tree, vtree, backend, config,
    layout, genState, genDeco, resolve, findDeco, yamlLink, trace,
    onGestureApplied((e) => void yamlLink.afterGesture(e.uri, e.span, e.version)),
    vscode.window.registerFileDecorationProvider(genDeco),
    vscode.window.registerFileDecorationProvider(findDeco)
  );

  const treeView = vscode.window.createTreeView("quickuvm.hierarchy", {
    treeDataProvider: tree,
  });
  const vTreeView = vscode.window.createTreeView("quickuvm.verification", {
    treeDataProvider: vtree,
  });
  // docs/08 R24 — the clock / reset domains with the agents on them; a drop
  // assigns (the provider is created before `actions`, hence the late binding)
  const signals = new SignalsProvider((agents, field, value) =>
    actions.assignDomain(agents, field, value)
  );
  const signalsView = vscode.window.createTreeView("quickuvm.signals", {
    treeDataProvider: signals,
    dragAndDropController: signals,
    canSelectMany: true,
  });
  // (the rows of Clock & Reset Domains that open something are leaves: never stuck)
  const hRows = new RowOpener(treeView, tree, (n) => n.inst?.path ?? TOP_ROOT_ID);
  const vRows = new RowOpener(vTreeView, vtree, (n) => n.id);
  context.subscriptions.push(
    hRows,
    vRows,
    treeView,
    vTreeView,
    signalsView,
    vscode.languages.registerCodeActionsProvider(
      { scheme: "file", pattern: "**/*.{yaml,yml}" },
      new ConfigFixProvider(),
      ConfigFixProvider.metadata
    ),
    // slice 4 (D22): the TB diagram as the default editor of `*.quickuvm.yaml`, with
    // text fallback (reopenWith). The layout reuses the common sidecar,
    // the editing gestures apply on the DOCUMENT (via TbEditTarget)
    vscode.window.registerCustomEditorProvider(
      QuvmConfigEditor.viewType,
      new QuvmConfigEditor(context, layout, actions, log, resolve, yamlLink, (uri, id) =>
        // docs/08 R15 — the manifest is the ACTIVE config's; another document
        // gets its YAML entry only
        uri.toString() === config.configUri?.toString()
          ? {
              files: genState.filesFor(id) ?? [],
              primary: genState.primaryFilePath(id),
              manifest: genState.hasManifest ? ("ok" as const) : ("unavailable" as const),
            }
          : { files: [], primary: null, manifest: "inactive" as const },
        (uri, ids) => {
          // docs/08 R20 — only the active config's diagram drives the trace
          if (uri.toString() === config.configUri?.toString()) {
            trace.select(ids, true);
          }
        },
        (uri) =>
          uri.toString() === config.configUri?.toString() ? statusMessage() : null
      ),
      {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: false,
      }
    )
  );

  /** the view id of the active config's testbench (docs/05) */
  const tbViewId = (): string | undefined => {
    const uri = config.configUri;
    return uri ? `tb:${vscode.workspace.asRelativePath(uri)}` : undefined;
  };

  /** the current level (focus) of the verification (TB) view, for reveal */
  let tbFocus = "";

  /**
   * The TB diagram -> verification hierarchy synchronization (D24): the reveal is
   * done on the identity `<focus>|<block>` (tbtree and the diagram share the levels
   * and the ids). Without an id (drill), it highlights the level container.
   */
  const revealTbNode = (ids: string[]): void => {
    if (!vTreeView.visible) {
      return;
    }
    const node = ids.length
      ? vtree.findByIdent(tbFocus, ids[0])
      : vtree.findByIdent(tbFocus, "");
    if (node) {
      vRows.reveal(node);
    }
  };

  /**
   * The diagram -> hierarchy synchronization (docs/05): the first id in the selection
   * that resolves to an instance is highlighted in the tree view. The candidates,
   * in order: the id as such (the context view's block carries the full
   * path), prefixed with the current view (the schematic view nodes
   * are relative), the owner instance of a pin (without the last segment),
   * and for folds — the first member (`g_ch[0..2]` -> `g_ch[0]`).
   * Without any resolvable id (empty selection, net, boundary flag),
   * the current view's instance is highlighted: the hierarchy always reflects what
   * the diagram shows, including after a mode switch or after a drill.
   */
  const revealInstance = (
    ids: string[],
    viewId: string | undefined,
    mode?: string
  ): void => {
    if (!model || !treeView.visible) {
      return; // no reveal when the hierarchy is not visible (we don't open the sidebar)
    }
    // the top's symbol belongs to the synthetic "top module" root, not the
    // instance node (the same path, different views — docs/05)
    if (mode === "symbol" && viewId && viewId === model.tops[0]) {
      const top = tree.topRoot();
      if (top) {
        hRows.reveal(top);
        return;
      }
    }
    for (const id of ids) {
      const first = id.replace(/\[(\d+)\.\.\d+\]/g, "[$1]");
      const bases = first === id ? [id] : [id, first];
      const candidates: string[] = [];
      for (const b of bases) {
        candidates.push(b);
        if (viewId) {
          candidates.push(`${viewId}.${b}`);
        }
        const dot = b.lastIndexOf(".");
        if (dot > 0 && viewId) {
          candidates.push(`${viewId}.${b.slice(0, dot)}`);
        }
      }
      for (const c of candidates) {
        const node = tree.findNode(c);
        if (node) {
          hRows.reveal(node);
          return;
        }
      }
    }
    const current = viewId ? tree.findNode(viewId) : undefined;
    if (current) {
      hRows.reveal(current);
    }
  };

  /** Every editing gesture from a webview — the diagram panel, the per-file
   *  editor and the sidebar Properties view all speak this one protocol. */
  const onWebviewAction = (
    action: ActionKind,
    args: Record<string, unknown>,
    viewId?: string
  ): void => {
      const pins = Array.isArray(args.pins) ? (args.pins as string[]) : [];
      // the gestures on the pins of a child block send the block's viewId in
      // args (docs/05): the agents are created for that module's config
      const target = typeof args.viewId === "string" ? args.viewId : viewId;
      switch (action) {
        case "setDut":
          void actions.setDut(target);
          break;
        case "newTestbench":
          void actions.newTestbench(target); // docs/08 R24
          break;
        case "createAgentFromPins":
          void actions.createAgentFromPins(target, pins);
          break;
        case "addPinsToAgent":
          void actions.addPinsToAgent(target, String(args.agent ?? ""), pins);
          break;
        case "pickAgentPorts":
          void actions.pickAgentPorts(target, String(args.agent ?? ""));
          break;
        case "applyProposals":
          // docs/08 R12 — the checked proposals, in order, through the flows above
          void actions.applyProposals(
            target,
            Array.isArray(args.items) ? (args.items as ProposalApply[]) : [],
            resolve.current
          );
          break;
        case "createAgentFromIface":
          void actions.createAgentFromIface(target, String(args.port ?? ""));
          break;
        case "createSubenv":
          void actions.createSubenv(
            viewId,
            Array.isArray(args.nodes) ? (args.nodes as string[]) : []
          );
          break;
        case "ignorePort":
          void actions.ignorePorts(pins, true);
          break;
        case "unignorePort":
          void actions.ignorePorts(pins, false);
          break;
        case "addScoreboard":
          void actions.addScoreboard(
            typeof args.source === "string" ? args.source : undefined
          );
          break;
        case "addCoverage":
          void actions.addCoverage(
            typeof args.agent === "string" ? args.agent : undefined
          );
          break;
        case "addVirtualSequence":
          void actions.addVirtualSequence();
          break;
        case "deleteComponent":
          void actions.deleteComponent(
            typeof args.kind === "string" ? args.kind : "",
            typeof args.name === "string" ? args.name : "",
            undefined,
            typeof args.id === "string" ? args.id : undefined
          );
          break;
        case "renameComponent":
          // docs/08 R14 — in-place rename, validated and cascaded on the host
          void actions.renameComponent(
            typeof args.kind === "string" ? args.kind : "",
            typeof args.name === "string" ? args.name : "",
            typeof args.newName === "string" ? args.newName : "",
            undefined,
            typeof args.id === "string" ? args.id : undefined,
            (kind, name, live) => layout.nameTaken(tbViewId() ?? "", kind, name, live, PANEL_ORIGIN)
          );
          break;
        case "editScoreboard":
          void actions.editScoreboard(
            typeof args.name === "string" ? args.name : "",
            typeof args.field === "string" ? args.field : "",
            typeof args.value === "string" ? args.value : ""
          );
          break;
        case "editAgent":
          void actions.editAgent(
            typeof args.name === "string" ? args.name : "",
            typeof args.field === "string" ? args.field : "",
            typeof args.value === "string" ? args.value : ""
          );
          break;
        case "editAgents":
        case "editScoreboards": {
          // docs/08 R9 — the inspector's multi-selection editor: one field on
          // several components, one WorkspaceEdit
          const names = Array.isArray(args.names)
            ? args.names.filter((n): n is string => typeof n === "string")
            : [];
          const field = typeof args.field === "string" ? args.field : "";
          const value = typeof args.value === "string" ? args.value : "";
          void (action === "editAgents"
            ? actions.editAgents(names, field, value)
            : actions.editScoreboards(names, field, value));
          break;
        }
        case "addRegisterModel":
          void actions.addRegisterModel();
          break;
        case "removeRegisterModel":
          void actions.removeRegisterModel();
          break;
        case "editRegisterModel":
          void actions.editRegisterModel(
            typeof args.field === "string" ? args.field : "",
            typeof args.value === "string" ? args.value : ""
          );
          break;
        case "toggleRegress":
          void actions.toggleRegress(args.value === "true");
          break;
        case "editRegress":
          void actions.editRegress(
            typeof args.field === "string" ? args.field : "",
            typeof args.value === "string" ? args.value : ""
          );
          break;
        case "editCoverage":
          void actions.editCoverage(
            typeof args.op === "string" ? args.op : "",
            args as Parameters<typeof actions.editCoverage>[1]
          );
          break;
        case "editClock":
          void actions.editClock(
            typeof args.op === "string" ? args.op : "",
            args as Parameters<typeof actions.editClock>[1]
          );
          break;
        case "editReset":
          void actions.editReset(
            typeof args.op === "string" ? args.op : "",
            args as Parameters<typeof actions.editReset>[1]
          );
          break;
        case "editAgentPort":
          void actions.editAgentPort(
            args as Parameters<typeof actions.editAgentPort>[0]
          );
          break;
        case "addVipAgent":
          void actions.addVipAgent();
          break;
        case "editSubenvNamespace":
          void actions.editSubenvNamespace(
            typeof args.subenv === "string" ? args.subenv : "",
            typeof args.mode === "string" ? args.mode : ""
          );
          break;
        case "giveAgentOwnNames":
          void actions.giveAgentOwnNames(String(args.agent ?? ""));
          break;
        case "editSequence":
          void actions.editSequence(
            typeof args.op === "string" ? args.op : "",
            args as Parameters<typeof actions.editSequence>[1]
          );
          break;
        case "editKnob":
          void actions.editKnob(args as Parameters<typeof actions.editKnob>[0]);
          break;
        case "editTestKnob":
          void actions.editTestKnob(args as Parameters<typeof actions.editTestKnob>[0]);
          break;
        case "addTest":
          void actions.addTest();
          break;
        case "removeTest":
          void actions.removeTest(typeof args.name === "string" ? args.name : "");
          break;
        case "editTest":
          void actions.editTest(
            typeof args.name === "string" ? args.name : "",
            typeof args.field === "string" ? args.field : "",
            typeof args.value === "string" ? args.value : ""
          );
          break;
        case "editBench":
          void actions.editBench(
            typeof args.field === "string" ? args.field : "",
            typeof args.value === "string" ? args.value : ""
          );
          break;
        case "createProbe":
          void actions.createProbe(
            target,
            typeof args.net === "string" ? args.net : ""
          );
          break;
        case "wireConnections":
          void actions.wireConnections(target);
          break;
        case "addConnection":
          void actions.addConnection(
            typeof args.from === "string" ? args.from : "",
            typeof args.to === "string" ? args.to : ""
          );
          break;
        case "removeConnection":
          // docs/08 R22 — the matrix editor's cell toggled off
          void actions.removeConnection(
            typeof args.from === "string" ? args.from : "",
            typeof args.to === "string" ? args.to : ""
          );
          break;
        case "composeIntoParent":
          void actions.composeIntoParent(target);
          break;
        case "openSubenvConfig":
          // drill into the composed block: the path of the child config (from the drill), with
          // the default editor
          void actions.openSubenvConfig(
            typeof args.config === "string" ? args.config : ""
          );
          break;
        case "generate":
          void generator.generate();
          break;
        case "openConfigBeside":
          // docs/08 R4 — the active configuration as text, beside the diagram;
          // with an `id` (the R15 card) the element's entry is revealed too
          void vscode.commands.executeCommand(
            "quickuvm.openConfigBeside",
            typeof args.id === "string" ? args.id : undefined
          );
          break;
        case "openConfigAsText":
          // docs/08 R8 — the banner's "Open as text": from the panel, the active
          // configuration as text beside the diagram — FOCUSED, with the caret
          // on the line the banner named (the user is going there to fix it;
          // `openConfigBeside` keeps the focus on the diagram and, with the
          // file already open beside, did nothing one could see)
          void (async () => {
            const uri = config.configUri;
            if (!uri) {
              await vscode.commands.executeCommand("quickuvm.openConfig");
              return;
            }
            const editor = await yamlLink.openBeside(uri);
            if (!editor) {
              return;
            }
            const line = config.parseError?.line;
            const at = new vscode.Position(
              Math.min(line ?? 1, editor.document.lineCount) - 1,
              0
            );
            await vscode.window.showTextDocument(editor.document, {
              viewColumn: editor.viewColumn,
              selection: line ? new vscode.Range(at, at) : undefined,
            });
          })();
          break;
        case "setTop":
          // docs/08 R8 — the empty state's next action without a design model
          void vscode.commands.executeCommand("quickuvm.setTop");
          break;
        case "openGeneratedCode":
          // docs/08 R15 — the element's generated code beside the diagram
          void vscode.commands.executeCommand("quickuvm.openGeneratedCode", {
            id: typeof args.id === "string" ? args.id : "",
            label: typeof args.label === "string" ? args.label : "item",
            beside: true,
          });
          break;
        case "openConfiguration":
          void vscode.commands.executeCommand("quickuvm.openConfiguration", {
            id: typeof args.id === "string" ? args.id : "",
            label: typeof args.label === "string" ? args.label : "item",
          });
          break;
        case "toggleCodeFollow":
          void vscode.commands.executeCommand("quickuvm.toggleCodeFollow");
          break;
        case "traceabilityReport":
          void vscode.commands.executeCommand("quickuvm.traceabilityReport");
          break;
        case "showResults":
          void vscode.commands.executeCommand("quickuvm.showResults");
          break;
        case "refreshResults":
          void vscode.commands.executeCommand("quickuvm.refreshResults");
          break;
        case "openResultSource":
          void openResultSource(
            typeof args.file === "string" ? args.file : "",
            typeof args.line === "number" ? args.line : null
          );
          break;
        case "openSource":
          break; // handled directly in the panel (it needs the model); does not reach here
        default: {
          // exhaustiveness guard: a new ActionKind without a handler here is
          // a COMPILE error, not a log silently swallowed at runtime
          const missing: never = action;
          log.appendLine(`[panel] unhandled action: ${missing as string}`);
        }
      }
    };

  // `config/full` of the active configuration, built HERE for every surface that gets
  // it: the panel, and the side bar at `ready`, after an edit and after a `resolve`.
  // Each once listed its own fields, and the side bar went without what was added for
  // the panel: "Create agent" disabled after a reload, then the composed blocks
  // (`children`), without which "Runs on" could refuse nothing
  const configFull = () => ({
    configPath: config.configUri ? vscode.workspace.asRelativePath(config.configUri) : null,
    config: config.current,
    childAgents: config.childAgents,
    children: config.childConfigs, // docs/08 R18: the hover preview of a subenv
    resolved: resolve.current,
    generator: resolve.generator,
    renames: actions.renames,
    parseError: config.parseError, // docs/08 R8: the invalid-config banner
  });

  // docs/07 UX slice 2 — the side bar's "Actions" and "Properties": two views of one
  // state. Each can mount long after the config was loaded (or be opened again after
  // it was collapsed), so it asks for a state snapshot at `ready` rather than waiting
  // for the next change.
  let sideSelection: string[] = [];
  const sideSnapshot = (): HostMessage[] => {
    const overlay = config.lastOverlay;
    const out: HostMessage[] = [];
    // the model + sidecar come FIRST: the inspector's RTL half resolves the
    // instance, its pins and the fold state out of them, so a config/full that
    // arrived first would render a view/show it cannot yet interpret
    if (model) {
      out.push({ v: 1, type: "model/full", model });
    }
    out.push({ v: 1, type: "layout/full", sidecar: layout.sidecar });
    const view = DiagramPanel.current;
    if (view?.currentView) {
      out.push({
        v: 1, type: "view/show", viewId: view.currentView, mode: view.currentMode,
      });
    }
    if (config.configUri) {
      out.push({ v: 1, type: "config/full", ...configFull() });
    }
    if (overlay) {
      out.push({ v: 1, type: "overlay/config", ...overlay });
    }
    // docs/08 R3 — the Properties panel lists a selection's problems + repairs
    out.push({ v: 1, type: "status/decorations", ...statusSnapshot() });
    // a section opened AFTER the pins were selected must know the selection, or
    // "Agent from selection" is unavailable with the pins selected on screen
    out.push({ v: 1, type: "tb/navigate", focus: tbFocus, select: null });
    out.push({ v: 1, type: "select/reveal", ids: sideSelection });
    return out;
  };
  const onSideMessage = (m: WebviewMessage): void => {
    // an editing gesture from the sidebar: the same protocol the panel speaks.
    // The sidebar has no view of its own — it mirrors the diagram panel's — so
    // the view the gesture is about is the PANEL's, exactly what the panel
    // passes for its own gestures. Without it every action that needs the
    // view ("Set as DUT", "New testbench…", "Create subenv", "Wire
    // connections", "Compose into parent", "Create probe") answered "open
    // the symbol view of an instance first" from the day these buttons moved
    // to the sidebar (found at the manual validation, Nov 2026)
    if (m.type === "action/request") {
      onWebviewAction(m.action, m.args, DiagramPanel.current?.currentView);
      return;
    }
    // a DRAWING gesture from the sidebar inspector: it has no canvas, so the
    // panel performs it. No panel open => dropped, which is correct: the gesture
    // only ever changes what is drawn.
    switch (m.type) {
      case "relay/flip":
        DiagramPanel.current?.postRelay({
          v: 1, type: "relay/flip", nodeId: m.nodeId, axis: m.axis,
        });
        break;
      case "relay/fold":
        DiagramPanel.current?.postRelay({ v: 1, type: "relay/fold", foldId: m.foldId });
        break;
      case "relay/collapse":
        DiagramPanel.current?.postRelay({ v: 1, type: "relay/collapse", nodeId: m.nodeId });
        break;
      case "relay/netRender":
        DiagramPanel.current?.postRelay({ v: 1, type: "relay/netRender", net: m.net });
        break;
      case "relay/undo":
        DiagramPanel.current?.postRelay({ v: 1, type: "relay/undo", redo: m.redo });
        break;
      case "relay/resetRoute":
        DiagramPanel.current?.postRelay({ v: 1, type: "relay/resetRoute", net: m.net });
        break;
      case "relay/selectPins":
        DiagramPanel.current?.postRelay({
          v: 1, type: "relay/selectPins", names: m.names,
        });
        break;
      case "relay/openTb":
        DiagramPanel.current?.postRelay({ v: 1, type: "relay/openTb" });
        break;
      case "tb/focus":
        DiagramPanel.current?.postRelay({
          v: 1, type: "tb/navigate", focus: m.focus, select: m.select ?? null,
        });
        break;
      case "nav/drill":
        void vscode.commands.executeCommand(
          m.mode === "symbol"
            ? "quickuvm.openSymbolView"
            : "quickuvm.openSchematicView",
          m.instancePath
        );
        break;
      default:
        break;
    }
  };
  const actionsView = new SidebarViewProvider("actions", context.extensionUri, sideSnapshot, onSideMessage);
  const inspectorView = new SidebarViewProvider("inspector", context.extensionUri, sideSnapshot, onSideMessage);
  // one state, two sections: whatever is said to one is said to the other
  const propsView = {
    post(message: HostMessage): void {
      if (message.type === "select/reveal") {
        sideSelection = message.ids;
      }
      actionsView.post(message);
      inspectorView.post(message);
    },
  };
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(ACTIONS_VIEW, actionsView),
    vscode.window.registerWebviewViewProvider(PROPERTIES_VIEW, inspectorView)
  );

  // A completed `resolve` re-pushes `config/full` rather than a message of its own:
  // the ghosts must travel WITH the config they describe, or a re-render landing
  // between two messages would pair one bench's components with another's.
  // Registered here, after `propsView` exists — the subprocess can only return
  // long after activation, but the ordering should not depend on that.
  resolve.onDidChange((uri) => {
    if (uri.toString() !== config.configUri?.toString()) {
      return; // another config's answer (a custom editor's) — it re-posts its own
    }
    DiagramPanel.current?.postConfig();
    if (config.configUri) {
      propsView.post({ v: 1, type: "config/full", ...configFull() });
    }
  });

  // The generator's version may decide a rule (src/quickuvm.ts: a rule about a
  // generator defect is limited to the releases before its fix). The host's
  // copy of the rules is told HERE, before anything is re-checked; the webviews
  // get it on `config/full`, which the refresh below posts.
  // A quick-uvm older than the minimum is said once per version: the rules are
  // the minimum's, and "Generate testbench" refuses to run it (src/generate.ts).
  let warnedOld: string | null = null;
  const warnOldGenerator = (): void => {
    const old = generatorBelowMinimum();
    if (old && old !== warnedOld) {
      warnedOld = old;
      log.appendLine(`[resolve] quick-uvm ${old} is older than ${MIN_GENERATOR}, the oldest the extension supports`);
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: quick-uvm {0} is installed, and the extension needs {1} or newer. The diagram and the configuration still work; generating a testbench is refused until quick-uvm is upgraded.",
          old,
          MIN_GENERATOR
        )
      );
    }
  };
  setGeneratorVersion(resolve.generator);
  context.subscriptions.push(
    resolve.onDidChangeGenerator((version) => {
      const changed = setGeneratorVersion(version);
      warnOldGenerator();
      // only after a first check: one that has not run yet waits for the probe
      // (`whenReady`) and reads this version itself
      if (changed && config.hasPublished) {
        // the diagnostics, the status decorations and every panel were computed
        // by the rules of a generator this is not
        void config.refresh();
      }
    })
  );
  config.whenReady(resolve.probeGenerator());

  /** docs/08 R25 — the source line a UVM report came from. The simulator prints
   *  the path relative to ITS working directory; the file is looked up by name
   *  under the generated bench (the only tree the reports of a generated
   *  testbench name), never resolved against an arbitrary directory. */
  const openResultSource = async (file: string, line: number | null): Promise<void> => {
    const out = genState.outDir;
    const base = path.basename(file.replace(/\\/g, "/"));
    if (!out || !base) {
      return;
    }
    const hits = await vscode.workspace.findFiles(
      new vscode.RelativePattern(vscode.Uri.file(out), `**/${base}`),
      null,
      2
    );
    if (!hits.length) {
      void vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: {0} is not in the generated bench.", base)
      );
      return;
    }
    const pos = new vscode.Position(Math.max(0, (line ?? 1) - 1), 0);
    await vscode.window.showTextDocument(hits[0], {
      viewColumn: vscode.ViewColumn.Beside,
      preserveFocus: true,
      selection: new vscode.Range(pos, pos),
    });
  };

  const panelDeps: PanelDeps = {
    getModel: () => model,
    getOverlay: () => config.lastOverlay,
    getConfig: configFull,
    // the quick-uvm status decorations (docs/05): validations + the last generate
    getStatus: () => statusSnapshot(),
    getResults: () => resultsMessage, // docs/08 R25
    // docs/08 R15 — the "what will this generate" card of a TB element: its YAML
    // entry (the R4 map on the document text), the files it owns (the CACHED
    // manifest — never a generator run) and the representative file to open
    getCard: async (id) => {
      const uri = config.configUri;
      if (!uri) {
        return null;
      }
      const text = (await vscode.workspace.openTextDocument(uri)).getText();
      const span = elementRange(text, id);
      return {
        id,
        yaml: span ? entryText(text, span) : null,
        files: genState.filesFor(id) ?? [],
        primary: genState.primaryFilePath(id),
        manifest: genState.hasManifest ? "ok" : "unavailable",
      };
    },
    // docs/08 R12 — the designer-assistance proposals of the view the panel shows
    getProposals: (viewId, mode) =>
      proposalsFor(
        model,
        viewId,
        mode,
        config.configUri ? config.current : null,
        resolve.current,
        config.childAgents
      ),
    layout: {
      get: () => layout.sidecar,
      positionsSnapshotted: (v, nodes, found) => layout.positionsSnapshotted(v, nodes, found),
      nodesRenamed: (v, p, l) => layout.nodesRenamed(v, p, l, PANEL_ORIGIN), // docs/08 R14
      foldToggled: (v, f, c) => layout.foldToggled(v, f, c),
      nodeFlipped: (v, n, fh, fv) => layout.nodeFlipped(v, n, fh, fv),
      relayout: (v) => layout.relayout(v, PANEL_ORIGIN),
      netRender: (v, n, r) => layout.netRender(v, n, r),
      nodeCollapsed: (v, n, c) => layout.nodeCollapsed(v, n, c),
      viewPins: (v, h) => layout.viewPins(v, h),
      annotationsSet: (v, a) => layout.annotationsSet(v, a, PANEL_ORIGIN), // docs/08 R21
    filtersSet: (v, f) => layout.filtersSet(v, f, PANEL_ORIGIN), // docs/08 R23
      edgeRoutes: (v, e) => layout.edgeRoutes(v, e, PANEL_ORIGIN), // docs/04 level 3
    },
    onTbFocus: (focus, select) => {
      // the webview navigated across levels (drill/breadcrumb): the host keeps
      // the current level + highlights in the verification tree (D24)
      tbFocus = focus;
      revealTbNode(select ? [select] : []);
      propsView.post({ v: 1, type: "tb/navigate", focus, select: select ?? null });
    },
    onSelection: (ids, viewId, mode) => {
      if (viewId?.startsWith("tb:")) {
        revealTbNode(ids); // the verification (TB) view -> the verification tree
        trace.select(ids, true); // docs/08 R20: the generated code follows the selection
        // docs/08 R4 — diagram -> text: the selected box reveals its YAML entry in
        // the text editors that already show the file (never opens one)
        const cfgUri = config.configUri;
        if (cfgUri && ids.length === 1) {
          void vscode.workspace
            .openTextDocument(cfgUri)
            .then((d) => yamlLink.revealElement(cfgUri, d.getText(), ids[0]));
        }
      } else {
        revealInstance(ids, viewId, mode); // the RTL views -> the design hierarchy
        trace.select([], false);
      }
      // ... and to the sidebar inspector, so both surfaces agree on what is selected.
      // The VIEW goes with it: the sidebar's RTL half (Set as DUT, Agent from
      // selection, the Net section) is meaningless without knowing which view and
      // which mode the ids belong to.
      if (viewId) {
        propsView.post({ v: 1, type: "view/show", viewId, mode });
      }
      propsView.post({ v: 1, type: "select/reveal", ids });
    },
    onAction: onWebviewAction,
  };

  // ---- editor->diagram cross-probing (docs/05): the model's loc->target
  // index, on normalized ABSOLUTE paths (lower + slash — on Windows the paths
  // differ by case, the same pitfall as isComposedChild)
  const normPath = (p: string): string => p.toLowerCase().replace(/\\/g, "/");
  let locIndex = new Map<string, LocEntry[]>();
  const rebuildLocIndex = (m: ProjectModel): void => {
    const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "";
    locIndex = new Map();
    for (const [file, entries] of buildLocIndex(m)) {
      const key = normPath(resolveLocPath(root, file));
      const list = locIndex.get(key);
      if (list) {
        list.push(...entries);
        list.sort((a, b) => a.line - b.line);
      } else {
        locIndex.set(key, entries);
      }
    }
  };
  /** the targets under the cursor of an SV source editor (empty = none) */
  const targetsAt = (
    doc: vscode.TextDocument,
    line0: number
  ): XprobeTarget[] => {
    const entries = locIndex.get(normPath(doc.uri.fsPath));
    return resolveLoc(entries, line0 + 1); // the model counts lines from 1
  };

  // the reason last shown, so that every save does not show it again; a design that
  // was read in between makes the next one news
  let failure = "";
  backend.onModel((m) => {
    model = m;
    failure = "";
    rebuildLocIndex(m);
    tree.setModel(m);
    config.setModel(m);
    layout.setModel(m); // graceful invalidation of the sidecar (docs/04)
    DiagramPanel.current?.postModel(m);
    // ...and to the SIDEBAR inspector, which resolves the selected pins and the current
    // instance out of the model. Its only other source is the `ready`/visibility replay,
    // and the view mounts on activation — BEFORE the first compile finishes — so without
    // this push its model stays undefined for the whole session and every pin-driven
    // action ("Agent from selection", "Ignore selection") is permanently disabled.
    propsView.post({ v: 1, type: "model/full", model: m });
  });
  // docs/08 R21 — annotations written by ANOTHER surface (a per-file editor)
  // refresh the panel's mirror; the sidebar keeps a copy too
  layout.onAnnotations(({ origin, renamed, taken }) => {
    if (origin !== PANEL_ORIGIN) {
      DiagramPanel.current?.postLayout(layout.sidecar, renamed, taken && taken.by !== PANEL_ORIGIN ? taken.ids : undefined);
    }
    propsView.post({ v: 1, type: "layout/full", sidecar: layout.sidecar });
  });
  layout.onExternalChange((sidecar) => {
    DiagramPanel.current?.postLayout(sidecar);
    // same reasoning: the sidebar reads fold state and per-net render overrides from it
    propsView.post({ v: 1, type: "layout/full", sidecar });
  });
  // the generate status chip is updated after each run (docs/05); a generate also
  // (re)creates files, so refresh the "not generated" decoration (docs/07 line 1)
  context.subscriptions.push(
    generator.onStatus(() => {
      pushStatus();
      propsView.post({ v: 1, type: "status/decorations", ...statusSnapshot() });
      void genState.refresh(config.configUri, readableConfig(config.current));
      void resolve.refresh(config.configUri);
      // the generator that just ran may not be the one the rules were told about
      void resolve.probeGenerator();
    })
  );
  backend.onStale(({ errors, reason }) => {
    DiagramPanel.current?.postStale(errors, reason);
    if (reason) {
      // no error has a place in a source: Problems is empty, and the reason is here
      if (reason !== failure) {
        void vscode.window.showWarningMessage(
          vscode.l10n.t("QuickUVM Architect: the design could not be read — {0}", reason)
        );
      }
    } else if (!model) {
      // without a previous model, the failure would otherwise be invisible (the tree stays
      // on the welcome screen, the errors only in Problems)
      void vscode.window.showWarningMessage(
        errors === 1
          ? vscode.l10n.t(
              "QuickUVM Architect: compilation failed (1 error) - see the Problems panel."
            )
          : vscode.l10n.t(
              "QuickUVM Architect: compilation failed ({0} errors) - see the Problems panel.",
              errors
            )
      );
    }
    failure = reason;
  });
  config.onOverlay((overlay) => {
    // Menu gating: actions that need a QuickUVM config must not be OFFERED before one
    // exists. "Open Verification View" used to sit in the hierarchy's context menu from
    // the first second, and its only possible outcome was an information message saying
    // to use "Set as DUT" — an entry whose sole behaviour is to refuse is noise, not
    // discoverability. The command itself keeps its guard (the palette can still reach
    // it, and discovery is async).
    void vscode.commands.executeCommand(
      "setContext",
      "quickuvm.hasConfig",
      Boolean(config.configUri)
    );
    // Point the resolve cache at the (possibly NEW) active config BEFORE anything
    // below reads `resolve.current`: `refresh` moves `active` synchronously, only
    // the subprocess comes later. Posting first paired config B with config A's
    // ghosts after a rediscovery (the configFile setting, a file created/deleted) —
    // and when B's answer was already cached identically (opened earlier in the
    // per-file editor) `set()` dedups, no event fires, and the mismatch stuck until
    // the next edit. Found at the merge review of the ghost branch.
    void resolve.refresh(config.configUri);
    DiagramPanel.current?.postOverlay(overlay);
    DiagramPanel.current?.postConfig(); // the verification (TB) view (docs/05)
    // the sidebar inspector renders from the same messages
    if (overlay) {
      propsView.post({ v: 1, type: "overlay/config", ...overlay });
    }
    // docs/08 R3 — the findings changed with the overlay: the tree rows and the
    // Properties panel follow (the panel gets them through postStatus below)
    findDeco.refresh();
    propsView.post({ v: 1, type: "status/decorations", ...statusSnapshot() });
    if (config.configUri) {
      propsView.post({ v: 1, type: "config/full", ...configFull() });
    }
    pushStatus(); // the status decorations (docs/05)
    // the verification hierarchy: the tree derived from the current configuration
    vtree.setConfig(
      config.configUri ? readableConfig(config.current) : null,
      config.configUri ? vscode.workspace.asRelativePath(config.configUri) : null,
      config.childConfigs
    );
    signals.setConfig(config.configUri ? config.current : null, config.childConfigs); // docs/08 R24
    // recompute the "not generated" decoration from the (possibly changed) config;
    // the results follow it (docs/08 R25): `genState` knows the output dir, the
    // configuration the element names — and an edit makes the results stale
    void genState
      .refresh(config.configUri, readableConfig(config.current))
      .then(() => followResults())
      .catch((e) => log.appendLine(`[results] ${String(e)}`));
  });
  // initial manifest load: onOverlay only fires on a CHANGE, so a config already
  // discovered at activation would otherwise leave the gen-state (badges + the
  // per-item generate) empty until the first edit.
  void genState
    .refresh(config.configUri, config.current)
    .then(() => followResults()) // docs/08 R25: results already on disk at activation
    .catch((e) => log.appendLine(`[results] ${String(e)}`));
  void resolve.refresh(config.configUri);

  // "config unsaved" indicator. Gestures leave the document dirty by design, and
  // everything that reads the config off DISK (generate, the manifest, the U/M
  // badges) cannot see those edits until it is saved. VS Code gives an extension no
  // way to warn at the window's close button — there is no onWillQuit API — so the
  // warning lives where the state does, for as long as it lasts.
  const dirtyStatus = new DirtyConfigStatus(() => config.configUri);
  context.subscriptions.push(
    dirtyStatus,
    vscode.commands.registerCommand("quickuvm.saveConfig", async () => {
      const uri = config.configUri;
      if (!uri) {
        return;
      }
      const doc = await vscode.workspace.openTextDocument(uri);
      await doc.save();
      dirtyStatus.refresh();
    })
  );

  // cursor tracking (docs/05): debounced, non-invasive — only the .xprobe
  // halo of the current view; a file unknown to the model = turn off
  let probeTimer: ReturnType<typeof setTimeout> | undefined;
  context.subscriptions.push(
    vscode.window.onDidChangeTextEditorSelection((e) => {
      const doc = e.textEditor.document;
      if (doc.uri.scheme !== "file") {
        return;
      }
      // docs/08 R4 — the caret in a QuickUVM YAML lights the matching box in the
      // verification view (the panel AND the per-file editors): the same
      // non-invasive halo as the SV cross-probing — no navigation, no selection
      if (/\.quickuvm\.yaml$/i.test(doc.uri.fsPath)) {
        clearTimeout(probeTimer);
        probeTimer = setTimeout(() => {
          const pos = e.selections[0]?.active ?? new vscode.Position(0, 0);
          const el = elementAtOffset(doc.getText(), doc.offsetAt(pos));
          const targets: XprobeTarget[] = el
            ? [{ kind: "tb", id: el.id, focus: el.focus }]
            : [];
          DiagramPanel.current?.postProbe(targets);
          postToConfigEditors(doc.uri, { v: 1, type: "probe/highlight", targets });
        }, 150);
        return;
      }
      if (!DiagramPanel.current) {
        return;
      }
      clearTimeout(probeTimer);
      probeTimer = setTimeout(() => {
        DiagramPanel.current?.postProbe(
          targetsAt(doc, e.selections[0]?.active.line ?? 0)
        );
      }, 150);
    })
  );

  /** the view that CONTAINS an instance: the longest view key that is a proper
   *  prefix of it; null for tops (without a parent) */
  const containingView = (path: string): string | null => {
    let best: string | null = null;
    for (const v of Object.keys(model?.views ?? {})) {
      if (path.startsWith(v + ".") && (!best || v.length > best.length)) {
        best = v;
      }
    }
    return best;
  };
  /** the preferred instance of a module: that of the current view if it
   *  matches, otherwise the first in the model */
  const instanceOf = (module: string): string | null => {
    const cur = DiagramPanel.current?.currentView;
    const curInst = model?.instances.find((i) => i.path === cur);
    if (curInst?.module === module) {
      return curInst.path;
    }
    return model?.instances.find((i) => i.module === module)?.path ?? null;
  };

  // ------------------------------------------------------------ commands

  context.subscriptions.push(
    vscode.commands.registerCommand("quickuvm.reloadModel", () => {
      backend.schedule(0);
    }),

    vscode.commands.registerCommand("quickuvm.setTop", async () => {
      const cfg = vscode.workspace.getConfiguration("quickuvm");
      const top = await askInput({
        title: vscode.l10n.t("QuickUVM Architect: top module"),
        prompt: vscode.l10n.t(
          "Name of the top module for elaboration (e.g. demo_top)"
        ),
        value: cfg.get<string>("top", ""),
        placeHolder: "demo_top",
      });
      if (top !== undefined) {
        await cfg.update("top", top.trim(), vscode.ConfigurationTarget.Workspace);
        backend.schedule(0);
      }
    }),

    vscode.commands.registerCommand(
      "quickuvm.openSymbolView",
      async (arg?: string | InstanceNode) => {
        hRows.ran();
        let path = typeof arg === "string" ? arg : arg?.inst?.path ?? undefined;
        if (!path) {
          path = await pickInstance();
        }
        if (path) {
          // explicit "symbol": without a toggle, the mode is no longer inherited from
          // the webview state (the "top module" root -> the top's symbol)
          DiagramPanel.show(context, panelDeps, path, "symbol");
        }
      }
    ),

    vscode.commands.registerCommand(
      "quickuvm.openSchematicView",
      async (arg?: string | InstanceNode) => {
        hRows.ran();
        let path = typeof arg === "string" ? arg : arg?.inst?.path ?? undefined;
        if (!path) {
          // every instance is offered, not only those with a `views` entry: a leaf
          // now has an inside view too (its boundary), so filtering them out would
          // make the palette disagree with the tree, which opens any instance
          path = await pickInstance();
        }
        if (path) {
          DiagramPanel.show(context, panelDeps, path, "schematic");
        }
      }
    ),

    vscode.commands.registerCommand(
      "quickuvm.openSource",
      async (arg?: InstanceNode) => {
        const loc = arg?.inst?.loc;
        if (loc) {
          await openLoc(loc);
        }
      }
    ),

    // the navigational reciprocal of cross-probing (docs/05): from the SV source,
    // opens the diagram at the element under the cursor — instance -> the schematic
    // of the view that contains it + selection; port/module -> the view of the module's
    // instance (preferring the current view)
    vscode.commands.registerCommand("quickuvm.revealInDiagram", () => {
      const ed = vscode.window.activeTextEditor;
      if (!ed || !model) {
        return;
      }
      const targets = targetsAt(ed.document, ed.selection.active.line);
      if (!targets.length) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t(
            "QuickUVM Architect: no design element found at the cursor."
          )
        );
        return;
      }
      const t = targets[0];
      if (t.kind === "instance") {
        const view = containingView(t.path);
        if (view) {
          // all targets (the generated instances share the line) fall in the same
          // view: we select all the relative paths
          const rels = targets
            .filter((x): x is Extract<XprobeTarget, { kind: "instance" }> =>
              x.kind === "instance" && x.path.startsWith(view + "."))
            .map((x) => x.path.slice(view.length + 1));
          DiagramPanel.show(context, panelDeps, view, "schematic", rels);
        } else {
          // top (without a parent view): its schematic if it exists — a module
          // header reveals the interior, consistent with the other modules
          // (adversarial review; the symbol stays for leaves)
          const mode: ViewMode = model.views[t.path] ? "schematic" : "symbol";
          DiagramPanel.show(context, panelDeps, t.path, mode);
        }
        return;
      }
      if (t.kind === "tb") {
        return; // the YAML caret target (docs/08 R4) never reaches this command
      }
      const inst = instanceOf(t.module);
      if (!inst) {
        return; // module without an elaborated instance: nothing to show
      }
      const mode: ViewMode = model.views[inst] ? "schematic" : "symbol";
      const select = t.kind === "port" ? [`<port>.${t.port}`] : undefined;
      DiagramPanel.show(context, panelDeps, inst, mode, select);
    }),

    // ---- phase 2: the QuickUVM configuration

    vscode.commands.registerCommand(
      "quickuvm.setDut",
      (arg?: InstanceNode) => {
        const viewId = arg?.inst?.path ?? DiagramPanel.current?.currentView;
        void actions.setDut(viewId);
      }
    ),

    // docs/08 R24 — a bench from a template, for the module of the tree row, of
    // the design view on screen, or of the top
    vscode.commands.registerCommand("quickuvm.newTestbench", (arg?: InstanceNode) => {
      const shown = DiagramPanel.current?.currentView;
      const isInstance = (p: string | undefined): p is string =>
        Boolean(p && model?.instances.some((i) => i.path === p)); // the module-level `model`
      void actions.newTestbench(
        arg?.inst?.path ?? (isInstance(shown) ? shown : model?.tops[0])
      );
    }),
    vscode.commands.registerCommand("quickuvm.addClockDomain", () => actions.editClock("add", {})),
    vscode.commands.registerCommand("quickuvm.addResetDomain", () => actions.editReset("add", {})),

    vscode.commands.registerCommand("quickuvm.createAgentFromSelection", () => {
      const p = DiagramPanel.current;
      void actions.createAgentFromPins(p?.currentView, p?.selection ?? []);
    }),

    vscode.commands.registerCommand("quickuvm.createSubenv", () => {
      const p = DiagramPanel.current;
      void actions.createSubenv(p?.currentView, p?.selection ?? []);
    }),

    vscode.commands.registerCommand("quickuvm.ignoreSelection", () => {
      const panel = DiagramPanel.current;
      void actions.ignoreSelection(panel?.currentView, panel?.selection ?? []);
    }),

    vscode.commands.registerCommand("quickuvm.generate", () => generator.generate()),

    // docs/07 line 2 — regenerate just one element's files (+ the aggregate set),
    // from the verification-hierarchy context menu. `node` is the VNode the tree
    // yielded; its element id is the node id minus the `v:` prefix.
    // Regenerate = the same scoped generation, a distinct command purely so the row
    // can show a different icon/title (⟳ "Regenerate") once the element exists.
    vscode.commands.registerCommand(
      "quickuvm.regenerateItem",
      (node?: { id?: string; label?: string }) =>
        vscode.commands.executeCommand("quickuvm.generateItem", node)
    ),

    vscode.commands.registerCommand(
      "quickuvm.generateItem",
      async (node?: { id?: string; label?: string }) => {
        if (!node?.id) {
          return;
        }
        await generator.generateItem(node.id.replace(/^v:/, ""), node.label ?? "item");
      }
    ),

    // The configuration of an agent, of the Env or of a test, at the marked section
    // where the user writes it: the way of a setting from a test to the driver goes
    // through three files, and their names were for the user to know.
    vscode.commands.registerCommand(
      "quickuvm.openConfiguration",
      async (node?: { id?: string; label?: string }) => {
        const nodeId = node?.id;
        if (!nodeId) {
          return;
        }
        const find = () => genState.configurationFile(nodeId);
        let at = find();
        if (!at) {
          await genState.refresh(config.configUri, readableConfig(config.current), true);
          at = find();
        }
        if (!at?.exists) {
          const go = await vscode.window.showInformationMessage(
            vscode.l10n.t(
              "QuickUVM Architect: the configuration of {0} is in the generated testbench, and is not there yet. Generate the testbench now?",
              node.label ?? "item"
            ),
            { modal: true },
            vscode.l10n.t("Generate")
          );
          if (!go || !(await generator.generate())) {
            return;
          }
          await genState.refresh(config.configUri, readableConfig(config.current));
          at = find();
        }
        if (!at) {
          void vscode.window.showWarningMessage(
            vscode.l10n.t(
              "QuickUVM Architect: quick-uvm lists no files of its own for {0} — run Generate Testbench.",
              node.label ?? "item"
            )
          );
          return;
        }
        const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(at.path));
        const start = sectionStart(doc.getText(), at.section);
        // in an empty section after the first marker: Enter opens the line to write
        const pos = !start
          ? new vscode.Position(0, 0)
          : start.empty
            ? doc.lineAt(start.line - 1).range.end
            : new vscode.Position(start.line, 0);
        // the next file goes where the last one is: "beside" is counted from the
        // ACTIVE editor, which is then a generated file, and each made a new column
        const dir = path.dirname(at.path);
        const shown = vscode.window.visibleTextEditors.find(
          (e) => path.dirname(e.document.uri.fsPath) === dir
        );
        const editor = await vscode.window.showTextDocument(doc, {
          viewColumn: shown?.viewColumn ?? vscode.ViewColumn.Beside,
          selection: new vscode.Range(pos, pos),
        });
        // a narrow editor scrolls to the caret: show the beginning of the lines
        const home = new vscode.Position(pos.line, 0);
        editor.revealRange(new vscode.Range(home, home), vscode.TextEditorRevealType.InCenterIfOutsideViewport);
        if (start?.empty) {
          vscode.window.setStatusBarMessage(
            at.section === "config_additional"
              ? vscode.l10n.t("QuickUVM: press Enter and change what this test needs between the two marker lines; the settings are in env_cfg.")
              : vscode.l10n.t("QuickUVM: press Enter and declare a setting of your own between the two marker lines, with its default."),
            15000
          );
        }
      }
    ),

    // docs/07 line 2 (2.3) — open an element's generated code; if it hasn't been
    // generated yet (line 1's `missing`), offer to generate it first, then open.
    vscode.commands.registerCommand(
      "quickuvm.openGeneratedCode",
      async (node?: { id?: string; label?: string; beside?: boolean }) => {
        if (!node?.id) {
          return;
        }
        const nodeId = node.id.replace(/^v:/, "");
        const label = node.label ?? "item";
        // load the manifest on demand if it is not cached yet (as generateItem)
        if (!genState.primaryFilePath(nodeId)) {
          await genState.refresh(config.configUri, readableConfig(config.current), true);
          void resolve.refresh(config.configUri);
        }
        let primary = genState.primaryFilePath(nodeId);
        if (!primary) {
          void vscode.window.showWarningMessage(
            vscode.l10n.t(
              "QuickUVM Architect: no generated file for {0} yet — run Generate Testbench.",
              label
            )
          );
          return;
        }
        if (genState.missing.has(nodeId)) {
          const go = await vscode.window.showInformationMessage(
            vscode.l10n.t(
              "QuickUVM Architect: {0} has not been generated yet. Generate it now?",
              label
            ),
            { modal: true },
            vscode.l10n.t("Generate")
          );
          if (!go || !(await generator.generateItem(nodeId, label))) {
            return;
          }
          primary = genState.primaryFilePath(nodeId) ?? primary; // of the saved file now
        }
        try {
          await vscode.window.showTextDocument(
            vscode.Uri.file(primary),
            // docs/08 R15 — from the card: beside the diagram, focus kept on it
            node.beside ? { viewColumn: vscode.ViewColumn.Beside, preserveFocus: true } : undefined
          );
        } catch {
          void vscode.window.showWarningMessage(
            vscode.l10n.t(
              "QuickUVM Architect: could not open the generated file for {0} — run Generate Testbench.",
              label
            )
          );
        }
      }
    ),

    vscode.commands.registerCommand("quickuvm.openConfigBeside", async (id?: string) => {
      // docs/08 R4 — the "YAML" header button: the configuration as TEXT beside
      // the diagram, focus kept on the diagram; without a config, say why. With an
      // element id (the R15 card) its entry is revealed and flashed as well.
      const uri = config.configUri;
      if (uri) {
        await yamlLink.openBeside(uri);
        if (typeof id === "string" && id) {
          const text = (await vscode.workspace.openTextDocument(uri)).getText();
          yamlLink.revealElement(uri, text, id);
        }
      } else {
        await vscode.commands.executeCommand("quickuvm.openConfig");
      }
    }),
    // docs/08 R8 — the way OUT of the diagram editor and back. `*.quickuvm.yaml`
    // opens as a diagram by default, so a file the diagram cannot draw (a syntax
    // error, a key the view does not know yet) needs a one-step route to its
    // text: the same tab reopened with the built-in text editor (KIE's
    // `setContentError` fallback). From the editor title the resource comes as
    // the argument; from the palette it is the active diagram tab's document;
    // otherwise the active configuration opens as text beside.
    vscode.commands.registerCommand(
      "quickuvm.openConfigAsText",
      async (arg?: unknown) => {
        const tab = vscode.window.tabGroups.activeTabGroup.activeTab;
        const custom =
          tab?.input instanceof vscode.TabInputCustom &&
          tab.input.viewType === QuvmConfigEditor.viewType
            ? tab.input.uri
            : undefined;
        const uri = arg instanceof vscode.Uri ? arg : custom;
        if (uri) {
          await reopenConfigAs(uri, "text"); // replaces the diagram tab
          return;
        }
        await vscode.commands.executeCommand("quickuvm.openConfigBeside");
      }
    ),
    vscode.commands.registerCommand(
      "quickuvm.openConfigAsDiagram",
      async (arg?: unknown) => {
        const uri =
          arg instanceof vscode.Uri
            ? arg
            : vscode.window.activeTextEditor?.document.uri;
        if (uri && /\.quickuvm\.yaml$/i.test(uri.path)) {
          await reopenConfigAs(uri, "diagram"); // replaces the text tab
        } else {
          void vscode.window.showInformationMessage(
            vscode.l10n.t(
              "QuickUVM Architect: open a *.quickuvm.yaml file first."
            )
          );
        }
      }
    ),
    vscode.commands.registerCommand("quickuvm.openConfig", async () => {
      const uri = config.configUri;
      if (uri) {
        await vscode.window.showTextDocument(
          await vscode.workspace.openTextDocument(uri)
        );
      } else {
        void vscode.window.showInformationMessage(
          vscode.l10n.t(
            'QuickUVM Architect: no configuration exists yet — use "Set as DUT".'
          )
        );
      }
    }),

    vscode.commands.registerCommand(
      "quickuvm.fixPortWidth",
      (agent: string, port: string, width: number) => {
        void actions.fixPortWidth(agent, port, width);
      }
    ),
    // the YAML quick-fix of the `reset-undriven` finding: the same gesture as the
    // diagram's badge fix and the inspector's "Driven by" row. Internal (invoked
    // by the CodeAction only, like fixPortWidth) — not contributed to the palette.
    vscode.commands.registerCommand(
      "quickuvm.fixResetUndriven",
      (port: string, repair?: string) => {
        void (repair === "clear"
          ? actions.editReset("clear", {})
          : actions.editReset("set", { name: port, field: "external", value: "true" }));
      }
    ),

    // the YAML quick-fix of the `clock-no-port` finding: the "DUT port" row's gesture
    vscode.commands.registerCommand("quickuvm.fixClockPort", (port: string) => {
      void actions.editClock("port", { value: port });
    }),

    // the YAML quick-fix of the `agent-name-shared` finding
    vscode.commands.registerCommand("quickuvm.giveAgentOwnNames", (agent: string) => {
      void actions.giveAgentOwnNames(agent);
    }),

    // the YAML quick-fix of the `agent-block-refused` finding: the "Runs on" row's gesture
    vscode.commands.registerCommand("quickuvm.fixAgentBlock", (agent: string, block: string) =>
      actions.editAgent(agent, "block", block)
    ),

    // docs/08 R20 — the code view follows the selection (HDL Coder's Code view):
    // a setting, so it is a choice, not a surprise; the palette row toggles it.
    // The settings listener re-posts ui/config to the panel (the row's label).
    vscode.commands.registerCommand("quickuvm.toggleCodeFollow", async () => {
      const on = !codeFollowSetting();
      await vscode.workspace
        .getConfiguration("quickuvm")
        .update("codeFollowsSelection", on, vscode.ConfigurationTarget.Global);
      if (on) {
        trace.followNow();
      }
      vscode.window.setStatusBarMessage(
        on
          ? vscode.l10n.t("QuickUVM Architect: the code view follows the selection")
          : vscode.l10n.t("QuickUVM Architect: the code view no longer follows the selection"),
        3000
      );
    }),
    vscode.commands.registerCommand("quickuvm.traceabilityReport", () => trace.report()),

    // ---- docs/08 R25: the simulation results on the diagram
    vscode.commands.registerCommand("quickuvm.refreshResults", async () => {
      await results.refresh(true);
      if (results.current) {
        return;
      }
      const dir = results.resultsDir();
      void vscode.window.showInformationMessage(
        results.foreign
          ? vscode.l10n.t(
              "QuickUVM Architect: the simulation results under {0} are of DUT \"{1}\", not of the active configuration — not shown.",
              dir ? vscode.workspace.asRelativePath(dir) : "?",
              results.foreign
            )
          : dir
            ? vscode.l10n.t(
                "QuickUVM Architect: no simulation results under {0} — run the regression there (`make regress` in the generated bench); the extension only reads them.",
                vscode.workspace.asRelativePath(dir)
              )
            : vscode.l10n.t("QuickUVM Architect: no active configuration — nothing to read results for.")
      );
    }),
    vscode.commands.registerCommand("quickuvm.showResults", async () => {
      if (!results.current) {
        await results.refresh(true);
      }
      const name = config.configUri ? path.basename(config.configUri.fsPath) : "configuration";
      // the report shows `current` (hidden or not): its age is computed for
      // THAT, here and now — not taken from the last message sent
      if (!(await results.report(name, await ageOf(results.current)))) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t("QuickUVM Architect: there are no simulation results to report.")
        );
      }
    }),
    vscode.commands.registerCommand("quickuvm.hideResults", () => results.hide()),

    vscode.commands.registerCommand(
      "quickuvm.revealTbComponent",
      (focus?: string, selectId?: string | null) => {
        vRows.ran();
        // click on a node in the verification hierarchy: opens the TB view at
        // its level (focus) and selects the block (selectId) — D24
        const viewId = tbViewId();
        if (!viewId) {
          return;
        }
        tbFocus = typeof focus === "string" ? focus : "";
        DiagramPanel.show(context, panelDeps, viewId, "tb");
        DiagramPanel.current?.navigateTb(tbFocus, selectId ?? null);
        // the sidebar inspector follows the TREE directly, so selecting the root
        // node reaches bench scope even with no diagram open (docs/07 UX slice 2)
        propsView.post({
          v: 1,
          type: "tb/navigate",
          focus: tbFocus,
          select: selectId ?? null,
        });
        propsView.post({
          v: 1,
          type: "select/reveal",
          ids: selectId ? [selectId] : [],
        });
      }
    ),

    vscode.commands.registerCommand("quickuvm.openVerificationView", async () => {
      await config.refresh(); // the first invocation may precede discovery
      const uri = config.configUri;
      if (!uri) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t(
            'QuickUVM Architect: no configuration exists yet — use "Set as DUT".'
          )
        );
        return;
      }
      DiagramPanel.show(
        context,
        panelDeps,
        `tb:${vscode.workspace.asRelativePath(uri)}`,
        "tb"
      );
    }),

    vscode.commands.registerCommand("quickuvm.exportSvg", () => {
      // exports the ACTIVE diagram tab (RTL/TB panel or the per-file
      // editor); if another tab is active (Welcome, source file), it does
      // nothing and points to the ⤓ button in the diagram header
      if (!runActiveExport()) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t(
            "QuickUVM Architect: focus a diagram tab first (the ⤓ button in the diagram header does the same)."
          )
        );
      }
    }),

    vscode.commands.registerCommand("quickuvm.chooseConfig", async () => {
      const found = await config.listAllConfigs();
      if (found.length === 0) {
        void vscode.window.showInformationMessage(
          vscode.l10n.t(
            'QuickUVM Architect: no configuration exists yet — use "Set as DUT".'
          )
        );
        return;
      }
      const active = config.configUri?.fsPath;
      const first = vscode.workspace.workspaceFolders?.[0]?.name ?? "";
      const items = found.map(({ uri: u, inFirst }) => ({
        label: path.basename(u.fsPath),
        description:
          vscode.workspace.asRelativePath(u) +
          (u.fsPath === active ? ` — ${vscode.l10n.t("active")}` : ""),
        ...(inFirst
          ? {}
          : {
              detail: vscode.l10n.t(
                "In another folder: the design and the output folder are still those of {0}, the first one",
                first
              ),
            }),
        uri: u,
      }));
      const pick = await askPick(items, {
        title: vscode.l10n.t("QuickUVM Architect: active configuration"),
        placeHolder: vscode.l10n.t(
          "The choice is pinned in the quickuvm.configFile setting"
        ),
      });
      if (pick) {
        await vscode.workspace
          .getConfiguration("quickuvm")
          .update(
            "configFile",
            // relative to the FIRST folder, which is where it is read from.
            // `asRelativePath` counts from the innermost one that holds the file
            path.relative(
              vscode.workspace.workspaceFolders?.[0]?.uri.fsPath ?? "",
              pick.uri.fsPath
            ).replace(/\\/g, "/"),
            vscode.ConfigurationTarget.Workspace
          );
      }
    }),

    vscode.commands.registerCommand("quickuvm.cleanOrphans", () => {
      const n = layout.cleanOrphans();
      void vscode.window.showInformationMessage(
        n === 0
          ? vscode.l10n.t("QuickUVM Architect: no orphaned layout overrides.")
          : n === 1
            ? vscode.l10n.t(
                "QuickUVM Architect: 1 orphaned layout override removed."
              )
            : vscode.l10n.t(
                "QuickUVM Architect: {0} orphaned layout overrides removed.",
                n
              )
      );
    })
  );

  // ------------------------------------------------------- events

  context.subscriptions.push(
    vscode.workspace.onDidSaveTextDocument((doc) => {
      if (/\.(sv|svh)$/i.test(doc.fileName)) {
        backend.schedule();
      } else if (doc.fileName.endsWith(".quickuvm.yaml")) {
        // what a generation would change is asked at once, with the list at hand: the
        // refresh waits for the typing to stop
        void genState.recompute();
      }
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (
        e.affectsConfiguration("quickuvm.lassoMode") ||
        e.affectsConfiguration("quickuvm.schematicDecorations") ||
        e.affectsConfiguration("quickuvm.codeFollowsSelection") ||
        e.affectsConfiguration("quickuvm.lodZoomThreshold")
      ) {
        // purely UI settings: they are resent to the webview, without re-elaboration
        DiagramPanel.current?.postUiConfig();
        return;
      }
      if (
        e.affectsConfiguration("quickuvm.quickUvm") ||
        e.affectsConfiguration("quickuvm.python")
      ) {
        // another generator: the rules follow ITS version, and what the last one
        // said of the files is asked again
        resolve.forget();
        void resolve.probeGenerator().then(() => config.refresh());
      }
      if (e.affectsConfiguration("quickuvm.outputDir")) {
        // not through the parser below: without a top module, or while the design
        // does not compile, the badges stayed those of the old folder
        void config.refresh();
      }
      if (
        e.affectsConfiguration("quickuvm") &&
        !e.affectsConfiguration("quickuvm.configFile")
      ) {
        backend.schedule(0);
      }
    }),
    vscode.window.onDidChangeActiveColorTheme(() => {
      DiagramPanel.current?.postTheme();
    })
  );

  // the first load: only if the top is already set (otherwise viewsWelcome
  // guides the user toward "Load the model", which requires the top)
  const top = vscode.workspace.getConfiguration("quickuvm").get<string>("top", "");
  if (vscode.workspace.workspaceFolders?.length && top.trim()) {
    backend.schedule(0);
  }
}

async function pickInstance(
  filter?: (i: { path: string }) => boolean
): Promise<string | undefined> {
  if (!model) {
    void vscode.window.showInformationMessage(
      vscode.l10n.t("QuickUVM Architect: the model is not loaded yet.")
    );
    return undefined;
  }
  const items = model.instances.filter(filter ?? (() => true)).map((i) => {
    const params = Object.entries(i.params)
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
    return {
      label: i.path,
      description: i.module + (params ? ` #(${params})` : ""),
    };
  });
  const pick = await askPick(items, {
    title: vscode.l10n.t("QuickUVM Architect: symbol view"),
    placeHolder: vscode.l10n.t("Choose an instance"),
  });
  return pick?.label;
}

export function deactivate(): void {
  // cleanup is done by context.subscriptions
}
