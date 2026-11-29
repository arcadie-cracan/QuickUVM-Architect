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
  "(flavor == APPLE -> color != BLUE) && (flavor == BLUEBERRY -> color == BLUE)";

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
  // step 2 — the proposal strip: an agent per pin group, `jb1` and `jb2`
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
