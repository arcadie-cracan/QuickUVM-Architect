"""The fixtures of the "Candy Lovers" tutorial series parse, and their models
have what the tutorials' steps rely on (docs/tutorial-candy-lovers*.md):
the pins an agent is made from, with their widths and directions, and the two
taster instances of the subsystem.
"""
import os

import jsonschema
import json
import pytest

from conftest import ROOT

import svmodel

CANDY = ROOT / "examples-candy"


def build(folder, sources, top):
    old = os.getcwd()
    os.chdir(CANDY / folder)
    try:
        return svmodel.build_model(sources, top=top)
    finally:
        os.chdir(old)


def ports(model, module):
    return [(p["name"], p["dir"], p["width"]) for p in model["modules"][module]["ports"]]


TASTER_PORTS = [
    ("clk", "in", 1),
    ("rst_n", "in", 1),
    ("flavor", "in", 3),
    ("color", "in", 2),
    ("sugar_free", "in", 1),
    ("sour", "in", 1),
    ("taste", "out", 2),
]


@pytest.fixture(scope="module")
def schema():
    with open(ROOT / "schema" / "project-model.schema.json", encoding="utf-8") as f:
        return json.load(f)


def test_the_taster_parses_with_the_pins_of_part_1(schema):
    model = build("taster", ["jelly_bean_taster.sv"], "jelly_bean_taster")
    jsonschema.validate(model, schema)
    assert model["tops"] == ["jelly_bean_taster"]
    assert ports(model, "jelly_bean_taster") == TASTER_PORTS
    assert [i["path"] for i in model["instances"]] == ["jelly_bean_taster"]


def test_the_subsystem_parses_with_two_tasters_and_two_pin_groups(schema):
    model = build(
        "subsystem",
        ["jelly_bean_taster.sv", "jelly_bean_taster_subsystem.sv"],
        "jelly_bean_taster_subsystem",
    )
    jsonschema.validate(model, schema)
    assert [i["path"] for i in model["instances"]] == [
        "jelly_bean_taster_subsystem",
        "jelly_bean_taster_subsystem.u_taster1",
        "jelly_bean_taster_subsystem.u_taster2",
    ]
    # each stream is the taster's five data pins, under its prefix
    data = [p for p in TASTER_PORTS if p[0] not in ("clk", "rst_n")]
    expected = [("clk", "in", 1), ("rst_n", "in", 1)] + [
        (f"jb{n}_{name}", direction, width)
        for n in (1, 2)
        for name, direction, width in data
    ]
    assert ports(model, "jelly_bean_taster_subsystem") == expected
    # ... and the tasters inside are the taster of part 1
    assert ports(model, "jelly_bean_taster") == TASTER_PORTS


def test_the_subsystems_copy_of_the_taster_is_the_taster():
    a = (CANDY / "taster" / "jelly_bean_taster.sv").read_text(encoding="utf-8")
    b = (CANDY / "subsystem" / "jelly_bean_taster.sv").read_text(encoding="utf-8")
    assert a.replace("\r\n", "\n") == b.replace("\r\n", "\n")


def test_the_register_taster_parses_with_the_pins_of_part_3(schema):
    model = build("registers", ["jelly_bean_reg_taster.sv"], "jelly_bean_reg_taster")
    jsonschema.validate(model, schema)
    assert ports(model, "jelly_bean_reg_taster") == [
        ("clk", "in", 1),
        ("rst_n", "in", 1),
        ("req", "in", 1),
        ("we", "in", 1),
        ("flavor", "in", 3),
        ("color", "in", 2),
        ("sugar_free", "in", 1),
        ("sour", "in", 1),
        ("taste", "out", 2),
    ]


def test_the_register_model_is_kept_out_of_the_design_sources():
    """`ral/taster_reg_pkg.sv` imports uvm_pkg: the folder's settings read the
    design from the top-level *.sv only, and nothing else there is SystemVerilog."""
    folder = CANDY / "registers"
    settings = json.loads((folder / ".vscode" / "settings.json").read_text(encoding="utf-8"))
    assert settings["quickuvm.sourceGlob"] == "*.sv"
    assert sorted(p.name for p in folder.glob("*.sv")) == ["jelly_bean_reg_taster.sv"]
    assert (folder / "ral" / "taster_reg_pkg.sv").read_text(encoding="utf-8").count("import uvm_pkg::*;") == 1
