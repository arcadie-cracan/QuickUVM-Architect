# Candy Lovers, part 3 — the taster with registers

*Part 3 of [a series](tutorial-candy-lovers.md) that rebuilds the verification
environment of ClueLogic's "UVM Tutorial for Candy Lovers" (by **Keisuke
Shimizu**) with QuickUVM and QuickUVM Architect. Parts
[1](tutorial-candy-lovers-1-taster.md) and
[2](tutorial-candy-lovers-2-subsystem.md) built benches whose UVM is generated
almost entirely.*

The original's ninth post gives the taster two registers — a RECIPE that is
written, a TASTE that is read — and introduces UVM's register layer: a register
model, an adapter that turns register operations into bus transactions, a
predictor that keeps the model in step with the bus. Several later posts go
deeper into that layer.

This part is different from the first two, and says so up front: **most of a
register bench is UVM that nobody can generate for you.** QuickUVM connects a
register model to a bench; the model itself, and the two functions that know
your bus, are code. The steps below show exactly where the line is.

| Original post | Subject | Here |
|---|---|---|
| [9. Register Abstraction](https://cluelogic.com/2012/10/uvm-tutorial-for-candy-lovers-register-abstraction/) | the registers, the model, the adapter, the predictor, a register sequence | all steps |
| [16. Register Access Methods](https://cluelogic.com/2013/02/uvm-tutorial-for-candy-lovers-register-access-methods/), [17. Register Read Demystified](https://cluelogic.com/2013/09/uvm-tutorial-for-candy-lovers-register-read-demystified/) | what `write`, `read`, `mirror` do, and the path of a read | step 6 (the read data), step 7 (the generated register test) |
| [31. Provides Responses?](https://cluelogic.com/2016/03/uvm-tutorial-for-candy-lovers-provides-responses/) | how read data returns to the register layer | step 6 |

Who writes what:

| | Written by |
|---|---|
| the bus agent, its interface, driver, monitor | generated (steps 1–2) |
| the adapter class, the predictor, their wiring in the environment, the creation of the model in the base test | generated (step 3) |
| a register test with UVM's built-in sequences | generated (step 3) |
| **the register model** (`uvm_reg` classes) | **you** — [`ral/taster_reg_pkg.sv`](../examples-candy/registers/ral/taster_reg_pkg.sv) |
| **the adapter's two conversions**, **the driver's read data** | **you** — marked sections (step 6) |
| **a register sequence** and the line that starts it | **you** — the same package, and a marked section (step 6) |

## The design

[`examples-candy/registers/jelly_bean_reg_taster.sv`](../examples-candy/registers/jelly_bean_reg_taster.sv),
written for this series:

| Signal | Direction | Meaning |
|---|---|---|
| `clk`, `rst_n` | in | clock and active-low reset |
| `req` | in | this clock carries an access |
| `we` | in | 1: write RECIPE; 0: read TASTE |
| `flavor[2:0]`, `color[1:0]`, `sugar_free`, `sour` | in | the write data: a recipe |
| `taste[1:0]` | out | the read data, one clock after a read; 0 otherwise |

| Register | Address | Access | Fields |
|---|---|---|---|
| RECIPE | 0 | write-only | `[2:0]` flavor, `[4:3]` color, `[5]` sugar_free, `[6]` sour |
| TASTE | 1 | read-only | `[1:0]` taste: 1 yummy, 2 yucky — the verdict on the last recipe written |

The register layout is the original's. Its bus is not: the original adds a
command with three values; this design has a request strobe and a write flag, so
that the generated monitor can publish only the clocks that carry an access.
Like the original's, the design has no address input — one register can be
written, the other read — and the adapter (step 6) is where that is said.

> **What is verified, and how.** As in the other parts, the fixture parses, the
> configuration generates with `quick-uvm` and the listings are held to
> what the gestures write (`npm run test:e2e`, scenario 18). Unlike a generated
> bench, this one stands on hand-written code, so it was also **simulated**: the
> bench of this part, with the code shown below in its marked sections and the
> register model of `ral/`, compiles and runs its three tests without an error
> on Xcelium 25.09 — see ["What was simulated"](tutorial-candy-lovers.md#what-was-simulated). The steps were also done
> one by one in a VS Code window — see ["How the series is kept
> true"](tutorial-candy-lovers.md#how-the-series-is-kept-true).

---

## 0. Open the part's folder

With the extension and its two Python packages installed (the index says how:
[Before you start](tutorial-candy-lovers.md#before-you-start)), open the folder
`examples-candy/registers` in VS Code: **File > Open Folder…**. Its settings
name the top module, `jelly_bean_reg_taster`, and read the design from the `.sv` files at its top level
only (`quickuvm.sourceGlob`): `ral/taster_reg_pkg.sv` is testbench code — it
imports `uvm_pkg` — and must not be parsed as part of the design.

---

## 1. The DUT and the bus agent

1. In **Design Hierarchy**, click **"top module"** — the symbol of
   `jelly_bean_reg_taster`; press **"Set as DUT"** and confirm `clk` and `rst_n`
   (as in part 1's step 1: the list comes ticked, press Enter). The new file comes with a first
   test, `jelly_bean_reg_taster_test`.
2. Select the seven data pins, Ctrl+clicking them in this order — `req`, `we`,
   `flavor`, `color`, `sugar_free`, `sour`, `taste` — and press **"Agent from
   selection (7)"**; name it **`bus`**.

![The register taster's symbol with the bus agent on its seven data pins.](tutorial-shots/candy/3-01-bus-agent.png)

---

## 2. Publish accesses, not clocks

In Actions, press **"Open verification view"**; double-click **Env**, select the agent
**bus**. In Properties, choose **Emit when** in **"+ add property…"** (the keys used less
often) and, in its list — it offers the agent's one-bit ports —
choose **`req`**.

<!-- listing: agent -->
```yaml
agents:
  - name: bus
    interface: bus_if
    sequence_item: bus_seq_item
    ports:
      inputs:
        - { name: req }
        - { name: we }
        - { name: flavor, width: 3 }
        - { name: color, width: 2 }
        - { name: sugar_free }
        - { name: sour }
      outputs:
        - { name: taste, width: 2, randomize: false }
    emit_when: req
```

Without it the generated monitor publishes a transaction on every clock, and
everything downstream — the predictor of the register model first of all — would
see an "access" on idle clocks too. With it, `bus_monitor.svh` publishes
`if (tr.req)`.

---

## 3. The register model

*Original: post 9.*

Go to the testbench level (the first name of the breadcrumb at the top left of the
diagram): with nothing selected there, Properties shows the bench (its header says
**jelly_bean_reg_taster**, **Testbench**). The line
**Register model** (UVM's register abstraction layer, RAL) says "none". Press
its **+**:

1. RAL package → **`taster_reg_pkg`**
2. `uvm_reg_block` class → **`taster_reg_block`** (the row **Reg block**
   afterwards)

(The bus agent is not asked: there is one.)

<!-- listing: ral -->
```yaml
register_model:
  package: taster_reg_pkg
  block: taster_reg_block
  bus_agent: bus
```

![The register model after the gesture: the package, the block and the bus agent, with the rows for the built-in register tests, register coverage and the back door.](tutorial-shots/candy/3-03-register-model.png)

Those two names are a promise: a package called `taster_reg_pkg` with a class
`taster_reg_block` will be compiled with the bench. It exists —
[`ral/taster_reg_pkg.sv`](../examples-candy/registers/ral/taster_reg_pkg.sv) —
and it is ordinary hand-written UVM: `recipe_reg` with its four write-only
fields, `taste_reg` with one read-only, volatile field, and `taster_reg_block`,
which creates both and maps them at addresses 0 and 1. Read it next to the
original's post 9; the classes do the same job.

What the three lines of YAML add to the generated bench is the rest of that
post:

| The original writes | QuickUVM generates |
|---|---|
| the adapter class | `reg_adapter.svh` — a skeleton: `reg2bus` and `bus2reg` are marked sections (step 6) |
| the predictor | a `uvm_reg_predictor` in `jelly_bean_reg_taster_env.svh` |
| in the environment's connect phase: the map's sequencer and adapter, auto-prediction off, the predictor's map and adapter, the agent's analysis port into the predictor | the same five lines, in `jelly_bean_reg_taster_env.svh` |
| the base test building the model and handing it to the environment | `jelly_bean_reg_taster_base_test.svh` creates `taster_reg_block`, calls `build()` and `lock_model()` |
| — | `jelly_bean_reg_taster_reg_test.svh`: a test `reg_test` that runs UVM's `uvm_reg_hw_reset_seq` and `uvm_reg_bit_bash_seq` on the model, with the data-path scoreboard switched off (on this model they have little to compare — step 7) |

The other rows of the **Register model** section edit the rest of the block:
**CSR tests** (a test per built-in UVM register sequence), **Reg coverage**, and
the back door — **Backdoor root**, the HDL path of the registers, and **Reg test
door** (the original's posts 24, 29 and 30).

---

## 4. The scoreboard

At the **Env** level, **"Add scoreboard"** → name **`taste_sb`**. As in part 1, the
gesture also declares the coverage collector QuickUVM had inferred on `bus` (and
the strip that offers to "Write analysis" is left alone).

<!-- listing: scoreboard -->
```yaml
analysis:
  scoreboards:
    - { name: taste_sb, source: bus }
  coverage: [ bus ]
```

This scoreboard checks the bus, on every test that is not `reg_test` —
including the default test's hundred random items, about half of which carry a
request. Its rule needs memory now (the taste read is the verdict on the *last
recipe written*); step 6 shows it. The register model does not replace it: on
this design the model has nothing of its own to compare (a write-only register
and a volatile one), so the checks of a register test are the ones its sequence
makes.

---

## 5. A test for the register sequence

The testbench level, nothing selected → the **+** of **Tests** → **`recipe_reg_test`**.

<!-- listing: final -->
```yaml
tests:
  - { name: jelly_bean_reg_taster_test }
  - { name: recipe_reg_test }
```

A register sequence is not one of the agent's sequences — it runs on the
register model, not on a sequencer — so the test has no Sequence to pick. What
it starts is written in its own marked section (step 6).

Press **"Generate testbench"**. The whole configuration:

<!-- listing: final -->
```yaml
# QuickUVM configuration — created by QuickUVM Architect, editable by hand too.
# The extension keeps the comments and the fields it does not know.
project:
  name: jelly_bean_reg_taster

clock:
  period: 10
  unit: ns

tests:
  - { name: jelly_bean_reg_taster_test }
  - { name: recipe_reg_test }
dut:
  name: jelly_bean_reg_taster
  clock: clk
  reset: rst_n
reset:
  external: true
agents:
  - name: bus
    interface: bus_if
    sequence_item: bus_seq_item
    ports:
      inputs:
        - { name: req }
        - { name: we }
        - { name: flavor, width: 3 }
        - { name: color, width: 2 }
        - { name: sugar_free }
        - { name: sour }
      outputs:
        - { name: taste, width: 2, randomize: false }
    emit_when: req
register_model:
  package: taster_reg_pkg
  block: taster_reg_block
  bus_agent: bus
analysis:
  scoreboards:
    - { name: taste_sb, source: bus }
  coverage: [ bus ]
```

![Inside the Env of the register bench: the bus agent, the scoreboard taste_sb and the coverage collector.](tutorial-shots/candy/3-02-env.png)

---

## 6. The code that is yours

Five marked sections, in four generated files. Each block below is a whole
section, its two marker lines included: replace everything the generated file
has from the `begin` line to the `end` line (its placeholder comments too). A
section survives every later "Generate testbench".

**The adapter** — `tb/reg_adapter.svh`. A register operation becomes one bus
transaction, and back. This is the original's `reg2bus` / `bus2reg`, for this
bus:

<!-- seam: reg_adapter.svh:reg2bus -->
```systemverilog
    // pragma quickuvm custom reg2bus begin
    // every register operation is one access; RECIPE is written, TASTE is read
    tr.req = 1'b1;
    tr.we  = (rw.kind == UVM_WRITE);
    {tr.sour, tr.sugar_free, tr.color, tr.flavor} = rw.data[6:0];
    // pragma quickuvm custom reg2bus end
```

<!-- seam: reg_adapter.svh:bus2reg -->
```systemverilog
    // pragma quickuvm custom bus2reg begin
    // the design has no address: a write is RECIPE (0), a read is TASTE (1)
    rw.kind   = tr.we ? UVM_WRITE : UVM_READ;
    rw.addr   = tr.we ? 'h0 : 'h1;
    rw.data   = tr.we ? {tr.sour, tr.sugar_free, tr.color, tr.flavor} : tr.taste;
    rw.status = UVM_IS_OK;
    // pragma quickuvm custom bus2reg end
```

**The driver's read data** — `tb/bus_driver.svh`. The generated driver puts an
item on the pins for one clock and is done; it never looks at the DUT's outputs.
A register read needs its data back in the very item the register layer sent
(the adapter reads it there — the original's posts 17 and 31). The generated
section says so in a comment, with an example over this agent's outputs; the
timing of a read is the protocol's, so the code is yours. This design answers a
read one clock later, so:

<!-- seam: bus_driver.svh:drive_item_additional -->
```systemverilog
    // pragma quickuvm custom drive_item_additional begin
    // an access lasts one clock: take the request away ...
    vif.cb1.req <= 1'b0;
    // ... and a read gets its data one clock later, into the item it came with
    if (!tr.we) begin
      @vif.cb1;
      tr.taste = vif.cb1.taste;
    end
    // pragma quickuvm custom drive_item_additional end
```

Without this section the bench still compiles and the scoreboard still passes
(the monitor sees the real data); every `read` of the register sequence returns
0. That is how this was found, and why the generated comment is there
([QuickUVM#134](https://github.com/arcadie-cracan/QuickUVM/issues/134), since
quick-uvm 1.8.0).

**The bus's rule** — `tb/jelly_bean_reg_taster_reference_model.svh`. The taste of
part 1, with one bit of memory:

<!-- seam: jelly_bean_reg_taster_reference_model.svh:prediction_logic -->
```systemverilog
  // pragma quickuvm custom prediction_logic begin
  begin
    // the TASTE register, as the model knows it: kept between calls
    static logic [1:0] last_taste = 2'd0;
    if (extr.we) begin
      last_taste = (extr.flavor == 3'd4 && extr.sour) ? 2'd2 : 2'd1;
      extr.taste = 2'd0;        // a write shows nothing on `taste`
    end else begin
      extr.taste = last_taste;  // a read shows the TASTE register
    end
  end
  // pragma quickuvm custom prediction_logic end
```

**The register sequence** — it is in the package of the register model,
`recipe_reg_seq`: it writes three recipes to RECIPE and reads TASTE after each,
through the model (`write_reg`, `read_reg`), never touching a pin. The test
starts it — `tb/recipe_reg_test.svh`:

<!-- seam: recipe_reg_test.svh:run_phase_additional -->
```systemverilog
    // pragma quickuvm custom run_phase_additional begin
    begin
      recipe_reg_seq reg_seq = recipe_reg_seq::type_id::create("reg_seq");
      reg_seq.model = env_cfg.reg_model;
      reg_seq.start(null);
    end
    // pragma quickuvm custom run_phase_additional end
```

The section sits after the test's own sequence, so `recipe_reg_test` first sends
the default sequence's hundred random items and then the three recipes.

---

## 7. Compile and run

The register model's package is compiled **before** the generated file list —
the generated testbench package imports it. From `tb/`, with the real
`jelly_bean_reg_taster.sv` copied over the generated stub (a later "Generate
testbench" leaves the copy alone):

```
xrun -uvm -access +rwc -top tb_top ../ral/taster_reg_pkg.sv -f run.f +UVM_TESTNAME=recipe_reg_test
```

Three tests, each run by giving its name to `+UVM_TESTNAME=`:

- `jelly_bean_reg_taster_test` — a hundred random items; the scoreboard
  compares each one that carries a request.
- `recipe_reg_test` — the same, then the register sequence: sour chocolate reads
  back yucky, a green apple and a sugar-free chocolate read back yummy. The
  three comparisons are the sequence's own `if`.
- `reg_test` — generated: UVM's reset and bit-bash sequences on the register
  model, the scoreboard off. On this model it shows that the plumbing runs, not
  that the registers are right: RECIPE is write-only and TASTE is volatile, so
  the model never compares a value read back, and without an address the
  sequences' accesses land on whichever register the write flag selects.

The original's later register posts (16, 17, 24, 29, 30, 36) are about the
register layer itself — what each access method does to the model, the back
door, callbacks. That is UVM, unchanged by how the bench around it was made; the
model in `ral/` is the place to try them.

---

## Checklist

- [ ] The register taster set as DUT; one agent, `bus`, on its seven data pins.
- [ ] The monitor publishes on `req` only.
- [ ] A register model declared: package, block, bus agent.
- [ ] A scoreboard on the bus; a test for the register sequence.
- [ ] `quick-uvm generate` clean.
- [ ] Five marked sections filled; the package in `ral/` compiled first.

Back to [the series](tutorial-candy-lovers.md).
