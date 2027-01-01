# Candy Lovers, part 2 — two tasters and a virtual sequence

*Part 2 of [a series](tutorial-candy-lovers.md) that rebuilds the verification
environment of ClueLogic's "UVM Tutorial for Candy Lovers" (by **Keisuke
Shimizu**) with QuickUVM and QuickUVM Architect. [Part 1](tutorial-candy-lovers-1-taster.md)
built the bench of one taster.*

The original goes on to taste two flavours at once: a subsystem with two
jelly-bean interfaces, an agent on each, and a *virtual sequence* that starts a
sequence on both sequencers. Then it gives the environment configuration objects,
so that a test can decide which agents and checkers exist. This part builds that
bench on the diagram.

| Original post | What it builds | Here |
|---|---|---|
| [7. Virtual Sequence](https://cluelogic.com/2012/01/uvm-tutorial-for-candy-lovers-virtual-sequence/) | two agents, a sequence that coordinates them | steps 1–4 |
| [8. Configurations](https://cluelogic.com/2012/01/uvm-tutorial-for-candy-lovers-configurations/) | which agents, scoreboards and collectors are built | steps 5, 6 |
| [19. Analysis FIFO](https://cluelogic.com/2014/02/uvm-tutorial-for-candy-lovers-analysis-fifo/) | streams buffered in front of a comparison | step 5 (a pointer) |

## The design

[`examples-candy/subsystem/jelly_bean_taster_subsystem.sv`](../examples-candy/subsystem/jelly_bean_taster_subsystem.sv)
instantiates the taster of part 1 twice (`u_taster1`, `u_taster2`). The two share
the clock and the reset; each has its own five data ports, with the prefixes
`jb1_` and `jb2_`.

> **What is verified, and how.** As in part 1: the fixture parses with `svmodel`,
> the configuration generates cleanly with `quick-uvm`, every YAML listing
> is compared with what the gestures write and the generated files the steps name
> are checked (`npm run test:e2e`, scenario 18). The bench was also
> **simulated**: with the two sections of step 7 filled it runs both tests
> without an error on Xcelium 25.09 — see ["What was simulated"](tutorial-candy-lovers.md#what-was-simulated). The steps were also done
> one by one in a VS Code window — see ["How the series is kept
> true"](tutorial-candy-lovers.md#how-the-series-is-kept-true). The figures are captures of
> the real webview (`npm run shots`).

---

## 0. Open the part's folder

With the extension and its two Python packages installed (the index says how:
[Before you start](tutorial-candy-lovers.md#before-you-start)), open the folder
`examples-candy/subsystem` in VS Code: **File > Open Folder…**. Its settings
name the top module, `jelly_bean_taster_subsystem`.

---

## 1. The subsystem becomes the DUT

1. In **Design Hierarchy**, click `jelly_bean_taster_subsystem`. A module with
   instances opens as a **schematic**: the two tasters, the twelve ports of the
   subsystem as flags on the two sides.
2. With nothing selected, press **"Set as DUT"** in Actions and confirm `clk`
   and `rst_n` (as in part 1's step 1: the list comes ticked, press Enter). The new file,
   `jelly_bean_taster_subsystem.quickuvm.yaml`, comes as in part 1 with a first
   test — `jelly_bean_taster_subsystem_test` — and `reset: external: true`.

![The subsystem's schematic after "Set as DUT": the two tasters, the subsystem's ports as flags, and the proposal strip above the canvas.](tutorial-shots/candy/2-01-subsystem.png)

---

## 2. An agent for each stream

A strip above the canvas now proposes `Agent "jb1" from 4 pins jb1_*` and the
same for `jb2`. **Dismiss it**: it groups pins by the name up to the last
underscore, so `jb1_sugar_free` — whose last underscore is in the middle of
"sugar_free" — is not in its group, and the proposed agents would leave one pin
of each stream unmapped. (The strip comes back after the first agent, offering
`jb2` alone: dismiss it again.)

1. In **Design Hierarchy**, click **"top module"**: the symbol of the subsystem,
   one box with all its pins.
2. Select the five pins of the first stream, Ctrl+clicking them in this order
   — `jb1_flavor`, `jb1_color`, `jb1_sugar_free`, `jb1_sour`, `jb1_taste` — and
   press **"Agent from selection (5)"**; name the agent **`jb1`**.
3. The same for the five `jb2_*` pins: agent **`jb2`**.

<!-- listing: agents -->
```yaml
agents:
  - name: jb1
    interface: jb1_if
    sequence_item: jb1_seq_item
    ports:
      inputs:
        - { name: jb1_flavor, width: 3 }
        - { name: jb1_color, width: 2 }
        - { name: jb1_sugar_free }
        - { name: jb1_sour }
      outputs:
        - { name: jb1_taste, width: 2, randomize: false }
  - name: jb2
    interface: jb2_if
    sequence_item: jb2_seq_item
    ports:
      inputs:
        - { name: jb2_flavor, width: 3 }
        - { name: jb2_color, width: 2 }
        - { name: jb2_sugar_free }
        - { name: jb2_sour }
      outputs:
        - { name: jb2_taste, width: 2, randomize: false }
```

The original instantiates one agent class twice. Here the two agents are two
entries, and two sets of generated classes (`jb1_driver.svh`, `jb2_driver.svh`,
…): an agent is named after the DUT ports it is bound to.

> **Why this part has no enumerations.** The enumerations of part 1 could be
> typed on these ports too, but the names of their values would have to differ
> between the two agents (`JB1_APPLE`, `JB2_APPLE`, …): QuickUVM writes both
> agents' `typedef enum` into one package, where a value name can exist once —
> and refuses a configuration in which two of them share one ("enum value name
> 'APPLE' is declared twice in one package"). Architect stops it earlier: the
> Enum field of the second port refuses a name the first one has, and a clash
> typed in the YAML is an error on both agents. This part leaves the fields as
> plain numbers. (The rule is the language's: a minimal bench of that shape,
> generated before QuickUVM checked it, was refused by Xcelium 25.09 with
> `*E,DUPIDN`, identifier previously declared —
> [QuickUVM#130](https://github.com/arcadie-cracan/QuickUVM/issues/130).)

---

## 3. A sequence for each stream

In Actions, press **"Open verification view"**; double-click **Env**, and select the agent
**jb1**. (Once the file is saved, a strip above the canvas offers to write into
the YAML the components QuickUVM infers — the scoreboard and the collector it
adds by itself while the file has no `analysis:` block, part 1's step 5; leave
it — step 5 declares them.) In
the agent's properties, with the **+** of **Sequences (0)**:

1. **+** → name `two_beans` → kind **Random** → number of items `2`.

Select **jb2**:

2. **+** → name `three_beans` → kind **Random** → number of items `3`.

<!-- listing: sequences -->
```yaml
    sequences:
      - { name: two_beans, count: 2 }
```

(that under `jb1`, and `- { name: three_beans, count: 3 }` under `jb2`). The two sequences could
not both be called `beans`: each becomes a class of that name, whichever agent
runs it, and the editor refuses the second one.

---

## 4. The virtual sequence, and a test that runs it

*Original: post 7.*

Click an empty spot of the canvas. In Actions, press **"Add virtual
sequence"**:

1. name → **`recipe_vseq`**;
2. agents to coordinate → both `jb1` and `jb2` (they are ticked);
3. run mode → **Parallel (fork…join)**;
4. the sequence `jb1` runs → **`two_beans`**; the sequence `jb2` runs →
   **`three_beans`**. (This question is asked for an agent that has a library; the
   first choice is always its default sequence — `jb1_seq`, `jb2_seq`: the
   random sequence every agent gets, part 1's step 4.)

Then go to the testbench level (the first name of the breadcrumb) and, in Properties,
press the **+** of **Tests**, name it **`recipe_test`**, and pick **`recipe_vseq`** in
its **Vseq** row.

<!-- listing: vseq -->
```yaml
virtual_sequences:
  - name: recipe_vseq
    mode: parallel
    body:
      - { agent: jb1, sequence: two_beans }
      - { agent: jb2, sequence: three_beans }
```

<!-- listing: vseq -->
```yaml
tests:
  - { name: jelly_bean_taster_subsystem_test }
  - { name: recipe_test, vseq: recipe_vseq }
```

![The Tests section of the subsystem's bench: recipe_test runs recipe_vseq.](tutorial-shots/candy/2-03-tests.png)

The generated `recipe_vseq.svh` creates one `two_beans` and one `three_beans` and
starts them inside a `fork … join`, each on its agent's sequencer;
`recipe_test.svh` starts the virtual sequence. Its **Items** row is closed,
with a note: the virtual sequence starts library sequences only, so the test has
no use for a count (quick-uvm refuses one there) — the recipe's lengths are its
sequences' counts, set in step 3.

Where the original keeps the two sequencer handles in the virtual sequence
itself (its author prefers that to a virtual sequencer, in a reply under the
post), QuickUVM generates a virtual sequencer that holds them — `jelly_bean_taster_subsystem_virtual_sequencer.svh` —
and the environment hands it each agent's sequencer. On the diagram it is the
dashed box in the Env, with a line to each agent it coordinates.

A test runs a virtual sequence **or** one library sequence, never both: picking
one in a test's row clears the other.

> **What changed for the first test.** Before this step the bench had two agents
> and no virtual sequence, and for that shape QuickUVM generates one on its own —
> each agent's default sequence, in parallel — and runs it in every test.
> Declaring `recipe_vseq` ends that: `jelly_bean_taster_subsystem_test` now runs
> the default sequence of the first agent only. Give it a virtual sequence of its
> own if both streams should move in it.

The diagram shows the difference. Click **`recipe_test`** in **Verification
Hierarchy**, under **Tests**:

![The testbench root with recipe_test: the frame of the test around the Env, recipe_vseq started on the virtual sequencer, both agents in bold.](tutorial-shots/candy/2-04-test-in-diagram.png)

`recipe_vseq` starts on the virtual sequencer, and both agents are in bold in the
Env's list: both get stimulus. Now choose `jelly_bean_taster_subsystem_test` with the
arrow next to the test's name: `jb1_seq` starts on `jb1.sqr`, and `jb2` is grey, listed under
"no stimulus".

---

## 5. A scoreboard and a collector for each stream

*Original: post 8 — `has_jb_sb1`, `has_jb_sb2`, and the coverage switch of each
agent.*

At the **Env** level, with nothing selected:

1. **"Add scoreboard"** → predicted from **`jb1`** → compared against **None —
   single-stream** → name **`taste1_sb`**.
2. **"Add scoreboard"** → **`jb2`** → **None — single-stream** → **`taste2_sb`**.
3. **"Add coverage collector"**. It asks nothing: `jb2` is the only agent without one.

The first gesture declares `analysis:`, so it keeps what QuickUVM had inferred —
the collector on `jb1` — and replaces the inferred scoreboard, as in part 1.

![Inside the Env: the two agents, the virtual sequencer on their left with a line to each, and a scoreboard and a coverage collector for each stream.](tutorial-shots/candy/2-02-env.png)

With two scoreboards the generated files carry the scoreboard's name:
`jelly_bean_taster_subsystem_taste1_sb_reference_model.svh` and
`…_taste2_sb_reference_model.svh` each hold a `prediction_logic` section — the
taste rule of part 1, on that stream's fields.

Each generated comparator buffers the expected and the observed transactions in
two analysis FIFOs and pairs them as they arrive — the structure the original
builds by hand in its post 19 (`…_taste1_sb_comparator.svh`).

Select `taste2_sb` and choose **Predictor** in **"+ add property…"**: the row is disabled,
and a note says that C is not available on a bench with several scoreboards. That is the
limit mentioned at the end of part 1.

---

## 6. Configuration: what the original's switches became

*Original: post 8.*

The original adds two configuration classes so that a test can choose what the
environment builds. Here those choices are the configuration itself — a
component exists because it is in the YAML — and the classes are generated:

| The original's switch | Here | On the diagram |
|---|---|---|
| `has_jb_agent1`, `has_jb_agent2` | an entry under `agents:` | the agent exists, or is deleted |
| `active` (active or passive agent) | the agent's `active` key | the **Role** row of the agent, and the pill on its selected box |
| `has_jb_fc_sub` | an entry under `analysis.coverage` | the collector box |
| `has_jb_sb1`, `has_jb_sb2` | an entry under `analysis.scoreboards` | the scoreboard box |
| the virtual interface handle | set by the generated `tb_top.sv` | — |

The generated classes are `jb1_cfg.svh` and `jb2_cfg.svh` (the active / passive
setting and the virtual interface of one agent) and
`jelly_bean_taster_subsystem_env_cfg.svh`, which holds both. The base test
creates them; the environment and the agents read them — the mechanics of the
original's posts 13 and 18. They also have room for settings of your own, which a
test changes for itself:
[part 1, step 11](tutorial-candy-lovers-1-taster.md#11-exercise-a-setting-of-your-own-changed-by-one-test)
is an exercise on that. The same three lines work here, on `jb1_cfg` or `jb2_cfg`.

One consequence is checked for you rather than left to a run: an agent made
passive has no sequencer, so a virtual-sequence step or a test's Sequence on it
is refused by QuickUVM at "Generate testbench".

---

## 7. Generate the testbench

**"Generate testbench"** in Actions. The configuration, as the steps leave it:

<!-- listing: final -->
```yaml
# QuickUVM configuration — created by QuickUVM Architect, editable by hand too.
# The extension keeps the comments and the fields it does not know.
project:
  name: jelly_bean_taster_subsystem

clock:
  period: 10
  unit: ns

tests:
  - { name: jelly_bean_taster_subsystem_test }
  - { name: recipe_test, vseq: recipe_vseq }
dut:
  name: jelly_bean_taster_subsystem
  clock: clk
  reset: rst_n
reset:
  external: true
agents:
  - name: jb1
    interface: jb1_if
    sequence_item: jb1_seq_item
    ports:
      inputs:
        - { name: jb1_flavor, width: 3 }
        - { name: jb1_color, width: 2 }
        - { name: jb1_sugar_free }
        - { name: jb1_sour }
      outputs:
        - { name: jb1_taste, width: 2, randomize: false }
    sequences:
      - { name: two_beans, count: 2 }
  - name: jb2
    interface: jb2_if
    sequence_item: jb2_seq_item
    ports:
      inputs:
        - { name: jb2_flavor, width: 3 }
        - { name: jb2_color, width: 2 }
        - { name: jb2_sugar_free }
        - { name: jb2_sour }
      outputs:
        - { name: jb2_taste, width: 2, randomize: false }
    sequences:
      - { name: three_beans, count: 3 }
virtual_sequences:
  - name: recipe_vseq
    mode: parallel
    body:
      - { agent: jb1, sequence: two_beans }
      - { agent: jb2, sequence: three_beans }
analysis:
  scoreboards:
    - { name: taste1_sb, source: jb1 }
    - { name: taste2_sb, source: jb2 }
  coverage: [ jb1, jb2 ]
```

As in part 1 (step 9), the two `prediction_logic` sections are yours to write
before the bench can pass: as generated, each stops the simulation with
`UVM_FATAL [UNFILLED_PREDICTOR]`. Replace the whole body of each section. This
part has no enumerations, so the rule is written with the numbers of part 1's
enumerations — flavour 4 is chocolate, taste 2 is yucky, 1 is yummy. In
`tb/jelly_bean_taster_subsystem_taste1_sb_reference_model.svh`:

<!-- seam: jelly_bean_taster_subsystem_taste1_sb_reference_model.svh:prediction_logic -->
```systemverilog
  // pragma quickuvm custom prediction_logic begin
  extr.jb1_taste = (extr.jb1_flavor == 3'd4 && extr.jb1_sour) ? 2'd2 : 2'd1;
  // pragma quickuvm custom prediction_logic end
```

and in `tb/jelly_bean_taster_subsystem_taste2_sb_reference_model.svh`:

<!-- seam: jelly_bean_taster_subsystem_taste2_sb_reference_model.svh:prediction_logic -->
```systemverilog
  // pragma quickuvm custom prediction_logic begin
  extr.jb2_taste = (extr.jb2_flavor == 3'd4 && extr.jb2_sour) ? 2'd2 : 2'd1;
  // pragma quickuvm custom prediction_logic end
```

To run the bench, the subsystem needs both its sources: copy the real
`jelly_bean_taster_subsystem.sv` over the generated stub **and**
`jelly_bean_taster.sv` next to it in `tb/` (the generated `run.f` searches that
folder for the modules it has not been given). As in part 1, a later "Generate
testbench" leaves both copies alone. Then, from `tb/`:

```
xrun -uvm -access +rwc -top tb_top -f run.f +UVM_TESTNAME=recipe_test
```

Run that way, both tests pass: in `recipe_test` each scoreboard compares the
transactions of its stream while the two sequences run side by side —
["What was simulated"](tutorial-candy-lovers.md#what-was-simulated).

---

## Checklist

- [ ] The subsystem opened as a schematic and set as DUT.
- [ ] Two agents, `jb1` and `jb2`, five pins each.
- [ ] One library sequence on each agent.
- [ ] A parallel virtual sequence over both, and a test that runs it.
- [ ] A scoreboard and a coverage collector for each stream.
- [ ] `quick-uvm generate` clean.

Back to [the series](tutorial-candy-lovers.md).
