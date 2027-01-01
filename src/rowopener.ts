// A press on a row of our trees opens what the row names, also when the row is one that
// VS Code keeps stuck at the top of a scrolled tree. A press on a stuck row only
// scrolls the tree to the row and SELECTS it: the row's command does not run
// (`handleStickyScrollMouseEvent` in VS Code). In a section too short for its tree,
// "Env" was lit and the diagram went on showing something else until the second press.
//
// So a selection made by the user opens the row, unless the row's command does it: an
// ordinary press sends the selection and then the command, one right after the other.
// A press on the arrow of a stuck row selects it too, and only folds it: the fold
// follows at once. Not covered: a stuck row that is selected ALREADY while the diagram
// shows something else (a view opened from the other tree). VS Code reports no event
// for it; the press scrolls to the row, and the next one opens it.

import * as vscode from "vscode";

/** how long the command of an ordinary press is waited for */
const COMMAND_MS = 150;

/** the user wants ONE click to select only, in every list: VS Code runs the command on
 *  the second, on a stuck row too */
const doubleClickOpens = (): boolean =>
  vscode.workspace.getConfiguration("workbench.list").get("openMode") === "doubleClick";

export class RowOpener<T> implements vscode.Disposable {
  /** the rows being revealed by the extension: not the user's selections */
  private readonly revealing = new Map<string, number>();
  private runs = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** the row about to be opened */
  private next: string | undefined;
  private readonly subs: vscode.Disposable[];

  constructor(
    private readonly view: vscode.TreeView<T>,
    provider: vscode.TreeDataProvider<T>,
    private readonly key: (node: T) => string
  ) {
    const folded = (e: { element: T }): void => {
      if (key(e.element) === this.next) {
        this.cancel();
      }
    };
    this.subs = [
      view.onDidCollapseElement(folded),
      view.onDidExpandElement(folded),
      view.onDidChangeSelection(({ selection }) => {
        this.cancel();
        const node = selection[0];
        if (selection.length !== 1 || this.revealing.has(key(node)) || doubleClickOpens()) {
          return;
        }
        const command = (provider.getTreeItem(node) as vscode.TreeItem).command;
        const runs = this.runs;
        this.next = key(node);
        this.timer = setTimeout(() => {
          this.next = undefined;
          if (command && runs === this.runs) {
            void vscode.commands.executeCommand(command.command, ...(command.arguments ?? []));
          }
        }, COMMAND_MS);
      }),
    ];
  }

  private cancel(): void {
    clearTimeout(this.timer);
    this.next = undefined;
  }

  /** the command of a row runs (called by the command itself) */
  ran(): void {
    this.runs++;
  }

  /** selects the row of what the diagram shows; it opens nothing. The selection is
   *  reported before the reveal is answered. */
  reveal(node: T): void {
    const k = this.key(node);
    this.revealing.set(k, (this.revealing.get(k) ?? 0) + 1);
    const done = (): void => {
      const n = (this.revealing.get(k) ?? 1) - 1;
      if (n > 0) {
        this.revealing.set(k, n);
      } else {
        this.revealing.delete(k);
      }
    };
    Promise.resolve(this.view.reveal(node, { select: true, focus: false })).then(done, done);
  }

  dispose(): void {
    this.cancel();
    this.subs.forEach((s) => s.dispose());
  }
}
