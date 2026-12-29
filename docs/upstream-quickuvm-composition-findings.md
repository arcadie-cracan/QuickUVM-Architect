# Upstream note for QuickUVM — what a hybrid composition generates and does not say

*Written from QuickUVM Architect's side; observed on quick-uvm 1.3.0, 30 Nov
2026, by the adversarial review of Architect's "Create subenv" on a bench that
has agents of its own (QuickUVM-Architect#90). Filed upstream on 30 Nov 2026:
item 1 as [arcadie-cracan/QuickUVM#140](https://github.com/arcadie-cracan/QuickUVM/issues/140),
item 2 as [#141](https://github.com/arcadie-cracan/QuickUVM/issues/141) (a
test's `sequence:` / `vseq:` and the automatic-sequence settings),
[#142](https://github.com/arcadie-cracan/QuickUVM/issues/142) (the `from_vip`
agent) and [#143](https://github.com/arcadie-cracan/QuickUVM/issues/143) (the
`sim:` block) — the declared virtual sequence itself was already there, as
[#126](https://github.com/arcadie-cracan/QuickUVM/issues/126). **Items 3 and 4
are not filed.** Each item says how far it was taken: generated, compiled,
simulated.*

## Status — fixed in quick-uvm 1.4.0

[arcadie-cracan/QuickUVM#144](https://github.com/arcadie-cracan/QuickUVM/pull/144),
released in **quick-uvm 1.4.0** (30 Nov 2026), fixes items 1 and 2 by DOING
what the configuration says rather than refusing it: the top declares and
drives `clk` whenever it has boundary agents; a declared virtual sequence gets
its file; a test starts its own `vseq:` / `sequence:`; the two
automatic-sequence settings are read; a `from_vip` boundary agent is
referenced; `sim:` generates its files. Everything from "A hybrid
composition" down describes 1.3.0 and older, and is kept as the record of why
Architect's rules existed.

**What Architect does about it.** At first the rules followed the installed
generator's version (`generatorAtLeast(1, 4)`): `boundary-clock-undriven` and
the walls of `IGNORED_ON_COMPOSITION` (a virtual sequence, a test's own
sequence, the automatic-sequence settings, a VIP agent) stood on quick-uvm <
1.4.0 only, and scenario 21 was run against both generators. On 30 Nov
2026 the minimum supported quick-uvm became **1.4.0** (D29; **1.5.0** since 2
Dec 2026, D30; **1.6.0** since 20 Dec 2026, D31; **1.7.0** and then **1.8.0** since 22 Dec 2026, D32 and D33; **1.9.0** since 23 Dec 2026, D34; **1.10.0** since 29 Dec 2026, D38 — `MIN_GENERATOR` in `src/quickuvm.ts`; an older generator is
warned about and refused for "Generate testbench"), so both went:

- there is no `boundary-clock-undriven` finding; scenario 21 of
  `npm run test:e2e` asserts that the generated top declares the boundary
  agents' `clk` over clocked blocks (QuickUVM#140 fixed);
- the mutations write a virtual sequence, a test's own sequence, the
  automatic-sequence settings and a VIP agent on a composition, and the panel
  offers them; scenario 21 asserts that the generator renders each, with a control
  on an ordinary bench;
- the version machinery (`setGeneratorVersion` / `generatorAtLeast`, the
  host's probe, `config/full.generator`) stays for a future rule about a
  generator defect; an unknown version is judged as the minimum.

- What 1.4.0 REFUSES of the same things is Architect's to refuse or report
  (found by the adversarial review of the limit; each asked of 1.4.0 in
  scenario 21): a test left with nothing to start (`auto_virtual_sequences:
  false`, no boundary agent that sends), a declared virtual sequence named
  like another generated file, the top's clock unit against its clocked
  blocks', and a VIP agent whose interface takes a reset — the last also on a
  flat bench without a top-driven reset, and also for a VIP from an OLDER
  generator, which 1.4.0 let through ("is not judged") and which then hung;
  1.5.0 reads such a VIP's interface itself (QuickUVM#147).
- The panel says that a test naming its own sequence runs only that, and
  offers `<top>_vseq` in the Vseq row.

- The verification view draws a composition's virtual sequencer as the
  generator builds it: `<top>_vseq` for one active boundary agent or more,
  the declared virtual sequences beside it, nothing of it with
  `auto_virtual_sequences: false`. The ● ("not saved") badge is
  no longer declared for a composition's own agents, its `<top>_vseq`, a
  `from_vip` agent or a flat bench's automatic sequence (`vseq:<dut>_vseq`,
  not `vseq:auto`): the manifest names none of them, on 1.3.0 or 1.4.0.
- `replicas` on a packaged bench and a replicated block under `subenvs`
  (#125, refused by 1.4.0; 1.3.0 wrote a packaged env that does not compile)
  are refused by the mutations / reported (`replicas-packaged`), scenario 23.

**Not done, by decision:**

- A stale local copy of a VIP agent in the output folder (refused by 1.4.0 at
  `generate`, naming the file) is not known to Architect: knowing it means
  comparing the copy with the VIP's manifest, which the generator does
  authoritatively at the moment it matters.
- `resolve` on a composition reports what each test `starts`, and the top
  sequence's `mode`; `parseResolved` ignores both — `resolve` reads the disk,
  and the diagram and the panel follow the live text with the same rule.

One gap that the fix did not close, and that decided how useful a hybrid
composition over clocked blocks was: the boundary agents had **no reset** and
drove from the first clock edge, while the clocked blocks were held in theirs
— [arcadie-cracan/QuickUVM#145](https://github.com/arcadie-cracan/QuickUVM/issues/145),
**fixed in quick-uvm 1.8.0** (the minimum from 22 Dec 2026, D33): the top
generates `rst_n` for its boundary agents, released once every clocked block
is out of reset, and a boundary agent may take a block's clock and reset
instead (`block: <subenv>`). Simulated before the release (Xcelium 25.09):
1.7.0's boundary agent drove at 7 ns, before the blocks left reset at 45 ns;
1.8.0's drove at 77 ns (67 ns with `block:`).

A *hybrid composition* is a bench with `subenvs` (two or more blocks) **and**
agents of its own at the top (boundary agents, H2). Its top is a combinational
shell (`dut: {combinational: true, reset: ''}`); a clocked top is refused
(`clock 'clk' is not connected to the DUT`).

## 1. The boundary agents get no clock when every block is clocked

**Simulated** (Xcelium 25.09-s002). Filed as QuickUVM#140.

`templates/subenv_top.sv.j2` instantiates every boundary agent's interface on
`clk`:

```systemverilog
  // H2 — boundary (top-level) agent interfaces
  cmd_if cmd_if_inst (clk);
  rsp_if rsp_if_inst (clk);
```

and declares and drives `clk` in two cases only: no leaf is clocked (the
single-domain branch), or — under `multi_domain` — at least one leaf is **not**
clocked (`leaf_views | rejectattr('clocked') | list | length > 0`: the shared
cadence of the combinational leaves). With **every** leaf clocked, each leaf
has its own `<leaf>_clk` net and generator, and `clk` is declared nowhere.

Reproduction: a top with two boundary agents, two blocks, each block
`dut: {name: …, clock: clk, reset: rst_n}` with `reset: {external: true}` and
one agent. `quick-uvm generate` exits 0. In the generated `tb_top.sv` the only
uses of the bare `clk` are the two interface instances above; the declared nets
are `p1_clk`, `p1_rst_n`, `c1_clk`, `c1_rst_n`.

On the simulator:

| | result |
|---|---|
| elaboration | `xmelab: *W,CSINFI (./tb_top.sv,47|24): implicit wire has no fanin (tb_top.clk).` — a warning, not an error |
| at 1 µs | `tb_top.clk = 1'hz`, `tb_top.p1_clk = 1'h1` |
| at 5 ms | `tb_top.clk = 1'hz`; no `$finish`: the boundary drivers wait on `@(posedge clk)` inside the top sequence's `fork … join`, and the test never ends |

(The blocks' own scoreboards were switched off with `analysis: {}`: left
implicit, their stub predictors end the run at 65 ns with `UNFILLED_PREDICTOR`,
which hides the hang.)

With one combinational block among the clocked ones, or with all blocks
combinational, `logic clk;` and `clkgen ck (clk);` are generated and the bench
runs.

**A way out by hand, simulated too.** A marked section that comes before the
interfaces takes the declaration, and a regeneration keeps it (`72 unchanged`):

```systemverilog
  // pragma quickuvm custom reset_generator_p1_rst_n begin
  logic clk;                 // by hand: the boundary agents' clock
  clkgen #(10) ck (clk);
  initial begin
```

With it the same bench ends at 1065 ns, 0 errors. It needs a clocked block
with a reset (otherwise there is no such section above the interfaces).

**Suggested fix.** Declare and drive `clk` whenever `boundary_agents` is not
empty, whatever the leaves are — or give the boundary agents one of the
blocks' clocks, chosen in the configuration.

**What Architect did meanwhile.** The `boundary-clock-undriven` finding
(`boundaryClockUndriven` in `src/quickuvm.ts`): an error on the top's agents
when every composed block was a clocked leaf, silent when any block could not
be read or was itself a composition, and a line in the closing message of
"Create subenv". When 1.4.0 fixed it the finding was limited to the
generators before the fix, and it was removed when 1.4.0 became Architect's
minimum (30 Nov 2026); scenario 21 of `npm run test:e2e` now asserts that the
generated top declares the net.

## 2. What a composition's top accepts and leaves out

**Generated; read in the output.** Filed as QuickUVM#126 (the virtual
sequence, 28 Nov), #141, #142 and #143, each with the configurations that
reproduce it. None of these is refused, none is mentioned by `generate`:

| in the top's configuration | on an ordinary bench | on a composition |
|---|---|---|
| a declared virtual sequence, and a test's `vseq:` | `<name>.svh` is generated and the test starts it | no file; the test starts `<top>_vseq` |
| a test's `sequence: {agent, name}` | the test starts that library sequence | `<name>.svh` is generated; the test starts `<top>_vseq` |
| `auto_virtual_sequences: false` | the test starts an agent's sequence itself | `<top>_vseq` is generated and started |
| `auto_vseq_mode: sequential` | the automatic sequence runs its steps in order | `fork … join`, as always |
| a `from_vip` boundary agent | referenced: `-F ../vip/<agent>_pkg.f`, no local copy | eleven `<agent>_*` files generated in the bench, `-f <agent>_pkg.f` — hand-written sections of the VIP are not what runs |
| a top-level `sim:` block | `compile.f`, `sim_xcelium.sh` | neither file (generated again for the issue; not locked by a test) |

`quick-uvm resolve` does say `"wired": false` for the declared virtual
sequence. The cause is one: `subenv_top_test.svh.j2` reads neither `test.vseq`
nor `test.sequence`, `_subenv_level_ctx` passes `"virtual_sequences": []`, and
`_subenv_composition_files` walks `cfg.agents` instead of the agents it
generates.

**Suggested fix.** Refuse each on a `subenvs` top with a teaching error, as
coverage and probes are refused, until it is rendered.

**What Architect does meanwhile.** They are walls of `compositionViolations`
like the refused things, and are *said apart* from them ("On a composition
QuickUVM leaves out, without a word, …"). Scenario 21 of `test:e2e` holds each
with a control (generated on the bench, not on the composition) and prints
another line when one is rendered. The `sim:` block is not covered.

## 3. An agent's own `reset:` key is refused only after the shell

**Generated.** `reset: rst_n` on an agent is accepted on a clocked bench. On
the shell — `dut.reset: ''`, no `reset:` mapping — the same key is refused:
`agent 'cmd' names reset 'rst_n', which is not a declared reset (none).` Fair,
and Architect now names it before composing (`agent-reset`); noted because the
shell is the only shape a composition's top can have, so the key has no legal
value there.

## 4. What the blocks may not have is asked late

**One generated, the rest read in `validate_subenv_composition`.** A block
with `register_model:` is refused when its PARENT is generated (`a child block
with a register_model is not supported in a subsystem yet`); also read, not
run: a nested subsystem with boundary agents, a clocked block with more than
one clock or reset, a parameterized multi-agent block. Architect asks the top
only (`compositionRefusal`); the blocks' files are not checked before the
gesture writes.
