// The side bar's "Actions" view, drawn from the pure `actionList`: what can be
// done now as buttons, the rest folded under "Currently unavailable", each with
// what it is waiting for, and "Generate testbench" always at the bottom edge.

import type { ActionKind } from "../protocol";
import { actionList, type ActionInput, type ActionRow, type Gesture, type Move } from "./actionlist";
import { button, h } from "./inspector-view";

export interface ActionsCtx extends ActionInput {
  root: HTMLElement;
  postAction(action: ActionKind, args: Record<string, unknown>): void;
  /** the diagram's part: done by the panel, relayed from the side bar */
  move(m: Move): void;
  vscode: {
    getState(): Record<string, unknown> | undefined;
    setState(s: Record<string, unknown>): void;
  };
}

export function renderActions(ctx: ActionsCtx): void {
  const list = actionList(ctx);
  // a re-render (every configuration change) must not take the keyboard focus
  // off the button that was just pressed
  const focused = document.hasFocus()
    ? (ctx.root.contains(document.activeElement)
        ? (document.activeElement as HTMLElement).dataset.act
        : undefined)
    : undefined;
  const scrollTop = ctx.root.scrollTop;
  ctx.root.replaceChildren();

  if (list.about) {
    ctx.root.append(h("div", "dim act-about", list.about));
  }
  const act = (r: ActionRow): void => {
    const b = button(r.label, true, () => ctx.postAction(r.action, r.args), r.id !== list.primary);
    b.dataset.act = r.id;
    ctx.root.append(b);
  };
  const gesture = (g: Gesture): HTMLButtonElement => {
    const b = button(g.label, true, () => ctx.move(g.move), true);
    b.dataset.act = g.id;
    return b;
  };
  // the selected object first — what is added to it, how it is drawn, its removal —
  // then what is about the module or the bench whatever is selected
  list.available.filter((r) => r.onSelection).forEach(act);
  if (list.gestures.length) {
    const grid = h("div", "act-moves");
    grid.append(...list.gestures.map(gesture));
    ctx.root.append(grid);
  }
  if (list.remove) {
    act(list.remove);
  }
  const rest = list.available.filter((r) => !r.onSelection);
  if ((rest.length || list.openTb) && ctx.root.querySelector(".btn")) {
    ctx.root.append(h("div", "act-gap"));
  }
  if (list.openTb) {
    ctx.root.append(gesture(list.openTb));
  }
  rest.forEach(act);

  if (list.unavailable.length) {
    const open = ctx.vscode.getState()?.unavailableOpen === true;
    const head = h("button", "act-fold");
    head.dataset.act = "unavailable";
    head.setAttribute("aria-expanded", String(open));
    head.append(
      h("span", "sec-twisty", open ? "▾" : "▸"),
      h("span", "", `Currently unavailable (${list.unavailable.length})`)
    );
    head.addEventListener("click", () => {
      ctx.vscode.setState({ ...(ctx.vscode.getState() ?? {}), unavailableOpen: !open });
      renderActions(ctx);
    });
    ctx.root.append(head);
    if (open) {
      for (const r of list.unavailable) {
        const row = h("div", "act-off");
        row.append(h("div", "", r.label), h("div", "act-why", r.blocked ?? ""));
        ctx.root.append(row);
      }
    }
  }

  const foot = h("div", "act-foot");
  const g = button(
    list.generate.label,
    !list.generate.blocked,
    () => ctx.postAction(list.generate.action, list.generate.args),
    list.primary !== null, // one main button at a time
    list.generate.blocked ?? undefined
  );
  g.dataset.act = "generate";
  foot.append(g);
  if (list.generate.blocked) {
    foot.append(h("div", "act-why", list.generate.blocked));
  }
  ctx.root.append(foot);

  ctx.root.scrollTop = scrollTop;
  if (focused) {
    ctx.root.querySelector<HTMLElement>(`[data-act="${focused}"]`)?.focus();
  }
}
