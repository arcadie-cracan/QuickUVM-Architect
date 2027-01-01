# Candy Lovers — the jelly-bean taster with QuickUVM Architect

**"UVM Tutorial for Candy Lovers"**, by **Keisuke Shimizu**, is a series of
thirty-six posts published on [cluelogic.com](https://cluelogic.com/) between
2011 and 2016. It teaches UVM by writing, post after post, the verification
environment of a jelly-bean taster. It is one of the clearest introductions to
UVM there is, and this series does not replace it.

What this series does is build **the same environment** with QuickUVM, on the
diagram of QuickUVM Architect: where the original writes a class, a step here is
a gesture, the YAML it writes, and a pointer to the generated file that holds
the class. Reading the two side by side shows what a generator takes over and
what stays yours to write.

| Part | Design | Original posts |
|---|---|---|
| [1 — the jelly-bean taster](tutorial-candy-lovers-1-taster.md) | `examples-candy/taster` | 1–6 (the taster, the transaction, the sequences, the agent, the environment, the test), 25 (the check in C) |
| [2 — two tasters and a virtual sequence](tutorial-candy-lovers-2-subsystem.md) | `examples-candy/subsystem` | 7 (virtual sequence), 8 (configurations), 19 (analysis FIFO) |
| [3 — the taster with registers](tutorial-candy-lovers-3-registers.md) | `examples-candy/registers` | 9 (register abstraction), with pointers to 16, 17 and 31 |

## Before you start

Once, for all three parts:

1. **The extension.** From the
   [latest release](https://github.com/arcadie-cracan/QuickUVM-Architect/releases/latest)
   download the file `quickuvm-architect-<version>.vsix`. In VS Code, open the
   **Extensions** view, its **…** menu, **Install from VSIX…**, and choose that file.
2. **Python and two packages**: the two commands in the README's
   [Requirements](../README.md#requirements). `pyslang` reads the design,
   `quick-uvm` writes the testbench. If one of them is missing later, the extension
   says so and offers to install it.
3. **The designs.** The same release page has **Source code (zip)**: unpack it. They are
   in its folder `examples-candy/`.

Then, for each part, open **its own folder** with **File > Open Folder…** —
`examples-candy/taster` for part 1, and not the whole repository — and answer that you
trust it (the extension runs Python). The top module is already set there, in the folder's
`.vscode/settings.json`.

If you work on the extension itself, you do not need the `.vsix`: build the repository as
[CONTRIBUTING.md](../CONTRIBUTING.md#build-and-run) says, choose in **Run and Debug**
the launch configuration of the part — their names start with **"Run the extension
(candy 1:"**, **"(candy 2:"** and **"(candy 3:"** — and press F5. A second window opens on
the part's folder, and the steps are the same in it.

Four things to know about the window:

- **The side bar has five sections**, and on a small screen each is only a few rows high.
  **Signals** starts folded: leave it so. Click the title of another one you do not need
  to fold it too (**Design Hierarchy**, after a part's first steps), drag the line between
  two sections, and close the **Chat** view on the right.
- **After one of the first gestures a question appears** at the bottom right: "Show the
  YAML as the diagram changes it?". **Open beside** opens the file next to the
  diagram, with the lines each gesture writes highlighted, which is a good way to follow
  the listings; **Always** does so every time, **Never** ends the question. The steps work
  with any answer.
- **A gesture edits the YAML file as if you had typed in it**, so the file is then
  *unsaved*. To take a gesture back, press Ctrl+Z in the file's **text** (the **YAML**
  button at the top of the diagram opens it beside); in the diagram, Ctrl+Z takes back only
  moves and other changes of the drawing. Save the file from time to time with
  **File > Save All**: what QuickUVM adds by itself (dashed boxes) and the badges **U**
  (not generated yet) and **M** (a generation would change it) follow the saved file; a
  **●** marks what is new and not saved yet. "Generate testbench" saves the file for you.
- **A double click on an agent's name renames it.** To go inside an agent, double-click its
  box just under the name, and not on the **active** pill at the bottom: on a selected agent
  that pill is a button, which makes the agent passive.

Two conventions hold in all three parts. A **YAML listing** under a step shows
what that step adds, not the whole file (each part shows the whole file once,
at the step that generates the testbench).
A **code block that starts and ends with a `// pragma quickuvm custom …` line**
is a whole marked section of a generated file, its two marker lines included:
replace everything the generated file has between those two lines — the
placeholder comments and, in a predictor, the `uvm_fatal` that stops an
unwritten one.

## About the original, and what was reused

The text and the figures of the original posts are © ClueLogic, LLC, and the
site states no licence for them; nothing of them is reproduced here. The
original's source code is published at
[github.com/cluelogic/uvm-tutorial-for-candy-lovers](https://github.com/cluelogic/uvm-tutorial-for-candy-lovers),
its files under the MIT licence; none of it is copied either. What this series
takes from the original is its **idea and its facts** — a taster that dislikes
sour chocolate, the fields of a jelly bean and their legal combinations, which
components the environment has, and the names that go with them
(`jelly_bean_taster`, `flavor`, `CHOCOLATE`, `YUCKY`, …) — and it says so at each
step, with a link to the post. The designs under `examples-candy/` were written for this series (plain
ports and a reset, where the original's taster takes an interface), and so was
every line of prose.

## Every post, and where it went

"Generated" means: QuickUVM writes that UVM for you, and the named file is where
to read it. "Yours" means a marked section of a generated file (a *pragma*
section, kept across regenerations) or a file of your own.

| # | Post | With QuickUVM / Architect |
|---|---|---|
| 1 | [Overview](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-overview/) | part 1, step 1 |
| 2 | [Recipe](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-recipe/) | part 1, step 2: the agent's ports are the transaction that travels |
| 3 | [Transactions and Sequences](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-transactions-and-sequences/) | part 1, steps 3 (port Enum / Constraint) and 4 (the sequence library) |
| 4 | [Agent](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-agent/) | part 1, step 2; generated: `<agent>_if.sv`, `_driver`, `_monitor`, `_sequencer`, `_agent` |
| 5 | [Environment](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-environment/) | part 1, steps 5 (scoreboard) and 6 (coverage model); generated: `<dut>_env.svh` |
| 6 | [Tasting](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-tasting/) | part 1, steps 7–8; generated: the tests, `tb_top.sv`. The sugar-free override: yours, in the test's `build_phase_additional` section |
| 7 | [Virtual Sequence](https://cluelogic.com/2012/01/uvm-tutorial-for-candy-lovers-virtual-sequence/) | part 2, steps 1–4 |
| 8 | [Configurations](https://cluelogic.com/2012/01/uvm-tutorial-for-candy-lovers-configurations/) | part 2, steps 5–6; generated: `<agent>_cfg.svh`, `<dut>_env_cfg.svh`. A setting of your own, changed by one test: part 1, step 11 (an exercise) |
| 9 | [Register Abstraction](https://cluelogic.com/2012/10/uvm-tutorial-for-candy-lovers-register-abstraction/) | part 3: the **Register model** section; generated: `reg_adapter.svh` (a skeleton), the predictor and its wiring in `<dut>_env.svh`. The register model itself: yours |
| 10 | [Inside Candy Factory](https://cluelogic.com/2012/11/uvm-tutorial-for-candy-lovers-10-inside-candy-factory/) | generated: every component and item is created through the factory (`type_id::create`) |
| 11 | [Sequence Item Port](https://cluelogic.com/2012/11/uvm-tutorial-for-candy-lovers-sequence-item-port/) | generated: `<agent>_agent.svh` connects the driver to the sequencer; the dashed wire inside the agent on the diagram |
| 12 | [Analysis Port](https://cluelogic.com/2012/11/uvm-tutorial-for-candy-lovers-analysis-port/) | generated: the monitor's `ap`, connected in `<dut>_env.svh`; the wires of the Env on the diagram |
| 13 | [Configuration Database](https://cluelogic.com/2012/11/uvm-tutorial-for-candy-lovers-configuration-database/) | generated: `tb_top.sv` sets the virtual interfaces, the base test the configuration objects |
| 14 | [Field Macros](https://cluelogic.com/2012/12/uvm-tutorial-for-candy-lovers-field-macros/) | the agent's **Seq item style** row: `field_macros` |
| 15 | ["Do" Hooks](https://cluelogic.com/2013/01/uvm-tutorial-for-candy-lovers-do-hooks/) | the default item style (`manual`): `do_copy`, `do_compare`, `convert2string` generated in `<agent>_seq_item.svh` |
| 16 | [Register Access Methods](https://cluelogic.com/2013/02/uvm-tutorial-for-candy-lovers-register-access-methods/) | UVM's register layer, unchanged — part 3's model is the place to try it; generated: `<dut>_reg_test.svh` runs UVM's built-in register sequences |
| 17 | [Register Read Demystified](https://cluelogic.com/2013/09/uvm-tutorial-for-candy-lovers-register-read-demystified/) | part 3, step 6: the read data is yours to return, in the driver's `drive_item_additional` section |
| 18 | [Configuration Database Revisited](https://cluelogic.com/2013/12/uvm-tutorial-for-candy-lovers-configuration-database-revisited/) | as post 13 |
| 19 | [Analysis FIFO](https://cluelogic.com/2014/02/uvm-tutorial-for-candy-lovers-analysis-fifo/) | part 2, step 5; generated: every comparator pairs two analysis FIFOs. A scoreboard with a **Monitor** compares two agents' streams |
| 20 | [TLM 1](https://cluelogic.com/2014/04/uvm-tutorial-for-candy-lovers-tlm1/) | no counterpart: the generated environment uses analysis ports, analysis FIFOs (in the comparators) and the sequencer–driver port — no put, get or transport ports |
| 21 | [TLM 1 Example](https://cluelogic.com/2014/04/uvm-tutorial-for-candy-lovers-tlm-1-example/) | no counterpart |
| 22 | [Phasing](https://cluelogic.com/2014/08/uvm-tutorial-for-candy-lovers-phasing/) | generated: the phases of every component; the tests raise and drop the objection |
| 23 | [Jelly Bean Taster in UVM 1.2](https://cluelogic.com/2014/09/uvm-tutorial-for-candy-lovers-uvm1-2/) | the **UVM** row of the bench's **Identity** section (`project.uvm_version`: 1.2 by default, 1.1d available). On the benches of this series it changes nothing in the generated code — the generator reads it for the back-door register test; the simulator's own UVM library is what runs |
| 24 | [Register Access through the Back Door](https://cluelogic.com/2014/09/uvm-tutorial-for-candy-lovers-register-access-through-the-back-door/) | the **Register model** section's back-door rows (`backdoor_root`, the register test's door); not walked through in this series |
| 25 | [Using a C-Model](https://cluelogic.com/2015/02/uvm-tutorial-for-candy-lovers-using-a-c-model/) | part 1, step 10: the scoreboard's **Predictor** row |
| 26 | [Sequence Arbitration](https://cluelogic.com/2015/04/uvm-tutorial-for-candy-lovers-sequence-arbitration/) | no key; a sequencer of your own would replace the generated one |
| 27 | [Message Verbosity](https://cluelogic.com/2015/05/uvm-tutorial-for-candy-lovers-reporting-verbosity/) | a run-time matter (`+UVM_VERBOSITY`); the generated code reports at the levels it documents |
| 28 | [Message Logging](https://cluelogic.com/2015/05/uvm-tutorial-for-candy-lovers-message-logging/) | a run-time matter; with a **Regression** block the generated Makefile keeps one log per run, and the diagram shows their verdicts |
| 29 | [Backdoor HDL Path](https://cluelogic.com/2015/12/uvm-tutorial-for-candy-lovers-29-backdoor-hdl-path/) | UVM's register layer, unchanged: the HDL paths belong to the register model, which is yours |
| 30 | [Back of the Back Door](https://cluelogic.com/2015/12/uvm-tutorial-for-candy-lovers-back-of-the-back-door/) | as post 29 |
| 31 | [Provides Responses?](https://cluelogic.com/2016/03/uvm-tutorial-for-candy-lovers-provides-responses/) | part 3, step 6: the generated driver completes the request item (no separate response); the adapter's `new_additional` section is where the flag would be set |
| 32 | [Using randc](https://cluelogic.com/2016/04/uvm-tutorial-for-candy-lovers-using-randc/) | no key (a port is `rand` or not); yours, in the item's `class_item_additional` section |
| 33 | [Defining do_print](https://cluelogic.com/2016/05/uvm-tutorial-for-candy-lovers-defining-do_print/) | no counterpart: the generated `do_print` is a fixed stub, with no marked section; `convert2string` is generated and is what the bench's messages use |
| 34 | [Component Override](https://cluelogic.com/2016/06/uvm-tutorial-for-candy-lovers-component-override/) | yours, in a test's `build_phase_additional` section — the generated components are created through the factory; not tried in this series |
| 35 | [Defining do_record](https://cluelogic.com/2016/07/uvm-tutorial-for-candy-lovers-defining-do_record/) | no counterpart |
| 36 | [Register Callbacks](https://cluelogic.com/2016/08/uvm-tutorial-for-candy-lovers-register-callbacks/) | UVM's register layer, unchanged: a callback is attached to a register of the model, which is yours |

### The register posts (9, 16, 17, 24, 29, 30, 36)

QuickUVM connects a register model to a bench — the **Register model** section
of the Properties panel writes `register_model:`, and the generator then writes
the adapter's skeleton, the predictor, their wiring in the environment and a
register test. The register model itself (the `uvm_reg` classes), the adapter's
two conversion functions and what the driver must do to return read data are UVM
you write by hand. [Part 3](tutorial-candy-lovers-3-registers.md) walks through
post 9 that way and shows every hand-written line; the later register posts are
about UVM's register layer as such, and apply to its model unchanged.

## How the series is kept true

- Each YAML listing in the parts is compared, in `npm run test:e2e` (scenario
  18), with what the extension's own mutations write for that step
  (`scripts/candy-benches.mjs`); each bench is generated with `quick-uvm` and its
  top is checked for undeclared signals.
- Each fragment of code a part shows for a marked section is tagged with its
  file and section; the same test fills the generated bench with it, so a
  fragment for a section the generator does not write fails the suite.
- The figures are captured from the extension's real webview on those same
  configurations (`npm run shots`).
- The designs are parsed by the backend in `python -m pytest backend/tests`.
- The three parts were read once by first-time readers that were not people:
  three small language-model agents, each given the documents, the figures
  and the fixture of one part and told to follow it as a student would — to
  write down what they would click before seeing what a step writes, to
  compare each figure with its text, to run the generator and edit the
  generated files as told (2 December 2026). What they tripped on and a check
  confirmed was corrected: a version number that read as the one to install,
  a backup file under another name, a predictor section to be replaced whole,
  numbers given without their meaning, two names for one choice, a word on
  the scoreboard's box that no step explained. They could not click.
- Every step of the three parts was then done in a VS Code window (VS Code in the
  browser, driven by a script that presses what the step names), with the extension
  0.3.0 installed from its release, the folders as the release has them, and quick-uvm
  1.13.0 (1 January 2027). After each step the file was compared with the step's listing;
  the sections were filled with the code shown here, and the bench was generated again over
  them. The listings, the file names and the refusal of part 1's step 10 were as
  written. What was corrected is how a part is started, how one goes inside an agent,
  and what "Before you start" now says about the window. The simulations were not run
  again for it.
- What none of this can do is run a simulator — see below.

## What was simulated

The extension has no simulator, and neither have its tests. The benches of this
series were simulated **by hand**, on several dates, and this section is the record
of it — not a claim that stays true by itself. QuickUVM is not released before
the series runs again on the generator that is to be released.

`npm run sim:candy -- <folder>` builds, for each bench, a folder ready to
simulate: the testbench `quick-uvm` generates for the tutorial's configuration,
the real RTL in place of the generated stub, and each marked section filled with
exactly the code the part shows for it. Those folders were run with
`bash simulate.sh` in each `tb/`:

| | |
|---|---|
| Simulator | Cadence Xcelium 25.09-s002 (`xrun -uvm`, its UVM 1.1d library) |
| Generator, date | quick-uvm 1.3.0, 29 November 2026 |
| Again, 1 December 2026 | the **quick-uvm 1.5.0** candidate, twice — QuickUVM `main` at `e474e3a` (1.4.0 plus [QuickUVM#147](https://github.com/arcadie-cracan/QuickUVM/pull/147)) and at `8ce22db` (plus [QuickUVM#148](https://github.com/arcadie-cracan/QuickUVM/pull/148)), released as 1.5.0 the same day with only its version and changelog changed: every test below gave the same result, with the same counts |
| Again, 20 December 2026 | the **quick-uvm 1.6.0** candidate — QuickUVM `main` at `d507e4b`, released as 1.6.0 the same day with only its version and changelog changed: every test below gave the same result, with the same counts. Two more benches were run for what that release fixed in generated code, each generated by the candidate and by 1.5.0: the bench's only scoreboard on its second agent, flat and packaged ([QuickUVM#137](https://github.com/arcadie-cracan/QuickUVM/issues/137): 1.5.0's output stops at elaboration with `*E,TYCMPAT`; the candidate's runs and compares, 6 of 6, with "expected = observed" written in the predictor), and nine constraints written with their `;`, a `}` or a trailing comment ([QuickUVM#131](https://github.com/arcadie-cracan/QuickUVM/issues/131): 1.5.0's output does not compile, five `*E,ILLPRI`; the candidate's compiles, runs to `$finish`, and twenty randomized items satisfy every constraint) |
| Again, 22 December 2026 | the **quick-uvm 1.7.0** candidate — QuickUVM `main` at `92f7489`, released as 1.7.0 the same day with only its version and changelog changed: every test below gave the same result, with the same counts (the fix of that release, [QuickUVM#132](https://github.com/arcadie-cracan/QuickUVM/issues/132), changes nothing in these benches: each sends one count). Four more benches were run for it, each generated by the candidate and by 1.6.0: tests of different counts that start the default sequence directly, through the automatic and through a declared virtual sequence, and a bench that consumes a VIP. The candidate's tests compared 7, 3, 100 (the default) and 9 (a test's own `set` over its 5) items, and 10 and 3 in the consumer; 1.6.0's output sent the first test's count in every test (7), and the VIP's 100 in the consumer |
| Again, 22 December 2026 | the **quick-uvm 1.8.0** candidate — QuickUVM `main` at `8e99755`, released as 1.8.0 the same day with only its version and changelog changed: every test below gave the same result, with the same counts. Of that release's two fixes, [QuickUVM#134](https://github.com/arcadie-cracan/QuickUVM/issues/134) changes only comments (part 3's driver and adapter; the sections the parts fill are the readers'), and [QuickUVM#145](https://github.com/arcadie-cracan/QuickUVM/issues/145) changes a subsystem top with boundary agents, which this series does not have. Six benches were run for #145, one generated by 1.7.0 as the control: 1.7.0's boundary agent drove at 7 ns and its test ended at 35 ns, before the blocks left reset at 45 ns; the candidate's boundary reset was released at 55 ns and the agent drove at 77 ns (at 67 ns on its block's reset with `block:`, also with every boundary agent on a block), and a VIP with a reset ran at the top (77 ns; 67 ns with `block:`) — 0 UVM errors in each |
| Again, 23 December 2026 | the **quick-uvm 1.9.0** candidate — QuickUVM `main` at `f8083a4`, released as 1.9.0 the same day with only its version and changelog changed: every test below gave the same result, with the same counts. That release refuses configurations that exited 0 and did not compile, or keys that changed nothing (its changelog lists them); none of these benches has one, and none has a list of clocks, an inout or only passive agents, where its generated files change |
| Again, 29 December 2026 | the **quick-uvm 1.10.0** candidate — QuickUVM `main` at `6ccc622`, released as 1.10.0 the same day with one more fix, in the monitor of a responder agent, which these benches do not have (1.10.0 generates them byte for byte as the candidate did): every test of steps 8 to 10 of part 1 and of parts 2 and 3 gave the same result, with the same counts. That release gives the driver, the monitor and the sequencer the agent's configuration object, and a test a section that runs once the configuration is filled in — what part 1's exercise (step 11) uses; the exercise was run on 1.10.0 itself the same day. Two variants its text mentions were run too: the slow test on `jb.gift_box` (49 compared), and the same three lines in part 2, on `jb1_cfg` and in `recipe_test` (9 compared by each scoreboard instead of 4: both streams are watched until the slower one ends) |

| Bench | Test | Result |
|---|---|---|
| part 1, the taster | `jelly_bean_taster_test` | passed — 101 transactions compared, 0 UVM errors or warnings |
| | `gift_box_test` | passed — 13 compared; the driver's log shows twelve beans in three runs of four, one flavour per run (bubble gum, bubble gum, blueberry in this run) |
| part 1, the prediction in C | `jelly_bean_taster_test`, `gift_box_test` | passed — 101 and 13 compared |
| part 1, the exercise | `jelly_bean_taster_test`, `gift_box_test` | passed — 101 and 13 compared, as without it |
| | `slow_tasting_test` | passed — 401 compared; it ends at 4065 ns, `jelly_bean_taster_test` at 1065 ns |
| part 2, the subsystem | `jelly_bean_taster_subsystem_test` | passed — 101 compared by each of the two scoreboards |
| | `recipe_test` | passed — 4 compared by each scoreboard; the drivers' log shows two beans on the first stream and three on the second, starting on the same clock |
| part 3, the registers | `jelly_bean_reg_taster_test` | passed — 46 accesses compared |
| | `recipe_reg_test` | passed — 52 compared; the three recipes read back 2 (yucky), 1, 1 (yummy) through the register model |
| | `reg_test` (generated) | ran UVM's reset and bit-bash sequences to the end, 0 UVM errors — which on this model shows that the plumbing runs, not more (part 3, step 7) |

Three things the simulator showed that generation could not:

- A constraint written as `(flavor == APPLE -> color != BLUE) && (…)` generates
  and does not compile (an implication is not an operand of `&&` in a constraint
  for this simulator). Part 1 writes the rule with `||` instead.
- Left as generated, part 1's prediction stops the run at the first transaction
  with `UVM_FATAL [UNFILLED_PREDICTOR]` — by design.
- Without the driver's section of part 3, the bench compiles, the scoreboard
  passes and every `read` of the register sequence returns 0: three
  `UVM_ERROR`s. The section is there because of that run.

Not simulated: any other simulator; anything beyond these tests (coverage
figures were not collected); what quick-uvm 1.6.0 newly REFUSES (a refusal has
no bench to run — `npm run test:e2e` asks the generator for each); this series'
own benches with the two-agent enumeration clash that part 2 describes — the
clash was compiled, before QuickUVM refused it, on a minimal two-agent bench,
where Xcelium refuses it (`*E,DUPIDN`).

What the series ran into in the generator is reported upstream, one issue per
finding (QuickUVM#129 … #136); the record on this side is
[`upstream-quickuvm-candy-findings.md`](upstream-quickuvm-candy-findings.md).
