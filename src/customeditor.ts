// The per-FILE graphical editor for `*.quickuvm.yaml` (slice 4, D22): the TB
// verification diagram becomes the DEFAULT editor of the file, via
// `CustomTextEditorProvider`. The YAML remains the source of truth (invariant 2):
// each gesture produces a `WorkspaceEdit` on the DOCUMENT (native undo/diff/text
// editing), and any text change re-renders the diagram from the YAML.
//
// The TB diagram is config-driven (it does not need the RTL model — `renderTb` does
// not touch it), so it is rendered from the document text. The TB editing gestures
// (add/delete/edit) go through the SAME methods in `actions.ts`, but with the target =
// the document (`DocumentEditTarget`), not the active config — see `TbEditTarget`.

import * as vscode from "vscode";
import type { Actions } from "./actions";
import type { ResolveService } from "./resolve-service";
import { applyTextChange, inTurn, type TbEditTarget } from "./config";
import type { YamlLink } from "./yamllink";
import {
  clearActiveExporter,
  diagramHtml,
  lassoSetting,
  lodThresholdSetting,
  saveExportedSvg,
  setActiveExporter,
} from "./panel";
import type { ActionKind, HostMessage, ProposalApply, WebviewMessage } from "./protocol";
import { ghostProposals } from "./proposals";
import type { QuvmConfig } from "./quickuvm";
import { elementRange, entryText } from "./yamlmap";
import { parseQuvm, quvmParseError, withBlocks } from "./yamlops";
import type { LayoutStore } from "./sidecar";

/** `TbEditTarget` bound to a TextDocument: the config is its current text,
 *  and `apply` writes a WorkspaceEdit on it (like `ConfigService.apply`, but on
 *  the open document, not the active config). */
class DocumentEditTarget implements TbEditTarget {
  constructor(
    private readonly doc: vscode.TextDocument,
    /** the configurations of the other files, where the host read them for this one */
    private readonly blocks: () => Record<string, QuvmConfig> | undefined
  ) {}

  get current(): QuvmConfig {
    return parseQuvm(this.doc.getText());
  }

  get configUri(): vscode.Uri {
    return this.doc.uri;
  }

  async readText(): Promise<string> {
    return this.doc.getText();
  }

  apply(mutate: (text: string) => string): Promise<boolean> {
    return inTurn(() => this.applyNow(mutate));
  }

  private async applyNow(mutate: (text: string) => string): Promise<boolean> {
    const oldText = this.doc.getText();
    let newText: string;
    try {
      newText = withBlocks(this.blocks(), () => mutate(oldText));
    } catch (e) {
      void vscode.window.showErrorMessage(
        vscode.l10n.t(
          "QuickUVM Architect: {0}",
          String(e instanceof Error ? e.message : e)
        )
      );
      return false;
    }
    // docs/08 R4 — the same MINIMAL edit as ConfigService.apply, through one
    // helper (autosave included), so the two editing surfaces cannot disagree
    // about what a gesture writes or whether it leaves the file dirty
    return applyTextChange(this.doc, oldText, newText);
  }
}

/**
 * docs/08 R8 — a `*.quickuvm.yaml` tab REOPENED as text, or as the diagram.
 *
 * `vscode.openWith` alone does not replace anything: the text editor and the
 * custom editor are different inputs for the same resource, so it ADDS a tab
 * and leaves the other one behind it — the two then toggle, and "Open as
 * text" reads as "nothing happened" when the text tab already existed (found
 * at the review, in the VS Code sources). So: open the wanted editor in the
 * group that shows the other kind, then close that other tab. The document is
 * shared by both editors, so closing one of them loses nothing and asks
 * nothing. `line` (1-based) puts the caret there in the text editor.
 */
export async function reopenConfigAs(
  uri: vscode.Uri,
  as: "text" | "diagram",
  line?: number | null
): Promise<void> {
  const key = uri.toString();
  const isOther = (t: vscode.Tab): boolean =>
    as === "text"
      ? t.input instanceof vscode.TabInputCustom &&
        t.input.viewType === QuvmConfigEditor.viewType &&
        t.input.uri.toString() === key
      : t.input instanceof vscode.TabInputText && t.input.uri.toString() === key;
  const groups = vscode.window.tabGroups;
  const group =
    [groups.activeTabGroup, ...groups.all].find((g) => g.tabs.some(isOther)) ??
    groups.activeTabGroup;
  const stale = group.tabs.filter(isOther);
  await vscode.commands.executeCommand(
    "vscode.openWith",
    uri,
    as === "text" ? "default" : QuvmConfigEditor.viewType,
    group.viewColumn
  );
  if (stale.length) {
    await groups.close(stale, true);
  }
  if (as === "text" && line) {
    const doc = await vscode.workspace.openTextDocument(uri);
    const at = new vscode.Position(Math.min(line, doc.lineCount) - 1, 0);
    await vscode.window.showTextDocument(doc, {
      viewColumn: group.viewColumn,
      selection: new vscode.Range(at, at),
    });
  }
}

/** docs/08 R4 — the live per-file editors by document uri, so the host can
 *  light a box in them from the YAML caret (`probe/highlight`) the way it does
 *  in the panel; registered at resolve, forgotten at dispose */
const liveEditors = new Map<string, Set<vscode.Webview>>();

export function postToConfigEditors(uri: vscode.Uri, message: HostMessage): void {
  for (const w of liveEditors.get(uri.toString()) ?? []) {
    void w.postMessage(message);
  }
}

export class QuvmConfigEditor implements vscode.CustomTextEditorProvider {
  static readonly viewType = "quickuvm.configEditor";

  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly layout: LayoutStore,
    private readonly actions: Actions,
    private readonly log: vscode.OutputChannel,
    /** docs/07 — the effective topology, for the inferred (ghost) components. Keyed
     *  per document: this editor can hold a config that is NOT the active one. */
    private readonly resolve?: ResolveService,
    /** docs/08 R4 — the diagram <-> YAML link (open beside, reveal the entry) */
    private readonly yamlLink?: YamlLink,
    /** docs/08 R15 — the owned files of an element, for THIS document's uri
     *  (the manifest belongs to the active config; another document gets none) */
    private readonly cardInfo?: (
      uri: vscode.Uri,
      id: string
    ) => {
      files: { file: string; exists: boolean }[];
      primary: string | null;
      manifest: "ok" | "unavailable" | "inactive";
    },
    /** docs/08 R20 — the diagram's selection, for the generated-code trace
     *  (the host applies it only when THIS document is the active config:
     *  the manifest is the active config's) */
    private readonly traceSelect?: (uri: vscode.Uri, ids: string[]) => void,
    /** the findings and the generation state of THIS document, null when it is not
     *  the active configuration (both are the active one's); the later ones come
     *  through `postToConfigEditors`. This editor is the DEFAULT one of the file, and
     *  until Dec 2026 it showed no badge at all */
    private readonly status?: (uri: vscode.Uri) => HostMessage | null
  ) {}

  resolveCustomTextEditor(
    document: vscode.TextDocument,
    webviewPanel: vscode.WebviewPanel
  ): void {
    const webview = webviewPanel.webview;
    const liveKey = document.uri.toString();
    let live = liveEditors.get(liveKey);
    if (!live) {
      live = new Set();
      liveEditors.set(liveKey, live);
    }
    live.add(webview);
    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this.context.extensionUri, "dist"),
        vscode.Uri.joinPath(this.context.extensionUri, "media"),
      ],
    };
    webview.html = diagramHtml(webview, this.context.extensionUri);

    const configPath = vscode.workspace.asRelativePath(document.uri);
    const viewId = `tb:${configPath}`;
    const target = new DocumentEditTarget(document, () => this.actions.blocksOf({ configUri: document.uri }));
    let ready = false;

    const postConfig = (): void => {
      if (ready) {
        const text = document.getText();
        const config = parseQuvm(text);
        const resolved = this.resolve?.resolvedFor(document.uri) ?? null;
        void webview.postMessage({
          v: 1,
          type: "config/full",
          configPath,
          config,
          resolved,
          generator: this.resolve?.generator ?? null,
          renames: this.actions.renames,
          // docs/08 R8 — this editor is the DEFAULT one for the file: a document
          // that does not parse must say so and offer its text, not sit there
          // as an unexplained empty diagram
          parseError: quvmParseError(text),
        });
        // docs/08 R12 — the per-file editor has no model: only the inferred
        // components can be proposed here (materialise them into THIS document)
        void webview.postMessage({
          v: 1,
          type: "proposals/full",
          viewId,
          mode: "tb",
          items: ghostProposals(config, resolved),
        });
      }
    };

    // the UI preferences (docs/05 ui/config): at ready and whenever they change —
    // the palette's "Code view" row reads its label from `codeFollow`, and this
    // editor is the DEFAULT one for `*.quickuvm.yaml` (review finding: posted
    // only at ready, the row's second click switched the mode back off)
    const postUi = (): void => {
      const quvm = vscode.workspace.getConfiguration("quickuvm");
      const lasso = lassoSetting(quvm);
      const decorations = quvm.get<boolean>("schematicDecorations", true);
      const codeFollow = quvm.get<boolean>("codeFollowsSelection", false);
      const lodThreshold = lodThresholdSetting(quvm);
      void webview.postMessage({
        v: 1,
        type: "ui/config",
        lasso,
        decorations,
        codeFollow,
        lodThreshold,
      });
    };

    // Any change to the document (text editing, undo/redo, or a gesture's own
    // WorkspaceEdit) re-renders the diagram from the current YAML.
    // Idempotent, no loop: `config/full` -> render emits no other edit.
    const disposables: vscode.Disposable[] = [
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document.uri.toString() === document.uri.toString()) {
          postConfig();
        }
      }),
      // `resolve` reads the file on DISK, so the ghosts can only follow a SAVE.
      // Between an edit and its save the scene's live-mode guard keeps them honest
      // (src/webview/tbscene.ts) — it drops every ghost the moment the open document
      // declares an `analysis:` block, whatever the cache still says.
      vscode.workspace.onDidSaveTextDocument((d) => {
        if (d.uri.toString() === document.uri.toString()) {
          void this.resolve?.refresh(document.uri, false);
        }
      }),
      // A finished `resolve` for THIS document re-posts, whoever started it. The
      // save handler's own `refresh` is not enough: ConfigService refreshes the
      // ACTIVE config on the same save (file watcher, debounced), ResolveService
      // keeps only the newest in-flight request per uri, and a Python subprocess
      // outlives the 200 ms debounce — so the editor's request was routinely
      // superseded. Re-posting from its `.then` then carried the PREVIOUS cache,
      // while the winner's result reached the panel and the sidebar but never this
      // webview: ghosts one save late, in the default editor of the file.
      ...(this.resolve
        ? [
            this.resolve.onDidChange((uri) => {
              if (uri.toString() === document.uri.toString()) {
                postConfig();
              }
            }),
            // the generator's version became known, or changed: the panel's
            // rules follow it (`config/full.generator`)
            this.resolve.onDidChangeGenerator(() => postConfig()),
          ]
        : []),
      vscode.window.onDidChangeActiveColorTheme(() => {
        if (ready) {
          void webview.postMessage({ v: 1, type: "theme/changed" });
        }
      }),
      // The sidecar is SHARED with the panel (same `tb:` keys). This editor
      // used to read it once, at `ready`: an external edit, an invalidation or
      // another surface's annotations never reached its mirror, and its next
      // whole-set message wrote that stale mirror back (review finding).
      this.layout.onExternalChange((sidecar) => {
        if (ready) {
          void webview.postMessage({ v: 1, type: "layout/full", sidecar });
        }
      }),
      this.layout.onAnnotations(({ origin, renamed, taken }) => {
        if (ready && origin !== webview) {
          void webview.postMessage({
            v: 1,
            type: "layout/full",
            sidecar: this.layout.sidecar,
            ...(renamed ? { renamed } : {}),
            ...(taken && taken.by !== webview ? { taken: taken.ids } : {}),
          });
        }
      }),
    ];
    // active exporter (the palette command): only when THIS editor is the
    // visible tab — otherwise the export would also run from Welcome/a source file
    const exporter = {
      run: (): void => {
        if (ready) {
          void webview.postMessage({ v: 1, type: "export/request" });
        }
      },
    };
    if (webviewPanel.active) {
      setActiveExporter(exporter);
    }
    disposables.push(
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (
          e.affectsConfiguration("quickuvm.lassoMode") ||
          e.affectsConfiguration("quickuvm.schematicDecorations") ||
          e.affectsConfiguration("quickuvm.codeFollowsSelection") ||
          e.affectsConfiguration("quickuvm.lodZoomThreshold")
        ) {
          postUi();
        }
      })
    );
    disposables.push(
      webviewPanel.onDidChangeViewState(() => {
        if (webviewPanel.active) {
          setActiveExporter(exporter);
        } else {
          clearActiveExporter(exporter);
        }
      })
    );
    webviewPanel.onDidDispose(() => {
      liveEditors.get(liveKey)?.delete(webview);
      clearActiveExporter(exporter);
      for (const d of disposables) {
        d.dispose();
      }
    });

    webview.onDidReceiveMessage((m: WebviewMessage) => {
      switch (m.type) {
        case "ready": {
          ready = true;
          void webview.postMessage({
            v: 1,
            type: "layout/full",
            sidecar: this.layout.sidecar,
          });
          postUi();
          postConfig();
          // The inferred components need a subprocess, so the first paint cannot
          // wait for them: post the config now; `onDidChange` above re-posts once
          // `resolve` lands (a cached, unchanged answer was already in the post).
          // Without this the ghosts appeared only after the first SAVE, which reads
          // as "the feature is broken" on a config opened and merely looked at.
          void this.resolve?.refresh(document.uri, false);
          void webview.postMessage({
            v: 1,
            type: "view/show",
            viewId,
            mode: "tb",
          });
          const status = this.status?.(document.uri);
          if (status) {
            void webview.postMessage(status);
          }
          break;
        }
        // the layout (drag/flip/fold/re-arrange) goes into the SHARED sidecar,
        // keyed on `tb:<cale>` — the same mechanics as the panel
        case "layout/snapshot":
          this.layout.positionsSnapshotted(m.viewId, m.nodes, m.found);
          break;
        case "export/result":
          void saveExportedSvg(m.viewId, m.svg);
          break;
        case "fold/toggled":
          this.layout.foldToggled(m.viewId, m.foldId, m.collapsed);
          break;
        case "node/collapsed":
          this.layout.nodeCollapsed(m.viewId, m.nodeId, m.collapsed);
          break;
        case "view/pins":
          this.layout.viewPins(m.viewId, m.hidden);
          break;
        case "view/filters":
          // docs/08 R23 — the filter rules go into the SHARED sidecar too
          this.layout.filtersSet(m.viewId, { rules: m.rules, off: m.off }, webview);
          break;
        case "view/annotations":
          // docs/08 R21 — the secondary notation goes into the SHARED sidecar
          this.layout.annotationsSet(
            m.viewId,
            { frames: m.frames, notes: m.notes, colors: m.colors },
            webview
          );
          break;
        case "node/flipped":
          this.layout.nodeFlipped(m.viewId, m.nodeId, m.flipH, m.flipV);
          break;
        case "layout/renamed":
          this.layout.nodesRenamed(m.viewId, m.pairs, m.level, webview);
          break;
        case "edge/override":
          // docs/04 level 3 (D27) — hand-placed wire routes, in the SHARED sidecar
          this.layout.edgeRoutes(m.viewId, m.edges, webview);
          break;
        case "relayout/request":
          if (m.scope === "all") {
            this.layout.relayout(m.viewId, webview);
          }
          break;
        case "action/request":
          if (m.action === "openConfigAsText") {
            // docs/08 R8 — THIS tab reopened with the built-in text editor
            // (the diagram is the default editor), the caret on the line the
            // banner named
            void reopenConfigAs(
              document.uri,
              "text",
              quvmParseError(document.getText())?.line
            );
            break;
          }
          if (m.action === "setTop") {
            // docs/08 R8 — the no-model empty state's button is a host command
            // wherever the webview runs
            void vscode.commands.executeCommand("quickuvm.setTop");
            break;
          }
          this.onAction(m.action, m.args, target, viewId, webview);
          break;
        case "select/changed":
          // docs/08 R4 — diagram -> text: the selected box reveals its YAML entry
          // in the text editors that already show THIS document (never opens one)
          if (m.ids.length === 1) {
            this.yamlLink?.revealElement(document.uri, document.getText(), m.ids[0]);
          }
          this.traceSelect?.(document.uri, m.ids);
          break;
        case "card/request": {
          // docs/08 R15 — the YAML entry from THIS document, the files from the
          // manifest when the document is the active config
          const text = document.getText();
          const span = elementRange(text, m.id);
          const info = this.cardInfo?.(document.uri, m.id) ?? {
            files: [],
            primary: null,
            manifest: "inactive" as const,
          };
          void webview.postMessage({
            v: 1,
            type: "card/full",
            id: m.id,
            yaml: span ? entryText(text, span) : null,
            ...info,
          });
          break;
        }
        // tb/focus (local drill) has no tree synchronization in the per-file
        // editor — it is ignored
        default:
          break;
      }
    });
  }

  /** The TB EDITING gestures, applied on the DOCUMENT (not on the active config).
   *  The DESIGN gestures (createProbe/wireConnections/…) do not appear in the TB view. */
  private onAction(
    action: ActionKind,
    args: Record<string, unknown>,
    target: TbEditTarget,
    viewId: string,
    webview: vscode.Webview
  ): void {
    const s = (k: string): string => (typeof args[k] === "string" ? (args[k] as string) : "");
    switch (action) {
      case "addScoreboard":
        void this.actions.addScoreboard(s("source") || undefined, target);
        break;
      case "addCoverage":
        void this.actions.addCoverage(s("agent") || undefined, target);
        break;
      case "addVirtualSequence":
        void this.actions.addVirtualSequence(target);
        break;
      case "deleteComponent":
        void this.actions.deleteComponent(s("kind"), s("name"), target, s("id") || undefined);
        break;
      case "renameComponent":
        void this.actions.renameComponent(
          s("kind"),
          s("name"),
          s("newName"),
          target,
          s("id") || undefined,
          (kind, name, live) => this.layout.nameTaken(viewId, kind, name, live, webview)
        );
        break;
      case "editScoreboard":
        void this.actions.editScoreboard(s("name"), s("field"), s("value"), target);
        break;
      case "editAgent":
        void this.actions.editAgent(s("name"), s("field"), s("value"), target);
        break;
      case "editAgents":
      case "editScoreboards": {
        // docs/08 R9 — the multi-selection editor, on THIS document
        const names = Array.isArray(args.names)
          ? args.names.filter((n): n is string => typeof n === "string")
          : [];
        void (action === "editAgents"
          ? this.actions.editAgents(names, s("field"), s("value"), target)
          : this.actions.editScoreboards(names, s("field"), s("value"), target));
        break;
      }
      case "addRegisterModel":
        void this.actions.addRegisterModel(target);
        break;
      case "removeRegisterModel":
        void this.actions.removeRegisterModel(target);
        break;
      case "editRegisterModel":
        void this.actions.editRegisterModel(s("field"), s("value"), target);
        break;
      case "toggleRegress":
        void this.actions.toggleRegress(s("value") === "true", target);
        break;
      case "editRegress":
        void this.actions.editRegress(s("field"), s("value"), target);
        break;
      case "editCoverage":
        void this.actions.editCoverage(
          s("op"),
          args as Parameters<typeof this.actions.editCoverage>[1],
          target
        );
        break;
      case "editClock":
        void this.actions.editClock(
          s("op"),
          args as Parameters<typeof this.actions.editClock>[1],
          target
        );
        break;
      case "editReset":
        void this.actions.editReset(
          s("op"),
          args as Parameters<typeof this.actions.editReset>[1],
          target
        );
        break;
      case "editAgentPort":
        void this.actions.editAgentPort(
          args as Parameters<typeof this.actions.editAgentPort>[0],
          target
        );
        break;
      case "pickAgentPorts":
        // the pins are the design's, and this editor has only the file
        void vscode.window.showInformationMessage(
          vscode.l10n.t("QuickUVM Architect: open the verification view from the design to add ports — this editor shows the file only.")
        );
        break;
      case "addVipAgent":
        void this.actions.addVipAgent(target);
        break;
      case "editSubenvNamespace":
        void this.actions.editSubenvNamespace(s("subenv"), s("mode"), target);
        break;
      case "giveAgentOwnNames":
        void this.actions.giveAgentOwnNames(s("agent"), target);
        break;
      case "editSequence":
        void this.actions.editSequence(
          s("op"),
          args as Parameters<typeof this.actions.editSequence>[1],
          target
        );
        break;
      case "editKnob":
        void this.actions.editKnob(args as Parameters<typeof this.actions.editKnob>[0], target);
        break;
      case "editTestKnob":
        void this.actions.editTestKnob(args as Parameters<typeof this.actions.editTestKnob>[0], target);
        break;
      case "addTest":
        void this.actions.addTest(target);
        break;
      case "removeTest":
        void this.actions.removeTest(s("name"), target);
        break;
      case "editTest":
        void this.actions.editTest(s("name"), s("field"), s("value"), target);
        break;
      case "editBench":
        void this.actions.editBench(s("field"), s("value"), target);
        break;
      case "openSubenvConfig":
        // drill into subenv from the per-file editor: the config path relative
        // to the DOCUMENT (the H1 nesting descends level by level through files)
        void this.actions.openSubenvConfig(s("config"), target);
        break;
      case "applyProposals":
        // docs/08 R12 — only the materialize rows exist in this editor (no model)
        void this.actions.applyProposals(
          undefined,
          (Array.isArray(args.items) ? (args.items as ProposalApply[]) : []).filter(
            (i) => i.kind === "materialize"
          ),
          target.configUri ? this.resolve?.resolvedFor(target.configUri) ?? null : null,
          target
        );
        break;
      case "openConfigBeside":
        // docs/08 R4 — THIS document as text, beside its diagram; with an id
        // (the R15 card) the element's entry is revealed too
        if (target.configUri) {
          const uri = target.configUri;
          void this.yamlLink?.openBeside(uri).then(async () => {
            if (s("id") && this.yamlLink) {
              const text = (await vscode.workspace.openTextDocument(uri)).getText();
              this.yamlLink.revealElement(uri, text, s("id"));
            }
          });
        }
        break;
      case "openGeneratedCode":
        // docs/08 R15 — the generated code beside; the command reads the ACTIVE
        // config's manifest, so another document's element may not resolve
        void vscode.commands.executeCommand("quickuvm.openGeneratedCode", {
          id: s("id"),
          label: s("label") || "item",
          beside: true,
        });
        break;
      case "generate":
        // a generation is of the ACTIVE configuration
        if (target.configUri && this.cardInfo?.(target.configUri, "").manifest === "inactive") {
          const choose = vscode.l10n.t("Choose Active Config");
          void vscode.window
            .showWarningMessage(
              vscode.l10n.t(
                "QuickUVM Architect: \"Generate testbench\" works on the active configuration, and this file is not it."
              ),
              choose
            )
            .then((pick) =>
              pick === choose
                ? vscode.commands.executeCommand("quickuvm.chooseConfig")
                : undefined
            );
          break;
        }
        void vscode.commands.executeCommand("quickuvm.generate");
        break;
      case "openConfiguration":
        // the generated files are the ACTIVE configuration's: for another document
        // the name could be another bench's file
        if (target.configUri && this.cardInfo?.(target.configUri, s("id")).manifest === "inactive") {
          void vscode.window.showWarningMessage(
            vscode.l10n.t(
              "QuickUVM Architect: the generated files belong to the active configuration, and this file is not it."
            )
          );
          break;
        }
        void vscode.commands.executeCommand("quickuvm.openConfiguration", {
          id: s("id"),
          label: s("label") || "item",
        });
        break;
      case "toggleCodeFollow":
        void vscode.commands.executeCommand("quickuvm.toggleCodeFollow");
        break;
      case "traceabilityReport":
        void vscode.commands.executeCommand("quickuvm.traceabilityReport");
        break;
      case "showResults":
        void vscode.commands.executeCommand("quickuvm.showResults"); // docs/08 R25
        break;
      case "refreshResults":
        void vscode.commands.executeCommand("quickuvm.refreshResults");
        break;
      case "removeConnection":
        // docs/08 R22 — one `connections` entry of THIS document
        void this.actions.removeConnection(s("from"), s("to"), target);
        break;
      case "addConnection":
        // the children's configs (and the multi-file plan) belong to the ACTIVE
        // configuration's service: this editor draws the connection pins but
        // cannot wire — say so instead of a silent log (review finding)
        void vscode.window.showInformationMessage(
          vscode.l10n.t(
            "QuickUVM Architect: connections are wired from the diagram panel of the active configuration."
          )
        );
        break;
      default:
        this.log.appendLine(
          `[customeditor] action not available in the config editor: ${action}`
        );
        void vscode.window.showInformationMessage(
          vscode.l10n.t(
            "QuickUVM Architect: this editor shows the file only — open the verification view from the design for this action."
          )
        );
    }
  }
}
