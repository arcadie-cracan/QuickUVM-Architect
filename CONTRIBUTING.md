# Working on QuickUVM Architect

The user's page is the [README](README.md). This one is for whoever builds, tests
or changes the extension. Read `docs/01-arhitectura.md` … `docs/06-plan-mvp.md`
before a larger change: the architectural decisions are made and motivated there,
and the pitfalls already paid for are in `CLAUDE.md`.

## The architecture in brief

```
Bender (file list + defines)
   └─> semantic backend: pyslang/slang (full elaboration)
          └─> JSON project model  (schema/project-model.schema.json)
                 └─> TypeScript extension host (tree view, commands, diagnostics)
                        └─> webview: SVG diagram over an ELK layout
                               └─> selection -> QuickUVM YAML edit (source of truth)
                                      └─> quick-uvm generate (VSCode task)
```

The design decisions and their motivations are in `docs/` (start with
`docs/01-arhitectura.md`); the journal of the decisions already taken is in
`docs/06-plan-mvp.md`.

## Build and run

```bash
npm install
npm run build                  # dist/extension.js + dist/webview.js + dist/properties.js
python -m pip install -r backend/requirements-dev.txt
python -m pytest backend/tests # the extractor's tests
```

Then F5 in VS Code (the configuration "Run the extension (examples/: demo_top
regression design)"): an Extension Development Host opens on `examples/`, with
`quickuvm.top=demo_top` preset. For a real Bender project there is the launch
configuration "Run the extension (Bender: common_cells)", which opens the clone in
`examples-bender/common_cells` (how to recreate it: `examples-bender/README.md`).
The whole setup on Windows is in [docs/setup-windows.md](docs/setup-windows.md).

The backend alone:

```bash
cd examples
python ../backend/svmodel.py adder.sv inverter.sv chan.sv soc_top.sv \
        --top demo_top -o model.json
```

`model.json` is exactly the structure the webview consumes.

## Tests

`npm run typecheck`, the `test:*` scripts of `package.json` (each is one Node
suite; `CLAUDE.md` says what each holds) and `python -m pytest backend/tests`.
`npm run test:e2e` runs the installed quick-uvm and is the slow one.

## Package

```bash
npm run package                # quickuvm-architect-<version>.vsix
```

What goes in is the closed list `files` of `package.json` (`npm run test:package`):
a file the extension needs at run time must be added there. A release also needs
its section in [CHANGELOG.md](CHANGELOG.md), and after a new version of a bundled
library its licence in `THIRD-PARTY-NOTICES.txt`.

## The name

Name displayed in the Marketplace: **QuickUVM Architect — SystemVerilog schematic
viewer & UVM testbench designer**; extension identifier:
`quickuvm-architect`; the technical namespace (commands, settings, views):
`quickuvm.*`; the command prefix in the VSCode palette: `QuickUVM Architect:`.
The name puts the user in the role of the verification architect: they study
the RTL structure (the symbol and schematic views) and design the architecture
of the UVM environment (the verification view). A sub-brand of QuickUVM — the
generator and its graphical editor, findable together. History: the project was
called QuickXray until Jul 2026 (the X-ray metaphor covered only the
visualization half); the renaming and the rejected alternatives:
docs/06-plan-mvp.md, decisions D11 and D17.

## Repository structure

| Path | Contents |
|---|---|
| `backend/svmodel.py` | the model extractor (pyslang), a CLI compatible with `.f` lists from Bender |
| `backend/tests/` | the extractor's pytest tests (the CLAUDE.md criteria, snapshot, schema validation) |
| `src/` | the TypeScript extension: `extension.ts` (orchestration), `backend.ts` (child process + diagnostics), `filelist.ts` (Bender/.f/glob), `tree.ts` (the hierarchy), `panel.ts` (webview), `model.ts`/`protocol.ts` (the contract), `webview/main.ts` (the ELK+SVG diagram) |
| `media/` | webview styles (VSCode theme variables) and the icon |
| `schema/project-model.schema.json` | the JSON schema of the project model — the backend↔UI contract |
| `docs/01-arhitectura.md` | the general architecture and the responsibilities of the components |
| `docs/02-model-de-proiect.md` | the project model: semantics, stable IDs, edge cases |
| `docs/03-mapare-quickuvm.md` | the formal mapping model → QuickUVM YAML |
| `docs/04-layout-si-rutare.md` | the layout strategy (ELK + user-owned positions), the sidecar format, the hierarchy of routing overrides |
| `docs/05-ui-si-protocol.md` | the views, the configuration UI flows, the extension↔webview message protocol |
| `docs/06-plan-mvp.md` | the phased plan, risks, the decision journal |
| `docs/07-plan-post-mvp.md` | post-MVP plan: generation feedback loop, schema parity, the inference gap |
| `docs/08-ux-inspiration.md` | UX research synthesis: the tools we can learn from, the directness diagnosis, 25 prioritized recommendations |
| `examples/` | the test design + the generated `model.json` |
| `docs/icon.svg` | the extension's icon; `media/icon.png` is rendered from it at 256 px |
| `CLAUDE.md` | conventions and context for the working sessions with Claude Code |
