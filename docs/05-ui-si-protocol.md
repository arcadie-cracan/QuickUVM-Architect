# 05 — Views, UI flows and the extension↔webview protocol

## The views

The extension has three views: two of the RTL design (the symbol and the
schematic, described below) and one of the verification configuration (the
verification view, phase 3b — see the end of the section).

## The two views of the design

Terminology (decision D18): the views carry the names established in EDA, in
English — **Symbol view** („vederea-simbol", historically „vederea de
context", the context view) and **Schematic view** („vederea-schemă",
historically „vederea de interior", the interior view), as in
Verdi/Vivado/DVT. The terminology is adopted in full: UI, protocol
(`ViewMode: symbol | schematic`), commands
(`quickuvm.openSymbolView`/`openSchematicView`), code
(`src/webview/schematic.ts`) and documentation.

**The symbol view (Symbol view)** — a module as a rectangle with the pins on
its sides (inputs left, outputs right, clock/reset grouped bottom-left). It is
the view in which the QuickUVM configuration is done, because the QuickUVM unit
of work is exactly this: a DUT and its ports. Visual encoding: the width on the pin
(`din[15:0]`, a slashed line for a bus), the interfaces as thick pins
(colour + hatching — never colour alone, for accessibility), the unpacked
arrays with the multiplicity shown separately from the element width.

**The schematic view (Schematic view)** — the instances of a module and the
interconnect; a breadcrumb for going up. The instances show the effective parameters (`chan #(W=16)`);
the generated instances with the same module+parameters are folded by default
(`ch[0..2]`), expandable on request.

**The descent gesture (uniform, by target, not by view):** a double-click on
a block = "go into it" — the schematic if the instance has one, and at the
leaves the module's source itself (the descent continues naturally into the
implementation); in the symbol view, the symbol is the block of the current
instance, so a double-click switches to its schematic. `Ctrl`+double-click =
the module's source, anywhere. A double-click on a pin = the port's
declaration; on a fold = expansion.

Level-of-detail: above a threshold of visible pins, the groups with a common
prefix (`axi_*`) become foldable automatically.

**The verification view** (phase 3b, decision D16) — the diagram of the TB
environment derived from the QuickUVM YAML. Slice 1 (read-only) is specified
here; the editing (palette, connecting with the mouse, deletion with
confirmation) adds its messages here as well, at implementation time.

- **The view's key**: `tb:<config path relative to the workspace>` (e.g.
  `tb:demo_top.quickuvm.yaml`); the display mode: `ViewMode: "tb"`.
  The positions/flips live in the sidecar under this key, with all the
  existing mechanics (drag, the D21 total snapshot, ⟲, interactive ELK);
  graceful invalidation does NOT touch the `tb:` views (their keys come from
  the YAML, not from the RTL model — their validation is added together with
  the editing).
- **A model on levels** (D24, revised Jul 2026): the scene is **flat per
  level** (`src/webview/tbscene.ts` → `TbScene` with `focus` + `breadcrumb`;
  layout+drawing in `src/webview/tbschematic.ts`, isolated from the RTL view).
  Every block is a **UML box** (name + the stereotype `«active agent»` +
  text compartments with the internal structure), interconnected, with
  **boundary flags** for the connections that cross the level (like `<port>`
  in RTL). A block with structure (`drill`) opens on a **double-click**,
  descending one level. The levels (`focus`): `""` testbench (DUT + Env), `env`
  (agents, scoreboards, coverage, vsqr, subenvs, probes; boundaries = the DUT
  interface), `agent:<name>` (sequencer/driver/monitor with their
  interconnections; boundaries = if/ap/sqr). The active agent shows
  sequencer+driver+monitor in the "components" compartment and, on a drill,
  their real blocks connected (sqr→sequencer→driver→if; if→monitor→ap); the
  passive one only the monitor. A subenv = a UML box with config/params (the
  drill into another config is deferred).
- **Flat layout**: ELK layered (like the schematic view), FIXED_POS ports on
  the grid, FIRST/LAST_SEPARATE flags, the shared A* router with the nodes as
  obstacles; the positions rounded to the grid of 8. **Drag + positions** like
  the RTL schematic view, keyed **per level** (`tb:<config>|<focus>` — the node
  ids repeat between agent levels), with interactive ELK seeds, D21 total
  (the flags included) and the ⟲ button; a clickable breadcrumb for going up,
  the "Design" button in the header returns to the design views (RTL).
- **Navigation** (D24): webview → host `tb/focus {focus, select?}` (a local
  drill/breadcrumb — the host keeps the current level and highlights in the
  verification tree); host → webview `tb/navigate {focus, select?}` (a reveal
  from the tree: it opens the level + selects). The diagram↔tree
  synchronization is done on the identity `<focus>|<block>` (the tree and the
  scene share the levels and the ids).
- **The tests** (D37, Dec 2026; for teaching UVM): Verification Hierarchy has a
  **Tests** group between the DUT and the Env, a row per test with what it starts
  (`recipe_vseq on vsqr`). At the testbench level the diagram draws ONE test, a frame
  around the Env it builds, beside the DUT, with the block of the sequence it starts
  and a dashed arrow to the sequencer it starts it on. In the Env's list the agents
  that get stimulus are in bold, the others are grey, and the sequence's block names
  them ("no stimulus"). A test that starts nothing (every agent passive, or
  responders only) has a note in place of the sequence. The frame has a
  block's title (the name, `«uvm_test»` under it, centred: the test is a component,
  a user's frame has a tab). The interfaces' names are at the DUT's
  end of the wires, outside the frame: `tb_top` instantiates them, not the test. The
  arrow after the test's name lists the bench's tests; a click on a row of the tree shows that one. The one
  on screen is kept in the webview's state (`shownTests`, by configuration): the YAML
  has no current test, one runs per simulation (`+UVM_TESTNAME`). A test just added
  or renamed becomes the one shown (`nextShown`). Without `tests:` the frame is
  quick-uvm's default test, `test1`; with `kind: vip` or an empty list there is none.
  What a test starts is `testStart` (`src/teststart.ts`, pure, `test:teststart`), the
  generator's precedence, which `test:e2e` scenario 29 reads back from the generated
  classes. It says what the CONFIGURATION starts: code written by hand in a test's
  marked section is not read, and the register tests quick-uvm adds for a register
  model have no row. A VIP agent's role is in the VIP's manifest: the host reads it
  into `config/full.children` under `vip:<agent>`, and where it is not read (the
  file's own editor) the line says "if io sends". The frame is derived (`testFrame`),
  never stored: it holds the frames the user drew around the same blocks, and does
  not widen over the DUT for its texts (the note wraps, a long name is cut). Its title
  drags the Env and the sequence together. A selected test (`test:<name>`) is a
  component like the others: Properties has its rows only, Actions deletes it, its
  badges are its own file's (on a composition too, where the manifest has it under
  `aggregate`: `withTestOwners`), and a finding about it marks the frame. A click on
  the sequence selects its test; added to a selection of blocks (Ctrl, the lasso) it
  is a block like the others. A gesture on blocks (move, align, frame) takes a
  selected test as the blocks in it.
- **Protocol**: host→webview `config/full {configPath, config, resolved?,
  parseError?, children?, childAgents?, generator?, renames?}` — the parsed QuvmConfig subset (agents, analysis,
  virtual_sequences, probes, subenvs, connections), sent at `ready` and on
  every change of the YAML (like `overlay/config`), with the same fields to the panel
  and to the side bar (`configFull` in `src/extension.ts`); `view/show {viewId:
  "tb:…", mode: "tb"}`. `parseError` (docs/08 R8) is `{message, line}` when
  the YAML does not parse — `config` is then only what could be read; see
  "Invalid configuration and empty states" below.
- **`resolved` — the effective topology** (Aug 2026): the output of `quick-uvm
  resolve` (>= 1.1.0), from which the view draws the **inferred** components
  (the ghosts — see docs/07). It travels on the SAME message as `config`, never
  on one of its own: a re-render landing between two messages would pair one
  bench's ghosts with another's configuration. Since it comes from a
  subprocess it is never awaited on the render path — the message carries
  whatever is cached (at most one edit behind), and a completed `resolve`
  re-posts `config/full` to every surface showing that config (panel, sidebar,
  and the per-file editor, which subscribes to `ResolveService.onDidChange`
  for its own uri). Absent (or `null`) on an older quick-uvm or for a
  configuration that does not resolve: then no ghost is drawn, never a broken
  diagram.
- **The header of Properties** (Dec 2026): the panel starts with WHOSE properties
  it shows — its name with what it is as a label beside it, what tells it apart and where it is ("Agent
  jb, active agent, jelly_bean_taster (tb) › Env"; "Testbench jelly_bean_taster"
  with the configuration's path when nothing is selected, except INSIDE the Env or an
  agent, where the panel is about it: the Env's lists its components, and the bench's
  own rows — tests, clocks, resets — are at the testbench level; a module, an instance,
  a net, the pins by name) — and the header stays in view while the rest scrolls,
  because the trees that show the selection may be folded. `subjectOf` in the pure
  `src/webview/actionlist.ts` (`test:actionlist`) is the one rule: the line above
  the actions comes from it too. The rows about the bench (configuration file, DUT,
  agents, port coverage) appear with a module, its pins or the bench, no longer
  above every component's own.
- **The Actions section of the side bar** (Dec 2026, decision D35): what can be
  DONE is a section of its own, between Signals and Properties; Properties says
  what the selection IS and edits it. `actionList` (`src/webview/actionlist.ts`,
  pure, `test:actionlist`) computes the rows from the state both sections mirror:
  the ones that can be pressed now (those about the selection first, one of them
  as the main button when there is an obvious next step), the ones that cannot,
  folded under "Currently unavailable (N)", each with what it is waiting for, and
  "Generate testbench", always at the bottom edge. It is of the ACTIVE
  configuration (a file's own editor says so when its document is another one),
  and first saves it and every block it composes, nested ones included:
  quick-uvm reads the disk (`test:host`). The action palette lists the
  same rows. A row sends the `action/request` its button always sent. With ONE
  object selected the list has its gestures too, two on a row — "Open",
  "Collapse", the flips, "Open schematic / symbol", "Go to source", "Show as
  label" — and its removal ("Delete agent…"): a gesture (`Move`) never writes the
  YAML and is the panel's to do (`tb/focus`, `nav/drill`, `relay/*`). They stayed
  in Properties at first, above the properties themselves (the user asked why).
  Only what belongs to one row or one entry of the configuration ("Add
  sequence…", "Delete sequence x", ⟲) stays there, next to what it changes. Both sections
  are one bundle (`dist/properties.js`; the page's element, `#actions` or
  `#inspector`, says which is drawn) and get the same messages; the snapshot sent
  at `ready` includes the selection, because a section can be opened after the
  pins were selected. No protocol change.
- **"Open the configuration"** (Dec 2026): on an agent, on the Env and on a test,
  in the Actions section, the palette and the context menu (`configurationRow`,
  one rule). A setting that a test changes and a driver reads goes through three
  generated files, and their names were for the user to know. The action
  `openConfiguration {id, label}` opens `<agent>_cfg.svh` or `<bench>_env_cfg.svh`
  at the marked section where a field is declared (`config_var_additional`), a
  test's file at the section where the values are changed (`config_additional`,
  after the configuration is created and before the environment is built), beside
  the diagram and with the caret there; an empty section gets a line in the
  status bar that says what belongs in it. The file is found in the manifest
  (`configurationFile`, `test:genstate`; scenario 29 of `test:e2e` holds the
  names and the sections); not generated yet, the host asks before it generates.
  Not offered for a VIP's agent (the class is in the VIP's folder) nor for the
  Env of a VIP (it has none). It writes nothing: the fields are SystemVerilog, not
  YAML.
- **The questions of a gesture** go through `askInput` / `askPick` (`src/ask.ts`, Jan
  2027), never through `showInputBox` / `showQuickPick`: an answered box stays until the
  next one takes its place. Closed with the answer, it gave the focus back to the webview,
  and the next question, opened in between, lost it and closed by itself.
- **The button on a test** is called "Write configuration code in this test" (Jan 2027; it
  was "Change the configuration in this test"): the values of declared fields are given
  in Properties. "Open" on a composed block in the Actions section sends
  `openSubenvConfig`, as a double click in the diagram does.
- **Editing — adding** (slice 2, Jul 2026): in QuickUVM the connections are
  NOT free edges — `source`/`monitor` are fields, so "add" creates the
  component already connected. The "Add …" rows of the Actions section (the selected agent preloads the source) sends `action/request` with
  `addScoreboard {source?}`, `addCoverage {agent?}`, `addVirtualSequence`;
  the host completes it through QuickPicks (source/monitor/match, agent, mode +
  agents) and applies the yamlops mutation (`addScoreboard`/`addCoverage`/
  `addVirtualSequence`) as a `WorkspaceEdit`; the re-sent `config/full`
  re-renders the diagram.
- **The sequence library** (decision D28, Nov 2026): with an agent selected,
  the Properties panel has a **Sequences (N)** section — the agent's
  `sequences:` entries (QuickUVM S2), each with its Kind (random /
  incrementing / directed / reset / error / nested), its item count, the
  Field an incrementing sequence steps or the Steps a nested one starts (a list:
  one row per step, in order, repeats allowed). One action, `editSequence {op, agent, name?,
  field?, value?}` with `op` = `add` (the host asks the name, the kind, what
  the kind needs and the count), `remove` (confirmed, the cascade spelled out:
  nested siblings and virtual sequences that lose a step or go, tests that
  return to the default sequence) or `set`. The test's row **Sequence**
  (`editTest` with the fields `sequence` = `<agent>.<sequence>` or "" and
  `sequence.count`) selects one library sequence instead of the default; it
  and **Vseq** are exclusive, each clears the other. "Virtual sequence" asks,
  for an agent that has a library, which sequence it runs. The rules are
  QuickUVM's validators, kept in the pure `src/sequences.ts` (shared by the
  panel and the mutations) and `sequenceNameBlocker` (yamlops): what is
  edited is the LIBRARY, never a body — a directed / reset / error sequence
  is a skeleton whose body is written in the generated file, and the row says
  so. The agent's box lists its library in a "sequences" compartment, and at
  the agent's own level the sequencer lists what can run on it (only when the
  agent declares a library: a box without one is drawn as before). What a
  gesture ELSEWHERE leaves unusable — a test's selector or a virtual-sequence
  step on an agent made passive, a responder or replicated; a stepped field
  given an enum or a constraint — is the finding `sequence-unusable`
  (`sequenceIssues` in `src/sequences.ts`): an error in Problems and on the
  agent's box, with "Run the default sequence" as a test's repair. It is
  reported, never cascaded.
- **A test's Items row takes a count only where the test sends one** (Nov 2026,
  rewritten Dec 2026 — D32, D34). Each test's `num_items` is what the default
  sequences send in that test (QuickUVM#132: the test sets it in the config
  DB, `<agent>_seq` reads it). A test that starts no default sequence — it has
  a `sequence:`, or its `vseq:` is made of library sequences only, nested ones
  included — has no use for the key, and quick-uvm refuses it there since 1.9.0
  (the default, 100, written out is let through). `itemsUnread` in
  `src/sequences.ts` (pure) is the rule: the row is closed on such a test, with
  the note "not used — this test runs a library sequence (the Sequence row),
  not the default one" (or the Vseq row's), or, on a file that has the key,
  "quick-uvm refuses a count here — … Clear it", and there the field stays open
  to be cleared. Selecting a library sequence or such a virtual sequence drops
  the count in the same edit; `setTestField` refuses to write one; one written
  by hand is the finding `items-unread` (an error on Env and in Problems, with
  `Remove num_items from "<test>"`; a warning without a repair in a block another
  configuration composes, which is generated there, may well send that count, and
  is refused only as a bench of its own — there the gestures keep the count too).
  Not judged:
  a step on a VIP agent or on a name the file does not declare, and a bench with
  a replicated or multi-instance agent. On a responder-only bench, and since
  1.9.0 on one whose agents are all passive, every row says the count is how
  long that test waits, in clock periods. No such note where it cannot be known
  from the file: a `from_vip` agent, a composition, no agents, a YAML merge key
  on an agent or a test. `active` / `proactive` are read as the generator reads
  them (`yes`, `0`, `"f"` …).
- **What quick-uvm 1.9.0 refuses is said with the gesture** (Dec 2026, D34).
  *Latency*: `max_latency` needs a monitor on every scoreboard; the row and the
  multi-selection field exist only with one, removing the monitor removes the
  bound, and a bound written by hand is `latency-needs-monitor` (an error on the
  scoreboard's box, `Remove the latency bound of "<sb>"`). *Clock domains*: under a list
  `dut.clock` is one of the domains; the first domain of a new list takes the
  DUT's clock port's name, a rename carries `dut.clock` and every `clock:` that
  named the domain (agents, reset entries, probes), a removal is refused while
  one of the three uses it, or while no clock the bench drives would be left, and
  otherwise moves `dut.clock` to the first such domain; turning the reset into a
  list, or back, keeps the DUT port of a named single clock; a `dut.clock` outside the list is `dut-clock-unlisted` (on the pin and
  on Env, no repair: which side is wrong is the user's). A clock connected to a
  port the DUT does not have — `dut.clock`, or a domain's name under a list — is
  `clock-no-port` (on Env; the repair, `editClock` with `op: port`, only where one
  pin of the DUT is named like a clock). A single clock has no Name row: its
  "DUT port" row chooses among the DUT's free 1-bit pins, the same `op: port`. *Ports*: no agent port
  is named `clk` or `cb1`; an inout has no Enum, and its constraint is over
  `<port>_o` / `<port>_oe`, not the line; open drain is an inout's, a pullup not
  an input's; a constraint is on a random field (no output, no `randomize:
  false`); written by hand each is `port-refused` (an error on the pin and on
  the agent's box, with the key's removal as the repair, a name apart). *Replicas and virtual sequences* exclude each other
  (`replicasRefusal`, `vseqForbids`). *A VIP* takes no `top_name`, no
  `auto_virtual_sequences: false`, no `sim`, no `dut.unverified_ports`,
  no test, probe, scoreboard, virtual sequence, regression or register model
  (`vipDropped`: the mutations refuse to add one, the panel's buttons say why); written by hand they are the
  generator's refusal, not a finding, as is a polarity without a reset (the Resets
  section offers to remove that one). *A reset only passive agents declare* is
  `reset-undriven` with its own message (not in a composed block, where another
  block may drive the port). *Names* are identifiers and no reserved word of
  SystemVerilog, the whole list (`isSvName` in `src/heuristics.ts`). A name that the
  generated class it is used in has already (a test `run`, a scoreboard `env_cfg`, a
  port `create`) is refused in the box and by the mutation, and by hand it is
  `name-taken` (`nameProblems`, `src/membernames.ts`): on the agent, the scoreboard,
  the block, the port or the test that has it, or starts it; a virtual sequence, a class
  of the register model and a probe are on Env. `clock-late` (pins driven a full period late, on
  the agent and Env) and `coverage-dead` (coverpoints of a VIP's agent, a covered probe
  in a selftest) are errors too. The three are warnings where the installed quick-uvm
  is older than 1.13.0 or unknown; `name-taken` about a test is one also in a block that
  another bench composes, which does not generate the block's tests.
- **What quick-uvm refused at "Generate testbench"** is in Problems on the line that it
  names, until the saved files it was about change (`savedKey`); it is asked again only by
  the next generation. An alias whose anchor is gone is an error at the alias, and
  `config/full.parseError` has it too: the diagram shows what can be read, the alias read
  as an empty value (`readable`, `src/yamlops.ts`).
- **Declared configuration fields** (`knobs:`, Jan 2027; the fields, their addresses and
  values: docs/quickuvm-schema-reference.md §1.9.1). `knob-refused` (`knobProblems`,
  `src/knobs.ts`): on the agent whose field it is, on the
  Env for the top-level ones, on the test **and** on the Env for a value a test gives,
  on the block or the agent
  named `env` or `test` (an agent's instance named `test` too); no repair.
  Nothing is said about a file with a YAML merge key, and a composed block with one counts as not read; a gesture in such a
  file is judged all the same, on what quick-uvm gets (`foldMerges`, `src/yamlread.ts`).
  A value that a test or a run takes through the merge key is named like the others
  (`changed by`, the question before a removal), and stands on the test as a note, since it
  is changed in the file. Where the whole list comes that way, "+" is disabled with the
  reason (`mergedWhy`, asked by the host too, before its first question).
  `knobs-version`: the file has `knobs:` and quick-uvm is
  older than 1.14.0 (a warning where the version is unknown), on the Env, and then the only
  finding about the fields.
  **The editor** is a list "Configuration" in Properties (the property tree), where each
  kind of field belongs: on an agent, on the Env, and for the fields of the tests under
  Tests in the testbench's properties. "+" declares a field (the host asks for the name,
  the type, the width or the values, and the default), its rows are Name, Type, Width or
  Values, Default and Description, and under them stands which tests and runs give it
  another value (`changed by: slow_test = 3`; a test that gives the default is not one). On a test the list holds the values this
  test gives: "+" offers every address it does not give yet, those of composed blocks
  and VIPs included (each says where it is declared), and "×" goes back to the default.
  Two actions: `editKnob {op, container, name?, value?, label?, nth?, seen?}`, where `container` is an
  agent's name, `env` or `test` and `op` is `add` · `rename` · `type` (`width` / `int` /
  `enum`; the host asks for the width or the values, and for a default that fits) ·
  `width` · `addValues` · `renameValue` / `setValue` / `removeValue` (of an enumeration:
  `label`, and the new name or number in `value`) · `default` · `description` ("" takes
  it away) · `remove` (asks first, and names the values that go; `nth`, from 0: which of
  several fields of one name, and then the tests' values stay with the other); and
  `editTestKnob {op: add | set | clear, test, address?, value?, seen?}`. The host runs them in
  the order they came, each on the text the one before it left. An edit may be made on rows
  that do not show a new name yet: `config/full.renames` counts the renames of fields and of
  values, the rows say that number back as `seen`, and the host follows the renames made
  after it, and no other (without `seen`: those that were still waiting when the edit came).
  A name that the file has is never followed, nor an address that this test gives. One value of an
  enumeration is judged alone, so a list with two faults is repaired row by row. Values go as they were typed: a number of
  64 bits is no JavaScript number. A refused value is not written, the host says why, and
  the row shows the YAML's again. With a quick-uvm older than 1.14.0, or not known, "+" is
  disabled with that reason, and what the file has can still be taken away. What was not
  read (a nested block, a VIP without a manifest) is listed by name, and a value for it
  can be typed by address, unchecked.
- **Enumerations that share a value name** (Nov 2026; QuickUVM#130): a port's
  `enum:` becomes a `typedef enum` in its agent's item file, and an
  enumeration's names belong to the package — two of them cannot declare
  the same name. quick-uvm refuses the configuration (since 1.6.0; before,
  it exited 0 and the package did not compile). `enumClashes`
  (`src/quickuvm.ts`, pure) is the same rule, asked before an edit is
  written and shown on the diagram, each shape compiled when the generator
  still let it through: the whole bench is one package in the default flat layout
  (inputs and outputs of every agent), each agent is its own in `layout:
  packaged`; an inout's enum generates nothing. The port editor's Enum field
  refuses an edit that INTRODUCES a shared name (a clash the file already has
  can be repaired one port at a time); a clash written by hand, or made by
  a change of layout, is the finding `enum-clash`: an error in Problems on
  the later port's enum, on that pin and on both agents' boxes. No one-click
  repair — which side is renamed is the user's choice. One context the file
  does not show: a FLAT block config that another bench composes
  (`subenvs[].config`) is built through its parent with one package per
  agent, so two of its agents do not clash there — only in the block's own
  standalone bench. The host knows (`isComposedChild`): the finding is then a
  WARNING that says both, and the Enum field writes the edit; inside one
  agent nothing changes. Not read here, and refused by quick-uvm all the
  same: the enum members of a `struct:` port, and the covered enums of two
  probes. The field also writes a label that is a YAML 1.1
  boolean (`ON`, `OFF`, `YES`, `NO`) in quotes — bare, the generator's
  loader reads a boolean key and refuses the file.
- **The only scoreboard on an agent that is not the first** (Nov 2026;
  removed Dec 2026, D31): up to quick-uvm 1.5.0 a bench's sole single-stream
  scoreboard was typed with the FIRST agent's sequence item whatever its
  `source` said (QuickUVM#137: exit 0, `*E,TYCMPAT` at elaboration). The
  extension reported it (the finding `sb-source-not-first`) and offered to
  move the source agent to the front of `agents` (the action
  `makeAgentFirst`, with a question first where the move changed what a
  test runs). quick-uvm 1.6.0 types the scoreboard with its source agent's
  item — compiled and simulated, flat and packaged — so on the generators
  the extension supports the finding would be a false error and its repair
  a reordering for nothing: the finding, the action, the command
  `quickuvm.makeAgentFirst` and the rules behind them
  (`soleScoreboardOffFirst`, `agentFirstEffects`) are gone. `test:e2e`
  scenario 19 holds the fact that allows it (the predictor's type against
  the agent the environment connects; a VIP agent in front included).
- **Two agents that name one interface or one sequence item** (Nov 2026;
  QuickUVM#138): quick-uvm writes one file per name (`<interface>.sv`,
  `<sequence_item>.svh`), so the two would be one file — refused where the
  configuration is loaded (since 1.6.0; before, the second agent's file was
  written over the first's, exit 0, and the bench did not compile). The
  finding says it before a generate, with a repair. The
  way into it is an agent entry copied by hand, its name and ports
  changed, the two names below them forgotten; the gestures write
  `<agent>_if` / `<agent>_seq_item` and never share. The finding
  `agent-name-shared` (`sharedAgentNames` in `src/quickuvm.ts`): in
  Problems on the LATER agent's key, and on both agents' boxes; one
  finding per shared name. Names that differ by LETTER CASE only
  (`Bus_if`, `bus_if`) are one file where the file system ignores case,
  and quick-uvm refuses them on every platform (a configuration travels):
  the same finding with `caseOnly`, an error everywhere; so are two agents
  NAMED `Tx` and `tx` (`field: "name"`, no repair).
  Its repair is the action `giveAgentOwnNames {agent}`
  (`giveAgentOwnNames` in `src/yamlops.ts`; the badge's fix and the
  Problems quick-fix, command `quickuvm.giveAgentOwnNames`): that agent
  gets `createAgent`'s names for what it shares, and only for that — a
  hand-written name that is its own stays. The agent is the finding's
  `repair`: the later one, or the EARLIER where the later's conventional
  names are taken (an entry copied ABOVE the original); where neither can
  be renamed (`ownNamesBlocker`: the name is another agent's, the DUT's or
  a probe's for the interface; another agent's, a library sequence's, a
  test's or a virtual sequence's for the item) the finding carries
  `blocked` and offers no fix. A name shared THROUGH a YAML anchor is
  replaced by the agent's own scalar; where other entries use that anchor
  too the repair is refused (the result's data must be the input's, that
  agent's keys apart). The message after it says what the next generation
  over an existing output folder leaves to review. The same rule is a
  WALL in the gestures that write the conventional names: `createAgent`
  and a `renameAgent` that carries them refuse a name another agent
  already has, and an agent name that differs from another's by letter
  case only. Read per KIND: an item named like another agent's interface
  is two files and elaborates — not reported; nor are a composition's
  boundary agents whose one item is the same class (ports, constraints,
  style). Silent where the
  generator refuses the file anyway (agents of one name, replicas beside
  another agent, a name YAML 1.1 reads as a boolean). Not read here, and
  refused by quick-uvm at load all the same (since 1.6.0): a VIP agent's
  names (they are in its manifest), an item named like another agent's
  component class (`<agent>_driver`). Not read at all: a file with a merge
  key.
- **A constraint that ends with `;`** (Nov 2026; the finding removed Dec
  2026, D31): up to quick-uvm 1.5.0 the generator appended a semicolon to
  every constraint, so one written with its own became `;;` (QuickUVM#131:
  exit 0, a class that does not compile), and the extension reported it
  (the finding `constraint-semicolon`, the action `fixConstraints`).
  quick-uvm 1.6.0 adds the `;` only where the entry does not end the
  statement itself (with its own `;`, with the `}` of an `if` / `foreach`
  set) and puts it before a trailing `//` comment, so the finding, the action, the command `quickuvm.fixConstraintSemicolons` and
  `stripConstraintSemicolons` are gone. What stays is the form the gestures
  write: the port editor's Constraint field writes the rule WITHOUT its
  closing `;` (`constraintBody` in `src/quickuvm.ts`, shared with the field,
  which shows what is written), so a rule retyped with or without it is the
  same text and no edit. One `;` is KEPT: after a bare concatenation that is
  the whole body of an `if` / `else` / `->` (`en -> {b, c};`), which the
  generator reads as a set and does not end. A body a YAML 1.1 loader would read as a boolean
  (`on`) is written in quotes. `test:e2e` scenario 18 asserts that the two
  spellings generate one and the same item.
- **Editing — deletion and properties** (slice 2, Jul 2026):
  `deleteComponent {kind, name}` (kind ∈ scoreboard | coverage | vseq |
  agent | probe) — three paths to the same gesture: the Delete button in the
  inspector, the `Delete`/`Backspace` key on the selected component and the
  context menu (right-click); the host confirms **modally** (for an agent,
  `detail` summarizes the cascade) and applies `removeScoreboard`/`removeCoverage`/
  `removeVirtualSequence`/`removeAgent`/`removeProbe`.
  `editScoreboard {name, field, value}` edits inline (one `WorkspaceEdit`
  per field) through `setScoreboardField`.
  The scoreboard editor's **Predictor** row (`reference_model.language`:
  SystemVerilog, or C through the generated DPI bridge) offers C only on the
  one shape of bench where QuickUVM generates the bridge — the bench's only
  scoreboard, single-stream, unwindowed, not on a composition, no replicated /
  multi-instance / parameterized agent, every field of the scoreboard's SOURCE
  agent at most 64 bits wide (`cPredictorBlocker`, `src/quickuvm.ts`; the
  bridge carries the source agent's fields since quick-uvm 1.6.0 — before, the
  first agent's, QuickUVM#137); elsewhere the select
  is disabled and a note under it gives the reason. The host holds the same
  walls from the other side: an edit that would take a bench that ALREADY
  predicts in C off that shape is refused with the reason (an error message,
  nothing written) instead of written and refused at the next "Generate
  testbench" — a second scoreboard, a monitor or a window (`addScoreboard`,
  `setScoreboardField`), and the edits outside the scoreboard: a width over
  64 bits on the scoreboard's source agent (the port's Width field and the
  width quick-fix through `setAgentPortWidth`, a pin dropped on the agent
  through `addAgentPorts`, the agent itself created under a scoreboard that
  already names it through `createAgent`), the agent's
  **Replicas** field (`setAgentField`), and "Create subenv" / "Compose into
  parent bench" (`createSubenvs`). Only what the edit INTRODUCES is refused: on
  a file that already breaks a wall (hand-written) every edit goes through,
  the repair included. A user type or an enum on a field, a wide field on any
  other agent, a VIP agent and `kind: selftest` are not walls (quick-uvm
  generates them next to a C predictor) and are not refused.
  A refusal sends nothing back to the webview (no `config/full` follows an
  edit that wrote nothing), so the two number fields the host can refuse —
  a port's **Width** and the agent's **Replicas** — show the YAML's value
  again as soon as the edit is sent, and the re-render that follows a written
  edit shows the new one (`hostCheckedCount` in
  `src/webview/inspector-view.ts`; the rule of the sequence editor's Kind
  select). Text the browser cannot parse and a value below 1 are not sent.
- **Context menu in the RTL views** (from the quick-wins validation, Jul 2026):
  a right-click offers the target's actions — on a **child block** in the
  schematic: "Open schematic" (only if it has a schematic), "Go to source" (the
  module's definition), "Flip horizontal/vertical"; on a **fold**: "Expand
  group" + "Go to source" (the members share the same module — the folding
  criterion — so the definition is opened through the first member,
  `g_ch[0..2].u_ch` → `g_ch[0].u_ch`; + Flip), and on an expanded member
  "Re-fold group"; on a **pin or boundary flag**: "Go to source" (the port's
  declaration — the same owner resolution as on a double-click); on **the
  symbol view's block**: "Go to source". On the background and on targets
  without actions (the pins of folds) the native menu remains. A right-click on
  an element outside the selection selects it (the editors' convention, as in
  TB); closings: Escape, a pointerdown outside, zoom and **the webview losing
  the focus** (`blur` — a click in Design Hierarchy / the editor produces no
  pointerdown in the iframe, so `blur` is the only way to close the menu).
- **The temporary wire** (docs/08 R10/R11, Oct 2026): a press on a port's
  hotspot starts a dashed orthogonal wire that follows the pointer; the DROP
  decides, and every rule of what a drop means lives in the pure module
  `src/webview/wiring.ts` (`wireOriginOf` / `wireTargets` / `wireChoices` /
  `wireChoicesOnCanvas` / `rtlWireChoices`, `npm run test:wiring`). Hotspots: in
  the TB view a transparent disc (`.tb-porthit`, `data-port` / `data-node`) at
  the tip of every TLM port of a non-ghost box; in the RTL views the `.pin`
  groups (the symbol's pins, a child block's pins in the schematic — NOT the
  boundary flags: a drag on a flag moves it, docs/04; not clock/reset/ignored
  pins, nor pins an agent already claims — port-claimed is an error — and, in
  the schematic, not the label inside the block, which keeps dragging the
  block). Drop on EMPTY canvas → a filtered menu at the drop point (R10): from an
  agent's `<ap>` → "Scoreboard fed by X" / "Coverage on X" — the latter only
  while X has no collector — (`addScoreboard {source}` / `addCoverage {agent}`;
  the webview keeps a `pendingDrop` and the next `renderTb` of the same layout
  key places the first node of that kind that was NOT in the scene before
  (ghosts excluded: a declared scoreboard may take a ghost's id) at the drop
  point, over any stale seed under the same id, then pins the whole view
  through `layout/snapshot` — total seeds, D21); from a scoreboard's `source` / `monitor` → the legal agents
  (`editScoreboard`); from a DUT pin → "Agent from pin X" / "Agent from the N
  selected pins" (`createAgentFromPins {pins, viewId}`; the selection travels
  only when the origin is part of it) / "Agent from interface X"
  (`createAgentFromIface`). Drop on a LEGAL target (R11) → ONE outcome applies
  directly, several open the menu: `<ap>` on a scoreboard box or input →
  `editScoreboard {name, field: source|monitor, value: agent}`; a scoreboard
  input on an agent → the same retarget; a DUT pin on a pin an agent already
  claims (the overlay colors it — the symbol view) → `addPinsToAgent {agent,
  pins, viewId}`. Legality is computed ONCE at the press and shown before the
  drop (`.drop-ok` / `.drop-bad` on boxes and hotspots, the reason as a hint
  under the pointer and as the toast of an illegal drop): already an endpoint,
  source ≠ monitor, an unnamed or duplicate-named scoreboard (endpoints are set
  BY NAME — the first entry of that name), a cross-block scoreboard (edit `<subenv>.<agent>` in Properties), a ghost
  (nothing in the YAML), a coverage collector (one agent each). The nearest
  legal hotspot within 20 px snaps. Escape, the webview's `blur` and a press
  outside the canvas cancel. TB only: a plain click on a hotspot ARMS
  click-click mode (the wire follows the pointer until the next press — R11's
  keyboard/touch fallback); in RTL a click on a pin keeps selecting it. NOT
  wired by the gesture yet: `connections` between subenvs (they need a host
  action with the children's widths — "Wire connections from design" stays in
  the inspector).
- **Designer assistance** (docs/08 R12, Oct 2026): a strip between the header
  and the canvas (`#assist`) lists the host's proposals (`proposals/full`) with
  checkboxes, "Apply" and "Dismiss" — never automatic (Vivado's Designer
  Assistance, SmartDesign's Auto Connect). Apply sends `applyProposals` with the
  checked rows; in the verification view the rows are the inferred ghosts and the
  button reads "Write analysis" — the checked ones are kept, the unchecked ones
  will no longer be generated (the strip says so). Dismiss hides THAT set for the
  view until the proposals change (session state, keyed by the set's signature;
  an applied set is treated the same, so a render before the host's next set does
  not re-show it). What the apply created is flashed once on the next render
  (`.flash`: the newly claimed pins in the symbol, the new boxes in the TB view —
  the ids drawn before the apply are remembered, the difference lights up).
- **In-place rename** (docs/08 R14, Oct 2026): F2 on the selected component,
  a double-click on the box's TITLE (the `.tb-name` text takes pointer events
  for this; the body still drills) or "Rename… (F2)" in the context menu opens
  an `<input>` over the SVG title — StarUML's Quick Edit, Blueprints' F2. Enter
  applies; a bad name (not an SV identifier, a keyword, a name an agent /
  scoreboard / subenv / probe already uses) is flagged live and keeps the
  editor; Escape cancels; leaving the field with a change applies. One resolver
  (`renameTarget`, next to `deleteTarget`) decides what can be renamed:
  agents, named scoreboards, subenvs — a ghost, an unnamed scoreboard and the
  derived names (coverage `<agent>_cov`, the aggregates) cannot; nor can a VIP
  reference (`from_vip` — its name is the manifest's) or a duplicate subenv
  name. A scoreboard is addressed by ORDINAL (`id: sb:x#2` travels with the
  action), so a duplicate renames its own entry. The webview sends
  `renameComponent {kind, name, newName, id?}` and, on the render that shows
  the new id, MOVES what the sidecar keeps under the renamed ids (`agent:` + its
  `cov:` and `<if>.` flag, `sb:`, `sub:`: seat, flips, collapse, colour, frame
  membership, the routes of its wires, the interface wire at the testbench level
  too) and an agent's own level
  (`tb:<config>|agent:<name>`) to the new ids, through `layout/renamed` — the
  box keeps its seat, and nothing stays under the old id: the next block of that
  name was drawn exactly on top of the renamed one. The wire routes a DELETED block
  left under the new name are forgotten first: the host drops them once it knows that
  the rename can be written, and sends `layout/full` before the new configuration, to
  the other surfaces with `taken` (`LayoutStore.nameTaken`). Its inside, notes and
  frames stay: they may be this block's own, from before a change of name by hand
  (so may the routes, but a route is quick to draw again). When the YAML's undo gives the
  old ids back, the same message moves everything back. The selection moves too
  (deferred on purpose: a refused
  rename leaves no orphan entries). The host renames with the cascade
  (`renameAgent`: coverage bare or rich, scoreboard endpoints bare and
  `<agent>.<port>`, vseq steps, `tests[].sequence.agent`, `connections`
  endpoints of a boundary agent, `register_model.bus_agent`, the agent's own
  `<name>_if` / `<name>_seq_item` when conventional; `renameScoreboardAt`;
  `renameSubenv`: `connections` and cross-block endpoints) and reports the
  references updated.
- **Inline widgets on the boxes** (docs/08 R13, Oct 2026): the two or three
  facts a bench is tuned by sit ON the box, under its compartments, as pills
  (`TbNode.widgets`, built in `buildTbScene`; sized and drawn in
  `tbschematic.ts`): `active` / `passive` on an agent (a toggle), `match: …`
  (a cycle in_order ↔ out_of_order) and `latency: …` (a small number editor,
  empty = unbounded, at least 1 cycle — quick-uvm refuses 0) on a NAMED
  two-stream scoreboard — a single-stream entry has neither fact (the line
  under its name reads `single-stream`, not a matching order — Dec 2026; a
  `match` written on it by hand follows, `single-stream · in_order`), an unnamed or
  duplicate-named one (`sb:x#2`) cannot be edited by name, a ghost has nothing
  in the YAML, a VIP reference (`from_vip`) takes no keys. The `match` pill
  shows the `match_key` with the mode and its tooltip says the step to in_order
  drops it (the `setScoreboardField` cascade). A bad number (a stray `e`, a
  fraction, 0) is flagged, keeps the editor on Enter and cancels on blur. A
  click sends the SAME host action the Properties panel would
  (`editAgent {name, field: active, value}` / `editScoreboard {name, field,
  value}`), so the panel and the box stay in sync through the YAML. The
  accidental-edit rule of the research: a widget takes pointer events only
  while its box is SELECTED (the first click selects, the second acts), the
  second click of a double-click is ignored (`e.detail > 1`) and a double-click
  on a widget does not drill. No protocol change.
- **"What will this generate"** (docs/08 R15, Oct 2026): a 450 ms dwell on a
  TB box opens a card beside it (`.gencard`, a DOM overlay; `I` on the selected
  box PINS it until Escape / `I` / a render): the element's own YAML entry
  (`<pre>`), its generation state as the badges say it (● new / U not generated /
  M modified / ✓ generated), the files it owns in the generated bench with their
  LIVE on-disk flags (✓ / ○; an agent's internal shows the agent's file of that
  part, a coverage box its `<agent>_cov.svh`, a level box the aggregates), and
  two actions — "Open generated code beside"
  (`openGeneratedCode {id, label}`; disabled while the manifest or the files are
  unknown) and "Show YAML beside" (`openConfigBeside {id}`). A ghost's card says
  it is inferred and asks nothing. The data is requested on demand
  (`card/request` → `card/full`, one per dwell) and cached until the YAML or the
  generation state changes; the host answers from the config text and the
  CACHED manifest — the generator is never run for a card. (The manifest is asked
  for when the files on the disk have changed — the configuration's, a composed
  block's, a VIP manifest's — whether or not the document is being edited, and for
  every "Generate This Item": that saves the bench, asks which files the element
  has NOW, and generates the whole bench when files of other elements are not there
  either, or are to change together with a shared file — `quick-uvm status` is asked.) The card leaves with
  the pointer (onto the card itself it stays, for its buttons), on a press, on a
  wheel and on every render (it is anchored to a box that is redrawn).
- **Action palette** (docs/08 R17, Oct 2026): Ctrl+Space / Ctrl+/ (or the
  "Actions" header button) opens a palette — the find box's UI, `.findbox.palette`
  — of the actions that are LEGAL right now, recent ones first (GLSP's command
  palette, Figma's quick actions): the selected element's own actions (the
  context menu's items — `tbMenuItems` / `rtlMenuItemsFor`, the ONE list behind
  both surfaces —, the R1 "+" tools, the R13 widgets' steps, the R15 card), the
  Actions section's available rows (`actionList`), the
  Properties panel's ENABLED buttons (the panel is rendered into a detached
  element with every section open — `InspectorCtx.allOpen` — and its `button.btn`
  rows are collected under their heading, so the enabling rules stay in one
  place), the applicable assistance proposals (not the ghosts: those are
  all-or-nothing in the strip), and the view / config commands. Every row runs
  exactly what its surface would — the same host action, the same confirmations
  —; the palette adds no gesture of its own, and shows display names, never ids.
  Typing filters with the Ctrl+F ranking (`findMatches`); with no query the
  recent actions come first (`rankPalette` / `pushRecent` in `navfind.ts`,
  recency persisted in the webview state as `paletteRecent`). Enter runs,
  Escape closes, the arrows move. No protocol change.
- **The connections wire** (docs/08 R11, the composition half, Oct 2026): a
  `sub:` box draws its child's agent ports (from `config/full.children`) — the
  block's OUTPUTS (what its agents sample) on the east, its INPUTS (what its
  agents drive) on the west, each with a small filled square (`signal`, a
  glyph that is not TLM but gives the port a hotspot); the pins a `connections`
  entry already names keep their seat, a block whose config the host could not
  read shows only those. A press on an output starts a wire whose legal targets
  are the OTHER blocks' inputs — free (one driver per input), of the same width
  when both are known (`subPortWidth` reads the children) — lit before the drop
  with the reason on the rest; the reverse drag (from an input) targets the
  outputs, and an input already driven starts no legal wire ("remove that
  connection first"). A drop on a port writes ONE entry, on a box its legal
  ports (one applies directly, several as a menu), on the canvas every legal
  port of every other block:
  `addConnection {from, to}` (`from` = the output, `to` = the input, whichever
  end the drag started at). The host checks it again in the pure
  `singleConnection` (`src/compose.ts`, `test:compose`: a block OUTPUT to
  another block's INPUT, one driver, a width mismatch or an unreadable child =
  a warning, still wired — quick-uvm decides) and writes it through the same
  multi-file plan as "Wire connections from design" (`applyWirePlan`:
  `connections` on the top + the destination's agents set passive in their
  file, one WorkspaceEdit, previewed per R19 when more than one file changes).
  The rules live in `src/webview/wiring.ts` (`sub-port` origin, `test:wiring`).
  From the adversarial review: the glyph is PROVENANCE — a cross-block
  scoreboard's endpoint pin is an AGENT name drawn for its edge and gets no
  glyph (no hotspot, no origin, no target), and a readable child's unknown
  port is neither; a width the child cannot state (`width_param`,
  `packed_dims`, `struct`, `type`) is unknown, never 1 (no false block); a
  duplicate-named subenv shares the origin's name-keyed pins and is never a
  target; the `src`/`dst` spelling of the connection keys is mirrored into
  `from`/`to` by `parseQuvm`, so the "one driver per input" rule and the
  scene see them. The gesture lives in the diagram PANEL: the per-file editor
  has no children's configs (no agent ports on its `sub:` boxes) and answers
  an `addConnection` with a message, not a write.
- **Collapse, hide, preview** (docs/08 R18, Oct 2026): three view-state
  gestures, none of which touches the YAML. (1) A TB block **collapsed to its
  header** — `C` on the selection, "Collapse to header (C)" / "Expand (C)" in
  the context menu, the palette and the side bar's Actions: the box keeps its title,
  stereotype and ports (the wires still connect, re-routed by the A* router),
  the compartments and the inline widgets are not drawn, the title ends in `⋯`;
  `layoutTb` sizes it from `boxSize(n, measure, collapsed)` and marks
  `TbPlaced.collapsed`; persisted per level in the sidecar through
  `node/collapsed`, like a flip (`setCollapsed`, `test:sidecar`; the height in
  `test:tblayout`). (2) An RTL view's **nc / ignored pins hidden** — `Ctrl+H`
  (plain `H` is the flip since phase 3, so the row's "H" became `Ctrl+H`) or the
  palette's View row: in the schematic the child pins annotated `nc` go
  (`pruneNcPins` in `scene.ts`, pure, `test:scene` — an nc pin has no edge and no
  net, so nothing else refers to it), in the symbol the DUT ports whose overlay
  role is `ignored`; the boxes shrink in place (the seeds keep the positions),
  persisted per view through `view/pins`. (3) A **hover preview** of a composed
  child: `config/full.children` carries the children's parsed configs by subenv
  name (one parse with `childAgents`, in `ConfigService.loadChildAgents`; absent
  in the per-file editor), and a 450 ms dwell on a `sub:` box draws the child's
  bench at its env level (`buildTbScene` + `layoutTb`, laid out once per child
  and cached until the next `config/full`) scaled into a `<g>` above the box
  (below it when there is no room) — drawn with the TB drawer but stripped of
  `data-id` and of pointer events, so nothing in it is a hit target, a badge
  owner or a selection; it closes on leave, on a press, and on every render,
  and the async layout is applied only while the pointer is still on that box
  and the config has not changed since (`subHoverId`, `subPreviewGen`). The
  child is drawn without its `resolve` (the ghosts of an implicit child are
  not shown). The harness has `?compose=1` (two subenvs with their children).
  Three rules from the adversarial review: a toggle on an un-seeded view first
  pins it (`pinViewIfUnseeded` — the D21 total snapshot), or the next render
  would be a full ELK pass; a waived port an agent still claims (the
  `ignored-and-mapped` error) or any port with a finding is never hidden; the
  sidebar Properties view relays its button as `relay/collapse {nodeId}`, like
  `relay/flip`. The symbol and the schematic of one instance share the
  `hidePins` flag (one view key).
- **The property tree** (docs/09, D36, Dec 2026; it took the place of docs/08 R16's
  "Declared / Common / More options" headings): every property is a row — name,
  value, action —, and a list or an entry of a list is a row that opens to its own
  rows (`node` in `src/webview/inspector-view.ts`). **"+" on a list's row adds to
  it** (the host asks, in a pick list or a name box; several coverpoints or ports
  can be ticked at once), **"×" on an entry's row deletes it**, and every change is
  made in the row. A folded entry says what it is (`portSummary`,
  `sequenceSummary`). An action that cannot be done is disabled, and the entry says
  why. The keyboard: ↑ ↓ move, → ← open and close, Insert adds, Delete deletes.
  Lists are open at first, entries closed; an entry just added is opened. The ids
  of what was opened are kept in the view's state (`openSections`: `agent.ports`,
  `port:<agent>.<port>`, `seq:<agent>.<sequence>`, `knob:<address>`, `test:<name>`, `bench.tests`, …;
  `!<id>` = closed by hand).
  The single properties of a component keep R16's rule, PROVENANCE (`fieldGroups` +
  the `*_SPEC` defaults from the schema reference §1.5–1.6, `test:inspector`), in
  fixed places: the ones that always matter (dimmed while the generator's default
  applies), the rare ones the YAML declares, then read-only rows for the declared
  keys without an editor. The label is bold when the value differs from the
  default, and ⟲ removes the key (a key another key requires has no ⟲: the
  enabling key resets instead, and its ⟲ names the cascade). The rare ones the YAML
  does not declare are in **"+ add property…"**: the choice shows the row, with the
  caret in it; nothing is written until a value is given. Until then the row is
  tinted, says "not set yet: the generator's default applies" and has a "×" that takes
  it away.
  New edits: `editCoverage {op: pickCoverpoints | pickCross | askBin}`,
  `editSequence {op: addStep}`, `editAgentPort {field: enum.add | remove}` and
  `pickAgentPorts {agent}`. A port that anything names is not deleted: `portUsers`
  (`src/quickuvm.ts`) lists the coverpoints, constraints, sequences, scoreboards and
  agent keys, for the disabled "×" and for the mutation's refusal. Not surfaced: the
  "derived from the model" provenance — the TB webview has no model widths, and a
  width that disagrees with the design
  is already a validation finding with its quick fix. No protocol change.
  The panel is rebuilt on every `config/full`, and leaving a field IS the edit:
  `src/webview/panelfocus.ts` gives the focus back to the control the user moved
  to — found by heading, port and label, because rows move between the groups —,
  carries over what was typed there and not sent, keeps it at the same height,
  and holds a rebuild while the mouse button is down or a list is open.
- **Generated code next to the diagram** (docs/08 R20, Oct 2026): the
  selection in the TB view drives the generated code, and the generated code
  leads back to the view. Probed on quick-uvm 1.1.0: the generated files carry
  NO element anchor (only `// This File:` / `// Generated by: QuickUVM`), so
  element ↔ OWNED file is exact through the manifest (`owner` → files, docs/07
  Track A, inferred elements included), and element ↔ lines of an AGGREGATE
  file (env, tb_top, base_test, env_cfg, virtual sequencer, tb_pkg) is
  approximate: a word-bounded pattern on the element's name and on the stems of
  its owned files finds the derived identifiers (`cmd_agnt`, `cmd_if_inst`,
  `cmd_cov_h`, `pkt_sb`, `yapp_buffer_scoreboard`) — `tracePattern` /
  `traceLines` in the pure `src/trace.ts` (`test:trace`); an identifier that
  continues a name into ANOTHER element's name or stem, or into a whole-config
  stem, is refused (`cmd` does not light `cmd_rsp_agnt`, an agent `yapp` on
  DUT `yapp_buffer` does not light `yapp_buffer_env`). Host side
  (`src/trace-service.ts`): on `select/changed` with ONE TB element the lines
  light (whole-line, the range-highlight colour) in the VISIBLE generated
  editors that are aggregate files of the active bench — an owned file IS the
  element, nothing to point at — and the first is revealed (only on a
  selection: a tab opening or a manifest refresh re-lights without scrolling);
  with `quickuvm.codeFollowsSelection` the element's primary file (for
  `cov:<a>` and the agent internals, its first owned file) also opens in a
  PREVIEW tab beside the diagram, focus kept (the next selection replaces it —
  HDL Coder's Code view, with VS Code's preview tabs enabled); off by default,
  nothing opens a tab without the user's say-so. The reverse direction is a
  CodeLens in every generated file under the output dir: an owned file gets one
  at its top ("↖ agent cmd in the verification view" →
  `quickuvm.revealTbComponent`; the agent's `<a>_cov` file points at its
  coverage node), an aggregate file one per element at its first mention (the
  coverage collectors included; a cross-block scoreboard resolves to its
  `xsb:` node at the root); an element `quick-uvm resolve` reports as inferred
  — scoreboard, vseq, coverage — reads "inferred by quick-uvm, not in the YAML":
  the row's "untraceable" list, which the report also prints
  (`quickuvm.traceabilityReport`: a read-only virtual `quickuvm-trace:` markdown
  document, rendered through the markdown preview — declared elements with
  their files and on-disk flags, the inferred ones, the whole-config files).
  The per-file editor drives the trace only when its document IS the active
  config (the manifest is its), and re-posts `ui/config` on the settings
  change like the panel. Two benches sharing one `quickuvm.outputDir` share
  the lenses too: a generated file names no config, so it is read against the
  ACTIVE bench's manifest.
- **Diff preview before a gesture** (docs/08 R19, Oct 2026): a DESTRUCTIVE
  gesture (`deleteComponent` with its cascade, the covergroup downgrade,
  `removeTest`, `removeRegisterModel`, the regression block while tests set
  `seeds`) and a MULTI-FILE gesture (`wireConnections`: the top's `connections`
  plus the children's agents set passive; `createSubenv` when it creates block
  configs) can be previewed as a diff before they are applied. The mutation runs
  on the target's current text first (`TbEditTarget.readText`), so what the
  preview shows is byte-for-byte what the WorkspaceEdit would write; the host
  opens one `vscode.diff` tab per changed file between two virtual
  `quickuvm-preview:` snapshots served by `PreviewProvider` in
  `src/previewdiff.ts` — the live buffer's text (an unsaved buffer diffs
  against what the user sees) and the mutation's; a created file diffs against
  an empty "before" —, then asks with a QuickPick that stays open while the
  tabs are read (`ignoreFocusOut`; a modal would block them, and a
  notification toast auto-hides with its promise pending), closes the tabs
  whichever way the question is answered, and treats every tab closed by hand
  as a cancel. The apply is refused when the document changed meanwhile. The setting
  `quickuvm.previewEdits`: `ask` (default — the existing modal gains a "Preview
  changes" button; a multi-file gesture gets a modal with the per-file summary),
  `always` (the preview opens first), `never` (the modal as before; multi-file
  gestures apply directly). A single-file, non-destructive gesture is never
  previewed, and a multi-file gesture whose effect lands in ONE file stays
  immediate. The summary line (`top.quickuvm.yaml (+6 -0), chan.quickuvm.yaml
  (+1 -1)`) comes from the pure `src/preview.ts` (`test:preview`), counted
  line-wise the way the diff editor counts the hunk. No protocol change: the
  webview sends the same actions.
- **Level of detail on zoom** (docs/08 R6, Nov 2026): below
  `quickuvm.lodZoomThreshold` (default 0.5 — a zoom of 50 %; 0 switches it
  off) the schematic and the verification views draw the OVERVIEW: boxes,
  titles, wires, boundary flags, junctions and the status / generation badges
  (a problem is never hidden). Pin labels, net labels, connection notes, the
  bus decorations, the module subtitle, the compartment text, the stereotypes,
  the TB port labels and the inline widgets are not drawn, and each box's
  title is enlarged until it fills its box (capped at 3x) and centred in it —
  the compartments are gone, so the room is free. It is ONE attribute,
  `data-lod="low"` on the root `<svg>`, and CSS rules behind
  `#canvas[data-lod="low"]`: no re-layout and no re-render, so no box moves
  when the level changes. `lodFor` (`src/webview/navfind.ts`, pure,
  `test:navfind`) adds hysteresis — the view returns to full detail only above
  threshold x 1.15, so a wheel hovering at the threshold does not flicker —
  and `titleUpscale` fits a title to its box; the fit is measured once per
  render and per switch to the overview, never per pan/zoom frame, and applied
  by CSS through a `--lod-title` variable on the title. The threshold travels
  on `ui/config.lodThreshold` (the setting is capped at 2: the level is left
  only above threshold x 1.15 and the zoom stops at 5). The hysteresis is PER
  VIEW — a view entered fresh decides from the threshold alone, whatever level
  the previous view was at. Whatever is MEASURED from the DOM depends on the
  level (a hidden label is outside a box's bounds), so a level change re-places
  the status / generation badges and re-centres the chip signs. At the
  overview level the enlarged title takes no pointer events: it covers most of
  its box, and a double-click there must stay the DRILL, not the in-place
  rename (F2 still renames). The symbol view is exempt (it is nothing but
  its pin labels, and it always fits the window). A selected or cross-probed
  pin and a selected net label keep their text. The SVG export always carries
  full detail: the bounds are taken with the level lifted, and the export
  clone has no canvas id, so no `#canvas[data-lod]` rule reaches it.
- **Marquee modifiers and arrangement** (docs/08 R7, Nov 2026): the lasso's
  modifiers are read at the press — none replaces the selection, **Shift**
  adds, **Ctrl** toggles (unchanged: it is what Ctrl+click does to one
  element, and one modifier must not mean two things), **Ctrl+Shift**
  subtracts. The row's "Ctrl subtracts" did not become Alt: a webview forwards
  its key events to the workbench, where Alt pressed and released around a
  mouse-only gesture reads as "Alt alone" and focuses the menu bar on Windows
  and Linux (found at the review, in the VS Code sources — not run; Alt is
  ignored by the lasso). `quickuvm.lassoMode` gains
  a third value, `direction`: dragged left-to-right the rectangle is a window
  (only what it fully encloses), right-to-left a crossing (also what it
  touches) — the CAD convention; a crossing rectangle is drawn long-dashed, a
  subtracting one in the error colour. A multi-selection of blocks and flags
  can be ARRANGED: align on the left / right / top / bottom edge or on a
  centre line of the common bounding box (the line is pinned to the largest
  block sitting on the grid, so the operation is idempotent — a raw
  bounding-box centre moved when the snapped result was measured again),
  distribute with equal gaps (three or more; the two outermost stay; blocks
  that overlap, which have no even spacing, are left alone), and straighten
  the wires — each block wired
  to an already-placed one is moved vertically until the two pin centres are
  level, starting from the block the menu was opened on (from the palette: the
  leftmost of each wired group). Straighten never stacks blocks: a move that
  would land on another box, with one grid step of air, is refused and the
  block stays (two agents in one column feeding one scoreboard cannot both get
  a straight wire). The gestures are one row of icons at the top of the
  context menu opened on a member of the selection, and the "Arrange" group of
  the action palette (R17) — one list, `arrangeActions`. No new message: each
  gesture is one position-undo entry and ONE `layout/snapshot` with ALL the
  view's positions (D21), exactly like a drag end; a gesture with nothing to
  move posts nothing and says so in a toast. The geometry is pure
  (`src/webview/arrange.ts`, `test:arrange`).
- **Multi-selection editing** (docs/08 R9, Nov 2026): with two or more
  components selected in the verification view, the Properties panel shows
  the fields they have in common instead of the first component's editor —
  one group per kind with two or more EDITABLE components (a ghost, a VIP
  reference, an unnamed or duplicate-named scoreboard are left out, as the
  single editor leaves them without an edit). A field shows the shared value,
  or "mixed" when the components differ; the value compared is the EFFECTIVE
  one, so an undeclared key and a hand-written default agree. Choosing a value
  sets it on all of them: `editAgents` / `editScoreboards {names, field,
  value}` fold the single edit's mutation over the names into one text change
  — one WorkspaceEdit, one undo step. The bulk fields are deliberately few
  (`MULTI_FIELDS` in `src/inspector.ts`): agents `active` and
  `seq_item_style`, scoreboards `max_latency`. `mode: responder` needs a
  `request_valid` port of that agent and `match: out_of_order` a `match_key`
  of that scoreboard; set in bulk they would leave configurations the
  generator refuses and no validation finding reports. `multiGroups` is pure
  (`test:inspector`); the action palette offers "Set N agents passive /
  active" as one-shot rows. The Properties sidebar mirrors the PANEL's
  selection and the active configuration, so in a per-file editor the
  multi-selection edit is reached through those palette rows.
- **Secondary notation** (docs/08 R21, Nov 2026; decision D26): frames, sticky
  notes and node colours — annotations of the VIEW, on the schematic views and
  on every level of the verification view, kept in the layout sidecar (docs/04)
  and never in the YAML. **Frame**: `Shift+G` (or "Frame the selection" in the
  context menu / the palette; plain `G` fits the selection) puts a titled box
  around the selected blocks, flags and notes and opens its title for typing.
  Not `Ctrl+G`: a webview forwards every keydown to the workbench whatever it
  does with it, and `Ctrl+G` is "Go to Line" there with no `when` clause — the
  quick input took the focus and committed an empty title (found at the review,
  in the VS Code bundle; not run). The box is derived from its members; its
  title tab is its only hit target (a lasso can start on the empty area inside
  a frame) and is drawn ABOVE the blocks, so a block lying over the title band
  cannot cover it; dragging the tab moves the members. A block or a note
  dragged INTO a frame's box joins it (entering — one already inside, taken out
  with "Remove from frame", does not rejoin on a nudge); "Remove from frame"
  takes it out;
  double-click or `F2` renames, `Delete` removes the frame (its members stay).
  **Note**: `N` (at the centre of the view) or "Add note here" on the
  background's context menu opens a text field — the note exists once it has
  text; `Enter` is a new line, `Ctrl+Enter` or a click elsewhere commits,
  `Escape` discards; double-click or `F2` edits, an emptied note is deleted,
  `Delete` removes it. A note is dragged like a block, alone or with the
  selection. **Colour**: a row of six named dots (and "no colour") at the top of
  the context menu of a block, a frame or a note, and as "Color: …" rows in the
  palette (the name is the tooltip and the accessible label — never colour
  alone). All of it is ONE message, `view/annotations {viewId, frames, notes,
  colors}`, carrying the view's whole set after each gesture, and one entry of
  the same history as the moves: `Ctrl+Z` brings back a deleted note or frame
  (an annotation-only step restores no position, so undoing a colour does not
  pin an un-arranged view). The text field of a note or a title is anchored in
  the diagram and follows the camera; a re-render under it leaves it open, and
  only a change of view closes it — committing to the view it was typed on.
  Because the message is a whole replace sent from the sender's own copy of
  the sidecar, the host re-posts `layout/full` to every OTHER surface showing
  the file (the panel and a per-file editor share the `tb:` keys): without it,
  the other surface's next gesture wrote its stale copy back and deleted the
  note. Frames and notes are in the diagram's `Ctrl+F`; a frame none of whose
  members is on screen has no tab and is offered for deletion in the palette.
  A rename (R14) carries the memberships and the colours to the new ids (and
  drops the view's undo history, whose entries hold the old ids); the
  SVG export includes frames and notes; at the overview level of detail (R6) a
  note keeps its box and loses its text. The data rules are pure
  (`src/webview/annotations.ts`, `test:annotations`; the sidecar side in
  `src/sidecarops.ts`, `test:sidecar`), the drawing is
  `src/webview/annotations-view.ts`.
- **Matrix editor** (docs/08 R22, Nov 2026): a many-to-many relationship as a
  TABLE over the canvas of the verification view — the palette's "Matrix: …"
  rows, and a "Matrix" header button once a matrix reaches about 4x4 (below
  that the canvas says it better). Two matrices, each derived from the
  configuration on every `config/full` (`src/webview/matrix.ts`, pure,
  `test:matrix`): **agents x scoreboards / coverage** — one row per endpoint a
  scoreboard can name (this bench's agents, then the composed children's
  `<subenv>.<agent>`), a `source` and a `monitor` column per scoreboard, and a
  last column for the covered agents; and, on a composition, **block outputs x
  block inputs** — a cell is a `connections` entry, the ports coming from the
  children's configurations (`config/full.children`, so the panel only). A
  cell is a button that already holds the host action its click sends, the
  SAME actions the canvas gestures and the Properties panel send:
  `editScoreboard` (a source is MOVED by clicking another row and never
  cleared; a monitor is set, and cleared by clicking it — single-stream again,
  `match`, `match_key` and `max_latency` go with it; the two are different agents),
  `addCoverage` / `deleteComponent {kind: coverage}` (the removal keeps its
  confirmation), `addConnection` (with its legality and its multi-file plan)
  and the new `removeConnection {from, to}`. A cell that cannot be toggled is
  disabled, hatched, and its tooltip says why in the generator's terms (same
  block, one driver per input, unequal widths — an UNKNOWN width is not a
  reason; an unnamed or duplicate-named scoreboard; a child's coverage, which
  belongs to its own file). On an implicit-mode bench (no `analysis:` key) the
  analysis matrix is read-only: declaring one component there would drop the
  inferred ones — the proposal strip materialises the set first. A cell
  whose click also removes something the user did not point at is marked
  (`!`) and says so in its tooltip: a monitor set on a scoreboard that has a
  `window` drops the window (a window is single-stream only). The table
  stays open across the edit and is rebuilt when the YAML comes back, keeping
  the focus where it was (the toggled cell, a tab) — but only while the
  diagram has the focus: a rebuild caused by typing in the YAML never takes
  the focus from the text editor. `Escape` closes it, from inside the table
  and from the canvas, and no key typed in it reaches the diagram. A child
  configuration whose port lists cannot be read contributes no rows.
- **Per-view filter rules** (docs/08 R23, Nov 2026): `effect x kind x name
  pattern` — **hide**, **dim**, **show** or a colour, on the elements of one
  kind (or any), whose name matches a case-insensitive regular expression (or
  any) — per view (per level in the verification view), in the layout sidecar.
  The kinds are the view's own: `instance` / `iface` / `fold` / `port` in a
  schematic; `agent`, `scoreboard`, `coverage`, `vsqr`, `probes`, `subenv`,
  `unit`, `dut`, `env`, `port` in the verification view. The FIRST rule that
  matches an element decides its visibility, so an exception is written above
  the rule it carves into (`show ^cmd$` above `hide agent`); the first colour
  rule that matches decides its tint, independently, and a colour given by hand
  (R21) wins over a rule's. It is presentation over the SAME scene: classes on
  the drawn elements, no layout pass — a hidden block keeps its place, and a
  wire is hidden or dimmed WITH one of its ends, never on its own. Because
  hidden wires are hidden dependencies, three things are fixed: rules exist
  only because the user wrote them; the header shows a chip for as long as the
  view has rules — "Filters: 3 hidden, 1 dimmed", "Filters: no match", "Filters
  off (2 rules)" — and a click on it opens the editor; and an element with a
  finding is never hidden, it is dimmed instead (the diagram never hides a
  problem; in a design view a finding on any PIN of a block protects the
  block). What a rule hides cannot be selected — not by a click, the lasso,
  Ctrl+F or a reveal from the tree, which says so instead — and is not in the
  SVG export. The editor is a small dialog under the header: one row per rule
  (effect, kind, pattern — applied while typing, sent to the host when the
  typing pauses —, how many elements of this view it matches or why the
  pattern cannot run, up / down, delete). A pattern is at most 200 characters
  and is refused, before it is ever run, when it is a repeated group that
  itself repeats or alternates (`(a+)+`, `(a|aa)*`): such a pattern can take
  exponential time, on every render, from a file that is shared. A colour
  rule matches only what can show a tint (not a flag, not an inferred ghost).
  The editor follows the view: after a drill it shows the new level's rules.
  Its buttons:
  "+ Add rule" (which starts on the kind of the selected block, never on
  "everything"), "Lift all (keep the rules)" and "Delete all rules". From the
  canvas: "Filter: hide this block" and "Filter: dim every <kind>" on a block's
  context menu, "Filters…" and "Lift all filters" on the background's and in
  the palette. One message, `view/filters {viewId, rules, off?}` (the whole
  list; the host sanitises it and re-posts `layout/full` to the other surfaces,
  as for the annotations); the rules are pure (`src/webview/filters.ts`,
  `test:filters`; the sidecar side in `test:sidecar`). The SVG export shows
  what the view shows, filters included. The row's "depth slider" is not
  implemented: since D24 a diagram shows ONE level and the drill is its depth
  control — there is no second level in a scene to fold away (a block's own
  detail is R18's collapse-to-header).
- **"New Testbench…" templates** (docs/08 R24, Nov 2026): the command
  `quickuvm.newTestbench` — the Design Hierarchy's title bar and row menu, the
  "New testbench…" button of the Actions section (the `newTestbench {viewId}`
  action, so the palette has it too) — builds a whole bench for a module from
  one of three starting points. Each is a FOLD of the existing text mutations
  over the skeleton of a new configuration (`src/templates.ts`, pure,
  `test:templates`; generated for real in `test:e2e`), so a template writes
  what the gestures would have written one by one — the same readable YAML,
  no key nobody asked for:
  **one agent per interface** — the DUT section by heuristic (`dutGuess`, the
  one "Set as DUT" uses), then the R12 proposals: an agent per interface port
  and per pin group; a module whose names offer neither gets ONE agent for its
  whole boundary (`<module>_a`);
  **one agent per clock domain** — for a module with two or more clock inputs:
  a `clock:` LIST with one domain per clock port (named after the port, as the
  generator assumes), one agent per domain carrying the pins that bear the
  domain's TAG (`src_clk_i` → `src_*`, `wclk` → `w*`; an untagged `clk` is the
  default domain and takes what no tag claims), each with its `clock:`; the
  resets as a `reset:` LIST bound to the clocks — always a list, even for one
  shared reset (quick-uvm 1.1.0 generated no reset from the plain mapping
  under a clock list; 1.4.0 does, and the list is kept for the clock its
  release follows) — and, when the resets are per domain, a `reset:` on each
  agent. A
  clock's enable / gate / select (`clk_en_i`) is not a clock; `aresetn` /
  `rstn` are active low;
  **composition from the sub-blocks** — the direct sub-blocks as `subenvs`
  (the top a combinational shell, `layout: packaged`), one block configuration
  per MODULE with a boundary agent (`<module>_a`: composed blocks share one
  namespace) — an existing block configuration is never recreated —, and the
  inter-block connections the design draws, through the plan of "Wire
  connections from design" (the destination's agents go passive). No `params:`
  are passed: the block configuration uses the elaborated widths.
  The QuickPick shows all three, each with what it WOULD create or why it does
  not apply to this module. The plan is confirmed before a file exists, in
  every `previewEdits` mode (`confirmGesture` kind `create`): what it creates,
  what it LEFT OUT (pins without a name group, ports it does not guess — ref /
  unsized / unpacked —, a reset it could not bind), and the files as a diff on
  request. It never overwrites: an existing `<module>.quickuvm.yaml` is offered
  to be opened instead. The new configuration becomes the active one.
- **Signals view** (docs/08 R24): a third tree in the sidebar
  (`quickuvm.signals`, collapsed by default) — a "Clocks" and a "Resets" group
  with the declared domains and, under each, the agents on it (`src/signals.ts`,
  pure, `test:signals`; the provider is `src/signals-view.ts`). With ONE clock
  or reset (a mapping) every agent is on it and there is nothing to assign.
  Under a domain LIST, an agent with no `clock:` / `reset:` of its own is in an
  **Unconnected** folder, and each such agent says where the generator puts it
  (`→ <domain>`; probed on quick-uvm 1.1.0 and locked in `test:e2e`, one key at
  a time): a clock — the FIRST domain of the list (not the one `dut.clock`
  names); a reset — the one RELEASED ON THE AGENT'S CLOCK, and only without
  such an entry the first. An agent naming a domain that is not declared is
  shown there too, with what it says. Under a single clock or reset an agent
  that carries the key anyway is flagged: the generator refuses it (the single
  clock's own name is `clock.name`, default `clk` — not the DUT's clock port).
  A single reset reads "driven by the testbench top" when the generator's
  rule says the top drives it (`resetDriver` in `src/quickuvm.ts`, mirrored
  from quick-uvm 1.4.0): `external` truthy, or unset with no agent declaring
  the port, no agent with `reset_port`, and not a subsystem top (quick-uvm
  >= 1.2.0 infers the top-driven reset there, under a clock list too —
  re-probed on 1.4.0, Dec 2026). A bare `reset:` or `external: null` is
  refused by the generator and gets no label. The row used to say "NOT
  GENERATED" next to a clock LIST: quick-uvm 1.1.0's multi-domain path read
  only a reset list. On a **composition** (Jan 2027) there are no domains to
  assign: both groups have a row for what the top generates for its own agents —
  its `clk`, and the boundary reset `rst_n` (quick-uvm 1.8.0, QuickUVM#145;
  `boundaryResetGenerated` with the blocks the host reads) — with the agents that
  name no `block:`, then a row per composed block, the ones no agent is on
  included, with that block's period or reset. The row says when its net is NOT
  generated (nothing is left on the top's clock; no clocked block has a
  top-driven reset; a `dut.reset` written on the top changes nothing), why no agent can run on a block (combinational, a
  composition itself, its reset driven by its own agent), and that a block's
  configuration was not read. A name no block has gets a row too, which says that
  quick-uvm refuses it. Dragging agents — a VIP's included — onto a block writes
  `block: <name>`, onto the top's own clock or reset removes it; a drop quick-uvm
  would refuse is refused with the reason (`agentBlockProblem`).
  **Drag an agent onto
  a domain** to assign it — the TARGET decides the key (a clock domain writes
  `clock:`, a reset domain `reset:`); onto Unconnected, the key is removed. A
  multi-selection is one edit (`assignDomain`, one WorkspaceEdit). Refused with
  a message: a single clock or reset, a VIP reference (its clocking is the
  VIP's), a domain that is not declared. A click on an agent reveals it in the
  verification view; the groups carry an inline "+" (`quickuvm.addClockDomain`
  / `addResetDomain`, the Properties panel's own flows).
- **"Runs on"** (Jan 2027): the row of an agent of a composition's top — a VIP's
  too, whose only row it is — for its `block:`: "the top's clock" (no key, the
  default), then every composed block (`blockChoices` in `src/inspector.ts`,
  `test:inspector`). The blocks quick-uvm refuses are disabled, and each reason is
  written once under the row; a block whose configuration was not read (a file's
  own editor reads none) is offered, and the note says so. The edit is
  `editAgent {name, field: block, value}`, value "" = the key goes, and the
  Signals view's drop and the quick-fix below reach the same host flow
  (`editAgentBlock`), which writes through `setAgentBlock`: the agent's own
  `clock:` / `reset:` go with a block, because quick-uvm refuses them next to it;
  taking the key away is never refused (a value under an anchor that other keys take
  goes to the first of them). The host also reads the manifest of a
  VIP's agent that goes on a block without a reset: one whose interface takes a
  reset is refused there. A VIP's agent whose delay after the clock edge (the
  manifest's `drive_skew`, quick-uvm 1.13.0) is not inside the block's period is a
  block that cannot be chosen, and a finding by hand. Written by hand, `agent-block-refused` says what
  quick-uvm has against the key, on the key and on the agent's box. Two repairs,
  where one edit is the only right one: the key goes (no block is composed, or this
  one is combinational), or the `clock:` / `reset:` next to it do, where the block
  can take the agent (elsewhere what is wrong with the block is said, and no edit is
  offered that leaves the file refused); the badge's fix
  and the Problems quick-fix (command `quickuvm.fixAgentBlock`) send the row's edit.
  Not reported: a VIP's agent by hand on a block without a reset (the VIP's
  manifest is not read by the check); quick-uvm refuses it at `generate`.
- **Simulation results on the diagram** (docs/08 R25, Nov 2026): what the
  last regression left on disk, shown on the blocks of the verification view.
  The extension runs NO simulator and waits for none: it READS the files
  QuickUVM's generated Makefile writes under `<outputDir>/out` —
  `runs/<test>.<seed>/{status, test.txt, seed.txt, sim.log}` (`<run>.<seed>`
  when the bench names its runs, `regress.runs`: a run is then shown by that
  name, with its test beside it) and
  `cov/summary.txt` (imc's text summary) — when they change (a watcher on the
  `status` files and the summary: what a finished run writes last), on
  "Refresh Simulation Results", and when the configuration or the resolved
  topology changes (the attribution depends on the element names; the files
  are not re-read for that, and a run whose files did not change is not parsed
  again). The parsing and the attribution are pure (`src/results.ts`,
  `test:results`, on logs of real Xcelium runs).
  **The verdict of a run is its `status` file and nothing else.** The Makefile
  writes it after the simulator exits, so a run without one is in flight (or
  was stopped): "without a verdict", exactly as the Makefile's own summary
  skips it — its half-written log is never judged. Reports are folded by KIND
  while the log is read (severity, reporter, id, source line; a log of a
  hundred thousand mismatches is a handful of entries, and nothing of its text
  is kept in memory). Only the report server's output is trusted: its report
  lines and its "Report counts by severity" block — not the report catcher's
  "caught" numbers, which are 0 on a failing run.
  **Attribution** is by the reporter's hierarchical PATH first: the
  generator's instance names follow from the configuration (probed per mode on
  quick-uvm 1.1.0): `<agent>_agnt[.drv|.mon|.sqr]` (a sequence reports as
  `sqr@@<sequence>`), a named scoreboard by its name, an unnamed or inferred
  one as `sbd`, a declared collector as `<agent>_cov_h` and the implicit
  mode's as `cov`, `vsqr`, `probe_mon`, a sub-environment by its name, and —
  on a bench whose one agent is replicated or instantiated —
  `<handle>_agnt` / `<handle>_sb`. A path that names nothing known, or is not
  under the test at all (`reporter`), goes to the OWNER of the report's source
  file (the generation manifest), and only then to the environment: a report
  is never dropped, and never matched by a pattern on its text.
  One message, `results/full {results, at, stale, covStale, unparsed}` (host →
  panel, whole, on every change; `results: null` = nothing to show). On the
  level on screen (`levelResults`): a count pill at a block's bottom-right
  corner — `✕ n` for errors and fatals, `! n` for warnings alone — with the
  block's outline in the severity's colour; the pill's tooltip lists the
  folded messages (at most 12 kinds, the WORST kept: a late fatal is not
  dropped behind earlier warnings), a click opens a menu of them (each opens
  the source line that raised it, looked up by file name under the generated
  bench — the `openResultSource {file, line}` action) and "Open the results
  report"; the click does not select the block. A coverage figure sits at the
  bottom-left of the blocks that have one, worded to fit the block: `cg` on a
  coverage collector, `block` / `expr` / `toggle` on the DUT — summed over the
  DUT's SUBTREE (imc's rows are per instance). A result is drawn on the block
  that REPRESENTS its element on that level: its own block where there is one;
  at the testbench level the Env block carries everything inside it; at an
  agent's level its units carry theirs. What was reported and has NO block on
  the level (the environment's own reports at the Env level, the rest of the
  bench inside an agent) is a second chip in the header — "✕ n not on this
  level" — so no level looks clean because its problems are drawn elsewhere.
  Coverage is never summed upwards. The header shows the runs' VERDICTS
  ("Runs: 3/4 passed, 1 without a verdict"), never an error count; a click
  opens the report — a read-only document (`quickuvm.showResults`, the
  `showResults` action): the runs, every element worst first with its folded
  messages, the coverage figures.
  **What each run was configured with** (Jan 2027; a bench with `knobs:`). At time 0
  the top environment prints one line for each configuration field
  (`[KNOB] host.idle_cycles = 3 (default 0, from the command line)`), and the log's are
  read: INFO, the id KNOB, the file `<dut>_plusargs.svh`, exactly that form. A
  message of the user's own with the id KNOB is not one of them. Of two prints of a field
  in one simulation the first counts, and only time 0: the environment was built with that
  one. (A log that holds two simulations, `[RNTST]` twice: the later one's.) In the snapshot a run
  has `fields {values[{address, value, dflt, given}], atDefault, cut?, read, more?}`: the
  values that differ from the default or were given on the command line (`given` = how
  many times; 0 = set by the test or by code, which the log does not tell apart), how
  many others are at the default, and whether fields may be missing (`cut`): no whole UVM
  report, summary or `$finish` comes after them, whatever else does (the launcher's `End
  time:` is none), or one of the lines cannot be read. (`read` is a mark of WHICH fields were read: two
  logs that each lack another field are not one configuration.) The values are
  the RUN's: with `regress.runs` the runs of one test differ. They are the ones the
  environment was built with; code that changes a field later is not in the log.
  **A run without `fields` is unknown, never "all at the default"**: a log not parsed,
  messages switched off, a refused value, a bench generated before it had fields.
  `hasFields` is on the snapshot when a run printed some or the configuration declares
  some (a block's and a VIP's included); without it there is no word about fields
  anywhere, and the snapshot and the report are what they were. Shown in three
  places, no pill and no setting of their own, over ONE grouping of the runs
  (`configurationsOf`): the same values are one configuration, whatever set them, and the
  ones with a failed run come first. The report gets a column with the number of each run's
  configuration and a section with an entry for each (`Configuration 3 — 36 runs: 2 failed,
  34 passed`; the failed runs named first; the values by origin, and for one that only
  some runs had from the command line, which; the number of the others; the runs not known
  apart, with the possible reasons). The chip's tooltip has the failed runs by
  configuration; the menu of a count pill has the runs its messages come from in the same
  rows (a folded message names only the first, so it carries all of them, `runs`, by their
  place in the snapshot). No run is left out of these: the ones at their defaults and the
  ones not known have a row too (in the menu only next to one with values). A row names
  four fields: what the command line gave, marked; then one that differs between the
  configurations shown, the same in every row and the one that tells most of them apart, or
  two rows would read alike; then one that tells the failed runs
  from the passed ones, with the same value in all that failed and in none that passed (a
  passed run at its defaults counts here, a log that was cut does not); then the others
  that differ between the configurations (one that is all defaults, or whose log was cut,
  does not count: it would make every field differ); then the rest. Where the command line gave so many that one of those two would be left
  out, it takes the place of a field that tells no row from another. Of a field with many
  copies, the ones that are unlike the others. Where that is not all, or two rows would read the same, it gives the number of
  the configuration in the report.
  What makes the picture incomplete is always SAID, never implied:
  **stale** — the configuration has unsaved edits or was saved after the
  OLDEST verdict shown (one fresh run does not vouch for the old ones): the
  chip says "(stale)", the pills are dimmed and dashed, no outline is tinted,
  the report opens with it; **old coverage** (`covStale`) — the summary is
  older than the newest verdict (a later run did not rewrite it: `COV=0`, a
  single `make run`) or than the configuration: the coverage pills are dimmed,
  the chip's tooltip and the report say so; **partial** — a log above 16 MB,
  or runs beyond the first 200, count by verdict only (`unparsed`), and
  reports the simulator counted that could not be read from the log
  (`missed`: a line format the parser does not know) are on no block — both
  on the chip's tooltip and in the report; **another bench's** — the runs say
  which DUT they covered (`-covscope`), and when that is not the active
  configuration's DUT nothing is shown (`quickuvm.outputDir` is one folder for
  the workspace; "Refresh Simulation Results" says whose results they are);
  and **absent** — with no `out/runs` there is no chip and no pill: a bench
  that was never simulated is not a bench that passed. "Hide Simulation
  Results" hides the regression that is there now; another one shows again.
  The result pills are a session's reading, not content: the SVG export leaves
  them out, and a block with a failing result is never hidden by a filter rule
  (R23) — it is dimmed. The per-file editor shows no results (and offers no
  results command): they are the ACTIVE bench's, like the generation manifest.
  Known limits of this slice: the `$finish` line, `-covscope` and the coverage
  summary are Xcelium's and imc's (the UVM report format is the
  simulator-independent part); a run without coverage cannot be told from
  another bench's; a hand-edited generated file is not "stale".
- **The whitebox probe** (slice 3, K2, Jul 2026): a **net** is selected in the
  schematic view → "Create probe" in Actions sends
  `createProbe {net}` (`viewId` is injected by `postAction`). The webview
  computes NOTHING: the XMR path (relative to the DUT instance) and the width
  are derived on the host from the model, in the **pure** module `src/probe.ts`
  (`proposeProbe`), which also refuses with an explicit reason (a subsystem
  bench — H1, an unpacked array, an interface, a port already mapped onto an
  agent, a view outside the DUT). The host asks for the name (validated against
  the reserved names: other probes, agent ports/interfaces, the clock, the
  reset) and optionally `coverage`, then applies `addProbe`. On a block another
  bench composes it asks first where quick-uvm refuses that composition from then on
  (1.10.0 to 1.13.0), while the block's own bench takes the probe; since 1.14.0 the
  composition takes it too, and nothing is asked.
- **Derived composition** (slice 3, Jul 2026): the "Wire connections from
  design" button (Actions, on a subsystem) sends `wireConnections {}`; the host
  derives `connections: [{from, to}]` from the view's inter-block nets (the
  pure module `src/compose.ts`) and writes them through `addConnections`,
  warning which destination agents must be made passive (`active: false`). A
  gesture separate from "Create subenv" because the wires cable agent interface
  ports (the children must have agents first).
- **Compose into parent bench** (slice 3, Jul 2026): the button in Actions,
  visible on any non-top block, sends `composeIntoParent {}`; the host finds
  the immediate parent bench + its direct child blocks (`parentComposition` in
  `src/compose.ts`, pure) and delegates to `createSubenv` targeting the parent
  (it composes the block + its siblings, with confirmation in a QuickPick). A
  subsystem requires ≥2 subenvs (a quick-uvm constraint), so it is refused when
  the parent has a single composable block.
- **Drill into a subenv** (closing the loose end, Jul 2026): in the TB view,
  a `«subenv»` block with a known `config` is drillable (the ⊟ suffix, the
  drill cursor); a double-click / "Open" (context menu or inspector) sends
  `openSubenvConfig {name}`, and the host resolves `subenvs[].config` relative
  to the current config and **opens the child file with the default editor** —
  that is, Slice 4's TB diagram (a new tab; back = switching tabs). In the
  webview the drill remains a string `config:<name>` on `TbNode.drill`, told
  apart from the local focuses (`env`, `agent:X`) by its prefix; it works
  identically from the panel (the active config) and from the per-file editor
  (the open document, H1's nesting on levels). A subenv without a `config`
  remains a leaf.
- **Entry points** (a gesture that has to be explained is badly designed):
  the **Testbench** button in the header of the design views (visible when
  the active config has something drawable), the "Open
  verification view" button in the inspector's configuration section, the
  hierarchy's context menu (the configuration group, next to "Set as DUT") and
  the `quickuvm.openVerificationView` command in the palette (all of them open
  the view of the active config — a single bench — independently of the
  instance clicked).
- **The verification hierarchy** (the second section of the sidebar,
  "Verification Hierarchy", next to "Design Hierarchy"): the tree of the TB
  environment derived from the config (`src/tbtree-build.ts`, pure, testable;
  wrapped by `src/tbtree.ts`), the mirror of the TB schematic view — env → DUT,
  agents (active/passive with distinct icons), scoreboards, coverage, virtual
  sequencer, subenvs, probes. The ids of the tree's nodes coincide with those
  of the diagram (both derive from `buildTbScene`), so the navigation is
  symmetric without a mapping: a click on a node → `quickuvm.revealTbComponent`
  opens the TB view and selects the component (the `select/reveal` message,
  applied after `view/show`); the selection in the diagram → `select/changed` →
  the host highlights the node in the tree (`onSelection` dispatches on the
  `tb:` prefix). It is populated from `config/full` (the same signal as the
  overlay). From the TB view,
  the "Design" button in the header returns to the last design view visited
  (viewId + mode, the mode exactly as it was left — `designReturn` in
  `src/webview/navfind.ts`: a leaf opened by its name comes back as its
  inside view, not as the symbol). The view is remembered at EVERY entry
  into the verification view — the header button, a `view/show` from the
  host (the command, a click in the Verification Hierarchy), the history —
  and a remembered view that a recompile removed is not returned to (the
  top's symbol instead); the local navigation is announced to the host through
  `nav/drill` (the panel's title stays in sync). The final packaging remains
  `CustomTextEditorProvider` on `*.quickuvm.yaml` (D22).

## The configuration UI flows (summary; the exact mapping in doc. 03)

1. **Set as DUT** (context menu on a block, in the tree or on the diagram) →
   heuristic clock/reset/combinational proposals as chips to confirm.
2. **Create Agent from Selection** (lasso/Ctrl+click on pins) → the agent
   gets a colour; its pins carry it permanently in the overlay. The colour is
   doubled by a shape mark on the pin (accessibility). The gesture's target is
   deduced from the selected pins: the symbol view's pins or the boundary
   flags in the schematic = the ports of the view's module; **the pins of a
   child block** in the schematic = the ports of that block's module — the
   agent is created for the block's config (the block's `viewId` travels in
   `action/request.args`, and the DUT mismatch / missing DUT is resolved on
   the host, in the flow, as for a subenv). A mixed selection (pins from
   different blocks, or pins + boundary) disables the gesture; the blocks in
   the selection are ignored.
3. **Agent from interface** (a click on the interface pin — on the symbol,
   on the boundary flag or on the interface pin of a child block; the same
   deduction of the target).
4. **Create subenv** (the inspector button on the blocks selected in the
   schematic view — instances or folds, expanded into their members — or the
   `quickuvm.createSubenv` command in the palette); a multi-select
   confirmation with the summary of the new block configs and of the H1
   constraints (docs/03). A top that has something a composition's top cannot
   have (coverage, a single-stream or customised scoreboard, a probe, a
   regression, a register model, clock / reset lists, a responder, replicated
   or parameterized agent — docs/03) is refused with all of it named, before
   the list is shown; with the second block a top with a clock becomes a
   combinational shell, its agents kept as boundary agents, and the success
   message says so (quick-uvm 1.4.0 gives those agents their clock over
   clocked blocks too — docs/03). "Set as DUT" on a composed top keeps the
   shell and says that the clock and reset it asked about were not written. On a
   bench that already is a composition the gestures that would add one of
   those things are refused the same way, by the mutation, with the reason in
   the error message and nothing written: `addCoverage` (and the keeping /
   materialise variants), `addScoreboard` single-stream or with a match key,
   `setScoreboardField` (the monitor taken away, `match: out_of_order`,
   `max_latency`, a window, a C predictor), `addProbe`, `addRegress`,
   `addRegisterModel`, `addClockDomain`, `addResetDomain` / `resetAsList`,
   `setAgentField` (`mode: responder`, `replicas`), `setBenchField`
   (`kind: vip`; `layout: flat` by a rule of its own), and — what quick-uvm
   1.4.0 refuses on a composition — a test, a virtual sequence, a VIP agent or
   an automatic-sequence setting that would leave the tests idle or name a
   virtual sequence like a generated file (`addTest`, `addVirtualSequence`,
   `setTestField`, `setTestSequence`, `addVipAgent`, `setBenchField`).
   **The panel does not offer them** (`compositionForbids` in
   `src/quickuvm.ts`, the same reasons as the refusal): on a composition the
   Actions section lists "Add coverage collector" and "Create probe" as currently
   unavailable, and the Properties panel disables the "+" of Register model,
   Regression, Clocks and Resets, the agent's
   **Responder** mode and **Replicas** field, the scoreboard's "None
   (single-stream)", "Out of order", **Max latency** and window rows — each with the reason in a note under the row (a tooltip is
   not shown on every disabled control). A choice is disabled, never the
   value a control already shows: a hand-written composition that has an
   out-of-order scoreboard or a responder keeps the way back. Elsewhere: the
   "+ coverage" node tool and the wire's "Coverage on X" choice are not drawn,
   a scoreboard's `match` / `latency` pills are drawn only where they show
   such a value, the matrix editor's cells for a new collector and for
   clearing a monitor are disabled with the reason, the palette lists what
   the two sections enable, and "Add scoreboard" asks for the monitor without "None" and
   without the comparison strategy. `kind: vip` was already disabled by the
   Identity section's own rule (`kindBlockers`). "Add virtual sequence",
   "Add VIP agent (by reference)…" and a test's **Vseq** / **Sequence** / **Auto
   vseq** / **Auto mode** choices are offered on a composition (quick-uvm
   1.4.0 renders them); the panel says what a test's own sequence means there
   (`compositionStimulusNote`), offers `<top>_vseq` in the Vseq row, and
   disables Auto vseq "Off" where it would leave a test idle
   (`autoVseqOffBlocker`) — and, for the same reason, a test's Vseq "— none —"
   and Sequence "— the default sequence —" when `auto_virtual_sequences:
   false` and no boundary agent sends, with a note under the row
   (`testChoiceRemovalBlocker`, Dec 2026; the panel offered them and the
   mutation refused). From the adversarial review:
   the scoreboard's **Monitor** row has no ⟲ on a composition (it was the one
   reset INTO a refusal); with several scoreboards selected of which some have
   a latency bound, the field is a "Remove the bound" button (a number would
   be refused, and an empty field cannot be cleared); a `reset:` LIST on a
   shell is shown with its "Remove" rows (the section used to stop at "no
   reset port on the DUT"); the matrix editor of a composition with no
   `analysis:` key gives the composition's reason, not implicit mode's; and
   the host asks `compositionForbids` BEFORE the name of a new clock or reset
   domain — the Signals view's "+" and the two commands reach that flow on a
   composition, where the panel's button is disabled. A cross-block scoreboard
   (`xsb:`) is edited, renamed and deleted like the others (Dec 2026): the
   entry is found by its ordinal (`scoreboardOfNode`), and `deleteComponent`
   carries the box's `id` for the host to do the same. "Create subenv" gives
   the reason in the Actions row when the bench has something a composition's
   top cannot have; what quick-uvm only INFERS is in no file and refuses
   nothing, so the gesture says that it goes, in its list and after it.
   **The rules follow the installed generator** (Nov 2026). The minimum
   supported quick-uvm is **1.10.0** (D38, 29 Dec 2026; it was 1.9.0 from 23 Dec 2026, D34, 1.8.0 from 22 Dec
   2026, D33, 1.7.0 from the same day, D32, 1.6.0 from 20 Dec 2026, D31, 1.5.0 from 2 Dec 2026, D30, and
   1.4.0 from 30 Nov 2026, D29 — `MIN_GENERATOR` in `src/quickuvm.ts`). With
   D38 a composition whose block has probes is reported (`composition-refused`
   on the top, `probes-composed` on the block; up to 1.13.0 only, 1.14.0 carries
   them: `composesProbes`) and "Create probe" offers
   coverage in every layout; with
   D34 the rules follow what 1.9.0 refuses ("What quick-uvm 1.9.0 refuses is
   said with the gesture", above), and the `max-latency-ignored` warning became
   the `latency-needs-monitor` error; with
   D33 "Add VIP agent" and "Create subenv" accept a VIP agent with a reset on
   a composition when its manifest says the reset's level (QuickUVM#145: the
   subsystem top drives its boundary agents' reset); with D32 the Items row's note about
   the first test's count went (each test sends its own); with D31 the two findings about what the older
   generators rendered wrong — `sb-source-not-first` and
   `constraint-semicolon`, each with its repair — went; D30 removed no rule;
   with D29 the walls that existed for the generators before 1.4.0 —
   what a composition left out without a word (a virtual sequence, a test's
   own sequence, the automatic-sequence settings, a VIP agent) and the
   `boundary-clock-undriven` error — went. The version
   machinery stays, for a future rule about a generator defect that is
   limited to the generators before its fix. The host learns the version from
   `quick-uvm --version` at activation and from every `resolve`
   (`ResolveService.generator`), tells its own copy of the rules
   (`setGeneratorVersion`), re-checks the configuration when it changes, and
   sends it to the webviews as **`config/full.generator`** (`string | null`)
   — they have their own copy of the rules and say it to them before they
   draw. Null (the generator has not answered) is judged as the minimum, and
   so is a version KNOWN to be older: the host warns about such a generator
   once per version and refuses to run it for "Generate testbench" and the
   per-element generate (after asking for its version again). Not taken from
   `resolved.version`: a configuration that does not resolve has no
   `resolved`, and its panel must still follow this generator.
5. **The coverage indicator** (permanent in the inspector): "N/M ports mapped",
   with the list of the unmapped ports as a checklist; the states per port:
   agent X / clock-reset / explicitly ignored / unmapped.
6. **Generate Testbench** → the `quick-uvm generate` task; errors in Problems.

The native/webview split: tree view, commands, QuickPick, diagnostics, tasks
= native; diagram + configuration inspector = webview (a single panel with an
internal side inspector). A `CustomEditor` on `*.quickuvm.yaml` is the final
packaging of the verification view (phase 3b), not the starting point.

All the configuration actions produce a `WorkspaceEdit` on the YAML (the source
of truth): native undo/redo, a diff in git, simultaneous manual editing. The
reverse direction: when the YAML changes (by hand or by the extension), the
host re-parses and re-sends the overlay.

## The extension↔webview message protocol

JSON, versioned (`v: 1`), typed in TypeScript in a single shared file
(`src/protocol.ts`). Any new message is added here first and in this document.

### host → webview

| type | payload | meaning |
|---|---|---|
| `model/full` | `{model}` | the full model (first load / re-compilation) |
| `model/stale` | `{errors: n, reason?}` | no model came out: keep the last one, show the banner. When no error has a place in a source (a top module that does not exist), Problems is empty: `reason` is the parser's own, the banner shows it, and the host says it in a message, once until a design is read again; when Python itself does not start, only that is said and nothing is sent |
| `layout/full` | `{sidecar, renamed?, taken?}` | the sidecar's content (doc. 04): `{schema_version, views: {<viewId>: {nodes: {<nodeId>: {x?, y?, collapsed?, flipH?, flipV?}}}}, orphans[]}` — sent at `ready` and on the changes not initiated by the webview (an external edit of the file, graceful invalidation, cleaning the orphans); its own gestures get no echo, the webview has already applied them locally. The webview applies the positions as overrides over the computed layout. `renamed` = the layout keys whose blocks another surface has just moved to other ids (`layout/renamed`): the receiver drops its undo history of those views, whose steps name ids that are gone. `taken: {config, ids}` = another surface is about to give these ids to a block by a rename: the receiver holds them until they are drawn, or it would take the new block for the YAML's undo of an earlier rename of its own; no ids = the rename was not made. When routes were dropped or put back, the surface that renames gets the message too |
| `overlay/config` | `{dut, configPath, agents[], roles{}, coverage, orphans[]}` | the state derived from the YAML: who the DUT is, the agents' colours, the pins' roles, the coverage |
| `view/show` | `{viewId, mode?}` | navigate to the requested view (from the tree view / the editor); `mode` is optional (`symbol` \| `schematic`) — absent: the webview keeps the current mode (the symbol by default); `schematic` on a LEAF — a module that instantiates nothing, so the model has no view of it — draws the module from the inside: its ports as boundary flags around an empty interior, the header saying "ports only" (it does not fall back to the symbol — the module from OUTSIDE, which the tree shows only on its "top module" root; an explicit "Open symbol" on a selected block, or the "Open Symbol View" command, still shows any instance's) |
| `select/reveal` | `{ids[]}` | highlight elements (synchronization from the editor) |
| `proposals/full` | `{viewId, mode, items[]}` | docs/08 R12 — the designer-assistance proposals of the view the host shows (`src/proposals.ts`, pure, `test:proposals`): `items[]` = `{id, kind, label, detail?, action, args}`, every one an existing host action with its arguments filled in. Kinds: `agent-iface` (a DUT interface port without an agent → `createAgentFromIface {port, name}`), `agent-group` (DUT pins sharing a prefix — the name up to its LAST underscore, a trailing direction token `_i/_o/_io/_in/_out/_n/_ni/_no` stripped first, so PULP `src_valid_i` joins `src` while `valid_i`/`valid_o` make no group — two or more, none claimed, no clock/reset/waived/ref/unsized/unpacked port → `createAgentFromPins {pins, name}`; a lone pin is never proposed, and an agent of the prefix's name that claims nothing makes the group ambiguous → no proposal, the SmartDesign rule), `connections` (a subsystem of ≥2 subenvs whose blocks the design wires but the YAML does not, and whose children already have agents — the wire cables agent ports; ambiguous subenv names or a derivation warning = no proposal → `wireConnections`, through the same `deriveConnections`), `materialize` (on an implicit-mode bench — no `analysis:` key — the components quick-uvm infers, one row per ghost of `src/resolved.ts`). Sent by the panel after `view/show`, `model/full`, `overlay/config`, `config/full` and the drill, and by the per-file editor with its `config/full` (ghosts only — it has no model); an empty list clears the strip. The webview shows the strip only while `viewId` matches the view it displays |
| `card/full` | `{id, yaml, files[], primary, manifest}` | docs/08 R15 — the answer to `card/request`: what a TB element will generate. `yaml` = the element's own entry, verbatim (the R4 map `elementRange` on the document text; null = no entry of its own), `files[]` = `{file, exists}` the element OWNS in the generated bench (the CACHED `quick-uvm manifest`, never a generator run; the aggregates are not listed), `primary` = the absolute path "Open generated code" opens (null = none yet), `manifest` = `ok` / `unavailable` (quick-uvm < 1.1.0, an invalid config — the card says "not resolved" instead of "no files") / `inactive` (the per-file editor's document is not the active config, whose manifest it is). The per-file editor answers from ITS document, with the files only when the document is the active config |
| `probe/highlight` | `{targets[]}` | cross-probing editor→diagram (the converse of the hover, phase 4): the host follows the cursor in the SV sources (debounced) and sends the target under the cursor — `{kind: "instance", path}` \| `{kind: "port", module, port}` \| `{kind: "module", module}`; several targets only for the generated instances on the same source line. **docs/08 R4:** a fourth target kind, `{kind: "tb", id, focus}`, comes from the caret in a `*.quickuvm.yaml` TEXT editor (`elementAtOffset`, `src/yamlmap.ts`, pure, `test:yamlmap`): the verification view lights the box with that id when it is on the current level — panel and per-file editors alike — never navigating. The reverse (a selected box reveals and flashes its YAML entry in the text editors that already show the file) and the per-gesture flash of the changed lines (`onGestureApplied` in `src/config.ts`, from the MINIMAL edit of `src/textedit.ts`, `test:textedit`) are host-side and need no message; the `quickuvm.openYamlBeside` setting (ask once / always / never) decides whether a gesture opens the YAML beside the diagram when no text editor shows it. The webview maps them onto the ids of the CURRENT view (`probeIds` in `src/locmap.ts`, pure) and applies a persistent **cross-probing halo** (`.xprobe`), DISTINCT from the selection — the working selection is not touched. A target absent from the current view = no halo (non-invasive, no navigation); an empty list = turn it off. The explicit navigation is the `quickuvm.revealInDiagram` command (the editor's context menu), which uses `view/show` + `select/reveal` |
| `ui/config` | `{lasso, decorations, codeFollow, lodThreshold}` | the UI preferences from the extension settings, sent at `ready` and whenever they change; `lasso`: `contain` (default — the lasso selects only the objects it fully contains, "window selection") \| `intersect` (also the ones it touches, "crossing selection") \| `direction` (docs/08 R7: left-to-right a window, right-to-left a crossing; the `quickuvm.lassoMode` setting); `lodThreshold` (docs/08 R6): the zoom below which a multi-node view draws the overview level of detail (`quickuvm.lodZoomThreshold`, default 0.5; 0 = never); `decorations`: the drawing vocabulary (slash+width on buses, junction dots) is visible (`quickuvm.schematicDecorations`, docs/04); `codeFollow` (docs/08 R20): the generated code follows the selection in the TB view (`quickuvm.codeFollowsSelection`) — the palette row that toggles it reads its label from here |
| `export/request` | `{}` | asks for the SVG serialization of the current view (the `quickuvm.exportSvg` command in the palette); the webview answers with `export/result` |
| `theme/changed` | `{}` | re-read the CSS variables |
| `relay/flip` | `{nodeId, axis: "h"\|"v"}` | a drawing gesture that came from the inspector in the SIDEBAR, passed on by the host to the panel (see the `relay/*` block under webview→host). The panel applies it to the view IT is showing, as if it had come from its own diagram |
| `relay/fold` | `{foldId}` | ditto: expanding/re-folding a fold |
| `relay/netRender` | `{net}` | ditto: switching a net between wire and label |
| `relay/undo` | `{redo}` | Ctrl+Z / Ctrl+Y pressed in the Actions section after one of these gestures: the press on the button leaves the keyboard in the side bar, where the diagram does not hear it. Not sent after an action on the configuration (it would undo an older, unrelated layout gesture) |
| `relay/resetRoute` | `{net}` | the same path, for docs/04 level 3 (D27): "Reset route" in the sidebar's Net section — the panel puts the net's wire group back on the automatic router and sends the `edge/override` patch itself |
| `relay/selectPins` | `{names[]}` | ditto: selecting the pins from the inspector's "unmapped ports" list |
| `relay/openTb` | `{}` | ditto: "Open verification view" |
| `status/decorations` | `{decos[], generate}` | the quick-uvm status decorations (phase 4): `decos[]` = the model↔YAML validations (`checkConfig`) as SEMANTIC targets — `{scope: "port", port}` \| `{scope: "agent", agent, tests?}` \| `{scope: "env", tests?}` (`tests` = the tests the finding is about, which are marked too — D37), each with `severity: "error"\|"warning"` and a `message` (English — the webview is monolingual, D19); the webview maps them onto the ids of the current view (`statusIdsRtl`/`statusIdsTb` in `src/status.ts`, pure) and draws a **badge** ⚠/✕ in the element's corner, with the messages in the tooltip; at the TB root level the agents' problems aggregate onto Env (bubble-up). `generate` = the result of the last "Generate testbench" (`{ok, code, detail, at}` or `null` — never run): a **status chip** in the diagram header (✓/✕ + tooltip). Sent at `ready`, on every re-validation (together with `overlay/config`) and after every `generate`; empty lists = clear. The badges are not part of the SVG export (diagnostic state, not content). **docs/08 R3 (Oct 2026):** `decos[]` also carry `{scope: "scoreboard", name}` / `{scope: "coverage", agent}` (an analysis endpoint naming an agent that does not exist — an error; the box's input is drawn as a broken stub) and `{scope: "subenv", name}` (Dec 2026: a composed block's box, `sub:<name>` — probes in it, or no agent yet; bubbled up onto Env at the root) and an optional `fixes[]` of `{label, action, args}`: the SAME host action a palette button would send, offered on the badge (click), in the context menu and in the Properties panel; the host mirrors the findings on the verification tree through a `FileDecorationProvider` (✕ / !, bubbled up onto Env) and sends `status/decorations` to the sidebar as well. **Nov 2026 (D25):** the `reset-undriven` finding — the DUT's reset driven by nobody, docs/03; since Dec 2026 only the shapes quick-uvm 1.4.0 refuses (an explicit `external: false` nobody backs, a `reset_port` next to an undeclared `dut.reset`) and a `dut.reset` the DUT does not have, never an unset `external` the generator resolves — is a `port` deco on the reset pin plus an `env` deco, both carrying its repair: `editReset {op: "set", name, field: "external", value: "true"}` (the testbench top drives the reset) or, where the top cannot (`repair: clear`), `editReset {op: "clear"}` (`dut.reset: ''`). `statusIdsRtl` now passes a port deco's `fixes[]` on to the pin's badge (they used to be dropped in the RTL views). No message was added: `editReset` gained the `clear` op. **Dec 2026:** the per-file editor gets the message too, at its `ready` and on every push, while its document is the ACTIVE configuration (until then the default editor of the file showed no badge at all); when another configuration becomes the active one it gets an empty message with `genKnown: false` — nothing is known, so its cards say nothing. `genStale` is what `quick-uvm status` says the next generation would change (`env` = a file no box owns); while anything is missing or stale the header's chip reads `U generate` / `M generate`, on every level |

### webview → host

| type | payload | meaning |
|---|---|---|
| `ready` | `{v}` | the webview is initialized; the host answers with `layout/full` + `model/full` + `overlay/config` — the sidecar BEFORE the model, so that the first render has the position seeds (otherwise an arranged view would first flicker with the automatic layout) |
| `select/changed` | `{ids[]}` | the current selection (for commands, synchronization towards the editor and highlighting the instance in the hierarchy: the first id that resolves to an instance — directly, prefixed with the current view or as the owner instance of a pin — is selected in the tree view, without focus; with no resolvable id — an empty selection included, on a mode switch or Escape — the current view's instance is highlighted, so that the hierarchy always reflects what the diagram shows) |
| `layout/snapshot` | `{viewId, nodes: {id: {x, y}}, found?}` | the positions of the whole view, in bulk (docs/04): at the end of any drag ALL the current positions are persisted (nodes, folds, boundary flags), not only the dragged elements; on the render of an already arranged view the positions of the elements that had no seed are sent (new elements from a recompilation, fold members, a partial inherited sidecar). Without total seeds, interactive ELK re-places the unpersisted elements differently from the full layout the user saw (a real regression: the port flags jumped on reopening). Host: `setPositions` in the sidecar; no echo. The position undo/redo (Ctrl+Z/Ctrl+Y, docs/04) reuses the same message: every restored step is persisted like an ordinary position gesture. `found: true` = places the verification view FOUND for elements that had none, not a gesture: a position the file already has is kept (another surface may have renamed the block meanwhile) |
| `layout/renamed` | `{viewId, pairs: [[old, new]], level?: {from, to}}` | docs/08 R14: blocks renamed in the YAML. All the sidecar keeps under each old id moves to its new one, over what was there (`renameNodes`); `level` = a renamed agent's own level, moved whole (frames, notes, filter rules and routes with it). The route of the agent's interface wire (`e:if:<agent>`), which is drawn at the testbench level only, moves in the view `tb:<config>\|` (`renameInViews`, the one function of the webview and the host). The YAML's undo is asked of every level of the configuration, whichever is on screen (`settleLevels`). The host answers the OTHER surfaces with `layout/full` + `renamed` |
| `node/collapsed` | `{viewId, nodeId, collapsed}` | docs/08 R18: a TB block collapsed to its header (title, stereotype, ports — no compartments, no widgets) or expanded; `viewId` is the level key `tb:<config>\|<focus>`, like `node/flipped`; the host writes `collapsed: true` on the node in the sidecar (expanded = absent) |
| `view/pins` | `{viewId, hidden}` | docs/08 R18: an RTL view hides / shows its nc (not connected) child pins and its ignored (waived) DUT pins; a view-level override in the sidecar (`hidePins: true`, shown = absent) |
| `view/annotations` | `{viewId, frames, notes, colors}` | docs/08 R21: the secondary notation of a view, sent WHOLE after every annotation gesture (the set is small; a whole replace needs no per-gesture message and makes undo one message). `viewId` is the layout key (the RTL view, or the TB level `tb:<config>\|<focus>`); `frames` = `{"frame:<n>": {title, color?, members[]}}`, `notes` = `{"note:<n>": {x, y, text, color?}}`, `colors` = `{<nodeId>: <palette name>}` (stored on the node entries in the file). The host sanitises it (`setAnnotations`) and does not echo it back |
| `view/filters` | `{viewId, rules[], off?}` | docs/08 R23: the filter rules of a view, whole (`rules: []` clears them). A rule is `{effect, kind?, name?}`: `effect` = `show` \| `hide` \| `dim` \| a palette colour name, `kind` an element kind of the view, `name` a regular expression on the element's name; `off: true` keeps the rules without applying them. `viewId` is the layout key. The host sanitises the list (`setFilters` → `sanitizeFilters`: known effects, trimmed and bounded strings, at most 24 rules), does not echo it to the sender and re-posts `layout/full` to the other surfaces |
| `fold/toggled` | `{viewId, foldId, collapsed}` | expanding/re-folding a generate fold → the host persists the state in the sidecar (`nodes[foldId].collapsed`) |
| `node/flipped` | `{viewId, nodeId, flipH, flipV}` | flipping a block (doc. 04: a reassignment of the pins' sides/order, not a geometric mirroring) → the host persists `nodes[nodeId].flipH/flipV` |
| `ports/reordered` | `{viewId, port, side, order}` | pin override |
| `edge/override` | `{viewId, edges: {<edgeId>: <route> \| null}}` | docs/04 level 3 (D27): the hand-placed wire routes a gesture changed, as a PATCH by edge id — a route in its file form (`source+16 source-40 target-16`: one token per interior segment, the offset of its line from the pin at that end of the edge) or `null` = back to the automatic router. `viewId` is the layout key (the RTL view, or the TB level `tb:<config>\|<focus>`). A patch, not the view's whole set: a wire drag freezes its whole wire group, so the patch names every edge of the group, but an edge it does not name is untouched — another surface's stale mirror cannot delete a route it never saw. Sent at the end of a wire drag, by "Reset wire route" / "Reset route" / "Wires: reset all hand-placed routes", and by an undo / redo step that changes the routes. The host sanitises it (`setEdgeRoutes`: what is not a route removes the override), does not echo it back to the sender, and posts `layout/full` to every OTHER surface showing the file (the panel, a per-file editor, the sidebar), which draw their wires from their own mirror. "Re-arrange all" needs no message of its own: `relayout/request` clears the view's routes with its positions |
| `net/render` | `{viewId, net, render: "wire"\|"label"}` | the level 4 override (docs/04): switching a net between wire and label from the inspector (the net is selected by a click on its route or on its label). The webview has already applied it locally; the host persists `nets[net].render` in the sidecar — a choice equal to the model's suggestion deletes the override; no echo |
| `nav/drill` | `{instancePath, mode?}` | a double-click on an instance in the schematic view: the webview navigates locally to the instance's schematic (only an instance that has one: a double-click on a leaf opens its source and sends no `nav/drill`), the host updates the panel's title, the current view and highlights the instance in the hierarchy; `mode` (D24) tells the top's symbol — a reveal on the synthetic "top module" root — from its schematic — a reveal on the instance's node (the same path, different views) |
| `action/request` | `{action, args}` | actions that touch the YAML or the sources: `setDut`, `createAgentFromPins`, `createAgentFromIface`, `createSubenv`, `ignorePort`, `unignorePort`, `generate`, `openSource`, `addScoreboard`, `addCoverage`, `addVirtualSequence`, `deleteComponent {kind, name, id?}` (`id`: the box of a scoreboard, which is found by its ordinal), `editScoreboard {name, field, value}`, `editAgent {name, field, value}` (an agent's property; "" = the default; `field: block` is the composed block whose clock and reset it runs on), `editSequence {op, agent, name?, field?, value?}` (D28), `editKnob {op, container, name?, value?, label?, nth?, seen?}` and `editTestKnob {op, test, address?, value?, seen?}` (a declared configuration field, and the value a test gives to one), `giveAgentOwnNames {agent}` (the repair of `agent-name-shared`: the agent's shared interface / sequence item become `<agent>_if` / `<agent>_seq_item`), `pickAgentPorts {agent}` (docs/09: the host lists the free DUT pins), `createProbe {net}`, `wireConnections {}`, `composeIntoParent {}`, `openSubenvConfig {config}` (opens a subenv's config file — the path from `subenvs[].config`, carried by the drill — with the default editor), `openConfigBeside {}` (docs/08 R4: the "YAML" header button — the configuration as text beside the diagram, focus kept on the diagram; the host opens it, or the per-file editor opens its own document), `addPinsToAgent {agent, pins, viewId}` (docs/08 R10: a wire from a DUT pin dropped on a pin an agent already claims — the dragged pins join that agent through the `addAgentPorts` mutation, with the same port derivation as `createAgentFromPins`), `applyProposals {items: [{kind, args, accept?}]}` (docs/08 R12: the proposals the user CHECKED in the assistance strip, applied in order through the flows above — a preset agent name is used only when it is free, not an SV keyword and not a scoreboard/subenv/probe name, otherwise the input box asks; the `materialize` item carries the ghost ids to KEEP and the host writes `analysis:` from the RESOLVED inferred set through `materializeAnalysis` — the whole set at once, the unchecked members absent, `analysis: {}` when nothing is kept: docs/07's two sharp edges), `renameComponent {kind: agent|scoreboard|subenv, name, newName}` (docs/08 R14: in-place rename, validated on the host — an SV identifier, no keyword, free across agents/scoreboards/subenvs/probes — with the cascade of `renameAgent` / `renameScoreboard` / `renameSubenv`; a composed config gets a warning that the parent's `<subenv>.<agent>` references are not updated), `openGeneratedCode {id, label}` (docs/08 R15: the element's generated code BESIDE the diagram, focus kept — the `quickuvm.openGeneratedCode` flow, which offers to generate it first when it is missing), `openConfiguration {id, label}` (Dec 2026: the generated class of an agent or of the Env, or the test, at the section where the user writes its configuration), `addConnection {from, to}` (docs/08 R11: one hand-drawn connection between two composed blocks — checked by `singleConnection`, written through the multi-file wiring plan), `toggleCodeFollow {}` and `traceabilityReport {}` (docs/08 R20: the palette's View rows — the host flips `quickuvm.codeFollowsSelection` and re-posts `ui/config`, or opens the traceability report as a markdown document); `openConfigBeside` also takes an optional `id` (R15: the element's YAML entry is revealed and flashed after opening); `showResults {}`, `refreshResults {}` and `openResultSource {file, line}` (docs/08 R25: the results report, a re-read of the results directory, and the source line of a UVM report — the file is looked up by NAME under the generated bench, never resolved as a path), `newTestbench {viewId}` (docs/08 R24: the "New testbench…" button — the host's template QuickPick for the view's module), `removeConnection {from, to}` (docs/08 R22: one `connections` entry removed — the matrix editor's cell toggled off; only the top configuration changes, the destination block's agents stay passive), `editAgents {names[], field, value}` and `editScoreboards {names[], field, value}` (docs/08 R9: one field on several components — only the fields of `MULTI_FIELDS`, only the names the config still has, one WorkspaceEdit); `openConfigAsText {}` (docs/08 R8: the banner's / empty state's "Open as text" — the per-file editor reopens its own tab with the built-in text editor through `vscode.openWith … "default"`, the panel opens the active configuration as text beside) and `setTop {}` (docs/08 R8: the no-model empty state's "Set top module…", the host's `quickuvm.setTop` input box) — the webview NEVER writes files; it asks the host. `openSource` also takes `peek: true` (hover cross-probing, phase 4): the host only **reveals** the declaration in the ALREADY visible editors, with a transient highlight of the line (~1.2 s) — it opens no tab and does not steal the focus; the `quickuvm.hoverCrossProbe` setting (on by default) turns it off |
| `card/request` | `{id}` | docs/08 R15 — the hover card (a 450 ms dwell on a TB box, or `I` on the selected one) asks what the element will generate; the webview caches the answer until the next `config/full` or `status/decorations` |
| `export/result` | `{viewId, svg}` | the SELF-CONTAINED SVG of the current view (phase 4): a clone with the computed styles inlined (the colours of the VSCode theme are copied into the export — the external CSS with `var(--vscode-*)` does not travel), a `viewBox` on the content (without the session camera), the background baked in from the current theme. Emitted on the ⤓ button in the header or as the answer to `export/request`; host: save dialog + writing to disk |
| `relay/flip` \| `relay/fold` \| `relay/netRender` \| `relay/undo` \| `relay/resetRoute` \| `relay/selectPins` \| `relay/openTb` | `{nodeId, axis}` \| `{foldId}` \| `{net}` \| `{redo}` \| `{net}` \| `{names[]}` \| `{}` | **the drawing gestures of the sidebar inspector** (Jul 2026). The inspector NO longer sits in the panel: the `#inspector` aside was REMOVED, and the "Properties" view in the sidebar is the only inspector — from there, a flip/fold/net-render has no canvas to act on, so they are sent to the host, which re-sends them to the panel (the same names, the opposite direction). **None of them carries a `viewId`**: the panel applies them to the view it is showing, deliberately — the sidebar must not be able to move a view the user is not looking at. With no panel open they are lost, which is correct: their only effect is what gets drawn |
| `relayout/request` | `{viewId, scope: all}` | "Re-arrange all" (the ⟲ button / docs/04): the webview has deleted the view's positions locally and gone back to the full ELK layout; the host deletes the positions (x/y) from the view's nodes in the sidecar **and the view's hand-placed wire routes** (docs/04 level 3, D27: they describe the arrangement being discarded; the webview dropped them from its mirror too, and its undo step holds them) — the folds and the flips stay; no echo. `scope: new` is reserved (new elements are inserted automatically, by interactive ELK) |

### The `overlay/config` payload (detailed in phase 2)

- `dut`: the name of the DUT module from the YAML (`dut.name`) or `null` with
  no configuration;
- `configPath`: the path of the YAML file, for display in the inspector;
- `agents[]`: `{name, color, pins[]}` — `color` = the index into the webview's
  palette of 8 colours+shapes (accessibility: the shape doubles the colour);
  `pins` = the names of the DUT ports claimed by the agent;
- `roles{}`: port → `clock` | `reset` | `ignored` (the clock/reset from `dut.*`,
  the ignored ports from `x_quickuvm_architect.ignored_ports`, decision D15).
  On a composition's top, whatever its `dut.reset` says, the top module's
  `rst_n` pin gets `reset` too where the top generates its boundary reset for
  an agent still to be made (a composed block clocked with a top-driven
  reset; a block not read counts as one), unless an agent claims it: quick-uvm
  1.8.0 refuses a boundary agent's port named like the reset its interface
  takes. Only that name — another reset-like pin (`rst_ni`) is accepted by
  the generator and stays mappable (Dec 2026);
- `coverage`: `{total, mapped, unmapped[]}` over the plain ports of the DUT
  module; the interface ports are configured through "Agent from interface"
  and are not counted (MVP);
- `orphans[]`: ports present in the YAML but absent from the model — they are
  marked, not deleted (graceful invalidation).

Protocol rules: the messages are idempotent where possible; the host is the
only authority over files (YAML, sidecar); the webview can be rebuilt entirely
from `model/full` + `layout/full` + `overlay/config` (a testable property:
kill + restore must give the same image).

## Graceful degradation and special states

- a failed compilation → `model/stale`, the last model stays interactive;
- a port in the YAML that the model does not have → the pin is marked
  "orphan" in the overlay, plus a diagnostic;
- a selection on folded elements (`ch[0..2]`) → the actions apply to the whole
  fold or ask for it to be expanded, explicitly;
- a project without Bender → the file list comes from the settings (a glob or
  a `.f` file).

### Invalid configuration and empty states (docs/08 R8, Nov 2026)

`*.quickuvm.yaml` opens as a DIAGRAM by default (the per-file editor), so a
file the diagram cannot draw needs a one-step route to its text.

- **A configuration whose YAML does not parse.** `config/full.parseError` is
  `{message, line}` — the parser's FIRST error (the later ones are usually its
  echoes), without the parser's own "at line N, column M" tail, or "the top
  level must be a mapping" for a file that is a list or a scalar
  (`quvmParseError` / `docParseError` in `src/yamlops.ts`, pure,
  `test:yamlops`). The same field reports valid YAML whose SHAPE no reader of
  a config can walk: a section that must be a list of mappings (`agents`,
  `subenvs`, `connections`, `probes`, `virtual_sequences`, `tests`,
  `analysis.scoreboards`) that is not a list, or an entry that is not a
  mapping — a bare `-` typed as the start of a new entry parses, to `null`
  ("agents: entry 2 is empty", with its line). Behind it the view has a wall
  of its own: a scene builder that throws is caught and asked again about what
  CAN be read (`readableConfig` in `src/quickuvm.ts`: a section that must be a
  list and is not one is left out, and so is an entry that is not a mapping);
  only when that throws too is the canvas cleared. Before, the PREVIOUS diagram
  stayed on screen with no banner and gestures acted on boxes the file no longer
  had; then one broken section — `subenvs: 5` under two good agents — cleared
  the whole diagram. `config` still carries what could be read, and the view
  draws it; the banner says that the diagram is partial ("the diagram shows
  only what could be read"), or that nothing could be drawn, names the line,
  and offers **Open as text**. A file that does not parse is never presented
  as "empty".
- **Open as text** (`openConfigAsText`): from the per-file editor the tab is
  REPLACED by the built-in text editor, the caret on the line the banner
  named. `vscode.openWith(uri, "default")` alone only ADDS a text tab next to
  the diagram tab (two inputs for one resource — the tabs then toggle), so
  `reopenConfigAs` (`src/customeditor.ts`) opens the wanted editor in the
  group that shows the other kind and closes that other tab; the document is
  shared, so nothing is lost and nothing is asked. From the panel the active
  configuration opens as text beside the diagram, focused, on the error's
  line. The commands `quickuvm.openConfigAsText` and
  `quickuvm.openConfigAsDiagram` do the same from the palette, each with a
  button in the editor title, so the route works both ways. The
  layout-failure banner offers the text editor too.
- **Empty states name the next action** and offer it as a button: no design
  model → "Set top module…" (`setTop`), plus "Open verification view" when a
  configuration exists (it needs no RTL); the verification view without a
  configuration → "Open the design views" (where "Set as DUT" creates one); a
  configuration that declares no DUT, agent or composed block → "Open the
  design views" (with a model) and "Open as text". The no-model state waits
  1.5 s after the webview starts (every open passes through "no model yet",
  and the state flashed on each of them) and is re-rendered on `config/full`,
  which is posted after the `overlay/config` that first renders it. Until
  then the host's localized placeholder is shown; the states themselves are
  English, like the rest of the webview (D19).
- A verification-view banner does not follow into the design views (a YAML
  error says nothing about the RTL); `model/stale` is the design views' own.
