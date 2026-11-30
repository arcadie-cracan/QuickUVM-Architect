// jelly_bean_taster_subsystem — the fixture of the "Candy Lovers" tutorial series
// (docs/tutorial-candy-lovers.md), part 2: two tasters side by side, so that two
// agents have something to coordinate.
//
// The idea of tasting two flavours at once — a "recipe" made of two streams of
// jelly beans — is the virtual-sequence post of ClueLogic's "UVM Tutorial for
// Candy Lovers" (Keisuke Shimizu, https://cluelogic.com/). This file is an
// independent implementation written for QuickUVM Architect.
//
// The two tasters share the clock and the reset and nothing else. Their ports
// carry the prefixes `jb1_` / `jb2_`: the two pin groups an agent is made from.
// `jelly_bean_taster.sv` next to this file is a copy of
// `../taster/jelly_bean_taster.sv` (`npm run test:e2e` keeps the two identical).

module jelly_bean_taster_subsystem (
    input  logic       clk,
    input  logic       rst_n,
    // the first stream of jelly beans
    input  logic [2:0] jb1_flavor,
    input  logic [1:0] jb1_color,
    input  logic       jb1_sugar_free,
    input  logic       jb1_sour,
    output logic [1:0] jb1_taste,
    // the second stream of jelly beans
    input  logic [2:0] jb2_flavor,
    input  logic [1:0] jb2_color,
    input  logic       jb2_sugar_free,
    input  logic       jb2_sour,
    output logic [1:0] jb2_taste
);

  jelly_bean_taster u_taster1 (
      .clk       (clk),
      .rst_n     (rst_n),
      .flavor    (jb1_flavor),
      .color     (jb1_color),
      .sugar_free(jb1_sugar_free),
      .sour      (jb1_sour),
      .taste     (jb1_taste)
  );

  jelly_bean_taster u_taster2 (
      .clk       (clk),
      .rst_n     (rst_n),
      .flavor    (jb2_flavor),
      .color     (jb2_color),
      .sugar_free(jb2_sugar_free),
      .sour      (jb2_sour),
      .taste     (jb2_taste)
  );

endmodule
