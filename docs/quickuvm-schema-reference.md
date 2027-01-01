# QuickUVM schema & behavior reference — for QuickUVM Architect

Answer to `docs/context-architect-for-quickuvm.md`. Every statement below was
derived from the QuickUVM source at the stated commit and **verified by
execution** (Pydantic introspection, `model_validate`/`from_yaml` probes, real
`Generator.generate_all` runs, real `quick-uvm` CLI invocations, and two Xcelium
`xrun -compile` runs for the bug reproductions). Error messages are quoted
verbatim. Anything not verified is listed at the end under
[open questions](#open-questions--unverified).

## 0. Version header + breaking-changes summary {#version-header}

| | |
|---|---|
| Commit | `3dacf5ab95f05a51fc768d0a693de627a94bce6d` (branch `main`) |
| Version string | `0.9.2` (`pyproject.toml` and `quick_uvm/__init__.py`) |
| Probed | 2026-07-19/20, Python venv of the repo, Xcelium 25.09 |

> **⚠ The version string was NOT a reliable discriminator at the probed
> commit.** The package still reported `0.9.2` while the schema had been
> through a large consolidation campaign since Architect's July-2026 probe
> (`models.py` grew ~3216 → ~4600 lines). **Fixed immediately after: the
> follow-up commits bump to `0.10.0` (`feat/unverified-ports`) and then
> `1.0.0` (the stable release, schema frozen with a teaching-error deprecation
> policy).** Architect can gate on `quick-uvm --version` ≥ 1.0.0 for
> everything in this document, including `dut.unverified_ports`. **Architect
> itself requires 1.10.0** (D38, 29 Dec 2026; 1.9.0 from 23 Dec 2026, D34; 1.8.0 from 22 Dec 2026, D33;
> 1.7.0 from the same day, D32;
> 1.6.0 from 20 Dec 2026, D31; 1.5.0 from 2 Dec 2026, D30; 1.4.0 from 30 Nov
> 2026, D29 — `MIN_GENERATOR` in
> `src/quickuvm.ts`): it warns about
> an older generator and refuses to run it for "Generate testbench", and the
> rules it kept only for the older generators are gone (the notes in §4 say
> which for 1.4.0; with 1.6.0, the findings `sb-source-not-first` and
> `constraint-semicolon`). **The rows below that quick-uvm 1.6.0 changed are
> marked "1.6.0"**: several things that exited 0 are refused at load, and two
> are rendered correctly. **Those that quick-uvm 1.9.0 changed are marked
> "1.9.0"** (re-probed 23 Dec 2026; `test:e2e` scenarios 18, 26 and 27): names,
> ports and keys that exited 0 and gave a bench that does not compile, or that
> changed nothing, are refused at load. **1.10.0 changed two rows about probes**
> (A21, A22; `test:e2e` scenario 5).

Changes that break or invalidate an Architect assumption, most impactful first:

| A# | What changed | New contract |
|----|--------------|--------------|
| **A24** | **Unknown keys are now REJECTED at every level** (`extra="forbid"` on all config classes). `x_quickuvm_architect` fails validation — and stays rejected. | **RESOLVED in v0.10.0** by promotion, not an escape hatch: the waiver concept is now the first-class key `dut.unverified_ports: [..]` (validated: SV identifiers, no duplicates, no agent-connected port, no clock/reset; rendered as a comment above `dut_inst`). Architect must write/read that key and drop the `x_` machinery. See [§2-A24](#a24). |
| **A9** | **The hybrid ban is LIFTED.** A bench with `subenvs` MAY declare its own `agents` (they become *boundary agents* wired at the composition top — the "chip_env" shape). | Architect's hard diagnostic on `agents`+`subenvs` and the `hasDut` "invalid but drawn honestly" branch are now wrong: the config is *valid*. |
| **A15** | `subenv_scoreboards:` **no longer exists** — cross-block scoreboards moved to `analysis.scoreboards` with dotted endpoints (`<subenv>.<agent>`) or bare boundary-agent names. Old key = teaching error. | `xsb:` nodes, `removeAgent`'s qualified-name logic, and any writer of `subenv_scoreboards` must migrate. |
| **A2** | `interface:` and `sequence_item:` are **required** on every agent — there is no defaulting from the agent name. | Architect always writes them, so its own output is fine; only the assumption is wrong. |
| — | **Reset grammar moved**: `dut.reset_active_low` / `dut.external_reset` / top-level `resets:` are all rejected with teaching errors. New: top-level `reset:` (mapping or list), mirroring `clock:`. `dut.reset` = port name only. | Any mutation writing the old spellings now produces an invalid file. |
| — | **Renames** (old key = teaching error): agent `trans_style`→`seq_item_style`, `transaction`→`sequence_item`, `count`→`replicas`; top-level `coverage_models`→rich `analysis.coverage` entries, `reference_model`→per-scoreboard `analysis.scoreboards[].reference_model`, `agent_refs`→`agents[]` entries with `from_vip`, `clocks`→list under `clock:`. | Full ledger in [§1.12](#internal-and-renamed-keys). |
| **A20** | Probes + **multi-clock** now allowed (per-probe `clock:` selects the domain). Probes + `replicas` allowed. Probes + `instances:` still refused. | `proposeProbe`'s refusal list can drop the >1-clock-domain rule. |
| **A23** | `struct` + `coverage` on an agent's port **no longer crashes** (on a probe it does — §2-A23) — generates and compiles clean (xrun, 0 errors). | The Architect workaround can be retired. |
| **A3** | `max_latency` now works with **both** match modes (`in_order` too), not only `out_of_order` (Dec 2026: except on a bench's only scoreboard when it is single-stream, where it is dropped — §1.6). Scoreboard entries also gained `window:` and per-scoreboard `reference_model:`. | If `configcheck` replicates the old wall, relax it. |
| **A26** | Validation stderr is now prefixed: `Error: Invalid config: N validation error(s) for ProjectConfig`. | Both grep patterns still match as substrings (they now co-occur on one line). |

Still broken when this was probed, on 1.0.0: **A21** (packaged + probe `coverage`)
and **A22** (a block with probes, composed). Both changed in 1.10.0: the first is
fixed, the second refused until 1.13.0 and carried since 1.14.0 (§2).

---

## 1. Complete schema reference {#schema-reference}

Method: every class/field below comes from enumerating `model_fields` on all
Pydantic models in `quick_uvm/models.py` at the stated commit — not from reading
docs. "Rules" lists the principal validators with their verbatim messages (the
schema has ~245 value validators; every one reaches stderr in the same
`Error: Invalid config: …` format, so unlisted ones parse identically).
Internal (loader-set) fields are in [§1.12](#internal-and-renamed-keys).

### 1.1 Top level (`ProjectConfig`) {#top-level}

| key | type | default | notes |
|-----|------|---------|-------|
| `project` | mapping | **required** | see §1.2 |
| `dut` | mapping | **required** | see §1.3 |
| `clock` | mapping **or list** | `{name: clk, period: 10, unit: ns}` | union; see §1.4 |
| `reset` | mapping **or list** | `{active_low: true, external: false}` | union; see §1.4 |
| `agents` | list | `[]` | declared agents or `{name, from_vip}` references; see §1.5 |
| `tests` | list | **`[{name: test1}]`** | see §1.9. **ABSENCE ≠ empty list**: absent ⇒ the default `test1`; `tests: []` is accepted and yields ZERO tests (only `<dut>_base_test.svh` — nothing runnable). |
| `analysis` | mapping \| absent | absent | **presence switches modes** — see §3 |
| `register_model` | mapping \| absent | absent | see §1.7 |
| `probes` | list | `[]` | absent ≡ `[]` (byte-identical, proven); see §1.8 |
| `regress` | mapping \| absent | absent | presence adds a `Makefile`; see §1.9 |
| `virtual_sequences` | list | `[]` | see §1.10 |
| `auto_virtual_sequences` | bool | `true` | with ≥2 agents and no explicit vseq, generates+wires `<dut>_vseq` into tests; see §3. `false` is refused on a `kind: vip` (1.9.0; one with a parameterized agent may keep it) |
| `auto_vseq_mode` | `parallel` \| `sequential` | `parallel` | body shape of the auto vseq |
| `layout` | `flat` \| `packaged` | `flat` | `packaged` = per-agent/env/test packages + chained `.f` filelists |
| `kind` | `bench` \| `vip` \| `selftest` | `bench` | `vip` emits only agent package(s) + `.qvip` manifest; `selftest` a DUT-less loopback top |
| `top_name` | str | `tb_top` | name of the generated top module/file. Refused on a `kind: vip`, which has no top — as `sim` is (1.9.0) |
| `knobs` | mapping | absent | declared configuration fields of the environment (`env`) and of the tests (`test`), 1.14.0; absent ≡ empty; see §1.9.1 |
| `subenvs` | list | `[]` | composition; requires `layout: packaged`; see §1.11 and §4 |
| `connections` | list | `[]` | inter-block wiring; absent ≡ `[]` (proven); see §1.11 |

### 1.2 `project:` (`ProjectMeta`)

| key | type | default |
|-----|------|---------|
| `name` | str | **required** |
| `author` | str | `''` |
| `year` | int | `2026` |
| `uvm_version` | `1.1d` \| `1.2` | `1.2` |
| `version` | str | `0.1.0` |
| `imports` | list[str] | `[]` (extra package imports for the tb package) |

### 1.3 `dut:` (`DutConfig`)

| key | type | default | notes |
|-----|------|---------|-------|
| `name` | str | **required** | module name; a stub `<name>.sv` is generated (see §6) |
| `clock` | str | `clk` | **port name only**, a SystemVerilog identifier. Next to a `clock:` LIST it is one of the domains: `dut.clock 'other' is not one of the declared `clock:` domains […]` (1.9.0; the default `clk` is let through, and a combinational DUT, a VIP and a selftest are not asked). Up to 1.8.0 it was ignored there, and the port left unconnected. Architect: `dut-clock-unlisted`, and the domain gestures keep it in step; a port the real DUT does not have is not seen by quick-uvm (its stub has it) — Architect's `clock-no-port` |
| `reset` | str | `rst_n` | **port name only**; `''` disables the reset port |
| `combinational` | bool | `false` | no clocked processes assumed; subsystem container tops use `combinational: true, reset: ''` |
| `unverified_ports` | list[str] | `[]` | *(v0.10.0)* port-coverage waiver — DUT ports deliberately out of scope (scan/test pins). Not checked against the RTL; walls: legal SV identifiers, `unverified_ports has duplicate entries: […]`, `dut.unverified_ports '<p>' is connected by agent '<a>' — a port cannot be both verified (an agent drives/monitors it) and declared unverified. Remove it from one side.`, `dut.unverified_ports '<p>' is the bench clock/reset net — the bench itself drives it; only DUT data ports can be waived.`, refused on a `kind: vip` (1.9.0). Renders `// Deliberately UNVERIFIED DUT ports …` above `dut_inst`. **This replaces `x_quickuvm_architect.ignored_ports`.** |

Reset polarity/externality does **not** live here anymore (see §1.4). Old keys
teach:

```
Value error, dut key 'external_reset:' moved to the top-level `reset:` block — `reset: {external: ...}` (dut.reset is just the port name, like dut.clock).
Value error, dut key 'reset_active_low:' moved to the top-level `reset:` block — `reset: {active_low: ...}` (dut.reset is just the port name, like dut.clock).
```

### 1.4 `clock:` and `reset:` unions {#clock-reset}

Both accept a **mapping** (the single domain's config) or a **list** (multiple
domains). The port names stay on `dut`. **A single-entry list is NOT the same
as the mapping** — declaring a list engages the multi-domain machinery
(per-domain nets/clkgen; proven: scalar vs `[{name: clk}]` differ in
`clkgen.sv` and `tb_top.sv`). Never "simplify" a 1-element list to a mapping.

`clock:` mapping / list entries (`ClockConfig`):

| key | type | default | rule (verbatim excerpt) |
|-----|------|---------|------|
| `name` | str | `clk` | On a list entry: the domain's name, which is the DUT's clock **port** (tb_top connects `.name(name)`). On the single **mapping** it is the name of the clock's **net** in tb_top, connected to the port `dut.clock` (1.9.0, re-probed: `clock: {name: core}` with `dut.clock: clk_i` gives `.clk_i(core)`; up to 1.8.0 anything but `clk` was refused at `generate` on a clocked DUT). The one declared clock an agent, a reset entry or a probe can name is then this one. Architect's "Back to a single clock" writes the sole domain's name into `dut.clock`, none on the mapping, and removes the agents', reset entries' and probes' `clock:` that named the domain. |
| `period` | int | `10` | `clock 'clk': period must be >= 1 (got 0) — period 0 generates a zero-delay infinite loop that hangs at t=0.` |
| `unit` | str | `ns` | `clock 'clk': unknown unit 'sec' (one of ['fs', 'ms', 'ns', 'ps', 's', 'us']).` |
| `drive_offset_pct` | int | `20` | `0..99`: `clock 'clk': drive_offset_pct must be in 0..99 (got 100) — it is a percentage of the period.` (0 generates; re-probed on 1.8.0, Dec 2026 — this row said 1..99) |
| `source` | `tb` \| `dut` | `tb` | `dut` = the DUT *outputs* this clock (SPI sck style); the TB then must not generate it |

`reset:` mapping keys — closed set, unknown keys teach:

```
Value error, `reset:` (single-reset mapping) accepts ['active_low', 'external'] — got ['polarity']. For multiple reset domains use a LIST of {name, active_low, clock} entries; the port name is dut.reset.
```

| key | type | default |
|-----|------|---------|
| `active_low` | bool | `true` |
| `external` | bool | `false` — **corrected Nov 2026, see §1.4.1**: `true` = the testbench TOP generates the reset (external to the *agents*); `false` = an agent drives it and must declare the port |

#### 1.4.1 Who drives the reset (probed on 1.1.0, Nov 2026) {#reset-driver}

This row used to read "`true`: the TB does not generate the reset; the
environment/DUT drives it". The generated code says the opposite, and the
difference broke every Architect bench with a reset (Xcelium 25.09:
`xmelab: *E,CUVUNF … Hierarchical name component lookup failed for 'rst_n'`).
Generated and inspected, one variant at a time, on the tutorial bench
(`dut: {name: yapp_buffer, clock: clk, reset: rst_n}`, agents `cmd`, `rsp`):

| config | `tb_top.sv` | interfaces | exit |
|---|---|---|---|
| no `reset:` block, no agent declares `rst_n` | `.rst_n(cmd_if_inst.rst_n)` — **dangling** | `interface cmd_if (input clk);`, no `rst_n` anywhere | **0** |
| the same with `dut.reset` absent (default `rst_n`) or `reset: {active_low: false}` | the same dangling reference | — | **0** |
| `reset: {external: true}` | `logic rst_n;` + `initial begin rst_n = 1'b0; repeat (5) @(posedge clk); rst_n = 1'b1; end` (pragma `reset_generator`), `cmd_if cmd_if_inst (.clk(clk), .rst_n(rst_n))`, DUT `.rst_n(cmd_if_inst.rst_n)` | `(input clk, input rst_n)`; driver/monitor `wait (vif.rst_n === 1'b1)` | 0 |
| `reset: {external: true, active_low: false}`, port `rst` | the same, asserted `1'b1`, released `1'b0` | — | 0 |
| `rst_n` in the FIRST agent's `inputs` | `.rst_n(cmd_if_inst.rst_n)` | `logic rst_n;`, a clocking-block output; `rand bit rst_n` in the sequence item, `cmd_seq` constrains it to `'1`, coverage gets `dorst`/`norst` | 0 |
| `rst_n` in the SECOND agent's `inputs` / in `outputs` / in `inouts` | wired to THAT agent's interface | declared there | 0 |
| `reset:` LIST (`[{name: rst_n}]`, also with a second domain) | per-domain `logic` + `reset_generator_<name>` block, DUT `.rst_n(rst_n)` | `(input clk, input rst_n)` | 0 |
| LIST + an agent declaring the port | — | — | 1: `agent 'cmd' port 'rst_n' collides with a clock/reset net of the same name` |
| `external: true` + an agent declaring the port | — | — | 1: `` `reset: {external: true}` is set but dut.reset 'rst_n' is an agent port. An external reset must not also be an agent port `` |
| `combinational: true` + `reset: rst_n` | no clock and **no reset connection** on the DUT | — | 0 |
| `combinational: true` + `reset: {external: true}` | — | — | 1: `dut.combinational and `reset: {external: true}` are mutually exclusive (a combinational DUT has no reset)` |
| `dut.unverified_ports: [rst_n]` | — | — | 1: `is the bench clock/reset net — the bench itself drives it` |
| `reset_port: rst_n` on an agent that does not declare it | — | — | 1: `reset_port 'rst_n' is not one of its input ports` |
| composition, clocked leaf **not** external | the leaf DUT gets `.clk(u_a_clk)` and **no reset connection** | — | 0 |
| composition, clocked leaf `external: true` | `logic u_a_rst_n;` + `reset_generator_u_a_rst_n`, `.rst_n(u_a_rst_n)` | `(.clk(u_a_clk), .rst_n(u_a_rst_n))` | 0 |
| pure subsystem top with `dut.reset: rst_n` (or absent) | byte-identical to `reset: ''` — ignored | — | 0 |
| agent `reset_port: arst` (`arst` in its inputs), `dut.reset` absent | `.arst(a_if_inst.arst)` **and** the dangling `.rst_n(a_if_inst.rst_n)` | no `rst_n` | **0** |
| the same with `dut.reset: ''` or `dut.reset: arst` | `.arst(a_if_inst.arst)` only | — | 0 |
| `reset_port` + `reset: {external: true}` | — | — | 1: `reset_port is an AGENT-DRIVEN reset and cannot be combined with `reset: {external: true}`` |
| `kind: selftest` (packaged), not external | a DUT-less top, `a_if a_if_inst (clk);`, no reset anywhere | `(input clk)` | 0 |
| `kind: selftest` + `reset: {external: true}` | still `a_if a_if_inst (clk);` — **`rst_n` unconnected** | `(input clk, input rst_n)`; driver/monitor `wait (vif.rst_n === 1'b1)` — **hangs** | **0** |
| `kind: vip` | no top is generated | `external` alone decides whether the VIP's interfaces are `(input clk, input rst_n)` — the consuming bench must agree (a bench with `external: true` passes `.rst_n(rst_n)` to every interface) | 0 |

So a single-reset bench has two working shapes — the top drives the reset
(`external: true`), or an agent does (the port among its ports) — and one that
validates and does not elaborate. **Architect writes `external: true`** whenever
no agent declares the reset port (`resetNeedsExternal` in `src/yamlops.ts`;
never on a combinational DUT, a `kind: selftest` bench or next to a
`reset_port`). The two exit-0 gaps — the dangling reference and the
selftest that hangs — are written up for upstream in
`docs/upstream-quickuvm-reset-undriven.md`.

**Since quick-uvm 1.2.0** (the table above is 1.1.0; QuickUVM#119): an unset
`external` resolves to the top-driven reset when no agent declares the port,
so the first two rows and the non-external composition leaf generate what the
`external: true` rows do; a `kind: selftest` top generates its reset.
**Re-probed on 1.4.0** (the minimum Architect supported then, D29), on 1 Dec 2026,
each shape through `quick-uvm generate`: an UNSET `external` (the key absent,
or a mapping with only `active_low`) with no agent declaring the port
generates byte for byte the `external: true` bench — under a clock LIST too,
where 1.1.0 generated no reset at all. The two shapes that are now refused:

| shape | 1.4.0 |
|---|---|
| explicit `external: false` (YAML 1.1 falsy too), no agent declares the port | 1: `dut.reset 'rst_n' is driven by nobody: `reset: {external: false}` says an agent drives it…` |
| an agent's `reset_port`, `dut.reset` naming a port no agent declares | 1: `…drives the reset through reset_port, but dut.reset names a different port…` |
| `kind: selftest` + `reset: {external: true}` with no `dut:` | 1: `` `reset:` requires `dut:` as a mapping `` |

(The messages are quoted as far as they were recorded; the ellipses are the
generator's longer text.) Also on 1.4.0: a `kind: selftest` WITH a `dut:`
and `external: true` generates byte for byte the bench without the key (the
top declares and drives `rst_n`, the interface takes it, the driver waits on
it) — the 1.1.0 hang above is gone; a bare `reset:` and `external: null` /
`~` are value errors ("reset Extra inputs are not permitted", "dut.external_reset
Input should be a valid boolean").

Architect mirrors the generator's rule once — `resetDriver` in
`src/quickuvm.ts`, from 1.4.0's `_reset_has_no_driver` /
`_infer_reset_driver`: the top drives the reset when `external` is truthy,
or unset and not next to a `reset_port` agent and not on a subsystem top;
nobody does when `external` is written falsy, next to a `reset_port` agent,
or on a subsystem top with `external` unset or false. It still writes
`external: true` (explicit, the same on every generator), and
`reset-undriven` (`src/configcheck.ts`) reports only the first two rows of
this table (on a bench with agents, not on a subsystem top) and a top-driven
reset — written or inferred — on a `dut.reset` that the model's DUT does not
have (the bench cannot connect it: tb_top would, and the bench would not
elaborate). A bare `reset:` / `external: null` reads as unset and is left
to the generator's own error.

`reset:` list entries (`ResetConfig`): `{name: str (required), active_low: bool = true, clock: str|null}`.
Under a list, `dut.reset` must name one of the domains:

```
Value error, dut.reset 'rst_n' is not one of the declared `resets:` domains ['wrst_n'] — under a resets: list, dut.reset selects which domain binds the DUT's reset port (it would otherwise be silently ignored).
```

### 1.5 `agents[]` (`AgentConfig`) {#agents}

Two entry shapes in one list — **declared** (full config) or **reference**
(`{name, from_vip}`, everything else from the VIP manifest; extra keys rejected).

**A reference and the bench that holds it agree on the interface's reset**
(quick-uvm 1.5.0, QuickUVM#147; `npm run test:e2e` scenario 24 asks for each).
Refused, with a teaching message: a VIP whose interface takes a reset on a bench
that connects none (since 1.4.0 for a VIP whose manifest names the port; since
1.5.0 also for a VIP generated before 1.4.0, read from the header of its
`<interface>.sv`); a VIP whose interface takes NO reset on a bench whose top
drives one — written, inferred or a list; a VIP reset of another name than the
one the bench connects; a VIP with a reset on a `kind: selftest` under a reset
list (the selftest top puts every interface on the clock alone). 1.4.0 exited 0
on the last three, with a bench that does not elaborate or hangs.

**On a subsystem top** (quick-uvm 1.8.0, QuickUVM#145; scenario 21) a reference
whose interface takes a reset is accepted (1.4.0 – 1.7.0 refused it): the top
drives the port from its boundary reset or, with `block:`, from that block's —
at the level the VIP waits for, which the manifest says since 1.8.0
(`reset_active_low`, next to `reset:`). Refused: a manifest without that key
(a VIP generated before 1.8.0 — "generate the VIP again"), and a `block:` with
no reset. A reference without a reset gets the clock only.

| key | type | default | notes |
|-----|------|---------|-------|
| `name` | str | **required** | A SystemVerilog identifier (1.9.0; up to 1.8.0 only spaces were refused, and `my-agent` generated class names no compiler takes). It only ever starts a name, so a reserved word is accepted (`int` → `int_driver`); `uvm` is refused (`class uvm_agent extends uvm_agent`). Architect's name boxes refuse the reserved words too: the conventional `interface` / `sequence_item` carry a suffix, but the name is shown on its own. |
| `interface` | str | **required** | no defaulting from `name`. An identifier and no reserved word (1.9.0), as `sequence_item`. **Unique per bench, letter case ignored** (1.6.0, QuickUVM#138): `Two generated files are named 'a_if.sv': …` (two names that differ by case: `… — one file wherever letter case is not told apart (Windows, macOS)`); refused at load, on every platform. Up to 1.5.0 the file was written twice, exit 0, `*E,DUPIDN` on the instance in tb_top. Architect says it before a generate: `agent-name-shared`, with a repair. |
| `sequence_item` | str | **required** | no defaulting from `name`. **Unique per bench, letter case ignored** (1.6.0, QuickUVM#138): two agents with one `sequence_item` are one `<sequence_item>.svh` and refused at load (`Two generated files are named …`), and so is an item named like another agent's component class (`a_driver`) or like a file of a `from_vip` agent. Up to 1.5.0: exit 0 — `*E,DUPIDN` flat, `*E,NOTCLM` packaged. Not refused: a class and an interface of one name (two files, `.svh` and `.sv`; they elaborate), and one item with one content for two agents that each have a package of their own (two boundary agents of a subsystem top with the same ports). |
| `seq_item_style` | `manual` \| `field_macros` | `manual` | |
| `active` | bool | `true` | |
| `block` | str | — | **subsystem top only** (1.8.0, QuickUVM#145): the name of a composed block (`subenvs[].name`); the boundary agent runs in that block's clock and reset domain (`.clk(<b>_clk), .rst_n(<b>_rst_n)`, the block's period, it waits for the block's reset). Also on a `from_vip` reference, where it replaces the VIP's own clock / reset. Refused: no `subenvs`, an unknown block, a nested subsystem, a combinational block, a block whose reset its own agent drives, next to the agent's own `clock:` / `reset:`, a port named like the block's reset; since 1.13.0, pins driven a full period late on the block's clock. Architect: the "Runs on" row (`setAgentBlock`). |
| `ports` | `{inputs:[], outputs:[], inouts:[]}` | all `[]` | see §1.5.1 |
| `sequences` | list | `[]` | `{name (req), kind: random|incrementing|directed|reset|error|nested = random, count: 100, field, steps[]}` |
| `fields` | list | `[]` | extra non-port item fields: `{name (req), element_width: 8, kind: dynamic|queue, randomize: true, min_size: 0, max_size: 64, bound_size: true}` |
| `constraints` | list[str] | `[]` | verbatim SV constraint bodies, with or without the closing `;`: **each is rendered as one statement** (1.6.0, QuickUVM#131) — the `;` is added only where the statement needs one: not after the entry's own, not after the `}` of a constraint set (`if`, `else`, `foreach`, `->`), and before a trailing `//` comment, not inside it; a `}` that closes an expression (`inside {…}`, `dist {…}`) still gets it. Compiled and simulated (nine shapes). Three readings to know (generated and read, not compiled): a bare concatenation as the whole body (`en -> {b, c}`) is taken for a constraint set and gets NO `;` — end the entry yourself, or parenthesize it; a `;` written after a set's `}` (`if (en) { … };`) and a doubled one (`x != 0;;`) are written out as they are, an empty statement. Up to 1.5.0 one was appended whatever the entry was: `x != 0;` became `x != 0;;`, exit 0, and did not compile. Architect's gestures write the body without the `;` (one form in the file), and keep it where the generator would not add it back |
| `emit_when` | str \| null | null | monitor gating expression |
| `parameters` | list | `[]` | `{name (req), type: int, default (req int)}` |
| `instances` | list | `[]` | per-instance param overrides `{name (req), values: {param: int}}`; requires `parameters` (`agent 'ch': `instances` requires `parameters` — each instance overrides the agent's parameter values.`) |
| `replicas` | int | `1` | replicate the agent N× onto one vectored DUT; needs a reset the top drives — `reset: {external: true}` or, since 1.2.0, one left unset that no agent declares (re-probed on 1.9.0); without one: (`` `replicas` (agent 'cmd') needs `reset: {external: true}` — a shared vectored DUT binds the top-level reset net. ``). Refused next to `virtual_sequences` or a test's `vseq` (1.9.0: a test starts every replica's default sequence, and the virtual sequencer has no handle for a replica) |
| `clock` | str \| null | null | multi-clock: which `clock:` domain this agent samples |
| `reset` | str \| null | null | multi-reset: which reset domain gates this agent |
| `reset_port` / `reset_port_active_low` | str/bool \| null | null | agent-side reset output port |
| `assertions` | bool | `false` | interface SVA scaffold |
| `mode` | `initiator` \| `responder` | `initiator` | reactive agents |
| `request_valid` | str \| null | null | **`mode: responder` only** (validator-enforced); names a SAMPLED (`outputs`) 1-bit port. **Required** by `mode: responder`. |
| `request_ready` | str \| null | null | **`mode: responder` only** (validator-enforced) + needs `respond: on_request`\|`pipelined` (the shapes whose monitor publishes the request). The READY half of the request handshake — may name a driven OR a sampled port, must differ from `request_valid`. *(was documented here as initiator-side — wrong; `examples/axi_handshake` puts it on a responder.)* |
| `respond` | `on_request` \| `prefetch` \| `combinational` \| `pipelined` | `on_request` | responder timing contract; **`mode: responder` only** — a non-default value on an initiator is now an error (it used to be accepted and silently ignored). |
| `reorder_by` | str \| null | null | **`respond: pipelined` only** (and hence responder-only); **required** by `pipelined`. A SAMPLED port, ≤ 31 bits, ≠ `request_valid`. |
| `reorder_policy` | `priority` \| `round_robin` \| `random` | `priority` | non-default is **`respond: pipelined` only** |
| `proactive` | bool | `false` | hybrid: a responder that also takes proactive stimulus. **`mode: responder` + `respond: on_request` only**, and incompatible with `idle`. |
| `idle` | dict[str,int] | `{}` | idle port values driven between items; **`mode: responder` only** (it selects the continuous, non-blocking responder driver) and incompatible with `proactive` |
| `from_vip` | path | — | *reference entries only*; resolved by `from_yaml` relative to the config file |

Reference entries outside `from_yaml` fail loudly:

```
Value error, `from_vip` reference entries are resolved by ProjectConfig.from_yaml (it reads the VIP manifest relative to the config file); a bare model_validate cannot resolve them.
```

Missing manifest (CLI): `Error: Invalid config: agent 'io': VIP manifest not found: /abs/path/nope.qvip. Generate the VIP first (kind: vip).`

#### 1.5.1 Ports (`PortConfig`)

| key | type | default | notes |
|-----|------|---------|-------|
| `name` | str | **required** | an identifier and no reserved word, once per agent; not `clk` or `cb1`, which the generated interface has already (1.9.0) |
| `width` | int | `1` | ≥ 1 (1.9.0; 0 and negative ones gave a 1-bit signal) |
| `width_param` | str \| null | null | width from a declared parameter |
| `randomize` / `rand_mode` | bool | `true` | on an inout, of what the bench drives (`<n>_o`, `<n>_oe`): `randomize: false` leaves the line released until a sequence drives it (1.9.0; ignored before) |
| `open_drain` | bool | `false` | inouts only (1.9.0 refuses it elsewhere); `pullup: false` — a pullup is mandatory for open-drain nets (validator-enforced). `pullup` on an output makes the signal a net with a weak 1 (1.9.0; ignored before), on an input it is refused |
| `enum` | dict[str,int] \| null | null | symbolic values (also drives symbolic coverage bins). The value names are declared at PACKAGE level: two enums of one package cannot share a name — the whole bench in the flat layout, one agent in `layout: packaged` and in a block a subsystem composes. **Refused at load** (1.6.0, QuickUVM#130): `enum value name 'IDLE' is declared twice in one package: by … and by …`; the enum members of a `struct:` port count, and the covered enums of two probes are held to the same rule. Up to 1.5.0: exit 0, `*E,DUPIDN` at compile. Architect says it before a generate (`enum-clash`) and refuses the edit that introduces it. Refused on an inout, as `type` and `struct` are (1.9.0: a line can read z or x) |
| `type` | str \| null | null | user SV type name |
| `packed_dims` | list[int] \| null | null | |
| `struct` | list \| null | null | inline struct members `{name, width: 1, packed_dims, struct, enum}` (recursive) |
| `constraint` | str \| null | null | per-port constraint expression, with or without the closing `;` (rendered as one statement, like `constraints` — 1.6.0; Architect's port editor writes it without). On an inout it is over `<n>_o` / `<n>_oe`; one that names the line `<n>` is refused (1.9.0) |

#### 1.5.2 The sequence library and a test's selector (probed on 1.3.0, Nov 2026) {#sequence-library}

`agents[].sequences[]` entries are `{name (req), kind = random, count = 100,
field, steps[]}`; each generates `<name>.svh` with `class <name>`, next to the
default `<agent>_seq`. `tests[].sequence = {agent (req), name (req), count}`
runs one instead of the default; a virtual-sequence step may name one too.
What `generate` does with each shape (the messages verbatim):

| shape | result |
|---|---|
| `kind: random` / `incrementing` | a complete body (`count` items; `incrementing` steps `field` 0, 1, 2, …) |
| `kind: directed` / `reset` / `error` | a skeleton: the `body` pragma holds a loop of `count` randomized items, to be replaced |
| `kind: nested`, `steps: [a, b, a]` | starts the sibling sequences in order on its own sequencer; a step may repeat |
| `incrementing` without `field` | `sequence 's': kind 'incrementing' requires a 'field' to step.` |
| `field` on an enum / typed port | `steps field 'f', which is enum/typed/composite — 'incrementing' needs a plain integral field.` |
| `field` on a port with a `constraint` | `which also has a per-field constraint — stepping and constraining the same field conflict.` |
| `field` on a sampled port | `which is not a randomizable input port.` |
| `nested` step that is nested | `step 'n' is itself nested — only non-nested sequences may be composed (avoids cycles).` |
| `count: 0` | `sequence 's': count must be >= 1.` |
| a name equal to the agent's `<agent>_seq` | `collides with the generated default sequence — choose another name.` |
| a SystemVerilog keyword as name | `sequence name 'begin' is a SystemVerilog reserved word` |
| **the same name on two agents** | 1.6.0: `Two generated files are named '<name>.svh': sequence '<name>' of agent 'a', and sequence '<name>' of agent 'b'. …` (up to 1.5.0: exit 0 — one file, included twice in the package) |
| **a name that is a test, a virtual sequence, another agent's `<agent>_seq`** | 1.6.0: the same refusal, naming whose the two files are (up to 1.5.0: exit 0 — the two classes shared one file name) |
| a test or a sequence named `reg_test` (or `<dut>_reg_cg`, `<dut>_reg_cb`) on a bench with a `register_model` | 1.6.0: `'reg_test' (…) is also the name of a class the register model generates, in '<dut>_reg_test.svh'` — in the flat layout; a TEST named `reg_test` in the packaged one too |
| **a name every sequence has** (`body`, `req`, `start`, `copy`, `type_id`, …: UVM's variables and methods), a sequence a TEST starts named like a member of `uvm_component` (`status`, `run`, …), a TEST of such a name or `e` / `env_cfg` / `factory` | 1.13.0: `` `body` is a method that every sequence has from UVM's `uvm_sequence`, so inside the class `body` that name is the method …`` (up to 1.12.0: exit 0; not every simulator compiled it) |
| **a scoreboard, port, probe or register-model class with a name its generated class has already** (`env_cfg`, `<agent>_agnt`; `create`, `type_id`; `mon_cb`) | 1.13.0: `scoreboard 'env_cfg' would declare 'env_cfg' in the generated d_env, which uses that name itself. Rename it.` — the whole set is `nameProblems` (`src/membernames.ts`), compared with the generator by scenario 30 of `test:e2e` |
| test with `sequence` and `vseq` | `set either 'sequence' (single-agent) or 'vseq' (virtual sequence), not both.` |
| test `sequence.count` on a nested sequence | `is a nested sequence-of-sequences and has no item count to override — set count on its steps instead.` |
| test `sequence` on a passive agent | `sequence selector targets passive agent 'b' — a passive agent builds no sequencer to run on.` |
| test `sequence` on an agent with `replicas` > 1 / `instances` | `a `sequence` selector is not supported on a multi-instance agent` (a sole replicated agent; next to a second agent the bench is refused earlier: `must be the SOLE agent for now`) |
| an agent named `x` next to a library sequence `x_seq` (or `x_driver`, …) of another agent | 1.6.0: `Two generated files are named 'x_seq.svh': …` (up to 1.5.0: exit 0 — the agent's class and the sequence shared one file) |
| `tests[].vseq` naming no declared virtual sequence | `vseq 'v' is not a declared vsequence` |
| sequences declared on a passive agent | exit 0 (generated, nothing can run them) |

The rows marked 1.6.0 exited 0 up to quick-uvm 1.5.0 (QuickUVM#129), which is
why Architect checks the names itself (`sequenceNameBlocker` and
`agentNameVsSequences`, `src/yamlops.ts` / `src/sequences.ts`) — it still
does, so the refusal comes with the gesture and not at the next generate. Also measured: **a
test's `num_items` is what the default sequences send in that test** (1.7.0,
QuickUVM#132; simulated): when the tests that may start a default sequence do
not all send one count, each sets its own in the config DB at the top of its
`build_phase` (`uvm_config_db#(int unsigned)::set(this, "*", "num_items", N)`;
a `set` of the user's in the section below wins) and `<agent>_seq` reads it in
`body`; a bench whose tests all send one count is generated as before. Up to
1.6.0 `<agent>_seq` repeated `tests[0].num_items` — the FIRST test's — whichever
test started it. **On a test that starts no default sequence the key is refused**
(1.9.0): next to `sequence:` (`` `num_items: 555` is not read next to
`sequence: two_beans` ``) or to a `vseq:` made of library sequences only, nested
ones included; the default, 100, written out is accepted, and so is any count next
to a replicated or multi-instance agent, whose test forks every instance's default
sequence whatever its `vseq:` says. Up to 1.8.0 it was accepted and read nowhere.
Architect closes the test's Items row there (`itemsUnread`). A responder-only bench sends nothing: each test waits its own
`num_items` clock periods — and so does one whose agents are all passive (1.9.0; before, its tests started a sequence on a sequencer that is not there) — (edges of the primary agent's clock; `#(N * period)`
when the DUT drives it). On a composition the top's tests do not reach the
blocks' sequences that way, and `generate` names each test whose count is not
what it sends. An agent parameter named `count` is refused where the sequence
declares a member of that name.

### 1.6 `analysis:` {#analysis}

**Presence — even `{}` — switches from implicit to declared wiring** (see §3).
A null in any spelling is NOT presence: `analysis:` with no value, `~`,
`null`, an anchored null (`analysis: &a`) and an alias of a null all resolve
as implicit. `analysis: ""` and `analysis: []` are REFUSED (a pydantic
model-type error), as is any other value that is not a mapping (probed on
1.4.0 with `resolve`, Dec 2026; `test:e2e` scenario 17). Architect reports
them as `analysis-not-mapping`, and its add gestures turn an empty `""` /
`[]` into the mapping they write into.
Keys:

| key | type | default | notes |
|-----|------|---------|-------|
| `coverage` | list | `[]` | entries are **bare agent names** (routing: instantiate+connect that agent's `<agent>_cov`) **or rich mappings** `{agent (req), coverpoints[], crosses[], goal}` which also generate covergroup content |
| `scoreboards` | list | `[]` | see below |

Rich coverage entry internals: `coverpoints[] = {field (req), bins[], illegal_bins[], ignore_bins[], transitions[], at_least, auto_bin_max}`;
bin = `{name (req), value | range: [lo,hi] | values: [..]}`; transition = `{name, seq}`;
`crosses[]` = list-of-fields shorthand **or** `{fields (req), name, bins[]}` with
cross-bin `{name, kind: bins|ignore_bins|illegal_bins, select}`.

Scoreboard entries (`ScoreboardSpec`):

| key | type | default | rule (verbatim) |
|-----|------|---------|------|
| `name` | str | `sbd` | |
| `source` | str | **required** | agent name, or on compositions `<subenv>.<agent>` / a boundary-agent name. `analysis.scoreboards 'sbd' references unknown source agent 'nope'.` **Every scoreboard is typed with its `source` agent's item** (1.6.0, QuickUVM#137; simulated flat and packaged). Up to 1.5.0 a sole single-stream scoreboard was typed with `agents[0]`'s item whatever `source` said: with `source` on another agent the bench generated and did not elaborate (`*E,TYCMPAT`); Architect reported it (`sb-source-not-first`) until the 1.6.0 minimum. Unrelated to scoreboards, and still a rule: **only the FIRST agent of a flat bench may be parameterized** (`only the FIRST agent of a flat bench may be parameterized … reorder it first`). |
| `monitor` | str \| null | null | absent ⇒ single-stream. `analysis.scoreboards 'sbd': monitor must differ from source (a two-stream scoreboard needs distinct in/out streams); omit monitor for a single-stream scoreboard.` |
| `match` | `in_order` \| `out_of_order` | `in_order` | |
| `match_key` | str \| null | null | `scoreboard 'sbd': match_key is only used with match='out_of_order'.` |
| `max_latency` | int \| null | null | `scoreboard 'sbd': max_latency must be >= 1 cycle.` **Two-stream scoreboards only** (1.9.0: `max_latency needs a two-stream …` — with one stream both values come from one transaction); applied with both match modes. Up to 1.8.0 it was dropped on a bench's only scoreboard, single-stream, and next to a second one compared a transaction with itself. Architect: the row exists with a monitor, removing the monitor removes the bound, and one written by hand is the `latency-needs-monitor` error. |
| `window` | `{boundary (req), length (req)}` \| null | null | windowed N:1 statistic checking (single-stream only) |
| `reference_model` | `{language: sv|c}` | `{language: sv}` | per-scoreboard predict() language (C via DPI bridge). **`c` is legal on ONE shape** (probed on 1.3.0, again on 1.6.0): the bench's sole scoreboard, single-stream, unwindowed, no `replicas` / `instances` / parameterized agent, not on a composition, the fields of the scoreboard's `source` agent ≤ 64 bits — `reference_model.language 'c' needs the SOLE scoreboard (multi-scoreboard benches emit one SV predict() per set — the language would be silently ignored).`, `a two-stream scoreboard requires reference_model.language 'sv'`, `a windowed scoreboard needs a SystemVerilog reference model`. Architect's `cPredictorBlocker` (`src/quickuvm.ts`) holds them. **The walls outside the scoreboard** (a one-agent bench with a C scoreboard, then the one change): a field over 64 bits — input, output or inout, packed dimensions multiplied, struct members added — on the scoreboard's **source** agent (`reference_model.language='c': field 'x' is 65 bits, but the GENERATED DPI-C bridge marshals <=64-bit SCALARS by value.`; 1.6.0: with two agents and the scoreboard on the second, 65 bits on the second is refused and 65 bits on the first **generates** — up to 1.5.0 the bridge carried the FIRST agent's fields, and it was the other way round); `replicas` / `instances` (`reference_model.language 'c' is not supported with `instances`/`replicas` (those paths emit per-instance SV predict() files — the language would be silently ignored).`); `parameters` on ANY agent (`a parameterized agent requires reference_model.language 'sv' (DPI-C marshaling needs concrete field widths).`); a composition — single-stream (`a composition scoreboard is two-stream — name a `monitor:` endpoint`, which a SystemVerilog scoreboard gets too) or cross-block (`match/match_key/max_latency/window/reference_model are not supported on a composition scoreboard yet`). **Not walls** (exit 0, the `.c` file generated): a port with `type:` or `enum:`, a second agent (wide or not), a `from_vip` agent, a passive agent, a responder, `seq_item_style: field_macros`, `layout: packaged`, `kind: selftest`, a probe, a register model, a second clock domain, a reset list. (`kind: vip` refuses any `analysis.scoreboards`, C or not.) Architect's mutations refuse an edit that introduces one of the walls (`assertCPredictors`, `src/yamlops.ts`; `test:e2e` scenario 18 asks the generator for each). |

### 1.7 `register_model:` (`RegisterModelConfig`)

| key | type | default |
|-----|------|---------|
| `package` | str | **required** (external RAL package name) |
| `block` | str | **required** (uvm_reg_block class) |
| `map` | str | `default_map` |
| `bus_agent` | str | **required** (an agent of the bench; refused: a responder without `proactive`, `replicas` > 1. A **passive** one is a UVM error in every test (the register map is given a null sequencer), not only in the register tests: quick-uvm up to 1.12.0 generates it, 1.13.0 refuses it) |
| `adapter` | str | `reg_adapter` |
| `use_predictor` | bool | `true` |
| `reg_test` | bool | `true` |
| `csr_tests` | list of `hw_reset` \| `bit_bash` \| `rw` \| `mem_walk` \| `shared` | `[]` |
| `coverage` | bool | `false` (generates a RAL-driven per-register coverage collector) |
| `backdoor_root` | str \| null | null |
| `reg_test_door` | `frontdoor` \| `backdoor` | `frontdoor` |
| `frontdoor` | str \| null | null (custom `uvm_reg_frontdoor` class) |

Presence adds `reg_adapter.svh` + `<dut>_reg_test.svh` (proven by diff) and RAL
wiring in env/test; the RAL package itself is user-provided input.

### 1.8 `probes[]` (`ProbeConfig`) {#probes}

| key | type | default | notes |
|-----|------|---------|-------|
| `name` | str | **required** | shares the tb_top/config-DB namespace (collision rules below) |
| `path` | str | **required** | glued verbatim: `assign probe_if.pp = dut_inst.u_core.state_q[3];` (proven); **not validated** — a wrong path passes silently |
| `width` | int | `1` | no width-vs-path check: a wide signal silently truncates |
| `enum` / `type` / `packed_dims` / `struct` | as ports | null | `enum` gives symbolic coverage bins |
| `real` | bool | `false` | real-valued probe (SVA-only, no coverage) |
| `clock` | str \| null | null | **multi-clock benches: selects the sampling domain** (this is what lifted the old >1-clock refusal) |
| `coverage` | bool | `false` | generates `<dut>_probe_monitor.svh` (in every layout since 1.10.0 — A21, §2) |

Refusals (verbatim):

```
Value error, whitebox `probes` are not yet supported on a subsystem bench (`subenvs`): paths are relative to one DUT instance, but a composed bench has per-leaf DUTs. Probe the leaf block's own config instead.        (up to 1.13.0)
Value error, whitebox `probes` have no place in the configuration of a subsystem (`subenvs`): a `path` is relative to one DUT instance, and this bench has one per composed block. …        (since 1.14.0)
Value error, probe 'clk' collides with a clock net — probe names share the tb_top / config-DB namespace; rename the probe.
Value error, probe 'cmd_req' collides with agent 'cmd' port — probe names share the tb_top / config-DB namespace; rename the probe.
Value error, probe 'cmd_if' collides with agent 'cmd' interface — probe names share the tb_top / config-DB namespace; rename the probe.
Value error, whitebox `probes` are not yet supported with multi-instantiated agents (`instances`): there is no single DUT instance to resolve paths against.
```

A composition whose BLOCK declares probes is refused by 1.10.0 to 1.13.0 (1.14.0
carries them: §2-A22; up to 1.9.0 it
exited 0 and nothing observed them — A22): `subenv 'u_p': block 'p' declares
whitebox `probes` ('st'), which a composition does not carry yet […] Keep the
probes in a configuration of the block's own bench, and compose one without them.`

Allowed now (proven by generation): probes + multi-clock (with per-probe
`clock:`), probes + `replicas`.

### 1.9 `tests[]` and `regress:`

`TestConfig`: `{name (req), num_items: 100, sequence: {agent (req), name (req), count} | null, vseq: str | null, seeds: int | null}`.
`seeds` without a `regress:` block is rejected:

```
Value error, tests ['t'] set `seeds`, but there is no `regress:` block — seeds is the per-test seed count in the regression matrix and renders nothing without one.
```

`RegressConfig`: `{simulator: xcelium, filelist: '../sim/xrun.f', seeds: 1, coverage: true}`;
`simulator` takes only `xcelium`. `runs: [{name, test, plusargs}]` (hand-written)
are more runs of the tests: `test` must exist, and a run cannot have a test's name.
Presence generates a `Makefile` (elaborate-once tests×seeds matrix + coverage
merge). Note: `xrun` exits 0 on `UVM_ERROR` — the Makefile's verdict block
greps severities; Architect should not infer pass/fail from exit code either.

#### 1.9.1 `knobs:` — declared configuration fields (1.14.0) {#knobs}

An older quick-uvm refuses the key, wherever it stands. Probed on the development
branch of 1.14.0 (scenario 31 of `test:e2e` asks it again).

**Declared** in a list, each `{name (req), width | type | enum (exactly one),
default (req), description}`:

- `agents[].knobs`: fields of `<agent>_cfg`. Not on a `{name, from_vip}` entry: the
  VIP declares them, and its manifest lists them.
- top-level `knobs: {env: [...], test: [...]}`: fields of `<dut>_env_cfg` and of
  `<dut>_test_cfg`, declared once for all tests. Refused on a `kind: vip`.
- `width` is 1 to 64 (unsigned); `type` is only `int` (32 bits, signed); `enum` is
  `{name: number}`, each number 0 to 2147483647 and once.
- a name cannot be one that the class has already (UVM's, `is_active`, `vif`, the
  typedef `<field>_e`, another field, a value), nor begin with `uvm_`. A value that a
  port's `enum:` also has must have the same number there.

**The address** of a field is `<container>.<field>`: `jb.idle_cycles`,
`env.expect_error`, `test.bursts`; in a composition `left.jb.idle_cycles` for the agent of
a block and `left.expect_error` for the block's environment (no `env` in the middle; the
fields of a block's tests are not there). With a field in the bench, no agent and no
block may be named `env` or `test`, and no test, sequence or block `<dut>_plusargs` (or
`<dut>_test_cfg`, with a field of the tests). Nor may a port's `enum:` value: in the flat
layout either of the two, in the packaged one `<dut>_test_cfg` only, in a composition
neither. With a field of the
tests no entry of an agent's `instances:` may be named `test`. A block composed twice has
its subenv's name before its classes, so a field of its agent `rx` cannot be named
`left_rx_cfg` or `left_rx_if`, nor one of its environment `left_rx_cfg` or
`left_<block>_env_cfg`.

**Values**: `tests[].knobs: {<address>: <value>}`, and for a run of the regression
`regress.runs[].plusargs: {knob.<address>: <value>}`. The command line has
`+knob.<address>=<value>`. `resolve` lists the fields, their default and the tests'
values under `configuration` (`declared_in`: `here`, `block` or `vip`).

The file is YAML 1.1 here as everywhere: `on` without quotes is a boolean and not the
name of a value, and `010` is 8; a `description:` that is a date or a number needs
quotes. An explicit tag counts (`!!int 010`, `!!bool yes`), and a merge key (`<<:`) is
resolved by quick-uvm. Architect says nothing about such a file in Problems, and shows the
values that come that way, not the fields. A gesture there is judged on the resolved file,
a removal too, and is refused where it would write a list over one that the merge key
brings. What is taken away does not let another one in from there: the `knobs:` that is
left with nothing in it stays (`knobs: {}`).

**In Architect**: the list "Configuration" in Properties edits what this file declares,
and on a test the values it gives (docs/05). A field of a block or of a VIP is changed in
the file that declares it. The plusargs of a run, and a value that code or the command
line gives, have no row: the panel shows what is configured, not what a run used.

### 1.10 `virtual_sequences[]` (`VseqConfig`)

`{name (req), mode: sequential|parallel = sequential, body: [{agent (req), sequence (req)}]}`.
Steps are validated against the agent's sequence library:

```
Value error, vsequence 'v': step references unknown agent 'nope'.
Value error, vsequence 'smoke_vseq': step sequence 'cmd_random_seq' is not a library sequence of agent 'cmd' (nor its default 'cmd_sequence').
```

The default per-agent sequence is **`<agent>_sequence`**. A test runs a vseq
only if `tests[].vseq` names it. With **no** explicit vseqs, ≥2 agents, and
`auto_virtual_sequences: true` (default), the generator emits
`<dut>_base_vseq.svh` + `<dut>_vseq.svh` + `<dut>_virtual_sequencer.svh` and
wires `<dut>_vseq` into the generated tests (see §3 — a deletion hazard).

### 1.11 `subenvs[]` / `connections[]` {#subenvs}

`SubenvConfig`: `{name (req: instance name), config (req: path relative to the top yaml), params: dict[str,int] = {}, namespace: bool|str|null}`.
`params` values must parse as int (Pydantic `int_parsing` error otherwise), and
each key must be a declared parameter of some agent in the child:

```
Value error, subenv 'u_a': params override 'W' is not a declared parameter of any agent in block 'blka' (declared: []).
```

`namespace`: two subenvs sharing the **same** config file are auto-namespaced
by subenv name (`lo_*`/`hi_*` class/file prefixes — proven); `namespace` lets
you force/name that behavior explicitly.

`SubenvConnection`: the YAML keys are **`from`/`to`** — the declared aliases
(`src: str = Field(alias="from")`), the spelling of every example and of the
error texts. `src`/`dst` are the Python field names, accepted only because the
model has `populate_by_name` (re-read on 1.8.0, Dec 2026; this paragraph called
`src`/`dst` canonical and `from`/`to` the old spelling — the reverse).
Architect writes `from`/`to` and reads both. Endpoint grammar `<subenv>.<port>` (first token = `subenvs[].name`);
with boundary agents, a top-level agent's port can be an endpoint too. Rules
(verbatim):

```
Value error, connection 'to' 'u_b.blkb_in': block 'u_b' agent 'blkb_a' is active and would drive 'blkb_in', conflicting with the connection — make it passive (active: false).
Value error, connection 'u_a.blka_out' -> 'u_w.w_in': width mismatch (8-bit output driving a 4-bit input) — would silently truncate/pad.
```

Generates a physical assign in tb_top (proven):
`assign u_bp_blkbp_if_inst.bp_in = u_a_blka_if_inst.blka_out;`

Composition rule messages are in [§4](#composition-rules).

### 1.12 Internal fields & the rename/move ledger {#internal-and-renamed-keys}

Runtime-only fields (`exclude=True`, set by the loader; **rejected as user
input** with the messages shown): top-level `clocks`, `resets`,
`subenv_scoreboards`, `subenv_configs`, `subenv_namespaces`,
`original_dut_name`, `coverage_models` (under `analysis`), agent
`original_name`/`is_reference`/`ref_filelist`, dut
`reset_active_low`/`external_reset` (now internal storage for the `reset:`
union).

Full teaching-error ledger (old spelling → verbatim rejection; all reach stderr
in the standard format, so Architect can regex them for migration quick-fixes):

| old | verbatim error (core) |
|-----|------------------------|
| top `scoreboards:` | plain `Extra inputs are not permitted` (never existed as a top key) |
| top `subenv_scoreboards:` | `top-level key 'subenv_scoreboards:' is internal (set by the loader) and is not valid user configuration — cross-block scoreboards moved under `analysis.scoreboards` (same {name, source, monitor} shape; endpoints may be dotted leaf paths or a bare boundary-agent name).` |
| top `coverage_models:` | `…moved INTO analysis.coverage — a rich entry {agent, coverpoints, crosses, goal} declares the routing and the covergroup content in one place.` |
| top `reference_model:` | ``…moved ONTO the scoreboard it configures: `analysis: {scoreboards: [{name: sbd, source: <agent>, reference_model: {language: c}}]}` — the language governs one predict() body, never the bench.`` |
| top `agent_refs:` | ``…moved INTO `agents:` as reference entries — {name: <agent>, from_vip: <path to .qvip>} (an agent is declared OR referenced, in one list).`` |
| top `resets:` | ``…declare reset config under the top-level `reset:` key — a MAPPING for the single reset ({active_low, external}) or a LIST of domains (was `resets:`), mirroring `clock:`.`` |
| top `clocks:` | ``…declare multiple clocks as a LIST under `clock:`.`` |
| dut `external_reset:` / `reset_active_low:` | see §1.3 |
| agent `trans_style:` | `agent key 'trans_style:' was renamed to 'seq_item_style:' — update the config (the old key would otherwise be silently ignored).` |
| agent `transaction:` | `…renamed to 'sequence_item:' —…` |
| agent `count:` | `…renamed to 'replicas:' —…` |

---

## 2. Verdicts A1–A26 {#verdicts}

**A1 — CONFIRMED.** `dut: {name (req), clock: 'clk', reset: 'rst_n', combinational: false}`.
Combinational DUT: `combinational: true` (probe accepted; `reset: ''` disables
the reset port). Polarity/externality moved out (see A-reset row in §0).

**A2 — PARTLY WRONG.** `name`, `ports.{inputs,outputs,inouts}[] {name, width=1}`,
`active: true` default, `parameters:` — all confirmed. **WRONG**: `interface`
and `sequence_item` do NOT default from the agent name — both are required
(probe: `Field required`; even the README quickstart spells them out).

**A3 — CHANGED.** Scoreboards live at `analysis.scoreboards` (top-level
`scoreboards:` never validates). Shape confirmed (`source` req, `monitor`
optional ⇒ single-stream, `match` default `in_order`, `match_key` only with
`out_of_order` — wall confirmed verbatim) **plus** new: `max_latency` valid in
both modes (but dropped on a bench's only scoreboard when it is single-stream —
§1.6, Dec 2026), `window:`, per-scoreboard `reference_model:`, `name` default `sbd`.

**A4 — CONFIRMED**, with the step-validation rules quoted in §1.10.

**A5 — CONFIRMED.** Verbatim:
`` `subenvs` require `layout: packaged` (each child block is a reusable env package that the top composes). ``

**A6 — CONFIRMED.** `dict[str,int]` enforced by Pydantic (`int_parsing` error on
strings); undeclared-parameter wall quoted in §1.11.

**A7 — CONFIRMED** (diff-proven). No `analysis:` → env contains
`// Scoreboard (wired to primary agent: cmd)` + `duta_scoreboard sbd;` and
`cmd_cov cov;` with both connected. `analysis: {}` → neither is created;
comment reads `// Declared analysis connectivity (per analysis: block)`.
The extension's `keepAnalysis` rule stands.

**A8 — CONFIRMED.** `<agent>_cov.svh` is generated in both modes; `analysis`
controls only env wiring.

**A9 — WRONG NOW (was true at 0.9.2).** `agents` + `subenvs` is **accepted**:
top-level agents become *boundary agents* at the composition top (probe:
ACCEPTED; committed example family exists). The "hybrid is forbidden" hard
diagnostic must be removed; boundary agents can also be `connections` endpoints
and cross-block scoreboard endpoints (bare name).

**A10 — CONFIRMED.** Verbatim:
`a subsystem bench composes >=2 child block envs (declare at least two `subenvs`).`

**A11 — CONFIRMED + refined.** Distinct configs share a namespace. Two
distinct collision walls, both verbatim:

```
subenv 'u_c': block name 'blka' (dut.name) collides with another block or the top — each must be unique.
subenv 'u_d': agent name 'blka_a' collides with another block — composed blocks share a namespace, so agent names/interfaces/transactions/sequences must be unique across them.
```

Two subenvs → the **same** config file: OK and now **auto-namespaced** per
instance (`lo_blka_a_agent.svh`, `hi_…` — proven), controllable via
`subenvs[].namespace`.

**A12 — CONFIRMED.** A subenv whose config is itself a subsystem generates
(74-file probe). Each level needs ≥2.

**A13 — CONFIRMED.** Verbatim:
`subenv 'u_m': a composed clocked block must be single-clock (a nested multi-clock leaf is not supported yet).`

**A14 — CONFIRMED + additions.** Endpoint = `<subenv instance>.<port>`; output→
input; equal widths (wall quoted §1.11); single driver; destination agent must
be passive (wall quoted §1.11 — note it fires **per destination agent**, so
Architect's "passivate ALL owning agents" invariant remains right); physical
assign in tb_top (quoted). Additions: the keys are `from`/`to` (`src`/`dst`
validate too — the field names; corrected Dec 2026, see §1.11); boundary agents add a top-agent endpoint kind.

**A15 — CHANGED.** `subenv_scoreboards:` is gone (teaching error, §1.12). Same
`{name, source, monitor}` shape now lives in `analysis.scoreboards` with
`<subenv>.<agent>` dotted endpoints (agent-keyed, as before) or a bare
boundary-agent name. Cross-block scoreboard generation proven: emits
`<top-dut>_<name>_{scoreboard,predictor,comparator,reference_model}.svh`.

**A16 — CONFIRMED** for `connections` (absent ≡ `[]`, byte-identical, proven).
For cross-block scoreboards the container is now `analysis` — so the
**`keepAnalysis` rule applies to them too** (child list `scoreboards: []` may
be emptied; the `analysis` mapping itself must stay).

**A17 — CONFIRMED.** `width` default 1; no path-vs-width check; silent
truncation unchanged.

**A18 — CONFIRMED.** Proven output:
`assign probe_if.pp = dut_inst.u_core.state_q[3];` — path verbatim after
`dut_inst.`, never validated.

**A19 — CONFIRMED.** `probes: []` ≡ absent, byte-identical (proven). Safe to
clean up.

**A20 — CHANGED.** Still refused: probes+`subenvs` (new, clearer message —
§1.8), name collisions (clock/port/interface — §1.8), probes+`instances`
(§1.8). **No longer refused**: >1 clock domain (per-probe `clock:` selects the
sampling domain), and probes+`replicas` (generates cleanly).

**A21 — FIXED in 1.10.0** (simulated on Xcelium 25.09, 29 Dec 2026). `layout:
packaged` + a probe with `coverage: true`: the env package includes
`<dut>_probe_monitor.svh`. Up to 1.9.0 no package did, and the bench did not
compile (`*E,NOIPRT … Unrecognized declaration 'duta_probe_monitor'`).

**A22 — CARRIED since 1.14.0, refused by 1.10.0 to 1.13.0.** A leaf with probes
composed as a subenv. 1.14.0: the subsystem's `tb_top` has an interface
`<path>_probes` for each instance of the block, on the block's clock and reset (a
combinational block's on the top's clock, which has no reset), with
`assign <path>_probes.<name> = <path>_dut.<path in the block>;`. 1.10.0 to 1.13.0: the
composition fails at load (§1.8), nested compositions included; the leaf's own
bench generates, and `probes: []` is no probe. Up to 1.9.0 the subsystem
generated `blkp_probe_if.sv` with no instance, XMR or config_db entry, and
exited 0.

**A23 — FIXED.** `struct` + coverage (bare `analysis.coverage` entry over an
agent with a struct port) generates and **compiles clean** (xrun, 0 errors).
On a PROBE it still crashes (1.10.0, Dec 2026): `struct` with `coverage: true`
ends `generate` in a Python traceback (`probe_monitor.svh.j2`: `'list' object has
no attribute 'splitlines'`) and nothing is written. A struct probe without
coverage generates, and so does an enum probe with it.

**A24 — WRONG NOW (headline).** All config classes are `extra="forbid"`.
Verbatim, top level:

```
x_quickuvm_architect
  Extra inputs are not permitted [type=extra_forbidden, input_value={'ignored_ports': []}, input_type=dict]
```

Same `extra_forbidden` at every nesting level (dut/agent/test/scoreboard —
all probed). **No escape hatch exists, by design — and none was added.**
**Resolution (QuickUVM v0.10.0)**: the one datum Architect stored under
`x_quickuvm_architect` was promoted to the first-class, validated key
`dut.unverified_ports` (§1.3). Architect's migration: repoint the five
readers/writers (`yamlops.ts`, `configcheck.ts`, `config.ts`, `quickuvm.ts`,
`webview/main.ts`) from `["x_quickuvm_architect","ignored_ports"]` to
`["dut","unverified_ports"]` and delete the `x_` pruning logic. Rule going
forward: verification intent → propose a real schema key; view state → the
sidecar. No `x_` middle bin.

**A25 — CONFIRMED.** Flat output contains `<dut>.sv` (a stub module definition
that would shadow the real RTL) and `.svh` sources requiring `uvm_macros.svh`.
Excluding `quickuvm.outputDir` from source globs remains mandatory. Also note
regeneration writes `<file>.bak` backups by default (more files in outputDir).

**A26 — CONFIRMED with one format change.** `quick-uvm generate -c <yaml>
-o <dir>`; nonzero exit on failure. Validation errors now arrive as
`Error: Invalid config: N validation error(s) for ProjectConfig` — i.e. both
patterns Architect greps (`Error:` and `N validation error(s) for
ProjectConfig`) **co-occur on one line** and still substring-match. Unicode
`→` on stdout confirmed (keep `PYTHONUTF8=1`). Full contract in [§5](#cli-contract).

---

## 3. Mode-switching inventory {#mode-switching}

What deletion mutations may clean up. "Proven" = byte-identical diff of
generated trees on this commit.

| key | absence vs empty | evidence | extension guidance |
|-----|------------------|----------|--------------------|
| `analysis:` | **absence ≠ presence** — absent auto-wires primary-agent scoreboard + coverage; present (even `{}`) wires only what's listed | env diff §2-A7 | **never delete the mapping**; empty only the child lists (`scoreboards: []`, `coverage: []`). Cross-block scoreboards now live here too. |
| `probes:` | `[]` ≡ absent | byte-identical | safe to clean up |
| `connections:` | `[]` ≡ absent | byte-identical | safe to clean up |
| `subenvs:` | `[]` ≡ absent (bench is flat/leaf) | byte-identical | safe to clean up (composition rules stop applying) |
| `tests:` | absent ⇒ **default `[{name: test1}]`**; `tests: []` ⇒ **zero tests** (accepted; generates only `<dut>_base_test.svh`, so the bench has nothing to run) | introspection + generate probe | the two are NOT the same mode. Deleting the last test should drop the whole `tests:` key (falling back to the runnable `test1`) and say so — writing `[]` silently yields a bench with no test |
| `virtual_sequences:` | absent + ≥2 agents + `auto_virtual_sequences: true` ⇒ an **auto** `<dut>_vseq` is generated and wired into tests | file-set diff §1.10 | deleting the last explicit vseq can *resurrect the auto vseq* (delete-something-get-more-back, same trap class as `analysis`). Offer `auto_virtual_sequences: false` alongside the deletion. |
| `auto_virtual_sequences:` | `true` is the default; `false` removes auto files + unwires test1 | file-set diff (`duo_base_vseq/vseq/virtual_sequencer` + env/tb_pkg/test1 differ) | value-level knob, no presence semantics |
| `regress:` | presence adds `Makefile` (+ enables `tests[].seeds`) | file-set diff | removing it orphans `tests[].seeds` → now a **validation error** (§1.9); remove the seeds too |
| `register_model:` | presence adds `reg_adapter.svh`, `<dut>_reg_test.svh` + env/test wiring | file-set diff | plain content key; safe to remove as a unit |
| `clock:` / `reset:` | **mapping vs LIST are different modes** even at length 1 (list engages multi-domain nets/clkgen; proven: `clkgen.sv`+`tb_top.sv` differ) | tree diff | never collapse a 1-element list to a mapping (or vice versa) as a "cleanup" |
| `reset: {external: …}` | **who drives the reset** (§1.4.1): `true` ⇒ tb_top's generated block; absent ⇒ the same, unless an agent declares the port (since 1.2.0); `false` ⇒ an agent, refused if none declares the port (since 1.4.0). On 1.1.0 absent/`false` with no such agent was a dangling reference, exit 0 | generate probe, Nov 2026; 1.4.0 and 1.6.0, Dec 2026 | never delete `external: true` as a "default cleanup" unless an agent declares the port |
| `layout:` / `kind:` / `top_name:` | plain value knobs | — | no presence semantics |

---

## 4. Composition rules (current) {#composition-rules}

1. `subenvs` ⇒ `layout: packaged` (wall, §2-A5).
2. **≥2 subenvs** per level (wall, §2-A10). Nesting OK; the ≥2 rule applies per
   level (§2-A12).
3. **Hybrid is legal (new)**: the top may declare its own `agents` (boundary
   agents). The container `dut` is a combinational shell (`combinational:
   true, reset: ''`) — **with boundary agents too** (re-probed on 1.3.0, Nov
   2026): a clocked top fails generation's phantom-clock self-check
   (`tb_top.sv: clock 'clk' is not connected to the DUT …` — a
   *generation-time* error, after validation) whether it has agents or not,
   and whether the blocks are clocked or combinational. (This note used to
   say "a clocked `dut` and no boundary agents": the case with agents had not
   been probed, and Architect kept the clock of such a top.) Architect's
   `createSubenvs` makes the top a shell, agents or not, with the second
   block; `setDut` keeps it.
   **Both notes below describe quick-uvm 1.3.0 and older.** 1.4.0 (QuickUVM#144)
   declares and drives the boundary agents' `clk` whatever the blocks are, and
   renders what is listed under "Accepted and LEFT OUT"; Architect's rules for
   the two were limited to the generators before it (`generatorAtLeast(1, 4)`)
   and were removed when 1.4.0 became its minimum (30 Nov 2026).
   What 1.4.0 newly REFUSES on a subsystem top, each with a teaching message:
   a declared virtual sequence named like another generated file of the
   composition; `auto_virtual_sequences: false` with no active boundary agent
   and a test that names neither `vseq:` nor `sequence:`; a `clock:` unit that
   differs from the clocked blocks' while something is on `clk`; a `from_vip`
   agent whose VIP interface takes a reset; `sim: {bender: true}`. And at
   `generate`: a stale generated copy of a `from_vip` agent in the output
   folder, `clk` declared twice in the top.
   **The boundary agents' reset** (quick-uvm 1.8.0, QuickUVM#145; simulated on
   Xcelium 25.09, Dec 2026): up to 1.7.0 the boundary agents had no reset —
   their interfaces took `clk` alone and their stimulus started at time 0,
   while the blocks were still in reset. Where a composed block is clocked
   with a top-driven reset, or a `from_vip` agent's interface takes one, 1.8.0
   declares `rst_n` for the agents that name no `block`, released on an edge
   of `clk` once every clocked block is out of reset (the marked section
   `reset_generator_rst_n`: `wait (<b1>_rst_n === 1'b1 && …); @(posedge clk);`),
   and instantiates their interfaces `.clk(clk), .rst_n(rst_n)`. Over
   combinational blocks only, blocks without a reset, or reset-less VIPs the
   top is what 1.7.0 generated. A block whose reset its own agent drives is not
   waited for. 1.8.0 also refuses a boundary agent's PORT named like the reset
   its interface takes (`rst_n`, or its block's). With every boundary agent on
   a block and no combinational block, nothing runs on the top's `clk`: it is
   not declared, and the `clock:` unit check above does not apply.
   **The boundary agents' clock** (simulated on Xcelium 25.09, Nov 2026): the
   subsystem top instantiates their interfaces on `clk`
   (`cmd_if cmd_if_inst (clk);`) and declares and drives that net only when
   no leaf is clocked, or when at least one leaf is combinational
   (`subenv_top.sv.j2`). With EVERY leaf clocked each has its own
   `<leaf>_clk`, and `clk` is an implicit wire: exit 0, `*W,CSINFI implicit
   wire has no fanin (tb_top.clk)` at elaboration, `z` for the whole run, no
   `$finish` after 5 ms. An earlier version of this note said the interfaces
   "take the shell's pacing clock" — true with a combinational block, and the
   only case that had been generated. Architect reported it
   (`boundary-clock-undriven`) until the 1.4.0 minimum; the note for the
   generator is `docs/upstream-quickuvm-composition-findings.md`
   (QuickUVM#140).
   **What the top of a composition cannot have** — each probed on 1.3.0 (a
   combinational top with two boundary agents and two blocks, then the one
   change); Architect holds them in `compositionViolations`
   (`src/quickuvm.ts`) and refuses both to MAKE a composition of such a bench
   and to ADD one of them to a bench that already is a composition
   (`test:e2e` scenario 21):
   `analysis.coverage`, bare or rich (``a `subenvs` top does not wire
   `analysis.coverage` (this slice) — coverage belongs on the child blocks.``;
   a rich entry: `a `subenvs` top must not set register_model/coverage_models`);
   a single-stream scoreboard (`a composition scoreboard is two-stream — name
   a `monitor:` endpoint`); a scoreboard with `match: out_of_order`,
   `match_key`, `max_latency`, `window` or `reference_model: {language: c}`
   (`match/match_key/max_latency/window/reference_model are not supported on
   a composition scoreboard yet (cross-block sets are in-order two-stream SV
   this slice).`); `probes` (``whitebox `probes` are not yet supported on a
   subsystem bench (`subenvs`)``; since 1.14.0 ``whitebox `probes` have no place in
   the configuration of a subsystem (`subenvs`)``); `regress`, an empty mapping included
   (`` `regress` is not yet supported on a subsystem bench (`subenvs`)``);
   `register_model`; a `clock:` or `reset:` LIST (``a subsystem (`subenvs`)
   bench must not declare top-level `clock:`/`resets:` lists``); a boundary
   agent with `mode: responder` (``boundary agent 't2': `mode: responder` is
   not supported at a subsystem top yet``), with `parameters`
   (`parameters/instances/replicas are not supported at a subsystem top yet`)
   or with `replicas` > 1 (refused earlier, by the replicas rules: `must be
   the SOLE agent for now`, or `needs `reset: {external: true}`` on a sole
   agent); `kind: vip` (`these sections would be silently dropped from the
   output: ['connections', 'subenvs']`). `instances` was not probed on its
   own (it requires `parameters`).
   **Accepted on the top** (each generates): a two-stream scoreboard between
   two boundary agents, or from a boundary agent to a block's agent, also
   with `match: in_order` / `reference_model: {language: sv}` spelled out and
   without a name; `analysis: {}` and empty lists (`clock: []`, `reset: []`
   and `probes: []` included: the generator tests truthiness); `tests` with
   `num_items`, an agent's sequence library; a passive boundary agent, one
   with an inout, an enum, a constraint, `seq_item_style: field_macros` or
   its own `clock:` key; `dut.unverified_ports`; a `clock:` mapping;
   `kind: selftest`; `dut.reset` left on a combinational top (ignored), but
   not `reset: {external: true}` without a reset port (`requires dut.reset to
   name the reset port`), nor an agent's own `reset:` key (`agent 'cmd' names
   reset 'rst_n', which is not a declared reset (none).`), nor `layout: flat`
   (`` `subenvs` require `layout: packaged` ``).
   **Accepted and LEFT OUT** (exit 0, nothing said; each read in the
   generated files — an earlier version of this list had them under
   "Accepted"): a declared virtual sequence gets no file and a test's `vseq:`
   is not started; a test's `sequence:` is not started (the library
   sequence's file is generated); `auto_virtual_sequences: false` and
   `auto_vseq_mode: sequential` change nothing — the test always starts
   `<top>_vseq`, every default sequence in a `fork … join`; a `from_vip`
   boundary agent is generated again in the bench (`-f <agent>_pkg.f`)
   instead of being referenced; a top-level `sim:` block loses `compile.f`.
   `resolve` reports `wired: false` for the virtual sequence. Architect
   treated the first five as walls, said apart from the refused ones
   (`ignoredOnComposition`), until the 1.4.0 minimum; `test:e2e` scenario 21
   now asserts, with a control each, that the generator renders the first five.
4. **Namespace**: `dut.name`s unique across blocks and vs the top;
   agent/interface/transaction/sequence names unique across **distinct**
   configs (both walls verbatim in §2-A11). Same-config reuse is auto-namespaced
   per subenv instance.
5. **Params**: int-only, must name a declared parameter of a child agent
   (§1.11).
6. **Clocked leaves**: composed blocks must be single-clock (wall §2-A13); a
   clocked leaf gets pathname-prefixed clock/reset nets + its own clkgen in the
   flattened tb_top.
7. **Connections**: §1.11 (endpoints, direction, equal width, single driver,
   passive destination — all with quoted walls; `from`/`to` are the keys,
   `src`/`dst` also accepted).
8. **Cross-block scoreboards**: `analysis.scoreboards` with
   `<subenv>.<agent>` endpoints or bare boundary-agent names (§2-A15).
9. **Probes**: forbidden on the composing bench; those of a block's own
   configuration are carried since 1.14.0, and refused with the block by 1.10.0 to
   1.13.0 (walls §1.8, §2-A22).

---

## 5. CLI contract {#cli-contract}

Commands: `generate`, `list`, `status`, `init`, `add-test` (click-based; `-h`,
`-V` global).

`generate` options: `-c/--config YAML` (required), `-o/--output DIR` (default:
`project.output_dir` or `./tb`), `--dry-run`, `--only FILENAME`,
`--allow-drop` (default **fail closed** when regeneration would orphan
user-pragma content), `--no-backup` (default writes `<file>.bak` before
overwriting). **Since 1.6.0**: a refused generation writes nothing (every
file is planned before the first is written; the message ends with "Nothing
was written."; a refused FIRST run leaves no folder), and a `<dut>.sv` with
content and none of QuickUVM's markers is taken for the user's design — not
written, listed as `[=]` / `kept` (QuickUVM#136; up to 1.5.0 every generation
wrote the stub back over it, the design in a `.bak`). The spacing of a
section marker is free; a line that reads like a marker and is not one is
refused, with its line number. `test:e2e` scenario 22 holds the first two.
`init` options: `-n/--name` (required), `-o/--output FILE`, `--dut MODULE`.
`list -c <yaml>`: template→output table, writes nothing.
`status -c <yaml> -o <dir>`: drift report (`Clean: every file matches the generator (no user edits, no drift).`).

Exit codes and streams (all captured live):

| case | exit | stream | verbatim shape |
|------|------|--------|----------------|
| success | 0 | stdout | `QuickUVM  0.9.2  →  <outdir>` then per-file `  [+]  <path>` (`[+]` new, other markers for overwrite/skip); stderr empty. Unicode `→` — keep `PYTHONUTF8=1`. |
| invalid config (Pydantic, N errors) | 1 | stderr | `Error: Invalid config: 2 validation errors for ProjectConfig` followed by the standard Pydantic per-error stanzas (`<loc>` line, `  Value error, …` / `  Extra inputs are not permitted …`, `    For further information visit https://errors.pydantic.dev/…`). Singular: `1 validation error`. |
| loader error (e.g. missing VIP manifest) | 1 | stderr | `Error: Invalid config: agent 'io': VIP manifest not found: <abs path>. Generate the VIP first (kind: vip).` (single line, no Pydantic stanza) |
| missing config file | 1 | stderr | `Error: Config file not found: nope.yaml` |
| bad flag / usage | 2 | stderr | click usage text (`Usage: quick-uvm generate [OPTIONS]` / `Try 'quick-uvm generate --help' for help.`) |

**Partially valid config: nothing is written.** Validation completes before any
file I/O; the output directory is not even created (proven).

Grep guidance: match `^Error: ` for any failure line; the substring
`validation error` + `for ProjectConfig` still identifies the Pydantic class of
failure. Teaching errors (renames/moves) arrive as ordinary Pydantic
`Value error, …` stanzas — their text is stable enough to power quick-fixes
(ledger in §1.12).

## 6. Generated-output structure {#generated-output}

All shapes proven by real generation on this commit. `<d>` = dut name, `<a>` =
agent name.

**Flat bench** (23 files for 1 agent): `clkgen.sv`, `<d>.sv` (**DUT stub — the
file to exclude**), `tb_top.sv`, `<a>_if.sv`, per-agent classes
(`<a>_{agent,cfg,cov,driver,monitor,seq,seq_item,sequencer}.svh`), bench
classes (`<d>_{base_test,comparator,env,env_cfg,predictor,reference_model,scoreboard}.svh`),
`test1.svh`, `<d>_tb_pkg.sv`, and filelists `pkg.f` + `run.f`. With ≥2 agents +
auto vseq: `<d>_{base_vseq,vseq,virtual_sequencer}.svh`. Explicit vseqs:
`<name>.svh`. RAL: `reg_adapter.svh`, `<d>_reg_test.svh`. Probes:
`<d>_probe_if.sv` (+ `<d>_probe_monitor.svh` with coverage). Regress:
`Makefile`.

**Packaged bench**: same classes but per-scope packages + chained filelists —
`<a>_pkg.sv` + `<a>_pkg.f` (self-compiling agent VIP), `<d>_env_pkg.sv` +
`<d>_env_pkg.f` (chains `-f <a>_pkg.f`), `<d>_test_pkg.sv` + `<d>_test_pkg.f`,
`run.f` (root). Filelists carry `+incdir+.`, relative paths, and *editable
pragma regions* for extra sources (`agent_pkg_extra_files`,
`env_pkg_extra_files`). Referenced VIPs are chained with **`-F`** (relative to
the consuming filelist) vs `-f` (relative to invocation).

**Subsystem** (2 leaf blocks: 50 files): per-block agent+env packages
(`<blk>_a_pkg.*`, `<blk>_env_pkg.*`, `<blk>_if.sv`), one flattened `tb_top.sv`
instantiating all leaf DUT stubs, top test package, `run.f`. Shared-config
subenvs prefix everything per instance (`lo_*`/`hi_*`). Cross-block
scoreboards: `<top>_<sb>_{scoreboard,predictor,comparator,reference_model}.svh`.

**VIP** (`kind: vip`): agent package only + **`<name>.qvip` manifest** — no tb,
no test, no DUT stub. **Selftest** (`kind: selftest`): loopback bench — tb_top +
env/test packages, **no DUT stub** (nothing to exclude but the tb itself).

To exclude from a real-design compile: the whole output dir (stub `<d>.sv`,
`uvm_macros.svh` dependencies, plus `.bak` backup copies regeneration leaves by
default). User code lives in `// pragma quickuvm custom <name> begin/end`
regions preserved across regens; a regen that would orphan such a region
**fails closed** unless `--allow-drop`.

## 7. Minimal examples {#examples}

All four valid examples generated cleanly on this commit via
`quick-uvm generate -c <file> -o <tmp>` (exit 0).

**(a) Leaf bench — 2 agents, two-stream scoreboard, rich coverage entry:**

```yaml
project: {name: duo_tb}
dut: {name: duo, clock: clk, reset: rst_n}
agents:
  - name: cmd
    interface: cmd_if
    sequence_item: cmd_seq_item
    ports:
      inputs:  [{name: cmd_i, width: 8}]
      outputs: [{name: cmd_o, width: 8}]
  - name: rsp
    interface: rsp_if
    sequence_item: rsp_seq_item
    active: false
    ports:
      inputs: [{name: rsp_i, width: 8}]
analysis:
  scoreboards:
    - {name: sbd, source: cmd, monitor: rsp, match: out_of_order, match_key: cmd_i}
  coverage:
    - agent: cmd
      coverpoints:
        - field: cmd_i
          bins: [{name: low, range: [0, 127]}, {name: high, range: [128, 255]}]
```

**(b) Pure subsystem — 2 subenvs + connection + cross-block scoreboard:**

```yaml
project: {name: top_tb}
layout: packaged
dut: {name: sys, combinational: true, reset: ''}
subenvs:
  - {name: u_a,  config: ../blk_a/a.yaml}    # active leaf
  - {name: u_bp, config: ../blk_bp/bp.yaml}  # its agent: active: false
connections:
  - {src: u_a.blka_out, dst: u_bp.bp_in}
analysis:
  scoreboards:
    - {name: xsb, source: u_a.blka_a, monitor: u_bp.blkbp_a}
```

**(c) Probes bench:**

```yaml
project: {name: duta_tb}
dut: {name: duta, clock: clk, reset: rst_n}
agents:
  - name: cmd
    interface: cmd_if
    sequence_item: cmd_seq_item
    ports:
      inputs:  [{name: creq, width: 8}]
      outputs: [{name: cack, width: 8}]
probes:
  - {name: pp, path: u_core.state_q[3], width: 4}
```

**(d) Modern grammar in one place — `reset:` union + VIP reference:**

```yaml
project: {name: con_tb}
dut: {name: con, clock: clk, reset: rst_n}
reset: {active_low: true, external: false}
agents:
  - name: io                                # consumed BY REFERENCE from a VIP
    from_vip: ../f2_iovip/gen/f2_iovip.qvip
  - name: local
    interface: local_if
    sequence_item: local_seq_item
    ports: {inputs: [{name: l_i, width: 4}]}
```

Three invalid examples with their exact stderr (each `exit 1`):

1. `x_quickuvm_architect: {…}` + `clock: {period: 0}` →
   `Error: Invalid config: 2 validation errors for ProjectConfig` then the two
   stanzas quoted in §5 (multi-error format).
2. Top-level `resets: [{name: rst_n}]` →
   `Error: Invalid config: 1 validation error for ProjectConfig` + the `resets:`
   teaching stanza (§1.12).
3. `agents: [{name: io, from_vip: ../nope/nope.qvip}]` →
   `Error: Invalid config: agent 'io': VIP manifest not found: … Generate the VIP first (kind: vip).`

## 8. Changelog vs 0.9.2-as-probed {#changelog}

**Breaking** (rejects formerly-accepted input): unknown keys forbidden
everywhere incl. `x_*` (A24); reset grammar moved (`resets:`,
`dut.external_reset`, `dut.reset_active_low` → `reset:` union); renames
`trans_style`/`transaction`/`count`/`agent_refs`/`coverage_models`/top
`reference_model`/`subenv_scoreboards` (ledger §1.12); new value walls —
`period >= 1`, unit whitelist, `drive_offset_pct` bounds, `max_latency >= 1`,
`tests[].seeds` requires `regress:`, RAL `bus_agent` must be an initiator,
respond-knobs invalid on initiators, vseq steps validated against sequence
libraries.

**Behavioral**: hybrid composition legal (boundary agents, A9); probes ×
multi-clock and × replicas now allowed (A20); `max_latency` on `in_order`
(A3); struct+coverage fixed (A23); generation-time self-checks — phantom-clock
guard (§4), pragma-orphan fail-closed (`--allow-drop`); generated runtime
guards the extension may want to surface from logs: `UNCHECKED_AGENT`
(uvm_warning: driven-but-unscoreboarded agent), `DEAD_RESPONDER` /
`STRANDED_REQUESTS` / request-drain liveness (responder benches),
`SB_LATENCY`, `SB_LEFTOVER`.

**Additive** (new keys since Architect's probe): agent — `mode: responder`,
`respond:` (`on_request`/`prefetch`/`combinational`/`pipelined`),
`request_valid`, `request_ready`, `reorder_by`, `reorder_policy`,
`proactive`, `idle`, `replicas`, `instances`+`parameters` refinements,
`inouts` ports (`open_drain`/`pullup`), rich port types
(`enum`/`type`/`packed_dims`/`struct`/`constraint`), per-agent
`clock`/`reset`; top — `reset:` union, `clock:` list (multi-clock),
`kind: vip|selftest`, `top_name`, `regress:`, `auto_vseq_mode`; analysis —
rich coverage entries, `window:`, per-scoreboard `reference_model:
{language: c}`; probes — `clock`, `real`, `enum`/`struct` types;
register_model — `coverage: true` (RAL-driven register coverage),
`reg_test_door`, `frontdoor`; subenv — `namespace`.

## Open questions / unverified {#open-questions--unverified}

- ~~The `x_quickuvm_architect` break needs a product decision~~ **Decided and
  shipped (v0.10.0)**: `dut.unverified_ports` is the first-class replacement
  (§1.3, §2-A24); the Architect-side repoint is the remaining work.
- Marker legend of `generate` stdout beyond `[+]` (overwrite/skip markers) not
  exhaustively enumerated — parse leniently (`^\s+\[.\]\s+`).
- `probes` + `replicas` generates, but the probe/replica interaction at
  simulation runtime was not exercised (compile/elab not run for that shape).
- Windows-specific CLI behavior (script location, cp1252) not re-verified from
  this Linux environment; the `PYTHONUTF8=1` need is confirmed by the `→` on
  stdout.
- The exhaustive list of all ~245 validator messages is not reproduced here;
  the format contract (§5) covers how any of them reaches the extension.
