// One check of an output folder against a fresh generation of its
// configuration — the steps around the pure rule of `src/sections.ts`, with no
// VS Code in them (`test:sections` runs them on real folders with a stand-in
// generator; the host, `src/sections-service.ts`, supplies the real one).
//
// What it decides besides the rule:
//
//   - WHICH generator this is. The fixed one (arcadie-cracan/QuickUVM#139)
//     writes `quickuvm_sections.json` at every generation; without that file
//     after a successful run, the generator is an older one. WITH the file the
//     answer is not known: it may be left from a newer generator (a downgrade,
//     a bench committed by a colleague). Only a generation says — the fresh
//     one, which has the file or does not.
//   - when to STAND DOWN: the generator keeps its own record and there is
//     nothing remembered here that it does not know. A folder this extension
//     has a memory of is judged one last time first: the fixed generator's
//     first run over an older bench keeps what it finds, and the bodies this
//     extension KNOWS were left behind would otherwise never be named.
//   - when NOT to judge: the fresh generation failed or wrote nothing (a
//     wrapper that maps paths), or the configuration changed between the two
//     runs. Nothing is claimed then.
//
// Nothing here writes into the output folder. The fresh generation goes to a
// temporary folder outside the workspace and is removed.

import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  SECTIONS_RECORD,
  SECTION_FILE_MAX,
  SectionMemory,
  SectionRef,
  cleanMemory,
  judgeSections,
  sectionPairs,
} from "./sections";

/** the temporary folders of the fresh generations (swept by age: a run that
 *  outlives its window leaves one) */
export const FRESH_PREFIX = "quickuvm-fresh-";

export interface FreshRun {
  ok: boolean;
  /** why not, for the log */
  detail?: string;
}

export interface CheckInput {
  /** the output folder, absolute */
  outAbs: string;
  /** there was something in the folder BEFORE the in-place generation */
  existed: boolean;
  /** `--only` files (relative to the output folder); absent = the whole bench */
  only?: string[];
  /** the in-place generation was REFUSED (a message about a marked section):
   *  the folder is judged anyway — a body quick-uvm takes for hand-written
   *  code may be one it generated itself */
  refused?: boolean;
  /** what is remembered for this folder (as stored: it is cleaned here) */
  memory: unknown;
  /** does this generator keep its own record — `undefined` = not known yet */
  writesRecord: boolean | undefined;
  /** runs `quick-uvm generate -c <config> -o <dir>` */
  generateFresh: (dir: string) => Promise<FreshRun>;
  /** true when the configuration is no longer the one the in-place run read */
  configChanged?: () => Promise<boolean>;
  /** where the temporary folder is made (tests) */
  tmpRoot?: string;
}

export interface CheckOutcome {
  kind: "judged" | "stood-down" | "skipped";
  /** for the log: why nothing was judged */
  why?: string;
  stale: SectionRef[];
  review: SectionRef[];
  /** what to remember for the folder now; `undefined` = forget it */
  memory: SectionMemory | undefined;
  writesRecord: boolean | undefined;
  /** the files that were compared (relative, `/`) */
  checked: string[];
}

async function walk(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const e of await fs.promises.readdir(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...(await walk(p, base)));
    } else if (e.isFile()) {
      out.push(path.relative(base, p).replace(/\\/g, "/"));
    }
  }
  return out;
}

async function readText(file: string): Promise<string | null> {
  try {
    const st = await fs.promises.stat(file);
    if (!st.isFile() || st.size > SECTION_FILE_MAX) {
      return null;
    }
    return await fs.promises.readFile(file, "utf8");
  } catch {
    return null;
  }
}

const exists = (file: string): Promise<boolean> =>
  fs.promises.access(file).then(
    () => true,
    () => false
  );

/** removes a temporary folder; Windows may hold a file for a moment */
export function removeFresh(dir: string): Promise<void> {
  return fs.promises
    .rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    .catch(() => undefined);
}

/** removes the fresh-generation folders older than `olderThanMs` (left by a
 *  run that was cut short); returns how many went */
export async function sweepFresh(olderThanMs: number, tmpRoot = os.tmpdir()): Promise<number> {
  let n = 0;
  let names: string[] = [];
  try {
    names = await fs.promises.readdir(tmpRoot);
  } catch {
    return 0;
  }
  const now = Date.now();
  for (const name of names) {
    if (!name.startsWith(FRESH_PREFIX)) {
      continue;
    }
    const dir = path.join(tmpRoot, name);
    try {
      const st = await fs.promises.stat(dir);
      if (st.isDirectory() && now - st.mtimeMs > olderThanMs) {
        await removeFresh(dir);
        n += 1;
      }
    } catch {
      // gone meanwhile
    }
  }
  return n;
}

export async function checkSections(c: CheckInput): Promise<CheckOutcome> {
  const none = { stale: [] as SectionRef[], review: [] as SectionRef[], checked: [] as string[] };
  const hasMemory = Object.keys(cleanMemory(c.memory).gen).length > 0;
  const record = await exists(path.join(c.outAbs, SECTIONS_RECORD));
  let writesRecord = c.writesRecord;
  if (!c.refused && !record) {
    // a SUCCESSFUL run of the fixed generator always leaves its record (a
    // refused one may stop before writing it: that says nothing)
    writesRecord = false;
  }
  if (record && !c.refused && !c.existed) {
    // the folder was empty: this very run wrote the record
    return { kind: "stood-down", ...none, memory: undefined, writesRecord: true };
  }
  if (writesRecord === true && !hasMemory) {
    return { kind: "stood-down", ...none, memory: undefined, writesRecord: true };
  }

  let fresh: string | undefined;
  try {
    let freshDir = c.outAbs;
    if (c.existed || c.refused) {
      fresh = await fs.promises.mkdtemp(path.join(c.tmpRoot ?? os.tmpdir(), FRESH_PREFIX));
      const r = await c.generateFresh(fresh);
      if (!r.ok) {
        // After a run that SUCCEEDED in place, the folder has changed and
        // nobody looked: what was remembered no longer describes it, and a
        // wrong memory is worse than none. After a refusal the configuration
        // itself may be what quick-uvm refuses: nothing is known either way.
        return {
          kind: "skipped",
          why: r.detail ?? "the fresh generation failed",
          ...none,
          memory: c.refused ? (c.memory as SectionMemory | undefined) : undefined,
          writesRecord,
        };
      }
      freshDir = fresh;
      // a generation into an empty folder says which generator this is
      writesRecord = await exists(path.join(fresh, SECTIONS_RECORD));
      if (writesRecord && !hasMemory) {
        return { kind: "stood-down", ...none, memory: undefined, writesRecord: true };
      }
    }
    const only = c.only ? new Set(c.only.map((f) => f.replace(/\\/g, "/"))) : null;
    const names = (await walk(freshDir)).filter(
      (f) => f !== SECTIONS_RECORD && (!only || only.has(f))
    );
    if (names.length === 0) {
      return {
        kind: "skipped",
        why: "the fresh generation left no file to compare with",
        ...none,
        memory: c.memory as SectionMemory | undefined,
        writesRecord,
      };
    }
    if (c.configChanged && (await c.configChanged())) {
      return {
        kind: "skipped",
        why: "the configuration changed while the fresh generation ran",
        ...none,
        memory: c.memory as SectionMemory | undefined,
        writesRecord,
      };
    }
    const files: { file: string; disk: string | null; fresh: string }[] = [];
    for (const file of names) {
      const text = await readText(path.join(freshDir, file));
      if (text !== null) {
        files.push({
          file,
          disk: freshDir === c.outAbs ? text : await readText(path.join(c.outAbs, file)),
          fresh: text,
        });
      }
    }
    const verdict = judgeSections(sectionPairs(files), c.memory);
    // After a refusal only the FACTS are told (the generator's own message is
    // on screen): what is merely to look at is neither shown nor marked as
    // shown, so the next successful generation still puts it to the user.
    const memory: SectionMemory = c.refused
      ? { gen: verdict.memory.gen, seen: cleanMemory(c.memory).seen }
      : verdict.memory;
    return {
      kind: "judged",
      stale: verdict.stale,
      review: c.refused ? [] : verdict.review,
      // a generator with its own record takes over from here
      memory: record && writesRecord === true ? undefined : memory,
      writesRecord,
      checked: files.filter((f) => f.disk !== null).map((f) => f.file),
    };
  } finally {
    if (fresh) {
      await removeFresh(fresh);
    }
  }
}
