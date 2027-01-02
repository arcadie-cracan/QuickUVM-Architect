// The boxes of `src/ask.ts` over a stub of `vscode.window`: a box that is shown puts its
// question to the stub's own `showInputBox` / `showQuickPick`, which answer for the test.
// Code for the inside of a stub module (`W()`: its `window`).
export const askStub = `
  G.order = []; // when each box came and went
  const boxOf = (ask) => () => {
    const on = { accept: [], hide: [], change: [] };
    const fire = (k, v) => on[k].forEach((f) => f(v));
    const b = {
      value: "", items: [], selectedItems: [], activeItems: [],
      onDidAccept: (f) => void on.accept.push(f), onDidHide: (f) => void on.hide.push(f), onDidChangeValue: (f) => void on.change.push(f),
      dispose() { G.order.push("closed: " + b.title); },
      async show() {
        G.order.push("shown: " + b.title + (b.validationMessage ? " !" + b.validationMessage : ""));
        const answered = await ask(b, (v) => { b.value = v; fire("change", v); return b.validationMessage || undefined; });
        if (answered) fire("accept");
        setTimeout(() => fire("hide"), 0); // (an answer that is refused leaves nothing else to do)
      },
    };
    return b;
  };
  const createInputBox = boxOf(async (b, typed) => {
    const v = await W().showInputBox({ title: b.title, prompt: b.prompt, placeHolder: b.placeholder, value: b.value, validateInput: typed });
    if (v !== undefined) typed(v);
    return v !== undefined;
  });
  const createQuickPick = boxOf(async (b) => {
    const plain = (i) => ("text" in i ? i.text : i);
    const r = await W().showQuickPick(b.items.map(plain), { title: b.title, placeHolder: b.placeholder, canPickMany: b.canSelectMany });
    if (r === undefined) return false;
    b.selectedItems = b.items.filter((i) => [r].flat().includes(plain(i)));
    return true;
  });
`;
