# The Properties panel: how things are added, and what it could become

An investigation, 25 December 2026, from the manual validation. It answers one
question ("why is a coverpoint added differently from a sequence?") and proposes a
direction for the panel. **Direction A, the tree, was chosen the same day and is
implemented** (decision D36; how it works: [docs/05](05-ui-si-protocol.md), "The
property tree"). Three things came out differently from the proposal: the values
keep one column at any depth, so a long one loses no room and a constraint wraps
instead of taking the panel's width; a port that something names is not deleted,
and the panel says what names it; the table of ports (C) was not built.
"Today" below is the panel before that.

## Why they differ

There was no decision. Each editor was written with its feature and took the form
that was quickest for it:

| When | Editor | How an entry is added |
|---|---|---|
| Jul 2026 | coverage model | a list whose choice *is* the action: a coverpoint needs one closed choice, a field |
| Jul 2026 | tests, clock and reset domains | a button, then a VS Code dialog that asks for the name |
| Nov 2026 | sequences | the same button and dialog: a sequence needs a name, a kind and what the kind asks for |

Each form fits its data. Nobody compared them afterwards, and the documents give a
reason for what each editor writes, none for how it is operated.

## What the panel does today

![Today: the agent with its ports and sequences open, the coverage collector, the testbench.](properties-panel/today.png)

**Six ways to add something**, and one thing that cannot be added here:

| What | Gesture |
|---|---|
| sequence, test, clock or reset domain, register model | full-width button, then a dialog |
| regression | full-width button, no dialog |
| coverpoint | choosing in a list called "Coverpoint", which reads like a property |
| bin | typing `name = 0..7` in a field called "Add bin" |
| cross | ticking fields, then a small grey "cross" at the end of the ticks |
| step of a nested sequence, value of an enumeration | editing text separated by commas |
| port | not possible here: only by dragging a wire on the diagram |

**Three ways to delete:** a full-width button ("Remove coverpoint flavor"), a small
× and erasing part of a text. A port cannot be deleted here.

**What it costs:**

- *Things go unnoticed.* The "cross" button is disabled, borderless in the light
  theme and placed like one more tick. It was not seen in the validation.
- *The panel is long.* The `jb` agent with its ports and sequences open takes about
  1160 px. Delete buttons, the least used control, are the most prominent one.
- *There is no overview.* An entry shows all its fields or nothing, so the four
  coverpoints cannot be read as a list.
- *Long values are cut off:* the enumeration, the steps, the constraint.

## Three directions

They are drawn on the same bench in
[properties-panel/options.html](properties-panel/options.html), where the rows open
and close.

![The three directions.](properties-panel/options.png)

**A. A property tree.** Every property is a row: name, value, action. A list is a
node with its count and a "+"; an entry is one line that says what it contains and
opens to its own rows. What is not set does not take a row: "+ add property…" offers
it, with the generator's default. Steps and enumeration values become rows, so a step
can be repeated without typing.

**B. The same form, one kind of list.** Today's fields stay. Every list gets a title
with a "+ Add" button, entries fold to one line, and × deletes.

**C. Tables.** Ports are compared best in columns, but the side bar is too narrow for
them. This would be a table under the diagram, next to A or B, not instead of them.

| | Today | A. Tree | B. Form |
|---|---|---|---|
| `jb`, ports and sequences visible | 1160 px | 420 px | about 450 px |
| Ways to add / delete | 6 / 3 | 1 / 1 | 1 / 1 |
| Nested lists (bins, steps, enumeration values) | text with commas | the same "+" and × | still text, or a list inside a list |
| Properties not set | "Common" and "More options" | "+ add property…" | as today |
| Room for a long value | about 200 px | less, and it shrinks with depth | about 190 px |
| Amount of change | none | the drawing of the whole panel | the drawing of the lists |

Other tools use the same few parts. Qt's property browser is a
[tree whose properties open to their sub-properties](https://research.csiro.au/static/workspace/docs/class_c_s_i_r_o_1_1_widgets_1_1_qt_tree_property_browser.html).
Unity gives every list [the same "+" and "−" footer](https://docs.unity3d.com/ScriptReference/UIElements.BaseListView-showAddRemoveFooter.html).
Figma puts [the add icon in the section it adds to](https://help.figma.com/hc/en-us/articles/360039832014).
VS Code's settings offer ["Add Item" for lists of text](https://code.visualstudio.com/updates/v1_37)
and send [nested lists to the JSON file](https://code.visualstudio.com/docs/extensionAPI/extension-points):
nesting is the hard case, and it is the one this panel has. These are
descriptions of what the tools do; no usability study of the question was found.

## Recommendation

**A, the property tree, reached through the lists first.** The configuration is
itself a tree of lists, up to four levels deep (collector, coverpoint, bins, bin), and
A is the only one of the three that treats every level the same way. It also matches
the trees above it in the side bar.

Rules that would hold everywhere:

1. "+" stands on the title of the list it adds to, and is always visible.
2. "+" opens a VS Code pick list or name box. Where several entries make sense, as
   for coverpoints, several can be ticked at once.
3. Changing happens in the row; adding happens in the dialog.
4. × on the row deletes the entry. What goes with it is said before, as today.
5. An action that cannot be done says why on the row, not only in a tooltip.

**What stays.** The edits to the YAML, the rules about what is legal and the split
between Actions and Properties are not touched.

**What is new underneath.** No edit deletes a port from an agent today, and it needs
the consequences worked out: coverpoints, crosses, match keys and stepped fields may
name that port.

**Risks.**

- Long values have less room in a deep row. A constraint should open on the full
  width of the panel while it is edited.
- "+ add property…" hides what can be set. Role and Mode should therefore stay
  visible, with the default shown.
- The panel finds the field being typed in by its heading and label when it redraws.
  That has to follow the new rows, or the lost-focus defect returns.
- A tree must also work from the keyboard, with the arrows.
- The text and figures of the tutorials describe today's panel.

**Order of work**, each step usable by itself:

1. The shared list (title, count, "+", ×, one-line entries), used first for coverage.
2. Sequences with their steps, tests, clock and reset domains.
3. Ports, with their enumeration values and the new deletion.
4. The remaining single properties and "+ add property…".
5. The table of ports (C), only if it is still missed.
