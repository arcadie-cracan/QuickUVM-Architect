// Host service for the "not generated" / "stale" decoration (docs/07 line 1):
// - runs `quick-uvm manifest -c <yaml>` (QuickUVM >= 1.1.0) for the element → files
//   map, CACHED and re-run only when the configuration on the DISK has changed, or a
//   block's it composes (the file list only changes then; `savedKey`);
// - checks those files' EXISTENCE in-process on every recompute (cheap, no
//   subprocess) -> `missing`;
// - asks `quick-uvm status` which of them a generation would CHANGE -> `stale`. It is
//   the generator's own comparison of the disk with the saved configuration, so it
//   needs no memory of who generated and when. About as slow as the manifest (a
//   Python start), so it runs only when something it reads has changed: the saved
//   configuration, a composed block's, or a generated file (`signature`);
// - where quick-uvm has `describe`, both questions are one, shared with the
//   ResolveService (`DescribeService`);
// - recomputes on config change, generate completion, and output-dir file changes
//   (a debounced watcher, so manual deletes/regens are picked up too).

import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { savedKey } from "./benchfiles";
import { ranAtAll, stampOf, type DescribeService, type Stamps } from "./describe-service";
import { invokeQuickUvm, type ItemPlan } from "./generate";
import {
  changedFiles,
  classify,
  configurationFile,
  declaredElements,
  ElementStates,
  leftBehind,
  librarySequenceKeys,
  Manifest,
  primaryFile,
  scopedFilesFor,
  withTestOwners,
} from "./genstate";
import { ownedFilesFor } from "./genstate";
import { SECTIONS_RECORD, sectionsWithWord } from "./handwritten";
import { testsOf } from "./teststart";
import { generatorVersion, type QuvmConfig } from "./quickuvm";

/** what `quick-uvm manifest` answered; `ran` false = it did not run at all */
interface ManifestAnswer {
  ran: boolean;
  code: number;
  err: string;
  enoent: boolean;
  manifest?: Manifest;
}

export class GenStateService implements vscode.Disposable {
  private _states: ElementStates = { unsaved: new Set(), missing: new Set(), stale: new Set() };
  private readonly emitter = new vscode.EventEmitter<void>();
  readonly onDidChange = this.emitter.event;

  private config: vscode.Uri | undefined;
  private manifest: Manifest | undefined; // of the files on the disk (`ask`)
  /** why there is none */
  private failure: ManifestAnswer | undefined;
  /** the last question, with what it was about, and its answer (or the one on its way) */
  private ask: { key: string; answer: Promise<ManifestAnswer> } | undefined;
  /** the newest refresh: an older one that finds it is overtaken waits for it */
  private turn = 0;
  private latest: Promise<void> = Promise.resolve();
  private outDirAbs: string | undefined;
  private watcher: vscode.FileSystemWatcher | undefined;
  /** the folder the watcher is on: the setting can change */
  private watched: string | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** the files a generation would change, as `quick-uvm status` last said */
  private changed: ReadonlySet<string> = new Set();
  /** what that answer (or the one on its way) was about; "" = ask again */
  private asked = "";
  /** the last question about it, on its way or answered */
  private asking: Promise<void> = Promise.resolve();
  /** the agents' library sequences (`classify`) */
  private sequences: ReadonlySet<string> = new Set();
  /** the elements the IN-MEMORY config declares. The manifest is produced from the
   *  file on DISK, so between an edit and its save it does not know about a
   *  just-added component; this is what lets its badge appear immediately. */
  private declared: string[] = [];
  /** the manifest's files that exist on disk, as of the last `recompute` — the
   *  card's ✓/○ flags come from HERE, not from the manifest's snapshot */
  private present: Set<string> | undefined;

  constructor(
    private readonly log: vscode.OutputChannel,
    private readonly describe: DescribeService
  ) {}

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

  /** Where a word stands in the code the user wrote in the generated files there are;
   *  null when they are not known */
  async writtenWhere(word: string): Promise<{ file: string; section: string; path: string }[] | null> {
    const dir = this.outDirAbs;
    if (!dir || !this.present?.size) {
      return null;
    }
    const read = (file: string): Promise<string | null> =>
      fs.promises.readFile(path.join(dir, file), "utf8").catch(() => null);
    const files = await Promise.all([...this.present].map(async (file) => ({ file, text: (await read(file)) ?? "" })));
    return sectionsWithWord(files, word, await read(SECTIONS_RECORD)).map((s) => ({ ...s, path: path.join(dir, s.file) }));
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

  /**
   * The config changed (or first load): ask for the manifest, then recompute. The
   * manifest is of the files on the DISK, so it is asked for when THEY changed, not
   * when the document did: what an unsaved edit adds is in `declared`. The answer is
   * kept with the key of what it was about — a refusal too: a file quick-uvm refuses
   * is repaired by typing, and each pause started a Python with the same refusal.
   * `force`: the user asks for something that rests on it.
   */
  refresh(configUri: vscode.Uri | undefined, config?: QuvmConfig, force = false): Promise<void> {
    const mine = ++this.turn;
    return (this.latest = this.run(mine, configUri, config, force));
  }

  private async run(
    mine: number,
    configUri: vscode.Uri | undefined,
    config: QuvmConfig | undefined,
    force: boolean
  ): Promise<void> {
    if (configUri?.toString() !== this.config?.toString()) {
      this.manifest = undefined; // another bench's files say nothing about this one
      this.changed = new Set();
      this.asked = "";
    }
    this.config = configUri;
    this.declared = config ? declaredElements(config) : [];
    this.sequences = config ? librarySequenceKeys(config) : new Set();
    if (!configUri) {
      this.decorateNothing();
      return;
    }
    const root = vscode.workspace.workspaceFolders?.[0];
    const cfg = vscode.workspace.getConfiguration("quickuvm", root?.uri);
    const outDir = cfg.get<string>("outputDir", "tb");
    const cwd = root?.uri.fsPath ?? path.dirname(configUri.fsPath);
    const outDirAbs = path.isAbsolute(outDir) ? outDir : path.join(cwd, outDir);
    this.outDirAbs = outDirAbs;
    this.retarget(outDirAbs);
    const key = [
      cfg.get<string>("quickUvm", "quick-uvm"),
      cfg.get<string>("python", "python"),
      generatorVersion() ?? "",
      outDirAbs,
      await savedKey(configUri),
    ].join("\n");
    if (mine !== this.turn) {
      return this.latest; // a newer refresh answers for this one too
    }
    let ask = this.ask;
    if (!ask || ask.key !== key || force) {
      if (force) {
        this.describe.forget();
      }
      void this.recompute(); // with the list at hand: `status` need not wait for the manifest
      ask = this.ask = { key, answer: this.askManifest(configUri, outDirAbs, cwd, cfg) };
    }
    const answer = await ask.answer;
    if (!answer.ran && this.ask === ask) {
      this.ask = undefined; // quick-uvm is not there: no answer about these files
    }
    if (mine !== this.turn) {
      return this.latest;
    }
    this.failure = answer.manifest ? undefined : answer;
    if (!answer.manifest) {
      // an invalid config, no quick-uvm: decorate nothing
      this.decorateNothing();
      return;
    }
    // the tests are the LIVE configuration's: applied to the kept answer each time
    this.manifest = withTestOwners(answer.manifest, testsOf(config).map((t) => t.name));
    await this.recompute();
  }

  private async askManifest(
    config: vscode.Uri,
    outDirAbs: string,
    cwd: string,
    cfg: vscode.WorkspaceConfiguration
  ): Promise<ManifestAnswer> {
    const whole = await this.describe.ask(config, outDirAbs);
    if (whole) {
      if (whole.code !== 0 && whole.err.trim()) {
        this.log.appendLine(`[genstate] ${whole.err.trim()}`);
      }
      return whole;
    }
    // `-o`: without it quick-uvm computes the `exists` flags against its default
    // `tb/` under the cwd, not the extension's output dir (review finding)
    const r = await invokeQuickUvm(["manifest", "-c", config.fsPath, "-o", outDirAbs], cwd, cfg);
    const ran = ranAtAll(r);
    if (r.code === 0) {
      try {
        return { ...r, ran, manifest: JSON.parse(r.out) as Manifest };
      } catch (e) {
        this.log.appendLine(`[genstate] could not parse manifest JSON: ${String(e)}`);
      }
    } else if (r.err.trim()) {
      this.log.appendLine(`[genstate] ${r.err.trim()}`);
    }
    return { ...r, ran };
  }

  private decorateNothing(): void {
    this.manifest = undefined;
    this.set({ unsaved: new Set(), missing: new Set(), stale: new Set() });
  }

  /** What `Generate This Item` has to write, by the manifest at hand and by what
   *  `quick-uvm status` says of the files on the disk (waited for). */
  async plan(nodeId: string): Promise<ItemPlan> {
    for (let last; last !== this.asking; ) {
      last = this.asking;
      await last; // overtaken by a newer question: that one
    }
    const files = this.scopedFiles(nodeId);
    const others = this.manifest
      ? leftBehind(this.manifest, new Set(files ?? []), this.present ?? new Set(), this.changed)
      : [];
    return { files, others, failure: this.failure };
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
    const saved = await savedKey(config);
    const stamps = new Map<string, string>();
    for (const f of files) {
      const stamp = await stampOf(path.join(outDirAbs, f));
      if (stamp !== null) {
        stamps.set(f, stamp);
      }
    }
    const present = new Set(stamps.keys());
    const sign = (of: Stamps): string =>
      [...files].flatMap((f) => (of.has(f) ? [`${f}:${of.get(f)}`] : [])).join("\n");
    if (config !== this.config || manifest !== this.manifest) {
      return; // a newer refresh recomputes with its own
    }
    this.present = present;
    this.classifyNow();
    const now = sign(stamps);
    const signature = `${saved}\n${now}`;
    if (signature === this.asked) {
      return; // answered, or on its way
    }
    this.asked = signature;
    if (!present.size) {
      this.changed = new Set();
      return;
    }
    this.asking = this.askChanged(signature, config, outDirAbs, (then) => sign(then) === now);
  }

  private async askChanged(
    signature: string,
    config: vscode.Uri,
    outDir: string,
    still: (then: Stamps) => boolean
  ): Promise<void> {
    const root = vscode.workspace.workspaceFolders?.[0];
    const whole = await this.describe.ask(config, outDir, still);
    const r = whole ?? await invokeQuickUvm(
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
    } else if (whole?.partial) {
      this.asked = ""; // nor about every file
      this.describe.forget();
    }
    this.changed = whole?.changed ?? (r.code === 0 && !whole ? changedFiles(r.out) : new Set());
    this.classifyNow();
  }

  private classifyNow(): void {
    if (this.manifest && this.present) {
      this.set(
        classify(this.manifest, this.present, this.changed, this.declared, this.sequences)
      );
    }
  }

  /** The next refresh asks again: quick-uvm has just been run by the user, and it
   *  may not be the one that answered last. */
  forget(): void {
    this.describe.forget();
    this.ask = undefined;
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

function eqSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  return a.size === b.size && [...a].every((x) => b.has(x));
}
