# Upstream notes for QuickUVM — what the "Candy Lovers" series ran into

*Written from QuickUVM Architect's side; observed on quick-uvm 1.3.0 while
writing `docs/tutorial-candy-lovers*.md`. Filed upstream on 29 Nov 2026 as
[arcadie-cracan/QuickUVM#129](https://github.com/arcadie-cracan/QuickUVM/issues/129)
… [#136](https://github.com/arcadie-cracan/QuickUVM/issues/136), one issue
per finding; the issues hold the full text and the suggested fixes. This note
is the record on this side: what was seen, how far each claim was taken
(generated, compiled, simulated) and what Architect does about it meanwhile.
None was fixed in a released quick-uvm at the time of writing. **Since then**:
#135 in quick-uvm 1.4.0; #129, #130, #131, #133, #136, #137 and #138 in
quick-uvm 1.6.0 (20 Dec 2026), Architect's minimum from that day (D31) —
"What quick-uvm 1.6.0 fixed" below says what changed on this side; #132 in
quick-uvm 1.7.0 (22 Dec 2026), the minimum from that day (D32) — "What
quick-uvm 1.7.0 fixed" below; #134 in quick-uvm 1.8.0 (22 Dec 2026), the
minimum from that day (D33) — "What quick-uvm 1.8.0 fixed" below. None is
open. The tables' last column is what Architect did UNTIL
the fix; read it with that section. The prose under the tables and the
reproductions describe quick-uvm 1.3.0 – 1.5.0.*

## The eight findings

"Compiled" and "simulated" mean Xcelium 25.09, by hand; "generated" means
`quick-uvm generate` was run and its output read, nothing more.

| # | finding | exit code | taken as far as | what Architect does meanwhile |
|---|---|---|---|---|
| [#129](https://github.com/arcadie-cracan/QuickUVM/issues/129) | a library sequence named like another generated class (a sequence of another agent, a test, another agent's `<agent>_seq`, a virtual sequence; an agent whose classes take a sequence's name; a test `reg_test` next to a register model) — one file written for two classes | 0 | compiled: a bench with the first three clashes at once fails (`*E,SVNOTY` on the test's file, included among the sequences); the others generated only | the gestures refuse these names (`sequenceNameBlocker`, `agentNameVsSequences`, `addTest`, `addVirtualSequence`); a hand-written clash is NOT reported |
| [#130](https://github.com/arcadie-cracan/QuickUVM/issues/130) | two agents whose `enum` ports share a value name — both `typedef enum` land in one package | 0 | compiled, each shape: two agents of a flat bench, an input against an output, one agent with two such ports (in either layout) — `*E,DUPIDN` on each shared name. Two agents of a `layout: packaged` bench elaborate clean, and so do the packages of a FLAT block config built through a parent bench (one package per agent there) | the port editor refuses an enum that would share a name inside one package (`setAgentPortField`), and one written by hand is the `enum-clash` error (`enumClashes` in `src/quickuvm.ts`; `test:configcheck`, `test:yamlops`, a leg of scenario 18). Part 2 of the series still uses plain numbers and says why |
| [#131](https://github.com/arcadie-cracan/QuickUVM/issues/131) | a constraint that ends with `;` is rendered as `;;` — the agent's `constraints:` list and the per-port `constraint:` alike | 0 | compiled for the list (`*E,ILLPRI`); generated only for the per-port key | the port editor's Constraint field writes the rule WITHOUT its closing `;` (`constraintBody`, in the mutation `setAgentPortField`; `test:yamlops`, and a leg of `test:e2e` scenario 18 that asks the generator). A semicolon written by hand — on a port or in the agent-level `constraints:` list, which has no editor — is the `constraint-semicolon` error (`test:configcheck`), with a one-edit repair for the whole file (`fixConstraints`) |
| [#132](https://github.com/arcadie-cracan/QuickUVM/issues/132) | `tests[].num_items` has an effect on the FIRST test only — `<agent>_seq` is rendered once, with the first test's count | 0 | generated (the count read in `<agent>_seq.svh`, with the two tests in both orders) | the Tests section says it on the row: a later test's **Items** carries "no effect — the default sequences repeat the first test's count (…)", the first test's "the length of each agent's default sequence, whichever test starts it" (`testItemsNote` in `src/sequences.ts`; `test:yamlops`, a leg of scenario 18). No finding in Problems: the key is legal and harmless |
| [#133](https://github.com/arcadie-cracan/QuickUVM/issues/133) | the refusal of a virtual-sequence step names the agent's default sequence `<agent>_sequence`; it is `<agent>_seq` | 1 | generated (the message, and the same file accepted with `<agent>_seq`) | "Add virtual sequence" offers the default by its real name; `renameAgent` carries it |
| [#134](https://github.com/arcadie-cracan/QuickUVM/issues/134) | with `register_model:`, the generated driver never copies the DUT's outputs into the item, so a front-door `read` returns the request's own value (0) | 0 | simulated: three reads return 0 and the data-path scoreboard passes; with the driver's section filled in they return 2, 1, 1 | part 3 gives the driver's `drive_item_additional` section, locked as a seam by `test:e2e` scenario 18 |
| [#135](https://github.com/arcadie-cracan/QuickUVM/issues/135) | `reference_model.language` switched to `c` over a generated bench is refused by the pragma guard even when the stub was never edited | 1 | generated (the refusal; then the file deleted and the same config accepted) | fixed in 1.4.0 for a stub never edited; part 1 still says to delete `<dut>_reference_model.svh` first (its reader has step 9's rule in it, refused by every generator) and says the untouched case changed; scenario 18 asks both cases; the extension passes no `--allow-drop` |
| [#136](https://github.com/arcadie-cracan/QuickUVM/issues/136) | the real design copied over the DUT stub — what the stub's header suggests — is replaced by the stub at the next `generate`, kept as `.bak`, one `[~]` line | 0 | generated (the file read back after the second run) | the parts say to copy the RTL LAST, after each generation; `npm run sim:candy` copies it after generating |

The first three are the ones that hurt: the generator exits 0 and the result
does not compile, so nothing short of a simulator says so — and the extension
has none (the reset pitfall in `CLAUDE.md`, D25, is the same lesson). #132 and
#134 compile and run and are silently not what the configuration reads as.
#133 is a wrong word in a message. #135 and #136 are friction around
regeneration rather than wrong output.

## The reproductions

Each issue carries its own. They are all cuts of one bench — a clocked DUT
`one` with `reset: {external: true}` and an agent `a` with one 4-bit input
`ax` and one sampled output `ay` — plus the one key the finding is about:

- **#129** — a second agent `b`; agent `a` with `sequences: [burst, smoke,
  b_seq]`, agent `b` with `sequences: [burst]`, a test `smoke`. Into an empty
  folder the run reports `36 created, 3 updated`: three files written twice.
  The package then includes `burst.svh`, `smoke.svh` and `b_seq.svh` twice
  each, and the test's file among the sequences, before its base class.
- **#130** — a second agent; `enum: {IDLE: 0, GO: 1}` on an input of each.
  `a_item.svh` and `b_item.svh` both declare `IDLE` and `GO`; the type names
  differ (`a_op_e`, `b_op_e`), the value names meet. The names meet wherever
  two typedefs share a package: the whole bench in the default flat layout
  (outputs get a typedef too), one agent's item in `layout: packaged` — where
  two agents with the same names compile, each in its own package. An enum
  on an inout generates no typedef.
- **#131** — `constraints: ["ax != 0;"]`, or `constraint: "ax != 0;"` on the
  port: `ax != 0;;` inside the item's constraint block.
- **#132** — `tests: [{name: long_test, num_items: 500}, {name: short_test,
  num_items: 3}]`: `a_seq.svh` has `repeat(500)` and `short_test.svh`
  mentions no count. Swapped, `repeat(3)`. The template is rendered with the
  first test in its context (`generator.py`); a test's own `num_items` is read
  only on a responder-only bench, as a time bound. Probed afterwards with 777
  and 333 on twelve shapes (one or two agents, a library or a virtual
  sequence on either test, replicas, packaged, a passive agent, responders):
  the second number appears only in the responder-only bench, as `repeat
  (333) @(posedge …vif.clk)` in that test's file.
- **#133** — `virtual_sequences: [{name: v, body: [{agent: a, sequence:
  a_sequence}]}]`. The valid set is built from `default_seq_name`
  (`<agent>_seq`), the message from `<agent>_sequence`.
- **#134** — the bench of part 3 (`examples-candy/registers/`, built ready to
  simulate by `npm run sim:candy`), with and without the driver's section.
  The adapter's skeleton suggests `rw.data = tr.rsp_data;` — a field nothing
  writes — and mentions `provides_responses`; the driver's empty section says
  nothing.
- **#135** — a scoreboard `{name: sbd, source: a}`, generate, add
  `reference_model: {language: c}`, generate: `section "prediction_logic" has
  no home in the regenerated file`. The message says the previous file is
  backed up; no `.bak` is written on this path. The way back (`c` to `sv`)
  is accepted and leaves the `.c` file behind, out of `run.f`.
- **#136** — generate, copy any module over `tb/one.sv`, generate: `0 created,
  1 updated, 22 unchanged`, the stub back in place, the copy in
  `one.sv.bak.0`.

## Found afterwards: #137 and #138

Not met by the series (its benches put the first scoreboard on the first
agent); found on 29 Nov 2026 while a shape was being compiled for the C
predictor's guard, and filed as
[arcadie-cracan/QuickUVM#137](https://github.com/arcadie-cracan/QuickUVM/issues/137).

| # | finding | exit code | taken as far as | what Architect does meanwhile |
|---|---|---|---|---|
| [#137](https://github.com/arcadie-cracan/QuickUVM/issues/137) | a bench's ONLY scoreboard, single-stream, with `source` on an agent that is not the first: its classes are typed with the first agent's item, the environment connects the source agent | 0 | compiled: `*E,TYCMPAT` at elaboration on twelve shapes (flat, packaged, a selftest, three agents, a passive or responder first agent, with coverage, unnamed, an agent-driven reset, in C, a VIP agent as the first one or as the source) and `*E,NOTCLM` on a windowed one; a two-stream scoreboard in either order, two scoreboards, and the same bench with the source agent first all elaborate | the `sb-source-not-first` error on the scoreboard, with the repair `makeAgentFirst` (the source agent moves to the front of `agents`, after a question where a test would change agent with it); the gestures still write the shape, since it is a step on the way to a scoreboard per agent |

| [#138](https://github.com/arcadie-cracan/QuickUVM/issues/138) | two agents that name the same `interface` or the same `sequence_item` (an agent entry copied by hand): one file per name, the second agent's written over the first's — "1 updated" and a `.bak.0` in an empty output folder | 0 | compiled: the item shared `*E,DUPIDN` (flat) and `*E,NOTCLM` (packaged), the interface shared `*E,DUPIDN` in both, an item named like another agent's `<agent>_driver` `*E,DUPIDN`; an item named like another agent's INTERFACE, an interface named like another's item or `<agent>_cfg`, an item named like the DUT all elaborate (two files). Four more shapes are refused by accident, by the pragma guard | the `agent-name-shared` error on the later agent's key and on both agents' boxes, with the repair `giveAgentOwnNames`; `createAgent` and `renameAgent` refuse a conventional name another agent has; names that differ by letter case only (one file on Windows and macOS — generated here: `Bus_if.sv` holding `interface bus_if`) are the same finding, an error where the file system ignores case |

#137: the cause was one line of `files_to_generate`: the single-stream branch took
`cfg.agents[0]` where the two-stream branch looked `source` up by name. The
64-bit check of a C predictor read the first agent's fields for the same
reason, which is why `cPredictorBlocker` looked at `agents[0]` until D31.

#138 is the family of #129 (one file for two definitions): a check over the
set of generated file names — compared without letter case — closes
both, and 1.6.0 has it. Two shapes of it were out of this side's reach and are
in the issue's thread: a local agent that names a VIP agent's interface (the name is in the
manifest; tb_top then declares one instance twice, with no file written
twice to give it away), and names that differ only by case on a
case-insensitive file system.

Seen while the repair was reviewed: tb_top's DUT instance is the marked
section `dut_connections`, which regeneration kept verbatim. A bench
generated with one agent and generated again after a second agent is added
kept the old instance — the new agent's ports not connected to the DUT,
exit 0, `12 created, 8 updated`; a fresh folder connects them. Every "add
something, generate again" flow of the extension passes through it, and
the DUT instance is not the only such body: the DUT stub (`dut_logic`), the
predictor (`prediction_logic`), the clock and reset generators follow the
configuration too. The merger could only compare the body on disk with the
NEW default, and a default generated for the old configuration differs from
it exactly as a hand edit does.

This one was FIXED in the generator rather than reported:
[arcadie-cracan/QuickUVM#139](https://github.com/arcadie-cracan/QuickUVM/pull/139)
(merged 30 Nov 2026, released in quick-uvm 1.4.0). The
generator keeps `quickuvm_sections.json` next to the generated files — a
fingerprint of the body it wrote in each such section: a body that still
carries it was never edited and follows the configuration; an edited one is
kept, and reported when what is generated there has changed; a folder
without the record (1.3.0 or older) behaves as before, and says what it
kept. It also closes #135 (an untouched stub no longer blocks the language
switch). `test:e2e` passes on both generators — run against that branch,
126 checks, with scenario 18's line reading "now regenerates as it is" —
and scenario 22, the extension's own check, run against the 1.4.0 release
takes its "stands down" line.
Until quick-uvm 1.4.0 became Architect's minimum (30 Nov 2026), the
extension covered the generators without the fix on its own side: after a
generation over an existing bench it compared the output folder with a fresh
generation of the same configuration and named the sections that were left
behind (`src/sections.ts`, `src/sections-check.ts`,
`src/sections-service.ts`, `test:sections`), and only REPORTED — the remedy
(empty the section, generate again) was the user's. That check went with the
decision: the extension now relies on #139 and does nothing of its own there
(docs/03 "What a regeneration leaves behind"). `test:e2e` scenario 22 locks
the fix directly — an untouched DUT instance follows a second agent, the
user's predictor and hook are kept, the bench equals a fresh folder apart
from the user's files, a touched instance is kept and named in the
generator's output, and a second clock domain over an untouched bench
generates.

A generator fact the repair of
#137 had to learn (not a gap, but nowhere in the YAML): once a virtual sequence is
declared there is no auto virtual sequence, and every test with neither
`vseq:` nor `sequence:` runs the default sequence of the FIRST agent that
sends stimulus only — the other agents are not driven by that test.

## What quick-uvm 1.8.0 fixed, and what changed here

Released 22 Dec 2026 (QuickUVM#156, #157), after the series was simulated on
the candidate (`docs/tutorial-candy-lovers.md`, "What was simulated").
Architect's minimum was 1.8.0 from the same day (decision D33; 1.9.0 since
23 Dec 2026, D34; 1.10.0 since 29 Dec 2026, D38; `docs/06-plan-mvp.md`).

- **#134** — fixed with comments, not code: the timing of a read is the
  protocol's, so the generator writes none. The `drive_item_additional`
  section of the register bus agent's driver says that a front-door read
  returns what the adapter's `bus2reg` finds in the item the driver was
  given, and shows the copy over the agent's own outputs (on part 3's bench:
  `tr.taste = vif.cb1.taste;` after one `@vif.cb1`); the adapter's `bus2reg`
  example names one of those outputs, and its constructor says that with
  `provides_responses = 0` bus2reg is handed the REQUEST item. Part 3's seam
  still fits (a section, filled by the reader, is kept), the bench generates
  and was simulated with the same results; the step's text now says that the
  generated comment is there and why. An untouched section of an existing
  bench takes the new comment at the next generation (#139).

## What quick-uvm 1.7.0 fixed, and what changed here

Released 22 Dec 2026 (QuickUVM#154, #155), after the series and four benches
for this fix were simulated on the candidate (`docs/tutorial-candy-lovers.md`,
"What was simulated"). Architect's minimum was 1.7.0 from the same day
(decision D32; 1.8.0 from the same day, D33; `docs/06-plan-mvp.md`).

- **#132** — a test's `num_items` is what the default sequences send in that
  test: when the tests that may start a default sequence do not all send one
  count, each sets its own in the config DB and `<agent>_seq` reads it —
  directly, per instance, through the automatic or a declared virtual
  sequence, and in a bench that consumes a VIP. Simulated with tests of 7, 3,
  the default and a test's own `set` of 9 (7 / 3 / 100 / 9 compared; 1.6.0's
  output sent 7 in every test), on two agents, through a declared virtual
  sequence, and in a VIP consumer (10 / 3; 1.6.0's: the VIP's 100). The
  series' benches send one count each and generate byte for byte what 1.6.0
  wrote. On this side the Items rows' note about the first test's count went
  (`testItemsNote`). It still says two things: a test that runs a library
  sequence, or a virtual sequence of library sequences only, has a count
  that is read nowhere (not next to a replicated or multi-instance agent,
  whose test starts every instance's default sequence whatever its `vseq:`
  says); and a responder-only bench's count is a length in clock periods.
  Scenario 18's leg now asserts the `set` in each test and none in a
  library-sequence test. On a composition the top's tests still do not reach
  the blocks' sequences; quick-uvm says so at `generate`, and Architect says
  nothing on the row there.

## What quick-uvm 1.6.0 fixed, and what changed here

Released 20 Dec 2026, after the series and two more benches were simulated
on the candidate (`docs/tutorial-candy-lovers.md`, "What was simulated").
Architect's minimum was 1.6.0 from the same day (decision D31; 1.7.0 and then 1.8.0 from 22 Dec 2026, D32 and D33;
`docs/06-plan-mvp.md`), so nothing below is limited by version: the older
generators are refused for "Generate testbench".

- **#129, #138** — one check in the generator over the set of generated file
  names, compared without letter case on every platform: `Two generated
  files are named '<file>': <whose>, and <whose>.` It covers the shapes of
  both issues and two this side does not read: an item named like
  another agent's component class (`a_driver`) and a local agent that takes
  a `from_vip` agent's names. A second check refuses a test or a sequence
  named like a class of the register model (`reg_test`), which the gestures
  already refused. On this side the walls
  (`sequenceNameBlocker`, `agentNameVsSequences`, `createAgent` /
  `renameAgent`) and the `agent-name-shared` finding with its repair
  `giveAgentOwnNames` STAY — the same refusal, with the edit instead of at
  the next generate, and with a repair. Their texts say "quick-uvm refuses
  the configuration" now, and a clash by letter case alone is an error on
  every platform (it was a warning off Windows and macOS; `checkConfig`'s
  `caseInsensitiveFs` is gone). `test:e2e` scenarios 18 and 20 ASSERT the
  refusals, each with nothing written.
- **#130** — refused at load: `enum value name 'X' is declared twice in one
  package: …` — per bench in the flat layout, per agent in a packaged one
  and in a composed block, the enum members of a `struct:` port and the
  covered enums of two probes included. The fix is a refusal, so the wall
  in `setAgentPortField` and the `enum-clash` finding stay, reworded. Not
  read on this side, and left to the generator: struct members and probes.
  Part 2's box on enumerations says the generator refuses the clash.
- **#131** — a constraint is rendered as one statement, with or without its
  `;`, ending with a `}` or with a trailing comment (compiled and simulated,
  nine shapes). The `constraint-semicolon` finding, its repair
  (`fixConstraints`, `stripConstraintSemicolons`) and the command are
  REMOVED: on a supported generator the finding was a false error. The port
  editor still writes the body without the `;` (`constraintBody`) — one
  form in the file, and the same text retyped is no edit. Scenario 18
  asserts that the item generated from `x != 0;` is the item generated from
  `x != 0`. Two shapes are left (generated and read, not compiled, not
  reported): `x != 0;;` and a `;` after the `}` of a constraint set are
  written out as they are, an empty statement; the port editor writes
  neither. And a bare concatenation as a whole body (`en -> {b, c}`) gets no
  `;`, as the changelog says: there the port editor keeps the user's.
- **#133** — the message says `<agent>_seq`. Nothing here read it.
- **#136** — a `<dut>.sv` with content and none of the generator's markers
  is the user's design: not written, listed as `[=]` (`kept`). The three
  parts no longer say "copy the RTL last" — "The copy stays" in part 1 —
  and `test:e2e` holds it twice: scenario 22 on a small bench, scenario 18
  with each part's own design file.
- **#137** — every scoreboard is typed with its `source` agent's item, the C
  bridge and its 64-bit limit included (simulated flat and packaged). The
  `sb-source-not-first` finding, the repair `makeAgentFirst`, the host's
  question before the move (`agentFirstEffects`) and the command are
  REMOVED: the finding would have been a false error with a repair that
  reorders agents for nothing. `cPredictorBlocker` reads the scoreboard's
  source agent where it read `agents[0]`. Scenario 19 asserts the types on
  four shapes; scenario 18 asserts the 64-bit wall on the source agent and
  its absence on a wide first agent.
- **A refused `generate` writes nothing** (the first item of "Seen by the
  student walk" below): every file is planned before the first is written.
  Part 1's step 10 says so; scenario 22 compares the folder before and
  after a refusal.

Also in 1.6.0 and of no consequence here: `add-test` is one generation;
`resolve` lists the register model's tests as inferred (QuickUVM#127; the
traceability report reads a test's `origin` — not tried here with a
register model); the spacing of a section marker is free.

## What to do on this side when one is fixed

- **#132** — done with 1.7.0 (above): the note went with the minimum
  instead of a version limit, and scenario 18's leg became an assertion.
- **#134** — done with 1.8.0 (above): the generator writes a comment, not the
  read path, so part 3's seam for `bus_driver.svh:drive_item_additional` still
  fits; had it written code, the seam would have stopped fitting and scenario
  18 would have said so.
- **#135** — fixed in quick-uvm 1.4.0 (with #139): a section never edited no
  longer blocks the switch. Part 1's "delete the file first" stays — the
  reader has step 9's rule in that section, which no generator may drop
  without `--allow-drop` — and its parenthesis says the untouched case
  changed. Scenario 18 asks both cases of the installed generator.

## Seen by the student walk (2 Dec 2026), not filed

Two things three reader agents met on quick-uvm 1.5.0 while following the
series (`docs/tutorial-candy-lovers.md`, "How the series is kept true");
each reproduced once more by hand.

- **A refused `generate` is not atomic.** Part 1's step 10: the predictor's
  language switched to `c` over a generated bench whose `prediction_logic`
  section was edited. `generate` exits 1 ("Refusing to overwrite to avoid
  losing hand-written code") — and has by then written the DUT stub over
  `tb/jelly_bean_taster.sv` again (the real design moved to
  `jelly_bean_taster.sv.bak.0`, the first free `.bak.<N>`). One file of 28 was written; nothing else
  changed. A reader who simulates right after the refusal compiles the stub.
  Next to #136 (the stub written back at every generation): there the run
  succeeds, here it is refused and writes anyway. FIXED in quick-uvm 1.6.0
  (a refused generation writes nothing); part 1 says that now.
- **The adapter's placeholder names fields the bench does not have.** The
  generated `reg_adapter.svh` carries one fixed example in the comments of
  its `reg2bus` / `bus2reg` sections (`tr.cmd_opcode`, `tr.cmd_addr`,
  `OP_WRITE` — `reg_adapter.svh.j2`), whatever the bus agent's ports are.
  Cosmetic: the comments are replaced with the section.

## Looked at and not filed

- `project.uvm_version` changes nothing in the generated code except the
  back-door register test. Not a gap as far as this side can tell — noted so
  that nobody probes it again.
