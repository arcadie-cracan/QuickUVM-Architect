# Changes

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
