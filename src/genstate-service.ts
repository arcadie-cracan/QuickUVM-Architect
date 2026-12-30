// Host service for the "not generated" / "stale" decoration (docs/07 line 1):
// - runs `quick-uvm manifest -c <yaml>` (QuickUVM >= 1.1.0) for the element → files
//   map, CACHED and re-run only on config change (the file list only changes then);
// - checks those files' EXISTENCE in-process on every recompute (cheap, no
//   subprocess) -> `missing`;
// - asks `quick-uvm status` which of them a generation would CHANGE -> `stale`. It is
//   the generator's own comparison of the disk with the saved configuration, so it
//   needs no memory of who generated and when. About as slow as the manifest (a
//   Python start), so it runs only when something it reads has changed: the saved
//   configuration, a composed block's, or a generated file (`signature`);
// - recomputes on config change, generate completion, and output-dir file changes
//   (a debounced watcher, so manual deletes/regens are picked up too).

import { createHash } from "crypto";
import * as path from "path";
import * as vscode from "vscode";
import { invokeQuickUvm } from "./generate";
import {
  changedFiles,
  classify,
  configurationFile,
  declaredElements,
  ElementStates,
  librarySequenceKeys,
  Manifest,
  primaryFile,
  scopedFilesFor,
  withTestOwners,
} from "./genstate";
import { ownedFilesFor } from "./genstate";
import { testsOf } from "./teststart";
import type { QuvmConfig } from "./quickuvm";

export class GenStateService implements vscode.Disposable {
  private _states: ElementStates = { unsaved: new Set(), missing: new Set(), stale: new Set() };
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  private config: vscode.Uri | undefined;
  private manifest: Manifest | undefined; // cached; refreshed on config change
  private outDirAbs: string | undefined;
  private watcher: vscode.FileSystemWatcher | undefined;
  /** the folder the watcher is on: the setting can change */
  private watched: string | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** the files a generation would change, as `quick-uvm status` last said */
  private changed: ReadonlySet<string> = new Set();
  /** what that answer (or the one on its way) was about; "" = ask again */
  private asked = "";
  /** the agents' library sequences (`classify`) */
  private sequences: ReadonlySet<string> = new Set();
  /** the composed blocks' configurations, which `status` reads too */
  private blocks: vscode.Uri[] = [];
  /** the elements the IN-MEMORY config declares. The manifest is produced from the
   *  file on DISK, so between an edit and its save it does not know about a
   *  just-added component; this is what lets its badge appear immediately. */
  private declared: string[] = [];
  /** the manifest's files that exist on disk, as of the last `recompute` — the
   *  card's ✓/○ flags come from HERE, not from the manifest's snapshot */
  private present: Set<string> | undefined;

  constructor(private readonly log: vscode.OutputChannel) {}

  get unsaved(): ReadonlySet<string> {
    return this._states.unsaved;
  }
  get missing(): ReadonlySet<string> {
    return this._states.missing;
  }
  get stale(): ReadonlySet<string> {
    return this._states.stale;
  }

  /** docs/07 line 2 — the output files to regenerate for one element (`agent:cmd`,
   *  `sb:sbd`, `probes`, `vsqr`): its OWN files plus the `aggregate` co-regen set.
   *  Appending the aggregates always is the safe default — any structural change
   *  (add/remove/rename) needs them, and they are a handful of cheap files. `null`
   *  if the manifest is unavailable or the element is unknown. */
  scopedFiles(nodeId: string): string[] | null {
    return this.manifest ? scopedFilesFor(this.manifest, nodeId) : null;
  }

  /** docs/08 R15 — the files an element owns, with their on-disk flags; null when
   *  the manifest is unavailable (the card then says so, instead of "none"). The
   *  flags are the LIVE ones of the last recompute (the output-dir watcher keeps
   *  them current), not the manifest's snapshot */
  filesFor(nodeId: string): { file: string; exists: boolean }[] | null {
    if (!this.manifest) {
      return null;
    }
    const present = this.present;
    return ownedFilesFor(this.manifest, nodeId).map((f) =>
      present ? { file: f.file, exists: present.has(f.file) } : f
    );
  }

  get hasManifest(): boolean {
    return Boolean(this.manifest);
  }

  /** docs/08 R20 — read by the trace: the cached manifest, the output dir, the files on disk */
  get currentManifest(): Manifest | undefined {
    return this.manifest;
  }

  get outDir(): string | undefined {
    return this.outDirAbs;
  }

  get presentFiles(): ReadonlySet<string> | undefined {
    return this.present;
  }

  /** The absolute path of the representative file to OPEN for an element (2.3),
   *  or null if unavailable. */
  primaryFilePath(nodeId: string): string | null {
    if (!this.manifest || !this.outDirAbs) {
      return null;
    }
    const f = primaryFile(this.manifest, nodeId);
    return f ? path.join(this.outDirAbs, f) : null;
  }

  /** Where an element's configuration is written, and whether the file is there. */
  configurationFile(nodeId: string): { 
    path: string;
    section: string;
    exists: boolean;
  } | null {
    if (!this.manifest || !this.outDirAbs) {
      return null;
    }
    const f = configurationFile(this.manifest, nodeId);
    return f && {
      path: path.join(this.outDirAbs, f.file),
      section: f.section,
      exists: this.present?.has(f.file) ?? false,
    };
  }

  /** The config changed (or first load): re-run the manifest, then recompute. */
  async refresh(
    configUri: vscode.Uri | undefined,
    config?: QuvmConfig
  ): Promise<void> {
    if (configUri?.toString() !== this.config?.toString()) {
      this.manifest = undefined; // another bench's files say nothing about this one
      this.changed = new Set();
      this.asked = "";
    }
    this.config = configUri;
    this.declared = config ? declaredElements(config) : [];
    this.sequences = config ? librarySequenceKeys(config) : new Set();
    this.blocks = configUri ? blockUris(configUri, config) : [];
    if (!configUri) {
      this.manifest = undefined;
      this.set({ unsaved: new Set(), missing: new Set(), stale: new Set() });
      return;
    }
    const root = vscode.workspace.workspaceFolders?.[0];
    const cfg = vscode.workspace.getConfiguration("quickuvm", root?.uri);
    const outDir = cfg.get<string>("outputDir", "tb");
    const cwd = root?.uri.fsPath ?? path.dirname(configUri.fsPath);
    this.outDirAbs = path.isAbsolute(outDir) ? outDir : path.join(cwd, outDir);
    this.retarget(this.outDirAbs);
    void this.recompute(); // with the list at hand: `status` need not wait for the manifest
    // an unsaved edit: the manifest is of the file on DISK, which has not moved (what
    // the edit adds is in `declared`). Three edits were three Python starts with one
    // answer, and the last ran against the questions a save asks
    const open = vscode.workspace.textDocuments.find(
      (d) => d.uri.toString() === configUri.toString()
    );
    if (this.manifest && open?.isDirty) {
      return;
    }

    // `-o`: without it quick-uvm computes the `exists` flags against its default
    // `tb/` under the cwd, not the extension's output dir (review finding)
    const r = await invokeQuickUvm(
      ["manifest", "-c", configUri.fsPath, "-o", this.outDirAbs],
      cwd,
      cfg
    );
    if (r.code !== 0 || !r.out.trim()) {
      // manifest failed (invalid config, or quick-uvm < 1.1.0) — decorate nothing.
      if (r.err.trim()) {
        this.log.appendLine(`[genstate] ${r.err.trim()}`);
      }
      this.manifest = undefined;
      this.set({ unsaved: new Set(), missing: new Set(), stale: new Set() });
      return;
    }
    try {
      this.manifest = withTestOwners(JSON.parse(r.out) as Manifest, testsOf(config).map((t) => t.name));
    } catch (e) {
      this.log.appendLine(`[genstate] could not parse manifest JSON: ${String(e)}`);
      this.manifest = undefined;
      this.set({ unsaved: new Set(), missing: new Set(), stale: new Set() });
      return;
    }
    await this.recompute();
  }

  /** Re-check the generated files against the CACHED manifest. Existence is known at
   *  once; what would change is asked of the generator when it may have moved, and
   *  drawn when it answers (not awaited: about a second or three). */
  async recompute(): Promise<void> {
    if (!this.manifest || !this.config || !this.outDirAbs) {
      return;
    }
    const files = new Set(
      this.manifest.elements.flatMap((e) => e.files.map((f) => f.file))
    );
    const { config, manifest, outDirAbs } = this;
    const present = new Set<string>();
    const seen: string[] = [config.toString(), await this.hashOf(config)];
    for (const u of this.blocks) {
      seen.push(await this.hashOf(u));
    }
    for (const f of files) {
      const stamp = await this.stampOf(vscode.Uri.file(path.join(outDirAbs, f)));
      if (stamp !== null) {
        present.add(f);
        seen.push(`${f}:${stamp}`);
      }
    }
    if (config !== this.config || manifest !== this.manifest) {
      return; // a newer refresh recomputes with its own
    }
    this.present = present;
    this.classifyNow();
    const signature = seen.join("\n");
    if (signature === this.asked) {
      return; // answered, or on its way
    }
    this.asked = signature;
    if (!present.size) {
      this.changed = new Set();
      return;
    }
    void this.askChanged(signature, config, outDirAbs);
  }

  private async askChanged(signature: string, config: vscode.Uri, outDir: string): Promise<void> {
    const root = vscode.workspace.workspaceFolders?.[0];
    const r = await invokeQuickUvm(
      ["status", "-c", config.fsPath, "-o", outDir],
      root?.uri.fsPath ?? path.dirname(config.fsPath),
      vscode.workspace.getConfiguration("quickuvm", root?.uri)
    );
    if (signature !== this.asked) {
      return; // the files moved meanwhile: a later question is out
    }
    if (r.code !== 0) {
      this.log.appendLine(`[genstate] quick-uvm status: ${r.err.trim() || `exit ${r.code}`}`);
      this.asked = ""; // no answer: the next recompute asks again
    }
    this.changed = r.code === 0 ? changedFiles(r.out) : new Set();
    this.classifyNow();
  }

  private classifyNow(): void {
    if (this.manifest && this.present) {
      this.set(
        classify(this.manifest, this.present, this.changed, this.declared, this.sequences)
      );
    }
  }

  /**
   * A generation of `nodeIds` ("all" = the bench) has just succeeded: their files are
   * what the generator writes, so the badges go at once. The question that follows
   * the new files confirms it.
   */
  async generated(nodeIds: readonly string[] | "all"): Promise<void> {
    if (nodeIds === "all") {
      this.changed = new Set();
    } else {
      const written = new Set(nodeIds.flatMap((id) => this.scopedFiles(id) ?? []));
      this.changed = new Set([...this.changed].filter((f) => !written.has(f)));
    }
    this.asked = ""; // an answer on its way is about the files before
    await this.recompute();
  }

  /** a file's modification time and size, null when it is not there */
  private async stampOf(uri: vscode.Uri): Promise<string | null> {
    try {
      const s = await vscode.workspace.fs.stat(uri);
      return `${s.mtime}/${s.size}`;
    } catch {
      return null;
    }
  }

  /** sha1 of a configuration's bytes as saved */
  private async hashOf(uri: vscode.Uri): Promise<string> {
    try {
      const bytes = await vscode.workspace.fs.readFile(uri);
      return createHash("sha1").update(bytes).digest("hex");
    } catch {
      return "";
    }
  }

  private set(next: ElementStates): void {
    if (
      eqSet(next.unsaved, this._states.unsaved) &&
      eqSet(next.missing, this._states.missing) &&
      eqSet(next.stale, this._states.stale)
    ) {
      return; // no change — avoid a redundant tree/diagram redraw
    }
    this._states = next;
    this.emitter.fire();
  }

  /** (Re)watch the output dir; a debounced create/delete recomputes. */
  private retarget(absDir: string): void {
    if (this.watcher && this.watched === absDir) {
      return;
    }
    this.watched = absDir;
    this.watcher?.dispose();
    this.watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(absDir, "**")
    );
    const bounce = (): void => {
      if (this.timer) {
        clearTimeout(this.timer);
      }
      this.timer = setTimeout(() => void this.recompute(), 300);
    };
    this.watcher.onDidCreate(bounce);
    this.watcher.onDidDelete(bounce);
    this.watcher.onDidChange(bounce); // a file re-appearing/vanishing under us
  }

  dispose(): void {
    if (this.timer) {
      clearTimeout(this.timer);
    }
    this.watcher?.dispose();
    this.emitter.dispose();
  }
}

/** the configurations of the blocks a composition names, beside its own */
function blockUris(configUri: vscode.Uri, config: QuvmConfig | undefined): vscode.Uri[] {
  const subs: unknown = config?.subenvs;
  return (Array.isArray(subs) ? subs : [])
    .map((s: { config?: unknown } | null) => s?.config)
    .filter((c): c is string => typeof c === "string" && c !== "")
    .map((c) => vscode.Uri.file(path.resolve(path.dirname(configUri.fsPath), c)));
}

function eqSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}
