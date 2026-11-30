// The host side of the check of `src/sections-check.ts`: after a generation
// with a quick-uvm that does not refresh an untouched generated body (1.3.0
// and older), the user is told which marked sections were left from an earlier
// generation.
//
// What the host adds to the check: the real generator (with a time limit that
// stops the process), the memory in the workspace state, and the telling —
// - a DIAGNOSTIC on the generated file, at the section's begin marker. It is
//   what stays: a notification with a button leaves by itself after seconds,
//   and the generation it follows has just reported success;
// - one notification, when there is something new to say;
// - the Output channel, always.
//
// Nothing here writes into the generated bench, and nothing here runs before
// the generator has answered. `quickuvm.checkRegeneratedSections: false` turns
// the whole thing off (each check is a second run of quick-uvm).

import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { invokeQuickUvm } from "./generate";
import { SectionMemory, SectionRef, sectionKey, sectionList } from "./sections";
import { CheckOutcome, FreshRun, checkSections, sweepFresh } from "./sections-check";

/** workspaceState key: per output folder, the fingerprints of the generated
 *  bodies (`SectionMemory`) */
const STORE_KEY = "quickuvm.sectionMemory";
/** a generation is a few seconds of Python; past this the run is stopped */
const FRESH_TIMEOUT_MS = 60_000;
/** a fresh-generation folder older than this was left by a run cut short */
const SWEEP_AGE_MS = 60 * 60_000;

export interface SectionCheck {
  /** the configuration quick-uvm was run on (saved: it reads the disk) */
  configPath: string;
  /** its text when the in-place run started */
  configText: string;
  /** the output folder, absolute */
  outAbs: string;
  cwd: string;
  /** there was something in the folder BEFORE this generation */
  existed: boolean;
  /** `--only` files (relative to the output folder); absent = the whole bench */
  only?: string[];
  /** the generation was refused with a message about a marked section */
  refused?: boolean;
}

export class StaleSections {
  private chain: Promise<void> = Promise.resolve();
  private nextId = 0;
  /** per output folder: the id of the newest whole-bench check asked for */
  private readonly newestFull = new Map<string, number>();
  /** per generator command: does it keep its own record (this session) */
  private readonly writesRecord = new Map<string, boolean>();
  /** per output folder: the left-behind sections already put in a notification */
  private readonly told = new Map<string, Set<string>>();
  /** per output folder: the files that carry a diagnostic of ours */
  private readonly marked = new Map<string, Set<string>>();

  constructor(
    private readonly log: vscode.OutputChannel,
    private readonly state: vscode.Memento,
    private readonly diagnostics: vscode.DiagnosticCollection
  ) {
    void sweepFresh(SWEEP_AGE_MS).then((n) => {
      if (n > 0) {
        this.log.appendLine(`[generate] removed ${n} temporary folder(s) of earlier fresh generations`);
      }
    });
  }

  private settings(): vscode.WorkspaceConfiguration {
    const root = vscode.workspace.workspaceFolders?.[0];
    return vscode.workspace.getConfiguration("quickuvm", root?.uri);
  }

  private folderKey(outAbs: string): string {
    const p = path.resolve(outAbs);
    // the file systems that ignore case by default
    return process.platform === "win32" || process.platform === "darwin" ? p.toLowerCase() : p;
  }

  private stored(): Record<string, unknown> {
    return this.state.get<Record<string, unknown>>(STORE_KEY, {});
  }

  private async remember(folder: string, memory: SectionMemory | undefined): Promise<void> {
    const all = { ...this.stored() };
    const before = JSON.stringify(all[folder] ?? null);
    if (memory) {
      all[folder] = memory;
    } else {
      delete all[folder];
    }
    if (JSON.stringify(all[folder] ?? null) !== before) {
      await this.state.update(STORE_KEY, all);
    }
  }

  /** Is there anything in the output folder — asked BEFORE a generation: a
   *  folder that was empty holds exactly what was just generated, and needs
   *  no second run to compare with. */
  hadBench(outAbs: string): boolean {
    try {
      return fs.readdirSync(outAbs).length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Called after a generation that succeeded — or was refused with a message
   * about a marked section. Never throws, and returns at once: the checks run
   * one after another, after the generator's answer has been shown.
   */
  check(c: SectionCheck): void {
    if (!this.settings().get<boolean>("checkRegeneratedSections", true)) {
      return;
    }
    const id = ++this.nextId;
    const folder = this.folderKey(c.outAbs);
    if (!c.only && !c.refused) {
      this.newestFull.set(folder, id);
    }
    this.chain = this.chain.then(async () => {
      // a later whole-bench check of the same folder covers this one
      if ((this.newestFull.get(folder) ?? 0) > id) {
        return;
      }
      try {
        await new Promise((r) => setImmediate(r));
        await this.run(c, folder);
      } catch (e) {
        this.log.appendLine(`[generate] the generated sections could not be checked: ${String(e)}`);
      }
    });
  }

  private async run(c: SectionCheck, folder: string): Promise<void> {
    const cfg = this.settings();
    const generator = `${cfg.get<string>("quickUvm", "quick-uvm")}|${cfg.get<string>("python", "python")}`;
    const outcome = await checkSections({
      outAbs: c.outAbs,
      existed: c.existed,
      only: c.only,
      refused: c.refused,
      memory: this.stored()[folder],
      writesRecord: this.writesRecord.get(generator),
      generateFresh: (dir) => this.fresh(dir, c, cfg),
      configChanged: async () => {
        try {
          return (await fs.promises.readFile(c.configPath, "utf8")) !== c.configText;
        } catch {
          return true;
        }
      },
    });
    if (outcome.writesRecord !== undefined) {
      this.writesRecord.set(generator, outcome.writesRecord);
    }
    await this.remember(folder, outcome.memory);
    if (outcome.kind === "skipped") {
      this.log.appendLine(
        `[generate] the output folder was not compared with a fresh generation: ${outcome.why ?? "?"}`
      );
      return;
    }
    await this.mark(c, folder, outcome);
    this.tell(c, folder, outcome);
  }

  /** `quick-uvm generate` into an empty temporary folder, stopped after a
   *  time limit (the process, not only the wait) */
  private async fresh(
    dir: string,
    c: SectionCheck,
    cfg: vscode.WorkspaceConfiguration
  ): Promise<FreshRun> {
    const stop = new AbortController();
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      stop.abort();
    }, FRESH_TIMEOUT_MS);
    try {
      const r = await invokeQuickUvm(["generate", "-c", c.configPath, "-o", dir], c.cwd, cfg, stop.signal);
      if (late) {
        return { ok: false, detail: "quick-uvm did not answer in time" };
      }
      if (r.code !== 0) {
        const last = r.err.trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
        return {
          ok: false,
          detail: r.enoent
            ? "quick-uvm could not be started"
            : `quick-uvm exited with ${r.code}${last ? ` (${last.slice(0, 300)})` : ""}`,
        };
      }
      return { ok: true };
    } finally {
      clearTimeout(timer);
    }
  }

  /** the diagnostics: on each generated file, at the section's begin marker */
  private async mark(c: SectionCheck, folder: string, outcome: CheckOutcome): Promise<void> {
    const had = this.marked.get(folder) ?? new Set<string>();
    const whole = !c.only && !c.refused;
    const checked = new Set(outcome.checked);
    for (const file of [...had]) {
      if (whole || outcome.kind === "stood-down" || checked.has(file)) {
        this.diagnostics.delete(vscode.Uri.file(path.join(c.outAbs, file)));
        had.delete(file);
      }
    }
    const byFile = new Map<string, { ref: SectionRef; stale: boolean }[]>();
    for (const [refs, stale] of [
      [outcome.stale, true],
      [outcome.review, false],
    ] as const) {
      for (const ref of refs) {
        byFile.set(ref.file, [...(byFile.get(ref.file) ?? []), { ref, stale }]);
      }
    }
    for (const [file, items] of byFile) {
      let lines: string[] = [];
      try {
        lines = (await fs.promises.readFile(path.join(c.outAbs, file), "utf8")).split(/\r\n?|\n/);
      } catch {
        // the file went meanwhile: the diagnostic lands on its first line
      }
      const diags = items.map(({ ref, stale }) => {
        const at = Math.max(
          lines.findIndex((l) => l.includes(`pragma quickuvm custom ${ref.section} begin`)),
          0
        );
        const d = new vscode.Diagnostic(
          new vscode.Range(at, 0, at, (lines[at] ?? " ").length),
          stale
            ? vscode.l10n.t(
                "Section \"{0}\" holds code left from an earlier generation: it is unchanged since quick-uvm generated it, and it is not what the configuration generates now. Delete the lines between the section's two markers and generate again.",
                ref.section
              )
            : vscode.l10n.t(
                "Section \"{0}\" is not what quick-uvm generates here for this configuration, and was kept. If the code is yours, see whether it needs what the configuration generates now. If it is not, it is left from an earlier generation: delete the lines between the section's two markers and generate again.",
                ref.section
              ),
          stale ? vscode.DiagnosticSeverity.Warning : vscode.DiagnosticSeverity.Information
        );
        d.source = "quickuvm/sections";
        return d;
      });
      this.diagnostics.set(vscode.Uri.file(path.join(c.outAbs, file)), diags);
      had.add(file);
    }
    this.marked.set(folder, had);
  }

  /** the Output channel, and one notification when there is something new */
  private tell(c: SectionCheck, folder: string, outcome: CheckOutcome): void {
    const { stale, review } = outcome;
    if (stale.length > 0) {
      this.log.appendLine(
        `[generate] left from an earlier generation (unchanged since generated, kept by this quick-uvm): ${sectionList(stale, 100)}`
      );
    }
    if (review.length > 0) {
      this.log.appendLine(
        `[generate] not what the configuration generates, kept (yours, or left from an earlier generation): ${sectionList(review, 100)}`
      );
    }
    // A left-behind section is announced once: it stays in Problems. What a
    // check looked at and no longer found is forgotten, so that it is
    // announced if it comes back; a `--only` check looks at its files only.
    const before = this.told.get(folder) ?? new Set<string>();
    const again = !c.refused && stale.every((r) => before.has(sectionKey(r)));
    const whole = !c.only && !c.refused;
    const checked = new Set(outcome.checked);
    const now = new Set(
      [...before].filter((k) => !whole && !checked.has(k.slice(0, k.lastIndexOf("|"))))
    );
    for (const r of stale) {
      now.add(sectionKey(r));
    }
    this.told.set(folder, now);
    let text: string | undefined;
    if (stale.length > 0 && c.refused) {
      text = vscode.l10n.t(
        "QuickUVM Architect: quick-uvm refused to generate over the existing testbench, but the code in {0} is not hand-written: it is unchanged since quick-uvm generated it. Delete the lines between the section's two markers, in each, and generate again.",
        sectionList(stale)
      );
    } else if (stale.length > 0 && !again) {
      text = vscode.l10n.t(
        "QuickUVM Architect: code left from an earlier generation was kept in {0}. It is unchanged since quick-uvm generated it and is not what this configuration generates now. Delete the lines between the section's two markers, in each, and generate again.",
        sectionList(stale)
      );
      if (review.length > 0) {
        text += ` ${vscode.l10n.t("Other sections to look at are listed in Problems.")}`;
      }
    } else if (review.length > 0) {
      text = vscode.l10n.t(
        "QuickUVM Architect: the code in {0} is not what quick-uvm generates there for this configuration, and was kept. Where it is yours, see whether it needs what the configuration generates now. Where it is not, it is left from an earlier generation: delete the lines between the section's two markers and generate again.",
        sectionList(review)
      );
    }
    if (!text) {
      return;
    }
    const show = vscode.l10n.t("Show Problems");
    void vscode.window.showWarningMessage(text, show).then((pick) => {
      if (pick === show) {
        void vscode.commands.executeCommand("workbench.actions.view.problems");
      }
    });
  }
}
