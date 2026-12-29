# Upstream note for QuickUVM — `generate` exits 0 with a reset nobody wires

Three gaps, the same family: a config that validates, generates with exit 0, and
yields a bench that cannot run because of how the reset is (not) connected.
**1** is the one that broke real benches; **2** was found while fixing 1; **3**
(Dec 2026, quick-uvm 1.4.0) is a VIP without a reset on a bench that drives one.

# 1. A dangling reset reference

*Written from QuickUVM Architect's side; observed on quick-uvm 1.1.0, Nov 2026.
The fix described below was merged upstream on 21 Nov 2026 as
[arcadie-cracan/QuickUVM#119](https://github.com/arcadie-cracan/QuickUVM/pull/119)
(QuickUVM `main` at `89b02a0`) and released the same day in quick-uvm **1.2.0**
(tag `v1.2.0`). quick-uvm 1.1.0, the version this note was probed on, and
everything older do not have it.*

## Summary

When `dut.reset` names a port that **no agent declares** and the single-reset
mapping is **not** `external: true`, `quick-uvm generate` exits 0 and emits a
`tb_top.sv` that connects the DUT's reset to a signal of the first agent's
interface — a signal that interface does not declare. The bench does not
elaborate.

`dut.reset` defaults to `rst_n` and `reset.external` defaults to `false`, so
this is also what a config that says nothing about the reset gets.

## Minimal reproduction

```yaml
project: {name: demo}
dut: {name: demo, clock: clk, reset: rst_n}
agents:
  - name: a
    interface: a_if
    sequence_item: a_item
    ports:
      inputs: [{name: din, width: 8}]
```

```
$ quick-uvm generate -c demo.yaml -o tb ; echo $?
0
```

`tb/tb_top.sv`:

```systemverilog
  a_if a_if_inst (clk);

  demo dut_inst (
    .din(a_if_inst.din),
    .clk(clk),
    .rst_n(a_if_inst.rst_n)  );      // <-- no such signal
```

`tb/a_if.sv` — `rst_n` appears nowhere in the file:

```systemverilog
interface a_if (input clk);
  logic [7:0] din;
  ...
```

Xcelium 25.09, on the same shape with two agents (`cmd`, `rsp`):

```
    .rst_n(cmd_if_inst.rst_n)  );
xmelab: *E,CUVUNF (../tb/tb_top.sv,35|27): Hierarchical name component lookup
failed for 'rst_n' at 'tb_top'.
```

## What the neighbouring shapes do (same bench, one change each)

| change | result |
|---|---|
| `reset: {external: true}` | `logic rst_n;` + the generated `reset_generator` block in `tb_top`, interfaces `(input clk, input rst_n)` — elaborates and runs |
| `rst_n` added to an agent's `ports.inputs` | the interface declares `logic rst_n`, the driver drives it from the sequence item — consistent |
| `reset: [{name: rst_n}]` (a list) | per-domain net + generator in `tb_top` — consistent |
| `reset: {external: true}` **and** `rst_n` in an agent's ports | refused: *"An external reset must not also be an agent port"* |
| `dut.reset: ''` | no reset connection — consistent |

So the validator already knows the rule from the other side (external **and**
an agent port is an error); the complementary case — **neither** — is the one
that passes.

## A second, quieter instance: composition

A clocked leaf whose own config is in this state (reset named, not external, no
agent port), composed as a `subenvs` child: the subsystem `tb_top.sv`
instantiates the leaf DUT with its clock and **no reset connection at all**
(`la u_a_dut (.dout(...), .din(...), .clk(u_a_clk));`). No dangling reference,
so it elaborates — with the leaf's reset port floating. With
`reset: {external: true}` on the leaf, the top declares, drives and connects
`u_a_rst_n`.

A combinational DUT with a reset name (`combinational: true, reset: rst_n`)
likewise gets no reset connection; `external: true` is refused there
(*"a combinational DUT has no reset"*), which is consistent, but the named port
is silently dropped rather than reported.

The same reference dangles with an agent that uses `reset_port: arst` and a
`dut.reset` left at its default: the top connects `.arst(a_if_inst.arst)` **and**
`.rst_n(a_if_inst.rst_n)`. `dut.reset: ''` (or `dut.reset: arst`) is clean, and
`external: true` is refused there (*"reset_port is an AGENT-DRIVEN reset…"*) —
so with `reset_port` the default `dut.reset` is itself the trap.

## The fix, and why it is an inference rather than a wall

Both were prototyped on the generator and measured on its own suite (931 tests,
quick-uvm 1.1.0 at `9486362`):

| option | what it does | tests that change | examples that change |
|---|---|---|---|
| a validation error ("driven by nobody") | refuses the shape | **130** in 21 files — the suite's own minimal fixture, `DutConfig(name=...)`, IS the shape | 0 |
| inference | an unset `external` resolves to the top-driven reset when no agent declares the port | **1** — the test that pinned the broken default output | 0 |

The 130 are the finding: the defaults produce the shape, so a wall would make
every config that says nothing about the reset invalid. With no agent declaring
the port there is exactly one way left to drive it, so the generator can take
it — and report it. The wall is kept for the two cases where the config SAYS
otherwise: an explicit `external: false` with no agent declaring the port, and
a `reset_port` next to a `dut.reset` that names a different, undeclared port.

The inference applies to every `kind`, so that a `vip` and the bench or
`selftest` around it agree on whether the interfaces take the reset. It is never
applied to a combinational DUT, a reset domain list, a subsystem top, or next
to a `reset_port`. A composed clocked leaf gets it through its own config, which
is what gives its DUT a reset connection in the subsystem top.

`quick-uvm resolve` gains a `reset` entry —
`{name, driver: top | agent:<name>, origin: declared | inferred}` — because this
is the one default that changes the generated INTERFACES.

The cost: generated output changes for configs in the shape (their interfaces
gain a reset input, their drivers and monitors wait for it). Those benches did
not elaborate, unless the `dut_connections` pragma had been hand-edited — in
which case the hand-written connection is preserved and the top additionally
generates a reset for the interfaces. A VIP has to be regenerated together with
the benches that consume it by reference.

# 2. `kind: selftest` + `reset: {external: true}` — exit 0, and the bench hangs

```yaml
project: {name: demo}
kind: selftest
layout: packaged
reset: {external: true}
dut: {name: demo, clock: clk, reset: rst_n}
agents:
  - name: a
    interface: a_if
    sequence_item: a_item
    ports:
      inputs: [{name: din, width: 8}]
      outputs: [{name: dout, width: 8, randomize: false}]
```

`quick-uvm generate` exits 0. The generated selftest top has no DUT and no reset
net, and instantiates the interface with the clock only:

```systemverilog
  a_if a_if_inst (clk);
```

while `external: true` made the interface take the reset and the driver and
monitor wait for it:

```systemverilog
interface a_if (input clk, input rst_n);          // a_if.sv
    wait (vif.rst_n === 1'b1);                    // a_driver.svh, a_monitor.svh
```

`rst_n` is an unconnected input, so the wait never ends. (Read in the generated
text; not simulated.) Without `external: true` the same selftest has no reset
anywhere and is consistent.

The fix: the selftest top gets the same `logic rst_n` + `reset_generator` block
a bench top gets and passes the reset to the interfaces — so a VIP built with a
top-driven reset can be self-tested as it is. (Refusing the pair would have been
simpler, and would have left such a VIP without a selftest.)

A related consistency point, not a bug in one file: a `kind: vip` built without
`external: true` has interfaces `(input clk)`, and a bench that consumes it by
reference with `external: true` instantiates them `(.clk(clk), .rst_n(rst_n))` —
nothing checks that the two agree.

## Also worth a line in the docs

`reset.external` reads as "the reset comes from outside the testbench" — which
is how QuickUVM Architect's own reference documented it ("the TB does not
generate the reset; the environment/DUT drives it") until the generated code
was read. It means *external to the agents*: `true` is the shape in which
`tb_top` **does** generate the reset.

## The fix upstream

[arcadie-cracan/QuickUVM#119](https://github.com/arcadie-cracan/QuickUVM/pull/119), merged into `main` as `89b02a0`
and released in quick-uvm 1.2.0
("the prototype" in the tables and the list below: they were measured on its
branch, `fix/undriven-reset`, before the merge; neither the merge nor the
release changed generator code — 1.2.0 adds the version strings and the
changelog):
`quick_uvm/models.py` (`_infer_reset_driver`, `undriven_reset`, the `reset`
entry of `resolved()`), `quick_uvm/templates/selftest_top.sv.j2`,
`quick_uvm/svcheck.py` (`find_dangling_dut_connections` — the static gate that
checks, on the generated top, that every signal the `dut_connections` pragma
uses is declared; it runs over every example, next to the type-shadowing gate),
`tests/test_undriven_reset.py`, `CHANGELOG.md`, `README.md`.

Not covered by it: the `.qvip` manifest does not record whether the VIP's
interfaces take the reset, so a stale VIP and a regenerated consumer can still
disagree. `scripts/xrun_gate.sh` (every example, `xrun -compile`) was not run:
the examples regenerate byte-identically, so it would compile the same text as
on `main`.

## On the simulator

Xcelium 25.09-s002, 2026-11-21, `xrun -uvm -access +rwc -top tb_top -f run.f
+UVM_TESTNAME=<test>` — compile, elaborate and simulate. The tutorial benches
use the real `examples-yapp/yapp_buffer.sv` in place of the generated stub.

| bench | generator | result |
|---|---|---|
| tutorial, as Architect writes it now (`external: true`) | 1.1.0 | elaborates, runs; stops at 65 ns on the generator's own `UNFILLED_PREDICTOR` guard (the reference-model seam is a stub) — the first transaction after the 5-clock reset reached the scoreboard |
| the same, scoreboard removed (coverage only) | 1.1.0 | **runs to completion**: `$finish` at 1065 ns, 0 UVM errors, 0 fatals |
| tutorial, OLD shape (no `reset:` block) | 1.1.0 | `xmelab: *E,CUVUNF (./tb_top.sv,35|27): Hierarchical name component lookup failed for 'rst_n' at 'tb_top'.` — the original failure, reproduced |
| tutorial, OLD shape | prototype | elaborates and runs exactly like the first row (65 ns, the predictor guard) |
| OLD shape, scoreboard removed | prototype | **runs to completion**: `$finish` at 1065 ns, 0 errors, 0 fatals |
| composition, two clocked leaves, reset unset | 1.1.0 | elaborates with `*W,CUVWSI … 1 input port was not connected: rst_n` on each leaf; the first transaction is at **15 ns** — the leaves are never reset |
| the same composition | prototype | no warning; the first transaction is at **65 ns**, after the generated per-leaf reset |
| `kind: selftest` + `external: true` | 1.1.0 | `*W,CUVWSI … 1 input port was not connected` (`rst_n`), then **hangs** after `Running test test1...` — killed after 90 s |
| the same selftest | prototype | runs past the reset to the predictor guard at 65 ns |

The explicit-`external` tutorial bench is byte-identical between 1.1.0 and the
prototype, so it was simulated once. What this does NOT show: a scoreboard
passing — that needs the user's reference model in the `prediction_logic` seam.

## What Architect does, with either generator

- `setDut` writes `reset: {external: true}` whenever the DUT has a reset port
  that no agent declares (decision D25, `docs/06-plan-mvp.md`) — explicit, so it
  means the same on 1.1.0 and on a generator with the inference;
- existing configs get a `reset-undriven` error with a one-click repair
  (`external: true`, or `dut.reset: ''` where the top cannot drive the reset).
  quick-uvm 1.2.0 is the first release with the inference. The minimum was
  1.4.0 from 30 Nov 2026 (decision D29; 1.5.0 since 2 Dec 2026, D30; 1.6.0 since 20 Dec 2026, D31; 1.7.0 and then 1.8.0 since 22 Dec 2026, D32 and D33; 1.9.0 since 23 Dec 2026, D34; 1.10.0 since 29 Dec 2026, D38), and each half was probed on 1.4.0 (1
  Dec 2026, every shape through `quick-uvm generate`): an UNSET `external`
  (the key absent, or a mapping with only `active_low`) with no agent declaring
  the port generates byte for byte the `external: true` bench, under a clock
  list too — so it is no longer reported; an explicit `external: false` that
  no agent backs is REFUSED ("driven by nobody"), and so is a `reset_port`
  next to a `dut.reset` no agent declares — those two are still reported,
  with their repairs (`external: true`, `dut.reset: ''`), so the user meets
  the refusal in the editor and not at `generate`; and a top-driven reset —
  `external: true` written (the RTL reset renamed after "Set as DUT") or
  inferred — on a `dut.reset` the model's DUT does not have is reported
  (repair `clear`: the bench cannot connect it — tb_top would, and the bench
  would not elaborate). The rule is the generator's, mirrored once
  (`resetDriver` in `src/quickuvm.ts`, from 1.4.0's `_reset_has_no_driver` /
  `_infer_reset_driver`); it is silent on any subsystem top and on a bench
  with no agent yet, where the generator neither infers nor refuses. A bare
  `reset:` and `external: null` are value errors of the generator itself and
  are left to it;
- a `kind: selftest` bench never carries `external: true` (the kind switch
  drops it) — needed on 1.1.0, harmless after: on 1.4.0 a selftest WITH a
  `dut:` and the flag generates byte for byte the bench without it, and a
  selftest with no `dut:` and a `reset:` is refused by the generator itself
  ("`reset:` requires `dut:` as a mapping");
- `npm run test:e2e` lints every generated top (each signal connected to a DUT
  port must be declared in the top or in the interface it is taken from), and
  keeps the reproductions above as mutation proofs that tell the generators
  apart: it passes on 1.1.0 ("the lint names the dangling reference") and on
  the prototype ("the generator INFERS the top-driven reset (fixed upstream)"),
  checked with `PYTHONPATH=<QuickUVM checkout> npm run test:e2e` — and, since
  the release, on an installed quick-uvm 1.2.0 with no `PYTHONPATH` (91 checks,
  the "fixed upstream" lines). Since the 1.4.0 minimum the suite refuses an
  older generator, and scenario 15 asserts strictly what the installed one does: the
  old shape gets the top-driven reset (lint clean, the net declared and
  driven), and an explicit `external: false` nobody backs is refused.

# 3. A VIP without a reset, on a bench whose top drives one

*Written from QuickUVM Architect's side; probed on quick-uvm 1.4.0, 1 Dec 2026.
The fix was merged upstream on 1 Dec 2026 as
[arcadie-cracan/QuickUVM#147](https://github.com/arcadie-cracan/QuickUVM/pull/147)
(QuickUVM `main` at `e474e3a`) and released in **quick-uvm 1.5.0** the same
day. Compiled on 1 Dec
2026 (Xcelium 25.09-s002): the bench 1.4.0 generates for this shape stops at
elaboration — `*E,CUVPOM: Port name 'rst_n' of instance 'tb_top.io_if_inst' is
invalid` — and the two pairs that agree (no reset on either side; a reset on
both) run to `$finish` with 0 UVM errors.*

## Summary

1.4.0 checks that a VIP and its consumer agree on the reset in ONE direction
(`ProjectConfig._check_vip_resets`): a `from_vip` agent whose interface takes a
reset is refused on a subsystem top and on a flat bench without a top-driven
reset. The other direction is not checked. A VIP generated WITHOUT a reset —
`interface io_if (input clk);` — consumed by a bench whose top drives one
(`reset: {external: true}`, the reset inferred for an unset `external`, or a
reset list) validates, `generate` exits 0, and `tb_top.sv` reads:

```systemverilog
  io_if io_if_inst (.clk(clk), .rst_n(rst_n));   // io_if has no port rst_n
  ...
  buf dut_inst (
    .dout(io_if_inst.dout),
    .din(io_if_inst.din),
    .rst_n(io_if_inst.rst_n)  );                 // the VIP agent first: no such signal
```

The interface is instantiated by the CONSUMER's rule (`top.sv.j2`: every
interface gets `.{{ dut.reset }}(...)` when `dut.external_reset`, or
`agent_resets[agent]` on the multi-domain path), not by what the VIP generated.
With a local agent first, the DUT's reset comes from that agent's interface and
only the VIP interface's port is wrong — still a bench that does not elaborate.
And the VIP's driver and monitor, generated without a reset, would not wait for
the reset if it were connected.

## Minimal reproduction

```yaml
# vip/iovip.yaml — generate with: quick-uvm generate -c vip/iovip.yaml -o vip/gen
project: {name: iovip}
layout: packaged
kind: vip
dut: {name: iovip, clock: clk, reset: ''}
clock: {period: 10, unit: ns}
agents:
  - name: io
    interface: io_if
    sequence_item: io_seq_item
    ports:
      inputs:  [{name: din,  width: 8}]
      outputs: [{name: dout, width: 8, randomize: false}]
```

```yaml
# buf.yaml — quick-uvm generate -c buf.yaml -o tb   → exit 0
project: {name: buf}
layout: packaged
dut: {name: buf, clock: clk, reset: rst_n}
reset: {external: true}
clock: {period: 10, unit: ns}
tests: [{name: buf_test}]
agents:
  - {name: io, from_vip: vip/gen/iovip.qvip}
```

The same with `reset:` removed (the inferred top-driven reset) or
`reset: [{name: rst_n, clock: clk}]` gives the same `tb_top.sv`.

## Why the manifest alone cannot tell

The `.qvip` names the interface's reset port only when there is one (1.4.0:
"absent when there is none"), and a manifest written before 1.4.0 names none at
all. So "no `reset:` key" means either "this interface takes no reset" or "an
older VIP" — and 1.4.0 judges neither. The interface the VIP generated next to
its manifest does tell: its header is the generator's own template.

## The fix (QuickUVM#147)

- `ref_reset` becomes three-valued: the port, `""` for none, `None` for unknown.
  It is the manifest's `reset:` when it names a port, else the header of
  `<interface>.sv` next to the manifest (`_interface_header_ports`: comments
  stripped, a `#(...)` parameter list skipped with its nested parentheses);
  neither readable → `None`, nothing judged. The manifest format is unchanged.
- `_check_vip_resets` compares the VIP's `ref_reset` with what the bench's top
  connects on the instance — `_interface_reset`, read off the template that
  writes it: `top.sv.j2` connects `agent_reset(a)` (the single top-driven reset,
  or the agent's entry of a reset list), `selftest_top.sv.j2` the top-driven
  `dut.reset` only (it has no multi-domain path), a subsystem top none. It
  refuses the reverse ("… whose interface takes no reset, but this bench drives
  one ('rst_n') into every interface …") and a different NAME — a VIP with
  `rst_n` on a bench whose reset is `arst_n` got `.arst_n(arst_n)` on
  `(input clk, input rst_n)`, exit 0 on 1.4.0 as well. From the review of the
  first cut: the selftest under a reset list was judged by `agent_reset` (the
  list's entry) while its top connects none — a false refusal of a reset-less
  VIP, and a VIP with a reset let through to float.
- The 1.4.0 refusal (a VIP that takes a reset the bench cannot connect) now also
  applies to a VIP generated before 1.4.0, through the header — the case the
  1.4.0 changelog left "not judged", and which hangs.
- Refusing, rather than instantiating the interface without the reset: the VIP's
  driver and monitor do not wait for a reset they were generated without, so
  they would drive and sample through the consumer's reset — "a VIP and its
  consumer must agree", the rule 1.4.0 already states for the other direction.
- Tests in `tests/test_composition_top.py`: the reverse refused for the three
  top-driven shapes, the reset-less control generating on a bench and on a
  composition, an older manifest read from its interface (and not judged once
  the interface is gone), the header reader. Each new test fails on 1.4.0.
  Full suite: 1245 passed; `ruff format` / `ruff check` clean; `mypy` not run
  locally (CI runs it).

## What Architect does

"Add VIP agent" refuses both directions and a different name before writing
(`vipResetConflict` in `src/yamlops.ts`, `test:yamlops`; the host reads the
manifest's agent configuration and the interface header — `vipAgentConfig`,
`vipAgentReset`). The manifest's agent joins the bench for the judgement: a VIP
agent with the DUT's reset among its own input ports drives the reset itself,
the top infers none, and a reset-less VIP agrees — the first cut judged the
bench without it and refused that legal pair (review finding, generated clean
by the fix). `test:e2e` scenario 24 asks the generator for every
shape. Until the minimum became 1.5.0 (D30, 2 Dec 2026) it printed which
behaviour it saw: 1.4.0 "still GENERATES (.rst_n on an interface that has
none)", the fix "refused by the generator and by Architect" (both checked, the
fix with `PYTHONPATH=<worktree>`); since then it asserts the refusals, and
three shapes more — "Set as DUT" on a consumer of a reset-less VIP, a manifest
without the `reset:` key next to an interface that takes one, a selftest
under a reset list. The scenario also caught
Architect's own test: scenario 21's VIP leg used a bench with a reset as its
control next to a reset-less VIP — a bench 1.4.0 generated and that would not
have elaborated; its control has no reset now. Other ways into the shape —
"Set as DUT" on a consumer, the reset gestures, a hand edit — are not guarded
by Architect: the generator refuses them at `generate`, on every quick-uvm
the extension supports since the 1.5.0 minimum (which is why the minimum was
raised — D30).

## Compiled (1 Dec 2026)

Three benches, a VIP agent `io` (`din` in, `dout` out) consumed by a bench
`pipe` with the generated DUT stub and `analysis: {}`, run with
Xcelium 25.09-s002 (`xrun -uvm -access +rwc -top tb_top -f run.f`):

| VIP | bench | generated by | result |
|---|---|---|---|
| no reset | no reset (`dut.reset: ''`) | QuickUVM `main` `e474e3a`, again `8ce22db` (= 1.5.0) | `$finish`, 0 UVM errors |
| `rst_n` | `reset: {external: true}` | QuickUVM `main` `e474e3a`, again `8ce22db` (= 1.5.0) | `$finish`, 0 UVM errors |
| no reset | `reset: {external: true}` | quick-uvm 1.4.0 (exit 0) | `xmelab: *E,CUVPOM` on `.rst_n(rst_n)` |

The same session ran the Candy Lovers series again on `e474e3a` and on `8ce22db`
(`docs/tutorial-candy-lovers.md`, "What was simulated"): nine tests, the same
results as on 1.3.0.

Two smaller generator gaps showed up while the benches were built; both are
fixed by [arcadie-cracan/QuickUVM#148](https://github.com/arcadie-cracan/QuickUVM/pull/148),
released in quick-uvm 1.5.0
(the output folder resolved before the relative path is taken; the primitives
of IEEE 1800 §28 added to the reserved words). Architect's `SV_KEYWORDS`
(`src/heuristics.ts`) has them too, and the e2e scenarios that named a DUT
`buf` name it `pipe`:

- **A relative `-F` across a Windows short path.** Generating from a folder
  spelled with an 8.3 short name (`C:\Users\JOHNDO~1\...` for a user `John Doe`) writes the env
  package's `-F` to the consumed VIP as a path that climbs to the drive and
  back down through the long name (`../../…/John Doe/…/io_pkg.f`): the
  manifest path is resolved, the output folder is not, and the relative path is
  taken between the two spellings. It is correct on the machine that wrote it
  and wrong anywhere else (a space in it, and an absolute layout). From the long
  spelling of the same folder it is `-F ../vip/gen/io_pkg.f`.
- **Gate primitives as names.** quick-uvm accepted `buf` as the DUT's name: its
  reserved-word list (`_SV_KEYWORDS`) has no gate primitives (`buf`, `and`,
  `bufif0`, `nmos`, …), and Xcelium then refuses `module buf` in the generated
  stub (`*E,EXPMDN`). A real RTL module cannot have such a name, so it bites
  stubs and examples only.
