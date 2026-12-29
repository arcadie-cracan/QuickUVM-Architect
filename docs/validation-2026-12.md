# Manual validation — what shipped from late November to December 2026

Thirteen pull requests merged since the R24 / R25 checklist were never walked
in a VS Code window: #83, #84, #88–#91, #93–#96, #99, #102 and #104. Each says
so in its "Not verified" section; this document gathers those lists in one
place, as steps with what to expect. R24 and R25 keep their own checklist,
`docs/validation-r24-r25.md`.

**Brought up to date for quick-uvm 1.9.0** (the minimum, decision D34, 23 Dec
2026). The expectations were computed on 1.6.0 (D31); 1.7.0 changes only what
a bench whose tests send different counts generates (QuickUVM#132) — the
tutorial benches here send one count and generate byte for byte what 1.6.0
wrote — so what was rewritten for it is the Items notes (A1.9, A2.4, A3.4).
1.8.0 changes a subsystem top with boundary agents over clocked blocks
(QuickUVM#145) — B4's composition is one: its top now also declares and drives
`rst_n` for `jb1` / `jb2` (not re-run here; no file is added by it) — and
comments of a register bench (#134): what was rewritten for it is D3.7 (a VIP
with a reset on a composition) and the manifests of D2.1. 1.9.0 refuses what
1.8.0 accepted and ignored: what was rewritten for it is the Items notes again
(the row of a test that runs a library sequence is closed), the version lines and
part D's older generator (D5 installs 1.8.0 aside now); the benches of these
steps generate byte for byte what 1.8.0 wrote.
What
the pull requests asked to check and no longer exists is left out: the check
of what a regeneration leaves behind (removed with D29), the
`boundary-clock-undriven` error (D29), the composition walls of what 1.3.0 left
out (D29), and the `constraint-semicolon` and `sb-source-not-first` findings
with their repairs (D31). Where a step checks that one of them is gone, it says
so.

**The minimum is quick-uvm 1.10.0 since 29 Dec 2026** (D38), after this walk.
Where a step reads the version (`pip show`, the Output line, the texts of D5),
expect 1.10.0 in place of 1.9.0; 1.9.0 is now one of the older generators D5 is
about. "Create probe" on a block another bench composes asks first.

**Walked in a real window, 24–26 Dec 2026.** A script drove VS Code (the server
build, in a browser, with real mouse and key events) through the steps of
A2.7 to part D on copies of the example projects, with quick-uvm 1.9.0, and
compared what the window showed with the texts below: they match, except where
a step was corrected here. A1 to A2.6 were walked by hand in the same build. Not walked: A3.2 (optional), and anything only a
person can judge — whether a text is clear, whether a gesture is comfortable.
A desktop VS Code window was not used. In D5 quick-uvm 1.8.0 was installed
from the local clone's tag, not over the network. The walk found, and this
branch fixed:

- one broken section (`subenvs: 5`) cleared the whole verification diagram
  under a banner that promised "what could be read" (A2.14);
- a module's `localparam`s were listed as an instance's parameters, and "Create
  subenv" would have written an integer one as `params:` (B4.2);
- a flipped boundary flag could not be dragged by its middle: its own wire ran
  over it and took the press (C4.2);
- *Verification Hierarchy* had no DUT row on a subsystem with agents of its
  own, although the diagram draws the DUT there;
- on a first start the Signals section took most of the side bar and left
  Properties a strip; a control reached with Tab could stay under the panel's
  sticky header; the note under a replica count gave one reason for every
  refusal.

**How to read it.** Every step says what to do and what to expect. The
expected texts were *computed* before the walk: the messages are
quoted from the source (`vscode.l10n.t` strings, the status texts, the panel's
notes) with the fixture's names filled in; what a gesture writes comes from
running the pure modules (`src/yamlops.ts`, `src/configcheck.ts`, …) on the
fixtures' real models; what the generator says comes from running quick-uvm
1.6.0. Each part ends with how its expectations were computed. A difference is
a finding either way: tick the box or write down what you saw. The order of
QuickPicks, which sections of the panel are open and where a badge sits were
read from the code; they are the least certain.

**Before you start**

- `npm run build`, then F5 with the launch configuration each section names.
- `python -m pip show quick-uvm` says **1.9.0**.
- No `*.quickuvm.yaml`, generated `tb/` or `.vscode/quickuvm-architect.yaml`
  is tracked, so the example folders should start without them. Two are left
  from an earlier session in `examples/` (`soc_top.quickuvm.yaml` and `tb/`):
  delete them first — parts C and D depend on it. Each part's own "Before"
  and "Cleaning up" blocks say the rest.
- All shell commands are PowerShell, run from the repository root.

| Part | What | Pull requests | Launch configuration |
|---|---|---|---|
| A | the "Candy Lovers" series and the sequence-library editor | #88, #104 | candy 1, 2, 3 |
| B | compositions and the C predictor's walls | #89, #90, #91, #94 | candy 2 |
| C | the first `analysis:` entry, its short forms, the reset rules, flag alignment, the side bar's actions | #83, #84, #94, #95, #99 | tutorial: yapp_buffer; examples/ |
| D | the generator's version and "Add VIP agent" | #91, #93, #96, #102, #104 | examples/ |

**Found while the steps were computed — fixed since.** Computing the
expectations turned up five behaviours that were wrong; an independent review
reproduced each (with the pure modules and quick-uvm 1.6.0), and the change
that followed this document fixed them. Their steps say what the FIXED code
does:

- **B7.1** — "Set as DUT" on an intact composed top wrote nothing and said
  nothing; it now says that the clock and reset answers were not written.
- **B3.3** — `replicas` next to a second agent was written with no finding;
  quick-uvm 1.6.0 refuses it ("must be the SOLE agent"). The gesture refuses it
  now, and `replicas-refused` reports it — with quick-uvm's other `replicas`
  rules (one replicated agent, no domain lists, a top-driven reset, no inouts,
  no coverage, plain scoreboards).
- **C3.6** — an agent's `reset_port` next to `reset: {external: true}` had no
  finding, though quick-uvm 1.6.0 refuses the file; `reset-port-refused`
  reports it now (and a `reset_port` that is not an input port, next to domain
  lists, or a `reset_port_active_low` alone).
- **A1.13** — "Add test…" and "Add virtual sequence" compared names with
  letter case; they compare without it now, as quick-uvm does.
- **D3.10** — "Regenerate This Item" was offered on an agent consumed from a
  VIP and failed with a message that blamed the generator's version; the row
  has no generation actions now.

Fixed since, after the five above:

- The "refused" modal of the first `analysis:` entry named the offending
  field, not the reason (C1.2): it quotes quick-uvm's reason now
  (`refusalReason`, `src/resolved.ts`). A comment on `analysis: "" # …` ended
  up under the new mapping, and a comment written on any key's own line above
  a block list or mapping (`agents: # …`) moved under the key at the first
  gesture (the `yaml` library reads both into the same field); both stay on
  the key's line now. "Set as DUT" over `dut.reset: ""` wrote
  `reset: "rst_n"` quoted (D4.1); the quotes of an empty value go with it now.
  "Add scoreboard" / "Coverage collector" wrote over an `analysis.coverage` /
  `analysis.scoreboards` taken from an anchor (`coverage: *c`), dropping its
  entries; they refuse it now, with a sentence.
- Every mutation re-serialised a CRLF
  configuration with LF line ends, so the minimal edit covered the whole file —
  the YAML link's highlight, the undo step and the preview's counts with it
  (`+57 -56` where the edit is `+1 -0`). A gesture's text now keeps the line
  ends of the file it changes (`withLineEnds`, `src/textedit.ts`). A
  configuration written by a plain `Set-Content` on Windows is CRLF: worth one
  gesture on such a file during the walk — the highlight should cover the
  changed lines only.

---

## Part A — the "Candy Lovers" series and the sequence-library editor

What #88 shipped (the three tutorial parts, the sequence-library editor of
decision D28, the walls and findings around it) and what #104 changed (quick-uvm
1.6.0 became the minimum: the `constraint-semicolon` and `sb-source-not-first`
findings are gone; the C predictor's 64-bit limit is read on the scoreboard's
SOURCE agent; names that differ only by letter case are an error everywhere).
It was walked with the rest (see the top).

The steps follow the tutorials (`docs/tutorial-candy-lovers-1-taster.md`, `-2-`,
`-3-`) and only add what to check; "Part 1, step 3" means that step of that
document. Every quoted message is the extension's own text with this fixture's
names filled in. A refusal from a gesture is an **error** notification
(`ConfigService.apply` shows every refused mutation with `showErrorMessage`),
prefixed `QuickUVM Architect: `.

**Before this part**

- `python -m pip show quick-uvm` says `Version: 1.9.0` (the `quick-uvm`
  launcher may not be on the PATH on Windows).
- No `*.quickuvm.yaml`, `tb/` or `.vscode/quickuvm-architect.yaml` is left in
  `examples-candy/taster/`, `subsystem/` or `registers/` (all untracked).
- The A2 experiments edit part 2's finished bench: copy
  `jelly_bean_taster_subsystem.quickuvm.yaml` aside once part 2 is done, and
  copy it back between experiments (or undo with Ctrl+Z in the YAML).

---

### A1. Part 1 — `examples-candy/taster`

Launch **"Run the extension (candy 1: jelly_bean_taster) ->
docs/tutorial-candy-lovers-1-taster.md"**. Walk part 1, steps 1–3 first (DUT,
agent `jb`, the enumerations and constraints).

- [x] **A1.1 The Constraint field drops the closing `;`.** In part 1, step 3
  (item 2), type the `flavor` constraint as `flavor != NO_FLAVOR;` (with a
  semicolon) and press Enter. Expect the field to show `flavor != NO_FLAVOR`
  and the YAML `constraint: flavor != NO_FLAVOR`, exactly as in the step's
  `item` listing. Type it again with the `;`: the YAML does not change (no
  edit, no new undo step). The field's
  tooltip reads "A constraint expression on this field. No closing semicolon is
  needed: the generator ends the statement, and the field drops one that adds
  nothing."
- [x] **A1.2 …but keeps the `;` a constraint set needs** (#104). Under `sour
  (in)` → **+ add property…** → Constraint, type `sour -> {sugar_free};`. Expect the field
  to keep the text **with** its `;`, and the YAML to read
  `- { name: sour, constraint: "sour -> {sugar_free};" }`. Then press the
  row's ⟲: the key goes and the file is the step-3 text again (the `item`
  listing has no constraint on `sour`).
- [x] **A1.3 The name box of a new sequence** (part 1, step 4.1). Expect an
  input box titled **"New sequence of agent jb"**, prefilled `jb_burst`. Type
  each name below and read the validation line (nothing is accepted):
  - `jb_driver` → `"jb_driver" is a class QuickUVM generates for agent "jb"`
  - `JB_Driver` → `"JB_Driver" is a class QuickUVM generates for agent "jb"`
    (letter case does not matter, #104)
  - `jb_seq` → `"jb_seq" is the default sequence QuickUVM generates for agent "jb"`
  - `jelly_bean_taster_test` → `"jelly_bean_taster_test" is a test — the test
    and the sequence would be the same class`
  - `class` → `"class" is a SystemVerilog keyword`; `1bad` → `"1bad" is not a
    SystemVerilog identifier`

  Then type `one_bean`.
- [x] **A1.4 Kind and count.** A QuickPick titled **"Sequence one_bean: kind"**
  lists six entries, each with a detail line: Random ("N randomized items —
  complete as generated"), Incrementing ("steps one plain field 0, 1, 2, … —
  complete as generated"), Directed ("a skeleton: you write its body in the
  generated file"), Reset ("a skeleton for a reset sequence: you write its
  body"), Error ("a skeleton for an error-injection sequence: you write its
  body"), **Nested (starts other sequences)** ("a sequence of this agent's
  sequences, started in order"). Pick Random: an input box **"Sequence
  one_bean: number of items"** prefilled `100`. Type `0` → "an integer >= 1";
  type `1`. YAML: `- { name: one_bean, count: 1 }`.
- [x] **A1.5 The second sequence.** Step 4.2 (`same_flavor_run`, Directed, 4).
  In the name box, `one_bean` and `One_Bean` are both refused with `agent "jb"
  already has a sequence "one_bean" — every sequence is a class of its own,
  whatever agent runs it`. In Properties the new entry shows Kind "Directed
  (you write the body)" and the note `a skeleton — its body is yours to write,
  in same_flavor_run.svh (the "body" section)`.
- [x] **A1.6 The nested sequence.** Step 4.3 (`gift_box`, Nested). No count is
  asked. A multi-select QuickPick titled **"Sequence gift_box: the sequences it
  starts, in this order"** with the placeholder "to repeat or
  reorder: edit Steps in Properties afterwards" lists
  `one_bean` and `same_flavor_run`, both ticked. Untick `one_bean`, confirm;
  then step 4.4 (the Steps list). The `sequences` listing of step 4 matches,
  and the section header reads **Sequences (3)**, with the line
  `jb_seq — the default sequence, always generated` above the entries.
- [x] **A1.7 A kind change that is cancelled.** On `one_bean`, set Kind to
  "Incrementing (steps one field)". A QuickPick **"Sequence one_bean: the field
  it steps"** offers `sugar_free` and `sour` (the ports with an enum or a
  constraint are not offered). Press Escape: nothing is written and the Kind
  select shows **Random** again. In `one_bean`'s Items field type `0` and leave
  the field: nothing is written and the field shows `1` again.
- [x] **A1.8 Steps 5–7**, as written (scoreboard, coverage model, `gift_box_test`
  with Sequence `jb.gift_box`). The `final` listing of step 7 matches.
- [x] **A1.9 The Items notes** (Tests section, nothing selected). Under
  `jelly_bean_taster_test`: Items empty with placeholder `100`, and **no**
  note (since quick-uvm 1.7.0 each test's count is its own). Under
  `gift_box_test`: Items empty, **greyed out**, with **no** placeholder, the note
  "not used — this test runs a library sequence (the Sequence row), not the
  default one", the Sequence row on `jb.gift_box`, and **no
  "Seq items" row** (a nested sequence has no count to override). Compare
  with figure `1-07`. Then:
  - type `num_items: 5` by hand on `gift_box_test` in the YAML and save → the row
    opens, its note becomes "quick-uvm refuses a count here — this test runs a
    library sequence (the Sequence row), not the default one. Clear it", and
    Problems has an error on the `5`, with the fix on the Env box ("Remove
    num_items from "gift_box_test""). Clear the field: the key is gone, the row is closed again.
  - type `20` in `jelly_bean_taster_test`'s Items → still no note under it,
    and `gift_box_test`'s note does not change. Clear it again.
- [x] **A1.10 Removing a sequence asks, and names the cascade.** "Delete
  sequence same_flavor_run". A modal asks "Remove the sequence same_flavor_run
  of agent jb?" with the detail lines "Nested sequences left without a step,
  removed too: gift_box.", "Tests that go back to the default sequence:
  gift_box_test." and "Changes: jelly_bean_taster.quickuvm.yaml (+31 -33)", and
  the buttons **Remove** and **Preview changes**. Cancel: nothing is written.
- [x] **A1.11 A gesture elsewhere that breaks a test's sequence**
  (`sequence-unusable`). On the agent `jb`, set Role to "Passive (monitors
  only)". Expect an error in Problems: `Test "gift_box_test" runs sequence
  "gift_box" of agent "jb": a passive agent builds no sequencer — quick-uvm
  refuses it`; the `jb` box carries an error badge whose text is `test
  "gift_box_test" runs sequence "gift_box" of agent "jb": a passive agent
  builds no sequencer` with the fix **Run the default sequence in
  "gift_box_test"**; the Sequences section shows "a passive agent builds no
  sequencer — nothing can run these". Undo the Role change (Ctrl+Z in the
  YAML): the error goes.
- [x] **A1.12 A hand-typed constraint `;` is no longer reported** (#104, D31).
  In the YAML text, change `constraint: flavor != NO_FLAVOR` to
  `constraint: flavor != NO_FLAVOR;`. Expect **nothing** in Problems for the
  file and no badge on `jb` or on the `flavor` pin (the `constraint-semicolon`
  error and its "Remove the closing ";"" fix are gone). The same with
  `flavor != NO_FLAVOR; // why`. With the `;` in place, "Generate testbench"
  succeeds ("QuickUVM Architect: testbench generated in
  …\examples-candy\taster\tb."; the output channel ends with `27 created, 0
  updated, 0 unchanged.`). Remove the `;` again.
- [x] **A1.13 A test named like a sequence, letter case apart.** Tests → "Add
  test…" (input box "New test", prefilled `jelly_bean_taster_test`): `one_bean`
  is refused with "a sequence has this name — a test and a sequence are both
  classes". Now type `One_Bean`: refused with the same message — the two names
  are one file on Windows and macOS, and quick-uvm 1.6.0 refuses them on every
  platform ("Two generated files are named 'one_bean.svh' and
  'One_Bean.svh' …"). (Until the fix of Dec 2026 `One_Bean` was accepted and
  the generation refused — write down
  whether you consider it a finding.) Delete the test `One_Bean`.
- [x] **A1.14 "Design" returns to "ports only"** (#88 item 6). In Design
  Hierarchy click the name **`jelly_bean_taster`** (under "top module"): the
  header ends with "· ports only — internal functionality is not
  represented", and the ports are flags around an empty interior. (a) Press the
  header's **Testbench** button, then **Design**: back to the same "ports only"
  view, not the symbol. (b) Click any node in **Verification Hierarchy** (e.g.
  `jb`), then **Design** in the diagram's header: again "ports only". (c)
  Control: from "top module" (the symbol), Testbench → Design returns to the
  symbol.
- [x] **A1.15 Step 10, and the 64-bit wall on the source agent.** Set
  `taste_sb`'s Predictor to "C (DPI bridge)" (step 10's listing matches). Then
  `jb` → Ports → `flavor (in)` → Width: type `65`. Expect the error "QuickUVM
  Architect: scoreboard "taste_sb" predicts in C: the C bridge passes each
  field of the scoreboard's source agent ("jb") as a scalar of at most 64 bits
  — "flavor" is 65 bits — set its predictor back to SystemVerilog first";
  nothing is written and the Width field shows `3` again. Set the Predictor
  back to SystemVerilog (step 10's last line).

### A2. Part 2 — `examples-candy/subsystem`

Launch **"Run the extension (candy 2: jelly_bean_taster_subsystem) ->
docs/tutorial-candy-lovers-2-subsystem.md"**.

- [x] **A2.1 The proposal strip** (part 2, step 2). After "Set as DUT" the
  strip offers `Agent "jb1" from 4 pins jb1_*` and `Agent "jb2" from 4 pins
  jb2_*` (each leaves out `jbN_sugar_free`). After dismissing it and creating
  `jb1` from the five pins, it comes back with `Agent "jb2" from 4 pins jb2_*`
  alone — as the step says.
- [x] **A2.2 One namespace for the sequences** (step 3). On `jb1`, "Add
  sequence…" is prefilled `jb1_burst`. After `two_beans` exists on `jb1`, the
  name box on `jb2` refuses `two_beans` and `Two_Beans` with `agent "jb1"
  already has a sequence "two_beans" — every sequence is a class of its own,
  whatever agent runs it`, and `jb2_seq` with `"jb2_seq" is the default
  sequence QuickUVM generates for agent "jb2"`. Finish step 3 as written.
- [x] **A2.3 The virtual-sequence flow** (step 4). An input box "Virtual
  sequence name" prefilled `vseq`; a multi-select "Virtual sequence: agents to
  coordinate" with `jb1` and `jb2` ticked; "Virtual sequence: run mode" with
  "Sequential" and "Parallel (fork…join)"; then "Virtual sequence recipe_vseq:
  the sequence agent jb1 runs" offering `jb1_seq` (described "the agent's
  default sequence") and `two_beans`, and the same for `jb2` with
  `three_beans`. Add `recipe_test` with Vseq `recipe_vseq`; the two `vseq`
  listings match.
- [x] **A2.4 The Items notes here.** `jelly_bean_taster_subsystem_test`:
  placeholder `100`, no note (its count is its own). `recipe_test`: Items
  empty, greyed out, with **no** placeholder and the note "not used — this
  test's virtual sequence (the Vseq row) runs library sequences only, not the
  default ones" (`recipe_vseq` starts `two_beans` and `three_beans`).
  Compare with figure `2-03`.
- [x] **A2.5 The Predictor row with two scoreboards** (end of step 5). Select
  `taste2_sb` → **+ add property…** → Predictor: disabled, and the note under it reads "C is
  not available here: a C predictor needs the bench's only scoreboard — with
  several, QuickUVM writes one SystemVerilog predict() per scoreboard".
- [x] **A2.6 Step 7.** "Generate testbench" succeeds (the output channel ends
  with `42 created, 0 updated, 0 unchanged.`); the
  `final` listing matches. Copy the YAML aside now (see "Before this part").

The experiments below start from that file each time.

- [x] **A2.7 The Enum field refuses a shared value name** (#88 item 4). `jb1`
  → `jb1_flavor` → **+ add property…** → Enum opens an input box
  ("Enumeration of jb1_flavor: names to add"): `NO_FLAVOR=0, APPLE=1, BLUEBERRY=2,
  BUBBLE_GUM=3, CHOCOLATE=4` — written. Then `jb2` → `jb2_flavor (in)` → Enum,
  the same text. Expect the error "QuickUVM Architect: enum value "NO_FLAVOR"
  is already a value of port "jb1_flavor" of agent "jb1" — both enumerations
  are generated into one package, where a value name can exist once (quick-uvm
  refuses the configuration). Give it another name, for example
  JB2_NO_FLAVOR"; nothing is written. `JB2_NONE=0, JB2_APPLE=1` is written.
- [x] **A2.8 `enum-clash` typed by hand.** With `jb1_flavor`'s enum of A2.7 in
  place, edit the YAML: `- { name: jb2_flavor, width: 3, enum: { APPLE: 1,
  CHOCOLATE: 4 } }`. Expect an **error** in Problems on `{ APPLE: 1,
  CHOCOLATE: 4 }`: "The enum of port "jb2_flavor" (agent "jb2") declares APPLE,
  CHOCOLATE, and so does the enum of port "jb1_flavor" (agent "jb1"): both are
  generated into one package, where a value name can exist once — quick-uvm
  refuses the configuration. Rename the values on one side (a prefix is
  enough)." Error badges, with no fix, on the `jb2_flavor` pin (symbol of the
  subsystem) and on **both** the `jb1` and `jb2` boxes: "the enum of port
  "jb2_flavor" declares APPLE, CHOCOLATE, and so does the enum of port
  "jb1_flavor" of agent "jb1" — both are generated into one package, where a
  value name can exist once: quick-uvm refuses the configuration".
  "Generate testbench" fails (code 1) and Problems quotes quick-uvm: "Invalid
  config: enum value name 'APPLE' is declared twice in one package: by agent
  'jb1', port 'jb1_flavor' (`jb1_flavor_e`) and by agent 'jb2', port
  'jb2_flavor' (`jb2_flavor_e`). …"; `tb/` is unchanged.
- [x] **A2.9 Labels that are YAML 1.1 booleans.** `jb1_sour` → Enum `OFF=0,
  ON=1`: the YAML reads `- { name: jb1_sour, enum: { "OFF": 0, "ON": 1 } }`
  (quoted).
- [x] **A2.10 `agent-name-shared` and its fix** (#88 item 9). In the YAML change
  `jb2`'s `interface: jb2_if` to `interface: jb1_if`. Expect an error in
  Problems on `jb1_if`: "Agents "jb1" and "jb2" both name the interface
  "jb1_if": the two would be one generated file, jb1_if.sv, and quick-uvm
  refuses the configuration. Give "jb2" a name of its own (quick fix), or name
  them apart in the YAML." Error badges on both agents' boxes: "agents "jb1"
  and "jb2" both name the interface "jb1_if" — the two would be one generated
  file: quick-uvm refuses the configuration", each with the fix **Give "jb2"
  an interface and a sequence item of its own**; the Problems quick fix has the
  same title. Apply it (once from the badge, once — after undoing — from
  Problems): the YAML says `interface: jb2_if` again (the file is the saved
  copy byte for byte), the error goes, and an information message says
  "QuickUVM Architect: "jb2" has an interface and a sequence item of its own
  now. If the bench was already generated, review it after the next
  generation: …". The same with `sequence_item: jb1_seq_item` on `jb2`: the
  message names "the sequence item "jb1_seq_item"" and "jb1_seq_item.svh".
- [x] **A2.11 The case-only spelling is an error.** Change `jb2`'s interface to
  `JB1_if`. Expect an **error** (on every platform since #104): "Agents "jb1"
  and "jb2" name the interface "jb1_if" and "JB1_if", which differ only by
  letter case: where the file system ignores case (Windows, macOS) the two
  would be one file, and quick-uvm refuses the configuration on every platform.
  Name them apart." The badges (both boxes) read "agents "jb1" and "jb2" name
  the interface "jb1_if" and "JB1_if", which differ only by letter case — …"
  and offer the same fix, which writes `jb2_if` back. "Generate testbench"
  before the fix fails; quick-uvm's line in Problems: "Invalid config: Two
  generated files are named 'jb1_if.sv' and 'JB1_if.sv' — one file wherever
  letter case is not told apart (Windows, macOS): …".
- [x] **A2.12 Renaming onto a name that differs by case.** In the verification
  view (Env level) press F2 on `jb2` and type `JB1`. Expect the error
  "QuickUVM Architect: agent "jb1" exists, and "JB1" differs from it only by
  letter case — where the file system ignores case (Windows, macOS) their
  generated files are the same files"; the box keeps the name `jb2`.
- [x] **A2.13 The C predictor's 64-bit limit is the SOURCE agent's** (#104).
  Delete `taste1_sb` (Delete key on its box → modal "Delete scoreboard
  "taste1_sb"?", "Changes: jelly_bean_taster_subsystem.quickuvm.yaml (+0 -1)",
  **Delete**). Select `taste2_sb` → All: the Predictor row is enabled now; set
  it to "C (DPI bridge)" (`- { name: taste2_sb, source: jb2, reference_model:
  { language: c } }`). Then:
  - `jb1` → `jb1_flavor` → Width `65`: **written** (`jb1` is not the source;
    before #104 the first agent was checked). Problems shows only the warning
    "Width of "jb1_flavor" is 65 in YAML, but 3 in the design".
  - `jb2` → `jb2_flavor` → Width `65`: refused — "QuickUVM Architect:
    scoreboard "taste2_sb" predicts in C: the C bridge passes each field of the
    scoreboard's source agent ("jb2") as a scalar of at most 64 bits —
    "jb2_flavor" is 65 bits — set its predictor back to SystemVerilog first";
    the field shows `3` again.
  - `taste2_sb` → **Source** select → `jb1`: refused — the same message with
    `("jb1")` and `"jb1_flavor" is 65 bits`. **The select must show `jb2`
    again** right away (the #104 fix; it has no automated test) and the YAML
    still says `source: jb2`.
  - Set Predictor back to SystemVerilog, then Source → `jb1`: written. The
    Predictor row is now disabled with the note "C is not available here: the
    C bridge passes each field of the scoreboard's source agent ("jb1") as a
    scalar of at most 64 bits — "jb1_flavor" is 65 bits". Apply the width
    warning's fix (badge: **Set width of "jb1_flavor" to 3**; Problems: **Update
    width of "jb1_flavor" to 3**): the note goes and C can be chosen again.

  Restore the saved YAML.
- [x] **A2.14 A file being typed** (#88 item 7). Open the configuration as text
  (header **YAML**, or "Open as text") and keep the diagram visible. Append
  `subenvs: 5` as the last line: the diagram shows the banner "The
  configuration cannot be read (line N): subenvs must be a list — the diagram
  shows only what could be read." (N = the line you typed it on; 57 on the
  saved file), the blocks **stay drawn** (without the section that could not be
  read), and Problems has nothing for the file. Now also change `jb2`'s
  interface to `jb1_if`: the `agent-name-shared` error of A2.10 **appears** —
  Problems keeps updating. Add a line with a bare `-` right under `agents:`:
  the banner now says "(line 20): agents: entry 1 is empty" and the error
  stays. Replace the `subenvs: 5` line with a half-typed `subenvs: [` (no
  newline after it): Problems shows the YAML parser's error
  ("Flow sequence in block collection must be sufficiently indented and end
  with a ]"). Throughout, the **QuickUVM Architect** output channel gets no
  `[config] the model<->YAML checks failed` line. Restore the saved YAML.
- [x] **A2.15 A composed flat block warns instead** (#88 item 10, lowest
  priority). Create and **save**
  `examples-candy/subsystem/parent.quickuvm.yaml`:

  ```yaml
  dut: { name: parent_shell, combinational: true, reset: '' }
  layout: packaged
  subenvs:
    - { name: s1, config: jelly_bean_taster_subsystem.quickuvm.yaml }
    - { name: s2, config: jelly_bean_taster_subsystem.quickuvm.yaml }
  ```

  The subsystem's file stays the active configuration (do not reload the
  window: a fresh discovery would pick the parent). Give `jb1_flavor` the Enum
  `APPLE=1, CHOCOLATE=4`, then `jb2_flavor` the same: **accepted** this time.
  Problems shows a **warning**: "The enum of port "jb2_flavor" (agent "jb2")
  declares APPLE, CHOCOLATE, and so does the enum of port "jb1_flavor" (agent
  "jb1"). Composed into its parent bench each agent has its own package, and
  this compiles; generated as a bench of its own, this configuration puts both
  into one package, where a value name can exist once, and quick-uvm refuses
  it." The badges are warnings ("… — composed into its parent bench each agent
  has its own package and this compiles; as a bench of its own, quick-uvm
  refuses this configuration"). Delete `parent.quickuvm.yaml` and make any
  edit in the subsystem's YAML: the finding becomes the A2.8 error. Restore
  the saved YAML.

### A3. Part 3 — `examples-candy/registers`

Launch **"Run the extension (candy 3: jelly_bean_reg_taster) ->
docs/tutorial-candy-lovers-3-registers.md"**.

- [x] **A3.1 `quickuvm.sourceGlob` keeps the RAL package out.** The
  **QuickUVM Architect** output channel shows `[filelist] glob "*.sv": 1 files
  -> …` and `[backend] model OK in … ms: 1 instances, 0 views, 0 errors`.
  Design Hierarchy has one module, `jelly_bean_reg_taster`; Problems has
  nothing on `ral/taster_reg_pkg.sv`.
- [ ] **A3.2 (optional) Without it.** Change the folder's setting to
  `"quickuvm.sourceGlob": "**/*.sv"` (a tracked file — `git checkout
  examples-candy/registers/.vscode/settings.json` afterwards) and reload the
  window: Problems lists slang errors on `ral/taster_reg_pkg.sv`, the first
  "unknown package 'uvm_pkg'", and the output channel says `[backend] exited
  with code 1; model kept`. Revert and reload.
- [x] **A3.3 The register-model flow** (part 3, step 3). The **+** of Register model:
  an input box "Register model: RAL package" with the prompt "the external RAL
  package (user-provided input — QuickUVM consumes it, it does not generate
  it)", prefilled `jelly_bean_reg_taster_ral_pkg`; then "Register model:
  uvm_reg_block class" ("the register block class inside that package"),
  prefilled `jelly_bean_reg_taster_reg_block`. Type the tutorial's names; the
  bus agent is not asked. The `ral` listing matches.
- [x] **A3.4 Steps 4–5.** The listings match; the Tests section shows no note
  under either Items row (each test's count is its own). "Generate testbench"
  succeeds, and Problems is empty for the configuration.

### Cleaning up

```powershell
Remove-Item -Recurse -Force examples-candy\*\tb, examples-candy\*\*.quickuvm.yaml, examples-candy\*\.vscode\quickuvm-architect.yaml -ErrorAction SilentlyContinue
git status --short examples-candy
```

**How the expectations were computed.** The configuration text after each
tutorial step comes from `scripts/candy-benches.mjs` (the folds `test:e2e`
scenario 18 holds against the documents), run with a real `quick-uvm resolve`
for the first analysis entry, on quick-uvm 1.6.0. On those texts a throwaway
node script bundled `src/yamlops.ts`, `src/configcheck.ts`, `src/status.ts`,
`src/sequences.ts`, `src/quickuvm.ts`, `src/proposals.ts` and `src/preview.ts`
with esbuild and called what the host calls: `sequenceNameBlocker`,
`nestableSteps` / `incrementableFields`, `constraintBody`,
`setAgentPortField` / `setAgentPortWidth` / `setScoreboardField` (for the
refusal texts), `checkConfig` + `decosFromFindings` on the hand-edited texts
(against `svmodel` models of the three fixtures), `testItemsNote`,
`cPredictorBlocker`, `sequenceCascade` + `changesLabel`, `giveAgentOwnNames`,
`isComposedChild` / `topConfigPaths`, `proposalsFor` and `quvmParseError`. The
generator's lines are from `quick-uvm generate` runs of the same texts in
temporary folders (the hand-typed `;`, the enum clash, the shared and the
case-only interface, the test `One_Bean`). The dialog titles, button labels and
panel notes are read from `src/actions.ts`, `src/config.ts`,
`src/previewdiff.ts`, `src/webview/inspector-view.ts` and `src/webview/main.ts`.

---

## Part B — compositions and the C predictor's walls (#89, #90, #91, #94)

What these pull requests shipped and never ran in a VS Code window:

- **#89**: the C predictor's walls also stop edits made outside the scoreboard (a field wider than 64 bits, `replicas`, "Create subenv"). After a refusal, the Width and Replicas fields show the YAML's value again.
- **#90**: "Create subenv" on an ordinary clocked bench. The top becomes the combinational shell, and the success message says so. Before anything is shown, an early refusal names everything a composition cannot have. A multi-file gesture is previewed. The panel disables the choices a composed top cannot take and writes the reason under them. "Set as DUT" keeps the shell.
- **#91**: how the composition's virtual sequencer is drawn, and the `replicas-packaged` error.
- **#94**: on an idle composition, a test keeps its own choice of sequence.

Nothing of what quick-uvm 1.4.0+ removed is checked here. The `boundary-clock-undriven` error is gone. So are the walls around virtual sequences, a test's `vseq:` / `sequence:`, the automatic-sequence settings and `from_vip`. On a composition those choices are now **enabled**, and step B6.6 checks that they are.

**Before this part**

- Run `python -m pip show quick-uvm`. It must say `Version: 1.9.0` or later. An older generator is refused by "Generate testbench".
- Launch **"Run the extension (candy 2: jelly_bean_taster_subsystem) -> docs/tutorial-candy-lovers-2-subsystem.md"**. Every step of this part runs in that window. The design is `jelly_bean_taster_subsystem`: two clocked `jelly_bean_taster` blocks, `u_taster1` and `u_taster2`.
- `examples-candy/subsystem/` must hold no `*.quickuvm.yaml` and no `tb/` (both are git-ignored).
- The configuration's editing controls (Width, Replicas, Mode, Layout, Auto vseq, the Tests rows, …) are in the **Properties** view of the side bar and the buttons ("Create subenv"…) in the **Actions** view above it; both follow the diagram **panel**. Open the verification view from *Verification Hierarchy*, not from the file's own diagram editor.
- To read or edit the YAML, use the **"Open Configuration as Text"** button in the title bar of the file's diagram editor.
- The commands below write the configuration with **LF** line endings. A CRLF copy (the r24 setup's plain extraction produces one on a Windows checkout) used to make every gesture rewrite the whole file; that is fixed (the document's header), so either works now. Before running a command that writes the file, make sure the file is saved in VS Code.

Run this setup in a terminal at the repository root. It defines `$cfg` for later steps:

```powershell
$cfg = 'examples-candy\subsystem\jelly_bean_taster_subsystem.quickuvm.yaml'
function Write-TutorialBench {
  $md = (Get-Content -Raw docs\tutorial-candy-lovers-2-subsystem.md) -replace "`r`n", "`n"
  [regex]::Match($md, '(?s)<!-- listing: final -->\n```yaml\n(.*?)```').Groups[1].Value | Set-Content -NoNewline $cfg
}
function Set-Analysis([string]$Block) {
  Set-Content -NoNewline -Path $cfg -Value ((Get-Content -Raw $cfg) -replace '(?s)analysis:\n.*$', $Block)
}
Write-TutorialBench
```

This writes the tutorial bench exactly as part 2 of "Candy Lovers" ends:

- two agents, `jb1` and `jb2`, each with a library sequence;
- `recipe_vseq` and the test `recipe_test` that runs it;
- two single-stream scoreboards, `taste1_sb` and `taste2_sb`;
- `coverage: [ jb1, jb2 ]`.

### B1. The early refusal on a tutorial bench (#90)

- [x] **B1.1 Create subenv names everything at once.**
  1. In *Design Hierarchy*, click `jelly_bean_taster_subsystem` to open its schematic.
  2. Ctrl+click the two blocks `u_taster1` and `u_taster2`.
  3. In Actions, press **"Create subenv (2)"**.

  An error message appears at once, with no QuickPick first:
  `QuickUVM Architect: QuickUVM generates no composition (subenvs) on a bench with coverage on jb1, jb2 (a composition's top wires no collector: coverage belongs to the blocks); the single-stream scoreboard "taste1_sb" (a composition's scoreboard compares two streams: give it a monitor); the single-stream scoreboard "taste2_sb" (a composition's scoreboard compares two streams: give it a monitor)`

  Nothing is written: no `jelly_bean_taster.quickuvm.yaml` appears and the top is unchanged.
- [x] **B1.2 The other way in.**
  1. In *Design Hierarchy*, click `u_taster1` (a leaf, so its inside view opens).
  2. Press **"Compose into parent bench"**.

  The same error appears, word for word, and nothing is created.
- [x] **B1.3 Nothing to wire yet.**
  1. Go back to the schematic of `jelly_bean_taster_subsystem`.
  2. With nothing selected, open **Currently unavailable** in Actions.

  "Wire connections from design" is listed there, with `compose the blocks first (Create subenv)`.

### B2. The C predictor's walls, from outside the scoreboard (#89, D31)

Keep one scoreboard and give it a C prediction:

```powershell
Set-Analysis "analysis:`n  scoreboards:`n    - { name: taste1_sb, source: jb1, reference_model: { language: c } }`n"
```

This shape is legal. It is the bench's only scoreboard, single-stream, with source `jb1`. quick-uvm 1.6.0 generates it, with `jelly_bean_taster_subsystem_reference_model.c`. Problems shows nothing.

- [x] **B2.1 A field of the source agent over 64 bits.**
  1. In the verification view (Env level), select **`jb1`**.
  2. In Properties › **Ports (5)** › `jb1_flavor (in)`, set **Width** to `65` and press Enter.

  An error message says:
  `QuickUVM Architect: scoreboard "taste1_sb" predicts in C: the C bridge passes each field of the scoreboard's source agent ("jb1") as a scalar of at most 64 bits — "jb1_flavor" is 65 bits — set its predictor back to SystemVerilog first`

  The YAML is unchanged, and the Width field shows **3** again, not 65.
- [x] **B2.2 The same field width on the other agent is legal.** Since D31 the wall applies to the scoreboard's *source* agent only.
  1. Select **`jb2`** and set `jb2_flavor`'s Width to `65`.

  The edit is written (`- { name: jb2_flavor, width: 65 }`) with no error. Problems shows only the design check: `Width of "jb2_flavor" is 65 in YAML, but 3 in the design` (a warning). quick-uvm 1.6.0 generates this bench, `.c` file included.
- [x] **B2.3 Moving the source onto the wide agent.**
  1. Select the scoreboard **`taste1_sb`**.
  2. Set its **Source** to `jb2`.

  An error message says:
  `QuickUVM Architect: scoreboard "taste1_sb" predicts in C: the C bridge passes each field of the scoreboard's source agent ("jb2") as a scalar of at most 64 bits — "jb2_flavor" is 65 bits — set its predictor back to SystemVerilog first`

  The Source select shows `jb1` again.
  3. Then set `jb2_flavor`'s Width back to `3`. The warning goes, and the file is again exactly what the Set-Analysis command above wrote.
- [x] **B2.4 Replicas.** Select `jb1`, then `jb2`: **Replicas** in **+ add property…** is disabled on both, with the note
  `Replicas: not on this bench — the replicated agent must be the bench's only agent` (the replicas rules are asked before the C predictor's). The mutation's own refusal, `scoreboard "taste1_sb" predicts in C: a bench with a replicated or multi-instance agent predicts in SystemVerilog, per instance — …`, is what a C bench with ONE agent gets.
- [x] **B2.5 Create subenv under a C scoreboard.** Repeat B1.1. The error is now:
  `QuickUVM Architect: QuickUVM generates no composition (subenvs) on a bench with the single-stream scoreboard "taste1_sb" (a composition's scoreboard compares two streams: give it a monitor); scoreboard "taste1_sb" with a C predictor (a composition's scoreboard is in-order and predicts in SystemVerilog)`

  This is the composition's refusal. The C predictor's own message cannot be reached here: a C scoreboard is always single-stream, so the early composition check answers first. Nothing is created.

### B3. Replicas on a packaged bench (#91)

Go back to the tutorial bench: run `Write-TutorialBench`.

- [x] **B3.1 Packaged: the Replicas field says why it is off.**
  1. In the verification view, with nothing selected, open Properties › **Identity** and set **Layout** to "Packaged (per-agent packages)". `layout: packaged` is written, with no message.
  2. Select `jb1` and choose **Replicas** in **+ add property…**.

  **Replicas** is disabled, and the note under it says:
  `Replicas: not on a packaged bench — the packaged env does not carry the per-replica components: switch the layout to flat first`
- [x] **B3.2 By hand.** In the YAML, add `    replicas: 2` under `  - name: jb1`.
  - Problems shows an error on that line: `Agent "jb1" has `replicas` / `instances` on a packaged bench: the packaged env package does not carry the per-replica components. quick-uvm refuses it. Switch the layout to flat, or take the replicas away.`
  - The `jb1` box carries an error badge with: `agent "jb1" is replicated on a packaged bench — the packaged env does not carry the per-replica components: quick-uvm refuses it; switch the layout to flat`
  - The Replicas field is now enabled and shows `2`, so you can take it back.
- [x] **B3.3 The repair is never refused.**
  1. In **Identity**, set Layout to "Flat (one tb package)". The `layout` line is removed and the error goes.
  2. Open the Layout select again. "Packaged" is now disabled, with the note:
     ``agent `replicas` require the flat layout (jb1) — the packaged env does not carry the per-replica components``

  On this flat bench quick-uvm 1.6.0 still refuses the file — `` `replicas` (agent 'jb1') must be the SOLE agent for now`` — and Problems says so: an error on the `2`: `Agent "jb1" has `replicas`, and the bench has other agents: a replicated agent must be the bench's only agent (the shared vectored DUT is not composed with other agents yet). quick-uvm refuses the configuration. Take the replicas away, or the other agents.` The `jb1` box carries the badge `agent "jb1" is replicated: a replicated agent must be the bench's only agent — quick-uvm refuses the configuration`. (Until the fix of Dec 2026, nothing was reported here.)

  3. Delete the `replicas: 2` line.

### B4. "Create subenv" on an ordinary clocked bench (#90)

Remove the analysis section. The bench is then step 4's (agents, sequences, virtual sequence, tests). It has a clocked DUT, `reset: {external: true}`, and nothing a composition cannot have:

```powershell
Set-Analysis ""
```

- [x] **B4.1 Before.** At the Env level, the virtual sequencer box lists **sequences: recipe_vseq** only. The diagram may also draw the inferred `sbd` and `jb1_cov` ghosts: there is no `analysis:` key, so quick-uvm infers them.
- [x] **B4.2 The block list.** Select `u_taster1` and `u_taster2` in the schematic again, then press **"Create subenv (2)"**. A multi-select QuickPick opens:
  - Title: "Create subenvs in jelly_bean_taster_subsystem".
  - Placeholder: "Confirm the subenvs to add (docs/03); params require the block agent to declare `parameters:`".
  - Two items, both checked: `u_taster1` and `u_taster2`. Each has the description `jelly_bean_taster → jelly_bean_taster.quickuvm.yaml` and the detail `new config (clock: clk, reset: rst_n)`.
- [x] **B4.3 The multi-file preview** (`quickuvm.previewEdits` at its default, `ask`). Press Enter.
  1. A modal warning asks:
     `Create 2 subenv(s) in jelly_bean_taster_subsystem.quickuvm.yaml, with 1 new block config(s)?`
     Its detail is:
     `Changes: jelly_bean_taster.quickuvm.yaml (new, +17), jelly_bean_taster_subsystem.quickuvm.yaml (+41 -36)`
     The buttons are **Create** and **Preview changes**.
  2. Choose **Preview changes**. Two diff tabs open:
     - `jelly_bean_taster.quickuvm.yaml (new file) ↔ Create subenvs in jelly_bean_taster_subsystem`, against an empty left side. This tab is on top.
     - `jelly_bean_taster_subsystem.quickuvm.yaml ↔ Create subenvs in jelly_bean_taster_subsystem`.
  3. A QuickPick stays open over the tabs. Its title is the question, its placeholder is the "Changes: …" line, and it offers "Create" and "Cancel".
- [x] **B4.4 Cancel.** Press Escape. Both tabs close, `jelly_bean_taster.quickuvm.yaml` was not created, and the top is unchanged.
- [x] **B4.5 Create.** Repeat B4.2–B4.3 and press **Create** in the modal. The information message says:
  `QuickUVM Architect: 2 subenv(s) added (the top is now a combinational shell — a composition instantiates the blocks' DUTs, not its own; 1 new block config(s) — configure their agents next (recursive flow, docs/03)).`
- [x] **B4.6 The shell.** In the YAML:
  - `dut:` reads `name: jelly_bean_taster_subsystem`, `clock: clk`, `reset: ""`, `combinational: true`.
  - The top-level `reset:` mapping (`external: true`) is gone.
  - At the end: `layout: packaged` and `subenvs:` with `u_taster1` and `u_taster2`, both `config: jelly_bean_taster.quickuvm.yaml`.
  - The agents, `recipe_vseq` and both tests are kept: the agents become boundary agents.

  The new `jelly_bean_taster.quickuvm.yaml` is the skeleton:
  - `project`, `clock` (10 ns), `tests: [jelly_bean_taster_test]`;
  - `dut: {name: jelly_bean_taster, clock: clk, reset: rst_n}`;
  - `reset: {external: true}`;
  - no agents.

  It does **not** become the active configuration. *Verification Hierarchy* still shows the subsystem.
- [x] **B4.7 The verification view.**
  - The root level draws DUT and Env. A top with agents of its own still draws its DUT.
  - The Env level draws `jb1`, `jb2`, the virtual sequencer, and two «subenv» boxes `u_taster1` / `u_taster2`, each reading `config: jelly_bean_taster.quickuvm.yaml`.
  - The inferred ghosts are gone: a composition infers nothing.
- [x] **B4.8 A block needs an agent.**
  1. Save the top (Ctrl+S). quick-uvm reads the disk.
  2. Press **"Generate testbench"**. No unmapped-port modal: on a composition's top the `rst_n` pin has the reset role (the top generates `rst_n` for its boundary agents, since the tasters are clocked with a reset; the design view draws it as a reset pin), and `jb1` / `jb2` claim the rest. (Before, a modal said `1 unmapped port (rst_n)`, and "Agent from selection" could put `rst_n` into an agent — which quick-uvm 1.8.0 refuses.)

  It fails with:
  `QuickUVM Architect: quick-uvm failed (code 1) — details in the Problems panel and in the QuickUVM Architect output channel.`
  quick-uvm's text includes `At least one agent must be defined.`, which comes from the block's skeleton.
- [x] **B4.9 It generates.** Give the block the agent that "Agent from selection" on its five pins would write:

  ```powershell
  $agent = "agents:`n  - name: taster`n    interface: taster_if`n    sequence_item: taster_seq_item`n    ports:`n      inputs:`n        - { name: flavor, width: 3 }`n        - { name: color, width: 2 }`n        - { name: sugar_free }`n        - { name: sour }`n      outputs:`n        - { name: taste, width: 2, randomize: false }`n"
  [IO.File]::AppendAllText((Resolve-Path examples-candy\subsystem\jelly_bean_taster.quickuvm.yaml), $agent)
  ```

  Press "Generate testbench" again (no modal, as in B4.8). The result is `QuickUVM Architect: testbench generated in …\examples-candy\subsystem\tb.` quick-uvm 1.6.0 created 76 files (1.8.0 adds none: its `tb_top.sv` also generates the boundary agents' reset `rst_n`, released once both tasters are out of theirs — not re-run here), among them:
  - `jelly_bean_taster_subsystem_vseq.svh`
  - `jelly_bean_taster_subsystem_base_vseq.svh`
  - `recipe_vseq.svh`
- [x] **B4.9a The top's reset (quick-uvm 1.8.0).** In the subsystem's symbol ("top module"), the `rst_n` pin is drawn as a reset pin, not as an unmapped one, and an agent made with "Agent from selection" from pins that include it leaves it out (`rst_n (role reset)` among the skipped ports). The *Signals* view: **Resets › `rst_n`** — "active low, generated by the testbench top for its boundary agents — released once the clocked blocks are out of their resets", with `jb1` and `jb2` under it. They cannot be dragged from there; drag `jb1` from the **Clocks** group onto `rst_n` instead: refused, "a composition's boundary reset is the top's: an agent takes a block's reset with `block:`". Then add `{ name: rst_n }` to `jb1`'s `inputs` by hand and save: Problems shows an error on that port — "quick-uvm refuses this composition: the boundary agent "jb1" has a port named "rst_n", the name of the reset the top generates for its boundary agents …" — and `rst_n` turns to `jb1`'s colour in the symbol. Undo the edit (Ctrl+Z, save): the error goes.
- [x] **B4.10 Wiring finds nothing here.** In the subsystem's schematic, press **"Wire connections from design"**. The message is `QuickUVM Architect: no inter-block connections found among the composed blocks.` The two tasters share only `clk` and `rst_n`, which are ports of the top.

### B5. The composition's virtual sequencer (#91)

At the Env level of the composed bench:

- [x] **B5.1 `<top>_vseq` first.** The «vsqr» box lists **sequences: jelly_bean_taster_subsystem_vseq, recipe_vseq**. It has a port for each of `jb1` and `jb2`. Before B4 it listed `recipe_vseq` alone.
- [x] **B5.2 Sequential.** In Properties › Identity, set **Auto mode** to "Sequential".
  - The YAML gains `auto_vseq_mode: sequential`.
  - The first line of the box becomes `jelly_bean_taster_subsystem_vseq (sequential)`.

  Set it back to "Parallel". The key goes.
- [x] **B5.3 Off.** Set **Auto vseq** to "Off". This is allowed here, because `jb1` and `jb2` are active and send.
  - The YAML gains `auto_virtual_sequences: false`.
  - The box lists only `recipe_vseq`, which still drives both agents.

  Set it back to "On". The key goes.

### B6. What the panel does not offer on a composed top (#90)

The choices are disabled and the value a control already shows is not. Each reason is written under its row.

- [x] **B6.1 Bench sections** (verification view, nothing selected):
  - **Register model**: the **+** is disabled.
    `Register model: not on a composition (a bench with subenvs) — it belongs to a block's configuration`
  - **Regression**: the **+** is disabled.
    `Regression: not on a composition (a bench with subenvs) — QuickUVM generates no regression for a composition`
  - **Clocks**: the **+** is disabled.
    `Clock domains: not on a composition (a bench with subenvs) — each composed block carries its own clock`
  - **Resets**: only `no reset port on the DUT`, with no button.
  - **Identity**: in Layout, "Flat (one tb package)" is disabled.
    `` `subenvs` require the packaged layout (each child block is a reusable env package) ``
  - **Actions**: "Add coverage collector" is under **Currently unavailable**.
    `not on a composition (a bench with subenvs) — a composition's top wires no collector: coverage belongs to the blocks`
- [x] **B6.2 An agent** (select `jb1`):
  - In the Mode select, "Responder (answers the DUT)" is disabled.
    `Responder: not on a composition (a bench with subenvs) — a responder belongs to a block's configuration`
  - Chosen in **+ add property…**, Replicas is disabled.
    `Replicas: not on a composition (a bench with subenvs) — no replicas on a composition's top`
- [x] **B6.3 The canvas.**
  - The selected `jb1` box offers only **"+ scoreboard"**, not "+ coverage".
  - Drag from `jb1`'s analysis port into empty canvas. The menu offers "Scoreboard fed by jb1" and no "Coverage on jb1".
- [x] **B6.4 The Scoreboard flow.** Press "+ scoreboard", or Actions › "Add scoreboard from jb1".
  1. The monitor QuickPick opens. Title: "Scoreboard — compare the prediction from “jb1” AGAINST?". Placeholder: "the agent whose observed stream is compared (a composition's scoreboard has two streams)".
  2. Check the items:
     - There is **no** "None — single-stream" item.
     - `jb2` is listed ("active agent — drives + monitors").
     - So are `u_taster1.taster` and `u_taster2.taster` ("agent of a composed block"), the blocks' agent from B4.9. If the block rows are missing, note it.
  3. Pick `jb2`. No comparison-strategy pick follows.
  4. Accept the name `sbd`.

  The YAML gains `analysis: {scoreboards: [{name: sbd, source: jb1, monitor: jb2}]}` (block style). quick-uvm 1.6.0 generates this bench.
- [x] **B6.5 The scoreboard's properties** (select `sbd`). The note reads:
  `On a composition (a bench with subenvs) a scoreboard compares two streams, in order, and predicts in SystemVerilog — the other choices are not offered.`
  - In Monitor, "None (single-stream)" is disabled, and there is no ⟲ on the row.
  - In Match, "Out of order" is disabled.
  - Chosen in **+ add property…**, Max latency is disabled. The Predictor's "C" choice is disabled, with the note:
    `C is not available here: a two-stream scoreboard predicts in SystemVerilog (the C bridge handles one transaction type)`
  - The `sbd` box draws no `match` / `latency` pills.
- [x] **B6.6 What is no longer walled** (gone since quick-uvm 1.4.0):
  - "Add virtual sequence" and "Add VIP agent (by reference)…" are among the **available** actions.
  - In **Tests**, each test's Vseq row offers `— none —`, `recipe_vseq` and `jelly_bean_taster_subsystem_vseq`. The Sequence row offers `jb1.two_beans` and `jb2.three_beans`, all enabled.
  - Above them is the note:
    `Vseq / Sequence: on a composition a test that names its own virtual sequence or sequence runs only that — the composed blocks get no stimulus; `jelly_bean_taster_subsystem_vseq` is what runs them`
  - Auto vseq "Off" and Auto mode "Sequential" are enabled.
- [x] **B6.7 The matrix.** Press Ctrl+Space and choose **"Matrix: agents × scoreboards / coverage"**. In the table:
  - The `covered` cells of `jb1` and `jb2` are disabled. Their tooltip is the coverage reason of B6.1, word for word.
  - The block rows' `covered` cells say "a composed block's coverage belongs to its own configuration".
  - `jb2`'s **monitor** cell (on) is disabled:
    `not on a composition (a bench with subenvs) — a composition's scoreboard compares two streams: give it a monitor (click another agent to move the monitor)`
  - There is **no** "Read-only: implicit mode…" note. Before B6.4 this top had no `analysis:` key, and the matrix opened then (try it before B6.4) shows the same: the composition's reasons on the `covered` cells, not implicit mode's.
- [x] **B6.8 Create probe.** In the subsystem's schematic, click the `jb1_taste` wire. In Actions, "Create probe" is under **Currently unavailable**.
  `not on a composition (a bench with subenvs) — a probe's path is relative to one DUT, and a composition has one per block: put the probe in a separate configuration of the block, one that no bench composes`

### B7. "Set as DUT" on the composed top (#90)

- [x] **B7.1 An intact shell.**
  1. In the subsystem's schematic, with nothing selected, press **"Set as DUT"**.
  2. The QuickPick "Set as DUT: jelly_bean_taster_subsystem" offers `Clock: clk` ("heuristic — uncheck if this is not the clock") and `Reset: rst_n (active on 0)`, both checked. Press Enter.

  Expected: nothing is written, and an information message says `QuickUVM Architect: “jelly_bean_taster_subsystem” is the top of a composition — it stays a combinational shell (no clock or reset of its own: the blocks carry theirs).` (Until the fix of Dec 2026 no message appeared on an intact shell.)
- [x] **B7.2 A shell broken by hand.** In the YAML, replace the two lines `  reset: ""` / `  combinational: true` under `dut:` with:

  ```yaml
    reset: rst_n
  reset:
    external: true
  ```

  This is the old clocked shape. quick-uvm 1.6.0 refuses it: `clock 'clk' is not connected to the DUT`.

  Press **"Set as DUT"** again and confirm. The YAML goes back to the shell, `reset: ""` and `combinational: true`, with no `reset:` mapping. The information message says:
  `QuickUVM Architect: “jelly_bean_taster_subsystem” is the top of a composition — it stays a combinational shell (no clock or reset of its own: the blocks carry theirs).`

### B8. An idle composition keeps its tests' choices (#94)

- [x] **B8.1 A composition without boundary agents.** Delete `jb1`, then `jb2`: select each, press Delete and confirm the modal. The cascade removes:
  - `sbd`;
  - the steps of `recipe_vseq`, then `recipe_vseq` itself;
  - `recipe_test`'s `vseq:`.

  The root level now draws only Env, with no DUT. The Env level draws the two «subenv» boxes and **no** virtual sequencer.
- [x] **B8.2 Auto vseq "Off" is not offered.** In Identity, Auto vseq "Off" is disabled, with the note:
  `Auto vseq: not on this composition — with `auto_virtual_sequences: false` a test that names no `vseq:` / `sequence:` starts the first boundary agent's default sequence, and this top has no active one: name `vseq: <top>_vseq` on the test, or leave the automatic sequence on`
- [x] **B8.3 Name the top's sequence, then turn the automatic one off.**
  1. In **Tests**, press "Delete recipe_test".
  2. Set `jelly_bean_taster_subsystem_test`'s **Vseq** to `jelly_bean_taster_subsystem_vseq`. The Auto vseq note goes and "Off" is enabled.
  3. Choose **Off**.

  The YAML has `- { name: jelly_bean_taster_subsystem_test, vseq: jelly_bean_taster_subsystem_vseq }` and, at the end, `auto_virtual_sequences: false`. Problems is empty. quick-uvm 1.6.0 generates this bench.
- [x] **B8.4 "— none —" is kept from the test.** The test's Vseq select still shows `jelly_bean_taster_subsystem_vseq`, but its `— none —` option is **disabled**. The note under the row says:
  `— none —: not on this composition — with `auto_virtual_sequences: false` a test that names no `vseq:` / `sequence:` starts the first boundary agent's default sequence, and this top has no active one: name `vseq: <top>_vseq` on the test, or leave the automatic sequence on`
- [x] **B8.5 By hand, the finding.** In the YAML, delete `, vseq: jelly_bean_taster_subsystem_vseq` from the test.
  - Problems shows an error on `auto_virtual_sequences`: `quick-uvm refuses this composition: `auto_virtual_sequences: false` leaves jelly_bean_taster_subsystem_test with nothing to start — a test that names no `vseq:` / `sequence:` starts the first boundary agent's default sequence, and this top has no active one. Name the top's own virtual sequence on the test (`vseq: <top>_vseq`, the composed blocks' stimulus), or leave the automatic sequence on.`
  - The Env box carries the error badge.
  - quick-uvm refuses the file: ``leaves test ['jelly_bean_taster_subsystem_test'] with nothing to start``.

  Undo.
- [x] **B8.6 The Sequence row too** (only reachable by hand). Replace `vseq: jelly_bean_taster_subsystem_vseq` with `sequence: { agent: x, name: y }`.
  - The test's **Sequence** row shows `x.y (not available)`.
  - Its `— the default sequence —` option is disabled, with the note `— the default sequence —: not on this composition — …`, followed by the same reason as B8.4.
  - Problems also reports `Test "jelly_bean_taster_subsystem_test" runs sequence "y" of agent "x": the agent does not exist in this configuration — quick-uvm refuses it`. This is expected: no real agent can be named here, because a composition without a boundary agent that sends has no library to choose from.

  Undo.

### B9. A replicated agent in a composed block (#91)

The finding is reported on the **active** configuration only, so make the block active for this step.

- [x] **B9.1 The composed-block error.**
  1. Run the command "QuickUVM Architect: Choose Active Config" and pick `jelly_bean_taster.quickuvm.yaml`.
  2. Open the block's YAML and add `    replicas: 2` under `  - name: taster`.

  Problems shows an error on that line:
  `Agent "taster" has `replicas` / `instances`, and another bench composes this block: a composition carries one interface per block agent, whatever the block's own layout. quick-uvm refuses the parent. Take the replicas away, or do not compose this block.`

  For reference: alone, the flat block generates (27 files). quick-uvm 1.6.0 refuses the parent: ``block 'u_taster1_jelly_bean_taster' uses agent `replicas`/`instances`, which a composition does not carry yet``.
- [x] **B9.2 Back.** Delete the line, then make the subsystem the active configuration again with "Choose Active Config". With the subsystem active, nothing reports the replicated block: the error lives on the block's own file only (see "Known gaps"). Try it before deleting the line if you want to confirm it.

### Cleaning up

```powershell
Remove-Item -Recurse -Force examples-candy\subsystem\tb, examples-candy\subsystem\*.quickuvm.yaml, examples-candy\subsystem\.vscode\quickuvm-architect.yaml -ErrorAction SilentlyContinue
```

### Known gaps (found while computing, not fixed)

- *(B7.1 and B3.3, found here, are fixed — see the document's header.)*
- **A coverage entry or a single-stream scoreboard typed by hand onto a composed top has no Problems entry.** `composition-refused` covers only `idle`, `vseq-name`, the clock unit and a boundary agent's port named like its reset. The walls are in the mutations, and quick-uvm refuses the rest at generate.
- **B9: a block's `replicas-packaged` error appears only while that block is the active configuration.** The parent that composes it shows nothing.
- *(CRLF configurations — fixed since: a gesture's text keeps the file's line ends; see the document's header.)*

### How the expectations were computed

Every message above was copied verbatim from the source:

- `vscode.l10n.t` strings in `src/actions.ts`, `src/config.ts`, `src/generate.ts` and `src/previewdiff.ts`;
- the box tooltips in `src/status.ts`;
- the panel notes in `src/webview/inspector-view.ts` and `src/webview/matrix.ts`;
- `COMPOSITION_WHY` and `describeComposition` in `src/quickuvm.ts`.

Placeholders are filled from computed values.

How each part of the behaviour was computed:

- **Mutations and checks.** `src/yamlops.ts`, `src/configcheck.ts`, `src/templates.ts`, `src/compose.ts`, `src/benchid.ts`, `src/preview.ts`, `src/webview/tbscene.ts` and `src/webview/matrix.ts` were bundled with esbuild in throw-away scripts (`scripts/_val_comp*.mjs`, since deleted). They ran on the setup's own text, part 2's `final` listing extracted with CRLF normalised, and on the model of `examples-candy/subsystem` built by `backend/svmodel.py`. These runs produced:
  - each mutation's result or refusal;
  - `compositionRefusal`, `compositionForbids`, `autoVseqOffBlocker`, `testChoiceRemovalBlocker` and `layoutBlockers`;
  - the findings of `checkConfig`;
  - the virtual sequencer's compartments;
  - the preview's `changesLabel`;
  - `deriveConnections`;
  - and the fact that `setDut` on an intact shell returns the text unchanged, which is why B7.1 is silent.
- **The generator.** quick-uvm **1.6.0** was asked about each bench with `generate`, from a temporary folder:
  - Exit 0 for:
    - the tutorial bench;
    - the C variant (with its `.c` file);
    - the C variant with `jb2_flavor` at 65 bits;
    - the composition of B4, with the block agent of B4.9 (76 files), in sequential mode, with Auto vseq off, and with the two-stream `sbd`;
    - the idle composition of B8.3.
  - Refused:
    - the block skeleton without an agent;
    - the broken shell of B7.2;
    - B8.5 and B8.6;
    - `replicas` beside a second agent, flat or packaged;
    - the replicated block under a parent.
- **Read in the code, not run.** The UI flows, that is the order of QuickPicks and modals, which sections are open, and the preview tabs, were read in the code and never run: nothing here was exercised in a VS Code window.

---

## Part C — Five small fixes: the first `analysis:` entry (#84), the short forms of `analysis:` (#95), the reset rules (#94), boundary-flag alignment (#99), the Properties side bar's actions (#83)

None of these had been walked when this was written: each PR was checked by its
suites, by `test:e2e` against the generator, and (#99) in
`scripts/harness.html`, but the host glue — the modals, the messages, the
Problems entries, the side bar's routing — runs only in VS Code.

**Before you start.** `npm run build`. Delete what earlier sessions left (none
of it is tracked):

```powershell
Remove-Item -Force -ErrorAction SilentlyContinue examples\*.quickuvm.yaml, examples-yapp\*.quickuvm.yaml
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue examples\tb, examples-yapp\tb
```

(When this part was written, `examples/soc_top.quickuvm.yaml` and
`examples/tb/` were left over from an earlier session; C5 depends on them being
gone.) Keep `quickuvm.previewEdits` at its default (`ask`) and
`quickuvm.autoSaveConfig` off (the default).

Undoing a configuration edit: press **Ctrl+Z in the YAML text editor** (the
diagram's header button **"YAML"** opens it beside). Ctrl+Z inside the diagram
undoes *layout* moves, not YAML edits.

---

### C1. The first `analysis:` entry keeps what quick-uvm inferred (#84) — `examples-yapp/`

Launch **"Run the extension (tutorial: yapp_buffer) -> docs/tutorial-yapp-buffer.md"**.

- [x] **C1.1 The bench of step 3.** Follow `docs/tutorial-yapp-buffer.md`
  steps 1–3 (Set as DUT, agents `cmd` and `rsp` from the pin selections). Open
  the YAML as text beside: it is the step-9 listing **without** the four
  `analysis:` lines at the end. **Problems** has nothing from
  `quickuvm/config`. Save the file (Ctrl+S) and open the verification view, then
  double-click **Env**: besides `cmd`, `rsp` and the virtual sequencer, two
  **dashed** boxes — `sbd` «scoreboard» and `cmd_cov` «coverage» — are what
  quick-uvm infers (`quick-uvm resolve`: implicit mode, `sbd` on `cmd`,
  coverage on `cmd`).

- [x] **C1.2 (optional) The unknown set is asked about, with its reason.** Add
  one line at the end of the YAML by hand: `foo: 1` (do not fix anything else).
  Architect itself reports nothing for it. Press **"Add coverage collector"** (in
  Actions, nothing selected) → the QuickPick
  "Coverage collector — which agent's transactions?" lists `cmd` and `rsp`;
  pick **`rsp`**. The status bar shows "QuickUVM Architect: asking quick-uvm
  what this bench infers…" for about a second, then a **modal** warning:
  - message: "QuickUVM Architect: this bench has no \`analysis:\` block, so
    quick-uvm infers components for it — and what it infers could not be read."
  - detail: "quick-uvm refuses the configuration as it stands (foo: Extra
    inputs are not permitted). Fix that
    and try again to have the inferred components kept. By default it is a
    scoreboard and a coverage collector on the first agent. Adding this entry
    declares \`analysis:\`, and whatever was inferred is no longer generated."
  - buttons: **Add anyway** and Cancel.

  Press **Cancel**: nothing is written. Delete the `foo: 1` line again (Ctrl+Z
  or by hand) and save.
  *(The parenthesis says only `foo`: quick-uvm's error is "foo / Extra inputs
  are not permitted …", and the extension shows its first line that is not a
  heading — the field's name, not the reason. Note it as a finding if you agree
  it should say more.)*

- [x] **C1.3 (optional) A first coverage on the OTHER agent keeps both.**
  Press **"Add coverage collector"**, pick **`rsp`**. No modal this time. The YAML
  gains at the end:

  ```yaml
  analysis:
    coverage: [ rsp, cmd ]
    scoreboards:
      - { name: sbd, source: cmd }
  ```

  and an information message says: "QuickUVM Architect: Also written to
  the configuration: scoreboard sbd, coverage on cmd. Until now quick-uvm added
  this on its own; from the first entry under \`analysis:\` on, it generates only
  what is listed there. Delete what you do not want." In the Env, `sbd` and `cmd_cov` are now **solid** boxes and `rsp_cov`
  is new. **Undo** (Ctrl+Z in the YAML: one undo step removes all four lines).

- [x] **C1.4 (optional) A scoreboard on another source keeps the inferred one
  beside it.** Press **"Add scoreboard"**: Source → `rsp`; Monitor → **"None —
  single-stream"**. The name box ("Scoreboard name") proposes **`sbd2`** (the
  kept `sbd` has the name), and says under it what "Will also be written to the
  configuration": scoreboard sbd, coverage on cmd. Accept it. The YAML gains:

  ```yaml
  analysis:
    scoreboards:
      - { name: sbd2, source: rsp }
      - { name: sbd, source: cmd }
    coverage: [ cmd ]
  ```

  and the message of C1.3 with one more sentence: "With two
  scoreboards quick-uvm names the generated files after each — code you wrote
  in the single scoreboard's files stays in the old files." (The new entry is
  written FIRST.) **Undo.**

- [x] **C1.5 Step 5: the scoreboard replaces `sbd` and keeps the collector.**
  Now do the tutorial's step 5 exactly: **"Add scoreboard"** → Source `cmd` (both
  agents are described "active agent — drives + monitors") → Monitor `rsp`
  (the list also offers "None — single-stream") → "Out of order (keyed pool — a
  reordering DUT)" → Match key `out_addr` → the name box proposes **`sbd`**
  (the inferred `sbd` is being replaced, so its name is free); type `pkt_sb`.
  - The YAML is now **byte for byte the step-9 listing** — the end reads:

    ```yaml
    analysis:
      scoreboards:
        - { name: pkt_sb, source: cmd, monitor: rsp, match: out_of_order, match_key: out_addr }
      coverage: [ cmd ]
    ```

  - The message of C1.3, for "coverage on cmd", then: "The inferred scoreboard sbd
    is replaced by scoreboard pkt_sb (the same source agent)."
  - The Env shows `pkt_sb` and a solid `cmd_cov`; no dashed box is left (even
    before you save). Problems stays empty.

- [x] **C1.6 Step 6: "Coverage collector" adds `rsp` without asking.** Press
  **"Add coverage collector"**: no QuickPick (only `rsp` is left), no modal, no
  message. The last line becomes `  coverage: [ cmd, rsp ]` and an `rsp_cov`
  box appears. **Undo** — the file must be the listing again for C2–C4. Save.

### C2. The short forms of `analysis:` (#95) — `examples-yapp/`

Same window. In the YAML, replace the four `analysis:` lines at the end with
the one line given in each step (the rest of the file is the listing). After
each step, put the listing's four lines back (Ctrl+Z or paste).

- [x] **C2.1 `analysis: ""` is reported.** Type `analysis: ""`.
  - **Problems** (source `quickuvm/config`, an **error**, on the `""` at line
    39): "\`analysis:\` is an empty string (\"\"), not a mapping: quick-uvm
    refuses the configuration. Write it as a mapping — \`analysis: {}\` declares
    the components one by one (none yet) — or remove the key for the components
    quick-uvm infers where it can (on an ordinary bench, a scoreboard and a
    coverage collector on the first agent)."
  - The verification view's root: the **Env** box carries an error badge; its
    tooltip / press menu says "analysis: is an empty string (""), not a mapping
    — quick-uvm refuses the configuration. Write it as a mapping (analysis: {}),
    or remove the key for the components quick-uvm infers", with **no** "Fix:"
    item. No quick fix in Problems either.
  - No dashed boxes in the Env.

- [x] **C2.2 "Coverage collector" writes a mapping over it.** Still with
  `analysis: ""`: **"Add coverage collector"** → the QuickPick offers `cmd` and
  `rsp` → pick `cmd`. No modal, no "kept …" message (quick-uvm infers nothing
  from a file it refuses). The line becomes:

  ```yaml
  analysis:
    coverage: [ cmd ]
  ```

  and the Problems entry and the Env badge go. Restore the listing.

- [x] **C2.3 `analysis: []`, then "Scoreboard".** Type `analysis: []`.
  Problems: the same error with "is an empty list ([]), not a mapping"; the Env
  badge says "analysis: is an empty list ([]), not a mapping — …". Press
  **"Add scoreboard"** → `cmd` → `rsp` → "In order (FIFO pair)" → name `sbd`
  (the default). The line becomes:

  ```yaml
  analysis:
    scoreboards:
      - { name: sbd, source: cmd, monitor: rsp }
  ```

  No "kept …" message; the error goes. Restore the listing.

- [x] **C2.4 `analysis: [cmd]` is refused, never overwritten.** Type
  `analysis: [cmd]`. Problems: the error with "is a list, not a mapping"; Env
  badge "analysis: is a list, not a mapping — …". Press **"Coverage
  collector"** → pick `rsp` → an **error** notification: "QuickUVM Architect:
  analysis is a list, not a mapping — quick-uvm refuses the configuration. Make
  it a mapping (\`analysis: {}\`), or remove the key, first". The YAML is
  unchanged. ("Scoreboard", completed, ends in the same sentence.) Restore the
  listing and save.

### C3. The reset rules (#94) — `examples-yapp/`

Same window, the YAML = the listing. Three places show who drives the reset:
the inspector's **Resets** section (verification view, testbench root, nothing
selected → Properties), the **Signals** section of the side bar (expand it),
and the badges/Problems. Each step changes the YAML by hand; restore the listing
after it (Ctrl+Z).

- [x] **C3.1 The listing (`external: true`).**
  - Resets: a group `rst_n`, **Polarity** "Active low", **Driven by** "The
    testbench top (generated reset)". Open the select: "An agent (the port is
    one of its ports)" is **disabled**, its tooltip "no agent declares "rst_n" —
    add it to an agent's ports first". No note under the row.
  - Signals: `Resets › rst_n — active low, driven by the testbench top`, with
    `cmd` and `rsp` under it (and `Clocks › clk — 10 ns` with both agents).
  - Problems: nothing from `quickuvm/config`.

- [x] **C3.2 `external` unset is not an error.** Delete the two lines
  `reset:` / `  external: true`. Everything in C3.1 stays the same — Driven by
  "The testbench top", the same disabled option, the same Signals label, **no**
  Problems entry and no badge (quick-uvm 1.6.0 generates this shape, byte for
  byte the `external: true` bench). Undo.

- [x] **C3.3 An explicit `external: false` nobody backs.** Change
  `external: true` to `external: false`.
  - Problems — an **error** on the `rst_n` of `dut.reset` (line 15): "Reset
    "rst_n" is driven by nobody: \`reset: {external: false}\` says an agent
    drives it, but no agent declares it — quick-uvm refuses the configuration.
    Let the testbench top drive it (quick fix), or clear dut.reset if the DUT
    has no reset port."
  - Badges: on the **`rst_n` pin** of the design symbol ("top module") and on
    the **Env** box of the verification root, each saying "reset "rst_n" is
    driven by nobody: reset.external is false and no agent declares it —
    quick-uvm refuses the configuration", with **"Fix: Let the testbench top
    drive "rst_n" (reset: {external: true})"** in its press menu.
  - Resets: Driven by shows "An agent (the port is one of its ports)"; "The
    testbench top" is selectable; the note under the row: "no agent declares
    "rst_n" — quick-uvm refuses \`external: false\` here; choose the testbench
    top".
  - Signals: `rst_n — active low` (no "driven by …").
  - Repair from **Problems** (Ctrl+. on the error → "Let the testbench top drive
    "rst_n" (reset: {external: true})"): the file is the listing again, and the
    error, both badges and the note go.

- [x] **C3.4 The same repair from the badge and from the row.** Write
  `external: false` again; press the Env badge → "Fix: Let the testbench top
  drive …" → `external: true` is back. Once more `external: false`; this time
  choose **"The testbench top (generated reset)"** in the Driven by select → the
  same result. (Optional: with `external: false`, "Generate testbench" ends in
  "QuickUVM Architect: quick-uvm failed (code 1) — details in the Problems panel
  and in the QuickUVM Architect output channel."; the output quotes quick-uvm's
  "dut.reset 'rst_n' is driven by nobody: \`reset: {external: false}\` says an
  agent drives it, but no agent declares it as a port — …".)

- [x] **C3.5 A `reset_port` agent.** Delete the lines `reset:` /
  `  external: true`, and add under the `rsp` agent (after
  `sequence_item: rsp_seq_item`) the line `    reset_port: out_ready`.
  - Problems — an error on `dut.reset`'s `rst_n`: "dut.reset names "rst_n",
    which nobody drives: an agent drives the reset through \`reset_port\`, and
    quick-uvm refuses the configuration. Clear dut.reset (quick fix), or name the
    port that agent drives." Quick fix: "Declare no reset port (dut.reset: '')".
  - Badges (rst_n pin, Env): "dut.reset names "rst_n", which nobody drives — an
    agent drives the reset through reset_port, and quick-uvm refuses the
    configuration", "Fix: Declare no reset port (dut.reset: '')".
  - Resets: Driven by shows "An agent (the port is one of its ports)"; "The
    testbench top (generated reset)" is **disabled**, tooltip "agent "rsp"
    drives the reset through \`reset_port\`, which quick-uvm refuses next to an
    external reset"; the note: "agent "rsp" drives the reset through
    \`reset_port\` — dut.reset must name that port, or be empty".
  - Signals: `rst_n — active low`.
  - Apply the quick fix: `dut.reset` becomes `reset: ""`; the error goes;
    Signals shows `Resets › no reset (dut.reset is empty)`; the Resets section
    says "no reset port on the DUT". Undo back to the listing (check that
    `reset_port` is gone and `reset: {external: true}` is back).

- [x] **C3.6 `reset_port` next to `external: true`.** From the listing, add
  only the `    reset_port: out_ready` line under `rsp`. quick-uvm 1.6.0
  refuses the file ("agent 'rsp': reset_port is an AGENT-DRIVEN reset and
  cannot be combined with \`reset: {external: true}\` …"), and Problems says
  so first: an error on `out_ready`: `Agent "rsp" drives the reset through
  `reset_port`, and `reset: {external: true}` says the testbench top drives it:
  quick-uvm refuses the configuration. Remove the agent's `reset_port` (the top
  drives the reset), or remove `external: true` and name that port in
  `dut.reset` (the agent drives it).` The `rsp` box carries the badge `agent
  "rsp": it drives the reset through reset_port, and reset: {external: true}
  says the testbench top drives it — quick-uvm refuses the configuration`.
  Driven by and Signals still say the top drives the reset (they read
  `external`). (Until the fix of Dec 2026, nothing was reported.) Undo.

- [x] **C3.7 A `dut.reset` the DUT does not have.** Change `dut.reset: rst_n`
  to `reset: rst` (line 15), keeping `external: true`.
  - Problems — an error on `rst`: "dut.reset names "rst", which is not a port
    of the DUT — the bench cannot connect it (tb_top would, and the bench would
    not elaborate). Clear dut.reset (quick fix) if the DUT has no reset port, or
    correct the name." Quick fix: "Declare no reset port (dut.reset: '')".
  - Badge: on the **Env** box only (the DUT has no `rst` pin to carry it): "dut.reset
    names "rst", which is not a port of the DUT — the bench cannot connect it
    (tb_top would, and the bench would not elaborate)", "Fix: Declare no reset
    port (dut.reset: '')".
  - Resets: a group `rst`, Driven by "The testbench top"; "An agent" disabled
    ("no agent declares "rst" — add it to an agent's ports first"); no note.
    Signals: `rst — active low, driven by the testbench top`.
  - (quick-uvm itself generates this file, exit 0 — the error is Architect's,
    and is the point of the check.) Delete the `external: true` lines too: the
    same error stays. Undo back to the listing and save.

### C4. A dragged boundary flag aligns by its anchor — the verification view (#99) — `examples-yapp/`

Same window, the listing bench. Verification view → double-click **Env** →
double-click **cmd**: the agent level, with the blocks sequencer / driver /
monitor and three flags — `sqr` on the west (an input: its wire leaves from its
**right** end, the tip), `if` (hexagon, an inout) between the driver and the
monitor with one wire at each tip, and `ap` on the east (its wire arrives at its
**left** end, the base).

- [x] **C4.1 By the anchor.** Drag `ap` slowly toward the west until its left
  end comes near the vertical through `sqr`'s right end. Expect: within a few
  screen pixels it **jumps** so that its left end (base) sits exactly on that
  vertical — not its centre, not its right end — and a **dashed blue** guide
  line is drawn through both points while the button is down. Moving it near
  `sqr`'s row also lines it up horizontally (a horizontal guide through the two
  wire points). The guide disappears on release. *(Harness check of the PR:
  `ap` dropped at raw x 61 landed with its base on `sqr`'s tip, x 56, not on
  the grid's 64.)*
- [x] **C4.2 A flipped flag aligns by its flipped anchor.** Select `ap`, press
  **H** (a local flip: the wire now arrives at its right end, behind the flag —
  the flag can still be dragged by its middle). Drag it again
  near the same column: now its **right** end snaps onto the guide. Press H
  again to unflip, then **⟲** ("Re-arrange all") to restore the layout.
- [x] **C4.3 Blocks are unchanged.** Drag the `driver` block near the
  `monitor` column: it still aligns by its **ports** (the points where its
  wires attach), the guide through them. ⟲ afterwards.

---

### C5. The side bar's actions know their view (#83) — `examples/`

Launch **"Run the extension (examples/: demo_top regression design)"** (with
no `*.quickuvm.yaml` in `examples/`). Every button below is pressed in the
**Actions** section of the side bar, never in the tree's context menu. Before
the fix, each of them answered "QuickUVM Architect: open the symbol view of an
instance first." (Create probe: "QuickUVM Architect: select a net in the
schematic view first."; Compose into parent: nothing at all). "Set as DUT" from
the side bar was already confirmed; C5.4 checks the *target*.

- [x] **C5.1 "New testbench…" on the view.** In *Design Hierarchy* click
  **`demo_top`**: its schematic (`u_soc`, `bus_i`). Nothing selected. Press
  **"New testbench…"**: the QuickPick is titled **"New testbench for
  demo_top"** (three entries, all "not for this module", as in step A1.2 of `docs/validation-r24-r25.md`).
  Escape.
- [x] **C5.2 … on the one selected block.** Click the **`u_soc`** block once:
  *Design Hierarchy* highlights `u_soc` and Properties shows a *Selection*
  section headed `u_soc`. **"New testbench…"** → **"New testbench for
  soc_top"**. Escape.
- [x] **C5.3 Fallbacks to the view.** Click the interface instance **`bus_i`**
  → "New testbench…" → "New testbench for demo_top". Ctrl+click `u_soc` too
  (two blocks) → again "New testbench for demo_top". Escape each time.
- [x] **C5.4 "Set as DUT" on the selected block.** Click only `u_soc`, press
  **"Set as DUT"**: the QuickPick "Set as DUT: soc_top" (not demo_top) with two
  checked items — "Clock: clk" ("heuristic — uncheck if this is not the clock")
  and "Reset: rst_n (active on 0)" ("driven by the testbench top (reset:
  {external: true}) — asserted for 5 clocks, then released"). Enter.
  `examples/soc_top.quickuvm.yaml` is created and **saved**:

  ```yaml
  # QuickUVM configuration — created by QuickUVM Architect, editable by hand too.
  # The extension keeps the comments and the fields it does not know.
  project:
    name: soc_top

  clock:
    period: 10
    unit: ns

  tests:
    - { name: soc_top_test }
  dut:
    name: soc_top
    clock: clk
    reset: rst_n
  reset:
    external: true
  ```

- [x] **C5.5 "Create probe".** Double-click `u_soc` → its schematic. Click the
  wire of net **`sum`** (from `u_add`'s `dout` to the `sum` flag): Properties
  shows the Net section. In Actions, press **"Create probe"** → an input box "Probe name"
  with the value `sum` and the prompt "XMR path, relative to the DUT instance:
  sum" (no width box: 8 bits are derived). Enter → the QuickPick "Probe:
  functional coverage" with "Observe only", "Also collect functional coverage",
  "Real-valued (SVA-only, no coverage)". **Escape**: nothing is written (a probe
  would block C5.8 — a composition cannot have one).
- [x] **C5.6 "Compose into parent bench" from `u_soc`.** Still in `u_soc`'s
  schematic, press **"Compose into parent bench"** → a warning:
  "QuickUVM Architect: the parent bench "demo_top" has only 1 composable
  block(s) — a subsystem needs at least 2 subenvs."
- [x] **C5.7 "Wire connections from design" before any subenv.** It is under
  **Currently unavailable**: "compose the blocks first (Create subenv)".
- [x] **C5.8 "Create subenv".** Ctrl+click **`u_add`** and **`u_inv`** → the
  button reads **"Create subenv (2)"**; press it → the QuickPick "Create
  subenvs in soc_top", both checked: `u_add` "adder → adder.quickuvm.yaml" and
  `u_inv` "inverter → inverter.quickuvm.yaml", each with the detail "new config
  (combinational DUT)". Enter → a modal "Create 2 subenv(s) in
  soc_top.quickuvm.yaml, with 2 new block config(s)?" whose detail ends
  "Changes: adder.quickuvm.yaml (new, +16), inverter.quickuvm.yaml (new, +16),
  soc_top.quickuvm.yaml (+8 -3)", buttons **Create** / **Preview changes**.
  **Create** → the message "QuickUVM Architect: 2 subenv(s) added (the top is
  now a combinational shell — a composition instantiates the blocks' DUTs, not
  its own; 2 new block config(s) — configure their agents next (recursive
  flow, docs/03))." `soc_top.quickuvm.yaml` now ends:

  ```yaml
  dut:
    name: soc_top
    clock: clk
    reset: ""
    combinational: true
  layout: packaged
  subenvs:
    - name: u_add
      config: adder.quickuvm.yaml
    - name: u_inv
      config: inverter.quickuvm.yaml
  ```

  (the `reset: {external: true}` block is gone), and `adder.quickuvm.yaml` /
  `inverter.quickuvm.yaml` exist with `dut: {name: …, clock: clk, reset: "",
  combinational: true}`. The active configuration is still `soc_top` (the
  verification view draws two `sub:` boxes). "Create probe" on a net is now
  under **Currently unavailable**, with "not on a composition (a bench with subenvs) —
  a probe's path is relative to one DUT, and a composition has one per block:
  put the probe in a separate configuration of the block, one that no bench composes".
- [x] **C5.9 "Wire connections from design" on the composition.** Back in
  `u_soc`'s schematic, press it → "QuickUVM Architect: no inter-block
  connections found among the composed blocks." (`u_add` and `u_inv` share only
  `din`, which comes from the boundary.)
- [x] **C5.10 "Compose into parent bench" from a leaf.** Double-click `u_add`
  → its inside view ("ports only"). Press **"Compose into parent bench"** → the
  QuickPick "Create subenvs in soc_top" lists only the three generate members
  `g_ch_0_u_ch`, `g_ch_1_u_ch`, `g_ch_2_u_ch` ("chan → chan.quickuvm.yaml",
  detail "params: {W: 16} • new config (combinational DUT)") — `u_add` and
  `u_inv` are already subenvs. **Escape**: nothing is created.

### C6. A dragged boundary flag aligns by its anchor — a schematic (#99) — `examples/`

Same window. Open `u_soc`'s schematic (double-click `u_soc` in `demo_top`).
Input flags (`clk`, `rst_n`, `din`) are on the west — their wire leaves from
the **right** end (the tip); output flags (`sum`, `inv`, `ch_out`) on the east —
their wire arrives at the **left** end (the base). `din` is wider than `clk`.

- [x] **C6.1 Inputs by their tips.** Drag `clk` horizontally until its right
  end comes near the vertical through `din`'s right end. It snaps there — the
  two **tips** on one vertical, their left ends and centres not (the widths
  differ) — with a dashed blue guide through the tips while dragging. *(Harness
  check of the PR: `clk`, 40 wide, snapped onto `din`'s tip, 72 wide, at
  x = 120.)*
- [x] **C6.2 Outputs by their bases.** Drag `sum` near `ch_out`'s column: the
  **left** ends line up, guide through them.
- [x] **C6.3 Blocks by their pin tips.** Drag `u_inv` a little off and back
  toward `u_add`'s column: it snaps so its pin ends line up with `u_add`'s
  (harness: dropped at x 261, it snapped back to 256), not by the block edges.
- [x] **C6.4 Restore.** ⟲ ("Re-arrange all") puts the automatic layout back.

### Cleaning up

```powershell
Remove-Item -Force -ErrorAction SilentlyContinue examples\*.quickuvm.yaml, examples-yapp\*.quickuvm.yaml
Remove-Item -Recurse -Force -ErrorAction SilentlyContinue examples\tb, examples-yapp\tb
```

The sidecars (`examples*/.vscode/quickuvm-architect.yaml`) are git-ignored;
delete them if you want the automatic layouts back.

### How the expectations were computed

Nothing here was observed in VS Code. The YAML texts were produced by the
extension's own pure mutations, bundled with esbuild into a scratch script:
`setDut` / `createAgent` folded as in `test:e2e` scenario 15 for the yapp
bench (the step-3 text plus its four `analysis:` lines is checked equal to the
tutorial's step-9 listing), `addScoreboardKeeping` / `addCoverageKeeping` with
`keepOnFirstAnalysis` fed by a **real `quick-uvm resolve`** (quick-uvm 1.6.0)
of that text, `addScoreboard` / `addCoverage` on each short form of
`analysis:`, `setResetDomainField` / `clearDutReset` for the reset repairs,
`dutGuess` + `setDut` + `createSubenvs` and `changesLabel` for C5.4 / C5.8, and
`proposeProbe`, `parentComposition`, `subenvMapping` + `deriveConnections` on
`examples/model.json` for C5. The findings come from `checkConfig` (with a
`svmodel` model of `examples-yapp/yapp_buffer.sv`), the badge texts from
`decosFromFindings`, the Signals labels from `buildSignalsTree`, the ghost
boxes from `buildTbScene` + `inferredComponents`. Every message is the English
`vscode.l10n.t(...)` string of `src/actions.ts`, `src/config.ts`,
`src/generate.ts`, `src/previewdiff.ts`, or the panel's text in
`src/webview/inspector-view.ts`, with the placeholders filled as the code fills
them (the "kept …" sentence was rebuilt from `reportKept`; C1.2's detail from
`refusalReason` applied to quick-uvm's real stderr). The
generator's verdicts quoted in C3 were obtained by running `quick-uvm generate`
on each shape in a temporary folder. The UI interactions themselves (where a
button sits, the order of QuickPicks) were read from the code, not run; C4 /
C6 restate the harness checks recorded in #99 and the rule in
`flagAnchorOffset` / `anchor()`.

---

## Part D — the generator's version and "Add VIP agent" (#91, #93, #96, #102, #104)

The minimum supported quick-uvm is **1.9.0** (D34). The host asks the
generator for its version at activation, when `quickuvm.quickUvm` /
`quickuvm.python` change and after every generate; a generator KNOWN to be
older gets a warning once per version, and "Generate testbench" (the
per-element generate too) refuses to run it after asking its version again; an
UNKNOWN version is judged as the minimum and not refused. "Add VIP agent"
refuses a VIP that disagrees with the bench's reset (four kinds) before the
agent is written, and every supported quick-uvm refuses the same shapes at `generate`
whichever way they were written. 

**Before you start (this part)**

- quick-uvm 1.9.0 is the one installed for your `python` (user site-packages),
  and `quickuvm.quickUvm` / `quickuvm.python` are at their defaults (if you set
  either in your user settings, the version lines below name THAT generator).
- This part creates its own `examples\soc_top.quickuvm.yaml` and `examples\tb\`.
  If any configuration or `tb\` is left in `examples\` — from an earlier
  session, or from part C (C5.8 also creates `adder.quickuvm.yaml` and
  `inverter.quickuvm.yaml`, which discovery would then take for the active
  configuration) — move them aside first:

  ```powershell
  New-Item -ItemType Directory -Force "$env:TEMP\quvm-aside" | Out-Null
  Move-Item examples\*.quickuvm.yaml, examples\tb "$env:TEMP\quvm-aside\" -ErrorAction SilentlyContinue
  ```
- All shell commands are PowerShell, run from the repository root.

### D1. The version at activation — `examples/`

Launch **"Run the extension (examples/: demo_top regression design)"** (a
fresh window: the probe runs when the extension activates).

- [x] **D1.1 The probe.** Open the Output panel, channel **QuickUVM
  Architect**. Among the first lines: `[resolve] quick-uvm 1.9.0`. No warning
  notification about the quick-uvm version. (Where the `quick-uvm` launcher is
  not on the PATH — as on this machine — the probe goes through the fallback
  `python -c "from quick_uvm.cli import main; main()" --version`, which prints
  `-c, version 1.9.0`; the launcher itself prints `quick-uvm, version 1.9.0`.
  Both read as 1.9.0.)

### D2. Three small VIPs

In a terminal at the repository root. The VIPs go under `examples\tb\vip\`:
inside the output folder, so the design sources skip them (the
`quickuvm.outputDir` exclusion) — and their configurations are named
`iovip_*.yaml`, not `*.quickuvm.yaml`, so the extension never takes one for
the bench's configuration. One agent `io` (`din` in, `sum` out, 8 bits — the
names of two `soc_top` ports), three resets: `rst_n` top-driven, none, and
`arst_n` top-driven.

```powershell
$tpl = @'
project:
  name: iovip
clock:
  period: 10
  unit: ns
dut:
  name: iovip
  clock: clk
__RESET__
agents:
  - name: io
    interface: io_if
    sequence_item: io_seq_item
    ports:
      inputs:
        - { name: din, width: 8 }
      outputs:
        - { name: sum, width: 8, randomize: false }
layout: packaged
kind: vip
'@
$resets = @{
  rst   = "  reset: rst_n`nreset:`n  external: true"
  norst = "  reset: ''"
  arst  = "  reset: arst_n`nreset:`n  external: true"
}
New-Item -ItemType Directory -Force examples\tb\vip | Out-Null
$env:PYTHONUTF8 = "1"
foreach ($k in "rst", "norst", "arst") {
  $cfg = "examples\tb\vip\iovip_$k.yaml"
  Set-Content -Path $cfg -Encoding utf8 -Value (($tpl -replace "`r`n", "`n").Replace("__RESET__", $resets[$k]))
  python -c "from quick_uvm.cli import main; main()" generate -c $cfg -o "examples\tb\vip\$k"
}
Select-String -Path examples\tb\vip\*\io_if.sv -Pattern '^interface'
```

- [x] **D2.1 They generate.** Each of the three runs ends with `12 created,
  0 updated, 0 unchanged.` and writes an `iovip.qvip` manifest. The last line
  prints the three interface headers:
  - `examples\tb\vip\arst\io_if.sv:14:interface io_if (input clk, input arst_n);`
  - `examples\tb\vip\norst\io_if.sv:14:interface io_if (input clk);`
  - `examples\tb\vip\rst\io_if.sv:14:interface io_if (input clk, input rst_n);`

  The manifests of `rst` and `arst` say `reset: rst_n` / `reset: arst_n`
  under `agents: io:`, each followed by `reset_active_low: true` (since
  quick-uvm 1.8.0); the one of `norst` has neither key. The design
  views do not change (nothing under `tb\` is a design source).

### D3. "Add VIP agent": the four refusals, and the accepted pairs

Continue in the same window.

- [x] **D3.1 The consumer.** *Design Hierarchy* → right-click **`u_soc`** →
  **Set as DUT**. The QuickPick "Set as DUT: soc_top" has two checked rows:
  `Clock: clk` ("heuristic — uncheck if this is not the clock") and `Reset:
  rst_n (active on 0)` ("driven by the testbench top (reset: {external:
  true}) — asserted for 5 clocks, then released"). Accept: a new
  `examples\soc_top.quickuvm.yaml`, saved, ending in

  ```yaml
  dut:
    name: soc_top
    clock: clk
    reset: rst_n
  reset:
    external: true
  ```

  Problems shows nothing for it.
- [x] **D3.2 `takes-none`.** Open the verification view (**Open Verification
  View**, or a click in *Verification Hierarchy*). In **Actions**
  press **Add VIP agent (by reference)…**. The open dialog is titled
  "Consume a VIP agent", its button is "Use VIP" and its filter "QuickUVM VIP
  manifest". Pick `examples\tb\vip\norst\iovip.qvip`. No agent QuickPick (the
  manifest ships one agent), and an error notification:

  > QuickUVM Architect: the VIP agent io takes no reset, and this bench's top
  > drives one into every interface — tb_top would connect it to a port io_if
  > does not have, and quick-uvm refuses the bench. Generate the VIP with a
  > top-driven reset (`dut.reset` and `reset: {external: true}` in its
  > configuration), or give this bench no reset.

  The YAML is unchanged (no `agents:`, no `layout:`).
- [x] **D3.3 `name-differs`.** The same button, pick
  `examples\tb\vip\arst\iovip.qvip`:

  > QuickUVM Architect: the VIP agent io takes the reset arst_n, and this
  > bench connects rst_n to it — tb_top would name a port io_if does not
  > have, and quick-uvm refuses the bench. Name this bench's reset arst_n, or
  > generate the VIP with `dut.reset: rst_n`.

  The YAML is unchanged.
- [x] **D3.4 Accepted: a top-driven reset and a VIP that takes it.** The same
  button, pick `examples\tb\vip\rst\iovip.qvip`. No message; the YAML gains
  (unsaved)

  ```yaml
  layout: packaged
  agents:
    - { name: io, from_vip: tb/vip/rst/iovip.qvip }
  ```

  The path is relative to the configuration. The Output channel says `[actions]
  addVipAgent io from tb/vip/rst/iovip.qvip`. The diagram draws the agent `io`,
  with **no ● badge** even while the file is unsaved (an agent consumed by
  reference has no file in this bench — #91's third commit).
- [x] **D3.5 The name comes first.** Press the button again and pick the same
  `rst` manifest: a warning "QuickUVM Architect: this bench already has an
  agent named io." — and nothing else.
- [x] **D3.6 It generates.** **Actions → Generate testbench**. A
  modal asks "QuickUVM Architect: 4 unmapped ports (din, sum, inv, ch_out).
  Generate anyway?" (an agent by reference claims no pin of the design) →
  **Generate**. The file is saved, the Output channel shows `16 created, 0
  updated, 0 unchanged.`, and the notification "QuickUVM Architect: testbench
  generated in …\examples\tb." appears. `examples\tb\tb_top.sv` has
  `io_if io_if_inst (.clk(clk), .rst_n(rst_n));`.
- [x] **D3.7 `composition` (from "Create subenv").** Since quick-uvm 1.8.0 a
  composition's top drives a VIP's reset at the level its manifest states, so
  only a VIP whose manifest does not say it (generated before 1.8.0) is
  refused. Make the `rst` VIP look older — take its `reset_active_low` line
  out:

  ```powershell
  $m = "examples\tb\vip\rst\iovip.qvip"
  (Get-Content $m) | Where-Object { $_ -notmatch 'reset_active_low' } | Set-Content -Encoding utf8 $m
  ```

  Open the schematic of `u_soc` (click it in *Design Hierarchy*), click the
  block **`u_add`**, and press **Create subenv (1)** in Actions. An error
  notification, before any block list or file:

  > QuickUVM Architect: the VIP agent io takes a reset (rst_n), and the VIP's
  > manifest does not say whether it is active low — it was generated before
  > quick-uvm 1.8.0. A composition's top drives that reset from one of its own,
  > at the level the VIP waits for, and quick-uvm refuses the bench. Generate
  > the VIP again.

  No `adder.quickuvm.yaml` appears; `soc_top.quickuvm.yaml` is unchanged.
  Generate the VIP again (`python -c "from quick_uvm.cli import main; main()"
  generate -c examples\tb\vip\iovip_rst.yaml -o examples\tb\vip\rst` —
  `0 created, 1 updated, 11 unchanged.`, the line is back, and the
  edited copy is left beside it as `iovip.qvip.bak.0`) and press **Create
  subenv (1)** again: no error; the block list "Create subenvs in soc_top"
  opens. Press Escape — nothing is written.

For D3.8, give the bench no reset and no agent — replace the file from the
terminal (it is saved, so the editor reloads it):

```powershell
Set-Content -Encoding utf8 examples\soc_top.quickuvm.yaml -Value @'
project:
  name: soc_top

clock:
  period: 10
  unit: ns

tests:
  - { name: soc_top_test }
dut:
  name: soc_top
  clock: clk
  reset: ""
'@
```

- [x] **D3.8 `needs-reset`.** Run the block above; Problems stays empty.
  Then **Add VIP agent (by reference)…** → `examples\tb\vip\rst\iovip.qvip`:

  > QuickUVM Architect: the VIP agent io takes a reset (rst_n), and this bench
  > has no top-driven reset to connect to it — the port would float and every
  > sequence on io would wait for it forever. Give this bench `reset:
  > {external: true}`, or generate the VIP without a reset.

  The YAML is unchanged.
- [x] **D3.9 Accepted: no reset and a VIP that takes none.** The same button
  → `examples\tb\vip\norst\iovip.qvip`: no message, the YAML gains `layout:
  packaged` and `- { name: io, from_vip: tb/vip/norst/iovip.qvip }`. **Generate
  testbench**: the modal now lists 5 unmapped ports (rst_n, din, sum, inv,
  ch_out) → **Generate** → exit 0, `0 created, 4 updated, 12 unchanged.`, and
  `tb_top.sv` has `io_if io_if_inst (clk);`.
- [x] **D3.10 No per-element generate on an agent by reference.** In
  *Verification Hierarchy* right-click the agent **`io`**: the menu offers
  neither "Regenerate This Item" nor "Open Generated Code" — the agent owns no
  file in this bench — and its row has no inline generate button. The other
  agents' rows keep theirs. (Until the fix of Dec 2026 the menu offered
  "Regenerate This Item", which failed with a message that blamed the
  generator's version.)

### D4. The generator refuses what "Add VIP agent" never sees

"Set as DUT", the reset gestures and a hand edit are not guarded (the manifest
is another file); since D30 the generator refuses the shape at `generate`.

- [x] **D4.1 "Set as DUT" on the consumer.** With the bench of D3.9 (no reset,
  the reset-less VIP), right-click **`u_soc`** → **Set as DUT** again and accept
  the same two rows. No refusal, no message: the YAML now has `reset: rst_n`
  under `dut` (plain — the quotes of the `""` it replaced went with it) and, after
  the agent, `reset:` / `external: true`. Problems stays empty.
- [x] **D4.2 The generator's refusal.** **Generate testbench** → the modal
  (4 unmapped ports: din, sum, inv, ch_out) → **Generate**. An error
  notification "QuickUVM Architect: quick-uvm failed (code 1) — details in
  the Problems panel and in the QuickUVM Architect output channel."; Problems
  shows, on the first line of `soc_top.quickuvm.yaml` (source
  `quickuvm/generate`):

  > Error: Invalid config: agent 'io' comes from a VIP whose interface takes
  > no reset, but this bench drives one ('rst_n') into every interface:
  > tb_top would connect it to a port 'io_if' does not have, and the bench
  > would not elaborate — nor would the VIP's driver and monitor wait for it.
  > A VIP and its consumer must agree: generate the VIP with a top-driven
  > reset (`dut.reset` and `reset: {external: true}` in its `kind: vip`
  > config), or give this bench no reset.

  Nothing under `examples\tb\` was written: `tb_top.sv` still has
  `io_if io_if_inst (clk);` and its modification time is D3.9's.

  For reference, quick-uvm 1.6.0's own texts for the two refusals D3 met
  first (seen only if such a file reaches "Generate testbench" by hand): for
  `needs-reset` "Error: Invalid config: agent 'io' comes from a VIP whose
  interface takes a reset ('rst_n'), but this bench has no top-driven reset to
  connect to it: …", for `name-differs` "Error: Invalid config: agent 'io'
  comes from a VIP whose interface takes the reset 'arst_n', but this bench
  connects 'rst_n' to it: …".

### D5. A generator older than the minimum

Point the extension at a quick-uvm 1.6.0 installed in a separate virtual
environment; your own installation is not touched. The setting to change is
**`quickuvm.quickUvm`**, not `quickuvm.python`: `quickuvm.python` is read only
when the `quickuvm.quickUvm` command cannot be started, and it is also the
interpreter of the design backend (pyslang), which the new environment does
not have — pointing it there would break the design model as well.

For D5.0, give the bench a declared scoreboard (it has files of its own,
which the per-element generate needs):

```powershell
Set-Content -Encoding utf8 examples\soc_top.quickuvm.yaml -Value @'
project:
  name: soc_top

clock:
  period: 10
  unit: ns

tests:
  - { name: soc_top_test }
dut:
  name: soc_top
  clock: clk
  reset: rst_n
reset:
  external: true
layout: packaged
agents:
  - { name: io, from_vip: tb/vip/rst/iovip.qvip }
analysis:
  scoreboards:
    - { name: sbd, source: io }
'@
```

- [x] **D5.0 A bench with an element of its own.** Run the block above, still
  on quick-uvm 1.9.0; Problems stays empty. **Generate testbench** → the
  modal (4 unmapped ports) → **Generate** → exit 0, `0 created, 5 updated, 11 unchanged.` *Verification
  Hierarchy* lists `sbd` under the environment.
- [x] **D5.1 Install 1.8.0 aside.** In a terminal (needs git and the network):

  ```powershell
  $venv = "$env:TEMP\quvm-1.8.0"
  python -m venv $venv
  & "$venv\Scripts\python.exe" -m pip install "git+https://github.com/arcadie-cracan/QuickUVM@v1.8.0"
  & "$venv\Scripts\quick-uvm.exe" --version
  ("$venv\Scripts\quick-uvm.exe" -replace '\\', '/')
  ```

  `--version` prints `quick-uvm, version 1.8.0`; the last line is the path to
  paste below.
- [x] **D5.2 The warning.** Open the file `soc_top.quickuvm.yaml` from the
  Explorer too (the per-file diagram editor) and leave it open. **Preferences:
  Open Workspace Settings (JSON)** and add the line in one paste (typing it in
  the Settings UI would probe every half-typed path) — the file already holds
  `"quickuvm.top": "demo_top"`, so put a comma after that entry — then save:

  ```json
  "quickuvm.quickUvm": "<the path printed by D5.1>"
  ```

  The Output channel adds `[resolve] quick-uvm 1.8.0` and then `[resolve]
  quick-uvm 1.8.0 is older than 1.9.0, the oldest the extension supports`,
  and a warning notification says:

  > QuickUVM Architect: quick-uvm 1.8.0 is installed, and the extension needs
  > 1.9.0 or newer. The diagram and the configuration still work; generating
  > a testbench is refused until quick-uvm is upgraded.

  The panel and the per-file editor redraw without an error. Nothing visible
  changes on them: the version reaches each webview (`config/full.generator`),
  but no rule depends on it above the minimum today — this is a smoke check,
  the re-post itself cannot be seen.
- [x] **D5.3 The rest still works.** Problems still shows nothing for
  `soc_top.quickuvm.yaml`, the verification view still draws `io` and `sbd`,
  and **Add VIP agent (by reference)…** with the `norst` manifest still answers
  D3.5's "already has an agent named io".
- [x] **D5.4 "Generate testbench" is refused.** Note the modification time of
  `examples\tb\tb_top.sv` (`(Get-Item examples\tb\tb_top.sv).LastWriteTime`),
  then **Generate testbench**. No unmapped-ports modal (the refusal comes
  first); an error notification:

  > QuickUVM Architect: quick-uvm 1.8.0 is installed, and the extension needs
  > 1.9.0 or newer — upgrade quick-uvm, then generate again.

  The modification time is unchanged, no `[generate]` line is logged, the
  diagram's generate status does not turn to "failed" (nothing ran), and the
  warning of D5.2 does not come again.
- [x] **D5.5 The per-element generate is refused too.** *Verification
  Hierarchy* → right-click **`sbd`** → **Regenerate This Item**: the same
  error notification as D5.4; nothing written.
- [x] **D5.6 Once per version.** Remove the `quickuvm.quickUvm` line and save:
  the Output channel adds `[resolve] quick-uvm 1.9.0`, no notification. Put the
  line back and save: only `[resolve] quick-uvm 1.8.0` — no "is older" line and
  no warning notification this time (1.8.0 was already said). **Generate
  testbench** is still refused with D5.4's error.
- [x] **D5.7 Upgraded in a terminal: asked again, not refused.** Without
  touching the setting:

  ```powershell
  & "$env:TEMP\quvm-1.8.0\Scripts\python.exe" -m pip install "git+https://github.com/arcadie-cracan/QuickUVM@v1.9.0"
  ```

  then **Generate testbench**. The re-probe logs `[resolve] quick-uvm 1.9.0`,
  there is no refusal, the unmapped-ports modal comes (4 ports) →
  **Generate** → exit 0, `0 created, 0 updated, 16 unchanged.`

### D6. An unknown version

- [x] **D6.1 A generator that does not say its version.** Set
  `"quickuvm.quickUvm": "python"` in the same workspace settings file (a comma
  after the entry before it) — a command that starts, and answers
  `--version` with a Python version. The Output channel adds:

  > [resolve] quick-uvm --version: no version in its answer: Python 3.12.11 —
  > the version is unknown, and the rules are those of quick-uvm 1.9.0, the
  > oldest the extension supports

  (the number is that of the `python` on your PATH). No notification: an
  unknown version is judged as the minimum, and the Python version is not
  taken for quick-uvm's.
- [x] **D6.2 Not refused.** **Generate testbench**: no refusal; the
  unmapped-ports modal → **Generate**; the command runs, and fails on its own:
  the Output channel logs `[generate] python generate -c …\examples\soc_top.quickuvm.yaml -o tb`
  and Python's "`…\python.exe: can't open file 'C:\\Projects\\QuickUVM
  Architect\\examples\\generate': [Errno 2] No such file or directory`"; the
  notification is "QuickUVM Architect: quick-uvm failed (code 2) — details in
  the Problems panel and in the QuickUVM Architect output channel.", and
  Problems carries Python's line. After the run the probe logs the "version is
  unknown" line of D6.1 again.
- [x] **D6.3 Back to the installed one.** Remove the `quickuvm.quickUvm` line
  and save: `[resolve] quick-uvm 1.9.0`, no notification.

### Cleaning up (part D)

```powershell
git checkout -- examples/.vscode/settings.json     # if a quickuvm.quickUvm line is left
Remove-Item -Recurse -Force examples\tb, examples\soc_top.quickuvm.yaml
Remove-Item -Recurse -Force "$env:TEMP\quvm-1.8.0"
Move-Item "$env:TEMP\quvm-aside\*" examples\ -ErrorAction SilentlyContinue   # what "Before you start" moved aside
```

**How the expectations were computed.** The messages are the English strings
of `vscode.l10n.t(...)` in `src/extension.ts` (the warning),
`src/generate.ts` (the refusal, the unmapped-ports modal, the failure),
`src/resolve-service.ts` (the log lines) and `src/actions.ts`
(`vipResetMismatch`, `addVipAgent`), with their placeholders filled. The
consumer's texts and the four verdicts were obtained by running the extension's
own mutations and rules (`setDut`, `clearDutReset`, `addVipAgent`,
`vipAgentReset`, `vipAgentConfig`, `vipResetConflict`) from `src/yamlops.ts`,
bundled with esbuild, on the manifests and interfaces of three VIPs generated
by quick-uvm 1.6.0 from exactly the D2 configurations (the D2 PowerShell block
itself was run in a scratch copy); `checkConfig` (`src/configcheck.ts`) on
`examples/model.json` reported nothing for any consumer shape. Every generate
of D3–D5 was run with quick-uvm 1.6.0 (D5 then installed 1.5.0 aside and
upgraded it to 1.6.0; with D32 the steps named 1.6.0 and 1.7.0, and with D33
1.7.0 and 1.8.0 and with D34 1.8.0 and 1.9.0, not re-run — neither bench of part D has tests of different
counts or a composition with boundary agents; D3.7's new message and the
manifest line were obtained on 1.8.0 by the e2e scenario 21 and a scratch run
of the D2 block) in a scratch folder laid out as
`examples\` (VIPs under `tb\vip\`), in the order of the steps, which gave the
exit codes, the counts, the `tb_top.sv` lines, the generator's refusal texts
and that a refused generation leaves `tb\` untouched; D5.7's count was run
with 1.6.0 installed into a venv over 1.5.0 by the same `pip` command. The
versions were read from a scratch venv (`quick-uvm, version 1.5.0`, then
`1.6.0` after the upgrade) and from the user install through the fallback
(`-c, version 1.6.0`); `python generate …` was run for D6.2's text. The
unmapped-port lists follow `overlayOf` (`src/overlay.ts`) on the regression
model's `soc_top` ports. D3.10, D5.2's per-file editor and every state
transition of the probe were read in the code (`ResolveService.probeGenerator`
/ `noteGenerator`, `warnOldGenerator`, `Generator.refuseOldGenerator`, the
tree's `contextValue`, `scopedFilesFor`, `classify`), not run — nothing here
was observed in VS Code.
