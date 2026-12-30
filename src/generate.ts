// The generation cycle (docs/03): the "Generate Testbench" command runs
// `quick-uvm generate -c <yaml> -o <dir>`; the Pydantic/CLI errors land in
// Problems on the YAML file, the full output in the log channel.
// Generation with unmapped ports requires confirmation (the coverage indicator).

import { spawn } from "child_process";
import * as path from "path";
import * as vscode from "vscode";
import { ConfigService } from "./config";
import { cannotStartPython, offerInstall } from "./install";
import { GenerateStatus } from "./protocol";
import { MIN_GENERATOR, generatorBelowMinimum, generatorVersion } from "./quickuvm";
import { NO_PYTHON } from "./requirements";
import { parseQuvm } from "./yamlops";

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
    /** asks the installed quick-uvm for its version again (`ResolveService`) */
    private readonly reprobe?: () => Promise<void>,
    /** hears which elements ("all" = the bench) were just generated. Called HERE,
     *  after every successful run: left to the callers, the Generate button did not */
    private readonly generated?: (nodeIds: readonly string[] | "all") => Promise<void>
  ) {}

  /**
   * Refuses to run a quick-uvm KNOWN to be older than `MIN_GENERATOR`: the
   * extension's rules are those of the minimum and newer, and an older generator
   * writes benches they no longer guard against. Asked again first — the user
   * may have upgraded in a terminal since the last probe — and lifted only by
   * an answer: a re-probe that fails (a timeout, a launcher that does not
   * start) makes the version unknown, and must not let the old generator run
   * (review). A version unknown from the start is not refused: the generator
   * gives its own error if it cannot run. No status is set: nothing ran, and
   * the chip would say "generate failed".
   */
  private async refuseOldGenerator(): Promise<boolean> {
    const before = generatorBelowMinimum();
    if (!before) {
      return false;
    }
    await this.reprobe?.();
    if (generatorVersion() && !generatorBelowMinimum()) {
      return false;
    }
    const old = generatorBelowMinimum() ?? before;
    void vscode.window.showErrorMessage(
      vscode.l10n.t(
        "QuickUVM Architect: quick-uvm {0} is installed, and the extension needs {1} or newer — upgrade quick-uvm, then generate again.",
        old,
        MIN_GENERATOR
      )
    );
    return true;
  }

  /** quick-uvm did not run at all: its command is not found, and the Python tried
   *  after it either does not start or does not have the package */
  private notInstalled(
    r: { code: number; enoent: boolean; err: string },
    cfg: vscode.WorkspaceConfiguration
  ): boolean {
    const python = cfg.get<string>("python", "python");
    if (r.enoent || r.code === NO_PYTHON) {
      cannotStartPython(python);
    } else if (offerInstall(r.err, python, () => void this.reprobe?.(), true)) {
      this.log.appendLine(r.err.trimEnd());
    } else {
      return false;
    }
    // the status chip also shows the launch failure (EN message — docs/05)
    this.setStatus(false, -1, "quick-uvm is not installed");
    return true;
  }

  /**
   * quick-uvm reads the disk: the configuration and every block it composes, at any
   * depth, are saved first. "Connect" and the port gestures leave a block's file
   * unsaved, and the bench was then refused for what the editor already showed as
   * done — or generated, with success, from the block as it was before.
   * @returns false when a file could not be saved (said): nothing is generated then
   */
  private async saveBench(uri: vscode.Uri): Promise<boolean> {
    for (const u of await benchFiles(uri)) {
      const doc = openDoc(u);
      if (!doc?.isDirty) {
        continue;
      }
      const name = path.basename(u.fsPath);
      let saved = false;
      try {
        saved = await doc.save();
      } catch (e) {
        this.log.appendLine(`[generate] ${name}: ${String(e)}`);
      }
      if (!saved) {
        void vscode.window.showErrorMessage(
          vscode.l10n.t(
            "QuickUVM Architect: {0} could not be saved, and quick-uvm reads the saved files — nothing was generated.",
            name
          )
        );
        return false;
      }
      if (u.fsPath !== uri.fsPath) {
        this.log.appendLine(`[generate] saved the composed block ${name}`);
      }
    }
    return true;
  }

  private setStatus(ok: boolean, code: number, detail: string): void {
    this.status = { ok, code, detail, at: new Date().toISOString() };
    this.statusEmitter.fire(this.status);
  }

  /** @returns true when quick-uvm ran and succeeded. */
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
    if (await this.refuseOldGenerator()) {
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

    if (!(await this.saveBench(uri))) {
      return false;
    }

    const root = vscode.workspace.workspaceFolders?.[0];
    const cfg = vscode.workspace.getConfiguration("quickuvm", root?.uri);
    const outDir = cfg.get<string>("outputDir", "tb");
    const cwd = root?.uri.fsPath ?? path.dirname(uri.fsPath);
    const args = ["generate", "-c", uri.fsPath, "-o", outDir];
    const abs = path.isAbsolute(outDir) ? outDir : path.join(cwd, outDir);

    this.log.appendLine(
      `[generate] ${cfg.get<string>("quickUvm", "quick-uvm")} ${args.join(" ")}`
    );
    forgetCommands(); // it may have been installed since it was last looked for
    const r = await invokeQuickUvm(args, cwd, cfg, undefined, (line) =>
      this.log.appendLine(`[generate] ${line}`)
    );
    if (this.notInstalled(r, cfg)) {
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
      await this.generated?.("all");
      // not awaited: a notification that hides by itself never answers
      void vscode.window
        .showInformationMessage(
          vscode.l10n.t("QuickUVM Architect: testbench generated in {0}.", abs),
          vscode.l10n.t("Show Files")
        )
        .then((pick) =>
          pick
            ? vscode.commands.executeCommand("revealInExplorer", vscode.Uri.file(abs))
            : undefined
        );
    } else {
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
  async generateItem(nodeId: string, label: string, files: string[]): Promise<boolean> {
    const uri = this.config.configUri;
    if (!uri || files.length === 0) {
      return false;
    }
    if (await this.refuseOldGenerator()) {
      return false;
    }
    if (!(await this.saveBench(uri))) {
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
    this.log.appendLine(`[generate-item] ${label}: ${files.length} file(s)`);
    forgetCommands();
    const r = await invokeQuickUvm(args, cwd, cfg);
    if (this.notInstalled(r, cfg)) {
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
      await this.generated?.([nodeId]);
      void vscode.window.showInformationMessage(
        vscode.l10n.t("QuickUVM Architect: generated {0}.", label)
      );
    } else {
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

function openDoc(uri: vscode.Uri): vscode.TextDocument | undefined {
  return vscode.workspace.textDocuments.find((d) => d.uri.toString() === uri.toString());
}

/** a configuration and the blocks it composes, nested ones included: as the editors
 *  show them, else as on the disk. A file that is not there is left to quick-uvm. */
async function benchFiles(top: vscode.Uri): Promise<vscode.Uri[]> {
  const files = [top];
  const seen = new Set([top.toString()]);
  for (const uri of files) {
    let text: string;
    try {
      text =
        openDoc(uri)?.getText() ??
        Buffer.from(await vscode.workspace.fs.readFile(uri)).toString("utf8");
    } catch {
      continue;
    }
    const subs: unknown = parseQuvm(text).subenvs;
    for (const s of Array.isArray(subs) ? subs : []) {
      const block = (s as { config?: unknown } | null)?.config;
      if (typeof block !== "string" || !block) {
        continue;
      }
      const child = vscode.Uri.file(path.resolve(path.dirname(uri.fsPath), block));
      if (!seen.has(child.toString())) {
        seen.add(child.toString());
        files.push(child);
      }
    }
  }
  return files;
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
  stop?: AbortSignal,
  note?: (line: string) => void
): Promise<{ code: number; out: string; err: string; enoent: boolean }> {
  const command = cfg.get<string>("quickUvm", "quick-uvm");
  if (!absent.has(command)) {
    const r = await run(command, args, cwd, stop);
    if (!r.enoent) {
      return r;
    }
    absent.add(command);
  }
  const python = cfg.get<string>("python", "python");
  const shim = "from quick_uvm.cli import main; main()";
  note?.(`fallback: ${python} -c "${shim}" …`);
  return run(python, ["-c", shim, ...args], cwd, stop);
}

/** the commands that were not found: three processes run after every save, and each
 *  began with a start that failed */
const absent = new Set<string>();

/** Look for the command again: the setting changed, quick-uvm may have been
 *  installed (the version probe), or the user asked for a generation. */
export function forgetCommands(): void {
  absent.clear();
}
