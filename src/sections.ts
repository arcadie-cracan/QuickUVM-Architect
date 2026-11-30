// The generated bodies a regeneration leaves behind (pure; `test:sections`).
//
// Some marked sections of a generated file are not empty hooks: quick-uvm
// writes a body there from the configuration — the DUT instance of tb_top
// (`dut_connections`), the DUT stub, the predictor, the clock and reset
// generators. On quick-uvm 1.3.0 and older a regeneration keeps ANY body that
// differs from the freshly rendered one, and a body rendered for the previous
// configuration differs from it exactly as a hand edit does: add an agent,
// generate again, and tb_top still instantiates the DUT without that agent's
// ports (exit 0). The generator that writes `quickuvm_sections.json` next to
// the files (arcadie-cracan/QuickUVM#139) refreshes such a body itself; for the
// ones before it, the host compares the output folder with a fresh generation
// and this module says which differences are a body LEFT BEHIND.
//
// It can say so only with a memory: the fingerprint of the generated body each
// section last carried (kept in the workspace state, per output folder). A
// body that still has that fingerprint was never edited; anything else is the
// user's and is left alone, silently. Without a memory for a section (a bench
// older than this check, another machine) nobody can tell — that is reported
// ONCE, as a question, not as a fact.

import { createHash } from "crypto";

/** the file the fixed generator keeps next to the generated ones — its
 *  presence after a generation means the generator refreshes by itself */
export const SECTIONS_RECORD = "quickuvm_sections.json";

// the generator's own expression (`quick_uvm/merger.py`): a `//` or `#` marker,
// the body up to the end marker of the same name
const SECTION_RE =
  /(?:\/\/|#) pragma quickuvm custom (\S+) begin\n([\s\S]*?)(?:\/\/|#) pragma quickuvm custom \1 end/g;

/** section name -> body, for every marked section of a generated file. The
 *  text is read with `\n` line ends, as the generator reads it: a file written
 *  on Windows (or checked out with autocrlf) has `\r\n` on disk. */
export function sectionBodies(text: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const m of text.replace(/\r\n/g, "\n").matchAll(SECTION_RE)) {
    if (!out.has(m[1])) {
      out.set(m[1], m[2]);
    }
  }
  return out;
}

/** `""` for a body with no code (the generator ignores a whitespace-only
 *  body: the fresh one is taken), else a short hash of the body */
export function fingerprint(body: string): string {
  return body.trim() === "" ? "" : createHash("sha256").update(body, "utf8").digest("hex").slice(0, 16);
}

export interface SectionRef {
  /** the file, relative to the output folder, with `/` */
  file: string;
  section: string;
}

export interface SectionPair extends SectionRef {
  /** the body in the output folder, after the generation */
  disk: string;
  /** the body a fresh generation of the same configuration writes */
  fresh: string;
}

/** what is remembered per output folder, between generations */
export interface SectionMemory {
  /** key -> fingerprint of the GENERATED body the section last carried */
  gen: Record<string, string>;
  /** key -> the difference already asked about (`<disk>:<fresh>`) */
  seen: Record<string, string>;
}

export interface SectionVerdict {
  /** never edited, generated for an earlier configuration, kept: a fact */
  stale: SectionRef[];
  /** differs from what the configuration generates, and nothing is known
   *  about it: the user's code or a body left behind — asked once */
  unknown: SectionRef[];
  memory: SectionMemory;
}

const keyOf = (r: SectionRef): string => `${r.file}|${r.section}`;

/** the sections of the files both sides have. A file only one side has says
 *  nothing here (a backup, a simulation result, a file the configuration no
 *  longer generates). */
export function sectionPairs(
  files: { file: string; disk: string | null; fresh: string }[]
): SectionPair[] {
  const out: SectionPair[] = [];
  for (const f of files) {
    if (f.disk === null) {
      continue;
    }
    const disk = sectionBodies(f.disk);
    for (const [section, fresh] of sectionBodies(f.fresh)) {
      const body = disk.get(section);
      if (body !== undefined) {
        out.push({ file: f.file, section, disk: body, fresh });
      }
    }
  }
  return out;
}

/**
 * Judges an output folder against a fresh generation of its configuration.
 * `full` = the pairs are the whole bench (a plain "Generate testbench"): what
 * the memory holds for anything else is dropped. With `--only` files the rest
 * of the memory is kept as it is.
 */
export function judgeSections(
  pairs: SectionPair[],
  prev: SectionMemory | undefined,
  full: boolean
): SectionVerdict {
  const before: SectionMemory = { gen: prev?.gen ?? {}, seen: prev?.seen ?? {} };
  const memory: SectionMemory = full
    ? { gen: {}, seen: {} }
    : { gen: { ...before.gen }, seen: { ...before.seen } };
  const stale: SectionRef[] = [];
  const unknown: SectionRef[] = [];
  for (const p of pairs) {
    const key = keyOf(p);
    const ref: SectionRef = { file: p.file, section: p.section };
    const d = fingerprint(p.disk);
    const f = fingerprint(p.fresh);
    if (d === f) {
      // in step with the configuration: this is the generated body
      memory.gen[key] = f;
      delete memory.seen[key];
      continue;
    }
    const known = before.gen[key];
    if (known !== undefined) {
      memory.gen[key] = known;
    }
    if (d === "") {
      // nothing on disk to keep: the generator takes the fresh body
      continue;
    }
    if (known !== undefined) {
      if (known === d) {
        stale.push(ref);
      }
      // else: edited since it was generated — the user's
      continue;
    }
    if (f === "") {
      // code in a section the configuration generates nothing into
      continue;
    }
    const mark = `${d}:${f}`;
    if (before.seen[key] !== mark) {
      unknown.push(ref);
    }
    memory.seen[key] = mark;
  }
  return { stale, unknown, memory };
}

/** `tb_top.sv: dut_connections, cbox.sv: dut_logic` — at most `max` named */
export function sectionList(refs: SectionRef[], max = 4): string {
  const named = refs.slice(0, max).map((r) => `${r.file}: ${r.section}`).join(", ");
  return refs.length > max ? `${named}, … (+${refs.length - max})` : named;
}
