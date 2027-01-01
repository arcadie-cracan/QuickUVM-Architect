# Candy Lovers, part 1 — the jelly-bean taster

*Part 1 of [a series](tutorial-candy-lovers.md) that rebuilds the verification
environment of ClueLogic's "UVM Tutorial for Candy Lovers" with QuickUVM and
QuickUVM Architect.*

The original series, by **Keisuke Shimizu**, teaches UVM on a design nobody has
to study first: a taster that is handed the recipe of a jelly bean and says
whether it likes it. Its first six posts write, class by class, a transaction, a
sequence library, a driver, a monitor, an agent, a coverage collector, a
scoreboard, an environment and a test. This part builds the same environment
**on the diagram**: every step below is a gesture in the extension and the YAML
that gesture writes; the UVM classes are generated from that YAML, and the steps
point at the generated file where the original shows the class.

| Original post | What it builds | Here |
|---|---|---|
| [1. Overview](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-overview/), [2. Recipe](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-recipe/) | the taster and the cast of components | steps 1, 2 |
| [3. Transactions and Sequences](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-transactions-and-sequences/) | the jelly-bean transaction, three sequences | steps 3, 4 |
| [4. Agent](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-agent/) | interface, driver, monitor, agent | step 2 |
| [5. Environment](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-environment/) | coverage, scoreboard, environment | steps 5, 6 |
| [6. Tasting](https://cluelogic.com/2011/07/uvm-tutorial-for-candy-lovers-tasting/) | the test, the top, the run | steps 7, 8 |
| [25. Using a C-Model](https://cluelogic.com/2015/02/uvm-tutorial-for-candy-lovers-using-a-c-model/) | the taste check in C | step 10 |
| [8. Configurations](https://cluelogic.com/2012/01/uvm-tutorial-for-candy-lovers-configurations/) | a setting that one test changes | step 11, an exercise (the post itself is part 2's) |

Read the original posts for the UVM itself — what a sequencer is, why a monitor
publishes through an analysis port. This document does not re-explain it. It
uses none of the original's text, figures or source code; what it takes from the
original is the design idea, and the names that are that idea — the taster, the
fields of a jelly bean and their values.

## The design

The fixture is
[`examples-candy/taster/jelly_bean_taster.sv`](../examples-candy/taster/jelly_bean_taster.sv),
written for this series. It is the original's taster in behaviour, with two
differences that the generated testbench asks for: plain ports instead of an
interface port (the interface belongs to the generated agent), and a reset.

| Signal | Direction | Meaning |
|---|---|---|
| `clk`, `rst_n` | in | clock and active-low reset |
| `flavor[2:0]` | in | 0 none, 1 apple, 2 blueberry, 3 bubble gum, 4 chocolate |
| `color[1:0]` | in | 0 red, 1 green, 2 blue |
| `sugar_free`, `sour` | in | two one-bit properties of the bean |
| `taste[1:0]` | out | 0 unknown (under reset), 1 yummy, 2 yucky |

On every clock the taster looks at the recipe on its inputs; one clock later
`taste` holds its verdict: a **sour chocolate** bean is yucky, everything else is
yummy. The colour and the sugar change nothing — they exist to be covered.

> **What is verified, and how.** The fixture parses with `svmodel`. The
> configuration these steps produce generates cleanly with `quick-uvm`.
> Every YAML listing below is compared with what the gestures write, in
> `npm run test:e2e` (scenario 18), which also generates the bench, lints the
> generated top and checks the generated files the steps name. "Generates" is
> not "simulates", so the bench was also **simulated**: with the code of step 9
> in its two marked sections it compiles and runs both tests without an error on
> Xcelium 25.09 — see ["What was simulated"](tutorial-candy-lovers.md#what-was-simulated). The steps were also done
> one by one in a VS Code window — see ["How the series is kept
> true"](tutorial-candy-lovers.md#how-the-series-is-kept-true).

> **About the figures.** They are captures of the extension's real webview, fed
> with a real `svmodel` run of the fixture and with the YAML of the step they
> illustrate (`npm run shots`). They are not captures of a VS Code window: the
> activity bar, the trees and the QuickPicks are not in them, and the
> **Actions** and **Properties** sections are shown where the side bar is.

---

## 0. Open the part's folder

With the extension and its two Python packages installed (the index says how:
[Before you start](tutorial-candy-lovers.md#before-you-start)), open the folder
`examples-candy/taster` in VS Code: **File > Open Folder…**. Its settings name
the top module, `jelly_bean_taster`.

Click **QuickUVM Architect** in the activity bar, at the left edge of the window. Two of its sections do the work:
**Actions** holds the buttons for what can be done now with what is selected, and
**Properties** shows and edits the selection itself. A button a step asks for
that is not there is under **Currently unavailable**, at the end of Actions, with
what it is waiting for.

---

## 1. The taster becomes the DUT

*Original: posts 1 and 4 — the device under test.*

1. In **Design Hierarchy**, click **"top module"**. The symbol of the top module,
   `jelly_bean_taster`, opens: one box, seven pins. (Clicking the name
   `jelly_bean_taster` under it shows the same module from the inside — its
   ports as flags around an empty interior. The steps below work there too; the
   figures show the symbol.)
2. In Actions, press **"Set as DUT"**. A list titled **"Set as DUT:
   jelly_bean_taster"** opens at the top of the window with what the extension
   proposes — the clock (`clk`) and the reset (`rst_n`, active low) — already
   ticked. Press Enter to confirm.

The file `jelly_bean_taster.quickuvm.yaml` appears next to the design:

<!-- listing: dut -->
```yaml
tests:
  - { name: jelly_bean_taster_test }
dut:
  name: jelly_bean_taster
  clock: clk
  reset: rst_n
reset:
  external: true
```

`reset: external: true` says that the generated testbench top drives the reset;
it is derived, not asked (the reset pin never belongs to an agent). The test
`jelly_bean_taster_test` comes with the new file. So do three things the
listing leaves out, because no step asks about them: a comment header, the
project's name (`project:`) and a clock of 10 ns (`clock:`). Step 8 shows the
file whole.

![The taster's symbol after "Set as DUT": clk and rst_n carry the clock and reset roles, the five data pins are still unmapped.](tutorial-shots/candy/1-01-set-as-dut.png)

---

## 2. One agent for the five data pins

*Original: post 4 — `jelly_bean_if`, the driver, the monitor, the agent.*

1. On the symbol, select the five data pins, Ctrl+clicking them in this order:
   `flavor`, `color`, `sugar_free`, `sour`, `taste`. (The agent's ports are
   written in the order of the selection; another order gives the same agent
   with its ports listed differently.)
2. Actions now offers **"Agent from selection (5)"**. Press it and name the
   agent **`jb`**.

The ports keep the DUT's directions: the four `inputs` of the taster are what
the agent **drives**, its output is what the agent **samples**.

<!-- listing: agent -->
```yaml
agents:
  - name: jb
    interface: jb_if
    sequence_item: jb_seq_item
    ports:
      inputs:
        - { name: flavor, width: 3 }
        - { name: color, width: 2 }
        - { name: sugar_free }
        - { name: sour }
      outputs:
        - { name: taste, width: 2, randomize: false }
```

![The symbol with the agent in place: the five data pins carry the colour of jb, and Properties counts 7/7 ports mapped.](tutorial-shots/candy/1-02-agent.png)

Those twelve lines are the whole of post 4. After step 8 the generated folder
holds its classes:

| The original writes | QuickUVM generates |
|---|---|
| the interface with its clocking blocks | `jb_if.sv` |
| the driver | `jb_driver.svh` |
| the monitor | `jb_monitor.svh` |
| the sequencer, the agent | `jb_sequencer.svh`, `jb_agent.svh` |

One detail of the original carries over without anybody writing it: its monitor
pairs the recipe seen on one clock edge with the taste seen on the next. The
generated monitor does the same — it samples the driven pins, waits one clock,
then samples `taste` — which fits this DUT's one clock of latency (the
scoreboard of step 5 passes on it in simulation).

---

## 3. The transaction: enumerations and constraints

*Original: post 3 — `jelly_bean_transaction`.*

The original's transaction has enumerated fields (a flavour, a colour, a taste)
and a constraint block. In QuickUVM the transaction is the agent's ports; the
enumerations and the constraints are properties of each port.

1. In Actions, press **"Open verification view"**. The testbench root shows
   the **DUT** and the **Env**, with the bench's test as a frame around the Env
   (step 7 comes back to it); double-click **Env**, then click the agent **jb**.
2. Properties lists the agent's **Ports (5)**, one line each. Click **`flavor`**
   to open it, then choose twice in **"+ add property…"**:
   - **Enum**, and in the box that opens:
     `NO_FLAVOR=0, APPLE=1, BLUEBERRY=2, BUBBLE_GUM=3, CHOCOLATE=4`
   - **Constraint**, and in the field that appears: `flavor != NO_FLAVOR`
3. The same under **`color`**:
   - **Enum**: `RED=0, GREEN=1, BLUE=2`
   - **Constraint**: `(flavor != APPLE || color != BLUE) && (flavor != BLUEBERRY || color == BLUE)`
4. And under **`taste`**:
   - **Enum**: `UNKNOWN=0, YUMMY=1, YUCKY=2`

(A field is written when you leave it or press Enter. Add **Enum** before
**Constraint**, although the panel shows them the other way round: the constraint
uses the enumeration's names, and the YAML keeps the keys in the order they were
entered. Everywhere in Properties, the **+** of a list adds to it, and the **×** on
a line deletes that line.)

<!-- listing: item -->
```yaml
    ports:
      inputs:
        - {
            name: flavor,
            width: 3,
            enum: { NO_FLAVOR: 0, APPLE: 1, BLUEBERRY: 2, BUBBLE_GUM: 3, CHOCOLATE: 4 },
            constraint: flavor != NO_FLAVOR
          }
        - {
            name: color,
            width: 2,
            enum: { RED: 0, GREEN: 1, BLUE: 2 },
            constraint: (flavor != APPLE || color != BLUE) && (flavor != BLUEBERRY || color == BLUE)
          }
        - { name: sugar_free }
        - { name: sour }
      outputs:
        - { name: taste, width: 2, randomize: false, enum: { UNKNOWN: 0, YUMMY: 1, YUCKY: 2 } }
```

The three rules are the original's — a bean always has a flavour, an apple bean
is never blue, a blueberry bean always is — stated as two expressions because a
constraint lives on a port here. A constraint may name other fields of the same
transaction, as the one on `color` does.

In the generated `jb_seq_item.svh` this becomes three `typedef enum`
(`flavor_e`, `color_e`, `taste_e`), four `rand` fields, a `taste` field that is
not random (it is the DUT's answer) and a constraint block with the two
expressions. The same file holds `do_copy`, `do_compare` and `convert2string` —
the subject of the original's post 15; the agent's **Seq item style** row
switches them for the field macros of post 14.

---

## 4. The sequences: one bean, a run, a gift box

*Original: post 3 — a sequence of one transaction, a sequence of transactions, a
sequence of sequences.*

Still with the agent `jb` selected, go to **Sequences (0)** at the bottom of its
properties. Its **+** asks for each of them:

1. **+** → name `one_bean` → kind **Random** → number of items `1`.
2. **+** → name `same_flavor_run` → kind **Directed** → number of
   items `4`.
3. **+** → name `gift_box` → kind **Nested (starts other
   sequences)**. A list of the agent's plain sequences appears, both ticked:
   untick `one_bean`, keep `same_flavor_run`, confirm.
4. The gift box should hold three runs. Under **`gift_box`**, press the **+** of
   **Steps (1)** twice, each time with `same_flavor_run`.

In the panel, afterwards, a sequence's count is the row **Items**, and each
kind carries a short gloss — "Directed (you write the body)".

<!-- listing: sequences -->
```yaml
    sequences:
      - { name: one_bean, count: 1 }
      - { name: same_flavor_run, kind: directed, count: 4 }
      - { name: gift_box, kind: nested, steps: [ same_flavor_run, same_flavor_run, same_flavor_run ] }
```

![Properties with the agent jb selected: the declared enumerations and constraints of its ports, and the three sequences of its library.](tutorial-shots/candy/1-03-agent-properties.png)

Each entry generates a class in a file of its name, next to the default
sequence `jb_seq` that every agent gets:

- `one_bean.svh` is complete: it sends one randomized bean.
- `gift_box.svh` is complete: it starts `same_flavor_run` three times, in order,
  on its own sequencer.
- `same_flavor_run.svh` is a **skeleton**. As generated it sends four beans, each
  randomized on its own. Holding the flavour across the run is the original's
  point, and it is code, not configuration: it goes into the `body` section of
  the generated file (step 9).

Two differences from the original, both deliberate limits of what a
configuration can say: the lengths are fixed (four beans, three runs) where the
original randomizes them, and the same-flavour rule is yours to write.

Sequence names share one namespace with every other generated class: the editor
refuses a name that is already a test, a virtual sequence, a scoreboard, another
agent's sequence or a generated class such as `jb_driver`.

Double-click the agent's box just under its name, on **«active agent»**, to go inside it:
the sequencer lists what can run on it. (On the name, a double click renames the agent; the
**active** pill at the bottom of a selected agent is a button that makes it passive.)

![Inside the agent: the sequencer with the default sequence and the three library sequences, the driver and the monitor on the two sides of the interface.](tutorial-shots/candy/1-04-inside-agent.png)

---

## 5. The scoreboard

*Original: post 5 — `jelly_bean_scoreboard` and its taste check.*

Go back to the **Env** level (the breadcrumb at the top left of the diagram). If
the configuration has been saved, the Env shows two dashed boxes: a scoreboard
`sbd` and a coverage collector. Nothing in the YAML mentions them — a
configuration without an `analysis:` block gets both from QuickUVM, on its first
agent, and the diagram draws what will be generated. A strip above the canvas
offers to write the two into the YAML as they are ("Write analysis"); leave it —
the gesture below does that and names the scoreboard.

In Actions, press **"Add scoreboard"** (it reads "Add scoreboard from jb" while
the agent is selected). There is one agent, so the
only question is the name: **`taste_sb`**.

<!-- listing: scoreboard -->
```yaml
analysis:
  scoreboards:
    - { name: taste_sb, source: jb }
  coverage: [ jb ]
```

The gesture wrote two entries, and `jb_cov` is no longer dashed. The name box
announces it and a message says why: declaring `analysis:`
ends the inference, so the collector QuickUVM had inferred on `jb` is declared
with the new scoreboard, which takes the place of the inferred `sbd`.

A scoreboard with a source and no monitor is **single-stream** (its box says
so): each transaction
the agent's monitor publishes carries the recipe *and* the taste, a predictor
computes the taste the recipe should have, a comparator compares. The generated
files are `jelly_bean_taster_scoreboard.svh`, `…_predictor.svh`,
`…_comparator.svh` and `…_reference_model.svh`. The last one holds the rule —
the original's check function — and is a seam you fill in (step 9).

---

## 6. The coverage model

*Original: post 5 — `jelly_bean_fc_subscriber`: four coverpoints and their cross.*

Click the **`jb_cov`** box. Properties shows **Coverpoints (0)** and says
"routing only — no covergroup content is generated": the YAML entry is a bare
agent name, which connects the collector and describes no covergroup. (QuickUVM
then writes a default one, a coverpoint per field of the transaction — `taste`
included.)

1. Press the **+** of **Coverpoints**, tick `flavor`, `color`, `sugar_free` and
   `sour`, and confirm. The entry becomes a model of its own.
2. Press the **+** of **Crosses**, tick all four, and confirm.

<!-- listing: coverage -->
```yaml
  coverage:
    [
      {
          agent: jb,
          coverpoints:
            [
              { field: flavor, bins: [] },
              { field: color, bins: [] },
              { field: sugar_free, bins: [] },
              { field: sour, bins: [] }
            ],
          crosses: [ [ flavor, color, sugar_free, sour ] ]
        }
    ]
```

![Properties with the collector selected: the four coverpoints and the cross flavor × color × sugar_free × sour.](tutorial-shots/candy/1-06-coverage-model.png)

In the generated `jb_cov.svh` the covergroup now has exactly the four
coverpoints declared (the default one on `taste` is gone) and
`flavor_x_color_x_sugar_free_x_sour`. Like the original's, this cross cannot
reach 100 %: the constraints of step 3 forbid some of its bins (a bean without a
flavour, a blue apple). Excluding them is an `ignore_bins` clause on the cross,
which the editor does not author — it is typed in the YAML, and the editor works
around it.

![Inside the Env after steps 5 and 6: the agent with its sequence library, the scoreboard taste_sb and the collector jb_cov, both fed by the agent's analysis port.](tutorial-shots/candy/1-05-env.png)

The wires of this figure are the original's `connect_phase`: in the generated
`jelly_bean_taster_env.svh` the agent's analysis port is connected to the
scoreboard and to the collector, and nothing else is.

---

## 7. A test that tastes a gift box

*Original: post 6 — `jelly_bean_test`.*

The tests belong to the testbench, not to its Env: click **`jelly_bean_taster (tb)`**,
the first name of the breadcrumb at the top left of the diagram. Properties is headed
**jelly_bean_taster**, labelled **Testbench**.

1. The **+** of **Tests** → name **`gift_box_test`**.
2. The new test is open: in its **Sequence** row pick **`jb.gift_box`**.

<!-- listing: final -->
```yaml
tests:
  - { name: jelly_bean_taster_test }
  - { name: gift_box_test, sequence: { agent: jb, name: gift_box } }
```

![The Tests section: jelly_bean_taster_test runs the default sequence, gift_box_test runs jb.gift_box.](tutorial-shots/candy/1-07-tests.png)

The bench now has two tests: `jelly_bean_taster_test` runs the default sequence
`jb_seq` (a hundred random beans), `gift_box_test` runs the gift box. Each is a
class in a file of its name; both raise and drop the objection around their
sequence, which is all the original's test does in its run phase.

3. Click **`gift_box_test`** in **Verification Hierarchy**, under **Tests**.

![The testbench root with gift_box_test: a frame around the Env, the sequence gift_box beside it, started on the agent's sequencer, and the DUT outside the frame.](tutorial-shots/candy/1-08-test-in-diagram.png)

The diagram draws the test as a frame around the **Env**, because the test is what
creates the environment; the DUT is a module, outside it. Inside the frame is the
sequence the test starts, with an arrow to the sequencer it runs on. The arrow next
to the test's name changes to the other test, which starts `jb_seq` on the same sequencer.
One test runs in a simulation (step 8 says how it is chosen), so one is drawn; which
one you look at changes nothing in the configuration.

A test's **Items** is the number of beans `jb_seq` sends when that test runs
it: `jelly_bean_taster_test` leaves it empty, so a hundred. The row of
`gift_box_test` is closed, with a note: that test runs a library sequence, not
the default one, so it has no use for a count (quick-uvm refuses one there) —
the gift box's length is its own sequences' counts, set in step 4.

What the original's test does besides — replacing the transaction with a
sugar-free variant through a factory override — has no key in the configuration.
The generated code creates its items and components through the factory
(`type_id::create`), which is what an override needs; the place for one is the
`build_phase_additional` section of the generated test. It was not tried in
this series.

---

## 8. Generate the testbench

Press **"Generate testbench"** in Actions (the ▷ button in its title bar does
the same). The extension runs `quick-uvm generate` and writes the testbench into
`tb/`.

Where each of the original's classes went:

| The original's class or module | Generated file |
|---|---|
| `jelly_bean_transaction` | `jb_seq_item.svh` |
| the three sequences | `one_bean.svh`, `same_flavor_run.svh`, `gift_box.svh` (and the default `jb_seq.svh`) |
| `jelly_bean_if` | `jb_if.sv` |
| sequencer, driver, monitor, agent | `jb_sequencer.svh`, `jb_driver.svh`, `jb_monitor.svh`, `jb_agent.svh` (and the agent's configuration object, `jb_cfg.svh`) |
| `jelly_bean_fc_subscriber` | `jb_cov.svh` |
| `jelly_bean_scoreboard` and its subscriber | `jelly_bean_taster_scoreboard.svh`, `…_predictor.svh`, `…_comparator.svh`, `…_reference_model.svh` |
| `jelly_bean_env` | `jelly_bean_taster_env.svh` (and `…_env_cfg.svh`) |
| `jelly_bean_test` | `jelly_bean_taster_base_test.svh`, `jelly_bean_taster_test.svh`, `gift_box_test.svh` |
| the `top` module | `tb_top.sv`, `clkgen.sv` |
| the package | `jelly_bean_taster_tb_pkg.sv`, with the filelists `pkg.f` and `run.f` |

One more file, `quickuvm_sections.json`, is the generator's own record of what it wrote
in the marked sections of step 9. Keep it with the bench: it is how quick-uvm tells a
section you edited from one you did not.

`tb/jelly_bean_taster.sv` is a stub of the DUT that the generator writes so that
the bench compiles on its own; to simulate, the real `jelly_bean_taster.sv` is
copied over it.

> **The copy stays.** A later "Generate testbench" leaves a design copied over
> the stub alone: the generator recognises a file that is no longer its stub,
> lists it as kept and generates the rest of the bench around it. (Delete the
> file to get the stub back.) So the copy is made once, and its place among
> the steps does not matter. The marked sections are a different matter — those
> the generator merges: what you wrote in them is kept, the code around them
> follows the configuration.

The whole configuration, as the seven steps leave it:

<!-- listing: final -->
```yaml
# QuickUVM configuration — created by QuickUVM Architect, editable by hand too.
# The extension keeps the comments and the fields it does not know.
project:
  name: jelly_bean_taster

clock:
  period: 10
  unit: ns

tests:
  - { name: jelly_bean_taster_test }
  - { name: gift_box_test, sequence: { agent: jb, name: gift_box } }
dut:
  name: jelly_bean_taster
  clock: clk
  reset: rst_n
reset:
  external: true
agents:
  - name: jb
    interface: jb_if
    sequence_item: jb_seq_item
    ports:
      inputs:
        - {
            name: flavor,
            width: 3,
            enum: { NO_FLAVOR: 0, APPLE: 1, BLUEBERRY: 2, BUBBLE_GUM: 3, CHOCOLATE: 4 },
            constraint: flavor != NO_FLAVOR
          }
        - {
            name: color,
            width: 2,
            enum: { RED: 0, GREEN: 1, BLUE: 2 },
            constraint: (flavor != APPLE || color != BLUE) && (flavor != BLUEBERRY || color == BLUE)
          }
        - { name: sugar_free }
        - { name: sour }
      outputs:
        - { name: taste, width: 2, randomize: false, enum: { UNKNOWN: 0, YUMMY: 1, YUCKY: 2 } }
    sequences:
      - { name: one_bean, count: 1 }
      - { name: same_flavor_run, kind: directed, count: 4 }
      - { name: gift_box, kind: nested, steps: [ same_flavor_run, same_flavor_run, same_flavor_run ] }
analysis:
  scoreboards:
    - { name: taste_sb, source: jb }
  coverage:
    [
      {
          agent: jb,
          coverpoints:
            [
              { field: flavor, bins: [] },
              { field: color, bins: [] },
              { field: sugar_free, bins: [] },
              { field: sour, bins: [] }
            ],
          crosses: [ [ flavor, color, sugar_free, sour ] ]
        }
    ]
```

It is the extension's own formatting: a long entry becomes a flow collection
broken over several lines. It can be reformatted by hand — the extension edits
around what it finds.

---

## 9. The two things left to write

A configuration says which components exist and how they are connected. Two
pieces of this bench are **behaviour**, and the generator leaves a marked
section for each. A section between `// pragma quickuvm custom <name> begin` and
`… end` is yours: it survives every later "Generate testbench".

**The taste rule** — `tb/jelly_bean_taster_reference_model.svh`, section
`prediction_logic`. The function receives the observed transaction and returns
the expected one. As generated, the section ends the simulation with
`UVM_FATAL [UNFILLED_PREDICTOR]`: an empty prediction would compare what was
observed with itself and report a pass. Replace the whole section body with the
rule:

<!-- seam: jelly_bean_taster_reference_model.svh:prediction_logic -->
```systemverilog
  // pragma quickuvm custom prediction_logic begin
  extr.taste = (extr.flavor == CHOCOLATE && extr.sour) ? YUCKY : YUMMY;
  // pragma quickuvm custom prediction_logic end
```

**The run of one flavour** — `tb/same_flavor_run.svh`, section `body`. Replace the
generated loop with one that picks a flavour and keeps it:

<!-- seam: same_flavor_run.svh:body -->
```systemverilog
    // pragma quickuvm custom body begin
    begin
      flavor_e run_flavor;
      // the first bean of the run decides its flavour ...
      start_item(tr);
      if (!tr.randomize()) `uvm_fatal("SAME_FLAVOR_RUN", "randomization failed")
      run_flavor = tr.flavor;
      finish_item(tr);
      // ... and the rest of the run keeps it
      repeat (count - 1) begin
        start_item(tr);
        if (!(tr.randomize() with { flavor == run_flavor; }))
          `uvm_fatal("SAME_FLAVOR_RUN", "randomization failed")
        finish_item(tr);
      end
    end
    // pragma quickuvm custom body end
```

To run the bench: from `tb/`, with the real `jelly_bean_taster.sv` copied over
the stub,

```
xrun -uvm -access +rwc -top tb_top -f run.f +UVM_TESTNAME=gift_box_test
```

(Xcelium; the generated `run.f` is its file list.) The extension has no
simulator, and `npm run test:e2e` only checks that the bench *generates*. The
bench with exactly these two sections was run by hand:
`jelly_bean_taster_test` compares 101 transactions and `gift_box_test` 13, all
passing, and the log of the gift box shows its three runs of one flavour each —
["What was simulated"](tutorial-candy-lovers.md#what-was-simulated). With the prediction left as generated, the run
stops at the first transaction with the `UNFILLED_PREDICTOR` fatal.

---

## 10. A variation: the taste rule in C

*Original: post 25 — the check moved into a C function, called through DPI.*

Click the scoreboard **`taste_sb`**. In its properties choose **Predictor** in
**"+ add property…"** and set it to **C (DPI bridge)**.

<!-- listing: cmodel -->
```yaml
    - { name: taste_sb, source: jb, reference_model: { language: c } }
```

A bench generated with this setting has one more file,
`tb/jelly_bean_taster_reference_model.c` — a C function that receives the fields
of the transaction as scalars and writes the expected ones through pointers —
listed in `run.f`; `…_reference_model.svh` becomes the bridge that calls it.

> **On a bench that is already generated, "Generate testbench" is refused after
> this change**, and rightly: the existing `…_reference_model.svh` has your rule
> of step 9 in its `prediction_logic` section, and the bridge that would replace
> it has no such section. quick-uvm does not overwrite a file when a marked
> section the user wrote would be lost. The window says "quick-uvm failed (code 1)",
> and the **Problems** panel (**View > Problems**) has the reason: "Potential loss of hand
> edits in tb\jelly_bean_taster_reference_model.svh", section "prediction_logic". (A
> refused run writes nothing: the bench is exactly as it was.) Keep the rule
> elsewhere if you want it,
> delete `tb/jelly_bean_taster_reference_model.svh`, and generate again. (A
> section you never edited is no obstacle: quick-uvm simply replaces the
> file — since 1.4.0; 1.3.0 refused that case too.
> Going back to SystemVerilog needs no such step; the `.c` file is left behind,
> no longer listed.) The rule of step 9 is then written in the C file's
`reference_model` section instead:

<!-- seam: jelly_bean_taster_reference_model.c:reference_model -->
```c
  // pragma quickuvm custom reference_model begin
  *taste = (flavor == 4 && sour) ? 2 : 1;
  // pragma quickuvm custom reference_model end
```

The C function receives the fields as numbers — the values of step 3's
enumerations: flavour 4 is `CHOCOLATE`, taste 2 is `YUCKY`, 1 is `YUMMY`.

(As generated, that section answers 0 — `UNKNOWN` — for every bean, so an
unwritten C model fails by mismatching, not with the `UNFILLED_PREDICTOR` fatal
of the SystemVerilog one. With the line above both tests pass in simulation —
the real `jelly_bean_taster.sv` is still in place of the stub, which this
generation left alone.)

The choice is offered only where QuickUVM can honour it: on the bench's **only**
scoreboard, single-stream, with fields of at most 64 bits. Elsewhere the row is
disabled and says why (part 2's bench has two scoreboards, and shows it).

Set the Predictor back to SystemVerilog to return to the listing of step 8. After the
next "Generate testbench", write the taste rule of step 9 in `prediction_logic` again:
the file you deleted took it along, and the new one has the generated placeholder.

---

## 11. Exercise: a setting of your own, changed by one test

*After the original's post 8 — a configuration object carries what a test
chooses. Part 2 shows the generated ones; here you add a field to one.*

`jelly_bean_taster_test` hands the taster a new bean on every clock. The task: a
second test in which the taster gets **three idle clocks between two beans**, with
the same sequence and without a change in how the other tests run.

The number of idle clocks is a property of how this bench drives the DUT, not of a
bean, so its place is the agent's **configuration object**. The test writes it, the
driver reads it, and each needs one marked section of a generated file.

First the test. As in step 7, press the **+** of **Tests** and name it
**`slow_tasting_test`**; leave its **Sequence** row alone, so it starts the default
sequence, as `jelly_bean_taster_test` does. Then **"Generate testbench"**: the
sections you filled in step 9 stay as they are.

<!-- listing: slow -->
```yaml
tests:
  - { name: jelly_bean_taster_test }
  - { name: gift_box_test, sequence: { agent: jb, name: gift_box } }
  - { name: slow_tasting_test }
```

Now find these three places in `tb/`, and write one line in each. (With the agent or
the test selected in the diagram, **"Open the configuration"** in **Actions** opens the
first and the third; try to find them yourself first.)

1. **`jb_cfg.svh`** — the agent's configuration. Which section is for fields of your
   own? Declare `idle_cycles` there, with the default that leaves the other tests as
   they were.
2. **`jb_driver.svh`** — the driver has a member `cfg`, the same object. Which of its
   sections runs once per bean, after the bean was on the pins for a clock? Wait
   there.
3. **`slow_tasting_test.svh`** — `env_cfg` holds the configuration of each agent
   (`env_cfg.jb_cfg`). The test has a section before `super.build_phase(phase)` and
   one after it. In which of them does `env_cfg` exist?

Then run `jelly_bean_taster_test` and `slow_tasting_test`, and compare in their logs
the time at which each ends and the number of transactions the scoreboard compared.

<details>
<summary>The three lines, and what the runs show</summary>

`tb/jb_cfg.svh`:

<!-- seam: jb_cfg.svh:config_var_additional -->
```systemverilog
  // pragma quickuvm custom config_var_additional begin
  int unsigned idle_cycles = 0;  // clocks between two beans
  // pragma quickuvm custom config_var_additional end
```

`tb/jb_driver.svh`:

<!-- seam: jb_driver.svh:drive_item_additional -->
```systemverilog
    // pragma quickuvm custom drive_item_additional begin
    repeat (cfg.idle_cycles) @vif.cb1;
    // pragma quickuvm custom drive_item_additional end
```

`tb/slow_tasting_test.svh`:

<!-- seam: slow_tasting_test.svh:config_additional -->
```systemverilog
    // pragma quickuvm custom config_additional begin
    env_cfg.jb_cfg.idle_cycles = 3;
    // pragma quickuvm custom config_additional end
```

- **Why the section after `super.build_phase`**: the base test creates `env_cfg`
  there. Before it the handle is null, and the assignment would stop the simulation.
  The environment is created there too, but it is not built yet — UVM runs a child's
  `build_phase` after its parent's — so every component reads the value the test left.
- **Why only one test is slower**: each simulation runs one test and creates its own
  configuration, with the default 0. `repeat (0)` waits for nothing.
- **What the two logs say** (Xcelium 25.09): `jelly_bean_taster_test` ends at 1065 ns
  with 101 transactions compared, as before the exercise; `slow_tasting_test` ends at
  4065 ns with 401.
- **Why the scoreboard compares four times as many transactions**, although
  the sequence sends the same hundred beans: the generated monitor takes a
  transaction on every clock, and a bean now stays on the pins for four. The taster
  tastes it four times, and so does the prediction.
- **Why the driver is told and not the sequence**: the sequence says *what* is sent.
  Any sequence of the library runs at the pace the test chose — try giving
  `slow_tasting_test` the sequence `jb.gift_box`: its twelve beans give 49
  transactions, where `gift_box_test` has 13.

</details>

---

## Checklist

- [ ] The taster opened from the hierarchy and set as DUT (no YAML typed).
- [ ] One agent, `jb`, on the five data pins.
- [ ] Three enumerations and two constraints on its ports.
- [ ] Three sequences in its library: random, directed, nested.
- [ ] A single-stream scoreboard, with the inferred collector kept.
- [ ] A coverage model with four coverpoints and their cross.
- [ ] A second test that runs the nested sequence.
- [ ] `quick-uvm generate` clean; the files of step 8 in `tb/`.
- [ ] The exercise: one field, read by the driver, changed by one test.

Next: [part 2 — two tasters, a virtual sequence](tutorial-candy-lovers-2-subsystem.md).
