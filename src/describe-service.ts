// One start of quick-uvm for what three used to answer. After a saved change the
// extension needs the element -> files map (`manifest`), what the generator supplies
// by itself (`resolve`) and what a generation would change (`status`): three Python
// starts of about a second each. `quick-uvm describe` answers all three from one
// reading of the files, and the two services that use the answer (`GenStateService`,
// `ResolveService`) share it here: whoever asks first starts the process, whoever asks
// about the same files meanwhile, or afterwards, gets the same answer.
//
// A quick-uvm without the command gives `null`, and each service asks its own question
// as before: the three commands are still there, and the minimum stays what it is.

import * as fs from "fs";
import * as path from "path";
import * as vscode from "vscode";
import { savedKey } from "./benchfiles";
import { invokeQuickUvm } from "./generate";
import { changedEntries, type Manifest, type StatusFile } from "./genstate";
import { generatorAtLeast, generatorVersion } from "./quickuvm";
import { NO_PYTHON, missingTool } from "./requirements";
import { asResolved, crashed, type ResolvedConfig } from "./resolved";

/** what quick-uvm printed, and whether it was quick-uvm at all */
export interface Run {
  code: number;
  out: string;
  err: string;
  enoent: boolean;
}

/** did quick-uvm run? Not found, no Python, not installed in it: nothing was said
 *  about the files, and the next question asks again */
export const ranAtAll = (r: Run): boolean =>
  !r.enoent && r.code >= 0 && r.code !== NO_PYTHON && !missingTool(r.err);

export interface BenchAnswer extends Run {
  ran: boolean;
  manifest?: Manifest;
  resolved?: ResolvedConfig | null;
  /** the files a generation would change */
  changed?: ReadonlySet<string>;
  /** a generated file could not be read: `changed` does not know about it, and it may
   *  be readable again without a new modification time (a lock, a permission) */
  partial?: boolean;
}

/** name -> modification time and size, of the files right in a folder */
export type Stamps = ReadonlyMap<string, string>;

/** a file's modification time and size, null when it is not there */
export async function stampOf(file: string): Promise<string | null> {
  try {
    const s = await fs.promises.stat(file);
    return `${s.mtimeMs}/${s.size}`;
  } catch {
    return null;
  }
}

async function stampsIn(dir: string): Promise<Stamps> {
  const names = await fs.promises.readdir(dir).catch((): string[] => []);
  const out = new Map<string, string>();
  await Promise.all(
    names.map(async (n) => {
      const s = await stampOf(path.join(dir, n));
      if (s !== null) {
        out.set(n, s);
      }
    })
  );
  return out;
}

interface Question {
  /** the saved files it is about, the output folder and the generator asked */
  about: string;
  /** the output folder as it was BEFORE quick-uvm looked at it */
  stamps: Promise<Stamps>;
  answer: Promise<BenchAnswer | null>;
}

export class DescribeService {
  private last: Question | undefined;
  /** the generators that do not know the command, by setting and by the version last
   *  heard of, which a quick-uvm installed since may not have: kept until `forget` */
  private readonly without = new Set<string>();

  constructor(private readonly log: vscode.OutputChannel) {}

  /**
   * The answer about a configuration as it is on the DISK; null where this quick-uvm
   * cannot give one in one piece (ask the three commands). `still`, for the part that
   * is about the generated files: does the folder the answer was given about, as it was
   * before quick-uvm looked, still hold? If not, it is asked again.
   */
  async ask(
    config: vscode.Uri,
    outDir: string,
    still?: (stamps: Stamps) => boolean
  ): Promise<BenchAnswer | null> {
    const root = vscode.workspace.workspaceFolders?.[0];
    const cfg = vscode.workspace.getConfiguration("quickuvm", root?.uri);
    const version = generatorVersion();
    const tool = [cfg.get<string>("quickUvm", ""), cfg.get<string>("python", ""), version ?? ""].join("\n");
    if ((version && !generatorAtLeast(1, 14)) || this.without.has(tool)) {
      return null;
    }
    outDir = path.resolve(outDir); // one spelling, whoever asks
    const about = [tool, outDir, config.toString(), await savedKey(config)].join("\n");
    for (let last = this.last; last?.about === about; last = this.last) {
      if (!still || still(await last.stamps)) {
        return last.answer;
      }
      if (last === this.last) {
        break; // the generated files have moved since: a new question
      }
    }
    const stamps = stampsIn(outDir);
    const mine: Question = {
      about,
      stamps,
      answer: stamps.then(async () => {
        const r = await invokeQuickUvm(
          ["describe", "-c", config.fsPath, "-o", outDir],
          root?.uri.fsPath ?? path.dirname(config.fsPath),
          cfg
        );
        const ran = ranAtAll(r);
        if (!ran && this.last === mine) {
          this.last = undefined;
        }
        if (ran && r.code !== 0) {
          if (/No such command/i.test(r.err)) {
            this.without.add(tool);
            return null;
          }
          if (crashed(r.err)) {
            // one part of the three may still have an answer
            this.log.appendLine(`[describe] ${r.err.trim()}`);
            return null;
          }
        }
        return { ...r, ran, ...(r.code === 0 ? this.read(r.out) : {}) };
      }),
    };
    this.last = mine;
    return mine.answer;
  }

  private read(out: string): Pick<BenchAnswer, "manifest" | "resolved" | "changed" | "partial"> {
    try {
      const d = JSON.parse(out) as {
        manifest?: Manifest;
        resolved?: unknown;
        status?: { files?: StatusFile[] };
      };
      const files = d.status?.files ?? [];
      const unread = files.filter((f) => f.state === "unreadable");
      for (const f of unread) {
        this.log.appendLine(`[describe] ${f.error ?? f.file}`);
      }
      return {
        manifest: d.manifest,
        resolved: asResolved(d.resolved),
        changed: changedEntries(files),
        partial: unread.length > 0,
      };
    } catch (e) {
      this.log.appendLine(`[describe] could not parse the answer: ${String(e)}`);
      return {};
    }
  }

  /** The next question is asked again: the user has just run quick-uvm, and it may
   *  not be the one that answered last. */
  forget(): void {
    this.last = undefined;
    this.without.clear();
  }
}
