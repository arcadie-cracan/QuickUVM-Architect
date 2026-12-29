// The benches of the "Candy Lovers" tutorial series (docs/tutorial-candy-lovers*.md),
// gesture by gesture: each function folds the pure mutations of src/yamlops.ts in
// the order the tutorial's steps apply them and returns the configuration text
// after every step that shows a listing.
//
// ONE definition, two readers: `npm run test:e2e` (the listings of the documents
// are compared with these texts, and every final text is generated and linted)
// and `npm run shots` (the figures are captured on these texts). A step of the
// tutorial that changes here changes in both, or the e2e says so.
//
// `ops` is the bundled src/yamlops.ts. `keepOf(text, gesture)` answers what the
// FIRST `analysis:` entry must carry over from inference — the callers ask a real
// `quick-uvm resolve` and `keepOnFirstAnalysis` (src/resolved.ts), exactly as the
// host does (docs/07 "Interim").

/** the enumerations the tutorial types into the port editor (`NAME=value, …`) */
export const FLAVORS = { NO_FLAVOR: 0, APPLE: 1, BLUEBERRY: 2, BUBBLE_GUM: 3, CHOCOLATE: 4 };
export const COLORS = { RED: 0, GREEN: 1, BLUE: 2 };
export const TASTES = { UNKNOWN: 0, YUMMY: 1, YUCKY: 2 };

/** the one-line form the Properties panel's Enum field takes */
export const enumText = (e) =>
  Object.entries(e)
    .map(([k, v]) => `${k}=${v}`)
    .join(", ");

export const FLAVOR_RULE = "flavor != NO_FLAVOR";
export const COLOR_RULE =
  "(flavor != APPLE || color != BLUE) && (flavor != BLUEBERRY || color == BLUE)";

const DUT = (module) => ({
  module,
  clock: "clk",
  reset: "rst_n",
  resetActiveLow: true,
  combinational: false,
});

/**
 * Part 1 — `examples-candy/taster`: one agent on the jelly-bean taster.
 * Returns the text after each step of docs/tutorial-candy-lovers-1-taster.md.
 */
export function tasterStages(ops, keepOf) {
  const st = {};
  // step 1 — "Set as DUT"
  let t = ops.setDut(ops.newConfigText("jelly_bean_taster"), DUT("jelly_bean_taster"));
  st.dut = t;
  // step 2 — "Agent from selection (5)" on the five data pins, named `jb`
  t = ops.createAgent(t, {
    name: "jb",
    inputs: [
      { name: "flavor", width: 3 },
      { name: "color", width: 2 },
      { name: "sugar_free", width: 1 },
      { name: "sour", width: 1 },
    ],
    outputs: [{ name: "taste", width: 2 }],
  });
  st.agent = t;
  // step 3 — the transaction: three Enum fields and two Constraint fields
  t = ops.setAgentPortField(t, "jb", "flavor", "enum", FLAVORS);
  t = ops.setAgentPortField(t, "jb", "color", "enum", COLORS);
  t = ops.setAgentPortField(t, "jb", "taste", "enum", TASTES);
  t = ops.setAgentPortField(t, "jb", "flavor", "constraint", FLAVOR_RULE);
  t = ops.setAgentPortField(t, "jb", "color", "constraint", COLOR_RULE);
  st.item = t;
  // step 4 — the sequence library: one bean, a run of beans, a gift box
  t = ops.addAgentSequence(t, "jb", { name: "one_bean", kind: "random", count: 1 });
  t = ops.addAgentSequence(t, "jb", { name: "same_flavor_run", kind: "directed", count: 4 });
  t = ops.addAgentSequence(t, "jb", {
    name: "gift_box",
    kind: "nested",
    steps: ["same_flavor_run"],
  });
  // "Add sequence…" offers each plain sequence once; the box holds three runs —
  // the Steps field of the Properties panel
  t = ops.setAgentSequenceField(t, "jb", "gift_box", "steps", [
    "same_flavor_run",
    "same_flavor_run",
    "same_flavor_run",
  ]);
  st.sequences = t;
  // step 5 — "Scoreboard": the first `analysis:` entry (the inferred `sbd` on jb is
  // replaced, the inferred collector on jb is kept)
  t = ops.addScoreboardKeeping(
    t,
    { name: "taste_sb", source: "jb" },
    keepOf(t, { kind: "scoreboard", source: "jb" })
  );
  st.scoreboard = t;
  // step 6 — the coverage model: four coverpoints and their cross
  t = ops.upgradeCoverage(t, "jb", "flavor");
  for (const f of ["color", "sugar_free", "sour"]) {
    t = ops.addCoverpoint(t, "jb", f);
  }
  t = ops.addCross(t, "jb", ["flavor", "color", "sugar_free", "sour"]);
  st.coverage = t;
  // step 7 — "Add test…" + its Sequence row
  t = ops.addTest(t, "gift_box_test");
  t = ops.setTestSequence(t, "gift_box_test", { agent: "jb", name: "gift_box" });
  st.final = t;
  // step 10 (a variation, not part of the final listing) — the scoreboard's
  // prediction in C: the Predictor row of the scoreboard's editor
  st.cmodel = ops.setScoreboardField(t, "taste_sb", "reference_model.language", "c");
  // step 11 (the exercise) — a third test, on the default sequence; the rest of
  // the exercise is code in three marked sections
  st.slow = ops.addTest(t, "slow_tasting_test");
  return st;
}

/** the pins of one stream of the subsystem, as "Agent from pins" would take them */
const streamAgent = (n) => ({
  name: `jb${n}`,
  inputs: [
    { name: `jb${n}_flavor`, width: 3 },
    { name: `jb${n}_color`, width: 2 },
    { name: `jb${n}_sugar_free`, width: 1 },
    { name: `jb${n}_sour`, width: 1 },
  ],
  outputs: [{ name: `jb${n}_taste`, width: 2 }],
});

/**
 * Part 2 — `examples-candy/subsystem`: two tasters, two agents, a virtual
 * sequence, a scoreboard and a coverage collector per stream.
 * Returns the text after each step of docs/tutorial-candy-lovers-2-subsystem.md.
 */
export function subsystemStages(ops, keepOf) {
  const st = {};
  // step 1 — "Set as DUT"
  let t = ops.setDut(
    ops.newConfigText("jelly_bean_taster_subsystem"),
    DUT("jelly_bean_taster_subsystem")
  );
  st.dut = t;
  // step 2 — "Agent from selection (5)", twice: the five pins of each stream
  // (the proposal strip would give four — it does not group `jbN_sugar_free`)
  t = ops.createAgent(t, streamAgent(1));
  t = ops.createAgent(t, streamAgent(2));
  st.agents = t;
  // step 3 — a sequence for each stream (their names share one namespace)
  t = ops.addAgentSequence(t, "jb1", { name: "two_beans", kind: "random", count: 2 });
  t = ops.addAgentSequence(t, "jb2", { name: "three_beans", kind: "random", count: 3 });
  st.sequences = t;
  // step 4 — "Virtual sequence": both agents, in parallel, each its own sequence
  t = ops.addVirtualSequence(t, {
    name: "recipe_vseq",
    mode: "parallel",
    steps: [
      { agent: "jb1", sequence: "two_beans" },
      { agent: "jb2", sequence: "three_beans" },
    ],
  });
  // ... and the test that runs it
  t = ops.addTest(t, "recipe_test");
  t = ops.setTestField(t, "recipe_test", "vseq", "recipe_vseq");
  st.vseq = t;
  // step 5 — a scoreboard per stream: the first one is the first `analysis:` entry
  t = ops.addScoreboardKeeping(
    t,
    { name: "taste1_sb", source: "jb1" },
    keepOf(t, { kind: "scoreboard", source: "jb1" })
  );
  t = ops.addScoreboard(t, { name: "taste2_sb", source: "jb2" });
  // ... and a collector on the second stream (the first one's was inferred and kept)
  t = ops.addCoverage(t, "jb2");
  st.final = t;
  return st;
}

/**
 * Part 3 — `examples-candy/registers`: the taster with two registers, a bus
 * agent and a register model (the RAL package is hand-written UVM, next to
 * the design). Returns the text after each step of
 * docs/tutorial-candy-lovers-3-registers.md.
 */
export function registersStages(ops, keepOf) {
  const st = {};
  // step 1 — "Set as DUT"
  let t = ops.setDut(ops.newConfigText("jelly_bean_reg_taster"), DUT("jelly_bean_reg_taster"));
  st.dut = t;
  // the rest of step 1 — "Agent from selection (7)" on the seven data pins, named
  // `bus` — and step 2, its "Emit when" row: the monitor publishes the clocks with
  // a request. (`dut` above is therefore the text in the MIDDLE of the document's
  // step 1, which shows no listing of its own; `agent` is the text after step 2.)
  t = ops.createAgent(t, {
    name: "bus",
    inputs: [
      { name: "req", width: 1 },
      { name: "we", width: 1 },
      { name: "flavor", width: 3 },
      { name: "color", width: 2 },
      { name: "sugar_free", width: 1 },
      { name: "sour", width: 1 },
    ],
    outputs: [{ name: "taste", width: 2 }],
  });
  t = ops.setAgentField(t, "bus", "emit_when", "req");
  st.agent = t;
  // step 3 — "Add register model…": the package, the block, the bus agent
  t = ops.addRegisterModel(t, {
    package: "taster_reg_pkg",
    block: "taster_reg_block",
    bus_agent: "bus",
  });
  st.ral = t;
  // step 4 — "Scoreboard": the first `analysis:` entry
  t = ops.addScoreboardKeeping(
    t,
    { name: "taste_sb", source: "bus" },
    keepOf(t, { kind: "scoreboard", source: "bus" })
  );
  st.scoreboard = t;
  // step 5 — "Add test…": the test that runs the register sequence
  t = ops.addTest(t, "recipe_reg_test");
  st.final = t;
  return st;
}

/**
 * The YAML listings of a tutorial document: every ```yaml block that follows a
 * `<!-- listing: <stage> -->` marker, as `[stage, text]` pairs in document order.
 */
export function taggedListings(markdown) {
  const out = [];
  const re = /<!-- listing: ([\w-]+) -->\s*\n```yaml\n([\s\S]*?)```/g;
  for (let m = re.exec(markdown); m; m = re.exec(markdown)) {
    out.push([m[1], m[2]]);
  }
  return out;
}

/**
 * Why a listing is NOT what the stage's text says, or null. A listing is either
 * the whole configuration or an EXCERPT of it: a run of whole lines, in order
 * and contiguous — so an excerpt cannot be a paraphrase of the YAML.
 */
export function listingMismatch(listing, stageText) {
  const norm = (s) => s.replace(/\r\n/g, "\n");
  const want = norm(stageText);
  const have = norm(listing);
  if (have === want) {
    return null;
  }
  const lines = have.replace(/\n$/, "").split("\n");
  const all = want.replace(/\n$/, "").split("\n");
  for (let i = 0; i + lines.length <= all.length; i++) {
    if (lines.every((l, k) => l === all[i + k])) {
      return null;
    }
  }
  const first = lines.find((l) => !all.includes(l));
  return first === undefined
    ? "its lines exist in the configuration, but not as one contiguous block"
    : `this line is not in the configuration: ${JSON.stringify(first)}`;
}

/**
 * The code a tutorial document shows for a marked section of a generated file:
 * every fenced block that follows a `<!-- seam: <file>:<section> -->` marker, as
 * `{file, section, code}` in document order. The block shows the section WHOLE,
 * its `pragma … begin` and `… end` lines included.
 */
export function taggedSeams(markdown) {
  const out = [];
  const text = markdown.replace(/\r\n/g, "\n");
  const re = /<!-- seam: ([\w.]+):(\w+) -->\s*\n```\w*\n([\s\S]*?)```/g;
  for (let m = re.exec(text); m; m = re.exec(text)) {
    out.push({ file: m[1], section: m[2], code: m[3] });
  }
  return out;
}

/** the span of a `// pragma quickuvm custom <section> begin … end` region in a
 *  generated file (whole lines, both markers included), or null */
function seamSpan(text, section) {
  const re = new RegExp(
    `^[ \\t]*// pragma quickuvm custom ${section} begin[^\\n]*\\n[\\s\\S]*?^[ \\t]*// pragma quickuvm custom ${section} end[^\\n]*\\n`,
    "m"
  );
  const m = re.exec(text);
  return m ? [m.index, m.index + m[0].length] : null;
}

/**
 * A generated file with one of its marked sections replaced by the code a
 * document shows for it. Throws when the file has no such section, or when the
 * shown code is not that section (it must open and close with its markers) —
 * a fragment that names a section the generator does not write is a step
 * nobody can follow.
 */
export function applySeam(text, seam) {
  const t = text.replace(/\r\n/g, "\n");
  const span = seamSpan(t, seam.section);
  if (!span) {
    throw new Error(`${seam.file} has no section "${seam.section}"`);
  }
  const lines = seam.code.replace(/\n$/, "").split("\n");
  const open = new RegExp(`^\\s*// pragma quickuvm custom ${seam.section} begin\\s*$`);
  const close = new RegExp(`^\\s*// pragma quickuvm custom ${seam.section} end\\s*$`);
  if (!open.test(lines[0]) || !close.test(lines[lines.length - 1])) {
    throw new Error(
      `the code shown for ${seam.file}:${seam.section} must start with its "begin" line and end with its "end" line`
    );
  }
  return t.slice(0, span[0]) + seam.code.replace(/\n?$/, "\n") + t.slice(span[1]);
}

/**
 * The benches of the series as something to SIMULATE: which stage of which
 * fold, the real RTL that replaces the generated stub (the first file) or is
 * compiled next to it, what is compiled BEFORE the generated file list, and
 * the tests. `scripts/candy-sim.mjs` builds these folders; the documents' seam
 * fragments are what fills their marked sections — all but those of the files
 * named in `without`: steps 8 to 10 are run as a reader has them there, before
 * the exercise of step 11.
 */
const EXERCISE = ["jb_cfg.svh", "jb_driver.svh"];
export const SIM_BENCHES = [
  {
    name: "taster",
    root: "examples-candy/taster",
    doc: "docs/tutorial-candy-lovers-1-taster.md",
    stages: "taster",
    stage: "final",
    rtl: ["examples-candy/taster/jelly_bean_taster.sv"],
    before: [],
    without: EXERCISE,
    tests: ["jelly_bean_taster_test", "gift_box_test"],
  },
  {
    name: "taster_c",
    root: "examples-candy/taster",
    doc: "docs/tutorial-candy-lovers-1-taster.md",
    stages: "taster",
    stage: "cmodel",
    rtl: ["examples-candy/taster/jelly_bean_taster.sv"],
    before: [],
    without: EXERCISE,
    tests: ["jelly_bean_taster_test", "gift_box_test"],
  },
  {
    // step 11, the exercise: the two tests of `taster` again, which must run as
    // they did, and the one that changes the configuration
    name: "taster_slow",
    root: "examples-candy/taster",
    doc: "docs/tutorial-candy-lovers-1-taster.md",
    stages: "taster",
    stage: "slow",
    rtl: ["examples-candy/taster/jelly_bean_taster.sv"],
    before: [],
    tests: ["jelly_bean_taster_test", "gift_box_test", "slow_tasting_test"],
  },
  {
    name: "subsystem",
    root: "examples-candy/subsystem",
    doc: "docs/tutorial-candy-lovers-2-subsystem.md",
    stages: "subsystem",
    stage: "final",
    rtl: [
      "examples-candy/subsystem/jelly_bean_taster_subsystem.sv",
      "examples-candy/subsystem/jelly_bean_taster.sv",
    ],
    before: [],
    tests: ["jelly_bean_taster_subsystem_test", "recipe_test"],
  },
  {
    name: "registers",
    root: "examples-candy/registers",
    doc: "docs/tutorial-candy-lovers-3-registers.md",
    stages: "registers",
    stage: "final",
    rtl: ["examples-candy/registers/jelly_bean_reg_taster.sv"],
    before: ["examples-candy/registers/ral/taster_reg_pkg.sv"],
    tests: ["jelly_bean_reg_taster_test", "recipe_reg_test", "reg_test"],
  },
];

/**
 * A generated bench made ready to simulate, as a map of files (`tb/<name>` and,
 * for what is compiled before the bench, its path in the workspace folder,
 * next to `tb/`): the real RTL
 * over the generated stub, the documents' seam fragments in their sections.
 * `generated` is `{name: text}` of the generated `tb/` folder. Returns
 * `{files, applied}`; throws on a fragment whose section the bench should have
 * and does not (see `applySeam`). A fragment for a file this bench does not
 * generate, for a section this variant of the file does not have, or for a file
 * named in `without`, is simply
 * not this bench's — every fragment must be SOME bench's, which the caller
 * checks over the document's benches.
 */
export function readyToSimulate(bench, generated, seams, readFile) {
  const files = {};
  for (const [name, text] of Object.entries(generated)) {
    files[`tb/${name}`] = text.replace(/\r\n/g, "\n");
  }
  const base = (p) => p.split("/").pop();
  for (const p of bench.rtl) {
    files[`tb/${base(p)}`] = readFile(p).replace(/\r\n/g, "\n");
  }
  // what is compiled before the bench keeps its place in the workspace folder
  // (`ral/…` next to `tb/`), so the command of the document is the command run
  const beside = (p) => p.slice(bench.root.length + 1);
  for (const p of bench.before) {
    files[beside(p)] = readFile(p).replace(/\r\n/g, "\n");
  }
  const applied = [];
  for (const seam of seams) {
    const key = `tb/${seam.file}`;
    if (bench.without?.includes(seam.file) || !(key in files) || !seamSpan(files[key], seam.section)) {
      continue;
    }
    files[key] = applySeam(files[key], seam);
    applied.push(`${seam.file}:${seam.section}`);
  }
  const pre = bench.before.map((p) => `../${beside(p)}`).join(" ");
  files["tb/simulate.sh"] = [
    "#!/usr/bin/env bash",
    "# Runs every test of this bench with Xcelium, from this folder (tb/).",
    "# Written by scripts/candy-sim.mjs — the bench is the tutorial's, its marked",
    "# sections filled with the code the tutorial shows.",
    `for t in ${bench.tests.join(" ")}; do`,
    `  xrun -uvm -access +rwc -top tb_top ${pre ? pre + " " : ""}-f run.f +UVM_TESTNAME=$t -l $t.log > /dev/null 2>&1`,
    '  echo "== $t: xrun exit $?"',
    "  grep -E '\\*E|\\*F|^UVM_(WARNING|ERROR|FATAL) |TEST PASSED|TEST FAILED|^UVM_(WARNING|ERROR|FATAL) *:' $t.log",
    "done",
    "",
  ].join("\n");
  return { files, applied };
}
