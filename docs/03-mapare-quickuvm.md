# 03 — Mapping the project model → the QuickUVM configuration

This document defines formally how selections on the diagram are translated
into fields of the QuickUVM YAML. The QuickUVM schema reference: the README of
the QuickUVM project (the "Config format" section) and the Pydantic models in
`quick_uvm/models.py`. Principle: the YAML is the source of truth; the
extension *edits* it, it does not own it — any field the extension does not
understand is kept untouched on rewrite (surgical edits, not a full
serialization).

## Designating the DUT

Selection: a block (instance or definition) → the "Set as DUT" command.

| Source in the model | YAML field | Rule |
|---|---|---|
| `instances[].module` | `dut.name` | the definition's name, not the instance's |
| port named `clk*`/`*clk*`, width=1, dir=in | `dut.clock` + `clock:` | heuristic; a chip to confirm in the UI, never applied silently |
| port `rst*`/`*rst*`, width=1, dir=in | `dut.reset` (the port NAME only) | heuristic, confirmed like the clock; only on a clocked DUT |
| the reset's polarity | top-level `reset: {active_low: false}` | suffix `_n`/`_b`/`_ni`/`_bi` → active-low, which is QuickUVM's default and writes nothing; only an active-high reset writes the key |
| who drives the reset | top-level `reset: {external: true}` | **derived, not asked** — written whenever no agent declares the reset port (see below) |
| no clock candidate | `dut.combinational: true`, `dut.reset: ''` | proposed, confirmed by the user; a combinational DUT gets no reset |

The ports chosen as clock/reset get a distinct role in the overlay and are
excluded from the mapping onto agents.

### Who drives the reset — and what "external" means

`reset.external` is QuickUVM's word, and it does **not** mean "the reset is not
a DUT port" (the meaning this document gave it until Nov 2026, under the
pre-1.0 key `dut.external_reset`). It means *external to the agents*: the
testbench top drives the reset instead of an agent. Probed on quick-uvm 1.1.0 —
the single-reset mapping has exactly three shapes, two of which work:

| Shape | What `tb_top.sv` gets | Verdict |
|---|---|---|
| `reset: {external: true}` | `logic rst_n;`, a generated `initial` block (assert, 5 clocks, deassert — the polarity follows `active_low`), every interface declared `(input clk, input rst_n)`, drivers/monitors wait for the release | **what Architect writes** |
| not external, an agent declares the port (`ports.inputs`) | the port is a field of that agent's sequence item, driven like any stimulus; the DUT is wired to that agent's interface | legal, hand-written only (it is the shape of quick-uvm's own `init` scaffold) |
| not external, **no** agent declares the port | 1.1.0: `.rst_n(<first agent>_if_inst.rst_n)` — a signal that interface does not have. `generate` exits 0; **elaboration fails**. Since 1.2.0 (QuickUVM#119): with `external` UNSET the top-driven reset is inferred (re-probed on 1.4.0: byte for byte the first row); an explicit `external: false` is **refused** ("driven by nobody") | unset: the first row's bench; explicit `false`: the `reset-undriven` finding |

Architect keeps the reset pin out of every agent (the role above), so the third
shape is what *every* Architect bench with a reset used to be — including the
tutorial's (on 1.1.0, where it did not elaborate). `setDut` (`src/yamlops.ts`)
derives `external: true` from the
document (`resetNeedsExternal`): a reset port, a clocked DUT, no agent that
declares the port. The same rule on the neighbouring gestures: collapsing a
one-domain reset list restores `external: true`; adding a reset domain drops it
(under a LIST the top drives every domain — that is what the list means, which
is why the list entry schema has no `external`) and is refused when an agent
declares the port (quick-uvm: "collides with a clock/reset net").

The walls around it, all from the generator:

- `combinational: true` + `reset: {external: true}` is **refused** ("a
  combinational DUT has no reset"), and a combinational DUT's reset port is left
  unconnected — so "Set as DUT" assigns no reset role on a combinational DUT;
  the pin stays unmapped, for an agent or a waiver.
- `external: true` + the port among an agent's ports is **refused** ("An
  external reset must not also be an agent port").
- the reset port cannot be waived (`dut.unverified_ports`), and neither can a
  clock: "the bench itself drives it". "Ignore selection" leaves them out and
  says so, a waived pin that becomes a clock or a reset is no longer waived, and
  a waiver written by hand is the `waived-bench-net` error.
- an agent with `reset_port` (the agent-side reset output — an agent-driven
  reset under another port name) is **refused** next to `external: true`; there
  `dut.reset` must be `''` or name that port.
- `kind: selftest` + `external: true` was **accepted and hung** on 1.1.0: the
  DUT-less top instantiated the interfaces with the clock only, while they
  took a `rst_n` input and the drivers waited for it. On 1.4.0 and 1.5.0 a selftest
  WITH a `dut:` and `external: true` generates byte for byte the bench
  without the key (the top declares and drives `rst_n`, the interface takes
  it, the driver waits on it), so it is no longer refused here; a selftest
  with NO `dut:` and a `reset:` is refused by quick-uvm itself ("`reset:`
  requires `dut:` as a mapping"). Switching to a selftest still drops the
  flag (`setBenchField("kind", …)` drops it and restores it on the way back;
  harmless either way). A
  `kind: vip` keeps it: the flag decides whether the VIP's interfaces take the
  reset, and the VIP and the bench that consumes it must agree.
- in a composition, a clocked leaf whose own config is **not** external gets no
  reset connection at all in the subsystem top (the port floats — no error);
  with `external: true` the top declares, drives and connects `<subenv>_<reset>`.

`setDut` still writes the flag although every supported quick-uvm infers it:
explicit, it means the same on every generator. Who drives the reset is the
generator's rule, mirrored once (`resetDriver` in `src/quickuvm.ts`, from
quick-uvm 1.4.0's `_reset_has_no_driver` / `_infer_reset_driver`, values
read the generator's way): no reset at all (`dut.reset: ''`, combinational,
no DUT), a reset list, an agent that declares the port, the TOP (`external`
truthy, or unset and not next to a `reset_port` agent and not on a subsystem
top), or nobody (`external` written false, a `reset_port` agent, a subsystem
top with `external` unset or false). The validation, the Signals view, the
inspector's "Driven by" row and the VIP-reset check all ask it. A bare
`reset:` or `external: null` is refused by the generator itself (a value
error); the rule reads it as unset and says nothing.

The validation (`reset-undriven` in `src/configcheck.ts`, an error) reports
what quick-uvm 1.4.0 refuses and what would not elaborate — not an unset
`external` that the generator resolves (re-probed Dec 2026; until then every
unset `external` was reported, replicating what 1.1.0 generated). It is
shown on the DUT's reset pin and on the Env box in the diagram, in the
Problems panel on `dut.reset`, with a one-click fix. Which fix depends on
whether the top CAN drive the reset:

| situation | repair |
|---|---|
| an explicit `external: false` (YAML 1.1 falsy too) and no agent declares the port — refused: "dut.reset 'rst_n' is driven by nobody: `reset: {external: false}` says an agent drives it…" | "Let the testbench top drive it" — `editReset set external true` |
| the top drives the reset — `external: true` (what Architect writes; e.g. the RTL reset renamed after "Set as DUT") or inferred — but the model's DUT has no port of that name (an absent `dut.reset` is the generator's default `rst_n`; or a typo): the bench cannot connect it — tb_top would, and the bench would not elaborate | "Declare no reset port" — `editReset clear` → `dut.reset: ''` |
| an agent drives the reset through `reset_port` and `dut.reset` names a port no agent declares — refused: "…drives the reset through reset_port, but dut.reset names a different port…" | the same `clear` (`external: true` would be refused) |

It is silent where the generator wires no reset or the YAML cannot tell: a
combinational DUT, `kind: selftest` / `kind: vip`, any subsystem top (pure or
hybrid — the generator neither infers nor refuses a reset there), a bench
with no agent yet (the generator's refusal needs agents), and a bench with a
`from_vip` agent (its ports live in the VIP manifest).

The inspector's **Driven by** row follows the same rule: "The testbench top"
is selected when the rule says the top drives the reset, written or inferred;
"An agent" is disabled when no agent declares the port (it would write
nothing, or a refused file), and "The testbench top" next to a `reset_port`
agent (refused). The note under the row appears only when the top does not
drive the reset, on a `kind: bench` file or where an agent declares the port,
and names the `reset_port` agent when there is one.

## Agents from a pin selection

Selection: a set of the DUT's pins → "Create Agent from Selection".

The central rule (mind the inversion!): the directions in `agents[].ports` are
from the DUT's perspective, as in the QuickUVM examples — the ports the agent
*drives* are the DUT's inputs:

| DUT pin | YAML |
|---|---|
| `dir: in` (without clock/reset) | `agents[].ports.inputs[]` with `{name, width}` |
| `dir: out` | `agents[].ports.outputs[]` with `{name, width, randomize: false}` |
| `dir: inout` | not supported by the QuickUVM schema today → diagnostic; the user decides (exclude it, or handle it in a pragma) |

`width` is copied numerically from the model (post-elaboration — never an
expression). For unpacked arrays: QuickUVM has no such notion; the extension
proposes either flattening (`width = width_total`) or exclusion with a
diagnostic — an explicit decision per port.

Generated default names (editable): `interface: <agent>_if`,
`transaction: <agent>_seq_item`, `active: true`, `trans_style` from the
extension's global setting.

## Agents from SV interfaces

Selection: an `iface_port` of the DUT → "Agent from interface".

The source: the `instances[].iface` of the connected interface instance
(signals with elaborated widths) + the modport from `iface_ports[].modport`.
The expansion into `ports.inputs/outputs` uses the directions of the *DUT's*
modport, with the same inversion of perspective: a signal that is `in` in the
DUT's modport → the agent drives it → `inputs`. The interface's clock signal
(if there is one) is tied to `dut.clock`; it does not go into the agent. Known
limitation: QuickUVM generates its own `<ag>_if.sv`; the existing SV interface
is the source of the agent's *specification*, it is not reused as a file — if
reuse becomes a requirement, it is an evolution to discuss in QuickUVM, not a
problem of the extension.

## Sub-blocks → subenvs

Selection: an instance in the schematic view → "Create subenv".

| Source in the model | YAML field |
|---|---|
| the name of the instance (or of the fold `ch[0..2]`) | `subenvs[].name` |
| the path to the block's config (created when needed through the same flow, recursively) | `subenvs[].config` |
| `instances[].params` | `subenvs[].params` (a direct copy) |

The case "same definition, different parameters" (the `channels` example): the
extension detects instances of the same module and generates subenvs that share
the config, with different `params` — the auto-namespacing mechanism is already
in QuickUVM.

Implementation (Jul 2026, the `createSubenv` action):

- the selection = blocks (instances or folds) in the schematic view of the DUT
  module; a fold is expanded into its members — one subenv per instance;
- `subenvs[].name` = the relative path sanitized to an SV identifier
  (`g_ch[1].u_ch` → `g_ch_1_u_ch`); collisions get a numeric suffix; subenvs
  with the same name already present in the YAML are skipped (idempotent);
- `subenvs[].config` = `<module>.quickuvm.yaml` next to the top config; if it
  is missing, a skeleton is created (`newConfigText` + a heuristic `dut` — the
  same clock/reset heuristics as for "Set as DUT"), and the summary appears in
  the multi-select confirmation: nothing is applied silently;
- `params` = a direct copy of the elaborated parameters, but **only the integer
  values** (the QuickUVM schema requires `dict[str, int]`); the rest are
  omitted with a note;
- the mutation ensures `layout: packaged` on the top config (composition
  requires it: every child block is a reusable env package; validated by
  QuickUVM);
- the top becomes a **combinational shell** (`dut: {combinational: true,
  reset: ''}`, the single `reset:` mapping removed) — **with agents of its own
  too**, which stay as the composition's boundary agents (Nov 2026): the
  subsystem's tb_top instantiates the blocks' DUTs, never the top's, and
  quick-uvm refuses a clocked top there (`clock 'clk' is not connected to the
  DUT`; probed on 1.3.0 with and without boundary agents, with combinational
  and with clocked blocks). The first implementation kept the clock of a top
  that had agents, and "Create subenv" on any clocked bench with an agent wrote
  a bench that did not generate. The success message says that the top is now a
  shell when it was not one before. The shell comes with the SECOND block: one
  block is no composition yet (QuickUVM refuses fewer than two), and the top
  keeps its clock and reset until then. **"Set as DUT" on a composed top keeps
  the shell** (`setDut`): it sets the name, and says that the clock and the
  reset it asked about were not written;
- **the shell gives the top's own agents a clock** over clocked blocks too:
  quick-uvm declares, since 1.4.0, the
  boundary agents' `clk` in the generated top (QuickUVM#140). quick-uvm 1.3.0
  declared that net only when a composed block was combinational, and over
  sequential blocks — what the skeletons of "Create subenv" are — the bench
  generated, elaborated with a warning, and its test never ended (found by
  the adversarial review, simulated). Architect reported it as
  `boundary-clock-undriven` until 1.4.0 became the minimum (30 Nov 2026);
  `test:e2e` scenario 21 now holds the fixed behaviour.
  `docs/upstream-quickuvm-composition-findings.md` has the run. What 1.4.0
  refuses in its place — the top's clock given in another unit than its
  clocked blocks' while something is on the top's `clk` — is reported
  (`composition-refused`, `compositionClockUnitMismatch` in
  `src/quickuvm.ts`);
- what QuickUVM refuses on a composition's top is refused by the gesture
  BEFORE the block list is shown and before any block config is created, all
  of it named in one message (`compositionBlockers` in `src/quickuvm.ts`, held
  by the `createSubenvs` mutation; the host asks through
  `compositionRefusal`): coverage (`analysis.coverage`, bare or rich), a
  single-stream scoreboard, a scoreboard with `match: out_of_order` /
  `match_key` / `max_latency` / a window / a C predictor, a probe, a
  `regress:` block, a register model, a `clock:` or `reset:` list, a
  responder, replicated or parameterized agent, `kind: vip`, an agent that
  names a `reset:` (the shell declares none). Nothing is
  removed for the user (decided Nov 2026: refuse and name, not a cascade):
  coverage belongs to the blocks' configurations, a probe to the block's own
  (up to quick-uvm 1.13.0: to a separate one that no bench composes), a scoreboard is given a
  monitor first;
- a composition's top MAY have declared virtual sequences, a test's own
  `vseq:` / `sequence:`, `auto_virtual_sequences` / `auto_vseq_mode`, and
  `from_vip` agents: quick-uvm 1.4.0 renders each of them (QuickUVM#144), and
  the gestures write them and the panel offers them there. quick-uvm 1.3.0
  accepted them and **left them out without a word** (exit 0: the test
  always ran the generated top sequence, a `from_vip` agent was generated
  again in the bench), so Architect walled them off as a second family of
  the message ("On a composition QuickUVM leaves out, without a word, …")
  until 1.4.0 became the minimum (30 Nov 2026). What 1.4.0 refuses in their
  place is refused here too (`composition-refused`, and by the mutations):
  tests that would be idle (`auto_virtual_sequences: false` with no boundary
  agent that sends) and a declared virtual sequence named like another
  generated file. What the BLOCKS' own configurations may not have (a
  register model, two clocks) is not asked: the gesture reads the top;
- the same walls hold from the other side: a gesture that would ADD one of
  those things to a bench that already is a composition is refused with the
  same message, and writes nothing — "Add coverage collector", a single-stream
  scoreboard, a scoreboard's monitor taken away or `match: out_of_order` /
  `max_latency` / a window / a C predictor set on it, "Create probe", the
  regression and register-model sections, a second clock or reset domain, an
  agent made a responder or replicated, `kind: vip` (the mutations return
  through `compGuarded` in `src/yamlops.ts`; the list is in docs/05), and
  the panel does not offer it there: the choice is disabled, with the reason
  under it (`compositionForbids`). A
  two-stream scoreboard — between boundary agents, to a block's agent, or
  cross-block — is what a composition has, and is written;
- an agent of the top's own runs on the top's clock and on the reset the top
  generates next to it, or, with **`block: <subenv>`** (quick-uvm 1.8.0,
  QuickUVM#145), on a composed block's: tb_top then puts its interface on
  `<block>_clk` and that block's reset. Written by the "Runs on" row in
  Properties and by a drop in the Signals view (`setAgentBlock`; docs/05).
  The rule is `agentBlockProblem` in `src/refusals.ts`, each answer asked of the
  generator by scenario 21 of `test:e2e`: no nested, combinational or unknown
  block, none whose own agent drives its reset, no port named like that reset, no
  `clock:` / `reset:` next to it, and no pins a full period late on the block's
  clock (a VIP's agent: the delay in its manifest). With every agent on a block and no combinational one, the top generates no
  clock or reset of its own;
- only what an edit INTRODUCES is refused, judged per violation
  (`CompositionViolation.key` — one per covered agent, per scoreboard option,
  per probe): a composition that already has such a thing (written by hand, or
  by a gesture before these walls) takes one more block, and is repaired one
  step at a time — taking one covered agent or one scoreboard option away
  changes the phrase of what is left, which is not a new violation;
- the block configs that are created do not disturb the active config:
  discovery is stable (the active file stays active as long as it exists), and
  the initial choice among several files excludes those referenced as
  `subenvs[].config` by another one — the top wins, not the first
  alphabetically (a real regression caught at the interactive validation of
  `createSubenv`);
- the recursive flow is explicit: "Set as DUT" on a module other than the
  active config's DUT asks — do you overwrite the active config's DUT (the
  phase 2 semantics) or do you create a `<module>.quickuvm.yaml` dedicated to
  the block, which becomes the session's active config; switching between
  configs afterwards: the "Choose Active Config" command (it lists every open folder and writes
  `quickuvm.configFile`, a path from the FIRST folder, whose design, output folder
  and settings are used whatever folder the configuration is in);
- the "Create subenv" gesture is self-sufficient on non-DUT views too: the
  button is enabled whenever blocks are selected, and the DUT mismatch is
  resolved IN the flow — the offer "Create `<module>`.quickuvm.yaml and set its
  DUT" (the block's config becomes active, with the Set as DUT heuristics
  confirmed), then the subenv proposals continue in the same gesture; a dead
  button that needs an explanation is a badly designed gesture (reported at the
  interactive validation on common_cells).

Constraints inherited from QuickUVM (verified on HEAD, Jul 2026 — the M1
clocked-subenv slice lifted the combinational-only restriction): child blocks
with a clock are accepted if they are **single-clock, with at most one reset**
(the heuristic skeleton created by the extension always satisfies the
condition; multi-clock leaves remain a future slice); `params` requires the
block's agent to declare the parameter in `parameters:` (the skeleton created
by the extension has no agents yet, so `generate` fails visibly until the
block's agent is configured — the recursive flow remains the user's
responsibility); a parameterized block must be single-agent; a block with
`register_model` cannot be composed yet.

## Internal nets → probes (sketch, QuickUVM ≥0.9.2 / K2)

Selection: a net in any schematic view below the DUT → "Create probe" (a
planned gesture, phase 3b/4).

| Source in the model | YAML field |
|---|---|
| the net's name (sanitized to an SV identifier) | `probes[].name` |
| the net's elaborated path minus the DUT instance's path (invariant 4) | `probes[].path` |
| the net's width from the model | `probes[].width` |

Probes are OBSERVE-only (an XMR generated by QuickUVM in the probe interface);
`enum`/`type` (symbolic coverage on FSMs) require the extractor to emit the
nets' types — today svmodel gives only widths. QuickUVM constraint: `probes`
are not accepted in a subsystem bench's own file (H1); the blocks' are carried into its
bench since 1.14.0 (up to 1.13.0 the composition is refused).

## The rest of the configuration

`project`, `clock.period/unit`, `tests[]`, `analysis`, `register_model` have no
geometric counterpart on the design's diagram — in phases 2–3 they are edited in
the side inspector (a simple form). A useful exception: `analysis.scoreboards[].source`
and `analysis.coverage[]` can be chosen by clicking an agent in the diagram. From
phase 3b on, `analysis`, `virtual_sequences` and the `subenvs` composition get a
representation and direct editing in the verification view (docs/05, decision
D16); the mapping of the gestures onto YAML fields is added to this document at
implementation time.

**Declared configuration fields** (`knobs:`, quick-uvm 1.14.0) come from the user, not
from the design. The list "Configuration" in Properties writes a field where it is
declared: `agents[].knobs`, `knobs.env` or `knobs.test`; on a test it writes
`tests[].knobs: {<address>: <value>}`. A composed block's fields stay in the block's
file, a VIP's in the VIP: the bench that uses them only gives them values. Renaming a
field, an agent or a block moves the addresses in this file (`tests[].knobs` and the
`knob.` keys of `regress.runs[].plusargs`), as renaming a value of an enumeration moves
the values; those of a bench that composes this file are in that bench, and the gesture
says so, as it does when a field takes fewer values than before. A rename onto an address
that a test has already is refused: which of the two values is meant is the user's to say.
The values a run was really built with are in its log, and are shown with the results
(docs/05, "Simulation results").

## The coverage indicator and validation

An invariant displayed permanently: every port of the DUT is in exactly one of
the states {agent X, clock/reset, explicitly ignored, unmapped}. "Unmapped" is
the working state; generating with unmapped ports asks for confirmation.
Validations at edit time:

- a port in the YAML that does not exist in the model → diagnostic (Problems +
  a mark on the diagram); it is not deleted automatically (graceful
  invalidation);
- a width in the YAML ≠ the width in the model → diagnostic with the quick-fix
  "Update width of "<port>" to N";
- overlapping pins between agents → error (a pin belongs to a single agent).

## The generation cycle

"Generate Testbench" → the task `quick-uvm generate --config <yaml> --output <dir>`;
the Pydantic/CLI errors are parsed into Problems. Post-MVP: `quick-uvm status`
feeds decorations on the generated files (user-modified / orphaned /
out-of-band), making QuickUVM's fail-closed contract visible.

**What a regeneration leaves behind** (Nov 2026). Some marked sections are
not empty hooks: the generator writes a body there from the configuration
— the DUT instance in `tb_top.sv` (`dut_connections`), the DUT stub
(`dut_logic`), the predictor (`prediction_logic`), the clock and reset
generators. quick-uvm, since 1.4.0, records
what it generated in each such section (`quickuvm_sections.json` next to the
files, arcadie-cracan/QuickUVM#139): a body still as it was generated follows
the configuration at the next generation, an edited one is kept and named in
the generator's output. The extension does nothing of its own there; what
it relies on is held by `test:e2e` scenario 22 (an untouched DUT instance
follows a second agent, the user's predictor and hook are kept, the bench
equals a fresh folder apart from the user's files; a touched instance is
kept and named; a second clock domain over an untouched bench generates).

quick-uvm 1.3.0 and older kept ANY body that differed from the one they
rendered, and a body rendered for the previous configuration differs exactly
as a hand edit does: an agent added and the bench generated again, `tb_top`
still instantiated the DUT without its ports (exit 0), and where the new
configuration had no such section (a second clock domain, a reset list,
`kind: selftest`) the kept body was "hand edits … no home" (exit 1, over code
nobody wrote). Until 1.4.0 became the minimum (30 Nov 2026) the host checked
every generation over an existing bench against a fresh one in a temporary
folder and named the sections left behind (`src/sections.ts`,
`src/sections-check.ts`, `src/sections-service.ts`, the setting
`quickuvm.checkRegeneratedSections`); all of it went with the decision. A
lesson of that check stays: a difference from a fresh generation says
nothing by itself (the filled-in predictor differs too).

Since quick-uvm 1.6.0 two more things hold at a regeneration, and scenario 22
holds them too: a design copied over the DUT stub (`<dut>.sv` with content
and none of the generator's markers) is left alone and listed as kept
(QuickUVM#136 — up to 1.5.0 the stub was written back over it at every
generation), and a generation that is refused writes nothing at all.
