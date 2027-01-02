// The keyboard focus of a panel that is REBUILT on every configuration change.
//
// An edit goes to the YAML and comes back as `config/full`, which redraws the
// panel. Leaving a field IS the edit, so the redraw arrives just after the user
// clicked or tabbed into the next one: the new field lost the focus, the text
// already typed there and, when the edited row moved to another group, its place
// under the eye. Three rules answer it:
//   - a control is found again by WHAT it is (heading, port, label), never by its
//     position: the rows move between "Declared" and "More options";
//   - text typed and not yet sent is carried over, and still sent on leaving;
//   - a redraw waits while the mouse button is down or a list is open
//     (`busyPointer`): a button replaced between press and release gets no click.

/** the controls and the headings of a panel, in document order */
export interface PanelItem {
  kind: "section" | "group" | "control";
  /** the heading's text, or the row's label / the button's text */
  text: string;
  /** the place of the control in its row (the field, then ⟲, then ×) */
  slot?: number;
  /** the entry of the property tree it is in (docs/09): stands for the headings */
  path?: string;
}

/** One key per item (`null` for a heading), equal in two renders of the same panel. */
export function controlKeys(items: readonly PanelItem[]): (string | null)[] {
  let section = "";
  let group = "";
  const seen = new Map<string, number>();
  return items.map((it) => {
    if (it.kind === "section") {
      section = it.text;
      group = "";
      return null;
    }
    if (it.kind === "group") {
      group = it.text;
      return null;
    }
    const at = it.path !== undefined ? ["", it.path] : [section, group];
    const key = JSON.stringify([...at, it.text, it.slot ?? 0]);
    const n = seen.get(key) ?? 0;
    seen.set(key, n + 1);
    return n ? `${key}#${n}` : key;
  });
}

// (an entry's own row takes the keyboard too: the arrows open and close it)
const CONTROLS = "input, select, textarea, button, .tree-head";

function keyed(root: HTMLElement): Map<string, HTMLElement> {
  const els = [...root.querySelectorAll<HTMLElement>(`h3, .prop-group, ${CONTROLS}`)];
  const keys = controlKeys(
    els.map((e): PanelItem => {
      if (e.tagName === "H3") {
        return { kind: "section", text: e.textContent ?? "" };
      }
      if (e.classList.contains("prop-group")) {
        return { kind: "group", text: e.textContent ?? "" };
      }
      const row = e.closest<HTMLElement>(".prop-row, .tree-head");
      const path = e.closest<HTMLElement>("[data-path]")?.dataset.path;
      return row
        ? {
            kind: "control",
            text: row.dataset.key ?? row.querySelector(".prop-label")?.textContent ?? "",
            slot: [...row.querySelectorAll(CONTROLS)].indexOf(e),
            ...(path !== undefined ? { path } : {}),
          }
        : { kind: "control", text: e.textContent ?? "" };
    })
  );
  const out = new Map<string, HTMLElement>();
  els.forEach((e, i) => {
    const k = keys[i];
    if (k) {
      out.set(k, e);
    }
  });
  return out;
}

const isText = (e: Element): e is HTMLInputElement | HTMLTextAreaElement =>
  e instanceof HTMLTextAreaElement || (e instanceof HTMLInputElement && e.type !== "checkbox");

export interface HeldFocus {
  key: string;
  /** where the control stood in the panel's window */
  top: number;
  /** typed and not sent yet */
  typed: string | null;
  range: [number, number] | null;
  /** its whole text was selected: a digit typed next replaces the number */
  all: boolean;
}

/** Before the rebuild. Null when the panel does not have the keyboard: taking the
 *  focus then would pull it out of the YAML the user is typing in. */
export function holdFocus(root: HTMLElement): HeldFocus | null {
  const at = document.activeElement;
  if (!document.hasFocus() || !(at instanceof HTMLElement) || !root.contains(at)) {
    return null;
  }
  for (const [key, e] of keyed(root)) {
    if (e !== at) {
      continue;
    }
    let range: [number, number] | null = null;
    if (isText(at) && at.selectionStart !== null && at.selectionEnd !== null) {
      range = [at.selectionStart, at.selectionEnd]; // (null on a number field)
    }
    // what Tab or Ctrl+A selected, asked of the page: a number field does not say it, and
    // without it the digit typed next was put after the old number (4, then 6: 46 written)
    const all = isText(at) && at.value !== "" && String(document.getSelection()) === at.value;
    return {
      all,
      key,
      top: at.getBoundingClientRect().top,
      typed: isText(at) && at.value !== at.defaultValue ? at.value : null,
      range,
    };
  }
  return null;
}

/** Empties the panel; the field removed under the caret must not send its half-typed
 *  text. */
export function clearPanel(root: HTMLElement): void {
  const mute = (e: Event): void => e.stopImmediatePropagation();
  root.addEventListener("change", mute, true);
  root.replaceChildren();
  root.removeEventListener("change", mute, true);
}

/** After the rebuild: marks what each field shows (what `typed` is judged against)
 *  and gives the focus back. */
export function restoreFocus(root: HTMLElement, held: HeldFocus | null): void {
  for (const e of root.querySelectorAll("input, textarea")) {
    if (isText(e)) {
      e.defaultValue = e.value;
    }
  }
  const e = held ? keyed(root).get(held.key) : undefined;
  if (!held || !e || !document.hasFocus()) {
    return;
  }
  e.focus({ preventScroll: true });
  if (isText(e)) {
    if (held.typed !== null) {
      e.value = held.typed;
      sendOnLeave(e);
    }
    if (held.all) {
      e.select();
    } else if (held.range) {
      e.setSelectionRange(held.range[0], held.range[1]);
    }
  }
  root.scrollTop += e.getBoundingClientRect().top - held.top;
}

/** A value set by a script raises no `change` when the field is left: raise it. */
function sendOnLeave(e: HTMLInputElement | HTMLTextAreaElement): void {
  let sent = false;
  e.addEventListener("change", () => (sent = true), { once: true });
  const send = (): void => {
    if (!sent && e.isConnected) {
      e.dispatchEvent(new Event("change", { bubbles: true }));
    }
  };
  e.addEventListener("blur", send, { once: true });
  (e as HTMLElement).addEventListener("keydown", (k) => {
    if (k.key === "Enter") {
      send();
    }
  });
}

/**
 * The keys of a text field of the panel that are not for VS Code. Escape takes back what
 * was typed and not sent, as in the rename box of the diagram; it stayed there and was
 * written when the field was left. Ctrl+A selects the field: until VS Code notices that
 * the panel has the focus (it looks every 250 ms) it takes the key for the text editor's,
 * selected the whole YAML there, and the value typed next replaced the file.
 */
export function fieldKeys(root: HTMLElement): void {
  root.addEventListener("keydown", (k) => {
    const e = k.target;
    if (!(e instanceof Element) || !isText(e)) {
      return;
    }
    if (k.key === "Escape" && e.value !== e.defaultValue) {
      e.value = e.defaultValue;
      e.select();
      k.stopPropagation();
    } else if ((k.ctrlKey || k.metaKey) && !k.altKey && !k.shiftKey && k.key.toLowerCase() === "a") {
      e.select();
      k.preventDefault();
      k.stopPropagation();
    }
  });
}

/** `() => true` while a redraw would take a press or an open list away. */
export function busyPointer(): () => boolean {
  let down = false;
  const up = (): void => {
    setTimeout(() => (down = false), 0); // after the click the release makes
  };
  window.addEventListener("pointerdown", () => (down = true), true);
  window.addEventListener("pointerup", up, true);
  window.addEventListener("pointercancel", up, true);
  window.addEventListener("pointermove", (e) => {
    if (!e.buttons) {
      down = false; // released outside the view
    }
  }, true);
  return () => {
    if (down) {
      return true;
    }
    const at = document.activeElement;
    try {
      return at instanceof HTMLSelectElement && at.matches(":open");
    } catch {
      return false; // an engine without `:open`: the list closes, as before
    }
  };
}
