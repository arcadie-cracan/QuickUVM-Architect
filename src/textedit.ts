// The minimal text edit between two versions of a document (docs/08 R4) — a PURE
// module (no vscode), tested in Node (scripts/test-textedit.mjs).
//
// Every gesture produces a new YAML text through a surgical `yaml` Document
// mutation, but the host used to apply it as a whole-document replace. That hid
// the one fact the user most wants to see after a gesture — WHAT changed — and
// made the undo stack and the editor's view churn on the unchanged lines. The
// common prefix/suffix of the two texts gives the smallest single replacement
// that turns the old text into the new one; its new range is what the editor
// highlights (R4) and the only range the WorkspaceEdit touches.

export interface MinimalEdit {
  /** offset in the OLD text where the replacement starts */
  start: number;
  /** offset in the OLD text where the replaced span ends (exclusive) */
  end: number;
  /** the replacement text; empty for a pure deletion */
  text: string;
}

const NL = "\n";

/**
 * The smallest single replacement turning `oldText` into `newText`, or null
 * when they are identical. The suffix never overlaps the prefix: for
 * `"aa" -> "aaa"` the prefix takes both `a`, and the insertion lands at the
 * end. Pure insertions and deletions are then slid to a line boundary when an
 * equivalent position exists (see `alignToLines`).
 */
export function minimalEdit(oldText: string, newText: string): MinimalEdit | null {
  if (oldText === newText) {
    return null;
  }
  const oldLen = oldText.length;
  const newLen = newText.length;
  let prefix = 0;
  const maxPrefix = Math.min(oldLen, newLen);
  while (prefix < maxPrefix && oldText.charCodeAt(prefix) === newText.charCodeAt(prefix)) {
    prefix++;
  }
  let suffix = 0;
  const maxSuffix = Math.min(oldLen, newLen) - prefix;
  while (
    suffix < maxSuffix &&
    oldText.charCodeAt(oldLen - 1 - suffix) === newText.charCodeAt(newLen - 1 - suffix)
  ) {
    suffix++;
  }
  return alignToLines(oldText, {
    start: prefix,
    end: oldLen - suffix,
    text: newText.slice(prefix, newLen - suffix),
  });
}

/**
 * Slides a pure insertion or a pure deletion to a LINE boundary when an
 * equivalent position exists. The common-prefix walk stops at the first
 * differing character, which for a new list item lands mid-line: inserting
 * "  - name: mid" + newline before "  - name: rsp" is first found as
 * "mid" + newline + "  - name: " after the shared "  - name: " — the same edit,
 * but a highlight starting at "mid" and ending inside the next entry.
 * Replacements are left alone. The nearest aligned position wins (left first).
 */
function alignToLines(oldText: string, e: MinimalEdit): MinimalEdit {
  const lineStart = (i: number): boolean => i === 0 || oldText[i - 1] === NL;
  if (e.end === e.start && e.text.length) {
    // insertion: an equivalent position one step LEFT exists when the char
    // before it equals the last inserted char (rotate it to the front)
    let best: MinimalEdit | null = null;
    let start = e.start;
    let text = e.text;
    const check = (): void => {
      if (!best && lineStart(start) && text.endsWith(NL)) {
        best = { start, end: start, text };
      }
    };
    check();
    while (!best && start > 0 && oldText[start - 1] === text[text.length - 1]) {
      text = oldText[start - 1] + text.slice(0, -1);
      start--;
      check();
    }
    start = e.start;
    text = e.text;
    while (!best && start < oldText.length && oldText[start] === text[0]) {
      text = text.slice(1) + oldText[start];
      start++;
      check();
    }
    return best ?? e;
  }
  if (e.text === "" && e.end > e.start) {
    // deletion: moving the window left by one keeps the result when the char
    // entering it equals the char leaving it
    let best: MinimalEdit | null = null;
    let start = e.start;
    let end = e.end;
    const check = (): void => {
      if (!best && lineStart(start) && oldText[end - 1] === NL) {
        best = { start, end, text: "" };
      }
    };
    check();
    while (!best && start > 0 && oldText[start - 1] === oldText[end - 1]) {
      start--;
      end--;
      check();
    }
    start = e.start;
    end = e.end;
    while (!best && end < oldText.length && oldText[start] === oldText[end]) {
      start++;
      end++;
      check();
    }
    return best ?? e;
  }
  return e;
}

/**
 * The span of the change in the NEW text — what to highlight after the edit.
 * A pure deletion has an empty span at `start`; the editor still gets a
 * position to reveal.
 */
export function changedSpan(edit: MinimalEdit): { start: number; end: number } {
  return { start: edit.start, end: edit.start + edit.text.length };
}

/**
 * Widens a span to whole lines of `text` (start of the first line, end of the
 * last line, newline excluded): a gesture's change is read as YAML lines, and a
 * highlight that starts mid-key is harder to see than the whole entry.
 */
export function wholeLines(
  text: string,
  span: { start: number; end: number }
): { start: number; end: number } {
  let start = Math.min(span.start, text.length);
  while (start > 0 && text[start - 1] !== NL) {
    start--;
  }
  let end = Math.min(Math.max(span.end, span.start), text.length);
  // a span ending right after a newline belongs to the previous line, not the next
  if (end > start && text[end - 1] === NL) {
    end--;
    if (end > start && text[end - 1] === "\r") {
      end--;
    }
  }
  while (end < text.length && text[end] !== NL && text[end] !== "\r") {
    end++;
  }
  return { start, end };
}

/** the line end a text mostly uses: `"\r\n"` when its CRLF line ends outnumber
 *  its lone LF ones, else `"\n"` (a text with no line end is LF) */
export function lineEndOf(text: string): "\r\n" | "\n" {
  let crlf = 0;
  let lf = 0;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
    if (i > 0 && text.charCodeAt(i - 1) === 13) {
      crlf++;
    } else {
      lf++;
    }
  }
  return crlf > lf ? "\r\n" : "\n";
}

/**
 * `newText` with the line ends `oldText` uses. A gesture's mutation goes
 * through the `yaml` library, which writes LF: on a CRLF file — every file
 * typed or written with `Set-Content` on Windows — the "minimal" edit then
 * covered the whole file, from the first line end to the last, and so did the
 * YAML link's highlight, the undo step and the preview's counts (`+57 -56`
 * where the gesture adds one line; the validation checklist of Dec 2026). The
 * text is the mutation's, its line ends are the file's. Applied wherever a
 * gesture's text meets a document: `applyTextChange`, the multi-file writes,
 * the preview (`src/preview.ts`).
 */
export function withLineEnds(
  oldText: string,
  newText: string,
  /** the document's own line end, when there is a document: a text with no
   *  line end yet (an empty file) tells nothing, and VS Code gives such a
   *  buffer `files.eol` (CRLF on Windows) — review finding */
  eol: "\r\n" | "\n" = lineEndOf(oldText)
): string {
  if (newText === oldText) {
    return oldText; // a mutation's no-op stays one, mixed line ends included
  }
  const lf = newText.replace(/\r\n/g, "\n");
  return eol === "\r\n" ? lf.replace(/\n/g, "\r\n") : lf;
}

/**
 * What a gesture writes into a document: the minimal edit between the
 * document's text and the mutation's, the latter with the document's line ends
 * (`withLineEnds`), and the span of the NEW text to highlight (`wholeLines`).
 * Both are measured on the same text — the first cut measured the span on the
 * mutation's LF text while the edit was the CRLF one, and on a CRLF file the
 * highlight drifted one character per line above the change (review finding).
 * Null when nothing changes.
 */
export function gestureChange(
  oldText: string,
  newText: string,
  eol?: "\r\n" | "\n"
): { edit: MinimalEdit; span: { start: number; end: number } } | null {
  const applied = withLineEnds(oldText, newText, eol);
  const edit = minimalEdit(oldText, applied);
  return edit ? { edit, span: wholeLines(applied, changedSpan(edit)) } : null;
}
