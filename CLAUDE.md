# CLAUDE.md — context for the working sessions on QuickUVM Architect

## What the project is

A VSCode extension for the design of digital integrated circuits: it visualizes
a SystemVerilog design as an interactive diagram and generates, by selection on
the diagram, the YAML configuration for the QuickUVM testbench generator
(https://github.com/arcadie-cracan/QuickUVM). Read `README.md` and then
`docs/01-arhitectura.md` … `docs/06-plan-mvp.md` before any change — the
architectural decisions are already made and motivated there; do not reopen
them without a new reason.

## Architectural invariants (never to be broken)

1. **The JSON project model is the stable contract** between the backend and
   the UI (`schema/project-model.schema.json`). The backend (pyslang today) is
   replaceable; the UI never sees the slang API directly.
2. **The QuickUVM YAML file is the source of truth** for the verification
   configuration. The UI keeps no configuration state of its own: every action
   produces a text edit in the YAML (through `WorkspaceEdit`), so undo/redo,
   diff and manual editing work naturally.
3. **Node positions belong to the user.** A full automatic layout only at the
   first opening or at the explicit "Re-arrange" command; on design changes,
   ELK runs in interactive mode only for the new elements. The positions are
   persisted in the sidecar file (`docs/04-layout-si-rutare.md`).
4. **Stable IDs** = the elaborated hierarchical paths (`demo_top.u_soc.g_ch[1].u_ch`).
   Every addressable element (node, pin, net, view) is identified by them.
5. **Graceful invalidation**: overrides (positions, waypoints) whose targets
   disappear from the design are marked orphaned, not deleted automatically.
   The diagram does not disappear on broken code — the last valid model stays
   + a banner.

## Code conventions

- **EVERYTHING IN ENGLISH** (decision 2026-07-30 — this IS the "separate
  decision" the old rule was waiting for): not only the comments in `src/**`,
  `backend/**`, `scripts/**` (the rule of 2026-07-20, for the growth of the
  community), but also the **documentation**: `docs/**`, this file,
  `README.md`, the error messages thrown from the host and the fixture
  comments in `examples*/**`. Python backend: PEP 8.
  **The migration is complete** (Nov 2026) — the corpus was large (~3100
  lines with Romanian at the date of the decision, most of them in
  `docs/06-plan-mvp.md`, `CLAUDE.md`, `docs/07-plan-post-mvp.md`,
  `docs/04-layout-si-rutare.md`). First the documentation and the user-facing
  strings (`docs/**`, this file, `README.md`, the error messages thrown from
  the host, the header written into a new configuration), then the code's own
  text: the test names, assertion messages and summary lines of
  `scripts/*.mjs`, the comments of `media/webview.css` and
  `scripts/harness.html`, the backend's tests, the fixture comments, the
  schema's descriptions, `.gitignore` / `.gitattributes`. What stays Romanian
  ON PURPOSE: the UI bundles (`l10n/bundle.l10n.ro.json`,
  `package.nls.ro.json` — they ARE the Romanian translation) and the
  historical terms a few documents quote („vederea-simbol"). The rule for any
  session: **add no new Romanian anywhere** — comments, test names, messages,
  fixture names. A translation is a careful rewrite, not a mechanical
  substitution: the documents are dense architectural records (the pitfall
  lists, the decision journal), where an approximate rendering loses exactly
  the reason the rule exists. Translating a test file must change TEXT only:
  compare the file with its previous version once comments are removed and
  string contents blanked, and read the list of changed string literals —
  each must be a name, a message or a printed line, never data (a Romanian
  name inside a fixture is renamed consistently, input and expected value
  together, and proved by its suite).
  Communication with the user in chat stays in Romanian with diacritics.
- **The extension's UI: English** (decision D19), localized through
  `package.nls.json` (+`package.nls.ro.json`) and `vscode.l10n.t()` +
  `l10n/bundle.l10n.ro.json`; every new user-visible string in the host is
  wrapped in `l10n.t()` and gets its translation in the ro bundle (locked by
  `test:l10n` since Nov 2026 — before it, 46 strings added feature by feature
  had none, and nothing failed); the webview
  is monolingual English in the MVP; the logs (Output) are not localized. The
  **Symbol view / Schematic view** terminology (D18) is adopted throughout: UI,
  protocol (`ViewMode: symbol|schematic`), commands
  (`quickuvm.openSymbolView`/`openSchematicView`), files
  (`src/webview/schematic.ts`), documentation ("the symbol view" / "the
  schematic view"; „vederea-simbol" / „vederea-schemă" while the documents
  were Romanian).
- The extension: strict TypeScript, no framework in the webview (hand-generated
  SVG + elkjs); the extension↔webview messages follow the versioned protocol in
  `docs/05-ui-si-protocol.md` — any new message is added there first.
- Do not introduce large dependencies without a written justification in the
  decision journal (`docs/06-plan-mvp.md`, the "Decision journal" section).

## How to run and test the backend

```bash
pip install -r backend/requirements.txt
cd examples
python3 ../backend/svmodel.py adder.sv inverter.sv chan.sv soc_top.sv \
        --top demo_top -o model.json
```

`examples-probe/deep_pipe.sv` is a separate fixture for cross-probing (8
modules in a single file, instantiated in a chain by `deep_pipe`; their ports
are on lines far apart, so that hovering the pins visibly scrolls the source —
the launch configuration "cross-probing: deep_pipe").

`examples/soc_top.sv` is the regression design: it deliberately contains
propagated parameters, symbolic widths, `generate for`, an unpacked array of
ports, an interface with modports and connections through concatenation/select
— if a change to the extractor keeps all of them correct in `model.json`, it
is probably sound. The key checks expected:

- 8 instances, including `demo_top.u_soc.g_ch[0..2].u_ch` (NCH=3 propagated, not 2);
- `soc_top.ch_out`: `width=48`, `unpacked_dims=[3]`, `elem_width=16`;
- `chan` elaborated with `W=16`: ports `logic[15:0]`, `width=16`;
- `demo_top.bus_i`: modport `slave` with `addr/wdata/we: in`;
- in the view `demo_top.u_soc`: `din` has `fanout=9`, `render=label`;
  the pin `g_ch[1].u_ch.dout` has `conn.kind=select`, `index="1"`.

The checks are implemented as pytest tests in
`backend/tests/test_svmodel.py` (plus a snapshot against `examples/model.json`
and validation against the JSON schema). Run them after any change to the
extractor:

```bash
pip install -r backend/requirements-dev.txt
python -m pytest backend/tests
```

## How to build and run the extension

```bash
npm install
npm run build            # esbuild: dist/extension.js + dist/webview.js
npm run typecheck        # tsc --noEmit (strict)
npm run test:scene       # the schematic view's scene (Node, no DOM)
npm run test:tbscene     # the level-based scene of the verification view (phase 3b)
npm run test:tblayout    # the TB layout: the sides of the ports, flip, seeds
npm run test:tbtree      # the verification hierarchy tree (phase 3b, Node)
npm run test:teststart   # what a test starts (D37): the sequence, its sequencer, who gets no stimulus; the test shown after an edit
npm run test:yamlops     # the pure YAML mutations (+ topConfigPaths/isComposedChild)
npm run test:filelist    # the slang paths/lists: .f quoting, the outputDir exclusion, loc.file
npm run test:heuristics  # the name heuristics: clock/reset/active-low (_ni/_bi)
npm run test:configcheck # the pure core of the model<->YAML validations (hybrid, widths)
npm run test:knobs       # declared configuration fields (`knobs:`): what a field, a name and a value are, addresses, mutations, findings; numbers read as YAML 1.1
npm run test:probe       # the pure module of the K2 probes (XMR path + width, on the real model)
npm run test:composed    # the HOST's side of a block another bench composes (ConfigService + Actions over a stub of vscode, files in memory: saved and unsaved)
npm run test:host        # the host's flows on the WHOLE extension over a stub of vscode (scripts/host-stub.mjs), without Python: what a generation saves, a missing Python, the pinned configuration, a file's own editor, the generator starts around a save (an argument runs the tests whose name contains it)
npm run test:compose     # the H1 composition: connections + subenvMapping + planWireEdits
npm run test:sidecar     # the pure mutations of the layout sidecar
npm run test:router      # the A* grid router + the obstacles from the pin labels
npm run test:minimap     # the minimap math (fitting, U = M ∘ V⁻¹, jump)
npm run test:locmap      # editor->diagram cross-probing: loc->target + target->ids
npm run test:status      # the status decorations: findings->decorations + decorations->ids
npm run test:navfind     # keyboard navigation (docs/08 R5): view history, Ctrl+F ranking, up-level, fit bounds; level of detail (R6): hysteresis, title fit
npm run test:actionlist  # the side bar's Actions section (D35): what can be pressed with a selection, what cannot and why, what each row sends
npm run test:textedit    # the MINIMAL edit between two YAML texts + the span to highlight (docs/08 R4)
npm run test:yamlmap     # YAML caret -> TB element and element -> YAML span (docs/08 R4)
npm run test:wiring      # the temporary-wire rules (docs/08 R10/R11): origins, legality, drop outcomes
npm run test:arrange     # selection / arrangement geometry (docs/08 R7): marquee modifiers, lasso rules, align, distribute, straighten
npm run test:drawstate   # the drawing toggles (flip, collapse, generate group, net as wire / label, hidden pins): read, written, taken back by Ctrl+Z, mirror = file
npm run test:wireroute   # hand-routed wires (docs/04 level 3, D27): the skeleton anchored to the pins, freeze, grab / drag / jog, validity and dormancy, wire groups, the router's fixed routes
npm run test:annotations # secondary notation (docs/08 R21): frames as member lists, notes, colours, the drop-into-frame test, note wrapping
npm run test:overlay     # the design views' configuration overlay: claimed pins (inouts included), roles, boundary coverage
npm run test:results     # simulation results (docs/08 R25): UVM log + run verdict + attribution by reporter path + imc summary + the per-level projection, on real Xcelium runs
npm run test:templates   # "New testbench" templates (docs/08 R24): per interface, per clock domain, composition — what each plan writes and what it leaves out
npm run test:signals     # the Signals view's model (docs/08 R24): clock / reset domains with their agents, the Unconnected folder, what a drop writes
npm run test:matrix      # the matrix editor's model (docs/08 R22): agents x scoreboards/coverage, block outputs x inputs, cell legality
npm run test:filters     # per-view filter rules (docs/08 R23): matching, first-rule-wins, wires with their ends, sanitising, unsafe patterns, the indicator
npm run test:proposals   # designer assistance (docs/08 R12): interfaces/pin groups without an agent, unwired subsystems, inferred ghosts
npm run test:preview     # the diff preview (docs/08 R19): the +/- line summary of a gesture, the files that change
npm run test:trace       # diagram <-> generated code (docs/08 R20): file owner, identifier pattern, lit lines, lenses, report
npm run test:requirements # the Python packages asked for: which is missing, the pip command, no `pip install quick-uvm` anywhere (it is not on PyPI)
npm run test:package     # what goes into the .vsix: the closed list `files`, the icon, the changelog's version, the licences
npm run package          # quickuvm-architect-<version>.vsix (README = the user's page; CONTRIBUTING.md = the developer's)
npm run test:l10n        # every l10n.t string of the host has its Romanian translation, placeholders kept; package.nls keys in both languages
npm run test:e2e         # yamlops -> real quick-uvm generate + the elaboration lint of every generated top (needs quick-uvm)
npm run shots            # the tutorials' figures: the real webview, captured (docs/tutorial-shots/); `-- --arrange` to place the blocks by hand first
npm run sim:candy -- <dir>  # the "Candy Lovers" benches READY TO SIMULATE (real RTL, the tutorials' code in the marked sections); no simulator is run
```

F5 in VSCode (the configuration "Run the extension (examples/: demo_top
regression design)") opens an Extension Development Host on `examples/`, where
`quickuvm.top=demo_top` is preset in `.vscode/settings.json`. The webview can
also be tried without VSCode with `scripts/harness.html` (an
`acquireVsCodeApi` stub + the regression model):
`python -m http.server 8123` from the root, then
`/scripts/harness.html?view=demo_top.u_soc&mode=schematic` (add `&nomodel=1`
to simulate the per-file editor of slice 4: the TB view from the config alone).
For the **closing validation of the MVP** there is a step-by-step tutorial —
`docs/tutorial-yapp-buffer.md` — with the fixture `examples-yapp/yapp_buffer.sv`
(the launch configuration "tutorial: yapp_buffer"); the steps are verified
empirically (svmodel parses the design, and the resulting config generates
cleanly with quick-uvm).
**The fixture is NOT the YAPP router** (renamed Jul 2026): the router is the
1→3 demux in `QuickUVM/examples/yapp/rtl/yapp_router.sv`
(`out0_*`/`out1_*`/`out2_*`, a single agent), the subject of the walkthrough
`docs/yapp-router-walkthrough.html` and of the captures in
`docs/tutorial-shots/`. The fixture is its reduction to a one-slot buffer,
because the `ready` handshake in both directions is what gives the **two**
agents the closure criterion requires. As long as both modules were named
`yapp_router`, the tutorial's steps and the captures described different
designs — do not reintroduce the name collision.

## Known pitfalls (discovered at validation)

> **The authoritative schema reference is `docs/quickuvm-schema-reference.md`**
> (probed empirically on quick-uvm 1.0.0: verdicts A1–A26, key tables, the
> error messages verbatim). The notes below mark locally what changed at 1.0;
> on a conflict, the reference wins. **The minimum supported quick-uvm is
> 1.10.0** (D38, 29 Dec 2026; it was 1.9.0 from 23 Dec 2026, D34, 1.8.0 from 22 Dec 2026, D33, 1.7.0 from
> the same day, D32, 1.6.0 from
> 20 Dec 2026, D31, 1.5.0 from 2 Dec 2026, D30, and 1.4.0 from 30 Nov 2026,
> D29 — `MIN_GENERATOR` in `src/quickuvm.ts`). D38 changed what is said about
> probes (the K2 pitfall below: covered ones are fine on a packaged bench, a
> composed block with probes is refused up to 1.13.0). D34 ADDED walls instead of
> removing them: 1.9.0 refuses what 1.8.0 accepted and ignored, or generated
> broken — the pitfall "What quick-uvm 1.9.0 refuses", the last of this list.
> D33 narrowed one wall: a VIP
> agent with a reset on a composition is refused only when its manifest does
> not say the reset's level (`reset_active_low`, written since 1.8.0), because
> 1.8.0's subsystem top drives the boundary agents' reset (QuickUVM#145 — the
> composition pitfall below). D32 rewrote one note: the Items row no longer says
> that a later test's `num_items` has no effect, because 1.7.0 sends each
> test's own count (QuickUVM#132 — the sequence-library pitfall below, item
> (2)). D31 REMOVED
> two findings with their repairs — `sb-source-not-first` (`makeAgentFirst`)
> and `constraint-semicolon` (`fixConstraints`) — because 1.6.0 renders both
> shapes correctly, and kept the ones 1.6.0 now refuses at load
> (`agent-name-shared`, `enum-clash`, the name walls): the two pitfalls near
> the end of this list say what went and what stayed. D30 removed no rule:
> 1.5.0 refuses
> the VIP-reset shapes 1.4.0 generated broken, whichever gesture wrote them
> (the composition pitfall below). With D29 the
> rules that existed only for older generators went — the
> composition walls of what 1.3.0 left out, `boundary-clock-undriven`, the
> regeneration sections check (each pitfall below says where). A generator KNOWN to be older gets a warning once per version, and
> "Generate testbench" (the per-element generate too) refuses to run it, after
> asking for its version again; an UNKNOWN version is judged as the minimum and
> not refused (the generator gives its own error).

- **The port waiver (D15) is the SCHEMA key `dut.unverified_ports`**
  (quick-uvm >= 1.0.0): 1.0 rejects ANY unknown key (extra="forbid", the `x_`
  prefix included), so the old `x_quickuvm_architect` block was PROMOTED into
  the schema, not worked around. The rule: verification intent → a schema key;
  view state → the sidecar; no intermediate `x_` basket. A waived port that an
  agent connects is REFUSED by the generator at generate ("connected by agent
  ... Remove it from one side") → the `ignored-and-mapped` diagnostic is now
  an ERROR, and on emptying ONLY the key disappears (the `dut` block stays —
  it is mandatory configuration).

- pyslang 11 is organised in submodules: `from pyslang.driver import Driver`,
  `from pyslang import ast`; many C++ `getX()` methods are `x` properties.
- `Driver.reportCompilation` can return unintuitive values, and with
  `quiet=True` it **swallows the diagnostics completely** (invisible errors, a
  degraded model emitted silently — a real regression caught on common_cells).
  `svmodel` uses `comp.getAllDiagnostics()` + `DiagnosticEngine.reportAll()`
  on stderr and refuses the model on errors; do not reintroduce
  `reportCompilation`.
- `bender script flist` does NOT emit `+incdir+`/`+define+` (it loses
  `export_include_dirs` from Bender.yml, the includes fail); the extension
  uses `bender script flist-plus`. The `+incdir+` paths with spaces are quoted
  on the inside: `+incdir+"path"` (validated with slang 11).
- The connections of the output ports come wrapped in an
  `AssignmentExpression` (the external side is `.left`); the inputs may come
  in a `ConversionExpression`.
- The syntactic text of the selects inside a generate keeps the genvar
  (`ch_out[g]`); the numeric index per instance is taken from
  `e.selector.constant`.
- The GitHub API is rate-limited from some environments; prefer
  `pip install pyslang` or cloning directly from `github.com`.
- `Driver.parseCommandLine` splits on spaces: the paths (files, `-f`) are
  quoted with double quotes — both on the synthetic command line in
  `build_model` and on the lines of the `.f` files the extension generates.
- slang relativizes `loc.file` to the process's cwd (it can come out as
  `..\..\...`); the host reconstructs the absolute path by a join with the
  workspace root (`resolveLocPath` in `src/filelistops.ts` — pure, tested in
  `test:filelist` —, consumed by `openLoc` in `src/panel.ts`).
- ELK `FIXED_ORDER` counts the ports clockwise: on the west side the index
  grows from bottom to top — the visual order is obtained by reversing the
  indices (`layoutSymbol` in `src/webview/main.ts`).
- ELK layered puts the nodes without incoming edges in the first layer, and
  packs the unconnected ones as separate components: the boundary ports of
  the schematic view need `layerConstraint: FIRST_SEPARATE/LAST_SEPARATE`
  **plus** `separateConnectedComponents: false` — with a plain `FIRST/LAST`,
  the flags get mixed in among the instances whose inputs are labelled nets
  (`layoutSchematic` in `src/webview/schematic.ts`).
- On the nets with several sources (slices assembled through select,
  `ch_out`), the edges are drawn from every source to every destination —
  with a single chosen "driver", the other sources would become targets and
  the layering breaks (`buildSchematicScene` in `src/webview/scene.ts`).
- The pins of the interface instances have NO direction of their own (an
  interface signal is not intrinsically in/out — the direction is given per
  modport, at the connected module); if their side stays fixed (WEST, like
  the input ports), the wire of a net without a clear driver (e.g. `clk`
  between `bus_i.clk` and `u_soc.clk`) leaves on the side opposite the target
  and goes around the whole block (384px, 4 bends). The side of the interface
  pins is oriented by their role in the net (source → EAST, destination →
  WEST), and on the nets without a clear driver the interface instance is
  preferred as the source (`buildSchematicScene`).
- The SOFT text obstacles of the pins (net labels / const annotations, drawn
  outside the block) must be limited to the HEIGHT of one pin pitch
  (`PIN_PITCH`, no more): a taller obstacle bleeds into the neighbouring
  pin's row and forces its wire onto a needless staircase detour
  (`routeEdges` in `src/webview/schematic.ts`). `PIN_PITCH` is now **24** (it
  was 16) — widened at validation, so that the decorations (`/N`, the
  const/split-join glyphs, the nc circles) have air between the rows; it
  stays a multiple of 8 (a pin on the grid = a straight wire).
- The annotation of a pin that is a wire end (the select `[N]` on `dout`, a
  concat) sits right on the path of its own wire, like its label — it must
  NOT be an obstacle for it, otherwise the wire goes around its own label
  with needless bends (e.g. `g_ch[0/2].u_ch.dout → ch_out`: 4 bends instead
  of 2, a down-then-right "hook" at the exit). `routeEdges` skips the
  obstacle of the pins that are the ends of a wire edge (`wirePins`); the
  annotations of the pins WITHOUT a wire (const `=1'b1`, nc, net labels)
  remain obstacles for the wires of OTHER nets.
- In the TB view, the port labels are always drawn ABOVE the port (`py - 5`,
  on BOTH sides), not on the wire's row (`drawBox` in
  `src/webview/tbschematic.ts`): the wire leaves horizontally at `py`, so the
  label no longer cuts across it. **The vertical alignment is CONSTANT under
  a flip** (the user's request at validation): H swaps the side west↔east,
  but NOT above/below — otherwise a flipped block would move its labels
  above↔below. The anchor (`end` on the west, `start` on the east) keeps them
  on the outer side, so the ports that face each other (DUT east ↔ Env west)
  stay separated HORIZONTALLY (~9px in the default layout, no overlap). The
  old note "east above/west below" (separation on opposite sides of the wire)
  is REPLACED — it gave an inconsistency on flip. Making the labels SOFT
  obstacles for the router was tried and REJECTED — it over-constrains the TB
  router (more crossings, not fewer).
- `cycleBreaking: INTERACTIVE` reverses edges according to the seed positions
  and throws `UnsupportedConfigurationException` in combination with
  `LAST_SEPARATE` on the boundary flags — the interactive mode uses only
  layering/crossingMinimization/nodePlacement INTERACTIVE (the directions of
  our edges are semantically fixed; `layoutSchematic`).
- The INTERACTIVE mode places the elements WITHOUT a seed differently from
  the full layout (the rows of the boundary flags get reshuffled — up to
  384px of vertical difference, deterministically): the seeds must be total
  or absent (D21). That is why drag-end sends `layout/snapshot` with ALL the
  positions of the view, and the rendering of an arranged view immediately
  pins the elements without a seed; do not reintroduce persisting only the
  dragged elements (a real regression: the ports jumped when the panel was
  reopened).
- ELK's port placement cannot be controlled finely: `portsSurrounding` is
  ignored at placement (it matters only at sizing), and the INSIDE labels
  inflate the pitch between the ports (24 instead of 16) — for the pins on
  the grid (docs/04), the ports are `FIXED_POS`, computed by `layoutSchematic`
  (`src/webview/schematic.ts`), with the node's dimensions rounded to 8.
- Measuring the text for the block's width must be done with **the font it
  is drawn with**: the pin/port labels are monospace
  (`--vscode-editor-font-family`), NOT the proportional UI font
  (`--vscode-font-family`). `measurer()` in `src/webview/svg.ts` used to
  measure everything with the proportional font, which underestimated the
  width of the (wider) monospace labels → blocks too narrow, overlapping
  west/east port labels (a real regression, exposed by the longer SV labels
  `[15:0] ch_out [0:2]`). `measurer` now takes a `mono` flag, and
  `layoutSchematic`/`buildPins` ask for the pin labels to be measured with
  `mono=true`; the names/parameters (proportional) stay on the UI font.
- The child Python processes are started with `PYTHONUTF8=1`: the Windows
  console is cp1252, and quick-uvm writes Unicode arrows (a real crash at the
  first echo); the same protection on svmodel too (the sources quoted in the
  diagnostics).
- On Windows, the `quick-uvm.exe` script can land in
  `%APPDATA%\Python\PythonXXX\Scripts` (a user install), outside the PATH;
  `generate.ts` has the fallback `python -c "from quick_uvm.cli import main; main()"`.
- The npm package `yaml` is CJS: bundling to ESM for the Node test scripts
  needs the `createRequire` shim in the banner (see `scripts/*.mjs`).
- `createSubenv` creates block configs (`<module>.quickuvm.yaml`) next to the
  top config, and the discovery of the active config (a glob on
  `**/*.quickuvm.yaml`) used to pick the first file alphabetically: the
  scaffold `chan.quickuvm.yaml` silently "stole" the active config at the
  next refresh (the DUT becomes `chan`, the overlay and the actions die on
  the soc views — inactive buttons with no explanation; a real regression
  caught at the interactive validation). The discovery is now stable (the
  active config does not change as long as its file exists) and excludes
  from the initial choice the files referenced as `subenvs[].config` by
  another config (`topConfigPaths` in `src/yamlops.ts`, tested in
  `test:yamlops`); do not reintroduce the purely alphabetical choice.
- **Gestures write the MINIMAL edit, never a whole-document replace** (docs/08
  R4, Oct 2026): `applyTextChange` in `src/config.ts` — shared by the active-config
  target and the custom editor's document target — replaces only the span
  `minimalEdit` (`src/textedit.ts`, pure) computed between the old and the new
  text, slid to a line boundary for pure insertions/deletions, and fires
  `onGestureApplied {uri, span}` for the YAML link (`src/yamllink.ts`: flash in
  the visible editors, or open beside per `quickuvm.openYamlBeside`). The old
  replace-all hid WHAT changed, churned undo and the editor's view, and would
  have made the highlight the whole file. A mutation that returns the same text
  is still no WorkspaceEdit at all (the no-op invariant). **The text keeps the
  FILE's line ends** (`withLineEnds`, `src/textedit.ts`, `test:textedit`): the
  `yaml` library writes LF, and on a CRLF file — every file typed or written
  with `Set-Content` on Windows — the "minimal" edit ran from the first line
  end to the last, and the highlight, the undo step and the preview's counts
  with it (`+57 -56` for one added line; the validation checklist of Dec
  2026). It is applied where a gesture's text meets a document:
  `applyTextChange`, the two multi-file writes of `actions.ts` ("New
  testbench", "Wire connections") and the preview (`withFileLineEnds` in
  `changedFiles`, `test:preview`). A mutation's own no-op check still compares
  its LF output with a CRLF input; after `withLineEnds` such a "change" is no
  edit at all. A new file is written LF, as the mutation wrote it. From the
  review: the edit AND the highlight are measured on the same text
  (`gestureChange`) — measured on the mutation's LF text, the highlight
  drifted one character per line above the change; where there is a
  document its own `eol` decides (`docLineEnd`: an empty buffer has
  `files.eol`'s, CRLF on Windows, which no text can tell); a text equal to
  the old one is returned as it is (a mixed-ending file's no-op stayed one).
  **A comment on a key's own line stays there** (`keepKeyLineComments`, in
  yamlops' `parse`): the `yaml` library reads `agents: # c` above a block
  value, or above a scalar on the next line, into the VALUE's
  `commentBefore` — a comment written on the next line — and printed it
  there, so every gesture moved it under its key (the checklist of Dec 2026,
  on `analysis: "" # …`). Only the source text tells them apart; the first
  line goes back to the key. A key followed by an anchor or a tag
  (`k: &a # c`) is left to the library, and so is a NULL value's comment
  that runs on over the next comment lines (the blank lines move with it).
- `ConfigService.apply` must refresh SYNCHRONOUSLY (`await refresh()`): with a
  debounced refresh, `checkDut` read the old `current` right after "Set this
  module as DUT" and `createSubenv`/`createAgent` aborted silently (a real
  regression on common_cells). The active-low suffixes include `_ni`/`_bi` (the
  PULP convention — `src_rst_ni`); do not narrow the regex to `_n|_b` —
  `ACTIVE_LOW_RE` lives in `src/heuristics.ts` (pure) and is locked by
  `test:heuristics`. NOTE 1.0: the polarity/externality are no longer written
  on `dut` (`reset_active_low`/`external_reset` are REJECTED with a teaching
  error) — `setDut` writes the TOP-LEVEL mapping `reset: {active_low, external}`
  and does not touch a hand-written `reset:` LIST (multi-reset domains);
  `external` is DERIVED, not asked (the reset pitfall below, D25).
- **The validation of composition (`subenvs`) was hardened in quick-uvm**
  (re-probed on the current build 0.9.2, Jul 2026 — the user has worked on the
  generator some more; `models.py` grew from ~2600 to 3216 lines). New HARD
  rules that the derived composition (slice 3, not yet implemented) must take
  into account: (1) `subenvs` require `layout: packaged` (already ensured by
  `createSubenvs`); (2) a subsystem bench requires **≥2 subenvs** — composing
  a SINGLE block is rejected at `generate` (a clear message, but only at
  generation); (3) the composed blocks **share a namespace**: the
  agent/interface/transaction/sequence names must be unique across DISTINCT
  block configs — two `subenvs` pointing to the SAME config (e.g.
  `g_ch[0].u_ch` and `g_ch[1].u_ch`, both `chan`) are OK (the same env-package
  reused), because `createSubenvs` names the agent `<module>_a` (distinct per
  module). **THE HYBRID IS LEGAL AGAIN** (quick-uvm >= 1.0.0, re-probed
  empirically: boundary agents, H2): a bench with `subenvs` MAY have agents of
  its own at the top — the "hybrid" diagnostic was REMOVED from ConfigService,
  and the lock in `test:e2e` now guards the opposite direction (if the
  generator forbade it again, the composition gesture with agents at the top
  would die silently). **The top of a composition is a combinational SHELL**
  (`dut: {combinational: true, reset: ''}`), **with boundary agents too** —
  `createSubenvs` sets it so on every top (with the second block; `setDut`
  keeps it), otherwise the phantom-clock guard
  refuses the generation (`clock 'clk' is not connected to the DUT`: the
  subsystem's tb_top instantiates the blocks' DUTs, never the top's). Until Nov
  2026 the mutation kept the clock of a top that had agents ("the agents wire
  it") — a claim never asked of the generator, because every composition test
  started from a shell and added the agent AFTERWARDS; re-probed on 1.3.0, a
  clocked top is refused with agents too, so "Create subenv" on any ordinary
  bench wrote one that does not generate. A test of a gesture must start where
  the gesture is used: from a bench, not from the shape that is known to work.
  **What the top has and a composition cannot** — coverage (every tutorial
  bench has it), a single-stream scoreboard, one with `match: out_of_order` /
  `match_key` / `max_latency` / a window / a C predictor, a probe, `regress`,
  a register model, a `clock:` / `reset:` list, a responder, replicated or
  parameterized agent, `kind: vip`, each probed — is `compositionViolations`
  (`src/quickuvm.ts`; `compositionBlockers` are its phrases): `createSubenvs`
  refuses to MAKE a composition of such a bench and names ALL of it in one
  message, and the host asks first (`compositionRefusal`), before the block
  list is shown and before a block config is created. Nothing is removed for
  the user (the user's decision: refuse and name, no cascade). **The wall has
  two sides**: the mutations that can ADD such a thing to a bench that already
  is a composition return through the same `compGuarded` — `addCoverage` and
  `addScoreboard` (their keeping folds and `materializeAnalysis` with them),
  `setScoreboardField`, `addProbe`, `addRegress`, `addRegisterModel`,
  `addClockDomain`, `addResetDomain`, `resetAsList`, `setAgentField` (`mode`,
  `replicas`), `setBenchField` (`kind`). A new mutation that writes `analysis`,
  `probes`, a domain list or an agent's mode returns through it too.
  "Only what the edit introduces" is judged PER VIOLATION
  (`CompositionViolation.key`: one per covered agent, per scoreboard option,
  per probe), never on the phrases: the phrases group ("coverage on cmd,
  rsp"), so on a hand-written composition a repair in steps — one covered
  agent removed, one option of a scoreboard reset — changed the phrase of
  what was LEFT and would read as a new violation (`test:yamlops` holds it:
  judged by phrase, the repair test fails). The removals and the renames are not guarded: they
  introduce nothing, and a rename changes a key. A test that has to WRITE a
  refused shape to ask the generator about it goes around the walls
  (`aroundComposition` in `scripts/e2e-quickuvm.mjs` hides the `subenvs:` key
  while the mutation runs) — never by weakening the mutation. Scenario 21 of
  `test:e2e` asks the generator for each wall, from both sides, and keeps the
  old clocked shape as a mutation proof. **The panel does not offer what the
  mutation refuses** (`compositionForbids`, one reason text for both —
  `COMPOSITION_WHY`): the inspector's buttons, options and fields, the
  "+ coverage" node tool, the wire's "Coverage on X", the scoreboard pills
  (`sbWidgets`), the matrix cells, and the host's "Scoreboard" flow, which on
  a composition asks for the monitor without "None" and skips the strategy.
  The panel's rule is NOT the mutation's: the mutation judges what an edit
  introduces; the panel disables a CHOICE and never the value a control shows
  (an out-of-order scoreboard on a hand-written composition keeps "In order"
  selectable and its pill drawn) — disabling the row would take the repair
  away. The reason is written in a note under the row, as the C predictor's
  is: a tooltip is not shown on every disabled control. A new surface that
  adds one of these things asks `compositionForbids` first. **From the
  adversarial review of that work** (three reviewers, each item reproduced,
  then locked): (a) **"generates" was written about a shape that had been
  generated with combinational blocks only.** With every block CLOCKED — the
  skeletons "Create subenv" makes over sequential RTL — quick-uvm 1.3.0 put
  the boundary agents' interfaces on a `clk` it did not declare (it declared
  the shared `clk` only when a leaf was combinational): exit 0, `*W,CSINFI
  implicit wire has no fanin (tb_top.clk)`, `z` for the whole run, no
  `$finish` after 5 ms (Xcelium 25.09). quick-uvm 1.4.0 declares the net
  (QuickUVM#140; `docs/upstream-quickuvm-composition-findings.md`); the
  `boundary-clock-undriven` error that reported it on the older generators
  went with the 1.4.0 minimum, and scenario 21 (5) asserts that the generated
  top declares the boundary agents' `clk` over clocked blocks, next to a
  combinational control. A claim about the generator is as wide as what was
  fed to it: vary the BLOCKS, not only the top. (b) **Accepted is not
  rendered.** The first cut listed virtual sequences as "accepted … each
  generates"; on 1.3.0 a composition's test always ran the generated top
  sequence, so a declared virtual sequence got no file, a test's `vseq:` /
  `sequence:` was not started, the two automatic-sequence settings changed
  nothing, and a `from_vip` agent was generated again in the bench
  (QuickUVM#126 and #141, #142; a top-level `sim:` block left out is #143).
  They were walls too (`IGNORED_ON_COMPOSITION`) until the 1.4.0 minimum:
  1.4.0 renders them (QuickUVM#144), so the walls, their half of the refusal
  message and the panel's notes went; the mutations write each thing on a
  composition, and scenario 21 (3) asserts that the generator renders what
  they wrote, each leg with a CONTROL (the thing generated on the ordinary
  bench): a check that cannot see the thing proves nothing. (c) **The
  shell has more than one way out**: `setDut` wrote the clock and the reset
  back on a composed top (it keeps the shell now, and the host says the
  answers were not written — on an INTACT shell too: there `setDut` returns
  the same text, `apply` answers false as it does for a refusal, and the
  message sat inside `if (applied)`; the host asks the mutation whether there
  was nothing to write — the validation checklist of Dec 2026, B7.1);
  `setBenchField("layout", "flat")` passed the
  mutation. A wall around a SHAPE lists every mutation that writes any key of
  the shape, not only those that add the forbidden things. (d) The shell comes
  with the SECOND block (`shellTop`): at one block it threw the reset and its
  polarity away for a bench that does not generate either way, with no
  gesture back; no block at all returns the original text; a `dut` that is
  not a mapping is left alone (a selftest without a DUT got a nameless
  `dut:`, refused). (e) A scoreboard's violation key is its name AND its
  place among the entries of that name — an unnamed entry is not the one
  named `sbd` (the name prompt's default), and the place is counted PER NAME
  because the keeping folds write the new entry first. (f) `replicas: "2"`
  is 2 to the generator, an empty `clock: []` is no list, `max_latency: 0`
  is a bound the panel shows: read values the generator's way in a rule the
  panel mirrors. (g) In the panel: a reset glyph is a gesture too (the
  Monitor row's ⟲ reset INTO a single-stream scoreboard); a control left
  enabled "for the repair" must be able to MAKE the repair (a mixed
  multi-selection latency field could only be cleared after typing a number
  the host refuses — it is a "Remove the bound" button there); a section's
  early return can hide the only way back (a `reset:` list under "no reset
  port on the DUT"); a surface outside the panel reaches the same flow (the
  Signals view's "+" asked for a domain's name, then refused). (h) **A rule
  about a generator DEFECT is right until the release that fixes it**, and a
  false error — or a wall around something that works — from then on. The
  rules of (a) and (b) were limited to the generators before 1.4.0
  (`generatorAtLeast(1, 4)`) when 1.4.0 fixed them, and removed when 1.4.0
  became the minimum (30 Nov 2026). The version machinery stays for the
  next such rule (QuickUVM#137's, when it is fixed). The version is not in
  the YAML and the rules are pure, so whoever knows it SAYS it, once
  (`setGeneratorVersion`): the host from `quick-uvm --version` at activation
  and from the `version` of every `resolve` (`ResolveService.generator`; it
  re-checks the configuration when the answer changes), each webview from
  `config/full.generator` — a webview bundles its OWN copy of the module, and
  `resolved.version` would not do (an invalid configuration has no
  `resolved`). UNKNOWN is the minimum: `generatorAtLeast` judges an unknown
  version, and a KNOWN older one, as `MIN_GENERATOR` — the extension
  has no rules for the older ones, and a known older one is the host's to
  refuse (`generatorBelowMinimum`: the warning, the refused generate — the
  note at the top of this list). Until the minimum, unknown was the OLDEST
  behaviour (a wall that stands where it is no longer needed refuses
  something legal and says why; a wall that is down where it is still needed
  writes a bench that silently does something else); a rule limited to the
  generators before a fix released AFTER the minimum still stands for an unknown
  version, so that safe side is kept. A test that sets the version restores
  "unknown" (`withGenerator` in `test:yamlops`): the state is the module's.
  `test:e2e` refuses to run on a quick-uvm older than the minimum or of an
  unreadable version. Any new rule that describes a generator defect gets
  its version limit WHEN the fix is released, in the same commit as the
  lock that proves it on both generators (the fixed release installed, the
  previous tag through `PYTHONPATH` — how scenario 21 was run against 1.4.0
  and 1.3.0 while the limit existed). **A wall that is lifted because the
  generator now DOES the thing must be replaced by the generator's own
  refusals of that thing** (the adversarial review of the limit: dropping
  the four kinds whole let the gestures walk into four refusals of 1.4.0,
  one of them a silent hang). `compositionViolations` adds `idle-tests`
  (`auto_virtual_sequences: false` and no boundary agent that sends —
  `compositionIdleTests`, which counts a `from_vip` agent as sending:
  unknown is no refusal) and `vseq-name` (a declared virtual sequence named
  like another generated file — `compositionGeneratedNames`; the blocks'
  names only through the host's `childConfigs`, and not for a block under a
  namespace, whose names the generator prefixes). `addTest` returns through
  `compGuarded` for both. `checkConfig` reports them, and the top's clock
  unit against its clocked blocks' (`compositionClockUnitMismatch`, which
  1.4.0 refuses), as `composition-refused` — a removal or a passivation
  reaches them past every wall. The VIP's reset is in no YAML:
  the host reads it (`vipAgentReset`: the manifest's `reset:` key, which
  1.4.0 writes, else the header of the generated `<interface>.sv` — 1.4.0
  let an OLDER manifest through, and that bench hung; 1.5.0 reads the
  header itself) in `addVipAgent`
  and before "Create subenv", for a composition and for a flat bench
  without a top-driven reset — and the REVERSE (Dec 2026): a VIP whose
  interface takes NO reset on a bench whose top drives one, which 1.4.0
  generated with exit 0 and `.rst_n(rst_n)` on an interface that has no
  such port (and, the VIP agent first, the DUT's reset from
  `<if>_inst.rst_n`) — and a reset of another NAME (`rst_n` in the VIP,
  `arst_n` in the bench: `.arst_n(arst_n)`, exit 0 too). One rule,
  `vipResetConflict` (`src/yamlops.ts`: `composition` / `needs-reset` /
  `takes-none` / `name-differs`, `test:yamlops`), which asks a reset LIST
  first (the generator connects the list to the interfaces whatever
  `dut.reset` says; judged through `resetDriver`, which answers `none` for
  `dut.reset: ''`, the rule refused a VIP that generates and let through
  one the generator refuses — review of D30, reproduced), judges the bench
  WITH the manifest's agent configuration (`vipAgentConfig`: a VIP agent
  that has the DUT's reset among its own ports drives it, and the top then
  infers none — the first cut refused that legal pair), and mirrors the
  templates: a selftest connects only a top-driven `dut.reset`, never a
  reset list. Scenario 24 of `test:e2e` asks the generator for each shape
  and, since the 1.5.0 minimum, ASSERTS the refusals (it printed which
  generator it met before). The header reader skips a `#(...)` with nested parentheses, as the
  generator's fix does. Found by that scenario: scenario 21's VIP leg had a
  bench WITH a reset as its control next to a reset-less VIP — 1.4.0
  generated it, so it read as "generates"; its control has no reset now.
  The fix upstream (the reverse refused, an older manifest read from its
  interface) is arcadie-cracan/QuickUVM#147, released in quick-uvm 1.5.0;
  COMPILED on 1 Dec 2026 — the 1.4.0 bench stops at elaboration
  (`*E,CUVPOM`), the agreeing pairs run clean —
  `docs/upstream-quickuvm-reset-undriven.md` §3. Other ways into the shape
  ("Set as DUT" on a consumer, the reset gestures, a hand edit) are not
  guarded here — the manifest is another file, which only "Add VIP agent"
  reads. That is why the minimum was raised to 1.5.0 (D30): the generator refuses the
  shape at `generate`, whichever way it was written (scenario 24 holds
  "Set as DUT" on a consumer, a manifest without the key and a selftest
  under a reset list). `vipResetConflict` stays, as the same refusal before
  the agent is written; its messages no longer say "generates it without a
  word". **Its `composition` kind narrowed with the 1.8.0 minimum (D33)**:
  up to 1.7.0 a composition's top had no reset for its boundary agents and
  every VIP with a reset was refused there; 1.8.0 (QuickUVM#145) declares
  `rst_n` for them, released once the clocked blocks are out of reset, and
  drives a VIP's port at the level the VIP waits for — read from the
  manifest's `reset_active_low`, which 1.8.0 writes. So `composition` now
  means a VIP whose manifest does not say the level (generated before
  1.8.0), which 1.8.0 refuses ("generate the VIP again");
  `vipAgentResetActiveLow` reads the key and `vipResetMismatch` passes it.
  The same release added `block: <subenv>` on a boundary agent (the agent
  runs in that block's clock and reset domain; written since Jan 2027, see
  "`block:`" near the end of this list): `compositionClockUnitMismatch`
  counts only the agents WITHOUT a block on the top's `clk` (with every
  agent on a block and no combinational block, the top has no `clk` and
  1.8.0 no longer compares its unit), and `renameSubenv` carries it with the
  block's name. `vipAgentResetActiveLow` reads the manifest as YAML 1.1, as
  the generator loads it (a plain `yes` is a level, a quoted one is not).
  **A boundary agent's PORT named like the reset its interface takes**
  (`rst_n`, the top's boundary reset, or its `block:`'s reset) is refused by
  1.8.0 (the interface would declare it twice). Found by the review of D33:
  on a composed top `rst_n` was no reset pin to the overlay (the shell's
  `dut.reset` is empty), so "Agent from selection" wrote one, and B4.8's
  modal even listed it as unmapped. Now: `overlayOf` gives a composition's
  top module's `rst_n` pin the `reset` role where the top would generate the
  boundary reset for an agent still to be made (`boundaryResetGenerated` asked
  with one more free agent; a block not read counts as one that waits),
  unless an agent claims it — the gestures skip role pins and the coverage
  counts it mapped. ONLY that name (the review of the first cut): by the "Set
  as DUT" regex every 1-bit `first`, `burst_i`, `rst_ni` got the role and
  silently left the gestures and the unmapped list, where 1.8.0 accepts them
  all. `boundaryResetPortClashes`
  (`src/quickuvm.ts`, with `boundaryResetGenerated`, 1.8.0's
  `boundary_reset`) is the `composition-refused` error `reset-port`, from
  the blocks the host reads, for a hand-written port. Probed shape by shape
  (scenario 21 (3c) asks the generator for eight and compares the rule):
  refused only where the top generates the boundary reset (a clocked block
  with a top-driven reset — a list's first entry, or `dut.reset` driven by
  the top, inferred included) or where the port is the `block:`'s reset;
  `rst_ni`, or `rst_n` on a block whose reset is `arst_n`, generate. Nothing
  is claimed where a block was not read or is nested, nor where only a VIP
  reference could make the top generate it (its reset is in its manifest).
  The rule is silent where quick-uvm refuses the file for another reason
  first (a block with two resets or a null `dut.reset`, a list whose first
  entry is no named mapping, agents of one name, `block: ''`) — an error with
  the wrong cause is a false one. The Signals view shows that reset on a
  composed top (`compositionGroup` in `src/signals.ts`, the blocks passed by
  the host — `ConfigService.childConfigs`). Still left: a free agent over a NESTED block that
  waits (1.8.0 flattens the nested leaves; the rule answers unknown, no
  finding); a hand-written `block:` on a VIP
  whose block has no reset is refused by the generator only (the block's
  reset is in another file). Scenario 21 asserts the boundary
  reset over clocked blocks (`.clk(clk), .rst_n(rst_n)`, the `wait` on the
  blocks' resets) and that a VIP with a reset generates on a composition,
  with its manifest's level and refused without it — an assertion, like
  every leg of (3b) since D33 (it printed "now GENERATES" before: an
  either-answer branch on a supported generator, review). **Raising the minimum is a text change with one trap**: every
  comment, message and document that says "X, the minimum" becomes false
  at once, and none of them fails a test — grep for the old number AND for
  "minimum" / "the oldest" / "the extension needs", and write what stays
  true ("since 1.4.0", "every supported quick-uvm") instead of the new
  number — the first cut of this very change wrote "1.5.0, the minimum" in
  six places (review). The same review: "compiled" is said only of the
  shape that was compiled (`takes-none`; `name-differs` was read in tb_top);
  an either-answer branch of `test:e2e` for a generator the suite refuses to
  run on is dead code that prints the old generator's line (scenario 15 had
  two) — when the minimum moves, each such branch becomes an assertion.
  The panel says what a test's own sequence
  means on a composition (`compositionStimulusNote`), offers `<top>_vseq` in
  the Vseq row, and blocks Auto vseq "Off" where it would leave a test idle
  (`autoVseqOffBlocker`) — and, with `auto_virtual_sequences: false` and no
  boundary agent that sends, a test's Vseq "— none —" and Sequence "— the
  default sequence —" for the same reason, with a note under the row
  (`testChoiceRemovalBlocker`, `test:yamlops`; the panel offered them and
  `setTestField` / `setTestSequence` refused, Dec 2026). **The version
  itself**: read strictly
  (`parseGeneratorVersion`: the word `version`, or the bare number; a
  Python version or a number in a path is no version), a pre-release is
  BEFORE its release (`1.5.0rc1` is not >= 1.5.0, so it is below the
  minimum); the probe is authoritative (a failed one makes it unknown, and
  logs why — and that the rules are the minimum's), runs at
  activation, on a change of `quickuvm.quickUvm` / `quickuvm.python` and
  after every generate, and has a 10 s timeout; the first configuration
  check waits for it (`ConfigService.whenReady`) — without that it ran
  unknown, showed a false error for a second, and the version's arrival
  refreshed everything twice; a version that changes later refreshes only
  once a check has published (`hasPublished`). **What a composition draws and
  badges follows the generator too** (the gaps found around 1.4.0, each
  probed on both generators): its virtual sequencer is `<top>_vseq`, which
  starts every active boundary agent whatever their number (one is enough)
  next to the declared virtual sequences (always drawn now; 1.3.0 gave them
  no file, and the scene drew them from 1.4.0 only until the minimum), and
  is gone with `auto_virtual_sequences: false` (`topVseqRuns` /
  `drawnVseqs` in `src/webview/tbscene.ts`); the ●
  badge is declared only for an owner the manifest can name
  (`declaredElements`, `src/genstate.ts`): a composition's own agents and its
  `<top>_vseq` are `aggregate`, a `from_vip` agent has no file in the bench,
  and a flat bench's automatic sequence is `vseq:<dut>_vseq` — declared as
  `vseq:auto`, which no manifest says, each was ● for ever on a saved file.
  For the same reason a `from_vip` agent's row in Verification Hierarchy has
  no generation actions (`generationContext` / `referencedAgents`,
  `src/tbtree-build.ts`, `test:tbtree`): "Regenerate This Item" was offered
  there and failed with a message that blamed the generator's version (the
  checklist of Dec 2026, D3.10).
  **`replicas` / `instances` need the FLAT env** (QuickUVM#125; 1.4.0
  refuses, 1.3.0 exits 0 with an env package that includes the single
  scoreboard's files it never wrote — a rule on every generator, so no
  version limit): `packagedReplicasGuarded` refuses a NEW replicated agent on
  `layout: packaged` (not `kind: vip`) from `setAgentField`, `setBenchField`
  and `addVipAgent`; `layoutBlockers` names it; `replicas-packaged` reports
  it, and a replicated agent in a block a parent composes (`composedChild`,
  which the host now also computes for a file with a replicated agent);
  scenario 23 of `test:e2e`. **The other rules of quick-uvm 1.6.0's
  `validate_replicas`** (the checklist of Dec 2026, B3.3: `replicas` next to a
  second agent was written without a word, then refused at generate) are
  `replicasRefusal` (`src/quickuvm.ts`, the FIRST rule broken, as the
  generator stops there): at most one replicated agent; it is the bench's
  ONLY agent; no clock / reset lists; a top-driven reset (`resetDriver` =
  `top` — `no-reset` apart from `reset`, because `external: true` is no way
  out without a reset port or on a combinational DUT); no inouts; no
  `analysis.coverage`; plain single-stream scoreboards. Each was asked of the
  generator (scenario 25). The wall is `packagedReplicasGuarded`, applied in
  `createAgent` too, and it refuses only what an edit ADDS — a replicated
  agent or an agent — or a refusal on a file that had none: judged reason
  against reason, the repair of TWO replicated agents (one back to 1) moved
  the file from `several` to `not-sole` and was refused (review). The
  finding is `replicas-refused` (not on a packaged agent — `replicas-packaged`
  says it first — nor on a nameless one, nor on a composition, left to its
  walls); the Replicas field's reason is `replicasForbids(config, agent)`.
  Still open, by decision: a stale local copy of
  a VIP agent (refused by 1.4.0 at `generate`, with a message that names the
  file) is not known to Architect — knowing it means comparing the copy with
  the VIP's manifest, which the generator does authoritatively at the moment
  it matters; `resolve`'s `tests[].starts` and `virtual_sequences[].mode` are
  not read — `resolve` reads the DISK, the diagram and the panel follow the
  live text (`compositionStimulusNote`, `topVseqRuns` state the same rule as
  the generator's `subsystem_test_start`). The generator's file list is the
  authority on names, and `compositionGeneratedNames` approximates it;
  a bench in implicit mode loses its inferred scoreboard and collector when
  composed, unannounced; the blocks' own configurations are not asked before
  the gesture writes (a block with a register model is refused when its
  parent is generated); a cross-block scoreboard has no editor. (A top-level
  `sim:` block left out by a composition, QuickUVM#143, is generated by 1.4.0
  per the upstream note — not locked by a test.)
  **Nesting
  WORKS**: a subenv whose config is itself a subsystem is accepted
  (composition on several levels is valid, but every level requires ≥2). A
  corollary for "Compose into parent bench" (`composeIntoParent` → the pure
  `parentComposition` + `createSubenv`): a chain with a single subenv per
  level CANNOT be wired; the gesture composes the block + its SIBLINGS into
  the immediate parent (≥2). The rest of the facts about the probes (the 3
  bugs, the validation rules) remain VALID on this build — re-confirmed
  empirically.
- **`generate` exiting 0 is NOT "the bench elaborates" — and the reset is where it
  bit** (Nov 2026, D25). The MVP was validated on the generator's exit code; the
  first real compile of the tutorial bench (Xcelium 25.09) failed at
  elaboration: `tb_top` connected the DUT to `cmd_if_inst.rst_n`, a signal
  `cmd_if` does not have. Probed on quick-uvm 1.1.0 (the table is
  `docs/quickuvm-schema-reference.md` §1.4.1): a single-reset bench has two
  WORKING shapes — `reset: {external: true}` (tb_top declares the net, drives it
  from a generated `initial` block with the polarity honoured, passes it into
  every interface) or the port among an agent's ports (a field of that agent's
  sequence item) — and a third that validates, exits 0 and does not elaborate:
  neither. Architect keeps reset pins out of agents (the reset role), so the
  third shape was EVERY Architect bench with a reset. Rules that follow, each
  locked by a test: (1) `reset.external` means external to the AGENTS — `true`
  is the shape where the testbench top DOES generate the reset; the schema
  reference, docs/03 and the inspector's "Driven by" labels all had it backwards.
  (2) `setDut` DERIVES `external: true` (`resetNeedsExternal` in
  `src/yamlops.ts`: a reset port, a clocked DUT, no agent declaring the port) —
  `DutSpec.externalReset` and the "External reset" checkbox are gone; do not
  reintroduce a choice whose other answer is a broken bench. (3) Never clean
  `external: true` away as a "default": `collapseResets` restores it,
  `addResetDomain` drops it only because a LIST is always top-driven (and
  refuses an AGENT-driven reset — quick-uvm rejects the agent port that collides
  with the domain net; the old refusal of an EXTERNAL reset was the inverted
  reading, and would now block every bench). (4) The walls, each probed:
  `combinational` + `external: true` is refused and a combinational DUT's reset
  is left unconnected (so "Set as DUT" assigns no reset on a combinational DUT);
  `external: true` + an agent port is refused; an agent with `reset_port` (an
  agent-driven reset) is refused next to `external: true`; **`kind: selftest` +
  `external: true` exited 0 and hung on 1.1.0** — the DUT-less top instantiated
  `a_if a_if_inst (clk)` while the interface took `input rst_n` and the drivers
  `wait (vif.rst_n === 1'b1)` (a second generator gap, in the upstream note).
  On 1.4.0 a selftest WITH a `dut:` and `external: true` generates byte for
  byte the bench without the key (the top declares and drives `rst_n`, the
  interface takes it, the driver waits on it), so that wall is GONE
  (`externalBlocker` no longer refuses it; switching `kind` to selftest still
  drops the key, harmless either way); a selftest with NO `dut:` and a
  `reset:` is refused by 1.4.0 itself ("`reset:` requires `dut:` as a
  mapping"). In a composition a NON-external clocked leaf got no reset
  connection at all in the subsystem top on 1.1.0 (floating, no error).
  `resetNeedsExternal` and `externalBlocker` (`src/yamlops.ts`) hold these:
  `setBenchField("kind")` drops/restores `external` with the kind (a `vip`
  KEEPS it — the flag decides whether the VIP's interfaces take the reset,
  and VIP and consumer must agree), and `setResetDomainField(external, true)`
  THROWS where the generator would refuse. Agents are read through
  `doc.toJS()` there (anchors: `ports: *p`), and
  a null `reset:` is an empty mapping, not a crash ("Expected YAML collection" —
  which, once `external` is always written, would have hit every DUT with a
  reset). (5) **Who drives the reset is the GENERATOR'S rule, and there is
  one copy of it here**: `resetDriver` (`src/quickuvm.ts`, pure), mirrored
  from quick-uvm 1.4.0's `_reset_has_no_driver` / `_infer_reset_driver`
  (`quick_uvm/models.py`), values read the generator's way (YAML 1.1 lax
  booleans): `none` (no `dut.reset` / `''`, combinational, no DUT), `list`,
  `agent` (an agent declares the port), `top` (`external` truthy, or UNSET
  and not next to a `reset_port` and not on a subsystem top — inferred since
  1.2.0, QuickUVM#119; re-probed on 1.4.0, Dec 2026: byte
  for byte the `external: true` bench, under a clock list too), `undriven`
  (`external` written falsy, a `reset_port` agent, a subsystem top with
  `external` unset or false). It is behind `reset-undriven`, the Signals
  view's "driven by the testbench top", the inspector's "Driven by" row and
  the VIP-reset check (`vipResetMismatch` in `src/actions.ts` — it required
  `external: true` WRITTEN, so "Add VIP agent" refused a bench whose reset
  1.4.0 infers; review finding). A bare `reset:` and `external: null` are
  REFUSED by 1.4.0 itself (value errors); the rule reads them as unset and
  says nothing — never call them "the top's reset". `setDut` still writes
  `external: true` (explicit, the same meaning on every generator; dropping
  it would churn every tutorial listing). `reset-undriven` (`undrivenReset`
  in `src/configcheck.ts`, an ERROR, `test:configcheck`; on the reset pin and
  on Env) returns `{port, repair, topDriven?}` and reports: an `undriven`
  reset — an explicit `external: false` nobody backs ("driven by nobody",
  repair `external`: `editReset set external true`) or a `reset_port` next to
  a `dut.reset` no agent declares (repair `clear`, `why: reset-port`), both
  refused by 1.4.0; and a `top` reset — written OR inferred — only where the
  model's DUT has no such port (`why: no-port`, repair `clear`: the bench
  cannot connect it — tb_top would, and the bench would not elaborate). That
  last one now covers `external: true` too, the shape Architect writes (an
  RTL reset renamed after "Set as DUT"), which was silent before; an ABSENT
  `dut.reset` is the generator's default `rst_n`, so a DUT without a reset
  and without the key is the common case (the first cut stayed silent there
  and hid the very bug). `clear` is `editReset clear` → `clearDutReset`
  (`dut.reset: ''`). Until the re-probe every unset `external` was reported:
  the rule replicated what 1.1.0 generated. The inspector's "Driven by" row:
  "An agent" is disabled when no agent declares the port (it wrote nothing,
  or a refused file, and the select kept showing a value the YAML did not
  say), "The testbench top" is disabled next to a `reset_port` agent, and the
  note under the row appears only when the top does not drive the reset, on
  a `kind: bench` file (or when an agent declares the port), naming the
  `reset_port` agent when there is one. The
  badge fix (RTL pin and Env — `statusIdsRtl` passes the
  fixes on now), the Problems quick-fix (`ConfigFixProvider`, command
  `quickuvm.fixResetUndriven`) and the inspector row are ONE gesture. Silent
  for a combinational DUT, `kind: selftest|vip`, any subsystem top (pure or
  hybrid — the generator neither infers nor refuses there), a bench with no
  agent yet (the generator's refusal needs agents), and a bench with a
  `from_vip` agent. **An agent-driven reset the generator refuses** is
  `reset-port-refused` (`resetPortRefusals`, `src/quickuvm.ts`; the checklist
  of Dec 2026, C3.6): a `reset_port` that is not one of the agent's inputs,
  one next to `reset: {external: true}` WRITTEN (an unset `external` is not
  inferred next to a `reset_port`), one next to domain lists, a
  `reset_port_active_low` alone — each a refusal of quick-uvm 1.6.0
  (scenario 25). `resetDriver` answers `top` the moment `external` is
  truthy, so `reset-undriven` never saw the first of them, and the "Driven
  by" row and the Signals view still say "the top" there: the finding is
  what says the file is refused. Its advice is "remove the agent's
  `reset_port`, or remove `external: true` and name that port in
  `dut.reset`" — removing `external` alone leaves a reset nobody drives
  (review). `setResetDomainField` and `clearDutReset`
  return the ORIGINAL text on a no-op. Consequence for fixtures: a test config
  that is not about the reset says `reset: ''` (`test:configcheck`). (6)
  `test:e2e` lints every generated top (`lintDutConnections`: each signal
  connected to a DUT port must be declared in the top or in the interface it is
  taken from — balanced parentheses, `#(...)` skipped, a clocking-block
  reference / an initialiser / a dimension / an assignment after `begin` is NOT
  a declaration; the lint has its own synthetic cases, the five holes of its
  first cut), compares the tutorial's YAML listing with what the mutations
  write, and asserts in scenario 15 that the generator infers the top-driven reset for
  the old shape (lint clean, the net declared and driven) and refuses an
  explicit `external: false` nobody backs (the gaps are written up in
  `docs/upstream-quickuvm-reset-undriven.md`). The lint proves declarations,
  not behaviour: only a simulator proves the bench runs, and the extension has
  none — say "generates", never "works", about anything not compiled.
- **The `analysis:` block switches QuickUVM between implicit and declared
  mode** (probed on 0.9.2, RE-CONFIRMED on 1.0.0; `test:e2e` scenario 4):
  WITHOUT the `analysis:` key, the generator enters **implicit** mode and
  auto-wires a scoreboard AND a coverage collector onto the "primary agent"
  (`// Scoreboard (wired to primary agent: cmd)` in the env); WITH `analysis:`
  — even an empty `{}` — it enters **declared** mode and wires exactly what is
  listed (empty ⇒ nothing). So the delete mutations **are not allowed to clean
  up the emptied `analysis` block**: that would switch explicit→implicit and
  **resurrect** the scoreboard and the coverage just deleted from the diagram
  (you delete something, you get more back — a real regression, caught only by
  e2e, invisible to the pure tests). Only the child lists are cleaned
  (`scoreboards: []`/`coverage: []`), never the `analysis` mapping (see
  `keepAnalysis` in `src/yamlops.ts`). The `<agent>_cov.svh` file is generated
  anyway, per agent — `analysis` controls the **wiring in the env**, not the
  existence of the class.
- **The inferred components are drawn from `quick-uvm resolve`, never re-derived**
  (Aug. 2026, QuickUVM#118). Implicit mode wires a scoreboard AND a coverage
  collector onto the primary agent, so a config with no `analysis:` key generates
  three components where the YAML mentions one. The provenance comes from the
  generator (`src/resolved.ts` → `ResolveService` → `config/full.resolved` →
  `buildTbScene`); do NOT reimplement "implicit means sbd + cov on agents[0]" in
  TypeScript, however small it looks — it is generator policy, it has changed
  before, and a drift draws a bench that does not exist. Three invariants held by
  tests: (1) the cache is **per config uri**, because the custom editor can hold a
  config that is not the active one and a shared slot pairs one bench's ghosts with
  another's diagram; (2) `resolved` travels on `config/full`, never on its own
  message, so the two cannot interleave — and it is never awaited on the render
  path (the message carries the cache; a finished resolve re-posts); (3) `resolve`
  reads the file on **DISK**, so `buildTbScene` drops every ghost the moment the
  LIVE config has an `analysis:` key — otherwise hand-typing `analysis:` renders a
  declared scoreboard next to the inferred ghosts, a state the generator cannot
  produce. Ghosts are READ-ONLY: `deleteTarget` returns `null` for them, which
  disables the inspector button, the `Delete` key and the context menu at once
  (all three resolve through it — gating the call sites separately is how one gets
  missed). The origin filter needs its OWN suite (`test:resolved`): at scene level
  it is masked by the dedup guard, and dropping it left `test:tbscene` fully green.
  Two more, caught at the merge review (Oct 2026): (4) the ghost rect has
  `fill: none`, SVG hit-testing ignores unpainted interiors, and node labels carry
  `pointer-events: none` — so the rect needs `pointer-events: all`, or the only
  clickable part of a ghost is its dashed stroke and the inspector's explainer is
  unreachable (proved in the harness); (5) the custom editor re-posts on
  `ResolveService.onDidChange` for ITS uri, not from its own `refresh().then`:
  ConfigService refreshes the active config on the same save, the newest request
  per uri wins, and the editor's own request was routinely superseded — its
  `.then` carried the previous cache and the winner's answer never reached that
  webview (ghosts one save late, in the file's default editor); (6) in
  `config.onOverlay`, `resolve.refresh` runs BEFORE the posts that read
  `resolve.current` — it moves the active pointer synchronously; posting first
  paired the new config with the old config's ghosts after a rediscovery. Known
  and accepted: drag/flip on a ghost DO persist under its id in the sidecar (D21
  total snapshot) — a later declared `sb:<name>` inherits the position; and the
  `drawn` dedup guard in `levelEnv` is unreachable by construction (no
  `analysis:` key ⇒ no declared sb/cov node), kept as a defensive wall only.
- **The whitebox probes (K2)** — probed empirically on quick-uvm 0.9.2
  (`ProbeConfig`/`validate_probes` in `quick_uvm/models.py`; `test:e2e`
  scenario 5): only `name` (an SV identifier) and `path` are mandatory; `width`
  defaults to **1** — a probe without a width silently TRUNCATES a wide
  signal, so the extension asks for it explicitly when it cannot derive it.
  `path` is pasted **verbatim** after `dut_inst.` in tb_top
  (`assign probe_if.<name> = dut_inst.<path>;`), so it is relative to the DUT
  instance and is **not validated** by the generator (a wrong path passes
  silently). Unlike `analysis:`, the `probes:` block does NOT switch modes —
  its absence is byte-identical, so the empty list is cleaned up without
  worry. Real refusals of the generator (all replicated in `proposeProbe`,
  `src/probe.ts`): `probes` + `subenvs` = a **hard error** (H1); a name that
  collides with an agent interface/port, with the clock or the reset (the same
  tb_top/config-DB namespace); multi-instantiated agents (`instances`; with
  `replicas` it works). NOTE 1.0: >1 clock domain is NO longer refused — the
  probe has a `clock:` field that chooses the sampling domain.
  **The bugs of 0.9.2, re-checked on 1.0.0** (repro + xrun): (1) `layout:
  packaged` + a probe with `coverage` → `env_pkg` did not include
  `probe_monitor` (xmvlog *E,NOIPRT) — FIXED in 1.10.0 (compiled and
  simulated), so the gesture offers `coverage` in every layout; (2) a leaf
  block **composed as a subenv** generated its probe files and nothing
  connected them, exit 0. **Since 1.14.0 the subsystem's bench carries them** (an
  interface `<path>_probes` per instance, `u_m_u_p_probes` when nested, tapped inside
  that block's DUT), and the walls are for 1.10.0 to 1.13.0 alone: `composesProbes`
  (`src/quickuvm.ts`) is the ONE place that says so. When the minimum is 1.14.0 it
  goes, with `probedBlocks`, `probes-composed`, `probesRefused` / `refuseProbedBlock`,
  the question of "Create probe" and the template's note; what else this pitfall says
  stays. 1.10.0 to 1.13.0 refuse the COMPOSITION, whatever
  the probe asks for and the block's layout, nested too, while the block's own
  bench generates (`probes: []` is no probe). Said on both files: `probedBlocks`
  → `composition-refused` / `block-probes` on the top, the `probes-composed`
  WARNING on the block; before writing, "Create probe" on a composed block asks,
  "Create subenv" refuses an existing block configuration with probes, and the
  composition template leaves it out with a note. The mutations have no wall:
  neither file's text knows the other. A nested block is the generator's to
  refuse (`test:e2e` scenario 5); (3) `struct` + `coverage` used to crash
  the generator — FIXED in 1.0 on an agent's port; on a PROBE 1.10.0 still
  ends in a traceback (`probe_monitor.svh.j2`), and no gesture writes a
  `struct` there. **Is this block composed?** has ONE answer,
  `ConfigService.referencedByAnotherConfig` (`test:composed`): it reads the
  LIVE text of the other configurations (after "Create subenv" the parent is
  only in its editor), asks who REFERENCES the file (a file the scan does not
  list was "composed" when the question was "is it no top"), and a half-typed
  `subenvs:` in some other file names nothing — it threw, and the gesture did
  nothing, without a word. A finding that rests on another file is computed
  again when THAT document changes, whatever its name. The advice there is "a
  separate configuration that no bench composes", never "probe the block's own
  configuration", which those versions refuse; since 1.14.0 it is the opposite, so a
  text that says where a probe goes takes it from `COMPOSITION_WHY.probe`. From the
  review: with the walls down, the files a block's probes bring (`<dut>_probe_if`,
  `<dut>_probe_monitor`) are names of the composition (`compositionGeneratedNames`);
  a test, an agent or a library sequence that takes one is left to the generator.
- **The width of a net is NOT in the model** and the naive derivation is
  WRONG: `ViewNet` has only `{name, endpoints, fanout, render}`. The width is
  taken ONLY from an endpoint that is **the same signal** — the own port of
  the view's module (svmodel seeds the net with the port's name) or a child
  pin tied to the **whole net** (`conn.kind === "net"`) — never through
  `select`/`concat`/`expr`. The proof is in `examples/model.json`: `ch_out`
  has 48 bits but all its pins are 16-bit ports through `select`; `din` has 8
  but the pin is a 16-bit port through `concat` (`netWidth` in `src/probe.ts`,
  tested in `test:probe`). Corollary: **purely internal signals cannot be
  probed** (state registers, wires from an `assign`) — the model emits nets
  only from the connections of the child instances' ports.
- **The composition keys: `connections` and the cross-block scoreboards** —
  probed empirically (1.0.0: the `subenv_scoreboards` key NO longer exists —
  it is rejected with a teaching error; a cross-block scoreboard is an
  `analysis.scoreboards` entry with qualified endpoints `<subenv>.<agent>`,
  see `isCrossBlockSb` in `src/quickuvm.ts`; `test:e2e` scenario 6): valid
  ONLY on a bench with `subenvs`; the first token of any endpoint is **the
  name of the subenv instance** (`subenvs[].name`), not `dut.name`.
  `connections: [{from: <subenv>.<port>, to: <subenv>.<port>}]` — `from` = an
  **output** port of the source block, `to` = an **input** port of the
  destination block, EQUAL widths, a single driver per destination, and the
  agent of the **destination block must be PASSIVE** (`active: false`); it
  generates a PHYSICAL `assign` in tb_top. The wire connects **agent interface
  ports**, so the children must have agents BEFOREHAND (that is why the
  derived composition is a gesture separate from `createSubenv`, whose
  skeletons for the children create no agents). The cross-block scoreboard:
  `analysis: {scoreboards: [{name, source: <subenv>.<AGENT>, monitor: <subenv>.<AGENT>}]}`
  — keyed on the **AGENT**, not the port; it falls under the `keepAnalysis`
  rule (the `analysis` mapping is not deleted). Neither switches modes
  (absence = byte-identical), so the empty lists are cleaned up without worry.
  The derivation from the model: `deriveConnections` in `src/compose.ts` (pure,
  `test:compose`) — an inter-block net = a net WITHOUT a `<port>.X` endpoint,
  with one output and one+ inputs across subenvs; the direction from
  `port.dir`, the width from the model; it refuses multi-driver. **Invariants
  hardened at the adversarial review** (do not reintroduce the regression):
  (1) a **feedthrough** net (the parent's port driven by one child AND read by
  another) is a real connection — the whole net is NOT skipped because it
  touches `<port>.X`; the boundary endpoint is dropped by the per-endpoint
  filter, the purely boundary nets by the 0-drivers/0-sinks test. (2) The width
  comes from the module's **per-name definition**, shared by several
  elaborations — for two instances of the SAME module (different parameters)
  it is unreliable, so it is not checked (quick-uvm does the authoritative
  check); for DIFFERENT modules the mismatch is warned about but **still
  wired** (do not throw a real connection away — the skip was losing
  connections). (3) `wireConnections` rebuilds rel→subenv without the `.`
  filter (the generate members have a deep rel); a name claimed by several
  rels = ambiguous (`subenvName` is many-to-one) → it is taken out + warned
  about. (4) The passivation groups the edits by **file URI** (two sinks may
  refer to the SAME child config) — a single `edit.replace` per file, with the
  passivations folded over the evolving text, otherwise two replaces on the
  same range corrupt each other. (5) **ALL the agents** of the destination
  block that own driven ports are made passive, not only the first (`filter`,
  not `find` in `planWireEdits`, `src/compose.ts`): the driven ports of a sink
  may belong to DIFFERENT agents, and quick-uvm refuses the generation if any
  of them stays active ("agent ... is active and would drive ...") — with a
  single agent made passive, the gesture reported success on a broken state (a
  pre-existing bug found and confirmed empirically at the adversarial review
  of the hardening, 16 Jul 2026; a multi-agent destination block IS a valid
  composition — with all the agents passive, the generation is clean). The
  planner of the multi-file edit is PURE (`planWireEdits` + `subenvMapping` in
  `src/compose.ts`, `test:compose`); the host in `actions.ts` only reads the
  files and builds the `WorkspaceEdit` from the plan.
- The testbench quick-uvm generates contains a **stub of the DUT** (a duplicate
  definition that wins slang's resolution → `port does not exist` on the real
  design) plus sources that need `uvm_macros.svh`: the `quickuvm.outputDir`
  folder is excluded from the source glob (`outputDirExclude` in
  `src/filelistops.ts` — pure, tested in `test:filelist` —, consumed by
  `resolveFileList` in `src/filelist.ts`), otherwise the extension poisons its
  own model after the first "Generate testbench" (a real regression: a generated
  `examples/tb/` left the hierarchy on the welcome screen with no visible
  explanation). The folder is still produced by every "Generate testbench" and
  by the e2e scenarios of the time, which wrote into the workspace; today
  `test:e2e` writes only to temporary directories (verified Oct 2026: nothing is
  left behind), so the exclusion guards the user's own generations, not the
  test run.
- **The temporary wire (docs/08 R10/R11)**: the hotspots are `.tb-porthit`
  circles appended AFTER the glyph in `drawBox` (`src/webview/tbschematic.ts`)
  — they must stay on top to take the press. A plain click on one ARMS
  click-click mode in the TB view ONLY: in RTL a click on a pin must keep
  selecting it (the lasso → "Agent from selection" flow), so `pointerup`
  without movement cancels the wire there. Boundary flags are NOT origins (a
  drag on a flag moves it, docs/04). The snapped target's id differs by view:
  a TB hotspot is keyed by `data-port` (the port id), an RTL pin by `data-id`
  — its `data-port` is the bare NAME, and keying the agents map by it made a
  drop on a claimed pin fall through to "Agent from pin" (caught in the
  harness). The drop point of a create gesture is a `pendingDrop` consumed by
  the next `renderTb` of the same layout key (120 s TTL — a scoreboard asks up
  to four QuickPicks): the first node of that kind NOT in the pre-gesture scene
  (ghosts excluded: a declared scoreboard may take a ghost's id, `sb:sbd`)
  lands there, its stale seed under the same id is dropped so the D21 loop
  persists the new position, and the WHOLE view is pinned (D21 total seeds)
  even when the view had none — pinning only the new node would leave partial
  seeds. From the adversarial review: a pin an agent already claims is no
  origin (port-claimed is an error), `addPinsToAgent` refuses ports another
  agent declares, "Coverage on X" is offered only while X has none (the host's
  `addCoverage` used to substitute the single remaining agent silently; it now
  refuses a covered preselect), a duplicate-named scoreboard (`sb:x#2`) is
  refused like an unnamed one (`setScoreboardField` edits the FIRST `x`), a
  middle/right press cancels the wire before the pan starts, and the armed
  drop captures the pointer so its click reaches the canvas. Synthetic pointer
  events in the harness never produce a `click`, so `suppressClick` stays
  armed after a scripted drop — dispatch a `click` before testing the
  selection. **The connections wire** (R11's composition half, Oct 2026): a
  `sub:` box's ports come from `config/full.children` (R18) — outputs east =
  sources, inputs west = targets — with the `signal` glyph, because a hotspot
  exists ONLY for a port with a glyph (`drawBox`): a glyph-less port starts
  and receives nothing. The legality is `subPortReason` in `wiring.ts` (another
  block, one driver per input, equal widths when both are known); the host
  re-checks in the pure `singleConnection` and writes through `applyWirePlan`,
  the tail extracted from `wireConnections` — do not add a second write path.
  A width mismatch is a WARNING that still wires (as `deriveConnections` does;
  quick-uvm has the last word), an unreadable child leaves direction and width
  unchecked with a warning; the gesture itself blocks a mismatch it can see.
  From the review: the glyph is PROVENANCE — `addPin` takes it, a cross-block
  scoreboard's endpoint pin (an AGENT name, drawn for its edge) gets `null`
  (it started a wire and, on an unreadable child, wrote `from:
  <subenv>.<agent>`), a real port found later UPGRADES an endpoint pin; a
  port with `width_param` / `packed_dims` / `struct` / `type` has an UNKNOWN
  width (`subPortWidth` and `singleConnection.lookup` return null, never 1 —
  a false hard block otherwise); a duplicate-named subenv (`sub:x#2`) shares
  the origin's name-keyed pins — skip by `label`, not only by id, or the
  origin's own input lights; `parseQuvm` mirrors `src`/`dst` into `from`/`to`
  and the text mutations (`addConnections`' dedup, `removeConnection`, the
  rename retargets) read both; the per-file editor has no children (its `sub:`
  boxes draw only the connection pins) and answers `addConnection` with a
  message.
- **Designer assistance (docs/08 R12)**: the proposals are computed on the HOST
  (`src/proposals.ts`, pure) and shipped as `proposals/full`; the webview never
  derives one — the connections proposal needs `deriveConnections` (compose.ts
  pulls the `yaml` package) and the interface proposal needs `connectedIface`,
  now shared from proposals.ts (the private copy in actions.ts is gone). The
  strip is shown only while `viewId` matches the displayed view, and an APPLIED
  set is recorded like a dismissed one: the config/overlay change re-renders
  BEFORE the host's next `proposals/full` arrives, and without the record the
  just-applied rows flashed back for a frame (caught in the harness). The
  ghost rows travel as ONE `materialize` item with the ids to KEEP — writing
  `analysis:` leaves implicit mode, so the unchecked members stop being
  generated; never send the ghosts as separate add actions (that would
  resurrect the others through `keepAnalysis`, or lose them). `createAgentFrom*`
  take an optional preset name (`agentName`: used when free and valid, else the
  input box asks with it prefilled) — the proposals name agents after the
  interface port / the pin prefix. From the adversarial review: the strip
  keeps its DOM while the same set is on screen (a rebuild on every render
  re-checked every box, so an unchecked ghost got written anyway); the flash
  snapshot is keyed by mode + layout key (the TB levels share `viewId`); the
  prefix heuristic strips a trailing direction token FIRST — on PULP names the
  last underscore separates `_i/_o`, which paired an input with its own output
  (`valid`) and never found the real `src_*`/`dst_*` groups (reproduced on
  common_cells, now a fixture in `test:proposals`); a connections proposal
  needs the children's agents (`childAgents`) and no ambiguity; a preset agent
  name falls back to the input box on an SV keyword or a scoreboard/subenv/
  probe name; materialize refuses a resolved set that references agents the
  live config no longer has (resolve reads the DISK); `analysis:` with no
  value is implicit for the strip and the mutation, as it is for the scene.
- **In-place rename (docs/08 R14)**: `.tb-name` takes pointer events (the
  title's double-click renames; everywhere else the node labels stay
  `pointer-events: none` — the ghost hit-testing note above); the click still
  bubbles to the box, so selection and drag are unchanged. `renameTarget` in
  `actionlist.ts` is the ONE resolver for F2, the double-click and the
  menu (ghost, unnamed scoreboard, derived names → null), like `deleteTarget`.
  The webview carries the sidecar positions to the new ids (`agent:` + its
  `cov:` and `<if>.` flag, and the agent's own level key
  `tb:<config>|agent:<name>`) on the RENDER that shows the new id
  (`pendingRename` / `applyPendingRename`, before the seeds are read), then
  moves the selection and posts it — not before posting the action: a refused
  rename would leave orphan entries no invalidation cleans (`tb:` keys), and
  the host's copy of the selection would point at an id that never appears.
  Without a seed the renamed box lands wherever interactive ELK puts a new
  node. Scoreboards are addressed by ORDINAL (`id: sb:x#2` →
  `renameScoreboardAt`): resolving by label renamed the FIRST entry of that
  name and swapped the seats (review finding). A VIP reference (`from_vip`)
  is never offered: quick-uvm resolves it by entry name against the manifest.
  The cascade also follows `tests[].sequence.agent` and a boundary agent's
  `<agent>.<port>` endpoints (connections, cross-block scoreboards) — both
  quick-uvm walls at generate. `cancelRename` runs the editor's cancel hook
  BEFORE removing the input: a `blur` fired by the removal must not commit.
  Enter on a bad name keeps the editor (the first cut closed it, losing the
  typed text — caught in the harness); `render()` cancels an open editor (the
  DOM is rebuilt under it). The host checks the generated namespace (agents,
  scoreboards, subenvs, probes + SV keywords); a PARENT bench's
  `<subenv>.<agent>` references live in another file and are NOT updated — a
  composed config gets a warning, never a silent partial rename.
- **Inline widgets (docs/08 R13)**: pills in the SVG box, keyed by `data-*`
  and handled by delegation in the canvas `click` handler of `main.ts` AFTER
  the `suppressClick` check — a drag that starts on a widget must not toggle
  it on release. A widget has `pointer-events: none` until its box is
  `.selected` (CSS) AND the handler re-checks the selection; the second click
  of a double-click (`e.detail > 1`) is ignored and the `dblclick` handler
  returns on a widget — without both, a double-click toggled twice (two YAML
  edits) and then drilled. `boxSize` must count the widget rows
  (`WIDGET_H`), or the pills overflow the box — and measures the pill text
  MONO (the measuring trap above). Widgets exist only where the by-name action
  can land: named, non-duplicate two-stream scoreboards; non-ghost, non-VIP
  agents (`from_vip` takes `{name, from_vip}` only). From the adversarial
  review: a number input reads `""` for text the browser cannot parse (`1e`,
  `-`) — check `validity.badInput` before treating `""` as "reset", a typo
  silently DELETED `max_latency`; quick-uvm wants `max_latency >= 1` (the
  host and the panel refuse 0 now); the `match` cascade deletes `match_key`
  on the step to in_order, so the pill shows the key and its tooltip says so;
  a modifier click (Ctrl/Shift) must fall through to the selection.
- **"What will this generate" card (docs/08 R15)**: the data is requested per
  dwell (`card/request`) and answered from the config TEXT (`elementRange`,
  the R4 map) plus the CACHED manifest (`GenStateService.filesFor` /
  `hasManifest`) — never from a generator run; the webview caches `card/full`
  per id and clears the cache on `config/full` and `status/decorations`, so a
  card never shows a stale entry or a stale ●/U/M state. The card is a DOM
  overlay (`.gencard`), not a `<foreignObject>`: the SVG export must stay
  untouched. It NEVER covers its own box (`placeCard`, `test:navfind`): in a small
  window it did, the pointer was then on the card, the box read as left and the R1
  "+" strip hid itself (the user's recording, Dec 2026) — beside the box, narrowed,
  else under or over it, else no card; the strip is clamped whole into the canvas
  and drawn over the card. It closes on
  every `render()` (its box is redrawn), on a press (a drag/wire/selection is
  not a dwell), on a wheel (a fixed overlay would detach), and leaves with the
  pointer unless the pointer moved ONTO the card (its buttons) or `I` pinned
  it. `manifest: false` is distinct from "no files": the card says "not
  resolved" (quick-uvm < 1.1.0, an invalid config) instead of claiming the
  element owns nothing. The per-file editor's card gets the manifest's files
  only when its document IS the active config (the manifest is the active
  config's). From the adversarial review: the ●/U/M line appears only for ids
  the badges TRACK (agents, scoreboards, probes, vsqr — `ownerToNodeId`) and
  only once a `status/decorations` snapshot arrived (the per-file editor never
  sends one) — a fall-through "✓ generated" lied for `cov:`, `env`, `dut`,
  `sub:` and the agent internals; the ids the manifest does not own map onto
  the owner that does (`ownedFilesFor`: `agent:<a>:u.driver` → the agent's
  `_driver` file, `cov:<a>` → `<a>_cov.svh`, `xsb:` → `scoreboard:`); the
  manifest is produced with `-o <outputDir>` (without it quick-uvm checks
  `exists` against its default `tb/`) and the card's flags come from the
  service's LIVE `present` set, not the manifest's snapshot; `card/full` and
  `status/decorations` re-render through `refreshCard`, which never touches
  the dwell/hide timers (an answer that cleared the pending hide left a card
  orphaned after the pointer had gone); a pinned card follows pan/zoom/drag
  (`repositionCard` in `applyTransform` and `dragReroute`); the dwell restarts
  only when the hovered BOX changes, not on every compartment crossing.
- **Action palette (docs/08 R17)**: the palette owns NO legality rule — it
  collects: `tbMenuItems(id)` / `rtlMenuItemsFor(el)` (the context menus,
  refactored into builders so right-click and the palette cannot diverge),
  `nodeToolsFor`, the node's `widgets`, and the Properties panel's enabled
  `button.btn` rows from a DETACHED render (`inspectorCtx(root, allOpen=true)`
  — `InspectorCtx.allOpen` opens every section; never set it for the visible
  panel). That render sets the inspector module's `ctx` to the detached root;
  harmless in the diagram webview (it has no `#inspector`), but the sidebar
  webview (`properties.ts`) must never call it. A proposal row is offered one
  by one EXCEPT the ghost (`materialize`) rows — those are all-or-nothing in
  the strip, and go through `applyProposalItems` like the strip's Apply (the
  flash of what was created, the set retired) — a bare `applyProposals` left
  the strip offering the applied row until the host's next set. Labels are
  de-duplicated across surfaces (trailing "(…)" hints stripped, case-folded)
  and the recency key is the NORMALISED label; the R1 "+" tools are NOT
  rows — the panel's add buttons already carry the preselected agent
  ("Scoreboard from cmd"), and the tools' titles would have doubled them.
  Recency (`paletteRecent`) rides in the webview state next to
  `openSections` — `persistState` must keep writing it, and
  `persistSections` (inspector-view) spreads the existing state so it does
  not drop it. The harness HAS an `#inspector`: a section head captures ITS
  render context (`mine`), or a click after a detached render would re-render
  into the detached root. `render()` closes the palette (its rows close over
  the old scene); the active row is scrolled into view (the list holds up to
  40 rows, the box shows ~10).
- **Diff preview (docs/08 R19)**: `confirmGesture` (`src/previewdiff.ts`) is
  the ONE confirmation flow of a previewable gesture — a destructive gesture
  goes through `Actions.confirmMutation` (the mutation on `cfg.readText()`,
  then the modal with "Preview changes"), a multi-file gesture builds its
  `FileChange[]` from its plan. The preview texts are the gesture's own, but
  the APPLY still runs through the usual path (`cfg.apply(mutate)` re-runs the
  mutation on the then-current text) after a guard that the documents still
  hold the previewed texts — `confirmMutation`, `createSubenv` and
  `wireConnections` all refuse a stale apply (the user can edit the YAML
  while the question waits). The question after the preview is a QuickPick
  with `ignoreFocusOut` (`askOverPreview`): a modal blocks the diff tabs, and
  a notification toast is NOT sticky — a warning with buttons auto-hides
  after 12 s with its promise pending (read in the VS Code bundle at the
  review), leaving the gesture armed in the bell; closing every preview tab
  by hand cancels (`tabGroups.onDidChangeTabs`). BOTH diff sides are virtual
  snapshots whose paths end in `.preview.yaml` and carry an index: the custom
  editor's `*.quickuvm.yaml` selector matches the BASENAME on any scheme, and
  on VS Code before the diff-priority normalisation (seen on 1.111) a
  matching diff side opened two TB webviews instead of a text diff, with a
  closer that found no `TabInputTextDiff` to close; two children with the
  same basename collided on one uri. The tabs are opened in REVERSE order
  (the last opened tab is the visible one, so the first file ends on top),
  with `preview: false` (a preview tab replaces the previous one — two files
  would show one tab), and closed through `tabGroups.close` on the
  `TabInputTextDiff` whose `modified` is ours; a tab that fails to open
  closes the ones already open. The rule of the row is
  encoded in `kind`: `destructive` asks in every mode, `multi-file` asks only
  when MORE than one file changes (a top-only wiring or composition stays
  immediate) and never on `previewEdits: never`. A no-op mutation (nothing to
  change) is reported, not asked. The per-file `+a -r` summary is counted
  LINE-wise, the way the diff editor counts the hunk (`summarize` in
  `src/preview.ts`): the character-level minimal edit of R4 over-counted a
  deletion at the end of a file without a final newline and counted an
  in-line insertion as +1 -0 (review finding; locked in `test:preview`).
- **Collapse / hide pins / hover preview (docs/08 R18)**: all three are VIEW
  state, never YAML. `collapsed` on a sidecar node has TWO meanings by key
  family: on an RTL view a generated fold's `collapsed: false` = expanded
  (absent = folded); on a TB level key `collapsed: true` = the block drawn as
  its header (absent = expanded) — `setFold` and `setCollapsed` are separate
  mutations, do not route one through the other (`setFold` DELETES on
  `true`). `hidePins` is a VIEW-level key: `prune` must not drop a view that
  holds only it, `serializeSidecar` must copy it (it whitelists `nodes`
  and `nets` — the first cut lost the override at the first save), and
  `invalidate` has TWO deletion branches of its own — the empty-view one and
  the `keys === null` one, which fires for every LEAF instance (its symbol is
  a view with no schematic keys) — both must spare a hidePins-only view (the
  DUT's hidden pins came back on every recompile; `test:sidecar`). A toggle
  (collapse, hidden pins) on an UN-SEEDED view first pins it
  (`pinViewIfUnseeded`, the D21 total snapshot): without seeds the next render
  is a full ELK pass and every box jumps — the row's risk, reproduced at the
  review. A waived port an agent still claims (the `ignored-and-mapped`
  ERROR) or any port with a status entry is never hidden: the diagram never
  hides a problem. `canCollapse` (tbscene.ts) is the ONE predicate behind the
  `C` key, the menu, the inspector and `toggleCollapse` itself (a header-only
  box got `collapsed: true` persisted with no way to expand it). The sidebar
  Properties view reaches the panel through `relay/collapse`, like
  `relay/flip`. The async preview keeps a `subHoverId` and a `subPreviewGen`:
  the layout is applied only while the pointer is still on that box and the
  config unchanged (an orphan preview after leaving, the wrong child on top
  after moving to another sub, a stale child cached after a save); the dwell
  is not re-armed by crossings inside the box; `exportSvg` strips
  `.tb-preview`; a rename carries `collapsed` with the seat. `boxSize`
  takes `collapsed` and `drawBox` reads `TbPlaced.collapsed`: both the size
  and the drawing skip the compartments AND the widgets, or the pills overflow
  a header-only box. The key is `C` (TB only), not the row's `H` — `H` is the
  flip since phase 3; the pins' key is `Ctrl+H` in the Ctrl block (RTL only).
  The hidden pins are REMOVED from the scene before layout (`pruneNcPins`,
  pure) and from `currentPins` in the symbol — not hidden by CSS — so the
  boxes shrink, the router sees no phantom obstacles, and the selection /
  wire origins cannot reach them. The hover preview draws with `drawTb` into
  the WORLD group (it pans/zooms with the diagram) and strips `data-id` from
  everything it drew plus `pointer-events: none` on the group: the global
  `[data-id]` queries (badges, flash, status) and the `.tbnode` dwell handler
  would otherwise find the child's boxes. It closes on `render()` (the
  viewport is rebuilt), on a press and on leaving the box; the cache is per
  child name and cleared on every `config/full`. The children's configs ride
  on `config/full` (the panel only — the per-file editor has no ConfigService).
- **The property tree (docs/09, D36, Dec 2026)**: every editor of
  `src/webview/inspector-view.ts` draws rows through `node` (a list, an entry) and
  `tbPropRow`; ONE way to add ("+" on the list's row, the host asks) and ONE to
  delete ("×" on the entry's row) — a new editor gets no full-width button and no
  field that adds. Rules: `put(…)`, never `ctx.root.append`: the rows go into the
  entry being drawn. The single properties go through `fields(scope, rows, groups,
  row)`, which draws each row ASIDE first to learn its label: a `row` callback must
  have no effect besides `put`. A row just asked for with "+ add property…" is marked
  (`.asked`) until it has a value: unmarked, among the others in its fixed place, the
  user could not tell what the choice had added (Dec 2026). The value column is aligned by `--d`, the depth. An
  entry's `id` is its open state, its focus key (`data-path`, `controlKeys`) and
  what "just added" is judged by: unique in the panel, never a position; rows
  without a name of their own (steps, enumeration values) have `#<index>` as
  `data-key`. A disabled "+" or "×" needs its reason in the text too (`why` is
  only the tooltip). `aria-label` of a "+" / "×" is what the palette (R17) lists. A value
  the host may refuse shows the YAML's again at once, as everywhere. Deleting a
  port CASCADES NOTHING: `portUsers` (`src/quickuvm.ts`) is behind the disabled
  "×" and `removeAgentPort`'s refusal; a new key that names a port is found there
  if it is a value of the agent, and must be added if it is elsewhere. Only a browser shows
  the focus rules: drive the real `dist/properties.js` with real keys.
- **The provenance of a property (docs/08 R16; its headings "Declared / Common /
  More options" went with D36)**: the third rule of
  `src/inspector.ts`, PROVENANCE (`fieldGroups`, `test:inspector`), sits
  NEXT to relevance/rarity, not instead: `agentRows`/`scoreboardRows`/
  `portRows` still decide what is relevant; `fieldGroups` then lifts the
  DECLARED keys out (always shown — a declared key relevance would hide is a
  problem to see, not to hide; it comes last), keeps the undeclared relevant
  ones as `common` (the default dimmed as the placeholder) and the rare ones
  as `all` (what "+ add property…" offers).
  The defaults are the schema reference's (§1.5, §1.5.1, §1.6) in
  `AGENT_SPEC` / `SCOREBOARD_SPEC` / `PORT_SPEC` — a new editable key must be
  added to the spec's `rows`, or a declared value of it lands among the
  read-only "other" rows (which know the schema defaults of the row-less keys
  — `assertions: false`, `idle: {}`, the lists — or they read as modified).
  The reset is the editors' "empty ⇒ default" path; three exceptions, each a
  trap: `active` resets through `"true"` (`setAgentActive(true)` deletes the
  key — its idempotence is on the KEY's presence, not on the effective value:
  a hand-written `active: true` made the reset a silent no-op, review
  finding; `""` would write `false`), a port `width` through `"1"`
  (`setAgentPortWidth(1)` deletes, and it must look in `inouts` too — it
  iterated inputs/outputs only and THREW on an inout; `""` is a silent no-op
  in `editAgentPort`), and a port boolean's `""` must map to `undefined` in
  `editAgentPort` (it mapped to `false` — a reset of `randomize` wrote
  `randomize: false`). A key ANOTHER key requires — `request_valid` under
  `mode: responder`, `reorder_by` under `respond: pipelined`, `match_key`
  under `match: out_of_order`, `window.length` next to a boundary — is
  `requiredWhen` in the spec: declared, not bold, no ⟲, because deleting it
  alone leaves a config the generator refuses and `checkConfig` has no
  finding for it (the enabling key resets instead, its cascade drops the
  dependents — the ⟲ tooltip names them through `resetNotes`: a select shows
  its choice, a glyph does not). `pullup` is `required` in `PORT_SPEC` only
  to deny the reset (mandatory once open drain is on). A focused ⟲ is a
  BUTTON: the window `keydown` guard skips it like the inputs, or Tab + Delete
  deleted the component. In the view the
  row wrapper `prow` captures `cur` into a const BEFORE building the reset
  closure — a closure over the mutable `cur` would reset the LAST rendered
  row; and the `tbPropRow(` → `prow(` rename must not touch the wrapper's own
  `return tbPropRow(...)` (a self-recursion the typecheck caught). A number
  input of an undeclared key is EMPTY with the default as placeholder, not
  pre-filled with the default (pre-filled reads as declared).
- **Generated-code traceability (docs/08 R20)**: probed on quick-uvm 1.1.0 —
  the generated files carry NO element anchor (header only), so do not look
  for one: element ↔ owned file comes from the manifest (`ownerOfFile`, exact,
  inferred elements included), element ↔ lines of an aggregate file from
  `tracePattern` (the name + the stems of the owned files, word-bounded, with
  the `_<suffix>` handles the generator derives; `cov:<a>` is `<a>_cov` only,
  `agent:<a>:u.<part>` is `<a>_<part>` + the `drv/mon/sqr` abbreviation, an
  ordinal `sb:x#2` traces `x`, an id with an unknown shape is `null` —
  `agent:cmd:nope` once fell on the agent branch, caught by the suite). The
  `_<suffix>` MUST be guarded: an identifier that continues a word into
  another element's name or stem, or into a whole-config stem, is that other
  element's — a negative lookahead built from the OTHER owners' names and
  stems (`cmd(?!_rsp(?:_|\b))`, `yapp(?!_buffer_env(?:_|\b)|…)`); without it
  `cmd` lit `cmd_rsp_*` and an agent `yapp` on DUT `yapp_buffer` lit most of
  the env with its lens on the env class (review finding, both locked in
  `test:trace`). Port-name collisions (an agent `in` lights `.in_data(...)`)
  remain: approximate, as the row says. Comment-only lines never match (the
  header names the file; `// This File: x_virtual_sequencer.svh` would light
  for `vsqr`). The lit lines are drawn ONLY in aggregate files — in an owned
  file every line is the element — and only in the VISIBLE editors of the
  ACTIVE bench (under `GenStateService.outDir`, listed by the manifest); they
  REVEAL only on a selection (`apply(reveal)`): the visible-editors event and
  a manifest/resolve refresh re-light without scrolling, or a tab opening
  yanked the file being read. The per-file editor drives the trace only when
  its document is the active config, and re-posts `ui/config` on the
  settings change (it is the DEFAULT editor; posted only at ready, its toggle
  row's second click switched the mode back off). The follow mode
  (`quickuvm.codeFollowsSelection`) opens the primary file — for `cov:<a>`
  and the agent internals, the first file of R15's `ownedFilesFor` — as a
  PREVIEW tab beside with `preserveFocus`; the next selection replaces it
  while VS Code's preview tabs are enabled; it is OFF by default (nothing
  opens a tab without the user's say-so). The coverage collector is a node of
  its own: the agent's `<a>_cov` file gets a `cov:<a>` lens, an aggregate
  file a `cov:<a>` lens where it mentions `<a>_cov*`, the report a row under
  "inferred" when resolve says so (the diagram draws it as a ghost — the
  untraceable list was missing it). A cross-block scoreboard's lens maps
  `sb:<n>` → `xsb:<n>` (root level) through `scoreboardNodeIds`; every other
  lens target is at `env` (no tree lookup: agents have no `selectId` in the
  VTree, the lookup was dead code). The report is a read-only virtual
  `quickuvm-trace:` document (an untitled one is born DIRTY and prompts to
  save; `preview: true` is moot on a dirty buffer), re-rendered on each run
  through `onDidChange`. `clear()` touches only the still-visible editors (a
  closed one logs a warning per call). The CodeLens provider is registered by
  PATTERN (`**/*.{sv,svh}`), not by language: without a SystemVerilog
  extension `.sv/.svh` have no language id; the provider itself checks the
  output dir and the manifest. The lenses refresh on `genState.onDidChange`
  (a badge-STATE change, not every manifest reload — VS Code re-requests on
  edits anyway) AND `resolve.onDidChange` (the inferred flag comes from
  resolve). `trace` is constructed BEFORE the `genState.onDidChange` closure
  that references it (a TDZ otherwise).

- **Level of detail on zoom (docs/08 R6)**: the level is ONE attribute,
  `data-lod` on the root `<svg>`, and every rule sits behind
  `#canvas[data-lod="low"]` — the id is load-bearing: `exportSvg` clones the
  canvas WITHOUT its id, so no rule reaches the clone, and it takes
  `viewport.getBBox()` with the attribute lifted (the bounds ignore
  `display: none` text, so an export at the overview level would be cropped to
  the boxes). The enlarged title is a CSS transform read from a `--lod-title`
  variable on the title, applied only under the low level — a `transform`
  attribute would enlarge it at full detail too. The fit (`applyLodTitles`) is
  measured once per DOM and per switch (`lodTitlesDirty`, set by `resetCanvas`
  and by a level change), never per frame from `applyTransform`; `getBBox` on
  the title excludes its own transform, so re-measuring a fitted title is
  stable. A hover preview's boxes have no `data-id` and are skipped. The
  symbol view is exempt (`updateLod` forces `full` there — do not key the
  level on `state.k` alone). The hysteresis lives in `lodFor`; a threshold of
  0 / NaN means off and must also LEAVE the overview (a setting change while
  zoomed out — locked in `test:navfind`). What is hidden is text nobody can
  read; badges, junctions, flags and a SELECTED pin's label stay — the diagram
  never hides a problem, and the selection says which pin was asked about.
  From the adversarial review: the enlarged `.tb-name` takes NO pointer events
  at the overview level (it takes them for R14's double-click rename, and
  scaled 3x it covered a third of its box — a double-click on the box renamed
  instead of drilling, with an I-beam cursor); the hysteresis is PER VIEW
  (`lodKey`: a view entered fresh passes `"full"`, or a zoom inside the band
  drew either level depending on the view visited before); everything
  MEASURED from the DOM depends on the level — `applyStatusBadges` /
  `applyGenBadges` place from a group's `getBBox()` (the hidden port labels
  are outside the box) and `centerChipSigns` measures glyphs that are
  `display: none` at the overview — so `updateLod` redoes all three on a
  change; the setting is capped at 2 (left only above threshold x 1.15, the
  zoom stops at 5: a threshold near the cap could never be left).
- **Marquee modifiers and arrangement (docs/08 R7)**: the lasso's operation is
  frozen at the press together with `base` (`marqueeOp`): plain replaces,
  Shift adds, Ctrl TOGGLES, Ctrl+Shift subtracts — Ctrl stays what Ctrl+click
  is; do not make it "subtract" (the row's wording). And NOT Alt: a webview
  forwards its key events to the workbench, whose `ModifierKeyEmitter` clears
  "Alt alone" only on a mousedown in ITS document — Alt down, a drag inside
  the iframe, Alt up reads as a lone Alt and focuses the menu bar on
  Windows/Linux (`window.customMenuBarAltFocus`), blurring the webview. Read
  in the VS Code bundle at the review, never run; Alt+arrows (R5) is safe, the
  arrow keydown resets the emitter. No new mouse-only gesture on Alt. `lassoMode: direction` reads the
  drag's `dx` per frame, so the rectangle's class (`crossing`) and the rule
  flip together when the pointer crosses the press point. `alignItems` snaps
  ONLY the axis it works on — the first cut snapped both and moved an
  off-grid item on the axis the user did not ask about (caught by the suite).
  A centre line is pinned to the LARGEST item on the grid (`centreLine`), not
  taken raw from the bounding box: every item is snapped on its own, so the
  raw line moved once the result was measured again and a second "align
  centres" shifted a third of random layouts (review; the 400-round sweep in
  `test:arrange` locks idempotence for all six operations).
  `distributeItems` takes the LAST item by its far edge, not by position (a
  wide box that starts early), a box spanning all the others is a no-op, and
  items that do not fit in the span (a negative gap) are left alone — an
  "equal overlap" pushed a middle item past the last one's far edge.
  `pinCenterY` must agree with the routers' anchors (the TB view calls
  `anchor()` itself; in RTL an end without a port is a wire only on a boundary
  flag), or "straighten" is offered for a link that is not drawn.
  `straightenItems` refuses a move that would land on another box, with one
  grid step of air, checking against everything where it stands at that moment
  (the items already moved AND `others`, every rect of the view): found in the
  harness, where two agents in one column feeding one scoreboard were stacked
  on top of each other — their target pins are one pin pitch apart, the boxes
  far taller, so both wires cannot be straight. `applyArrange` is
  `nudgeSelection`'s path: `capturePositions` (total) merged with the changes
  → one undo entry + ONE total `layout/snapshot` (D21); an empty change set
  posts nothing, pushes no undo entry, and says so in a toast (a gesture that
  does nothing silently reads as a broken button). The context menu's icon row
  and the palette's "Arrange" group are both `arrangeActions` — one list.
- **Invalid configuration and empty states (docs/08 R8)**: `parseQuvm` never
  throws and returns whatever could be read, so a file that does not parse
  used to look like an empty or partial bench under "use Set as DUT first".
  The reason travels separately, on `config/full.parseError` (`docParseError`
  on the document ConfigService already parsed, `quvmParseError` on a text) —
  the FIRST parser error only, its "at line N, column M" tail cut (the line is
  a field), plus "the top level must be a mapping" for a list or a scalar. An
  EMPTY file is not an error. It also reports a SHAPE no reader can walk
  (`shapeError`, the sections of `MAPPING_LISTS`): valid YAML is not enough —
  a bare `-` typed as the start of a new entry parses to `null`, `agents: foo`
  to a string — and `buildTbScene`, the inspector and `multiGroups` all
  dereference the entries. A throw in `renderTb` used to leave the PREVIOUS
  diagram on screen with no banner (review, reproduced in the harness), so
  the scene builder is called in a try/catch that clears the canvas, the two
  inspector renders are guarded, and `parseQuvm` walks `connections` only when
  it is a list (`connections: 5` threw into its own catch and answered `{}` —
  a file with a DUT and agents read as empty). `analysis.coverage` is a list
  of NAMES: never add it to `MAPPING_LISTS`. The banner belongs to a view family
  (`bannerIsTb`): the RTL render hides a TB banner on the way in, and
  `model/stale` stays the design views' own. `showEmpty` replaces `#empty`'s
  children (the host's localized text is only the pre-render placeholder);
  `exportSvg` still gates on `!empty.hidden`, so every path that shows the
  empty state must be undone by `empty.hidden = true` on the next good render.
  `#empty` is `position: absolute; inset: … 0` — it needs `box-sizing:
  border-box` once it has padding, or the page scrolls horizontally (seen in
  the harness). "Open as text" must REPLACE the tab: `vscode.openWith(uri,
  "default")` only adds a text tab beside the diagram tab (a text input never
  matches a custom editor input; read in the VS Code sources at the review),
  so `reopenConfigAs` opens the wanted editor in the group showing the other
  kind and closes that tab through `tabGroups.close` — both ways, or the two
  tabs toggle. From the panel the text opens beside FOCUSED on the error's
  line (`openConfigBeside` keeps the focus on the diagram and, with the file
  already beside, did nothing one could see). The `editor/title` buttons are
  gated on `activeCustomEditorId`. The no-model empty state waits
  `EMPTY_GRACE_MS` after the webview starts (every open passes through "no
  model yet") and re-renders on `config/full`, which arrives after the
  `overlay/config` that first renders it.
- **Multi-selection editing (docs/08 R9)**: `MULTI_FIELDS` (`src/inspector.ts`)
  is the contract on BOTH sides — `multiGroups` offers only those fields and
  the host's `editAgents` / `editScoreboards` refuse any other, and re-filter
  the names against the live config (no VIP reference, no scoreboard name that
  is not unique). Do not add `mode` or `match`: `mode: responder` needs a
  per-agent `request_valid`, `match: out_of_order` a per-scoreboard
  `match_key`, and `checkConfig` has no finding for either gap. The compared
  value is the EFFECTIVE one (declared ?? schema default), or an undeclared
  `active` next to a hand-written `active: true` reads as "mixed". The edit is
  the single edit's mutation folded over the names inside ONE `cfg.apply` (one
  WorkspaceEdit, one undo step) — `agentFieldOp` / `scoreboardFieldOp` are the
  one field rule for both paths; the fold must return the SAME text when every
  component already has the value (the no-op invariant, `test:yamlops`). With
  two or more selected the panel's `selNode` is undefined: the single editor,
  the boundary section and the bench sections (`isBenchScope("multi")`) are
  all off. A number input reads `""` for text the browser cannot parse — check
  `validity.badInput` before treating `""` as a reset (the single scoreboard
  editor's latency field deleted the key on a typo; fixed with the multi one).
  The Role / Seq-item-style option lists are shared constants
  (`ROLE_OPTIONS`, `SEQ_STYLE_OPTIONS`). The sidebar mirrors the PANEL's
  selection, so a per-file editor reaches the multi edit only through the
  palette rows.

- **Secondary notation (docs/08 R21, decision D26)**: frames, sticky notes
  and node colours are annotations of the VIEW — in the sidecar under the
  layout key (`tb:<config>|<focus>` per TB level), never in the YAML, never
  read back as meaning. A FRAME stores its MEMBERS, not a rectangle: the box is
  derived at draw time (`frameRects`), which is why it survives "Re-arrange
  all", a collapse and a rename — do not add stored geometry or resize handles.
  The sidecar side repeats the R18 traps, all locked in `test:sidecar`:
  `serializeSidecar` WHITELISTS (frames and notes must be copied), `viewEmpty`
  is the ONE predicate behind `prune` and `invalidate` (a view holding only a
  note is not empty), a colour lives on the node entry and `prune` must count
  it, a leaf instance's view keeps its notes as it keeps `hidePins`.
  `view/annotations` is a WHOLE replace sent from the sender's own mirror; from
  the adversarial review: (1) the host therefore re-posts `layout/full` to every
  OTHER surface (`LayoutStore.onAnnotations` with an `origin`; the per-file
  editor never refreshed its mirror — not even on `onExternalChange` — and its
  next gesture deleted a note typed in the panel); (2) `parseSidecar` reads
  frames and notes through `cleanFrames` / `cleanNotes`, the SAME reduction
  `setAnnotations` writes through — a hand-edited frame without `members`
  threw in `invalidate`, which the host runs BEFORE posting the model, so the
  diagram never saw another recompile; (3) frame and note ids are COUNTERS:
  an orphan whose id was reused is restored under the next free id, never
  dropped like a node orphan ("the newer override wins" is wrong for a
  counter), notes are restored before frames (a frame around notes only waited
  forever for a node key), and an orphan is replaced, not duplicated; (4) a
  double claim is resolved by frame NUMBER on both sides (`byNumber`,
  `idNumber` — a lexicographic sort puts `frame:10` before `frame:2`), and the
  limits (`ANNOT_TITLE_MAX`, `ANNOT_NOTE_MAX`) are shared constants. In the
  webview: the frame key is `Shift+G`, NOT `Ctrl+G` — a webview forwards every
  keydown to the workbench whatever it does with it, and `Ctrl+G` is "Go to
  Line" there with no `when` (read in the VS Code bundle, not run; the Alt
  pitfall's sibling — check a new Ctrl chord against the workbench's global
  bindings). A frame's tab and a note are REDRAWN during their own drag, the
  browser dispatches no click for a press whose element is gone, and
  `suppressClick` then swallowed the user's next click — the drag end clears
  it on a zero timeout. An open note / title editor commits at the TOP of the
  canvas `pointerdown` (its blur comes after the handler, and the commit
  redraws the notes — a drag built first held detached elements). The editor
  is anchored in WORLD coordinates (`placeAnnotEditor` from `applyTransform`)
  and survives a render of the same view; the first cut closed and committed
  it on every render, and the keys typed next became diagram shortcuts
  (Backspace deleted the half-written note). It remembers its view
  (`commitAnnotsFor`): text typed on a view the user left lands on THAT view.
  The history is shared with the moves (`LayoutSnap`), but an annotation-only
  step has `pos: null` — undoing a colour restored all positions and so PINNED
  an un-arranged view; a rename DROPS the view's history (its entries hold the
  old ids, and an undo is a whole replace). `dropIntoFrames` joins on ENTERING
  a box (`from` outside, `rect` inside): a block taken out with "Remove from
  frame" still lies between the members and rejoined on its next nudge.
  `annotatable()` needs a drawn layout and a hidden empty state, or `N` on the
  empty state wrote a note nobody saw. The tab is drawn ABOVE the blocks
  (`annot-tabs`), the box behind them (`annot-frames`, `.frame-back`) — both
  carry the frame's `data-id`; the frame box takes no pointer events (a lasso
  starts inside a frame). A tint is a fill wash, never on a ghost (`fill:
  none` is its meaning).

- **Matrix editor (docs/08 R22)**: the table owns NO write path — a cell of
  `analysisMatrix` / `connectionsMatrix` (`src/webview/matrix.ts`, pure)
  carries the host action the canvas gesture for the same relationship sends
  (`editScoreboard`, `addCoverage`, `deleteComponent`, `addConnection`,
  `removeConnection`). Do not add a mutation behind a cell. A scoreboard's
  `source` is a RADIO: the ON cell is disabled (A2: a scoreboard needs a
  source), another row's cell moves it; a `monitor` cell toggles, and clearing
  it cascades (`match`, `match_key`) exactly as the single editor's "— none —".
  On an implicit-mode bench (`analysis` absent OR present with no value) every
  cell is disabled: `addCoverage` there would write `analysis:` and drop the
  inferred scoreboard — the trap `keepAnalysis` and R12's materialise exist
  for. A width from a parameter / packed dims / a struct is UNKNOWN
  (`subPortWidth` → null), never a reason to refuse. The overlay is rebuilt on
  every `config/full` (the host does not answer a click any other way), keeps
  the focus on the toggled cell — or on its close button when the toggle
  disabled that cell, so the next key cannot fall through to the diagram — and
  stops key propagation itself (the window `keydown` guard knows inputs and
  the inspector's buttons, not this dialog). The palette rows run on
  `pointerdown`: a scripted `click` in the harness does nothing. From the
  adversarial review: (1) the children's configs are read from OTHER files
  and are NOT shape-checked like the active one (`shapeError`) — `outputs: 5`
  or a bare `-` agent threw `list?.find is not a function` in `subPortWidth`
  / `knownPort`, and `matrixOf` runs in `renderTbHeader`, OUTSIDE the scene's
  try/catch: the port lists go through `childPorts` (wiring.ts) and
  `matrixOf` catches; (2) the focus is restored only where it WAS (a cell, a
  tab — a clicked tab is destroyed by its own rebuild and left the focus on
  `<body>`) and only while `document.hasFocus()`: a `.focus()` on every
  `config/full` pulled the focus out of the YAML editor the user was typing
  in; (3) the dialog's key handler hears a key only while the focus is inside
  it, so the window `keydown` Escape chain closes the matrix too (after the
  context menu, before the card and the selection); (4) a monitor set on a
  scoreboard with a `window` DROPS the window (`setScoreboardField`'s
  cascade, the single editor's too) — the cell is marked (`warn`) and its
  tooltip says so; `document.hasFocus()` is false for scripted events in the
  harness — test the focus with a real click.

- **Per-view filter rules (docs/08 R23)**: `effect x kind x name pattern`
  per view, in the sidecar (`filters: {rules, off?}`), applied as CLASSES on
  the drawn elements (`f-hide`, `f-dim`, a `tint-*`) — never a re-layout, never
  the YAML. The rule ORDER is meaning (the first match decides visibility; the
  first colour rule decides the tint): `serializeSidecar` copies the list
  as it is and must never sort it, and "+ Add rule" / the context-menu rules go
  FIRST. Hidden wires are hidden dependencies, so three things are load-bearing:
  a wire is hidden only WITH an end (`edgeEffect`; the edge elements carry
  `data-src` / `data-dst` for this, and a drag REDRAWS them — `applyFilterEdges`
  from `dragReroute`); the header chip exists while the view has rules, even
  lifted, even with no match (`filterSummary` returns "" only without rules);
  and an element with a finding is DIMMED, never hidden — `applyFiltersHere`
  runs after `applyStatusBadges` (which fills `statusByElement`) in both render
  tails and again on `status/decorations`. A hidden element leaves the
  selection (Delete would still reach it) and the marquee's candidates. The
  rule colours go through `applyTints(…, ruled)`: every redraw of the
  annotations re-tints from the annotations ALONE, so `commitAnnots` and the
  annotation undo call `applyFiltersHere` after it. The editor applies a
  pattern while it is typed WITHOUT rebuilding its rows (`storeFilters(next,
  typing = true)` + `updateFilterCounts`) — a rebuild takes the caret. `sanitizeFilters`
  is the one reduction on both sides (`setFilters`, `parseSidecar`, the
  webview's `viewFilters`); a rule with neither kind nor pattern is legal
  ("dim everything") but the UI never creates one by default. `view/filters`
  is a whole replace like `view/annotations` and is announced the same way
  (`LayoutStore.filtersSet` fires `onAnnotations`). No depth slider: D24's
  drill levels are the depth control. From the adversarial review: (1) the
  editor's rows hold INDICES into one view's list, so the box remembers what
  it was built from (`filterBoxKey` / `filterBoxSig`) — `syncFilterBox`, at
  the end of every `applyFiltersHere`, rebuilds it when the view or the rules
  moved (a drill with the editor open wrote the old rows' edits into the NEW
  level), and every handler checks the key first (the next render is
  asynchronous); (2) in a design view the findings are keyed by PIN
  (`<node>.<port>`), never by the block — "a finding is never hidden" tested
  the block's own id and protected nothing there; a block is protected by a
  finding on any key that starts with `<id>.`; (3) `display` is not in
  `EXPORT_PROPS`: the export clone must DROP `.f-hide`, or the file draws
  what the view hides, outside the bounds; (4) `invalidate`'s frame-orphan
  pass judged "the view `viewOf` created for nothing" with a hand-written key
  list that did not know `filters` — `viewEmpty` is the ONE predicate, use it
  for every new key family (`test:sidecar`); (5) the selection has ONE choke
  point, `applySelectionClasses`, which drops what `hiddenByFilter` says (read
  from the DOM: the element or an ancestor has `f-hide`, so a hidden block's
  pins go too) — `select/reveal` and Ctrl+F selected invisible blocks, and
  Delete reached them; the reveal says why nothing lit up; (6) JavaScript's
  matcher backtracks: `(a+)+$` on a 40-character name never returns, on every
  render, from a file that is persisted and shared — `unsafePattern` refuses
  a REPEATED group that itself repeats or alternates before the pattern is
  ever run (conservative: `(foo|bar)+` too), and `storeFilters` applies the
  rules BEFORE it posts them; (7) a pattern over `NAME_MAX` drops the RULE —
  truncating made another pattern, dropping the pattern alone made "hide
  every agent"; the input has `maxLength`; (8) typing posts through a 350 ms
  debounce (`filterPostKey`; each `view/filters` is a save plus a
  `layout/full` to every other surface), flushed on `change`, on close and
  on `pagehide`, and a `layout/full` that arrives meanwhile must NOT take the
  typed rules out of the mirror; (9) the focus after a rebuild goes back where
  it was (`data-f`, `filterFocusHint` follows a moved rule) and only while
  `document.hasFocus()`; Escape from the canvas closes the editor (the window
  chain, before the matrix); (10) a colour rule does not match what takes no
  tint (`FilterItem.noColor`: flags, ghosts) — the count said "coloured" for
  elements nobody saw coloured; `.tbnode.ghost { opacity }` has two classes
  and beat `.f-dim`; the hover preview's wires lose `data-src` / `data-dst`
  with their `data-id` (the child's ids repeat this level's); the ELK-throw
  path of `renderTb` calls `applyFiltersHere` (the header was rebuilt, the
  old drawing with its hidden elements is still on screen).

- **"New testbench" templates and the Signals view (docs/08 R24)**: a
  template is a FOLD of the existing mutations over `newConfigText`
  (`src/templates.ts`, pure) — `setDut`, `createAgent`, `addClockDomain`,
  `addResetDomain`, `createSubenvs`, `planWireEdits`. Never write template YAML
  by hand: the row's risk ("keys the user did not ask for") is answered by
  there being no second way to produce the text, and `test:templates` locks
  the top-level key set of each plan. Probed on quick-uvm 1.1.0 before the
  design: `interface` and `sequence_item` are REQUIRED on an agent
  (`createAgent` writes them); two clock domains + two reset domains (each
  entry with its `clock:`) + agents with `clock:` / `reset:` generate clean,
  and tb_top wires BOTH resets to the DUT; the clock domain names must be the
  DUT's clock PORT names (tb_top connects `.name(name)`); an agent with no
  `clock:` under a list lands on the FIRST entry of the list, whatever
  `dut.clock` says; an agent with no `reset:` gets the reset RELEASED ON ITS
  CLOCK (the entry whose `clock:` is that clock) and only without one the
  first entry — two DIFFERENT rules, which the Signals view's "Unconnected"
  folders state per agent (`→ <domain>`) and `test:e2e` (scenario 16) locks
  one key at a time (the first cut cleared both keys together, could not tell
  the rules apart, and the reset folder stated the wrong domain — review).
  Under a single clock / reset (a mapping) an agent's own key is REFUSED
  unless it is the single clock's own name (`clock.name`, default `clk` — NOT
  the DUT's clock port): the tree flags it. **On quick-uvm 1.1.0 a clock LIST
  with the plain reset MAPPING generated NO reset** — its multi-domain path
  read only a reset list (or `external: true`): no reset net, no generator,
  the DUT's port unconnected, exit 0. That is why the per-clock template
  declares the reset as a list, one entry included (`resetAsList`;
  `addResetDomain` can only make two) — kept, for the clock its release
  follows (`src/templates.ts`). The hazard is gone on every supported quick-uvm: an
  unset `external` with no agent declaring the port is the top-driven reset
  under a clock list too (re-probed Dec 2026, identical output; scenario 16
  asserts the reset is wired), so the Signals row no longer says "NOT
  GENERATED" and `reset-undriven` no longer reports it (the reset pitfall
  above). `setDut` still writes `external: true` and
  `collapseResets` restores it. `resetAsList` DROPS `external: true` like
  `addResetDomain` (a list is always top-driven) and refuses an AGENT-driven
  reset — its first cut refused the external one, the inverted reading of
  the reset pitfall above, and would have thrown on every per-clock template
  once `setDut` writes the flag. The Signals row of a single reset says
  "driven by the testbench top" when `resetDriver` answers `top` — `external`
  truthy, or unset with no agent declaring the port, no `reset_port` agent,
  not a subsystem top (it said "external (not driven by the bench)" once).
  `dutGuess` is the ONE DUT heuristic ("Set as DUT", the subenv skeletons, the
  templates); a reset is a 1-bit input that matches the reset regex — a name
  that says both (`clk_rst_n`, Qsys' `clk_reset_reset_n`) is a RESET, as the
  old inline heuristic had it — and a clock is one that matches the clock
  regex, is not a reset and is not a clock's CONTROL (`CLOCK_QUALIFIER_RE`:
  `clk_en_i` made a single-clock module "multi-clock" with a clock generator
  on its enable; a divided or gated clock is still a clock). Polarity is
  `resetIsActiveLow`, not `ACTIVE_LOW_RE` alone (`aresetn` / `rstn` were
  written active HIGH, unattended). The per-clock template assigns pins by the clock's name TAG
  (`domainTag`: `src_clk_i` → `src`, a fused `wclk` → `w` as a bare prefix);
  what no tag claims goes to an untagged clock's domain if there is one, else
  it is NAMED in the notes; a pin two tags claim is NOT the default domain's
  and is named too; a reset no domain binds is named — a template never
  guesses silently, and every plan carries `notes` shown before a file exists
  (`confirmGesture` kind `create`: asked in every `previewEdits` mode, even
  for one file; under `always` the plan is read in a modal FIRST, whose only
  way on is the preview — the question over the diff tabs is a QuickPick
  title and flattened the notes into one line). From the same review: an
  interface port that gets no agent (no modport, an unresolved instance) and
  every skipped modport signal are noted, as the interactive flow reports
  them; `templateOffers` turns ANY error into an unavailable offer with the
  reason (a null `agents:` entry in an existing block config threw out of
  `planWireEdits` and took all three offers down, silently — the host calls
  the command with `void`); the composition leaves out an instance of the
  view's own module (a recursive module composed its config into itself and
  listed the file twice) and a block with no port an agent could carry
  (quick-uvm refuses a block config without an agent). The
  composition's block configs get ONE boundary agent `<module>_a` (the module
  name is in it: composed blocks share a namespace) — the R12 prefix groups
  would leave unprefixed pins without an agent, and a connection wires agent
  ports; no `params:` are passed (a block agent would have to declare
  `parameters:`), the elaborated widths are used and the note says so. An
  existing block config is never recreated: it is in the plan only if the
  wiring edited it (an agent set passive) — and the host SAVES such a file
  with the creation (quick-uvm reads the disk; a dirty child next to a top on
  disk does not generate). The host never overwrites
  `<module>.quickuvm.yaml` — anywhere in the workspace, not only in the
  active configuration's folder — and creates files WITHOUT `ignoreIfExists`
  (a file that appeared meanwhile fails the edit). "Made the active
  configuration" is said only when it is: `quickuvm.configFile` pins another
  one, and discovery goes back to it. `SignalsProvider` is created before
  `actions` in `activate` — its `assign` callback binds late. A drop's value
  crosses a serialisation boundary (a JSON string when it leaves the extension
  host's memory): `handleDrop` accepts both. The files written with the Write
  tool are LF; git normalises them (autocrlf).

- **Hand-routed wires (docs/04 level 3, decision D27)**: a wire dragged by
  hand is a SKELETON stored per edge — `views.<key>.edges.<edgeId>.route:
  "source+16 source-40 target-16"`, one token per interior segment, the offset
  of its line from the pin at that end of the edge; never an absolute
  coordinate, nothing derived. The rules are pure (`src/webview/wireroute.ts`,
  `test:wireroute`); the two drawers (`routeEdges`, `drawTbEdges`) place the
  valid skeletons first and report what they drew (`WireDrawn`), and `main.ts`
  only forwards gestures. Do not add a second place that decides geometry. The
  sidecar side repeats the R18 / R21 traps (`test:sidecar`, the `D27:` tests):
  `serializeSidecar` WHITELISTS (`edges` must be copied), `viewEmpty` and
  `prune` know the key, `parseSidecar` reads through `cleanEdges` — the same
  reduction `setEdgeRoutes` writes through. `edge/override` is a PATCH by edge
  id (`null` = automatic), not the view's whole set, and the undo history
  follows the same rule: a `LayoutSnap` holds the routes of the edges ITS
  gesture changed (`routePatchOf`), `null` for a block move — the first cut
  snapshot the whole set on every step, and an undo of a move in one surface
  deleted a route added in another (review). An edge id names two PINS, and a
  fold's pin is not its members' pins: `validEdgeIds` builds the scene for
  every fold combination (all of them up to five folds) with every net forced
  to a wire, or a recompile orphans the routes of a view shown with one fold
  expanded, or of a net currently shown as a label. A `tb:` level is never
  invalidated: a route whose edge is gone stays inert. From the two
  adversarial reviews, each locked by a test or noted where it cannot be: (1)
  the wide hit stroke (`.wire-hit`) is what makes a 1.3 px wire grabbable, and
  in the verification view the wires are drawn ABOVE the boxes — it covered
  the port hotspot its own stub ends in, and a press there became a segment
  drag instead of R10's temporary wire: `wireStartAt` / `wireTargetAt` / the
  hover cursor look through `belowWires` (harness-proved, no pure test). It is
  `non-scaling-stroke` (9 px on screen at any zoom) and `.tb-preview
  .wire-hit` takes no pointer events — an explicit `pointer-events` on a child
  beats the group's `none`, the `.tb-name` trap again; (2) a junction dot is
  drawn over its wire: `.junction { pointer-events: none }`, or a press on it
  starts a lasso; (3) a DORMANT edge is drawn from the router's line, so a
  gesture on a sibling froze that line and wrote it over the skeleton that was
  waiting — `WireGeom.asleep`, and `dragWire` leaves such an edge out of
  `routes` unless it is itself moved; (4) "a frozen automatic route must never
  be invalid": three walls broke it — the select / concat chip of the wire's
  OWN pin (with a bus label of three characters it ends 2 px from the stub
  tip, inside `WALL_CLEAR`; the chip rect carries its node's id now), a TB
  boundary flag (no obstacle of the router's, so a wire may bend right at it:
  `WireRect.flag` exempts the edges that end there), and the TB anchors being
  2 px off the grid (a bend at the pin reads as 2 px backwards:
  `REVERSE_SLACK`); (5) the level branch of a fan is one straight line with a
  trunk WITHOUT length — frozen at mid-span, the trunk appeared twice once the
  pins stopped being level: `trunkThrough` puts it on the group-mate's
  vertical that touches its row, and that zero-length segment is in `runOf`
  (not pressable, `d = Infinity`) so it moves with the trunk; (6) the corner
  test picked its two segments from the first edge only, so a junction was a
  corner or not by edge order — the nearest vertical and horizontal are taken
  over the whole group; (7) a drag of less than half a cell on an axis moves
  nothing on it (an off-grid line was pulled onto the grid by a drag that went
  nowhere, and committed); (8) a result the file form cannot say (a jog on a
  41-segment skeleton, an offset over 100000) is NOT made — read back as
  nothing, it deleted the stored route at the host (`fitsFile`); (9)
  `LayoutStore.relayout` clears the routes and must ANNOUNCE it
  (`annotEmitter`): the other surfaces draw from their own mirror and the
  sidebar's Net section counts the routes; (10) a render under a wire drag
  (`resetCanvas` -> `cancelWireDrag(false, true)`) drops the drag AND swallows
  the release's click — the pointer is still captured, and the click cleared
  the selection; (11) a `connections` edge is `e:conn:<from>-><to>`, not
  positional — a route is stored by edge id, and removing one connection moved
  its route onto the next; (12) in the `contextmenu` handler the wire check
  comes FIRST: an interface / reference edge has no `data-id`, and the
  annotations branch takes anything without one for the background. Also: a
  wire gesture pins an un-arranged view first (`pinViewIfUnseeded`, D21); a
  net with a hand-placed edge is never redrawn as a comb; `route()` takes the
  hand-placed polylines as `fixed` occupancy so automatic wires keep off them;
  Shift (the cone) and Ctrl (the toggle) presses are never drags; the
  candidate is dropped on a `pointermove` with no button down (the release
  happened outside the canvas, before the capture). Known and accepted: a
  trunk shared by edges with no common pin (two drivers, two sinks) can split
  when one block moves; two hand-placed wires of different nets on one line
  are not prevented; `validEdgeIds`' mixed fold combinations have no fixture
  (the regression view has one fold).

- **Simulation results on the diagram (docs/08 R25)**: the extension READS
  what `make regress` left under `<outputDir>/out` and never runs or waits
  for a simulator — do not add a process. Probed on quick-uvm 1.1.0 +
  Xcelium 25.09 (the fixtures in `scripts/fixtures/results/` are those runs;
  keep them SANITISED — no home directory, no site tool path): the generated
  Makefile writes `runs/<test>.<seed>/{status,test.txt,seed.txt,sim.log}` and
  `cov/summary.txt`. **The verdict is the `status` file's, nothing else's**:
  the Makefile writes it AFTER the simulator exits, so a run without one is
  in flight — UNKNOWN, as the Makefile's own summary skips it; judging its
  half-written log reported a running regression as failing (the watcher
  fires on each finished run while the next one's log is growing).
  Attribution is by reporter PATH first (`elementOfPath`), then by the OWNER
  of the report's source file (the manifest) when the path names nothing
  known, then the env — never by message text, never dropped. The instance
  names are generator policy and differ by MODE; they were assumed once and
  were wrong, so they are probed and listed in `elementOfPath`'s comment:
  `<agent>_agnt[.drv|.mon|.sqr]`, a sequence as `sqr@@<seq>` (strip the `@@`
  tail), a named scoreboard by name but an UNNAMED or INFERRED one as `sbd`,
  a declared collector as `<agent>_cov_h` but implicit mode's as `cov`,
  `vsqr`, `probe_mon`, and `<handle>_agnt` / `<handle>_sb` for replicas and
  instances (sole-agent benches only: quick-uvm refuses them otherwise). The
  env's instance name (`e`) is NOT assumed, only its position. The names come
  from `benchNames(config, inferred)` — pure, DEFENSIVE (it runs on every
  edit of a half-typed file: a bare `-` under `agents:` threw inside the fold
  and results stopped updating), and it needs `inferredComponents(resolve
  .current)`: `resolve` races the manifest, so `resolve.onDidChange` re-folds.
  Traps the real logs taught: the "caught UVM_ERROR" numbers of the report
  CATCHER are 0 on a failing run — only the report server's "Report counts by
  severity" block is read, and only when COMPLETE (a block cut after its
  first line read as zero errors: PASS); a REPORT line is tested before the
  `$finish` line (a message quoting it ended the run); a log without the
  block is a FAIL of a log, never a pass; an imc column NAME contains a space
  ("CoverGroup Covered"), so the table is split on two or more spaces, and
  its rows are per INSTANCE (the DUT's figure is its subtree's sum). Reports
  are FOLDED BY KIND WHILE PARSING and every kept string is copied (`own`): a
  regex capture is a slice of the whole log, and one kept warning retained
  its 8 MB log — 200 runs were gigabytes (measured at the review). The
  message cap keeps the WORST (`keep`): first-come dropped the fatal that
  ended the run behind eight earlier warnings. A unit's reports are counted
  on its agent AND under `agent:<a>:u.<unit>`: the unit keys are read ONLY at
  that agent's level (`levelResults`), or the agent would count twice.
  Coverage is never summed upwards. `levelResults` returns `elsewhere` — what
  was reported and has NO block on the level — and the header shows it: the
  env's own fatal vanished at the Env level, and a level must never look
  clean because its problems are drawn elsewhere. The service keeps what it
  READ (`raw`) apart from the attributed snapshot and caches each parsed run
  by its files' mtimes: a configuration change only re-folds (`update()`),
  and a regression's N status events do not re-read N logs each; the watcher
  is on the `status` files and the summary — what a finished run writes LAST
  — never on the logs. OWNERSHIP: `quickuvm.outputDir` is one folder for the
  workspace; the runs' `-covscope <dut>` is compared with the active
  configuration's DUT and another bench's results are not shown (the
  commands say whose they are). `results/full` is its own message, not a
  field of `status/decorations`. AGE is computed by ONE host function
  (`ageOf`) for the message and the report: `stale` = the config is dirty or
  saved after the OLDEST verdict shown (the newest let one fresh run vouch
  for the old ones); `covStale` = the summary is older than the newest
  verdict or the config. `missed` (the server counted more than was read) and
  `unparsed` are said too. The pills are placed from the `.tb-box` rect's
  `getBBox()` (the group's box includes port labels), stop their own `click`
  (it selected the block and the selection's outline replaced the
  severity's), fit their block (the DUT's three figures ran onto the Env
  block), are redrawn wherever the generation badges are (five call sites,
  `updateLod` included) and on the unreadable-config path, are stripped from
  the SVG export, and `resultByNode` is read by `applyFiltersHere`: a block
  with a failing result is dimmed, never hidden. `openResultSource` looks the
  file up by NAME under the generated bench (`findFiles`): the simulator
  prints a path relative to ITS working directory, which must never be
  resolved against the workspace. The report is a virtual document
  (`quickuvm-results:`), like the traceability report. Found by the probe,
  fixed since (D25 — the reset pitfall above — and, in the generator,
  arcadie-cracan/QuickUVM#119): with the default `reset.external: false`
  quick-uvm 1.1.0 wires `.rst_n(<primary agent>_if_inst.rst_n)` in tb_top,
  while Architect keeps reset pins out of agents — such a bench generates
  clean and fails elaboration (`*E,CUVUNF`).
  **The configuration of each run** (`knobs:`, Jan 2027; `RunFields`): (1) a run without
  the `[KNOB]` lines is UNKNOWN, never "all at the default", on every surface: a refused
  value prints the fatal and no value, `+UVM_VERBOSITY=UVM_NONE` prints nothing, and a
  log that is not parsed may hold anything. (2) The lines are recognised by the generated
  file and the exact form of `line()` in quick-uvm's `plusargs.svh.j2`, not by the id:
  a user's message may have it. Scenario 31 of `test:e2e` reads the lines of a generated
  class with `parseSimLog`, so a change of that template fails there. (3) They are printed
  together, so only a whole REPORT after them (or the summary, or `$finish`) says that none
  is missing (`cut`): "any line" took the `End time:` a launcher adds to a killed run's log
  for that, and a line of theirs that cannot be read is a field nobody knows. The first
  print at time 0 counts, not the last: a user's later `show()` is not what the environment
  was built with.
  (4) A folded message names its FIRST run alone; beside that run's values it would
  blame them for the failures of the others, so it carries all its runs (`runs`) on a
  bench with fields. (5) Without fields nothing may change: compare the snapshot and the
  report of the old fixtures with the version before, byte for byte. (6) A message with an
  empty text between `=` and `(default` is an enumeration that holds none of its names.
  (7) A row that is cut short says so WITH the number of its configuration: two sweeps
  that differ in the fifth field read as one. A summary by configuration states the
  verdicts, and accounts for every run it is about: a menu that showed the runs with values
  and not the two at their defaults blamed the values. One grouping for the three surfaces
  (`configurationsOf`), its key the values and not who set them.

- **The tutorials' figures are CAPTURED, never drawn** (`npm run shots`,
  `scripts/capture-shots.mjs`, Nov 2026): the shipped `dist/webview.js` in
  `scripts/harness.html`, fed by a SCENE file (`?scene=<url>`: model, config,
  overlay, resolved, proposals, results, selection — what a host would send,
  in the host's order) and photographed by a headless Chrome / Edge at 2x.
  The inputs are real — a `svmodel` run of the fixture, the YAML the mutations
  write gesture by gesture (the router's too: built from the walkthrough's
  steps, NOT read from QuickUVM's hand-written example, whose constraint is at
  agent level while the step sets it on the port), `overlayOf`
  (`src/overlay.ts`, extracted from `ConfigService` so both build the same
  one), `proposalsFor`, a real `quick-uvm resolve`, and for the results figure
  the Xcelium fixtures. After a UI change, re-run it and READ the figures
  against the steps' text: the walkthrough still said "MORE" / "ADVANCED"
  three months after R16 renamed them "ALL" (the headings are gone since D36). `docs/tutorial-shots/layouts.json`
  is the user's HAND ARRANGEMENT (`--arrange`: every drag in the served
  harness is POSTed back and saved, one sidecar per bench — the views of a
  bench share it); it is keyed by the layout keys, so renaming a scene's
  config path orphans it (the keys were migrated once, by hand). The POST
  is fired for a LIST of message types in `scripts/harness.html`, after the
  blocks that apply each of them to the harness sidecar: a new sidecar
  message must be added to both, or the gesture is not saved —
  `edge/override` is in it, so a figure can carry a hand-routed wire (docs/04
  level 3). Traps: a
  headless Chrome window is never narrower than ~500 px — a 420 px capture is
  a CLIPPED 500 px layout (the panel's right edge cut); the panel captures
  need the side bar's own structure (`body.sidebar`, the panel as the page),
  not the harness's flex row; `spawnSync` of the browser blocks the script's
  own HTTP server (the browser is awaited); the first snapshot of a headless
  run needs `--virtual-time-budget` (ELK is asynchronous); the arrange server
  takes ~20 s to answer (svmodel + one `resolve` per scene come first). The
  captures are NOT VS Code windows: no activity bar, tree or QuickPick — said
  in the tutorial and in the shots' README. The overlay test that came with
  the extraction caught `agentPorts` ignoring `inouts` (an agent's inout pin
  was drawn unmapped and counted against the coverage).

- **A sidebar action has no view unless the host gives it one** (found at the
  manual validation, Nov 2026). The Properties side bar mirrors the diagram
  panel; its `action/request` reached `onWebviewAction` WITHOUT the third
  argument the panel passes (`this.currentView`), so from the day the
  configuration buttons moved there (24 Jul 2026) every action that needs the
  view — "Set as DUT", "New testbench…", "Create subenv", "Wire connections",
  "Compose into parent", "Create probe" — answered "open the symbol view of an
  instance first". Four months, unnoticed: the tree's context menu and the
  command palette pass the instance themselves, the harness IS the panel, and
  no suite reaches the host's message routing. The sidebar's handler now
  passes `DiagramPanel.current?.currentView`. Do not add a third surface
  without asking what its gestures are ABOUT. With it: "Set as DUT" and "New
  testbench…" act on the ONE instance block selected in a schematic, else on
  the view's module (`rtlActionTarget` in `src/inspector.ts`,
  `test:inspector`), and send it in `args.viewId` like the agent gestures on a
  child block — with `u_soc` clicked in `demo_top`'s schematic the tree
  highlights `u_soc` and the panel is headed by it, and acting on the VIEW
  would have made the parent the DUT. An interface instance, a fold, a pin or
  several blocks fall back to the view.

- **The first `analysis:` entry keeps what quick-uvm inferred** (docs/07
  "Interim", Nov 2026 — planned in August, found unimplemented by an audit of
  the plan, and measured with `resolve`: a first scoreboard took the inferred
  coverage away, a first coverage on another agent took the inferred
  scoreboard AND the collector, silently). "Add scoreboard" / "Add coverage"
  on an implicit bench (`analysis` absent, or present with no value) ask the
  generator what the LIVE text resolves to and write the inferred components
  with their own entry, in ONE edit. Rules, each locked by a test: (1) the rule
  is the user's — inferred coverage is always kept; an inferred scoreboard is
  kept unless the new one has the SAME source agent, then it is REPLACED
  (`keepOnFirstAnalysis`, `test:resolved`); the set is `resolve`'s, never
  re-derived. (2) The resolved view must be of the LIVE text:
  `quickuvm.autoSaveConfig` is off by default, so at the first analysis
  gesture the disk — which the cache describes — usually lacks the agents just
  created; `ResolveService.resolveText` resolves a copy from a temporary
  folder (never the workspace: a scratch `*.quickuvm.yaml` there would be
  discovered as a configuration), with a timeout and a status-bar progress
  (about a second of Python), and the plan refuses an answer whose agent list
  is not the live one's, in order (the primary agent is the first). (3) The
  text is a FOLD of `addScoreboard` / `addCoverage` (`addScoreboardKeeping` /
  `addCoverageKeeping`, `test:yamlops`) — byte for byte what the gestures made
  one by one write, so the tutorial's listing does not depend on the path
  taken; `test:e2e` scenario 17 asks the generator before and after, and keeps
  the bare mutations' loss as a mutation proof. (4) The names of the kept
  inferred scoreboards are TAKEN in the name prompt; a replaced `sbd` leaves
  its name free, which is the prompt's default. (5) An unknown inferred set is
  ASKED about in a modal before writing, never assumed, and the modal says
  WHY (`LiveResolve.why`: no `resolve` command, the configuration refused with
  its first error line, the text changed meanwhile, the process failed) — one
  text for all sent a user with an old quick-uvm to "save and try again"; what
  was kept or replaced is said afterwards — and BEFORE, under the scoreboard's name
  box: the user adds one thing and another box stops being a ghost (they asked why). (6) `analysis:` with no value is a
  null scalar and `setIn` cannot descend into it: the two add mutations THREW
  on a file the scene draws as an implicit bench; `openAnalysis` gives it an
  empty mapping in place (position and comment kept). From the adversarial
  review, each reproduced against the generator: (7) **`resolve` over-reports**
  — 1.2.0 reports `sbd` + a collector on `agents[0]` for ANY bench without
  `analysis:`, but on a composition (`subenvs`, pure or hybrid), on `kind:
  vip` and on an agent with `replicas` > 1 / `instances` the generator
  generates neither and REFUSES both once declared; the first cut "kept" them
  and turned benches that generated into benches that do not. The gap was
  the generator's (QuickUVM#121, FIXED in quick-uvm 1.3.0 —
  `docs/upstream-quickuvm-resolve-overreports.md`), and with the minimum
  above it, `resolve` on a SAVED file reports nothing inferred there. The rule
  STAYS anyway, and is not a version fence: `inferenceIsReal`
  (`src/resolved.ts`) is the ONE place the extension knows where inference
  happens, and the LIVE text decides — `resolve` reads the DISK, and the
  live text is often another shape ("Create subenv" on an implicit bench,
  `replicas: 2` typed, `kind: vip` chosen, unsaved: `autoSaveConfig` is off
  by default). Without it the disk's `sbd` + collector were drawn as ghosts
  on the unsaved composition, offered for materialising (then refused by
  the composition walls), and the first analysis gesture asked `resolve`
  about a temporary copy whose block paths do not resolve — a modal quoting
  that error (the review of the 1.4.0 minimum, which had removed the rule as
  a fence; reproduced, then restored). The plain gesture there, no ghost, no
  materialise row: `inferredComponents(resolved, config)` — pass the live
  config wherever there is one (the scene, the proposal strip,
  `firstAnalysisKeep`, `materializeInferred`, the results' `benchNames`).
  `test:tbscene` feeds both a non-empty and an empty resolve on the three
  shapes, and scenario 17 locks both halves per shape (the rule refuses the
  shape AND `resolve` reports nothing inferred there; the implicit bench
  generates WITHOUT the components; the plain gesture generates; the pair
  1.2.0 reported — a constant of the test, `legacy` — is refused once
  declared, with that shape's wall), so a quick-uvm that wires a shape, or
  reports it again, fails a leg that says which. On 1.3.0 and later
  `analysis.mode: implicit` no longer implies the pair (both lists are empty
  on the three shapes), and the JSON has two keys the extension does NOT read
  (`parseResolved` ignores them): `instances` — the per-instance scoreboards
  of a replicated agent, not drawn — and `wired: false` on a declared entry
  the generator renders as no component, drawn like any declared one. A
  selftest is NOT fenced: it really generates `sbd`. (8) The NEW entry is
  written FIRST: a wire drop
  gives its drop point to the first node of the kind that was not in the
  pre-gesture scene (`renderTb`), and with the kept entry first that was the
  former ghost, which jumped and lost its seat. (9) The plan is for an
  implicit text: applied to a text that declares `analysis:` by then (a
  second click, a hand edit while the name box waited) the folds run the plain
  mutation — the second click threw "scoreboard sbd already exists", and a
  hand-declared `scoreboards: []` got an `sbd` nobody asked for. (10)
  `addCoverage` on an agent already covered returns the ORIGINAL text (it
  re-serialised: a phantom edit on a hand-formatted file). Consequence for the
  tutorial: step 5's scoreboard gesture already writes `coverage: [ cmd ]`;
  "Coverage collector" pressed afterwards has ONE candidate left (`rsp`) and
  adds it without asking. With a kept scoreboard beside the new one the
  message also says that quick-uvm renames the generated files after each
  scoreboard (`<dut>_scoreboard.svh` -> `<dut>_<name>_scoreboard.svh`): a
  prediction written in the single scoreboard's file stays in the old one.
  Still open: an inferred component cannot be deleted from the diagram (a
  ghost is read-only); the matrix editor still disables its cells on an
  implicit bench; the host glue (`resolveText`, the modal, the message) runs
  only in VS Code and has no test. **The short forms of `analysis:`** (Dec
  2026, probed on 1.4.0 with `resolve`, scenario 17): a null in ANY spelling
  — no value, `~`, an anchored null, an alias of a null — is implicit mode;
  `""` and `[]` are REFUSED by quick-uvm, like any value that is not a
  mapping. `analysisValue` (`src/yamlops.ts`) is the one reading of the NODE
  for the mutations (`openAnalysis`, `analysisIsImplicit`,
  `materializeAnalysis`); the JavaScript readers (scene, matrix, proposals,
  `firstAnalysisKeep`) read the parsed value, where an alias is already
  resolved, and `== null` agrees with it. The add gestures threw the
  library's sentence on `""`, `[]` and an alias: an empty placeholder (or an
  alias of one) is now replaced by the mapping the gesture writes into (the
  file did not generate before; nothing was inferred from it, so nothing is
  kept), comment kept; a value with something in it (`[cmd]`, a text) is
  REFUSED with a sentence, not overwritten; so is a value another key shares
  through an anchor (an anchored null aliased elsewhere — replaced, it left
  the alias dangling, "Unresolved alias" — or an alias of a mapping). The
  `analysis-not-mapping` ERROR reports what quick-uvm refuses, on the value
  and the Env box, read on the RAW value (`checkConfig`'s shaped copy drops
  it), with no repair: `{}` and no key are different benches. From the
  adversarial review: "shared" is an alias that RESOLVES to the node, not one
  of the same name (an anchor name re-used points an alias at the earlier
  one); "already covered" is asked before the shared-mapping refusal (a
  gesture that writes nothing refuses nothing); a YAML 1.1 boolean (`no`) is
  a value to the generator, never "a text"; an empty `!!str` value has a
  zero-length range, so the finding sits on the key; the message does not
  promise an inferred pair (a composition, a VIP, a replicated agent infer
  nothing). An alias on a CHILD of `analysis` (`coverage: *c`), or a child
  list another key aliases, is REFUSED by the add mutations with a sentence
  (`listAt` / `ownList`): read as "no list yet", it was written over and its
  entries dropped (left open by that review, closed Dec 2026); an alias of a
  null or a text holds no entry and is replaced, and an entry through an alias
  (`- *a`) counts as one. The review of that fix found the same class on
  every list mutation, and the one guard now covers them: `addProbe`,
  `addTest`, `addVirtualSequence`, `createAgent`, `addConnections` and the
  removals (`removeNamedFromSeq`, `removeCoverage`, `removeTest`,
  `removeConnection`, `removeAgent`'s cascade) refuse to CHANGE a list that is
  an alias or that another key aliases — an alias was written over or read as
  "nothing to remove", an anchored list was changed under the other key too,
  and one emptied threw the library's "Unresolved alias". Nothing to do is no
  refusal. The review of THAT found the rest of the class, and four more
  rules hold it: `listAt` walks the PARENTS too (`analysis: *a`, or an
  anchored `analysis` another key aliases, shares its lists — a removal read
  "nothing there" or changed the other key), and an alias of an EMPTY list is
  replaced, like one of a null; `removeAgent`'s cascade resolves a virtual
  sequence's `body` and a test's `sequence:` and refuses to change one that
  is shared; the duplicate checks and `removeNamedFromSeq` resolve `- *a`
  entries; and every mutation serialises through `serialize`, which turns the
  library's "Unresolved alias" — an edit that removed a node another key
  still names (`inputs: &pp` of a removed agent) — into a sentence naming the
  anchor. A refusal on the wiring path is shown (`applyWirePlan` called
  `planWireEdits` bare, from a `void` command: an unhandled rejection). Not
  covered: the edits INSIDE an item of such a list (a rename, a field), the
  domain lists (`clock:` / `reset:`), `createSubenvs` over an aliased
  `subenvs:`, `addAgentPorts` over aliased port lists, `removeAgentSequence`
  over an aliased library, and the merge keys (the blind spot of the whole
  extension) — an anchor ANOTHER key loses is still said, by `serialize`; a
  change made under an alias to a value another key shares is not.

- **The sequence library and the "Candy Lovers" series** (decision D28, Nov
  2026). An agent's `sequences:` and a test's `sequence:` have an editor (the
  agent's **Sequences** section, the test's **Sequence** row; action
  `editSequence`, `editTest` fields `sequence` / `sequence.count`). The rules
  are the generator's, probed on quick-uvm 1.3.0 and locked in both directions
  by `test:e2e` scenario 18 — in the pure `src/sequences.ts`, because the
  webview needs them and must not bundle `yaml` (yamlops re-exports them).
  What is edited is the library ENTRY, never a body (docs/07 anti-scope, as
  amended): a directed / reset / error sequence is a skeleton, its body lives
  in the generated file's pragma. Facts that cost a probe, a review finding or
  a simulation each: (1) quick-uvm refuses a duplicate sequence name only
  INSIDE an agent and against that agent's `<agent>_seq`; the same name on two
  agents, a name that is a test / a virtual sequence / another agent's default
  sequence, or an AGENT created or renamed so that one of its classes
  (`<name>_seq`, `<name>_driver`, …) is a library sequence's name, **exits 0
  and writes one file for two classes**. The wall has two sides and both are
  mutation-level: `sequenceNameBlocker` (the sequence's side; it also knows
  the per-scoreboard file names `<dut>_<sb>_scoreboard`, `tb_top`, `clkgen`)
  and `agentNameVsSequences` in `createAgent` / `renameAgent` (the agent's
  side — the first cut guarded one direction only; the proposal strip creates
  agents with no input box, so a host-only check would not have covered it);
  `addTest` / `addVirtualSequence` refuse a library sequence's name too. (2)
  **A test's `num_items` is what the default sequences send in THAT test**
  (since quick-uvm 1.7.0, QuickUVM#132 — D32; every supported quick-uvm): a test that may
  start a default sequence sets its count in the config DB and `<agent>_seq`
  reads it — directly, per instance, through the automatic or a declared
  virtual sequence, and in a bench consuming a VIP (simulated on the
  candidate, each test against 1.6.0's output). Up to 1.6.0 every test
  repeated the FIRST test's count, and the Items row said so on every later
  test; that note went with D32. What `testItemsNote` (`src/sequences.ts`)
  still says: a responder-only bench — and, since 1.9.0, one whose agents are
  all passive —, where each test waits its own count of clock PERIODS — not "edges": with a DUT-driven clock the generator writes
  `#(N * period)`; and a test that runs a library sequence (`sequence:`) or
  a declared virtual sequence of plain library sequences only, whose
  `num_items` has no use (no default sequence runs in it): 1.9.0 REFUSES the
  key there, nested steps included, so the row is closed and the gestures drop
  the count (`itemsUnread`, D34 — scenario 18 holds each half; a virtual
  sequence with a default step does read it; next to a replicated or multi-instance agent
  neither note — that test forks every instance's default sequence whatever
  its `vseq:` says, review of D32). Nothing is said where the file cannot
  tell — a `from_vip` agent, a composition (whose tests still do not reach the
  blocks' sequences that way: `generate` names such a test), a merge key. A
  note shown to the user must be true on EVERY bench it is shown on: the
  review of the first cut found it false on five shapes (`active: 0` read as
  active, `proactive: 1` as not, a count quoted from `"777"`, advice to use a
  Sequence row that was not there, "also … in the other tests" where no test
  runs a default sequence). `yes` / `no` in `src/sequences.ts` are
  pydantic's lax boolean since then (`0`, `"f"`, `"off"` …), for every rule
  that reads a flag. Known and left (D32): where the tests' counts differ,
  1.7.0 refuses an agent parameter named `count` (the default sequence then
  has a member `count` — a second declaration of it) — Architect has no wall for
  it; the refusal at `generate` names the parameter, and nothing is
  written. The tutorial figures of the Tests section show the
  notes: a change of their text needs `npm run shots`. (3) `sequence` and
  `vseq` are exclusive on a test: `setTestSequence` drops `vseq`,
  `setTestField("vseq")` drops `sequence`. (4) Removing a sequence cascades
  (`removeAgentSequence`: nested steps, a nested sequence left empty,
  virtual-sequence steps, a virtual sequence left empty, the tests that named
  any of them); `removeAgent` and `removeVirtualSequence` drop the test
  selectors and the `vseq:` of the tests that pointed at what went (they left
  them dangling before — the generator refuses a `vseq:` that names nothing).
  (5) What a gesture ELSEWHERE breaks is REPORTED, not cascaded: an agent made
  passive / a responder / replicated under a test or a virtual sequence that
  runs on it, a stepped field given an enum or a constraint — the
  `sequence-unusable` finding (`sequenceIssues`, pure; `test:configcheck`,
  `test:status`), an error on the agent's box and in Problems, with "Run the
  default sequence" as the test's repair. Each is the generator's refusal
  (scenario 18 holds three of them). Do not turn these into cascades:
  `setAgentActive(false)` is what "Wire connections" does to a child config.
  (6) The no-op invariant is judged on EFFECTIVE values (an entry that spells
  `kind: random` / `count: 100` and one that omits them are the same); a
  selector is edited key by key (a replaced node lost the entry's comments and
  made a phantom edit on key order); only a `virtual_sequences` list THIS
  removal emptied is pruned; an aliased library (`sequences: *lib`) is refused
  by "add" and reported by "remove" — never replaced by a private list. (7) A
  kind change may be cancelled or refused by the host, so the panel's Kind
  select is always reset to the YAML's value and the re-render shows the new
  one; a count the generator refuses (0, a typo) is not sent and the field
  shows the YAML again; the host's reads of a library are defensive
  (`sequencesOf`: `sequences:` is not one of the shapes `shapeError` reports —
  `sequences: 5` threw in "Add test…", silently). (8) Two agents with `enum`
  ports cannot share value names: both `typedef enum` land in one package
  (up to quick-uvm 1.5.0: exit 0, and Xcelium refuses a minimal two-agent
  bench with `*E,DUPIDN`; since 1.6.0 quick-uvm REFUSES the configuration at
  load — QuickUVM#130, the same scopes, plus the enum members of a `struct:`
  port and the covered enums of two probes, which are not read here).
  Architect says it with the edit, through
  `enumClashes` (`src/quickuvm.ts`, pure, each shape COMPILED): the names
  meet where two typedefs share a package — the whole bench in the flat
  layout (outputs get a typedef too, an inout gets none), one agent in
  `layout: packaged`, where two agents with the same names elaborate clean
  and must NOT be reported. `setAgentPortField("enum")` refuses only a shared
  name the edit INTRODUCES (the C predictor's lesson: judged on the result
  alone, a file with a clash could not be repaired one port at a time); a
  clash by hand or by a change of layout is the `enum-clash` error, on the
  later port and both agents' boxes, with no repair on offer. The scope is
  NOT only the file's: a flat block config that a parent composes is built
  with one package per agent (generated; its packages compile), so across
  agents the finding is a WARNING there and the wall lets the edit through
  (`composedChild`, which the HOST passes — `checkConfig`'s and
  `setAgentPortField`'s `opts`; ConfigService scans the workspace only when
  the file has such a clash). Labels that are YAML 1.1 booleans (`ON`,
  `OFF`) are written quoted. Part 2 of the series still avoids enums and
  says why (the generator's refusal, now). (9) **A C predictor
  is legal on one shape only** — the bench's sole, single-stream, unwindowed
  scoreboard, no replicas / instances / parameters, fields ≤ 64 bits (packed
  dimensions multiply, struct members add up): the Predictor row offered C
  everywhere and the generator refused (`needs the SOLE scoreboard`).
  `cPredictorBlocker` (`src/quickuvm.ts`) holds the walls; `addScoreboard`
  and `setScoreboardField` refuse an edit only when IT introduces a violation
  (`assertCPredictors(before, after)` — checked on the result alone, a file
  with two C scoreboards could not be repaired: each one's fix threw about
  the other), and the row is disabled with the reason. The walls are about
  the BENCH, so the scoreboard's edits are not the only way into them: with a
  C scoreboard in place a width of 65, `replicas: 2` or "Create subenv" was
  written without a word and refused at the next generate. Every mutation
  that can take a C bench off the shape passes its result through `cGuarded`
  (the same `assertCPredictors`, skipped when the text has no
  `reference_model`): `setAgentPortWidth`, `addAgentPorts`, `createAgent`
  (the agent a scoreboard names as its source), `removeAgent`,
  `setAgentField` (`replicas`), `createSubenvs`. Each was PROBED
  first, and the probes corrected two guesses: `type:` / `enum:` on a
  field, a VIP agent and `kind: selftest` are NOT walls — do not guard them;
  and the 64-bit wall was on the FIRST agent's fields whichever agent the
  scoreboard's `source` was — true up to quick-uvm 1.5.0, where the bridge
  carried the first agent's fields. **Since 1.6.0 (QuickUVM#137) it is on the
  scoreboard's SOURCE agent**, and `cPredictorBlocker` reads that agent
  (D31): with the scoreboard on the second agent, 65 bits on the second is
  refused and 65 bits on the first generates — probed on 1.6.0, both ways,
  and asserted by scenario 18. A wall copied from a generator DEFECT moves
  with the fix; the probe says which side it is on, not the reasoning.
  `kind: vip` and a single-stream scoreboard on a composition are refused
  with or without C: not this guard's. No mutation writes `instances` or
  `parameters`; by hand they are the row's note and the generator's refusal.
  A new mutation that touches agents, ports or `subenvs` returns through
  `cGuarded`; scenario 18 holds each wall against the generator and prints
  another line the day one of them falls. `setAgentField` and
  `setAgentPortWidth` return the ORIGINAL text for a value the key already
  has (`textOrOriginal`; they re-serialised a hand-formatted file). In the
  panel a refusal is SILENT by construction — the host writes nothing, so no
  `config/full` comes — and the Width and Replicas fields went on showing the
  refused number: they are `hostCheckedCount` inputs now, which show the
  YAML's value again the moment the edit is sent (the Kind select's rule,
  item 7) and never send unparsable text or a value below 1 (the Replicas
  field sent "" for a typo, which DELETED the key). Any new field the host
  may refuse needs the same: a control that keeps what was typed is a claim
  about the YAML. Switching the language
  over an ALREADY GENERATED bench is refused by quick-uvm itself when the old
  `…_reference_model.svh` has hand-written code in its `prediction_logic`
  section (the bridge has no place for it; the extension passes no
  `--allow-drop`) — part 1's reader has step 9's rule there, so part 1 says to
  delete that file first; a section never edited is replaced (since
  quick-uvm 1.4.0; 1.3.0 refused it too), and scenario 18 asserts both:
  the edited section refused, the untouched one replaced. (10) The proposal strip
  groups pins by the name up to the LAST underscore, so `<prefix>_sugar_free`
  is not in the `<prefix>` group ("from 4 pins" on a five-pin stream), and a
  dismissed strip comes back when its set changes (after the first agent) —
  part 2 says both and selects by hand. (11) A click on a LEAF module's name
  in the hierarchy opens its inside view (ports as flags, "ports only"), not
  the symbol — the symbol of the top is the "top module" root (all the
  tutorials click that, the yapp one included since Nov 2026: its step 1
  said "click `yapp_buffer`" under figures of the symbol). From the SECOND review (of the first one's fixes, and of part 3): (12) the
  generator loads the file with a YAML 1.1 parser and tests TRUTHINESS, this
  extension parses YAML 1.2 — `proactive: yes` is a hybrid to quick-uvm and
  the string "yes" here, `enum:` with no value is "no enum" there and `null`
  here. `yes` / `no` / `present` in `src/sequences.ts` read values the
  generator's way; read strictly, `sequence-unusable` raised ERRORS (with a
  repair that deleted a legal selector) on configurations that generate. A
  file with a YAML merge key (`<<:`) is not judged at all: this parser does
  not resolve it (a blind spot of the whole extension — an agent that takes
  its library through one looks empty). A new finding with a repair must be
  probed against LEGAL files first. (13) `renameAgent` carries the agent's
  DEFAULT sequence in virtual-sequence steps (`<old>_seq` -> `<new>_seq`: the
  name is derived from the agent's; a test asserted the opposite — "sequence
  names are the user's" — and quick-uvm refused every renamed bench with a
  gesture-made virtual sequence). (14) `agentGeneratedNames` includes
  `<agent>_if` and `<agent>_seq_item`; `sequenceNameBlocker` and `addTest`
  know the register model's classes — the generated register test is `class
  reg_test` (its FILE is `<dut>_reg_test.svh`), a test or a sequence of that
  name is a second class of it (exit 0 up to 1.5.0; refused by 1.6.0, which
  scenario 18 asserts). (15) `assertCPredictors` keys a
  violation by SCOREBOARD, not by reason: the blocker names the first wall
  only, and a repair that took one down "introduced" the next. (16) A vseq
  finding's span is the STEP; an aliased library falls back to the agent's
  entry (a null span is line 1, column 1); a count on a nested sequence is
  repaired by dropping the count, not the selector. (17) **Up to quick-uvm
  1.5.0 every "Generate testbench" rewrote the DUT stub** (`tb/<dut>.sv`; the
  real file copied over it was kept as `.bak`), and the parts said to copy
  the real RTL LAST, after each generation — the first text put the copy
  before a regenerate, and the run that followed would have compiled the
  stub. Since 1.6.0 (QuickUVM#136) a design copied over the stub is left
  alone and listed as kept; the parts say "the copy stays", and scenario 18
  asks the generator with EACH part's own design file (the generator tells a
  design from its stub by the file's content, so "a small bench keeps it" —
  scenario 22 — is not "the tutorial's file is kept"). (18) On part 3's model the
  generated `reg_test` cannot fail (a write-only register, a volatile one, no
  address): the parts say it shows the plumbing runs, not that the registers
  are right. **From the student walk** (2 Dec 2026: three
  Haiku agents, one per part, on a frozen copy — the documents, the
  figures, the fixture, and the configuration as the fold leaves it after
  each step, since an agent cannot click; every finding checked again before
  it was believed — about half survived): (19) a document says which
  generator it was FIRST checked on only where that is history; "generates
  cleanly with quick-uvm 1.3.0" was read as the version to install, by
  readers and by the review of D30 alike. (20) A listing under a step is
  what the step ADDS, and a code block with its two `pragma` lines is a
  WHOLE section — both are said once, in the index ("Before you start"),
  because part 2 showed the predictor's line without "replace the whole
  body" (the generated `uvm_fatal` stays if the line is only added) and
  part 3 said "between its two marker lines" of blocks that include them.
  (21) A number in shown code gets its meaning where it is shown (part 2
  has no enumerations: `3'd4` is chocolate only in part 1's table). (22)
  A dialog and the panel must not say DIFFERENT things about one choice:
  the "Add sequence…" pick said "Nested (a sequence of sequences)" and the
  panel's Kind row "Nested (starts other sequences)" — the text followed
  the dialog, the figure showed the panel; the pick now uses the panel's
  words. The other kinds differ only by the panel's gloss ("Directed" /
  "Directed (you write the body)"), and the input boxes' titles ("number
  of items", "`uvm_reg_block` class") name the rows "Items" and "Reg
  block": left as they are, and the text names the row too. (23) A
  single-stream scoreboard's box read `in_order` — a matching order it does
  not have, which no step explained; `sbSub` (`src/webview/tbscene.ts`)
  writes `single-stream` there (`test:tbscene`), followed by a `match` that
  IS written on such an entry (the first cut hid `match: in_order`, the one
  value quick-uvm accepts there, while its comment said no key is hidden —
  review), and four figures were recaptured (`npm run shots` is
  deterministic: only they changed). (24) Up to quick-uvm 1.5.0 a REFUSED
  generation had already written the DUT stub over the real design (part
  1's step 10; one file of 28; the copy went to the first free `.bak.<N>`).
  Since 1.6.0 a refused generation writes nothing — the step says that now,
  and scenario 22 compares the folder before and after a refusal. (25) What such a walk is good for and what it is not: it finds
  what a reader cannot know from the page (terms, names, a missing "how to
  start"), and it cannot click — the after-step files it is given must
  follow the document's STEPS, not the fold's stages (part 3's first stage
  is half of step 1, and the agent nearly gave up there: the kit's fault).
  The agents also read ahead, and one reported 25 rewritten files where
  one was: its report is a list of things to check. **The series' own
  machinery**:
  the benches are folded ONCE, in `scripts/candy-benches.mjs`, for the e2e,
  the figures and the simulation folders. A YAML listing in a part is tagged
  `<!-- listing: <stage> -->` and must be that stage's text or a run of its
  whole lines (`listingMismatch`); a code fragment is tagged `<!-- seam:
  <file>:<section> -->`, shows the section WHOLE (its two marker lines
  included) and must fit a section of a generated file of its bench
  (`applySeam`) — an untagged ```yaml / ```systemverilog / ```c block fails
  the suite. Scenario 18 reads the parts with CRLF normalised: the listing
  tags are matched across a line end, a fresh Windows checkout has the
  documents CRLF (`core.autocrlf`), and read raw `taggedListings` found NO
  listing there ("no listing tagged final") — green only in the
  copy the documents were written in, where they were LF. A gate that reads
  a text file of the repository is tried on a fresh checkout before it is
  called green. `npm run sim:candy -- <dir>` builds each bench ready to simulate
  from those fragments (real RTL over the stub, `tb/simulate.sh`); the
  simulation is done by hand and RECORDED in `docs/tutorial-candy-lovers.md`
  ("What was simulated": Xcelium 25.09, 29 Nov 2026 on quick-uvm 1.3.0 and
  again 1 Dec 2026 on the quick-uvm 1.5.0 candidate, 20 Dec 2026 on the
  1.6.0 candidate, 22 Dec 2026 on the 1.7.0 and on the 1.8.0
  candidate, 23 Dec 2026 on the 1.9.0 and 29 Dec 2026 on the 1.10.0 candidate, nine runs, all passing, and the exercise of part 1 on 1.10.0, three more; no QuickUVM release before it runs again on the candidate) —
  a record, not a gate: after changing a fold, a fragment or a fixture, build
  the folders again, and if they differ from what was run, the record is
  stale until someone runs them. What only the simulator showed: a constraint
  `(a -> b) && (c -> d)` generates and does not compile (written with `||`
  now); without the driver's `drive_item_additional` section of part 3 every
  register `read` returns 0 (the generated driver never reads the DUT's
  outputs) while the scoreboard still passes. The register model of part 3
  (`examples-candy/registers/ral/`) is hand-written UVM and is kept out of the
  design sources by `quickuvm.sourceGlob: "*.sv"` in that folder's settings
  (it imports `uvm_pkg`; the backend would refuse the model) — untested in a
  VS Code window. A scene file may carry `openSections` (the harness returns
  it from `getState`), which is how a figure shows a section the user opened.
  **The generator gaps the series met are reported upstream** (29 Nov 2026,
  QuickUVM#129 … #136: the sequence namespace, the shared enum value names,
  `;;` from a constraint that ends with `;` — the per-port key included;
  `setAgentPortField` therefore writes a constraint WITHOUT its closing `;`
  (`constraintBody` in `src/quickuvm.ts`, shared with the panel's field, which
  shows what is written; the same rule retyped returns the ORIGINAL text).
  Until D31 a hand-written `;` was the `constraint-semicolon` ERROR with one
  repair for the file (`fixConstraints` / `stripConstraintSemicolons`); both
  are REMOVED — quick-uvm 1.6.0 renders a constraint as one statement
  (QuickUVM#131: with or without its `;`, ending with a `}` or with a
  trailing comment; compiled and simulated), so the finding was a false error.
  `constraintBody` stays: one form in the file — but it KEEPS the `;` of a
  bare concatenation that is a whole body (`en -> {b, c};`,
  `endsInBareBraces`): the generator reads that `{…}` as a constraint set
  and adds none, so the gesture was removing the only one (review of D31).
  Known and left, generated and read, not compiled, not filed upstream:
  `x != 0;;` and a `;` after a set's `}` (`if (en) { … };`), by hand, are
  written out as an empty statement; the port editor writes neither. Two lessons of that finding
  outlive it. Its rule asked whether the generator's `;` makes an empty
  statement, on the CODE — the first cut tested the last character, raised
  the error on `x != 0; // why` (which compiled) and its repair moved the
  statement's only semicolon into a comment. And writing its test found two older throws in
  `checkConfig`, which the host calls on EVERY edit with nothing around it:
  the merge-key test stringified the document, and `Document.toString()`
  throws on one with a syntax error (the diagnostics of a half-typed file
  stopped — it is read from the nodes now, `visit`); and a bare `-` under
  `agents:` / `inputs:` was dereferenced. The review found five more
  (`subenvs: 5`, a bare `-` under `subenvs:` / `scoreboards:`,
  `unverified_ports: 5`, `agents: 5` in `undrivenReset`): `checkConfig` now
  walks a `shaped` copy (lists of mappings, indices kept), and the host
  catches what is left and logs it. A new check there gets a junk list
  WITH a syntax error in it (the junk shapes of the two removed findings
  are kept in `test:configcheck` as "no finding, never throws" tests) —,
  `num_items` on the first test
  only, the `<agent>_sequence` word in a message, the register read path,
  the refused language switch, the stub written back over the real DUT).
  `docs/upstream-quickuvm-candy-findings.md` says how far each was taken
  (generated / compiled / simulated), which are fixed (#135 in 1.4.0,
  `num_items`, #132, in 1.7.0, the read path, #134, in 1.8.0 — a comment
  in the bus agent's driver section, so part 3's section stays the
  reader's —, the others in 1.6.0)
  and what changed
  here with each; the Architect-side walls stay, as the reset's and the
  resolve rule's did (the latter for a reason of its own now: the live
  text).

- **A finding about a generator defect is removed when the defect is — the
  sole scoreboard off the first agent** (QuickUVM#137; found 29 Nov 2026,
  fixed in quick-uvm 1.6.0, removed here with D31 on 20 Dec 2026). Up to
  1.5.0 a bench's only single-stream scoreboard was typed with `agents[0]`'s
  item whatever its `source` said, and the environment connected the
  `source` agent: exit 0, `*E,TYCMPAT` at elaboration. Architect reported it
  (`sb-source-not-first`, rule `soleScoreboardOffFirst`) and repaired it by
  moving the source agent first (`makeAgentFirst`, with a host question from
  `agentFirstEffects` where the move changed which agent a plain test runs).
  1.6.0 types every scoreboard with its source agent's item (simulated flat
  and packaged), and the rule, the finding, the repair, the question, the
  action and the command are GONE — not limited by version: the minimum is
  1.6.0, and on it the finding was a false error whose one-click repair
  reorders the agents. `test:e2e` scenario 19 asserts the generated types
  (the predictor typed with the source agent's item, the environment
  connecting that agent: flat, packaged, unnamed, a VIP agent first);
  `test:configcheck` keeps the shape as a "no finding" test. Do not
  reintroduce any of it for an older generator: the extension refuses to
  run one. What the work taught and still holds, with nothing left of the
  code: (1) **the first agent is the generator's PRIMARY agent**, and an
  edit that reorders `agents` is not neutral — only the first agent of a
  flat bench may be parameterized; once a virtual sequence is declared (or
  `auto_virtual_sequences: false`, or fewer than two agents that send) a
  test with neither `vseq:` nor `sequence:` runs the default sequence of
  the FIRST agent that sends stimulus; implicit mode's scoreboard and
  collector sit on it. A gesture that reorders a list the generator reads
  by POSITION is probed for everything that position decides — grep the
  generator for `agents[0]`, `primary`, `[1:]` first. (2) In the `yaml`
  library a comment between a key and its first list entry is the LIST's
  `commentBefore`, not the entry's, and a comment on the key's own LINE is
  read into the same field (only the source text tells them apart): any
  reorder of a sequence must hand the comment to the entry it was written
  above. (3) YAML anchors: an entry that takes a value from an earlier
  entry (`ports: *p`) cannot move in front of its anchor, and a RE-USED
  anchor name silently points an alias at another value — a mutation that
  moves or replaces nodes on a hand-written file checks its RESULT (the
  data must be the input's, the intended change apart) and refuses
  otherwise. (4) `cPredictorViolations` skipped an UNNAMED scoreboard
  (`&& sb.name`): an unnamed entry is a scoreboard (`sbd`) and is judged
  now, for every guarded mutation. (5) `isCrossBlockSb` called `.split` on
  a `source` that is a number (`source: 7` while typing) and `checkConfig`
  threw, taking every finding of the file with it — a new check meets junk
  through the OLD helpers it calls; a junk list includes non-string
  endpoints. (6) The rule was silent or wrong wherever the generator
  REFUSES the file first (a `monitor` that is there at all, even `""` — the
  generator tests `is not None`; replicas beside a second agent): a finding
  that says "generates and does not elaborate" is checked against every
  refusal that comes before it. (7) The pitfall's own item (10) said what
  to do the day #137 was fixed — "limit it to the generators before the
  fix, do not drop it" — and was right for as long as 1.5.0 was supported;
  the decision to raise the minimum made dropping it the smaller change.
  Write that note for every rule about a defect: nothing fails by itself
  that day. From the adversarial review of D31 (three reviewers, each item
  reproduced first): (8) **a wall that moves opens a new way in.** With the
  64-bit limit on the SOURCE agent, `setScoreboardField("source")` and a
  `renameAgent` onto a dangling source became ways into it; the first was
  guarded and untested, the second not guarded, and the panel's Source
  select went on showing the refused agent (it shows the YAML's value again
  now, the Width field's rule). (9) **Deleting a finding deletes the tests
  of the helpers it shared**: the unnamed C scoreboard, the comment rules of
  `constraintBody` and the merge-key reading (`din << 1` is no merge key)
  had been held only there. Before removing a test, list what it calls that
  stays. (10) A test that says "is no finding" must look at findings of
  EVERY severity, and an e2e branch that accepts either answer about a
  supported generator is an assertion not written. (11) `cPredictorBlocker`
  met a bare `-` in a port list and threw; a C predictor on a `from_vip`
  source wider than 64 bits is refused by the generator and not seen here
  (the width is in the VIP's manifest). (12) **The name walls are not the
  generator's rule, only near it.** Sequence names are compared without
  letter case now — and since the checklist of Dec 2026 (A1.13) so are a
  test's and a virtual sequence's against the library sequences and against
  each other (`librarySequenceOwner`, `sameFileEntry`, the host's input boxes
  through `Actions.hasFileName`): `One_Bean` next to the sequence `one_bean`
  was accepted and the generation refused. Known and left: they refuse names 1.6.0 accepts (a
  sequence `cmd_if` or `a_pkg` is a `.svh` beside a `.sv` — another name is
  always free), and they miss some it refuses (`addTest("a_driver")`, an
  agent `cmd` next to a test `cmd_seq`, a virtual sequence named like a
  test, an interface named like the DUT): each is the generator's refusal at
  load, with both owners named and nothing written — not a broken bench.

- **Two agents may name one `interface` or one `sequence_item`: one
  generated file for both** (QuickUVM#138, Nov 2026; seen while the rule
  above was probed). **quick-uvm 1.6.0 REFUSES the configuration at load**
  (`Two generated files are named '<file>': …`, names compared without
  letter case on every platform, nothing written); the finding, its repair
  and the walls below STAY (D31) — they say it with the edit, and offer a
  repair — and their texts say "quick-uvm refuses the configuration". Up
  to 1.5.0 the second agent's file replaced the first's
  within the run: exit 0, "1 updated" and a `.bak.0` in an EMPTY output
  folder, and a bench that does not compile (the item: `*E,DUPIDN` flat,
  `*E,NOTCLM` packaged; the interface: `*E,DUPIDN` on `<iface>_inst` in
  tb_top). The way in is an agent entry copied by hand, its name and
  ports changed, the two names forgotten (with the ports left alike the
  generator refuses the file for the ports) — the gestures write
  `<agent>_if` / `<agent>_seq_item`. The rule is `sharedAgentNames`
  (`src/quickuvm.ts`), the finding `agent-name-shared` (on the later
  agent's key, on both boxes), the repair `giveAgentOwnNames` (the agent
  gets `createAgent`'s names for what it SHARES, nothing else). The same
  rule is a WALL where a gesture writes those names: `createAgent`, and a
  `renameAgent` that carries the conventional names (one that keeps a
  hand-written name writes nothing new and is not asked). What the probes
  decided: the clash is per FILE, so per kind — an item named like another
  agent's INTERFACE (`.svh` next to `.sv`), an interface named like
  another's item, an item named like the DUT all elaborate and are NOT
  reported. Not read, on purpose: an item named like another agent's
  component class (`<agent>_driver` — one file again; nobody types it by
  accident, and 1.6.0 refuses it). No simulator in
  the suites: `test:e2e` scenario 20 asserts the generator's refusals
  (a shared item, a shared interface, an item named `a_driver`, names that
  differ by case — each with nothing written).
  From the adversarial review of the first cut (three reviewers; each
  reproduced, then locked by a test that fails without the fix): (1) **a
  FILE name is compared without letter case.** On Windows and macOS
  `Bus_if.sv` written after `bus_if.sv` IS that file — generated here: one
  file holding `interface bus_if`, a tb_top that instantiates `Bus_if`,
  defined nowhere; two agents `Tx` / `tx` lose nine files. The rule, the
  blocker and the walls compare with `sameFileName`; the finding is
  `caseOnly`, and an ERROR on every platform since D31: quick-uvm 1.6.0
  compares the names without case wherever it runs (until then it was an
  error where the host's file system ignores case and a warning elsewhere
  — `checkConfig`'s `caseInsensitiveFs`, gone). The walls
  always refused everywhere (a configuration travels). Any rule about generated
  FILES is a rule about file names, not identifiers. (2) **The repair is
  offered on the agent that CAN be renamed** (`repair` in the finding):
  with the copy written ABOVE the original the later agent already has
  the conventional names, the first cut found it blocked and offered
  nothing, while the same mutation on the earlier agent repaired the
  file. (3) **"Must not
  move the clash" has to be true of every namespace the new name lands
  in**: `ownNamesBlocker` read other agents and library sequences only,
  and the repair wrote `b_if` next to a probe `b_if` (the generator's own
  refusal) or `b_seq_item` next to a test / virtual sequence of that name
  (the pragma guard's). It reads the DUT and the probes for the interface,
  tests / virtual sequences / every library for the item — not the whole
  list of generated names (`sequenceNameBlocker` has more). (4) **YAML
  anchors, again** (the `makeAgentFirst` lesson, missed here): a name
  shared through `interface: *bus` made the repair a silent no-op (`get`
  returns the Alias node; the host says nothing on an unchanged text), and
  an anchored value was renamed IN PLACE, renaming every agent that
  aliases it and moving the clash under a message that said it was
  fixed. An alias is replaced by the agent's own scalar; an anchored
  value is replaced too; and the RESULT decides — its data must be the
  input's with that agent's keys changed, or the repair is refused. Every
  mutation that sets a scalar on a hand-written file needs that check.
  (5) Silent where the generator refuses the file first: agents of one
  name (the first cut reported around them and "repaired" the wrong
  entry), replicas / instances beside another agent, a name YAML 1.1
  reads as a boolean. And on a composition top two boundary agents whose
  one item is the SAME CLASS compile (each package includes the one,
  identical file): left alone. The class is compared (`itemContent`:
  ports, constraints, fields, style; key order and a written `width: 1`
  apart), not the ports' text: the first cut was a false error on the same
  ports spelled in another order and silent when one agent had a constraint
  the other had not (review of D31, both asked of 1.6.0). Two VIP
  references whose names differ only by case generate (each VIP has its
  own folder) and are not reported; next to a local agent of that name
  they are refused, and are. (6) The message after the repair said the
  old files "stay in the output folder" — they do not just stay: at the
  next generation over an existing folder the files of the shared name
  are written again as the OTHER agent's and keep the code typed into
  their marked sections (written for this agent), the renamed agent's
  files are new and empty, and **tb_top's DUT instance is the marked
  section `dut_connections`**, which quick-uvm 1.3.0 kept verbatim at
  regeneration. That last one was the generator's, and larger than this
  finding: a bench generated with one agent and generated again after a
  second was added did NOT connect the new agent's ports to the DUT (exit
  0; reproduced on 1.3.0); the DUT stub, the predictor and the clock /
  reset generators are such bodies too. FIXED in the generator:
  arcadie-cracan/QuickUVM#139, released in quick-uvm 1.4.0 —
  `quickuvm_sections.json` in the output folder records what was generated
  in each marked section, so an untouched body follows the configuration
  and an edited one is kept and named in the generator's output. The
  extension relies on it and does nothing of its own there (docs/03 "What
  a regeneration leaves behind"); the message after the repair says what
  the next generation does to the files of the shared name and to a
  hand-edited DUT connection. `test:e2e` scenario 22 locks #139 directly:
  an untouched DUT instance follows a second agent, the user's predictor
  and hook are kept, the bench equals a fresh folder apart from the
  user's files; a touched instance is kept and named; a second clock
  domain over an untouched bench generates (1.3.0 refused it: "hand
  edits … no home"). History: until the 1.4.0 minimum the HOST checked
  every generation on the older generators against a fresh one in a
  temporary folder and named the sections left behind (`src/sections.ts`,
  `src/sections-check.ts`, `src/sections-service.ts`, `test:sections`,
  the setting `quickuvm.checkRegeneratedSections`), and its review left a
  general lesson: a difference from a fresh generation says nothing by
  itself (the filled-in predictor differs too), and a remembered state may
  turn a fact into a question, never the reverse. Known and left: a VIP
  agent's names are in its manifest, so a local agent that takes a VIP agent's
  interface name is seen by nothing here — quick-uvm 1.6.0 refuses it at
  load, so it is a refusal at generate and not a broken bench; a merge key (`<<: *base` — the
  copied entry in its YAML-native form) silences the finding, as it
  silences the extension; the fix is offered on a file with a syntax
  error elsewhere and then fails with the library's sentence; the
  proposal strip records a refused row as dismissed (read in
  `applyProposalItems`, any refusal, not run). Not exercised in a VS Code
  window.

- **What an independent review of the schema found the reference getting
  wrong** (Dec 2026, Appendix B of a review of quick-uvm 1.8.0's schema; each
  re-probed, `docs/quickuvm-schema-reference.md` corrected): `drive_offset_pct`
  is 0..99 (the host refused 0); the connection keys are `from`/`to`,
  `src`/`dst` the field names; "Back to a single clock" (`collapseClocks`)
  moves the sole domain's name into `dut.clock`, leaves none on the mapping
  and removes every `clock:` that named the domain (agents, reset-list
  entries, probes) — the review found the collapse refused after "+ domain,
  assign, remove". A reference written from probes is as good as the shapes
  probed: a row that says what a key "works with" needs the shape where it
  does not. The generator then took the review's other findings itself
  (QuickUVM#160 … #165, released as 1.9.0), and two rules written here a day
  earlier for what 1.8.0 did — an agent name checked for spaces only, a
  `max_latency` accepted and dropped — were the wrong way round the day after.

- **What quick-uvm 1.9.0 refuses** (D34, 23 Dec 2026; the walls, each asked of
  the generator by `test:e2e` scenarios 18, 26 and 27 next to a control that
  generates). Rule → mutation → finding:
  (1) `num_items` on a test that starts no default sequence (`itemsUnread`,
  `src/sequences.ts`): `setTestSequence` / `setTestField("vseq")` DROP the count
  with the edit, `setTestField("num_items")` refuses to write one; by hand it is
  `items-unread` — an error, a WARNING in a composed block (`composedChild`:
  the subsystem generates it; only the block's own bench is refused). (2)
  `max_latency` without a monitor, on EVERY scoreboard and not only a bench's
  only one: the row exists with a monitor (`src/inspector.ts`), removing the
  monitor removes the bound (the matrix cell and the ⟲ say so),
  `latency-needs-monitor`. (3) `dut.clock` under a clock LIST is one of the
  domains: `addClockDomain` names the first domain after `dut.clock`'s port, a
  rename carries `dut.clock` and every `clock:` that named the domain — agents,
  RESET entries and PROBES; the last two were left dangling before —, a removal
  is refused while one of the three uses it; `dut-clock-unlisted` has no repair
  (either side may be the wrong one; "Set as DUT" over an existing list is the
  gesture that still gets there, and the finding is what says it). (4) replicas
  and a virtual sequence exclude each other (`REPLICAS_WHY.vseq`,
  `vseqForbids`, both sides of the wall). (5) agent ports `clk` / `cb1`
  (`assertPortNames`; "Agent from interface" leaves the interface's own `clk`
  out). (6) an inout has no `enum` / `type`, and its constraint is over
  `<p>_o` / `<p>_oe`, never the line (`constrainsLine`); open drain is an
  inout's, a pullup not an input's; by hand, with (5), `port-refused`
  (`portRefusals`). (7) a VIP's bench keys (`vipFieldBlocker`, `kindBlockers`,
  `ignorePorts`; and since the review every section `vipDropped` lists, for
  the mutations through `compGuarded`, for the panel through `vipForbids` — NOT a bare
  coverage entry, which 1.9.0 refuses there too: it is the only way to the rich
  model a VIP does ship; the first cut walled it, and scenario 17 said so);
  known and left: by hand they, and the polarity of (8), have no finding — the
  generator's refusal says it. (8) a reset only PASSIVE agents declare
  (`passiveResetAgent` → `reset-undriven`, `why: passive`; silent in a composed
  block, where another block may drive the port), a polarity without a reset.
  (9) `isSvName` in every name box: the reserved words are the generator's
  whole list, 249 (`small`, `table`, `checker` are among them). Two lessons. A
  wall that refuses a key must leave a way to TAKE IT AWAY (the empty value,
  the default) on a file that has it, and the row must be open there (the
  review found three that had none: a nested sequence's `count`; a hand-written
  `pullup` on an input was drawn as a statement, without a reset, and a
  polarity without a reset sat behind the section's early return). A rule
  "this key has no use" is about a STATE, so every cascade that reaches the
  state needs it: `removeAgent` took the default step out of a virtual
  sequence and left its test's count (review, reproduced). A repair is asked
  of the composed case too: in a block whose tests start no default sequence
  the "unread" count is the one its parent's bench sends — no "Remove" there,
  and the MUTATIONS that drop the count take `composedChild` too (the first cut
  asked only the finding: selecting a library sequence in a block changed its
  parent's stimulus from 20 items to 100). From the same review: **the DUT's
  clock port is a function of three keys** — next to a reset LIST and with
  `dut.clock` at its default it follows the clock's `name`, else it is
  `dut.clock` — so `addResetDomain`, `resetAsList` and `collapseResets` moved a
  named clock to another port of the DUT, exit 0 on both sides
  (`keepClockPort`; scenario 27 (9) reads the port in the generated tb_top): a
  gesture that changes the SHAPE of a key is checked for what the shape
  decides elsewhere. `removeClockDomain` never leaves a `source: dut` clock as
  `dut.clock` or first under a single reset. A constraint needs a random field
  (never an output, never next to `randomize: false`), refused from both sides.
  And a
  rule about a key that "does nothing" has a short life: the generator either
  uses it or refuses it — keep such a rule one function and one finding, so
  that turning it round is small.

- **The side bar's Actions section (D35, Dec 2026)**: `actionList`
  (`src/webview/actionlist.ts`, pure, `test:actionlist`) is the ONE list of what
  can be done with a selection — the section draws it, the palette (R17) lists
  it; do not put such a button back into `inspector-view.ts`, or the palette
  offers it twice and the reasons diverge. Every row that cannot be pressed has a
  REASON that says what to do first (the suite refuses an empty one). Whatever is
  done to the ONE selected object is there too — `gestures` (open, flip, collapse,
  go to source: a `Move`, carried out by `doMove` in the panel and relayed by
  `relayMove` from the side bar; a new one goes into both) and `remove`; Properties
  keeps only what belongs to one row or one entry (⟲, "Add sequence…", "Delete
  sequence x"). `deleteTarget` and `renameTarget` take the
  configuration as an argument: read from the panel's render context they threw in
  the diagram, which renders no panel (F2 and the context menu, until the palette was
  opened once) — nothing `main.ts` calls may read `ctx` of `inspector-view.ts`. Both sections are one bundle and one provider class
  (`SidebarViewProvider`), told apart by the element in the page; `propsView` in
  `activate` posts to both and remembers the last `select/reveal`, because a
  section opened after the selection was made got none in its snapshot. The ▷ of
  "Generate testbench" is in the title bar of Actions. The harness has the two in
  its side column (`?only=side`; `?only=inspector` is Properties alone), and
  `npm run shots` does NOT build: run `npm run build` first or the figures show
  the previous labels. The labels say "Add …" because there is no "Add component"
  heading above them any more.

- **"Open the configuration"** (Dec 2026; `configurationRow` in
  `src/webview/actionlist.ts`, `configurationFile` / `sectionStart` in
  `src/genstate.ts`): one rule for Actions, palette and context menu. The Env's file
  is named after the BENCH, not `dut.name` (a selftest has none), and a composition
  holds its blocks' `_env_cfg` files too: the name is taken from the one
  `_base_test.svh`. The file is looked up in the manifest, so an agent not saved yet
  is "not generated", and a per-file editor whose document is not the active
  configuration is refused (the manifest is another bench's).
- **The Properties panel is rebuilt under the user's hands** (Dec 2026, the
  validation): leaving a field sends the edit, `config/full` comes back a moment
  later and `renderInspector` replaces every element — the field just clicked
  lost the focus and the text typed in it, and a button replaced between press
  and release got no click. `src/webview/panelfocus.ts` holds the answer
  (`controlKeys` pure, `test:inspector`): a control is found again by its
  entry (`data-path`) or heading and by label, never by position; typed and unsent text is carried over and still sent on leaving
  (a value set by a script raises no `change`); the redraw waits for the end of
  a press or an open list; only while the document has the focus. A new row goes
  through `tbPropRow` (`.prop-row` / `.prop-label`) and a new per-item heading is
  a `node`, or its fields cannot be told apart. Only a browser shows any
  of it: drive the real `dist/properties.js` with real mouse events.
- **Which object the side bar is about is ONE rule** (`subjectOf`,
  `src/webview/actionlist.ts`, `test:actionlist`): Properties' sticky header and
  the line above the actions. In the testbench WHICH components it is about is
  `tbTargets`: the selected ones, or the Env or agent whose INSIDE is shown with nothing
  selected — a click on it in Verification Hierarchy does exactly that, and
  the panel described the testbench (the Env was left out of the first fix). Do not filter the scene by the selection anew. A new kind of selectable thing gets its case there,
  not an `h3` in the panel. Two mix-ups it brought out: a net is selected by its
  bare name and an own pin by `<port>.x` — stripping the prefix took a wire for the
  port it is named after — and `netOfPin` answered for a BLOCK with the first of
  its wires (a "Net" section and "Create probe" on that net).
- **A coverage collector's badge is its own file's** (`classify`,
  `src/genstate.ts`): the manifest lists `<agent>_cov.svh` under the agent, so
  the collector's box stayed bare next to a "U" agent and read as generated.
- **"I changed it, I saved it, no badge"** (Dec 2026, the validation; FIVE rounds).
  Three were defects of the memory behind the M: "Generate testbench" awaited the
  "Show Files" notification, which hides by itself and never answers; the BUTTON,
  unlike the command, recorded nothing; and with no record the badge kept silent, on
  purpose ("never lies") — a bench generated in a terminal, or before the fix, got
  nothing and nothing said why. The memory is GONE: `quick-uvm status` says which
  files a generation would change (`changedFiles`, `src/genstate.ts`; its text is
  locked by scenario 28 of `test:e2e`), asked in the background when the saved
  configuration, a composed block's or a generated file changes. Do not bring a
  record back. The fourth was WHERE the user looks: a click on an agent in
  Verification Hierarchy opens its INSIDE, where no block had a badge; the root and
  the per-file editor (the file's default one) had none either. `boxGenState` answers
  for every level (a block inside an agent by ITS files, `agentPart`: marking all of
  them with the agent's state put an M on the driver for an edited sequence), `pushStatus` (`src/extension.ts`) reaches both surfaces, and the
  header's chip says `M generate` everywhere. Rules: a state that depends on something
  the user cannot see must say so or not depend on it; "it does not appear" is walked
  in a real window, by the user's own steps, before the first fix, not after the
  second; test a gesture through the way the user presses (`test:genstate` activates
  the whole extension over a stub of `vscode` and sends the button's message).
- **`quick-uvm describe` is `manifest`, `resolve` and `status` in one start**
  (`src/describe-service.ts`, Jan 2027; `test:host`, scenario 28 of `test:e2e`). Four
  rules. (1) The three commands stay, for a quick-uvm without it ("No such command") and
  for a `describe` that crashes: one part may still have an answer. A REFUSED
  configuration is an answer, and is not asked three times more. (2) The answer is
  shared by what it was about (`savedKey`, the output folder, the generator), and the
  part about the generated files holds only for the folder as it was BEFORE quick-uvm
  looked at it: a file written meanwhile is asked about again, and an answer with an
  `unreadable` file is not kept (a lock leaves no new modification time). (3) Only the ACTIVE
  configuration is asked this way; the output folder is not another file's bench. (4) A
  new question about the saved files goes into `describe`, not into a fourth process.
  A stub of quick-uvm in a test answers `describe` too, if only with "No such command".
- **Every gesture that changes the drawing and not the YAML is a step of Ctrl+Z**
  (Dec 2026, the validation): a toggle goes through `changeDrawing`
  (`src/webview/main.ts`), its value through `drawstate.ts` (`test:drawstate`) — a
  new toggle is a `DrawValue` kind, never a mirror write and a `post` of its own.
  Several blocks at once are ONE step. The filter rules are left out on purpose.
- **What is published is a closed list** (`files` in `package.json`, `test:package`;
  Dec 2026): with the old `.vscodeignore`, the first package would have carried every
  local, untracked file — the session notes included. A file opened at run time is added
  there. **quick-uvm is not on PyPI**: no text may say `pip install quick-uvm` (whoever
  registers the name would be installed); the one command is `PIP_SPEC`
  (`src/requirements.ts`, `test:requirements`), behind the "Install" button of
  `src/install.ts`. It takes `INSTALL_GENERATOR` (1.13.0, D40), not the minimum
  (`MIN_GENERATOR`): raise it, and the README's command, once `test:e2e` passes on a
  newer release. **pyslang 11 and 12** are both supported: slang 12 declares a net
  for `input logic clk`, so a kind test on a symbol names both kinds. The first steps
  of the README were walked in a VS Code with nothing installed — do it again after
  changing them.
- **One signal is one shared PIN, not one `net`** (`forksOf` / `drawForks`,
  `src/webview/schematic.ts`, `test:router`): both view families draw their
  junction dots through it; the verification view had none.
- **`validNodeKeys` answers for every view a user can arrange**: a leaf's inside
  view (ports only) has no schematic scene, and each model load moved its placed
  ports to the orphans (seen in the user's sidecar, no gesture reported it).
- **A message that SETS the diagram's selection says it back** (`postSelection`, in
  `select/reveal` and `tb/navigate`): the host passes what the diagram reports on to
  the side bar, and the LAST report wins. A click on `taste_sb` in Verification
  Hierarchy sent `view/show` (selection cleared, reported empty), then `tb/navigate`
  (selected, not reported): lit in the diagram, "testbench" in Properties, for every
  component row since the tree exists. Only a real window shows it — the harness has
  no host.
- **The clock's port is checked against the DUT, like the reset's** (`clock-no-port`,
  `dutClockPorts` in `src/quickuvm.ts` = the generator's `dut_clock_ports`; `test:configcheck`):
  renaming a domain and going back to a single clock left `dut.clock: sysclk` on a DUT
  whose port is `clk`, exit 0 and no word (quick-uvm's DUT stub HAS the port; the real
  one does not elaborate), and the panel had no row to put it right. A single clock has no
  name to edit: its "DUT port" row (`setDutClock`, `editClock` `op: port`) chooses among the
  DUT's pins; under a list the domain's Name is that port. A gesture that carries a name
  into a key that means an RTL port asks the model whether the port exists.
- **A new element on an ARRANGED testbench level is placed by `placeNew`**
  (`src/webview/tbschematic.ts`, `test:tblayout`), never where ELK says: ELK draws in
  its own frame and gives every element without a seed the top row, so the tutorial's
  two scoreboards and its second collector were all pinned at ONE position, each hiding
  the one before (Dec 2026). The YAML, the tree and every suite were right; only a
  screenshot, and a click that selected another block, showed it. The column is ELK's,
  moved as its nearest known neighbour was; the row starts at the element it is wired
  to; nothing known is moved. The design views have their own guard (`freeSpot`).
- **A wire carries the `data-id` of the component it leaves from** (its net:
  `agent:jb` on the `ap` wire). A pass over `[data-id]` that decorates BLOCKS
  must leave out `[data-edge]` — the "U" badge of `jb` was drawn a second time at
  the start of its wire — and a corner badge sits on the block's own rectangle
  (`badgeBox`), not on the group, whose extent includes the port labels.
- **The tests in the tree and in the diagram** (D37, Dec 2026): `testStart`
  (`src/teststart.ts`) is the ONE place that knows what a test starts; the tree's
  description, the frame, the stimulus block, Properties and the menu all ask it, and
  scenario 29 of `test:e2e` compares it with the generated classes. It copies the
  precedence of `test.svh.j2` / `subsystem_test_start`: when the generator changes it,
  that scenario fails first. Rules: the shown test is display state (`shownTests` in the
  webview, by configuration), never a YAML key; the frame is DERIVED from the Env and
  the sequence (`testFrame`), so a new gesture on it moves its members; `.test-back`
  has no `data-id` (it would get a second badge), `.test-head` has it; the stimulus has
  ONE id whatever the sequence, or each test would lose the user's arrangement; on an
  arranged level it is placed by `placeStimulus`, beside the Env, never by ELK, and so
  that the frame does not cover the DUT. Every message that can change the shown test
  must move a selected test with it (`config/full` did not: the diagram drew the new
  test and Properties described the old one, seen only in a real window). A
  composition's manifest has the tests under `aggregate`: `withTestOwners` gives each
  its owner where the manifest is read, or a test there has no badge, no lens and no
  "Regenerate". From the review: a VIP agent's role is in its MANIFEST (`vipKey` in
  `childConfigs`; unread, `assumes` says so), a block composed twice has its name before
  its classes' (`blockPrefix`), the tab of a frame of the user's around the Env lay
  under the test's title (`testFrame` takes the user's frames), and a `test:` id is no
  block: a gesture on blocks goes through `blocksOf`, or it moves nothing and writes
  the id into the sidecar. The interfaces' names are at the DUT's end of the wires
  (`dedupeEdgeLabels`): at the Env's they lay across the test's border.
- **What a walk of the checklist in a REAL window found** (Dec 2026,
  `docs/validation-2026-12.md`): six defects no suite could show. (1) "The diagram
  shows only what could be read" was a promise nobody kept: a section of the wrong
  shape made `buildTbScene` throw and the canvas went blank — `readableConfig`
  (`src/quickuvm.ts`, `test:tbscene`) leaves out what cannot be drawn; a new list in
  the configuration is added there. (2) An instance's `params` are only what an
  instantiation can set (`isLocalParam`, `svmodel.py`): a localparam in the list went
  into a subenv's `params:`. (3) What lies UNDER a wire cannot be pressed: the flags are
  drawn after the wires (`drawTb`), because a flipped flag's wire runs across it. (4)
  Every view of the side bar's container needs an `initialSize`: one without it gets
  VS Code's default weight, 20 times the others'. (5) The tree and the diagram state
  one rule for the DUT (`hasDut`), in two files. (6) A note under a control is asked of
  the rule that refuses, never written as a constant.
- **`src/refusals.ts` holds the rules a gesture used to walk into without a
  word** (the walk of Dec 2026): one pure function each, returning a
  structured problem, shared by the mutation, the finding and the panel. A new
  rule of that kind goes there, with a case in `findingMessage` (l10n), in
  `decosFromFindings`, and a legal neighbour in the test. What is not obvious:
  (1) a PASSIVE bus agent is an error whatever
  tests are generated: `set_sequencer(null)` is a UVM error in every test, although
  quick-uvm 1.12.0 generates the bench (1.13.0 refuses it). (2) `constraintDoubt` is not a parser: it stays
  silent wherever a name may come from elsewhere (imports, a user type, a
  macro, `.`, `::`, a call), and it stays a warning, because a marked section
  may declare the name. (3) A class is hidden by a member of
  the class it is NAMED in: which names are taken depends on who uses it, so ask
  `nameProblems`, not a list. (4) A
  waiver is dropped only for the ports THIS edit takes into use
  (`takenIntoUse`); one that was wrong before is the finding's. (5) The
  failure gate of `test:yamlops` is the last thing in the file: tests added
  after it could fail with exit 0.
- **The host's message routing has a suite now** (`test:host`, Dec 2026): the
  parser and quick-uvm are node programs of a temporary workspace, so a flow
  that crosses `extension.ts`, a service and a command is tested in seconds. A
  new command, or an action of a second surface, gets its case there. Rules it
  holds: (1) quick-uvm reads the disk, so whatever runs it for the user goes
  through `saveBench` (the configuration and its blocks, at any depth). (2)
  After a failed spawn Node still fires `close`: whoever has spoken at `error`
  must not speak again there; on Windows a missing Python is usually the
  Store's alias, which STARTS and exits with 9009 (`NO_PYTHON`). (3)
  `asRelativePath` puts the folder's name in front as soon as two folders are
  open: pass `false` for a path that is stored and read back from the first
  folder. (4) A guard that compares a field with the new value must run before
  the field is assigned (`retarget` never moved its watcher). (5) A
  scoreboard's box is found by its ordinal (`scoreboardOfNode`), never by its
  label: `sb:x` and `xsb:x` can both exist, and a rename moves up the `#n` ids
  after it.
- **A width is asked of `portWidth`, never read as `width ?? 1`**
  (`src/quickuvm.ts`, Dec 2026): next to a built-in `type:` an unwritten width
  is one wire in quick-uvm 1.12.0 and the type's size in 1.13.0, and both are
  supported (a user may upgrade between two generations).
  There the width is UNKNOWN (null): no rule says anything, the gestures WRITE
  it (`width: 1` included, which elsewhere is the default and is left out),
  and the panel asks for a bin (`binsAdvised`). A package's type with no width
  is one wire in both, so it is known. Where two releases differ, write the
  key that makes them agree.
- **The bench's own clock and reset have one wall, `netsGuarded`**
  (`src/yamlops.ts`): `idleResetPort`, `portRefusals` (`dut-clock`,
  `reset-held`), `clocksWithoutHalf` and `lateDrives`, each also a finding. A mutation that
  touches agents, their role, a port's `randomize` or a clock returns through
  it. It refuses only what the edit adds, and takes `composedChild`: in a
  block another bench composes, another block may drive the reset, and "Wire
  connections" makes agents passive there. A new bench-only rule goes into the
  list in `src/config.ts` that decides whether to ask if the file is composed.
- **A guard compares the SET of reasons, not the first one**
  (`newBusAgentProblem`): a rule that returns only the first wall makes the
  repair of that wall look like the introduction of the next.
- **The names a generated class has already are ONE rule** (`nameProblems`,
  `src/membernames.ts`; D40, 31 Dec 2026): the wall of the mutations
  (`namesGuarded`), the reasons in the input boxes and the finding `name-taken`.
  Scenario 30 of `test:e2e` holds its four lists AND its answers to the generator's,
  legal neighbours included: a new place where a name is used gets its row there. What
  a probe of 56 000 configurations taught: (1) the same name is taken or free by who
  USES it: a sequence `status` starts from a sequence and not from a test; a port
  `compare` is refused only on the agent whose item a scoreboard compares, and with no
  scoreboard declared that is the first agent (quick-uvm generates one). (2) The order
  of declaration counts: outputs, inputs, inouts; a port hides the type of a port BELOW
  it, and the field macros name the enumerations once more, below all of them. (3)
  Files of one name, the reserved words and the probe's nets are other rules
  (`isSvName`, `sequenceNameBlocker`, `proposeProbe`), and quick-uvm says the rest at
  load. (4) A new mutation that writes a name, a port, a role or a layout returns
  through `namesGuarded`; a removal does not (the finding says what it leaves). (5) A
  shape an OLDER supported quick-uvm generates is a warning there and an error from
  the release that refuses it (`generatorAtLeast(1, 13)`; unknown = the minimum).
  From its review: (6) a FOLD of guarded mutations judges states nobody will see
  (`addScoreboardKeeping` refused a file for a problem it already had): the folds use
  the `…Raw` edits and ask once, of the result; an input box previews what the gesture
  WRITES, monitor and kept entries included. (7) What this file cannot tell (whether a
  VIP's agent sends) is not counted, so nothing is claimed about it. (8) Each rule of
  `netsGuarded` has more ways in than the clock's own fields: an agent moved to another
  domain, a domain removed, a DUT set, all return through `lateGuarded`.
- **What quick-uvm said is kept with WHAT IT WAS ABOUT, never with the
  document's dirty flag** (`savedKey`, `src/benchfiles.ts`; `test:host`, Dec
  2026): the manifest and `resolve` read the DISK, and "the document is dirty,
  so the disk has not moved" is false for a save typed over before its 200 ms
  debounce: the badges, the ghosts and "Generate This Item" stayed one save
  behind, or for good. The key is the hash of the saved bytes of every file
  read (the configuration, its blocks at any depth, the VIP manifests), with
  the generator's version. Refusals are kept too (a refused file is repaired
  by typing); a quick-uvm that did NOT RUN is not an answer and is not kept,
  or an install would change nothing. A user's own generation asks again. A
  new file quick-uvm reads for an answer is added to `savedKey`. (2) A gesture
  that saves and then generates asks for its file list AFTER the save
  (`Generator.generateItem`, `GenStateService.plan`): made before, `--only`
  rewrote the shared files so that they named an agent whose files nobody
  wrote, exit 0 and "generated". Files of other elements that are not there =
  the whole bench. (3) `asRelativePath` counts from the INNERMOST workspace
  folder and `quickuvm.configFile` is read from the FIRST; a stub that answers
  more simply than VS Code hides that. (4) Paths of configurations are
  compared normalised, case-folded on Windows and macOS (`openDoc`). (5) A
  rename is a move (`renameInView`, below).
- **`composedChild` moves a rule, it does not switch it off** (review, 30 Dec
  2026): "another block may drive this reset" and "a composition runs in the
  finest unit of its blocks" were written as reasons to say nothing in a
  composed block. The second is false (both generators refuse clocked blocks
  of different units, so a period of one unit hangs there too; only a
  COMBINATIONAL block generates no clock), and the first is true only where a
  `connections:` entry feeds the port, which nobody looked at: "Wire
  connections" made the reset's agent passive and the DUT was never reset,
  without a word. An exemption for a composed block needs the check that takes
  its place on the TOP, where the blocks and the connections are both known
  (`idleBlockResets`, `clocksWithoutHalf` with `blocks`; `src/refusals.ts`,
  `src/quickuvm.ts`), and a gesture that writes several files asks it of the
  result it is about to write (`planWireEdits`, `WirePlan.idleResets`). With
  it: a problem is "new" when neither the index nor the name had it before (a
  rename changes one, a removal the other); `portWidth` is unknown only for a
  built-in type of SEVERAL bits (`widthDisputed`); a written width and a type
  are compared by one rule (`typeWidthClash`, the generator's
  `_take_type_width`), and since each can refuse the other, removing the type
  must always stay possible; the names an enumeration's value may meet depend
  on the layout (`enumTakenNames`: every class of a flat bench, but with a
  package per agent only the classes the environment's and the tests' packages
  NAME), so a list of "generated classes" is wrong in both directions: probe
  it name by name, the legal ones included.
- **A rename MOVES what the layout file keeps, and one function does it on
  both sides** (`renameInView` / `renameView`, `src/webview/drawstate.ts`,
  `test:drawstate`; the message `layout/renamed`): copied, the seat stayed
  under the old id and the next `sbd` was drawn exactly on the renamed one,
  for ever (a `tb:` view is never invalidated). A new key that is kept per
  block goes into `renameInView`. An agent is renamed inside the Env and its interface
  wire is drawn at the testbench level only: `renameInViews` moves that too, and
  `settleLevels` asks EVERY level of the configuration whether the YAML took a rename
  back, not the one on screen (undone from the testbench level, the wire lost its
  route). A move has three consequences a copy hid:
  the undo steps of the view name dead ids, on EVERY surface
  (`layout/full.renamed`); the YAML's own undo gives the old id back and must
  take the seat along (`settleRenames`, which decides what ONE render moves: a
  rename back to the previous name looks like that undo, both were applied,
  and the second emptied the block with its notes, so the rename the user
  asked for is the only move of its render; and an undo is guessed only when
  the old id was not drawn before and nothing is kept under it: a guess never
  writes over); and another surface that drew the new id first sends a place
  it FOUND, which must not win over the file's (`layout/snapshot.found`). A
  deleted component keeps its seat on purpose, for that same undo, so a
  newcomer whose seat somebody else has by now is placed anew (`takenSeats`).
  (2) **`quick-uvm status` calls a file edited by hand outside its sections
  "to change" as well**: before another element's file is written because of
  it, a SHARED file must be about to change too (`leftBehind`,
  `src/genstate.ts`); that is what makes the bench inconsistent. (3) A cache
  key says when an answer is old, not when to ask: every file added to
  `savedKey` that is no `*.quickuvm.yaml` of the workspace must also be in
  `unwatchedFiles`, and a setting the answers depend on calls
  `config.refresh()`, never only the parser. (4) **"Nothing under the old id"
  does not say whose the entry under the new one is**: a rename said twice, a
  dead block's leftovers, or this block's own from before a change by hand. The
  move keeps it; only the wire ROUTES of a taken name are dropped, earlier, on
  the host, when the name is free and the mutation is known to work
  (`forgetRoutes`). The first cut dropped the inside level and the frames too,
  and deleted the user's notes (review). Another surface is told (`taken`)
  and holds the ids until they are drawn: its old rename away from that name would
  read the new block as an undo. It does not FORGET that rename: the YAML may be
  undone past both, and the seat and the notes go back then.
- **A press on a row VS Code keeps stuck at the top of a scrolled tree selects
  it and does NOT run its command** (sticky scroll; Jan 2027, found by driving
  a real window: "the first click only selects"). `src/rowopener.ts` opens the
  row on a selection that no command follows; a selection made by our own
  `reveal` must go through `RowOpener.reveal`, or the diagram's selection
  opens the row it came from. A new tree whose parents have a command gets one.
  A fold, and lists that open on a double click, are no press on the row; a stuck
  row ALREADY selected gives no event at all (left, and said in the changelog).
  In a browser script, `scrollIntoView` puts a row UNDER the stuck ones: press
  what `elementFromPoint` says, or the script finds a defect of its own.
- **`block:` on a composition's own agent has one rule, `agentBlockProblem`**
  (`src/refusals.ts`, Jan 2027): the mutation (`setAgentBlock`), the "Runs on" row,
  the Signals view's rows and drops and the finding `agent-block-refused` ask it, and
  scenario 21 (3d) asks quick-uvm the same, next to a legal neighbour. Three answers:
  a problem, null, and UNDEFINED where this cannot be told (the block was not read, as
  in a file's own editor, or is refused for itself; the agent is a VIP's). Unknown is
  never a refusal; the surface says that it was not read (`blockRead`: an empty file
  was not). Taking the key away is never refused, and a value under an anchor other
  keys take goes to the first of them (`handAnchorOver`). `config/full` is built in ONE
  place for the panel and the side bar (`configFull`, `src/extension.ts`): the side bar
  had its own three lists of fields, without the blocks, and there the row refused
  nothing while the harness, which IS the panel, showed it right (review). A repair is
  offered only where the file is then accepted: `clock:` next to a block that cannot
  take the agent is the block's finding. Of a VIP's agent, `drive_skew` is read with
  the manifest (`ref_drive_skew` under `vipKey`), so one too late for the block's clock
  is a problem like the others. A VIP's agent whose interface takes a reset, on a block without one, is in
  the VIP's manifest: the host asks at the gesture (`editAgentBlock`), nothing says it
  by hand. A row of the tree that means a block has `SignalNode.block` ("" = the
  top's), which decides what a drop writes: not its label, a block can be called `clk`.

- **`knobs:`, the declared configuration fields, have one rule, `knobProblems`**
  (`src/knobs.ts`, no `yaml` import; Jan 2027; `test:knobs`, scenario 31 of `test:e2e`):
  the mutations (through `namesGuarded`, so every mutation that writes a name asks it),
  the finding `knob-refused` and the panel. 25 500 random files were judged by it and by
  quick-uvm; no legal one was refused. What that taught: (1) **it wants the values as
  quick-uvm reads them**: `asRead` (`src/yamlread.ts`), never `doc.toJS()`. `on`, `010`,
  `1e3` and a number of 64 bits are something else in YAML 1.2 and in JavaScript;
  `parseQuvm`, `configOf` and the host's `current` go through it, so a new reader of a
  configuration does too. (2) A document that will be WRITTEN is parsed with
  `KEEP_NUMBERS`: the library prints a number's value, so any gesture turned
  18446744073709551615 into another number. (3) Who declares is who can change: a
  block's fields are in the block's file, a VIP's in its manifest (`blocks`, the host's
  `childConfigs`); what was not read is in `knobView().unread` and nothing is refused
  there. A mutation that names an agent, a block or a test takes `blocks` for that. (4) A
  field, an agent or a block that is renamed or removed moves its addresses
  (`moveAddresses`: `tests[].knobs` and the `knob.` keys of `regress.runs[].plusargs`); a
  run left with no plusarg goes, since quick-uvm refuses it. An agent called `env` by hand
  has no address: `env.x` is the environment's (`moveContainer`). The tests of a bench that
  COMPOSES this file are in another file and are not touched. (5) A new type or range is
  REFUSED while a test or a run holds a value outside it: which value is meant is the
  user's to say. (6) `assertKnob` besides the "introduced" guard: a problem's key does not
  hold the value, so one bad value replaced by another was no new problem. (7) The
  version is `declaresKnobs` (1.14): without it nothing is added, what is there can still be
  changed and taken away, and `knobs-version` is the only finding. **The editor**
  (`tbKnobs` / `tbTestKnobs`, `editKnob` / `editTestKnob`): (8) a value travels and is
  written as the text that was typed, never as a number. (9) An input box judges the whole
  configuration with the edit in it (`withFields`, `knobRefused`), so the box and the
  mutation cannot disagree; a check of the one field alone misses the values of the tests
  and the names of the generated classes. (10) The blocks are known for the ACTIVE
  configuration only (`blocksOf`): a file's own editor passes none, and everything of
  theirs is unknown there. (11) After a rename the message says where the old WORD is in
  the code the user wrote (`src/handwritten.ts`), not that it is the field; with nothing
  generated it says nothing. (12) An edit is made by name: two fields of one name, and an
  agent called `env` or `test`, have no rows until one is renamed or removed (`nth` says
  which one the "×" is on). A `knobs:` that holds something else than a list is refused, not
  written over. **From its review** (three reviewers; each reproduced first, each with a
  test that fails on the version before): (13) a repair is judged by the part it writes.
  `knobProblemAt` takes the reasons and the values an edit is about; asked of the whole
  field, a list with two bad values could not be repaired one at a time, and asked of the
  whole file by the field's NAME, another agent's `idle` refused the rename of this one.
  `newKnobProblem` is told what a rename moved (`KnobRename`), or the old problem under the
  new name reads as new. (14) **Gestures arrive faster than the panel is redrawn**: leaving a
  field with a click on a button sends two edits, and both were computed on the old text
  (`inTurn` in `src/config.ts` is the one queue, for every `apply`); an edit that follows a
  rename still says the old name (`calledNow`, `src/actions.ts`; until when: (19)).
  So an edit of a list says
  what it adds, sets or drops, never the whole list its surface saw (`KnobPatch`). (15) A
  file with a merge key has no finding, and that holds for a file of ANOTHER bench too: a
  block is read with `blockConfig`, which marks it `partial`, never with `parseQuvm`. (16)
  The host knows the blocks and the mutations need them: `apply` runs every mutation inside
  `withBlocks(childConfigs)`, so a new mutation does not have to ask for them; one that adds
  a block or a VIP is given that one's fields as well. (17) What a field no longer takes
  (`knobNarrowed`: a width, a type, a value renamed or removed) is said where another bench
  composes the file, like a changed address. (18) Without `declaresKnobs` a message must not
  advise `knob.<address>` either: that version refuses it. **From the check after it**: (19)
  a memory needs an END. The renames were followed for ever, so the "×" of an old address
  typed again by hand took the value of the NEW one away. The panel says which names it
  showed (`renames` / `seen`), only later renames are followed, and never away from a name
  that the file, or this test, has. An operation whose `value` is a NAME (`default` of an
  enumeration) is translated like a label. (20) "Cannot be told" is asked of the KEY, not
  of the file: one `<<:` on another agent switched the whole wall off, and a merge inside a
  merge counted as "may have `knobs:`". A gesture judges the document that quick-uvm gets
  (`foldMerges`; 9000 random files with merge keys read as its loader reads them, and no
  gesture on a legal one wrote a refused one), and `mergedInto` says whether a key really
  comes that way. `foldMerges` is for judging only: never write its document. (21) A rule
  probed on a flat and on a packaged bench says nothing of a COMPOSITION, whose packages are
  others: a shape rule gets its third row in scenario 31. (22) An input box that calls a
  rule itself is outside `apply`: it needs `withBlocks` of its own. (23) **With a merge key
  a removal is an addition**: the last entry of a test's own `knobs:` taken away, and the
  key with it, the merged one came in its place, values and all. `dropKey` leaves the key
  empty there; a value is looked for in what quick-uvm gets, and taken away where it stands
  (`valueHolders`); and a removal is judged like any gesture (`removalGuarded`). A "+" that
  would be refused says so before its questions (`mergedWhy`, which the panel can ask, and
  `knobAddBlocker`, which needs the text: an anchored entry another key takes). What
  `flat` reads under a `<<`, `asRead` must convert too: it did not, and `017` (15 to
  quick-uvm) was 17 there, a legal width refused and another number shown. **From the
  review of that** (2 Jan 2027, seven defects, each with a test that fails on the version
  before): (24) a document that is folded loses the anchors that stood under a `<<`, and an
  alias elsewhere then threw inside `configOf`, which answers `{}`: no problem before, none
  after, every wall down. `foldMerges` resolves the aliases first; a reader that answers
  "empty" for what it cannot read switches off the walls that ask it. (25) A blocker asked before
  the questions must know every refusal that does not depend on the answers: a list or a
  text in a test's `knobs:` (`assertTestValues`, which the mutation asks too: it wrote over
  them), a YAML error, a container where every name is refused (`noKnobAt`). (26) The
  panel's view is flattened like the judgement is (`flatKnob`): read raw, a legal field that
  takes its type through a merge was "not valid: quick-uvm refuses it". (27) In the
  results, a row that names four fields of many names one that separates the rows AND one
  that separates failed from passed: ranked by "varies most", the cause was the field left
  out. (28) A number of things is no identity: two logs that each lacked another line had
  as many fields and were one configuration, with "-1 other fields" in the report.
  **From the check of those repairs** (twelve findings, four of them new faults): (29) **what
  a view shows, the gestures must find.** With the view flattened and the mutations reading
  the raw entry, the "×" of one field removed its twin, and the values of a merged
  enumeration had rows on which every edit failed: `holderOf` / `ownEnum` read a name, a
  default and an enumeration through the merge. But an edit writes no more than it needs: a
  `<<` inside `enum:` stays, with what it links to, unless one of ITS values goes (the first
  cut wrote all of them out at every edit, and refused one where the anchor was used).
  Another TYPE beside a merged one cannot be written (`mergedType`, before the questions).
  (30) A comparison of before and after reads both the same way: only "after" was flattened,
  and an old fault was the new field's. (31) The library refuses to read more than 100
  aliases ("Excessive alias count"): a reader that gives up there must not be the one that
  decides that nothing is wrong (`ALIASES`, 10 000 here; nested ones multiply, so what has
  no end is still refused at once). (32) A test that waits a fixed time for a gesture that
  starts quick-uvm fails on a loaded machine: wait for its answer.

- **What a walk of the `knobs:` editor in a real window found** (2 Jan 2027, VS Code driven
  by script on a busy two-core machine; none of it showed in a suite): (1) **every question
  of a gesture goes through `askInput` / `askPick`** (`src/ask.ts`, `test:host`), never
  through `showInputBox` / `showQuickPick`. A box that closes with its answer gives the
  focus back to the webview twice, the second time some 50 ms later, and a question opened
  in between closed by itself: a cancelled gesture, without a word. A stub of `vscode` needs
  `createInputBox` / `createQuickPick` (`scripts/ask-stub.mjs`). (2) The panel is redrawn
  while a field is being used: what is selected is carried over too (`HeldFocus.all`), and a
  number field does not say what is selected in it, only `document.getSelection()` does. A
  header button replaced between press and release still gets its click. (3) Right after
  a click into the panel VS Code still takes Ctrl+A for the text editor's (it looks for the
  focus every 250 ms): the whole YAML was selected there and the value typed next replaced
  the file. A field keeps that key for itself (`fieldKeys`). (4) A message for the user never holds the `yaml`
  library's words: a mutation is run through `runMutation`, which says first what is wrong
  in the FILE (`brokenFile`; asked in `serialize` alone it missed every edit that reads the
  file before it writes), and a reader goes through `readable`, never `doc.toJS()`, where an
  alias without its anchor is an empty value: one of those emptied every surface. (5) An error that quick-uvm gave is about the files as they WERE:
  it leaves Problems when `savedKey`, taken BEFORE the run, changes; and only the first
  line of a refusal is about this file. (6) A notification is cut to one line
  unless it has a button; what must be read in full gets one (`sayWithCode`). (7) In a
  script that drives the window, a press needs the button's place measured at that moment:
  the panel scrolls to what was added. (8) `until` of the
  stub gives up without an error: a test asserts what it waited for.

## Current phase

Phases 0–2 are closed: 0 (backend validation), 1 (extension skeleton + the
symbol view; ticked interactively on common_cells, `examples-bender/`),
2 (the QuickUVM configuration: the overlay from the YAML through
`ConfigService`, the actions
`setDut`/`createAgentFromPins`/`createAgentFromIface`/`ignorePort` through
`WorkspaceEdit` with pure mutations in `src/yamlops.ts`, model↔YAML
validations with a width quick-fix, the side inspector, "Generate testbench"
with the `python -c` fallback; validated with `npm run test:e2e` and ticked
interactively in the Extension Development Host). Phase 3 is in progress: the
schematic view from `views` is implemented read-only (Jul 2026) — the pure
scene in `src/webview/scene.ts` (child nodes with parameters, the generate
fold `g_ch[0..2].u_ch` with expanding/re-folding, edges from the nets with
dedup over the folds, labels for `render=label`, select/const/nc/concat
annotations, interface edges), layout and drawing in
`src/webview/schematic.ts`, full navigation (the mode derived from the
selection in the hierarchy — no Symbol/Schematic switch, D24; double-click =
enter the block — the schematic if there is one, the source at leaves;
Ctrl+double-click = the source anywhere; the breadcrumb, the command
`quickuvm.openSchematicView`, diagram→hierarchy synchronization), an extended
protocol (`view/show.mode`, `nav/drill.mode`); tests in `npm run test:scene`,
interactive validation in `scripts/harness.html`.
Drag + sidecar are implemented (Jul 2026): the positions/folds/flips are
persisted in `.vscode/quickuvm-architect.yaml` (pure mutations in
`src/sidecarops.ts`, `npm run test:sidecar`; the host service `src/sidecar.ts`
with atomic writing, a watcher and graceful invalidation with the restoring of
the orphans; the messages
`layout/full`/`layout/snapshot`/`fold/toggled`/`node/flipped` from docs/05;
the camera is session state, not project state — the first opening of a view
is always fitted into the window, docs/04); the edges of ALL the schematic
views are routed with the project's own A* grid router in `routeEdges`
(`src/webview/schematic.ts`, `src/webview/router.ts`, `npm run test:router`;
halo + text obstacles on the pin labels; a naive fallback for each edge
without a path) — ELK gives only the positions, and the world on the grid is
universal (docs/04). On recompilation, the user's positions become seeds for
interactive ELK: the known nodes stay exactly in place, only the new elements
get positions, inserted in context; the seeds are total or absent (D21, Jul
2026) — drag-end persists the snapshot of the whole view (`layout/snapshot`),
the rendering of an arranged view pins the elements without a seed, and
`layout/full` is sent before `model/full` at `ready`; "Re-arrange all"
(the ⟲ button, `relayout/request`) is the only path to a total re-layout. The
pins sit on the grid by construction (`FIXED_POS` ports, the first centre at
+40, pitch 24 (PIN_PITCH), dimensions multiples of 8 — an aligned pin = a
straight wire, docs/04), and the blocks support H/V flipping (the pin slots
are reassigned, not mirrored; the H/V keys + the inspector; `node/flipped` →
sidecar). The world on the grid is universal: all the positions, the boundary
flags included (movable, keys `<port>.x`), are rounded to the grid at every
render (docs/04). Interactive ELK for new elements + "Re-arrange all" (⟲) are
implemented. The libavoid vs. own router decision is closed — D20 (the own
router, with re-evaluation conditions in the journal). The level 4 override
(wire↔label per net) is implemented (Jul 2026): a click on the route or on the
net's label → the Net section of the inspector with "Show as label"/"Show as
wire"; the `net/render` message, persistence in the sidecar under
`nets.<net>.render` only on a deviation from the model's suggestion, graceful
invalidation with `kind: net`; level 1 (style) is postponed — there is a
single routing style. `createSubenv` is implemented (Jul 2026): the "Create
subenv" button in the inspector on the blocks selected in the schematic view
(the folds are expanded into their members), a multi-select confirmation, the
missing block configs are created as a skeleton + a heuristic dut; the
`createSubenvs` mutation in yamlops (sanitized SV names, `params` integers
only — the schema requires `dict[str,int]`, `layout: packaged` ensured on the
top); mind the H1 constraints of QuickUVM (HEAD, Jul 2026): the children with
a clock are accepted as of the M1 slice if they are single-clock with at most
one reset, `params` require `parameters:` declared in the block's agent
(docs/03); scenario 3 of `test:e2e` covers the composition, a child with a
clock included.
**Phase 3 is CLOSED** (Jul 2026, the criterion ticked on common_cells —
docs/06). **Phase 3b is in progress** — slice 1 (the read-only verification
view) is implemented as a **level-based model** (D24): the flat per-level
scene `TbScene` with `focus`+`breadcrumb` in `src/webview/tbscene.ts`; every
block = a UML box (a stereotype + text compartments with the internal
structure), a double-click on a block with `drill` descends one level (`""`
testbench → `env` → `agent:X`), with boundary flags for the connections that
cross the level. **The direction of the ports is visible** (Jul 2026): all the
edges have an arrow at the end (the sense of the data → source = output,
target = input), and the boundary flags show their direction through the
orientation of the tip — `dir` deduced from the edges in `buildTbScene` (`in`
= source only → the tip pointing inwards; `out` = target only → the tip
pointing outwards; `inout` = both → a flattened hexagon, the fusion of the
two tips). Thus `<if>` on an active agent = a hexagon (the driver drives + the
monitor samples), on a passive agent = `in` (sampling only); `<ap>` = `out`,
`<sqr>` = `in`. The monitor's `if` port sits on the EAST (like the driver's,
the DUT's side) — otherwise the wire `if→monitor` went around the monitor (4
bends/430px → 2/182px). The TB root = DUT + Env (D24); the DUT is drawn when
`dut.name` exists AND it is verified directly — a leaf config OR a hybrid:
`hasDut = dut.name && (no subenvs || has agents)`; it is omitted on the PURE
subsystems (subenvs without agents), where `dut.name` is only the packaging
container (`buildTbScene` in `src/webview/tbscene.ts`). NOTE 1.0 — the hybrid
(subenvs + agents of its own) is LEGAL (boundary agents H2): the hybrid branch
of `hasDut` draws a VALID config now; the hard diagnostic was removed (see the
updated pitfall in the composition section). Flat layout+drawing in
`src/webview/tbschematic.ts`
(ELK layered, FIXED_POS ports on the grid, the shared A* router with the nodes
as obstacles; isolated from the RTL `schematic.ts`). Navigation: `tb/focus`
(webview→host, drill/breadcrumb) + `tb/navigate` (host→webview, reveal from
the tree), synchronization on the identity `<focus>|<block>`. The
`config/full` message, `ViewMode: "tb"`, the key `tb:<config-path>` (the
sidecar invalidation does NOT touch the `tb:` views), the command
`quickuvm.openVerificationView`.
**Drag + positions in the TB view are implemented** (Jul 2026): the same
drag/sidecar/seeds/D21/camera/⟲ mechanics as the RTL schematic view, keyed
**per level** — `layoutKey()` returns `viewId` for RTL and
`tb:<config>|<focus>` for TB, because the node ids repeat between the agent
levels (`u.sequencer` at `agent:cmd` and `agent:rsp`) and would collide under
a common key. `layoutTb` receives `seeds` (interactive ELK, like
`layoutSchematic`), `renderTb` forces the seeds + pins the elements without a
seed (D21 total, the boundary flags included). The `TbPlaced` ports are now
**relative** to the node's origin (the anchor = `n.x + offset`), so the wires
follow the block on drag without a re-layout; `drawTbEdges` is reusable for
the live re-routing. The drag handles are polymorphic (`dragChild`/`dragReroute`/
`dragEachPos`/`dragSelector` branch on `state.mode`; RTL unchanged).
**Flip in TB** (Jul 2026): on **blocks**, H swaps the sides of the ports
(west↔east), V reverses the order on each side (like RTL, through `flipPorts`
in `tbschematic.ts`; `toggleFlip` uses `layoutKey()`; the H/V keys + buttons
in the inspector). On **boundary flags**, H does a **LOCAL horizontal
flip** (`TbBPlaced.flipH`, consumed by `drawBoundary`+`anchor`): it mirrors
the shape around its own centre AND moves the anchor to the opposite side of
the flag, BUT **does not change its ELK position/side** (so
`FIRST/LAST_SEPARATE` stays satisfied — no throw). On an `inout` flag (a
symmetric hexagon) the shape does not change, but the anchor jumps from one
tip to the other — useful: it chooses which connection comes out straight
(e.g. `<if>` at agent level: unflipped → `driver→if` straight and
`if→monitor` with a bend; flipped → the reverse). On a directional flag, the
mirroring + moving the anchor to the outer side produce a bend (the block is
always on the inner side) — a purely local, reversible flip (D24, the user's
explicit request). V makes no sense on a flag (a single connection). **Why
ONLY local, not a move to the opposite side** (probed empirically,
`scripts/_probe-flip*.mjs`): ELK layered fixes the side of a directional flag
by the direction of the edge (source→first layer/left, target→last
layer/right) and **ignores a seed on the opposite side** — even WITHOUT
`layerConstraint` (`<ap>`, a target, seeded at x=8 → ELK keeps it at x=792). A
flip that changed the ELK side would require `FIRST_SEPARATE` with an incoming
edge (or the reverse) → ELK **throws** (`UnsupportedConfigurationException`)
and `renderTb` used to fail SILENTLY. That is why the flip is local (pure
post-layout geometry, no ELK).
**`inout` flag + seeds**: an INOUT flag satisfies NEITHER of the constraints →
it gets NO `layerConstraint` (ELK places it in the middle; as a bonus, the
`if→monitor` detour disappears, and `monitor.if` returns to the WEST).
`renderTb` catches any throw from `layoutTb` (a banner, not a silent failure).
The arrow of the edges is `markerUnits: "userSpaceOnUse"` (a fixed size, not
scaled with the wire's thickness — otherwise the thick interface wire inflated
it, and on hover it shrank). The harness supports `mode=tb` (it injects
`config/full` + persists snapshot/`node/flipped` in `sessionStorage`).
**The DESIGN unification (D24) is implemented** (Jul 2026): the RTL view no
longer has a Symbol/Schematic switch — the mode is derived from the node
selected in the hierarchy. The Design Hierarchy tree has a **synthetic "top
module" root** (`src/tree.ts`, `InstanceNode.inst` optional, `contextValue`
`top-root` vs `instance`) immediately above the top: a click on "top module" →
the **symbol** of the top (`openSymbolView`, mode `symbol`); a click on any
named node → its internal **schematic** (`openSchematicView`). A LEAF has no
interconnect: the webview draws it from the inside — its ports as boundary
flags around an empty interior, the header saying "ports only"
(`buildLeafScene`, `leafInside` in `renderHeader`). It does NOT fall back to
the symbol, as it first did: the symbol is the module from outside, which the
TREE shows only on its "top module" root (the inspector's "Open symbol" on a
selected block and the "Open Symbol View" command still show any
instance's). Nothing that NAVIGATES may decide between the
two with `hasSchematic` ("has child instances"): the "Design" button of the
verification view did, and brought a user back from a leaf DUT's inside view
to its symbol (`designReturn` in `src/webview/navfind.ts` hands the mode back
as it was left; `test:navfind`). The design view is remembered at EVERY
entry into the verification view (`rememberDesignView`: the header button, a
`view/show` from the host, the history) — remembered only at the button, the
Verification Hierarchy's clicks led "Design" to the top's symbol. The sidebar's `properties.ts` reads a leaf's
`schematic` as `symbol` on purpose, for the pin list only. A "Set top module" button on
the root (inline `$(gear)` + context menu + a link in the welcome view).
`nav/drill` carries `mode` so that the host can tell the top's symbol (reveal
on the synthetic root) from its schematic (reveal on the instance's node):
`panel.ts` keeps `currentMode`, `revealInstance` in `extension.ts` chooses the
root only for `mode==="symbol" && viewId===tops[0]`.
A pitfall resolved at review: `model/full` does NOT send `nav/drill` at the
first opening (the host sends an explicit `view/show` right after anyway — a
`nav/drill` would race it and pin the host on the top); it sends it only at
the recompilation that deletes the current view (when NO `view/show` comes).
The sidebar has two sections: **Design Hierarchy**
(the RTL tree, `src/tree.ts`) and **Verification Hierarchy** (the tree of the
TB environment derived from the config, the pure `src/tbtree-build.ts` +
`src/tbtree.ts`); the ids of the verification tree coincide with those of the
TB diagram (both from `buildTbScene`), so the tree↔diagram navigation is
symmetric with no mapping (the command `quickuvm.revealTbComponent`, the
message `select/reveal`). **Slice 2 (editing) is implemented**: adding (a
palette in the inspector), **deleting** and **editing the properties** (Jul
2026). Pure mutations in `src/yamlops.ts`: `removeScoreboard`/`removeCoverage`/
`removeVirtualSequence` (leaves, idempotent on a missing target — a no-op =
unchanged text, like `addCoverage`), `removeAgent` (a cascade: the agent's
coverage, the scoreboards with `source`/`monitor`==agent — the whole
scoreboard is deleted, it is not degraded —, the vseq steps that use it + the
sequences left empty; `subenv_scoreboards` has endpoints `<subenv>.<AGENT>` —
names qualified with a subenv prefix, which refer to agents of the CHILD
configs (other files), not to the bare agents of the current config, so
`removeAgent` (which compares bare names) rightly does not touch it) and
`setScoreboardField` (a generic field; the default value is deleted —
`match=in_order` or empty; **cascade**: an empty monitor → single-stream
deletes `match`+`match_key`, `match=in_order` deletes `match_key`; it does NOT
force flow, so the hand-written style stays). The emptied blocks are cleaned
up through `pruneEmptySeq`/`pruneEmptyMap` (like `writeIgnored`). Host actions
in `src/actions.ts`: `deleteComponent` (a **modal** confirmation
`showWarningMessage {modal:true}`; for an agent, `detail` summarizes the
cascade through `agentCascade` — the sequence disappears only if ALL its steps
are the agent's, otherwise "a step in X") and `editScoreboard` (**inline**
editing: the value comes from the inspector, `max_latency`→`Number`). ID→name
in the inspector: `tbsb`→`sb.name` (looked up by label), `tbcov`→the agent in
`cov:<agent>`, `tbagent`→the label, `tbvsqr`→one Delete button per
`virtual_sequences[]`. The property editor (`tbScoreboardEditor`): `<select>`
source/monitor (the monitor excludes the source)/match (disabled without a
monitor), `<input>` match_key (disabled unless it is out_of_order)/max_latency;
`ActionKind` `deleteComponent`/`editScoreboard` (protocol.ts). Validated in
`scripts/harness.html?mode=tb` (the correct messages on scoreboard/coverage/agent/
vseq). **Invariants hardened at the adversarial review** (do not reintroduce
the regression): (1) a delete without a target returns the ORIGINAL text
byte-identical (not `doc.toString`), otherwise a no-op would re-serialize and
delete hand-written empty containers (`scoreboards: []`) → a phantom
WorkspaceEdit; `removeNamedFromSeq` returns a `bool`, the caller
short-circuits to `text`. (2) `removeAgent` cleans ONLY the containers that
THIS operation emptied (`covChanged`/`sbChanged`/`vseqChanged`), and a vseq
disappears only if steps were actually taken out of it (`stepsRemoved > 0`) —
a pre-existing `body: []` stays, consistent with what `agentCascade` promises
in the modal. (3) `setScoreboardField` REFUSES the emptying of `source`
(mandatory, A2). (4) In the editor, the Source `<select>` excludes the current
monitor (and vice versa), as at add. (5) The `tbsb` branch of the inspector is
restricted to `id.startsWith("sb:")` — the cross-block `xsb:` nodes
(`subenv_scoreboards`) have another source and have no editor/delete yet. (6)
Deleting also has a **keyboard gesture** (`Delete`/`Backspace` on the selected
TB node → the same `deleteTarget` + modal confirmation as the button); the
`keydown` handler (on `window`) short-circuits if `e.target` is
`INPUT`/`SELECT`/`TEXTAREA`/contenteditable — otherwise `f`/`h`/`Delete` typed
in the inspector's fields (match_key, max_latency) would command the diagram
instead of reaching the field. (7) A **context menu** in the TB view
(`contextmenu` on the canvas): a right-click on a component → Open (if it has
`drill`) / Flip H / Flip V / Delete (marked `danger`); on `vsqr` one entry per
sequence, on a flag only Flip H, on DUT/Env no Delete; on the background
`preventDefault` is NOT called (the default menu stays). It closes on Escape
(before the selection is cleared), on a `pointerdown` outside (a listener on
`window` in the **capture** phase, so that it precedes the canvas's handlers)
and on zoom. A right-click on an element OUTSIDE the selection selects it (the
editors' convention). `deleteTarget` is the single source of the id→name
resolution for the button, the key AND the menu (they cannot diverge).
**Slice 3 is in progress** — **the whitebox probe (K2) is implemented** (Jul
2026): you select a net in the schematic view → "Create probe" in Actions (D35; it was in the Net
section), which sends `createProbe {net}`; all the deduction lives in the **pure**
module `src/probe.ts` (`proposeProbe` — it resolves the DUT instance from the
MODULE name in the YAML, computes the XMR path relative to it and derives the
width correctly; `test:probe`, 15 tests on the real model). The refusals
replicate exactly what the generator rejects (see the pitfalls above). The
mutations `addProbe`/`removeProbe` in yamlops (`probes` is a top-level list,
it is cleaned up when empty — it is NOT like `analysis`); deleting the probes
is in the TB view (the `probes` node aggregates them, so one button per probe,
as for `vsqr`).
**The derived composition is implemented** (Jul 2026): `deriveConnections` in
the pure module `src/compose.ts` (`test:compose`) turns the inter-block nets
of the schematic view (a net without a `<port>.X` endpoint, one output → one+
inputs across subenvs) into `connections`, with the direction from `port.dir`
and the width from the model; the gesture "Wire connections from design"
(`wireConnections`) writes `connections` through `addConnections` AND
automatically makes the agents of the destination blocks passive
(`setAgentActive(false)`) — an ATOMIC `WorkspaceEdit` over several files (the
top + the child configs); when a child has no agent yet, it warns. `test:e2e`
scenario 6 proves the chain + that an active agent is refused and the flip
repairs it.
"Compose into parent bench" (`composeIntoParent` → the pure
`parentComposition` + `createSubenv`) is implemented (one level, from the
child; ≥2 blocks). **Slice 4 is implemented** (Jul 2026): `QuvmConfigEditor`
(`src/customeditor.ts`) is the DEFAULT editor of `*.quickuvm.yaml`
(`customEditors` `priority: default` in package.json) — you open the file →
the TB diagram, with the native text fallback. TB is config-driven (`renderTb`
does not touch `state.model` — verified; the header omits the "Design" button
without a model), so it is rendered from the document's text; the layout goes
through the SHARED sidecar (`tb:<path>`), the editing gestures apply to the
DOCUMENT. The key refactor: the `TbEditTarget` interface
(`current`/`configUri`/`apply`) — `ConfigService` satisfies it (the ACTIVE
config), `DocumentEditTarget` (in customeditor.ts) implements it (the open
document), and the TB editing gestures in `actions.ts` take
`cfg: TbEditTarget = this.config` → THE SAME methods (with their QuickPicks)
work on either target, zero duplication. `diagramHtml` (in `panel.ts`) is the
shared webview HTML. Any text change → `config/full` → re-render (no loop).
Validated in the harness with `?nomodel=1`.
**Phase 3b is CLOSED** (16 Jul 2026): the user went through the whole
tutorial `docs/tutorial-yapp-buffer.md` in the Extension Development Host —
the closure criterion (an environment with ≥2 agents + a two-stream
scoreboard + coverage, built and re-arranged entirely graphically, a readable
YAML, a clean `generate`) is ticked. **The MVP is validated.**
After the closure a **hardening pass over the test net** was run (16 Jul
2026): the regressions PROVEN real that had no guard got tests through
extractions-to-pure — `src/filelistops.ts` (.f quoting + the outputDir
exclusion + `resolveLocPath`; `test:filelist`), `src/heuristics.ts` (the name
regexes, `_ni/_bi` included; `test:heuristics`), `src/configcheck.ts` (the
core of the model↔YAML validations: `checkConfig` returns structured findings,
config.ts only maps them onto Diagnostic with l10n — D19; `test:configcheck`),
`subenvName`/`subenvMapping`/`planWireEdits` in `src/compose.ts` (the
rel→subenv mapping with the exclusion of the ambiguous ones + the plan of the
multi-file edit with folding per shared file; `test:compose`), `edgeObstacles`
in `schematic.ts` (the obstacles from the labels: PIN_PITCH height + the
exclusion of the wire pins; `test:router`), `probeCoverageAllowed` in
`probe.ts` and `isComposedChild` in `yamlops.ts` (it compares the paths
NORMALIZED — the old `includes(fsPath)` missed the case differences on
Windows). At the same time: the two raw NUL bytes in `yamlops.ts` (separators
of dedup keys) became escaped `\0` sequences — a raw NUL makes ripgrep treat
the file as BINARY and silently excludes it from searches.
**Sprint R10–R11 (docs/08) is implemented** (Oct 2026): the temporary-wire
gesture — creation from a port's hotspot into empty canvas, connection with
legality before the drop — on the pure module `src/webview/wiring.ts`
(`test:wiring`), the `addAgentPorts` mutation + `addPinsToAgent` action; see
the pitfall above and docs/05.
**R12 (docs/08) is implemented** (Oct 2026): designer assistance — the proposal
strip over the canvas (interfaces and pin groups without an agent, unwired
subsystems, the inferred ghosts materialised through `materializeAnalysis`);
`src/proposals.ts` + `test:proposals`, the `applyProposals` action.
**R14 (docs/08) is implemented** (Oct 2026): in-place rename (F2 / title
double-click / context menu) with the cascading mutations `renameAgent` /
`renameScoreboard` / `renameSubenv` (`test:yamlops`) and the `renameComponent`
action.
**R13 (docs/08) is implemented** (Oct 2026): inline widgets on the TB boxes
(`active` on agents, `match`/`latency` on two-stream scoreboards) through the
existing `editAgent`/`editScoreboard` actions; `TbNode.widgets` in
`test:tbscene`.
**R15 (docs/08) is implemented** (Oct 2026): the "what will this generate"
hover card (YAML entry, owned files from the manifest, ●/U/M state, open
generated code / YAML beside); `card/request` / `card/full`, the
`openGeneratedCode` action, `ownedFilesFor` in `test:genstate`.
**R17 (docs/08) is implemented** (Oct 2026): the contextual action palette
(Ctrl+Space / Ctrl+/ / the "Actions" header button) — the legal actions for the
selection, recent first; `rankPalette` / `pushRecent` in `test:navfind`.
**R19 (docs/08) is implemented** (Oct 2026): the YAML diff preview before a
destructive or multi-file gesture (`quickuvm.previewEdits` = ask / always /
never; `src/preview.ts` + `test:preview`, `src/previewdiff.ts`,
`TbEditTarget.readText`).
**R11's composition half is implemented** (Oct 2026): the connections wire
between `sub:` boxes (`sub-port` origin in `test:wiring`, `singleConnection`
in `test:compose`, the `addConnection` action through `applyWirePlan`).
**R18 (docs/08) is implemented** (Oct 2026): a TB block collapsed to its
header (`C`, `node/collapsed`), an RTL view's nc / ignored pins hidden
(`Ctrl+H`, `view/pins`, `pruneNcPins` in `test:scene`), the hover preview of a
composed child (`config/full.children`); `setCollapsed` / `setHidePins` in
`test:sidecar`, the collapsed height in `test:tblayout`.
**R16 (docs/08) is implemented** (Oct 2026): the Declared / Common / More options
inspector — provenance per field (`fieldGroups` + the schema defaults in
`src/inspector.ts`, `test:inspector`), bold when off the default, ⟲ removes the
key, dimmed placeholders for the generator's defaults.
**R20 (docs/08) is implemented** (Oct 2026): the generated code next to the
diagram — the selection lights the element's lines in the visible generated
editors, `quickuvm.codeFollowsSelection` docks its primary file beside, a
CodeLens per generated file leads back to the verification view (inferred
elements flagged), `quickuvm.traceabilityReport`; `src/trace.ts` +
`test:trace`, `src/trace-service.ts`.
**The reset mapping was corrected** (Nov 2026, D25): the tutorial bench generated
cleanly and did not elaborate. `setDut` now writes `reset: {external: true}`
(derived), old configs get the `reset-undriven` error with its repair, and
`test:e2e` lints every generated top; see the pitfall above. "MVP validated"
means validated against the generator — a simulator compile is the user's. The
tutorial bench WAS then compiled and simulated (Xcelium 25.09-s002, 21 Nov
2026): it elaborates and, with the stub-predictor scoreboard removed, runs to
`$finish` with 0 errors; the old shape reproduces `*E,CUVUNF`. The table, and
the generator-side fix (arcadie-cracan/QuickUVM#119, released in quick-uvm
**1.2.0** on 21 Nov 2026 — 1.1.0 and older do not have it), are in
`docs/upstream-quickuvm-reset-undriven.md`. Architect still writes
`external: true` (explicit, the same on every generator); since the 1.4.0
minimum (D29), `reset-undriven` reports only the shapes the generator refuses (an
explicit `external: false` nobody backs, a `reset_port` next to an undeclared
`dut.reset`) and a `dut.reset` the DUT does not have (Dec 2026).
**Sprint R6–R9 (docs/08) is implemented** (Nov 2026): level of detail on zoom
(`lodFor` / `titleUpscale` in `test:navfind`, `quickuvm.lodZoomThreshold`),
marquee modifiers + align / distribute / straighten (`src/webview/arrange.ts`,
`test:arrange`, `quickuvm.lassoMode: direction`), the invalid-config banner
with "Open as text" and the empty states that name the next action
(`quvmParseError` in `test:yamlops`, `config/full.parseError`,
`quickuvm.openConfigAsText` / `openConfigAsDiagram`), multi-selection editing
in the inspector (`multiGroups` in `test:inspector`, the `editAgents` /
`editScoreboards` actions).
**R21 (docs/08) is implemented** (Nov 2026; decision D26): secondary notation
— frames (member lists with derived boxes, `Shift+G`), sticky notes (`N`) and
node colours as VIEW annotations in the sidecar; `src/webview/annotations.ts`
+ `test:annotations`, `setAnnotations` / `cleanFrames` / `cleanNotes` in
`test:sidecar`, the `view/annotations` message.
**R22 (docs/08) is implemented** (Nov 2026): the matrix editor — agents x
scoreboards / coverage and block outputs x block inputs as an overlay table
whose cells send the existing host actions; `src/webview/matrix.ts` +
`test:matrix`, the `removeConnection` action.
**R23 (docs/08) is implemented** (Nov 2026): per-view filter rules (hide /
dim / show / colour x kind x name pattern) as presentation over the same
scene, with a header chip while any rule exists; `src/webview/filters.ts` +
`test:filters`, `setFilters` in `test:sidecar`, the `view/filters` message.
**R24 (docs/08) is implemented** (Nov 2026): "New Testbench…" with three
templates (agent per interface / per clock domain / composition from the
sub-blocks) as folds of the existing mutations, and the Signals tree view with
drag-and-drop of agents onto clock / reset domains; `src/templates.ts` +
`test:templates`, `src/signals.ts` + `test:signals`, scenario 16 of
`test:e2e`, the `newTestbench` action and the `assignDomain` host flow. The
QuickPick flow and the tree's drag-and-drop still need a manual pass in the
Extension Development Host.
**R25 (docs/08) is implemented as a first slice** (Nov 2026): the last
regression's results READ from `<outputDir>/out` and shown on the verification
view — error / warning counts and severity colour on the blocks, coverage
figures on the collectors and the DUT, the runs' verdicts in the header, a
results report; `src/results.ts` + `test:results` (22 tests on real Xcelium
logs), `src/results-service.ts`, the `results/full` message, the commands
`quickuvm.refreshResults` / `showResults` / `hideResults`. The watcher, the
commands and the report need a manual pass in the Extension Development Host
against a real `make regress`.
**Level 3 of the routing overrides is implemented** (Nov 2026, decision D27):
wires dragged by hand in the schematic views and on every level of the
verification view — a segment, a corner / junction, a pin stub lifted into a
jog — stored per edge as a skeleton anchored to the pins, dormant when it no
longer fits, reset from the context menu / the inspector / ⟲;
`src/webview/wireroute.ts` + `test:wireroute` (45 tests), the `D27:` tests of
`test:sidecar`, the `edge/override` and `relay/resetRoute` messages. Verified
in `scripts/harness.html` with scripted pointer events, and **validated by the
user in the Extension Development Host** (21 Nov 2026): the gestures and the
cursor shapes in both view families, the sidebar's "Reset route" (the relay
through the host), ⟲ with its undo, and the refresh of a second surface (the
panel and a per-file editor on the same level).
**The sequence-library editor (D28) and the "Candy Lovers" tutorial series are
implemented** (Nov 2026): three parts — 1 (the jelly-bean taster: one agent,
enums and constraints, the sequence library, a single-stream scoreboard, a
coverage model with a cross, a test that runs a nested sequence, the C
predictor, an exercise on the configuration object), 2 (two tasters: two agents, a virtual sequence, a scoreboard and a
collector per stream) and 3 (the taster with registers: a bus agent, a
hand-written register model, the adapter and the driver's read data as marked
sections) — `docs/tutorial-candy-lovers*.md`, fixtures under `examples-candy/`,
`test:e2e` scenario 18, the figures under `docs/tutorial-shots/candy/`,
`backend/tests/test_candy_fixtures.py`, `npm run sim:candy`. The benches
generate, and they were simulated by hand (Xcelium 25.09, on 1.3.0, on the
1.4.0 + QuickUVM#147 candidate, on the 1.6.0, the 1.7.0, the 1.8.0, the 1.9.0 and the 1.10.0 candidate; the record is in
the series' index). Every step of the three parts was done in a VS Code window on
1 Jan 2027 (0.3.0 from its release, quick-uvm 1.13.0, by script): the listings and
file names held; what changed is in the index ("Before you start": a student installs
the released `.vsix`, and F5 is the developer's way).
The complete plan: `docs/06-plan-mvp.md`.
