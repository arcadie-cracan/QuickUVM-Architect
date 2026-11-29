// taster_reg_pkg — the register model of `jelly_bean_reg_taster`, and a sequence
// that uses it. HAND-WRITTEN UVM: this is the part of a register bench QuickUVM
// does not generate (its `register_model:` block names this package and its
// block; the adapter's skeleton, the predictor and their wiring are generated).
//
// It lives in `ral/`, outside the folder the extension reads the design from
// (`quickuvm.sourceGlob` in .vscode/settings.json): it imports `uvm_pkg`, which
// is not a design source. Compile it BEFORE the generated testbench package,
// which imports it.
//
// The register layout follows the register-abstraction post of ClueLogic's "UVM
// Tutorial for Candy Lovers" (Keisuke Shimizu, https://cluelogic.com/): a
// write-only RECIPE at address 0, a read-only TASTE at address 1. The code is
// written for this series.

package taster_reg_pkg;

  import uvm_pkg::*;
  `include "uvm_macros.svh"

  // RECIPE — address 0, write-only: the four fields of a jelly bean
  class recipe_reg extends uvm_reg;
    `uvm_object_utils(recipe_reg)

    rand uvm_reg_field flavor;
    rand uvm_reg_field color;
    rand uvm_reg_field sugar_free;
    rand uvm_reg_field sour;

    function new(string name = "recipe_reg");
      super.new(name, 7, UVM_NO_COVERAGE);
    endfunction

    virtual function void build();
      flavor     = uvm_reg_field::type_id::create("flavor");
      color      = uvm_reg_field::type_id::create("color");
      sugar_free = uvm_reg_field::type_id::create("sugar_free");
      sour       = uvm_reg_field::type_id::create("sour");
      //                   parent size lsb access volatile reset has_reset is_rand individually_accessible
      flavor.configure    (this,  3,   0,  "WO", 0,       0,    1,        1,      0);
      color.configure     (this,  2,   3,  "WO", 0,       0,    1,        1,      0);
      sugar_free.configure(this,  1,   5,  "WO", 0,       0,    1,        1,      0);
      sour.configure      (this,  1,   6,  "WO", 0,       0,    1,        1,      0);
    endfunction
  endclass

  // TASTE — address 1, read-only. Volatile: the design changes it when RECIPE is
  // written, so a read is never compared with the model's last known value.
  class taste_reg extends uvm_reg;
    `uvm_object_utils(taste_reg)

    uvm_reg_field taste;

    function new(string name = "taste_reg");
      super.new(name, 2, UVM_NO_COVERAGE);
    endfunction

    virtual function void build();
      taste = uvm_reg_field::type_id::create("taste");
      taste.configure(this, 2, 0, "RO", 1, 0, 1, 0, 0);
    endfunction
  endclass

  class taster_reg_block extends uvm_reg_block;
    `uvm_object_utils(taster_reg_block)

    rand recipe_reg recipe;
    taste_reg       taste;

    function new(string name = "taster_reg_block");
      super.new(name, UVM_NO_COVERAGE);
    endfunction

    // the generated base test calls build() and then lock_model()
    virtual function void build();
      recipe = recipe_reg::type_id::create("recipe");
      recipe.configure(this, null, "");
      recipe.build();
      taste = taste_reg::type_id::create("taste");
      taste.configure(this, null, "");
      taste.build();
      // one byte per address, base address 0
      default_map = create_map("default_map", 0, 1, UVM_LITTLE_ENDIAN);
      default_map.add_reg(recipe, 0, "WO");
      default_map.add_reg(taste, 1, "RO");
    endfunction
  endclass

  // Writes three recipes through the register model and reads the taste of each.
  class recipe_reg_seq extends uvm_reg_sequence #(uvm_sequence #(uvm_reg_item));
    `uvm_object_utils(recipe_reg_seq)

    function new(string name = "recipe_reg_seq");
      super.new(name);
    endfunction

    // {sour, sugar_free, color, flavor} -> the taste read back
    virtual task taste_of(taster_reg_block regs, uvm_reg_data_t recipe, uvm_reg_data_t expected);
      uvm_status_e   status;
      uvm_reg_data_t value;
      write_reg(regs.recipe, status, recipe);
      read_reg(regs.taste, status, value);
      if (value !== expected)
        `uvm_error("TASTE", $sformatf("recipe %07b tastes %0d, expected %0d", recipe, value, expected))
      else
        `uvm_info("TASTE", $sformatf("recipe %07b tastes %0d", recipe, value), UVM_LOW)
    endtask

    virtual task body();
      taster_reg_block regs;
      if (!$cast(regs, model))
        `uvm_fatal("RECIPE_SEQ", "the sequence's model is not a taster_reg_block")
      taste_of(regs, 7'b1_0_00_100, 2);  // sour chocolate: yucky
      taste_of(regs, 7'b0_0_01_001, 1);  // a green apple: yummy
      taste_of(regs, 7'b0_1_00_100, 1);  // sugar-free chocolate, not sour: yummy
    endtask
  endclass

endpackage
