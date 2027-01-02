# QuickUVM Architect

See a SystemVerilog design as an interactive diagram, and build its UVM testbench by
drawing on it. The extension writes the YAML configuration of
[QuickUVM](https://github.com/arcadie-cracan/QuickUVM), the testbench generator, and
runs it for you.

![The environment of a testbench: two agents, a virtual sequencer, two scoreboards and two coverage collectors](docs/tutorial-shots/candy/2-02-env.png)

## What it does

- **Shows the design.** The hierarchy, the symbol of a module and the schematic inside
  it, from a full elaboration of your sources: parameters, `generate`, interfaces and
  modports are resolved. Arrange the blocks and the wires as you like; the layout is
  kept in the workspace.
- **Builds the testbench on the diagram.** Choose the design under test, select pins or
  an interface to make an agent, draw wires to scoreboards and coverage collectors,
  add sequences, tests, clock and reset domains, probes, a register model, or compose
  the benches of several blocks into a subsystem. Configuration fields can be declared
  too, with a quick-uvm newer than the 1.13.0 installed below (from 1.14).
- **Keeps the YAML yours.** Each gesture is a small edit of the configuration file: undo
  works, comments stay, and you can edit the text by hand at any time.
- **Generates and checks.** "Generate testbench" runs QuickUVM. Mismatches between the
  design and the configuration appear on the diagram and in Problems, most with a fix.
  After a regression, the results are shown on the blocks.

![The symbol view of a module](docs/tutorial-shots/5-rtl-symbol.png)

## Requirements

- VS Code 1.90 or newer, and a trusted folder (the extension runs the Python named in
  the settings).
- Python 3.10 or newer, with two packages:

  ```
  python -m pip install "pyslang>=11.0,<13"
  python -m pip install "https://github.com/arcadie-cracan/QuickUVM/archive/refs/tags/v1.13.0.zip"
  ```

  `pyslang` reads the SystemVerilog sources. `quick-uvm` **1.10.0 or newer** generates
  the testbench; the design views work without it. It is not on PyPI, so install it from
  its release, as above. If one of them is missing, the extension says so and offers to
  install it.
- If Python is not started by `python` (often `python3` on Linux and macOS), or the
  packages are in a virtual environment, set `quickuvm.python` to it.
- Optional: [Bender](https://github.com/pulp-platform/bender), for projects that use it.
- To run the generated testbench, a simulator with UVM.

The extension is developed and tested on Windows.

## First steps

1. Open the folder with your SystemVerilog sources and choose **QuickUVM Architect** in
   the activity bar. The sources are taken from `Bender.yml`, from the file list named
   in `quickuvm.fileList`, or from all the `.sv` files of the folder.
2. In **Design Hierarchy**, press **Set Top Module** and type the name of the top.
3. Click the top module in the tree, then **Set as DUT** in **Actions**. This creates
   `<module>.quickuvm.yaml`.
4. Select pins in the diagram (a box around them, or Ctrl and a click) and press **Agent from
   selection**. **Verification Hierarchy** and the **Testbench** button show the bench
   as it grows.
5. Press **Generate testbench**. The files go to `tb/`.

Longer walks, with a design to try them on:
[a one-slot packet buffer](https://github.com/arcadie-cracan/QuickUVM-Architect/blob/main/docs/tutorial-yapp-buffer.md)
and
[the "Candy Lovers" series](https://github.com/arcadie-cracan/QuickUVM-Architect/blob/main/docs/tutorial-candy-lovers.md),
from one agent to a register model.

## Good to know

- The layout is kept in `.vscode/quickuvm-architect.yaml`: commit it to share your
  arrangement.
- Generating again keeps the code you wrote between the `pragma quickuvm custom` lines.
- The extension reads the configuration and the generated files. It does not run a
  simulator.
- All the settings are under `quickuvm.` in the VS Code settings.

## More

[Changes](CHANGELOG.md) ·
[Issues](https://github.com/arcadie-cracan/QuickUVM-Architect/issues) ·
[Working on the extension](CONTRIBUTING.md) · MIT licence; the licences of the bundled
libraries are in `THIRD-PARTY-NOTICES.txt`.
