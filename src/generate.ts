// The generation cycle (docs/03): the "Generate Testbench" command runs
// `quick-uvm generate -c <yaml> -o <dir>`; the Pydantic/CLI errors land in
// Problems on the YAML file, the full output in the log channel.
// Generation with unmapped ports requires confirmation (the coverage indicator).

import { spawn } from "child_process";
import * as path from "path";
import * as vscode from "vscode";
import { ConfigService } from "./config";
import { GenerateStatus } from "./protocol";
import { refusalAboutSections } from "./sections";
import type { StaleSections } from "./sections-service";

export class Generator {
  /** the result of the last run, for the status chip in the diagram
   *  (docs/05); null = never run in this session */
  status: GenerateStatus | null = null;
  private readonly statusEmitter = new vscode.EventEmitter<GenerateStatus>();
  /** signaled after every run (including the ENOENT failure) — extension.ts posts
   *  status/decorations to the webview */
  readonly onStatus = this.statusEmitter.event;

  constructor(
    private readonly config: ConfigService,
    private readonly log: vscode.OutputChannel,
    private readonly diagnostics: vscode.DiagnosticCollection,
    /** what a regeneration left behind in the marked sections, on a
     *  quick-uvm that does not refresh them itself (`src/sections.ts`) */
    private readonly sections?: StaleSections
  ) {}

  private setStatus(ok: boolean, code: number, detail: string): void {
    this.status = { ok, code, detail, at: new Date().toISOString() };
    this.statusEmitter.fire(this.status);
  }

  /** @returns true when quick-uvm ran and succeeded (the caller records it as
   *  "generated from the current config"). */
  async generate(): Promise<boolean> {
    const uri = this.config.configUri;
    if (!uri) {
      void vscode.window.showWarningMessage(
        vscode.l10n.t(
          "QuickUVM Architect: there is no QuickUVM configuration — set the DUT first."
        )
      );
      return false;
    }

    // coverage: generation with unmapped ports requires confirmation (docs/03)
    const unmapped = this.config.lastOverlay?.coverage.unmapped ?? [];
    if (unmapped.length > 0) {
      const list =
        unmapped.slice(0, 6).join(", ") +
        (unmapped.length > 6 ? `, … (+${unmapped.length - 6})` : "");
      const go = await vscode.window.showWarningMessage(
        unmapped.length === 1
          ? vscode.l10n.t(
              "QuickUVM Architect: 1 unmapped port ({0}). Generate anyway?",
              list
            )
          : vscode.l10n.t(
              "QuickUVM Architect: {0} unmapped ports ({1}). Generate anyway?",
              unmapped.length,
              list
            ),
        { modal: true },
        vscode.l10n.t("Generate")
      );
      if (!go) {
        return false;
      }
    }

    // quick-uvm reads from disk: the dirty document is saved first
    const doc = await vscode.workspace.openTextDocument(uri);
    if (doc.isDirty && !(await doc.save())) {
      return false;
    }

    const root = vscode.workspace.workspaceFolders?.[0];
    const cfg = vscode.workspace.getConfiguration("quickuvm", root?.uri);
    const outDir = cfg.get<string>("outputDir", "tb");
    const cwd = root?.uri.fsPath ?? path.dirname(uri.fsPath);
    const args = ["generate", "-c", uri.fsPath, "-o", outDir];
    const abs = path.isAbsolute(outDir) ? outDir : path.join(cwd, outDir);
    // asked BEFORE the run: a bench generated over an existing one may keep
    // bodies generated for an earlier configuration
    const existed = this.sections?.hadBench(abs) ?? false;
    // saved above: this is the text quick-uvm reads
    const configText = doc.getText();

    const command = cfg.get<string>("quickUvm", "quick-uvm");
    this.log.appendLine(`[generate] ${command} ${args.join(" ")}`);
    let r = await run(command, args, cwd);
    if (r.enoent) {
      // fallback: the installed module, through the same Python as the backend
      const python = cfg.get<string>("python", "python");
      const shim = "from quick_uvm.cli import main; main()";
      this.log.appendLine(`[generate] fallback: ${python} -c "${shim}" …`);
      r = await run(python, ["-c", shim, ...args], cwd);
      if (r.enoent) {
        // the status chip also shows the launch failure (EN message — docs/05)
        this.setStatus(false, -1, "quick-uvm not found (pip install quick-uvm)");
        void vscode.window.showErrorMessage(
          vscode.l10n.t(
            "QuickUVM Architect: cannot run quick-uvm — install it (pip install quick-uvm) or set quickuvm.quickUvm."
          )
        );
        return false;
      }
    }

    if (r.out.trim()) {
      this.log.appendLine(r.out.trimEnd());
    }
    if (r.err.trim()) {
      this.log.appendLine(r.err.trimEnd());
    }
    const detail = this.publishDiagnostics(uri, r.code, r.err);
    this.setStatus(r.code === 0, r.code, detail);

    if (r.code === 0) {
      // returns at once: the comparison with a fresh generation runs after
      // the answer below is on screen
      this.sections?.check({ configPath: uri.fsPath, configText, outAbs: abs, cwd, existed });
      const pick = await vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: testbench generated in {0}.", abs),
        vscode.l10n.t("Show Files")
      );
      if (pick) {
        await vscode.commands.executeCommand(
          "revealInExplorer",
          vscode.Uri.file(abs)
        );
      }
    } else {
      if (existed && refusalAboutSections(r.err)) {
        // refused over a marked section of the existing bench: the code
        // quick-uvm takes for "hand edits" may be a body it generated
        this.sections?.check({
          configPath: uri.fsPath,
          configText,
          outAbs: abs,
          cwd,
          existed,
          refused: true,
        });
      }
      void vscode.window.showErrorMessage(
        vscode.l10n.t(
          "QuickUVM Architect: quick-uvm failed (code {0}) — details in the Problems panel and in the QuickUVM Architect output channel.",
          r.code
        )
      );
      this.log.show(true);
    }
    return r.code === 0;
  }

  /** docs/07 line 2 — regenerate just the given output files (one element's files
   *  + the aggregate co-regen set), via `generate --only`. Reuses the same
   *  diagnostics + status as a full generate (so the gen-state badges refresh),
   *  with a lighter prompt. `label` names the element in the confirmation toast. */
  async generateItem(label: string, files: string[]): Promise<boolean> {
    const uri = this.config.configUri;
    if (!uri || files.length === 0) {
      return false;
    }
    // quick-uvm reads from disk: save the dirty document first
    const doc = await vscode.workspace.openTextDocument(uri);
    if (doc.isDirty && !(await doc.save())) {
      return false;
    }
    const root = vscode.workspace.workspaceFolders?.[0];
    const cfg = vscode.workspace.getConfiguration("quickuvm", root?.uri);
    const outDir = cfg.get<string>("outputDir", "tb");
    const cwd = root?.uri.fsPath ?? path.dirname(uri.fsPath);
    const args = [
      "generate",
      "-c",
      uri.fsPath,
      "-o",
      outDir,
      ...files.flatMap((f) => ["--only", f]),
    ];
    const abs = path.isAbsolute(outDir) ? outDir : path.join(cwd, outDir);
    const existed = this.sections?.hadBench(abs) ?? false;
    const configText = doc.getText();
    this.log.appendLine(`[generate-item] ${label}: ${files.length} file(s)`);
    const r = await invokeQuickUvm(args, cwd, cfg);
    if (r.enoent) {
      this.setStatus(false, -1, "quick-uvm not found (pip install quick-uvm)");
      void vscode.window.showErrorMessage(
        vscode.l10n.t(
          "QuickUVM Architect: cannot run quick-uvm — install it (pip install quick-uvm) or set quickuvm.quickUvm."
        )
      );
      return false;
    }
    if (r.out.trim()) {
      this.log.appendLine(r.out.trimEnd());
    }
    if (r.err.trim()) {
      this.log.appendLine(r.err.trimEnd());
    }
    const detail = this.publishDiagnostics(uri, r.code, r.err);
    this.setStatus(r.code === 0, r.code, detail);
    if (r.code === 0) {
      this.sections?.check({
        configPath: uri.fsPath,
        configText,
        outAbs: abs,
        cwd,
        existed,
        only: files,
      });
      void vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: generated {0}.", label)
      );
    } else {
      if (existed && refusalAboutSections(r.err)) {
        this.sections?.check({
          configPath: uri.fsPath,
          configText,
          outAbs: abs,
          cwd,
          existed,
          only: files,
          refused: true,
        });
      }
      void vscode.window.showErrorMessage(
        vscode.l10n.t(
          "QuickUVM Architect: quick-uvm failed (code {0}) — see the Problems panel.",
          r.code
        )
      );
      this.log.show(true);
    }
    return r.code === 0;
  }

  /** The validation/CLI errors, as a diagnostic on the configuration file;
   *  returns the shortened message, reused by the status chip (docs/05). */
  private publishDiagnostics(
    uri: vscode.Uri,
    code: number,
    stderr: string
  ): string {
    this.diagnostics.clear();
    if (code === 0) {
      return "";
    }
    // Pydantic writes "N validation error(s) for ProjectConfig" + fields;
    // click writes "Error: ...". The raw message is kept — it is already readable.
    const text = stderr.trim();
    const start = text.search(/\d+ validation errors? for|Error:/);
    const message =
      start >= 0
        ? text.slice(start)
        : text || vscode.l10n.t("quick-uvm exited with {0}", code);
    const short = message.split(/\r?\n/).slice(0, 12).join("\n");
    const d = new vscode.Diagnostic(
      new vscode.Range(0, 0, 0, 1),
      short,
      vscode.DiagnosticSeverity.Error
    );
    d.source = "quickuvm/generate";
    this.diagnostics.set(uri, [d]);
    return short;
  }
}

function run(
  cmd: string,
  args: string[],
  cwd: string,
  stop?: AbortSignal
): Promise<{ code: number; out: string; err: string; enoent: boolean }> {
  return new Promise((resolve) => {
    if (stop?.aborted) {
      resolve({ code: -1, out: "", err: "", enoent: false });
      return;
    }
    // PYTHONUTF8: quick-uvm writes Unicode arrows; the Windows console is cp1252
    const p = spawn(cmd, args, {
      cwd,
      shell: false,
      env: { ...process.env, PYTHONUTF8: "1" },
    });
    // Stopping: on Windows `quick-uvm.exe` is a launcher with Python as its
    // child, and killing the launcher leaves the child writing — the whole
    // tree is taken down.
    stop?.addEventListener(
      "abort",
      () => {
        if (process.platform === "win32" && p.pid !== undefined) {
          spawn("taskkill", ["/pid", String(p.pid), "/T", "/F"], { stdio: "ignore" }).on(
            "error",
            () => p.kill()
          );
        } else {
          p.kill();
        }
      },
      { once: true }
    );
    let out = "";
    let err = "";
    p.stdout.on("data", (d: Buffer) => (out += d.toString("utf8")));
    p.stderr.on("data", (d: Buffer) => (err += d.toString("utf8")));
    p.on("error", (e: NodeJS.ErrnoException) =>
      resolve({ code: -1, out, err, enoent: e.code === "ENOENT" })
    );
    p.on("close", (code) =>
      resolve({ code: code ?? -1, out, err, enoent: false })
    );
  });
}

/**
 * Run `quick-uvm <args>` from `cwd`, with the same ENOENT fallback the generate
 * flow uses (the configured `quickuvm.quickUvm` binary, else the installed module
 * through `quickuvm.python`). Shared by the generate flow and the generation-state
 * service (`quick-uvm manifest`). `stop` ends the process (and its children).
 */
export async function invokeQuickUvm(
  args: string[],
  cwd: string,
  cfg: vscode.WorkspaceConfiguration,
  stop?: AbortSignal
): Promise<{ code: number; out: string; err: string; enoent: boolean }> {
  const command = cfg.get<string>("quickUvm", "quick-uvm");
  const r = await run(command, args, cwd, stop);
  if (!r.enoent) {
    return r;
  }
  const python = cfg.get<string>("python", "python");
  return run(python, ["-c", "from quick_uvm.cli import main; main()", ...args], cwd, stop);
}
