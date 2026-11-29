// jelly_bean_reg_taster — the fixture of the "Candy Lovers" tutorial series
// (docs/tutorial-candy-lovers.md), part 3: the taster with two registers, so that
// a register model has something to describe.
//
// The idea — a RECIPE register that is written and a TASTE register that is read
// back — is the register-abstraction post of ClueLogic's "UVM Tutorial for Candy
// Lovers" (Keisuke Shimizu, https://cluelogic.com/). This file is an independent
// implementation written for QuickUVM Architect. Where the original adds a
// command with three values (no operation, read, write), this design has a
// request strobe and a write flag: the generated monitor can then publish the
// clocks that carry an access and nothing else (`emit_when: req`).
//
//   register   address   access   bits
//   RECIPE     0         write    [2:0] flavor, [4:3] color, [5] sugar_free, [6] sour
//   TASTE      1         read     [1:0] taste (0 unknown, 1 yummy, 2 yucky)
//
// There is no address input: RECIPE is the only register that can be written and
// TASTE the only one that can be read, so the write flag says which one is meant.
//
//   req && we    the recipe on the four data inputs is stored in RECIPE, and
//                TASTE takes the verdict on it (sour chocolate is yucky,
//                everything else is yummy);
//   req && !we   one clock later `taste` shows TASTE, for that clock;
//   otherwise    `taste` shows 0.

module jelly_bean_reg_taster (
    input  logic       clk,
    input  logic       rst_n,
    // one access per clock in which req is high
    input  logic       req,
    input  logic       we,
    // the write data: the recipe of one jelly bean
    input  logic [2:0] flavor,
    input  logic [1:0] color,
    input  logic       sugar_free,
    input  logic       sour,
    // the read data
    output logic [1:0] taste
);

  localparam logic [2:0] CHOCOLATE = 3'd4;

  localparam logic [1:0] UNKNOWN = 2'd0;
  localparam logic [1:0] YUMMY   = 2'd1;
  localparam logic [1:0] YUCKY   = 2'd2;

  // RECIPE
  logic [2:0] flavor_q;
  logic [1:0] color_q;
  logic       sugar_free_q;
  logic       sour_q;
  // TASTE
  logic [1:0] taste_q;

  always_ff @(posedge clk or negedge rst_n) begin
    if (!rst_n) begin
      flavor_q     <= '0;
      color_q      <= '0;
      sugar_free_q <= 1'b0;
      sour_q       <= 1'b0;
      taste_q      <= UNKNOWN;
      taste        <= UNKNOWN;
    end else begin
      taste <= UNKNOWN;
      if (req && we) begin
        flavor_q     <= flavor;
        color_q      <= color;
        sugar_free_q <= sugar_free;
        sour_q       <= sour;
        taste_q      <= (flavor == CHOCOLATE && sour) ? YUCKY : YUMMY;
      end else if (req) begin
        taste <= taste_q;
      end
    end
  end

endmodule
