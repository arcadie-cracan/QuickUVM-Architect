// The QuickUVM configuration service: discovers the YAML file, watches it,
// derives the overlay for the webview and validates YAML<->model as diagnostics.
// The YAML is the source of truth (invariant 2): the service keeps no state of its own —
// any action produces a WorkspaceEdit through `apply`, and the overlay is
// recomputed from the document's current text (including unsaved).

import * as path from "path";
import * as vscode from "vscode";
import { parseDocument } from "yaml";
import {
  AGENT_BLOCK_CODE,
  AGENT_NAMES_CODE,
  CLOCK_CODE,
  checkConfig,
  Finding,
  passiveResetAgent,
  RESET_CODE,
  WIDTH_CODE,
} from "./configcheck";
import { unwatchedFiles } from "./benchfiles";
import { ProjectModel } from "./model";
import { OverlayConfig, StatusDeco } from "./protocol";
import { decosFromFindings, statusIdsTree, type ElementStatus } from "./status";
import { gestureChange } from "./textedit";
import { overlayOf } from "./overlay";
import { QuvmConfig } from "./quickuvm";
import { docParseError, readable, type QuvmParseError } from "./yamlops";
import { blockConfig, isComposedChild, newConfigText, topConfigPaths, vipAgentConfig, vipAgentDriveSkew, runMutation } from "./yamlops";
import { vipKey } from "./teststart";
import { idleBlockResets, type AgentBlockWhy } from "./refusals";
import { clocksWithoutHalf, lateDrives, enumClashes, idleResetPort, probeNames, replicatedAgents } from "./quickuvm";
import { nameProblems } from "./membernames";
import { knobsNeedWhy, knobWhy, type KnobProblem } from "./knobs";
import { refusedItems } from "./sequences";

// re-export: the width quick-fix code lives in the pure core
export { WIDTH_CODE } from "./configcheck";

/**
 * `quickuvm.autoSaveConfig` — save the config document after every gesture.
 *
 * Shared by BOTH editing surfaces (`ConfigService.apply` for the active config and
 * `DocumentEditTarget.apply` for the per-file editor), so the two cannot disagree
 * about whether a gesture leaves the file dirty.
 */
async function fileExists(uri: vscode.Uri): Promise<boolean> {
  try {
    await vscode.workspace.fs.stat(uri);
    return true;
  } catch {
    return false;
  }
}

/** docs/08 R4 — a gesture's edit landed: the file and the span it changed
 *  (offsets in the NEW text, widened to whole lines); the YAML link flashes it */
export interface GestureEdit {
  uri: vscode.Uri;
  span: { start: number; end: number };
  /** the document version the span belongs to (a deferred flash checks it) */
  version: number;
}
const gestureEmitter = new vscode.EventEmitter<GestureEdit>();
export const onGestureApplied = gestureEmitter.event;

/**
 * Applies `newText` to `doc` as the MINIMAL edit (src/textedit.ts): only the
 * changed span goes into the WorkspaceEdit, so the undo entry, the editor's
 * view and the highlight all describe exactly what the gesture did. Shared by
 * the active-config target (ConfigService) and the per-document target (the
 * custom editor), so the two cannot disagree. Honors `quickuvm.autoSaveConfig`.
 */
export async function applyTextChange(
  doc: vscode.TextDocument,
  oldText: string,
  newText: string
): Promise<boolean> {
  // the mutation writes LF; the file keeps its own line ends (`gestureChange`)
  const change = gestureChange(oldText, newText, docLineEnd(doc));
  if (!change) {
    return false; // a no-op text is no WorkspaceEdit at all
  }
  const e = change.edit;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(
    doc.uri,
    new vscode.Range(doc.positionAt(e.start), doc.positionAt(e.end)),
    e.text
  );
  const ok = await vscode.workspace.applyEdit(edit);
  if (!ok) {
    return false;
  }
  if (autoSaveConfig()) {
    await doc.save();
  }
  gestureEmitter.fire({
    uri: doc.uri,
    span: change.span,
    version: doc.version,
  });
  return true;
}

/** a document's line end, as VS Code keeps it (a buffer with no line end yet
 *  has `files.eol`'s) */
export function docLineEnd(doc: vscode.TextDocument): "\r\n" | "\n" {
  return doc.eol === vscode.EndOfLine.CRLF ? "\r\n" : "\n";
}

export function autoSaveConfig(): boolean {
  const root = vscode.workspace.workspaceFolders?.[0];
  return vscode.workspace
    .getConfiguration("quickuvm", root?.uri)
    .get<boolean>("autoSaveConfig", false);
}

/**
 * The minimal surface that the TB EDITING gestures (add/delete/edit) require from
 * a configuration source: the parsed config, the URI and a mutation `apply`
 * (slice 4). `ConfigService` satisfies it (the ACTIVE config), and the
 * per-file editor (`CustomTextEditor`) implements it on the open DOCUMENT — so
 * the gestures in `actions.ts` work identically on either, without duplication.
 */
export interface TbEditTarget {
  readonly current: QuvmConfig;
  readonly configUri: vscode.Uri | undefined;
  /** the current TEXT — docs/08 R19: a gesture runs its mutation on it to be
   *  previewed BEFORE `apply` (which runs the mutation again on the then-current text) */
  readText(): Promise<string>;
  apply(mutate: (text: string) => string): Promise<boolean>;
}

/**
 * One gesture's edit after another's: each mutation reads the text that the one before
 * it left. Two that arrived together (a field left by a click on a button) were both
 * computed on the old text, and the second took the first away.
 */
let lastTurn: Promise<unknown> = Promise.resolve();
export function inTurn<T>(run: () => Promise<T>): Promise<T> {
  const mine = lastTurn.then(run);
  lastTurn = mine.catch(() => undefined);
  return mine;
}

const GLOB = "**/*.quickuvm.yaml";

/** The configurations of the workspace with their LIVE text: an open document's,
 *  else the file's. `quickuvm.autoSaveConfig` is off by default, so after "Create
 *  subenv" the parent that composes a block is only in its editor. */
async function workspaceConfigs(found: vscode.Uri[]): Promise<{ path: string; text: string }[]> {
  return Promise.all(
    found.map(async (u) => {
      const open = vscode.workspace.textDocuments.find((d) => d.uri.toString() === u.toString());
      let text = "";
      try {
        text = open
          ? open.getText()
          : Buffer.from(await vscode.workspace.fs.readFile(u)).toString("utf8");
      } catch {
        // gone or unreadable: it names nothing
      }
      return { path: u.fsPath, text };
    })
  );
}

export class ConfigService implements vscode.Disposable {
  private readonly overlayEmitter = new vscode.EventEmitter<OverlayConfig | null>();
  /** the overlay re-derived after any change to the YAML or the model */
  readonly onOverlay = this.overlayEmitter.event;

  private readonly disposables: vscode.Disposable[] = [];
  private model: ProjectModel | undefined;
  private uri: vscode.Uri | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;

  /** the last derived state, re-sent to the webview on `ready` */
  lastOverlay: OverlayConfig | null = null;
  /** the status decorations derived from the last validations (docs/05) */
  decorations: StatusDeco[] = [];
  /** docs/08 R3 — the same findings for the verification TREE rows, with the
   *  LOCALIZED messages (D19: host UI speaks l10n; the webview stays English) */
  treeStatus: Map<string, ElementStatus> = new Map();
  /** the last parsed configuration (for commands and validations) */
  current: QuvmConfig = {};
  /** docs/08 R8 — why the active configuration does not parse (then `current`
   *  is only what could be read); null when it is valid YAML, or absent */
  parseError: QuvmParseError | null = null;
  /** docs/07 P3c — the agents of each composed child block, keyed by subenv name.
   *  A cross-block scoreboard's endpoints are `<subenv>.<agent>`, and the child's
   *  agents live in ANOTHER file, so the endpoint picker cannot be derived from
   *  `current` alone. Empty for a leaf bench. */
  childAgents: Record<string, string[]> = {};
  /** docs/08 R18 — the composed children's parsed configs, by subenv name (the
   *  hover preview of a `sub:` box); read with the agent names, one parse */
  childConfigs: Record<string, QuvmConfig> = {}; // and, by `vipKey`, the VIP agents' own
  /** the blocks' configurations read for the above, whatever their names and places */
  private childUris = new Set<string>();
  /** did the last check ask whether another bench composes the active configuration? */
  private askedComposed = false;
  /** the other configurations with unsaved edits a finding may rest on */
  private readonly dirtyOthers = new Set<string>();

  constructor(
    private readonly log: vscode.OutputChannel,
    private readonly diagnostics: vscode.DiagnosticCollection
  ) {
    const watcher = vscode.workspace.createFileSystemWatcher(GLOB);
    this.disposables.push(
      watcher,
      watcher.onDidCreate(() => void this.refresh(true)),
      watcher.onDidDelete(() => void this.refresh(true)),
      watcher.onDidChange(() => this.debouncedRefresh()),
      vscode.workspace.onDidChangeTextDocument((e) => {
        const key = e.document.uri.toString();
        if (this.uri && key === this.uri.toString()) {
          this.debouncedRefresh();
        } else if (
          // a block's own configuration, which the findings of its top read
          this.childUris.has(key) ||
          // a bench that may start or stop composing the active block
          (this.askedComposed && e.document.uri.path.endsWith(".quickuvm.yaml"))
        ) {
          if (e.document.isDirty) {
            this.dirtyOthers.add(key);
          } else {
            this.dirtyOthers.delete(key);
          }
          this.debouncedRefresh();
        }
      }),
      // closed without saving: what was read from it is no longer there. Only
      // such a close — VS Code also closes, by itself, the documents this
      // service opens to read, and each refresh would open them again
      vscode.workspace.onDidCloseTextDocument((d) => {
        if (this.dirtyOthers.delete(d.uri.toString())) {
          this.debouncedRefresh();
        }
      }),
      vscode.workspace.onDidChangeConfiguration((e) => {
        if (e.affectsConfiguration("quickuvm.configFile")) {
          void this.refresh(true);
        }
      })
    );
  }

  setModel(model: ProjectModel | undefined): void {
    this.model = model;
    void this.refresh();
  }

  get configUri(): vscode.Uri | undefined {
    return this.uri;
  }

  /** Watches the files the configuration names and `GLOB` does not cover. */
  private async watchNamed(): Promise<void> {
    const top = this.uri;
    const mine = ++this.namedTurn;
    const files = top ? await unwatchedFiles(top) : [];
    if (mine !== this.namedTurn) {
      return; // a newer refresh sets its own
    }
    const wanted = new Map(files.map((f) => [f.toString(), f]));
    for (const [key, w] of this.named) {
      if (!wanted.has(key)) {
        w.dispose();
        this.named.delete(key);
      }
    }
    for (const [key, f] of wanted) {
      if (this.named.has(key)) {
        continue;
      }
      const name = path.basename(f.fsPath).replace(/[[\]{}*?]/g, "?"); // a name, not a glob
      const w = vscode.workspace.createFileSystemWatcher(
        new vscode.RelativePattern(vscode.Uri.file(path.dirname(f.fsPath)), name)
      );
      w.onDidCreate(() => this.debouncedRefresh());
      w.onDidDelete(() => this.debouncedRefresh());
      w.onDidChange(() => this.debouncedRefresh());
      this.named.set(key, w);
    }
  }

  private debouncedRefresh(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => void this.refresh(), 200);
  }

  /**
   * Finds the configuration file: the explicit setting, then glob.
   * Stability: the active configuration (`prev`) does NOT change as long as its
   * file exists — the creation of block configs by createSubenv (docs/03)
   * must not silently switch the active config (a real regression: the
   * `chan.quickuvm.yaml` scaffold wins alphabetically and "steals" the overlay and the actions).
   * On the initial choice among multiple files, those referenced as
   * `subenvs[].config` by another file (the children) are excluded.
   */
  private async discover(prev?: vscode.Uri): Promise<vscode.Uri | undefined> {
    const root = vscode.workspace.workspaceFolders?.[0];
    if (!root) {
      return undefined;
    }
    const setting = vscode.workspace
      .getConfiguration("quickuvm", root.uri)
      .get<string>("configFile", "")
      .trim();
    if (setting) {
      const abs = path.isAbsolute(setting)
        ? setting
        : path.join(root.uri.fsPath, setting);
      const pinned = vscode.Uri.file(abs);
      if (await fileExists(pinned)) {
        this.missingPin = "";
        return pinned;
      }
      // renamed or deleted: returned all the same, it was "no configuration exists"
      // with others in the folder, and took the place of the one just created
      this.warnMissingPin(setting);
    } else {
      this.missingPin = "";
    }
    const found = await vscode.workspace.findFiles(
      new vscode.RelativePattern(root, GLOB),
      "**/node_modules/**"
    );
    if (found.length === 0) {
      return undefined;
    }
    if (prev && found.some((u) => u.fsPath === prev.fsPath)) {
      return prev; // stability: the active file still exists
    }
    if (found.length === 1) {
      return found[0];
    }
    const files = await workspaceConfigs(found);
    const tops = topConfigPaths(files).sort();
    const all = found.map((u) => u.fsPath).sort();
    const pick = tops[0] ?? all[0];
    this.log.appendLine(
      `[config] ${all.length} *.quickuvm.yaml files ` +
        `(${all.length - tops.length} referenced as subenv children); using ` +
        `${pick} (pin the desired one in quickuvm.configFile)`
    );
    return vscode.Uri.file(pick);
  }

  /** the pinned file that was already said to be missing */
  private missingPin = "";

  private warnMissingPin(setting: string): void {
    if (this.missingPin === setting) {
      return;
    }
    this.missingPin = setting;
    const choose = vscode.l10n.t("Choose Active Config");
    void vscode.window
      .showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: the quickuvm.configFile setting names {0}, which does not exist — another configuration of the folder is used, if there is one.",
          setting
        ),
        choose
      )
      .then((pick) =>
        pick === choose
          ? vscode.commands.executeCommand("quickuvm.chooseConfig")
          : undefined
      );
  }

  /** Is the config at `uri` referenced as `subenvs[].config` by another one of
   *  the workspace? Some rules are different there: its probes make quick-uvm
   *  refuse the composition, its `num_items` is the one the parent sends, …
   *  ONE answer for the findings and for the gestures (the pure predicate is
   *  yamlops' `isComposedChild`: paths compared normalized, not raw `fsPath`s) */
  async referencedByAnotherConfig(uri: vscode.Uri): Promise<boolean> {
    try {
      const found = await vscode.workspace.findFiles(GLOB, "**/node_modules/**");
      return isComposedChild(await workspaceConfigs(found), uri.fsPath);
    } catch {
      return false;
    }
  }

  /**
   * Did the last `ensureConfig` CREATE the file (rather than find an existing one)?
   *
   * `createFile` is a filesystem operation: the skeleton hits disk immediately, while
   * the `dut:` that follows goes through `apply` into the document BUFFER, which stays
   * unsaved. A config with no `dut:` is not a partial config, it is a meaningless one —
   * and if that buffer is discarded, what remains on disk makes the extension tell the
   * user to "Set as DUT first" when they just did. So the creating gesture persists the
   * pair together; an edit to an EXISTING config keeps the usual "the user decides".
   */
  justCreated = false;

  /**
   * The configuration file, created when needed (the first configuration action).
   * The new name: `<modulDut>.quickuvm.yaml` in the workspace root.
   */
  async ensureConfig(dutModule: string): Promise<vscode.Uri | undefined> {
    await this.refresh(true);
    this.justCreated = false;
    if (this.uri) {
      return this.uri;
    }
    this.justCreated = true;
    const root = vscode.workspace.workspaceFolders?.[0];
    if (!root) {
      return undefined;
    }
    const uri = vscode.Uri.joinPath(root.uri, `${dutModule}.quickuvm.yaml`);
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(uri, {
      ignoreIfExists: true,
      contents: Buffer.from(newConfigText(dutModule), "utf8"),
    });
    await vscode.workspace.applyEdit(edit);
    this.uri = uri;
    this.log.appendLine(`[config] created ${uri.fsPath}`);
    return uri;
  }

  /**
   * Creates (if missing) and ACTIVATES the config dedicated to a module —
   * the recursive flow of the composition (docs/03): each level has its own file.
   * Activation is per-session (stable discovery keeps it while the file
   * exists); for persistence across sessions: quickuvm.configFile or
   * the "Choose Active Config" command.
   */
  async createConfigFor(dutModule: string): Promise<vscode.Uri | undefined> {
    const root = vscode.workspace.workspaceFolders?.[0];
    if (!root) {
      return undefined;
    }
    const dir = this.uri ? vscode.Uri.joinPath(this.uri, "..") : root.uri;
    const uri = vscode.Uri.joinPath(dir, `${dutModule}.quickuvm.yaml`);
    // `ignoreIfExists` means this may adopt an existing file rather than create one;
    // the caller's decision to persist depends on which happened (see `justCreated`)
    this.justCreated = !(await fileExists(uri));
    const edit = new vscode.WorkspaceEdit();
    edit.createFile(uri, {
      ignoreIfExists: true,
      contents: Buffer.from(newConfigText(dutModule), "utf8"),
    });
    await vscode.workspace.applyEdit(edit);
    this.uri = uri;
    await this.refresh();
    this.log.appendLine(
      `[config] active config: ${uri.fsPath} (session; pin via quickuvm.configFile)`
    );
    return uri;
  }

  /**
   * Makes an EXISTING configuration the active one for the session (docs/08
   * R24: the bench a template just created). Like `createConfigFor`, stable
   * discovery keeps it while the file exists; pin it with quickuvm.configFile.
   */
  async activate(uri: vscode.Uri): Promise<void> {
    this.uri = uri;
    await this.refresh();
    this.log.appendLine(
      `[config] active config: ${uri.fsPath} (session; pin via quickuvm.configFile)`
    );
  }

  /** The *.quickuvm.yaml files of the open folder(s) `beside` is in: two folders open
   *  together may each have a bench of one name. */
  async listConfigsBeside(beside: vscode.Uri): Promise<vscode.Uri[]> {
    const under = (dir: vscode.Uri, file: vscode.Uri): boolean => {
      const rel = path.relative(dir.fsPath, file.fsPath);
      return !rel.startsWith("..") && !path.isAbsolute(rel);
    };
    const folders = (vscode.workspace.workspaceFolders ?? []).filter((f) => under(f.uri, beside));
    return (await this.listAllConfigs())
      .map((c) => c.uri)
      .filter((u) => folders.some((f) => under(f.uri, u)));
  }

  /** The *.quickuvm.yaml files of every open folder (for chooseConfig), those of the
   *  first one first. A folder may lie inside another: each file is listed once. */
  async listAllConfigs(): Promise<{ uri: vscode.Uri; inFirst: boolean }[]> {
    const root = vscode.workspace.workspaceFolders?.[0];
    if (!root) {
      return [];
    }
    const none = "**/node_modules/**";
    const first = await vscode.workspace.findFiles(new vscode.RelativePattern(root, GLOB), none);
    const all = await vscode.workspace.findFiles(GLOB, none);
    const own = new Set(first.map((u) => u.toString()));
    return [...new Map([...first, ...all].map((u) => [u.toString(), u])).values()]
      .map((uri) => ({ uri, inFirst: own.has(uri.toString()) }))
      .sort((a, b) => Number(b.inFirst) - Number(a.inFirst) || a.uri.fsPath.localeCompare(b.uri.fsPath));
  }

  async readText(): Promise<string> {
    if (!this.uri) {
      return "";
    }
    return (await vscode.workspace.openTextDocument(this.uri)).getText();
  }

  /**
   * Applies a yamlops mutation on the current text, as a single WorkspaceEdit
   * (native undo/redo). The document stays unsaved — the user decides.
   */
  apply(mutate: (text: string) => string): Promise<boolean> {
    return inTurn(() => this.applyNow(mutate));
  }

  private async applyNow(mutate: (text: string) => string): Promise<boolean> {
    if (!this.uri) {
      return false;
    }
    const doc = await vscode.workspace.openTextDocument(this.uri);
    const oldText = doc.getText();
    let newText: string;
    try {
      newText = runMutation(this.childConfigs, oldText, mutate);
    } catch (e) {
      void vscode.window.showErrorMessage(vscode.l10n.t("QuickUVM Architect: {0}", String(e instanceof Error ? e.message : e)));
      return false;
    }
    // docs/08 R4 — the MINIMAL edit (only the changed span) through the shared
    // helper, so the undo entry and the highlight describe exactly what the
    // gesture did. Opt-in `quickuvm.autoSaveConfig` lives in the helper: every
    // gesture leaves the document dirty by default (the user decides), but the
    // manifest, the U/M badges and quick-uvm itself all read the file from disk,
    // so a forgotten save makes the tool disagree with the screen — saving on
    // the user's behalf is a change of their editing contract, not a bug fix.
    const ok = await applyTextChange(doc, oldText, newText);
    if (ok) {
      // synchronous, not debounced: callers read `current` right after apply
      // (checkDut after "Set this module as DUT" silently aborted on stale state —
      // a real regression caught during validation on common_cells)
      await this.refresh();
    }
    return ok;
  }

  /** the watchers of `watchNamed`, by file */
  private readonly named = new Map<string, vscode.FileSystemWatcher>();
  private namedTurn = 0;
  /** what the checks wait for before they run (`whenReady`) */
  private gate: Promise<void> = Promise.resolve();
  /** has a refresh published once? (a version that arrives before that is read
   *  by the first refresh, and needs none of its own) */
  hasPublished = false;

  /** The checks wait for `ready` before they run — the generator's version, on
   *  which a few rules depend (src/quickuvm.ts). Without it the first check ran
   *  with the version unknown and showed, for about a second, an error the
   *  installed generator does not have; and the version's arrival refreshed
   *  everything a second time (review of #91). A failure only ends the wait. */
  whenReady(ready: Promise<unknown>): void {
    this.gate = ready.then(
      () => undefined,
      () => undefined
    );
  }

  /** Re-derives the overlay and the diagnostics from the current YAML and model. */
  async refresh(rediscover = false): Promise<void> {
    await this.gate;
    if (rediscover || !this.uri) {
      this.uri = await this.discover(this.uri);
    }
    if (!this.uri) {
      this.current = {};
      this.parseError = null;
      this.publish(null, []);
      return;
    }
    let doc: vscode.TextDocument;
    try {
      doc = await vscode.workspace.openTextDocument(this.uri);
    } catch {
      // deleted or unreadable file: the configuration disappears, and so does the overlay
      this.uri = undefined;
      this.parseError = null;
      this.publish(null, []);
      return;
    }
    const text = doc.getText();
    const ydoc = parseDocument(text);
    const diags: vscode.Diagnostic[] = [];

    for (const err of [...ydoc.errors, ...ydoc.warnings]) {
      const [s, e] = err.pos;
      diags.push(
        diag(
          new vscode.Range(doc.positionAt(s), doc.positionAt(Math.max(e, s + 1))),
          err.message,
          err.name === "YAMLWarning"
            ? vscode.DiagnosticSeverity.Warning
            : vscode.DiagnosticSeverity.Error
        )
      );
    }

    this.parseError = docParseError(ydoc, text); // docs/08 R8: the view says "partial"
    if (this.parseError?.span) {
      const [s, e] = this.parseError.span;
      diags.push(
        diag(new vscode.Range(doc.positionAt(s), doc.positionAt(e)), this.parseError.message, vscode.DiagnosticSeverity.Error)
      );
    }
    this.current = (readable(ydoc) as QuvmConfig) ?? {};
    await this.loadChildAgents();
    // the validation core is PURE (configcheck.ts, tested); here we only map
    // findings -> vscode.Diagnostic with the localized messages (D19)
    // Two agents of a FLAT config whose enums share a value name: an error for
    // a bench of its own, fine when a parent composes this block (each agent
    // then has its own package). Only that rare state costs the workspace scan.
    let composedChild = false;
    let res: ReturnType<typeof checkConfig>;
    try {
      if (
        enumClashes(this.current).some((c) => c.agentIndex !== c.otherAgentIndex) ||
        // a replicated agent in a block another bench composes (QuickUVM#125)
        replicatedAgents(this.current).length > 0 ||
        // probes in a block another bench composes (quick-uvm 1.10.0 to 1.13.0)
        probeNames(this.current).length > 0 ||
        // the names of the block's own tests (1.13.0), and the advice about its clock
        nameProblems(this.current).some((p) => p.why === "test" || p.why === "started") ||
        lateDrives(this.current, { blocks: this.childConfigs }).length > 0 ||
        // rules quick-uvm asks of a bench of its own only (1.9.0)
        passiveResetAgent(this.current) !== null ||
        idleResetPort(this.current) !== null ||
        clocksWithoutHalf(this.current, { blocks: this.childConfigs }).length > 0 ||
        idleBlockResets(this.current, this.childConfigs).length > 0 ||
        (Array.isArray(this.current.tests) ? this.current.tests : []).some(
          (t) => refusedItems(this.current, t) !== null
        )
      ) {
        this.askedComposed = true;
        composedChild = await this.referencedByAnotherConfig(doc.uri);
      }
      res = checkConfig(ydoc, this.current, this.model, {
        composedChild,
        // read just above (`loadChildAgents`): what a composition's own agents
        // get from the generator depends on the blocks
        blocks: this.childConfigs,
      });
    } catch (e) {
      // the checks are defensive and tested on junk shapes; if one still throws
      // on a file being typed, the YAML errors above must reach Problems and
      // the diagram must keep its overlay — not a dead refresh
      this.log.appendLine(`[config] the model<->YAML checks failed: ${(e as Error).message}`);
      res = { findings: [], orphans: [] };
    }
    // an alias that names nothing was read as an empty value: what that value would be
    // accused of is not what is wrong there
    const unread = this.parseError?.span;
    if (unread) {
      res.findings = res.findings.filter((f) => !f.span || f.span[0] < unread[0] || f.span[1] > unread[1]);
    }
    // the status decorations for the diagram (docs/05): pure derivation from
    // the same findings; extension.ts posts them at onOverlay
    this.decorations = decosFromFindings(res.findings);
    this.treeStatus = statusIdsTree(decosFromFindings(res.findings, findingMessage));
    for (const f of res.findings) {
      const range = f.span
        ? new vscode.Range(doc.positionAt(f.span[0]), doc.positionAt(f.span[1]))
        : new vscode.Range(0, 0, 0, 1);
      const d = diag(
        range,
        findingMessage(f),
        f.severity === "error"
          ? vscode.DiagnosticSeverity.Error
          : vscode.DiagnosticSeverity.Warning
      );
      if (f.code) {
        d.code = f.code;
      }
      diags.push(d);
    }
    this.publish(this.buildOverlay(this.current, res.orphans), diags);
  }

  private buildOverlay(cfg: QuvmConfig, orphans: string[]): OverlayConfig {
    // pure (src/overlay.ts): the figure-capture script builds the same overlay
    const dut = cfg.dut?.name;
    return overlayOf(
      cfg,
      this.model && dut ? this.model.modules[dut] : undefined,
      this.uri ? vscode.workspace.asRelativePath(this.uri, false) : null,
      orphans,
      this.childConfigs // read by refresh() before the overlay is built
    );
  }

  /**
   * Reads each `subenvs[].config` child and records its agent names (docs/07 P3c).
   * The paths are relative to THIS config's directory, which is how QuickUVM
   * resolves them. An unreadable or invalid child contributes nothing rather than
   * failing the refresh — composition is edited incrementally, so a child that does
   * not parse yet is a normal intermediate state.
   */
  private async loadChildAgents(): Promise<void> {
    const subenvs = this.current.subenvs ?? [];
    const next: Record<string, string[]> = {};
    const nextCfg: Record<string, QuvmConfig> = {};
    const uris = new Set<string>();
    if (subenvs.length && this.uri) {
      const dir = vscode.Uri.joinPath(this.uri, "..");
      for (const sub of subenvs) {
        if (!sub.name || !sub.config) {
          continue;
        }
        try {
          const at = vscode.Uri.joinPath(dir, sub.config);
          uris.add(at.toString());
          const child = await vscode.workspace.openTextDocument(at);
          const parsed = blockConfig(child.getText());
          nextCfg[sub.name] = parsed;
          const names = (parsed.agents ?? [])
            .map((a) => a.name)
            .filter((n): n is string => Boolean(n));
          if (names.length) {
            next[sub.name] = names;
          }
        } catch {
          // missing/unparseable child: no endpoints from it (see the doc comment)
        }
      }
    }
    // an agent of a VIP is configured in the VIP's manifest: whether it sends, and
    // its sequences (what a test starts, D37), and when it drives its pins (on which
    // block's clock it can run)
    const agents: unknown = this.current.agents;
    for (const a of Array.isArray(agents) ? agents : []) {
      if (!this.uri || typeof a?.name !== "string" || typeof a.from_vip !== "string" || !a.from_vip) {
        continue;
      }
      try {
        const at = path.isAbsolute(a.from_vip)
          ? vscode.Uri.file(a.from_vip)
          : vscode.Uri.joinPath(this.uri, "..", a.from_vip);
        const manifest = Buffer.from(await vscode.workspace.fs.readFile(at)).toString("utf8");
        const own = vipAgentConfig(manifest, a.name);
        if (own) {
          nextCfg[vipKey(a.name)] = { agents: [{ ...own, ref_drive_skew: vipAgentDriveSkew(manifest, a.name) }] };
        }
      } catch {
        // no manifest there: the rules say what they assume
      }
    }
    this.childAgents = next;
    this.childConfigs = nextCfg;
    this.childUris = uris;
  }

  private publish(
    overlay: OverlayConfig | null,
    diags: vscode.Diagnostic[]
  ): void {
    void this.watchNamed();
    this.hasPublished = true;
    this.lastOverlay = overlay;
    this.diagnostics.clear();
    if (this.uri && diags.length) {
      this.diagnostics.set(this.uri, diags);
    }
    this.overlayEmitter.fire(overlay);
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    for (const d of [...this.disposables, ...this.named.values()]) {
      d.dispose();
    }
    this.overlayEmitter.dispose();
  }
}

/** The YAML quick-fixes of the findings that carry a `code` (docs/03): "update
 *  the width to N" on WIDTH_CODE, "let the testbench top drive the reset" on
 *  RESET_CODE, an agent's own names on AGENT_NAMES_CODE, its `block:` on
 *  AGENT_BLOCK_CODE. The diagram offers
 *  the same repairs through `StatusDeco.fixes`. */
export class ConfigFixProvider implements vscode.CodeActionProvider {
  static readonly metadata: vscode.CodeActionProviderMetadata = {
    providedCodeActionKinds: [vscode.CodeActionKind.QuickFix],
  };

  provideCodeActions(
    _doc: vscode.TextDocument,
    _range: vscode.Range,
    context: vscode.CodeActionContext
  ): vscode.CodeAction[] {
    const actions: vscode.CodeAction[] = [];
    for (const d of context.diagnostics) {
      const code = typeof d.code === "string" ? d.code : "";
      if (code.startsWith(`${RESET_CODE}:`)) {
        // `<repair>:<port>` — the port is everything after the SECOND colon
        const rest = code.slice(RESET_CODE.length + 1);
        const cut = rest.indexOf(":");
        const repair = cut < 0 ? "external" : rest.slice(0, cut);
        const port = cut < 0 ? rest : rest.slice(cut + 1);
        const fix = new vscode.CodeAction(
          repair === "clear"
            ? vscode.l10n.t("Declare no reset port (dut.reset: '')")
            : vscode.l10n.t(
                'Let the testbench top drive "{0}" (reset: {external: true})',
                port
              ),
          vscode.CodeActionKind.QuickFix
        );
        fix.diagnostics = [d];
        fix.isPreferred = true;
        fix.command = {
          command: "quickuvm.fixResetUndriven",
          title: fix.title,
          arguments: [port, repair],
        };
        actions.push(fix);
        continue;
      }
      if (code.startsWith(`${CLOCK_CODE}:`)) {
        const port = code.slice(CLOCK_CODE.length + 1);
        const fix = new vscode.CodeAction(
          vscode.l10n.t('Connect the clock to "{0}" (dut.clock)', port),
          vscode.CodeActionKind.QuickFix
        );
        fix.diagnostics = [d];
        fix.isPreferred = true;
        fix.command = { command: "quickuvm.fixClockPort", title: fix.title, arguments: [port] };
        actions.push(fix);
        continue;
      }
      if (code.startsWith(`${AGENT_NAMES_CODE}:`)) {
        const agent = code.slice(AGENT_NAMES_CODE.length + 1);
        const fix = new vscode.CodeAction(
          vscode.l10n.t('Give "{0}" an interface and a sequence item of its own', agent),
          vscode.CodeActionKind.QuickFix
        );
        fix.diagnostics = [d];
        fix.isPreferred = true;
        fix.command = { command: "quickuvm.giveAgentOwnNames", title: fix.title, arguments: [agent] };
        actions.push(fix);
        continue;
      }
      if (code.startsWith(`${AGENT_BLOCK_CODE}:`)) {
        const [, agent, block] = code.split(":");
        const fix = new vscode.CodeAction(
          block
            ? vscode.l10n.t('Take the clock: / reset: of "{0}" away', agent)
            : vscode.l10n.t('Run "{0}" on the bench\'s own clock (no block:)', agent),
          vscode.CodeActionKind.QuickFix
        );
        fix.diagnostics = [d];
        fix.isPreferred = true;
        fix.command = { command: "quickuvm.fixAgentBlock", title: fix.title, arguments: [agent, block] };
        actions.push(fix);
        continue;
      }
      if (!code.startsWith(`${WIDTH_CODE}:`)) {
        continue;
      }
      const [, agent, port, width] = code.split(":");
      const action = new vscode.CodeAction(
        vscode.l10n.t('Update width of "{0}" to {1}', port, width),
        vscode.CodeActionKind.QuickFix
      );
      action.diagnostics = [d];
      action.isPreferred = true;
      action.command = {
        command: "quickuvm.fixPortWidth",
        title: action.title,
        arguments: [agent, port, Number(width)],
      };
      actions.push(action);
    }
    return actions;
  }
}

// ------------------------------------------------------------------ utilities

function diag(
  range: vscode.Range,
  message: string,
  severity: vscode.DiagnosticSeverity
): vscode.Diagnostic {
  const d = new vscode.Diagnostic(range, message, severity);
  d.source = "quickuvm/config";
  return d;
}

/** `nameWhyText` (src/membernames.ts), localized: a finding's params, or a problem */
export function nameTakenMessage(p: Record<string, unknown>): string {
  const name = String(p.name);
  const by = String(p.by ?? "");
  const agent = String(p.agent ?? "");
  const kind = p.owner === "vseq" ? vscode.l10n.t("virtual sequence") : vscode.l10n.t("sequence");
  switch (p.why) {
    case "sequence":
      return vscode.l10n.t("The {1} \"{0}\" has a name that every generated sequence, or the test that starts it, has for something of its own: inside that class it is not the {1} — choose another name.", name, kind);
    case "test":
      return vscode.l10n.t("The test \"{0}\" has a name that every test has for something of its own (UVM's `uvm_component`, or the generated base test): inside the class it is not the test — choose another name.", name);
    case "started":
      return vscode.l10n.t("Test \"{1}\" cannot start the {2} \"{0}\": every test has a member of that name, so there it is not the {2} — give the sequence another name.", name, by, kind);
    case "handle":
      return vscode.l10n.t("Sequence \"{1}\" cannot start the sequence \"{0}\": the generated class, or the UVM library it imports, has something else of that name — give the sequence another name.", name, by);
    case "environment":
      if (p.owner === "subenv") {
        return by
          ? vscode.l10n.t("The block \"{0}\" has a name that the generated environment uses for agent \"{1}\" — choose another name.", name, by)
          : vscode.l10n.t("The block \"{0}\" has a name that the generated environment uses for something of its own — choose another name.", name);
      }
      return by
        ? p.of === "block"
          ? vscode.l10n.t("The scoreboard \"{0}\" has a name that the generated environment uses for block \"{1}\" — choose another name.", name, by)
          : vscode.l10n.t("The scoreboard \"{0}\" has a name that the generated environment uses for agent \"{1}\" — choose another name.", name, by)
        : vscode.l10n.t("The scoreboard \"{0}\" has a name that the generated environment uses for something of its own — choose another name.", name);
    case "agent":
      return vscode.l10n.t("An agent cannot be named \"{0}\": its configuration class would be `env_cfg`, which is a variable of the generated environment and tests — choose another name.", name);
    case "block":
      return vscode.l10n.t("An agent cannot be named \"{0}\": a block of the composition has that name, and `{0}.<port>` could mean either — choose another name.", name);
    case "item":
      return vscode.l10n.t("Agent \"{1}\" cannot have a port \"{0}\": the generated sequence item has something of its own by that name, which UVM or the bench uses. Rename the port in the design, or leave it out of the agent.", name, agent);
    case "port-type":
      return vscode.l10n.t("Port \"{0}\" of agent \"{1}\" has the name of the type of port \"{2}\", which the generated sequence item declares below it: there the name is the port and not the type.", name, agent, by);
    case "stepped":
      return vscode.l10n.t("Agent \"{1}\" cannot have a port \"{0}\" next to a sequence that sets one port of its item: the generated code names the item `tr` there.", name, agent);
    case "register":
      return vscode.l10n.t("`register_model.{1}`: \"{0}\" is a name that the generated classes, or UVM's components, have for something of their own, so there it is not the class — choose another name.", name, String(p.field));
    default:
      return vscode.l10n.t("A probe cannot be named \"{0}\": it is the clocking block of the generated probe interface — choose another name.", name);
  }
}

/** The localized message of a finding from the pure core (l10n stays here, D19). */
function findingMessage(f: Finding): string {
  const p = f.params;
  switch (f.kind) {
    case "dut-missing":
      return vscode.l10n.t(
        'Module "{0}" does not exist in the current design',
        String(p.module)
      );
    case "port-claimed":
      return vscode.l10n.t(
        'Port "{0}" already belongs to agent "{1}" — a pin belongs to a single agent',
        String(p.port),
        String(p.agent)
      );
    case "port-orphan":
      return vscode.l10n.t(
        'Port "{0}" no longer exists on module "{1}" — marked orphan, not deleted automatically',
        String(p.port),
        String(p.dut)
      );
    case "width-mismatch":
      return vscode.l10n.t(
        'Width of "{0}" is {1} in YAML, but {2} in the design',
        String(p.port),
        String(p.declared),
        String(p.expected)
      );
    case "ignored-and-mapped":
      return vscode.l10n.t(
        'Port "{0}" is both ignored and in agent "{1}"',
        String(p.port),
        String(p.agent)
      );
    case "sb-unknown-agent":
      return vscode.l10n.t(
        'Scoreboard "{0}": {1} names agent "{2}", which does not exist in this configuration',
        String(p.sb),
        String(p.field),
        String(p.agent)
      );
    case "latency-needs-monitor":
      return vscode.l10n.t(
        'Scoreboard "{0}" has `max_latency` and no monitor — quick-uvm refuses it: with one stream the expected and the actual value come from the same transaction, so there is no latency to measure. Give it a monitor, or remove the key.',
        String(p.sb)
      );
    case "items-unread": {
      const by =
        p.by === "sequence"
          ? vscode.l10n.t("it runs a library sequence (`sequence`)")
          : vscode.l10n.t("its virtual sequence (`vseq`) runs library sequences only");
      return p.composed
        ? vscode.l10n.t(
            'Test "{0}" starts no default sequence ({1}), and `num_items` is their count. As a bench of its own this block is refused by quick-uvm; inside its parent the default sequence sends the count of the first test that starts one. Write the count on such a test.',
            String(p.test),
            by
          )
        : vscode.l10n.t(
            'Test "{0}" starts no default sequence ({1}), and `num_items` is their count — quick-uvm refuses it. Remove the key: the length of a library sequence is its own count (of a nested one, its steps\').',
            String(p.test),
            by
          );
    }
    case "name-taken": {
      const why = nameTakenMessage(p);
      return p.old
        ? vscode.l10n.t("{0} (quick-uvm 1.13.0 refuses the configuration; an older one generates it, and not every simulator compiles the result.)", why)
        : p.composed
          ? vscode.l10n.t("{0} (The bench that composes this block does not generate the block's tests: only the block's own bench is refused.)", why)
          : why;
    }
    case "knob-refused":
      return knobWhy(p as unknown as KnobProblem, vscode.l10n);
    case "knobs-version":
      return knobsNeedWhy(p.version === undefined ? null : String(p.version), vscode.l10n);
    case "clock-late": {
      const why = p.finer
        ? vscode.l10n.t("Clock \"{0}\": agent \"{1}\" drives its pins {2}% of a period after the edge, and in whole {3} that is the full period of {4}: the pins would change on the next edge, and the DUT would take them one clock late. Give the clock a smaller `drive_offset_pct`, or write it in {5} (a period of 1000 times as many).", String(p.clock), String(p.agent), String(p.pct), String(p.unit), String(p.period), String(p.finer))
        : vscode.l10n.t("Clock \"{0}\": agent \"{1}\" drives its pins {2}% of a period after the edge, and in whole {3} that is the full period of {4}: the pins would change on the next edge, and the DUT would take them one clock late. Give the clock a smaller `drive_offset_pct`.", String(p.clock), String(p.agent), String(p.pct), String(p.unit), String(p.period));
      return p.old ? vscode.l10n.t("{0} (quick-uvm 1.13.0 refuses the configuration; an older one generates it.)", why) : why;
    }
    case "coverage-dead": {
      const why = p.why === "vip"
        ? vscode.l10n.t("The coverpoints of agent \"{0}\" would not be generated: the agent comes from a VIP, and its collector is the VIP's own class. Write them in the VIP's configuration, and only the agent's name here.", String(p.name))
        : vscode.l10n.t("Probe \"{0}\" cannot have coverage: a selftest has no DUT to look into, so the probe's monitor would get no interface and the run would stop at its start. Remove `coverage`, or probe the bench of the DUT.", String(p.name));
      return p.old ? vscode.l10n.t("{0} (quick-uvm 1.13.0 refuses the configuration; an older one generates it.)", why) : why;
    }
    case "port-refused": {
      const port = String(p.port);
      const line = vscode.l10n.t("an inout is a line the DUT drives too: it can read z or x");
      switch (p.key) {
        case "name":
          return vscode.l10n.t(
            'Agent "{0}": a port named "{1}" — the generated interface has that name already (its clock, or its clocking block), and quick-uvm refuses the configuration. Remove or rename the port.',
            String(p.agent),
            port
          );
        case "open_drain":
          return vscode.l10n.t(
            'Port "{0}" of agent "{1}" sets `open_drain`, which says how the bench drives a shared line — quick-uvm refuses it on an input and on an output. Remove the key.',
            port,
            String(p.agent)
          );
        case "pullup":
          return vscode.l10n.t(
            'Port "{0}" of agent "{1}" sets `pullup`, and an input of the DUT is driven at all times — quick-uvm refuses it. Remove the key.',
            port,
            String(p.agent)
          );
        case "dut-clock":
          return vscode.l10n.t(
            'Port "{0}" of agent "{1}" is also the DUT\'s clock port: the testbench top drives it from the clock it generates and would connect it twice — the bench does not elaborate. Remove the port from the agent, or correct dut.clock.',
            port,
            String(p.agent)
          );
        case "reset-held":
          return vscode.l10n.t(
            'Agent "{1}" drives the active-low reset "{0}", and `{2}: false` keeps the field at 0: the first item cannot be randomized with the reset released, and the DUT never leaves reset. Remove the key, or let the testbench top drive the reset (take the port out of the agent).',
            port,
            String(p.agent),
            String(p.by)
          );
        case "not-random":
          return vscode.l10n.t(
            'Port "{0}" of agent "{1}" has a constraint and is not randomized (an output is sampled; `randomize: false`) — quick-uvm refuses it. Remove the constraint, or randomize the port.',
            port,
            String(p.agent)
          );
        case "constraint":
          return vscode.l10n.t(
            'The constraint of the inout port "{0}" of agent "{1}" names the line itself, which is sampled, not random — quick-uvm refuses it. Constrain `{0}_o` (the value driven) or `{0}_oe` (whether it is driven).',
            port,
            String(p.agent)
          );
        default:
          return vscode.l10n.t(
            'Port "{0}" of agent "{1}" sets `{2}` — {3}, and quick-uvm refuses a symbolic type there. Remove the key.',
            port,
            String(p.agent),
            String(p.key),
            line
          );
      }
    }
    case "clock-period":
      if (p.finer && p.shared) {
        return vscode.l10n.t(
          'Clock "{0}": a period of 1 {1} has no half — the bench runs in whole {1}, and the simulation hangs at time 0. Write the same clock as `period: 1000, unit: {2}`, and the other clocks of the composition in {2} too: they share one unit.',
          String(p.clock),
          String(p.unit),
          String(p.finer)
        );
      }
      return p.finer
        ? vscode.l10n.t(
            'Clock "{0}": a period of 1 {1} has no half — the bench runs in whole {1}, and the simulation hangs at time 0. Write the same clock as `period: 1000, unit: {2}`.',
            String(p.clock),
            String(p.unit),
            String(p.finer)
          )
        : vscode.l10n.t(
            'Clock "{0}": a period of 1 {1} has no half — the bench runs in whole {1}, and the simulation hangs at time 0. Give it a longer period.',
            String(p.clock),
            String(p.unit)
          );
    case "dut-clock-unlisted":
      return vscode.l10n.t(
        'dut.clock is "{0}", which is not one of the clock domains ({1}) — quick-uvm refuses it: under a list every clock is connected to the DUT port of its own name, and this one would be left unconnected. Name a listed clock, or give a domain the port\'s name.',
        String(p.port),
        String(p.listed)
      );
    case "clock-no-port":
      return p.list
        ? vscode.l10n.t(
            'Clock domain "{0}" is connected to the DUT port of its own name, and "{1}" has no such port — the bench does not elaborate with the real DUT. Rename the domain to a clock port of the DUT, or remove it.',
            String(p.port),
            String(p.dut)
          )
        : vscode.l10n.t(
            'The clock is connected to the DUT port "{0}" (dut.clock), and "{1}" has no such port — the bench does not elaborate with the real DUT.',
            String(p.port),
            String(p.dut)
          );
    case "cov-unknown-agent":
      return vscode.l10n.t(
        'Coverage names agent "{0}", which does not exist in this configuration',
        String(p.agent)
      );
    case "coverpoint-refused":
      return p.why === "needs-bins"
        ? vscode.l10n.t("Coverpoint \"{0}\" of agent \"{1}\" has no bins: the field has {2} bits, and quick-uvm writes automatic bins only for a single bit and for an enumeration — it refuses the configuration. Add a bin.", String(p.field), String(p.agent), String(p.bits))
        : p.why === "range"
          ? vscode.l10n.t("Coverpoint \"{0}\" of agent \"{1}\": bin \"{2}\" has the value {3}, which does not fit {4} bit(s) — quick-uvm refuses the configuration.", String(p.field), String(p.agent), String(p.bin), String(p.value), String(p.bits))
          : vscode.l10n.t("Coverpoint \"{0}\" of agent \"{1}\": bin \"{2}\" has the value {3}, which is none of the enumeration's — quick-uvm refuses the configuration.", String(p.field), String(p.agent), String(p.bin), String(p.value));
    case "waived-bench-net":
      return p.net === "clock"
        ? vscode.l10n.t("Port \"{0}\" is waived (dut.unverified_ports), and it is a clock of the bench: the bench drives it, so there is nothing to waive — quick-uvm refuses the configuration.", String(p.port))
        : vscode.l10n.t("Port \"{0}\" is waived (dut.unverified_ports), and it is a reset of the bench: the bench drives it, so there is nothing to waive — quick-uvm refuses the configuration.", String(p.port));
    case "type-width":
      return vscode.l10n.t(
        'Port "{0}": its type `{1}` is {2} bit(s) and its width is {3}. quick-uvm 1.13.0 refuses the configuration (an older one loses bits between the pins and the field) — correct one of the two.',
        String(p.port),
        String(p.type),
        String(p.bits),
        String(p.width)
      );
    case "port-direction":
      return p.dir === "inout"
        ? vscode.l10n.t("Port \"{0}\" of agent \"{1}\" is bidirectional in the design (`inout`), and the agent has it under `{2}` — move it to `inouts`.", String(p.port), String(p.agent), String(p.side))
        : p.side === "inputs"
          ? vscode.l10n.t("Port \"{0}\" is an output of the design, and agent \"{1}\" has it under `inputs`, the pins the bench drives — move it to `outputs`.", String(p.port), String(p.agent))
          : vscode.l10n.t("Port \"{0}\" is an input of the design, and agent \"{1}\" has it under `outputs`, the pins the bench only samples: nothing drives it — move it to `inputs`.", String(p.port), String(p.agent));
    case "bus-agent":
      switch (p.why) {
        case "unknown":
          return vscode.l10n.t("The register model names the bus agent \"{0}\", which does not exist in this configuration — quick-uvm refuses the configuration.", String(p.agent));
        case "responder":
          return vscode.l10n.t("The register model's bus agent \"{0}\" is a responder: its sequencer is owned by its responder sequence — quick-uvm refuses the configuration.", String(p.agent));
        case "replicated":
          return vscode.l10n.t("The register model's bus agent \"{0}\" is replicated: it has one sequencer per replica, and the register model one map — quick-uvm refuses the configuration.", String(p.agent));
        default:
          return vscode.l10n.t("The register model's bus agent \"{0}\" is passive: it has no sequencer, and the register model needs one in every test. Make it active, or choose another bus agent.", String(p.agent));
      }
    case "passive-responder":
      return vscode.l10n.t("Agent \"{0}\" is a responder and passive: a responder drives its responses — quick-uvm refuses the configuration. Make it active, or make it an initiator.", String(p.agent));
    case "clock-source":
      return p.why === "none-left"
        ? vscode.l10n.t("Clock \"{0}\" is an output of the DUT (`source: dut`), and the testbench would drive no clock at all — quick-uvm refuses the configuration. Declare the DUT's output as a clock domain of its own, next to the clock the testbench drives.", String(p.clock))
        : p.why === "own-input"
          ? vscode.l10n.t("Clock \"{0}\" is the DUT's own clock input (dut.clock), so the DUT cannot be its source — quick-uvm refuses the configuration.", String(p.clock))
          : vscode.l10n.t("Clock \"{0}\" is an output of the DUT (`source: dut`), and the reset \"{1}\" is released on it: the DUT drives that clock only once it is out of reset — quick-uvm refuses the configuration.", String(p.clock), String(p.reset));
    case "enum-refused":
      return p.why === "width"
        ? vscode.l10n.t("The enumeration of port \"{0}\" (agent \"{1}\"): {2}={3} does not fit {4} bit(s) — quick-uvm refuses the configuration.", String(p.port), String(p.agent), String(p.label), String(p.value), String(p.bits))
        : vscode.l10n.t("The enumeration of port \"{0}\" (agent \"{1}\"): {2} and {3} are both {4} — quick-uvm refuses the configuration.", String(p.port), String(p.agent), String(p.other), String(p.label), String(p.value));
    case "scoreboard-port":
      return p.field === "match_key"
        ? vscode.l10n.t("Scoreboard \"{0}\": the match key \"{1}\" is no port of the monitor agent \"{2}\" that can tag a response (a plain port of at most 64 bits) — quick-uvm refuses the configuration.", String(p.sb), String(p.port), String(p.agent))
        : vscode.l10n.t("Scoreboard \"{0}\": the window closes on \"{1}\", which is no 1-bit output of the source agent \"{2}\" — quick-uvm refuses the configuration.", String(p.sb), String(p.port), String(p.agent));
    case "constraint-suspect":
      return p.why === "bracket"
        ? vscode.l10n.t("The constraint of port \"{0}\" (agent \"{1}\") has a \"{2}\" with no partner. quick-uvm copies the text into the sequence item, and the bench would not compile.", String(p.port), String(p.agent), String(p.what))
        : vscode.l10n.t("The constraint of port \"{0}\" (agent \"{1}\") names \"{2}\", which is no field of the agent and nothing else this configuration knows. quick-uvm copies the text into the sequence item: unless you declare that name there, the bench does not compile.", String(p.port), String(p.agent), String(p.what));
    case "sequence-unusable": {
      const reason = ((): string => {
        switch (String(p.why)) {
          case "unknown-agent":
            return vscode.l10n.t("the agent does not exist in this configuration");
          case "unknown-sequence":
            return vscode.l10n.t("the agent has no sequence of that name");
          case "passive":
            return vscode.l10n.t("a passive agent builds no sequencer");
          case "responder":
            return vscode.l10n.t("a responder's sequencer is owned by its responder sequence");
          case "multi-instance":
            return vscode.l10n.t(
              "a replicated or multi-instance agent runs its default sequence on every instance"
            );
          case "count-on-nested":
            return vscode.l10n.t("a nested sequence has no item count to override");
          case "nested-count":
            return vscode.l10n.t("a nested sequence runs its steps once and has no item count — set it on its steps");
          case "field":
            return vscode.l10n.t(
              'it steps "{0}", which is not a plain, randomizable input port without enum or constraint',
              String(p.detail ?? "")
            );
          case "step":
            return vscode.l10n.t('its step "{0}" is not a plain sequence of the agent', String(p.detail ?? ""));
          default:
            return vscode.l10n.t("a nested sequence needs at least one step");
        }
      })();
      return p.what === "test"
        ? vscode.l10n.t(
            'Test "{0}" runs sequence "{1}" of agent "{2}": {3} — quick-uvm refuses it',
            String(p.owner),
            String(p.sequence),
            String(p.agent),
            reason
          )
        : p.what === "vseq"
          ? vscode.l10n.t(
              'Virtual sequence "{0}" starts "{1}" on agent "{2}": {3} — quick-uvm refuses it',
              String(p.owner),
              String(p.sequence),
              String(p.agent),
              reason
            )
          : vscode.l10n.t(
              'Sequence "{0}" of agent "{1}": {2} — quick-uvm refuses it',
              String(p.owner),
              String(p.agent),
              reason
            );
    }
    case "enum-clash":
      if (p.composed) {
        return vscode.l10n.t(
          'The enum of port "{0}" (agent "{1}") declares {2}, and so does the enum of port "{3}" (agent "{4}"). Composed into its parent bench each agent has its own package, and this compiles; generated as a bench of its own, this configuration puts both into one package, where a value name can exist once, and quick-uvm refuses it.',
          String(p.port),
          String(p.agent),
          String(p.values),
          String(p.otherPort),
          String(p.otherAgent)
        );
      }
      return vscode.l10n.t(
        'The enum of port "{0}" (agent "{1}") declares {2}, and so does the enum of port "{3}" (agent "{4}"): both are generated into one package, where a value name can exist once — quick-uvm refuses the configuration. Rename the values on one side (a prefix is enough).',
        String(p.port),
        String(p.agent),
        String(p.values),
        String(p.otherPort),
        String(p.otherAgent)
      );
    case "agent-name-shared":
      if (p.field === "name") {
        return vscode.l10n.t(
          'Agents "{0}" and "{1}" have names that differ only by letter case: where the file system ignores case (Windows, macOS) their generated files would be one set, and quick-uvm refuses the configuration on every platform. Rename one of them.',
          String(p.otherAgent),
          String(p.agent)
        );
      }
      if (p.caseOnly) {
        return p.field === "interface"
          ? vscode.l10n.t(
              'Agents "{0}" and "{1}" name the interface "{2}" and "{3}", which differ only by letter case: where the file system ignores case (Windows, macOS) the two would be one file, and quick-uvm refuses the configuration on every platform. Name them apart.',
              String(p.otherAgent),
              String(p.agent),
              String(p.otherName),
              String(p.name)
            )
          : vscode.l10n.t(
              'Agents "{0}" and "{1}" name the sequence item "{2}" and "{3}", which differ only by letter case: where the file system ignores case (Windows, macOS) the two would be one file, and quick-uvm refuses the configuration on every platform. Name them apart.',
              String(p.otherAgent),
              String(p.agent),
              String(p.otherName),
              String(p.name)
            );
      }
      if (p.field === "interface") {
        return p.blocked
          ? vscode.l10n.t(
              'Agents "{0}" and "{1}" both name the interface "{2}": the two would be one generated file, {2}.sv, and quick-uvm refuses the configuration. Name them apart in the YAML.',
              String(p.otherAgent),
              String(p.agent),
              String(p.name)
            )
          : vscode.l10n.t(
              'Agents "{0}" and "{1}" both name the interface "{2}": the two would be one generated file, {2}.sv, and quick-uvm refuses the configuration. Give "{3}" a name of its own (quick fix), or name them apart in the YAML.',
              String(p.otherAgent),
              String(p.agent),
              String(p.name),
              String(p.repair)
            );
      }
      return p.blocked
        ? vscode.l10n.t(
            'Agents "{0}" and "{1}" both name the sequence item "{2}": the two would be one generated file, {2}.svh, and quick-uvm refuses the configuration. Name them apart in the YAML.',
            String(p.otherAgent),
            String(p.agent),
            String(p.name)
          )
        : vscode.l10n.t(
            'Agents "{0}" and "{1}" both name the sequence item "{2}": the two would be one generated file, {2}.svh, and quick-uvm refuses the configuration. Give "{3}" a name of its own (quick fix), or name them apart in the YAML.',
            String(p.otherAgent),
            String(p.agent),
            String(p.name),
            String(p.repair)
          );
    case "analysis-not-mapping": {
      const what =
        p.what === "empty-string"
          ? vscode.l10n.t("an empty string (\"\")")
          : p.what === "empty-list"
            ? vscode.l10n.t("an empty list ([])")
            : p.what === "list"
              ? vscode.l10n.t("a list")
              : p.what === "string"
                ? vscode.l10n.t("a text")
                : vscode.l10n.t("a value");
      return vscode.l10n.t(
        "`analysis:` is {0}, not a mapping: quick-uvm refuses the configuration. Write it as a mapping — `analysis: {}` declares the components one by one (none yet) — or remove the key for the components quick-uvm infers where it can (on an ordinary bench, a scoreboard and a coverage collector on the first agent).",
        what
      );
    }
    case "replicas-packaged":
      return p.where === "composed"
        ? vscode.l10n.t("Agent \"{0}\" has `replicas` / `instances`, and another bench composes this block: a composition carries one interface per block agent, whatever the block's own layout. quick-uvm refuses the parent. Take the replicas away, or do not compose this block.", String(p.agent))
        : vscode.l10n.t("Agent \"{0}\" has `replicas` / `instances` on a packaged bench: the packaged env package does not carry the per-replica components. quick-uvm refuses it. Switch the layout to flat, or take the replicas away.", String(p.agent));
    case "replicas-refused":
      switch (p.why) {
        case "several":
          return vscode.l10n.t("Agent \"{0}\" has `replicas`, and so does another agent: at most one agent of a bench may use `replicas`. quick-uvm refuses the configuration.", String(p.agent));
        case "not-sole":
          return vscode.l10n.t("Agent \"{0}\" has `replicas`, and the bench has other agents: a replicated agent must be the bench's only agent (the shared vectored DUT is not composed with other agents yet). quick-uvm refuses the configuration. Take the replicas away, or the other agents.", String(p.agent));
        case "no-reset":
          return vscode.l10n.t("Agent \"{0}\" has `replicas`, and the DUT has no reset port (or is combinational): a shared vectored DUT binds the testbench top's reset net. quick-uvm refuses the configuration. Take the replicas away, or give the DUT a reset port the top drives.", String(p.agent));
        case "domains":
          return vscode.l10n.t("Agent \"{0}\" has `replicas`, and the bench declares `clock:` / `reset:` lists: the shared-DUT array has one domain. quick-uvm refuses the configuration.", String(p.agent));
        case "reset":
          return vscode.l10n.t("Agent \"{0}\" has `replicas`, and the testbench top does not drive the reset: a shared vectored DUT binds the top's reset net. quick-uvm refuses the configuration. Give the bench `reset: {external: true}`.", String(p.agent));
        case "inouts":
          return vscode.l10n.t("Agent \"{0}\" has `replicas` and `inouts`: quick-uvm does not support the two together yet, and refuses the configuration.", String(p.agent));
        case "coverage":
          return vscode.l10n.t("Agent \"{0}\" has `replicas`, and the bench declares `analysis.coverage`: quick-uvm does not wire coverage next to replicas yet, and refuses the configuration.", String(p.agent));
        case "scoreboard":
          return vscode.l10n.t("Agent \"{0}\" has `replicas`, and a scoreboard is not a plain single-stream one (a monitor, a window, a match, a match_key or a max_latency): quick-uvm refuses the configuration.", String(p.agent));
        default:
          return vscode.l10n.t("Agent \"{0}\" has `replicas`, and the bench has other agents: a replicated agent must be the bench's only agent (the shared vectored DUT is not composed with other agents yet). quick-uvm refuses the configuration. Take the replicas away, or the other agents.", String(p.agent));
      }
    case "reset-port-refused":
      switch (p.why) {
        case "not-input":
          return vscode.l10n.t("Agent \"{0}\": `reset_port` is not one of its input ports. quick-uvm refuses the configuration.", String(p.agent));
        case "external":
          return vscode.l10n.t("Agent \"{0}\" drives the reset through `reset_port`, and `reset: {external: true}` says the testbench top drives it: quick-uvm refuses the configuration. Remove the agent's `reset_port` (the top drives the reset), or remove `external: true` and name that port in `dut.reset` (the agent drives it).", String(p.agent));
        case "lists":
          return vscode.l10n.t("Agent \"{0}\" has `reset_port`, and the bench declares `clock:` / `reset:` lists: quick-uvm does not support the two together yet, and refuses the configuration.", String(p.agent));
        case "active-low":
          return vscode.l10n.t("Agent \"{0}\" has `reset_port_active_low` without `reset_port`: quick-uvm refuses the configuration.", String(p.agent));
        default:
          return vscode.l10n.t("Agent \"{0}\": `reset_port` is not one of its input ports. quick-uvm refuses the configuration.", String(p.agent));
      }
    case "agent-block-refused": {
      const [agent, block] = [String(p.agent), String(p.block)];
      switch (p.why as AgentBlockWhy) {
        case "no-composition":
          return vscode.l10n.t("Agent \"{0}\" names a composed block (`block: {1}`), and this bench composes none: quick-uvm refuses the configuration. Remove the key.", agent, block);
        case "unknown":
        default: // (`reset-port` is a finding of its own)
          return vscode.l10n.t("Agent \"{0}\" names the block \"{1}\" (`block:`), and no composed block has that name: quick-uvm refuses the configuration. Name one of `subenvs`, or remove the key (the agent then runs on the top's clock).", agent, block);
        case "domains":
          return vscode.l10n.t("Agent \"{0}\" has `block: {1}`, which says which clock and reset it runs on, and a `clock:` / `reset:` of its own: quick-uvm refuses the two together. Remove the `clock:` / `reset:`.", agent, block);
        case "nested":
          return vscode.l10n.t("Agent \"{0}\" cannot run on block \"{1}\" (`block:`), which is a composition itself and has no single clock or reset: quick-uvm refuses the configuration. Name a block that is no composition, or remove the key.", agent, block);
        case "combinational":
          return vscode.l10n.t("Agent \"{0}\" cannot run on block \"{1}\" (`block:`), which is combinational and has no clock or reset of its own: quick-uvm refuses the configuration. Remove the key: the agent then runs on the top's clock, as the block does.", agent, block);
        case "own-reset":
          return vscode.l10n.t("Agent \"{0}\" cannot run on block \"{1}\" (`block:`): one of the block's own agents drives its reset \"{2}\", so the testbench top has none to give, and quick-uvm refuses the configuration. Remove the port from that agent in the block's configuration, with its `reset_port:` and an `external: false` under `reset:` where they are written (the top then drives the reset), or remove the key.", agent, block, String(p.port));
        case "vip-late":
        case "late": {
          const why = p.why === "vip-late" ? vscode.l10n.t("Agent \"{0}\" cannot run on block \"{1}\" (`block:`): its VIP drives the pins {2} {3} after the clock edge, and the block's clock has a period of {4} {3}, so they would change a clock late or more. Generate the VIP again for a clock like the block's, with the delay inside its period, or remove the key.", agent, block, String(p.skew), String(p.unit), String(p.period)) : vscode.l10n.t("On the clock of block \"{1}\" (`block:`) agent \"{0}\" drives its pins {2}% of a period after the edge, and in whole {3} that is the full period of {4}: the pins would change on the next edge, and the DUT would take them one clock late. Give the block's clock a smaller `drive_offset_pct`.", agent, block, String(p.pct), String(p.unit), String(p.period));
          return p.old ? vscode.l10n.t("{0} (quick-uvm 1.13.0 refuses the configuration; an older one generates it.)", why) : why;
        }
      }
    }
    case "composition-refused": {
      const names = String(p.names ?? "");
      if (p.what === "idle") {
        return vscode.l10n.t("quick-uvm refuses this composition: `auto_virtual_sequences: false` leaves {0} with nothing to start \u2014 a test that names no `vseq:` / `sequence:` starts the first boundary agent's default sequence, and this top has no active one. Name the top's own virtual sequence on the test (`vseq: <top>_vseq`, the composed blocks' stimulus), or leave the automatic sequence on.", names);
      }
      if (p.what === "reset-port") {
        return p.block
          ? vscode.l10n.t("quick-uvm refuses this composition: the boundary agent \"{0}\" has a port named \"{1}\", the reset of block \"{2}\" (`block: {2}`), which its interface takes as an input — the interface would declare it twice. Rename or remove the port.", names, String(p.port), String(p.block))
          : vscode.l10n.t("quick-uvm refuses this composition: the boundary agent \"{0}\" has a port named \"{1}\", the name of the reset the top generates for its boundary agents (released once the clocked blocks are out of theirs), which its interface takes as an input — the interface would declare it twice. Rename or remove the port.", names, String(p.port));
      }
      if (p.what === "block-reset") {
        return vscode.l10n.t(
          'The DUT of block "{0}" is never reset: its reset "{1}" is a port of agent "{2}", which is passive, and no connection feeds it. Remove the port from the agent in the block\'s configuration (the testbench top then generates the reset, unless `external: false` is written there), or connect {0}.{1}.',
          String(p.block),
          String(p.port),
          names
        );
      }
      if (p.what === "block-reset-output") {
        return vscode.l10n.t(
          'The DUT of block "{0}" is never reset: agent "{2}" has its reset "{1}" under `outputs`, the pins the bench only samples. Remove the port from the agent in the block\'s configuration (the testbench top then generates the reset), or move it to `inputs`.',
          String(p.block),
          String(p.port),
          names
        );
      }
      if (p.what === "block-no-agent") {
        return vscode.l10n.t("Block \"{0}\" has no agent yet, and quick-uvm refuses the composition. Open {1}, the block's own configuration, and add an agent.", String(p.block), names);
      }
      if (p.what === "block-probes") {
        return vscode.l10n.t("quick-uvm refuses this composition: the configuration of block \"{0}\" has probes ({1}), and the top of a composition connects no probe interface. Keep the probes in a configuration of the block's own bench, and compose one without them.", String(p.block), names);
      }
      if (p.what === "vseq-name") {
        return vscode.l10n.t("quick-uvm refuses this composition: the virtual sequence \"{0}\" is named like another generated file of the composition (a test, a class of the top's, a boundary agent's or a block's, or a block's own virtual sequence). The whole composition is generated into one folder and compiled into one name space: give it a name of its own.", names);
      }
      const [top, blocks] = names.split(", ");
      return vscode.l10n.t("quick-uvm refuses this composition: the top's clock is in `{0}` and its clocked blocks' in `{1}`. The top's own `clk` \u2014 the clock of its boundary agents and of any combinational block \u2014 is generated from the top's `clock:` under the blocks' -timescale, where its period would be read in the wrong unit. Give the top its clock in `{1}`.", top ?? "", blocks ?? "");
    }
    case "probes-composed":
      return vscode.l10n.t("This block has probes ({0}), and another bench composes it: quick-uvm refuses that composition, because its top connects no probe interface. The block's own bench is not affected. Keep the probes in a separate configuration of this block, and compose one without them.", String(p.probes));
    case "reset-undriven":
      if (p.why === "passive") {
        return vscode.l10n.t(
          'Reset "{0}" is a port of agent "{1}", and every agent of this bench is passive — nothing drives it, and quick-uvm refuses the configuration. Remove the port from the agent (the testbench top then generates the reset, unless `external: false` is written), or make the agent active.',
          String(p.port),
          String(p.agent)
        );
      }
      if (p.why === "beside") {
        return vscode.l10n.t(
          'Reset "{0}" is a port of agent "{1}", which is passive: it only watches, the testbench top leaves the reset to it, and nothing drives it — the DUT is never reset. Remove the port from the agent (the top then generates the reset, unless `external: false` is written), or make the agent active.',
          String(p.port),
          String(p.agent)
        );
      }
      if (p.why === "output") {
        return vscode.l10n.t(
          'Reset "{0}" is an input of the DUT, and agent "{1}" has it under `outputs`, the pins the bench only samples: the testbench top leaves the reset to the agent, and nothing drives it. Move it to `inputs`, or remove it from the agent (the top then generates the reset).',
          String(p.port),
          String(p.agent)
        );
      }
      if (p.repair === "clear") {
        return p.why === "reset-port"
          ? vscode.l10n.t(
              'dut.reset names "{0}", which nobody drives: an agent drives the reset through `reset_port`, and quick-uvm refuses the configuration. Clear dut.reset (quick fix), or name the port that agent drives.',
              String(p.port)
            )
          : vscode.l10n.t(
              'dut.reset names "{0}", which is not a port of the DUT — the bench cannot connect it (tb_top would, and the bench would not elaborate). Clear dut.reset (quick fix) if the DUT has no reset port, or correct the name.',
              String(p.port)
            );
      }
      return vscode.l10n.t(
        'Reset "{0}" is driven by nobody: `reset: {external: false}` says an agent drives it, but no agent declares it — quick-uvm refuses the configuration. Let the testbench top drive it (quick fix), or clear dut.reset if the DUT has no reset port.',
        String(p.port)
      );
  }
}
