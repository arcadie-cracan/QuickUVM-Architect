// The generation-state badges on the verification-hierarchy tree (docs/07 line 1).
//
// The vocabulary is deliberately VS Code's own, so nothing has to be learned:
//
//   ●  green   unsaved       the mark VS Code puts on a dirty editor tab
//   U  amber   not generated git's "untracked": it exists, the tool has no record
//   M  blue    stale         git's "modified": a generation would change its files
//
// Colour carries it at a glance and the badge is the fallback — in High Contrast
// themes VS Code flattens decoration colours, and colour alone is unreadable for
// colour-blind users, so neither channel is allowed to be load-bearing on its own.
//
// A `FileDecorationProvider` badges the tree items, driven by the generation-state
// service. The tree items carry
// a synthetic `quvm-gen://element/<id>` resourceUri (set in tbtree.ts) so the
// provider can match them without touching the real filesystem.

import * as vscode from "vscode";
import type { ElementStatus } from "./status";

const GEN_SCHEME = "quvm-gen";

/** The synthetic resourceUri for a verification element id (`agent:cmd`, `sb:sbd`,
 *  `probes`, `vsqr`, …). Encoded in the path so the provider can decode it back. */
export function genElementUri(elementId: string): vscode.Uri {
  return vscode.Uri.from({
    scheme: GEN_SCHEME,
    path: "/" + encodeURIComponent(elementId),
  });
}

export class GenDecorationProvider implements vscode.FileDecorationProvider {
  private readonly emitter = new vscode.EventEmitter<undefined>();
  readonly onDidChangeFileDecorations = this.emitter.event;

  constructor(
    private readonly unsaved: () => ReadonlySet<string>,
    private readonly missing: () => ReadonlySet<string>,
    private readonly stale: () => ReadonlySet<string>
  ) {}

  /** Re-query every decoration (a state set changed). */
  refresh(): void {
    this.emitter.fire(undefined);
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== GEN_SCHEME) {
      return undefined;
    }
    const elementId = decodeURIComponent(uri.path.replace(/^\//, ""));
    // most urgent first: unsaved > not generated > stale
    if (this.unsaved().has(elementId)) {
      return {
        badge: "●",
        tooltip: vscode.l10n.t("New — not saved to the configuration yet"),
        color: new vscode.ThemeColor("gitDecoration.untrackedResourceForeground"),
      };
    }
    if (this.missing().has(elementId)) {
      return {
        badge: "U",
        tooltip: vscode.l10n.t("Not generated — run Generate Testbench"),
        color: new vscode.ThemeColor("list.warningForeground"),
      };
    }
    if (this.stale().has(elementId)) {
      return {
        badge: "M",
        tooltip: vscode.l10n.t("Modified — Generate Testbench would change its files"),
        color: new vscode.ThemeColor("charts.blue"),
      };
    }
    return undefined;
  }

  dispose(): void {
    this.emitter.dispose();
  }
}

/**
 * docs/08 R3 — the validation findings on the verification-tree rows, the SAME
 * findings the diagram badges show (`statusIdsTree`, bubbled up onto Env so the
 * parent row never looks clean with broken children underneath). ✕ for an error,
 * ! for a warning, in the list's own error/warning colors; the messages in the
 * tooltip. Recomputed from the source of truth on every overlay refresh — never
 * persisted (the Capella lesson: markers you must delete by hand).
 */
export class FindingDecorationProvider implements vscode.FileDecorationProvider {
  private readonly emitter = new vscode.EventEmitter<undefined>();
  readonly onDidChangeFileDecorations = this.emitter.event;

  constructor(private readonly status: () => ReadonlyMap<string, ElementStatus>) {}

  refresh(): void {
    this.emitter.fire(undefined);
  }

  provideFileDecoration(uri: vscode.Uri): vscode.FileDecoration | undefined {
    if (uri.scheme !== GEN_SCHEME) {
      return undefined;
    }
    const elementId = decodeURIComponent(uri.path.replace(/^\//, ""));
    const st = this.status().get(elementId);
    if (!st) {
      return undefined;
    }
    const error = st.severity === "error";
    return {
      badge: error ? "\u2715" : "!",
      tooltip: st.messages.join("\n"),
      color: new vscode.ThemeColor(
        error ? "list.errorForeground" : "list.warningForeground"
      ),
    };
  }

  dispose(): void {
    this.emitter.dispose();
  }
}
