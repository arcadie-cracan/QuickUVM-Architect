import * as vscode from "vscode";

/**
 * The questions of a gesture (docs/05), one after another.
 *
 * `showInputBox` / `showQuickPick` close their box with the answer, and VS Code gives the
 * focus back to the view the gesture came from; to a webview it gives it twice, the second
 * time some 50 ms later. A next question opened in between lost the focus to it and closed
 * by itself: the gesture ended as if it had been cancelled, without a word (seen in a real
 * window, Jan 2027: one round in five on a busy machine). Here an answered box stays until
 * the next one takes its place, as in VS Code's own multi-step inputs, so the focus never
 * goes back in the middle; after the last question it closes by itself.
 */
const STAYS_MS = 150;

interface Box extends vscode.QuickInput {
  readonly onDidAccept: vscode.Event<void>;
}

/** shows the box until it is answered (`answer` says with what; undefined: not yet) */
function until<A>(box: Box, answer: () => A | undefined | Promise<A | undefined>): Promise<A | undefined> {
  return new Promise((resolve) => {
    let over = false;
    box.onDidAccept(async () => {
      const a = over ? undefined : await answer();
      if (a !== undefined && !over) {
        over = true;
        resolve(a);
        setTimeout(() => box.dispose(), STAYS_MS);
      }
    });
    box.onDidHide(() => {
      if (!over) {
        over = true;
        resolve(undefined);
        box.dispose();
      }
    });
    box.show();
  });
}

/** `window.showInputBox` */
export function askInput(o: vscode.InputBoxOptions): Promise<string | undefined> {
  const box = vscode.window.createInputBox();
  box.title = o.title;
  box.prompt = o.prompt;
  box.placeholder = o.placeHolder;
  box.value = o.value ?? "";
  box.ignoreFocusOut = o.ignoreFocusOut ?? false;
  if (o.valueSelection) {
    box.valueSelection = o.valueSelection;
  }
  let asked = 0;
  /** judges the text; whether it can be accepted */
  const judge = async (v: string): Promise<boolean> => {
    const mine = ++asked;
    const said = o.validateInput?.(v);
    // (the answer of a rule that is not asynchronous is shown at once)
    const bad = said && typeof said === "object" && "then" in said ? await said : said;
    if (mine === asked) {
      box.validationMessage = (bad as string | vscode.InputBoxValidationMessage | null | undefined) || undefined;
    }
    return !bad || (typeof bad === "object" && "severity" in bad && bad.severity !== vscode.InputBoxValidationSeverity.Error);
  };
  // (what it opens with is not judged: the reason would hide the prompt, before a key)
  box.onDidChangeValue((v) => void judge(v));
  return until(box, async () => {
    const v = box.value;
    return (await judge(v)) ? v : undefined;
  });
}

type Items<T> = readonly T[] | Thenable<readonly T[]>;

/** `window.showQuickPick` */
export function askPick(items: Items<string>, o: vscode.QuickPickOptions & { canPickMany: true }): Promise<string[] | undefined>;
export function askPick(items: Items<string>, o?: vscode.QuickPickOptions): Promise<string | undefined>;
export function askPick<T extends vscode.QuickPickItem>(
  items: Items<T>,
  o: vscode.QuickPickOptions & { canPickMany: true }
): Promise<T[] | undefined>;
export function askPick<T extends vscode.QuickPickItem>(items: Items<T>, o?: vscode.QuickPickOptions): Promise<T | undefined>;
export async function askPick(
  given: Items<string | vscode.QuickPickItem>,
  o: vscode.QuickPickOptions = {}
): Promise<unknown> {
  const list: (vscode.QuickPickItem & { text?: string })[] = (await given).map((it) =>
    typeof it === "string" ? { label: it, text: it } : it
  );
  const box = vscode.window.createQuickPick<(typeof list)[number]>();
  box.title = o.title;
  box.placeholder = o.placeHolder;
  box.matchOnDescription = o.matchOnDescription ?? false;
  box.matchOnDetail = o.matchOnDetail ?? false;
  box.ignoreFocusOut = o.ignoreFocusOut ?? false;
  box.canSelectMany = o.canPickMany ?? false;
  box.items = list;
  const plain = (it: (typeof list)[number]): unknown => it.text ?? it;
  if (o.canPickMany) {
    box.selectedItems = list.filter((it) => it.picked);
    return until(box, () => box.selectedItems.map(plain));
  }
  return until(box, () => [...box.selectedItems, ...box.activeItems].slice(0, 1).map(plain)[0]);
}
