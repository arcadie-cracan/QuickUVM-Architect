// Where a word stands in the code the user wrote in the generated files — PURE. The
// sections are read as quick-uvm reads them (`_SECTION_RE`, `fingerprint` in
// `quick_uvm/merger.py`). Said after a rename that cannot follow into that code: it is
// where the WORD is, in a comment or as another thing's name too.

import { createHash } from "crypto";

/** the file of the output folder with the fingerprint of every body quick-uvm generated */
export const SECTIONS_RECORD = "quickuvm_sections.json";

const SECTION =
  /(?:\/\/|#)[ \t]*pragma[ \t]+quickuvm[ \t]+custom[ \t]+(\S+)[ \t]+begin[ \t]*\n([\s\S]*?)(?:\/\/|#)[ \t]*pragma[ \t]+quickuvm[ \t]+custom[ \t]+\1[ \t]+end(?!\S)/g;

/** the bodies as they were generated: file -> section -> fingerprint; {} where there is
 *  no such file, and then every body counts as written by hand */
function generatedBodies(record: string | null): Record<string, Record<string, string>> {
  try {
    const files: unknown = (JSON.parse(record ?? "") as { files?: unknown } | null)?.files;
    return files !== null && typeof files === "object" ? (files as Record<string, Record<string, string>>) : {};
  } catch {
    return {};
  }
}

/** a word, and not a part of a longer name */
export const wholeWord = (word: string): RegExp => new RegExp(`(?<![\\w$])${word.replace(/[^\w]/g, "\\$&")}(?![\\w$])`);

export function sectionsWithWord(
  files: readonly { file: string; text: string }[],
  word: string,
  record: string | null
): { file: string; section: string }[] {
  const generated = generatedBodies(record);
  const whole = wholeWord(word);
  return files.flatMap(({ file, text }) =>
    [...text.replace(/\r\n/g, "\n").matchAll(SECTION)]
      .filter(([, section, body]) => {
        const was = generated[file]?.[section];
        const untouched = was && was === createHash("sha256").update(body).digest("hex").slice(0, 16);
        return !untouched && whole.test(body);
      })
      .map(([, section]) => ({ file, section }))
  );
}
