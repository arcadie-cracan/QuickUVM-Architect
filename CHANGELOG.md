# Changes

## Unreleased

- "Generate testbench" saves the blocks a configuration composes, nested ones too,
  before it runs: after "Connect" the bench was refused for what the editor already
  showed as done, and an unsaved width generated the old block with success. A file that
  cannot be saved stops the generation and is named.
- A cross-block scoreboard can be edited, renamed and deleted like the others, and of
  two scoreboards with one name the box pressed is the one deleted.
- "Create subenv" says in the Actions section what the bench has that a composition's
  top cannot have; composing a bench without `analysis:` says that the scoreboard and
  coverage quick-uvm added by itself go.
- Without a working Python (the Microsoft Store's alias included), or with a top module
  that does not exist, the first message gives the reason instead of pointing at an
  empty Problems panel.
- "Generate testbench" works from the palette of a configuration's own editor, and an
  action that editor cannot do says so.
- "Choose Active Config" works with several folders open; a pinned configuration that
  was renamed or deleted is said once and no longer hides the others.
- The command "Ignore the selected ports" takes only the DUT's own ports.
- The U / M badges watch the new folder after `quickuvm.outputDir` changes.
- The runs of a regression with names of their own (`regress.runs`) are shown by those
  names.
- The M badge appears sooner after a save, and unsaved edits no longer start the
  generator.
- A coverpoint that needs bins says so, and a bin outside its field's range is refused
  when it is typed.
- Sequences and virtual sequences can no longer take a name the generated classes use
  inside themselves (`req`, `rsp`, `body`, `start`, `phase`, ...): such a bench did not
  elaborate.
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
- Each of the shapes above that quick-uvm refuses is an error in Problems and on the
  diagram when it is written by hand.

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
