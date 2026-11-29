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

## About the original, and what was reused

The text and the figures of the original posts are © ClueLogic, LLC, and the
site states no licence for them; nothing of them is reproduced here. The
original's source code is published at
[github.com/cluelogic/uvm-tutorial-for-candy-lovers](https://github.com/cluelogic/uvm-tutorial-for-candy-lovers),
its files under the MIT licence; none of it is copied either. What this series
takes from the original is its **idea and its facts** — a taster that dislikes
sour chocolate, the fields of a jelly bean and their legal combinations, which
components the environment has — and it says so at each step, with a link to the
post. The designs under `examples-candy/` were written for this series (plain
ports and a reset, where the original's taster takes an interface), and so was
every line of prose.

## Every post, and where it went

"Generated" means: QuickUVM writes that UVM for you, and the named file is where
to read it. "Yours" means a marked section of a generated file (a *pragma*
section, kept across regenerations) or a file of your own.

| # | Post | With QuickUVM / Architect |
|---|---|---|
| 1 | [Overview](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-overview/) | part 1, step 1 |
| 2 | [Recipe](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-recipe/) | part 1, steps 2–4: the agent's ports are the transaction |
| 3 | [Transactions and Sequences](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-transactions-and-sequences/) | part 1, steps 3 (port Enum / Constraint) and 4 (the sequence library) |
| 4 | [Agent](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-agent/) | part 1, step 2; generated: `<agent>_if.sv`, `_driver`, `_monitor`, `_sequencer`, `_agent` |
| 5 | [Environment](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-environment/) | part 1, steps 5 (scoreboard) and 6 (coverage model); generated: `<dut>_env.svh` |
| 6 | [Tasting](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-tasting/) | part 1, steps 7–8; generated: the tests, `tb_top.sv`. The sugar-free override: yours, in the test's `build_phase_additional` section |
| 7 | [Virtual Sequence](https://cluelogic.com/2012/01/uvm-tutorial-for-candy-lovers-virtual-sequence/) | part 2, steps 1–4 |
| 8 | [Configurations](https://cluelogic.com/2012/01/uvm-tutorial-for-candy-lovers-configurations/) | part 2, steps 5–6; generated: `<agent>_cfg.svh`, `<dut>_env_cfg.svh` |
| 9 | [Register Abstraction](https://cluelogic.com/2012/10/uvm-tutorial-for-candy-lovers-register-abstraction/) | not in this series yet — see below |
| 10 | [Inside Candy Factory](https://cluelogic.com/2012/11/uvm-tutorial-for-candy-lovers-10-inside-candy-factory/) | generated: every component and item is created through the factory (`type_id::create`) |
| 11 | [Sequence Item Port](https://cluelogic.com/2012/11/uvm-tutorial-for-candy-lovers-sequence-item-port/) | generated: `<agent>_agent.svh` connects the driver to the sequencer; the dashed wire inside the agent on the diagram |
| 12 | [Analysis Port](https://cluelogic.com/2012/11/uvm-tutorial-for-candy-lovers-analysis-port/) | generated: the monitor's `ap`, connected in `<dut>_env.svh`; the wires of the Env on the diagram |
| 13 | [Configuration Database](https://cluelogic.com/2012/11/uvm-tutorial-for-candy-lovers-configuration-database/) | generated: `tb_top.sv` sets the virtual interfaces, the base test the configuration objects |
| 14 | [Field Macros](https://cluelogic.com/2012/12/uvm-tutorial-for-candy-lovers-field-macros/) | the agent's **Seq item style** row: `field_macros` |
| 15 | ["Do" Hooks](https://cluelogic.com/2013/01/uvm-tutorial-for-candy-lovers-do-hooks/) | the default item style (`manual`): `do_copy`, `do_compare`, `convert2string` generated in `<agent>_seq_item.svh` |
| 16 | [Register Access Methods](https://cluelogic.com/2013/02/uvm-tutorial-for-candy-lovers-register-access-methods/) | UVM register layer — see post 9 |
| 17 | [Register Read Demystified](https://cluelogic.com/2013/09/uvm-tutorial-for-candy-lovers-register-read-demystified/) | UVM register layer — see post 9 |
| 18 | [Configuration Database Revisited](https://cluelogic.com/2013/12/uvm-tutorial-for-candy-lovers-configuration-database-revisited/) | as post 13 |
| 19 | [Analysis FIFO](https://cluelogic.com/2014/02/uvm-tutorial-for-candy-lovers-analysis-fifo/) | part 2, step 5; generated: every comparator pairs two analysis FIFOs. A scoreboard with a **Monitor** compares two agents' streams |
| 20 | [TLM 1](https://cluelogic.com/2014/04/uvm-tutorial-for-candy-lovers-tlm1/) | no counterpart: the generated environment uses analysis ports and the sequencer–driver port only |
| 21 | [TLM 1 Example](https://cluelogic.com/2014/04/uvm-tutorial-for-candy-lovers-tlm-1-example/) | no counterpart |
| 22 | [Phasing](https://cluelogic.com/2014/08/uvm-tutorial-for-candy-lovers-phasing/) | generated: the phases of every component; the tests raise and drop the objection |
| 23 | [Jelly Bean Taster in UVM 1.2](https://cluelogic.com/2014/09/uvm-tutorial-for-candy-lovers-uvm1-2/) | the **UVM** row of the bench's **Identity** section (1.2 by default, 1.1d available) |
| 24 | [Register Access through the Back Door](https://cluelogic.com/2014/09/uvm-tutorial-for-candy-lovers-register-access-through-the-back-door/) | UVM register layer — see post 9 |
| 25 | [Using a C-Model](https://cluelogic.com/2015/02/uvm-tutorial-for-candy-lovers-using-a-c-model/) | part 1, step 10: the scoreboard's **Predictor** row |
| 26 | [Sequence Arbitration](https://cluelogic.com/2015/04/uvm-tutorial-for-candy-lovers-sequence-arbitration/) | no key; a sequencer of your own would replace the generated one |
| 27 | [Message Verbosity](https://cluelogic.com/2015/05/uvm-tutorial-for-candy-lovers-reporting-verbosity/) | a run-time matter (`+UVM_VERBOSITY`); the generated code reports at the levels it documents |
| 28 | [Message Logging](https://cluelogic.com/2015/05/uvm-tutorial-for-candy-lovers-message-logging/) | a run-time matter; with a **Regression** block the generated Makefile keeps one log per run, and the diagram shows their verdicts |
| 29 | [Backdoor HDL Path](https://cluelogic.com/2015/12/uvm-tutorial-for-candy-lovers-29-backdoor-hdl-path/) | UVM register layer — see post 9 |
| 30 | [Back of the Back Door](https://cluelogic.com/2015/12/uvm-tutorial-for-candy-lovers-back-of-the-back-door/) | UVM register layer — see post 9 |
| 31 | [Provides Responses?](https://cluelogic.com/2016/03/uvm-tutorial-for-candy-lovers-provides-responses/) | yours: the generated register adapter's `new_additional` section |
| 32 | [Using randc](https://cluelogic.com/2016/04/uvm-tutorial-for-candy-lovers-using-randc/) | no key (a port is `rand` or not); yours, in the item's `class_item_additional` section |
| 33 | [Defining do_print](https://cluelogic.com/2016/05/uvm-tutorial-for-candy-lovers-defining-do_print/) | yours: the generated `do_print` is a stub; `field_macros` gives printing for free |
| 34 | [Component Override](https://cluelogic.com/2016/06/uvm-tutorial-for-candy-lovers-component-override/) | yours, in a test's `build_phase_additional` section — the generated components are factory-created, so an override takes |
| 35 | [Defining do_record](https://cluelogic.com/2016/07/uvm-tutorial-for-candy-lovers-defining-do_record/) | no counterpart |
| 36 | [Register Callbacks](https://cluelogic.com/2016/08/uvm-tutorial-for-candy-lovers-register-callbacks/) | UVM register layer — see post 9 |

### The register posts (9, 16, 17, 24, 29, 30, 36)

QuickUVM connects a register model to a bench — the **Register model** section
of the Properties panel writes `register_model:`, and the generator then writes
the adapter's skeleton, the predictor, their wiring in the environment and a
register test. The register model itself (the `uvm_reg` classes), the adapter's
two conversion functions and whatever the driver must do to return read data are
UVM you write by hand. A part 3 that walks through it on a taster with registers
is planned; it needs a simulator to be written honestly, because almost
everything in it is hand-written code.

## How the series is kept true

- Each YAML listing in the parts is compared, in `npm run test:e2e` (scenario
  18), with what the extension's own mutations write for that step
  (`scripts/candy-benches.mjs`); each bench is generated with `quick-uvm` and its
  top is checked for undeclared signals.
- The figures are captured from the extension's real webview on those same
  configurations (`npm run shots`).
- The designs are parsed by the backend in `python -m pytest backend/tests`.
- **Nothing was simulated.** Where a part shows SystemVerilog for a marked
  section, it says that the fragment was not compiled.
