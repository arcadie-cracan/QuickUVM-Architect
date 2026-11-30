// jelly_bean_taster — the fixture of the "Candy Lovers" tutorial series
// (docs/tutorial-candy-lovers.md), part 1.
//
// The DESIGN IDEA is Keisuke Shimizu's: the jelly-bean taster of ClueLogic's
// "UVM Tutorial for Candy Lovers" (https://cluelogic.com/), a device under test
// with no bus protocol to learn first — a recipe goes in, a verdict comes out.
// This file is an independent implementation written for QuickUVM Architect, not
// a copy of the tutorial's source: it has plain ports instead of an interface
// port (the generated testbench owns the interface), and a reset.
//
// Behaviour: on every clock the taster looks at the recipe on its inputs and, one
// clock later, shows its verdict:
//
//   - a SOUR CHOCOLATE bean is YUCKY;
//   - anything else is YUMMY (the colour and the sugar do not change the taste —
//     they are there to be covered, not to be checked);
//   - under reset the verdict is UNKNOWN.
//
// The encodings are the ones the tutorial's steps type into the agent's ports:
//
//   flavor      0 NO_FLAVOR   1 APPLE   2 BLUEBERRY   3 BUBBLE_GUM   4 CHOCOLATE
//   color       0 RED         1 GREEN   2 BLUE
//   taste       0 UNKNOWN     1 YUMMY   2 YUCKY

module jelly_bean_taster (
    input  logic       clk,
    input  logic       rst_n,
    // the recipe of one jelly bean
    input  logic [2:0] flavor,
    input  logic [1:0] color,
    input  logic       sugar_free,
    input  logic       sour,
    // the verdict on the recipe of the previous clock
    output logic [1:0] taste
);

  localparam logic [2:0] CHOCOLATE = 3'd4;

  localparam logic [1:0] UNKNOWN = 2'd0;
  localparam logic [1:0] YUMMY   = 2'd1;
  localparam logic [1:0] YUCKY   = 2'd2;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      taste <= UNKNOWN;
    end else if (flavor == CHOCOLATE && sour) begin
      taste <= YUCKY;
    end else begin
      taste <= YUMMY;
    end
  end

endmodule
