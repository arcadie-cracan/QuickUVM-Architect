# Changes

## Unreleased

- Declared configuration fields (`knobs:`, in the quick-uvm release after 1.13.0) have an
  editor: a list "Configuration" in Properties on an agent, on the Env and, for the
  fields of the tests, under Tests. A field is a number, or a choice among names, with a
  default and a description. Under it stands which tests give it another value.
- On a test, "Configuration" gives a field another value for that test. The list offers
  the fields of composed blocks and of VIPs too, and says where each is declared.
- Renaming a configuration field, or a value of an enumeration, moves what the tests
  give it, and the message says in which of your hand-written sections the old word is
  found. Removing a field names first the values that go with it. Where another bench
  composes the file, a change after which a field takes fewer values than before says
  that the tests of that bench are not checked. A new type is refused before its
  questions where a test holds a value that it cannot take.
- Two edits that arrive together, as when a click on a button leaves a field that was
  typed in, are both written. The second one used to take the first away.
- Renaming a composed block in a configuration that another bench composes warns that
  the addresses in that bench are not updated, as renaming an agent does.
- Configuration fields are checked as you type: a field, a name or a value that quick-uvm refuses is an error in
  Problems and on the agent, the Env or the test. Renaming or removing an agent or a
  block carries or drops the values that tests and the regression's runs give to its
  fields. With an older quick-uvm the file gets one error that says which release it needs.
- After a regression, the results say which values of the configuration fields each run
  was built with, as its log prints them, and which came from the command line: in the
  results report, where the runs with the same values are one entry, with how many of them
  failed; in the header's tooltip, for the failed runs; and in the menu of a result badge.
  A run whose log does not say is listed as not known. Where there are too many values for
  a row, one that all the failed runs have and no passed one is among those it names.
- A number that a gesture does not touch is written back as it was: `0x00FF`, `010` and
  numbers over 53 bits were written in another form, and the long ones with another value.
- In a composition, an agent of the top can run on the clock and reset of one of the
  composed blocks (`block:`). Choose the block in the agent's new "Runs on" row in
  Properties, or drag the agent onto it in the Signals view, where every composed
  block now has a row; the agent of a VIP too. A block that cannot take the agent says
  why, and a `block:` written by hand that quick-uvm refuses is an error in Problems and
  on the agent.
- The Actions section no longer says "if … sends" of a test whose default stimulus runs
  on a VIP's agent: the side bar now gets what the diagram knows from the VIP's manifest.
- On a composition whose top has a `dut.reset`, the top's `rst_n` pin is kept out of
  "Agent from selection" too: quick-uvm refuses it as a port of the top's own agents.
- Five messages and one setting's description no longer refer to an internal design
  document. The list of "Set as DUT" now says what it holds: what the extension found in
  the design, to be unticked where it is wrong.
- After a save, quick-uvm is started once instead of three times, where it has the command
  `describe` (the release after 1.13.0). With an older one nothing changes.
- Probes in a block that another bench composes: with the quick-uvm release after 1.13.0
  the composition carries them, each block observed inside its own DUT, and "Create
  probe", "Create subenv", "Compose into parent bench" and the composition template no
  longer ask, refuse or leave the block out. "Create subenv" says where a probe keeps a
  width that the instance's parameters may change. With 1.10.0 to 1.13.0, which refuse
  such a composition, nothing changes.
- On a composition, the generated files of a block no longer show a link to a component
  the diagram does not draw.
- A gesture that asks several questions no longer ends by itself between two of them. On
  a busy computer one round in five did, as if it had been cancelled, without a word.
- In Properties, Ctrl+A pressed right after a click on a field selects that field. It
  could select the whole configuration in the text editor beside, and what was typed next
  replaced the file. A field whose text is all selected stays so when the panel is redrawn.
  Escape takes back what was typed and not yet sent. What "+" adds is scrolled into view.
  The second click of a double click on "×" no longer asks the same question again.
- In Actions, "Open" on a composed block opens the block's configuration. "Change the
  configuration in this test" is now called "Write configuration code in this test": the
  values of declared fields are given in Properties.
- A click on a button in the diagram's header is no longer lost when the header is redrawn
  under it.
- What quick-uvm said when it refused to generate leaves Problems once the saved files
  change, and stands on the line that quick-uvm names.
- An alias whose anchor is gone (`*base`) is an error at its own place in the file, with
  the diagram's banner. A gesture on a file that cannot be written says what is wrong in
  the file, not what a library said.
- The DUT's `clk` pin is drawn as the clock where `dut.clock` is left at its default, and
  is no longer offered to agents.
- The tutorials start from the installed extension. Every step of "Candy Lovers" was done
  in a VS Code window, and the texts were corrected where they differed.

## 0.3.0 — said while you edit, not when you generate

"Install" and the README take **quick-uvm 1.13.0**. The oldest supported one is still
1.10.0. With 1.13.0 a bench that generated before may be refused, most often for a name
that a generated class has already or for a width that a port's type contradicts. In
most cases Problems and the diagram name what to change; for the rest, the message of
"Generate testbench" does.

Much of what quick-uvm refuses, and several benches that it generates and that cannot
run, are now stopped at the edit that would cause them, and most are also an error in
Problems and on the diagram when they are written by hand. A few are checked only at the
edit: a sequence named like another sequence, a test or another generated class; a value
of an enumeration named like a class; a test named like one of the regression's runs;
`top_name`; the regression's simulator. Written by hand, quick-uvm refuses them at
"Generate testbench".

### Names and values

- Names that a generated class has already for something of its own are refused at the
  edit, as quick-uvm 1.13.0 refuses them, and are reported in Problems and on the diagram
  when they are written by hand (a warning with an older quick-uvm, which generates them):
  a test called `run`, `status` or `factory`; a sequence `status` that a test starts; a
  scoreboard or a composed block called `env_cfg`, `vsqr` or `<agent>_agnt`; an agent
  called `env`, or like a composed block; a port called `create`, `type_id` or, where a
  scoreboard compares the item, `compare`; a port with the name of another port's type;
  a register block, adapter or frontdoor class called `build` or `phase`; a probe
  `mon_cb`. "New testbench" leaves such a port out of the agent and says so.
- Sequences and virtual sequences can no longer take a name that every UVM sequence, or
  the generated code around it, has for something of its own (`req`, `body`, `start`,
  `copy`, `lock`, `get_name`, `type_id`, `phase`, ...): such a bench does not elaborate,
  or is refused by quick-uvm. A name that only a UVM test has (`run`, `status`, `flush`)
  is still accepted, but no test can start that sequence.
- A value of an enumeration can no longer be given the name of a class it would meet in
  the generated bench: the agent's own classes and, in a flat bench, those of the other
  agents, the environment, the scoreboards, the tests and the virtual sequences; with a
  package per agent, those the environment and the tests use. (Written by hand, it is
  not reported.)
- A coverpoint that needs bins says so, and a bin outside its field's range is refused
  when it is typed.
- A responder cannot be made passive. The values of an enumeration must fit their port
  and differ. The regression's Simulator offers `xcelium`, the only one quick-uvm runs,
  instead of free text. "Top name" refuses a name that is no SystemVerilog identifier,
  or that is the DUT's or an agent's interface's.
- Removing a test also removes the regression's own runs of it (`regress.runs`), and a
  new test cannot take a run's name.

### Ports, clocks and resets

- An agent whose pins would change a full clock period late (a short period next to a
  large `drive_offset_pct`), coverpoints written for the agent of a VIP, and a probe with
  coverage in a selftest are reported too, and the edits that lead there are refused.
- New errors, in Problems and on the diagram, and in most cases a refusal of the edit
  that would cause them, for benches that quick-uvm up to 1.12.0 generates and that
  cannot run: the DUT's reset left to a passive agent, or listed among an agent's
  outputs; an active-low reset that its agent holds at 0 (`randomize: false`); an
  agent's port that is also the DUT's clock port; a clock with a period of one time
  unit, which hangs the simulation, in a composed block too. A clock that has such a
  period can still be renamed, and another added next to it.
- A port with a built-in `type:` of several bits (`byte`, `int`, `logic [7:0]`) and no
  written width is no longer taken for one bit, so there is no false width warning. Next
  to `byte`, `int` and the like a width of 1 is now written in the file, because
  quick-uvm releases do not agree on what an unwritten width means.
- Setting a type with a range (`logic [7:0]`) on a port without a written width writes
  that width; with a named type (`byte`, `int`) the port stays as wide as it was. Where
  the port's width contradicts the new type (more bits than the type has, or not the
  bits of its range), the type's width is written if the design's port has it (or if the
  width came from the old type), else the edit is refused and says why. A width that the
  port's type contradicts is refused too. Written by hand, such a pair is reported:
  quick-uvm 1.13.0 refuses it, an older one loses bits.
- The checks against the design cover bidirectional ports, and a port on the wrong side
  (an output of the DUT among the driven pins, or the reverse) is a warning.
- A warning for a constraint with an unpaired bracket or a name that is nothing the
  configuration knows.
- "Add VIP agent" refuses a VIP that waits for the reset at the other level (active low
  against active high), and names both levels.
- "Ignore selection" no longer waives the bench's clocks and resets, and a waived pin
  that becomes a clock or a reset is no longer waived. A waived pin inside a selection
  is left out of the new agent, and the message says to stop ignoring it first: before,
  the agent got it and quick-uvm refused the configuration.
- The command "Ignore Selected Ports" takes only the DUT's own ports.
- The clock source "DUT outputs it" is offered only where the testbench still drives a
  clock of its own.
- A reset domain can no longer be moved onto a clock the DUT drives.
- The clock's fields work on a configuration without a `clock:` block: the edit was
  refused with "clock domain does not exist".

### Scoreboards, registers and composition

- A cross-block scoreboard can be edited, renamed and deleted like the others, and of
  two scoreboards with one name the box pressed is the one deleted.
- Changing the source or the monitor of a scoreboard is refused, with the reason, when
  its window or its match key names a port the new agent does not have: remove the
  window, or set Match to "In order", first. Match key is a list of the monitor's ports
  that can be one.
- The agent that carries the register model cannot be deleted, made passive, made a
  responder or replicated: the edit is refused, with the reason, until another bus agent
  is chosen or the register model is removed. The Bus agent list offers only agents that
  can carry it.
- "Create subenv" says in the Actions section what the bench has that a composition's
  top cannot have; composing a bench without `analysis:` says that the scoreboard and
  coverage quick-uvm added by itself go.
- A composed block that has no agent yet is reported on its own box and its own entry,
  with the file to open.
- "Wire connections" and "Connect" warn when they leave a block's DUT without a reset:
  the agent that has the reset becomes passive and no connection feeds the port. The
  confirmation and the message name the block, the port and what to do, and the
  composition's top shows it as an error until it is repaired.
- On the diagram, the error for a boundary agent's port named like the composition's
  reset now says what is wrong and what to do; it showed the text of another error,
  about the clocks' units.

### Generating, and the badges

- "Generate testbench" saves the blocks a configuration composes, nested ones too,
  before it runs: after "Connect" the bench was refused for what the editor already
  showed as done, and an unsaved width generated the old block with success. A file that
  cannot be saved stops the generation and is named. A block whose name in the
  configuration differs only by letter case from its file is saved too, where the file
  system ignores case.
- "Generate This Item" and "Regenerate This Item" save the bench first and then ask
  which files the element has. When files of other elements are not there yet, or have
  to change together with a shared file, the whole testbench is generated and the
  message says so: the shared files named components nobody had written, or connected a
  port that the other agent's interface did not have yet.
- The M badge appears sooner after a save, and unsaved edits no longer start the
  generator, also when quick-uvm refuses the saved file or the edit is in a composed
  block. The inferred scoreboard and coverage follow a save that is typed over at once:
  they stayed those of the save before.
- The U / M badges watch the new folder after `quickuvm.outputDir` changes, and ask
  again after `quickuvm.quickUvm` or `quickuvm.python` does, also without a top module
  or while the design does not compile.
- A VIP generated again outside the window, or a composed block changed there whose file
  is not named `*.quickuvm.yaml` (or is outside the workspace), is noticed: the active
  bench that uses it gets the M badge when its files would change.
- The runs of a regression with names of their own (`regress.runs`) are shown by those
  names.

### The diagram and the window

- A block renamed in the diagram takes its position, flips, collapsed state, frame and
  its hand-placed wires with it (an agent's interface wire on the testbench level too),
  and leaves nothing there under its old name: the next scoreboard called `sbd` was
  drawn exactly on top of the renamed one. Undoing the rename in the YAML gives them
  back. A component added again under a deleted one's name is no longer drawn over the
  one that took its place.
- A block renamed to the name of a deleted one no longer takes the hand-placed routes that
  the deleted one's wires had.
- In Design Hierarchy and Verification Hierarchy, a click on a row that stays at the top
  while the tree is scrolled opens it. The first click only selected the row, and the
  diagram went on showing something else. (Such a row that is selected already, while the
  diagram shows a view opened from the other tree, still needs a second click.)
- The interface is drawn with the name written in the YAML, not always as `<agent>_if`,
  also when the mouse is over its wire (for a VIP's agent, the name in the VIP), and the
  card of an agent without files of its own (on a composition, or from a VIP) no longer
  says "generated".
- Without a working Python (the Microsoft Store's alias included), or with a top module
  that does not exist, the first message gives the reason instead of pointing at an
  empty Problems panel. For a wrong top module the reason is also said when a design had
  been read before, and the diagram's "View out of date" banner shows it: only the
  banner appeared then, with a count of errors.
- "Generate testbench" works from the diagram's action palette (Ctrl+Space) in a
  configuration's own editor too, when that file is the active configuration; for
  another file it says so and offers "Choose Active Config". An action that editor
  cannot do says so.
- "Choose Active Config" lists the configurations of every open folder and writes the
  right path, also with one folder inside another. For a configuration of another folder
  it says that the design and the output folder are still those of the first one. A
  pinned configuration that was renamed or deleted is said once and no longer hides the
  others. "New testbench" next to such a configuration looks for an existing one in that
  folder too, and no longer says that the new file is the active one when another is
  pinned.

## 0.2.0 — tests in the diagram, and your own settings

**quick-uvm 1.10.0 or newer is needed** (0.1.0 worked with 1.9.0). With an older one the
extension says so and does not generate. "Install" and the README take 1.12.0, where a
block that is composed more than once may have its own scoreboards and coverage.

- The tests are in Verification Hierarchy and in the diagram: the chosen test is a frame
  around the environment, with the sequence it starts and the agents that get stimulus.
- Inside the Env, Properties is about the Env and lists its components; the tests,
  clocks and resets are at the testbench level.
- "Open the configuration" on an agent, on the Env and on a test: the generated class (or
  the test) opens where you declare a setting of your own, or change it for that test.
- "Create probe" offers functional coverage on a packaged bench too. A block with probes
  that another bench composes is reported on both files (quick-uvm refuses that
  composition), and asked about before the probe is written. "Create subenv" leaves such
  a block unticked and says why.
- The first Candy Lovers tutorial ends with an exercise: a setting of your own in the
  agent's configuration, read by the driver and changed by one test.

## 0.1.0 — first release

- Design views: the hierarchy, the symbol and the schematic of a SystemVerilog design,
  elaborated with slang (pyslang 11 or 12), with a layout you arrange and keep.
- Verification view: the testbench of a `*.quickuvm.yaml` file as a diagram, on levels
  (testbench, environment, agent), also as the editor of the file itself.
- Gestures for the whole configuration: DUT, agents, scoreboards, coverage, sequences,
  virtual sequences, tests, clock and reset domains, probes, register models, VIP
  agents, subsystem composition. Each is an edit of the YAML, with undo.
- "Generate testbench" with quick-uvm 1.9.0 or newer; badges for what is not generated
  yet or would change; checks of the configuration against the design, with fixes.
- Regression results and coverage figures on the blocks, read from the output folder.
- The interface is in English, with commands and messages also in Romanian.
