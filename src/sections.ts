// The generated bodies a regeneration leaves behind (pure; `test:sections`).
//
// Some marked sections of a generated file are not empty hooks: quick-uvm
// writes a body there from the configuration — the DUT instance of tb_top
// (`dut_connections`), the DUT stub, the predictor, the clock and reset
// generators. On quick-uvm 1.3.0 and older a regeneration keeps ANY body that
// differs from the freshly rendered one, and a body rendered for the previous
// configuration differs from it exactly as a hand edit does: add an agent,
// generate again, and tb_top still instantiates the DUT without that agent's
// ports (exit 0). Where the new configuration has no such section at all, the
// same body is "hand-written code with no home" and the generation is REFUSED.
// The generator that writes `quickuvm_sections.json` next to the files
// (arcadie-cracan/QuickUVM#139) refreshes such a body itself; for the ones
// before it, the host compares the output folder with a fresh generation
// (`src/sections-check.ts`) and this module says what a difference means.
//
// A difference alone means nothing (the filled-in predictor differs too). The
// rule works from a memory, kept per output folder: the fingerprint of the
// GENERATED body each section carried the last time it was in step.
//
//   - the body still has that fingerprint, and the configuration generates
//     something else: it was never edited and was LEFT BEHIND — a fact;
//   - the body is something else, and the configuration generates what it
//     generated when the section was last in step: an edit, the user's —
//     nothing to say;
//   - the body is something else AND what the configuration generates has
//     changed (or nothing is remembered about the section): the user's code
//     that may need the change, or a body left behind out of this extension's
//     sight (a generation in a terminal, a checkout) — nobody can tell, so it
//     is put to the user to LOOK AT, once per generated content.
//
// A memory can be out of date (the bench changed where the extension did not
// see it). That can only turn a fact into a question, never the reverse: a
// body is called left behind only when it IS a body quick-uvm generated.

import { createHash } from "crypto";

/** the file the fixed generator keeps next to the generated ones */
export const SECTIONS_RECORD = "quickuvm_sections.json";

/** a generated file is a few kilobytes; anything past this is not read (the
 *  marker expression backtracks on a file full of unterminated markers) */
export const SECTION_FILE_MAX = 2_000_000;

// the generator's own expression (`quick_uvm/merger.py`): a `//` or `#` marker,
// the body up to the end marker of the same name
const SECTION_RE =
  /(?:\/\/|#) pragma quickuvm custom (\S+) begin\n([\s\S]*?)(?:\/\/|#) pragma quickuvm custom \1 end/g;

/** section name -> body, for every marked section of a generated file, as the
 *  generator reads it: universal newlines (a file written on Windows has
 *  `\r\n` on disk), the LAST of two sections of one name. */
export function sectionBodies(text: string): Map<string, string> {
  const out = new Map<string, string>();
  if (text.length > SECTION_FILE_MAX) {
    return out;
  }
  for (const m of text.replace(/\r\n?/g, "\n").matchAll(SECTION_RE)) {
    out.set(m[1], m[2]);
  }
  return out;
}

// Python's `str.strip()` set — the generator's test for "no code here". JS's
// `trim()` differs from it on U+001C..1F, U+0085 and U+FEFF. Code points, not
// an expression: an editor must not be able to turn an escape into the
// character (U+2028 inside a regular expression literal ends the line).
const PY_SPACE = new Set<number>([
  0x09, 0x0a, 0x0b, 0x0c, 0x0d, 0x1c, 0x1d, 0x1e, 0x1f, 0x20, 0x85, 0xa0, 0x1680, 0x2028, 0x2029,
  0x202f, 0x205f, 0x3000,
]);
function blank(body: string): boolean {
  for (let i = 0; i < body.length; i++) {
    const c = body.charCodeAt(i);
    if (!PY_SPACE.has(c) && !(c >= 0x2000 && c <= 0x200a)) {
      return false;
    }
  }
  return true;
}

/** `""` for a body with no code (the generator ignores a whitespace-only
 *  body: the fresh one is taken), else a short hash of the exact body */
export function fingerprint(body: string): string {
  return blank(body)
    ? ""
    : createHash("sha256").update(body, "utf8").digest("hex").slice(0, 16);
}

export interface SectionRef {
  /** the file, relative to the output folder, with `/` */
  file: string;
  section: string;
}

export interface SectionPair extends SectionRef {
  /** the body in the output folder */
  disk: string;
  /** the body a fresh generation of the same configuration writes; `""`
   *  where the configuration generates no such section any more */
  fresh: string;
}

/** what is remembered per output folder, between generations */
export interface SectionMemory {
  /** key -> fingerprint of the GENERATED body the section carried when it was
   *  last in step (never `""`: an empty section has nothing to leave behind) */
  gen: Record<string, string>;
  /** key -> fingerprint of the generated content the user was last asked to
   *  look at this section for */
  seen: Record<string, string>;
}

export interface SectionVerdict {
  /** never edited, generated earlier, kept: a fact */
  stale: SectionRef[];
  /** differs from what the configuration generates, and may or may not be
   *  the user's: to look at — reported once per generated content */
  review: SectionRef[];
  memory: SectionMemory;
}

export const sectionKey = (r: SectionRef): string => `${r.file}|${r.section}`;

const strings = (v: unknown): Record<string, string> => {
  const out: Record<string, string> = {};
  if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) {
      if (typeof x === "string" && x !== "") {
        out[k] = x;
      }
    }
  }
  return out;
};

/** a memory as it comes back from storage: whatever is not a map of
 *  fingerprints is dropped (an unknown section is asked about, never assumed) */
export function cleanMemory(raw: unknown): SectionMemory {
  const m = raw && typeof raw === "object" ? (raw as { gen?: unknown; seen?: unknown }) : {};
  return { gen: strings(m.gen), seen: strings(m.seen) };
}

/** The sections of the files BOTH sides have: every section of the fresh
 *  file, and every section only the file on disk has (`fresh: ""` — the
 *  configuration no longer generates it; with code in it, quick-uvm refuses
 *  the generation). A file only one side has says nothing here (a backup, a
 *  simulation result, a file the configuration no longer generates). */
export function sectionPairs(
  files: { file: string; disk: string | null; fresh: string }[]
): SectionPair[] {
  const out: SectionPair[] = [];
  for (const f of files) {
    if (f.disk === null) {
      continue;
    }
    const disk = sectionBodies(f.disk);
    const fresh = sectionBodies(f.fresh);
    for (const [section, body] of fresh) {
      const on = disk.get(section);
      if (on !== undefined) {
        out.push({ file: f.file, section, disk: on, fresh: body });
      }
    }
    for (const [section, on] of disk) {
      if (!fresh.has(section)) {
        out.push({ file: f.file, section, disk: on, fresh: "" });
      }
    }
  }
  return out;
}

/**
 * Judges an output folder against a fresh generation of its configuration.
 * Only the sections given are judged and re-remembered; what the memory holds
 * for any other section stays (a `--only` run, a file another configuration
 * generates into the same folder).
 */
export function judgeSections(pairs: SectionPair[], prev: unknown): SectionVerdict {
  // a copy: every key below is read before it is written
  const memory = cleanMemory(prev);
  const stale: SectionRef[] = [];
  const review: SectionRef[] = [];
  for (const p of pairs) {
    const key = sectionKey(p);
    const ref: SectionRef = { file: p.file, section: p.section };
    const d = fingerprint(p.disk);
    const f = fingerprint(p.fresh);
    if (d === f) {
      // in step with the configuration: this IS the generated body
      if (f === "") {
        delete memory.gen[key];
      } else {
        memory.gen[key] = f;
      }
      delete memory.seen[key];
      continue;
    }
    if (d === "") {
      // nothing on disk to keep: the generator takes the fresh body
      continue;
    }
    const known = memory.gen[key];
    if (known === d) {
      stale.push(ref);
      continue;
    }
    if (f === "" || f === known) {
      // code where the configuration generates nothing, or an edit of a body
      // the configuration still generates as it did: the user's
      continue;
    }
    if (memory.seen[key] !== f) {
      review.push(ref);
    }
    memory.seen[key] = f;
  }
  return { stale, review, memory };
}

/** `tb_top.sv: dut_connections, cbox.sv: dut_logic` — at most `max` named */
export function sectionList(refs: SectionRef[], max = 4): string {
  const named = refs
    .slice(0, max)
    .map((r) => `${r.file}: ${r.section}`)
    .join(", ");
  return refs.length > max ? `${named}, … (+${refs.length - max})` : named;
}

/** Is a failed generation's message about the marked sections of the bench
 *  it ran over — the refusals an old body causes: code "with no home", and
 *  the guards that read a kept `dut_connections` (a clock "not connected to
 *  the DUT … inside the dut_connections pragma")? A configuration error says
 *  none of these, and needs no second run. */
export function refusalAboutSections(stderr: string): boolean {
  return /has no home in the regenerated file|loss of hand edits|\bpragma\b/i.test(stderr);
}
