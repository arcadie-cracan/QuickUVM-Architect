# Changes

## Unreleased

"Install" and the README take quick-uvm 1.13.0. The oldest supported one is still 1.10.0.

- Names that a generated class has already for something of its own are refused at the
  edit, as quick-uvm 1.13.0 refuses them, and are reported in Problems and on the diagram
  when they are written by hand (a warning with an older quick-uvm, which generates them):
  a test called `run`, `status` or `factory`; a sequence `status` that a test starts; a
  scoreboard or a composed block called `env_cfg`, `vsqr` or `<agent>_agnt`; an agent
  called `env`, or like a composed block; a port called `create`, `type_id` or, where a
  scoreboard compares the item, `compare`; a port with the name of another port's type;
  the classes of a register model; a probe `mon_cb`. "New testbench" leaves such a port
  out of the agent and says so.
- An agent whose pins would change a full clock period late (a short period next to a
  large `drive_offset_pct`), coverpoints written for the agent of a VIP, and a probe with
  coverage in a selftest are reported too, and the edits that lead there are refused.
- The clock's fields work on a configuration without a `clock:` block: the edit was
  refused with "clock domain does not exist".
- The interface is drawn with the name written in the YAML, not always as `<agent>_if`,
  and the card of an agent without files of its own (on a composition, or from a VIP)
  no longer says "generated".
- "Generate testbench" saves the blocks a configuration composes, nested ones too,
  before it runs: after "Connect" the bench was refused for what the editor already
  showed as done, and an unsaved width generated the old block with success. A file that
  cannot be saved stops the generation and is named. A block whose name in the
  configuration differs only by letter case from its file is saved too, where the file
  system ignores case.
- A cross-block scoreboard can be edited, renamed and deleted like the others, and of
  two scoreboards with one name the box pressed is the one deleted.
- "Create subenv" says in the Actions section what the bench has that a composition's
  top cannot have; composing a bench without `analysis:` says that the scoreboard and
  coverage quick-uvm added by itself go.
- Without a working Python (the Microsoft Store's alias included), or with a top module
  that does not exist, the first message gives the reason instead of pointing at an
  empty Problems panel. The reason is said again when the same mistake comes back, and
  the diagram's "View out of date" banner shows it.
- "Generate testbench" works from the palette of a configuration's own editor, and an
  action that editor cannot do says so.
- "Choose Active Config" works with several folders open, one inside another included; a
  pinned configuration that was renamed or deleted is said once and no longer hides the
  others.
- The command "Ignore the selected ports" takes only the DUT's own ports.
- The U / M badges watch the new folder after `quickuvm.outputDir` changes, and ask
  again after `quickuvm.quickUvm` or `quickuvm.python` does, also without a top module
  or while the design does not compile.
- The runs of a regression with names of their own (`regress.runs`) are shown by those
  names.
- The M badge appears sooner after a save, and unsaved edits no longer start the
  generator, also when quick-uvm refuses the saved file or the edit is in a composed
  block. A save followed at once by typing is no longer missed: the badges and the
  inferred components stayed one save behind.
- A VIP generated again outside the window, or a composed block with another file name
  changed there, brings the M badge to the bench that uses it.
- A coverpoint that needs bins says so, and a bin outside its field's range is refused
  when it is typed.
- Sequences and virtual sequences can no longer take a name that a UVM sequence, or the
  test that starts it, has for something of its own (`req`, `body`, `start`, `copy`,
  `lock`, `get_name`, `type_id`, `phase`, ...): such a bench does not elaborate, or is
  refused by quick-uvm.
- "Ignore" no longer waives the bench's clocks and resets, and a waived pin that becomes
  a clock, a reset or an agent's port is no longer waived.
- The agent that carries the register model cannot be deleted, made passive, made a
  responder or replicated without a word; the Bus agent list offers only agents that can
  carry it.
- The clock source "DUT outputs it" is offered only where the testbench still drives a
  clock of its own.
- Changing one end of a scoreboard no longer leaves a window or a match key on a port
  the new agent does not have; Match key is a list of the monitor's ports.
- A responder cannot be made passive; the values of an enumeration must fit their port
  and differ; the regression's simulator is a list; the name of the testbench top is
  checked.
- Removing a test also removes the regression's own runs of it (`regress.runs`), and a
  new test cannot take a run's name.
- On the diagram, a boundary agent's port named like the composition's reset had the
  explanation of another problem.
- The checks against the design cover bidirectional ports, and a port on the wrong side
  (an output of the DUT among the driven pins, or the reverse) is a warning.
- A warning for a constraint with an unpaired bracket or a name that is nothing the
  configuration knows.
- A composed block that has no agent yet is reported on its own box and its own entry,
  with the file to open.
- A port with a built-in `type:` of several bits (`byte`, `int`, `logic [7:0]`) and no
  written width is no longer taken for one bit: no false width warning, and a width of 1
  is kept there, because quick-uvm releases do not agree on what an unwritten width
  means. `logic`, `bit` and `reg` are one bit in all of them.
- Setting a built-in type on a port writes the width it needs. Where the port has
  another width already, the type's is written if the design's port has it (or if the
  width came from the old type), else the edit is refused and says why; a width that the
  port's type contradicts is refused too. Written by hand, such a pair is
  reported: quick-uvm 1.13.0 refuses it, an older one loses bits.
- A value of an enumeration can no longer be given the name of a class it would meet in
  the generated bench: the agent's own classes and, in a flat bench, those of the other
  agents, the environment, the scoreboards, the tests and the virtual sequences; with a
  package per agent, those the environment and the tests use. (Written by hand, it is
  not reported.)
- "Add VIP agent" refuses a VIP that waits for the reset at the other level (active low
  against active high), and names both levels.
- New errors, in Problems, on the diagram and at the edit that would cause them, for
  benches that generate and cannot run: the DUT's reset left to a passive agent, or
  listed among an agent's outputs; an active-low reset that its agent holds at 0
  (`randomize: false`); an agent's port that is also the DUT's clock port; a clock with
  a period of one time unit, which hangs the simulation, in a composed block too. A
  clock that has such a period can still be renamed, and another added next to it.
- "Wire connections" and "Connect" warn when they leave a block's DUT without a reset:
  the agent that has the reset becomes passive and no connection feeds the port. The
  confirmation and the message name the block, the port and what to do, and the
  composition's top shows it as an error until it is repaired.
- A reset domain can no longer be moved onto a clock the DUT drives.
- "Generate This Item" and "Regenerate This Item" save the bench first and then ask
  which files the element has. When files of other elements are not there yet, or have
  to change together with a shared file, the whole testbench is generated and the
  message says so: the shared files named components nobody had written, or connected a
  port that the other agent's interface did not have yet.
- A renamed block takes its position, flips, collapsed state, frame and hand-placed
  wires with it, and leaves nothing under its old name: the next scoreboard called `sbd`
  was drawn exactly on top of the renamed one. Undoing the rename in the YAML gives them
  back. A component added again under a deleted one's name is no longer drawn over the
  one that took its place.
- Most of the shapes above that quick-uvm refuses are also an error in Problems and on
  the diagram when they are written by hand. The names of sequences, `top_name`, the
  regression's simulator and its runs are checked when they are edited in the panel;
  written by hand, quick-uvm refuses them at "Generate testbench".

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
