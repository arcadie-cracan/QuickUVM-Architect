// The signal-name heuristics (pure, no vscode) — testable in Node
// (scripts/test-heuristics.mjs). The real pitfall (CLAUDE.md): the
// active-low suffixes include _ni/_bi (the PULP convention for active-low
// inputs, e.g. src_rst_ni) — narrowing the regex to _n|_b silently wrote
// reset_active_low wrong (a regression caught on common_cells).

/** names that suggest a clock (on 1-bit inputs) */
export const CLOCK_RE = /clk|clock/i;

/** names that suggest a reset (on 1-bit inputs) */
export const RESET_RE = /rst|reset/i;

/** a reset by name: a 1-bit input matching `RESET_RE`. A name that says both
 *  (`clk_rst_n`, Qsys' `clk_reset_reset_n`) is a RESET: it resets, whatever
 *  clock it belongs to. One rule for "Set as DUT", the templates and the
 *  overlay of a composition's top */
export function isResetPort(p: { dir: string; width: number | null; name: string }): boolean {
  return p.dir === "in" && p.width === 1 && RESET_RE.test(p.name);
}

/** active-low suffixes: classic _n/_b + _ni/_bi (the PULP convention) */
export const ACTIVE_LOW_RE = /(_n|_b|_ni|_bi)$/i;

/**
 * Active-low by name, for a RESET: the suffixes above, or the reset token
 * fused with `n` — AXI's `aresetn`, `rstn`, `resetn_i` (docs/08 R24, review:
 * `ACTIVE_LOW_RE` alone wrote `aresetn` as active HIGH, unattended).
 */
export function resetIsActiveLow(name: string): boolean {
  return ACTIVE_LOW_RE.test(name) || /(?:rst|reset)n(?:_[a-z]{1,2})?$/i.test(name);
}

/**
 * A clock-RELATED control that is not a clock: an enable, a gate, a select, a
 * "stable" / "locked" flag (a divided or gated clock — `clk_div2`, `clk_gated`
 * — IS a clock and is not excluded). `clk_en_i` matches the clock
 * regex and is a data pin — counted as a clock it made a single-clock module
 * "multi-clock" and got a clock generator on its enable (review finding).
 */
export const CLOCK_QUALIFIER_RE =
  /(^|_)(en|ena|enable|gate|gating|sel|select|req|ack|stable|locked|lock|valid|ready)(_|\d|$)/i;

/** a clock by name — not a reset, and not a clock's enable / gate / select
 *  (`clk_en_i` is a data pin; `CLOCK_QUALIFIER_RE`). `dir`: the way the port
 *  goes; a clock the DUT makes is an output */
export function isClockPort(
  p: { dir: string; width: number | null; name: string },
  dir: "in" | "out" = "in"
): boolean {
  return (
    p.dir === dir &&
    p.width === 1 &&
    CLOCK_RE.test(p.name) &&
    !RESET_RE.test(p.name) &&
    !CLOCK_QUALIFIER_RE.test(p.name)
  );
}

/** the FORM of a SystemVerilog identifier; a name must also be no reserved word
 *  (`isSvName`) */
export const SV_IDENT_RE = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** SystemVerilog keywords a GENERATED identifier must never be (an agent named
 *  `reg` or `input` compiles nowhere): every reserved word of IEEE 1800-2017, the
 *  list quick-uvm 1.9.0 refuses a name from. A preset name that hits one falls
 *  back to the input box (docs/08 R12) */
export const SV_KEYWORDS = new Set([
  "accept_on", "alias", "always", "always_comb", "always_ff", "always_latch", "and",
  "assert", "assign", "assume", "automatic", "before", "begin", "bind", "bins", "binsof",
  "bit", "break", "buf", "bufif0", "bufif1", "byte", "case", "casex", "casez", "cell",
  "chandle", "checker", "class", "clocking", "cmos", "config", "const", "constraint",
  "context", "continue", "cover", "covergroup", "coverpoint", "cross", "deassign",
  "default", "defparam", "design", "disable", "dist", "do", "edge", "else", "end",
  "endcase", "endchecker", "endclass", "endclocking", "endconfig", "endfunction",
  "endgenerate", "endgroup", "endinterface", "endmodule", "endpackage", "endprimitive",
  "endprogram", "endproperty", "endsequence", "endspecify", "endtable", "endtask", "enum",
  "event", "eventually", "expect", "export", "extends", "extern", "final", "first_match",
  "for", "force", "foreach", "forever", "fork", "forkjoin", "function", "generate",
  "genvar", "global", "highz0", "highz1", "if", "iff", "ifnone", "ignore_bins",
  "illegal_bins", "implements", "implies", "import", "incdir", "include", "initial",
  "inout", "input", "inside", "instance", "int", "integer", "interconnect", "interface",
  "intersect", "join", "join_any", "join_none", "large", "let", "liblist", "library",
  "local", "localparam", "logic", "longint", "macromodule", "matches", "medium", "modport",
  "module", "nand", "negedge", "nettype", "new", "nexttime", "nmos", "nor",
  "noshowcancelled", "not", "notif0", "notif1", "null", "option", "or", "output", "package",
  "packed", "parameter", "pmos", "posedge", "primitive", "priority", "program", "property",
  "protected", "pull0", "pull1", "pulldown", "pullup", "pulsestyle_ondetect",
  "pulsestyle_onevent", "pure", "rand", "randc", "randcase", "randsequence", "rcmos",
  "real", "realtime", "ref", "reg", "reject_on", "release", "repeat", "restrict", "return",
  "rnmos", "rpmos", "rtran", "rtranif0", "rtranif1", "s_always", "s_eventually",
  "s_nexttime", "s_until", "s_until_with", "scalared", "sequence", "shortint", "shortreal",
  "showcancelled", "signed", "small", "soft", "solve", "specify", "specparam", "static",
  "string", "strong", "strong0", "strong1", "struct", "super", "supply0", "supply1",
  "sync_accept_on", "sync_reject_on", "table", "tagged", "task", "this", "throughout",
  "time", "timeprecision", "timeunit", "tran", "tranif0", "tranif1", "tri", "tri0", "tri1",
  "triand", "trior", "trireg", "type", "typedef", "union", "unique", "unique0", "unsigned",
  "until", "until_with", "untyped", "use", "uwire", "var", "vectored", "virtual", "void",
  "wait", "wait_order", "wand", "weak", "weak0", "weak1", "while", "wildcard", "wire",
  "with", "within", "wor", "xnor", "xor",
]);

/** a trailing direction/polarity token on a port name: PULP `_i/_o/_io`,
 *  `_in/_out`, active-low `_n/_ni/_no` — not a group of its own (docs/08 R12) */
export const DIR_SUFFIX_RE = /_(i|o|io|in|out|n|ni|no)$/i;

/** a name a generated class, instance or signal can have: an identifier that is
 *  no reserved word (a test named `small`, a clock named `global`) */
export function isSvName(name: string): boolean {
  return SV_IDENT_RE.test(name) && !SV_KEYWORDS.has(name);
}
