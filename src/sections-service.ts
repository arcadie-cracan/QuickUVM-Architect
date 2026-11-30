// The host side of `src/sections.ts`: after a generation with a quick-uvm that
// does not refresh an untouched generated body (1.3.0 and older), the output
// folder is compared with a fresh generation of the same configuration and the
// user is told which marked sections were left from an earlier one.
//
// Nothing here writes into the generated bench. The fresh generation goes to a
// temporary folder OUTSIDE the workspace (generated sources there would be
// picked up by the design glob) and is removed afterwards. The check never
// delays "Generate testbench": it runs after the generator has answered.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import * as vscode from "vscode";
import { invokeQuickUvm } from "./generate";
import {
  SECTIONS_RECORD,
  SectionMemory,
  SectionRef,
  judgeSections,
  sectionList,
  sectionPairs,
} from "./sections";

/** workspaceState key: per output folder, the fingerprints of the generated
 *  bodies (`SectionMemory`) */
const STORE_KEY = "quickuvm.sectionMemory";
/** a generation is a second or two of Python; past this the check gives up */
const FRESH_TIMEOUT_MS = 60_000;

export interface SectionCheck {
  /** the configuration quick-uvm was run on (saved: it reads the disk) */
  configPath: string;
  /** the output folder, absolute */
  outAbs: string;
  cwd: string;
  /** there was a bench in the folder BEFORE this generation */
  existed: boolean;
  /** `--only` files (relative to the output folder); absent = the whole bench */
  only?: string[];
}

function walk(dir: string, base = dir): string[] {
  const out: string[] = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...walk(p, base));
    } else {
      out.push(path.relative(base, p).replace(/\\/g, "/"));
    }
  }
  return out;
}

const read = (file: string): string | null => {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
};

export class StaleSections {
  private seq = 0;

  constructor(
    private readonly log: vscode.OutputChannel,
    private readonly state: vscode.Memento
  ) {}

  private storeKey(outAbs: string): string {
    const p = path.resolve(outAbs);
    return process.platform === "win32" ? p.toLowerCase() : p;
  }

  private memory(outAbs: string): SectionMemory | undefined {
    return this.state.get<Record<string, SectionMemory>>(STORE_KEY, {})[this.storeKey(outAbs)];
  }

  private async remember(outAbs: string, memory: SectionMemory | undefined): Promise<void> {
    const all = { ...this.state.get<Record<string, SectionMemory>>(STORE_KEY, {}) };
    if (memory) {
      all[this.storeKey(outAbs)] = memory;
    } else {
      delete all[this.storeKey(outAbs)];
    }
    await this.state.update(STORE_KEY, all);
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

  /** Called after a SUCCESSFUL generation; never throws. */
  async check(c: SectionCheck): Promise<void> {
    const mine = ++this.seq;
    let fresh: string | undefined;
    try {
      if (fs.existsSync(path.join(c.outAbs, SECTIONS_RECORD))) {
        // this generator keeps its own record and refreshes by itself
        await this.remember(c.outAbs, undefined);
        return;
      }
      let freshDir = c.outAbs;
      if (c.existed) {
        fresh = await fs.promises.mkdtemp(path.join(os.tmpdir(), "quickuvm-fresh-"));
        const root = vscode.workspace.workspaceFolders?.[0];
        const cfg = vscode.workspace.getConfiguration("quickuvm", root?.uri);
        const run = invokeQuickUvm(["generate", "-c", c.configPath, "-o", fresh], c.cwd, cfg);
        let timer: ReturnType<typeof setTimeout> | undefined;
        const late = new Promise<null>((done) => {
          timer = setTimeout(() => done(null), FRESH_TIMEOUT_MS);
        });
        const r = await Promise.race([run, late]);
        clearTimeout(timer);
        if (!r || r.code !== 0) {
          this.log.appendLine(
            `[generate] the output folder was not compared with a fresh generation (${
              r ? `quick-uvm exited with ${r.code}` : "quick-uvm did not answer in time"
            })`
          );
          return;
        }
        freshDir = fresh;
      }
      if (mine !== this.seq) {
        return; // a newer generation has its own check
      }
      const only = c.only ? new Set(c.only.map((f) => f.replace(/\\/g, "/"))) : null;
      const files = walk(freshDir)
        .filter((f) => !only || only.has(f))
        .map((file) => ({
          file,
          disk: read(path.join(c.outAbs, file)),
          fresh: read(path.join(freshDir, file)) ?? "",
        }));
      const verdict = judgeSections(sectionPairs(files), this.memory(c.outAbs), !only);
      await this.remember(c.outAbs, verdict.memory);
      if (verdict.stale.length > 0) {
        this.log.appendLine(
          `[generate] left from an earlier configuration (never edited, kept by this quick-uvm): ${sectionList(verdict.stale, 100)}`
        );
        this.warn(c.outAbs, verdict.stale, true);
      }
      if (verdict.unknown.length > 0) {
        this.log.appendLine(
          `[generate] differ from what the configuration generates (yours, or left from an earlier configuration): ${sectionList(verdict.unknown, 100)}`
        );
        this.warn(c.outAbs, verdict.unknown, false);
      }
    } catch (e) {
      this.log.appendLine(`[generate] the generated sections could not be checked: ${String(e)}`);
    } finally {
      if (fresh) {
        await fs.promises.rm(fresh, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  private warn(outAbs: string, refs: SectionRef[], certain: boolean): void {
    const list = sectionList(refs);
    let text: string;
    if (certain) {
      text =
        refs.length === 1
          ? vscode.l10n.t(
              "QuickUVM Architect: {0} still holds code left from an earlier generation, not what quick-uvm generates for this configuration now. It is unchanged since it was generated, but this quick-uvm keeps any section that differs from what it generates. Delete the lines between the section's two markers and generate again.",
              list
            )
          : vscode.l10n.t(
              "QuickUVM Architect: {0} sections still hold code left from an earlier generation, not what quick-uvm generates for this configuration now: {1}. They are unchanged since they were generated, but this quick-uvm keeps any section that differs from what it generates. Delete the lines between each section's two markers and generate again.",
              refs.length,
              list
            );
    } else {
      text =
        refs.length === 1
          ? vscode.l10n.t(
              "QuickUVM Architect: {0} differs from what quick-uvm generates for this configuration. If you wrote that code, nothing is wrong. If you did not, it is left from an earlier generation and this quick-uvm kept it: delete the lines between the section's two markers and generate again.",
              list
            )
          : vscode.l10n.t(
              "QuickUVM Architect: {0} sections differ from what quick-uvm generates for this configuration: {1}. If you wrote that code, nothing is wrong. If you did not, it is left from an earlier generation and this quick-uvm kept it: delete the lines between each such section's two markers and generate again.",
              refs.length,
              list
            );
    }
    const open = vscode.l10n.t("Open {0}", refs[0].file);
    void vscode.window.showWarningMessage(text, open).then((pick) => {
      if (pick === open) {
        void this.reveal(path.join(outAbs, refs[0].file), refs[0].section);
      }
    });
  }

  private async reveal(file: string, section: string): Promise<void> {
    try {
      const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(file));
      const at = doc.getText().indexOf(`pragma quickuvm custom ${section} begin`);
      const pos = doc.positionAt(Math.max(at, 0));
      await vscode.window.showTextDocument(doc, {
        selection: new vscode.Range(pos, pos),
        preview: true,
      });
    } catch (e) {
      this.log.appendLine(`[generate] cannot open ${file}: ${String(e)}`);
    }
  }
}
